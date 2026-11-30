import { parseShare } from "../links";
import { AppError } from "../errors";
import { decodeHtml } from "../zhidao/parsers";
import type { ShareInput } from "../../shared/types";
import {
  telegramSourceUrl,
  telegramWebChatId,
} from "../../shared/telegram-resources";

export const telegramChannelName = /^[a-z][a-z0-9_]{4,31}$/;
export const telegramChannelKey =
  /^(?:[a-z][a-z0-9_]{4,31}|web-[1-9]\d{4,17})$/;

export function normalizeTelegramChannel(value: string) {
  const input = value.trim().toLowerCase();
  const web = /^https:\/\/web\.telegram\.org\/k\/#-([1-9]\d{4,17})$/.exec(
    input,
  )?.[1];
  if (web) return `web-${web}`;
  const channel = input.match(
    /^(?:https:\/\/t\.me\/(?:s\/)?)?@?([a-z][a-z0-9_]{4,31})\/?$/,
  )?.[1];
  if (!channel)
    throw new AppError(
      "TELEGRAM_CHANNEL_INVALID",
      "请输入 Telegram 公开频道地址或 Telegram Web K 频道链接。",
    );
  return channel;
}

export function telegramChannelUrl(channel: string, before?: number) {
  if (!telegramChannelName.test(channel))
    throw new AppError("TELEGRAM_CHANNEL_INVALID", "频道地址无效。");
  const url = new URL(telegramSourceUrl(channel));
  if (before) url.searchParams.set("before", String(before));
  return url.href;
}

interface ChannelItem {
  messageId: number;
  title: string;
  summary: string;
  tags: string[];
  size: string | null;
  publishedAt: string | null;
  share: ShareInput;
}

export interface TelegramChannelPage {
  title: string;
  oldest: number | null;
  newest: number | null;
  before: number | null;
  items: ChannelItem[];
}

export interface TelegramWebSnapshot {
  chatId: string;
  title: string;
  messages: { id: number; text: string; links: string[]; timestamp: number }[];
}

const textOf = (html: string) =>
  decodeHtml(html.replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]*>/g, ""))
    .replace(/\u00a0/g, " ")
    .trim();

const labeled = (body: string, labels: string) =>
  body
    .match(
      new RegExp(
        `(?:^|\\n)\\s*(?:\\p{Extended_Pictographic}\\uFE0F?\\s*)?(?:${labels})[：:]\\s*([^\\n]+)`,
        "u",
      ),
    )?.[1]
    ?.trim();

export function parseTelegramChannelPage(
  html: string,
  channel: string,
): TelegramChannelPage {
  const header = html.match(
    /<[^>]+class="[^"]*\btgme_channel_info_header_title\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|a)>/i,
  )?.[1];
  const posts = [
    ...html.matchAll(/<div\b[^>]*\bdata-post="([a-z0-9_]+)\/(\d+)"[^>]*>/gi),
  ];
  if (!posts.length && !header)
    throw new AppError(
      "TELEGRAM_PAGE_UNAVAILABLE",
      "无法读取公开频道，请检查频道地址或网络。",
    );
  if (posts.some((post) => post[1].toLowerCase() !== channel))
    throw new AppError(
      "TELEGRAM_CHANNEL_MISMATCH",
      "Telegram 返回了其他频道，请核对来源。",
    );
  const ids = posts.map((post) => Number(post[2]));
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 1))
    throw new AppError(
      "TELEGRAM_PAGE_INVALID",
      "公开页消息编号异常，请稍后重试。",
    );
  const oldest = ids.length ? Math.min(...ids) : null;
  const newest = ids.length ? Math.max(...ids) : null;
  const pageNavigation = html.slice(0, posts[0]?.index);
  const cursor =
    pageNavigation.match(/\bdata-before="(\d+)"/)?.[1] ??
    [
      ...pageNavigation.matchAll(
        /<link\b[^>]*\brel="prev"[^>]*\bhref="([^"]+)"/gi,
      ),
    ]
      .map((link) => new URL(decodeHtml(link[1]), "https://t.me"))
      .find(
        (url) =>
          url.origin === "https://t.me" && url.pathname.toLowerCase() === `/s/${channel}`,
      )
      ?.searchParams.get("before");
  const before = Number(cursor ?? 0);
  const items: ChannelItem[] = [];
  for (const [index, post] of posts.entries()) {
    const fragment = html.slice(post.index, posts[index + 1]?.index);
    const content = fragment.match(
      /<div\b[^>]*class="[^"]*\btgme_widget_message_text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    )?.[1];
    if (!content) continue;
    const anchors = [...content.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gi)].map(
      (link) => decodeHtml(link[1]),
    );
    const rawDate = fragment.match(/<time\b[^>]*datetime="([^"]+)"/i)?.[1];
    items.push(
      ...itemsFromMessage(
        ids[index],
        textOf(content),
        anchors,
        rawDate ? Date.parse(rawDate) : NaN,
      ),
    );
  }
  return {
    title: header ? textOf(header).slice(0, 120) : "",
    oldest,
    newest,
    before:
      Number.isSafeInteger(before) && before > 0 && oldest && before <= oldest
        ? before
        : null,
    items,
  };
}

