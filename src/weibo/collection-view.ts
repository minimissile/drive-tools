import type { WeiboCollectedLink } from "../../shared/weibo-collection";

export function collectionReadError(error: string) {
  return /UNKNOWN_METHOD|未注册.*操作|不支持此操作/.test(error)
    ? "微博采集后端尚未加载，请点击顶部「应用更新并重启」后重试。"
    : error;
}

export interface CollectedLinkGroup {
  key: string;
  url: string;
  provider: string | null;
  code: string;
  sources: WeiboCollectedLink["source"][];
  occurrences: number;
  observedAt: string;
}

/** Present one copyable link while retaining its distinct collection evidence. */
export function groupCollectedLinks(
  links: readonly WeiboCollectedLink[],
  fallbackAt: string,
): CollectedLinkGroup[] {
  const groups = new Map<
    string,
    { item: CollectedLinkGroup; evidence: Set<string> }
  >();
  for (const link of links) {
    const key = JSON.stringify([link.url, link.code]);
    const observedAt = link.observedAt ?? fallbackAt;
    let group = groups.get(key);
    if (!group) {
      group = {
        item: {
          key,
          url: link.url,
          provider: link.provider,
          code: link.code,
          sources: [],
          occurrences: 0,
          observedAt,
        },
        evidence: new Set(),
      };
      groups.set(key, group);
    }
    if (!group.item.sources.includes(link.source))
      group.item.sources.push(link.source);
    group.evidence.add(JSON.stringify([link.source, link.commentId]));
    group.item.occurrences = group.evidence.size;
    if (observedAt > group.item.observedAt) group.item.observedAt = observedAt;
    group.item.provider ??= link.provider;
  }
  return [...groups.values()].map(({ item }) => item);
}
