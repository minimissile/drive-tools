import { AppError } from "./errors";

/** Only controlled local copy is displayed; remote response text may contain secrets. */
export function catalogServiceErrorMessage(code: string): string | undefined {
  return (
    {
      INVALID_SHARE:
        "清单含站点尚不支持的网盘分享，请更新站点服务或检查资源分享地址。",
      INVALID_INPUT:
        "清单中的分享地址或提取码格式不正确，请检查资源分享后重新发布。",
      PRIVATE_CONTENT:
        "清单文本含内部路径或凭据格式，请清理对应标题、说明或标签后再发布。",
      INVALID_SNAPSHOT: "清单快照标识或资源内容不一致，请刷新资源后重新发布。",
      INVALID_CATALOG:
        "清单发布内容不完整或超出站点字段限制，请检查内容并更新站点服务。",
      BODY_TOO_LARGE:
        "清单公开内容超过站点请求大小限制，请拆分清单后再发布；不会截断内容。",
      EMPTY_CATALOG: "首次发布至少需要一项有效资源，请先核实本人分享。",
      VERSION_CONFLICT: "线上清单版本已变化，请先读取站点状态后再更新。",
      OPERATION_CONFLICT:
        "发布操作已对应另一份内容，请先读取站点状态核对原操作。",
      OPERATION_UNCONFIRMED:
        "站点暂时无法确认发布结果，请保留原操作并读取站点状态或重试原操作。",
    } as Record<string, string>
  )[code];
}

/** Keep transport diagnostics useful without logging URLs, headers or credentials. */
export function resourceLinkNetworkError(
  cause: unknown,
  method: string,
  path: string,
  signal: AbortSignal,
) {
  const service = path.startsWith("/api/pages/")
    ? "落地页"
    : path.startsWith("/api/catalogs/")
      ? "清单站点"
      : "固定入口";
  let code = "UNKNOWN",
    timeout = signal.aborted && signal.reason?.name === "TimeoutError";
  const seen = new Set<unknown>();
  for (
    let error = cause, depth = 0;
    error && typeof error === "object" && depth < 5 && !seen.has(error);
    depth++
  ) {
    seen.add(error);
    const item = error as {
      name?: string;
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    timeout ||= item.name === "TimeoutError";
    const match =
      typeof item.message === "string"
        ? item.message.match(/\b(?:net::)?(ERR_[A-Z_]+)\b/)
        : null;
    const candidate = typeof item.code === "string" ? item.code : match?.[1];
    if (candidate && /^(?:ERR_|UND_ERR_)?[A-Z][A-Z0-9_]{1,70}$/.test(candidate))
      code = candidate;
    error = item.cause;
  }
  timeout ||= /TIMEOUT|TIMEDOUT/.test(code);
  const reason = timeout
    ? "响应超时"
    : /PROXY|TUNNEL|SOCKS/.test(code)
      ? "代理连接失败"
      : /NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(code)
        ? "域名解析失败"
        : /CERT_|SSL_|TLS_/.test(code)
          ? "安全连接失败"
          : "连接中断";
  const write = method !== "GET";
  const error = new AppError(
    "RESOURCE_LINK_NETWORK",
    `${service}服务${reason}。${
      write
        ? "暂时无法确认同步结果，请读取云端状态或重试原操作，原入口地址保留。"
        : "请检查网络和系统代理后重试。"
    }`,
    write,
    { service, requestMethod: method, networkCode: code, timedOut: !!timeout },
  );
  Object.defineProperty(error, "cause", { value: cause });
  return error;
}
