import { formatShareCopyText } from "../shared/share-link-text";
import {
  setImmediate as yieldLoop,
  setTimeout as wait,
} from "node:timers/promises";
import { randomInt } from "node:crypto";
import type { z } from "zod";
import {
  distributionPlatform,
  distributionBatchSize,
  distributionRequiresManualSubmission,
  distributionSubmittedStatuses,
  qqqDefaultBatchSize,
  qqqSubmissionMode,
  type DistributionPlatformId,
  type DistributionTask,
  type DistributionReadiness,
  type DistributionRunLimits,
  type DistributionRunSettings,
  type DistributionSubmitResult,
  type DistributionSubmissionItem,
  type DistributionSubmissionMode,
  type DistributionPlatform,
  type DistributionManualReceiptState,
  type distributionListInput,
  type distributionResolveInput,
} from "../shared/distribution";
import { qqqCategory } from "../shared/distribution-qqq-categories";
import type { Provider } from "../shared/types";
import { Database, now } from "./database";
import { AppError, safeMessage } from "./errors";
import { parseShare } from "./links";
import type { AppPorts } from "./ports";
import type { SecretStore } from "./secrets";
import {
  DistributionStore,
  type DistributionTaskOutcome,
} from "./distribution/store";
import {
  isSingleFileShare,
  libraryShareCounts,
  shareSource,
  shareSourcePage,
  type ShareSource,
} from "./distribution/sources";

const trialPageSize = 50;
type PreparedShare = DistributionSubmissionItem & { singleFile: boolean };
const yisoProtectedShare = "易搜只接收无提取码的分享，已跳过这条带提取码的链接。";
const yisoUnknownAccess = "没有可读的本地提取码记录，无法确认此分享免提取码。";
const yisoProgressReconciled = "distribution:yiso-progress-reconciled";
type YisoAccess = "protected" | "public" | "unknown";
const yisoQueueStatuses: readonly DistributionTask["status"][] = [
  "ready",
  "blocked",
  "waiting_login",
  "waiting_rules",
  "skipped_access",
];
const yisoAccessIssues: Partial<Record<YisoAccess, string>> = {
  protected: yisoProtectedShare,
  unknown: yisoUnknownAccess,
};
const shareSecretKey = (source: ShareSource) =>
  source.splitItemId ? `split:${source.splitItemId}` : `share:${source.copyId}`;

function linkIssue(platform: DistributionPlatform, item: PreparedShare) {
  if (platform.id === "vde51" && [...item.title.trim()].length < 3)
    return {
      status: "blocked",
      message: "51 影源网的标题至少需要 3 个字，请在资源库补充后更新链接。",
    } as const;
  if (
    platform.id === "free4share" &&
    (!item.title.trim() || !item.description?.trim())
  )
    return {
      status: "blocked",
      message: "Free4Share 投稿需要标题和简介，请在资源库补充后更新链接。",
    } as const;
  if (
    platform.id === "free4share" &&
    (item.code.trim().length > 64 || /\s/.test(item.code.trim()))
  )
    return {
      status: "blocked",
      message: "Free4Share 的提取码不能含空格或超过 64 个字符，请在资源库检查。",
    } as const;
  if (item.singleFile)
    return {
      status: "skipped",
      message: "混合盘只接收文件夹分享，已跳过这条单文件分享。",
    } as const;
  if (platform.id === "yiso" && item.code)
    return { status: "skipped_access", message: yisoProtectedShare } as const;
  if (
    item.code &&
    (platform.codePolicy === "public_only" ||
      (platform.codePolicy === "baidu_xunlei_only" &&
        !["baidu", "xunlei"].includes(item.provider)))
  )
    return {
      status: "blocked",
      message: "该平台要求此类网盘使用无提取码的分享链接。",
    } as const;
  if (
    platform.id === "cuppaso" &&
    !/^https:\/\/(?:pan\.quark\.cn\/s\/[A-Za-z0-9]{5,12}|pan\.xunlei\.com\/s\/[A-Za-z0-9_-]+)$/.test(item.link)
  )
    return {
      status: "skipped",
      message: "官网表单无法识别完整链接，已跳过。",
    } as const;
}

function characterLimit(platform: DistributionPlatform) {
  return (
    platform.characterLimit ?? (platform.id === "pansoo97" ? Infinity : 50_000)
  );
}

