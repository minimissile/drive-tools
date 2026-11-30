import test from "node:test";
import assert from "node:assert/strict";
import { Melost } from "../core/resource-collection/melost";
import { AppError } from "../core/errors";
import { collectionInput } from "../shared/zhidao";
import { collectionDriveType } from "../shared/resource-collection";
import { ZhidaoOperations } from "../core/zhidao/service";
import { fixture } from "./helpers";

const signal = () => new AbortController().signal;
const item = (
  link: string,
  disk_name = "<em>烘焙</em> &amp; 教程",
  disk_pass = "",
) => ({ link, disk_name, disk_pass });
const input = {
  mode: "fuzzy" as const,
  keywords: ["烘焙教程"],
  count: 100,
  accountIds: [],
  zhidao: false,
  pansou: false,
  melost: true,
};
const page = (list: unknown, total = 1, per_size = 20) => ({
  code: 200,
  data: { total, per_size, list },
});

test("影盘社使用免鉴权 POST，按实际链接识别四种网盘并清理标题高亮", async () => {
  const client = new Melost(async (url, init) => {
    assert.equal(url, "https://www.melost.cn/v1/search/disk");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.deepEqual(Object.fromEntries(new Headers(init?.headers)), {
      "content-type": "application/json",
    });
    assert.deepEqual(JSON.parse(String(init?.body)), {
      q: "烘焙教程",
      page: 2,
      size: 20,
    });
    return Response.json(
      page(
        [
          {
            ...item("https://pan.quark.cn/s/q123?pwd=urlcode"),
            disk_type: "BDY",
          },
          item(
            "https://pan.baidu.com/s/1b123",
            "<script>bad()</script><em>烘焙</em>&#x6559;程",
            "a1b2",
          ),
          item("https://drive.uc.cn/s/uc123"),
          item("https://pan.xunlei.com/s/xl123"),
          item("https://pan.baidu.com.evil.example/s/trap"),
          item("https://www.melost.cn/redirect/123"),
          item("javascript:alert(1)"),
        ],
        41,
      ),
    );
  });
  const result = await client.search(" 烘焙教程 ", 2, signal());
  assert.equal(result.hasMore, true);
  assert.deepEqual(
    result.rows.map((row) => collectionDriveType(row.link)),
    ["quark", "baidu", "uc", "xunlei"],
  );
  assert.deepEqual(
    result.rows.map((row) => row.code),
    ["urlcode", "a1b2", "", ""],
  );
  assert.equal(result.rows[0].name, "烘焙 & 教程");
  assert.equal(result.rows[1].name, "烘焙教程");
  assert.ok(
    result.rows.every(
      (row) => row.sourceName === "影盘社" && row.verified === false,
    ),
  );
});

test("影盘社正常末页和417的null列表终止分页，异常不伪装为空结果", async () => {
  for (const response of [
    { code: 417, data: { total: 0, per_size: 20, list: null } },
    page([], 0),
  ]) {
    const client = new Melost(async () => Response.json(response));
    assert.deepEqual(await client.search("资源", 1, signal()), {
      rows: [],
      hasMore: false,
    });
  }
  const last = new Melost(async () =>
    Response.json(page([item("https://drive.uc.cn/s/last")], 21)),
  );
  assert.equal((await last.search("资源", 2, signal())).hasMore, false);
  for (const response of [
    { code: 417, data: { total: 1, per_size: 20, list: null } },
    page(null, 10),
    page([], 10),
    page([item("https://drive.uc.cn/s/wrong")], 0),
    { code: 200, data: { results: [] } },
    { code: 500, msg: "服务不可用" },
  ]) {
    const client = new Melost(async () => Response.json(response));
    await assert.rejects(client.search("资源", 1, signal()), AppError);
  }
});

test("影盘社限流、非JSON和取消会失败且不会自动重试", async () => {
  for (const response of [
    new Response("慢一点", { status: 429 }),
    new Response("<html>维护</html>"),
  ]) {
    let calls = 0;
    const client = new Melost(async () => {
      calls++;
      return response;
    });
    await assert.rejects(client.search("资源", 1, signal()), AppError);
    assert.equal(calls, 1);
  }
  const controller = new AbortController();
  const client = new Melost(async (_url, init) => {
    controller.abort(new Error("已停止"));
    assert.equal(init?.signal?.aborted, true);
    return Response.json(page([], 0));
  });
  await assert.rejects(client.search("资源", 1, controller.signal), /已停止/);
});

