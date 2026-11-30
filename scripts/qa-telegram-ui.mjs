import assert from "node:assert/strict";

async function mockTelegramPage(method, args) {
  const state = (window.__telegramUi ??= {
    base: null,
    calls: [],
    channels: [
      {
        channel: "yunpan139",
        title: "网盘资源收藏（移动云盘）",
        accountId: null,
        directory: "/盘序资源",
        enabled: false,
        createShares: false,
        backfillHistory: false,
        busy: false,
        lastCheckedAt: null,
        nextCheckAt: null,
        historyAvailable: false,
        providers: ["cmcc"],
        error: null,
      },
    ],
    items: [],
    logs: [],
  });
  if (method === "snapshot") {
    const base = (state.base ??= await window.panxu.invoke(method, args));
    return {
      ...base,
      dataPath: base.dataPath + "/telegram-ui",
      accounts: [
        {
          id: "cmcc-ui",
          provider: "cmcc",
          alias: "移动归档账号",
          enabled: true,
          uid: "mobile-test-uid",
          status: "connected",
        },
        {
          id: "xunlei-ui",
          provider: "xunlei",
          alias: "迅雷归档账号",
          enabled: true,
          uid: "xunlei-test-uid",
          status: "connected",
        },
        {
          id: "quark-ui",
          provider: "quark",
          alias: "夸克归档账号",
          enabled: true,
          uid: "quark-test-uid",
          status: "connected",
        },
      ],
      resources: [],
      jobs: [],
      tiebaDiscoveryTasks: [],
      telegramTasks: [{
        channel: "web-2726412745", title: "夸克网盘", phase: "queued", pending: 3, jobIds: [],
      }],
    };
  }
  if (method === "zhidao.activeRuns" || method === "baiduDiscovery.list") return [];
  if (!method.startsWith("telegram.")) {
    if (
      method === "system.external" ||
      method.startsWith("drive.") ||
      method.startsWith("copy.")
    )
      throw new Error(`意外远端调用 ${method}`);
    return window.panxu.invoke(method, args);
  }
  state.calls.push({ method, args });
  const selected = state.channels.find(
    (channel) => channel.channel === args?.channel,
  );
  if (method === "telegram.channels") return state.channels;
  if (method === "telegram.activity")
    return {
      fees: { todayMicros: 21, totalMicros: 43, pending: 0 },
      logs: args.includeLogs ? state.logs : [],
    };
  if (method === "telegram.transferOne") {
    const item = state.items.find(
      (row) => row.id === args.itemId && row.channel === args.channel,
    );
    assertNoDuplicate(item);
    item.state = "queued";
    item.jobId = "scoped-job";
    state.logs.unshift({
      at: "2026-11-28T05:45:00.000Z",
      message: "已加入转存队列",
      level: "info",
    });
    return { state: item.state, jobId: item.jobId };
  }
  function assertNoDuplicate(item) {
    if (!item || item.state !== "pending")
      throw new Error("只允许排队一次实际选中的模拟条目。");
  }
  if (method === "telegram.add") {
    const isWeb = args.url.startsWith("https://web.telegram.org/");
    const channel = {
      ...state.channels[0],
      channel: isWeb ? "web-2726412745" : "archive_updates",
      title: isWeb ? "夸克网盘" : "@archive_updates",
      accountId: null,
      directory: "/盘序资源",
      providers: [isWeb ? "quark" : "xunlei"],
      enabled: false,
      createShares: isWeb,
      historyAvailable: false,
      lastCheckedAt: null,
    };
    state.channels.push(channel);
    return channel;
  }
  if (method === "telegram.items") {
    const items = state.items.filter((item) => item.channel === args.channel);
    return { items, total: items.length, page: 1, pageSize: 20 };
  }
  if (method === "telegram.configure") return Object.assign(selected, args);
  if (method === "telegram.openWeb") return true;
  if (method === "telegram.collect") {
    if (selected.channel.startsWith("web-")) {
      selected.lastCheckedAt = "2026-11-28T05:30:00.000Z";
      state.items.push({
        id: "private-recent",
        channel: selected.channel,
        postUrl: "https://web.telegram.org/k/#-2726412745",
        title: "夸克电影样本",
        provider: "quark",
        state: "pending",
      });
      return { found: 1 };
    }
    selected.historyAvailable = !args.history;
    if (args.history) selected.lastHistoryAt = "2026-11-28T05:32:00.000Z";
    else selected.lastCheckedAt = "2026-11-28T05:30:00.000Z";
    state.logs.push({
      at: "2026-11-28T05:30:00.000Z",
      message: "采集完成，新增 1 条资源",
      level: "info",
    });
    state.items.push({
      id: args.history ? "history" : "recent",
      channel: selected.channel,
      postUrl: "https://t.me/yunpan139/100",
      provider: "cmcc",
      size: "1.6GB",
      title: args.history
        ? "图书封面设计参考集"
        : "儿童有声书合集 · 含自然、历史与故事分类的音频资料",
      publishedAt: "2026-11-28T03:00:00Z",
      category: args.history ? "创作素材" : "音乐音频",
      state: args.history ? "review" : "pending",
      error: args.history ? "目标账号需要重新登录后核对原任务。" : null,
    });
    if (args.history) {
      const original = state.items.at(-1);
      state.items.push(
        {
          ...original,
          id: "duplicate-archived",
          title: "已入库链接的旧帖",
          state: "duplicate",
          duplicateMatch: "archived",
          error: null,
          resourceId: "archived-original",
        },
        {
          ...original,
          id: "duplicate-failed",
          title: "原转存未完成链接的旧帖",
          state: "duplicate",
          duplicateMatch: "failed",
          error: null,
          resourceId: "failed-original",
        },
      );
    }
    return { found: 1 };
  }
  throw new Error(`缺少模拟命令 ${method}`);
}

