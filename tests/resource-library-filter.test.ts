import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers";
import { providerIds } from "../shared/providers";
import type { Account, ResourcePage } from "../shared/types";
import { readLibraryView, saveLibraryView } from "../src/library/view-state";
import { migrateResourceCategories } from "../core/resource-category-migration";
import { defaultResourceCategories } from "../shared/resource-categories";

test("合并旧资源分类及自定义选项，保留不明测试条目待分类", async () => {
  const f = await fixture();
  try {
    const examples = [
      { previous: "影视资源", title: "独立制作的电影", category: "影视" },
      { previous: "学习资料", title: "法语阅读练习", category: "学习与考试" },
      { previous: "测试", title: "两人趣味问卷", category: "游戏与互动" },
      { previous: "测试", title: "内容待核对的记录", category: "待分类" },
      { previous: "未分类", title: "已登记的古籍资料", category: "待分类" },
    ];
    for (const [index, entry] of examples.entries()) {
      const resource = await f.add(false, {
        title: entry.title,
        sourceText: `https://pan.quark.cn/s/old-category-${index}`,
      });
      f.app.db.run("UPDATE resources SET category=? WHERE id=?", entry.previous, resource.resourceId);
    }
    f.app.db.setSetting("intake:categories", ["影视资源", "影视", "内部资料"]);
    for (let i = 0; i < 2; i++)
      f.app.db.transaction(() => migrateResourceCategories(f.app.db.db));
    const migrated = f.app.db.all<{ title: string; category: string }>(
      "SELECT title,category FROM resources ORDER BY rowid",
    );
    assert.deepEqual(
      migrated.map(({ title, category }) => ({ title, category })),
      examples.map(({ title, category }) => ({ title, category })),
    );
    const options = f.app.repo.resourceCategories();
    assert.deepEqual(options.filter((category) => category !== "内部资料"), defaultResourceCategories);
    assert.equal(options.at(-1), "待分类");
    assert.ok(options.includes("内部资料"));
    const [film] = f.app.repo.resourcePage({
      query: "", category: "影视资源", accountId: "all", page: 1, pageSize: 25,
    }).items;
    assert.equal(film.title, examples[0].title);
  } finally {
    await f.cleanup();
  }
});

test("网盘筛选作用于全库分页与计数，并可组合分类、账号和搜索", async () => {
  const f = await fixture();
  try {
    const baidu = (await f.app.invoke("account.add", {
      provider: "baidu",
      alias: "百度资料账号",
    })) as Account;
    for (let i = 0; i < 28; i++)
      await f.add(false, {
        title: `办公练习${i}`,
        sourceText: `https://pan.quark.cn/s/provider${i}`,
      });
    const migrated = await f.add(false, {
      title: "听力练习材料",
      sourceText: "https://pan.quark.cn/s/providerbaidu",
      category: "学习资料",
    });
    f.app.db.run(
      "UPDATE resources SET provider='baidu' WHERE id=?",
      migrated.resourceId,
    );
    f.app.db.run(
      "UPDATE copies SET account_id=? WHERE id=?",
      baidu.id,
      migrated.copyId,
    );
    const page = (args: Record<string, unknown>) =>
      f.app.invoke("resource.page", args) as Promise<ResourcePage>;
    assert.equal((await page({})).total, 29);
    const second = await page({ provider: "quark", page: 2 });
    assert.equal(second.total, 28);
    assert.equal(second.page, 2);
    assert.equal(second.items.length, 3);
    assert(second.items.every((r) => r.provider === "quark"));
    const filtered = await page({
      provider: "baidu",
      accountId: baidu.id,
      category: "学习资料",
      query: "听力练习",
      page: 999,
    });
    assert.equal(filtered.total, 1);
    assert.equal(filtered.page, 1);
    assert.equal(filtered.items[0].id, migrated.resourceId);
    const empty = await page({
      provider: "baidu",
      accountId: f.account.id,
      page: 4,
    });
    assert.equal(empty.total, 0);
    assert.equal(empty.page, 1);
    assert.deepEqual(empty.items, []);
    assert.equal(
      (await page({ provider: "quark", query: "听力练习" })).total,
      0,
    );
    for (const provider of providerIds.filter(
      (id) => !["quark", "baidu"].includes(id),
    ))
      assert.equal((await page({ provider })).total, 0, provider);
    await assert.rejects(page({ provider: "unknown" }));
    assert.equal(f.provider.shares, 0);
    assert.equal(f.provider.transfers, 0);
  } finally {
    await f.cleanup();
  }
});

test("资源库按来源、本人分享及补充链接查找，沿用现有筛选", async () => {
  const f = await fixture();
  try {
    const saved = await f.add(false, {
      title: "听力练习材料",
      category: "学习与考试",
      sourceText: "https://pan.quark.cn/s/audio-guide",
    });
    f.app.db.run("UPDATE copies SET share_url=? WHERE id=?", "https://pan.quark.cn/s/audio-own", saved.copyId);
    f.app.db.run(
      "INSERT INTO resource_drive_links(id,resource_id,provider,url,needs_code) VALUES(?,?,'baidu',?,1)",
      "audio-baidu", saved.resourceId, "https://pan.baidu.com/s/1audio-guide",
    );
    for (const query of [
      "https://pan.quark.cn/s/audio-guide?pwd=Bb12",
      `${"分享资料".repeat(60)}\n链接：https://pan.quark.cn/s/audio-own\n提取码：Ab12`,
      "https://yun.baidu.com/share/init?surl=audio-guide&pwd=Xy12",
      "听力练习",
    ]) {
      const result = await f.app.invoke("resource.page", { query, category: "学习与考试", accountId: f.account.id }) as ResourcePage;
      assert.equal(result.total, 1);
      assert.equal(result.items[0]?.id, saved.resourceId);
    }
    for (const args of [
      { query: "https://pan.quark.cn/s/audio-guide-alt" },
      { query: "https://pan.quark.cn/s/audio-own", category: "影视" },
      { query: "https://pan.quark.cn/s/audio-own", provider: "cmcc" },
    ]) {
      assert.equal((await f.app.invoke("resource.page", args) as ResourcePage).total, 0);
    }
    assert.equal(f.provider.transfers + f.provider.shares, 0);
  } finally {
    await f.cleanup();
  }
});

test("网盘筛选偏好兼容旧暂存、校验非法值并按工作空间保存", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const key = "panxu-library-view-v1:/workspace";
  storage.setItem(
    key,
    JSON.stringify({ query: "练习", accountId: "saved", page: 2 }),
  );
  const old = readLibraryView(storage, "/workspace");
  assert.equal(old.provider, "all");
  assert.equal(old.accountId, "saved");
  assert.equal(old.page, 2);
  for (const provider of providerIds) {
    saveLibraryView(storage, "/workspace", { ...old, provider });
    assert.equal(readLibraryView(storage, "/workspace").provider, provider);
  }
  saveLibraryView(storage, "/workspace", { ...old, query: "https://pan.quark.cn/s/owned?pwd=Ab12" });
  assert.equal(readLibraryView(storage, "/workspace").query, "");
  assert.equal(readLibraryView(storage, "/other").provider, "all");
  storage.setItem(key, JSON.stringify({ provider: "unknown" }));
  assert.equal(readLibraryView(storage, "/workspace").provider, "all");
});
