import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { Database } from "../core/database";
import { Repository } from "../core/repository";
import { SecretStore } from "../core/secrets";
import { AiService } from "../core/ai";
import { aiProviderJsonRequest } from "../core/ai-network";
import { ServiceHttpError } from "../core/errors";
import type { fetchJson } from "../core/http";
import { siliconflowUsageEstimate } from "../core/ai-provider-catalog";
import { StudioService } from "../core/studio";
import { budgetDayStart } from "../core/traffic";
import { fixture as workspaceFixture } from "./helpers";

const model = "siliconflow:Qwen/Qwen2.5-72B-Instruct";
const vision = "siliconflow:Qwen/Qwen2.5-VL-72B-Instruct";
const schema = z.object({ ok: z.literal(true) });
const response = () => ({
  usage: { prompt_tokens: 10, completion_tokens: 5, cost: 100 },
  choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
});

async function fixture(requestOverride?: typeof fetchJson) {
  const db = new Database(":memory:");
  let duringDecrypt: (() => void) | undefined;
  const secrets = new SecretStore(db, {
    available: () => true,
    encrypt: async (value) => value,
    decrypt: async (value) => {
      duringDecrypt?.();
      return value;
    },
  });
  await secrets.set("openrouter", "fixture-or-only");
  await secrets.set("siliconflow", "fixture-sf-only");
  db.setSetting("model", model);
  db.setSetting("modelCatalog", [
    {
      id: "fixture/legacy",
      name: "Legacy",
      structured: true,
      promptPrice: 1e-6,
      completionPrice: 1e-6,
    },
    {
      id: model,
      name: "SF Text",
      structured: true,
      textOutput: true,
      responseFormat: "json_object",
      serviceProvider: "siliconflow",
      promptPrice: null,
      completionPrice: null,
    },
    {
      id: vision,
      name: "SF Vision",
      structured: true,
      textOutput: true,
      imageInput: true,
      responseFormat: "prompt_json",
      serviceProvider: "siliconflow",
      promptPrice: null,
      completionPrice: null,
    },
  ]);
  db.setSetting("siliconflowModelPrices", {
    [model]: { input: 1, output: 2 },
    [vision]: { input: 1, output: 2 },
  });
  const requests: {
    url: string;
    init?: RequestInit;
    payload: Record<string, any>;
  }[] = [];
  const request: typeof fetchJson = async (...args) => {
    requests.push({
      url: args[0],
      init: args[1],
      payload: args[1]?.body ? JSON.parse(String(args[1].body)) : {},
    });
    return requestOverride ? requestOverride(...args) : response();
  };
  const ai = new AiService(new Repository(db), secrets, () => {}, request);
  return {
    db,
    ai,
    secrets,
    requests,
    duringDecrypt: (handler: () => void) => {
      duringDecrypt = handler;
    },
    run: (options = {}) =>
      ai.resourceExport(
        "provider_fixture",
        schema,
        "返回有效结果",
        {},
        [],
        options,
      ),
  };
}

test("SF connection checks its own authenticated model list without inference, balance claims or ledger writes", async () => {
  const f = await fixture(async (url, init) => {
    assert.equal(url, "https://api.siliconflow.cn/v1/models");
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer fixture-sf-only",
    );
    assert.notEqual(init?.method, "POST");
    return { data: [] };
  });
  try {
    const result = await f.ai.connection("siliconflow");
    assert.equal(result.usageMicros, null);
    assert.equal(result.usageDailyMicros, null);
    assert.equal(result.remainingMicros, null);
    assert.equal(result.managementKey, false);
    assert.equal(result.serviceProvider, "siliconflow");
    assert.equal(result.currency, "CNY");
    assert.match(result.note!, /不查询账户余额/);
    assert.equal(
      f.db.get<{ n: number }>("SELECT count(*) n FROM api_calls")?.n,
      0,
    );
    f.secrets.remove("siliconflow");
    await assert.rejects(() => f.ai.connection("siliconflow"), {
      code: "API_KEY_REQUIRED",
    });
    assert.equal(f.requests.length, 1);
  } finally {
    f.db.close();
  }
});

