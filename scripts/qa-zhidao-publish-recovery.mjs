// Browser plugin not available. Use an exact-ID source test window with an
// isolated publishing service and simulated Baidu transport; no remote upload.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { publishingFixture } from "../tests/zhidao-publish-fixture.ts";
import { devSessionRequest } from "./dev-session-client.mjs";

export async function run({ page, windowId }) {
  const out = `/tmp/panxu-publish-recovery/${windowId}`;
  await mkdir(out, { recursive: true });
  const f = await publishingFixture();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const sources = f.seed(4);
    const ref = { kind: "zhidao", id: f.account.id };
    const old = f.service.environments.stamp(ref);
    const run = f.service.zhidao.store.create(
      "publish",
      "爱情契约问答",
      {
        accountId: f.account.id,
        taskName: "爱情契约问答",
        itemIds: sources.map((item) => item.id),
        uploadMode: "batch-v1",
        environmentStamps: { [f.account.id]: { ...old, identityRevision: 17 } },
      },
      4,
    );
    f.service.db.run(
      "UPDATE browser_environment_identities SET revision=19 WHERE id=?",
      old.identityId,
    );
    f.service.zhidao.store.state(
      run.id,
      "failed",
      "账号环境或登录身份已变化，请重新准备内容后再提交。",
    );
    const methods = [
      "zhidao.accounts",
      "zhidao.run",
      "zhidao.runs",
      "zhidao.resume",
      "zhidao.summary",
      "zhidao.settings",
    ];
    await page.exposeFunction("__publishRecoveryQa", (method, args) => {
      assert.ok(methods.includes(method));
      return f.invoke(method, args);
    });
    await page.exposeFunction(
      "__publishRecoveryState",
      () => f.service.zhidao.store.run(run.id).status,
    );
    await page.route("**/src/api/client.ts*", async (route) => {
      const response = await route.fetch(),
        body = await response.text();
      const next =
        'import { publishingMock } from "/scripts/qa-zhidao-publishing-mock.mjs";\n' +
        body.replace(
          /return window\.panxu\.invoke[^;]+;/,
          `return ${JSON.stringify(methods)}.includes(method) ? window.__publishRecoveryQa(method,args) : publishingMock(method,args);`,
        );
      assert.notEqual(next, body);
      await route.fulfill({
        response,
        body: next,
        contentType: "application/javascript",
      });
    });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.reload();
    const button = (name) => page.getByRole("button", { name, exact: true });
    const click = async (locator) => {
      await devSessionRequest("dev.session.focus", { id: windowId });
      await locator.click();
    };
    await click(button("发布记录"));
    await page
      .getByText("账号环境或登录身份已变化，请重新准备内容后再提交。", {
        exact: true,
      })
      .waitFor();
    assert.equal(f.events.filter((event) => event.type === "upload").length, 0);
    await page.screenshot({ path: `${out}/before.png` });
    await click(button("继续任务"));
    const dialog = page.getByRole("dialog", { name: "继续发布任务" });
    await dialog.waitFor();
    await click(dialog.getByRole("button", { name: "继续任务", exact: true }));
    await page.waitForFunction(
      async () => (await window.__publishRecoveryState()) === "completed",
    );
    await button("继续任务").waitFor({ state: "hidden" });
    const current = f.service.zhidao.store.run(run.id);
    assert.equal(current.done, 4);
    assert.equal(f.events.filter((event) => event.type === "upload").length, 1);
    assert.equal(
      f.events.find((event) => event.type === "upload").rows.length,
      5,
    );
    assert.equal(f.service.zhidao.store.items(run.id).length, 4);
    await page.screenshot({ path: `${out}/recovered.png` });
    await page.reload();
    await page
      .getByRole("heading", { name: "发布记录", exact: true })
      .waitFor();
    assert.equal(
      f.events.filter((event) => event.type === "upload").length,
      1,
      "刷新不重传",
    );
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
    assert.deepEqual(errors, []);
    return {
      windowId,
      out,
      rows: 4,
      simulatedUploads: 1,
      realUploads: 0,
      generationCalls: 0,
      renewedIdentityRevision:
        current.config.environmentStamps[f.account.id].identityRevision,
    };
  } finally {
    await f.cleanup();
  }
}
