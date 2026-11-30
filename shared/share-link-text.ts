export function cmccAutofillUrl(url: string, code: string): string | undefined {
  if (!/^[A-Za-z0-9]{4}$/.test(code)) return undefined;
  if (!/^https:\/\/yun\.139\.com\/shareweb\/#\/w\/i\/[A-Za-z0-9_-]+$/.test(url))
    return undefined;
  // The official share page reads the last four characters after the route's &.
  return `${url}&pwd=${code}`;
}

export function formatShareCopyText(url: string, code = ""): string {
  return (
    cmccAutofillUrl(url, code) ?? `${url}${code ? `\n提取码：${code}` : ""}`
  );
}
import type { Provider } from "./types";

export function formatShareAccessUrl(
  url: string,
  code: string,
  provider?: Provider,
): string {
  if (!code) return url;
  if (provider === "cmcc") return cmccAutofillUrl(url, code) ?? url;
  const access = new URL(url);
  access.searchParams.set(provider === "guangya" ? "code" : "pwd", code);
  return access.href;
}
