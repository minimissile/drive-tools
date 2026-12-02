import test from "node:test";
import assert from "node:assert/strict";
import {
  aiProviderTarget,
  aiProviderJsonRequest,
  openRouterTarget,
} from "../core/ai-network";

test("SF transport allows only documented official paths and bounded model filters", () => {
  for (const [url, method] of [
    ["https://api.siliconflow.cn/v1/models", "GET"],
    ["https://api.siliconflow.cn/v1/models?sub_type=chat", "GET"],
    ["https://api.siliconflow.cn/v1/models?type=text&sub_type=chat", "GET"],
    ["https://api.siliconflow.cn/v1/models?sub_type=text-to-image", "GET"],
    ["https://api.siliconflow.cn/v1/chat/completions", "POST"],
    ["https://api.siliconflow.cn/v1/images/generations", "POST"],
  ])
    assert.equal(aiProviderTarget(url, method).href, url);
  assert.equal(
    openRouterTarget,
    aiProviderTarget,
    "existing desktop imports keep the same validated target",
  );
  for (const [url, method] of [
    ["https://api.siliconflow.cn.evil.test/v1/models", "GET"],
    ["http://api.siliconflow.cn/v1/models", "GET"],
    ["https://user:key@api.siliconflow.cn/v1/models", "GET"],
    ["https://api.siliconflow.cn:444/v1/models", "GET"],
    ["https://api.siliconflow.cn/v1/models?sub_type=vision", "GET"],
    [
      "https://api.siliconflow.cn/v1/models?sub_type=chat&sub_type=embedding",
      "GET",
    ],
    ["https://api.siliconflow.cn/v1/models?redirect=https://evil.test", "GET"],
    ["https://api.siliconflow.cn/v1/models?", "GET"],
    ["https://api.siliconflow.cn/v1/models#", "GET"],
    ["https://api.siliconflow.cn/v1/models", "POST"],
    ["https://api.siliconflow.cn/v1/user/info", "GET"],
    ["https://api.siliconflow.cn/v1/chat/completions?sub_type=chat", "POST"],
    ["https://api.siliconflow.cn/v1/chat/completions", "GET"],
  ])
    assert.throws(() => aiProviderTarget(url, method), {
      code: "AI_NETWORK_TARGET",
    });
});

test("SF transport preserves streaming usage and does not retry inference", async () => {
  let requests = 0;
  const request = aiProviderJsonRequest(async (url, init) => {
    requests++;
    assert.equal(url, "https://api.siliconflow.cn/v1/chat/completions");
    assert.equal(init.redirect, "error");
    return new Response(
      [
        'data: {"choices":[{"delta":{"content":"{\\\"ok\\\":true}"},"finish_reason":"stop"}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}',
        "data: [DONE]",
      ].join("\n\n") + "\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  const result = await request(
    "https://api.siliconflow.cn/v1/chat/completions",
    {
      method: "POST",
      headers: { Accept: "text/event-stream" },
      body: "{}",
    },
  );
  assert.equal(result.choices[0].message.content, '{"ok":true}');
  assert.deepEqual(result.usage, { prompt_tokens: 10, completion_tokens: 5 });
  assert.equal(requests, 1);
});
