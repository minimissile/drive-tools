import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fixture } from "../tests/helpers.ts";
import { devSessionRequest } from "./dev-session-client.mjs";

export async function run({ page, windowId }) {
  const out = `/tmp/panxu-zhidao-resource-search/${windowId}`;
  await mkdir(out, { recursive: true });
  const f = await fixture();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const quark = await f.add(false, {
      title: "阳光照耀青春里 夸克版",
      sourceText: "https://pan.quark.cn/s/sunshine",
    });
    const mobile = await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "移动云盘测试账号",
    });
    await f.app.invoke("account.check", { id: mobile.id });
    const mobileUrl = "https://yun.139.com/shareweb/#/w/i/sunshine-mobile";
    await f.add(false, {
      title: "阳光照耀青春里",
      sourceText: mobileUrl,
      accountId: mobile.id,
    });
    const account = await f.app.invoke("account.add", {
      provider: "baidu",
      alias: "百度测试账号",
    });
    await f.app.invoke("account.check", { id: account.id });
    await f.add(false, {
      title: "阳光摄影练习",
      sourceText: "https://pan.baidu.com/s/sunlight",
      accountId: account.id,
    });
    await page.exposeFunction("__publishingSearchQa", (args) =>
      f.app.invoke("zhidao.workflow.resources", args),
    );
    await page.route("**/src/api/client.ts*", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const replaced = body.replace(
        /return window\.panxu\.invoke[^;]+;/,
        'return method === "zhidao.workflow.resources" ? window.__publishingSearchQa(args) : publishingMock(method,args);',
      );
      assert.notEqual(replaced, body);
      await route.fulfill({
        response,
        body:
          'import { publishingMock } from "/scripts/qa-zhidao-publishing-mock.mjs";\n' +
          replaced,
        contentType: "application/javascript",
      });
    });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.reload();
    await devSessionRequest("dev.session.focus", { id: windowId });
    const search = page.getByRole("combobox", {
      name: "搜索资源库",
      exact: true,
    });
    const unsupported = page.getByRole("option", {
      name: /阳光照耀青春里.*移动云盘 · 暂不支持发布/,
    });
    await search.fill("阳光");
    await unsupported.waitFor();
    assert.equal(await unsupported.isDisabled(), true);
    assert.equal(await page.getByRole("option", { name: /夸克版/ }).count(), 0);
    await page.screenshot({ path: `${out}/search.png` });
    await search.fill(mobileUrl);
    await unsupported.waitFor();
    assert.equal(await page.getByRole("option").count(), 1);
    await search.press("Enter");
    assert.equal(await page.locator(".publishing-sheet tbody tr").count(), 0);
    await search.fill("https://pan.quark.cn/s/sunshine");
    await page
      .getByText("没有匹配的百度网盘或移动云盘资源", { exact: true })
      .waitFor();
    await search.fill("阳光");
    await page.getByRole("option", { name: /^阳光摄影练习 · / }).click();
    assert.equal(await page.locator(".publishing-sheet tbody tr").count(), 1);
    assert.equal(
      await page.getByRole("textbox", { name: "第1行名称" }).inputValue(),
      "阳光摄影练习",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "下一步：检查关键词" })
        .isEnabled(),
      true,
    );
    assert.equal(
      f.app.repo.getResource(quark.resourceId).title,
      "阳光照耀青春里 夸克版",
    );
    assert.deepEqual(errors, []);
    return {
      out,
      simulatedLibraryChecks: "名称与移动云盘链接搜索、排除夸克、百度录入",
    };
  } catch (error) {
    await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
    throw error;
  } finally {
    await f.cleanup();
  }
}
