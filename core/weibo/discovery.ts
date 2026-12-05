import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  weiboAutomaticInput,
  weiboDiscoveryDirections,
  weiboCollectionFilter,
  type WeiboAutomaticInput,
  type WeiboAutomaticState,
  type WeiboCollectedPost,
} from "../../shared/weibo-collection";
import type { Database } from "../database";
import type { WebsiteAccounts } from "../website-accounts";
import { AppError, safeMessage } from "../errors";
import type { WeiboCollection } from "./collection";

const key = "weibo.automaticDiscovery.v1";
const planSchema = z.object({
  queries: z.array(z.string().min(1).max(100)).max(3),
  queryIndex: z.number().int().min(0).max(3),
  authors: z.array(z.string().regex(/^[1-9]\d{4,19}$/)).max(2),
  authorIndex: z.number().int().min(0).max(2),
  stage: z.enum(["search", "authors"]),
  at: z.string(),
  ids: z.array(z.string()).max(250),
  addedIds: z.array(z.string()).max(250),
  resourceIds: z.array(z.string()).max(250),
});
type Plan = z.infer<typeof planSchema>;
type Stored = Omit<WeiboAutomaticState, "busy"> & {
  plan: Plan | null;
  cursor: number;
  failures: number;
};

/** A persisted discovery loop owns only its own collection jobs and timers. */
export class WeiboDiscovery {
  private state: Stored;
  private timer?: ReturnType<typeof setTimeout>;
  private active: { controller: AbortController; done?: Promise<void> } | null =
    null;
  private closed = false;
  constructor(
    private deps: {
      db: Database;
      collection: WeiboCollection;
      accounts: Pick<WebsiteAccounts, "get">;
      changed(): void;
      now?: () => number;
      batchDelayMs?: number;
    },
  ) {
    const saved = deps.db.setting<Partial<Stored>>(key, {});
    const config = weiboAutomaticInput.safeParse(saved.config);
    const plan = planSchema.safeParse(saved.plan);
    this.state = {
      enabled: config.success && saved.enabled === true,
      config: config.success ? config.data : null,
      phase: saved.phase === "blocked" ? "blocked" : "idle",
      message:
        saved.message ||
        "选择账号即可启动，程序会自动寻找资源帖并跟进资源博主。",
      nextAt: saved.nextAt || null,
      rounds: Number.isSafeInteger(saved.rounds) ? saved.rounds! : 0,
      sources: Array.isArray(saved.sources)
        ? saved.sources
            .filter((a) => /^[1-9]\d{4,19}$/.test(a.uid))
            .slice(0, 100)
        : [],
      keywords: Array.isArray(saved.keywords)
        ? saved.keywords
            .filter((q) => typeof q === "string" && q.length <= 100)
            .slice(0, 50)
        : [],
      logs: Array.isArray(saved.logs) ? saved.logs.slice(-50) : [],
      activeJobId: saved.activeJobId || null,
      lastRun: saved.lastRun || null,
      plan: plan.success ? plan.data : null,
      cursor: Number.isSafeInteger(saved.cursor) ? saved.cursor! : 0,
      failures: 0,
    };
    if (this.state.enabled) {
      this.state.phase = "waiting";
      const due = this.state.plan
        ? this.now()
        : Date.parse(this.state.nextAt || "") || this.now();
      this.schedule(due);
    }
  }
  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  private at() {
    return new Date(this.now()).toISOString();
  }
  get isBusy() {
    return !!this.active;
  }
  snapshot(): WeiboAutomaticState {
    const {
      plan: _plan,
      cursor: _cursor,
      failures: _failures,
      ...state
    } = this.state;
    return { ...structuredClone(state), busy: this.isBusy };
  }
  start(raw: WeiboAutomaticInput) {
    if (this.closed)
      throw new AppError(
        "WEIBO_AUTO_CLOSED",
        "工作空间正在关闭，请重新打开后继续。",
      );
    if (this.active)
      throw new AppError(
        "WEIBO_AUTO_BUSY",
        "自动采集正在执行，请先暂停后修改设置。",
      );
    const config = weiboAutomaticInput.parse(raw);
    if (this.deps.accounts.get(config.accountId).provider !== "weibo")
      throw new AppError("WEBSITE_PROVIDER_MISMATCH", "请选择微博账号。");
    const old = this.state.config;
    if (
      old &&
      (old.accountId !== config.accountId || old.direction !== config.direction)
    ) {
      this.state.plan = null;
      this.state.activeJobId = null;
      this.state.cursor = 0;
      this.state.sources = [];
      this.state.keywords = [];
    }
    this.state.config = config;
    this.state.enabled = true;
    this.state.failures = 0;
    this.log("已开启自动采集，使用内置资源方向寻找帖子，无需手动填写来源。");
    this.launch(true);
    return this.snapshot();
  }
  stop() {
    this.state.enabled = false;
    this.state.nextAt = null;
    clearTimeout(this.timer);
    this.active?.controller.abort();
    const id = this.state.activeJobId;
    if (id && this.deps.collection.isBusy) {
      try {
        if (this.deps.collection.job(id).status === "running")
          this.deps.collection.stop(id);
      } catch {
        /* A finished or removed own job requires no cancellation. */
      }
    }
    this.state.phase = "idle";
    this.log("已暂停自动采集，结果与当前进度保留。");
    this.persist();
    return this.snapshot();
  }
  runNow() {
    if (!this.state.enabled)
      throw new AppError("WEIBO_AUTO_DISABLED", "请先启动自动采集。");
    if (!this.active) this.launch(false);
    return this.snapshot();
  }
  async settled() {
    await this.active?.done;
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.active?.controller.abort();
    const id = this.state.activeJobId;
    if (id && this.deps.collection.isBusy) {
      try {
        if (this.deps.collection.job(id).status === "running")
          this.deps.collection.stop(id);
      } catch {
        /* Own job already ended. */
      }
    }
  }
  private log(message: string) {
    this.state.message = message;
    this.state.logs = [...this.state.logs, { at: this.at(), message }].slice(
      -50,
    );
  }
  private persist() {
    if (this.closed) return;
    this.deps.db.setSetting(key, this.state);
    this.deps.changed();
  }
  private schedule(at: number) {
    clearTimeout(this.timer);
    if (this.closed || !this.state.enabled) return;
    this.state.nextAt = new Date(at).toISOString();
    this.timer = setTimeout(
      () => this.launch(false),
      Math.max(0, at - this.now()),
    );
    this.timer.unref();
  }
  private launch(explicit: boolean) {
    if (this.closed || !this.state.enabled || this.active) return;
    clearTimeout(this.timer);
    if (this.deps.collection.isBusy) {
      this.state.phase = "waiting";
      this.log("等待正在执行的采集完成，随后自动继续。");
      this.schedule(this.now() + 60_000);
      this.persist();
      return;
    }
    const active = {
      controller: new AbortController(),
      done: undefined as Promise<void> | undefined,
    };
    this.active = active;
    this.state.nextAt = null;
    active.done = this.round(active.controller.signal, explicit)
      .catch((error) => {
        if (active.controller.signal.aborted || this.closed) return;
        if (error instanceof AppError && error.code === "WEIBO_AUTO_WAIT") {
          this.state.phase = "waiting";
          this.state.nextAt = new Date(this.now() + 60_000).toISOString();
          this.log("等待其他采集完成，随后自动从断点继续。");
        } else if (
          error instanceof AppError &&
          error.code === "WEIBO_COLLECTION_HTTP" &&
          ++this.state.failures < 3
        ) {
          this.state.phase = "waiting";
          this.state.nextAt = new Date(
            this.now() + 30 * 60_000 * this.state.failures,
          ).toISOString();
          this.log(`网络读取暂时失败，稍后从断点重试。${safeMessage(error)}`);
        } else {
          this.state.enabled = false;
          this.state.phase =
            error instanceof AppError && error.code === "WEIBO_AUTO_STOPPED"
              ? "idle"
              : "blocked";
          this.log(safeMessage(error));
          this.state.nextAt = null;
        }
      })
      .finally(() => {
        if (this.active === active) this.active = null;
        if (!this.closed && this.state.enabled && this.state.nextAt)
          this.schedule(Date.parse(this.state.nextAt));
        this.persist();
      });
    this.persist();
  }
  private async round(signal: AbortSignal, explicit: boolean) {
    const config = this.state.config!;
    const check = () => {
      signal.throwIfAborted();
      if (this.closed || !this.state.enabled) throw new Error("stopped");
    };
    if (!this.state.plan) {
      const queries = [
        ...new Set([
          ...weiboDiscoveryDirections[config.direction].queries,
          ...this.state.keywords,
        ]),
      ];
      const start = this.state.cursor % queries.length;
      const picked = Array.from(
        { length: Math.min(3, queries.length) },
        (_, n) => queries[(start + n) % queries.length],
      );
      this.state.cursor = (start + picked.length) % queries.length;
      this.state.plan = {
        queries: picked,
        queryIndex: 0,
        authors: [],
        authorIndex: 0,
        stage: "search",
        at: this.at(),
        ids: [],
        addedIds: [],
        resourceIds: [],
      };
      this.log(
        `第 ${this.state.rounds + 1} 轮：自动搜索 ${picked.length} 个资源方向。`,
      );
    }
    const plan = this.state.plan;
    let batches = 0;
    const collect = async (kind: "search" | "author", target: string) => {
      check();
      if (batches++)
        await wait(this.deps.batchDelayMs ?? 5000, undefined, { signal });
      check();
      if (this.deps.collection.isBusy)
        throw new AppError(
          "WEIBO_AUTO_WAIT",
          "账号环境有其他采集正在使用，稍后继续。",
        );
      let job = this.state.activeJobId
        ? this.deps.collection.job(this.state.activeJobId)
        : null;
      if (!job) {
        job = this.deps.collection.start({
          accountId: config.accountId,
          kind,
          targets: [target],
          pages: 1,
          maxPosts: config.maxPosts,
          commentPages: config.commentPages,
        });
        this.state.activeJobId = job.id;
      } else if (
        job.status === "paused" &&
        job.pauseReason === "user" &&
        !explicit
      ) {
        throw new AppError(
          "WEIBO_AUTO_STOPPED",
          "本轮采集已手动停止，自动采集同步暂停。",
        );
      } else if (job.status !== "completed" && job.status !== "running") {
        this.deps.collection.resume(job.id);
      }
      this.persist();
      await this.deps.collection.settled();
      check();
      job = this.deps.collection.job(job.id);
      if (job.status === "paused")
        throw new AppError(
          "WEIBO_AUTO_STOPPED",
          "本轮采集已停止，自动采集同步暂停。",
        );
      if (job.status !== "completed")
        throw new AppError(job.errorCode || "WEIBO_AUTO_FAILED", job.message);
      const first = this.deps.collection.list(
        weiboCollectionFilter.parse({ jobId: job.id }),
      );
      const posts = [...first.items];
      for (
        let page = 2;
        page <= Math.ceil(first.total / first.pageSize);
        page++
      )
        posts.push(
          ...this.deps.collection.list(
            weiboCollectionFilter.parse({ jobId: job.id, page }),
          ).items,
        );
      for (const post of posts) {
        if (!plan.ids.includes(post.id)) plan.ids.push(post.id);
        if (post.firstSeenAt >= plan.at && !plan.addedIds.includes(post.id))
          plan.addedIds.push(post.id);
        if (this.admit(post) && !plan.resourceIds.includes(post.id))
          plan.resourceIds.push(post.id);
      }
      if (kind === "author") {
        const author = this.state.sources.find((a) => a.uid === target);
        if (author) author.checkedAt = this.at();
      }
      this.state.activeJobId = null;
      this.state.failures = 0;
    };
    while (plan.queryIndex < plan.queries.length) {
      check();
      this.state.phase = "search";
      this.log(`自动搜索：${plan.queries[plan.queryIndex]}`);
      this.persist();
      await collect("search", plan.queries[plan.queryIndex]);
      plan.queryIndex++;
      this.persist();
    }
    if (plan.stage === "search") {
      plan.authors = this.state.sources
        .filter(
          (a) =>
            !a.checkedAt ||
            this.now() - Date.parse(a.checkedAt) >=
              config.intervalMinutes * 60_000,
        )
        .sort((a, b) => (a.checkedAt || "").localeCompare(b.checkedAt || ""))
        .slice(0, 2)
        .map((a) => a.uid);
      plan.stage = "authors";
      this.persist();
    }
    while (plan.authorIndex < plan.authors.length) {
      check();
      this.state.phase = "authors";
      const uid = plan.authors[plan.authorIndex];
      this.log(
        `自动跟进资源博主：${this.state.sources.find((a) => a.uid === uid)?.name || uid}`,
      );
      this.persist();
      await collect("author", uid);
      plan.authorIndex++;
      this.persist();
    }
    check();
    this.state.rounds++;
    this.state.lastRun = {
      at: this.at(),
      added: plan.addedIds.length,
      updated: plan.ids.length - plan.addedIds.length,
      resources: plan.resourceIds.length,
    };
    this.state.plan = null;
    this.state.phase = "waiting";
    this.log(
      `本轮完成：新增 ${this.state.lastRun.added} 条，更新 ${this.state.lastRun.updated} 条，识别 ${this.state.lastRun.resources} 条资源帖；将自动继续。`,
    );
    this.state.nextAt = new Date(
      this.now() + config.intervalMinutes * 60_000,
    ).toISOString();
  }
  private admit(post: WeiboCollectedPost) {
    if (!post.links.some((l) => l.provider && l.source !== "comment"))
      return false;
    if (
      !this.state.sources.some((a) => a.uid === post.authorId) &&
      this.state.sources.length < 100
    ) {
      this.state.sources.push({
        uid: post.authorId,
        name: post.author,
        foundAt: this.at(),
        checkedAt: null,
        evidenceUrl: post.url,
      });
      this.log(
        `发现资源博主：${post.author || post.authorId}，已加入自动跟进。`,
      );
    }
    for (const raw of post.topics) {
      const topic = raw.replaceAll("#", "").trim();
      if (
        topic.length < 2 ||
        topic.length > 30 ||
        /^(网盘|资源|分享|推荐)$/.test(topic)
      )
        continue;
      const query = `${topic} 网盘`;
      if (
        this.state.keywords.length < 50 &&
        !this.state.keywords.includes(query)
      )
        this.state.keywords.push(query);
    }
    return true;
  }
}
