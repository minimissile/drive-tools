import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { BitBrowser } from "../core/bitbrowser";
import { findEnvironmentPage } from "../core/browser-pages";
import { createTemporaryPage } from "../core/browser-page-lifecycle";

async function fixture(
  t: TestContext,
  options: { existing?: boolean; drive?: boolean } = {},
) {
  const id = "open-pages-fixture";
  const connector = "http://127.0.0.1:54345";
  const directory = await mkdtemp(join(tmpdir(), "panxu-open-pages-"));
  let endpoint = "";
  const requests: { path: string; body: any }[] = [];
  const bit = new BitBrowser(
    async () => ({ url: connector, key: null }),
    async (address, init) => {
      const path = new URL(address).pathname;
      const body = JSON.parse(String(init?.body));
      requests.push({ path, body });
      if (path === "/browser/detail") return { success: true, data: { id } };
      assert.equal(path, "/browser/open");
      // Dedicated Local API transport fixture: reproduce restoring old tabs when
      // callers omit ignoreDefaultUrls, without changing any real BitBrowser data.
      const urls = body.ignoreDefaultUrls
        ? [body.newPageUrl ?? "about:blank"]
        : Array.from(
            { length: 8 },
            (_, n) => `https://tieba.baidu.com/p/old${n}`,
          );
      for (const url of [
        `https://console.bitbrowser.net/?id=${id}&port=54345`,
        ...urls,
      ]) {
        const page = await context.newPage();
        if (url !== "about:blank") await page.goto(url);
      }
      return { success: true, data: { ws: endpoint } };
    },
    undefined,
    async () => (options.existing ? endpoint : null),
  );
  const context = await chromium.launchPersistentContext(directory, {
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: [
      "--remote-debugging-port=0",
      "--enable-automation",
      bit.lifecycle.token,
      ...(options.drive ? ["--panxu-drive-headless"] : []),
    ],
  });
  t.after(async () => {
    await context.close();
    await rm(directory, { recursive: true, force: true });
  });
  const [port, path] = (
    await readFile(join(directory, "DevToolsActivePort"), "utf8")
  )
    .trim()
    .split(/\r?\n/);
  endpoint = `ws://127.0.0.1:${port}${path}`;
  await context.route("https://**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>隔离测试</title><textarea></textarea>",
    }),
  );
  const key = bit.lifecycle.key(connector, id);
  return { id, connector, context, bit, key, requests, endpoint };
}

test("首次打开禁止恢复历史页，并在本次目标打开后清除工作台与空白占位页", async (t) => {
  const f = await fixture(t);
  await f.bit.withProfile(f.id, async (context) => {
    await findEnvironmentPage(
      context,
      "fixture:requested",
      "https://tieba.baidu.com/f?kw=current",
    );
  });
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].body.ignoreDefaultUrls, true);
  assert.equal(f.requests[0].body.newPageUrl, "about:blank");
  assert.ok(!f.requests[0].body.args.includes("--enable-automation"));
  assert.deepEqual(
    f.context.pages().map((page) => page.url()),
    ["https://tieba.baidu.com/f?kw=current"],
  );
});

test("现有窗口清除手动阅读页、旧任务页和空白页，只保留本次目标与未提交草稿", async (t) => {
  const f = await fixture(t, { existing: true });
  const manualBlank = f.context.pages()[0];
  const manual = await f.context.newPage();
  await manual.goto("https://tieba.baidu.com/p/manual");
  const draft = await f.context.newPage();
  await draft.goto("https://tieba.baidu.com/f?kw=draft");
  await draft.locator("textarea").fill("尚未提交的内容");
  await f.bit.lifecycle.attach(f.key, f.endpoint, f.context);
  const old = await createTemporaryPage(
    f.context,
    "https://tieba.baidu.com/p/old",
  );
  await old.goto("https://tieba.baidu.com/p/old");
  await f.bit.withProfile(f.id, async (context) => {
    assert.ok(!context.pages().some((page) => page.url() === old.url()));
    await findEnvironmentPage(
      context,
      "fixture:current",
      "https://tieba.baidu.com/p/current",
    );
  });
  assert.equal(f.requests.length, 0);
  assert.equal(manualBlank.isClosed(), true);
  assert.equal(manual.isClosed(), true);
  assert.equal(draft.isClosed(), false);
  assert.equal(await draft.locator("textarea").inputValue(), "尚未提交的内容");
  assert.equal(old.isClosed(), true);
  assert.deepEqual(
    f.context
      .pages()
      .map((page) => page.url())
      .sort(),
    [
      "https://tieba.baidu.com/f?kw=draft",
      "https://tieba.baidu.com/p/current",
    ].sort(),
  );
});

test("打开失败也清除安全闲置页，保留新草稿并返回原错误", async (t) => {
  const f = await fixture(t);
  const failure = new Error("fixture:本次操作失败");
  await assert.rejects(
    () =>
      f.bit.withProfile(f.id, async (context) => {
        const draft = await findEnvironmentPage(
          context,
          "fixture:draft",
          "https://tieba.baidu.com/f?kw=unfinished",
        );
        await draft.locator("textarea").fill("重要草稿");
        const temp = await createTemporaryPage(
          context,
          "https://tieba.baidu.com/p/reading",
        );
        await temp.goto("https://tieba.baidu.com/p/reading");
        throw failure;
      }),
    (error) => error === failure,
  );
  assert.deepEqual(
    f.context.pages().map((page) => page.url()),
    ["https://tieba.baidu.com/f?kw=unfinished"],
  );
  assert.equal(
    await f.context.pages()[0].locator("textarea").inputValue(),
    "重要草稿",
  );
});

