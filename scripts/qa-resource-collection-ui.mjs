import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Source UI only. No search, transfer or other business command is submitted. */
async function collectionApiMock(method, args) {
  const state = (window.__collectionApiQa ??= { configured: false, saves: 0 });
  if (method === "zhidao.settings")
    return {
      ...(await window.panxu.invoke(method, args)),
      haisouApiConfigured: state.configured,
    };
  if (method === "zhidao.collection.saveHaisouApiKey") {
    if (args.value !== "idr_ui_fixture_only")
      throw new Error("Unexpected fixture credential");
    state.saves++;
    state.configured = true;
    return { pansouUrl: "", haisouApiConfigured: true };
  }
  if (
    method === "zhidao.start" ||
    method === "zhidao.resume" ||
    method === "zhidao.collect.transfer"
  )
    throw new Error("本轮界面检查不允许提交业务任务");
  return window.panxu.invoke(method, args);
}
export async function run({ page, checkpoint, windowId }) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch();
    const original = await response.text();
    const body = original.replace(
      /return window\.panxu\.invoke[^;]+;/,
      "return collectionApiMock(method,args);",
    );
    assert.notEqual(body, original);
    await route.fulfill({
      response,
      body: collectionApiMock.toString() + "\n" + body,
      contentType: "application/javascript",
    });
  });
  await page.reload();
  const main = page.getByRole("main");
  await main.getByRole("heading", { name: "资源采集", exact: true }).waitFor();
  const sources = [
    "百度知道",
    "PanSou 本地搜索与验活",
    "97盘搜 · 多网盘搜索",
    "海搜网页 · 多网盘搜索",
    "影盘社 · 多网盘搜索",
    "海搜 API · iDataRiver 推荐",
  ];
  for (const name of sources)
    await main.getByRole("checkbox", { name, exact: true }).setChecked(false);
  const keywords = main.getByRole("textbox", {
    name: /^(关键词列表|领域关键词)/,
  });
  const start = main.getByRole("button", { name: "开始采集", exact: true });
  await keywords.fill("烘焙教程\n食品营养基础");
  assert.equal(await start.isEnabled(), false);
  await main
    .getByRole("checkbox", { name: "影盘社 · 多网盘搜索", exact: true })
    .setChecked(true);
  await main
    .getByText("影盘社无需登录，支持夸克、百度、UC 和迅雷网盘。", {
      exact: true,
    })
    .waitFor();
  assert.equal(await start.isEnabled(), true);
  assert.equal(
    await main.getByText("采集账号（最多2个）", { exact: true }).count(),
    0,
  );
  assert.equal(await main.locator('input[type="password"]').count(), 0);
  await main
    .getByRole("checkbox", { name: "影盘社 · 多网盘搜索", exact: true })
    .setChecked(false);
  const api = main.getByRole("checkbox", {
    name: "海搜 API · iDataRiver 推荐",
    exact: true,
  });
  await api.setChecked(true);
  assert.equal(await start.isEnabled(), false);
  const consent = main.getByRole("checkbox", {
    name: "我已了解计费规则，同意本次任务使用海搜 API",
    exact: true,
  });
  assert.equal(await consent.isEnabled(), false);
  const key = main.locator('input[type="password"]');
  await key.fill("idr_ui_fixture_only");
  await main.getByRole("button", { name: "保存 Key", exact: true }).click();
  await main
    .getByText("Key 已加密保存；留空保留当前 Key。", { exact: true })
    .waitFor();
  assert.equal(await key.inputValue(), "");
  assert.equal(await page.evaluate(() => window.__collectionApiQa.saves), 1);
  assert.equal(await start.isEnabled(), false);
  await consent.setChecked(true);
  assert.equal(await start.isEnabled(), true);
  await keywords.fill("烘焙教程\n面包制作基础");
  assert.equal(await consent.isChecked(), false);
  assert.equal(await start.isEnabled(), false);
  await consent.setChecked(true);
  await checkpoint();
  await page.reload();
  await main
    .getByRole("checkbox", {
      name: "海搜 API · iDataRiver 推荐",
      checked: true,
      exact: true,
    })
    .waitFor();
  assert.equal(await keywords.inputValue(), "烘焙教程\n面包制作基础");
  assert.equal(await key.inputValue(), "");
  assert.equal(await consent.isChecked(), false);
  assert.equal(await start.isEnabled(), false);
  const layout = await main.evaluate((element) => ({
    width: element.clientWidth,
    contentWidth: element.scrollWidth,
  }));
  assert.ok(layout.contentWidth <= layout.width + 1, JSON.stringify(layout));
  const evidence = await mkdtemp(join(tmpdir(), "panxu-collection-ui-"));
  const screenshot = join(evidence, "haisou-api-source.png");
  await page.screenshot({ path: screenshot });
  assert.deepEqual(errors, []);
  return {
    windowId,
    screenshot,
    checks: [
      "六渠道选择与海搜API推荐标记",
      "影盘社独立启用无需账号",
      "API密钥仅临时输入、保存后清空",
      "缺少Key和费用确认时禁止开始",
      "参数变化和刷新撤销费用确认",
      "渠道与关键词草稿恢复",
      "1440×900布局",
    ],
  };
}
