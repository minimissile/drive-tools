export type DataChangeScope = "tieba.discovery" | "tieba.analysis.forumCache" | "weibo.collection";

export function dataChangeChannel(scope?: DataChangeScope) {
  return scope ? `panxu:changed:${scope}` : "panxu:changed";
}

export function dataChangeScope(method: string): DataChangeScope | undefined {
  if (method.startsWith("weibo.collection.")) return "weibo.collection";
  if (method.startsWith("tieba.discovery.")) return "tieba.discovery";
  if (
    method === "tieba.analysis.forumCache" ||
    method === "tieba.analysis.forumCacheControl"
  )
    return "tieba.analysis.forumCache";
}
