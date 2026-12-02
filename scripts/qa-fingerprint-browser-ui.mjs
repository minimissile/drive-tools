// Run through test:session with --page browser-environments --close.
// Business transport is simulated only in this exact test page; existing windows
// and the shared backend stay untouched. Artifacts are written outside the repo.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
async function polishMock(method, args) {
  const s = (window.__fpQa ??= {
    mode: "headful",
    actual: "headful",
    running: true,
    explicit: true,
    busy: false,
    temporary: 3,
    idle: 0,
    calls: [],
    listFail: false,
    pagesFail: false,
    modeFail: false,
    empty: false,
  });
  const connectorKey = "http://127.0.0.1:54345",
    now = "2026-12-01T09:00:00.000Z";
  const env = (id, name, engine, profileId, accounts = []) => ({
    id,
    name,
    engine,
    profileId,
    connectorKey,
    revision: 1,
    proxy: engine === "electron" ? { mode: "direct" } : null,
    hasProxyCredentials: false,
    fingerprint: engine === "electron" ? "native" : "external",
    createdAt: now,
    updatedAt: now,
    requireProxy: false,
    accounts,
    busy: s.busy && id === "env_qa",
  });
  const account = {
    kind: "website",
    id: "account-qa",
    environmentId: "env_qa",
    identityId: "identity-qa",
    realm: "baidu",
    platform: "tieba",
    alias: "运营账号 · 长别名用于验证布局不会挤压主要操作",
    uid: null,
    verifiedRevision: 1,
  };
  const envs = [
    env("env_qa", "测试运营环境 A", "bitbrowser", "qa-mode", [account]),
    env("env_local", "内置浏览器环境", "electron", ""),
    env("env_orphan", "比特未匹配的历史环境", "bitbrowser", "missing"),
  ];
  if (method === "snapshot") {
    const b = await window.panxu.invoke(method, args);
    return {
      ...b,
      dataPath: b.dataPath + "/fp-polish-qa",
      settings: { ...b.settings, bitUrl: connectorKey },
    };
  }
  if (method === "environments.list") return s.empty ? [] : envs;
  if (method === "environments.jobs")
    return s.empty
      ? []
      : [
          {
            id: "job-qa",
            label: "独立测试任务",
            environmentIds: ["env_qa"],
            accounts: [],
            status: "attention",
            message: "测试记录，不执行平台操作",
            createdAt: now,
            updatedAt: now,
          },
        ];
  if (method === "bit.profiles") {
    if (s.listFail) throw Error("测试连接暂时不可用");
    return {
      connectorKey,
      checkedAt: new Date().toISOString(),
      statusError: "",
      windows: s.empty
        ? []
        : [
            {
              id: "qa-mode",
              name: "运营窗口 A",
              seq: 4,
              groupId: "ops",
              groupName: "内容运营",
              remark: "独立测试页面，不操作真实窗口",
              running: s.running,
            },
            {
              id: "qa-new",
              name: "待接入窗口",
              seq: 7,
              groupId: "",
              groupName: "",
              remark: "",
              running: false,
            },
            {
              id: "qa-long-id-012345678901234567890123456789012345678901234567890123456789",
              name: "很长的窗口名称用于检查十四寸桌面上仍然可以看清操作和完整诊断",
              seq: 12,
              groupId: "history",
              groupName: "历史窗口与资料归档分组名称较长",
              remark:
                "非常长的备注内容用于检查折行与标题提示，不应影响右侧操作或造成整页横向溢出。".repeat(
                  3,
                ),
              running: null,
            },
          ],
    };
  }
  if (method === "bit.diagnose")
    return {
      checkedAt: now,
      configuration: {
        proxyType: "socks5",
        proxyHost: "127.0.0.1",
        proxyPort: "1080",
        dynamicIp: false,
        stopWhileNetError: true,
        randomFingerprint: false,
        os: "Win32",
        coreVersion: "156",
      },
      configurationError: "",
      blockers: s.busy ? ["环境有执行中或排队任务"] : [],
      pendingOperations: [],
      accounts:
        args.profileId === "qa-mode"
          ? [
              {
                ...account,
                status: "unverified",
                message: "尚未核验身份，请打开平台核对。",
              },
            ]
          : [],
    };
  if (method === "bit.pages") {
    if (s.pagesFail) throw Error("测试页面状态读取失败");
    return {
      temporary: s.temporary,
      protected: 1,
      closed: 0,
      connected: true,
      owner: "panxu",
      busy: s.busy,
      lastUsed: Date.now(),
      idleMinutes: s.idle,
    };
  }
  if (method === "bit.windowMode")
    return {
      mode: s.mode,
      actual: s.actual,
      running: s.running,
      explicit: s.explicit,
    };
  if (method === "bit.setWindowMode") {
    s.calls.push({ method, args });
    if (s.modeFail) throw Error("此环境包含未提交草稿，请先保存后再切换模式。");
    s.mode = args.mode;
    s.actual = args.mode;
    return {
      mode: s.mode,
      actual: s.actual,
      running: s.running,
      explicit: true,
      restarted: s.running,
    };
  }
  if (
    [
      "bit.cleanPages",
      "bit.idlePolicy",
      "environments.checkNetwork",
      "bit.closeProfile",
      "environments.save",
      "environments.remove",
    ].includes(method)
  ) {
    s.calls.push({ method, args });
    await new Promise((r) => setTimeout(r, 600));
    if (method === "bit.cleanPages") {
      const closed = s.temporary;
      s.temporary = 0;
      return { closed };
    }
    if (method === "bit.idlePolicy") {
      s.idle = args.idleMinutes;
      return true;
    }
    if (method === "environments.checkNetwork") return envs[0];
    if (method === "bit.closeProfile") {
      s.running = false;
      return true;
    }
    if (method === "environments.save") return envs[0];
    return true;
  }
  return window.panxu.invoke(method, args);
}
export async function run({ page, checkpoint, windowId }) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch(),
      body = await response.text();
    const next = body.replace(
      /return window\.panxu\.invoke[^;]+;/,
      "return polishMock(method,args);",
    );
    assert.notEqual(next, body);
    await route.fulfill({
      response,
      body: polishMock.toString() + "\n" + next,
      contentType: "application/javascript",
    });
  });
  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  const table = page.getByRole("table", { name: "比特浏览器窗口列表" });
  await table.waitFor();
  const row = table.getByRole("row").filter({ hasText: "运营窗口 A" });
  assert.equal(
    await page
      .getByRole("heading", { name: "已登记环境", exact: true })
      .count(),
    0,
  );
  const extra = page.getByRole("region", {
    name: "其他浏览器环境",
    exact: true,
  });
  assert.equal(await extra.locator(".environment-row").count(), 2);
  assert.equal(
    await extra.getByText("测试运营环境 A", { exact: true }).count(),
    0,
  );
  const search = page.getByRole("searchbox", { name: "搜索比特窗口" });
  await search.fill("测试运营环境 A");
  await table.getByRole("row").filter({ hasText: "运营窗口 A" }).waitFor();
  assert.equal(await table.locator("tbody > tr").count(), 1);
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  await search.fill("不存在的窗口");
  await page.getByText("没有符合条件的窗口", { exact: true }).waitFor();
  await search.fill("");
  await table.waitFor();
  await page.getByRole("combobox", { name: "比特窗口运行状态" }).click();
  await page.getByRole("option", { name: "状态未知", exact: true }).click();
  assert.equal(await table.locator("tbody > tr").count(), 1);
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  const dir = `/private/tmp/panxu-fingerprint-polish-${windowId}`;
  await mkdir(dir, { recursive: true });
  await page
    .getByRole("heading", { name: "指纹浏览器", exact: true })
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${dir}/list-1366.png`, fullPage: true });
  const details = row.getByRole("button", { name: "详情 / 诊断", exact: true });
  await details.click();
  const mode = page.getByRole("region", {
      name: "浏览器运行模式",
      exact: true,
    }),
    pages = page.getByRole("region", { name: "页面保留与清理", exact: true });
  const toggle = mode.getByRole("switch", { name: "无头模式", exact: true });
  await toggle.waitFor();
  await mode.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${dir}/controls-1366.png`, fullPage: true });
  await toggle.focus();
  await page.keyboard.press("Space");
  await mode
    .getByRole("status")
    .filter({ hasText: "当前运行：无头模式（后台）" })
    .waitFor();
  assert.equal(await toggle.isChecked(), true);
  await page.evaluate(() => (window.__fpQa.modeFail = true));
  await toggle.click();
  await mode.getByRole("alert").waitFor();
  assert.equal(await toggle.isChecked(), true);
  assert.equal(await mode.getByRole("alert").count(), 1);
  await page.evaluate(() => (window.__fpQa.modeFail = false));
  await mode.getByRole("button", { name: "刷新模式" }).click();
  const clean = pages.getByRole("button", {
    name: "清理临时页面",
    exact: true,
  });
  await clean.click();
  await pages.getByRole("button", { name: "正在清理…" }).waitFor();
  assert.equal(
    await pages
      .getByRole("combobox", { name: "自动关闭空闲窗口" })
      .isDisabled(),
    true,
  );
  await pages
    .getByRole("status")
    .filter({ hasText: "0 个空闲临时页" })
    .waitFor();
  assert.equal(await clean.isDisabled(), true);
  await pages.getByRole("combobox", { name: "自动关闭空闲窗口" }).click();
  await page.getByRole("option", { name: "空闲 30 分钟", exact: true }).click();
  await page
    .getByText("已设置空闲 30 分钟后自动关闭。", { exact: false })
    .waitFor();
  assert.equal(
    await pages.getByRole("combobox", { name: "自动关闭空闲窗口" }).innerText(),
    "空闲 30 分钟",
  );
  await page.evaluate(() => (window.__fpQa.pagesFail = true));
  await pages.getByRole("button", { name: "刷新页面状态" }).click();
  await pages.getByText("暂时无法读取页面状态", { exact: true }).waitFor();
  assert.equal(
    await pages
      .getByRole("combobox", { name: "自动关闭空闲窗口" })
      .isDisabled(),
    true,
  );
  await page.evaluate(() => (window.__fpQa.pagesFail = false));
  await pages.getByRole("button", { name: "重试读取" }).click();
  await pages
    .getByText("暂时无法读取页面状态", { exact: true })
    .waitFor({ state: "hidden" });
  const config = page.getByRole("region", { name: "代理与配置", exact: true });
  assert.equal(
    await config.getByRole("button", { name: "移除配置" }).isDisabled(),
    true,
  );
  await config.getByRole("button", { name: "检查网络" }).click();
  await page.getByText("环境出口已核实。", { exact: false }).waitFor();
  const edit = config.getByRole("button", { name: "编辑", exact: true });
  await edit.click();
  await page
    .getByRole("heading", { name: "编辑浏览器环境", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "新建环境", exact: true })
      .isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.waitForFunction(
    () => document.activeElement?.textContent?.trim() === "编辑",
  );
  await page.evaluate(() => (window.__fpQa.busy = true));
  await page.getByRole("button", { name: "重新检查配置", exact: true }).click();
  await page.getByText("环境有执行中或排队任务", { exact: true }).waitFor();
  assert.equal(await toggle.isDisabled(), true);
  await page.evaluate(() => (window.__fpQa.busy = false));
  await page.getByRole("button", { name: "重新检查配置", exact: true }).click();
  await page
    .getByText("环境有执行中或排队任务", { exact: true })
    .waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await mode.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${dir}/controls-1440.png`, fullPage: true });
  await row.getByRole("button", { name: "关闭窗口", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "关闭“运营窗口 A”",
    exact: true,
  });
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(
    (await page.evaluate(() => window.__fpQa.calls)).filter(
      (c) => c.method === "bit.closeProfile",
    ).length,
    0,
  );
  await page
    .getByRole("button", { name: "刷新窗口", exact: true })
    .scrollIntoViewIfNeeded();
  await page.evaluate(() => (window.__fpQa.listFail = true));
  await page.getByRole("button", { name: "刷新窗口", exact: true }).click();
  await page.getByText("暂时无法读取比特窗口", { exact: true }).waitFor();
  assert.equal(await table.count(), 1);
  assert.equal(
    await row
      .getByRole("button", { name: "打开窗口", exact: true })
      .isDisabled(),
    true,
  );
  await page.evaluate(() => (window.__fpQa.listFail = false));
  await page.getByRole("button", { name: "重试读取", exact: true }).click();
  await page
    .getByText("暂时无法读取比特窗口", { exact: true })
    .waitFor({ state: "hidden" });
  const jobs = page.locator(".environment-jobs-section");
  assert.equal(await jobs.getAttribute("open"), null);
  await jobs.locator("summary").focus();
  await page.keyboard.press("Enter");
  await jobs.getByText("独立测试任务", { exact: false }).waitFor();
  await page.screenshot({
    path: `${dir}/supplement-and-tasks.png`,
    fullPage: true,
  });
  await page.evaluate(() => (window.__fpQa.empty = true));
  await page.getByRole("button", { name: "刷新窗口", exact: true }).click();
  await page.getByText("比特尚未返回可访问的窗口", { exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "新建环境", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  assert.deepEqual(errors, []);
  const calls = await page.evaluate(() => window.__fpQa.calls);
  assert.equal(calls.filter((c) => c.method === "bit.cleanPages").length, 1);
  assert.equal(calls.filter((c) => c.method === "bit.idlePolicy").length, 1);
  await checkpoint();
  return {
    windowId,
    viewports: ["1366x768", "1440x900"],
    errors,
    checks: [
      "合并环境去重与其他环境保留",
      "搜索、筛选、无结果与清除",
      "键盘开关和草稿保护",
      "清理及空闲设置反馈",
      "错误保留内容与阻止旧状态操作",
      "网络检查与编辑取消焦点恢复",
      "任务占用禁用",
      "关闭取消无副作用",
      "任务折叠键盘操作",
      "空列表",
    ],
    calls: calls.map((c) => c.method),
    screenshots: [
      `${dir}/list-1366.png`,
      `${dir}/controls-1366.png`,
      `${dir}/controls-1440.png`,
      `${dir}/supplement-and-tasks.png`,
    ],
  };
}