/** Platform-local durable queues. Only explicit Prepare/Start may access remote websites. */
export class Distribution {
  private store: DistributionStore;
  private jobs = new Map<DistributionPlatformId, AbortController>();
  private yisoProgressRefresh?: Promise<void>;
  private yisoProgressAbort = new AbortController();
  private closed = false;
  constructor(
    private db: Database,
    private ports: AppPorts,
    private secrets: Pick<SecretStore, "get">,
    private changed: () => void,
  ) {
    this.store = new DistributionStore(db);
    this.store.recover();
  }
  get isBusy() {
    return this.jobs.size > 0;
  }
  overview() {
    return {
      library: libraryShareCounts(this.db),
      platforms: this.store.summary(),
    };
  }
  async readOverview() {
    if (
      !this.yisoProgressRefresh &&
      !this.db.setting(yisoProgressReconciled, false) &&
      !this.jobs.has("yiso")
    ) {
      this.yisoProgressRefresh = this.refreshYisoAccess(this.yisoProgressAbort.signal)
        .finally(() => { this.yisoProgressRefresh = undefined; });
    }
    await this.yisoProgressRefresh;
    return this.overview();
  }
  assertAvailable(platformId: DistributionPlatformId) {
    const platform = distributionPlatform(platformId);
    if (platform.availability)
      throw new AppError(
        "DISTRIBUTION_PLATFORM_UNAVAILABLE",
        platform.availability === "retired"
          ? `${platform.name}已下架。`
          : `${platform.name}暂不可用。`,
      );
  }
  configureRun(
    platformId: DistributionPlatformId,
    settings: DistributionRunSettings,
  ) {
    this.assertAvailable(platformId);
    const limit = distributionBatchSize(
      distributionPlatform(platformId),
      Infinity,
    );
    if (settings.maxLinks !== null && settings.maxLinks > limit)
      throw new AppError(
        "DISTRIBUTION_BATCH_LIMIT",
        `此平台每批最多提交 ${limit} 条链接。`,
      );
    const saved = this.store.saveRunSettings(platformId, settings);
    this.changed();
    return saved;
  }
  async copySubmissionDraft(taskId: string) {
    const task = this.store.get(taskId);
    const submission = distributionPlatform(task.platformId).submission;
    const canCopy =
      submission === "manual"
        ? task.status === "ready"
        : submission === "assisted" && task.status === "uncertain";
    if (!canCopy)
      throw new AppError(
        "DISTRIBUTION_DRAFT_UNAVAILABLE",
        "这条记录当前没有可复制的投稿资料。",
      );
    const item = await this.submissionItem(task);
    if (submission === "manual") return item.link;
    return [item.title, formatShareCopyText(item.link, item.code)]
      .filter(Boolean)
      .join("\n");
  }
  async fillManualDraft(input: { taskId: string } | { platformId: DistributionPlatformId }) {
    const platformId = "platformId" in input
      ? input.platformId
      : this.store.get(input.taskId).platformId;
    this.assertIdle(platformId);
    const platform = distributionPlatform(platformId);
    const sessions = this.ports.distributionSessions;
    if (platform.submission !== "manual" || !sessions?.fillManualDraft)
      throw new AppError("UNAVAILABLE", "此渠道的官网填表不可用。");
    const previous = await this.syncManualResults(platformId);
    const batchSize = distributionBatchSize(platform, this.store.runSettings(platformId).maxLinks);
    const tasks = "taskId" in input
      ? [this.store.get(input.taskId)]
      : platform.supportedProviders
        ? this.store.trialCandidates(platform, batchSize)
        : this.store.next(platformId, batchSize);
    if (!tasks.length)
      throw new AppError("DISTRIBUTION_DRAFT_UNAVAILABLE", "当前没有可准备的待分发链接。");
    if (tasks.some((task) => task.status !== "ready" ||
      (platform.supportedProviders && !platform.supportedProviders.includes(task.provider))))
      throw new AppError("DISTRIBUTION_DRAFT_UNAVAILABLE", "这条分享当前不可用于此渠道投稿。");
    const items = await Promise.all(tasks.map((task) => this.submissionItem(task)));
    this.assertIdle(platformId);
    if (tasks.some((task) => this.store.get(task.id).status !== "ready"))
      throw new AppError("DISTRIBUTION_DRAFT_UNAVAILABLE", "待分发队列已变化，请刷新后重试。");
    const prepared = new Set(tasks.map(({ id }) => id));
    await sessions.fillManualDraft(
      platformId,
      items,
      previous.complete && previous.unresolved === 0,
      (receipt) => {
        if (!this.closed) this.recordManualResults(platformId, receipt, prepared);
      },
    );
    return items.length;
  }
  async syncManualResults(platformId: DistributionPlatformId) {
    this.assertIdle(platformId);
    if (distributionPlatform(platformId).submission !== "manual")
      throw new AppError("UNAVAILABLE", "此渠道无需手动同步官网结果。");
    const receipts = await this.ports.distributionSessions?.readManualReceipts?.(platformId);
    if (!receipts?.complete) return { updated: 0, unresolved: 0, complete: false };
    this.assertIdle(platformId);
    return this.recordManualResults(platformId, receipts);
  }
  private recordManualResults(
    platformId: DistributionPlatformId,
    receipts: DistributionManualReceiptState,
    prepared?: ReadonlySet<string>,
  ) {
    let updated = 0;
    let unresolved = 0;
    let changed = false;
    this.db.transaction(() => {
      if (prepared && !receipts.complete && !receipts.results.length) {
        for (const taskId of prepared) {
          if (this.store.get(taskId).status !== "ready") continue;
          this.store.setTaskStatus(taskId, "uncertain", "已在官网点击提交，正在等待逐条回执。");
          changed = true;
        }
      }
      for (const result of receipts.results) {
        let share;
        try {
          share = parseShare(result.link);
        } catch {
          unresolved++;
          continue;
        }
        const task = this.store.findByShareKey(platformId, `${share.provider}:${share.shareKey}`);
        if (!task || (prepared && !prepared.has(task.id))) {
          unresolved++;
          continue;
        }
        if (result.status !== "accepted") {
          if (prepared && task.status === "uncertain" && receipts.complete) {
            this.store.setTaskStatus(task.id, "uncertain", result.message || "官网结果待核对。");
            changed = true;
          }
          unresolved++;
          continue;
        }
        if (distributionSubmittedStatuses.includes(task.status)) continue;
        if (task.status !== "ready" && task.status !== "uncertain") {
          unresolved++;
          continue;
        }
        this.store.setTaskStatus(task.id, "submitted");
        this.store.reconcileBatch(task.batchId);
        updated++;
      }
    });
    if (changed || updated) this.changed();
    return { updated, unresolved, complete: receipts.complete };
  }
  list(input: z.output<typeof distributionListInput>) {
    return { ...this.store.list(input), platformId: input.platformId };
  }
  batches(platformId: DistributionPlatformId, page: number) {
    return this.store.batches(platformId, page);
  }
  prepare(platformId: DistributionPlatformId) {
    this.assertAvailable(platformId);
    return this.launch(platformId, async (signal) => {
      if (platformId === "yiso") await this.yisoProgressRefresh;
      signal.throwIfAborted();
      await this.scan(platformId, signal);
      if (platformId === "haisou") this.store.skipHaisouMobileLinks();
      if (platformId === "yiso") {
        this.store.state("yiso", "scanning", "正在筛选无提取码的本人分享…");
        this.changed();
        await this.refreshYisoAccess(signal, true);
      }
      signal.throwIfAborted();
      const readiness = await this.inspect(platformId);
      if (this.closed) return;
      signal.throwIfAborted();
      this.store.state(
        platformId,
        readiness.status === "ready" ? "ready" : "blocked",
        readiness.message,
        readiness,
      );
    });
  }
  start(platformId: DistributionPlatformId, limits?: DistributionRunLimits) {
    this.assertAutomatic(platformId);
    const run = this.store.run(platformId);
    const readiness = run.readiness
      ? (JSON.parse(run.readiness) as DistributionReadiness)
      : null;
    if (run.scan_kind !== "done" || readiness?.status !== "ready")
      throw new AppError(
        "DISTRIBUTION_NOT_READY",
        "请先准备全库链接，并完成当前平台登录与规则检查。",
      );
    return this.launch(platformId, (signal) =>
      this.work(platformId, signal, undefined, limits),
    );
  }
  trial(platformId: DistributionPlatformId, provider?: Provider) {
    this.assertAutomatic(platformId);
    const platform = distributionPlatform(platformId);
    if (platform.format === "unverified")
      throw new AppError(
        "DISTRIBUTION_NOT_READY",
        "该平台的投稿规则尚未核实。",
      );
    const sessions = this.ports.distributionSessions;
    if (!sessions)
      throw new AppError("UNAVAILABLE", "当前环境不能打开投稿窗口。");
    if (provider && platform.supportedProviders && !platform.supportedProviders.includes(provider))
      throw new AppError("DISTRIBUTION_NO_SAMPLE", "该平台不接收所选网盘的链接。");
    const trialPlatform = provider ? { ...platform, supportedProviders: [provider] } : platform;
    const candidates = this.store.trialCandidates(trialPlatform, trialPageSize);
    if (!candidates.length)
      throw this.noTrialSample(trialPlatform, platformId === "yiso"
        ? "没有可试分发的无提取码分享。"
        : "没有可安全试分发的待分发链接。");
    return this.launch(platformId, async (signal) => {
      this.store.state(
        platformId,
        "running",
        "正在查找符合投稿规则的已入库链接…",
      );
      const sample = await this.findTrialSample(trialPlatform, candidates, signal);
      signal.throwIfAborted();
      this.store.state(
        platformId,
        "running",
        platform.submission === "api"
          ? "正在准备试分发 1 条链接…"
          : `正在打开${platform.name}官网，准备试分发 1 条链接…`,
      );
      if (platform.submission !== "api")
        await sessions.open(platformId, "submit");
      signal.throwIfAborted();
      if (!this.closed) await this.work(platformId, signal, sample);
    });
  }
  pause(platformId: DistributionPlatformId) {
    const controller = this.jobs.get(platformId);
    if (controller) {
      this.store.state(
        platformId,
        "pausing",
        "正在暂停；已经发出的请求会等候回执，不会重复发送。",
      );
      controller.abort();
      this.changed();
    }
    return true;
  }
  retry(platformId: DistributionPlatformId) {
    this.assertAvailable(platformId);
    this.assertIdle(platformId);
    const updated = Number(
      this.db.run(
        `UPDATE distribution_tasks SET status='ready',message='',updated_at=?
         WHERE platform_id=? AND status IN ('failed','rejected') AND yiso_has_code=0
           AND (platform_id!='haisou' OR provider!='cmcc')`,
        now(),
        platformId,
      ).changes,
    );
    this.store.state(
      platformId,
      "paused",
      distributionPlatform(platformId).submission === "manual"
        ? "明确失败项已重新入队，可以从分发记录复制链接。"
        : "明确失败项已重新入队，可以试分发 1 条或继续自动分发。",
    );
    this.changed();
    return { updated };
  }
  resolve(input: z.output<typeof distributionResolveInput>) {
    const task = this.store.get(input.taskId);
    this.assertIdle(task.platformId);
    const manualSubmission =
      distributionPlatform(task.platformId).submission === "manual" &&
      task.status === "ready" && input.status === "submitted";
    if (task.status === "published" && input.status !== "published")
      throw new AppError(
        "DISTRIBUTION_FINISHED",
        "已收录记录不能改回待分发或失败。",
      );
    if (
      !manualSubmission &&
      [
        "ready",
        "blocked",
        "preparing",
        "verifying",
        "waiting_verification",
        "submitting",
        "skipped_access",
      ].includes(task.status)
    )
      throw new AppError(
        "DISTRIBUTION_NOT_SENT",
        "这条记录尚未完成自动提交，请先启动分发；未发出的任务不能回填成功。",
      );
    if (manualSubmission) this.current(task);
    if (input.url) {
      let url: URL;
      try {
        url = new URL(input.url);
      } catch {
        throw new AppError("INVALID_LINK", "请填写当前平台的 HTTPS 结果链接。");
      }
      const host = distributionPlatform(task.platformId).host.replace(
        /^www\./,
        "",
      );
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        ![host, `www.${host}`].includes(url.hostname)
      )
        throw new AppError("INVALID_LINK", "结果链接必须属于当前平台。");
    }
    this.db.transaction(() => {
      this.store.setTaskStatus(
        task.id,
        input.status,
        input.note,
        input.url || input.receipt,
      );
      this.store.reconcileBatch(task.batchId);
    });
    this.changed();
    return true;
  }
  close() {
    this.closed = true;
    this.yisoProgressAbort.abort();
    for (const controller of this.jobs.values()) controller.abort();
  }
  private assertAutomatic(platformId: DistributionPlatformId) {
    this.assertAvailable(platformId);
    const platform = distributionPlatform(platformId);
    if (platform.submission === "manual")
      throw new AppError(
        "DISTRIBUTION_MANUAL_ONLY",
        `${platform.name}由你在官网提交，请从分发记录复制链接。`,
      );
  }
  private assertIdle(platformId: DistributionPlatformId) {
    if (this.closed) throw new AppError("CLOSED", "工作空间正在关闭。");
    if (this.jobs.has(platformId))
      throw new AppError(
        "DISTRIBUTION_BUSY",
        "该平台仍有任务，请先暂停并等待当前批次回执。",
      );
  }
  private launch(
    platformId: DistributionPlatformId,
    action: (signal: AbortSignal) => Promise<"reset-official-form" | void>,
  ) {
    this.assertIdle(platformId);
    const controller = new AbortController();
    this.jobs.set(platformId, controller);
    let resetOfficialForm = false;
    void action(controller.signal)
      .then((result) => {
        resetOfficialForm = result === "reset-official-form";
      })
      .catch((error) => {
        if (!this.closed)
          this.store.state(
            platformId,
            controller.signal.aborted ? "paused" : "blocked",
            controller.signal.aborted
              ? "已暂停，断点已保存在本地。已提交记录不会重复分发。"
              : safeMessage(error),
          );
      })
      .finally(async () => {
        try {
          await this.ports.distributionSessions?.finishRun?.(platformId, {
            resetOfficialForm,
          });
        } finally {
          this.jobs.delete(platformId);
          if (!this.closed) this.changed();
        }
      });
    this.changed();
    return true;
  }
  private async scan(platformId: DistributionPlatformId, signal: AbortSignal) {
    const previous = this.store.run(platformId);
    if (previous.scan_kind === "done" || previous.scanned === 0)
      this.db.run(
        `UPDATE distribution_runs SET state='scanning',scan_kind='copy',scan_cursor=0,scanned=0,copy_ceiling=(SELECT COALESCE(MAX(rowid),0) FROM copies),split_ceiling=(SELECT COALESCE(MAX(rowid),0) FROM split_items),readiness=NULL,updated_at=? WHERE platform_id=?`,
        now(),
        platformId,
      );
    else
      this.store.state(
        platformId,
        "scanning",
        "正在从上次扫描断点继续准备全库链接…",
        null,
      );
    while (!this.closed) {
      signal.throwIfAborted();
      const run = this.store.run(platformId);
      if (run.scan_kind === "done") return;
      const rows = shareSourcePage(
        this.db,
        run.scan_kind,
        run.scan_cursor,
        run.scan_kind === "copy" ? run.copy_ceiling : run.split_ceiling,
      );
      this.db.transaction(() => {
        this.store.beginChunk();
        for (const source of rows) this.store.sync(source, platformId);
        this.db.run(
          "UPDATE distribution_runs SET state='scanning',scan_cursor=?,scanned=scanned+?,scan_kind=?,message=?,updated_at=? WHERE platform_id=?",
          rows.length < 250 ? 0 : rows.at(-1)!.sourceRow,
          rows.length,
          rows.length < 250
            ? run.scan_kind === "copy"
              ? "split"
              : "done"
            : run.scan_kind,
          `已扫描 ${run.scanned + rows.length} 条分享记录，按分享 ID 去重入队。`,
          now(),
          platformId,
        );
      });
      this.changed();
      await yieldLoop();
    }
  }
  private async inspect(
    platformId: DistributionPlatformId,
    observe = false,
    mode?: DistributionSubmissionMode,
  ): Promise<DistributionReadiness> {
    const platform = distributionPlatform(platformId);
    if (platform.submission === "manual")
      return {
        status: "ready",
        message: "链接已准备好。填入官网并提交后，回到对应记录登记。",
        checkedAt: now(),
      };
    if (platform.format === "unverified")
      return {
        status: "rules_required",
        message:
          "盘库吧登录后的投稿规则尚未核实，自动分发暂不可用；可以先完成全库入队。",
        checkedAt: now(),
      };
    if (!this.ports.distributionSessions)
      return {
        status: "unavailable",
        message: "当前运行环境不支持平台自动分发。",
        checkedAt: now(),
      };
    return this.ports.distributionSessions.inspect(platformId, observe, mode);
  }
  private current(task: DistributionTask) {
    return this.currentSources(task).next().value!;
  }
  private *currentSources(task: DistributionTask, requireUsable = true): Generator<ShareSource, void> {
    const usable = (recordId: string) => {
      const source = shareSource(this.db, recordId);
      if (!source?.shareUrl || (requireUsable && !source.eligible)) return undefined;
      try {
        return parseShare(source.shareUrl).url === task.shareUrl &&
          (!requireUsable || recordId !== task.shareRecordId ||
            source.shareVersion === task.shareVersion)
          ? source
          : undefined;
      } catch {
        return undefined;
      }
    };
    const primary = usable(task.shareRecordId);
    let found = Boolean(primary);
    if (primary) yield primary;
    let cursor = "";
    while (true) {
      const aliases = this.db.all<{ share_record_id: string }>(
        "SELECT share_record_id FROM distribution_task_sources WHERE task_id=? AND active=1 AND share_record_id>? ORDER BY share_record_id LIMIT 100",
        task.id,
        cursor,
      );
      for (const alias of aliases) {
        if (alias.share_record_id === primary?.shareRecordId) continue;
        const source = usable(alias.share_record_id);
        if (source) {
          found = true;
          yield source;
        }
      }
      if (aliases.length < 100) break;
      cursor = aliases.at(-1)!.share_record_id;
    }
    if (!found && requireUsable)
      throw new AppError(
        "DISTRIBUTION_SHARE_CHANGED",
        "本人分享已变化或未就绪。请修复资源库后重新准备全库链接。",
      );
  }
  private async yisoAccess(task: DistributionTask): Promise<YisoAccess> {
    try {
      if (parseShare(task.shareUrl).code) return "protected";
    } catch {}
    let storedPublic = false;
    // Equivalent links share a queue record. Any stored code for that link
    // takes precedence over an empty value attached to another copy.
    for (const source of this.currentSources(task, false)) {
      if (parseShare(source.shareUrl!).code) return "protected";
      const code = await this.secrets.get(shareSecretKey(source)).catch(() => null);
      if (code?.trim()) return "protected";
      if (code !== null) storedPublic = true;
    }
    return storedPublic ? "public" : "unknown";
  }
  private async checkYisoAccess(task: DistributionTask) {
    this.current(task);
    const access = await this.yisoAccess(task);
    if (access !== "unknown") this.store.setYisoHasCode(task.id, access === "protected");
    return yisoAccessIssues[access];
  }
  private async refreshYisoAccess(signal: AbortSignal, updateQueue = false) {
    let cursor = 0;
    for (;;) {
      signal.throwIfAborted();
      const page = this.store.yisoAccessPage(cursor);
      if (!page.length) break;
      const outcomes: { task: DistributionTask; access: YisoAccess; editable: boolean }[] = [];
      for (const task of page) {
        signal.throwIfAborted();
        const access = await this.yisoAccess(task);
        let editable = updateQueue && !task.acceptedAt && yisoQueueStatuses.includes(task.status);
        if (editable && access !== "protected") {
          try {
            this.current(task);
          } catch (error) {
            if (!(error instanceof AppError) || error.code !== "DISTRIBUTION_SHARE_CHANGED") throw error;
            editable = false;
          }
        }
        outcomes.push({ task, access, editable });
      }
      signal.throwIfAborted();
      this.db.transaction(() => {
        for (const { task, access, editable } of outcomes) {
          const { id } = task;
          if (access !== "unknown") this.store.setYisoHasCode(id, access === "protected");
          if (!editable) continue;
          const issue = yisoAccessIssues[access];
          if (issue && (task.status !== "skipped_access" || task.message !== issue))
            this.store.setTaskStatus(id, "skipped_access", issue);
          if (!issue && task.status === "skipped_access")
            this.store.setTaskStatus(id, "ready");
        }
      });
      cursor = page.at(-1)!.rowId;
      if (updateQueue) this.changed();
      await yieldLoop(undefined, { signal });
    }
    this.db.setSetting(yisoProgressReconciled, true);
  }
  private async submissionItem(
    task: DistributionTask,
  ): Promise<PreparedShare> {
    const source = this.current(task);
    const code = await this.secrets.get(shareSecretKey(source));
    const current = this.current(task);
    const share = parseShare(source.shareUrl!, code ?? "");
    if (task.platformId === "haisou" && share.provider === "cmcc")
      throw new AppError("DISTRIBUTION_DRAFT_UNAVAILABLE", "海搜不接收移动云盘链接。");
    const description = ["free4share", "vde51", "wpfx"].includes(task.platformId)
      ? this.db.get<{ summary: string }>(
          "SELECT summary FROM resources WHERE id=?",
          current.resourceId,
        )?.summary
      : undefined;
    const url = new URL(share.url);
    const submissionCode = share.code ?? "";
    if (submissionCode)
      url.searchParams.set(
        share.provider === "guangya" ? "code" : "pwd",
        submissionCode,
      );
    return {
      link: url.href,
      title: task.title,
      category: task.platformId === "qqq"
        ? qqqCategory(current.category, task.title, current.tagsJson)
        : source.category,
      provider: task.provider,
      code: submissionCode,
      ...(description !== undefined ? { description } : {}),
      singleFile:
        task.platformId === "hunhepan" && isSingleFileShare(this.db, current),
    };
  }
  private async findTrialSample(
    platform: DistributionPlatform,
    firstPage: DistributionTask[],
    signal: AbortSignal,
  ) {
    let candidates = firstPage;
    let onlyProtected = platform.codePolicy === "public_only";
    const maxLength = characterLimit(platform);
    while (candidates.length) {
      for (const task of candidates) {
        signal.throwIfAborted();
        try {
          if (platform.id === "yiso") {
            const issue = await this.checkYisoAccess(task);
            signal.throwIfAborted();
            if (issue) {
              this.store.setTaskStatus(task.id, "skipped_access", issue);
              continue;
            }
          }
          const item = await this.submissionItem(task);
          if (!linkIssue(platform, item) && item.link.length <= maxLength)
            return task;
          onlyProtected &&= Boolean(item.code);
        } catch (error) {
          signal.throwIfAborted();
          if (
            !(error instanceof AppError) ||
            error.code !== "DISTRIBUTION_SHARE_CHANGED"
          )
            throw error;
          onlyProtected = false;
        }
      }
      if (candidates.length < trialPageSize) break;
      await yieldLoop(undefined, { signal });
      candidates = this.store.trialCandidates(
        platform,
        trialPageSize,
        candidates.at(-1),
      );
    }
    throw this.noTrialSample(
      platform,
      platform.id === "yiso"
        ? "没有找到已确认无提取码的分享。"
        : onlyProtected
        ? `${platform.name}只接收无提取码的链接，当前待分发队列中可试投的分享均有提取码。`
        : "当前待分发队列没有符合投稿规则的链接可供试分发。",
    );
  }
  private noTrialSample(platform: DistributionPlatform, message: string) {
    return new AppError(
      "DISTRIBUTION_NO_SAMPLE",
      this.store.hasRetryableTrial(platform)
        ? `${message} 可以先点击“重试失败项”，再试分发 1 条。`
        : message,
    );
  }
  private capacity(platform: DistributionPlatform) {
    const remaining = (
      limit: number | null | undefined,
      period: number,
      countAccepted = false,
    ) => {
      if (!limit) return Infinity;
      const since = new Date(Date.now() - period).toISOString();
      const used = countAccepted
        ? this.store.acceptedSince(platform.id, since)
        : this.store.submittedAttempts(platform.id, since);
      return Math.max(0, limit - used);
    };
    return Math.min(
      distributionBatchSize(platform, Infinity),
      remaining(platform.hourlyLimit, 3_600_000),
      remaining(
        platform.dailyLimit,
        86_400_000,
        platform.dailyLimitCountsAccepted,
      ),
    );
  }
  private async work(
    platformId: DistributionPlatformId,
    signal: AbortSignal,
    sample?: DistributionTask,
    limits?: DistributionRunLimits,
  ): Promise<"reset-official-form" | void> {
    const settings = this.store.runSettings(platformId);
    const headed = !!sample || settings.headed;
    const maxLinks = limits?.maxLinks ?? settings.maxLinks;
    const mode = platformId === "qqq"
      ? qqqSubmissionMode({ ...settings, maxLinks })
      : undefined;
    this.store.state(platformId, "running", "正在检查平台登录与提交表单…");
    const readiness = await this.inspect(platformId, headed, mode);
    if (this.closed) return;
    signal.throwIfAborted();
    if (readiness.status !== "ready") {
      this.store.state(platformId, "blocked", readiness.message, readiness);
      return;
    }
    const platform = distributionPlatform(platformId);
    const batchSize = distributionBatchSize(
      platform,
      mode === "single" ? 1 : maxLinks ?? (mode === "batch" ? qqqDefaultBatchSize : null),
    );
    const maxLength = characterLimit(platform);
    const retryRange = settings.wait ?? { minSeconds: 1, maxSeconds: 3 };
    const retrySeconds =
      retryRange.minSeconds === retryRange.maxSeconds
        ? retryRange.minSeconds
        : `${retryRange.minSeconds}–${retryRange.maxSeconds}`;
    this.db.run(
      "UPDATE distribution_runs SET state='running',started_at=?,readiness=?,updated_at=? WHERE platform_id=?",
      now(),
      JSON.stringify(readiness),
      now(),
      platformId,
    );
    let retry: { tasks: DistributionTask[]; count: number } | undefined;
    let deliveredBefore: number | undefined;
    let serverFailures = 0;
    let batchesSent = 0;
    while (!this.closed) {
      signal.throwIfAborted();
      const summary = this.store
        .summary()
        .find((item) => item.platform.id === platformId)!;
      deliveredBefore ??= summary.delivered;
      const remaining = this.capacity(platform);
      if (!remaining || (retry && retry.tasks.length > remaining)) {
        this.store.state(
          platformId,
          "paused",
          platform.dailyLimitCountsAccepted
            ? "近 24 小时可分发额度不足，盘序按官网已确认接收的链接计入限额。"
            : "已达到平台提交限额，保留断点，额度恢复后可继续。",
        );
        return;
      }
      const tasks =
        retry?.tasks ??
        (sample
          ? [sample]
          : this.store.next(platformId, Math.min(batchSize, remaining)));
      if (!tasks.length) {
        if (platformId === "cuppaso" && serverFailures) {
          this.store.state(
            platformId,
            "blocked",
            `本轮已提交 ${summary.delivered - deliveredBefore} 条，${serverFailures} 条因官网服务器错误在重试后仍失败。可点击“重试失败项”重新入队。`,
          );
          return summary.uncertain ? undefined : "reset-official-form";
        }
        this.store.state(
          platformId,
          "completed",
          summary.uncertain
            ? `本轮可分发链接已处理完，${summary.uncertain} 条提交结果待核对。`
            : `本轮待分发队列已处理完：${summary.failed} 条失败、${summary.blocked} 条分享未就绪、${summary.skipped} 条规则跳过或历史旧链接。已提交仍需平台处理或审核。`,
        );
        return summary.uncertain ? undefined : "reset-official-form";
      }
      const batchId = this.store.createBatch(platformId, tasks),
        ready: DistributionTask[] = [],
        lines: string[] = [],
        items: DistributionSubmissionItem[] = [];
      let sent = false;
      let characterCount = 0;
      const { minSeconds, maxSeconds } = settings.wait ?? {
        minSeconds: 5,
        maxSeconds: 5,
      };
      let delay = randomInt(minSeconds * 1000, maxSeconds * 1000 + 1);
      try {
        for (const [index, task] of tasks.entries()) {
          if (index > 0 && index % 100 === 0) await yieldLoop();
          signal.throwIfAborted();
          try {
            if (
              platform.supportedProviders &&
              !platform.supportedProviders.includes(task.provider)
            ) {
              this.store.setTaskStatus(
                task.id,
                "skipped",
                `${platform.name}的分发范围不包含此网盘，已跳过。`,
              );
              continue;
            }
            if (platform.distinctResource) {
              if (
                this.store.resourceConflict(
                  task.id,
                  ready.map((item) => item.id),
                )
              ) {
                this.store.setTaskStatus(
                  task.id,
                  "skipped",
                  `${platform.name}禁止同一资源重复投稿；已跳过此链接变体，保留资源与分享 ID 记录。`,
                );
                continue;
              }
            }
            // Read the existing URL and locally encrypted extraction code only.
            // Distribution never invokes copy.link/split.link or drive providers.
            if (platformId === "yiso") {
              const issue = await this.checkYisoAccess(task);
              signal.throwIfAborted();
              if (issue) {
                this.store.setTaskStatus(task.id, "skipped_access", issue);
                continue;
              }
            }
            const item = await this.submissionItem(task);
            if (this.closed) return;
            signal.throwIfAborted();
            const issue = linkIssue(platform, item);
            if (issue) {
              this.store.setTaskStatus(task.id, issue.status, issue.message);
              continue;
            }
            if (
              platformId === "qqq" &&
              items[0] &&
              item.category !== items[0].category
            ) {
              this.store.setTaskStatus(task.id, "ready");
              continue;
            }
            const nextCharacterCount =
              characterCount + item.link.length + (lines.length ? 1 : 0);
            if (nextCharacterCount > maxLength) {
              this.store.setTaskStatus(task.id, "ready");
              continue;
            }
            ready.push(task);
            lines.push(item.link);
            items.push(item);
            characterCount = nextCharacterCount;
            if (
              tasks.length <= 100 ||
              ready.length === 1 ||
              ready.length % 100 === 0
            ) {
              this.store.state(
                platformId,
                "running",
                `正在准备本批已入库链接 ${ready.length}/${tasks.length}，已提交 ${summary.delivered} 条。`,
              );
              this.changed();
            }
          } catch (error) {
            if (this.closed) return;
            signal.throwIfAborted();
            this.store.setTaskStatus(task.id, "blocked", safeMessage(error));
          }
        }
        signal.throwIfAborted();
        if (!ready.length) {
          retry = undefined;
          this.store.finishBatch(
            batchId,
            [],
            "skipped",
            "本批没有可提交的已入库链接，未向平台提交。",
          );
          if (sample) {
            this.store.state(
              platformId,
              "blocked",
              this.store.get(sample.id).message,
            );
            return;
          }
          continue;
        }
        const response = await this.ports
          .distributionSessions!.submit(
            platformId,
            lines.join("\n"),
            async () => {
              if (this.closed) throw new AppError("CLOSED", "工作空间已关闭。");
              signal.throwIfAborted();
              if (limits && batchesSent >= limits.maxBatches)
                throw new AppError("DISTRIBUTION_LIMIT", "已达到本轮提交批次上限。");
              for (const task of ready) {
                this.current(task);
                const issue = platformId === "yiso" ? await this.checkYisoAccess(task) : undefined;
                signal.throwIfAborted();
                if (issue) {
                  this.store.setTaskStatus(task.id, "skipped_access", issue);
                  throw new AppError(
                    "DISTRIBUTION_SHARE_CHANGED",
                    "本批的提取码状态已变化，请更新链接后重试。",
                  );
                }
              }
              signal.throwIfAborted();
              if (ready.length > this.capacity(platform))
                throw new AppError(
                  "DISTRIBUTION_LIMIT",
                  "本批将超过平台提交限额，已停止发送。",
                );
              this.store.sent(batchId, ready);
              batchesSent++;
              this.store.state(
                platformId,
                "running",
                `正在提交本批 ${ready.length} 条链接，等待官网回执…`,
              );
              sent = true;
              this.changed();
            },
            signal,
            () => {
              if (this.closed) throw new AppError("CLOSED", "工作空间已关闭。");
              signal.throwIfAborted();
              const message = platform.manualSubmission
                ? `已填好 ${ready.length} 条链接。请在官网点击“提交投稿”。`
                : platform.manualVerification !== true
                  ? `本批 ${ready.length} 条链接正在等待官网安全验证。请在打开的官网窗口完成验证，官网随后会继续提交。`
                  : platform.id === "hunhepan"
                    ? `已填好 ${ready.length} 条链接。混合盘只接收文件夹分享，请在官网点击“提交”并完成页面提示。`
                    : `已填好 ${ready.length} 条链接。请在官网完成验证并提交。`;
              this.db.transaction(() => {
                // A website may open its CAPTCHA only after the official submit
                // click. Keep that checkpoint durable until its outcome is known.
                if (!sent) {
                  for (const task of ready)
                    this.store.setTaskStatus(task.id, "waiting_verification");
                  this.db.run(
                    "UPDATE distribution_batches SET status='waiting_verification',message=? WHERE id=?",
                    message,
                    batchId,
                  );
                }
                this.store.state(platformId, "waiting_verification", message);
              });
              this.changed();
            },
            headed,
            items,
            mode,
          )
          .catch((error): DistributionSubmitResult => {
            if (!sent || signal.aborted) throw error;
            return {
              status: "uncertain" as const,
              message: "提交后未能取得官网回执，本批留待核对。",
              receipt: "",
            };
          });
        if (this.closed) return;
        const reachedBatchLimit = batchesSent === limits?.maxBatches;
        if (response.status === "rate_limited" && !response.results?.length) {
          this.store.finishBatch(batchId, ready, "ready", response.message);
          this.store.state(platformId, "paused", response.message);
          return;
        }
        if (
          (response.status === "accepted" || response.status === "per_link") &&
          !sent
        )
          throw new AppError(
            "DISTRIBUTION_CHECKPOINT",
            "平台未经过提交检查点，无法确认结果。",
          );
        const itemFailure =
          sent &&
          (response.status === "uncertain" || response.status === "rejected");
        let perLinkMessage: string | undefined;
        if (
          sent &&
          (response.status === "per_link" || response.results?.length)
        ) {
          const known = new Map(
            response.results?.map((result) => [result.link, result]),
          );
          const outcomes = new Map<string, DistributionTaskOutcome>();
          const retryTasks: DistributionTask[] = [];
          const count = retry?.count ?? 0;
          const limited = response.status === "rate_limited";
          const interrupted =
            response.status === "verification_required" ||
            response.status === "login_required"
              ? response.status
              : null;
          for (const [index, task] of ready.entries()) {
            const result = known.get(lines[index]);
            const canRetry =
              result?.status === "server_error" &&
              !platform.manualSubmission &&
              count < 2 &&
              !interrupted &&
              !limited;
            if (canRetry && !reachedBatchLimit) retryTasks.push(task);
            if (
              result?.status === "server_error" &&
              !canRetry &&
              !interrupted &&
              !limited
            )
              serverFailures++;
            outcomes.set(task.id, {
              status: canRetry || result?.status === "rate_limited"
                ? "ready"
                : result?.status === "accepted"
                  ? "submitted"
                  : result?.status === "rejected" ||
                      result?.status === "server_error"
                    ? "failed"
                    : "uncertain",
              message: canRetry
                ? reachedBatchLimit
                  ? `${result.message} 本轮已达到批次数，留待下次分发。`
                  : `${result.message} 将在 ${retrySeconds} 秒后进行第 ${count + 1}/2 次重试。`
                : result?.status === "server_error" && !platform.manualSubmission && !interrupted && !limited
                  ? `${result.message} 已重试 2 次。`
                  : (result?.message ??
                    "官网未返回此链接的最终结果，留待核对。"),
            });
          }
          const statuses = [...outcomes.values()].map(({ status }) => status);
          const summary = [
            [
              statuses.filter((status) => status === "submitted").length,
              "条已提交",
            ],
            [statuses.filter((status) => status === "failed").length, "条失败"],
            [
              statuses.filter((status) => status === "uncertain").length,
              "条待核对",
            ],
            reachedBatchLimit || limited
              ? [
                  statuses.filter((status) => status === "ready").length,
                  "条留待下次分发",
                ]
              : [retryTasks.length, `条将在 ${retrySeconds} 秒后重试`],
          ]
            .filter(([total]) => total)
            .map(([total, label]) => `${total} ${label}`)
            .join("，");
          const message = `本批${summary}。`;
          perLinkMessage = message;
          const status = statuses.includes("uncertain")
            ? "uncertain"
            : statuses.every((value) => value === statuses[0])
              ? statuses[0]
              : "partial";
          this.store.finishBatch(
            batchId,
            ready,
            status,
            message,
            response.receipt,
            outcomes,
          );
          if (limited) {
            this.store.state(platformId, "paused", response.message);
            return;
          }
          if (interrupted) {
            this.store.state(platformId, "blocked", response.message, {
              status: interrupted,
              message: response.message,
              checkedAt: now(),
            });
            return;
          }
          retry = retryTasks.length
            ? { tasks: retryTasks, count: count + 1 }
            : undefined;
          if (sample && !retry) {
            const outcome = outcomes.get(sample.id);
            const accepted = outcome?.status === "submitted";
            this.store.state(
              platformId,
              accepted ? "paused" : "blocked",
              accepted
                ? `试分发完成，${platform.name}已接收 1 条链接，等待收录。`
                : (outcome?.message ?? message),
            );
            return;
          }
          if (retry)
            delay = randomInt(
              retryRange.minSeconds * 1000,
              retryRange.maxSeconds * 1000 + 1,
            );
          this.store.state(platformId, "running", message);
          this.changed();
        } else if (sent && response.status === "server_error") {
          const count = retry?.count ?? 0;
          const canRetry = !platform.manualSubmission && count < 2;
          if (!canRetry) serverFailures += ready.length;
          const message = canRetry
            ? reachedBatchLimit
              ? `${response.message} 本轮已达到批次数，留待下次分发。`
              : `${response.message} 将在 ${retrySeconds} 秒后进行第 ${count + 1}/2 次重试。`
            : platform.manualSubmission
              ? response.message
              : `${response.message} 已重试 2 次，本批提交失败。`;
          this.store.finishBatch(
            batchId,
            ready,
            canRetry ? "ready" : "failed",
            message,
            response.receipt,
          );
          retry = canRetry && !reachedBatchLimit
            ? { tasks: ready, count: count + 1 }
            : undefined;
          if (retry)
            delay = randomInt(
              retryRange.minSeconds * 1000,
              retryRange.maxSeconds * 1000 + 1,
            );
          this.store.state(
            platformId,
            sample && !canRetry ? "blocked" : "running",
            message,
          );
          this.changed();
          if (sample && !canRetry) return;
        } else {
          const status =
            response.status === "accepted"
              ? "submitted"
              : response.notAccepted
                ? "ready"
                : [
                      "uncertain",
                      "verification_required",
                      "login_required",
                    ].includes(response.status)
                  ? sent
                    ? "uncertain"
                    : "ready"
                  : sent
                    ? "failed"
                    : "ready";
          this.store.finishBatch(
            batchId,
            ready,
            status,
            response.message,
            response.receipt,
          );
          const retryVerification =
            response.status === "verification_required" &&
            response.notAccepted &&
            platform.manualVerification;
          if (!retryVerification) retry = undefined;
          if (retryVerification) {
            this.store.state(
              platformId,
              "running",
              "本批验证码未通过，官网未接受投稿；正在准备重新打码…",
            );
          }
          if (itemFailure && !sample)
            this.store.state(
              platformId,
              "running",
              status === "uncertain"
                ? "本批结果待核对，继续处理其他链接。"
                : "本批投稿失败，继续处理其他链接。",
            );
          if (
            response.status !== "accepted" &&
            !retryVerification &&
            (!itemFailure || sample)
          ) {
            this.store.state(
              platformId,
              "blocked",
              response.message,
              response.status === "login_required"
                ? {
                    status: "login_required",
                    message: response.message,
                    checkedAt: now(),
                  }
                : response.status === "verification_required"
                  ? {
                      status: "verification_required",
                      message: response.message,
                      checkedAt: now(),
                    }
                  : undefined,
            );
            return;
          }
          this.changed();
        }
        if (sample && response.status === "accepted") {
          this.store.state(
            platformId,
            "paused",
            `试分发完成，${platform.name}已接收 1 条链接，等待收录。`,
          );
          return;
        }
        if (reachedBatchLimit) {
          const lastBatch = this.store.batches(platformId, 1).items[0];
          if (headed && platformId === "cuppaso")
            await wait(2500, undefined, { signal }).catch(() => {});
          if (this.closed) return;
          this.store.state(
            platformId,
            "paused",
            `已达到本轮 ${batchesSent} 批的上限。${lastBatch?.message ?? ""}`,
          );
          return lastBatch?.status === "uncertain"
            ? undefined
            : "reset-official-form";
        }
        if (
          !signal.aborted &&
          distributionRequiresManualSubmission(platform) &&
          !retry &&
          (response.status === "accepted" ||
            response.status === "server_error" ||
            response.status === "per_link" ||
            itemFailure)
        ) {
          const next = this.store.next(platformId, 1).length > 0;
          const restoreForm = !next && platform.manualSubmission &&
            this.store.batches(platformId, 1).items[0]?.status !== "uncertain";
          if (restoreForm) await wait(2500, undefined, { signal }).catch(() => {});
          if (this.closed) return;
          const result =
            platform.manualSubmission && perLinkMessage
              ? perLinkMessage
              : platform.submission === "assisted" || response.status === "per_link"
              ? response.message
              : response.status === "accepted"
                ? `官网已接收本批 ${ready.length} 条链接，等待收录。`
                : response.status === "server_error"
                  ? platform.manualSubmission
                    ? response.message
                    : `本批 ${ready.length} 条链接提交失败，已重试 2 次。`
                  : response.status === "uncertain"
                    ? `本批 ${ready.length} 条链接等待核对。`
                    : `本批 ${ready.length} 条链接提交失败。`;
          this.store.state(
            platformId,
            next ? "waiting_next_batch" : "completed",
            next ? `${result} 点击“下一批”继续。` : `${result} 本轮已结束。`,
          );
          return restoreForm ? "reset-official-form" : undefined;
        }
      } catch (error) {
        if (this.closed) return;
        const message = sent
          ? "提交请求结果未知，请先在官网核对本批记录，禁止自动重投。"
          : signal.aborted
            ? "已暂停，尚未发送的记录保留待分发。"
            : safeMessage(error);
        const outstanding = tasks.filter((task) =>
          [
            "preparing",
            "verifying",
            "waiting_verification",
            "submitting",
          ].includes(this.store.get(task.id).status),
        );
        this.store.finishBatch(
          batchId,
          outstanding,
          sent ? "uncertain" : "ready",
          message,
        );
        throw new AppError(
          sent ? "DISTRIBUTION_UNCERTAIN" : "DISTRIBUTION_STOPPED",
          message,
        );
      }
      signal.throwIfAborted();
      if (!retry && !this.store.next(platformId, 1).length) continue;
      await wait(delay, undefined, { signal });
    }
  }
}
