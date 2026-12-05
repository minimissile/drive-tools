import test from "node:test";
import assert from "node:assert/strict";
import { collectionFixture, collectionPost } from "./weibo-collection-fixture";
import { WeiboDiscovery } from "../core/weibo/discovery";
import { weiboAutomaticInput } from "../shared/weibo-collection";
import { AppError } from "../core/errors";
import { WeiboCollection } from "../core/weibo/collection";
import { setTimeout as delay } from "node:timers/promises";

test("无需链接、博主或关键词即可自动搜索、发现资源博主并跟进，随后安排下一轮", async () => {
  const f = await collectionFixture();
  try {
    f.discovery.start(
      weiboAutomaticInput.parse({ accountId: f.account.id, commentPages: 0 }),
    );
    await f.discovery.settled();
    const state = f.discovery.snapshot();
    assert.equal(state.enabled, true);
    assert.equal(state.phase, "waiting");
    assert.equal(state.rounds, 1);
    assert.ok(state.nextAt && Date.parse(state.nextAt) > Date.now());
    assert.equal(state.sources[0].uid, "7700761013");
    assert.ok(state.sources[0].checkedAt);
    assert.ok(state.keywords.includes("资料整理 网盘"));
    const requests = f.requests as { kind: string; target: string }[];
    assert.equal(requests.filter((r) => r.kind === "search").length, 3);
    assert.ok(
      requests.some((r) => r.kind === "author" && r.target === "7700761013"),
    );
    assert.equal(state.lastRun?.resources, 1);
    const priorQueries = requests
      .filter((r) => r.kind === "search")
      .map((r) => r.target);
    f.discovery.runNow();
    await f.discovery.settled();
    assert.equal(f.discovery.snapshot().rounds, 2);
    assert.ok(
      requests
        .filter((r) => r.kind === "search")
        .slice(3)
        .some((r) => !priorQueries.includes(r.target)),
    );
  } finally {
    await f.cleanup();
  }
});

test("只有其他用户评论带链接不将原博主加入资源来源，未解析短链不冒充网盘资源", async () => {
  const f = await collectionFixture(async (_a, r) =>
    r.kind === "comments"
      ? {
          ok: 1,
          data: {
            data: [
              {
                id: "10001",
                user: { id: "9999999999" },
                text: "https://pan.quark.cn/s/other",
              },
            ],
            max_id: 0,
          },
        }
      : r.kind === "detail"
        ? {
            ok: 1,
            data: collectionPost(0, { text: "推荐话题 https://t.cn/Short" }),
          }
        : { ok: 1, data: { cards: [{ mblog: collectionPost() }] } },
  );
  try {
    f.discovery.start(weiboAutomaticInput.parse({ accountId: f.account.id }));
    await f.discovery.settled();
    assert.equal(f.discovery.snapshot().sources.length, 0);
    assert.equal(f.discovery.snapshot().lastRun?.resources, 0);
    assert.equal(
      f.requests.some((r) => (r as { kind: string }).kind === "author"),
      false,
    );
  } finally {
    await f.cleanup();
  }
});

test("暂停会取消自己的读取、保留断点；明确继续后恢复，不重复完成已有批次", async () => {
  let ready!: () => void;
  const began = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const f = await collectionFixture(async (_a, _r, signal) => {
    ready();
    return new Promise((_res, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      }),
    );
  });
  try {
    const config = weiboAutomaticInput.parse({
      accountId: f.account.id,
      commentPages: 0,
    });
    f.discovery.start(config);
    await began;
    const jobId = f.discovery.snapshot().activeJobId;
    f.discovery.stop();
    await f.discovery.settled();
    assert.equal(f.discovery.snapshot().enabled, false);
    assert.equal(f.discovery.snapshot().nextAt, null);
    f.setReader(async (_a, r) =>
      r.kind === "detail"
        ? { ok: 1, data: collectionPost() }
        : { ok: 1, data: { cards: [{ mblog: collectionPost() }] } },
    );
    f.discovery.start(config);
    await f.discovery.settled();
    assert.equal(f.discovery.snapshot().rounds, 1);
    assert.equal(f.collection.job(jobId!).status, "completed");
  } finally {
    await f.cleanup();
  }
});

test("限流立即暂停自动采集，不切换账号或持续重试", async () => {
  const f = await collectionFixture(async () => {
    throw new AppError("WEIBO_COLLECTION_LIMIT", "微博暂时限制访问");
  });
  try {
    f.discovery.start(weiboAutomaticInput.parse({ accountId: f.account.id }));
    await f.discovery.settled();
    const state = f.discovery.snapshot();
    assert.equal(state.enabled, false);
    assert.equal(state.phase, "blocked");
    assert.equal(state.nextAt, null);
    assert.equal(f.requests.length, 1);
    assert.throws(() => f.discovery.runNow(), /先启动/);
  } finally {
    await f.cleanup();
  }
});

