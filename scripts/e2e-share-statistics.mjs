import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseOption } from "./e2e-select.mjs";

// The route affects this renderer only. Provider transport and CSV contents
// are exercised separately with the temporary database in share-statistics.test.ts.
async function mockShareStatistics(method, args) {
  const qa = (window.__shareStatisticsQa ??= {
    phase: sessionStorage.getItem("share-statistics-qa-phase") ?? "empty",
    calls: [],
  });
  const time = "2026-11-30T03:20:00Z";
  const accounts = [
    ["baidu", "课程资料"],
    ["quark", "学习归档"],
    ["uc", "UC 资料"],
    ["xunlei", "迅雷资料"],
    ["pikpak", "PikPak 资料"],
    ["guangya", "光鸭归档"],
    ["cmcc", "移动云盘归档"],
  ].map(([provider, alias]) => ({
    id: provider,
    alias,
    provider,
    enabled: true,
    uid: "fixture-owner",
    status: "connected",
  }));
  const configured = qa.phase !== "empty";
  const synced = ["ready", "updated", "failed"].includes(qa.phase);
  const historyMetric = (value, added = null) => ({
    value,
    added,
    atLeast: false,
    known: value == null ? 0 : 1,
    unknown: value == null ? 1 : 0,
    compared: Number(added != null),
  });
  const snapshots = synced
    ? [1, ...(qa.phase !== "ready" ? [2] : [])].reverse().map((id) => ({
        id,
        capturedAt: id === 1 ? time : "2026-11-30T04:20:00Z",
        baseline: id === 1,
        provider: id === 2 ? "baidu" : undefined,
        accountId: id === 2 ? "baidu" : undefined,
        filtered: false,
        total: id === 1 ? 56 : 1,
        newShares: id === 1 ? null : 0,
        summary: {
          views:
            id === 1
              ? {
                  value: 629,
                  atLeast: true,
                  known: 54,
                  unknown: 2,
                  added: null,
                }
              : historyMetric(119, 10),
          saves: historyMetric(id === 1 ? 8 : 5),
          downloads: historyMetric(0),
          ...(id === 1 ? { trafficBytes: historyMetric(2048) } : {}),
        },
      }))
    : [];
  if (method === "snapshot") {
    const base = await window.panxu.invoke(method, args);
    return {
      ...base,
      accounts: configured ? accounts : [],
      resources: [],
      jobs: [],
      drafts: [],
    };
  }
  if (method === "shareStats.refresh") {
    qa.calls.push({ method, args });
    qa.phase =
      qa.phase === "ready"
        ? "updated"
        : qa.phase === "updated"
          ? "failed"
          : "ready";
    return args.accountIds.map((accountId) => ({
      accountId,
      count: qa.phase === "failed" ? 0 : 1,
      status: qa.phase === "failed" ? "failed" : "success",
      message: qa.phase === "failed" ? "官网读取超时" : "同步成功",
    }));
  }
  if (method === "shareStats.export") {
    qa.calls.push({ method, args });
    return "/tmp/分享统计.csv";
  }
  if (method === "shareStats.snapshots")
    return { items: snapshots, total: snapshots.length, page: 1, pageSize: 15 };
  if (method === "shareStats.open") {
    qa.calls.push({ method, args });
    return true;
  }
  if (method === "shareStats.list") {
    if (qa.readError) throw new Error("本地统计读取失败");
    const pageSize = args.pageSize;
    const phase = qa.phase;
    const metric = (
      value,
      precision = value == null ? "unknown" : "exact",
    ) => ({
      value,
      precision,
    });
    const record = (provider, index, views, saves, downloads) => ({
      accountId: provider,
      accountAlias: accounts.find((a) => a.id === provider).alias,
      provider,
      shareId: `${provider}-${index}`,
      title:
        provider === "baidu"
          ? "桌面设计工具安装与常见问题排查指南"
          : provider === "xunlei"
            ? "迅雷课程配套文档"
            : `归档资料 ${index}`,
      url: `https://${
        {
          baidu: "pan.baidu.com",
          xunlei: "pan.xunlei.com",
          quark: "pan.quark.cn",
          uc: "drive.uc.cn",
          pikpak: "mypikpak.com",
          guangya: "www.guangyapan.com",
          cmcc: "yun.139.com",
        }[provider]
      }/s/${provider}-${index}`,
      syncedAt: time,
      state: "active",
      present: provider !== "quark" || index !== 50 || phase === "ready",
      metrics: {
        views: metric(views, provider === "xunlei" ? "at_least" : undefined),
        saves: metric(saves),
        downloads: metric(downloads),
        ...(provider === "guangya" ? { trafficBytes: metric(2048) } : {}),
      },
      previousAt: provider === "baidu" && phase !== "ready" ? time : null,
      previousMetrics:
        provider === "baidu" && phase !== "ready"
          ? { views: metric(109), saves: metric(5), downloads: metric(0) }
          : null,
      resourceId: provider === "baidu" ? "resource" : null,
      resourceTitle:
        provider === "baidu"
          ? "桌面应用安装、中文环境配置、使用入门和常见故障排查"
          : null,
      targetPath:
        provider === "baidu"
          ? "/课程/工具安装/桌面应用安装与中文环境配置/使用入门"
          : null,
    });
    const all = synced
      ? [
          record("baidu", 0, phase === "ready" ? 109 : 119, 5, 0),
          record("xunlei", 0, 100, null, null),
          record("pikpak", 0, 12, 3, null),
          ...Array.from({ length: 51 }, (_, i) => record("quark", i, 8, 0, 0)),
          record("guangya", 0, null, null, null),
          record("cmcc", 0, null, null, null),
        ]
      : [];
    const items = all.filter(
      (row) =>
        (!args.provider || row.provider === args.provider) &&
        (!args.accountId || row.accountId === args.accountId) &&
        (args.scope !== "managed" || row.resourceId) &&
        (args.state === "missing"
          ? !row.present
          : row.present &&
            (args.state === "firstSync"
              ? row.previousAt == null
              : args.state === "all" || row.state === args.state)) &&
        (!args.query ||
          [row.title, row.url, row.resourceTitle]
            .join(" ")
            .includes(args.query)),
    );
    const metricNames = ["views", "saves", "downloads"];
    if (
      args.provider === "guangya" ||
      items.some((row) => row.provider === "guangya")
    )
      metricNames.push("trafficBytes");
    const summary = Object.fromEntries(
      metricNames.map((name) => {
        const applicable =
          name === "trafficBytes"
            ? items.filter((row) => row.provider === "guangya")
            : items;
        const values = applicable
          .map((row) => row.metrics[name])
          .filter((m) => m?.value != null);
        return [
          name,
          {
            value: values.length
              ? values.reduce((sum, m) => sum + m.value, 0)
              : null,
            atLeast: values.some((m) => m.precision === "at_least"),
            known: values.length,
            unknown: applicable.length - values.length,
            added:
              name === "views" &&
              phase !== "ready" &&
              applicable.some((row) => row.provider === "baidu")
                ? 10
                : null,
            compared: name === "views" && phase !== "ready" ? 1 : 0,
          },
        ];
      }),
    );
    const page = Math.min(
      args.page,
      Math.max(1, Math.ceil(items.length / pageSize)),
    );
    return {
      items: items.slice((page - 1) * pageSize, page * pageSize),
      total: items.length,
      summary,
      newShares: phase === "ready" || !synced ? null : 0,
      page,
      pageSize,
      syncs: (configured ? accounts : []).map((a) => {
        return {
          accountId: a.id,
          status: !synced
            ? "never"
            : a.provider === "uc"
              ? "disabled"
              : qa.phase === "failed" && a.provider === "baidu"
                ? "failed"
                : "success",
          succeededAt: synced ? time : null,
          count: all.filter((row) => row.provider === a.provider && row.present)
            .length,
          error:
            qa.phase === "failed" && a.provider === "baidu"
              ? "官网读取超时"
              : null,
        };
      }),
    };
  }
  if (method === "share.open") throw new Error("测试窗口不打开真实分享链接");
  return window.panxu.invoke(method, args);
}

