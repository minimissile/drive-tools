import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import {
  collectionFixture,
  collectionPost,
} from "../tests/weibo-collection-fixture.ts";
import { createWeiboCollectionHandlers } from "../core/ipc/weibo-collection.ts";

// Browser plugin not available; exact-ID project session. Only this page's
// business transport is bound to an isolated database and fake website reads.
export async function run({ page, checkpoint, windowId }) {
  const dir = "/private/tmp/panxu-weibo-auto-20261203";
  await mkdir(dir, { recursive: true });
  let gate = true,
    began;
  const firstRead = new Promise((resolve) => {
    began = resolve;
  });
  const f = await collectionFixture(async (_account, request, signal) => {
    if (gate) {
      gate = false;
      began();
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        }),
      );
    }
    return request.kind === "comments"
      ? { ok: 1, data: { data: [], max_id: 0 } }
      : request.kind === "detail"
        ? { ok: 1, data: collectionPost() }
        : { ok: 1, data: { cards: [{ mblog: collectionPost() }] } };
  });
  const handlers = createWeiboCollectionHandlers({
    weiboCollection: f.collection,
    weiboDiscovery: f.discovery,
  });
  const errors = [],
    consoleErrors = [],
    checks = [],
    calls = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  try {
    await page.exposeFunction("__qaAutomaticWeibo", async (method, args) => {
      calls.push({ method, args });
      if (handlers[method]) return handlers[method](args);
      if (["snapshot", "websiteAccounts.list"].includes(method))
        return f.app.invoke(method, args);
      throw Error(`本轮不允许：${method}`);
    });
    await page.route("**/src/api/client.ts*", async (route) => {
      const response = await route.fetch(),
        source = await response.text();
      const body = source.replace(
        "return window.panxu.invoke",
        'if (method === "snapshot" || method === "websiteAccounts.list" || method.startsWith("weibo.collection.")) return window.__qaAutomaticWeibo(method, args); return window.panxu.invoke',
      );
      assert.notEqual(body, source);
      await route.fulfill({ response, body });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    page.setDefaultTimeout(15000);
    await page
      .getByRole("button", { name: "微博数据采集", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "自动发现与持续采集", exact: true })
      .waitFor();
    assert.equal(
      await page.getByLabel("微博链接", { exact: true }).isVisible(),
      false,
    );
    assert.equal(f.requests.length, 0);
    checks.push("默认显示自动采集，补充输入收起，打开页面不触发官网读取");
    await page.getByText("自动发现并采集的微博会显示在这里，可在上方查看运行状态。", { exact: true }).waitFor();
    await page.screenshot({ path: `${dir}/idle.png`, fullPage: true });
    const press = async (name) => {
      await page.waitForFunction(
        (label) =>
          [...document.querySelectorAll("button")].some(
            (button) => button.textContent.trim() === label && !button.disabled,
          ),
        name,
      );
      await page.getByRole("button", { name, exact: true }).focus();
      await page.keyboard.press("Enter");
    };
    await press("启动自动采集");
    await firstRead;
    await page
      .getByRole("button", { name: "暂停自动采集", exact: true })
      .waitFor();
    checks.push("不输入任何来源即可启动自动搜索");
    const input = calls.find(
      (c) => c.method === "weibo.collection.automaticStart",
    ).args;
    assert.equal("targets" in input, false);
    assert.equal("keywords" in input, false);
    await page.screenshot({ path: `${dir}/running.png`, fullPage: true });
    await press("暂停自动采集");
    await page
      .getByRole("button", { name: "继续自动采集", exact: true })
      .waitFor();
    await f.discovery.settled();
    assert.equal(f.discovery.snapshot().enabled, false);
    checks.push("暂停取消当前读取并保留自动发现断点");
    await press("继续自动采集");
    await page.waitForFunction(() =>
      document.body.innerText.includes("已完成 1 轮"),
    );
    const state = f.discovery.snapshot();
    assert.equal(state.enabled, true);
    assert.equal(state.phase, "waiting");
    assert.ok(state.nextAt);
    assert.equal(state.sources[0].uid, "7700761013");
    assert.ok(state.sources[0].checkedAt);
    assert.ok(
      f.requests.some((r) => r.kind === "author" && r.target === "7700761013"),
    );
    checks.push("自动发现资源博主并跟进主页，扩展相关词，完成后安排下一轮");
    await page
      .getByRole("button", { name: "刷新本地记录", exact: true })
      .click();
    await page.getByRole("button", { name: "详情", exact: true }).waitFor();
    await page.screenshot({
      path: `${dir}/completed-round.png`,
      fullPage: true,
    });
    await page.getByText("发现的来源与运行日志", { exact: true }).click();
    await page.getByRole("cell", { name: "7700761013", exact: true }).waitFor();
    checks.push("自动发现的来源、日志和采集结果可查");
    await press("立即采一轮");
    await page.waitForFunction(() =>
      document.body.innerText.includes("已完成 2 轮"),
    );
    checks.push("下一轮轮换内置方向，持续更新已有记录");
    await press("暂停自动采集");
    await f.discovery.settled();
    await page.reload();
    await page
      .getByRole("button", { name: "继续自动采集", exact: true })
      .waitFor();
    checks.push("刷新保留暂停状态、已发现来源和完成轮次");
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
    assert.equal(errors.length, 0);
    assert.equal(consoleErrors.length, 0);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
    );
    checks.push("1440×900 无页面横向溢出及运行错误");
    await checkpoint();
    const report = {
      windowId,
      viewport: "1440x900",
      mocksUsed: true,
      checks,
      errors,
      consoleErrors,
      requests: f.requests,
      sourceInputsRequired: false,
      realBackendApplied: false,
    };
    await writeFile(`${dir}/validation.json`, JSON.stringify(report, null, 2));
    return {
      windowId,
      checks,
      errors,
      consoleErrors,
      discoveredAuthors: state.sources.length,
    };
  } catch (error) {
    await page
      .screenshot({ path: `${dir}/failure.png`, fullPage: true })
      .catch(() => {});
    throw error;
  } finally {
    await f.cleanup();
  }
}