function itemsFromMessage(
  messageId: number,
  body: string,
  anchors: string[],
  date: number,
) {
  const items: ChannelItem[] = [];
  const urls = [
    ...new Set([
      ...anchors,
      ...(body.match(/https?:\/\/[^\s<>"'，。；）)]+/gi) ?? []),
    ]),
  ];
  const shares = new Map<string, ShareInput>();
  for (const url of urls) {
    try {
      const share = parseShare(url);
      if (!shares.has(share.url) || share.code) shares.set(share.url, share);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "INVALID_LINK")
        throw error;
    }
  }
  if (!shares.size) return items;
  const heading =
    labeled(body, "名称|资源名称|标题") ||
    body
      .split("\n")
      .map((line) => line.trim())
      .find(
        (line) =>
          line &&
          !/^(?:https?:|(?:链接|下载|分享|夸克(?:网盘)?|描述|提取码|标签)[：:])/i.test(line),
      );
  const size = labeled(body, "大小|文件大小");
  const tags = [
    ...new Set(
      [...body.matchAll(/(?:^|[\s：:])#([\p{L}\p{N}_-]{1,30})/gu)].map(
        (match) => match[1],
      ),
    ),
  ].slice(0, 12);
  const summary =
    body
      .match(
        /(?:^|\n)\s*(?:描述|简介|说明)[：:]\s*([\s\S]*?)(?=\n\s*(?:https?:|(?:链接|下载|分享|夸克(?:网盘)?)[：:]|[📁🏷⚠📢])|$)/u,
      )?.[1]
      ?.trim() ?? "";
  for (const share of shares.values()) {
    if (!share.code && shares.size === 1)
      share.code =
        body.match(
          /(?:提取码|访问码|密码)\s*[:：]?\s*([a-z0-9]{4,8})\b/i,
        )?.[1] ?? "";
    items.push({
      messageId,
      title: (
        heading?.replace(/\s*https?:\/\/.*$/i, "").trim() ||
        `电报资源 ${messageId} · ${share.shareKey.slice(-6)}`
      ).slice(0, 200),
      summary: summary.slice(0, 3500),
      tags,
      size: size && /\d/.test(size) ? size.slice(0, 40) : null,
      publishedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
      share,
    });
  }
  return items;
}

export function parseTelegramWebSnapshot(
  source: TelegramWebSnapshot,
  channel: string,
): TelegramChannelPage {
  if (source.chatId !== telegramWebChatId(channel))
    throw new AppError(
      "TELEGRAM_CHANNEL_MISMATCH",
      "采集窗口的当前频道与选择的频道不同。",
    );
  const posts = source.messages
    .filter(({ id }) => Number.isSafeInteger(id) && id > 0)
    .sort((a, b) => a.id - b.id)
    .slice(-20);
  if (!posts.length)
    throw new AppError(
      "TELEGRAM_WEB_EMPTY",
      "请在 Telegram 采集窗口打开该频道，等消息加载完成后再采集。",
    );
  return {
    title: source.title.trim().slice(0, 120),
    oldest: posts[0].id,
    newest: posts.at(-1)!.id,
    before: null,
    items: posts.flatMap(({ id, text, links, timestamp }) =>
      itemsFromMessage(id, text, links, timestamp > 0 ? timestamp * 1000 : NaN),
    ),
  };
}

export async function readTelegramPage(
  fetchPage: (url: string, init: RequestInit) => Promise<Response>,
  channel: string,
  before?: number,
) {
  let response: Response;
  try {
    response = await fetchPage(telegramChannelUrl(channel, before), {
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "text/html" },
    });
  } catch {
    throw new AppError(
      "TELEGRAM_NETWORK",
      "连接 Telegram 失败，请检查网络后重试。",
    );
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new AppError(
      "TELEGRAM_HTTP",
      `Telegram 暂时无法读取（HTTP ${response.status}）。`,
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "";
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 2 * 1024 * 1024)
        throw new AppError(
          "TELEGRAM_PAGE_TOO_LARGE",
          "公开页响应过大，请稍后重试。",
        );
      html += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return parseTelegramChannelPage(html + decoder.decode(), channel);
}
