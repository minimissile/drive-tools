import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  collectionDriveLabels,
  collectionDriveTypes,
  collectionDriveType,
  collectionLinkKey,
} from "../shared/resource-collection.ts";

/** Explicit opt-in: one real first-page API search, then local-only filtering. */
export async function run({ page, checkpoint, windowId }) {
  const readOnly = process.env.PANXU_HAISOU_LIVE_READ_ONLY === "1";
  assert.ok(
    readOnly || process.env.PANXU_HAISOU_LIVE_SEARCH === "1",
    "真实查询需显式设置 PANXU_HAISOU_LIVE_SEARCH=1，可能消耗积分。",
  );
  const installed = await readFile(resolve("dist-dev/main.js"), "utf8");
  assert.ok(
    installed.includes("panxu-collection-api-network"),
    "已安装的后端尚未包含海搜 API 独立网络端口，本轮未搜索。",
  );
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  const main = page.getByRole("main");
  await main.getByRole("heading", { name: "资源采集", exact: true }).waitFor();
  const read = (method, args) =>
    page.evaluate(
      async ({ method, args }) => {
        const { ipc } = await import("/src/api/client.ts");
        return ipc(method, args);
      },
      { method, args },
    );
  const settings = await read("zhidao.settings");
  assert.equal(
    settings.haisouApiConfigured,
    true,
    "海搜 API Key 尚未配置或新后端未加载。",
  );
  assert.equal(
    (await read("zhidao.activeRuns")).some((run) => run.kind === "collect"),
    false,
    "其他采集任务正在运行，本轮不抢占。",
  );
  const before = new Set(
    (await read("zhidao.runs", { kind: "collect", page: 1 })).items.map(
      (run) => run.id,
    ),
  );
  const choose = async (control, value) => {
    await control.click();
    await page
      .getByRole("option")
      .and(page.locator(`[data-value="${value}"]`))
      .click();
    assert.equal(await control.getAttribute("data-value"), value);
  };
  if (!readOnly) {
    for (const name of [
      "百度知道",
      "PanSou 本地搜索与验活",
      "97盘搜 · 多网盘搜索",
      "海搜网页 · 多网盘搜索",
      "影盘社 · 多网盘搜索",
    ])
      await main.getByRole("checkbox", { name, exact: true }).setChecked(false);
    await main
      .getByRole("checkbox", {
        name: "海搜 API · iDataRiver 推荐",
        exact: true,
      })
      .setChecked(true);
    await choose(
      main.getByRole("combobox", { name: "采集方式", exact: true }),
      "fuzzy",
    );
    await main.getByRole("textbox", { name: /^领域关键词/ }).fill("Python");
    await main.getByRole("spinbutton", { name: /^目标条数/ }).fill("20");
    await main
      .getByRole("checkbox", {
        name: "我已了解计费规则，同意本次任务使用海搜 API",
        exact: true,
      })
      .setChecked(true);
  }
  let runId = process.env.PANXU_HAISOU_LIVE_RUN_ID || undefined,
    detail;
  const resumed = !!runId && !readOnly;
  assert.ok(!readOnly || runId, "只读检查必须指定既有任务，不创建任务。");
  if (runId) {
    const original = await read("zhidao.run", { id: runId });
    assert.ok(["failed", "paused"].includes(original.run.status));
    assert.equal(original.run.config.haisouApi, true);
    assert.deepEqual(original.run.config.keywords, ["Python"]);
    assert.equal(
      Number(original.run.config.processed ?? 0),
      readOnly ? 1 : 0,
      "本轮任务的搜索页数不符合检查条件。",
    );
  }
  const stop = async () => {
    if (!runId) return;
    const current = await read("zhidao.run", { id: runId });
    if (current.run.status === "running")
      await read("zhidao.pause", { id: runId });
  };
  try {
    if (runId) {
      await choose(
        main.getByRole("combobox", { name: "选择历史运营任务", exact: true }),
        runId,
      );
      if (!readOnly) {
        await main
          .getByRole("button", { name: "继续任务", exact: true })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog
          .getByRole("checkbox", {
            name: "我已核对调用记录，同意本次继续使用海搜 API",
            exact: true,
          })
          .setChecked(true);
        await dialog
          .getByRole("button", { name: "继续任务", exact: true })
          .click();
        await dialog.waitFor({ state: "hidden" });
      }
    } else {
      await main.getByRole("button", { name: "开始采集", exact: true }).click();
    }
    const deadline = Date.now() + 95000;
    while (Date.now() < deadline) {
      await checkpoint();
      if (!runId) {
        const history = await read("zhidao.runs", { kind: "collect", page: 1 });
        const created = history.items.filter((run) => !before.has(run.id));
        assert.ok(
          created.length <= 1,
          "检查期间有其他窗口新增任务，停止自动匹配。",
        );
        if (created.length) {
          runId = created[0].id;
          console.log(
            JSON.stringify({
              windowId,
              runId,
              query: "Python",
              source: "海搜 API · iDataRiver",
            }),
          );
        }
      }
      if (runId) {
        detail = await read("zhidao.run", { id: runId });
        assert.equal(detail.run.config.haisouApi, true);
        const firstPageDone = Number(detail.run.config.processed ?? 0) >= 1;
        const links = detail.items.filter((item) => item.link).length;
        // The production worker pauses between pages. Stop our own run before a
        // second page if duplicates or missing links leave the target unmet.
        if (
          !readOnly &&
          detail.run.status === "running" &&
          firstPageDone &&
          links < 20
        )
          await stop();
        if (detail.run.status !== "running") break;
      }
      await delay(120);
    }
    assert.ok(detail, "没有取得本次任务状态。");
    assert.ok(
      ["completed", "paused"].includes(detail.run.status),
      detail.run.message,
    );
    assert.equal(
      Number(detail.run.config.processed),
      1,
      "本轮仅允许处理一个真实搜索页。",
    );
    assert.ok(
      detail.items.some((item) => item.link),
      detail.run.message || "真实搜索未采集到资源。",
    );
    assert.ok(
      detail.items.every(
        (item) => item.link && item.sourceName === "海搜 API · iDataRiver",
      ),
    );
    assert.equal(
      new Set(detail.items.map((item) => collectionLinkKey(item.link))).size,
      detail.items.length,
    );
    const counts = {};
    for (const item of detail.items) {
      const type = collectionDriveType(item.link);
      counts[type] = (counts[type] ?? 0) + 1;
    }
    assert.deepEqual(detail.collection.counts, counts);
    const evidence = resolve("test-results/resource-collection-live", runId);
    await mkdir(evidence, { recursive: true });
    const filter = main.getByRole("combobox", {
      name: "按网盘类型显示",
      exact: true,
    });
    await filter.waitFor();
    const table = main.locator("table.operations-table");
    await table.waitFor();
    const headers = await table.locator("thead th").allTextContents();
    const typeColumn = headers.indexOf("网盘类型") + 1;
    assert.ok(typeColumn > 0);
    const snapshots = [];
    await main
      .locator(".collection-result-filter")
      .evaluate((element) =>
        element.scrollIntoView({ block: "start", behavior: "instant" }),
      );
    await page.screenshot({ path: resolve(evidence, "all-results.png") });
    snapshots.push(resolve(evidence, "all-results.png"));
    const checked = [];
    for (const type of collectionDriveTypes) {
      await choose(filter, type);
      const expected = counts[type] ?? 0;
      const filtered = await read("zhidao.run", {
        id: runId,
        page: 1,
        driveType: type,
      });
      assert.equal(filtered.total, expected);
      assert.equal(filtered.collection.total, detail.total);
      if (expected) {
        await table.waitFor();
        const labels = await table
          .locator(`tbody tr td:nth-child(${typeColumn})`)
          .allTextContents();
        assert.equal(labels.length, expected);
        assert.ok(
          labels.every((label) => label.trim() === collectionDriveLabels[type]),
          `${type}: ${labels.join(",")}`,
        );
        if (checked.every((entry) => !entry.count)) {
          const path = resolve(evidence, `filtered-${type}.png`);
          await page.screenshot({ path });
          snapshots.push(path);
        }
      } else {
        await main.getByText("此网盘类型暂无结果", { exact: true }).waitFor();
        assert.equal(await table.count(), 0);
      }
      checked.push({
        type,
        label: collectionDriveLabels[type],
        count: expected,
      });
    }
    await choose(filter, "all");
    await table.waitFor();
    assert.equal(await table.locator("tbody tr").count(), detail.total);
    await page.reload();
    await main
      .getByRole("combobox", { name: "按网盘类型显示", exact: true })
      .waitFor();
    await table.waitFor();
    assert.equal(await table.locator("tbody tr").count(), detail.total);
    const final = await read("zhidao.run", { id: runId });
    assert.equal(final.run.config.processed, 1);
    assert.equal(final.total, detail.total);
    assert.deepEqual(errors, []);
    const report = {
      windowId,
      runId,
      query: "Python",
      status: final.run.status,
      total: final.total,
      counts,
      filtersChecked: checked,
      refreshedWithoutNewSearch: true,
      resumed,
      readOnlyVerification: readOnly,
      snapshots,
    };
    await writeFile(
      resolve(evidence, "report.json"),
      JSON.stringify(report, null, 2),
    );
    return report;
  } catch (error) {
    if (!readOnly) await stop().catch(() => {});
    if (runId) {
      const failed = await read("zhidao.run", { id: runId }).catch(() => null);
      const evidence = resolve("test-results/resource-collection-live", runId);
      await mkdir(evidence, { recursive: true });
      await writeFile(
        resolve(evidence, "failure.json"),
        JSON.stringify(
          {
            windowId,
            runId,
            query: "Python",
            status: failed?.run.status,
            total: failed?.total,
            message: failed?.run.message,
            resumed,
          },
          null,
          2,
        ),
      );
    }
    throw error;
  }
}
