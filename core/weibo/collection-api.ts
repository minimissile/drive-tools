import type { WeiboCollectionRequest } from "../../shared/weibo-collection";
import { AppError } from "../errors";

const invalid = () =>
  new AppError(
    "WEIBO_COLLECTION_TARGET",
    "请填写有效的微博链接、博主 UID／主页，或搜索关键词。",
  );
export function collectionTarget(
  kind: "links" | "author" | "search",
  raw: string,
): string {
  const value = raw.trim();
  if (kind === "search") {
    if (!value || value.length > 100) throw invalid();
    return value;
  }
  if (kind === "author" && /^[1-9]\d{4,19}$/.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !["weibo.com", "www.weibo.com", "m.weibo.cn"].includes(url.hostname)
  )
    throw invalid();
  const path = url.pathname.replace(/\/$/, "");
  const target =
    kind === "author"
      ? path.match(/^\/(?:u\/|profile\/)?([1-9]\d{4,19})$/)?.[1]
      : path.match(
          /^\/(?:[1-9]\d{4,19}|status|detail)\/([A-Za-z0-9]{5,24})$/,
        )?.[1];
  if (!target) throw invalid();
  return target;
}

export function collectionApiUrl(request: WeiboCollectionRequest) {
  const url = new URL("https://m.weibo.cn/");
  if (request.kind === "detail") {
    if (!/^[A-Za-z0-9]{5,24}$/.test(request.target)) throw invalid();
    url.pathname = "/statuses/show";
    url.searchParams.set("id", request.target);
  } else if (request.kind === "comments") {
    if (
      !/^[1-9]\d{4,23}$/.test(request.target) ||
      !/^\d{0,30}$/.test(request.cursor) ||
      !Number.isInteger(request.cursorType) ||
      request.cursorType < 0 ||
      request.cursorType > 10
    )
      throw invalid();
    url.pathname = "/comments/hotflow";
    url.searchParams.set("id", request.target);
    url.searchParams.set("mid", request.target);
    url.searchParams.set("max_id_type", String(request.cursorType));
    if (request.cursor) url.searchParams.set("max_id", request.cursor);
  } else {
    if (
      !Number.isInteger(request.page) ||
      request.page < 1 ||
      request.page > 10
    )
      throw invalid();
    url.pathname = "/api/container/getIndex";
    url.searchParams.set(
      "containerid",
      request.kind === "author"
        ? `107603${collectionTarget("author", request.target)}`
        : `100103type=1&q=${collectionTarget("search", request.target)}`,
    );
    url.searchParams.set("page", String(request.page));
  }
  return url.href;
}

export function collectionWire(status: number, text: string): unknown {
  if (status === 429)
    throw new AppError(
      "WEIBO_COLLECTION_LIMIT",
      "微博暂时限制访问，请稍后继续采集。",
    );
  if (status < 200 || status >= 300)
    throw new AppError(
      "WEIBO_COLLECTION_HTTP",
      `微博读取失败（HTTP ${status}），已保留采集断点。`,
    );
  if (Buffer.byteLength(text) > 4 * 1024 * 1024)
    throw new AppError(
      "WEIBO_COLLECTION_SIZE",
      "微博响应过大，本次读取已停止。",
    );
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(
      "WEIBO_COLLECTION_LOGIN",
      "微博未返回可读取的数据，请在所选账号环境完成登录或安全验证后继续。",
    );
  }
}

export function collectionDesktopUrl(request: WeiboCollectionRequest) {
  collectionApiUrl(request); // Validate every request before constructing a second endpoint.
  const url = new URL("https://weibo.com/");
  if (request.kind === "search") {
    url.hostname = "s.weibo.com";
    url.pathname = "/weibo";
    url.searchParams.set("q", request.target);
    url.searchParams.set("page", String(request.page));
  } else if (request.kind === "author") {
    url.pathname = "/ajax/statuses/mymblog";
    url.searchParams.set("uid", request.target);
    url.searchParams.set("page", String(request.page));
    url.searchParams.set("feature", "0");
  } else if (request.kind === "detail") {
    url.pathname = "/ajax/statuses/show";
    url.searchParams.set("id", request.target);
    url.searchParams.set("isGetLongText", "true");
  } else {
    if (!/^[1-9]\d{4,19}$/.test(request.authorId)) throw invalid();
    url.pathname = "/ajax/statuses/buildComments";
    url.searchParams.set("id", request.target);
    url.searchParams.set("uid", request.authorId);
    url.searchParams.set("is_reload", "1");
    url.searchParams.set("is_mix", "0");
    url.searchParams.set("count", "20");
    url.searchParams.set("fetch_level", "0");
    if (request.cursor) url.searchParams.set("max_id", request.cursor);
  }
  return url.href;
}

export function collectionDesktopPayload(
  request: WeiboCollectionRequest,
  value: unknown,
): unknown {
  if (!value || typeof value !== "object") return value;
  const raw = value as Record<string, any>;
  if (raw.ok === 0 || raw.ok === -100) return raw;
  if (request.kind === "detail" && raw.idstr && raw.user)
    return { ok: 1, data: raw };
  if (request.kind === "author" && Array.isArray(raw.data?.list))
    return {
      ok: 1,
      data: { cards: raw.data.list.map((mblog: unknown) => ({ mblog })) },
    };
  if (request.kind === "comments" && Array.isArray(raw.data))
    return {
      ok: 1,
      data: { data: raw.data, max_id: raw.max_id, max_id_type: 0 },
    };
  return raw;
}

export async function readCollectionWithFallback(
  request: WeiboCollectionRequest,
  signal: AbortSignal,
  read: (url: string) => Promise<unknown>,
  search: (url: string) => Promise<unknown>,
) {
  try {
    const value = (await read(collectionApiUrl(request))) as { ok?: number };
    if (value?.ok === 1) return value;
  } catch (error) {
    signal.throwIfAborted();
    if ((error as { code?: string }).code === "WEIBO_COLLECTION_LIMIT")
      throw error;
  }
  signal.throwIfAborted();
  const url = collectionDesktopUrl(request);
  return request.kind === "search"
    ? search(url)
    : collectionDesktopPayload(request, await read(url));
}
