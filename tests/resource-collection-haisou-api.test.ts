import test from "node:test";
import assert from "node:assert/strict";
import {
  HaisouApi,
  haisouApiKey,
} from "../core/resource-collection/haisou-api";
import { AppError } from "../core/errors";
import { fixture } from "./helpers";
import { ZhidaoOperations } from "../core/zhidao/service";
import { collectionInput } from "../shared/zhidao";
import { collectionDriveType } from "../shared/resource-collection";
import { collectionApiTarget } from "../desktop/collection-api-network";

const fakeKey = "idr_unit_fixture_key";
const signal = () => new AbortController().signal;
const input = {
  mode: "fuzzy" as const,
  keywords: ["烘焙教程"],
  count: 100,
  accountIds: [],
  zhidao: false,
  pansou: false,
  haisouApi: true,
};
const item = (
  shareUrl = "https://pan.quark.cn/s/lesson",
  title = "<em>烘焙</em> &amp; 教程",
) => ({ hsid: "lesson", shareUrl, title, sharePwd: "a1b2" });
const response = (items = [item()], page = 1, total = 1) => ({
  code: 0,
  credits: 0.5,
  requestId: "idr_api_fixture",
  result: {
    items,
    pagination: {
      page,
      pageSize: 20,
      total,
      totalPages: Math.ceil(total / 20),
    },
  },
});

test("海搜 API 使用独立 Key 的单次 POST，解析结果、提取码和计费回执", async () => {
  let calls = 0;
  const client = new HaisouApi(
    async () => fakeKey,
    async (url, init) => {
      calls++;
      const target = new URL(String(url));
      assert.equal(
        target.origin + target.pathname,
        "https://apiok.us/api/b9d1/search",
      );
      assert.equal(target.searchParams.get("apikey"), fakeKey);
      assert.equal(init?.method, "POST");
      assert.equal(init?.redirect, "error");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.query, "烘焙教程");
      assert.equal(body.pageSize, 20);
      assert.equal(body.page, 2);
      assert.equal(body.searchIn, "title");
      assert.ok(body.platforms.includes("yidong"));
      return Response.json(
        response(
          [
            item(),
            item("https://drive.uc.cn/s/uc"),
            item("https://pan.baidu.com.evil.example/s/trap"),
          ],
          2,
          41,
        ),
      );
    },
  );
  const result = await client.search(" 烘焙教程 ", 2, signal());
  assert.equal(calls, 1);
  assert.equal(result.hasMore, true);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].name, "烘焙 & 教程");
  assert.equal(result.rows[0].code, "a1b2");
  assert.equal(result.rows[0].sourceName, "海搜 API · iDataRiver");
  assert.deepEqual(
    result.rows.map((row) => collectionDriveType(row.link)),
    ["quark", "uc"],
  );
  assert.deepEqual(result.receipt, {
    credits: 0.5,
    requestId: "idr_api_fixture",
  });
});

test("HTTP 200 业务失败、已扣费错误及结构变化均不当作无结果或自动重试", async () => {
  for (const raw of [
    {
      code: 1005,
      credits: 2,
      requestId: "idr_api_failed",
      msg: `never echo ${fakeKey}`,
    },
    { code: 0, credits: 2, result: { unexpected: [] } },
    response([], 1, 20),
    response([item()], 2, 1),
  ]) {
    let calls = 0;
    const client = new HaisouApi(
      async () => fakeKey,
      async () => {
        calls++;
        return Response.json(raw);
      },
    );
    await assert.rejects(
      client.search("资源", 1, signal()),
      (error: AppError) => {
        assert.equal(error.uncertain, true);
        assert.equal(error.message.includes(fakeKey), false);
        assert.equal(
          error.details?.credits,
          "credits" in raw ? raw.credits : undefined,
        );
        return true;
      },
    );
    assert.equal(calls, 1);
  }
  const empty = new HaisouApi(
    async () => fakeKey,
    async () => Response.json(response([], 1, 0)),
  );
  assert.deepEqual((await empty.search("资源", 1, signal())).rows, []);
});