test("影盘社排队请求取消后不发出HTTP，正常并发请求遵守频率", async () => {
  const starts: number[] = [];
  const client = new Melost(async () => {
    starts.push(Date.now());
    return Response.json(page([], 0));
  });
  const controller = new AbortController();
  const first = client.search("资源", 1, signal());
  const canceled = client.search("资源", 2, controller.signal);
  controller.abort(new Error("已停止"));
  await assert.rejects(
    canceled,
    (error: Error & { cause?: unknown }) =>
      error.name === "AbortError" && error.cause === controller.signal.reason,
  );
  await first;
  assert.equal(starts.length, 1);
  await client.search("资源", 3, signal());
  assert.equal(starts.length, 2);
  assert.ok(starts[1] - starts[0] >= 500);
});

test("旧采集输入默认不启用影盘社，单独选择影盘社无需知道账号", () => {
  assert.equal(
    collectionInput.parse({ ...input, melost: undefined, pansou: true }).melost,
    false,
  );
  assert.equal(collectionInput.parse(input).melost, true);
  assert.throws(() => collectionInput.parse({ ...input, melost: false }));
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

test("影盘社独立采集翻页、去重和按网盘类型筛选，并保存末页断点", async () => {
  const f = await operations();
  try {
    const calls: number[] = [];
    const client = new Melost(async (_url, init) => {
      const { page: requestedPage } = JSON.parse(String(init?.body));
      calls.push(requestedPage);
      return Response.json(
        page(
          requestedPage === 1
            ? [
                item("https://pan.quark.cn/s/q1"),
                item("https://pan.baidu.com/s/1b1"),
                item("https://drive.uc.cn/s/u1"),
              ]
            : [
                item("https://pan.quark.cn/s/q1?pwd=abcd"),
                item("https://pan.xunlei.com/s/x1"),
              ],
          21,
        ),
      );
    });
    f.op.melost.search = client.search.bind(client);
    const run = await f.op.start({ kind: "collect", authorized: true, input });
    await f.op.settled(run.id);
    assert.equal(f.op.store.run(run.id).status, "completed");
    assert.deepEqual(calls, [1, 2]);
    const detail = f.op.store.detail(run.id, 1, "uc");
    assert.equal(detail.total, 1);
    assert.equal(detail.items[0].sourceName, "影盘社");
    assert.deepEqual(detail.collection?.counts, {
      quark: 1,
      baidu: 1,
      uc: 1,
      xunlei: 1,
    });
    assert.deepEqual(
      f.op.store.run(run.id).config.melostFinished,
      input.keywords,
    );
    assert.equal(f.op.store.run(run.id).config.collectionPage, undefined);
    f.op.store.detail(run.id);
    assert.deepEqual(calls, [1, 2]);
  } finally {
    await f.cleanup();
  }
});

test("影盘社失败不前移断点，恢复复用其他渠道成功页且不重复资源", async () => {
  const f = await operations();
  try {
    let pansooCalls = 0,
      melostCalls = 0;
    f.op.pansoo.search = async () => {
      pansooCalls++;
      return {
        rows: [
          {
            name: "烘焙教程",
            link: "https://pan.quark.cn/s/q1",
            code: "",
            sourceName: "97盘搜",
          },
        ],
        hasMore: false,
      };
    };
    f.op.melost.search = async (_word, page) => {
      melostCalls++;
      assert.equal(page, 1);
      if (melostCalls === 1) throw new AppError("MELOST_LIMITED", "影盘社限流");
      return {
        rows: [
          {
            name: "烘焙教程",
            link: "https://pan.baidu.com/s/1b1",
            code: "a1b2",
            sourceName: "影盘社",
          },
        ],
        hasMore: false,
      };
    };
    const run = await f.op.start({
      kind: "collect",
      authorized: true,
      input: { ...input, pansoo: true },
    });
    await f.op.settled(run.id);
    assert.equal(f.op.store.run(run.id).status, "failed");
    assert.equal(f.op.store.run(run.id).config.processed, undefined);
    assert.equal(f.op.store.items(run.id).length, 1);
    f.op.resume(run.id);
    await f.op.settled(run.id);
    assert.equal(f.op.store.run(run.id).status, "completed");
    assert.equal(pansooCalls, 1);
    assert.equal(melostCalls, 2);
    assert.equal(f.op.store.items(run.id).length, 2);
    assert.equal(f.op.store.run(run.id).config.processed, 1);
  } finally {
    await f.cleanup();
  }
});