export async function run({ page, windowId }) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch({ maxRetries: 2 });
    const original = await response.text();
    const body = original.replace(
      /return window\.panxu\.invoke[^;]+;/,
      "return mockTelegramPage(method,args);",
    );
    assert.notEqual(body, original);
    await route.fulfill({
      response,
      body: mockTelegramPage.toString() + "\n" + body,
      contentType: "application/javascript",
    });
  });
  try {
    await page.reload();
    await page
      .getByRole("main")
      .getByRole("button", { name: /^电报资源采集/ })
      .click();
    await page
      .getByRole("heading", { name: "电报资源采集" })
      .waitFor({ timeout: 7500 });
    await page.getByText("暂无采集记录", { exact: true }).waitFor();
    await page.getByRole("switch", { name: "自动翻旧帖", checked: false }).click();
    await page.getByText("开启自动采集后才会翻页", { exact: true }).waitFor();
    await page.getByText("手动查新帖会更新采集记录，可在列表里逐条转存。", { exact: true }).waitFor();
    const controlsScreenshot = `/private/tmp/panxu-telegram-collect-controls-${windowId}.png`;
    await page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "采集与转存", exact: true }) })
      .screenshot({ path: controlsScreenshot });
    await page.getByRole("button", { name: "手动查新帖", exact: true }).click();
    await page.getByText("待转存", { exact: true }).waitFor();
    const manual = await page.evaluate(() => ({
      enabled: window.__telegramUi.channels[0].enabled,
      writes: window.__telegramUi.calls.filter(({ method }) => method === "telegram.transferOne").length,
    }));
    assert.deepEqual(manual, { enabled: false, writes: 0 });
    await page.getByRole("button", { name: "实时日志", exact: true }).click();
    await page
      .getByRole("list", { name: "最近运行记录" })
      .getByText("采集完成，新增 1 条资源")
      .waitFor();
    await page
      .getByRole("complementary", { name: "AI 分类费用" })
      .getByText("$0.000021", { exact: true })
      .waitFor();
    assert.equal(
      await page.getByRole("textbox", { name: "目标目录" }).inputValue(),
      "/盘序资源",
    );
    await page.getByRole("button", { name: /^转存：儿童有声书/ }).click();
    await page
      .getByRole("list", { name: "最近运行记录" })
      .getByText("已加入转存队列")
      .waitFor();
    await page.getByRole("textbox", { name: "目标目录" }).fill("/音频资料");
    await page
      .getByRole("button", { name: "开启自动采集与转存", exact: true })
      .click();
    await page.getByText(/自动采集已开启 · 每 30 分钟查新帖/).waitFor();
    await page.getByText("这一页处理完再翻下一页", { exact: true }).waitFor();
    await page.getByText("手动查新帖会立即检查一次，符合条件的资源会自动转存。", { exact: true }).waitFor();
    await page
      .getByRole("switch", { name: "自动翻旧帖", checked: true })
      .waitFor();
    await page.getByRole("switch", { name: "入库后自动建分享" }).click();
    await page
      .getByRole("switch", { name: "入库后自动建分享", checked: true })
      .waitFor();
    await page
      .getByRole("button", { name: "手动采集更早一页", exact: true })
      .click();
    await page.getByText("已读到最早的公开帖子", { exact: true }).waitFor();
    await page.getByText("待核对", { exact: true }).waitFor();
    for (const [title, detail] of [
      ["已入库链接的旧帖", "同链接已入库"],
      ["原转存未完成链接的旧帖", "同链接原转存未完成"],
    ]) {
      const row = page.getByRole("row").filter({ hasText: title });
      await row.getByText("重复链接", { exact: true }).waitFor();
      await row.getByText(detail, { exact: true }).waitFor();
      await row.getByRole("button", { name: "查看原记录" }).waitFor();
    }
    const screenshot = `/private/tmp/panxu-telegram-ui-${windowId}.png`;
    await page.getByRole("table").screenshot({ path: screenshot });
    await page
      .getByRole("button", { name: "暂停自动采集与转存", exact: true })
      .click();
    await page.getByText(/^自动采集与转存未开启/).waitFor();
    await page.getByRole("button", { name: "添加频道", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Telegram 频道地址" })
      .fill("https://t.me/s/archive_updates");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "添加频道", exact: true })
      .click();
    await page
      .locator('main [role="combobox"][data-value="archive_updates"]')
      .waitFor({ timeout: 7500 });
    await page.locator('main [role="combobox"][data-value="xunlei-ui"]').waitFor();
    await page.getByRole("button", { name: "添加频道", exact: true }).click();
    await page.getByRole("textbox", { name: "Telegram 频道地址" })
      .fill("https://web.telegram.org/k/#-2726412745");
    await page.getByRole("dialog").getByRole("button", { name: "添加频道", exact: true }).click();
    await page.locator('main [role="combobox"][data-value="quark-ui"]').waitFor();
    await page.getByRole("button", { name: "打开 Telegram 采集窗口", exact: true }).click();
    await page.getByRole("switch", { name: "入库后自动建分享", checked: true }).waitFor();
    assert.equal(await page.getByRole("switch", { name: "自动翻旧帖" }).count(), 0);
    const sizeLimit = page.getByRole("spinbutton", { name: "单条大小上限 (GB)" });
    assert.equal(await sizeLimit.count(), 0);
    const directory = page.getByRole("textbox", { name: "目标目录", exact: true });
    await directory.fill("/夸克电影资料");
    const saveSettings = page.getByRole("button", { name: "保存设置", exact: true });
    await saveSettings.click();
    await saveSettings.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() =>
      window.__telegramUi.channels.find(({ channel }) => channel === "web-2726412745").directory), "/夸克电影资料");
    assert.equal(await directory.inputValue(), "/夸克电影资料");
    await page.getByRole("button", { name: "开启自动转存", exact: true }).click();
    await page.getByRole("button", { name: "暂停自动转存", exact: true }).waitFor();
    await page.getByRole("button", { name: "采集窗口帖子", exact: true }).click();
    await page.getByText("夸克电影样本", { exact: true }).waitFor();
    const quarkScreenshot = `/private/tmp/panxu-telegram-quark-${windowId}.png`;
    await page.getByRole("main").screenshot({ path: quarkScreenshot });
    const channelPicker = page.getByRole("combobox", { name: "采集频道" });
    await channelPicker.click();
    await page.getByRole("option", { name: /网盘资源收藏/ }).click();
    const active = page.getByRole("combobox", { name: "查看进行中任务" });
    await active.getByText("电报采集 · 待转存 3 条", { exact: true }).waitFor();
    await active.click();
    const activeLabel = page.getByRole("option", { name: "电报采集 · 夸克网盘 · 待转存 3 条" });
    await activeLabel.waitFor();
    const activeScreenshot = `/private/tmp/panxu-telegram-active-task-${windowId}.png`;
    await page.screenshot({ path: activeScreenshot });
    await activeLabel.click();
    await page.locator('main [role="combobox"][data-value="web-2726412745"]').waitFor();
    await page.getByRole("button", { name: "收起实时日志", exact: true }).waitFor();
    const calls = await page.evaluate(() => window.__telegramUi.calls);
    assert(
      calls.some(
        ({ method, args }) =>
          method === "telegram.configure" &&
          args.enabled &&
          args.accountId === "cmcc-ui" &&
          args.directory === "/音频资料",
      ),
    );
    assert(
      calls.some(
        ({ method, args }) => method === "telegram.configure" && !args.enabled,
      ),
    );
    assert.equal(
      calls.filter(({ method }) => method === "telegram.transferOne").length,
      1,
    );
    assert.deepEqual(
      calls.filter(({ method }) => method === "telegram.collect").map(({ args }) => args.history),
      [false, true, false],
    );
    assert(calls.some(({ method, args }) => method === "telegram.openWeb" && args.channel === "web-2726412745"));
    assert(calls.some(({ method, args }) => method === "telegram.configure" &&
      args.channel === "web-2726412745" && args.accountId === "quark-ui" &&
      args.enabled && args.directory === "/夸克电影资料"));
    assert(calls.filter(({ method }) => method === "telegram.configure").every(({ args }) => !("maxSizeGb" in args)));
    assert.deepEqual(errors, []);
    return { windowId, screenshot, controlsScreenshot, quarkScreenshot, activeScreenshot };
  } catch (error) {
    await page
      .screenshot({
        path: `/private/tmp/panxu-telegram-ui-${windowId}-failure.png`,
      })
      .catch(() => {});
    const ui = await page.evaluate(() => ({
      page: document.querySelector("main")?.dataset.page,
      text: document.body.innerText.slice(0, 1100),
    }));
    throw new Error(
      `${error.message}\n窗口 ${windowId}\n${JSON.stringify(ui)}\n${errors.join("\n")}`,
    );
  }
}
