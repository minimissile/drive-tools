import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers";
import {
  aiProviderForModel,
  aiModelId,
  qualifyAiModel,
  aiPurposeConfigured,
  aiConfiguredProvider,
  aiModelsByProvider,
  aiProviderModelsSchema,
} from "../shared/ai-providers";
import { resolveAiModels } from "../shared/ai-models";

test("provider-qualified selections retain legacy routes and readiness follows the active channel", () => {
  const model = "Qwen/Qwen3-8B";
  assert.equal(aiProviderForModel(model), "openrouter");
  assert.equal(qualifyAiModel("openrouter", model), model);
  assert.equal(aiModelId(qualifyAiModel("siliconflow", model)), model);
  const settings = {
    aiModels: {
      ...resolveAiModels(null, model),
      analysis: qualifyAiModel("siliconflow", model),
    },
    openrouterConfigured: false,
    siliconflowConfigured: true,
  };
  assert.equal(aiConfiguredProvider(settings), "openrouter");
  assert.equal(aiPurposeConfigured(settings, "analysis"), false);
  assert.equal(
    aiPurposeConfigured({ ...settings, aiProvider: "siliconflow" }, "analysis"),
    true,
  );
  assert.equal(aiPurposeConfigured(settings, "copy"), false);
  assert.equal(
    aiPurposeConfigured(
      { ...settings, siliconflowConfigured: false, openrouterConfigured: true },
      "analysis",
    ),
    false,
  );
  assert.equal(
    resolveAiModels({ copy: "", analysis: "", vision: "" }, model).analysis,
    "",
  );
  assert.equal(resolveAiModels({ copy: model }, model).analysis, model);
});

test("legacy purpose order and provider profiles preserve mixed selections and intentional clearing", () => {
  const or = "openai/copy";
  const sf = "siliconflow:Qwen/analysis";
  assert.equal(aiConfiguredProvider({}), "openrouter");
  assert.equal(aiConfiguredProvider({ model: sf }), "siliconflow");
  assert.equal(
    aiConfiguredProvider({ aiModels: { image: sf, video: or } }),
    "siliconflow",
  );
  const profiles = aiModelsByProvider({
    aiProvider: "openrouter",
    aiProviderModels: {
      openrouter: {
        ...resolveAiModels(null),
        copy: "openai/old",
        analysis: "openai/old-analysis",
      },
      siliconflow: {
        ...resolveAiModels(null),
        copy: "siliconflow:Qwen/copy",
        analysis: "siliconflow:Qwen/old-analysis",
      },
    },
    aiModels: { copy: or, analysis: sf, image: "" },
  });
  assert.equal(profiles.openrouter.copy, or);
  assert.equal(profiles.openrouter.analysis, "openai/old-analysis");
  assert.equal(profiles.siliconflow.analysis, sf);
  assert.equal(profiles.siliconflow.copy, "siliconflow:Qwen/copy");
  const cleared = aiModelsByProvider({
    aiProvider: "siliconflow",
    aiProviderModels: profiles,
    aiModels: resolveAiModels(null),
  });
  assert.deepEqual(cleared.siliconflow, resolveAiModels(null));
  assert.deepEqual(cleared.openrouter, profiles.openrouter);
  assert.equal(aiProviderModelsSchema.safeParse({ other: {} }).success, false);
});

test("snapshot selects one legacy channel without losing inactive models or writing a migration", async () => {
  const f = await fixture();
  try {
    const oldModels = {
      ...resolveAiModels(null),
      copy: "openai/saved-copy",
      analysis: "siliconflow:Qwen/saved-analysis",
    };
    f.app.db.setSetting("aiModels", oldModels);
    const settings = f.app.snapshot().settings;
    assert.equal(settings.aiProvider, "openrouter");
    assert.equal(settings.aiModels.copy, oldModels.copy);
    assert.equal(settings.aiModels.analysis, "");
    assert.equal(
      settings.aiProviderModels?.siliconflow?.analysis,
      oldModels.analysis,
    );
    assert.equal(f.app.db.setting("aiProvider", null), null);
    assert.deepEqual(f.app.db.setting("aiModels", null), oldModels);

    // Saving an unchanged selection remains possible after a catalog entry retires.
    await f.app.invoke("settings.save", {
      aiProvider: settings.aiProvider,
      aiProviderModels: settings.aiProviderModels,
      aiModels: settings.aiModels,
      dailyAiBudgetMicros: 123,
    });
    assert.equal(
      f.app.snapshot().settings.aiProviderModels?.siliconflow?.analysis,
      oldModels.analysis,
    );
    await f.app.invoke("settings.save", { aiProvider: "siliconflow" });
    const switched = f.app.snapshot().settings;
    assert.equal(switched.aiModels.analysis, oldModels.analysis);
    assert.equal(switched.aiModels.copy, "");
    assert.equal(switched.aiProviderModels?.openrouter?.copy, oldModels.copy);
    await f.app.invoke("settings.save", { aiProvider: "openrouter" });
    assert.equal(f.app.snapshot().settings.aiModels.copy, oldModels.copy);
  } finally {
    await f.cleanup();
  }
});

