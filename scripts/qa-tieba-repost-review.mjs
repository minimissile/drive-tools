import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { checkResourcePost } from "../core/tieba-publishing/policy.ts";
import { formatShareCopyText } from "../shared/share-link-text.ts";
import { devSessionRequest } from "./dev-session-client.mjs";

export async function run({ page, windowId }) {
  const out = `/tmp/panxu-tieba-repost-review/${windowId}`;
  await mkdir(out, { recursive: true });
  const post = {
    id: "123456789",
    title: "图形练习资料",
    url: "https://tieba.baidu.com/p/123456789",
    forum: "学习资料",
  };
  const origin = "https://pan.baidu.com/s/1source";
  const share = {
    resourceId: "qa-resource",
    copyId: "qa-copy",
    title: post.title,
    provider: "baidu",
    url: "https://pan.baidu.com/s/1Owned",
    code: "a1b2",
    accountAlias: "测试网盘",
    resourceRevision: 1,
    shareVersion: 1,
    summary: "练习资料",
    matchedTerms: [],
  };
  const owned = `${share.url}?pwd=${share.code}`;
  const accounts = [
    {
      id: "qa-account",
      uid: "qa-user",
      alias: "测试账号",
      nickname: "测试用户",
      status: "connected",
    },
  ];
  const targets = [
    {
      id: "qa-forum",
      accountId: accounts[0].id,
      uid: accounts[0].uid,
      name: "学习资料",
      followed: true,
    },
  ];
  const snapshot = {
    accounts,
    targets,
    drafts: [],
    logs: { items: [], total: 0, page: 1, pageSize: 25 },
    repostCommentSupported: true,
    followedForumSyncs: [
      { accountId: accounts[0].id, uid: accounts[0].uid, count: 1 },
    ],
  };
  const saves = [];
  await page.exposeFunction("__repostReviewQa", async (method, args) => {
    if (method === "tieba.discovery.snapshot") return null;
    if (method === "tieba.publishing.snapshot") return snapshot;
    if (method === "tieba.publishing.repostResources")
      return [{ url: origin, share }];
    if (method === "tieba.publishing.submit") {
      const draft = snapshot.drafts[0];
      assert.equal(args.version, draft.version);
      assert.equal(draft.status, "ready");
      snapshot.drafts = [
        {
          ...draft,
          status: "uncertain",
          submittedAt: new Date().toISOString(),
          message: "稿件已填入官网。请在原浏览器核对并提交。",
        },
      ];
      return snapshot;
    }
    assert.equal(method, "tieba.publishing.saveRepost");
    saves.push(args);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const draft = {
      ...args,
      id: "qa-draft",
      sourceThreadId: post.id,
      accountId: accounts[0].id,
      resources: [share],
      status: "draft",
      version: saves.length,
      repostImageUrls: args.imageUrls,
      commentBody:
        args.linkPlacement === "comment"
          ? formatShareCopyText(share.url, share.code)
          : undefined,
    };
    try {
      draft.checks = checkResourcePost(draft);
      draft.status = "ready";
      draft.message = "草稿已保存，可直接发布当前版本。";
    } catch (error) {
      draft.message = error.message;
    }
    snapshot.drafts = [draft];
    return snapshot;
  });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const replaced = body.replace(
      /return window\.panxu\.invoke[^;]+;/,
      'return method.startsWith("tieba.publishing.") || method === "tieba.discovery.snapshot" ? window.__repostReviewQa(method, args) : window.panxu.invoke(method, args);',
    );
    assert.notEqual(replaced, body);
    await route.fulfill({
      response,
      body: replaced,
      contentType: "application/javascript",
    });
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(
    async ({ post, origin, share }) => {
      const { dataPath } = await window.panxu.invoke("snapshot");
      const { windowStorage } = await import("/src/storage/window-storage.ts");
      const write = (key, value) =>
        windowStorage.setItem(key, JSON.stringify(value));
      write(`tieba-analysis-mode:${dataPath}`, { mode: "discovery" });
      write(`tieba-traffic-repost-page:${dataPath}`, { post });
      const addedShares = `${share.url}\n提取码：${share.code}`;
      write(`tieba-repost-v1:${dataPath}:${post.id}`, {
        source: {
          title: post.title,
          body: "练习资料",
          forum: post.forum,
          author: "测试作者",
          images: [],
          links: [
            {
              provider: "baidu",
              shareKey: "1source",
              url: origin,
              code: "",
              location: "正文",
            },
          ],
          omittedLinks: 0,
          truncated: false,
          repliesRead: false,
        },
        extraLinks: [],
        excluded: [],
        drives: {},
        title: post.title,
        body: `练习资料\n\n${addedShares}`,
        addedShares,
        accountId: "qa-account",
        targetId: "qa-forum",
        version: null,
        step: 3,
        furthestStep: 4,
        intake: {
          title: post.title,
          category: "其他",
          tags: "",
          summary: "练习资料",
          keywords: null,
        },
      });
    },
    { post, origin, share },
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = async (locator) => {
    await devSessionRequest("dev.session.focus", { id: windowId });
    await locator.click();
  };
  const actionBar = page.getByRole("group", { name: "转帖步骤操作" });
  const next = button("下一步：审阅并发帖");
  try {
    await page.reload();
    await click(next);
    const autoLinks = page.getByLabel("已自动加入正文的本人分享");
    await autoLinks.getByText(owned, { exact: true }).waitFor();
    assert.equal(await button("插入本人分享").count(), 0);
    await click(button("预览帖子"));
    assert.equal(
      (await page.locator(".tieba-repost-preview p").innerText()).split(owned)
        .length - 1,
      1,
    );
    await click(button("保存并检查稿件"));
    await actionBar.getByText("已保存，检查通过。", { exact: true }).waitFor();
    assert.equal(await button("打开官网并填稿").isEnabled(), true);
    assert.ok(saves[0].body.length < 80);
    await page.screenshot({ path: `${out}/short-draft.png` });
    await click(button("返回编辑"));
    const body = page.getByRole("textbox", { name: "转帖正文" });
    await body.fill(`${share.url}?pwd=z9z9`);
    await click(button("保存并检查稿件"));
    await actionBar
      .getByText(/已保存草稿。正文链接或提取码与所选本人分享不一致/)
      .waitFor();
    assert.equal(await button("打开官网并填稿").isDisabled(), true);
    await page
      .getByRole("textbox", { name: "转帖正文" })
      .fill("练习资料，具体题目和答案以网盘中所列为准。");
    await click(button("保存并检查稿件"));
    await actionBar.getByText("已保存，检查通过。", { exact: true }).waitFor();
    assert.equal(await button("打开官网并填稿").isEnabled(), true);
    assert.equal(saves[2].body.split(owned).length - 1, 1);
    assert.doesNotMatch(saves[2].body, /提取码：/);
    await page.reload();
    await actionBar.getByText("已保存，检查通过。", { exact: true }).waitFor();
    await click(button("上一步：选择账号与贴吧"));
    await click(page.getByRole("combobox", { name: "链接挂载方式" }));
    await click(page.getByRole("option", { name: "评论", exact: true }));
    await click(next);
    await page.getByText(owned, { exact: true }).waitFor();
    await click(button("保存并检查稿件"));
    await actionBar.getByText("已保存，检查通过。", { exact: true }).waitFor();
    assert.equal(saves[3].linkPlacement, "comment");
    assert.ok(!saves[3].body.includes(owned));
    await click(button("打开官网并填稿"));
    await page
      .getByText("稿件已填入官网。请在原浏览器核对并提交。", { exact: true })
      .waitFor();
    assert.equal(await button("核对发布结果").isEnabled(), true);
    assert.deepEqual(errors, []);
    return { out, saves: saves.length, realSubmissions: 0 };
  } catch (error) {
    await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
    throw error;
  }
}
