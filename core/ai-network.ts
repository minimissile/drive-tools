import { AppError } from "./errors";
import { fetchJson } from "./http";

export function aiProviderTarget(raw: string, method = "GET") {
  const url = new URL(raw);
  const verb = method.toUpperCase();
  const openrouter =
    url.origin === "https://openrouter.ai" &&
    !url.search &&
    (verb === "GET"
      ? ["/api/v1/key", "/api/v1/models"].includes(url.pathname)
      : verb === "POST" &&
        ["/api/v1/chat/completions", "/api/v1/images"].includes(url.pathname));
  const params = [...url.searchParams];
  const siliconflow =
    url.origin === "https://api.siliconflow.cn" &&
    (verb === "GET" && url.pathname === "/v1/models"
      ? params.length === new Set(params.map(([key]) => key)).size &&
        params.every(([key, value]) =>
          key === "type"
            ? ["text", "image", "audio", "video"].includes(value)
            : key === "sub_type" &&
              [
                "chat",
                "embedding",
                "reranker",
                "text-to-image",
                "image-to-image",
                "speech-to-text",
                "text-to-video",
              ].includes(value),
        )
      : verb === "POST" &&
        !url.search &&
        ["/v1/chat/completions", "/v1/images/generations"].includes(
          url.pathname,
        ));
  if (
    url.username ||
    url.password ||
    url.href.includes("#") ||
    url.href.endsWith("?") ||
    (!openrouter && !siliconflow)
  )
    throw new AppError(
      "AI_NETWORK_TARGET",
      "AI网络请求不属于允许的官方AI服务接口。",
    );
  return url;
}

export function aiProviderJsonRequest(
  request?: (url: string, init: RequestInit) => Promise<Response>,
): typeof fetchJson {
  return async (url, init = {}, timeout, onResponse) =>
    fetchJson(
      aiProviderTarget(url, init.method).href,
      init,
      timeout,
      onResponse,
      request,
      new Headers(init.headers).get("Accept") === "text/event-stream"
        ? decodeChatStream
        : undefined,
    );
}

/** Existing desktop wiring keeps its public names while supporting both fixed official origins. */
export const openRouterTarget = aiProviderTarget;
export const openRouterJsonRequest = aiProviderJsonRequest;

function decodeChatStream(response: Response) {
  if (
    /^text\/event-stream(?:\s*;|$)/i.test(
      response.headers.get("content-type") ?? "",
    )
  )
    return readChatStream(response.body);
}

async function* readChatEvents(body: ReadableStream<Uint8Array> | null) {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        pending += decoder.decode();
        if (pending.trim()) yield pending;
        break;
      }
      size += value.byteLength;
      if (size > 8_000_000)
        throw new AppError(
          "RESPONSE_TOO_LARGE",
          "服务返回的数据过大，已停止读取。",
        );
      pending += decoder.decode(value, { stream: true });
      const events = pending.split(/\r?\n\r?\n/);
      pending = events.pop()!;
      yield* events;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function readChatStream(body: ReadableStream<Uint8Array> | null) {
  const response: Record<string, unknown> = {};
  const choice: Record<string, unknown> = {};
  const content: string[] = [];
  for await (const event of readChatEvents(body)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    if (data === "[DONE]") {
      return {
        ...response,
        choices: [{ ...choice, message: { content: content.join("") } }],
      };
    }
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      throw new AppError(
        "AI_REQUEST_INTERRUPTED",
        "AI 返回的数据中途损坏，本次未生成内容。",
        true,
        { transportCode: "STREAM_INVALID_EVENT" },
      );
    }
    if (!chunk || typeof chunk !== "object") continue;
    for (const key of ["id", "model", "provider", "usage"])
      if (chunk[key] != null) response[key] = chunk[key];
    const first = chunk.choices?.[0];
    const remoteError = chunk.error ?? first?.error;
    if (remoteError) return { ...response, error: remoteError };
    if (first?.finish_reason != null)
      choice.finish_reason = first.finish_reason;
    if (first?.native_finish_reason != null)
      choice.native_finish_reason = first.native_finish_reason;
    if (typeof first?.delta?.content === "string")
      content.push(first.delta.content);
  }
  throw new AppError(
    "AI_REQUEST_INTERRUPTED",
    "AI 连接在结果返回完毕前断开，本次未生成内容。",
    true,
    { transportCode: "STREAM_INCOMPLETE" },
  );
}
