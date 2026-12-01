import { tiebaBaiduMiniAppShare } from "../../shared/tieba-article-links";

export const tiebaOutboundLinkPattern =
  /(?:https?|tiebaclient):\/\/[^\s<>"'，。；）)]+/giu;

function parseExternalUrl(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  )
    return null;
  return url;
}

export function tiebaOutboundUrl(value: string) {
  if (/^tiebaclient:/i.test(value.trimStart()))
    return tiebaBaiduMiniAppShare(value)?.href ?? null;

  const url = parseExternalUrl(value);
  if (!url) return null;
  // Read the destination embedded in Tieba's link; no redirect request is needed.
  if (
    url.origin === "https://tieba.baidu.com" &&
    url.pathname === "/mo/q/checkurl"
  )
    return parseExternalUrl(url.searchParams.get("url") ?? "")?.href ?? null;
  return url.href;
}