test("SF filtered catalog namespaces exact returned IDs, keeps OR entries and unknown quotes, and excludes non-chat metadata", async () => {
  const f = await fixture(async (url) => {
    assert.equal(url, "https://api.siliconflow.cn/v1/models?sub_type=chat");
    return {
      data: [
        { id: "Qwen/Qwen2.5-72B-Instruct" },
        { id: "Qwen/Qwen2.5-72B-Instruct" },
        { id: "Qwen/Qwen2.5-VL-72B-Instruct" },
        { id: "unknown/chat-model" },
        { id: "embedding/model", sub_type: "embedding" },
        { id: "image/model", type: "image" },
      ],
    };
  });
  try {
    const result = await f.ai.models("siliconflow");
    assert.equal(result.length, 4);
    assert(result.some((item) => item.id === "fixture/legacy"));
    const text = result.find((item) => item.id === model)!;
    assert.equal(text.currency, "CNY");
    assert.equal(text.promptPrice, 0.000001);
    assert.equal(text.completionPrice, 0.000002);
    assert.equal(text.responseFormat, "json_object");
    const vl = result.find((item) => item.id === vision)!;
    assert.equal(vl.imageInput, true);
    assert.equal(vl.responseFormat, "prompt_json");
    const unknown = result.find(
      (item) => item.id === "siliconflow:unknown/chat-model",
    )!;
    assert.equal(unknown.promptPrice, null);
    assert.equal(unknown.imageInput, false);
    assert.deepEqual(
      f.db.setting("modelCatalog", []),
      JSON.parse(JSON.stringify(result)),
    );
    assert.equal(f.db.setting("model", ""), model);
  } finally {
    f.db.close();
  }
});

test("OR catalog refresh preserves SF selections and models without changing legacy raw IDs", async () => {
  const f = await fixture(async (url) => {
    assert.equal(url, "https://openrouter.ai/api/v1/models");
    return {
      data: [
        {
          id: "new/or-model",
          pricing: {},
          supported_parameters: ["response_format"],
        },
      ],
    };
  });
  try {
    const result = await f.ai.models();
    assert(result.some((item) => item.id === model));
    assert(
      result.some(
        (item) =>
          item.id === "new/or-model" && item.serviceProvider === "openrouter",
      ),
    );
    assert(!result.some((item) => item.id === "fixture/legacy"));
    assert.equal(f.db.setting("model", ""), model);
  } finally {
    f.db.close();
  }
});

test("SF chat uses only its own key and raw model ID, JSON-object instructions, native-currency estimates and no OR-only parameters", async () => {
  const f = await fixture();
  try {
    f.db.setSetting("dailyAiBudgetMicros", 0);
    f.db.setSetting("dailySiliconflowBudgetMicros", 1_000_000);
    assert.deepEqual(await f.run(), { ok: true });
    const request = f.requests[0];
    assert.equal(request.url, "https://api.siliconflow.cn/v1/chat/completions");
    assert.equal(
      new Headers(request.init?.headers).get("Authorization"),
      "Bearer fixture-sf-only",
    );
    assert.equal(
      new Headers(request.init?.headers).get("X-OpenRouter-Metadata"),
      null,
    );
    assert.equal(new Headers(request.init?.headers).get("X-Title"), null);
    assert.equal(request.payload.model, "Qwen/Qwen2.5-72B-Instruct");
    assert.deepEqual(request.payload.response_format, { type: "json_object" });
    assert.match(request.payload.messages[0].content, /输出JSON结构/);
    for (const key of ["provider", "plugins", "reasoning"])
      assert.equal(request.payload[key], undefined);
    assert.equal(
      request.payload.enable_thinking,
      undefined,
      "older Qwen2.5 does not receive an unsupported thinking switch",
    );
    const call = f.db.get<{
      endpoint: string;
      status: string;
      confirmed_micros: number | null;
      estimated_micros: number;
      reserved_micros: number;
      message: string;
    }>("SELECT * FROM api_calls")!;
    assert.equal(call.endpoint, "siliconflow");
    assert.equal(call.status, "success");
    assert.equal(
      call.confirmed_micros,
      null,
      "usage.cost is never assumed to be an SF bill",
    );
    assert.equal(call.estimated_micros, 20);
    assert.equal(call.reserved_micros, 20);
    assert.match(call.message, /人民币.*估算.*非服务商实扣/);
  } finally {
    f.db.close();
  }
});

