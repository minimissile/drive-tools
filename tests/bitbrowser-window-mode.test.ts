import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, type BrowserContext } from "playwright-core";
import { fixture as appFixture } from "./helpers";
import { readBitBrowserMode } from "../core/bitbrowser-window-mode";
import { BitBrowser } from "../core/bitbrowser";
import { BitBrowserManagement } from "../core/bitbrowser-management";
import { bitWindowModeSchema, type BitWindowMode } from "../shared/bitbrowser";
import { findEnvironmentPage } from "../core/browser-pages";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "panxu-window-mode-"));
  const id = "aabbccdd001122334455667788990011";
  const directory = join(root, id);
  const connector = "http://127.0.0.1:54345";
  let current: { context: BrowserContext; endpoint: string } | null = null;
  let preference: BitWindowMode | null = null;
  const state = {
    busy: false,
    pending: false,
    failOpen: false,
    failClose: false,
    closeAcknowledgedOnly: false,
    modeWrites: 0,
    enableAutomation: true,
  };
  const calls: { path: string; body: any }[] = [];
  const bit = new BitBrowser(
    async () => ({ url: connector, key: null }),
    async (address, init) => {
      const path = new URL(address).pathname;
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ path, body });
      if (path === "/browser/pids" || path === "/browser/pids/all")
        return { success: true, data: current ? { [id]: 123 } : {} };
      if (path === "/browser/detail") return { success: true, data: { id } };
      if (path === "/browser/close") {
        if (state.failClose) throw Error("fixture close unavailable");
        if (state.closeAcknowledgedOnly) return { success: true };
        const old = current;
        current = null;
        await old?.context.close();
        return { success: true };
      }
      assert.equal(path, "/browser/open");
      if (state.failOpen) throw Error("fixture open unavailable");
      if (!current) {
        const headless = body.args?.includes("--headless") === true;
        const context = await chromium.launchPersistentContext(directory, {
          executablePath:
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          headless,
          // This temporary test observer enables command-line reads. The Local
          // API body itself must not add automation flags to a headful launch.
          args: [
            "--remote-debugging-port=0",
            ...(state.enableAutomation ? ["--enable-automation"] : []),
            ...(body.args ?? []).filter(
              (arg: string) =>
                arg !== "--enable-automation" && arg !== "--headless",
            ),
          ],
        });
        context.on("page", (page) => page.on("dialog", () => {}));
        for (const page of context.pages()) page.on("dialog", () => {});
        await context.route("https://**/*", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "<!doctype html><title>盘序模式隔离测试</title><textarea></textarea>",
          }),
        );
        const [port, endpoint] = (
          await readFile(join(directory, "DevToolsActivePort"), "utf8")
        )
          .trim()
          .split(/\r?\n/);
        current = { context, endpoint: `ws://127.0.0.1:${port}${endpoint}` };
      }
      return { success: true, data: { ws: current.endpoint } };
    },
    undefined,
    async () => current?.endpoint ?? null,
    () => preference,
  );
  const env = {
    id: "mode-env",
    engine: "bitbrowser",
    connectorKey: connector,
    profileId: id,
    accounts: [{ kind: "website", id: "mode-account" }],
    busy: false,
    revision: 1,
  };
  const management = new BitBrowserManagement({
    bit,
    connector: () => connector,
    readWindowMode: () => preference,
    saveWindowMode: (_connector: string, _id: string, mode: BitWindowMode) => {
      preference = mode;
      state.modeWrites++;
    },
    readIdlePolicy: () => 0,
    saveIdlePolicy: () => {},
    pendingOperations: () => (state.pending ? ["待核对结果"] : []),
    accountState: () => ({}),
    openAccount: async () => {},
    environments: {
      list: () => [{ ...env, busy: state.busy }],
      assertAccountIdle: () => {
        if (state.busy) throw Error("fixture busy");
      },
      controlWindow: async (
        _id: string,
        action: () => Promise<unknown>,
        _revision: number,
        options: { invalidate: boolean },
      ) => {
        try {
          return await action();
        } finally {
          if (options.invalidate) env.revision++;
        }
      },
    },
  } as any);
  t.after(async () => {
    management.dispose();
    await current?.context.close();
    await rm(root, { recursive: true, force: true });
  });
  const command = { profileId: id, connectorKey: connector };
  return {
    bit,
    management,
    command,
    state,
    calls,
    env,
    get current() {
      return current!;
    },
    get preference() {
      return preference;
    },
  };
}