test("启动页被用户输入后保留，清理不能覆盖或关闭该页", async (t) => {
  const f = await fixture(t);
  let keptUrl = "";
  await f.bit.withProfile(f.id, async (context) => {
    const placeholder = context.pages()[0];
    keptUrl = placeholder.url();
    await placeholder.evaluate(() => {
      document.body.innerHTML = "<textarea></textarea>";
    });
    await placeholder.locator("textarea").fill("用户输入");
    await findEnvironmentPage(
      context,
      "fixture:target",
      "https://tieba.baidu.com/p/target",
    );
  });
  assert.equal(f.context.pages().length, 2);
  const placeholder = f.context.pages().find((page) => page.url() === keptUrl)!;
  assert.equal(await placeholder.locator("textarea").inputValue(), "用户输入");
});

test("网盘后台启动也只保留本次业务页，不留下工作台和空白页", async (t) => {
  const f = await fixture(t, { drive: true });
  await f.bit.withDriveProfile(f.id, false, async (context) => {
    await findEnvironmentPage(
      context,
      "fixture:drive",
      "https://pan.baidu.com/disk/main",
    );
  });
  assert.equal(
    f.requests.find((r) => r.path === "/browser/open")?.body.ignoreDefaultUrls,
    true,
  );
  assert.deepEqual(
    f.context.pages().map((page) => page.url()),
    ["https://pan.baidu.com/disk/main"],
  );
});

test("同环境有重叠操作时保留对方仍可能使用的临时页", async (t) => {
  const f = await fixture(t, { existing: true });
  await f.bit.lifecycle.attach(f.key, f.endpoint, f.context);
  const temp = await createTemporaryPage(
    f.context,
    "https://tieba.baidu.com/p/active",
  );
  await temp.goto("https://tieba.baidu.com/p/active");
  f.bit.lifecycle.begin(f.key);
  f.bit.lifecycle.begin(f.key);
  await f.bit.lifecycle.cleanOperationPages(f.key, f.context);
  assert.equal(temp.isClosed(), false);
  f.bit.lifecycle.end(f.key);
  await f.bit.lifecycle.cleanOperationPages(f.key, f.context);
  assert.equal(temp.isClosed(), true);
  f.bit.lifecycle.end(f.key);
});

test("本次复用的普通任务页保留，其他旧页清除，不为复用重新开标签", async (t) => {
  const f = await fixture(t, { existing: true });
  await f.bit.lifecycle.attach(f.key, f.endpoint, f.context);
  const target = await findEnvironmentPage(
    f.context,
    "fixture:reuse",
    "https://tieba.baidu.com/p/reused",
  );
  const other = await f.context.newPage();
  await other.goto("https://tieba.baidu.com/p/obsolete");
  await f.bit.withProfile(f.id, async (context) => {
    const found = await findEnvironmentPage(
      context,
      "fixture:reuse",
      target.url(),
    );
    assert.equal(found.url(), target.url());
  });
  assert.equal(target.isClosed(), false);
  assert.equal(other.isClosed(), true);
  assert.deepEqual(
    f.context.pages().map((page) => page.url()),
    [target.url()],
  );
});

test("未提交内容的确认离开提示会取消关闭并保留页面", async (t) => {
  const f = await fixture(t, { existing: true });
  const draft = await f.context.newPage();
  await draft.goto("https://tieba.baidu.com/p/unreadable-model");
  await draft.locator("body").click();
  await draft.evaluate(() => {
    window.onbeforeunload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
  });
  await f.bit.withProfile(f.id, async (context) => {
    await findEnvironmentPage(
      context,
      "fixture:new",
      "https://tieba.baidu.com/p/new",
    );
  });
  assert.equal(draft.isClosed(), false);
});

test("旧贴吧阅读页达到4页时先清理再核验，4份草稿则停止开新页", async (t) => {
  const { verifyBitTieba } = await import("../core/tieba/browser-session");
  const { openTiebaTemporaryPage } = await import("../core/tieba/browser-tabs");
  const f = await fixture(t, { existing: true });
  const old = [];
  for (let index = 0; index < 4; index++) {
    const page = await f.context.newPage();
    await page.goto(`https://tieba.baidu.com/p/old-${index}`);
    old.push(page);
  }
  await f.bit.withProfile(f.id, async (context) => {
    const verifier = await openTiebaTemporaryPage(
      context,
      "https://tieba.baidu.com/",
    );
    await verifier.goto("https://tieba.baidu.com/");
    assert.ok(
      context
        .pages()
        .filter((page) => URL.parse(page.url())?.hostname === "tieba.baidu.com")
        .length <= 4,
    );
    await findEnvironmentPage(
      context,
      "fixture:current",
      "https://tieba.baidu.com/p/current",
    );
  });
  assert.ok(old.every((page) => page.isClosed()));
  for (const page of f.context.pages()) {
    if (page.url() !== "about:blank") await page.goto("about:blank");
  }
  const drafts = [];
  for (let index = 0; index < 4; index++) {
    const page = await f.context.newPage();
    await page.goto(`https://tieba.baidu.com/f?kw=draft-${index}`);
    await page.locator("textarea").fill("未提交");
    drafts.push(page);
  }
  await assert.rejects(
    () => f.bit.withProfile(f.id, (context) => verifyBitTieba(context)),
    { code: "TIEBA_BROWSER_PAGE_LIMIT" },
  );
  assert.ok(drafts.every((page) => !page.isClosed()));
  assert.equal(
    f.context
      .pages()
      .filter((page) => URL.parse(page.url())?.hostname === "tieba.baidu.com")
      .length,
    4,
  );
});