test("SF vision omits unsupported response_format while retaining image input and strict local schema validation", async () => {
  const f = await fixture();
  try {
    await f.ai.resourceExport(
      "vision_fixture",
      schema,
      "读取图片",
      {},
      ["data:image/png;base64,AAAA"],
      { model: vision },
    );
    const payload = f.requests[0].payload;
    assert.equal(payload.model, "Qwen/Qwen2.5-VL-72B-Instruct");
    assert.equal(payload.response_format, undefined);
    assert.match(payload.messages[0].content, /输出JSON结构/);
    assert.equal(payload.messages[1].content[1].type, "image_url");
  } finally {
    f.db.close();
  }
  const invalid = await fixture(async () => ({
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    choices: [{ finish_reason: "stop", message: { content: '{"ok":false}' } }],
  }));
  try {
    await assert.rejects(() => invalid.run(), { code: "INVALID_AI_RESPONSE" });
    assert.equal(invalid.requests.length, 1);
    assert.equal(
      invalid.db.get<{ confirmed_micros: number | null }>(
        "SELECT confirmed_micros FROM api_calls",
      )!.confirmed_micros,
      null,
    );
  } finally {
    invalid.db.close();
  }
});

test("SF budgets are isolated and require explicit prices when capped, without reserving or requesting rejected calls", async () => {
  const f = await fixture();
  try {
    f.db.setSetting("dailySiliconflowBudgetMicros", 0);
    await assert.rejects(() => f.run(), { code: "AI_BUDGET_EXCEEDED" });
    f.db.setSetting("dailySiliconflowBudgetMicros", 100_000);
    f.db.setSetting("siliconflowModelPrices", {});
    await assert.rejects(() => f.run(), { code: "MODEL_PRICE_REQUIRED" });
    assert.equal(f.requests.length, 0);
    assert.equal(
      f.db.get<{ n: number }>("SELECT count(*) n FROM api_calls")?.n,
      0,
    );
    f.db.setSetting("dailySiliconflowBudgetMicros", null);
    await f.run();
    assert.equal(
      f.db.get<{ estimated_micros: number | null }>(
        "SELECT estimated_micros FROM api_calls",
      )?.estimated_micros,
      null,
    );
  } finally {
    f.db.close();
  }
});

test("SF refusals and interrupted requests retain billing uncertainty and never retry or fall back to OR", async (t) => {
  for (const rejected of [true, false])
    await t.test(rejected ? "provider refusal" : "interruption", async () => {
      const f = await fixture(async () => {
        throw rejected
          ? new ServiceHttpError(401, "unauthorized")
          : new Error("network interruption");
      });
      try {
        await assert.rejects(() => f.run());
        assert.equal(f.requests.length, 1);
        assert.equal(
          f.requests[0].url,
          "https://api.siliconflow.cn/v1/chat/completions",
        );
        const call = f.db.get<{
          status: string;
          confirmed_micros: number | null;
          message: string;
        }>("SELECT status,confirmed_micros,message FROM api_calls")!;
        assert.equal(call.status, rejected ? "failed" : "uncertain");
        assert.equal(call.confirmed_micros, null);
        assert.match(call.message, /人民币/);
      } finally {
        f.db.close();
      }
    });
});

test("SF unsupported web search, OR routing options and autonomous tools reject locally without paid fallback", async () => {
  const f = await fixture();
  try {
    await assert.rejects(() => f.run({ webSearch: true }), {
      code: "AI_PROVIDER_CAPABILITY_UNSUPPORTED",
    });
    await assert.rejects(() => f.run({ provider: "some-or-route" }), {
      code: "AI_PROVIDER_CAPABILITY_UNSUPPORTED",
    });
    assert.throws(() => f.ai.assertAgentConfigured(model), {
      code: "AI_AGENT_PROVIDER_UNSUPPORTED",
    });
    await assert.rejects(() => f.ai.probe({ mode: "json-schema" }), {
      code: "AI_PROVIDER_CAPABILITY_UNSUPPORTED",
    });
    assert.equal(f.requests.length, 0);
    assert.equal(
      f.db.get<{ n: number }>("SELECT count(*) n FROM api_calls")?.n,
      0,
    );
  } finally {
    f.db.close();
  }
});

