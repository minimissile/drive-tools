import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { BitBrowser } from "../core/bitbrowser";
import { BitBrowserManagement } from "../core/bitbrowser-management";
import { findEnvironmentPage } from "../core/browser-pages";
import {
  createTemporaryPage,
  openBackgroundPage,
  releaseTemporaryPage,
} from "../core/browser-page-lifecycle";
import { createBrowserPlatformPorts } from "../core/browser-platform-ports";
import { withEnvironmentBrowser } from "../core/environment-browser-runtime";
import { withTiebaBusinessPage } from "../core/tieba/browser-runtime";
import type { BrowserEnvironments } from "../core/browser-environments";
import type { AppPorts } from "../core/ports";
import type { WebsiteAccount } from "../shared/website-accounts";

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
      if (path === "/browser/pids/all" || path === "/browser/pids")
        return { success: true, data: { [id]: 123 } };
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
  // This is only the launch/fixture observer. Do not let its default dialog
  // handling accept a beforeunload prompt on behalf of the attached controller.
  context.on("page", (page) => page.on("dialog", () => {}));
  for (const page of context.pages()) page.on("dialog", () => {});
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

test("贴吧适配层打开目标仅导航一次，后台核验不替换页面，再次打开清除安全闲置标签", async (t) => {
  const f = await fixture(t, { existing: true });
  const account = {
    id: "web_tieba_window",
    provider: "tieba",
    uid: "111",
  } as WebsiteAccount;
  const ref = { kind: "website", id: account.id } as const;
  const environment = {
    id: "env_tieba",
    engine: "bitbrowser",
    profileId: f.id,
    connectorKey: f.connector,
    accounts: [{ ...ref, platform: "tieba" }],
  };
  const environments = {
    forAccount: () => environment,
    list: () => [environment],
  } as unknown as BrowserEnvironments;
  const sessions = createBrowserPlatformPorts(
    {} as AppPorts,
    environments,
    () => f.bit,
  ).websiteSessions!;
  const controls = new BitBrowserManagement({
    bit: f.bit,
    environments,
    connector: () => f.connector,
    openAccount: async (selected) => {
      assert.equal(selected.id, account.id);
      return sessions.login(account);
    },
    accountState: () => assert.fail("打开窗口不读取或同步账号状态"),
    pendingOperations: () => [],
    readIdlePolicy: () => 0,
    saveIdlePolicy: () => {},
    readWindowMode: () => null,
    saveWindowMode: () => {},
  });
  t.after(() => controls.dispose());
  const navigations: string[] = [];
  await f.context.route("https://tieba.baidu.com/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().isNavigationRequest()) navigations.push(url.pathname);
    if (url.pathname === "/f/user/json_userinfo")
      return route.fulfill({ json: { data: { open_uid: "999", is_login: 1 } } });
    if (url.pathname === "/c/f/frs/page_pc") {
      assert.equal(route.request().method(), "POST");
      return route.fulfill({ json: { error_code: 0, user: { id: "111", is_login: 1 } } });
    }
    if (url.pathname === "/f" && url.searchParams.get("kw") === "贴吧")
      return route.fulfill({
        contentType: "text/html",
        body: "<script>void fetch('/c/f/frs/page_pc',{method:'POST'});</script>",
      });
    return route.fulfill({ contentType: "text/html", body: "<textarea></textarea>" });
  });
  const blank = f.context.pages().find((page) => page.url() === "about:blank")!;
  const stale = await f.context.newPage();
  await stale.goto("https://tieba.baidu.com/f/user/json_userinfo");
  await stale.evaluate((key) => { window.name = key; }, `panxu:tieba:${account.id}`);
  const draft = await f.context.newPage();
  await draft.goto("https://tieba.baidu.com/f?kw=草稿");
  await draft.locator("textarea").fill("未提交的帖子");
  navigations.length = 0;
  await controls.open({ profileId: f.id, connectorKey: f.connector });
  const target = f.context.pages().find((page) => page.url() === "https://tieba.baidu.com/");
  assert.ok(target);
  assert.deepEqual(f.context.pages(), [draft, target]);
  assert.deepEqual(navigations, ["/"]);
  assert.ok(blank.isClosed() && stale.isClosed());

  const idle = await f.context.newPage();
  await idle.goto("https://tieba.baidu.com/p/1234");
  navigations.length = 0;
  const identity = await sessions.verify!(account);
  assert.equal(identity.uid, "111");
  assert.equal(identity.tiebaOpenUid, "999");
  await withEnvironmentBrowser(environments, f.bit, ref, (context) =>
    withTiebaBusinessPage(context, async (_page, go) => {
      await go("https://tieba.baidu.com/p/4321");
    }),
  );
  assert.deepEqual(f.context.pages(), [draft, target, idle]);
  assert.deepEqual(navigations, ["/f", "/p/4321"]);

  navigations.length = 0;
  await sessions.login(account);
  assert.deepEqual(f.context.pages(), [draft, target]);
  assert.deepEqual(navigations, []);
  assert.equal(await draft.locator("textarea").inputValue(), "未提交的帖子");
  assert.equal(f.requests.filter(({ path }) => path === "/browser/open").length, 0);

  await target.close();
  const manualTarget = await f.context.newPage();
  await manualTarget.goto("https://tieba.baidu.com/");
  navigations.length = 0;
  await controls.open({ profileId: f.id, connectorKey: f.connector });
  assert.deepEqual(f.context.pages(), [draft, manualTarget]);
  assert.deepEqual(navigations, []);
});

