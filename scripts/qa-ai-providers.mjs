// Page-local simulation through the shared dev test session. No business writes
// or remote inference; the main window and the running backend stay untouched.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

export async function aiProviderMock(method, args) {
  const state = (window.__aiProviderQa ??= {
    calls: [],
    settings: null,
    failModels: false,
    failSave: false,
    keys: { openrouter: true, siliconflow: true },
  });
  state.calls.push({
    method,
    args: method === "secret.save" ? { kind: args.kind } : args,
  });
  const text = (id, vision = false) => ({
    id,
    name: id.replace(/^siliconflow:/, ""),
    structured: true,
    textOutput: true,
    imageInput: vision,
    promptPrice: id.startsWith("siliconflow:") ? null : 0.000001,
    completionPrice: id.startsWith("siliconflow:") ? null : 0.000002,
    currency: id.startsWith("siliconflow:") ? "CNY" : "USD",
    responseFormat: id.startsWith("siliconflow:")
      ? "json_object"
      : "json_schema",
  });
  const textModels = [
    text("qa/openrouter-text"),
    text("qa/openrouter-vision", true),
    text("siliconflow:Qwen/Qwen3-8B"),
    text("siliconflow:deepseek-ai/DeepSeek-V3.2"),
    text("siliconflow:Qwen/Qwen3-VL-8B-Instruct", true),
  ];
  const media = (id, kind = "image") => ({
    id,
    name: id.replace(/^siliconflow:/, ""),
    kind,
    ratios: ["1:1", "3:4"],
    durations: kind === "video" ? [7, 8] : [],
    resolutions: kind === "video" ? ["720p", "768p"] : [],
    reference: false,
    audio: false,
    pricing: "未报价",
    currency: id.startsWith("siliconflow:") ? "CNY" : "USD",
  });
  const mediaModels = [
    media("qa/openrouter-image"),
    media("qa/openrouter-video", "video"),
    media("siliconflow:Qwen/Qwen-Image"),
    media("siliconflow:MiniMaxAI/MiniMax-H3", "video"),
  ];
  if (method === "snapshot") {
    const snapshot = await window.panxu.invoke(method, args);
    const openrouter = {
      copy: "qa/openrouter-text",
      analysis: "qa/openrouter-text",
      vision: "qa/openrouter-vision",
      image: "qa/openrouter-image",
      video: "qa/openrouter-video",
    };
    state.settings ??= {
      ...snapshot.settings,
      aiProvider: "openrouter",
      aiModels: openrouter,
      aiProviderModels: {
        openrouter,
        siliconflow: {
          copy: "",
          analysis: "",
          vision: "",
          image: "",
          video: "",
        },
      },
      openrouterConfigured: true,
      siliconflowConfigured: true,
      dailyAiBudgetMicros: 1_000_000,
      dailySiliconflowBudgetMicros: null,
      siliconflowModelPrices: {},
      exportCodes: false,
      bitUrl: "http://127.0.0.1:54344",
    };
    return {
      ...snapshot,
      dataPath: snapshot.dataPath + "/ai-provider-qa",
      settings: {
        ...state.settings,
        openrouterConfigured: state.keys.openrouter,
        siliconflowConfigured: state.keys.siliconflow,
      },
      apiCalls: [],
      apiUsage: {
        ...snapshot.apiUsage,
        siliconflow: {
          ...snapshot.apiUsage.cny,
          currency: "CNY",
          requestCount: 0,
          estimatedMicros: 0,
          confirmedMicros: 0,
          pendingMicros: 0,
        },
      },
    };
  }
  if (method === "secret.preview")
    return {
      configured: !!state.keys[args.kind],
      masked: state.keys[args.kind] ? "qa-k********test" : "",
    };
  if (method === "secret.save") {
    state.keys[args.kind] = !!args.value;
    return true;
  }
  if (method === "ai.connection")
    return {
      serviceProvider: args.provider,
      currency: args.provider === "siliconflow" ? "CNY" : "USD",
      checkedAt: new Date().toISOString(),
      usageMicros: null,
      usageDailyMicros: null,
      limitMicros: null,
      remainingMicros: null,
      limitReset: null,
      freeTier: null,
      managementKey: false,
      note:
        args.provider === "siliconflow"
          ? "当前接口不提供余额和累计实扣金额，请在硅基流动控制台核对。"
          : undefined,
    };
  if (method === "ai.modelCatalog")
    return { text: textModels, media: mediaModels };
  if (method === "ai.models" || method === "studio.models") {
    if (state.failModels && args.provider === "siliconflow")
      throw Error("模拟硅基流动目录读取失败");
    return method === "ai.models" ? textModels : mediaModels;
  }
  if (method === "settings.save") {
    if (state.failSave) throw Error("模拟AI配置保存失败，请重试");
    Object.assign(state.settings, args);
    return true;
  }
  if (method === "environments.list") return [];
  if (method === "pipix.discoveryConfig")
    return { configured: false, capacity: null };
  // Only existing local reads can reach the shared backend from this test page.
  if (
    [
      "resourceLinks.configuration",
      "resourceMcp.settings",
      "updater.state",
      "dev.session",
      "dev.sessions",
      "dev.updates",
      "pipix.requestPolicy",
      "zhidao.activeRuns",
      "baiduDiscovery.list",
      "tieba.discovery.tasks",
    ].includes(method)
  )
    return window.panxu.invoke(method, args);
  if (
    /^(resourceLinks|resourceMcp)\./.test(method) &&
    !/save|start|stop|rotate|configure/.test(method)
  )
    return window.panxu.invoke(method, args);
  throw Error(`AI设置测试不允许调用 ${method}`);
}