test("模式状态读取不启动已关闭环境，开关先保存并控制下次启动", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.management.windowMode(f.command), {
    running: false,
    actual: null,
    mode: "headful",
    explicit: false,
  });
  const result = await f.management.setWindowMode({
    ...f.command,
    mode: "headless",
  });
  assert.equal(result.running, false);
  assert.equal(result.restarted, false);
  assert.equal(f.calls.filter((c) => c.path === "/browser/open").length, 0);
  assert.equal(f.preference, "headless");
  await f.bit.withProfile(f.command.profileId, async () => {});
  assert.equal((await f.management.windowMode(f.command)).actual, "headless");
  assert.ok(
    f.calls
      .find((c) => c.path === "/browser/open")!
      .body.args.includes("--headless"),
  );
});

test("同一环境有头无头往返真实重启，Cookie保留，后续网盘调用尊重选择", async (t) => {
  const f = await fixture(t);
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  await f.bit.withProfile(f.command.profileId, async (context) => {
    await context.addCookies([
      {
        name: "mode-fixture",
        value: "keep",
        domain: "fixture.test",
        path: "/",
        expires: Date.now() / 1000 + 3600,
      },
    ]);
  });
  const before = f.current.context;
  const headful = await f.management.setWindowMode({
    ...f.command,
    mode: "headful",
  });
  assert.equal(headful.restarted, true);
  assert.equal((await f.management.windowMode(f.command)).actual, "headful");
  assert.notEqual(f.current.context, before);
  assert.equal(
    (await f.current.context.cookies("https://fixture.test/")).find(
      (c) => c.name === "mode-fixture",
    )?.value,
    "keep",
  );
  await f.bit.withDriveProfile(
    f.command.profileId,
    false,
    async (_context, mode) => {
      assert.equal(mode.headless, false);
    },
  );
  const headfulLaunch = f.calls
    .filter((c) => c.path === "/browser/open")
    .at(-1)!;
  assert.ok(!headfulLaunch.body.args.includes("--headless"));
  assert.ok(!headfulLaunch.body.args.includes("--enable-automation"));
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  assert.equal((await f.management.windowMode(f.command)).actual, "headless");
  assert.equal(f.calls.filter((c) => c.path === "/browser/close").length, 2);
});

test("草稿会阻止切换，不关闭原窗口、不修改模式偏好", async (t) => {
  const f = await fixture(t);
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  await f.bit.withProfile(f.command.profileId, async (context) => {
    const page = await findEnvironmentPage(
      context,
      "mode:draft",
      "https://tieba.baidu.com/f?kw=draft",
    );
    await page.locator("textarea").fill("未提交草稿");
  });
  const original = f.current.context;
  await assert.rejects(
    () => f.management.setWindowMode({ ...f.command, mode: "headful" }),
    { code: "BIT_DRAFT_PROTECTED" },
  );
  assert.equal(f.current.context, original);
  assert.equal(f.preference, "headless");
  assert.equal(f.calls.filter((c) => c.path === "/browser/close").length, 0);
  assert.equal(
    await original
      .pages()
      .find((p) => p.url().startsWith("https://tieba.baidu.com/f"))!
      .locator("textarea")
      .inputValue(),
    "未提交草稿",
  );
});

test("离开确认保护脚本中的草稿，切换被阻止后不重复整窗关闭", async (t) => {
  const f = await fixture(t);
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  await f.bit.withProfile(f.command.profileId, async (context) => {
    await findEnvironmentPage(
      context,
      "mode:custom",
      "https://fixture.test/editor-state",
    );
  });
  const draft = f.current.context.pages()[0];
  await draft.locator("body").click();
  await draft.evaluate(() => {
    window.onbeforeunload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
  });
  await assert.rejects(
    () => f.management.setWindowMode({ ...f.command, mode: "headful" }),
    { code: "BIT_DRAFT_PROTECTED" },
  );
  assert.equal(draft.isClosed(), false);
  assert.equal(f.preference, "headless");
  assert.equal(f.calls.filter((c) => c.path === "/browser/close").length, 0);
});

test("任务占用、待核对结果与连接变化都阻止切换", async (t) => {
  const f = await fixture(t);
  f.state.busy = true;
  await assert.rejects(
    () => f.management.setWindowMode({ ...f.command, mode: "headless" }),
    { code: "ENVIRONMENT_BUSY" },
  );
  f.state.busy = false;
  f.state.pending = true;
  await assert.rejects(
    () => f.management.setWindowMode({ ...f.command, mode: "headless" }),
    { code: "BIT_PENDING_OPERATION" },
  );
  f.state.pending = false;
  await assert.rejects(
    () =>
      f.management.setWindowMode({
        ...f.command,
        connectorKey: "http://127.0.0.1:1111",
        mode: "headless",
      }),
    { code: "BIT_CONNECTION_CHANGED" },
  );
  assert.equal(f.state.modeWrites, 0);
  assert.equal(f.calls.length, 0);
});

