import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  collectionApiUrl,
  collectionDesktopPayload,
  collectionDesktopUrl,
  collectionTarget,
  collectionWire,
  readCollectionWithFallback,
} from "../core/weibo/collection-api";
import {
  collectionCards,
  collectionComments,
  collectionLinks,
  collectionMetric,
  parseCollectedPost,
} from "../core/weibo/collection-parser";
import { WeiboCollectionStore } from "../core/weibo/collection-store";
import { WeiboCollection } from "../core/weibo/collection";
import { Database } from "../core/database";
import { AppError } from "../core/errors";
import {
  weiboCollectionFilter,
  weiboCollectionInput,
} from "../shared/weibo-collection";
import { collectionFixture, collectionPost } from "./weibo-collection-fixture";

const url = "https://weibo.com/7700761013/RucuntBv5";
test("采集目标限制到微博详情、主页或关键词，不接受任意地址或凭据", () => {
  assert.equal(collectionTarget("links", url), "RucuntBv5");
  assert.equal(
    collectionTarget("links", "https://m.weibo.cn/detail/5371978517055667"),
    "5371978517055667",
  );
  assert.equal(
    collectionTarget("author", "https://weibo.com/u/7700761013"),
    "7700761013",
  );
  for (const bad of [
    "https://weibo.com.evil.test/7700761013/RucuntBv5",
    "http://127.0.0.1/a",
    "https://u:p@weibo.com/7700761013/RucuntBv5",
    "https://weibo.com:8000/7700761013/RucuntBv5",
    "https://weibo.com/u/7700761013",
  ])
    assert.throws(() => collectionTarget("links", bad));
  const request = { kind: "search" as const, target: "资料 &page=9", page: 2 };
  const api = new URL(collectionApiUrl(request));
  assert.equal(api.searchParams.get("page"), "2");
  assert.equal(
    api.searchParams.get("containerid"),
    "100103type=1&q=资料 &page=9",
  );
  assert.equal(
    new URL(collectionDesktopUrl(request)).searchParams.get("q"),
    request.target,
  );
});

test("帖子指标只取根字段，真实零、网页约数和缺失分别保存", () => {
  const post = parseCollectedPost(collectionPost(), "2026-12-03T03:00:00Z");
  assert.equal(post.id, "5371978517055667");
  assert.deepEqual(post.metrics.reads, { value: null, display: null });
  assert.deepEqual(post.metrics.reposts, { value: 0, display: "0" });
  assert.deepEqual(collectionMetric("1.2万+"), {
    value: null,
    display: "1.2万+",
  });
  assert.deepEqual(collectionMetric("12,345"), {
    value: 12345,
    display: "12,345",
  });
  assert.equal(post.publishedAt, "2026-12-03T01:55:48.000Z");
  const longText = "完整资料说明".repeat(5000);
  assert.equal(
    parseCollectedPost(
      collectionPost(0, {
        isLongText: true,
        longText: { longTextContent: longText },
      }),
      post.collectedAt,
    ).text,
    longText,
  );
  assert.equal(
    parseCollectedPost(
      collectionPost(0, { created_at: "今天 09:55" }),
      post.collectedAt,
    ).publishedAt,
    null,
  );
  assert.throws(() =>
    parseCollectedPost(
      collectionPost(0, { id: 99999999999999999, mid: null }),
      post.collectedAt,
    ),
  );
});

test("正文 HTML、微博中转和短链元数据可提取，未知短链明确保留", () => {
  const wrapped = `https://weibo.cn/sinaurl?u=${encodeURIComponent("https://pan.baidu.com/s/1AbcDef?pwd=a123")}`;
  const links = collectionLinks(
    `<a href="${wrapped}">资料</a> https://t.cn/AbCd`,
    [],
    "body",
  );
  assert.equal(links[0].provider, "baidu");
  assert.equal(links[0].code, "a123");
  assert.equal(links[1].resolved, false);
  const mapped = collectionLinks(
    "https://t.cn/AbCd",
    [
      {
        short_url: "https://t.cn/AbCd",
        long_url: "https://pan.quark.cn/s/abc",
      },
    ],
    "body",
  );
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].provider, "quark");
  assert.equal(
    collectionLinks(
      '<a href="https://pan.quark.cn/s/abc">https://pan.quark.cn/s/abc</a> 提取码：b234',
      [],
      "body",
    )[0].code,
    "b234",
  );
  assert.equal(
    collectionLinks(
      "https://pan.quark.cn/s/a https://pan.quark.cn/s/b 提取码：b234",
      [],
      "body",
    )[0].code,
    "",
  );
});