test("网络错误保留当前来源并延后重试，下一次唤醒复用原任务", async () => {
  const f = await collectionFixture(async () => {
    throw new AppError("WEIBO_COLLECTION_HTTP", "HTTP 503");
  });
  try {
    f.discovery.start(
      weiboAutomaticInput.parse({ accountId: f.account.id, commentPages: 0 }),
    );
    await f.discovery.settled();
    const first = f.discovery.snapshot();
    assert.equal(first.enabled, true);
    assert.equal(first.phase, "waiting");
    assert.ok(first.nextAt);
    const jobId = first.activeJobId;
    f.setReader(async (_a, r) =>
      r.kind === "detail"
        ? { ok: 1, data: collectionPost() }
        : { ok: 1, data: { cards: [{ mblog: collectionPost() }] } },
    );
    f.discovery.runNow();
    await f.discovery.settled();
    assert.equal(f.collection.job(jobId!).status, "completed");
    assert.equal(f.discovery.snapshot().rounds, 1);
  } finally {
    await f.cleanup();
  }
});

test("自动采集等待手动任务且暂停时不停止他人的采集", async () => {
  let ready!: () => void;
  const began = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const f = await collectionFixture(async (_a, _r, signal) => {
    ready();
    return new Promise((_res, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      }),
    );
  });
  try {
    const job = f.collection.start({
      accountId: f.account.id,
      kind: "links",
      targets: ["https://weibo.com/7700761013/RucuntBv5"],
      pages: 1,
      maxPosts: 1,
      commentPages: 0,
    });
    await began;
    f.discovery.start(weiboAutomaticInput.parse({ accountId: f.account.id }));
    assert.equal(f.discovery.snapshot().phase, "waiting");
    f.discovery.stop();
    assert.equal(f.collection.job(job.id).status, "running");
    f.collection.stop(job.id);
    await f.collection.settled();
  } finally {
    await f.cleanup();
  }
});

test("已开启的持续采集保留配置和来源，重建服务恢复等待计划", async () => {
  const f = await collectionFixture();
  let restarted: WeiboDiscovery | undefined;
  try {
    f.discovery.start(
      weiboAutomaticInput.parse({ accountId: f.account.id, commentPages: 0 }),
    );
    await f.discovery.settled();
    const first = f.discovery.snapshot(),
      requests = f.requests.length;
    f.discovery.close();
    restarted = new WeiboDiscovery({
      db: f.app.db,
      accounts: f.app.websiteAccounts,
      collection: f.collection,
      changed: () => {},
    });
    const state = restarted.snapshot();
    assert.equal(state.enabled, true);
    assert.equal(state.nextAt, first.nextAt);
    assert.equal(state.sources.length, 1);
    assert.equal(f.requests.length, requests);
  } finally {
    restarted?.close();
    await f.cleanup();
  }
});

test("进程中断后定时器自动续接原批次，不需再次填写来源或点击开始", async () => {
  let ready!: () => void;
  const began = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const f = await collectionFixture(async (_a, _r, signal) => {
    ready();
    return new Promise((_res, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      }),
    );
  });
  let restarted: WeiboDiscovery | undefined,
    collector: WeiboCollection | undefined;
  try {
    f.discovery.start(
      weiboAutomaticInput.parse({ accountId: f.account.id, commentPages: 0 }),
    );
    await began;
    const jobId = f.discovery.snapshot().activeJobId!;
    f.discovery.close();
    f.collection.close();
    await f.discovery.settled();
    f.setReader(async (_a, r) =>
      r.kind === "detail"
        ? { ok: 1, data: collectionPost() }
        : { ok: 1, data: { cards: [{ mblog: collectionPost() }] } },
    );
    collector = new WeiboCollection({
      db: f.app.db,
      accounts: f.app.websiteAccounts,
      ports: f.ports,
      changed: () => {},
      requestGapMs: 0,
    });
    restarted = new WeiboDiscovery({
      db: f.app.db,
      accounts: f.app.websiteAccounts,
      collection: collector,
      changed: () => {},
      batchDelayMs: 0,
    });
    for (let i = 0; i < 100 && restarted.snapshot().rounds < 1; i++) {
      await delay(5);
      await restarted.settled();
    }
    assert.equal(restarted.snapshot().rounds, 1);
    assert.equal(collector.job(jobId).status, "completed");
    assert.equal(restarted.snapshot().enabled, true);
  } finally {
    restarted?.close();
    collector?.close();
    await restarted?.settled();
    await f.cleanup();
  }
});
