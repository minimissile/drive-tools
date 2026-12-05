import { randomBytes, randomInt } from "node:crypto";
import {
  setImmediate as yieldToEventLoop,
  setTimeout as delay,
} from "node:timers/promises";
import type {
  ShareBackfillInterval,
  ShareBackfillRun,
  ShareBackfillScope,
} from "../shared/share-backfill";
import {
  shareBackfillIntervalInput,
  shareBackfillIntervalSeconds,
} from "../shared/share-backfill";
import type { RuntimeLogEntry } from "../shared/runtime-logs";
import { providerDriveName } from "../shared/providers";
import { shareCreationCapabilities } from "../shared/share-options";
import type { Account, ResourceCopy, RemoteFile } from "../shared/types";
import { id, now } from "./database";
import { locateResourceParent } from "./drive-resource-location";
import { AppError, ProviderHttpError, safeMessage } from "./errors";
import { parseShare } from "./links";
import type { DriveProvider, OwnShare } from "./providers/provider";
import type { Repository } from "./repository";
import { writeRuntimeLog } from "./runtime-log";
import type { SecretStore } from "./secrets";
import { saveReturnedSharePassphrase } from "./share-passphrases";

const kind = "share-backfill";
const cooldownKey = (accountId: string) => `${kind}:next:${accountId}`;
const retryKey = (accountId: string) => `${kind}:retry:${accountId}`;
const intervalKey = (accountId: string) => `${kind}:interval:${accountId}`;
const codeKey = (itemId: string) => `${kind}:code:${itemId}`;
type Status = ShareBackfillRun["status"];
type ItemState =
  | "pending"
  | "checking"
  | "sending"
  | "uncertain"
  | "reused"
  | "created"
  | "skipped"
  | "failed";
type Config = ShareBackfillScope & { ownerUid: string };
type Run = {
  id: string;
  status: Status;
  config: string;
  total: number;
  message: string;
};
type Item = { id: string; item_key: string; status: ItemState; data: string };
type ItemData = {
  copyId: string;
  title: string;
  manifest?: string;
  shareId?: string;
  checkedAbsent?: boolean;
};
type Lookup = Awaited<ReturnType<NonNullable<DriveProvider["ownShareLookup"]>>>;