test("后台核验页切到前台并输入后，释放时保留该标签", async (t) => {
  const f = await fixture(t, { existing: true });
  const url = "https://tieba.baidu.com/f?kw=核验";
  await f.bit.withProfile(f.id, async (context) => {
    const reader = await createTemporaryPage(context, url, () => openBackgroundPage(context), true);
    await reader.goto(url);
    await reader.bringToFront();
    await reader.locator("textarea").fill("用户正在编辑");
    await releaseTemporaryPage(reader);
    assert.equal(reader.isClosed(), false);
  }, f.connector, { replacePages: false });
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

test("网盘接用空闲关联窗口时保留原有标签和草稿", async (t) => {
  const f = await fixture(t, { existing: true, drive: true });
  const existing = f.context.pages()[0];
  await existing.goto("https://tieba.baidu.com/f?kw=existing");
  const draft = await f.context.newPage();
  await draft.goto("https://tieba.baidu.com/f?kw=draft");
  await draft.locator("textarea").fill("用户未提交的草稿");

  await f.bit.withDriveProfile(f.id, false, async (context) => {
    await findEnvironmentPage(
      context,
      "fixture:drive",
      "https://pan.baidu.com/disk/main",
    );
  });

  assert.ok(!f.requests.some(({ path }) => path === "/browser/open"));
  assert.ok(f.context.pages().includes(existing));
  assert.equal(await draft.locator("textarea").inputValue(), "用户未提交的草稿");
  assert.ok(f.context.pages().some((page) => page.url() === "https://pan.baidu.com/disk/main"));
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

test("启动临时页出现仅在脚本中的未提交状态后，不会被第二轮临时清理关闭", async (t) => {
  const f = await fixture(t);
  let draftUrl = "";
  await f.bit.withProfile(f.id, async (context) => {
    const draft = context.pages()[0];
    draftUrl = draft.url();
    await draft.evaluate(() => {
      window.addEventListener("beforeunload", (event) => {
        event.preventDefault();
        event.returnValue = "";
      });
    });
    await findEnvironmentPage(
      context,
      "fixture:target",
      "https://tieba.baidu.com/p/target",
    );
  });
  assert.equal(f.context.pages().length, 2);
  assert.ok(f.context.pages().some((page) => page.url() === draftUrl));
});

test("清理目标环境不关闭其他环境的普通阅读页", async (t) => {
  const f = await fixture(t, { existing: true });
  const other = await fixture(t, { existing: true });
  const reading = await other.context.newPage();
  await reading.goto("https://tieba.baidu.com/p/other-profile");
  const before = other.context.pages().map((page) => page.url());
  await f.bit.withProfile(f.id, async (context) => {
    await findEnvironmentPage(
      context,
      "fixture:target",
      "https://tieba.baidu.com/p/target",
    );
  });
  assert.equal(reading.isClosed(), false);
  assert.deepEqual(
    other.context.pages().map((page) => page.url()),
    before,
  );
});

test("只查询身份或Cookie不触发旧页替换，避免后台核验关闭刚打开的入口", async (t) => {
  const f = await fixture(t, { existing: true });
  const login = await f.context.newPage();
  await login.goto("https://tieba.baidu.com/");
  const before = f.context.pages().map((page) => page.url());
  assert.equal(
    await f.bit.withProfile(f.id, async (context) => {
      await context.cookies();
      return "identity-only";
    }),
    "identity-only",
  );
  assert.equal(login.isClosed(), false);
  assert.deepEqual(
    f.context.pages().map((page) => page.url()),
    before,
  );
});

test("空富文本编辑框不阻止清理阅读页，只有图片的草稿仍保留", async (t) => {
  const f = await fixture(t, { existing: true });
  const empty = await f.context.newPage();
  await empty.goto("https://tieba.baidu.com/f?kw=empty");
  await empty.evaluate(() => {
    document.body.innerHTML =
      '<div class="ql-editor" contenteditable="true"><p><br></p></div>';
  });
  const image = await f.context.newPage();
  await image.goto("https://tieba.baidu.com/f?kw=image-draft");
  await image.evaluate(() => {
    document.body.innerHTML =
      '<div class="ql-editor" contenteditable="true"><p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></p></div>';
  });
  await f.bit.withProfile(f.id, async (context) => {
    await findEnvironmentPage(
      context,
      "fixture:target",
      "https://tieba.baidu.com/p/target",
    );
  });
  assert.equal(empty.isClosed(), true);
  assert.equal(image.isClosed(), false);
});

test("普通阅读页仅注册统计类离开监听时仍清理，不把监听器存在当作草稿", async (t) => {
  const f = await fixture(t, { existing: true });
  const reading = await f.context.newPage();
  await reading.goto("https://pan.baidu.com/disk/main");
  await reading.evaluate(() => {
    window.addEventListener("beforeunload", () => {});
  });
  await f.bit.withProfile(f.id, async (context) => {
    await findEnvironmentPage(
      context,
      "fixture:target",
      "https://zhidao.baidu.com/",
    );
  });
  assert.equal(reading.isClosed(), true);
  assert.deepEqual(
    f.context.pages().map((page) => page.url()),
    ["https://zhidao.baidu.com/"],
  );
});

test("从后台切换可见窗口时，已有草稿阻止整窗关闭", async (t) => {
  const f = await fixture(t, { existing: true, drive: true });
  const draft = await f.context.newPage();
  await draft.goto("https://tieba.baidu.com/f?kw=draft");
  await draft.locator("textarea").fill("不可丢失的后台草稿");
  await assert.rejects(() => f.bit.stopDriveHeadless(f.id, f.connector), {
    code: "BIT_DRAFT_PROTECTED",
  });
  assert.equal(draft.isClosed(), false);
  assert.ok(!f.requests.some((request) => request.path === "/browser/close"));
  assert.equal(
    await draft.locator("textarea").inputValue(),
    "不可丢失的后台草稿",
  );
});
