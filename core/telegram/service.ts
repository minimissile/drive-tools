import {
  logTelegram,
  readTelegramActivity,
  readTelegramChannelWork,
  telegramActiveStages as activeStages,
  telegramPending,
} from "./activity";
import { AppError, safeMessage } from "../errors";
import { id, now, parseJson, type Database } from "../database";
import type { SecretStore } from "../secrets";
import type { AppPorts } from "../ports";
import { normalizedDirectory } from "../providers/provider";
import type { Account, Provider, ResourceInput } from "../../shared/types";
import { pendingResourceCategory } from "../../shared/resource-categories";
import { needsTransferBatch, telegramSkippedCheckpoint } from "../../shared/transfer-recovery";
import {
  telegramPollMinutes,
  telegramDefaultDirectory,
  supportsTelegramTransfer,
  telegramDuplicateDetail,
  telegramPostUrl,
  telegramWebChatId,
  type TelegramDuplicateMatch,
  type TelegramSingleTransfer,
  type TelegramChannel,
  type TelegramActiveTask,
  type TelegramDestination,
  type TelegramResource,
  type TelegramResourceState,
} from "../../shared/telegram-resources";
import {
  normalizeTelegramChannel,
  parseTelegramWebSnapshot,
  readTelegramPage,
  type TelegramChannelPage,
} from "./channel";
import { knownTelegramCategory } from "./classification";
import { skipFailedAutomaticTelegramTransfer } from "./skip";

type Source = {
  channel: string;
  title: string;
  account_id: string | null;
  directory: string;
  enabled: number;
  create_shares: number;
  newest: number | null;
  history_before: number | null;
  backfill_history: number;
  last_history_at: string | null;
  next_history_at: string | null;
  history_error: string | null;
  catchup_before: number | null;
  catchup_head: number | null;
  last_checked_at: string | null;
  next_check_at: string | null;
  error: string | null;
  failures: number;
};
type Item = {
  id: string;
  channel: string;
  message_id: number;
  manual_transfer: number;
  source_url: string;
  provider: Provider;
  title: string;
  summary: string;
  tags: string;
  size: string | null;
  published_at: string | null;
  resource_id: string | null;
  job_id: string | null;
  disposition: TelegramResourceState;
  error: string | null;
};
type ListedItem = Item & {
  job_stage: string | null;
  job_error: string | null;
  job_error_code: string | null;
  copy_id: string | null;
  category: string | null;
};
export interface ArchiveTransferAdmission {
  expectedUid: string;
  beforeWrite(): void;
  enqueued(receipt: {
    resourceId: string;
    copyId: string;
    jobId: string;
  }): void;
}
type Dependencies = {
  db: Database;
  secrets: SecretStore;
  changed(): void;
  fetchPage(url: string, init: RequestInit): Promise<Response>;
  webSession?: AppPorts["telegramWebSession"];
  enqueue(
    input: ResourceInput,
    admission: ArchiveTransferAdmission,
  ): Promise<unknown>;
  createShare(copyId: string): Promise<unknown>;
  classify(
    entries: { title: string; tags: string[] }[],
    beforeRequest: () => void,
  ): Promise<string[]>;
};

const nextTime = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();
const codeKey = (itemId: string) => `telegram:source:${itemId}`;
const itemListPageSize = 20;
const admissionPassLimit = 40;
const legacyTransferItem = (item: Item) =>
  item.disposition === "unsupported" && supportsTelegramTransfer(item.provider);
const settledPage = `NOT EXISTS(
  SELECT 1 FROM telegram_resource_items i LEFT JOIN jobs j ON j.id=i.job_id
  LEFT JOIN copies c ON c.id=j.copy_id
  WHERE i.channel=t.channel AND i.provider=a.provider AND (
    ${telegramPending} OR j.stage IN (${activeStages}) OR
    (t.create_shares=1 AND j.stage='completed' AND c.account_id=a.id AND c.owner_uid=a.uid
      AND i.share_state IN ('pending','creating'))
  ))`;
const wasRemovedLocally = (item: Item) =>
  item.disposition === "queued" && !item.resource_id && !item.job_id;

export class TelegramResources {
  private timer: ReturnType<typeof setInterval> | null = null;
  private queueWake: ReturnType<typeof setImmediate> | null = null;
  private queueWakeDeferred = false;
  private stopped = false;
  private ticking = false;
  private classifying: Promise<void> | null = null;
  private classifyingChannels = new Set<string>();
  private polling = new Set<string>();
  private admitting = new Set<string>();

