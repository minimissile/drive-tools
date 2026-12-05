import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type {
  WeiboCollectedPost,
  WeiboCollectionInput,
  WeiboCollectionJob,
  WeiboCollectionFilter,
  WeiboCollectionRequest,
} from "../../shared/weibo-collection";
import { weiboCollectionInput } from "../../shared/weibo-collection";
import type { WebsiteAccounts } from "../website-accounts";
import type { AppPorts } from "../ports";
import type { Database } from "../database";
import { AppError, safeMessage } from "../errors";
import { csv } from "../csv";
import { collectionTarget } from "./collection-api";
import {
  collectionCards,
  collectionComments,
  collectionPayload,
  parseCollectedPost,
} from "./collection-parser";
import { WeiboCollectionStore } from "./collection-store";

export class WeiboCollection {
  private store: WeiboCollectionStore;
  private active: {
    id: string;
    controller: AbortController;
    done?: Promise<void>;
  } | null = null;
  private closed = false;
  constructor(
    private deps: {
      db: Database;
      accounts: Pick<WebsiteAccounts, "get" | "use">;
      ports: AppPorts;
      changed(): void;
      requestGapMs?: number;
    },
  ) {
    this.store = new WeiboCollectionStore(deps.db);
    for (const job of this.store.interrupted()) {
      job.status = "paused";
      job.pauseReason = "restart";
      job.message = "上次采集已中断，结果和断点已保留，请手动继续。";
      this.store.saveJob(job);
    }
  }
  get isBusy() {
    return !!this.active;
  }
  overview() {
    return { busy: this.isBusy, jobs: this.store.jobs() };
  }
  list(filter: WeiboCollectionFilter) {
    return this.store.list(filter);
  }
  get(id: string) {
    return this.store.get(id);
  }
  job(id: string) {
    return this.store.job(id);
  }
  start(raw: WeiboCollectionInput) {
    this.assertIdle();
    const input = weiboCollectionInput.parse(raw);
    input.targets = [
      ...new Set(input.targets.map((t) => collectionTarget(input.kind, t))),
    ];
    const account = this.deps.accounts.get(input.accountId);
    if (account.provider !== "weibo")
      throw new AppError(
        "WEBSITE_PROVIDER_MISMATCH",
        "请选择微博账号进行采集。",
      );
    if (!this.deps.ports.weiboCollection)
      throw new AppError(
        "WEIBO_COLLECTION_UNAVAILABLE",
        "采集后端尚未加载，请点击顶部「应用更新并重启」后重试。",
      );
    const at = new Date().toISOString();
    const job: WeiboCollectionJob = {
      id: `wc_${randomUUID()}`,
      input,
      status: "running",
      targetIndex: 0,
      page: 1,
      processed: 0,
      added: 0,
      updated: 0,
      failed: 0,
      warnings: [],
      message: "等待账号环境，准备采集。",
      createdAt: at,
      updatedAt: at,
    };
    this.store.saveJob(job);
    this.launch(job);
    return structuredClone(job);
  }
  resume(id: string) {
    this.assertIdle();
    const job = this.store.job(id);
    if (job.status === "completed")
      throw new AppError(
        "WEIBO_COLLECTION_COMPLETE",
        "此任务已完成。需要更新指标时，请重新采集相应链接或来源。",
      );
    job.input = weiboCollectionInput.parse(job.input);
    job.status = "running";
    delete job.errorCode;
    delete job.pauseReason;
    this.launch(job);
    return structuredClone(job);
  }
  stop(id: string) {
    if (this.active?.id !== id)
      throw new AppError(
        "WEIBO_COLLECTION_NOT_RUNNING",
        "此任务当前没有运行，请刷新任务状态。",
      );
    this.active.controller.abort();
  }
  async settled() {
    await this.active?.done;
  }
  close() {
    this.closed = true;
    this.active?.controller.abort();
  }
  private assertIdle() {
    if (this.closed)
      throw new AppError(
        "WEIBO_COLLECTION_CLOSED",
        "工作空间正在关闭，请重新打开后重试。",
      );
    if (this.active)
      throw new AppError(
        "WEIBO_COLLECTION_BUSY",
        "已有微博采集任务运行中，请等待完成或先停止。",
      );
  }
  private persist(job: WeiboCollectionJob) {
    if (this.closed) return;
    job.updatedAt = new Date().toISOString();
    this.store.saveJob(job);
    this.deps.changed();
  }
  private warn(job: WeiboCollectionJob, message: string) {
    job.warnings = [...job.warnings, message].slice(-50);
  }
  private launch(job: WeiboCollectionJob) {
    const active = {
      id: job.id,
      controller: new AbortController(),
      done: undefined as Promise<void> | undefined,
    };
    this.active = active;
    this.persist(job);
    active.done = this.run(job, active.controller.signal)
      .catch((error) => {
        job.status = active.controller.signal.aborted ? "paused" : "failed";
        if (active.controller.signal.aborted) job.pauseReason = "user";
        else
          job.errorCode =
            error instanceof AppError ? error.code : "WEIBO_COLLECTION_FAILED";
        job.message = active.controller.signal.aborted
          ? "已停止，结果和断点已保留，可继续采集。"
          : safeMessage(error);
      })
      .finally(() => {
        if (this.active === active) this.active = null;
        this.persist(job);
      });
  }
  private async run(job: WeiboCollectionJob, signal: AbortSignal) {
    const checkpoint = () => {
      signal.throwIfAborted();
      if (this.closed) throw new Error("closed");
    };
    await this.deps.accounts.use(
      job.input.accountId,
      "weibo",
      async (account) => {
        checkpoint();
        let requests = 0;
        const read = async (request: WeiboCollectionRequest) => {
          checkpoint();
          if (requests++)
            await wait(this.deps.requestGapMs ?? 1200, undefined, { signal });
          checkpoint();
          const value = await this.deps.ports.weiboCollection!.read(
            account,
            request,
            signal,
          );
          checkpoint();
          return value;
        };
        const accept = async (raw: unknown) => {
          checkpoint();
          const listing = parseCollectedPost(raw, new Date().toISOString());
          if (this.store.belongs(job.id, listing.id)) return;
          const payload = collectionPayload(
            await read({ kind: "detail", target: listing.bid }),
          );
          const post = parseCollectedPost(
            payload.data?.id ? payload.data : payload,
            new Date().toISOString(),
          );
          if (post.id !== listing.id || post.authorId !== listing.authorId)
            throw new AppError(
              "WEIBO_COLLECTION_MISMATCH",
              "微博详情与列表身份不一致，已停止以免混入其他帖子。",
            );
          await comments(post);
          checkpoint();
          if (this.store.savePost(job.id, post)) job.updated++;
          else job.added++;
          job.processed++;
          job.message = `已采集 ${job.processed} 条，当前：${post.author || post.authorId}`;
          this.persist(job);
        };
        const comments = async (post: WeiboCollectedPost) => {
          if (!job.input.commentPages) return;
          post.commentScope = "partial";
          let cursor = "",
            cursorType = 0;
          const seen = new Set<string>();
          const commentIds = new Set<string>();
          try {
            for (let page = 0; page < job.input.commentPages; page++) {
              const result = collectionComments(
                await read({
                  kind: "comments",
                  target: post.id,
                  authorId: post.authorId,
                  cursor,
                  cursorType,
                }),
                post.authorId,
              );
              post.links.push(...result.links);
              for (const id of result.ids) commentIds.add(id);
              post.commentCount = commentIds.size;
              post.commentsCheckedAt = new Date().toISOString();
              if (result.exhausted) {
                post.commentScope = "exhausted";
                break;
              }
              if (!result.cursor || seen.has(result.cursor)) break;
              seen.add(result.cursor);
              cursor = result.cursor;
              cursorType = result.cursorType;
            }
          } catch (error) {
            checkpoint();
            post.commentScope = "failed";
            post.warnings.push(
              "评论未完整取得，已保留正文和本次已取得的链接。",
            );
            this.warn(job, `${post.url}：评论读取失败。${safeMessage(error)}`);
            // Rate limits stop the entire job instead of immediately requesting the next post.
            if (
              error instanceof AppError &&
              [
                "WEIBO_COLLECTION_LIMIT",
                "WEIBO_COLLECTION_LOGIN",
                "WEIBO_COLLECTION_RESPONSE",
              ].includes(error.code)
            ) {
              this.store.savePost(job.id, post, false);
              throw error;
            }
          }
        };
        while (
          job.targetIndex < job.input.targets.length &&
          job.processed < job.input.maxPosts
        ) {
          checkpoint();
          const target = job.input.targets[job.targetIndex];
          job.message = `采集 ${job.targetIndex + 1}/${job.input.targets.length}：${target} · 第 ${job.page} 页`;
          this.persist(job);
          if (job.input.kind === "links") {
            const payload = collectionPayload(
              await read({ kind: "detail", target }),
            );
            const post = parseCollectedPost(
              payload.data?.id ? payload.data : payload,
              new Date().toISOString(),
            );
            if (post.id !== target && post.bid !== target)
              throw new AppError(
                "WEIBO_COLLECTION_MISMATCH",
                "微博响应与输入链接不一致，未写入采集结果。",
              );
            if (!this.store.belongs(job.id, post.id)) {
              await comments(post);
              checkpoint();
              if (this.store.savePost(job.id, post)) job.updated++;
              else job.added++;
              job.processed++;
            }
            job.targetIndex++;
          } else {
            const cards = collectionCards(
              await read({ kind: job.input.kind, target, page: job.page }),
            );
            for (const card of cards) {
              if (job.processed >= job.input.maxPosts) break;
              try {
                await accept(card);
              } catch (error) {
                checkpoint();
                if (
                  !(error instanceof AppError) ||
                  error.code !== "WEIBO_COLLECTION_FORMAT"
                )
                  throw error;
                job.failed++;
                this.warn(job, `第 ${job.page} 页有一条数据无法核对，已跳过。`);
              }
            }
            if (!cards.length || job.page >= job.input.pages) {
              job.targetIndex++;
              job.page = 1;
            } else job.page++;
          }
          this.persist(job);
        }
        checkpoint();
        job.status = "completed";
        job.message = `采集完成：新增 ${job.added} 条，更新 ${job.updated} 条，跳过 ${job.failed} 条。${job.processed >= job.input.maxPosts ? "已达到本次采集上限。" : ""}`;
      },
      "微博数据采集",
    );
  }
  async export(filter: WeiboCollectionFilter) {
    const { items } = this.store.list(filter, true);
    return this.deps.ports.saveFile(
      "盘序-微博数据采集.csv",
      Buffer.from(
        csv([
          [
            "微博ID",
            "原帖链接",
            "作者",
            "作者UID",
            "发布时间原文",
            "正文",
            "话题",
            "阅读量原文",
            "点赞原文",
            "评论原文",
            "转发原文",
            "网盘链接与提取码",
            "未解析短链接",
            "评论采集范围",
            "评论采集时间",
            "首次采集",
            "最新采集",
          ],
          ...items.map((p) => [
            p.id,
            p.url,
            p.author,
            p.authorId,
            p.publishedDisplay,
            p.text,
            p.topics.join(" "),
            p.metrics.reads.display,
            p.metrics.likes.display,
            p.metrics.comments.display,
            p.metrics.reposts.display,
            p.links
              .filter((l) => l.provider)
              .map(
                (l) =>
                  `${l.url}${l.code ? ` 提取码：${l.code}` : ""} [${{ body: "正文", authorComment: "作者评论", comment: "其他用户评论" }[l.source]}] 记录于 ${l.observedAt ?? p.collectedAt}`,
              )
              .join("\n"),
            p.links
              .filter((l) => !l.resolved)
              .map((l) => l.url)
              .join("\n"),
            p.commentScope,
            p.commentsCheckedAt,
            p.firstSeenAt,
            p.collectedAt,
          ]),
        ]),
      ),
    );
  }
}