test("评论按作者、普通用户和附带回复记录来源，游标不丢精度", () => {
  const result = collectionComments(
    {
      ok: 1,
      data: {
        data: [
          {
            id: "10001",
            user: { id: "7700761013" },
            text: "https://pan.quark.cn/s/aa",
            comments: [
              {
                id: "10002",
                user: { id: "2234567890" },
                text: "https://pan.xunlei.com/s/bb",
              },
            ],
          },
        ],
        max_id: "537197851705566711",
        max_id_type: 0,
      },
    },
    "7700761013",
  );
  assert.equal(result.count, 2);
  assert.equal(result.cursor, "537197851705566711");
  assert.equal(result.exhausted, false);
  assert.deepEqual(
    result.links.map((l) => l.source),
    ["authorComment", "comment"],
  );
  assert.throws(() => collectionComments({ ok: 1, data: {} }, "7700761013"));
});

test("移动卡片分组和桌面接口分别适配，登录和结构变化不冒充空数据", () => {
  assert.equal(
    collectionCards({
      ok: 1,
      data: { cards: [{ card_group: [{ mblog: collectionPost() }] }] },
    }).length,
    1,
  );
  assert.equal(
    collectionCards(
      collectionDesktopPayload(
        { kind: "author", target: "7700761013", page: 1 },
        { data: { list: [collectionPost()] } },
      ),
    ).length,
    1,
  );
  assert.throws(() => collectionCards({ ok: -100, url: "login" }));
  assert.throws(() => collectionCards({ ok: 1, data: { changed: [] } }));
  assert.throws(() => collectionWire(429, "{}"), /限制/);
  assert.throws(() => collectionWire(200, "<html>登录</html>"), /登录/);
});

test("链接任务实际执行、重复采集更新同一帖子、快照保留首次时间", async () => {
  const f = await collectionFixture();
  try {
    const input = weiboCollectionInput.parse({
      accountId: f.account.id,
      kind: "links",
      targets: [url, url],
      commentPages: 0,
    });
    const first = f.collection.start(input);
    await f.collection.settled();
    assert.equal(f.collection.overview().jobs[0].status, "completed");
    assert.equal(first.input.targets.length, 1);
    const before = f.collection.list(weiboCollectionFilter.parse({})).items[0];
    f.setReader(async () => ({
      ok: 1,
      data: collectionPost(0, { attitudes_count: 90 }),
    }));
    f.collection.start(input);
    await f.collection.settled();
    const page = f.collection.list(
      weiboCollectionFilter.parse({ links: "drive" }),
    );
    assert.equal(page.total, 1);
    assert.equal(page.items[0].metrics.likes.value, 90);
    assert.equal(page.items[0].firstSeenAt, before.firstSeenAt);
    assert.equal(f.collection.get(before.id).history.length, 2);
    assert.equal(f.collection.overview().jobs[0].updated, 1);
  } finally {
    await f.cleanup();
  }
});

test("列表去重、详情归属核对和搜索翻页均经过真实服务边界", async () => {
  let pages = 0;
  const f = await collectionFixture(async (_a, request) => {
    if (request.kind === "detail") return { ok: 1, data: collectionPost() };
    pages++;
    return {
      ok: 1,
      data: {
        cards:
          request.kind !== "comments" && request.page === 1
            ? [{ mblog: collectionPost() }, { mblog: collectionPost() }]
            : [],
      },
    };
  });
  try {
    f.collection.start(
      weiboCollectionInput.parse({
        accountId: f.account.id,
        kind: "search",
        targets: ["资料 网盘"],
        pages: 3,
        commentPages: 0,
      }),
    );
    await f.collection.settled();
    assert.equal(f.collection.overview().jobs[0].processed, 1);
    assert.equal(pages, 2);
    f.setReader(async (_a, request) =>
      request.kind === "detail"
        ? { ok: 1, data: collectionPost(1) }
        : { ok: 1, data: { cards: [{ mblog: collectionPost() }] } },
    );
    f.collection.start(
      weiboCollectionInput.parse({
        accountId: f.account.id,
        kind: "author",
        targets: ["7700761013"],
        commentPages: 0,
      }),
    );
    await f.collection.settled();
    assert.equal(f.collection.overview().jobs[0].status, "failed");
    assert.match(f.collection.overview().jobs[0].message, /不一致/);
    assert.equal(f.collection.list(weiboCollectionFilter.parse({})).total, 1);
  } finally {
    await f.cleanup();
  }
});