test("default changes during key lookup cannot reroute a submitted call or reinterpret a legacy OR model", async () => {
  const f = await fixture();
  try {
    f.duringDecrypt(() => f.db.setSetting("model", "fixture/legacy"));
    await f.run();
    assert.equal(f.requests[0].payload.model, "Qwen/Qwen2.5-72B-Instruct");
    assert.equal(
      f.requests[0].url,
      "https://api.siliconflow.cn/v1/chat/completions",
    );
    await f.run();
    assert.equal(f.requests[1].payload.model, "fixture/legacy");
    assert.equal(
      f.requests[1].url,
      "https://openrouter.ai/api/v1/chat/completions",
    );
    assert.equal(
      new Headers(f.requests[1].init?.headers).get("Authorization"),
      "Bearer fixture-or-only",
    );
  } finally {
    f.db.close();
  }
});

test("token cost estimates reject malformed usage and unsafe arithmetic instead of inventing confirmed amounts", () => {
  const prices = { promptPrice: 1e-6, completionPrice: 2e-6 };
  assert.equal(
    siliconflowUsageEstimate(
      { prompt_tokens: 10, completion_tokens: 5 },
      prices,
    ),
    20,
  );
  for (const usage of [
    null,
    {},
    { prompt_tokens: -1, completion_tokens: 1 },
    { prompt_tokens: "10", completion_tokens: 1 },
    { prompt_tokens: 1, completion_tokens: Infinity },
  ])
    assert.equal(siliconflowUsageEstimate(usage, prices), null);
  assert.equal(
    siliconflowUsageEstimate(
      { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 },
      { promptPrice: 1000, completionPrice: 1000 },
    ),
    null,
  );
});

test("hybrid Qwen3 disables thinking for JSON output; fixed-thinking and legacy unsupported JSON families use prompt mode", async () => {
  const f = await fixture(async () => ({
    data: [
      { id: "Qwen/Qwen3-32B" },
      { id: "Qwen/Qwen3-235B-A22B-Thinking-2507" },
      { id: "deepseek-ai/DeepSeek-R1" },
      { id: "deepseek-ai/DeepSeek-V3.2" },
    ],
  }));
  try {
    const catalog = await f.ai.models("siliconflow");
    const qwen3 = catalog.find(
      (item) => item.id === "siliconflow:Qwen/Qwen3-32B",
    )!;
    assert.equal(qwen3.responseFormat, "json_object");
    for (const item of catalog.filter((item) =>
      /Thinking|DeepSeek/.test(item.id),
    ))
      assert.equal(item.responseFormat, "prompt_json");
    const ai = new AiService(
      new Repository(f.db),
      f.secrets,
      () => {},
      async (_url, init) => {
        const payload = JSON.parse(String(init?.body));
        if (payload.model === "Qwen/Qwen3-32B") {
          assert.equal(payload.enable_thinking, false);
          assert.equal(payload.response_format.type, "json_object");
        } else {
          assert.equal(payload.enable_thinking, undefined);
          assert.equal(payload.response_format, undefined);
        }
        return response();
      },
    );
    for (const id of [
      "siliconflow:Qwen/Qwen3-32B",
      "siliconflow:Qwen/Qwen3-235B-A22B-Thinking-2507",
    ])
      await ai.resourceExport("provider_fixture", schema, "输出JSON", {}, [], {
        model: id,
      });
  } finally {
    f.db.close();
  }
});

test("a finishing request updates model issues against the latest merged catalog without deleting a concurrent provider refresh", async () => {
  const f = await fixture(async () => {
    f.db.setSetting("modelCatalog", [
      ...f.db.setting<any[]>("modelCatalog", []),
      { id: "concurrent/or-model", name: "Concurrent", structured: true },
    ]);
    throw new ServiceHttpError(403, "refused");
  });
  try {
    await assert.rejects(() => f.run());
    assert(
      f.db
        .setting<any[]>("modelCatalog", [])
        .some((item) => item.id === "concurrent/or-model"),
    );
  } finally {
    f.db.close();
  }
});