test("provider mismatch and uncached new selections reject the complete settings write", async () => {
  const f = await fixture();
  try {
    const or = "openai/saved";
    const sf = "siliconflow:Qwen/chat";
    f.app.db.setSetting("aiProvider", "openrouter");
    f.app.db.setSetting("aiModels", { ...resolveAiModels(null), copy: or });
    f.app.db.setSetting("dailyAiBudgetMicros", 321);
    f.app.db.setSetting("modelCatalog", [
      { id: sf, structured: true, textOutput: true },
    ]);
    for (const selection of [
      { aiModels: { ...resolveAiModels(null), copy: sf } },
      {
        aiProvider: "siliconflow" as const,
        aiModels: { ...resolveAiModels(null), copy: or },
      },
      {
        aiProviderModels: {
          siliconflow: { ...resolveAiModels(null), copy: or },
        },
      },
    ]) {
      await assert.rejects(
        f.app.invoke("settings.save", {
          ...selection,
          dailyAiBudgetMicros: 999,
        }),
        { code: "AI_PROVIDER_MISMATCH" },
      );
    }
    await assert.rejects(
      f.app.invoke("settings.save", {
        aiModels: { ...resolveAiModels(null), copy: "openai/new-uncached" },
        dailyAiBudgetMicros: 999,
      }),
      { code: "MODEL_CAPABILITY_MISMATCH" },
    );
    await assert.rejects(
      f.app.invoke("settings.save", { aiProviderModels: { other: {} } } as any),
    );
    assert.equal(f.app.db.setting("dailyAiBudgetMicros", null), 321);
    assert.equal(f.app.db.setting("aiProvider", null), "openrouter");
    assert.equal(f.app.snapshot().settings.aiModels.copy, or);
    // Missing from the latest cache does not invalidate the saved choice.
    await f.app.invoke("settings.save", {
      aiModels: { ...resolveAiModels(null), copy: or },
      dailyAiBudgetMicros: 444,
    });
    assert.equal(f.app.snapshot().settings.dailyAiBudgetMicros, 444);
  } finally {
    await f.cleanup();
  }
});

test("new provider selections require the cached purpose capability while all five categories remain selectable", async () => {
  const f = await fixture();
  try {
    const chat = "siliconflow:Qwen/chat";
    const vision = "siliconflow:Qwen/vision";
    const image = "siliconflow:Qwen/Qwen-Image";
    const video = "siliconflow:MiniMaxAI/MiniMax-H3";
    f.app.db.setSetting("modelCatalog", [
      { id: chat, structured: true, textOutput: true, imageInput: false },
      { id: vision, structured: true, textOutput: true, imageInput: true },
    ]);
    f.app.db.setSetting("studio:modelCatalog", [
      { id: image, kind: "image" },
      { id: video, kind: "video" },
    ]);
    for (const [purpose, id] of [
      ["vision", chat],
      ["image", video],
      ["video", image],
      ["copy", image],
    ] as const) {
      await assert.rejects(
        f.app.invoke("settings.save", {
          aiProvider: "siliconflow",
          aiModels: { ...resolveAiModels(null), [purpose]: id },
        }),
        { code: "MODEL_CAPABILITY_MISMATCH" },
      );
    }
    const selected = { copy: chat, analysis: chat, vision, image, video };
    await f.app.invoke("settings.save", {
      aiProvider: "siliconflow",
      aiModels: selected,
    });
    assert.deepEqual(f.app.snapshot().settings.aiModels, selected);
  } finally {
    await f.cleanup();
  }
});

test("profile-only persisted settings survive snapshot and switching without synthetic empty current models", async () => {
  const f = await fixture();
  try {
    const model = "siliconflow:Qwen/saved";
    f.app.db.setSetting("aiProvider", "siliconflow");
    f.app.db.setSetting("aiProviderModels", {
      siliconflow: { ...resolveAiModels(null), copy: model },
    });
    assert.equal(f.app.snapshot().settings.aiModels.copy, model);
    await f.app.invoke("settings.save", { aiProvider: "openrouter" });
    await f.app.invoke("settings.save", { aiProvider: "siliconflow" });
    assert.equal(f.app.snapshot().settings.aiModels.copy, model);
    await f.app.invoke("settings.save", { aiModels: resolveAiModels(null) });
    assert.equal(f.app.snapshot().settings.aiModels.copy, "");
    assert.equal(
      f.app.snapshot().settings.aiProviderModels?.siliconflow?.copy,
      "",
    );
  } finally {
    await f.cleanup();
  }
});

