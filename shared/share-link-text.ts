import type { Provider } from "./types";

export const shareLinkHosts: Readonly<Partial<Record<string, Provider>>> = {
  "pan.quark.cn": "quark",
  "pan.baidu.com": "baidu",
  "yun.baidu.com": "baidu",
  "drive.uc.cn": "uc",
  "pan.uc.cn": "uc",
  "fast.uc.cn": "uc",
  "pan.xunlei.com": "xunlei",
  "guangyapan.com": "guangya",
  "www.guangyapan.com": "guangya",
  "mypikpak.com": "pikpak",
  "yun.139.com": "cmcc",
};

export function cmccAutofillUrl(url: string, code: string): string | undefined {
  if (!/^[A-Za-z0-9]{4}$/.test(code)) return undefined;
  if (!/^https:\/\/yun\.139\.com\/shareweb\/#\/w\/i\/[A-Za-z0-9_-]+$/.test(url))
    return undefined;
  // The official share page reads the last four characters after the route's &.
  return `${url}&pwd=${code}`;
}

function codedShareUrl(raw: string, code: string) {
  if (!code) return;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    return;
  const drive = Object.hasOwn(shareLinkHosts, url.hostname)
    ? shareLinkHosts[url.hostname]
    : undefined;
  if (!drive) return;
  if (drive === "cmcc") {
    const id =
      url.pathname === "/shareweb/"
        ? url.hash.match(/^#\/w\/i\/([A-Za-z0-9_-]+)(?=[?&]|$)/)?.[1]
        : url.pathname.match(/^\/w\/i\/([A-Za-z0-9_-]+)\/?$/)?.[1];
    return id
      ? cmccAutofillUrl(`https://yun.139.com/shareweb/#/w/i/${id}`, code)
      : undefined;
  }
  if (
    !/^\/s\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) &&
    !(
      drive === "baidu" &&
      url.pathname === "/share/init" &&
      url.searchParams.has("surl")
    )
  )
    return;
  if (drive === "guangya") url.searchParams.delete("pwd");
  url.searchParams.set(drive === "guangya" ? "code" : "pwd", code);
  return url.href;
}

export function formatShareAccessUrl(url: string, code: string): string {
  return codedShareUrl(url, code) ?? url;
}

export function formatShareCopyText(url: string, code = ""): string {
  const link = formatShareLink(url, code);
  return `${link.url}${link.code ? `\n提取码：${link.code}` : ""}`;
}

export function formatShareLink(url: string, code = "") {
  const merged = codedShareUrl(url, code);
  return { url: merged ?? url, code: merged ? "" : code };
}

/** Older plain-text drafts may already contain a URL and a separate code. */
export function normalizeShareCopyText(text: string) {
  return text.replace(
    /(https:\/\/[^\s<>"'，。；）)]+)\s+(?:提取码|访问码|密码)\s*[:：]?\s*([A-Za-z0-9]{4,8})(?![A-Za-z0-9])/g,
    (pair, url: string, code: string) => {
      const complete = codedShareUrl(url, code);
      if (!complete) return pair;
      const old = new URL(url);
      const embedded =
        old.searchParams.get("pwd") ??
        old.searchParams.get("code") ??
        old.searchParams.get("password") ??
        old.hash.match(/[?&](?:pwd|code|password)=([A-Za-z0-9]{4,8})/)?.[1] ??
        old.hash.match(
          /^#\/w\/i\/[\w-]+&[^?&]*?([A-Za-z0-9]{4})(?=[?&]|$)/,
        )?.[1];
      return embedded && embedded !== code ? pair : complete;
    },
  );
}
