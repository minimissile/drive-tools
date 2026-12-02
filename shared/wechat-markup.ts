import { articleHtml } from "./article-markup";
import { providerSpecs } from "./providers";
import { collectionLinkKey, collectionShare } from "./resource-collection";
import type { SmzdmResourceLink } from "./smzdm";
import type { WechatTemplateId } from "./wechat-templates";
import {
  typesetWechatHtml,
  wechatTypesettingVersion,
} from "./wechat-typesetting";

const resourceHosts = new Set([
  ...Object.values(providerSpecs).map((spec) => spec.shareHost),
  "yun.baidu.com",
  "pan.uc.cn",
  "fast.uc.cn",
  "guangyapan.com",
  "www.guangyapan.com",
]);

export const wechatImageFilePattern = /^[a-f0-9]{64}\.(png|jpg|gif)$/;
export const wechatCoverFilePattern = /^cover\/([a-f0-9]{64})$/;

/** Recognizes supported share URLs without importing backend parsing or state. */
function isLegacyWechatResourceUrl(url: URL) {
  return (
    ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !url.port &&
    resourceHosts.has(url.hostname) &&
    (/^\/s\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname) ||
      (["pan.baidu.com", "yun.baidu.com"].includes(url.hostname) &&
        url.pathname === "/share/init" &&
        /^[a-zA-Z0-9_-]+$/.test(url.searchParams.get("surl") ?? "")))
  );
}

export function isWechatResourceUrl(url: URL) {
  return (
    isLegacyWechatResourceUrl(url) ||
    (url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.hostname === "yun.139.com" &&
      (/^\/w\/i\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ||
        (url.pathname === "/shareweb/" &&
          /^#\/w\/i\/[A-Za-z0-9_-]+(?=[?&]|$)/.test(url.hash))))
  );
}

export function isWechatImageUrl(url: URL) {
  if (url.username || url.password || url.port) return false;
  if (url.protocol === "panxu-media:") {
    const file = url.pathname.slice(1);
    return (
      url.hostname === "wechat" &&
      (wechatImageFilePattern.test(file) ||
        wechatCoverFilePattern.test(file)) &&
      !url.search &&
      !url.hash
    );
  }
  return url.protocol === "https:";
}
export function wechatArticleImages(body: string) {
  return Array.from(
    body.matchAll(
      /!\[([^\]\n]*)\]\((https:\/\/[^\s)]+|panxu-media:\/\/[^\s)]+)\)/gi,
    ),
    (match) => ({
      markup: match[0],
      alt: match[1],
      url: match[2],
      index: match.index!,
    }),
  );
}

/** Normalize editable prose only; existing links, images and code remain intact. */
export function linkifyWechatMarkdown(body: string) {
  const protectedMarkup =
    /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|`[^`\n]*`|!?\[[^\]\n]*\]\([^\n)]*\)|^\s*\[[^\]\n]+\]:[^\n]*$/gm;
  const prose = (value: string) =>
    value.replace(/https?:\/\/[^\s<>"'，。；）)\]]+/gi, (raw) => {
      try {
        const url = new URL(raw);
        if (url.username || url.password || url.port) return raw;
        return `[${isWechatResourceUrl(url) ? "查看资源" : raw}](${raw})`;
      } catch {
        return raw;
      }
    });
  let result = "",
    offset = 0;
  for (const match of body.matchAll(protectedMarkup)) {
    result += prose(body.slice(offset, match.index)) + match[0];
    offset = match.index! + match[0].length;
  }
  return result + prose(body.slice(offset));
}
function visibleResourceLinks(
  html: string,
  isResource = isLegacyWechatResourceUrl,
) {
  // WeChat may strip external anchor attributes. Keep resource URLs, including
  // extraction-code parameters, visible so the saved draft remains usable.
  return html.replace(
    /(<a href="([^"]+)" rel="noopener noreferrer"[^>]*>)([\s\S]*?)<\/a>/g,
    (anchor, opening: string, href: string, label: string) => {
      try {
        const url = new URL(href.replace(/&amp;/g, "&"));
        if (!isResource(url) || label.includes(href)) return anchor;
        return `${opening}${label}（${href}）</a>`;
      } catch {
        return anchor;
      }
    },
  );
}

/** Older uncertain saves without a proof must be checked against their original delivery. */
export function wechatLegacyHtml(body: string) {
  return visibleResourceLinks(articleHtml(body, isWechatImageUrl));
}

/** Visible resource addresses in reading order, without code examples or image URLs. */
export function wechatReadMoreUrls(
  body: string,
  acceptsUrl: (url: URL) => boolean = isWechatResourceUrl,
) {
  const prose = body.replace(
    /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))/g,
    "",
  );
  const html = articleHtml(prose, isWechatImageUrl);
  const urls: string[] = [];
  for (const match of html.matchAll(/<a href="([^"]+)"/g)) {
    try {
      const url = new URL(match[1].replace(/&amp;/g, "&"));
      if (acceptsUrl(url) && !urls.includes(url.href)) urls.push(url.href);
    } catch {
      /* Generated links are validated; ignore any unsupported address. */
    }
  }
  return urls;
}

export function wechatArticleShareUrl(body: string, link: SmzdmResourceLink) {
  const current = link.ownUrl || link.url;
  const key = collectionLinkKey(current);
  const addresses = wechatReadMoreUrls(
    body,
    (url) =>
      collectionShare(url.href) !== null && collectionLinkKey(url.href) === key,
  );
  const withCode = addresses.find((address) => collectionShare(address)?.code);
  const url = new URL(withCode ?? addresses[0] ?? current);
  // An original share's extraction code never belongs to its replacement.
  if (!link.ownUrl && link.code && !collectionShare(url.href)?.code)
    url.searchParams.set(
      link.provider === "guangya" ? "code" : "pwd",
      link.code,
    );
  return url.href;
}

export function wechatReadMoreUrl(body: string) {
  return wechatReadMoreUrls(body)[0] ?? "";
}

export function wechatHtml(
  body: string,
  version = wechatTypesettingVersion,
  readMoreResourceUrl?: string,
  templateId?: WechatTemplateId,
) {
  if (version < 1) return wechatLegacyHtml(body);
  const isResource =
    version >= 9 ? isWechatResourceUrl : isLegacyWechatResourceUrl;
  return visibleResourceLinks(
    typesetWechatHtml(articleHtml(body, isWechatImageUrl), isResource, {
      readMoreUrl:
        version >= 2
          ? (readMoreResourceUrl ??
            wechatReadMoreUrls(body, isResource)[0] ??
            "")
          : "",
      compactLists: version >= 2,
      entryLabels: version >= 3,
      resourceBlocks: version >= 4,
      templateId: version >= 5 ? templateId : undefined,
      templateVersion: version,
      combineShareCodes: version >= 9,
    }),
    isResource,
  );
}