export async function run({ page, windowId, checkpoint }) {
  const evidence =
    process.env.PANXU_QA_DIR ??
    (await mkdtemp(join(tmpdir(), "panxu-share-statistics-")));
  await mkdir(evidence, { recursive: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const patched = source.replace(
      /return window\.panxu\.invoke[^;]+;/,
      "return mockShareStatistics(method, args);",
    );
    assert.notEqual(patched, source);
    await route.fulfill({
      response,
      body: mockShareStatistics.toString() + "\n" + patched,
      contentType: "application/javascript",
    });
  });
  await page.reload();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const select = (label, value) =>
    chooseOption(
      page.getByRole("combobox", { name: label, exact: true }),
      value,
    );
  const summary = page.locator(".share-stats-summary");
  const rows = page.locator(".share-stats-table tbody tr");
  const accountDetails = page.locator(".share-stats-sync summary");
  const table = page.getByRole("table", { name: "本人分享明细", exact: true });
  const search = page.getByRole("searchbox", {
    name: "搜索分享统计",
    exact: true,
  });
  const sync = button("同步筛选账号");

  await page
    .getByRole("heading", { name: "还没有分享统计", exact: true })
    .waitFor();
  assert.equal(await summary.count(), 0);
  assert.equal(await sync.isDisabled(), true);
  await button("前往账号管理").waitFor();
  await page.evaluate(() =>
    sessionStorage.setItem("share-statistics-qa-phase", "configured"),
  );
  // Re-read the account snapshot through the normal renderer command flow.
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "工作台", exact: true })
    .click();
  await page.reload();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "分享统计", exact: true })
    .click();
  await select("统计网盘", "quark");
  assert.equal(await sync.isEnabled(), true);
  await select("统计网盘", "");
  await sync.click();
  await summary.getByText("56", { exact: true }).waitFor();
  await page.getByText("离线可查看最近快照", { exact: true }).waitFor();
  const syncToast = page.locator(".toast").filter({ hasText: "同步完成" });
  if (await syncToast.isVisible())
    await syncToast.getByRole("button", { name: "关闭提示" }).click();
  await rows.first().getByText("首次同步", { exact: true }).waitFor();
  await table.getByText("100+", { exact: true }).waitFor();
  assert.equal(await rows.count(), 50);
  assert.deepEqual(
    (await page.evaluate(() => window.__shareStatisticsQa.calls[0])).args
      .accountIds,
    ["baidu", "quark", "uc", "xunlei", "pikpak", "guangya", "cmcc"],
  );
  const layout = await page.locator(".share-stats-list").evaluate((panel) => {
    const table = panel.querySelector("table");
    const scroller = table.parentElement;
    const toolbar = panel.querySelectorAll(
      ".share-stats-toolbar :is(.search, .select-control)",
    );
    return {
      tableTop: table.getBoundingClientRect().top,
      tableFits: scroller.scrollWidth <= scroller.clientWidth,
      filterRows: new Set(
        Array.from(toolbar, (c) => Math.round(c.getBoundingClientRect().top)),
      ).size,
      fullRows: [...table.tBodies[0].rows].filter(
        (r) => r.getBoundingClientRect().bottom <= window.innerHeight,
      ).length,
    };
  });
  await page.screenshot({ path: join(evidence, "01-overview.png") });
  assert.equal(layout.tableFits, true, JSON.stringify(layout));
  assert.equal(layout.filterRows, 1, JSON.stringify(layout));
  assert.ok(layout.fullRows >= 4, JSON.stringify(layout));

  await button("下一页").click();
  await page.getByText("第 2 / 2 页 · 共 56 个分享", { exact: true }).waitFor();
  await table.getByText("归档资料 50", { exact: true }).waitFor();
  await select("统计范围", "managed");
  await table
    .getByText("桌面设计工具安装与常见问题排查指南", { exact: true })
    .waitFor();
  assert.equal(await rows.count(), 1);
  await button("查看分享").click();
  assert.deepEqual(
    await page.evaluate(() => window.__shareStatisticsQa.calls.at(-1)),
    {
      method: "shareStats.open",
      args: { accountId: "baidu", shareId: "baidu-0" },
    },
  );
  await button("导出 CSV").click();
  await page
    .locator(".toast[data-tone=success]")
    .filter({ hasText: "已导出当前筛选的全部分享统计。" })
    .waitFor();
  assert.equal(
    (await page.evaluate(() => window.__shareStatisticsQa.calls.at(-1))).args
      .scope,
    "managed",
  );

  await select("统计范围", "all");
  await search.fill("无匹配的标题");
  await page
    .getByRole("heading", { name: "没有符合条件的分享", exact: true })
    .waitFor();
  await button("清除明细筛选").click();
  await table.waitFor();
  await select("统计网盘", "uc");
  await page
    .getByRole("heading", { name: "所选网盘的统计已禁用", exact: true })
    .waitFor();
  assert.equal(await sync.isDisabled(), true);
  await select("统计网盘", "guangya");
  await table.getByText("2 KiB", { exact: true }).waitFor();
  await summary.getByText("2 KiB", { exact: true }).waitFor();
  await select("统计排序", "trafficBytes");
  await select("统计网盘", "cmcc");
  await table.getByText("移动云盘归档", { exact: true }).waitFor();
  assert.equal(
    await table
      .getByRole("columnheader", { name: "下载流量", exact: true })
      .count(),
    0,
  );
  assert.equal(await sync.isEnabled(), true);
  await accountDetails.focus();
  await page.keyboard.press("Enter");
  await button("同步 移动云盘归档").waitFor();
  assert.equal(await button("同步 移动云盘归档").isEnabled(), true);
  await accountDetails.click();

  await checkpoint();
  await select("统计网盘", "baidu");
  await select("统计账号", "baidu");
  const singleSync = button("同步此账号");
  await singleSync.click();
  await table.getByText("较上次 +10", { exact: true }).waitFor();
  await summary.getByText("较上次 +10", { exact: true }).waitFor();
  await button("历史快照").click();
  const history = page.getByRole("dialog", { name: "历史统计快照" });
  const entries = history.getByRole("row");
  await entries.nth(1).getByText("119", { exact: true }).waitFor();
  await entries.nth(1).getByText("较上次 +10", { exact: true }).waitFor();
  await entries.nth(1).getByText("课程资料", { exact: true }).waitFor();
  await entries.nth(2).getByText("已知 629+", { exact: true }).waitFor();
  await entries.nth(2).getByText("2 KiB", { exact: true }).waitFor();
  assert.equal(await entries.count(), 3);
  assert.equal(
    await history.getByRole("button", { name: "查看快照" }).count(),
    0,
  );
  await page.screenshot({ path: join(evidence, "03-snapshot.png") });
  await history.getByRole("button", { name: "关闭弹窗" }).click();
  await table.getByText("119", { exact: true }).waitFor();
  await singleSync.click();
  await accountDetails.getByText(/1 个同步失败/).waitFor();
  await table.getByText("119", { exact: true }).waitFor();
  await accountDetails.click();
  await page
    .getByText("官网读取超时 · 已保留上次快照", { exact: true })
    .waitFor();
  await page.screenshot({ path: join(evidence, "02-recovery.png") });
  await accountDetails.click();

  await select("统计网盘", "");
  await page.getByText("第 1 / 2 页 · 共 55 个分享", { exact: true }).waitFor();
  await button("下一页").click();
  await page.getByText("第 2 / 2 页 · 共 55 个分享", { exact: true }).waitFor();
  await select("分享状态", "firstSync");
  await page.getByText("第 1 / 2 页 · 共 54 个分享", { exact: true }).waitFor();
  await summary.getByText("54", { exact: true }).waitFor();
  assert.equal(await rows.getByText("首次同步", { exact: true }).count(), 50);
  await page.screenshot({ path: join(evidence, "04-first-sync.png") });
  await button("导出 CSV").click();
  assert.equal(
    (await page.evaluate(() => window.__shareStatisticsQa.calls.at(-1))).args
      .state,
    "firstSync",
  );
  await select("统计网盘", "baidu");
  await page
    .getByRole("heading", { name: "没有符合条件的分享", exact: true })
    .waitFor();
  await button("清除明细筛选").click();
  await table.getByText("119", { exact: true }).waitFor();
  await select("统计网盘", "");
  await select("分享状态", "missing");
  await table.getByText("归档资料 50", { exact: true }).waitFor();
  await table.getByText("保留历史快照", { exact: true }).waitFor();
  await page.evaluate(() => {
    window.__shareStatisticsQa.readError = true;
  });
  await search.fill("读取错误");
  await page.getByText("本地统计读取失败", { exact: true }).waitFor();
  await page.evaluate(() => {
    window.__shareStatisticsQa.readError = false;
  });
  await button("重试读取").click();
  await page
    .getByRole("heading", { name: "没有符合条件的分享", exact: true })
    .waitFor();

  assert.deepEqual(errors, []);
  return { windowId, layout, evidence };
}