test("请求异常隐藏 URL/Key，缺少 Key 或已取消时不发起请求", async () => {
  const failed = new HaisouApi(
    async () => fakeKey,
    async (url) => {
      throw new Error(`failed: ${url}`);
    },
  );
  await assert.rejects(
    failed.search("资源", 1, signal()),
    (error: AppError) =>
      error.uncertain &&
      !error.message.includes(fakeKey) &&
      !error.message.includes("apikey="),
  );
  let calls = 0;
  const missing = new HaisouApi(
    async () => null,
    async () => {
      calls++;
      throw new Error("unexpected");
    },
  );
  await assert.rejects(missing.search("资源", 1, signal()), {
    code: "HAISOU_API_KEY",
  });
  const controller = new AbortController();
  controller.abort(new Error("已停止"));
  await assert.rejects(missing.search("资源", 1, controller.signal), /已停止/);
  assert.equal(calls, 0);
});

test("海搜 API 网络端口仅接受官方搜索与一个 Key 参数，拒绝重定向和其他请求", () => {
  const target = `https://apiok.us/api/b9d1/search?apikey=${fakeKey}`;
  assert.equal(collectionApiTarget(target).href, target);
  for (const invalid of [
    target.replace("https:", "http:"),
    target.replace("apiok.us", "evil.example"),
    target.replace("/search?", "/validate?"),
    target + "&other=x",
    target + "&apikey=second",
    target + "#fragment",
    "https://apiok.us/api/b9d1/search",
  ])
    assert.throws(() => collectionApiTarget(invalid));
  assert.throws(() => collectionApiTarget(target, "GET"));
});

test("网络故障仅保留安全诊断代码，HTTP与JSON问题可区分且不暴露凭据", async () => {
  const network = new HaisouApi(
    async () => fakeKey,
    async (url) => {
      throw new Error(String(url), {
        cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" },
      });
    },
  );
  await assert.rejects(
    network.search("资源", 1, signal()),
    (error: AppError) => {
      assert.equal(error.details?.phase, "connection");
      assert.equal(
        error.details?.transportCode,
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      );
      assert.equal(JSON.stringify(error).includes(fakeKey), false);
      return true;
    },
  );
  for (const [http, phase] of [
    [403, "response"],
    [200, "json"],
  ]) {
    const client = new HaisouApi(
      async () => fakeKey,
      async () =>
        new Response("<html>response</html>", { status: Number(http) }),
    );
    await assert.rejects(
      client.search("资源", 1, signal()),
      (error: AppError) => {
        assert.equal(error.details?.status, http);
        assert.equal(error.details?.phase, phase);
        return true;
      },
    );
  }
});

test("源码桌面采集实际使用注入的独立网络端口", async () => {
  let calls = 0;
  const f = await fixture(
    {},
    {
      collectionApiFetch: async (url, init) => {
        calls++;
        assert.equal(new URL(url).searchParams.get("apikey"), fakeKey);
        assert.equal(init.method, "POST");
        return Response.json(response());
      },
    },
  );
  try {
    await f.app.zhidao.saveHaisouApiKey({ value: fakeKey });
    const run = await f.app.zhidao.start({
      kind: "collect",
      authorized: true,
      haisouApiConfirmed: true,
      input: { ...input, mode: "precise", count: 1 },
    });
    await f.app.zhidao.settled(run.id);
    assert.equal(calls, 1);
    assert.equal(f.app.zhidao.store.run(run.id).status, "completed");
    assert.equal(f.app.zhidao.store.items(run.id).length, 1);
  } finally {
    await f.cleanup();
  }
});

async function operations() {
  const f = await fixture();
  const op = new ZhidaoOperations(
    f.app.repo,
    f.app.secrets,
    f.app.ai,
    f.ports,
    f.dir,
    () => {},
    { pace: 0 },
  );
  return {
    ...f,
    op,
    async cleanup() {
      op.close();
      await f.cleanup();
    },
  };
}