async function runChecks(context) {
  const { page, checkpoint, windowId } = context;
  assert.notEqual(
    windowId,
    "main",
    "The main window must never be used for QA",
  );
  console.log(JSON.stringify({ aiProviderQaWindowId: windowId }));
  const errors = [],
    warnings = [];
  context.qaConsole = { errors, warnings };
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      warnings.push(message.text());
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch(),
      body = await response.text();
    const next = body.replace(
      /return window\.panxu\.invoke[^;]+;/,
      "return aiProviderMock(method,args);",
    );
    assert.notEqual(
      next,
      body,
      "Renderer IPC must be replaced before interacting",
    );
    await route.fulfill({
      response,
      body: aiProviderMock.toString() + "\n" + next,
      contentType: "application/javascript",
    });
  });
  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await page
    .getByRole("heading", { name: "连接与设置", exact: true })
    .waitFor();
  await page.getByRole("region", { name: "AI配置", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.panxu.windowId), windowId);
  assert.match(page.url(), /^http:\/\/(?:localhost|127\.0\.0\.1):\d+/);
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  assert.equal(
    await page
      .locator(".settings-page select, .settings-page datalist")
      .count(),
    0,
  );

  await page.getByRole("tab", { name: "AI与预算", exact: true }).focus();
  await page
    .getByRole("tab", { name: "AI与预算", exact: true })
    .press("ArrowDown");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent.trim() === "5118接口",
  );
  await page.getByRole("tab", { name: "5118接口", exact: true }).press("End");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent.trim() === "备份与更新",
  );
  await page
    .getByRole("tab", { name: "备份与更新", exact: true })
    .press("Home");
  await page.getByRole("region", { name: "AI配置", exact: true }).waitFor();

  const dir = "/private/tmp/panxu-ai-providers-" + windowId;
  await mkdir(dir, { recursive: true });
  const screenshots = [];
  const capture = async (name) => {
    await checkpoint();
    const path = dir + "/" + name + "-1366.png";
    await page.screenshot({ path });
    screenshots.push(path);
  };
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  const activateTab = async (name, section) => {
    await tab(name).click();
    await page.waitForFunction(
      (label) =>
        [...document.querySelectorAll('[role="tab"]')].some(
          (item) =>
            item.textContent.trim() === label &&
            item.getAttribute("aria-selected") === "true",
        ),
      name,
    );
    await page.getByRole("tabpanel").waitFor({ state: "visible" });
    assert.equal(
      await page.getByRole("tabpanel").count(),
      1,
      "Only one settings tab panel is visible",
    );
  };
  const select = async (name, label) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: label, exact: true }).click();
  };
  const channel = page.getByRole("combobox", { name: "AI渠道", exact: true });
  const purposes = {
    copy: "文案创作",
    analysis: "资源分析",
    vision: "截图理解",
    image: "图片生成",
    video: "动态视频",
  };
  const models = Object.fromEntries(
    Object.entries(purposes).map(([purpose, label]) => [
      purpose,
      page.getByRole("combobox", { name: label + "默认模型", exact: true }),
    ]),
  );
  const values = async () =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(models).map(async ([purpose, control]) => [
          purpose,
          await control.inputValue(),
        ]),
      ),
    );
  const chooseModel = async (purpose, query) => {
    await models[purpose].fill(query);
    await page
      .getByRole("option", {
        name: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      })
      .click();
  };
  const calls = async (method) =>
    page.evaluate(
      (name) =>
        window.__aiProviderQa.calls.filter((call) => call.method === name),
      method,
    );
  const saveAi = () =>
    page.getByRole("button", { name: "保存AI配置", exact: true }).click();
  const waitRead = async (provider) => {
    await page.waitForFunction(
      (service) =>
        ["ai.models", "studio.models"].every((method) =>
          window.__aiProviderQa.calls.some(
            (call) => call.method === method && call.args.provider === service,
          ),
        ),
      provider,
    );
    await page.waitForFunction(() =>
      [...document.querySelectorAll("button")].some(
        (button) =>
          button.textContent.trim() === "读取模型" && !button.disabled,
      ),
    );
  };

  assert.equal(
    await channel.count(),
    1,
    "One channel Select controls all five purposes",
  );
  assert.equal(
    await page.getByRole("combobox", { name: /服务商$/ }).count(),
    0,
  );
  assert.equal(
    await page.locator(".ai-model-settings .search-select input").count(),
    5,
  );
  assert.match(await channel.innerText(), /OpenRouter/);
  assert.equal(
    await page.locator('section[aria-label="硅基流动连接"]').isVisible(),
    false,
  );
  await page.getByLabel("OpenRouter每日预算", { exact: true }).fill("1.5");
  const initialOr = await values();
  assert.equal(initialOr.video, "qa/openrouter-video");
  await capture("openrouter-overview");

  // A settings tab is a real content switch. Shared page edits survive child unmounts.
  await activateTab("比特连接", "browser");
  assert.equal(
    await page
      .getByRole("region", { name: "AI配置", exact: true })
      .isVisible(),
    false,
  );
  await page
    .getByLabel("比特接口地址", { exact: true })
    .fill("http://127.0.0.1:54345");
  await activateTab("知识库", "notes");
  await page
    .getByRole("checkbox", { name: /在知识笔记中明文导出本人分享提取码/ })
    .check();
  await capture("knowledge-tab");
  await activateTab("AI与预算", "ai");
  assert.equal(
    await page.getByLabel("OpenRouter每日预算", { exact: true }).inputValue(),
    "1.5",
  );

  await select("AI渠道", "硅基流动");
  assert.match(await channel.innerText(), /硅基流动/);
  await page.locator('section[aria-label="硅基流动连接"]').waitFor({ state: "visible" });
  await page.locator('section[aria-label="OpenRouter连接"]').waitFor({ state: "hidden", timeout: 5000 });
  assert.equal(
    await page.locator('section[aria-label="OpenRouter连接"]').isVisible(),
    false,
  );
  const connection = page.locator('section[aria-label="硅基流动连接"]');
  await connection
    .getByRole("button", { name: "验证连接", exact: true })
    .click();
  await connection.getByText("连接已验证", { exact: true }).waitFor();
  await connection.getByText("连接详情", { exact: true }).click();
  assert.match(await connection.innerText(), /不提供余额|实扣金额/);
  assert.doesNotMatch(await connection.innerText(), /Key今日用量/);
  await connection
    .getByRole("button", { name: "更换Key", exact: true })
    .click();
  await connection
    .getByLabel("siliconflow密钥", { exact: true })
    .fill("synthetic-ui-only-new-key");
  await connection
    .getByRole("button", { name: "保存Key", exact: true })
    .click();
  await page.waitForFunction(() =>
    window.__aiProviderQa.calls.some(
      (call) =>
        call.method === "secret.save" && call.args.kind === "siliconflow",
    ),
  );
  assert.equal(
    await page.evaluate(() =>
      JSON.stringify(localStorage).includes("synthetic-ui-only-new-key"),
    ),
    false,
  );
  await page.getByRole("button", { name: "读取模型", exact: true }).click();
  await waitRead("siliconflow");
  assert(
    (await calls("ai.models")).every(
      (call) => call.args.provider === "siliconflow",
    ),
  );
  assert(
    (await calls("studio.models")).every(
      (call) => call.args.provider === "siliconflow",
    ),
  );

  const sfQueries = {
    copy: "Qwen/Qwen3-8B",
    analysis: "deepseek-ai/DeepSeek-V3.2",
    vision: "Qwen/Qwen3-VL-8B-Instruct",
    image: "Qwen/Qwen-Image",
    video: "MiniMaxAI/MiniMax-H3",
  };
  for (const [purpose, query] of Object.entries(sfQueries))
    await chooseModel(purpose, query);
  const selectedSf = await values();
  for (const purpose of Object.keys(purposes))
    assert.equal(selectedSf[purpose], sfQueries[purpose]);
  // Typing an arbitrary ID filters the catalog but cannot commit a new model.
  await models.copy.fill("not-a-catalog-model");
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="文案创作默认模型"]')?.value ===
    "not-a-catalog-model",
  );
  assert.equal(await page.getByRole("option").count(), 0);
  await models.copy.press("Enter");
  await models.copy.press("Escape");
  await models.copy.blur();
  assert.equal(await models.copy.inputValue(), sfQueries.copy);
  const advanced = page.locator(".ai-model-advanced");
  assert.equal(
    await advanced.getAttribute("open"),
    null,
    "Advanced pricing is collapsed initially",
  );
  await advanced.locator("summary").click();
  await page.getByLabel("Qwen/Qwen3-8B输入单价", { exact: true }).fill("0.8");
  await page.getByLabel("Qwen/Qwen3-8B输出单价", { exact: true }).fill("2");
  await advanced.locator("summary").click();
  await page.getByLabel("硅基流动每日预算", { exact: true }).fill("2");
  await capture("siliconflow-models");

  await select("AI渠道", "OpenRouter");
  assert.deepEqual(
    await values(),
    initialOr,
    "All five OR defaults return on channel switch",
  );
  assert.equal(
    await page.getByLabel("OpenRouter每日预算", { exact: true }).inputValue(),
    "1.5",
  );
  await page.getByLabel("OpenRouter每日预算", { exact: true }).fill("-5");
  await select("AI渠道", "硅基流动");
  assert.deepEqual(
    await values(),
    selectedSf,
    "All five SF defaults return on channel switch",
  );
  await page.getByRole("button", { name: "使用推荐", exact: true }).click();
  const recommendedSf = await values();
  assert(
    Object.values(recommendedSf).every(
      (value) => !value.includes("openrouter"),
    ),
    "Recommendation is limited to the active provider catalog",
  );
  for (const value of Object.values(recommendedSf))
    assert(Object.values(sfQueries).includes(value));

  await activateTab("知识库", "notes");
  assert.equal(
    await page
      .getByRole("checkbox", { name: /在知识笔记中明文导出本人分享提取码/ })
      .isChecked(),
    true,
  );
  await activateTab("AI与预算", "ai");
  assert.match(await channel.innerText(), /硅基流动/);
  assert.deepEqual(await values(), recommendedSf);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("region", { name: "AI配置", exact: true }).waitFor();
  assert.match(await channel.innerText(), /硅基流动/);
  assert.deepEqual(await values(), recommendedSf);
  assert.equal(
    await page.getByLabel("硅基流动每日预算", { exact: true }).inputValue(),
    "2",
  );
  await advanced.locator("summary").click();
  assert.equal(
    await page
      .getByLabel("Qwen/Qwen3-8B输入单价", { exact: true })
      .inputValue(),
    "0.8",
  );
  await advanced.locator("summary").click();

  // Client validation never sends a mocked save, and a failed save leaves the draft recoverable.
  const beforeInvalid = (await calls("settings.save")).length;
  await page.getByLabel("硅基流动每日预算", { exact: true }).fill("-1");
  await saveAi();
  await page.locator("#settings-budget-error").waitFor();
  assert.equal((await calls("settings.save")).length, beforeInvalid);
  assert.equal(
    await page
      .getByLabel("硅基流动每日预算", { exact: true })
      .evaluate((node) => node === document.activeElement),
    true,
  );
  await page.getByLabel("硅基流动每日预算", { exact: true }).fill("2");
  await page.evaluate(() => {
    window.__aiProviderQa.failSave = true;
  });
  await saveAi();
  await page
    .getByRole("alert")
    .filter({ hasText: "模拟AI配置保存失败，请重试" })
    .waitFor();
  assert.deepEqual(await values(), recommendedSf);
  await capture("save-error");
  await page.evaluate(() => {
    window.__aiProviderQa.failSave = false;
  });
  await saveAi();
  await page.waitForFunction(
    () => window.__aiProviderQa.settings.aiProvider === "siliconflow",
  );
  const saved = (await calls("settings.save")).at(-1).args;
  assert.equal(saved.aiProvider, "siliconflow");
  assert(
    Object.values(saved.aiModels).every((id) => id.startsWith("siliconflow:")),
  );
  assert.deepEqual(saved.aiProviderModels.openrouter, {
    copy: "qa/openrouter-text",
    analysis: "qa/openrouter-text",
    vision: "qa/openrouter-vision",
    image: "qa/openrouter-image",
    video: "qa/openrouter-video",
  });
  assert.deepEqual(saved.aiProviderModels.siliconflow, saved.aiModels);
  assert.equal(
    "dailyAiBudgetMicros" in saved,
    false,
    "A hidden invalid OR budget must not block or be submitted with SF settings",
  );
  assert.equal(saved.dailySiliconflowBudgetMicros, 2_000_000);
  assert.deepEqual(saved.siliconflowModelPrices["siliconflow:Qwen/Qwen3-8B"], {
    input: 0.8,
    output: 2,
  });
  assert.equal("bitUrl" in saved, false);
  assert.equal("exportCodes" in saved, false);

  await select("AI渠道", "OpenRouter");
  assert.equal(
    await page.getByLabel("OpenRouter每日预算", { exact: true }).inputValue(),
    "-5",
    "Inactive budget draft survives another provider save",
  );
  await page.getByLabel("OpenRouter每日预算", { exact: true }).fill("1.5");
  await select("AI渠道", "硅基流动");

  await page.evaluate(() => {
    window.__aiProviderQa.failModels = true;
  });
  await page.getByRole("button", { name: "读取模型", exact: true }).click();
  await page.getByText("模型目录读取失败", { exact: true }).waitFor();
  assert.deepEqual(await values(), recommendedSf);
  await page.evaluate(() => {
    window.__aiProviderQa.failModels = false;
  });
  await page
    .getByRole("tabpanel")
    .getByRole("button", { name: "重试读取", exact: true })
    .click();
  await page
    .getByText("模型目录读取失败", { exact: true })
    .waitFor({ state: "hidden" });
  assert.deepEqual(await values(), recommendedSf);
  await activateTab("比特连接", "browser");
  assert.equal(
    await page.getByLabel("比特接口地址", { exact: true }).inputValue(),
    "http://127.0.0.1:54345",
  );
  await activateTab("知识库", "notes");
  assert.equal(
    await page
      .getByRole("checkbox", { name: /在知识笔记中明文导出本人分享提取码/ })
      .isChecked(),
    true,
  );
  await activateTab("AI与预算", "ai");
  const overflow = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    sections: [...document.querySelectorAll(".settings-content > .tab-panel")]
      .filter((node) => node.getClientRects().length > 0)
      .map((node) =>
        document
          .getElementById(node.getAttribute("aria-labelledby"))
          ?.textContent.trim(),
      ),
  }));
  assert.equal(
    overflow.scrollWidth <= overflow.width,
    true,
    JSON.stringify(overflow),
  );
  assert.deepEqual(overflow.sections, ["AI与预算"]);
  await page
    .getByRole("region", { name: "AI配置", exact: true })
    .scrollIntoViewIfNeeded();
  await capture("final-ai-tab");
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  assert.deepEqual(errors, []);
  const knownPreloadWarnings = warnings.filter((warning) =>
    /MaxListenersExceededWarning: Possible EventEmitter memory leak detected\. 11 panxu:changed listeners added/.test(
      warning,
    ),
  );
  assert.deepEqual(
    warnings.filter((warning) => !knownPreloadWarnings.includes(warning)),
    [],
  );
  return {
    evidence: dir,
    windowId,
    viewport: "1366x768",
    browser: "Browser plugin not available; repository Playwright test:session",
    screenshots,
    knownPreloadWarnings,
    finishedAt: new Date().toISOString(),
    checks:
      "true tabs、单渠道选择、五用途切换与刷新恢复、SearchSelect禁止自由模型、当前渠道目录与推荐、高级报价折叠、预算阻断、保存/读取失败重试、无横溢；仅页面IPC模拟",
  };
}

export async function run(context) {
  try {
    return await runChecks(context);
  } catch (error) {
    const dir = `/private/tmp/panxu-ai-providers-${context.windowId}`;
    await mkdir(dir, { recursive: true });
    await context.page
      .screenshot({ path: `${dir}/failure.png` })
      .catch(() => {});
    console.error(
      JSON.stringify(
        await context.page
          .evaluate(() => ({
            calls: window.__aiProviderQa?.calls.map(({ method, args }) => ({
              method,
              provider: args?.provider,
            })),
            feedback: [
              ...document.querySelectorAll(
                '[role="alert"], .toast, .query-error',
              ),
            ].map((node) => node.textContent),
            connections: [...document.querySelectorAll('.ai-provider-connection')].map((node) => ({ label: node.getAttribute('aria-label'), visible: node.getClientRects().length > 0, text: node.textContent.slice(0, 300) })),
            selectedTabs: [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map((node) => node.textContent),
          }))
          .catch(() => ({})),
      ),
    );
    console.error(JSON.stringify({ qaConsole: context.qaConsole, failedAt: new Date().toISOString() }));
    console.error(`UI failure evidence: ${dir}/failure.png`);
    throw error;
  }
}