interface Dependencies {
  repo: Repository;
  secrets: SecretStore;
  authenticated<T>(
    id: string,
    action: (account: Account, provider: DriveProvider) => Promise<T>,
  ): Promise<T>;
  assertIdle(accountId: string): void;
  assertMutable(resourceId: string): void;
  afterSaved(copyId: string): Promise<void>;
  changed(): void;
  clock?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const manifest = (files: RemoteFile[]) =>
  JSON.stringify(
    files
      .map((file) => [file.id, file.name, file.isDirectory, file.size])
      .sort(),
  );
const latestCheckInvalid = `EXISTS(SELECT 1 FROM share_checks s WHERE s.copy_id=c.id
  AND s.status='invalid' AND s.checked_at>=c.share_verified_at)`;
const verified = `c.status='ready' AND c.verified_at IS NOT NULL AND c.share_verified_at IS NOT NULL
  AND c.share_id IS NOT NULL AND c.share_url IS NOT NULL AND c.share_owner_uid=c.owner_uid
  AND c.owner_uid=a.uid AND a.enabled=1 AND NOT ${latestCheckInvalid}`;
const rateLimited = (error: unknown) =>
  (error instanceof ProviderHttpError && error.status === 429) ||
  (error instanceof AppError && error.code === "RATE_LIMITED") ||
  /HTTP 429|限流|频繁|分享.*上限|too many requests|rate limit/i.test(
    safeMessage(error),
  );
const contentRestricted = (error: unknown) =>
  error instanceof AppError && error.code === "SHARE_CONTENT_RESTRICTED";
const restrictedMessage = "网盘判定此分享涉及受限内容，已跳过。";
const imageExtension =
  /\.(?:apng|avif|bmp|dng|gif|heic|heif|ico|jpe?g|jfif|jxl|png|psd|raw|svgz?|tiff?|webp)$/i;
const chineseCharacter = /\p{Script=Han}/u;

function fileSkipReason(files: RemoteFile[]) {
  if (
    files.some(
      (file) => !file.isDirectory && imageExtension.test(file.name.trimEnd()),
    )
  )
    return "包含图片文件，已跳过。";
  if (files.some((file) => !chineseCharacter.test(file.name)))
    return "文件名没有中文，已跳过。";
}

const accountBlocked = (error: unknown) =>
  error instanceof AppError &&
  [
    "AUTH_EXPIRED",
    "USER_ACTION_REQUIRED",
    "ACCOUNT_UID_MISMATCH",
    "QUOTA_EXCEEDED",
    "ACTIVE_JOBS",
    "INCOMPLETE_SHARE_HISTORY",
    "INCOMPLETE_LIST",
    "TOO_MANY_SHARES",
    "RECOVER_SHARE_MANUALLY",
    "REMOTE_SCHEMA_CHANGED",
    "ENCRYPTION_UNAVAILABLE",
    "SHARE_CREATION_PENDING",
  ].includes(error.code);
const retryAfter = (error: unknown) => {
  const value =
    error instanceof ProviderHttpError
      ? error.retryAfterMs
      : error instanceof AppError
        ? error.details?.retryAfterMs
        : null;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
};

export class ShareBackfill {
  private active = new Map<string, AbortController>();
  private closed = false;
  constructor(private d: Dependencies) {
    this.db.transaction(() => {
      this.db.run(
        "UPDATE operation_items SET status=CASE status WHEN 'sending' THEN 'uncertain' ELSE 'pending' END WHERE status IN ('checking','sending') AND run_id IN (SELECT id FROM operation_runs WHERE kind=?)",
        kind,
      );
      this.db.run(
        "UPDATE operation_runs SET status=CASE WHEN EXISTS(SELECT 1 FROM operation_items i WHERE i.run_id=operation_runs.id AND i.status='uncertain') THEN 'blocked' ELSE 'paused' END,message='上次任务中断，请核对进度后继续。' WHERE kind=? AND status IN ('running','pausing')",
        kind,
      );
    });
  }
  private get db() {
    return this.d.repo.db;
  }
  get isBusy() {
    return this.active.size > 0;
  }
  busyAccount(accountId: string) {
    return this.active.has(accountId);
  }
  private time() {
    return this.d.clock?.() ?? Date.now();
  }
  private config(run: Run) {
    return JSON.parse(run.config) as Config;
  }
  private itemData(item: Item) {
    return JSON.parse(item.data) as ItemData;
  }
  private account(accountId: string) {
    const account = this.d.repo.getAccount(accountId);
    if (!shareCreationCapabilities[account.provider].supported)
      throw new AppError("UNSUPPORTED", "当前网盘不支持创建分享。");
    if (!account.enabled || !account.uid)
      throw new AppError("AUTH_EXPIRED", "请先启用并核验该网盘账号。");
    return account;
  }
  private owner(run: Run) {
    const config = this.config(run);
    const account = this.account(config.accountId);
    if (account.uid !== config.ownerUid)
      throw new AppError(
        "ACCOUNT_UID_MISMATCH",
        "请登录创建任务时的原网盘账号。",
      );
    return account;
  }
  private latest(accountId: string) {
    return this.db.get<Run>(
      "SELECT id,status,config,total,message FROM operation_runs WHERE kind=? AND json_extract(config,'$.accountId')=? ORDER BY rowid DESC LIMIT 1",
      kind,
      accountId,
    );
  }
  private run(runId: string) {
    const run = this.db.get<Run>(
      "SELECT id,status,config,total,message FROM operation_runs WHERE id=? AND kind=?",
      runId,
      kind,
    );
    if (!run) throw new AppError("NOT_FOUND", "找不到此补录任务。");
    this.owner(run);
    return run;
  }
  private scan({ accountId, category }: ShareBackfillScope) {
    const account = this.account(accountId);
    const rows = this.db.all<{
      resourceId: string;
      copyId: string | null;
      title: string;
      existing: number;
      skipped: number;
    }>(
      `WITH skipped AS (
        SELECT DISTINCT i.item_key FROM operation_runs run JOIN operation_items i ON i.run_id=run.id
        WHERE run.kind=? AND json_extract(run.config,'$.accountId')=? AND i.status='skipped'
      )
      SELECT r.id AS resourceId, r.title, skipped.item_key IS NOT NULL AS skipped,
        (SELECT c.id FROM copies c WHERE c.resource_id=r.id AND c.account_id=? AND c.owner_uid=?
          AND c.status IN ('recorded','ready') AND c.verified_at IS NOT NULL AND json_array_length(c.files)>0
          ORDER BY c.verified_at DESC,c.id LIMIT 1) AS copyId,
        EXISTS(SELECT 1 FROM copies c JOIN accounts a ON a.id=c.account_id
          WHERE c.resource_id=r.id AND c.account_id=? AND ${verified}) AS existing
      FROM resources r LEFT JOIN skipped ON skipped.item_key=r.id
      WHERE EXISTS(SELECT 1 FROM copies c WHERE c.resource_id=r.id AND c.account_id=?)
        AND (? IS NULL OR r.category=?) ORDER BY r.created_at,r.id`,
      kind,
      accountId,
      accountId,
      account.uid,
      accountId,
      accountId,
      category ?? null,
      category ?? null,
    );
    const pending = rows.filter(
      (row) => !row.existing && !row.skipped && row.copyId !== null,
    );
    const existing = rows.filter((row) => row.existing).length;
    const skipped = rows.filter((row) => !row.existing && row.skipped).length;
    return {
      account,
      pending,
      counts: {
        existing,
        pending: pending.length,
        unavailable: rows.length - existing - pending.length - skipped,
        skipped,
      },
    };
  }
  preview(scope: ShareBackfillScope) {
    return this.scan(scope).counts;
  }
  current(accountId: string) {
    this.account(accountId);
    const run = this.latest(accountId);
    return run &&
      this.config(run).ownerUid === this.d.repo.getAccount(accountId).uid
      ? this.view(run)
      : null;
  }
  private item(run: Run, states: string) {
    return this.db.get<Item>(
      `SELECT id,item_key,status,data FROM operation_items WHERE run_id=? AND status IN (${states}) ORDER BY rowid LIMIT 1`,
      run.id,
    );
  }
  private cooldown(accountId: string) {
    return Math.max(
      this.db.setting(cooldownKey(accountId), 0),
      this.db.setting(retryKey(accountId), 0),
    );
  }
  interval(accountId: string): ShareBackfillInterval {
    this.account(accountId);
    const saved = shareBackfillIntervalInput.safeParse(
      this.db.setting(intervalKey(accountId), shareBackfillIntervalSeconds),
    );
    return saved.success ? saved.data : shareBackfillIntervalSeconds;
  }
  saveInterval(accountId: string, interval: ShareBackfillInterval) {
    const current = this.interval(accountId);
    if (current.min !== interval.min || current.max !== interval.max) {
      this.db.setSetting(intervalKey(accountId), interval);
      this.d.changed();
    }
    return interval;
  }
  private async waitUntil(at: number, signal: AbortSignal) {
    while (at > this.time()) {
      const remaining = Math.min(at - this.time(), 2_147_483_647);
      await (this.d.wait?.(remaining, signal) ??
        delay(remaining, undefined, { signal }));
    }
  }
  private recordRetry(accountId: string, error: unknown) {
    const waiting = retryAfter(error);
    if (waiting)
      this.db.setSetting(
        retryKey(accountId),
        Math.max(
          this.db.setting(retryKey(accountId), 0),
          this.time() + waiting,
        ),
      );
  }
  private view(run: Run): ShareBackfillRun {
    const { accountId, category } = this.config(run);
    const counts = new Map(
      this.db
        .all<{ status: ItemState; n: number }>(
          "SELECT status,count(*) n FROM operation_items WHERE run_id=? GROUP BY status",
          run.id,
        )
        .map((row) => [row.status, row.n]),
    );
    const item = this.item(run, "'checking','sending','uncertain'");
    const data = item && this.itemData(item);
    const logs = this.db.all<Omit<RuntimeLogEntry, "details">>(
      "SELECT id,domain,level,event,message,account_id AS accountId,task_id AS taskId,created_at AS createdAt FROM runtime_logs WHERE domain=? AND account_id=? AND task_id=? ORDER BY id DESC LIMIT 100",
      kind,
      accountId,
      run.id,
    );
    const nextCreateAt = this.cooldown(accountId);
    return {
      id: run.id,
      status: run.status,
      category,
      total: run.total,
      message: run.message,
      pending: (counts.get("pending") ?? 0) + Number(!!item),
      reused: counts.get("reused") ?? 0,
      created: counts.get("created") ?? 0,
      failed: counts.get("failed") ?? 0,
      skipped: counts.get("skipped") ?? 0,
      nextCreateAt: nextCreateAt > this.time() ? nextCreateAt : null,
      current:
        item && data
          ? {
              id: item.id,
              title: data.title,
              state: item.status as "checking" | "sending" | "uncertain",
              canConfirmAbsent: !!data.checkedAbsent && !data.shareId,
            }
          : null,
      logs: logs.map((entry) => ({ ...entry, details: {} })),
    };
  }
  private status(run: Run, status: Status, message = "") {
    this.db.run(
      "UPDATE operation_runs SET status=?,message=?,updated_at=? WHERE id=?",
      status,
      message,
      now(),
      run.id,
    );
  }
  private saveItem(item: Item, status: ItemState, data: ItemData) {
    this.db.run(
      "UPDATE operation_items SET status=?,data=? WHERE id=?",
      status,
      JSON.stringify(data),
      item.id,
    );
    item.status = status;
    item.data = JSON.stringify(data);
  }
  private log(
    run: Run,
    message: string,
    level: RuntimeLogEntry["level"] = "info",
  ) {
    writeRuntimeLog(this.db, kind, {
      level,
      event: kind,
      message,
      accountId: this.config(run).accountId,
      taskId: run.id,
    });
  }
  start(scope: ShareBackfillScope) {
    const { account, pending } = this.scan(scope);
    const current = this.latest(account.id);
    if (
      this.active.has(account.id) ||
      (current &&
        this.config(current).ownerUid === account.uid &&
        current.status !== "completed")
    )
      throw new AppError(
        "ACTIVE_JOBS",
        "该账号已有未完成的补录任务，请继续原任务。",
      );
    if (!pending.length)
      throw new AppError("NOTHING_TO_DO", "所选范围没有待补录的本人资源。");
    this.d.assertIdle(account.id);
    const runId = id(kind);
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO operation_runs(id,kind,title,status,config,total,created_at,updated_at) VALUES(?,?,?,'running',?,?,?,?)",
        runId,
        kind,
        "批量补录分享",
        JSON.stringify({ ...scope, ownerUid: account.uid }),
        pending.length,
        now(),
        now(),
      );
      const insert = this.db.db.prepare(
        "INSERT INTO operation_items(id,run_id,item_key,status,data) VALUES(?,?,?,'pending',?)",
      );
      for (const row of pending)
        insert.run(
          id("share_item"),
          runId,
          row.resourceId,
          JSON.stringify({ copyId: row.copyId, title: row.title }),
        );
      this.log(this.run(runId), `开始补录 ${pending.length} 项资源。`);
    });
    this.launch(this.run(runId));
    return this.view(this.run(runId));
  }
  pause(runId: string) {
    const run = this.run(runId),
      accountId = this.config(run).accountId;
    if (run.status === "running") {
      this.status(run, "pausing", "正在暂停，已提交的建链会先核对结果。");
      this.active.get(accountId)?.abort();
      this.d.changed();
    }
    return this.view(this.run(runId));
  }
  resume(runId: string) {
    const run = this.run(runId),
      accountId = this.config(run).accountId;
    if (
      ["running", "pausing", "completed"].includes(run.status) ||
      this.active.has(accountId)
    )
      throw new AppError("ACTIVE_JOBS", "此任务当前无法继续。");
    if (this.item(run, "'uncertain','sending'"))
      throw new AppError("SHARE_CREATION_PENDING", "请先核对上次建链结果。");
    this.d.assertIdle(accountId);
    this.status(run, "running");
    this.log(run, "继续补录剩余资源。");
    this.launch(run);
    return this.view(this.run(runId));
  }
  private launch(run: Run) {
    const accountId = this.config(run).accountId;
    const controller = new AbortController();
    this.active.set(accountId, controller);
    this.d.changed();
    void this.execute(run, controller.signal)
      .catch((error: unknown) => {
        if (this.closed) return;
        const message = safeMessage(error);
        this.status(run, "blocked", message);
        this.log(run, message, "error");
      })
      .finally(() => {
        this.active.delete(accountId);
        if (!this.closed) this.d.changed();
      });
  }
  private existing(resourceId: string, accountId: string) {
    return this.db.get<{ shareId: string; shareUrl: string }>(
      `SELECT c.share_id AS shareId,c.share_url AS shareUrl FROM copies c JOIN accounts a ON a.id=c.account_id WHERE c.resource_id=? AND c.account_id=? AND ${verified} LIMIT 1`,
      resourceId,
      accountId,
    );
  }
  private target(run: Run, item: Item, data: ItemData): ResourceCopy {
    const copy = this.d.repo.getCopy(data.copyId),
      owner = this.owner(run);
    this.d.assertMutable(item.item_key);
    if (
      copy.resourceId !== item.item_key ||
      copy.accountId !== owner.id ||
      copy.ownerUid !== owner.uid ||
      !copy.verifiedAt ||
      !copy.files.length ||
      (data.manifest && manifest(copy.files) !== data.manifest)
    )
      throw new AppError(
        "FILES_CHANGED",
        "资源归属或文件清单已变化，请核对原资源。",
      );
    return copy;
  }
  private async shareLookup(
    account: Account,
    provider: DriveProvider,
    signal?: AbortSignal,
  ): Promise<Lookup> {
    if (provider.ownShareLookup)
      return provider.ownShareLookup(account, signal);
    return async (files) => {
      signal?.throwIfAborted();
      return provider.findOwnShare(account, files, { complete: true });
    };
  }
  private async recoverShare(
    account: Account,
    provider: DriveProvider,
    item: Item,
    data: ItemData,
    files: RemoteFile[],
    signal: AbortSignal,
  ) {
    if (!data.shareId || provider.ownShareLookup) {
      const lookup = await this.shareLookup(account, provider, signal);
      return lookup(files, data.shareId);
    }
    const code = (await this.d.secrets.get(codeKey(item.id))) ?? "";
    const options = {
      expiresInDays: 0,
      ...(shareCreationCapabilities[account.provider].extractionCode.mode ===
      "custom"
        ? { extractionCode: code }
        : {}),
    };
    const share = await provider.readCreatedShare?.(
      account,
      data.shareId,
      options,
      code,
    );
    if (
      share?.id !== data.shareId ||
      share.ownerUid !== account.uid ||
      !(await provider.verifyShareWithOptions?.(
        account,
        share.id,
        files,
        options,
        share.code,
      ))
    )
      return null;
    return share;
  }
  private assertNoOtherSubmission(run: Run, item: Item) {
    const other = this.db.get<{ status: ItemState }>(
      `SELECT i.status FROM operation_items i JOIN operation_runs r ON r.id=i.run_id
      WHERE r.kind=? AND json_extract(r.config,'$.accountId')=? AND i.item_key=? AND i.id<>? AND i.status IN ('sending','uncertain','skipped') LIMIT 1`,
      kind,
      this.config(run).accountId,
      item.item_key,
      item.id,
    );
    if (other?.status === "skipped")
      throw new AppError(
        "SHARE_BACKFILL_SKIPPED",
        "此资源已从自动补录中跳过。",
      );
    if (other)
      throw new AppError(
        "SHARE_CREATION_PENDING",
        "此资源在另一批次有待核对的建链，请先处理原任务。",
      );
  }
  private async archive(
    run: Run,
    item: Item,
    data: ItemData,
    share: OwnShare,
    state: "reused" | "created",
  ) {
    this.assertNoOtherSubmission(run, item);
    const copy = this.target(run, item, data);
    const parsed = parseShare(share.url, share.code);
    const { provider } = this.owner(run);
    if (
      share.ownerUid !== copy.ownerUid ||
      parsed.provider !== provider ||
      !share.id
    )
      throw new AppError(
        "OWNERSHIP_UNVERIFIED",
        "分享与当前资源的本人账号不一致。",
      );
    const useExisting = () => {
      const existing = this.existing(item.item_key, copy.accountId);
      if (!existing) return false;
      if (
        state === "created" &&
        (existing.shareId !== share.id || existing.shareUrl !== parsed.url)
      )
        throw new AppError(
          "SHARE_ALREADY_ASSIGNED",
          "此资源已有另一条分享，请核对本次建链结果。",
          true,
        );
      this.saveItem(item, state, data);
      this.log(run, `已有可用分享 · ${data.title}`);
      return true;
    };
    if (useExisting()) return;
    const temporaryCode = codeKey(item.id);
    await this.d.secrets.set(temporaryCode, parsed.code, {
      preserveEmpty: true,
    });
    if (this.closed) throw new Error("补录服务已停止。");
    this.db.transaction(() => {
      this.assertNoOtherSubmission(run, item);
      this.target(run, item, data);
      if (useExisting()) return;
      if (
        this.db.get(
          "SELECT 1 FROM copies WHERE share_url=? AND resource_id<>? LIMIT 1",
          parsed.url,
          item.item_key,
        )
      )
        throw new AppError(
          "SHARE_ALREADY_ASSIGNED",
          "该分享已关联其他资源，请人工核对。",
        );
      const timestamp = now();
      this.db.run(
        "UPDATE copies SET status='ready',share_id=?,share_url=?,share_owner_uid=?,share_version=share_version+1,share_verified_at=?,error=NULL,updated_at=? WHERE id=?",
        share.id,
        parsed.url,
        share.ownerUid,
        timestamp,
        timestamp,
        copy.id,
      );
      this.db.run(
        "INSERT INTO share_checks(copy_id,status,checked_at,message) VALUES(?,'valid',?,'已核验本人分享。') ON CONFLICT(copy_id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,message=excluded.message",
        copy.id,
        timestamp,
      );
      this.db.run(
        "INSERT INTO secrets(key,value) SELECT ?,value FROM secrets WHERE key=? ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        `share:${copy.id}`,
        temporaryCode,
      );
      this.d.secrets.remove(temporaryCode);
      this.saveItem(item, state, data);
      this.log(
        run,
        `${state === "created" ? "已创建并补录" : "已复用"} · ${data.title}`,
      );
    });
    try {
      await saveReturnedSharePassphrase(
        this.d.secrets,
        {
          key: `share-passphrase:copy:${copy.id}`,
          provider,
          accountId: copy.accountId,
          ownerUid: share.ownerUid,
          shareId: share.id,
          url: parsed.url,
          code: parsed.code,
        },
        share,
      );
      if (!this.closed) await this.d.afterSaved(copy.id);
    } catch {
      if (!this.closed)
        this.log(
          run,
          `${data.title} · 分享已保存，口令或知识库同步需检查。`,
          "warning",
        );
    }
  }
  private markSkipped(
    run: Run,
    item: Item,
    data: ItemData,
    message: string,
    pauseMessage?: string,
  ) {
    this.db.transaction(() => {
      this.saveItem(item, "skipped", { ...data, checkedAbsent: false });
      this.db.run(
        "UPDATE operation_runs SET done=done+1,updated_at=? WHERE id=?",
        now(),
        run.id,
      );
      this.log(run, `${data.title} · ${message}`, "warning");
      if (pauseMessage) this.status(run, "paused", pauseMessage);
    });
  }
  skip(runId: string, itemId: string) {
    const run = this.run(runId);
    const item = this.item(run, "'uncertain'");
    if (
      run.status !== "blocked" ||
      item?.id !== itemId ||
      this.active.has(this.config(run).accountId)
    )
      throw new AppError(
        "SHARE_BACKFILL_CHANGED",
        "待核对资源已变化，请刷新任务。",
      );
    this.markSkipped(
      run,
      item,
      this.itemData(item),
      "已手动跳过，保留原分享核对记录。",
      "已跳过此资源，可以继续补录。",
    );
    this.d.changed();
    return this.view(this.run(runId));
  }
  private async execute(run: Run, signal: AbortSignal) {
    const { accountId } = this.config(run);
    const { provider: drive } = this.owner(run);
    let lookup: Lookup | undefined;
    let skippedSinceYield = 0;
    while (!signal.aborted && !this.closed) {
      this.owner(run);
      const item = this.item(run, "'pending'");
      if (!item) {
        this.status(run, "completed", "本批补录已处理完毕。");
        this.log(run, "本批补录已处理完毕。");
        return;
      }
      const data = this.itemData(item);
      try {
        const skipReason = fileSkipReason(this.target(run, item, data).files);
        if (skipReason) {
          this.markSkipped(run, item, data, skipReason);
          if (++skippedSinceYield === 100) {
            skippedSinceYield = 0;
            await yieldToEventLoop();
          }
          continue;
        }
        this.saveItem(item, "checking", data);
        this.d.changed();
        await this.waitUntil(this.db.setting(retryKey(accountId), 0), signal);
        if (signal.aborted || this.closed) break;
        this.d.assertIdle(accountId);
        await this.d.authenticated(accountId, async (account, provider) => {
          if (signal.aborted || this.closed) return;
          const copy = this.target(run, item, data);
          if (account.uid !== copy.ownerUid)
            throw new AppError("ACCOUNT_UID_MISMATCH", "请登录原网盘账号。");
          if (this.existing(item.item_key, accountId)) {
            this.saveItem(item, "reused", data);
            this.log(run, `已有可用分享 · ${data.title}`);
            return;
          }
          this.assertNoOtherSubmission(run, item);
          data.manifest = manifest(copy.files);
          lookup ??= await this.shareLookup(account, provider, signal);
          const prior = await lookup(copy.files);
          if (signal.aborted || this.closed) return;
          if (prior) await this.archive(run, item, data, prior, "reused");
        });
        if (signal.aborted || this.closed) break;
        if (item.status !== "checking") continue;
        await this.waitUntil(this.cooldown(accountId), signal);
        if (signal.aborted || this.closed) break;
        this.d.assertIdle(accountId);
        await this.d.authenticated(accountId, async (account, provider) => {
          if (signal.aborted || this.closed) return;
          const copy = this.target(run, item, data);
          if (account.uid !== copy.ownerUid)
            throw new AppError("ACCOUNT_UID_MISMATCH", "请登录原网盘账号。");
          if (this.existing(item.item_key, accountId)) {
            this.saveItem(item, "reused", data);
            return;
          }
          if (!provider.createShareWithOptions)
            throw new AppError("UNSUPPORTED", "当前账号不支持创建分享。");
          const directory = await locateResourceParent(account, provider, copy);
          const files = copy.files.map((expected) =>
            directory.files.find(
              (file) =>
                file.id === expected.id &&
                file.name === expected.name &&
                file.isDirectory === expected.isDirectory &&
                (file.isDirectory ||
                  expected.size == null ||
                  expected.size === file.size),
            ),
          );
          if (files.some((file) => !file))
            throw new AppError(
              "FILES_CHANGED",
              "资源文件已变化，请核对原目录。",
            );
          if (signal.aborted || this.closed) return;
          this.target(run, item, data);
          this.d.assertIdle(accountId);
          const code =
            shareCreationCapabilities[drive].extractionCode.mode === "custom"
              ? randomBytes(2).toString("hex")
              : undefined;
          if (code) await this.d.secrets.set(codeKey(item.id), code);
          if (signal.aborted || this.closed) return;
          this.target(run, item, data);
          if (this.existing(item.item_key, accountId)) {
            this.saveItem(item, "reused", data);
            return;
          }
          const { min, max } = this.interval(accountId);
          const interval = randomInt(min, max + 1) * 1000;
          this.db.transaction(() => {
            this.assertNoOtherSubmission(run, item);
            this.saveItem(item, "sending", data);
            this.db.setSetting(cooldownKey(accountId), this.time() + interval);
          });
          this.d.changed();
          try {
            const share = await provider.createShareWithOptions(
              account,
              files as RemoteFile[],
              data.title,
              { expiresInDays: 0, ...(code ? { extractionCode: code } : {}) },
              async (returned) => {
                if (
                  this.closed ||
                  returned.ownerUid !== account.uid ||
                  !returned.id
                )
                  return;
                data.shareId = returned.id;
                this.saveItem(item, "sending", data);
                if (returned.code)
                  await this.d.secrets.set(codeKey(item.id), returned.code);
              },
            );
            if (this.closed) return;
            data.shareId = share.id;
            this.saveItem(item, "sending", data);
            if (code && share.code !== code)
              throw new AppError(
                "SHARE_CODE_UNAVAILABLE",
                "分享已返回，提取码待核对。",
                true,
              );
            await this.archive(run, item, data, share, "created");
          } finally {
            if (!this.closed)
              this.db.setSetting(
                cooldownKey(accountId),
                this.time() + interval,
              );
          }
        });
      } catch (error) {
        if (this.closed) return;
        if (
          contentRestricted(error) ||
          (error instanceof AppError && error.code === "SHARE_BACKFILL_SKIPPED")
        ) {
          this.markSkipped(
            run,
            item,
            data,
            contentRestricted(error) ? restrictedMessage : safeMessage(error),
          );
          continue;
        }
        const limited = rateLimited(error);
        this.recordRetry(accountId, error);
        const rejected =
          !data.shareId &&
          error instanceof AppError &&
          !error.uncertain &&
          (accountBlocked(error) || limited);
        const uncertain = item.status === "sending" && !rejected;
        if (uncertain || limited || accountBlocked(error)) {
          this.saveItem(item, uncertain ? "uncertain" : "pending", data);
          const message = limited
            ? `${providerDriveName(drive)}限制了请求，已暂停此账号。`
            : uncertain
              ? "建链结果待核对，已暂停此账号。"
              : safeMessage(error);
          this.status(run, "blocked", message);
          this.log(run, `${data.title} · ${message}`, "warning");
          return;
        }
        if (signal.aborted) break;
        this.saveItem(item, "failed", data);
        this.log(run, `${data.title} · ${safeMessage(error)}`, "warning");
      } finally {
        if (!this.closed) {
          if (["reused", "created", "failed"].includes(item.status))
            this.db.run(
              "UPDATE operation_runs SET done=done+1,updated_at=? WHERE id=?",
              now(),
              run.id,
            );
          if (signal.aborted && item.status === "checking")
            this.saveItem(item, "pending", data);
          this.d.changed();
        }
      }
    }
    if (!this.closed) {
      this.status(run, "paused", "已暂停，补录进度已保存。");
      this.log(run, "已暂停补录。");
    }
  }
  async recheck(runId: string) {
    const run = this.run(runId),
      { accountId } = this.config(run);
    const item = this.item(run, "'uncertain'");
    if (!item || this.active.has(accountId))
      throw new AppError("ACTIVE_JOBS", "没有可核对的建链结果。");
    if (this.db.setting(retryKey(accountId), 0) > this.time())
      throw new AppError("RATE_LIMITED", "网盘请求仍在冷却，请稍后核对。");
    this.d.assertIdle(accountId);
    const controller = new AbortController();
    this.active.set(accountId, controller);
    const data = this.itemData(item);
    this.saveItem(item, "uncertain", { ...data, checkedAbsent: false });
    try {
      await this.d.authenticated(accountId, async (account, provider) => {
        const copy = this.target(run, item, data);
        if (account.uid !== copy.ownerUid)
          throw new AppError("ACCOUNT_UID_MISMATCH", "请登录原网盘账号。");
        const share = await this.recoverShare(
          account,
          provider,
          item,
          data,
          copy.files,
          controller.signal,
        );
        if (this.closed) return;
        if (!share) {
          this.saveItem(item, "uncertain", {
            ...data,
            checkedAbsent: !data.shareId,
          });
          this.status(
            run,
            "blocked",
            `分享历史中尚未核对到原结果，请在${providerDriveName(account.provider)}官网确认。`,
          );
          this.log(run, `${data.title} · 尚未核对到原结果。`, "warning");
          return;
        }
        await this.archive(
          run,
          item,
          data,
          share,
          data.shareId ? "created" : "reused",
        );
        if (this.closed) return;
        this.db.run("UPDATE operation_runs SET done=done+1 WHERE id=?", run.id);
        this.status(run, "paused", "上次分享已核对，可以继续补录。");
      });
      return this.view(this.run(runId));
    } catch (error) {
      if (!this.closed) {
        if (contentRestricted(error)) {
          this.markSkipped(
            run,
            item,
            data,
            restrictedMessage,
            "网盘已明确限制此分享，已跳过该资源。可以继续补录。",
          );
          return this.view(this.run(runId));
        }
        this.recordRetry(accountId, error);
        if (rateLimited(error))
          this.log(run, "核对请求受限，请稍后重试。", "warning");
      }
      throw error;
    } finally {
      this.active.delete(accountId);
      if (!this.closed) this.d.changed();
    }
  }
  confirmAbsent(runId: string) {
    const run = this.run(runId),
      item = this.item(run, "'uncertain'");
    if (!item || this.active.has(this.config(run).accountId))
      throw new AppError("ACTIVE_JOBS", "没有可确认的原请求。");
    const data = this.itemData(item);
    if (!data.checkedAbsent || data.shareId)
      throw new AppError("SHARE_CREATION_PENDING", "请先只读核对原请求。");
    this.saveItem(item, "pending", { ...data, checkedAbsent: false });
    this.d.secrets.remove(codeKey(item.id));
    this.status(run, "paused", "已记录未创建，可以继续补录。");
    this.log(run, `${data.title} · 已确认原请求未创建。`);
    this.d.changed();
    return this.view(this.run(runId));
  }
  close() {
    this.closed = true;
    for (const controller of this.active.values()) controller.abort();
  }
}