test("原窗口关闭失败不启动第二个；新模式启动失败不伪造保存成功", async (t) => {
  const f = await fixture(t);
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  await f.bit.withProfile(f.command.profileId, async () => {});
  f.state.failClose = true;
  await assert.rejects(() =>
    f.management.setWindowMode({ ...f.command, mode: "headful" }),
  );
  assert.equal(f.preference, "headless");
  assert.equal(f.calls.filter((c) => c.path === "/browser/open").length, 1);
  f.state.failClose = false;
  f.state.failOpen = true;
  await assert.rejects(
    () => f.management.setWindowMode({ ...f.command, mode: "headful" }),
    { code: "BIT_MODE_OPEN_FAILED" },
  );
  assert.equal(f.preference, "headless");
});

test("同模式只保存不重启，非法模式不能进入IPC", async (t) => {
  const f = await fixture(t);
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  await f.bit.withProfile(f.command.profileId, async () => {});
  assert.equal(
    (await f.management.setWindowMode({ ...f.command, mode: "headless" }))
      .restarted,
    false,
  );
  assert.equal(f.calls.filter((c) => c.path === "/browser/close").length, 0);
  for (const mode of ["auto", "", true, null, 1])
    assert.equal(
      bitWindowModeSchema.safeParse({ ...f.command, mode }).success,
      false,
    );
});

test("未启用自动化标志的有头浏览器通过本机进程核实模式，不依赖API PID", async (t) => {
  const f = await fixture(t);
  f.state.enableAutomation = false;
  await f.management.setWindowMode({ ...f.command, mode: "headful" });
  await f.bit.withProfile(f.command.profileId, async () => {});
  const cdp = await f.current.context.browser()!.newBrowserCDPSession();
  try {
    await assert.rejects(
      () => cdp.send("Browser.getBrowserCommandLine"),
      /enable-automation/,
    );
  } finally {
    await cdp.detach();
  }
  const mode = await readBitBrowserMode(
    f.current.context.browser()!,
    f.current.endpoint,
    f.command.profileId,
    async () => {
      throw Error("本机证明不应依赖API PID");
    },
  );
  assert.equal(mode?.headless, false);
  assert.equal((await f.management.windowMode(f.command)).actual, "headful");
});

test("模式偏好按连接和配置保存，不同环境互不覆盖", async () => {
  const f = await appFixture();
  try {
    const first = "http://127.0.0.1:54345",
      second = "http://127.0.0.1:54346";
    f.app.db.setSetting("bitUrl", first);
    f.app.db.setSetting(
      `bitWindowMode:${JSON.stringify([first, "profile-a"])}`,
      "headless",
    );
    f.app.db.setSetting(
      `bitWindowMode:${JSON.stringify([first, "profile-b"])}`,
      "headful",
    );
    assert.equal(
      await f.app.bit.preferredWindowMode("profile-a", first),
      "headless",
    );
    assert.equal(
      await f.app.bit.preferredWindowMode("profile-b", first),
      "headful",
    );
    f.app.db.setSetting("bitUrl", second);
    assert.equal(
      await f.app.bit.preferredWindowMode("profile-a", second),
      null,
    );
    await assert.rejects(
      () => f.app.bit.preferredWindowMode("profile-a", first),
      { code: "BIT_CONNECTION_CHANGED" },
    );
    f.app.db.setSetting("bitUrl", first);
    assert.equal(
      await f.app.bit.preferredWindowMode("profile-a", first),
      "headless",
    );
  } finally {
    await f.cleanup();
  }
});

test("开关启动的无头环境仍可由现有后台管理安全结束", async (t) => {
  const f = await fixture(t);
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  await f.bit.withProfile(f.command.profileId, async () => {});
  await f.bit.stopDriveHeadless(f.command.profileId, f.command.connectorKey);
  assert.equal(
    f.calls.filter((call) => call.path === "/browser/close").length,
    1,
  );
  assert.equal(f.preference, "headless");
  assert.equal((await f.management.windowMode(f.command)).running, false);
});

test("关闭接口确认但原进程未停止时，不重复启动也不保存新模式", async (t) => {
  const f = await fixture(t);
  await f.management.setWindowMode({ ...f.command, mode: "headless" });
  await f.bit.withProfile(f.command.profileId, async () => {});
  const original = f.current.context;
  f.state.closeAcknowledgedOnly = true;
  await assert.rejects(
    () => f.management.setWindowMode({ ...f.command, mode: "headful" }),
    { code: "BIT_MODE_CLOSE_PENDING" },
  );
  assert.equal(f.current.context, original);
  assert.equal(f.preference, "headless");
  assert.equal(
    f.calls.filter((call) => call.path === "/browser/open").length,
    1,
  );
});
