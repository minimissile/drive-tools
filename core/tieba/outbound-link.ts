function parseExternalUrl(value: string) {
  const url = URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port)
    return null;
  return url;
}

export function tiebaOutboundUrl(value: string) {
  const url = parseExternalUrl(value);
  if (!url) return null;
  // Read the destination embedded in Tieba's link; no redirect request is needed.
  if (url.origin === "https://tieba.baidu.com" && url.pathname === "/mo/q/checkurl")
    return parseExternalUrl(url.searchParams.get("url") ?? "")?.href ?? null;
  return url.href;
}