test("停止会取消当前请求，继续从未完成目标恢复，禁止并行启动", async () => {
  let began!: () => void;
  const ready = new Promise<void>((resolve) => {
    began = resolve;
  });
  const f = await collectionFixture(async (_a, _r, signal) => {
    began();
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      }),
    );
  });
  try {
    const input = weiboCollectionInput.parse({
      accountId: f.account.id,
      kind: "links",
      targets: [url],
      commentPages: 0,
    });
    const job = f.collection.start(input);
    await ready;
    assert.throws(() => f.collection.start(input), /运行中/);
    f.collection.stop(job.id);
    await f.collection.settled();
    assert.equal(f.collection.overview().jobs[0].status, "paused");
    f.setReader(async () => ({ ok: 1, data: collectionPost() }));
    f.collection.resume(job.id);
    await f.collection.settled();
    assert.equal(f.collection.overview().jobs[0].status, "completed");
    assert.equal(f.collection.overview().jobs[0].processed, 1);
  } finally {
    await f.cleanup();
  }
});

test("评论限流保存已读正文并停止；继续后重读未完成目标", async () => {
  const f = await collectionFixture(async (_a, r) => {
    if (r.kind === "comments")
      throw new AppError("WEIBO_COLLECTION_LIMIT", "微博暂时限制访问");
    return { ok: 1, data: collectionPost() };
  });
  try {
    const job = f.collection.start(
      weiboCollectionInput.parse({
        accountId: f.account.id,
        kind: "links",
        targets: [url],
      }),
    );
    await f.collection.settled();
    assert.equal(f.collection.overview().jobs[0].status, "failed");
    assert.equal(
      f.collection.list(weiboCollectionFilter.parse({})).items[0].commentScope,
      "failed",
    );
    f.setReader(async (_a, r) =>
      r.kind === "comments"
        ? { ok: 1, data: { data: [], max_id: 0 } }
        : { ok: 1, data: collectionPost() },
    );
    f.collection.resume(job.id);
    await f.collection.settled();
    assert.equal(f.collection.overview().jobs[0].status, "completed");
    assert.equal(f.collection.overview().jobs[0].processed, 1);
  } finally {
    await f.cleanup();
  }
});

test("重启只恢复为停止状态，不自行访问官网；快照最多保留三十次", async () => {
  const f = await collectionFixture();
  try {
    const store = new WeiboCollectionStore(f.app.db),
      at = "2026-12-03T03:00:00Z";
    const job = f.collection.start(
      weiboCollectionInput.parse({
        accountId: f.account.id,
        kind: "links",
        targets: [url],
        commentPages: 0,
      }),
    );
    await f.collection.settled();
    for (let i = 0; i < 35; i++)
      store.savePost(
        job.id,
        parseCollectedPost(collectionPost(), `${at}:${i}`),
      );
    assert.equal(f.collection.get("5371978517055667").history.length, 30);
    store.saveJob({ ...store.job(job.id), status: "running" });
    const calls = f.requests.length;
    const recovered = new WeiboCollection({
      db: f.app.db,
      accounts: f.app.websiteAccounts,
      ports: f.ports,
      changed: () => {},
    });
    assert.equal(recovered.overview().jobs[0].status, "paused");
    assert.equal(f.requests.length, calls);
    recovered.close();
  } finally {
    await f.cleanup();
  }
});