test("independent keys, CNY budgets and model quotes save atomically without changing other sections", async () => {
  const f = await fixture();
  try {
    await f.app.invoke("secret.save", {
      kind: "openrouter",
      value: "legacy-key-for-local-test",
    });
    await f.app.invoke("secret.save", {
      kind: "siliconflow",
      value: "siliconflow-key-for-local-test",
    });
    const preview = await f.app.invoke("secret.preview", {
      kind: "siliconflow",
    });
    assert.deepEqual(preview, { configured: true, masked: "sili********test" });
    assert.equal(JSON.stringify(preview).includes("siliconflow-key"), false);
    const id = "siliconflow:Qwen/Qwen3-8B";
    f.app.db.setSetting("modelCatalog", [
      {
        id,
        name: "Qwen",
        structured: true,
        textOutput: true,
        promptPrice: null,
        completionPrice: null,
      },
    ]);
    f.app.db.setSetting("bitUrl", "http://127.0.0.1:54345");
    f.app.db.setSetting("dailyAiBudgetMicros", 500_000);
    await f.app.invoke("settings.save", {
      aiModels: { ...resolveAiModels(null), copy: id },
      dailySiliconflowBudgetMicros: 2_000_000,
      siliconflowModelPrices: { [id]: { input: 0.8, output: 2 } },
    });
    const settings = f.app.snapshot().settings;
    assert.equal(settings.dailyAiBudgetMicros, 500_000);
    assert.equal(settings.dailySiliconflowBudgetMicros, 2_000_000);
    assert.equal(settings.bitUrl, "http://127.0.0.1:54345");
    assert.equal(settings.openrouterConfigured, true);
    assert.equal(settings.siliconflowConfigured, true);
    const prices = f.app.db.setting<any[]>("modelCatalog", [])[0];
    assert.equal(prices.promptPrice, 0.8 / 1e6);
    assert.equal(prices.completionPrice, 2 / 1e6);
    await assert.rejects(
      f.app.invoke("settings.save", {
        dailySiliconflowBudgetMicros: 9,
        siliconflowModelPrices: { [id]: { input: -1, output: null } },
      }),
    );
    assert.equal(
      f.app.snapshot().settings.dailySiliconflowBudgetMicros,
      2_000_000,
    );
    await f.app.invoke("secret.save", { kind: "siliconflow", value: "" });
    assert.equal(await f.app.secrets.get("siliconflow"), null);
    assert.equal(
      await f.app.secrets.get("openrouter"),
      "legacy-key-for-local-test",
    );
  } finally {
    await f.cleanup();
  }
});

test("SiliconFlow usage stays separate from 5118 CNY and OpenRouter USD, including CSV", async () => {
  let exported = "";
  const f = await fixture(
    {},
    {
      saveFile: async (_name, bytes) => {
        exported = bytes.toString("utf8");
        return "/tmp/local-ledger.csv";
      },
    },
  );
  try {
    for (const [id, endpoint, estimate, actual] of [
      ["or", "openrouter", 1_000, 500],
      ["sf", "siliconflow", 30_000, null],
      ["traffic", "longtail", 90_000, null],
    ] as const) {
      f.app.db.run(
        "INSERT INTO api_calls(id,endpoint,phase,units,estimated_micros,reserved_micros,confirmed_micros,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        id,
        endpoint,
        "provider_settings",
        1,
        estimate,
        actual ?? estimate,
        actual,
        "success",
        new Date().toISOString(),
      );
    }
    const { apiUsage } = f.app.snapshot();
    assert.equal(apiUsage.cny.estimatedMicros, 90_000);
    assert.equal(apiUsage.usd.confirmedMicros, 500);
    assert.equal(apiUsage.siliconflow?.estimatedMicros, 30_000);
    assert.equal(apiUsage.siliconflow?.confirmedUnknownCount, 1);
    assert.equal(apiUsage.siliconflow?.currency, "CNY");
    await f.app.invoke("api.export");
    assert.match(exported, /"siliconflow","provider_settings",[^\n]*"CNY"/);
    assert.match(exported, /"openrouter","provider_settings",[^\n]*"USD"/);
  } finally {
    await f.cleanup();
  }
});
