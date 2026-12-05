import { fixture } from "./helpers";
import { WeiboCollection } from "../core/weibo/collection";
import { WeiboDiscovery } from "../core/weibo/discovery";
import type { AppPorts } from "../core/ports";
import type { WebsiteAccountView } from "../shared/website-accounts";

export function collectionPost(index = 0, patch: Record<string, unknown> = {}) {
  return {
    id: String(5371978517055667n + BigInt(index)),
    bid: index ? `RucuntX${index}` : "RucuntBv5",
    user: { id: "7700761013", screen_name: "资料目录分享" },
    text: `#资料整理# 学习资料 ${index + 1}<br>https://pan.quark.cn/s/abc${index} 提取码：a123`,
    created_at: "Thu Dec 03 09:55:48 +0800 2026",
    attitudes_count: 80 + index,
    comments_count: 21,
    reposts_count: 0,
    page_info: { type: "search_topic", content1: "0讨论 0阅读" },
    ...patch,
  };
}
export async function collectionFixture(
  reader?: NonNullable<AppPorts["weiboCollection"]>["read"],
) {
  const requests: unknown[] = [];
  let read =
    reader ??
    (async (_account, request) =>
      request.kind === "comments"
        ? { ok: 1, data: { data: [], max_id: 0 } }
        : request.kind === "detail"
          ? { ok: 1, data: collectionPost() }
          : { ok: 1, data: { cards: [{ mblog: collectionPost() }] } });
  const f = await fixture(
    {},
    {
      weiboCollection: {
        read: async (account, request, signal) => {
          requests.push(request);
          return read(account, request, signal);
        },
      },
      websiteSessions: {
        isOpen: () => false,
        login: async () => {},
        clear: async () => {},
        invalidate: async () => {},
        status: async () => ({
          hasSession: true,
          uid: "1234567890",
          nickname: "本人资源分享号",
          windowOpen: false,
          checkedAt: new Date().toISOString(),
          error: null,
        }),
        verify: async () => ({
          hasSession: true,
          uid: "1234567890",
          nickname: "本人资源分享号",
          windowOpen: false,
          checkedAt: new Date().toISOString(),
          error: null,
        }),
      },
    },
  );
  const account = (await f.app.invoke("websiteAccounts.add", {
    provider: "weibo",
    alias: "本人资源分享号",
  })) as WebsiteAccountView;
  await f.app.invoke("websiteAccounts.check", { id: account.id });
  const collection = new WeiboCollection({
    db: f.app.db,
    accounts: f.app.websiteAccounts,
    ports: f.ports,
    changed: () => {},
    requestGapMs: 0,
  });
  const discovery = new WeiboDiscovery({
    db: f.app.db,
    collection,
    accounts: f.app.websiteAccounts,
    changed: () => {},
    batchDelayMs: 0,
  });
  return {
    ...f,
    collection,
    discovery,
    account,
    requests,
    setReader(next: typeof read) {
      read = next;
    },
    async cleanup() {
      discovery.close();
      await discovery.settled();
      collection.close();
      await collection.settled();
      await f.cleanup();
    },
  };
}
