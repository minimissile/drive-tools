import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

export async function run({ page, windowId }) {
  const out = "/tmp/panxu-zhidao-account-order-logs";
  await mkdir(out, { recursive: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  const url = new URL(page.url());
  url.pathname = "/__qa-zhidao-multi.html";
  url.search = `?run=${windowId}&ordering=1`;
  await page.goto(url.href);
  const frame = page.frameLocator('iframe[title="多账号答题模拟页面"]');
  const click = (locator) =>
    locator.evaluate((node) => {
      node.focus();
      node.click();
    });
  const picker = frame.getByRole("combobox", { name: /回答账号/ });
  try {
    await picker.waitFor();
    await page.waitForFunction(() =>
      document
        .querySelector("iframe")
        .contentDocument.querySelector(".select-control")
        ?.textContent.includes("#10"),
    );
    await click(picker);
    const labels = await frame.getByRole("option").allTextContents();
    assert.deepEqual(
      labels.map((text) => text.match(/^#\d+/)?.[0] ?? "unknown"),
      ["#2", "#10", "#100", "unknown"],
    );
    assert.match(labels[1], /百度知道 · #1/);
    assert.match(labels[3], /编号未读取/);
    await page.screenshot({ path: `${out}/account-order-1440.png` });
    await picker.press("Escape");
    const viewport = frame.getByRole("log", { name: "回答执行日志" });
    const rows = viewport.locator("li");
    await rows
      .first()
      .getByText(/执行日志205/)
      .waitFor();
    assert.match(await rows.last().textContent(), /执行日志106/);
    await viewport.scrollIntoViewIfNeeded();
    await viewport.evaluate((node) => {
      node.scrollTop = 250;
      node.dispatchEvent(new Event("scroll"));
    });
    await frame
      .getByRole("button", { name: "回到最新", exact: true })
      .waitFor();
    await page.evaluate(() =>
      document.querySelector("iframe").contentWindow.__qaAppendLog(),
    );
    await rows.first().getByText("最新执行日志206", { exact: true }).waitFor();
    assert.ok((await viewport.evaluate((node) => node.scrollTop)) > 40);
    await click(frame.getByRole("button", { name: "回到最新", exact: true }));
    assert.equal(await viewport.evaluate((node) => node.scrollTop), 0);
    const pagination = frame.getByRole("navigation", { name: "回答日志分页" });
    await click(
      pagination.getByRole("button", { name: "下一页", exact: true }),
    );
    await rows
      .first()
      .getByText(/执行日志106/)
      .waitFor();
    await click(frame.getByRole("button", { name: "回到最新", exact: true }));
    await rows.first().getByText("最新执行日志206", { exact: true }).waitFor();
    assert.equal(await viewport.evaluate((node) => node.scrollTop), 0);
    await page.evaluate(() =>
      document.querySelector("iframe").contentWindow.__qaAppendLog(),
    );
    await rows.first().getByText("最新执行日志207", { exact: true }).waitFor();
    assert.equal(await viewport.evaluate((node) => node.scrollTop), 0);
    await page.screenshot({ path: `${out}/logs-newest-first-1440.png` });
    assert.deepEqual(errors, []);
    return {
      windowId,
      evidence: out,
      checks: [
        "真实序号数值升序",
        "备注数字不冒用",
        "无编号置后",
        "日志最新在顶部",
        "翻页仍倒序",
        "手动浏览保留位置",
        "回到最新定位顶部",
      ],
    };
  } catch (error) {
    await page.screenshot({ path: `${out}/failure.png` });
    throw error;
  }
}
