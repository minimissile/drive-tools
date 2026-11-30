import test from "node:test";
import assert from "node:assert/strict";
import { fixture, file } from "./helpers";
import { AppError } from "../core/errors";
import { BaiduProvider } from "../core/providers/baidu";
import type { Account } from "../shared/types";

test("录入转存和恢复原任务复用账号会话，保留已打开的登录窗口", async () => {
  const windows: string[] = [];
  const f = await fixture({}, {
    login: async () => { windows.push("open"); },
    closeAccountWindow: async () => { windows.push("close"); },
  });
  try {
    windows.length = 0;
    await f.app.invoke("account.login", { id: f.account.id });
    const { jobId } = await f.add();
    f.provider.failTransfer = true;
    await f.app.queue.execute(jobId);
    assert.equal(f.app.repo.getJob(jobId).stage, "needs_review");
    f.provider.failTransfer = false;
    await f.app.invoke("job.retry", { id: jobId });
    await f.app.queue.execute(jobId);
    assert.equal(f.app.repo.getJob(jobId).stage, "completed");
    assert.equal(f.provider.transfers, 1);
    assert.deepEqual(windows, ["open"]);
  } finally {
    await f.cleanup();
  }
});

test("单次转存全流程只持有一个浏览器会话，归档后释放，完成任务不再访问网盘", async () => {
  const f = await fixture();
  let sessions = 0,
    active = false,
    requests = 0;
  const methods = [
    "identity",
    "inspect",
    "ensureFolder",
    "list",
    "transfer",
    "poll",
    "createShare",
  ] as const;
  try {
    const saved = await f.add();
    f.app.driveBrowsers.isBound = (id) => id === f.account.id;
    f.app.driveBrowsers.withRequestSession = async (_id, action) => {
      sessions++;
      assert(!active);
      active = true;
      try {
        return await action();
      } finally {
        active = false;
      }
    };
    for (const method of methods) {
      const original = f.provider[method].bind(f.provider);
      Object.assign(f.provider, {
        [method]: async (...args: unknown[]) => {
          assert(active, `${method}应复用本次任务会话`);
          requests++;
          return Reflect.apply(original, f.provider, args);
        },
      });
    }
    const afterShare = f.app.resourceLinks.afterShareSaved.bind(
      f.app.resourceLinks,
    );
    f.app.resourceLinks.afterShareSaved = async (...args) => {
      assert(!active, "固定入口同步不占用网盘浏览器会话");
      return afterShare(...args);
    };
    await f.app.queue.execute(saved.jobId);
    assert.equal(f.app.repo.getJob(saved.jobId).stage, "completed");
    assert.equal(sessions, 1);
    assert(requests > 8, "多次网盘读取和写入均在同一会话中完成");
    const count = requests;
    await f.app.queue.execute(saved.jobId);
    assert.equal(requests, count);
    assert.equal(sessions, 1);
    assert.equal(f.provider.transfers, 1);
    assert.equal(f.provider.shares, 1);
  } finally {
    await f.cleanup();
  }
});

test("会话建立失败阻止转存，显式恢复时重新建立会话", async () => {
  const f = await fixture();
  let sessions = 0,
    fail = true;
  try {
    const saved = await f.add();
    f.app.driveBrowsers.isBound = () => true;
    f.app.driveBrowsers.withRequestSession = async (_id, action) => {
      sessions++;
      if (fail) throw new AppError("AUTH_EXPIRED", "登录已失效");
      return action();
    };
    await f.app.queue.execute(saved.jobId);
    assert.equal(f.app.repo.getJob(saved.jobId).stage, "waiting_login");
    assert.equal(f.provider.transfers, 0);
    fail = false;
    await f.app.queue.execute(saved.jobId);
    assert.equal(sessions, 2);
    assert.equal(f.app.repo.getJob(saved.jobId).stage, "completed");
  } finally {
    await f.cleanup();
  }
});

for (const selectedPage of [1, 2])
  test(`预检在第${selectedPage}页找到全部所选文件后停止翻页`, async () => {
    const f = await fixture();
    const pages: number[] = [];
    try {
      f.provider.inspect = async (_a, source, parentId = "0", page = 1) => {
        pages.push(page);
        return {
          shareKey: source.shareKey,
          title: "资料",
          parentId,
          page,
          files: page === selectedPage ? [file] : [],
          hasMore: true,
        };
      };
      const saved = await f.add();
      await f.app.queue.execute(saved.jobId);
      assert.deepEqual(pages, selectedPage === 1 ? [1] : [1, 2]);
      assert.equal(f.app.repo.getJob(saved.jobId).stage, "completed");
    } finally {
      await f.cleanup();
    }
  });

test("找不到所选文件时仍阻止转存，不能以减少翻页放过来源变化", async () => {
  const f = await fixture();
  try {
    f.provider.inspect = async (_a, source, parentId = "0", page = 1) => ({
      shareKey: source.shareKey,
      title: "资料",
      parentId,
      page,
      files: [],
      hasMore: false,
    });
    const saved = await f.add();
    await f.app.queue.execute(saved.jobId);
    assert.equal(f.provider.transfers, 0);
    assert.match(f.app.repo.getJob(saved.jobId).error!, /已选文件发生变化/);
  } finally {
    await f.cleanup();
  }
});

test("恢复未知转存结果时仅读取一次目标清单，并保留防重复提交保护", async () => {
  const f = await fixture();
  try {
    f.provider.failTransfer = true;
    const saved = await f.add();
    await f.app.queue.execute(saved.jobId);
    assert.equal(
      f.app.repo.getJob(saved.jobId).checkpoint,
      "transfer_requested",
    );
    let reads = 0;
    const list = f.provider.list.bind(f.provider);
    f.provider.list = async () => {
      reads++;
      return list();
    };
    f.provider.failTransfer = false;
    await f.app.queue.execute(saved.jobId);
    assert.equal(reads, 1);
    assert.equal(f.provider.transfers, 1);
    assert.equal(f.app.repo.getJob(saved.jobId).stage, "completed");
  } finally {
    await f.cleanup();
  }
});

