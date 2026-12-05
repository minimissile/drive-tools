import type {
  WeiboCollectedLink,
  WeiboCollectedPost,
  WeiboCollectionMetric,
} from "../../shared/weibo-collection";
import { AppError } from "../errors";
import { parseShare } from "../links";

type Row = Record<string, any>;
const row = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const string = (v: unknown, max = 20_000) =>
  typeof v === "string" ? v.slice(0, max) : "";
const identifier = (v: unknown) =>
  typeof v === "string" && /^[1-9]\d{0,23}$/.test(v)
    ? v
    : typeof v === "number" && Number.isSafeInteger(v) && v > 0
      ? String(v)
      : "";

function decode(value: string) {
  return value.replace(
    /&(?:amp|quot|apos|lt|gt|nbsp|#\d+|#x[0-9a-f]+);/gi,
    (entity) => {
      const named: Record<string, string> = {
        "&amp;": "&",
        "&quot;": '"',
        "&apos;": "'",
        "&lt;": "<",
        "&gt;": ">",
        "&nbsp;": " ",
      };
      if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
      const n = entity.toLowerCase().startsWith("&#x")
        ? parseInt(entity.slice(3, -1), 16)
        : Number(entity.slice(2, -1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    },
  );
}
export const collectionText = (value: unknown) =>
  decode(
    string(value, 200_000)
      .replace(/<br\s*\/?\s*>|<\/(?:p|div)>/gi, "\n")
      .replace(/<[^>]*>/g, ""),
  ).trim();

export function collectionMetric(value: unknown): WeiboCollectionMetric {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return { value, display: String(value) };
  if (typeof value === "string") {
    const display = value.trim().slice(0, 40);
    if (/^\d+(?:,\d{3})*$/.test(display)) {
      const number = Number(display.replaceAll(",", ""));
      if (Number.isSafeInteger(number)) return { value: number, display };
    }
    if (/^\d+(?:\.\d+)?\s*[万亿]?\+?$/.test(display))
      return { value: null, display };
  }
  return { value: null, display: null };
}

function unwrap(raw: string) {
  try {
    let url = new URL(decode(raw));
    for (let i = 0; i < 3; i++) {
      if (
        !["weibo.cn", "weibo.com", "www.weibo.com"].includes(url.hostname) ||
        !["/sinaurl", "/sinaurl/"].includes(url.pathname)
      )
        break;
      const target = url.searchParams.get("u") || url.searchParams.get("url");
      if (!target) break;
      url = new URL(target);
    }
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      url.port
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export function collectionLinks(
  html: string,
  metadata: unknown,
  source: WeiboCollectedLink["source"],
  commentId: string | null = null,
): WeiboCollectedLink[] {
  const raw = [
    ...new Set(decode(html).match(/https?:\/\/[^\s<>"'，。；）)]+/gi) ?? []),
  ];
  for (const item of list(metadata)) {
    const itemRow = row(item),
      short = string(itemRow.short_url, 2000),
      long = string(itemRow.long_url, 2000);
    if (short && long && decode(html).includes(short)) raw.push(long);
  }
  const found = new Map<string, WeiboCollectedLink>();
  for (const candidate of raw) {
    const url = unwrap(candidate);
    if (!url) continue;
    try {
      // Only a single share can inherit a separate extraction code from this text.
      const share = parseShare(url.href, "");
      const code =
        share.code ||
        (raw.length === 1
          ? (collectionText(html).match(
              /(?:提取码|访问码)\s*[:：]?\s*([a-zA-Z0-9]{4,8})/,
            )?.[1] ?? "")
          : "");
      found.set(share.url, {
        url: share.url,
        provider: share.provider,
        code,
        source,
        commentId,
        resolved: true,
      });
    } catch {
      if (url.hostname === "t.cn" && /^\/[A-Za-z0-9]+\/?$/.test(url.pathname))
        found.set(url.href, {
          url: url.href,
          provider: null,
          code: "",
          source,
          commentId,
          resolved: false,
        });
    }
  }
  // URL metadata provides an exact mapping; omit the now-resolved short entry.
  for (const item of list(metadata)) {
    const r = row(item),
      long = unwrap(string(r.long_url)),
      short = unwrap(string(r.short_url));
    if (!long || !short || !decode(html).includes(short.href)) continue;
    try {
      if (found.has(parseShare(long.href).url)) found.delete(short.href);
    } catch {
      /* Not a supported drive link. */
    }
  }
  return [...found.values()].slice(0, 100);
}

export function collectionPayload(value: unknown): Row {
  const data = row(value);
  if (data.ok !== 1 && data.ok !== true) {
    if (
      data.ok === 0 &&
      /^(这里还没有内容|暂无微博|暂无评论|暂无数据|没有找到)/.test(
        string(data.msg, 100),
      )
    )
      return { ok: 1, data: { cards: [], data: [], max_id: 0 } };
    throw new AppError(
      "WEIBO_COLLECTION_RESPONSE",
      "微博暂未提供数据，请检查所选账号登录、网络或安全验证后继续；已保存的结果不受影响。",
    );
  }
  return data;
}

export function parseCollectedPost(
  value: unknown,
  at: string,
): WeiboCollectedPost {
  const raw = row(value),
    user = row(raw.user);
  const id = identifier(raw.idstr) || identifier(raw.id) || identifier(raw.mid);
  const authorId = identifier(user.idstr) || identifier(user.id);
  const bid = string(raw.bid || raw.mblogid, 24);
  const fullText =
    row(raw.longText).longTextContent || row(raw.longText).longTextContent_raw;
  const originalHtml = fullText || raw.text;
  const html = string(originalHtml, 200_000);
  if (!id || !authorId || !html || !/^[A-Za-z0-9]{5,24}$/.test(bid))
    throw new AppError(
      "WEIBO_COLLECTION_FORMAT",
      "微博数据缺少可核对的帖子、作者或正文，已跳过，未保存成有效结果。",
    );
  const display = string(raw.created_at, 100),
    date = Date.parse(display);
  const publishedAt =
    Number.isFinite(date) && /\d{4}/.test(display)
      ? new Date(date).toISOString()
      : null;
  const pictureRows = Array.isArray(raw.pics)
    ? raw.pics
    : Object.values(row(raw.pic_infos));
  const images = pictureRows
    .map((v) => string(row(row(v).large).url || row(v).url, 3000))
    .filter((v) => {
      try {
        const url = new URL(v);
        return (
          url.protocol === "https:" && /(^|\.)sinaimg\.cn$/.test(url.hostname)
        );
      } catch {
        return false;
      }
    })
    .slice(0, 18);
  const text = collectionText(html);
  return {
    id,
    bid,
    url: `https://weibo.com/${authorId}/${bid}`,
    authorId,
    author: collectionText(user.screen_name).slice(0, 100),
    text,
    publishedAt,
    publishedDisplay: display,
    topics: [...new Set(text.match(/#[^#\n]{1,100}#/g) ?? [])].slice(0, 30),
    images,
    metrics: {
      reads: collectionMetric(raw.reads_count ?? raw.read_count),
      likes: collectionMetric(raw.attitudes_count),
      comments: collectionMetric(raw.comments_count),
      reposts: collectionMetric(raw.reposts_count),
    },
    links: collectionLinks(html, raw.url_struct, "body"),
    commentScope: "notRequested",
    commentCount: 0,
    commentsCheckedAt: null,
    warnings: [
      ...(raw.isLongText && !fullText
        ? ["正文可能包含未展开的长文，请回原帖核对。"]
        : []),
      ...(typeof originalHtml === "string" && originalHtml.length > 200_000
        ? ["正文超过本次采集长度上限，已保留前 200000 字符，请回原帖查看全文。"]
        : []),
    ],
    collectedAt: at,
    firstSeenAt: at,
  };
}

export function collectionCards(value: unknown): unknown[] {
  const data = row(collectionPayload(value).data);
  if (!Array.isArray(data.cards))
    throw new AppError(
      "WEIBO_COLLECTION_FORMAT",
      "微博列表结构已变化，未将本次响应当作空结果。",
    );
  const result: unknown[] = [];
  const walk = (cards: unknown[], depth: number) => {
    if (depth > 5) return;
    for (const value of cards.slice(0, 200)) {
      const card = row(value);
      if (card.mblog) result.push(card.mblog);
      if (Array.isArray(card.card_group)) walk(card.card_group, depth + 1);
    }
  };
  walk(data.cards, 0);
  return result;
}

export function collectionComments(value: unknown, authorId: string) {
  const data = row(collectionPayload(value).data);
  if (!Array.isArray(data.data))
    throw new AppError(
      "WEIBO_COLLECTION_FORMAT",
      "微博评论结构已变化，未将本次响应当作完整评论。",
    );
  const ids = new Set<string>();
  const links: WeiboCollectedLink[] = [];
  const walk = (values: unknown[], depth: number) => {
    for (const v of values.slice(0, 200)) {
      const r = row(v),
        id = identifier(r.idstr) || identifier(r.id);
      if (!id) continue;
      ids.add(id);
      links.push(
        ...collectionLinks(
          string(r.text),
          r.url_struct,
          (identifier(row(r.user).idstr) || identifier(row(r.user).id)) ===
            authorId
            ? "authorComment"
            : "comment",
          id,
        ),
      );
      if (depth < 2) walk(list(r.comments), depth + 1);
    }
  };
  walk(data.data, 0);
  const cursor =
    data.max_id === 0 || data.max_id === "0" ? "" : identifier(data.max_id);
  const exhausted = data.max_id === 0 || data.max_id === "0";
  return {
    links,
    count: ids.size,
    ids: [...ids],
    cursor,
    cursorType: Number.isSafeInteger(data.max_id_type) ? data.max_id_type : 0,
    exhausted,
  };
}
