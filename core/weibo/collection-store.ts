import type { DatabaseSync } from "node:sqlite";
import type {
  WeiboCollectedPost,
  WeiboCollectionFilter,
  WeiboCollectionJob,
} from "../../shared/weibo-collection";
import type { Database } from "../database";
import { AppError } from "../errors";

export function migrateWeiboCollection(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE weibo_collection_jobs(id TEXT PRIMARY KEY,status TEXT NOT NULL,updated_at TEXT NOT NULL,reading TEXT NOT NULL);
    CREATE INDEX weibo_collection_jobs_updated ON weibo_collection_jobs(updated_at DESC);
    CREATE TABLE weibo_collected_posts(id TEXT PRIMARY KEY,author_id TEXT NOT NULL,author TEXT NOT NULL,text TEXT NOT NULL,published_at TEXT,collected_at TEXT NOT NULL,first_seen_at TEXT NOT NULL,likes INTEGER,comments INTEGER,reposts INTEGER,has_drive INTEGER NOT NULL,has_short INTEGER NOT NULL,reading TEXT NOT NULL);
    CREATE INDEX weibo_collected_posts_collected ON weibo_collected_posts(collected_at DESC,id);
    CREATE INDEX weibo_collected_posts_author ON weibo_collected_posts(author_id,published_at DESC);
    CREATE TABLE weibo_collection_members(job_id TEXT NOT NULL REFERENCES weibo_collection_jobs(id),post_id TEXT NOT NULL REFERENCES weibo_collected_posts(id),PRIMARY KEY(job_id,post_id));
    CREATE TABLE weibo_collection_samples(sequence INTEGER PRIMARY KEY,post_id TEXT NOT NULL REFERENCES weibo_collected_posts(id),at TEXT NOT NULL,metrics TEXT NOT NULL);
    CREATE INDEX weibo_collection_samples_post ON weibo_collection_samples(post_id,sequence DESC);
  `);
}

export class WeiboCollectionStore {
  constructor(private db: Database) {}
  jobs() {
    return this.db
      .all<{ reading: string }>(
        "SELECT reading FROM weibo_collection_jobs ORDER BY updated_at DESC LIMIT 30",
      )
      .map((r) => JSON.parse(r.reading) as WeiboCollectionJob);
  }
  job(id: string) {
    const r = this.db.get<{ reading: string }>(
      "SELECT reading FROM weibo_collection_jobs WHERE id=?",
      id,
    );
    if (!r) throw new AppError("NOT_FOUND", "采集任务不存在，请刷新后重试。");
    return JSON.parse(r.reading) as WeiboCollectionJob;
  }
  saveJob(job: WeiboCollectionJob) {
    this.db.run(
      "INSERT INTO weibo_collection_jobs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,reading=excluded.reading",
      job.id,
      job.status,
      job.updatedAt,
      JSON.stringify(job),
    );
  }
  interrupted() {
    return this.db
      .all<{ reading: string }>(
        "SELECT reading FROM weibo_collection_jobs WHERE status='running'",
      )
      .map((r) => JSON.parse(r.reading) as WeiboCollectionJob);
  }
  post(id: string): WeiboCollectedPost | null {
    const r = this.db.get<{ reading: string }>(
      "SELECT reading FROM weibo_collected_posts WHERE id=?",
      id,
    );
    return r ? (JSON.parse(r.reading) as WeiboCollectedPost) : null;
  }
  belongs(jobId: string, id: string) {
    return !!this.db.get(
      "SELECT 1 FROM weibo_collection_members WHERE job_id=? AND post_id=?",
      jobId,
      id,
    );
  }
  savePost(jobId: string, post: WeiboCollectedPost, completed = true) {
    const old = this.post(post.id);
    post.firstSeenAt = old?.firstSeenAt ?? post.collectedAt;
    post.links = post.links.map((link) => ({
      ...link,
      observedAt:
        link.observedAt ??
        (link.source === "body"
          ? post.collectedAt
          : post.commentsCheckedAt || post.collectedAt),
    }));
    // Comment pagination is an observation, never an authoritative replacement.
    // Keep older discoveries with their own timestamp instead of making them fresh.
    if (old)
      post.links = [
        ...old.links
          .filter((l) => l.source !== "body")
          .map((link) => ({
            ...link,
            observedAt:
              link.observedAt ?? old.commentsCheckedAt ?? old.collectedAt,
          })),
        ...post.links,
      ];
    if (old && !post.commentsCheckedAt) {
      post.commentCount = old.commentCount;
      post.commentsCheckedAt = old.commentsCheckedAt;
    }
    post.links = [
      ...new Map(
        post.links.map((l) => [`${l.url}\0${l.source}\0${l.commentId}`, l]),
      ).values(),
    ];
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO weibo_collected_posts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET author_id=excluded.author_id,author=excluded.author,text=excluded.text,published_at=excluded.published_at,collected_at=excluded.collected_at,likes=excluded.likes,comments=excluded.comments,reposts=excluded.reposts,has_drive=excluded.has_drive,has_short=excluded.has_short,reading=excluded.reading`,
        post.id,
        post.authorId,
        post.author,
        post.text,
        post.publishedAt,
        post.collectedAt,
        post.firstSeenAt,
        post.metrics.likes.value,
        post.metrics.comments.value,
        post.metrics.reposts.value,
        Number(post.links.some((l) => !!l.provider)),
        Number(post.links.some((l) => !l.resolved)),
        JSON.stringify(post),
      );
      if (completed)
        this.db.run(
          "INSERT OR IGNORE INTO weibo_collection_members VALUES(?,?)",
          jobId,
          post.id,
        );
      this.db.run(
        "INSERT INTO weibo_collection_samples(post_id,at,metrics) VALUES(?,?,?)",
        post.id,
        post.collectedAt,
        JSON.stringify(post.metrics),
      );
      this.db.run(
        "DELETE FROM weibo_collection_samples WHERE post_id=? AND sequence NOT IN (SELECT sequence FROM weibo_collection_samples WHERE post_id=? ORDER BY sequence DESC LIMIT 30)",
        post.id,
        post.id,
      );
    });
    return !!old;
  }
  get(id: string) {
    const post = this.post(id);
    if (!post)
      throw new AppError("NOT_FOUND", "采集结果不存在，请刷新后重试。");
    return {
      post,
      history: this.db
        .all<{ at: string; metrics: string }>(
          "SELECT at,metrics FROM weibo_collection_samples WHERE post_id=? ORDER BY sequence DESC LIMIT 30",
          id,
        )
        .map((r) => ({
          at: r.at,
          metrics: JSON.parse(r.metrics) as WeiboCollectedPost["metrics"],
        })),
    };
  }
  list(filter: WeiboCollectionFilter, exporting = false) {
    const where: string[] = [],
      values: (string | number)[] = [];
    if (filter.query) {
      where.push(
        "(instr(p.text,?)>0 OR instr(p.author,?)>0 OR instr(p.author_id,?)>0)",
      );
      values.push(filter.query, filter.query, filter.query);
    }
    if (filter.jobId) {
      where.push(
        "EXISTS(SELECT 1 FROM weibo_collection_members m WHERE m.post_id=p.id AND m.job_id=?)",
      );
      values.push(filter.jobId);
    }
    if (filter.links === "drive") where.push("p.has_drive=1");
    if (filter.links === "short") where.push("p.has_short=1");
    if (filter.links === "none") where.push("p.has_drive=0 AND p.has_short=0");
    const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
    const total = this.db.get<{ n: number }>(
      `SELECT count(*) AS n FROM weibo_collected_posts p${clause}`,
      ...values,
    )!.n;
    if (exporting && total > 10_000)
      throw new AppError(
        "WEIBO_COLLECTION_EXPORT_LIMIT",
        "单次最多导出 10000 条，请按任务或关键词筛选后导出。",
      );
    const order = {
      collectedAt: "collected_at",
      publishedAt: "published_at",
      likes: "likes",
      comments: "comments",
      reposts: "reposts",
    }[filter.sort];
    const pageSize = 20,
      page = exporting
        ? 1
        : Math.min(filter.page, Math.max(1, Math.ceil(total / pageSize)));
    const items = this.db
      .all<{ reading: string }>(
        `SELECT p.reading FROM weibo_collected_posts p${clause} ORDER BY p.${order} DESC,p.id DESC LIMIT ? OFFSET ?`,
        ...values,
        exporting ? 10000 : pageSize,
        exporting ? 0 : (page - 1) * pageSize,
      )
      .map((r) => JSON.parse(r.reading) as WeiboCollectedPost);
    return { items, total, page, pageSize };
  }
}