test("百度转存沿用预检元信息，准备失败可重试，真正提交前才标记结果待核对", async () => {
  let reads = 0, submits = 0, malformedPage = false;
  const sourceFile = { ...file, id: "8274136547897417" };
  const provider = new BaiduProvider({
    text: async () => {
      reads++;
      return malformedPage ? 'window.loginstate=1;' :
        'locals.mset({"shareid":9988,"share_uk":777,"loginstate":1});';
    },
    json: async (_id, url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/api/gettemplatevariable")
        return { errno: 0, result: { uk: 867, bdstoken: "test-token" } };
      if (pathname === "/share/list")
        return { errno: 0, list: [{ fs_id: sourceFile.id, server_filename: file.name, isdir: 0, size: file.size }] };
      if (pathname === "/share/verify") return { errno: 0, randsk: "test%2B%2F%3D" };
      if (pathname === "/api/list") return { errno: 0, list: [] };
      if (pathname === "/api/create") return { errno: 0 };
      if (pathname === "/share/transfer") {
        submits++;
        assert.equal(searchParams.get("shareid"), "9988");
        assert.equal(searchParams.get("from"), "777");
        assert.equal(searchParams.get("sekey"), "test+/=");
        assert.equal(new URLSearchParams(String(init?.body)).get("fsidlist"), `[${sourceFile.id}]`);
        if (submits === 1) throw Error("网盘应答中断");
        return { errno: 12, info: [{ errno: 0 }, { errno: "-32", path: "/个人目录" }], show_msg: "服务端原始内容" };
      }
      throw Error(`Unexpected path ${pathname}`);
    },
  });
  const f = await fixture({ baidu: provider });
  try {
    const account = await f.app.invoke("account.add", { provider: "baidu", alias: "本人百度" }) as Account;
    await f.app.invoke("account.check", { id: account.id });
    const common = { accountId: account.id, extractionCode: "abcd", selectedFiles: [sourceFile] };
    const successfulPrep = await f.add(true, { ...common, sourceText: "https://pan.baidu.com/s/1filea" });
    await f.app.queue.execute(successfulPrep.jobId);
    assert.equal(reads, 1, "通过预检后不会重新下载交互式分享页");
    assert.equal(submits, 1);
    assert.equal(f.app.repo.getJob(successfulPrep.jobId).checkpoint, "transfer_requested");

    const resumed = await f.add(true, { ...common, sourceText: "https://pan.baidu.com/s/1fileb", title: "独立练习材料" });
    f.app.db.run("UPDATE copies SET folder_id=directory WHERE id=?", resumed.copyId);
    f.app.db.run("UPDATE jobs SET stage='failed',checkpoint='folder_ready' WHERE id=?", resumed.jobId);
    malformedPage = true;
    await f.app.queue.execute(resumed.jobId);
    assert.equal(f.app.repo.getJob(resumed.jobId).checkpoint, "folder_ready");
    assert.match(f.app.repo.getJob(resumed.jobId).error!, /未能从百度返回页识别/);
    assert.equal(submits, 1);
    malformedPage = false;
    await f.app.queue.execute(resumed.jobId);
    assert.equal(submits, 2);
    assert.equal(f.app.repo.getJob(resumed.jobId).checkpoint, "transfer_requested");
    assert.equal(f.app.repo.getJob(resumed.jobId).stage, "needs_review");
    assert.match(f.app.repo.getJob(resumed.jobId).error!, /错误码 12.*目标网盘空间不足（-32）/);
    assert.doesNotMatch(f.app.repo.getJob(resumed.jobId).error!, /个人目录|服务端原始内容/);
    await f.app.queue.execute(resumed.jobId);
    assert.equal(submits, 2);
  } finally {
    await f.cleanup();
  }
});

test("转存任务不先创建空入口，归档后一次同步到已验证的本人分享", async () => {
  let cloud: unknown = null;
  const puts: any[] = [];
  const f = await fixture(
    {},
    {
      resourceLinksFetch: async (url, init) => {
        if (init.method === "PUT") {
          const input = JSON.parse(String(init.body));
          puts.push(input);
          cloud = {
            ...input,
            id: new URL(url).pathname.split("/").at(-1),
            url: `https://panxu.site/r/${input.slug}`,
            revision: input.expectedRevision + 1,
            lastOperationId: input.operationId,
            updatedAt: new Date().toISOString(),
          };
        }
        return Response.json(cloud);
      },
    },
  );
  try {
    await f.app.resourceLinks.configure({
      enabled: true,
      baseUrl: "https://panxu.site",
      token: "x".repeat(32),
    });
    const saved = await f.add();
    assert.equal(puts.length, 0, "入队不等待固定入口服务");
    await f.app.resourceLinks.afterShareSaved(saved.copyId);
    assert.equal(puts.length, 0, "普通分享核验不顺带新建入口");
    await f.app.queue.execute(saved.jobId);
    assert.equal(puts.length, 1);
    assert.equal(puts[0].targetUrl, f.provider.ownUrl);
    assert.equal(
      (await f.app.resourceLinks.context(saved.resourceId)).link?.state,
      "synced",
    );
    const logs = f.app.repo.getJob(saved.jobId).logs.map((l) => l.message);
    for (const label of ["预检", "转存", "校验文件", "本人分享", "本地归档"])
      assert(logs.includes(`开始${label}。`));
  } finally {
    await f.cleanup();
  }
});