test("SF thinking models without a verified token-cost bound reject capped calls before reservation or dispatch", async () => {
  const f = await fixture();
  const thinking = "siliconflow:Qwen/Qwen3-235B-A22B-Thinking-2507";
  try {
    f.db.setSetting("model", thinking);
    f.db.setSetting("modelCatalog", [
      {
        id: thinking,
        name: "Thinking",
        structured: true,
        textOutput: true,
        responseFormat: "prompt_json",
      },
    ]);
    f.db.setSetting("siliconflowModelPrices", {
      [thinking]: { input: 1, output: 2 },
    });
    f.db.setSetting("dailySiliconflowBudgetMicros", 1_000_000);
    await assert.rejects(() => f.run(), {
      code: "AI_REASONING_BUDGET_UNSUPPORTED",
    });
    await assert.rejects(() => f.ai.probe({ mode: "json-object" }), {
      code: "AI_PROVIDER_CAPABILITY_UNSUPPORTED",
    });
    assert.equal(f.requests.length, 0);
    assert.equal(
      f.db.get<{ n: number }>("SELECT count(*) n FROM api_calls")!.n,
      0,
    );
  } finally {
    f.db.close();
  }
});

test("DeepSeek-V4.1-Flash resumes with an existing catalog and a CNY cap before any custom prices are set", async () => {
  const flash = "siliconflow:deepseek-ai/DeepSeek-V4.1-Flash";
  const f = await fixture(async (_url, init) => {
    const payload = JSON.parse(String(init?.body));
    const reserved = Math.ceil(
      Buffer.byteLength(JSON.stringify(payload), "utf8") * 2 +
        payload.max_tokens * 8,
    );
    assert.equal(
      f.db.get<{ reserved_micros: number }>(
        "SELECT reserved_micros FROM api_calls WHERE status='reserved'",
      )?.reserved_micros,
      reserved,
    );
    return response();
  });
  try {
    f.db.setSetting("aiModels", { copy: flash, analysis: flash });
    // Reuse the existing selection and catalog left by the previous version.
    f.db.setSetting("modelCatalog", [
      {
        id: flash,
        name: "DeepSeek-V4.1-Flash",
        structured: true,
        textOutput: true,
        responseFormat: "prompt_json",
        promptPrice: null,
        completionPrice: null,
      },
    ]);
    f.db.setSetting("siliconflowModelPrices", {});
    f.db.setSetting("dailySiliconflowBudgetMicros", 10_000_000);
    assert.deepEqual(await f.run({ maxTokens: 9000 }), { ok: true });
    const [request] = f.requests;
    assert.equal(request.url, "https://api.siliconflow.cn/v1/chat/completions");
    assert.equal(request.payload.model, "deepseek-ai/DeepSeek-V4.1-Flash");
    assert.equal(request.payload.enable_thinking, false);
    assert.equal(request.payload.max_tokens, 9000);
    assert.deepEqual(request.payload.response_format, { type: "json_object" });
    const call = f.db.get<{
      status: string;
      estimated_micros: number;
      confirmed_micros: number | null;
    }>("SELECT status, estimated_micros, confirmed_micros FROM api_calls");
    assert.equal(call?.status, "success");
    assert.equal(call.estimated_micros, 60);
    assert.equal(call.confirmed_micros, null);
    f.db.setSetting("dailySiliconflowBudgetMicros", 1);
    await assert.rejects(() => f.run(), { code: "AI_BUDGET_EXCEEDED" });
    assert.equal(f.requests.length, 1);
    f.db.setSetting("siliconflowModelPrices", {
      [flash]: { input: 3, output: null },
    });
    const setting = f.ai.assertTextConfigured("copy").selected;
    assert.equal(setting?.promptPrice, 3e-6);
    assert.equal(setting?.completionPrice, 8e-6);
  } finally {
    f.db.close();
  }
});