test("现有评论链接在未采集或读取失败后仍保留，筛选与导出不改变数据", async () => {
  const f = await collectionFixture();
  try {
    const store = new WeiboCollectionStore(f.app.db),
      job = f.collection.start(
        weiboCollectionInput.parse({
          accountId: f.account.id,
          kind: "links",
          targets: [url],
          commentPages: 0,
        }),
      );
    await f.collection.settled();
    const post = store.post("5371978517055667")!;
    post.links.push({
      url: "https://pan.baidu.com/s/1abc",
      provider: "baidu",
      code: "abcd",
      source: "authorComment",
      commentId: "10001",
      resolved: true,
    });
    store.savePost(job.id, post);
    store.savePost(
      job.id,
      parseCollectedPost(collectionPost(), "2026-12-03T09:00:00Z"),
    );
    assert.equal(
      store.post(post.id)!.links.some((l) => l.source === "authorComment"),
      true,
    );
    let exported = "";
    f.ports.saveFile = async (_name, bytes) => {
      exported = bytes.toString();
      return "/tmp/collection.csv";
    };
    assert.equal(
      await f.collection.export(weiboCollectionFilter.parse({ jobId: job.id })),
      "/tmp/collection.csv",
    );
    assert.match(exported, /未解析短链接/);
    assert.match(exported, /5371978517055667/);
    assert.equal(f.requests.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("v57数据库迁移添加采集表，保留原设置，重复打开不重复迁移", async () => {
  const dir = await mkdtemp(join(tmpdir(), "weibo-collection-migration-")),
    path = join(dir, "data.sqlite");
  try {
    const db = new Database(path);
    db.setSetting("keep", { value: 1 });
    db.db.exec(
      "DROP TABLE weibo_collection_samples; DROP TABLE weibo_collection_members; DROP TABLE weibo_collected_posts; DROP TABLE weibo_collection_jobs; PRAGMA user_version=57;",
    );
    db.close();
    const migrated = new Database(path);
    assert.equal(
      migrated.get<{ user_version: number }>("PRAGMA user_version")!
        .user_version,
      58,
    );
    assert.deepEqual(migrated.setting("keep", null), { value: 1 });
    assert.equal(new WeiboCollectionStore(migrated).jobs().length, 0);
    migrated.close();
    new Database(path).close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("移动会话受限时复用桌面读取；限流和取消均不继续切换请求", async () => {
  const request = { kind: "author" as const, target: "7700761013", page: 1 };
  const calls: string[] = [],
    signal = new AbortController().signal;
  const result = await readCollectionWithFallback(
    request,
    signal,
    async (url) => {
      calls.push(new URL(url).hostname);
      return url.includes("m.weibo.cn")
        ? { ok: -100 }
        : { ok: 1, data: { list: [collectionPost()] } };
    },
    async () => {
      throw Error("not search");
    },
  );
  assert.equal(collectionCards(result).length, 1);
  assert.deepEqual(calls, ["m.weibo.cn", "weibo.com"]);
  let limited = 0;
  await assert.rejects(
    readCollectionWithFallback(
      request,
      signal,
      async () => {
        limited++;
        throw new AppError("WEIBO_COLLECTION_LIMIT", "限流");
      },
      async () => null,
    ),
    /限流/,
  );
  assert.equal(limited, 1);
  const abort = new AbortController();
  await assert.rejects(
    readCollectionWithFallback(
      request,
      abort.signal,
      async () => {
        abort.abort();
        throw Error("aborted");
      },
      async () => null,
    ),
  );
});

test("应用注册表通过真实采集端口执行新接口，本地查询不访问官网", async () => {
  const f = await collectionFixture();
  try {
    const before = f.requests.length;
    const initial = await f.app.invoke("weibo.collection.overview") as { busy: boolean };
    assert.equal(initial.busy, false);
    assert.equal(f.requests.length, before);
    await f.app.invoke("weibo.collection.start", { accountId: f.account.id, kind: "links", targets: [url], maxPosts: 1, commentPages: 0 });
    await f.app.weiboCollection.settled();
    const result = await f.app.invoke("weibo.collection.list", {}) as { total: number };
    assert.equal(result.total, 1);
    assert.equal(f.requests.length, before + 1);
  } finally { await f.cleanup(); }
});

test("再次采集少量评论时保留较早发现的链接并标注各自时间", async () => {
  const f = await collectionFixture();
  try {
    const store = new WeiboCollectionStore(f.app.db);
    const job = f.collection.start(
      weiboCollectionInput.parse({
        accountId: f.account.id,
        kind: "links",
        targets: [url],
        commentPages: 0,
      }),
    );
    await f.collection.settled();
    const before = parseCollectedPost(collectionPost(), "2026-12-02T01:00:00Z");
    before.commentScope = "partial";
    before.commentsCheckedAt = before.collectedAt;
    before.links.push({
      url: "https://pan.baidu.com/s/1earlier",
      provider: "baidu",
      source: "authorComment",
      commentId: "10001",
      resolved: true,
      code: "",
    });
    store.savePost(job.id, before);
    const after = parseCollectedPost(collectionPost(), "2026-12-03T01:00:00Z");
    after.commentScope = "partial";
    after.commentsCheckedAt = after.collectedAt;
    store.savePost(job.id, after);
    const link = store
      .post(after.id)!
      .links.find((l) => l.source === "authorComment")!;
    assert.equal(link.observedAt, "2026-12-02T01:00:00Z");
  } finally {
    await f.cleanup();
  }
});
