import type {
  DistributionPlatformId,
  DistributionPlatform,
  DistributionPlatformSummary,
  DistributionTask,
  DistributionStatus,
  DistributionReadiness,
  DistributionRunState,
  DistributionBatch,
  DistributionRecord,
  DistributionPage,
  DistributionRunSettings,
} from "../../shared/distribution";
import { qqqBatchCategoryKey } from "../../shared/distribution-qqq-categories";
import {
  distributionDefaultRunSettings,
  distributionIssueStatuses,
  distributionNoteLimit,
  distributionPlatform,
  distributionPlatforms,
  listedDistributionPlatforms,
  distributionRequiresManualSubmission,
  distributionRunSettingsInput,
} from "../../shared/distribution";
import { Database, id, now } from "../database";
import { AppError } from "../errors";
import { parseShare } from "../links";
import { shareSource, singleFileShareSql, type ShareSource } from "./sources";

export interface RunRow {
  platform_id: DistributionPlatformId;
  state: DistributionRunState;
  scan_kind: "copy" | "split" | "done";
  scan_cursor: number;
  copy_ceiling: number;
  split_ceiling: number;
  scanned: number;
  readiness: string | null;
  message: string;
  started_at: string | null;
  updated_at: string;
}
export interface DistributionTaskOutcome {
  status: DistributionStatus;
  message: string;
}
const taskColumns = `id,platform_id platformId,share_record_id shareRecordId,resource_id resourceId,
  copy_id copyId,split_item_id splitItemId,title,provider,share_url shareUrl,share_version shareVersion,
  status,message,batch_id batchId,submitted_at submittedAt,created_at createdAt,updated_at updatedAt`;
const unresolvedStatuses = "('uncertain','submitting')";
const noUnresolvedResource = `NOT EXISTS (
  SELECT 1 FROM distribution_task_sources incoming
  JOIN distribution_task_sources existing ON existing.platform_id=incoming.platform_id AND existing.resource_id=incoming.resource_id
  JOIN distribution_tasks prior ON prior.id=existing.task_id
  WHERE incoming.task_id=distribution_tasks.id AND prior.status IN ${unresolvedStatuses}
)`;
const qqqQueueCategory = `COALESCE((SELECT distribution_qqq_category_key(category, distribution_tasks.title, tags)
  FROM resources WHERE id=distribution_tasks.resource_id), '["其他","其他"]')`;
const defaultTrialProviders = ["quark", "baidu", "xunlei"];
const pending = new Set<DistributionStatus>([
  "ready",
  "blocked",
  "waiting_login",
  "waiting_rules",
]);

