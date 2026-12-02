import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers";

test("advice and simple autocare report the currency and budget of their own selected purpose", async () => {
  const f = await fixture();
  try {
    f.app.db.setSetting("dailyAiBudgetMicros", 3_000_000);
    f.app.db.setSetting("dailySiliconflowBudgetMicros", 12_000_000);
    f.app.db.setSetting("aiModels", {
      analysis: "siliconflow:Qwen/Qwen3-8B",
      copy: "qwen/or-copy",
    });
    const advice = f.app.intelligentOps.snapshot().aiDefaults;
    assert.equal(advice.serviceProvider, "siliconflow");
    assert.equal(advice.currency, "CNY");
    assert.equal(advice.dailyBudgetMicros, 12_000_000);
    assert.equal(advice.openrouterDailyBudgetMicros, 3_000_000);
    const autocare = f.app.zhihuAutocare.snapshot();
    assert.equal(autocare.globalAiProvider, "openrouter");
    assert.equal(autocare.globalAiBudgetCurrency, "USD");
    assert.equal(autocare.globalAiBudgetMicros, 3_000_000);

    f.app.db.setSetting("aiModels", {
      analysis: "qwen/or-analysis",
      copy: "siliconflow:Qwen/Qwen3-8B",
    });
    const changedAdvice = f.app.intelligentOps.snapshot().aiDefaults;
    assert.equal(changedAdvice.currency, "USD");
    assert.equal(changedAdvice.dailyBudgetMicros, 3_000_000);
    const changedAutocare = f.app.zhihuAutocare.snapshot();
    assert.equal(changedAutocare.globalAiProvider, "siliconflow");
    assert.equal(changedAutocare.globalAiBudgetCurrency, "CNY");
    assert.equal(changedAutocare.globalAiBudgetMicros, 12_000_000);
  } finally {
    await f.cleanup();
  }
});

test("SiliconFlow advice preserves a separate unset OpenRouter agent cap and explicit zero Yuan cap", async () => {
  const f = await fixture();
  try {
    f.app.db.setSetting("dailyAiBudgetMicros", null);
    f.app.db.setSetting("dailySiliconflowBudgetMicros", 0);
    f.app.db.setSetting("aiModels", {
      analysis: "siliconflow:Qwen/Qwen3-8B",
      copy: "siliconflow:Qwen/Qwen3-8B",
    });
    const advice = f.app.intelligentOps.snapshot().aiDefaults;
    assert.equal(advice.dailyBudgetMicros, 0);
    assert.equal(advice.currency, "CNY");
    assert.equal(advice.openrouterDailyBudgetMicros, null);
    const autocare = f.app.zhihuAutocare.snapshot();
    assert.equal(autocare.globalAiBudgetMicros, 0);
    assert.equal(autocare.globalAiBudgetCurrency, "CNY");
    f.app.db.setSetting("dailySiliconflowBudgetMicros", null);
    assert.equal(
      f.app.intelligentOps.snapshot().aiDefaults.dailyBudgetMicros,
      null,
    );
    assert.equal(f.app.zhihuAutocare.snapshot().globalAiBudgetMicros, null);
  } finally {
    await f.cleanup();
  }
});