test("硅基流动关键词归并从流中拼接正文，收到结束标记后保存结果和用量", async () => {
  const f = await fixture(
    aiProviderJsonRequest(async (_url, init) => {
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.stream, true);
      assert.equal(payload.stream_options, undefined);
      assert.equal(new Headers(init.headers).get("Accept"), "text/event-stream");
      const events = [
        { choices: [{ delta: { content: '{"ok":' } }] },
        {
          choices: [{ delta: { content: "true}" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        },
      ];
      const stream = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
      return new Response(stream.join("") + "data: [DONE]", {
        headers: { "Content-Type": "text/event-stream" },
      });
    }),
  );
  try {
    f.db.setSetting("dailySiliconflowBudgetMicros", 10_000_000);
    const result = await f.ai.resourceExport(
      "zhidao_publishing_plan",
      schema,
      "输出关键词计划",
      {},
      [],
      { stream: true, timeoutMs: 180_000, retainResponse: true },
    );
    assert.deepEqual(result, { ok: true });
    assert.equal(f.requests.length, 1);
    const call = f.db.get<{
      status: string;
      reserved_micros: number;
    }>("SELECT status, reserved_micros FROM api_calls");
    assert.equal(call?.status, "success");
    assert.equal(call.reserved_micros, 20);
  } finally {
    f.db.close();
  }
});

test("adding an SF daily cap after an unpriced success or interrupted call blocks new requests without ledger writes or OR impact", async (t) => {
  for (const uncertain of [false, true])
    await t.test(uncertain ? "uncertain" : "success", async () => {
      let interrupted = uncertain;
      const f = await fixture(async () => {
        if (interrupted) throw new Error("synthetic interrupted request");
        return response();
      });
      try {
        f.db.setSetting("siliconflowModelPrices", {});
        if (uncertain) await assert.rejects(() => f.run());
        else await f.run();
        const before = f.db.get<{
          status: string;
          reserved_micros: number | null;
          estimated_micros: number | null;
        }>("SELECT * FROM api_calls")!;
        assert.equal(before.status, uncertain ? "uncertain" : "success");
        assert.equal(before.reserved_micros, null);
        assert.equal(before.estimated_micros, null);
        f.db.setSetting("siliconflowModelPrices", {
          [model]: { input: 1, output: 2 },
        });
        f.db.setSetting("dailySiliconflowBudgetMicros", 1_000_000);
        interrupted = false;
        await assert.rejects(() => f.run(), { code: "AI_BUDGET_UNCERTAIN" });
        assert.equal(f.requests.length, 1);
        assert.equal(
          f.db.get<{ n: number }>("SELECT count(*) n FROM api_calls")!.n,
          1,
        );
        f.db.setSetting("model", "fixture/legacy");
        f.db.setSetting("dailyAiBudgetMicros", 1_000_000);
        await f.run();
        assert.equal(
          f.requests[1].url,
          "https://openrouter.ai/api/v1/chat/completions",
        );
        assert.equal(
          f.db.get<{ n: number }>(
            "SELECT count(*) n FROM api_calls WHERE endpoint='siliconflow'",
          )!.n,
          1,
        );
      } finally {
        f.db.close();
      }
    });
});

test("SF cap accepts existing estimates or reserves and ignores other providers, prior days and failed calls, while unknown pending amounts block", async () => {
  const f = await fixture();
  try {
    const stamp = new Date().toISOString(),
      yesterday = new Date(Date.parse(budgetDayStart()) - 1).toISOString();
    const add = (
      id: string,
      endpoint: string,
      status: string,
      createdAt = stamp,
      estimate: number | null = null,
      reserve: number | null = null,
    ) =>
      f.db.run(
        "INSERT INTO api_calls(id,endpoint,phase,units,estimated_micros,reserved_micros,status,created_at) VALUES(?,?,?,1,?,?,?,?)",
        id,
        endpoint,
        "budget-fixture",
        estimate,
        reserve,
        status,
        createdAt,
      );
    add("or-unknown", "openrouter", "success");
    add("sf-old", "siliconflow", "success", yesterday);
    add("sf-rejected", "siliconflow", "failed");
    add("sf-estimated", "siliconflow", "success", stamp, 100);
    add("sf-reserved", "siliconflow", "uncertain", stamp, null, 0);
    f.db.setSetting("dailySiliconflowBudgetMicros", 1_000_000);
    await f.run();
    assert.equal(f.requests.length, 1);
    add("sf-unknown-pending", "siliconflow", "reserved");
    const count = f.db.get<{ n: number }>(
      "SELECT count(*) n FROM api_calls",
    )!.n;
    await assert.rejects(() => f.run(), { code: "AI_BUDGET_UNCERTAIN" });
    assert.equal(f.requests.length, 1);
    assert.equal(
      f.db.get<{ n: number }>("SELECT count(*) n FROM api_calls")!.n,
      count,
    );
  } finally {
    f.db.close();
  }
});

test("Studio shares SF unknown-cost protection with text calls before creating a media job, while a known reserve remains usable", async (t) => {
  for (const uncertain of [false, true])
    await t.test(
      uncertain ? "uncertain text cost" : "successful unpriced text cost",
      async () => {
        const f = await workspaceFixture();
        try {
          const saved = await f.add(false);
          await f.app.secrets.set("siliconflow", "sf-budget-fixture");
          f.app.db.setSetting("model", model);
          f.app.db.setSetting("modelCatalog", [
            {
              id: model,
              name: "SF text",
              structured: true,
              responseFormat: "json_object",
            },
          ]);
          const ai = new AiService(
            f.app.repo,
            f.app.secrets,
            () => {},
            async () => {
              if (uncertain) throw new Error("synthetic request interruption");
              return response();
            },
          );
          const run = () =>
            ai.resourceExport("budget_fixture", schema, "JSON", {});
          if (uncertain) await assert.rejects(run);
          else await run();
          const sfImage = "siliconflow:Kwai-Kolors/Kolors";
          f.app.db.setSetting("studio:modelCatalog", [
            {
              id: sfImage,
              name: "SF image",
              kind: "image",
              ratios: [],
              durations: [],
              resolutions: [],
              audio: false,
              reference: false,
              pricing: "unknown",
            },
            {
              id: "fixture/or-image",
              name: "OR image",
              kind: "image",
              ratios: [],
              durations: [],
              resolutions: [],
              audio: false,
              reference: false,
              pricing: "unknown",
            },
          ]);
          let mediaRequests = 0;
          const studio = new StudioService(
            f.app.repo,
            f.app.secrets,
            ai,
            f.dir,
            async (bytes) => bytes,
            () => {},
            async () => {
              mediaRequests++;
              throw new ServiceHttpError(
                400,
                "synthetic provider refusal",
                "MEDIA_REJECTED",
              );
            },
          );
          const create = () =>
            studio.create({
              copyId: saved.copyId,
              platform: "xiaohongshu",
              mode: "template",
              format: "image",
              aspectRatio: "3:4",
            });
          const draft = await create();
          f.app.db.setSetting("dailySiliconflowBudgetMicros", 1_000_000);
          const input = {
            draftId: draft.id,
            kind: "image",
            model: sfImage,
            reserveMicros: 100_000,
          };
          await assert.rejects(() => studio.submit(input), {
            code: "AI_BUDGET_UNCERTAIN",
          });
          assert.equal(mediaRequests, 0);
          assert.equal(studio.jobs(draft.id).length, 0);
          assert.equal(
            f.app.db.get<{ n: number }>(
              "SELECT count(*) n FROM api_calls WHERE endpoint='siliconflow'",
            )!.n,
            1,
          );
          // Even an OR unknown-amount record must not affect the SF currency bucket.
          f.app.db.run(
            "INSERT INTO api_calls(id,endpoint,phase,units,status,created_at) VALUES('or-unknown-media','openrouter','fixture',1,'success',?)",
            new Date().toISOString(),
          );
          f.app.db.run(
            uncertain
              ? "UPDATE api_calls SET reserved_micros=100 WHERE endpoint='siliconflow'"
              : "UPDATE api_calls SET estimated_micros=100 WHERE endpoint='siliconflow'",
          );
          const result = await studio.submit(input);
          assert.equal(
            result.status,
            "failed",
            "the deliberately rejected mock proves the reserve gate permitted dispatch",
          );
          assert.equal(mediaRequests, 1);
          assert.equal(
            f.app.db.get<{ n: number }>(
              "SELECT count(*) n FROM api_calls WHERE endpoint='siliconflow'",
            )!.n,
            2,
          );
        } finally {
          await f.cleanup();
        }
      },
    );
});