  constructor(private d: Dependencies) {
    const interrupted = this.db.all<Item>(
      "SELECT * FROM telegram_resource_items WHERE share_state='creating'",
    );
    for (const item of interrupted) {
      this.db.run(
        "UPDATE telegram_resource_items SET share_state=? WHERE id=?",
        item.manual_transfer ? "review" : "skipped",
        item.id,
      );
      logTelegram(
        this.db,
        item.channel,
        `${item.manual_transfer ? "本人分享待核对" : "已跳过建分享（上次执行中断）"} · ${item.title}`,
        "warning",
      );
    }
  }

  private get db() {
    return this.d.db;
  }
  get isBusy() {
    return this.ticking || !!this.classifying || this.polling.size > 0 || this.admitting.size > 0;
  }

  scheduler(enabled: boolean) {
    if (!enabled) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      if (this.queueWake) clearImmediate(this.queueWake);
      this.queueWake = null;
      this.queueWakeDeferred = false;
      this.stopped = true;
      return;
    }
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), 12_000);
    this.timer.unref();
  }

  transferSettled(jobId: string) {
    if (
      this.db.get(
        "SELECT 1 FROM telegram_resource_items WHERE job_id=?",
        jobId,
      )
    ) {
      skipFailedAutomaticTelegramTransfer(this.db, jobId);
      this.wakeQueue();
    }
  }

  private wakeQueue() {
    if (!this.timer || this.stopped || this.queueWake) return;
    if (this.ticking) {
      this.queueWakeDeferred = true;
      return;
    }
    this.queueWake = setImmediate(() => {
      this.queueWake = null;
      void this.tick(false);
    });
    this.queueWake.unref();
  }

  private source(channel: string) {
    const source = this.db.get<Source>(
      "SELECT * FROM telegram_channels WHERE channel=?",
      channel,
    );
    if (!source)
      throw new AppError("TELEGRAM_CHANNEL_MISSING", "找不到此电报频道。");
    return source;
  }

  private account(id: string | null) {
    return id
      ? this.db.get<
          Pick<Account, "id" | "uid" | "provider" | "status"> & {
            enabled: number;
          }
        >("SELECT id,uid,provider,status,enabled FROM accounts WHERE id=?", id)
      : undefined;
  }

  private channelTitle(source: Pick<Source, "channel" | "title">) {
    const webChatId = telegramWebChatId(source.channel);
    return source.title || (webChatId ? `Telegram 频道 ${webChatId}` : `@${source.channel}`);
  }

  private view(source: Source): TelegramChannel {
    const webChatId = telegramWebChatId(source.channel);
    return {
      channel: source.channel,
      title: this.channelTitle(source),
      accountId: source.account_id,
      directory: source.directory,
      enabled: !!source.enabled && !!source.account_id,
      createShares: !!source.create_shares,
      busy: this.polling.has(source.channel),
      lastCheckedAt: source.last_checked_at,
      nextCheckAt:
        source.enabled && source.account_id && !webChatId
          ? source.next_check_at : null,
      historyAvailable: !!source.history_before,
      backfillHistory: !!source.backfill_history,
      lastHistoryAt: source.last_history_at,
      historyError: source.history_error,
      providers: this.providers(source.channel),
      error: source.error,
    };
  }

  private providers(channel: string) {
    return this.db.all<{ provider: Provider }>(
      "SELECT DISTINCT provider FROM telegram_resource_items WHERE channel=? ORDER BY provider", channel,
    ).map(({ provider }) => provider);
  }

  channels() {
    return this.db
      .all<Source>("SELECT * FROM telegram_channels ORDER BY rowid")
      .map((source) => this.view(source));
  }

  activeTasks(): TelegramActiveTask[] {
    const work = new Map(readTelegramChannelWork(this.db).map((row) => [row.channel, row]));
    const channels = this.db.all<Pick<Source, "channel" | "title">>(
      "SELECT channel,title FROM telegram_channels ORDER BY rowid",
    );
    return channels.flatMap((source) => {
      const { channel } = source;
      const current = work.get(channel);
      const phase = this.polling.has(channel) ? "collecting"
        : current?.transferring ? "transferring"
        : current?.sharing ? "sharing"
        : current?.pending ? "queued"
        : current?.classifying || this.classifyingChannels.has(channel) ? "classifying"
        : null;
      if (!phase) return [];
      return [{
        channel,
        phase,
        title: this.channelTitle(source),
        pending: current?.pending ?? 0,
        jobIds: current?.jobIds?.split(",") ?? [],
      }];
    });
  }

  activity(channel: string, includeLogs = false) {
    this.source(channel);
    return readTelegramActivity(this.db, channel, includeLogs);
  }

  async transferOne(input: TelegramSingleTransfer) {
    this.source(input.channel);
    const item = this.db.get<Item>(
      "SELECT * FROM telegram_resource_items WHERE id=? AND channel=?",
      input.itemId,
      input.channel,
    );
    if (!item || !supportsTelegramTransfer(item.provider))
      throw new AppError(
        "TELEGRAM_ITEM_INVALID",
        "请选择支持转存的电报资源。",
      );
    if (item.disposition === "pending" || legacyTransferItem(item) || wasRemovedLocally(item))
      await this.admit(item, input);
    const saved = this.db.get<Item>(
      "SELECT * FROM telegram_resource_items WHERE id=?",
      item.id,
    )!;
    return { state: saved.disposition, jobId: saved.job_id };
  }

  add(url: string) {
    const channel = normalizeTelegramChannel(url);
    this.db.run(
      "INSERT OR IGNORE INTO telegram_channels(channel,directory,create_shares) VALUES(?,?,?)",
      channel,
      telegramDefaultDirectory,
      Number(!!telegramWebChatId(channel)),
    );
    this.d.changed();
    return this.view(this.source(channel));
  }

  private webSession() {
    if (!this.d.webSession)
      throw new AppError("TELEGRAM_WEB_UNAVAILABLE", "当前环境无法打开 Telegram 采集窗口。");
    return this.d.webSession;
  }

  async openWeb(channel: string) {
    this.source(channel);
    if (!telegramWebChatId(channel))
      throw new AppError("TELEGRAM_CHANNEL_INVALID", "此频道没有 Telegram Web 地址。");
    await this.webSession().open(channel);
    return true;
  }

  configure(input: TelegramDestination) {
    const current = this.source(input.channel);
    const account = this.account(input.accountId);
    if (
      (input.accountId &&
        input.accountId !== current.account_id &&
        (!account || !supportsTelegramTransfer(account.provider) || !account.enabled)) ||
      (input.enabled &&
        (!account?.uid ||
          !supportsTelegramTransfer(account.provider) ||
          !account.enabled ||
          account.status !== "connected"))
    )
      throw new AppError(
        "TELEGRAM_ACCOUNT_REQUIRED",
        "请选择已登录并核验的同类型网盘账号。",
      );
    if (input.enabled && account) {
      const providers = this.providers(input.channel);
      if (providers.length && !providers.includes(account.provider))
        throw new AppError("TELEGRAM_ACCOUNT_PROVIDER_MISMATCH", "已采集的链接与目标网盘类型不同，请选择同类型网盘账号。");
    }
    const directory = normalizedDirectory(
      input.directory || telegramDefaultDirectory,
    );
    const web = !!telegramWebChatId(input.channel);
    const next = web ? null : input.enabled && !current.enabled ? now() : current.next_check_at;
    this.db.run(
      `UPDATE telegram_channels SET account_id=?,directory=?,enabled=?,create_shares=COALESCE(?,create_shares),
         backfill_history=COALESCE(?,backfill_history),next_check_at=? WHERE channel=?`,
      input.accountId,
      directory,
      Number(input.enabled),
      input.createShares == null ? null : Number(input.createShares),
      web ? 0 : input.backfillHistory == null ? null : Number(input.backfillHistory),
      next,
      input.channel,
    );
    this.d.changed();
    return this.view(this.source(input.channel));
  }

  items(channel: string, requestedPage: number) {
    this.source(channel);
    const total = this.db.get<{ n: number }>(
      "SELECT COUNT(*) n FROM telegram_resource_items WHERE channel=?",
      channel,
    )!.n;
    const page = Math.min(
      requestedPage,
      Math.max(1, Math.ceil(total / itemListPageSize)),
    );
    const items = this.db
      .all<ListedItem>(
        `SELECT i.*,j.stage job_stage,j.error job_error,
           json_extract(j.metadata,'$.errorCode') job_error_code,c.id copy_id,r.category
       FROM telegram_resource_items i LEFT JOIN jobs j ON j.id=i.job_id
       LEFT JOIN copies c ON c.id=j.copy_id LEFT JOIN resources r ON r.id=i.resource_id
       WHERE i.channel=? ORDER BY i.message_id DESC,i.id LIMIT ? OFFSET ?`,
        channel,
        itemListPageSize,
        (page - 1) * itemListPageSize,
      )
      .map((item): TelegramResource => {
        let state = legacyTransferItem(item) ? "pending" : item.disposition;
        if (state === "queued") {
          if (item.job_stage === "completed") state = "archived";
          else if (
            item.job_stage === "failed" &&
            needsTransferBatch(item.job_error_code)
          )
            state = "needs_batch";
          else if (
            item.job_stage &&
            ["waiting_login", "needs_review"].includes(item.job_stage)
          )
            state = "review";
          else if (
            !item.job_stage ||
            ["failed", "cancelled"].includes(item.job_stage)
          )
            state = "failed";
        }
        return {
          id: item.id,
          title: item.title,
          provider: item.provider,
          postUrl: telegramPostUrl(item.channel, item.message_id),
          size: item.size,
          publishedAt: item.published_at,
          state,
          ...(state === "duplicate"
            ? { duplicateMatch: this.duplicateMatch(item.resource_id) }
            : {}),
          category: item.category || null,
          error: item.job_error || item.error,
          resourceId: item.resource_id,
          copyId: item.copy_id,
          jobId: item.job_id,
        };
      });
    return { items, total, page, pageSize: itemListPageSize };
  }

  async collect(channel: string, history = false, automatic = false) {
    const source = this.source(channel);
    const web = !!telegramWebChatId(channel);
    if (
      this.stopped ||
      (automatic &&
        (web || !source.enabled ||
          !source.account_id ||
          (history && !source.backfill_history)))
    )
      return { found: 0 };
    if (this.polling.has(channel))
      throw new AppError("TELEGRAM_COLLECT_BUSY", "此频道正在采集。");
    if (history && !source.history_before) return { found: 0 };
    if (web && source.enabled && !this.db.get(
      `SELECT 1 FROM telegram_channels t JOIN accounts a ON a.id=t.account_id
       WHERE t.channel=? AND ${settledPage}`,
      channel,
    ))
      throw new AppError("TELEGRAM_PAGE_PENDING", "当前一页仍在处理，请处理完再采集下一页。");
    this.polling.add(channel);
    logTelegram(
      this.db,
      channel,
      web ? "开始读取 Telegram 窗口帖子" : history ? "开始读取较早消息" : "开始采集频道消息",
    );
    this.d.changed();
    try {
      const found = await this.read(source, history);
      if (!this.stopped) {
        const summary = web
          ? `窗口读取完成，新增 ${found} 条采集记录`
          : history
          ? `旧帖页已读取，新增 ${found} 条采集记录${this.source(channel).history_before ? "" : "，已到最早的公开消息"}`
          : found
            ? `新帖检查完成，新增 ${found} 条采集记录`
            : "新帖检查完成，暂无新增采集记录";
        logTelegram(this.db, channel, summary);
        if (web && found && source.enabled) this.wakeQueue();
      }
      return { found };
    } catch (error) {
      const message = safeMessage(error);
      if (!this.stopped) {
        logTelegram(this.db, channel, message, "warning");
        if (history)
          this.db.run(
            "UPDATE telegram_channels SET history_error=?,next_history_at=? WHERE channel=?",
            message,
            nextTime(2),
            channel,
          );
        else
          this.db.run(
            "UPDATE telegram_channels SET error=?,failures=failures+1,next_check_at=? WHERE channel=?",
            message,
            nextTime(
              Math.min(telegramPollMinutes, 2 ** Math.min(5, source.failures)),
            ),
            channel,
          );
      }
      throw new AppError("TELEGRAM_COLLECT_FAILED", message);
    } finally {
      this.polling.delete(channel);
      this.d.changed();
    }
  }

  private async readPage(channel: string, before?: number) {
    return telegramWebChatId(channel)
      ? parseTelegramWebSnapshot(await this.webSession().read(channel), channel)
      : readTelegramPage(this.d.fetchPage, channel, before);
  }

  private async read(source: Source, history: boolean) {
    const web = !!telegramWebChatId(source.channel);
    const continuation = history
      ? source.history_before
      : source.catchup_before;
    const page = await this.readPage(source.channel, continuation ?? undefined);
    if (this.stopped) return 0;
    if (continuation && page.newest && page.newest >= continuation)
      throw new AppError(
        "TELEGRAM_CURSOR_NOT_ADVANCED",
        "Telegram 较早页面未按消息位置返回，采集进度已保留。",
      );
    const boundary = history || web ? null : source.newest;
    const gap = !!(
      boundary &&
      page.oldest &&
      page.oldest > boundary &&
      page.before
    );
    const head = source.catchup_head ?? page.newest;
    const candidates = page.items.filter(
      (item) => boundary === null || item.messageId > boundary,
    );
    const entries = await this.prepareEntries(source, candidates);
    if (this.stopped) return 0;
    let added = 0;
    this.db.transaction(() => {
      for (const { item, itemId, writeCode } of entries) {
        const result = this.db.run(
          `INSERT OR IGNORE INTO telegram_resource_items
             (id,channel,message_id,source_url,provider,title,summary,tags,size,published_at,disposition)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          itemId,
          source.channel,
          item.messageId,
          item.share.url,
          item.share.provider,
          item.title,
          item.summary,
          JSON.stringify(item.tags),
          item.size,
          item.publishedAt,
          supportsTelegramTransfer(item.share.provider) ? "pending" : "unsupported",
        );
        if (result.changes) {
          writeCode?.();
          added++;
        }
      }
      if (history) {
        this.db.run(
          `UPDATE telegram_channels SET title=COALESCE(NULLIF(?,''),title),history_before=?,
             last_history_at=?,next_history_at=?,history_error=NULL WHERE channel=?`,
          page.title,
          page.before,
          now(),
          page.before ? nextTime(0.5) : null,
          source.channel,
        );
      } else {
        this.db.run(
          `UPDATE telegram_channels SET title=COALESCE(NULLIF(?,''),title),newest=?,
             history_before=?,catchup_before=?,catchup_head=?,last_checked_at=?,
             next_check_at=?,error=NULL,failures=0 WHERE channel=?`,
          page.title,
          gap ? source.newest : Math.max(source.newest ?? 0, head ?? 0) || null,
          source.newest ? source.history_before : page.before,
          gap ? page.before : null,
          gap ? head : null,
          now(),
          web ? null : nextTime(gap ? 0 : telegramPollMinutes),
          source.channel,
        );
      }
    });
    return added;
  }

  private async prepareEntries(
    source: Source,
    items: TelegramChannelPage["items"],
  ) {
    const entries = [];
    for (const item of items) {
      if (this.stopped) break;
      const previous = this.db.get<Item>(
        "SELECT * FROM telegram_resource_items WHERE channel=? AND message_id=? AND source_url=?",
        source.channel,
        item.messageId,
        item.share.url,
      );
      if (previous) continue;
      const itemId = id("telegram");
      const writeCode =
        item.share.code && supportsTelegramTransfer(item.share.provider)
          ? await this.d.secrets.prepareSet(codeKey(itemId), item.share.code)
          : undefined;
      entries.push({ item, itemId, writeCode });
    }
    return entries;
  }

  private async pollChannels() {
    const due = this.db.get<Source>(
      `SELECT t.* FROM telegram_channels t JOIN accounts a ON a.id=t.account_id
       WHERE t.enabled=1 AND t.channel NOT LIKE 'web-%' AND (t.next_check_at IS NULL OR t.next_check_at<=?)
       AND ${settledPage}
       ORDER BY t.next_check_at,t.channel LIMIT 1`,
      now(),
    );
    if (due) {
      if (!this.polling.has(due.channel))
        await this.collect(due.channel, false, true).catch(() => {});
      return;
    }
    const history = this.db.get<{ channel: string }>(
      `SELECT t.channel FROM telegram_channels t JOIN accounts a ON a.id=t.account_id
       WHERE t.enabled=1 AND t.channel NOT LIKE 'web-%' AND t.backfill_history=1 AND t.history_before IS NOT NULL
       AND a.enabled=1 AND a.status='connected' AND a.uid IS NOT NULL
       AND (t.next_history_at IS NULL OR t.next_history_at<=?)
       AND (NOT EXISTS(SELECT 1 FROM telegram_resource_items i WHERE i.channel=t.channel)
         OR EXISTS(SELECT 1 FROM telegram_resource_items i WHERE i.channel=t.channel AND i.provider=a.provider))
       AND ${settledPage}
       ORDER BY t.next_history_at,t.channel LIMIT 1`,
      now(),
    );
    if (history && !this.polling.has(history.channel))
      await this.collect(history.channel, true, true).catch(() => {});
  }

  private async tick(poll = true) {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      if (poll) await this.pollChannels();
      if (this.stopped) return;
      await this.createArchivedShare();
      if (this.stopped) return;
      await this.admitNextTransfer();
    } catch (error) {
      console.error("电报资源采集调度失败:", safeMessage(error));
    } finally {
      this.ticking = false;
      if (this.queueWakeDeferred) {
        this.queueWakeDeferred = false;
        this.wakeQueue();
      }
    }
    if (!this.stopped) {
      this.classifying ??= this.classifyArchived()
        .catch((error) => console.error("电报资源分类调度失败:", safeMessage(error)))
        .finally(() => { this.classifying = null; });
      await this.classifying;
    }
  }

  private async admitNextTransfer() {
    // Known duplicates require only local reads and writes. Keep scanning until
    // an actual transfer is queued, while yielding between long runs of duplicates.
    for (let index = 0; index < admissionPassLimit && !this.stopped; index++) {
      const transfer = this.db.get<Item>(
        `SELECT i.* FROM telegram_resource_items i JOIN telegram_channels t ON t.channel=i.channel
         JOIN accounts a ON a.id=t.account_id
         WHERE t.enabled=1 AND a.enabled=1 AND a.status='connected' AND a.uid IS NOT NULL
         AND i.provider=a.provider AND ${telegramPending}
         AND NOT EXISTS(SELECT 1 FROM jobs j JOIN copies c ON c.id=j.copy_id
           LEFT JOIN telegram_resource_items p ON p.job_id=j.id
           WHERE c.account_id=a.id AND (j.stage IN (${activeStages}) OR
             (p.id IS NOT NULL AND (
               j.stage='waiting_login' OR (j.stage='needs_review' AND NOT (
                 j.checkpoint='remote_task' AND COALESCE(json_extract(j.metadata,'$.errorCode'),
                   CASE WHEN j.error='移动云盘转存未全部完成，请核对目标文件。' THEN 'PARTIAL_SUCCESS' ELSE '' END
                 )='PARTIAL_SUCCESS'
               ))
             ))))
         ORDER BY i.rowid LIMIT 1`,
      );
      if (!transfer) return;
      const outcome = await this.admit(transfer);
      if (outcome !== "duplicate" && outcome !== "skipped") return;
    }
    this.wakeQueue();
  }

  private async admit(item: Item, manual?: TelegramSingleTransfer) {
    if (this.stopped || this.admitting.has(item.id)) return;
    const source = this.source(item.channel);
    const account = this.account(manual?.accountId ?? source.account_id);
    if (
      !account?.uid ||
      account.provider !== item.provider ||
      !account.enabled ||
      account.status !== "connected"
    ) {
      if (manual)
        throw new AppError(
          "TELEGRAM_ACCOUNT_REQUIRED",
          "请选择已登录并核验的同类型网盘账号。",
        );
      return;
    }
    const directory = manual
      ? normalizedDirectory(manual.directory || telegramDefaultDirectory)
      : source.directory;
    const reimporting = wasRemovedLocally(item);
    this.admitting.add(item.id);
    try {
      const existing = this.db.get<{ id: string }>(
        `SELECT id FROM resources WHERE source_url=?
         UNION SELECT resource_id id FROM resource_drive_links WHERE url=? LIMIT 1`,
        item.source_url,
        item.source_url,
      );
      if (existing) {
        this.recordAdmission(item, "duplicate", existing.id, null);
        return "duplicate";
      }
      let extractionCode: string;
      if (reimporting || legacyTransferItem(item)) {
        const page = await this.readPage(
          item.channel,
          item.message_id + 1,
        );
        const original = page.items.find(
          ({ messageId, share }) =>
            messageId === item.message_id && share.url === item.source_url,
        );
        if (!original)
          throw new AppError(
            "TELEGRAM_SOURCE_CHANGED",
            "原消息已无法读取或分享链接已变更，请核对原帖。",
          );
        extractionCode = original.share.code;
      } else {
        extractionCode = (await this.d.secrets.get(codeKey(item.id))) ?? "";
      }
      await this.d.enqueue(
        {
          title: item.title,
          sourceText: item.source_url,
          extractionCode,
          summary: item.summary,
          tags: parseJson<string[]>(item.tags, []),
          category: "",
          accountId: account.id,
          directory,
          enqueue: true,
        },
        {
          expectedUid: account.uid,
          beforeWrite: () => {
            const latest = this.source(item.channel);
            if (
              this.stopped ||
              (!manual &&
                (!latest.enabled ||
                  latest.account_id !== account.id ||
                  latest.directory !== directory))
            )
              throw new AppError(
                "TELEGRAM_DESTINATION_CHANGED",
                "采集设置已变更，将按最新设置继续。",
              );
          },
          enqueued: ({ resourceId, jobId }) => {
            this.db.run(
              `UPDATE telegram_resource_items SET disposition='queued',resource_id=?,job_id=?,manual_transfer=?,share_state=?,
                error=NULL,classification='pending',classification_retry_at=NULL WHERE id=?`,
              resourceId,
              jobId,
              Number(!!manual),
              this.source(item.channel).create_shares ? "pending" : "none",
              item.id,
            );
            this.d.secrets.remove(codeKey(item.id));
            logTelegram(
              this.db,
              item.channel,
              `已加入转存队列 · ${item.title}`,
            );
          },
        },
      );
    } catch (error) {
      if (
        this.stopped ||
        (error instanceof AppError &&
          ["TELEGRAM_DESTINATION_CHANGED", "ACCOUNT_UID_MISMATCH"].includes(
            error.code,
          ))
      )
        return;
      const resource = this.db.get<{ id: string }>(
        "SELECT id FROM resources WHERE source_url=?",
        item.source_url,
      );
      if (reimporting && !resource) throw error;
      this.recordAdmission(
        item,
        resource ? "duplicate" : manual ? "review" : "skipped",
        resource?.id ?? null,
        resource ? null : safeMessage(error),
      );
      if (resource) return "duplicate";
      if (!manual) return "skipped";
    } finally {
      this.admitting.delete(item.id);
      if (!this.stopped) this.d.changed();
    }
  }

  private duplicateMatch(resourceId: string | null): TelegramDuplicateMatch {
    return this.db.get<{ state: TelegramDuplicateMatch }>(
      `SELECT CASE
         WHEN EXISTS(SELECT 1 FROM copies c WHERE c.resource_id=r.id
           AND c.status IN ('recorded','ready') AND c.verified_at IS NOT NULL) THEN 'archived'
         WHEN EXISTS(SELECT 1 FROM jobs j JOIN copies c ON c.id=j.copy_id
           WHERE c.resource_id=r.id AND j.kind='transfer'
           AND (j.stage='failed' OR j.checkpoint=?)) THEN 'failed'
         ELSE 'recorded'
       END state FROM resources r WHERE r.id=?`,
      telegramSkippedCheckpoint, resourceId,
    )?.state ?? "recorded";
  }

  private recordAdmission(
    item: Item,
    state: "duplicate" | "review" | "skipped",
    resourceId: string | null,
    error: string | null,
  ) {
    this.db.transaction(() => {
      this.db.run(
        "UPDATE telegram_resource_items SET disposition=?,error=?,resource_id=? WHERE id=?",
        state,
        error,
        resourceId,
        item.id,
      );
      if (resourceId) this.d.secrets.remove(codeKey(item.id));
      const detail = state === "duplicate"
        ? `${telegramDuplicateDetail[this.duplicateMatch(resourceId)]}，跳过重复转存`
        : state === "skipped" ? `已跳过 · ${error ?? "录入未完成"}` : error;
      logTelegram(
        this.db,
        item.channel,
        `${detail ?? "转存待核对"} · ${item.title}`,
        error ? "warning" : "info",
      );
    });
  }

  private async createArchivedShare() {
    const item = this.db.get<
      Item & {
        copy_id: string;
        share_url: string | null;
        share_verified_at: string | null;
      }
    >(
      `SELECT i.*,c.id copy_id,c.share_url,c.share_verified_at
       FROM telegram_resource_items i JOIN telegram_channels t ON t.channel=i.channel
       JOIN jobs j ON j.id=i.job_id JOIN copies c ON c.id=j.copy_id
       JOIN accounts a ON a.id=c.account_id
       WHERE i.share_state='pending' AND j.stage='completed'
       AND t.create_shares=1 AND (t.enabled=1 OR i.manual_transfer=1)
       AND a.enabled=1 AND a.status='connected' AND a.uid=c.owner_uid
       AND NOT EXISTS(SELECT 1 FROM jobs active JOIN copies target ON target.id=active.copy_id
         WHERE target.account_id=a.id AND active.stage IN (${activeStages}))
       ORDER BY i.rowid LIMIT 1`,
    );
    if (!item) return;
    if (item.share_url && item.share_verified_at) {
      this.db.run(
        "UPDATE telegram_resource_items SET share_state='done' WHERE id=?",
        item.id,
      );
      return;
    }
    this.db.run(
      "UPDATE telegram_resource_items SET share_state='creating' WHERE id=?",
      item.id,
    );
    logTelegram(this.db, item.channel, `正在创建本人分享 · ${item.title}`);
    this.d.changed();
    try {
      await this.d.createShare(item.copy_id);
      if (!this.stopped) {
        this.db.run(
          "UPDATE telegram_resource_items SET share_state='done' WHERE id=?",
          item.id,
        );
        logTelegram(this.db, item.channel, `本人分享可用 · ${item.title}`);
      }
    } catch (error) {
      if (!this.stopped) {
        const busy = error instanceof AppError && error.code === "ACTIVE_JOBS";
        this.db.run(
          "UPDATE telegram_resource_items SET share_state=? WHERE id=?",
          busy ? "pending" : item.manual_transfer ? "review" : "skipped",
          item.id,
        );
        if (!busy)
          logTelegram(
            this.db,
            item.channel,
            `${item.manual_transfer ? "本人分享待核对" : "已跳过建分享"} · ${item.title} · ${safeMessage(error)}`,
            "warning",
          );
      }
    } finally {
      if (!this.stopped) this.d.changed();
    }
  }

  private async classifyArchived() {
    const entries = this.db.all<Item & { completed_at: string }>(
      `SELECT i.*,j.updated_at completed_at FROM telegram_resource_items i JOIN jobs j ON j.id=i.job_id
       JOIN resources r ON r.id=i.resource_id JOIN telegram_channels t ON t.channel=i.channel
       WHERE j.stage='completed' AND r.category=? AND (t.enabled=1 OR i.manual_transfer=1) AND i.classification='pending'
       AND (i.classification_retry_at IS NULL OR i.classification_retry_at<=?)
       ORDER BY i.rowid LIMIT 8`,
      pendingResourceCategory,
      now(),
    );
    if (!entries.length) return;
    const uncertain: {
      item: (typeof entries)[number];
      title: string;
      tags: string[];
    }[] = [];
    this.db.transaction(() => {
      for (const item of entries) {
        const tags = parseJson<string[]>(item.tags, []);
        const category = knownTelegramCategory(item.title, tags);
        if (category) this.saveCategory(item, category);
        else uncertain.push({ item, title: item.title, tags });
      }
    });
    const submitBatch =
      uncertain.length &&
      (entries.length === 8 ||
        uncertain.some(
          ({ item }) =>
            item.manual_transfer ||
            Date.now() - Date.parse(item.completed_at) >= 60_000,
        ));
    if (submitBatch) {
      const authorise = () => {
        if (
          this.stopped ||
          uncertain.some(
            ({ item }) =>
              !item.manual_transfer && !this.source(item.channel).enabled,
          )
        )
          throw new AppError("TELEGRAM_AI_PAUSED", "自动分类已暂停。");
      };
      // Reserve the entries before the network call so a restart cannot rebill them.
      this.db.transaction(() => {
        for (const { item } of uncertain) {
          this.db.run(
            "UPDATE telegram_resource_items SET classification='attempted' WHERE id=?",
            item.id,
          );
          logTelegram(this.db, item.channel, `正在判断分类 · ${item.title}`);
        }
      });
      this.classifyingChannels = new Set(uncertain.map(({ item }) => item.channel));
      this.d.changed();
      try {
        const categories = await this.d.classify(
          uncertain.map(({ title, tags }) => ({ title, tags })),
          authorise,
        );
        if (!this.stopped)
          this.db.transaction(() => {
            uncertain.forEach(({ item }, index) =>
              this.saveCategory(
                item,
                categories[index] ?? pendingResourceCategory,
              ),
            );
          });
      } catch (error) {
        if (!this.stopped)
          for (const { item } of uncertain)
            logTelegram(
              this.db,
              item.channel,
              `分类待处理 · ${safeMessage(error)}`,
              "warning",
            );
        // Only local, pre-request rejections can return to the classification queue.
        if (
          !this.stopped &&
          error instanceof AppError &&
          [
            "TELEGRAM_AI_PAUSED",
            "API_KEY_REQUIRED",
            "MODEL_REQUIRED",
            "MODEL_UNSUPPORTED",
            "MODEL_PRICE_REQUIRED",
            "AI_BUDGET_EXCEEDED",
          ].includes(error.code)
        ) {
          const retryAt =
            error.code === "TELEGRAM_AI_PAUSED" ? null : nextTime(30);
          this.db.transaction(() => {
            for (const { item } of uncertain)
              this.db.run(
                "UPDATE telegram_resource_items SET classification='pending',classification_retry_at=? WHERE id=?",
                retryAt,
                item.id,
              );
          });
        }
      } finally {
        this.classifyingChannels.clear();
      }
    }
    if (!this.stopped && (entries.length !== uncertain.length || submitBatch))
      this.d.changed();
  }

  private saveCategory(item: Item, category: string) {
    this.db.run(
      "UPDATE resources SET category=?,revision=revision+1,updated_at=? WHERE id=? AND category=?",
      category,
      now(),
      item.resource_id,
      pendingResourceCategory,
    );
    this.db.run(
      "UPDATE telegram_resource_items SET classification='done' WHERE id=?",
      item.id,
    );
    logTelegram(this.db, item.channel, `分类 ${category} · ${item.title}`);
  }
}