export class DistributionStore {
  private availability = new Map<string, boolean>();
  constructor(readonly db: Database) {
    db.db.function("distribution_qqq_category_key", { deterministic: true }, (category, title, tags) =>
      qqqBatchCategoryKey(String(category ?? ""), String(title ?? ""), String(tags ?? "[]")),
    );
  }
  beginChunk() {
    this.availability.clear();
  }
  private usableAlias(task: DistributionTask) {
    const cached = this.availability.get(task.id);
    if (cached !== undefined) return cached;
    let cursor = "";
    while (true) {
      const rows = this.db.all<{ share_record_id: string }>(
        "SELECT share_record_id FROM distribution_task_sources WHERE task_id=? AND active=1 AND share_record_id>? ORDER BY share_record_id LIMIT 100",
        task.id,
        cursor,
      );
      for (const row of rows) {
        const source = shareSource(this.db, row.share_record_id);
        if (!source?.eligible || !source.shareUrl) continue;
        try {
          if (parseShare(source.shareUrl).url === task.shareUrl) {
            this.availability.set(task.id, true);
            return true;
          }
        } catch {}
      }
      if (rows.length < 100) break;
      cursor = rows.at(-1)!.share_record_id;
    }
    this.availability.set(task.id, false);
    return false;
  }
  recover() {
    this.db.transaction(() => {
      const at = now();
      for (const platform of distributionPlatforms)
        this.db.run(
          "INSERT OR IGNORE INTO distribution_runs(platform_id,updated_at) VALUES(?,?)",
          platform.id,
          at,
        );
      this.db.run(
        "UPDATE distribution_tasks SET status='uncertain',message=?,updated_at=? WHERE status='submitting'",
        "程序中断时提交结果未知，请先核对官网回执，禁止自动重投。",
        at,
      );
      this.db.run(
        "UPDATE distribution_tasks SET status='ready',batch_id=NULL,updated_at=? WHERE status IN ('preparing','verifying','waiting_verification')",
        at,
      );
      this.skipHaisouMobileLinks(at);
      this.db.run(
        "UPDATE distribution_batches SET status='uncertain',message=?,completed_at=? WHERE status='submitting'",
        "程序中断，结果待核对。",
        at,
      );
      this.db.run(
        "UPDATE distribution_batches SET status='paused',completed_at=? WHERE status IN ('preparing','waiting_verification')",
        at,
      );
      this.db.run(
        "UPDATE distribution_runs SET state='paused',readiness=NULL,message=?,updated_at=? WHERE state IN ('running','scanning','pausing','ready','waiting_verification')",
        "程序已重启。请准备全库链接并检查登录后继续；不会自动开始远端投稿。",
        at,
      );
      this.db.run(
        "DELETE FROM distribution_attempts WHERE sent_at<strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')",
      );
    });
  }
  skipHaisouMobileLinks(at = now()) {
    this.db.run(
      `UPDATE distribution_tasks SET status='skipped',message=?,updated_at=?
       WHERE platform_id='haisou' AND provider='cmcc' AND accepted_at IS NULL
         AND status IN ('ready','blocked','waiting_login','waiting_rules','failed','rejected')`,
      "海搜已过滤这条移动云盘链接。",
      at,
    );
  }
  run(platformId: DistributionPlatformId): RunRow {
    return this.db.get<RunRow>(
      "SELECT * FROM distribution_runs WHERE platform_id=?",
      platformId,
    )!;
  }
  state(
    platformId: DistributionPlatformId,
    state: DistributionRunState,
    message: string,
    readiness?: DistributionReadiness | null,
  ) {
    this.run(platformId);
    if (readiness === undefined)
      this.db.run(
        "UPDATE distribution_runs SET state=?,message=?,updated_at=? WHERE platform_id=?",
        state,
        message,
        now(),
        platformId,
      );
    else
      this.db.run(
        "UPDATE distribution_runs SET state=?,message=?,readiness=?,updated_at=? WHERE platform_id=?",
        state,
        message,
        readiness ? JSON.stringify(readiness) : null,
        now(),
        platformId,
      );
  }
  runSettings(platformId: DistributionPlatformId): DistributionRunSettings {
    const defaults = distributionDefaultRunSettings(platformId);
    const saved = this.db.setting<unknown>(
      `distribution:run-settings:${platformId}`,
      null,
    );
    const settings = distributionRunSettingsInput.safeParse(saved).data ?? defaults;
    return distributionRequiresManualSubmission(distributionPlatform(platformId))
      ? { ...settings, headed: true }
      : settings;
  }
  saveRunSettings(
    platformId: DistributionPlatformId,
    settings: DistributionRunSettings,
  ) {
    const platform = distributionPlatform(platformId);
    const headed =
      platform.submission !== "api" &&
      (distributionRequiresManualSubmission(platform) || settings.headed);
    const value = { ...settings, headed };
    this.db.setSetting(`distribution:run-settings:${platformId}`, value);
    return value;
  }
  submittedAttempts(platformId: DistributionPlatformId, since: string, forProgress = false) {
    const filter = platformId === "yiso" && forProgress
      ? " AND EXISTS (SELECT 1 FROM distribution_tasks t WHERE t.id=distribution_attempts.task_id AND t.yiso_has_code=0)"
      : "";
    return this.db.get<{ n: number }>(
      `SELECT COUNT(*) n FROM distribution_attempts WHERE platform_id=? AND sent_at>=?${filter}`,
      platformId,
      since,
    )!.n;
  }
  acceptedSince(platformId: DistributionPlatformId, since: string) {
    return this.db.get<{ n: number }>(
      "SELECT COUNT(*) n FROM distribution_tasks WHERE platform_id=? AND accepted_at>=?",
      platformId,
      since,
    )!.n;
  }
  summary(): DistributionPlatformSummary[] {
    const since = new Date(Date.now() - 86400000).toISOString();
    return listedDistributionPlatforms.map((platform) => {
      const run = this.run(platform.id);
      const filter = platform.id === "yiso" ? " AND yiso_has_code=0" : "";
      const stages = this.db.all<{
        status: string;
        n: number;
        total: number;
        delivered: number;
      }>(
        `SELECT status, COUNT(*) n, COUNT(accepted_at) delivered,
          COUNT(CASE WHEN status NOT IN ('skipped','skipped_access','superseded')
            OR accepted_at IS NOT NULL THEN 1 END) total
         FROM distribution_tasks WHERE platform_id=?${filter} GROUP BY status`,
        platform.id,
      );
      const counts: Record<string, number> = Object.fromEntries(
        stages.map(({ status, n }) => [status, n]),
      );
      const settings = this.db.setting(`distribution:${platform.id}`, {
        alias: "",
        note: "",
      });
      const ready = counts.ready ?? 0;
      // Start at unresolved submissions. Only their resource associations can block a ready link.
      const held = ready
        ? this.db.get<{ n: number }>(
            `SELECT COUNT(DISTINCT queued.id) n
             FROM distribution_tasks prior
             JOIN distribution_task_sources existing ON existing.task_id=prior.id
             JOIN distribution_task_sources incoming ON incoming.platform_id=existing.platform_id
               AND incoming.resource_id=existing.resource_id
             JOIN distribution_tasks queued ON queued.id=incoming.task_id
             WHERE prior.platform_id=? AND prior.status IN ${unresolvedStatuses}
               AND queued.platform_id=prior.platform_id AND queued.status='ready'
               ${filter ? "AND queued.yiso_has_code=0" : ""}`,
            platform.id,
          )!.n
        : 0;
      return {
        platform,
        ...settings,
        settings: this.runSettings(platform.id),
        historyTotal: stages.reduce((sum, row) => sum + row.n, 0),
        total: stages.reduce((sum, row) => sum + row.total, 0),
        delivered: stages.reduce((sum, row) => sum + row.delivered, 0),
        pending: ready - held,
        published: counts.published ?? 0,
        submitted: counts.submitted ?? 0,
        processing: counts.processing ?? 0,
        reviewing: counts.reviewing ?? 0,
        failed: (counts.failed ?? 0) + (counts.rejected ?? 0),
        uncertain: counts.uncertain ?? 0,
        blocked:
          (counts.blocked ?? 0) +
          (counts.waiting_login ?? 0) +
          (counts.waiting_rules ?? 0),
        skipped: (counts.skipped ?? 0) + (counts.skipped_access ?? 0) + (counts.superseded ?? 0),
        active:
          (counts.preparing ?? 0) +
          (counts.verifying ?? 0) +
          (counts.submitting ?? 0) +
          (counts.waiting_verification ?? 0),
        resourceCount: this.db.get<{ n: number }>(
          `SELECT COUNT(DISTINCT resource_id) n FROM distribution_task_sources WHERE platform_id=?
            ${filter ? "AND EXISTS (SELECT 1 FROM distribution_tasks t WHERE t.id=distribution_task_sources.task_id AND t.yiso_has_code=0)" : ""}`,
          platform.id,
        )!.n,
        submittedToday: this.submittedAttempts(platform.id, since, true),
        readiness: run.readiness
          ? (JSON.parse(run.readiness) as DistributionReadiness)
          : null,
        run: {
          state: run.state,
          scanned: run.scanned,
          message: run.message,
          updatedAt: run.updated_at,
          startedAt: run.started_at,
        },
      };
    });
  }
  get(taskId: string) {
    const task = this.db.get<DistributionTask>(
      `SELECT ${taskColumns} FROM distribution_tasks WHERE id=?`,
      taskId,
    );
    if (!task) throw new AppError("NOT_FOUND", "分发记录不存在，请刷新列表。");
    return task;
  }
  findByShareKey(platformId: DistributionPlatformId, shareKey: string) {
    return this.db.get<DistributionTask>(
      `SELECT ${taskColumns} FROM distribution_tasks WHERE platform_id=? AND share_key=?`,
      platformId,
      shareKey,
    );
  }
  setTaskStatus(
    taskId: string,
    status: DistributionStatus,
    note = "",
    reference = "",
  ) {
    const at = now();
    const acceptedAt = ["submitted", "processing", "reviewing", "published"].includes(status)
      ? at
      : null;
    this.db.run(
      `UPDATE distribution_tasks SET status=?,message=?,updated_at=?,
       accepted_at=COALESCE(accepted_at,?),submitted_at=COALESCE(submitted_at,?),
       result_reference=COALESCE(NULLIF(?,''),result_reference) WHERE id=?`,
      status,
      distributionIssueStatuses.includes(status) ? note.trim().slice(0, distributionNoteLimit) : "",
      at,
      acceptedAt,
      acceptedAt,
      reference,
      taskId,
    );
  }
  sync(source: ShareSource, platformId: DistributionPlatformId) {
    const binding = this.db.get<{ task_id: string }>(
      "SELECT task_id FROM distribution_task_sources WHERE platform_id=? AND share_record_id=? AND active=1",
      platformId,
      source.shareRecordId,
    );
    if (!source.eligible || !source.shareUrl) {
      if (binding) {
        const task = this.get(binding.task_id);
        if (
          pending.has(task.status) &&
          task.status !== "blocked" &&
          !this.usableAlias(task)
        )
          this.setTaskStatus(
            task.id,
            "blocked",
            "该本人分享当前未就绪，未向平台提交。修复后重新准备全库链接。",
          );
      }
      return;
    }
    let share;
    try {
      share = parseShare(source.shareUrl);
    } catch {
      if (
        binding &&
        this.get(binding.task_id).status !== "blocked" &&
        pending.has(this.get(binding.task_id).status) &&
        !this.usableAlias(this.get(binding.task_id))
      )
        this.setTaskStatus(
          binding.task_id,
          "blocked",
          "本人分享地址无法识别，请先在资源库修复。",
        );
      return;
    }
    if (platformId === "haisou" && share.provider === "cmcc") return;
    const shareKey = `${share.provider}:${share.shareKey}`;
    if (binding) {
      const task = this.get(binding.task_id);
      if (task.shareUrl !== share.url) {
        if (
          [
            "uncertain",
            "submitting",
            "preparing",
            "verifying",
            "waiting_verification",
          ].includes(task.status)
        )
          return;
        // Preserve the historical association while moving the current source to its new URL.
        this.db.run(
          "UPDATE distribution_task_sources SET active=0 WHERE platform_id=? AND share_record_id=? AND active=1",
          platformId,
          source.shareRecordId,
        );
        if (
          !task.submittedAt &&
          !this.db.get(
            "SELECT 1 FROM distribution_task_sources WHERE task_id=? AND active=1 LIMIT 1",
            task.id,
          )
        )
          this.setTaskStatus(task.id, "superseded");
      } else {
        if (
          pending.has(task.status) ||
          ["failed", "rejected", "skipped_access"].includes(task.status)
        ) {
          if (source.shareRecordId === task.shareRecordId)
            this.db.run(
              "UPDATE distribution_tasks SET share_version=?,updated_at=? WHERE id=?",
              source.shareVersion,
              now(),
              task.id,
            );
          if (task.status === "blocked")
            this.setTaskStatus(task.id, "ready");
        }
        return;
      }
    }
    let task = this.db.get<{ id: string }>(
      "SELECT id FROM distribution_tasks WHERE platform_id=? AND share_key=?",
      platformId,
      shareKey,
    );
    if (!task) {
      const taskId = id("distribution"),
        at = now();
      this.db.run(
        `INSERT INTO distribution_tasks(id,platform_id,share_record_id,resource_id,copy_id,split_item_id,title,provider,share_key,share_url,share_version,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,'ready',?,?)`,
        taskId,
        platformId,
        source.shareRecordId,
        source.resourceId,
        source.copyId,
        source.splitItemId,
        source.title,
        source.provider,
        shareKey,
        share.url,
        source.shareVersion,
        at,
        at,
      );
      task = { id: taskId };
    }
    this.db.run(
      "INSERT INTO distribution_task_sources VALUES(?,?,?,?,?,?,1) ON CONFLICT(task_id,share_record_id) DO UPDATE SET active=1",
      platformId,
      source.shareRecordId,
      task.id,
      source.resourceId,
      source.copyId,
      source.splitItemId,
    );
    this.availability.set(task.id, true);
    const rebound = this.get(task.id);
    if (rebound.status === "superseded" && !rebound.submittedAt) {
      this.db.run(
        "UPDATE distribution_tasks SET share_version=? WHERE id=?",
        source.shareVersion,
        task.id,
      );
      this.setTaskStatus(task.id, "ready");
    }
  }
  list(input: {
    platformId: DistributionPlatformId;
    status: string;
    query: string;
    page: number;
  }): DistributionPage<DistributionRecord> {
    const clauses = ["platform_id=?"],
      values: (string | number)[] = [input.platformId];
    if (input.status === "skipped") {
      clauses.push("status IN ('skipped','skipped_access')");
    } else if (input.status !== "all") {
      clauses.push("status=?");
      values.push(input.status);
    }
    if (input.query.trim()) {
      clauses.push(
        "(title LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM distribution_task_sources s WHERE s.task_id=distribution_tasks.id AND (s.resource_id=? OR s.share_record_id=?)))",
      );
      values.push(
        `%${input.query.trim().replace(/[\\%_]/g, "\\$&")}%`,
        input.query.trim(),
        input.query.trim(),
      );
    }
    const where = clauses.join(" AND "),
      total = this.db.get<{ n: number }>(
        `SELECT COUNT(*) n FROM distribution_tasks WHERE ${where}`,
        ...values,
      )!.n;
    const pageSize = 20,
      page = Math.min(input.page, Math.max(1, Math.ceil(total / pageSize)));
    return {
      total,
      page,
      pageSize,
      items: this.db.all<DistributionRecord>(
        `SELECT id,title,provider,status,share_url shareUrl,updated_at updatedAt,message,
           COALESCE(NULLIF(result_reference,''), (SELECT receipt FROM distribution_batches WHERE id=distribution_tasks.batch_id),'') reference
         FROM distribution_tasks WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
        ...values,
        pageSize,
        (page - 1) * pageSize,
      ),
    };
  }
  yisoAccessPage(after: number) {
    return this.db.all<DistributionTask & { rowId: number; acceptedAt: string | null }>(
      `SELECT rowid rowId,accepted_at acceptedAt,${taskColumns} FROM distribution_tasks
       WHERE rowid>? AND platform_id='yiso'
       ORDER BY rowid LIMIT 250`,
      after,
    );
  }
  setYisoHasCode(taskId: string, hasCode: boolean) {
    this.db.run(
      "UPDATE distribution_tasks SET yiso_has_code=? WHERE platform_id='yiso' AND id=? AND yiso_has_code<>?",
      Number(hasCode), taskId, Number(hasCode),
    );
  }
  batches(
    platformId: DistributionPlatformId,
    page: number,
  ): DistributionPage<DistributionBatch> {
    const total = this.db.get<{ n: number }>(
      "SELECT COUNT(*) n FROM distribution_batches WHERE platform_id=?",
      platformId,
    )!.n;
    const pageSize = 20,
      actual = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
    return {
      total,
      page: actual,
      pageSize,
      items: this.db.all<DistributionBatch>(
        "SELECT id,status,item_count count,message,receipt,created_at createdAt FROM distribution_batches WHERE platform_id=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
        platformId,
        pageSize,
        (actual - 1) * pageSize,
      ),
    };
  }
  reconcileBatch(batchId: string | null) {
    if (!batchId) return;
    const unresolved = this.db.get<{ n: number }>(
      "SELECT COUNT(*) n FROM distribution_tasks WHERE batch_id=? AND status IN ('uncertain','submitting')",
      batchId,
    )!.n;
    if (!unresolved)
      this.db.run(
        "UPDATE distribution_batches SET status='checked',message=?,completed_at=? WHERE id=? AND status='uncertain'",
        "本批未知结果已逐条核对，实际结果见逐条分发记录。",
        now(),
        batchId,
      );
  }
  next(platformId: DistributionPlatformId, limit: number) {
    const ready = `platform_id=? AND status='ready' AND ${noUnresolvedResource}`;
    const category =
      platformId === "qqq" && limit > 1
        ? `AND (${qqqQueueCategory}) = (SELECT ${qqqQueueCategory} FROM distribution_tasks
           WHERE ${ready} ORDER BY created_at,id LIMIT 1)`
        : "";
    return this.db.all<DistributionTask>(
      `SELECT ${taskColumns} FROM distribution_tasks
       WHERE ${ready} ${category}
       ORDER BY created_at,id LIMIT ?`,
      ...(category ? [platformId, platformId] : [platformId]),
      limit,
    );
  }
  trialCandidates(
    platform: DistributionPlatform,
    limit: number,
    after?: Pick<DistributionTask, "createdAt" | "id">,
  ) {
    const supported = platform.supportedProviders ?? defaultTrialProviders;
    if (!supported.length) return [];
    const eligibleShare =
      platform.id === "hunhepan"
        ? `AND NOT (${singleFileShareSql("distribution_tasks.copy_id", "distribution_tasks.split_item_id")})`
        : "";
    return this.db.all<DistributionTask>(
      `SELECT ${taskColumns} FROM distribution_tasks
       WHERE platform_id=? AND status='ready' AND accepted_at IS NULL
         AND provider IN (${supported.map(() => "?").join(",")})
         ${eligibleShare}
         AND ${noUnresolvedResource}
         AND NOT EXISTS (
           SELECT 1 FROM distribution_task_sources incoming
           JOIN distribution_task_sources existing ON existing.platform_id=incoming.platform_id AND existing.resource_id=incoming.resource_id
           JOIN distribution_tasks prior ON prior.id=existing.task_id
           WHERE incoming.task_id=distribution_tasks.id
             AND ? AND incoming.split_item_id IS NULL AND existing.split_item_id IS NULL AND prior.accepted_at IS NOT NULL
         )
         ${after ? "AND (created_at,id)>(?,?)" : ""}
       ORDER BY created_at,id LIMIT ?`,
      platform.id,
      ...supported,
      platform.distinctResource ? 1 : 0,
      ...(after ? [after.createdAt, after.id] : []),
      limit,
    );
  }
  hasRetryableTrial(platform: DistributionPlatform) {
    const supported = platform.supportedProviders ?? defaultTrialProviders;
    return supported.length > 0 && !!this.db.get(
      `SELECT 1 FROM distribution_tasks
       WHERE platform_id=? AND status IN ('failed','rejected') AND accepted_at IS NULL
         AND provider IN (${supported.map(() => "?").join(",")})
         AND ${noUnresolvedResource}
       LIMIT 1`,
      platform.id,
      ...supported,
    );
  }
  resourceConflict(taskId: string, readyIds: string[]) {
    const current = readyIds.length
      ? ` OR prior.id IN (${readyIds.map(() => "?").join(",")})`
      : "";
    return !!this.db.get(
      `SELECT 1 FROM distribution_task_sources incoming
      JOIN distribution_task_sources existing ON existing.platform_id=incoming.platform_id AND existing.resource_id=incoming.resource_id AND existing.split_item_id IS NULL
      JOIN distribution_tasks prior ON prior.id=existing.task_id
      WHERE incoming.task_id=? AND incoming.split_item_id IS NULL AND existing.task_id!=incoming.task_id
      AND (prior.accepted_at IS NOT NULL${current}) LIMIT 1`,
      taskId,
      ...readyIds,
    );
  }
  createBatch(platformId: DistributionPlatformId, tasks: DistributionTask[]) {
    const batchId = id("distribution_batch");
    const at = now();
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO distribution_batches(id,platform_id,status,item_count,created_at) VALUES(?,?,'preparing',?,?)",
        batchId,
        platformId,
        tasks.length,
        at,
      );
      for (const task of tasks) {
        this.db.run(
          "UPDATE distribution_tasks SET batch_id=?,status='preparing',message='',updated_at=? WHERE id=?",
          batchId,
          at,
          task.id,
        );
      }
    });
    return batchId;
  }
  sent(batchId: string, tasks: DistributionTask[]) {
    const at = now();
    this.db.transaction(() => {
      if (tasks.length)
        this.db.run(
          "DELETE FROM distribution_attempts WHERE platform_id=? AND sent_at<strftime('%Y-%m-%dT%H:%M:%fZ',?,'-1 day')",
          tasks[0].platformId,
          at,
        );
      this.retainMembers(batchId, tasks);
      this.db.run(
        "UPDATE distribution_batches SET status='submitting',submitted_at=?,item_count=? WHERE id=?",
        at,
        tasks.length,
        batchId,
      );
      for (const task of tasks) {
        this.setTaskStatus(task.id, "submitting");
        this.db.run(
          "INSERT INTO distribution_attempts VALUES(?,?,?,?,?)",
          `${batchId}:${task.id}`,
          task.platformId,
          task.id,
          batchId,
          at,
        );
      }
    });
  }
  finishBatch(
    batchId: string,
    tasks: DistributionTask[],
    status: DistributionStatus | "partial",
    message: string,
    receipt = "",
    outcomes?: ReadonlyMap<string, DistributionTaskOutcome>,
  ) {
    const at = now();
    this.db.transaction(() => {
      this.retainMembers(batchId, tasks);
      this.db.run(
        "UPDATE distribution_batches SET status=?,message=?,receipt=?,completed_at=?,item_count=? WHERE id=?",
        status,
        message.trim().slice(0, distributionNoteLimit),
        receipt.slice(0, 500),
        at,
        tasks.length,
        batchId,
      );
      for (const task of tasks) {
        const outcome = outcomes?.get(task.id);
        const taskStatus =
          outcome?.status ?? (status === "partial" ? "uncertain" : status);
        this.setTaskStatus(
          task.id,
          taskStatus,
          outcome?.message ?? message,
        );
        if (
          [
            "submitted",
            "processing",
            "reviewing",
            "published",
            "uncertain",
          ].includes(taskStatus)
        )
          this.db.run(
            "UPDATE distribution_tasks SET submitted_at=COALESCE(submitted_at,?) WHERE id=?",
            at,
            task.id,
          );
      }
    });
  }
  private retainMembers(batchId: string, tasks: DistributionTask[]) {
    const selected = JSON.stringify(tasks.map((task) => task.id));
    this.db.run(
      "UPDATE distribution_tasks SET batch_id=NULL WHERE batch_id=? AND id NOT IN (SELECT value FROM json_each(?))",
      batchId,
      selected,
    );
  }
}
