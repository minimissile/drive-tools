import test from "node:test";
import assert from "node:assert/strict";
import {
  modelPricesDraft,
  storedModelPrices,
} from "../src/ai/model-price-draft";
import { modelPriceSummary } from "../src/ai/model-recommendations";
import type { AiModel } from "../shared/ai-models";

test("provider pricing drafts retain explicit zero and leave unknown prices unquoted", () => {
  const source = {
    "siliconflow:Qwen/example": { input: 0, output: 2 },
    "siliconflow:deepseek/example": { input: null, output: null },
  };
  const draft = modelPricesDraft(source);
  assert.deepEqual(draft["siliconflow:Qwen/example"], {
    input: "0",
    output: "2",
  });
  assert.deepEqual(draft["siliconflow:deepseek/example"], {
    input: "",
    output: "",
  });
  assert.deepEqual(storedModelPrices(draft), {
    "siliconflow:Qwen/example": { input: 0, output: 2 },
  });
  assert.deepEqual(
    storedModelPrices({
      "siliconflow:Qwen/example": { input: "1.25", output: "" },
    }),
    {
      "siliconflow:Qwen/example": { input: 1.25, output: null },
    },
  );
});

test("model quote summaries keep SiliconFlow CNY separate from OpenRouter USD", () => {
  const model: AiModel = {
    id: "siliconflow:Qwen/example",
    name: "Example",
    structured: true,
    promptPrice: 1.5e-6,
    completionPrice: 2e-6,
  };
  const siliconflow = modelPriceSummary(model);
  assert.match(siliconflow.rate, /¥1\.5/);
  assert.doesNotMatch(siliconflow.rate + siliconflow.example, /\$/);
  const openrouter = modelPriceSummary({ ...model, id: "Qwen/example" });
  assert.match(openrouter.rate, /\$1\.5/);
  assert.doesNotMatch(openrouter.rate + openrouter.example, /¥/);
  const unknown = modelPriceSummary({ ...model, promptPrice: null });
  assert.match(unknown.rate, /输入 未报价/);
  assert.match(unknown.example, /报价不完整/);
});