test("独立加密存储 Key，启动和继续均需当次确认，授权不进入配置", async () => {
  const f = await operations();
  try {
    assert.equal(
      collectionInput.parse({ ...input, haisouApi: undefined, pansou: true })
        .haisouApi,
      false,
    );
    await assert.rejects(
      f.op.start({
        kind: "collect",
        input,
        authorized: true,
        haisouApiConfirmed: true,
      }),
      { code: "HAISOU_API_KEY" },
    );
    await f.op.saveHaisouApiKey({ value: fakeKey });
    assert.equal(f.op.settings().haisouApiConfigured, true);
    const stored = f.app.db.get<{ value: string }>(
      "SELECT value FROM secrets WHERE key=?",
      haisouApiKey,
    )!;
    assert.equal(stored.value.includes(fakeKey), false);
    assert.equal(await f.app.secrets.get(haisouApiKey), fakeKey);
    await assert.rejects(
      f.op.start({ kind: "collect", input, authorized: true }),
      { code: "HAISOU_API_CONSENT" },
    );
    f.op.haisouApi.search = async () => {
      throw new AppError("HAISOU_API_FAILED", "服务繁忙");
    };
    const run = await f.op.start({
      kind: "collect",
      input,
      authorized: true,
      haisouApiConfirmed: true,
    });
    await f.op.settled(run.id);
    assert.equal(f.op.store.run(run.id).status, "failed");
    assert.throws(() => f.op.resume(run.id), { code: "HAISOU_API_CONSENT" });
    const config = f.op.store.run(run.id).config;
    assert.equal(config.haisouApiConfirmed, undefined);
    assert.equal(JSON.stringify(config).includes(fakeKey), false);
    assert.equal(f.op.store.items(run.id).length, 0);
    await f.op.saveHaisouApiKey({ value: "" });
    assert.equal(f.op.settings().haisouApiConfigured, false);
  } finally {
    await f.cleanup();
  }
});

test("海搜 API 成功页在其他渠道失败后恢复不重调，保留计费回执及网盘筛选", async () => {
  const f = await operations();
  try {
    await f.op.saveHaisouApiKey({ value: fakeKey });
    let apiCalls = 0,
      melostCalls = 0;
    const client = new HaisouApi(
      async () => fakeKey,
      async () => {
        apiCalls++;
        return Response.json(response());
      },
    );
    f.op.haisouApi.search = client.search.bind(client);
    f.op.melost.search = async () => {
      if (++melostCalls === 1) throw new AppError("MELOST_REQUEST", "来源失败");
      return { rows: [], hasMore: false };
    };
    const run = await f.op.start({
      kind: "collect",
      input: { ...input, melost: true },
      authorized: true,
      haisouApiConfirmed: true,
    });
    await f.op.settled(run.id);
    assert.equal(f.op.store.run(run.id).status, "failed");
    const checkpoint = f.op.store.run(run.id).config.collectionPage as {
      haisouApi: { receipt: unknown };
    };
    assert.deepEqual(checkpoint.haisouApi.receipt, {
      credits: 0.5,
      requestId: "idr_api_fixture",
    });
    f.op.resume(run.id, true);
    await f.op.settled(run.id);
    assert.equal(f.op.store.run(run.id).status, "completed");
    assert.equal(apiCalls, 1);
    assert.equal(melostCalls, 2);
    assert.equal(f.op.store.detail(run.id, 1, "quark").total, 1);
  } finally {
    await f.cleanup();
  }
});

test("停止时已收到的收费页面先保存，恢复不重复扣费", async () => {
  const f = await operations();
  try {
    await f.op.saveHaisouApiKey({ value: fakeKey });
    let ready!: () => void,
      release!: () => void,
      calls = 0;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = new HaisouApi(
      async () => fakeKey,
      async () => {
        calls++;
        ready();
        await wait;
        return Response.json(response());
      },
    );
    f.op.haisouApi.search = client.search.bind(client);
    const run = await f.op.start({
      kind: "collect",
      input,
      authorized: true,
      haisouApiConfirmed: true,
    });
    await started;
    await f.op.pause(run.id);
    release();
    await f.op.settled(run.id);
    assert.ok(f.op.store.run(run.id).config.collectionPage);
    f.op.resume(run.id, true);
    await f.op.settled(run.id);
    assert.equal(f.op.store.run(run.id).status, "completed");
    assert.equal(calls, 1);
    assert.equal(f.op.store.items(run.id).length, 1);
  } finally {
    await f.cleanup();
  }
});
