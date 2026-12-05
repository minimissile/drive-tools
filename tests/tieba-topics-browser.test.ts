import { pageLedger, pageTarget } from "../core/browser-page-lifecycle";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, type APIResponse, type Browser, type Page } from "playwright-core";
import { tiebaTopicPublisher } from "../core/tieba/topic-browser";
import { openTiebaTemporaryPage } from "../core/tieba/browser-tabs";
import { hasBrowserPageDraft, withBrowserPageOperation } from "../core/browser-page-operation";
import { tiebaHomeFixture } from "./tieba-autocare-browser-fixture";
import type { TiebaTopicPayload } from "../core/tieba/topic-types";
import type { WebsiteAccount } from "../shared/website-accounts";
import {
  topicUnknown,
  topicText,
  tiebaTopicPageScript,
  type TiebaTopicPageSnapshot,
} from "../core/tieba/topic-page";
const body =
  "整理本地资料时，可以先列出最常使用的三个场景，再按照场景建立少量主目录。每份文件保留一个位置，用标签区分类型，避免同一文件复制多份。每周检查收件目录，把临时文件归档。记录一次实际查找所需时间，再根据结果调整目录。";
const title = "整理资料目录的几个步骤";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL0sAAAAASUVORK5CYII=",
  "base64",
);
const payload = (images = false): TiebaTopicPayload => ({
  forumId: "100",
  forumName: "整理资料",
  title,
  body,
  images: images
    ? [
        {
          name: "资料截图.png",
          mime: "image/png",
          bytes: png,
          sha256: createHash("sha256").update(png).digest("hex"),
        },
      ]
    : [],
});
const account: WebsiteAccount = {
  id: "web_topic_fixture",
  provider: "tieba",
  alias: "主题fixture",
  uid: "111",
  status: "connected",
  createdAt: "2026-11-07T00:00:00Z",
  updatedAt: "2026-11-07T00:00:00Z",
};

test("转帖在保留的有头标签填入图文，手动提交后核对官网首帖", async () => {
  const f = await fixture("success", { images: true });
  try {
    const startedAt = new Date().toISOString();
    const images: { sha256: string; url: string }[] = [];
    await f.adapter.prepareRepost!(
      account,
      "111",
      f.p,
      async (uploaded = []) => {
        images.push(...uploaded);
      },
    );
    const tab = f.context
      .pages()
      .find((page) => new URL(page.url()).pathname === "/f")!;
    assert.ok(tab);
    assert.equal(await tab.locator('[name="title"]').inputValue(), f.p.title);
    assert.equal(await tab.locator("#ueditor_replace img").count(), 1);
    assert.equal(f.counts.uploads, 1);
    assert.equal(f.counts.submissions, 0);
    await f.adapter.openRepost!(account, "111", f.p);
    assert.equal(
      f.context.pages().filter((page) => new URL(page.url()).pathname === "/f")
        .length,
      1,
    );
    assert.equal(f.old.isClosed(), false);
    await tab.getByText("发表", { exact: true }).click();
    await tab.waitForURL("https://tieba.baidu.com/p/1000");
    const evidence = { ...f.p, images };
    const receipt = await f.adapter.reconcileRepost!(
      account,
      "111",
      evidence,
      startedAt,
    );
    assert.equal(receipt.status, "verified");
    const byAddress = await f.adapter.reconcileRepost!(
      account,
      "111",
      evidence,
      startedAt,
      null,
      "1000",
    );
    assert.equal(byAddress.threadId, receipt.threadId);
    assert.deepEqual(receipt.images, images);
    assert.equal(images[0]?.sha256, f.p.images[0].sha256);
    assert.equal(f.counts.submissions, 1);
    assert.equal(tab.isClosed(), false);
  } finally {
    await f.context.close();
  }
});

test("新版官网编辑器只选择图片控件，填稿后等待用户发布", async () => {
  const f = await fixture("success", { images: true, modernComposer: true });
  try {
    let uploaded: { sha256: string; url: string }[] = [];
    await f.adapter.prepareRepost!(account, "111", f.p, async (images = []) => {
      uploaded = images;
    });
    const editor = f.context
      .pages()
      .find((page) => new URL(page.url()).pathname === "/f");
    assert.ok(editor);
    assert.equal(await editor.locator(".image-post img").count(), 1);
    assert.equal(uploaded[0]?.sha256, f.p.images[0].sha256);
    assert.equal(f.counts.uploads, 1);
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});

test("自动转帖提交官网弹窗底栏，遇到验证码等待原提交", async () => {
  const f = await fixture("success", {
    modernComposer: true, modernThread: true, editorIdentity: "alias", repostCaptcha: true,
  });
  try {
    const opened: Page[] = [];
    f.context.on("page", (page) => opened.push(page));
    let checkedAt = "";
    const waits: boolean[] = [];
    let detected!: () => void;
    const verificationDetected = new Promise<void>((resolve) => { detected = resolve; });
    const publishing = f.adapter.prepareRepost!(account, "111", f.p, async () => {
      assert.equal(f.counts.submissions, 0);
      assert.equal(checkedAt, "");
      checkedAt = new Date().toISOString();
    }, (waiting) => {
      waits.push(waiting);
      if (waiting) detected();
    });
    await Promise.race([verificationDetected, publishing]);
    assert.deepEqual(waits, [true]);
    assert.ok(checkedAt);
    assert.equal(f.counts.submissions, 0);
    const page = f.context.pages().find((tab) => new URL(tab.url()).pathname === "/f")!;
    assert.deepEqual(opened, [page]);
    assert.deepEqual(f.context.pages(), [f.old, page]);
    await page.getByRole("button", { name: "完成模拟验证" }).click();
    await publishing;
    assert.deepEqual(waits, [true, false]);
    assert.equal(f.counts.submissions, 1);
    const receipt = await f.adapter.reconcileRepost!(account, "111", { ...f.p, images: [] }, checkedAt);
    assert.equal(receipt.status, "verified");
    assert.equal(opened.length, 1, "主帖核对复用标签");
    const comment = {
      threadId: receipt.threadId!,
      topic: { ...f.p, images: [] },
      body: "https://pan.baidu.com/s/1Fixture?pwd=a1b2",
    };
    await f.adapter.prepareRepostComment!(account, "111", comment, {
      beforeClick: async () => assert.equal(f.comments, 0),
      verification: () => assert.fail("只给主帖模拟验证码"),
    });
    assert.equal(opened.length, 1, "首评发布复用标签");
    assert.equal(await hasBrowserPageDraft(page), false, "评论提交后编辑器已清空");
    assert.equal((await f.adapter.reconcileRepostComment!(account, "111", comment))?.postId, "10002");
    assert.equal(f.comments, 1);
    assert.equal(opened.length, 1, "首评核对复用标签");
    assert.deepEqual(f.context.pages(), [f.old, page]);
  } finally {
    await f.context.close();
  }
});

test("自动转帖首次进入目标贴吧即为旧版，同一标签核实主帖与首评", async () => {
  const f = await fixture("success", {
    modernComposer: true, legacyRepost: "switch", commentEditor: true, editorIdentity: "alias",
  });
  try {
    const opened: Page[] = [];
    f.context.on("page", (page) => opened.push(page));
    let at = "";
    const noVerification = () => assert.fail("无验证码");
    await f.adapter.prepareRepost!(account, "111", f.p, async () => {
      assert.equal(f.switches, 1);
      assert.equal(f.forumVersions[0], "legacy");
      assert.equal(f.counts.submissions, 0);
      at = new Date().toISOString();
    }, noVerification);
    assert.equal(opened.length, 1, "旧版发帖复用标签");
    const topic = { ...f.p, images: [] };
    const receipt = await f.adapter.reconcileRepost!(account, "111", topic, at);
    assert.equal(receipt.status, "verified");
    assert.equal(opened.length, 1, "旧版主帖核对复用标签");
    const comment = { topic, threadId: receipt.threadId!, body: "https://pan.baidu.com/s/1Fixture?pwd=a1b2" };
    await f.adapter.prepareRepostComment!(account, "111", comment, {
      beforeClick: async () => assert.equal(f.comments, 0),
      verification: noVerification,
    });
    assert.equal(opened.length, 1, "旧版首评发布复用标签");
    assert.equal(await hasBrowserPageDraft(opened[0]), false, "旧版评论提交后编辑器已清空");
    assert.equal((await f.adapter.reconcileRepostComment!(account, "111", comment))?.postId, "10002");
    assert.equal(f.counts.submissions, 1);
    assert.equal(f.comments, 1);
    assert.equal(opened.length, 1);
    assert.deepEqual(f.context.pages(), [f.old, opened[0]]);
  } finally {
    await f.context.close();
  }
});

test("重试转帖时在原标签重新以旧版打开已有的新版贴吧", async () => {
  const f = await fixture("success", { modernComposer: true, legacyRepost: "switch" });
  try {
    await f.adapter.openRepost!(account, "111", f.p);
    const page = f.context.pages().find((p) => p !== f.old);
    assert.ok(page);
    await f.adapter.prepareRepost!(account, "111", f.p, async () => {
      assert.deepEqual(f.forumVersions.slice(0, 2), ["modern", "legacy"]);
      assert.deepEqual(f.context.pages(), [f.old, page]);
    }, () => assert.fail("无验证码"));
    assert.equal(f.switches, 1);
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.context.close();
  }
});

test("旧版转帖保留占用的草稿标签，在新标签插图发表并核对首评", async () => {
  const f = await fixture("success", { images: true, insertImageDialog: "inline", legacyRepost: "switch", commentEditor: true });
  try {
    await f.adapter.openRepost!(account, "111", f.p);
    const occupied = f.context.pages().find((page) => page !== f.old)!;
    await occupied.locator('[name="title"]').fill("未提交的手工标题");
    await occupied.locator("#ueditor_replace").fill("未提交的手工正文");
    let submittedAt = "";
    const noVerification = () => assert.fail("无验证码");
    await f.adapter.prepareRepost!(account, "111", f.p, async (images, inserted) => {
      assert.equal(f.context.pages().length, 3);
      assert.equal(f.counts.submissions, 0);
      assert.deepEqual(images, []);
      assert.equal(inserted, 1);
      const editor = f.context.pages().find((page) => page !== occupied && page !== f.old)!;
      assert.match(await editor.locator("#ueditor_replace img").getAttribute("src") ?? "", /^data:image\/png/u);
      submittedAt = new Date().toISOString();
    }, noVerification);
    const topic = { ...f.p, images: [], imagePolicy: "inserted" as const };
    const receipt = await f.adapter.reconcileRepost!(account, "111", topic, submittedAt);
    assert.equal(receipt.status, "verified");
    assert.deepEqual(receipt.images, []);
    const comment = { topic, threadId: receipt.threadId!, body: "https://pan.baidu.com/s/1Fixture?pwd=a1b2" };
    await f.adapter.prepareRepostComment!(account, "111", comment, {
      beforeClick: async () => assert.equal(f.comments, 0),
      verification: noVerification,
    });
    assert.equal((await f.adapter.reconcileRepostComment!(account, "111", comment))?.postId, "10002");
    assert.equal(await occupied.locator('[name="title"]').inputValue(), "未提交的手工标题");
    assert.equal(await occupied.locator("#ueditor_replace").innerText(), "未提交的手工正文");
    assert.equal(f.counts.submissions, 1);
    assert.equal(f.comments, 1);
  } finally {
    await f.context.close();
  }
});

test("旧版转帖遇到占用草稿且达到贴吧标签上限时保留原页", async () => {
  const f = await fixture("occupied", { legacyRepost: "switch" });
  try {
    await f.adapter.openRepost!(account, "111", f.p);
    const occupied = f.context.pages().find((page) => page !== f.old)!;
    for (const name of ["资料甲", "资料乙", "资料丙"]) {
      const other = await f.context.newPage();
      await other.goto("https://tieba.baidu.com/f?kw=" + encodeURIComponent(name));
    }
    await assert.rejects(f.adapter.prepareRepost!(account, "111", f.p,
      async () => assert.fail("标签满时不得提交"), () => assert.fail("无验证码")), {
      code: "TIEBA_BROWSER_PAGE_LIMIT",
    });
    assert.equal(f.context.pages().length, 5);
    assert.equal(await occupied.locator('[name="title"]').inputValue(), "官网旧草稿");
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});

test("旧版贴吧标签满时清理只有搜索词的阅读页并保留草稿", async () => {
  const f = await fixture("success", { legacyRepost: "switch", images: true, insertImageDialog: "inline" });
  try {
    await f.adapter.openRepost!(account, "111", f.p);
    const occupied = f.context.pages().find((page) => page !== f.old)!;
    await occupied.locator("#ueditor_replace").fill("保留原稿");
    const idle = await f.context.newPage();
    await idle.goto("https://tieba.baidu.com/f?kw=资料甲");
    await idle.evaluate(() => {
      const header = document.createElement("form");
      header.id = "tb_header_search_form";
      header.innerHTML = '<input id="wd1" name="kw1">';
      document.body.prepend(header);
      header.querySelector("input")!.value = "资料甲";
    });
    const otherDrafts = [];
    for (const name of ["资料乙", "资料丙"]) {
      const page = await f.context.newPage();
      await page.goto("https://tieba.baidu.com/f?kw=" + encodeURIComponent(name));
      await page.locator('[name="title"]').fill(name);
      otherDrafts.push({ page, name });
    }
    const adapter = tiebaTopicPublisher((_account, action) =>
      withBrowserPageOperation(f.context, () => action(f.context), () => true, true),
      { preferLegacyRepost: true, pageTimeoutMs: 1000, resultTimeoutMs: 800 },
    );
    await adapter.prepareRepost!(account, "111", f.p, async (_, inserted) => {
      assert.equal(inserted, 1);
      assert.ok(idle.isClosed());
      assert.equal(f.counts.submissions, 0);
    }, () => assert.fail("无验证码"));
    assert.equal(f.context.pages().length, 5);
    assert.equal(await occupied.locator("#ueditor_replace").innerText(), "保留原稿");
    for (const { page, name } of otherDrafts)
      assert.equal(await page.locator('[name="title"]').inputValue(), name);
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.context.close();
  }
});

test("旧版新发布标签也恢复官网草稿时只尝试一次且不提交", async () => {
  const f = await fixture("occupied", { legacyRepost: "switch" });
  try {
    await f.adapter.openRepost!(account, "111", f.p);
    await assert.rejects(f.adapter.prepareRepost!(account, "111", f.p,
      async () => assert.fail("官网草稿仍在时不得提交"), () => assert.fail("无验证码")), {
      code: "TIEBA_TOPIC_EDITOR_OCCUPIED",
    });
    const pages = f.context.pages().filter((page) => page !== f.old);
    assert.equal(pages.length, 2);
    for (const page of pages)
      assert.equal(await page.locator('[name="title"]').inputValue(), "官网旧草稿");
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});

test("官网未确认或未加载旧版时保留稿件，提示发布限额时停止且不重发", async () => {
  for (const legacyRepost of ["rejected", "ignored", "limit"] as const) {
    const f = await fixture("success", { modernComposer: true, legacyRepost });
    try {
      let checkpoints = 0;
      await assert.rejects(f.adapter.prepareRepost!(account, "111", f.p, async () => {
        checkpoints++;
      }, () => assert.fail("无验证码")), {
        code: legacyRepost === "limit" ? "TIEBA_RATE_LIMITED" : "TIEBA_REPOST_LEGACY",
      }, legacyRepost);
      if (legacyRepost === "rejected") assert.deepEqual(f.forumVersions, []);
      assert.equal(f.counts.submissions, legacyRepost === "limit" ? 1 : 0);
      assert.equal(checkpoints, f.counts.submissions);
    } finally {
      await f.context.close();
    }
  }
});

test("主帖正文里的网盘卡片与配图分别核对，匹配后自动发布一次", async () => {
  const f = await fixture("success", { modernComposer: true, topicLinkCard: true, images: true });
  try {
    const address = "https://pan.baidu.com/s/1Fixture?pwd=a1b2";
    const prose = "电子版有 TXT 和 EPUB，另有合集，一共 25 本。";
    f.p.body = `${prose}\n\n${address}`;
    let checkpoints = 0;
    await f.adapter.prepareRepost!(account, "111", f.p, async (images = []) => {
      const editor = f.context.pages().find((page) => new URL(page.url()).pathname === "/f")!
        .locator('.image-post [data-placeholder*="请输入正文"]');
      assert.equal(await editor.locator(".editor-blot-link").getAttribute("data-url"), address);
      assert.match(await editor.innerText(), /一共 25 本。/);
      assert.equal(images.length, 1);
      assert.equal(f.counts.submissions, 0);
      checkpoints++;
    }, () => assert.fail("无验证码"));
    assert.equal(checkpoints, 1);
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.context.close();
  }
});

test("恢复与稿件完全吻合的旧卡片错位，保留用户自行修改的草稿", async () => {
  const f = await fixture("success", { modernComposer: true, topicLinkCard: true });
  try {
    const address = "https://pan.baidu.com/s/1Fixture?pwd=a1b2";
    const prose = "电子版有 TXT 和 EPUB，另有合集，一共 25 本。";
    f.p.body = `${prose}\n\n${address}`;
    await f.adapter.openRepost!(account, "111", f.p);
    const page = f.context.pages().find((page) => new URL(page.url()).pathname === "/f")!;
    await page.locator(".forum-operate .publish").click();
    const editor = page.locator('.image-post [data-placeholder*="请输入正文"]');
    await page.locator('.image-post [data-placeholder*="输入贴子标题"]').fill(f.p.title);
    const populate = (tail: string) => editor.evaluate((root, { head, address, tail }) => {
      root.innerHTML = '<p></p><p><br></p><p><a class="blot-link"><span class="editor-blot-link">网盘链接</span></a></p>';
      root.firstElementChild!.textContent = head;
      root.querySelector(".editor-blot-link")!.setAttribute("data-url", address);
      root.lastElementChild!.append(tail);
    }, { head: prose.slice(0, -2), address, tail });
    await populate("这是我改的部分");
    await assert.rejects(
      f.adapter.prepareRepost!(account, "111", f.p, async () => assert.fail("不得覆盖用户草稿")),
      /官网已有不同内容/,
    );
    assert.match(await editor.innerText(), /这是我改的部分/);
    await populate(prose.slice(-2) + address.slice(-2));
    await f.adapter.prepareRepost!(account, "111", f.p, async () => {});
    assert.match(await editor.innerText(), /一共 25 本。/);
    assert.equal(await editor.locator(".editor-blot-link").getAttribute("data-url"), address);
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});

test("自动链接评论识别编辑器里的网盘链接卡片并核对发布回执", async () => {
  const f = await fixture("success", { modernThread: true, replyLinkCard: "exact" });
  try {
    const comment = {
      threadId: "1000",
      topic: { ...f.p, images: [] },
      body: "https://pan.baidu.com/s/1Fixture?pwd=a1b2",
    };
    let checkpoints = 0;
    await f.adapter.prepareRepostComment!(account, "111", comment, {
      beforeClick: async () => {
        assert.equal(f.comments, 0);
        const editor = f.context.pages().find(
          (page) => new URL(page.url()).pathname === "/p/1000",
        )!.locator(".ql-editor");
        assert.equal(await editor.innerText(), "网盘链接");
        checkpoints++;
      },
      verification: () => assert.fail("无验证码"),
    });
    const receipt = await f.adapter.reconcileRepostComment!(account, "111", comment);
    assert.equal(receipt?.status, "verified");
    assert.equal(receipt?.postId, "10002");
    await f.adapter.prepareRepostComment!(account, "111", comment, {
      beforeClick: async () => assert.fail("已匹配评论不得再次提交"),
      verification: () => assert.fail("无验证码"),
    });
    assert.equal(checkpoints, 1);
    assert.equal(f.comments, 1);
  } finally {
    await f.context.close();
  }
});

test("评论卡片显示同一标签但提取码变了，禁止提交", async () => {
  const f = await fixture("success", { modernThread: true, replyLinkCard: "wrong-code" });
  try {
    await assert.rejects(
      f.adapter.prepareRepostComment!(account, "111", {
        threadId: "1000",
        topic: { ...f.p, images: [] },
        body: "https://pan.baidu.com/s/1Fixture?pwd=a1b2",
      }, {
        beforeClick: async () => assert.fail("提取码不一致时不得提交"),
        verification: () => assert.fail("无验证码"),
      }),
      /评论内容或网盘链接发生变化/,
    );
    assert.equal(f.comments, 0);
  } finally {
    await f.context.close();
  }
});
test("转帖用目标贴吧的真实页面请求核实开放 UID，返回官网复用发帖标签", async () => {
  const f = await fixture("success", {
    modernComposer: true,
    editorIdentity: "alias",
  });
  try {
    let opened = 0;
    f.context.on("page", () => opened++);
    await f.adapter.prepareRepost!(account, "111", f.p, async () => {});
    const editor = f.context
      .pages()
      .find((page) => new URL(page.url()).pathname === "/f");
    assert.ok(editor);
    assert.equal(
      await editor.locator('[data-placeholder*="输入贴子标题"]').innerText(),
      f.p.title,
    );
    await f.adapter.openRepost!(account, "111", f.p);
    assert.equal(opened, 1);
    assert.deepEqual(f.context.pages(), [f.old, editor]);
    assert.equal(f.identityRequests.filter(({ path }) => path === "/f/user/json_userinfo").length, 2);
    assert.equal(f.identityRequests.filter(({ path }) => path === "/c/f/frs/page_pc").length, 2);
    assert.ok(f.identityRequests.every(({ navigation }) => !navigation));
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});

test("发帖页账号核验拒绝另一个 UID 和核验中变化的开放 UID，保留原标签", async () => {
  for (const editorIdentity of ["mismatch", "changed"] as const) {
    const f = await fixture("success", {
      modernComposer: true,
      editorIdentity,
    });
    try {
      await assert.rejects(
        f.adapter.prepareRepost!(account, "111", f.p, async () =>
          assert.fail("账号未确认，不能完成交接"),
        ),
        {
          code:
            editorIdentity === "mismatch"
              ? "TIEBA_IDENTITY_MISMATCH"
              : "TIEBA_IDENTITY_UNVERIFIED",
        },
      );
      const editor = f.context
        .pages()
        .find((page) => new URL(page.url()).pathname === "/f");
      assert.ok(editor);
      assert.equal(await editor.locator(".image-post").isVisible(), false);
      assert.deepEqual(f.context.pages(), [f.old, editor]);
      assert.equal(f.counts.submissions, 0);
    } finally {
      await f.context.close();
    }
  }
});
test("新版目标贴吧已核实但列表无法提供首帖证据时，保留核对状态", async () => {
  const f = await fixture("success", { modernComposer: true, editorIdentity: "alias" });
  try {
    const result = await f.adapter.reconcileRepost!(
      account, "111", { ...f.p, images: [] }, new Date().toISOString(),
    );
    assert.equal(result.status, "uncertain");
    assert.match(result.message, /目标贴吧已核实/);
    assert.equal(result.threadId, null);
    assert.equal(f.counts.submissions, 0);
    assert.deepEqual(f.context.pages(), [f.old]);
  } finally {
    await f.context.close();
  }
});
test("新版官网编辑器接受手动转帖短稿，自动发帖仍要求完整正文", async () => {
  const f = await fixture("success", { modernComposer: true });
  try {
    const short = {
      ...f.p,
      body: "电子书合集资料，具体文件以网盘清单为准。\n\nhttps://pan.baidu.com/s/1Owned?pwd=a1b2",
    };
    assert.ok(short.body.length < 80);
    assert.throws(
      () => f.adapter.publish(account, "111", short, async () => {}, async () => {}),
      /正文当前/,
    );
    let handedOff = false;
    await f.adapter.prepareRepost!(account, "111", short, async () => {
      handedOff = true;
    });
    const editor = f.context.pages().find((page) => new URL(page.url()).pathname === "/f")!;
    assert.equal(
      topicText(await editor.locator('[data-placeholder="请输入正文"]').innerText()),
      topicText(short.body),
    );
    assert.ok(handedOff);
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});
test("转帖优先复用所选贴吧，清理旧贴吧但保留其他页面", async () => {
  const f = await fixture("success", { modernComposer: true, editorIdentity: "alias" });
  try {
    const adapter = tiebaTopicPublisher((_account, action) =>
      withBrowserPageOperation(
        f.context,
        () => action(f.context),
        () => true,
        true,
      ),
    );
    const previous = await f.context.newPage();
    await previous.goto("https://tieba.baidu.com/f?kw=其他吧");
    const target = await f.context.newPage();
    await target.goto(
      "https://tieba.baidu.com/f?kw=整理资料&fr=personalize_page",
    );
    let opened = 0;
    f.context.on("page", () => opened++);
    await adapter.openRepost!(account, "111", f.p);
    assert.deepEqual(f.context.pages(), [f.old, target]);
    assert.ok(previous.isClosed());
    assert.ok(target.url().includes("personalize_page"));
    await adapter.prepareRepost!(account, "111", f.p, async () => {});
    assert.equal(
      topicText(
        await target.locator('[data-placeholder="请输入正文"]').innerText(),
      ),
      topicText(f.p.body),
    );
    assert.equal(f.counts.submissions, 0);
    assert.equal(opened, 0);
    assert.deepEqual(f.context.pages(), [f.old, target]);
  } finally {
    await f.context.close();
  }
});

test("新版帖子用完整首帖核对，使用帖内评论框填入网盘链接", async () => {
  const f = await fixture("success", {
    modernComposer: true,
    modernThread: true,
    editorIdentity: "alias",
  });
  try {
    const startedAt = new Date(Date.now() - 2000).toISOString();
    const evidence = { ...f.p, images: [] };
    const receipt = await f.adapter.reconcileRepost!(
      account,
      "111",
      evidence,
      startedAt,
    );
    assert.equal(receipt.status, "verified", receipt.message);
    assert.equal(receipt.threadId, "1000");
    const comment = {
      topic: evidence,
      threadId: "1000",
      body: "https://pan.baidu.com/s/1Fixture?pwd=a1b2",
    };
    await f.adapter.prepareRepostComment!(account, "111", comment);
    const threadPage = f.context
      .pages()
      .find((page) => new URL(page.url()).pathname === "/p/1000");
    assert.ok(threadPage);
    assert.equal(
      await threadPage.locator(".ql-editor").innerText(),
      comment.body,
    );
    assert.deepEqual(f.context.pages(), [f.old, threadPage]);
    assert.equal(f.counts.submissions, 0);
    assert.equal(
      await f.adapter.reconcileRepostComment!(account, "111", comment),
      null,
    );
    f.replyLink = "https://pan.baidu.com/s/1Other?pwd=a1b2";
    assert.equal(
      await f.adapter.reconcileRepostComment!(account, "111", comment),
      null,
    );
    const wrapper = (url: string) =>
      `https://tieba.baidu.com/mo/q/checkurl?${new URLSearchParams({ url, urlrefer: "tieba" })}`;
    for (const mismatch of [
      wrapper(comment.body.replace("a1b2", "wrong")),
      wrapper(comment.body).replace("tieba.baidu.com", "other.invalid"),
      `${wrapper(comment.body)}&url=${encodeURIComponent("https://pan.baidu.com/s/1Other")}`,
    ]) {
      f.replyLink = mismatch;
      assert.equal(
        await f.adapter.reconcileRepostComment!(account, "111", comment),
        null,
      );
    }
    f.replyLink = comment.body;
    const reply = await f.adapter.reconcileRepostComment!(
      account,
      "111",
      comment,
    );
    assert.equal(reply?.postId, "10002");
    f.replyLink = wrapper(comment.body);
    assert.equal(
      (await f.adapter.reconcileRepostComment!(account, "111", comment))?.body,
      comment.body,
    );
  } finally {
    await f.context.close();
  }
});
test("转帖在原标签填入链接评论，核对官网实际链接目标", async () => {
  const f = await fixture("success", { commentEditor: true });
  try {
    await f.adapter.openRepost!(account, "111", f.p);
    const tab = f.context
      .pages()
      .find((page) => new URL(page.url()).pathname === "/f")!;
    const comment = {
      topic: f.p,
      threadId: "1000",
      body: "https://pan.baidu.com/s/1Fixture\n提取码：a1b2",
    };
    await f.adapter.prepareRepostComment!(account, "111", comment);
    assert.equal(new URL(tab.url()).pathname, "/p/1000");
    assert.equal(
      await tab.locator('textarea[name="content"]').inputValue(),
      comment.body,
    );
    assert.equal(f.counts.submissions, 0);
    assert.equal(
      await f.adapter.reconcileRepostComment!(account, "111", comment),
      null,
    );
    f.replyLink = "https://pan.baidu.com/s/1Other";
    assert.equal(
      await f.adapter.reconcileRepostComment!(account, "111", comment),
      null,
    );
    f.replyLink = "https://pan.baidu.com/s/1Fixture";
    const reply = await f.adapter.reconcileRepostComment!(
      account,
      "111",
      comment,
    );
    assert.equal(reply?.postId, "10002");
    await assert.rejects(
      f.adapter.prepareRepostComment!(account, "111", comment),
      /官网已有匹配/,
    );
    assert.equal(f.context.pages().length, 2);
    assert.equal(f.old.isClosed(), false);
  } finally {
    await f.context.close();
  }
});
test("贴吧达到标签上限后复用原发帖页，暂停新增核验页", async () => {
  const f = await fixture("success");
  try {
    await f.adapter.openRepost!(account, "111", f.p);
    const editor = f.context
      .pages()
      .find((page) => new URL(page.url()).pathname === "/f");
    assert.ok(editor);
    for (let index = 0; index < 3; index++) {
      const page = await f.context.newPage();
      await page.goto(`https://tieba.baidu.com/f?test=${index}`);
    }
    const open = f.context.pages();
    await f.adapter.openRepost!(account, "111", f.p);
    assert.deepEqual(f.context.pages(), open);
    assert.equal(editor.isClosed(), false);
    await assert.rejects(openTiebaTemporaryPage(f.context), {
      code: "TIEBA_BROWSER_PAGE_LIMIT",
    });
    assert.deepEqual(f.context.pages(), open);
    const idle = open.at(-1);
    assert.ok(idle && idle !== editor);
    await idle.close();
    assert.equal((await openTiebaTemporaryPage(f.context)).isClosed(), false);
  } finally {
    await f.context.close();
  }
});

test("转帖核对复用四个标签中的现有贴吧，并核实旧版分钟时间和安全跳转", async (t) => {
  const minute = Math.floor((Date.now() - 120000) / 60000) * 60000;
  const submittedAt = new Date(minute + 25000).toISOString();
  const createdAt = new Date(minute + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
  const wrapper = "jump2.bdimg.com/safecheck/index?url=opaqueTiebaLink+Token1234=";
  const f = await fixture("success", {
    own: true, createdAt, delayedForumRows: true,
    linkHref: `http://${wrapper}`, literalLinkLabel: true,
  });
  try {
    let destination = "https://pan.baidu.com/s/1Wrong";
    const probe = t.mock.method(f.context.request, "get", async (url: string, options: { maxRedirects: number }) => {
      assert.equal(url, `https://${wrapper}`);
      assert.equal(options.maxRedirects, 0);
      return {
        ok: () => true, url: () => url, dispose: async () => {},
        text: async () => `<div class="warning_wrap"><a class="btn-next" href="${destination}">继续访问</a></div>`,
      } as APIResponse;
    });
    const forum = await f.context.newPage();
    await forum.goto(`https://tieba.baidu.com/f?kw=${encodeURIComponent(f.p.forumName)}&ie=utf-8`);
    for (let index = 0; index < 3; index++) {
      const page = await f.context.newPage();
      await page.goto(`https://tieba.baidu.com/f?test=${index}`);
    }
    const open = f.context.pages();
    const reconcile = () => f.adapter.reconcileRepost!(account, "111", { ...f.p, images: [] }, submittedAt);
    assert.equal((await reconcile()).status, "uncertain");
    destination = "https://pan.baidu.com/s/1Fixture";
    const result = await reconcile();
    assert.equal(result.status, "verified");
    assert.equal(result.threadId, "1000");
    assert.equal(probe.mock.callCount(), 2);
    assert.deepEqual(f.context.pages(), open);
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});

test("旧版列表未加载时返回待核对结果，保留发布检查点", async () => {
  const f = await fixture("success", { incompleteForumRows: true });
  try {
    const result = await f.adapter.reconcileRepost!(account, "111", { ...f.p, images: [] }, new Date().toISOString());
    assert.equal(result.status, "uncertain");
    assert.match(result.message, /官网主题列表暂未完整显示/u);
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.context.close();
  }
});

type Mode =
  | "success"
  | "textarea"
  | "duplicate"
  | "occupied"
  | "wrong-forum"
  | "challenge"
  | "unknown"
  | "review"
  | "wrong-author"
  | "missing-body"
  | "upload-change"
  | "wrong-image"
  | "redirect";
let browser: Browser;
before(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    args: ["--no-sandbox"],
  });
});
after(async () => {
  await browser?.close();
});
const escape = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
async function fixture(
  mode: Mode = "success",
  options: {
    own?: boolean;
    createdAt?: string;
    images?: boolean;
    imageCount?: number;
    ai?: boolean;
    declaration?: boolean;
    toolbar?: boolean;
    insertImageDialog?: "confirm" | "ambiguous" | "counter" | "inline";
    nestedListAuthor?: boolean;
    conflictingListAuthor?: boolean;
    delayedForumRows?: boolean;
    incompleteForumRows?: boolean;
    linkHref?: string;
    literalLinkLabel?: boolean;
    plainLink?: boolean;
    commentEditor?: boolean;
    modernComposer?: boolean;
    topicLinkCard?: boolean;
    modernThread?: boolean;
    replyLinkCard?: "exact" | "wrong-code";
    editorIdentity?: "alias" | "mismatch" | "changed";
    repostCaptcha?: boolean;
    legacyRepost?: "switch" | "limit" | "rejected" | "ignored";
  } = {},
) {
  const context = await browser.newContext();
  const identityRequests: { path: string; navigation: boolean }[] = [];
  let viewerReads = 0;
  let uid = "111",
    submissions = 0,
    comments = 0,
    uploads = 0,
    checkpoints = 0,
    guards = 0,
    uploadGuardFailure = false,
    hasPosted = false,
    submittedDeclaration = "",
    localOpens = 0,
    watermarkNext = 0,
    paidClicks = 0,
    networkClicks = 0;
  const p = payload(options.images || !!options.imageCount);
  let replyLink = "";
  let switched = false;
  let switches = 0;
  const forumVersions: string[] = [];
  p.aiGenerated = options.ai === true;
  const cloudLink = "https://pan.baidu.com/s/1Fixture";
  if (options.linkHref) p.body += `\n网盘链接：${cloudLink}\n提取码：a1b2`;
  const postBody = () =>
    options.linkHref && !options.plainLink
      ? escape(p.body).replace(
          cloudLink,
          `<a href="${escape(options.linkHref)}">${options.literalLinkLabel ? cloudLink : "网页链接"}</a>`,
        )
      : escape(p.body);
  if (options.imageCount === 2) {
    const bytes = Buffer.concat([png, Buffer.from([0])]);
    p.images.push({
      name: "第二份资料.png",
      mime: "image/png",
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  const urls = p.images.map(
    (_, n) => `https://tiebapic.baidu.com/forum/pic/item/topicfixture${n}.png`,
  );
  const modernComposer = () => `<!doctype html><meta charset="utf-8">
    <div class="forum-info"><div class="forum-operate"><div class="operate-btn publish">发贴</div></div></div>
    <div class="thread-sort"><div class="sub-menu-container"><div class="menu-item">发布</div></div></div>
    <div class="publisher-warp" hidden><div class="publisher-container">
      <div class="main-content styled-scrollbar">
        <div>发布到吧</div><div>整理资料</div>
        <div class="image-post">
          <div class="ql-editor" contenteditable="true" data-placeholder="请输入贴子标题"></div>
          <div class="ql-editor" contenteditable="true" data-placeholder="请输入正文"></div>
        </div>
        <input type="file" accept=".mp4"><input class="input-uploadimg" type="file" accept="image/png, image/jpeg" hidden>
      </div>
      <div class="footer-safe-issue">
        <div class="issue-btn button-wrapper button-wrapper--primary"><div class="center">发布</div></div>
      </div>
    </div></div>
    <script>
      ${options.editorIdentity ? "void fetch('/c/f/frs/page_pc', { method:'POST', body: new URL(location.href).searchParams.get('kw') });" : ""}
      document.querySelector('.publish').onclick = () => { document.querySelector('.publisher-warp').hidden = false; };
      if (${!!options.topicLinkCard}) {
        const body = document.querySelector('[data-placeholder="请输入正文"]');
        body.addEventListener('input', () => {
          const loaded = body.innerText.trim();
          const pieces = loaded.split(/\\n+(?=https:\\/\\/)/);
          if (pieces.length !== 2 || !pieces[1].startsWith('https://pan.baidu.com/')) return;
          const [prose, url] = pieces;
          body.innerHTML = '<p></p><p><br></p><p><a class="blot-link"><span><img src="/link-icon"><span class="editor-blot-link">网盘链接</span></span></a></p>';
          body.firstElementChild.textContent = prose;
          body.querySelector('.editor-blot-link').dataset.url = url;
        });
      }
      document.querySelector('.input-uploadimg').onchange = async (event) => {
        const result = await fetch('/fixture-upload', { method: 'POST', body: event.target.files[0].name });
        const [url] = await result.json();
        const img = document.createElement('img'); img.src=url;
        document.querySelector('[data-placeholder="请输入正文"]').append(img);
      };
      const send = async () => {
        await fetch('/fixture-submit', { method: 'POST' });
        location.href = '/p/1000';
      };
      document.querySelector('.menu-item').onclick = () => fetch('/fixture-wrong-submit');
      document.querySelector('.issue-btn').onclick = () => {
        if (!${!!options.repostCaptcha}) { void send(); return; }
        if (document.querySelector('#captcha')) throw new Error('重复点击了发布');
        const challenge = document.createElement('div');
        challenge.id = 'captcha';
        const complete = document.createElement('button');
        complete.textContent = '完成模拟验证';
        complete.onclick = () => { challenge.remove(); void send(); };
        challenge.append(complete);
        document.body.append(challenge);
      };
    </script>`;
  const forum = () =>
    options.modernComposer && !switched
      ? modernComposer() +
        (options.modernThread
          ? `<a class="thread-content-link" href="/p/1000"><div class="thread-title">${title}</div></a>`
          : "")
      : `<!doctype html><meta charset="utf-8"><script>window.PageData={user:{user_id:${JSON.stringify(uid)},is_login:1},forum:{id:'${mode === "wrong-forum" ? "999" : "100"}',name:'整理资料'}};</script><ul id="thread_list">${options.own || hasPosted ? `<li class="j_thread_list" data-field='{"id":1000,"author_id":111,"reply_num":0}'><a class="j_th_tit" href="/p/1000">${title}</a></li>` : '<li class="thread_list_empty">暂无主题</li>'}</ul><div id="tb_rich_poster_container"><input name="title" class="j_title_input" value="${mode === "occupied" ? "官网旧草稿" : ""}">${mode === "textarea" ? '<textarea name="content"></textarea>' : '<div id="ueditor_replace" contenteditable="true"></div>'}${options.toolbar ? '<div class="edui-btn-image" style="width:40px;height:24px"><div class="edui-icon-image"></div></div><div class="edui-dialog-container"></div>' : '<input type="file" accept="image/png,image/jpeg" multiple>'}${options.declaration ? '<span class="ai-entrance"><span class="ai-entrance-text">内容声明</span></span><div id="ai-entrance-select-box" style="display:none"><div class="select-box-item">贴子含AI内容</div><div class="select-box-item">贴子原创声明</div></div>' : ""}<a class="poster_submit" href="javascript:;">发表</a>${mode === "duplicate" ? '<a class="poster_submit" href="javascript:;">发表</a>' : ""}</div>${mode === "challenge" ? '<div id="captcha">安全验证</div>' : ""}<script>if(document.querySelector('.ai-entrance')){document.querySelector('.ai-entrance').onclick=()=>{document.querySelector('#ai-entrance-select-box').style.display='block';};document.querySelector('#ai-entrance-select-box .select-box-item').onclick=e=>{document.querySelector('.ai-entrance-text').textContent=e.target.textContent;document.querySelector('#ai-entrance-select-box').style.display='none';};}function bindInput(input){input.onchange=async e=>{const r=await fetch('/fixture-upload',{method:'POST',body:[...e.target.files].map(f=>f.name).join('|')});const list=await r.json();for(const u of list){const i=document.createElement('img');i.src=u;document.querySelector('#ueditor_replace').appendChild(i);}};}const direct=document.querySelector('input[type=file]');if(direct)bindInput(direct);if(document.querySelector('.edui-btn-image')){document.querySelector('.edui-btn-image').onclick=()=>{document.querySelector('.edui-dialog-container').innerHTML='<div class=\"edui-dropdown-menu edui-popup\"><div class=\"edui-popup-body\"><ul class=\"layer_btn_list\"><li class=\"from_upload\"><a href=\"javascript: void(0);\" class=\"pic_upload_container\">本地上传</a><a>icon</a></li><li class=\"from_web\"><a>网络图片</a></li></ul><div class=\"upload_container\" style=\"display:none\"><div class=\"water_image_selecter_wrap\"><div class=\"slide_item no_water slide_item_active\">无水印</div><div class=\"slide_item\"><a class=\"need_buy_link\">付费水印</a></div></div><div class=\"next_step\">下一步</div></div></div></div>';const popup=document.querySelector('.edui-dialog-container');popup.querySelector('.pic_upload_container').onclick=()=>{fetch('/fixture-local');popup.querySelector('.upload_container').style.display='block';};popup.querySelector('.from_web').onclick=()=>fetch('/fixture-network');popup.querySelector('.need_buy_link').onclick=()=>fetch('/fixture-paid');popup.querySelector('.no_water').onclick=e=>{e.currentTarget.classList.add('slide_item_active');};popup.querySelector('.next_step').onclick=()=>{fetch('/fixture-next');const input=document.createElement('input');input.type='file';input.accept='image/png,image/jpeg';input.multiple=true;input.style.display='none';bindInput(input);input.click();};};}document.querySelector('.poster_submit').onclick=async e=>{e.preventDefault();await fetch('/fixture-submit',{method:'POST',body:document.querySelector('.ai-entrance-text')?.textContent||''});${mode === "unknown" ? "" : mode === "review" ? "const d=document.createElement('div');d.className='ui-dialog';d.textContent='主题发布成功，正在等待审核';document.body.appendChild(d);" : "location.href='/p/1000';"}};</script>`;
  const thread = () =>
    `<!doctype html><meta charset="utf-8"><script>window.PageData={user:{user_id:${JSON.stringify(uid)},is_login:1},forum:{id:'100',name:'整理资料'},thread:{thread_id:'1000'}};</script><h3 class="core_title_txt">${title}</h3><div id="j_p_postlist"><div class="l_post" data-field='${JSON.stringify({ author: { user_id: mode === "wrong-author" ? "222" : "111" }, content: { post_id: "10001", post_no: 1, date: options.createdAt ?? new Date().toISOString() } })}'>${mode === "missing-body" ? "" : `<div class="d_post_content">${escape(body)}${urls.map((u) => `<img src="${mode === "wrong-image" ? u.replace("topicfixture", "wrongfixture") : u}">`).join("")}</div>`}</div></div>`;
  await context.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.origin === "https://tieba.baidu.com") {
      if (u.pathname === "/c/f/pb/page_pc" && options.modernThread)
        return route.fulfill({
          json: {
            error_code: 0,
            user: { id: uid, is_login: 1 },
            forum: { id: 100, name: p.forumName },
            thread: { id: 1000, title, post_id: 10001, author: { id: 111 } },
            first_floor: {
              id: 10001,
              author_id: 111,
              floor: 1,
              is_post_visible: 0,
              is_fold: 0,
              time: Math.floor(Date.now() / 1000),
              content: [{ type: 0, text: p.body }],
            },
            sort_type: route.request().postData() === "1" ? 1 : 2,
            post_list:
              replyLink && route.request().postData() === "1"
                ? [
                    {
                      id: 10002,
                      author_id: 111,
                      floor: 2,
                      content: [
                        {
                          type: 1,
                          text: replyLink.includes("/mo/q/checkurl")
                            ? "网盘链接"
                            : "网页链接",
                          link: replyLink,
                        },
                      ],
                    },
                  ]
                : [],
          },
        });
      if (
        u.pathname === "/f/user/json_userinfo" ||
        u.pathname === "/c/f/frs/page_pc"
      ) {
        identityRequests.push({
          path: u.pathname,
          navigation: route.request().isNavigationRequest(),
        });
        if (u.pathname === "/c/f/frs/page_pc") {
          assert.equal(route.request().method(), "POST");
        assert.ok(route.request().postData());
          return route.fulfill({
            json: {
              error_code: 0,
              user: { id: uid, is_login: 1 },
              forum: { id: Number(p.forumId), name: p.forumName },
            },
          });
        }
        viewerReads++;
        const aliasChanged =
          options.editorIdentity === "changed" && viewerReads > 1;
        const viewer =
          options.editorIdentity === "mismatch"
            ? { user_id: "999" }
            : options.editorIdentity
              ? { open_uid: aliasChanged ? "889" : "888" }
              : { user_id: uid };
        return route.fulfill({
          json: { no: 0, data: { ...viewer, is_login: 1 } },
        });
      }
      if (
        u.pathname === "/fixture-local" ||
        u.pathname === "/fixture-next" ||
        u.pathname === "/fixture-paid" ||
        u.pathname === "/fixture-network"
      ) {
        if (u.pathname === "/fixture-local") localOpens++;
        if (u.pathname === "/fixture-next") watermarkNext++;
        if (u.pathname === "/fixture-paid") paidClicks++;
        if (u.pathname === "/fixture-network") networkClicks++;
        await route.fulfill({ body: "ok" });
      } else if (u.pathname === "/fixture-upload") {
        uploads++;
        if (mode === "upload-change") uid = "999";
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(urls.slice(uploads - 1, uploads)),
        });
      } else if (u.pathname === "/fixture-wrong-submit") {
        assert.fail("发布操作误点了论坛列表排序");
      } else if (u.pathname === "/fixture-comment") {
        comments++;
        replyLink = `https://tieba.baidu.com/mo/q/checkurl?url=${encodeURIComponent(route.request().postData() ?? "")}&urlrefer=tbpb`;
        await route.fulfill({ body: "ok" });
      } else if (u.pathname === "/c/s/pc/updateSwitch") {
        assert.equal(route.request().method(), "GET");
        assert.deepEqual(Object.fromEntries(u.searchParams), {
          status: "0", _client_type: "20", subapp_type: "pc",
        });
        switched = options.legacyRepost !== "rejected" && options.legacyRepost !== "ignored";
        switches++;
        await route.fulfill({ json: { error_code: options.legacyRepost === "rejected" ? 1 : 0 } });
      } else if (u.pathname === "/fixture-submit") {
        submissions++;
        submittedDeclaration = route.request().postData() ?? "";
        hasPosted = true;
        await route.fulfill({ body: "ok" });
      } else if (u.pathname === "/f") {
        if (mode === "redirect")
          await route.fulfill({
            status: 302,
            headers: { location: "https://example.invalid/" },
          });
        else {
          let html = forum();
          if (options.insertImageDialog && (!options.modernComposer || switched))
            html += `<script>
              bindInput = input => {
                input.onchange = async () => {
                  const response = await fetch('/fixture-upload', {method: 'POST'});
                  const [url] = await response.json();
                  const counter = ${options.insertImageDialog === "counter"};
                  const inline = ${options.insertImageDialog === "inline"};
                  const dialog = document.createElement('div');
                  dialog.innerHTML = '<div style="cursor:pointer"><span>插入</span><span>图片</span></div><div class="preview"></div><div><a href="javascript:void(0)" aria-disabled="true"><span>插入图片</span></a> <button>取 消</button></div>';
                  const confirm = dialog.querySelector('a');
                  confirm.onclick = () => {
                    const image = document.createElement('img');
                    image.src = inline ? 'data:image/png;base64,${png.toString("base64")}' : counter ? url.replace('https:', '') : url;
                    document.querySelector('#ueditor_replace').append(image);
                    if (counter) {
                      const settled = document.createElement('div');
                      settled.className = 'upload_loading';
                      settled.hidden = true;
                      document.querySelector('#tb_rich_poster_container').append(settled);
                    }
                    dialog.remove();
                  };
                  if (counter) {
                    dialog.querySelector('.preview').textContent = '还可以添加 49 张';
                    confirm.removeAttribute('aria-disabled');
                    document.body.append(dialog);
                    return;
                  }
                  const preview = document.createElement('img');
                  preview.width = 100;
                  preview.height = 120;
                  preview.onload = () => {
                    confirm.removeAttribute('aria-disabled');
                    if (${options.insertImageDialog === "ambiguous"}) confirm.after(confirm.cloneNode(true));
                  };
                  preview.src = 'data:image/png;base64,${png.toString("base64")}';
                  dialog.querySelector('.preview').append(preview);
                  document.body.append(dialog);
                };
              };
              const fileInput = document.querySelector('#tb_rich_poster_container input[type=file]');
              if (fileInput) bindInput(fileInput);
            </script>`;
          if (options.delayedForumRows || options.incompleteForumRows)
            html = html.replace(/(<ul id="thread_list">)(.*?)<\/ul>/u,
              (_all, start, rows) => start + "</ul>" + (options.delayedForumRows
                ? `<script>setTimeout(()=>document.getElementById('thread_list').innerHTML=${JSON.stringify(rows)},100)</script>`
                : ""));
          forumVersions.push(options.modernComposer && !switched ? "modern" : "legacy");
          if (switched)
            html = html.replaceAll(
              '<a class="poster_submit" href="javascript:;">发表</a>',
              '<button class="btn_middle j_submit poster_submit btn_default" title="Ctrl+Enter快捷发表">发 表</button>',
            );
          if (switched && options.legacyRepost === "switch")
            html += `<script>document.querySelector('.poster_submit').onclick=e=>{e.preventDefault();location.href='/p/1000?fixture_posted=1'};</script>`;
          if (switched && options.legacyRepost === "limit")
            html = html.replace("location.href='/p/1000';", "") +
              `<script>document.querySelector('.poster_submit').addEventListener('click',()=>{const notice=document.createElement('div');notice.className='ui-dialog';notice.textContent='今日发帖次数已达上限';document.body.append(notice);});</script>`;
          if (options.nestedListAuthor || options.conflictingListAuthor) {
            if (options.nestedListAuthor)
              html = html.replace(',"author_id":111', "");
            html = html.replace(
              "</li>",
              `<span class="tb_icon_author" data-field='{"user_id":${options.conflictingListAuthor ? 222 : 111}}'></span></li>`,
            );
          }
          await route.fulfill({ contentType: "text/html", body: html });
        }
      } else if (u.pathname === "/p/1000") {
        if (switched && !hasPosted && u.searchParams.has("fixture_posted")) {
          hasPosted = true;
          submissions++;
        }
        if (options.modernThread && !switched)
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><meta charset="utf-8">
            <a class="comment-link-zone" href="/p/1000" target="_blank">回复</a>
            <div class="pc-pb-reply-box"><div class="reply-input"><button class="box">参与讨论</button></div></div>
            <div class="sub-tab-container"><button class="sub-tab-item">倒序</button></div>
            <script>void fetch('/c/f/pb/page_pc', {method:'POST'});
              document.querySelector('.sub-tab-item').onclick = () =>
                void fetch('/c/f/pb/page_pc', {method:'POST', body:'1'});
              document.querySelector('.box').onclick = () => {
                document.querySelector('.reply-input').innerHTML =
                  '<div class="content-box"><div class="ql-editor" data-placeholder="参与讨论" contenteditable="true"></div><div class="actions"><button class="publish-btn">发布</button></div></div>';
                const editor = document.querySelector('.ql-editor');
                const cardMode = ${JSON.stringify(options.replyLinkCard ?? null)};
                if (cardMode) editor.addEventListener('input', () => {
                  const address = editor.innerText.trim();
                  if (!address.startsWith('https://pan.baidu.com/')) return;
                  editor.innerHTML = '<p><a class="blot-link"><span contenteditable="false"><span class="editor-blot-link">网盘链接</span></span></a></p>';
                  editor.querySelector('.editor-blot-link').dataset.url = cardMode === 'exact' ? address : address.replace('pwd=a1b2', 'pwd=zzzz');
                });
                document.querySelector('.publish-btn').onclick = async () => {
                  const body = editor.querySelector('.editor-blot-link')?.dataset.url ?? editor.innerText;
                  editor.innerText = '';
                  await fetch('/fixture-comment', {method:'POST', body});
                };
              };
            </script>`,
          });
        let html = thread().replace(escape(body), postBody());
        if (options.commentEditor) {
          const submitReply = switched ? "<script>document.querySelector('.poster_submit').onclick=async()=>{const editor=document.querySelector('textarea'), body=editor.value;editor.value='';await fetch('/fixture-comment',{method:'POST',body});};</script>" : "";
          const replyButton = switched
            ? '<button class="btn_middle j_submit poster_submit btn_default">发&nbsp;表</button>'
            : '<a class="poster_submit" href="javascript:;">回复</a>';
          const reply = replyLink
            ? `<div class="l_post" data-field='{"author":{"user_id":"111"},"content":{"post_id":"10002","post_no":2}}'><div class="d_post_content"><a href="${escape(replyLink)}">网页链接</a>${switched ? "" : "<br>提取码：a1b2"}</div></div>`
            : "";
          html = html.replace(
            /<\/div>$/,
            `${reply}</div><div id="tb_rich_poster_container"><textarea name="content"></textarea>${replyButton}</div>${submitReply}`,
          );
        }
        await route.fulfill({
          contentType: "text/html",
          body: html,
        });
      } else
        await route.fulfill({
          contentType: "text/html",
          body: tiebaHomeFixture(uid),
        });
    } else await route.abort();
  });
  const old = await context.newPage();
  await old.setContent("<title>user existing tab</title><p>kept</p>");
  const adapter = tiebaTopicPublisher(
    async (_account, action) => action(context),
    { pageTimeoutMs: 1000, resultTimeoutMs: 800, preferLegacyRepost: !!options.legacyRepost },
  );
  const publish = () =>
    adapter.publish(
      account,
      "111",
      p,
      async () => {
        checkpoints++;
      },
      async () => {
        guards++;
        if (uploadGuardFailure && uploads > 0)
          throw Error("用户撤销原主题范围");
      },
    );
  return {
    context,
    adapter,
    p,
    old,
    identityRequests,
    forumVersions,
    publish,
    urls,
    get uploadPathCounts() {
      return { localOpens, watermarkNext, paidClicks, networkClicks };
    },
    get submittedDeclaration() {
      return submittedDeclaration;
    },
    get counts() {
      return { submissions, uploads, checkpoints, guards };
    },
    get comments() {
      return comments;
    },
    get switches() { return switches; },
    set replyLink(value: string) {
      replyLink = value;
    },
    set guardFailure(v: boolean) {
      uploadGuardFailure = v;
    },
    async clean() {
      // The reader retains an editor after trusted input or uncertain
      // navigation; the enclosing BitBrowser operation clears old readers later.
      // Do not make this fixture require discarding an unsubmitted draft.
      assert.ok(context.pages().includes(old));
      for (const retained of context.pages().filter((page) => page !== old)) {
        const record = pageLedger(context).records.get(
          await pageTarget(context, retained),
        );
        assert.ok(record && (record.role === "interactive" || record.touched));
      }
      assert.equal(await old.title(), "user existing tab");
      await context.close();
    },
  };
}
test("official topic editor publishes native text once and verifies real original post evidence", async () => {
  const f = await fixture();
  try {
    const r = await f.publish();
    assert.equal(r.status, "verified");
    assert.equal(r.threadId, "1000");
    assert.equal(r.postId, "10001");
    assert.equal(r.authorUid, "111");
    assert.equal(r.body, body);
    assert.equal(r.url, "https://tieba.baidu.com/p/1000?pid=10001#10001");
    assert.deepEqual(f.counts, {
      submissions: 1,
      uploads: 0,
      checkpoints: 1,
      guards: 1,
    });
  } finally {
    await f.clean();
  }
});
test("native textarea topic editor is supported without changing body", async () => {
  const f = await fixture("textarea");
  try {
    assert.equal((await f.publish()).status, "verified");
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.clean();
  }
});
test("AI-origin topic selects the official AI declaration while a manual topic leaves it unchanged", async () => {
  for (const ai of [true, false]) {
    const f = await fixture("success", { ai, declaration: true });
    try {
      assert.equal((await f.publish()).status, "verified");
      assert.equal(f.submittedDeclaration, ai ? "贴子含AI内容" : "内容声明");
      assert.equal(f.counts.submissions, 1);
    } finally {
      await f.clean();
    }
  }
});
test("native local image upload binds hashes to official image URLs and verifies posted images", async () => {
  const f = await fixture("success", { images: true });
  try {
    const r = await f.publish();
    assert.equal(r.status, "verified");
    assert.deepEqual(r.images, [
      { sha256: f.p.images[0].sha256, url: f.urls[0] },
    ]);
    assert.deepEqual(f.counts, {
      submissions: 1,
      uploads: 1,
      checkpoints: 1,
      guards: 2,
    });
  } finally {
    await f.clean();
  }
});
test("occupied or ambiguous topic editor, wrong forum, captcha and external redirect do not mutate", async () => {
  for (const mode of [
    "occupied",
    "duplicate",
    "wrong-forum",
    "challenge",
    "redirect",
  ] as const) {
    const f = await fixture(mode);
    try {
      await assert.rejects(f.publish());
      assert.equal(f.counts.submissions, 0);
      assert.equal(f.counts.checkpoints, 0);
    } finally {
      await f.clean();
    }
  }
});
test("sequential native uploads bind each local hash to its unique new official image", async () => {
  const f = await fixture("success", { imageCount: 2 });
  try {
    const r = await f.publish();
    assert.equal(r.status, "verified");
    assert.deepEqual(
      r.images,
      f.p.images.map((i, n) => ({ sha256: i.sha256, url: f.urls[n] })),
    );
    assert.deepEqual(f.counts, {
      submissions: 1,
      uploads: 2,
      checkpoints: 1,
      guards: 3,
    });
  } finally {
    await f.clean();
  }
});
test("observed official toolbar opens local upload, selects free no-watermark, and captures the native chooser", async () => {
  const f = await fixture("success", { toolbar: true, imageCount: 2 });
  try {
    const r = await f.publish();
    assert.equal(r.status, "verified");
    assert.equal(f.counts.uploads, 2);
    assert.equal(f.counts.submissions, 1);
    assert.deepEqual(f.uploadPathCounts, {
      localOpens: 2,
      watermarkNext: 2,
      paidClicks: 0,
      networkClicks: 0,
    });
    assert.deepEqual(
      r.images,
      f.p.images.map((i, n) => ({ sha256: i.sha256, url: f.urls[n] })),
    );
  } finally {
    await f.clean();
  }
});
test("旧版转帖确认每张已上传配图后才发表", async () => {
  const f = await fixture("success", {
    modernComposer: true, legacyRepost: "switch", imageCount: 2,
    toolbar: true, insertImageDialog: "confirm",
  });
  try {
    await f.adapter.prepareRepost!(account, "111", f.p, async (images, inserted) => {
      const tab = f.context.pages().find((page) => page !== f.old)!;
      assert.equal(await tab.locator("#ueditor_replace img").count(), 2);
      assert.equal(await tab.getByText("插入图片", { exact: true }).count(), 0);
      assert.deepEqual(images, []);
      assert.equal(inserted, 2);
      assert.equal(f.counts.submissions, 0);
    }, () => assert.fail("无验证码"));
    assert.equal(f.counts.uploads, 2);
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.clean();
  }
});
test("旧版插图确认后识别协议相对图址和隐藏上传状态，继续发表", async () => {
  const f = await fixture("success", { images: true, insertImageDialog: "counter" });
  try {
    await f.adapter.prepareRepost!(account, "111", f.p, async (images) => {
      const tab = f.context.pages().find((page) => page !== f.old)!;
      assert.equal(await tab.locator("#ueditor_replace img").getAttribute("src"), f.urls[0].replace("https:", ""));
      assert.equal(await tab.locator(".upload_loading[hidden]").count(), 1);
      assert.deepEqual(images, [{ sha256: f.p.images[0].sha256, url: f.urls[0] }]);
      assert.equal(f.counts.submissions, 0);
    }, () => assert.fail("无验证码"));
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.clean();
  }
});
test("旧版插图确认按钮不唯一时保留草稿且不发表", async () => {
  const f = await fixture("success", { images: true, insertImageDialog: "ambiguous" });
  try {
    await assert.rejects(f.adapter.prepareRepost!(account, "111", f.p,
      async () => assert.fail("未确认图片时不能提交"), () => assert.fail("无验证码")), {
      code: "TIEBA_TOPIC_IMAGE_UNCERTAIN",
    });
    const tab = f.context.pages().find((page) => page !== f.old)!;
    assert.equal(await tab.locator("#ueditor_replace img").count(), 0);
    assert.equal(await tab.getByText("插入图片", { exact: true }).count(), 3);
    assert.equal(f.counts.uploads, 1);
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.clean();
  }
});
test("a different posted image cannot be verified from the local upload receipt", async () => {
  const f = await fixture("wrong-image", { images: true });
  try {
    const r = await f.publish();
    assert.equal(r.status, "uncertain");
    assert.equal(r.images[0].url, f.urls[0]);
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.clean();
  }
});
test("after upload UID change and final service-scope revocation leave unknown and never click", async () => {
  for (const mode of ["upload-change", "success"] as const) {
    const f = await fixture(mode, { images: true });
    try {
      f.guardFailure = mode === "success";
      const r = await f.publish();
      assert.equal(r.status, "uncertain");
      assert.equal(f.counts.uploads, 1);
      assert.equal(f.counts.submissions, 0);
      assert.equal(f.counts.checkpoints, 1);
    } finally {
      await f.clean();
    }
  }
});
test("submission timeout, wrong author, missing original body cannot become success", async () => {
  for (const mode of ["unknown", "wrong-author", "missing-body"] as const) {
    const f = await fixture(mode);
    try {
      const r = await f.publish();
      assert.equal(r.status, "uncertain");
      assert.equal(f.counts.submissions, 1);
      assert.equal(f.counts.checkpoints, 1);
    } finally {
      await f.clean();
    }
  }
});
test("explicit official moderation state stays pending review without fake topic receipt", async () => {
  const f = await fixture("review");
  try {
    const r = await f.publish();
    assert.equal(r.status, "pending_review");
    assert.equal(r.postId, null);
    assert.equal(f.counts.submissions, 1);
  } finally {
    await f.clean();
  }
});
test("unbound reconciliation includes own rows, requires fresh official first-post time, never writes", async () => {
  const submittedAt = new Date(Date.now() - 1000).toISOString();
  const f = await fixture("success", {
    own: true,
    createdAt: new Date().toISOString(),
  });
  try {
    const r = await f.adapter.reconcile(
      account,
      "111",
      f.p,
      submittedAt,
      topicUnknown(f.p, "断线"),
    );
    assert.equal(r.status, "verified");
    assert.equal(f.counts.submissions, 0);
    assert.equal(f.counts.uploads, 0);
  } finally {
    await f.clean();
  }
});
test("historical same-body own topic and missing timestamp cannot impersonate this submission", async () => {
  for (const createdAt of ["2020-01-01T00:00:00Z", ""]) {
    const f = await fixture("success", { own: true, createdAt });
    try {
      const r = await f.adapter.reconcile(
        account,
        "111",
        f.p,
        new Date().toISOString(),
        topicUnknown(f.p, "断线"),
      );
      assert.equal(r.status, "uncertain");
      assert.equal(r.threadId, null);
      assert.equal(f.counts.submissions, 0);
    } finally {
      await f.clean();
    }
  }
});
test("unbound reconciliation reads the real nested author marker and rejects conflicting authors", async () => {
  for (const conflict of [false, true]) {
    const f = await fixture("success", {
      own: true,
      nestedListAuthor: !conflict,
      conflictingListAuthor: conflict,
    });
    try {
      const result = await f.adapter.reconcile(
        account,
        "111",
        f.p,
        new Date(Date.now() - 1000).toISOString(),
        topicUnknown(f.p, "断线"),
      );
      assert.equal(result.status, conflict ? "uncertain" : "verified");
      assert.equal(f.counts.submissions, 0);
      assert.equal(f.counts.uploads, 0);
    } finally {
      await f.clean();
    }
  }
});
test("direct cloud anchors labelled 网页链接 prove the complete body while preserving original text", async () => {
  const f = await fixture("success", {
    own: true,
    nestedListAuthor: true,
    linkHref: "https://pan.baidu.com/s/1Fixture",
  });
  try {
    const page = await f.context.newPage();
    try {
      await page.goto("https://tieba.baidu.com/p/1000");
      const snapshot =
        await page.evaluate<TiebaTopicPageSnapshot>(tiebaTopicPageScript);
      assert.match(snapshot.topicPosts[0].text, /网页链接/);
      assert.match(
        snapshot.topicPosts[0].linkText!,
        /https:\/\/pan.baidu.com\/s\/1Fixture/,
      );
      assert.deepEqual(snapshot.topicPosts[0].replacedLinkHrefs, [
        "https://pan.baidu.com/s/1Fixture",
      ]);
    } finally {
      await page.close();
    }
    const result = await f.adapter.reconcile(
      account,
      "111",
      f.p,
      new Date(Date.now() - 1000).toISOString(),
      topicUnknown(f.p, "断线"),
    );
    assert.equal(result.status, "verified");
    assert.match(result.body!, /https:\/\/pan.baidu.com\/s\/1Fixture/);
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.clean();
  }
});
test("wrong share or redirect href cannot verify either generic labels or misleading literal URL text", async () => {
  for (const href of [
    "https://pan.baidu.com/s/1Wrong",
    "https://jump2.bdimg.com/safecheck/index?url=https%3A%2F%2Fpan.baidu.com%2Fs%2F1Fixture",
    "https://evil.invalid/s/1Fixture",
  ]) {
    for (const literalLinkLabel of [false, true]) {
      const f = await fixture("success", {
        own: true,
        nestedListAuthor: true,
        linkHref: href,
        literalLinkLabel,
      });
      try {
        const result = await f.adapter.reconcile(
          account,
          "111",
          f.p,
          new Date(Date.now() - 1000).toISOString(),
          topicUnknown(f.p, "断线"),
        );
        assert.equal(result.status, "uncertain");
        assert.equal(f.counts.submissions, 0);
        assert.equal(f.counts.uploads, 0);
      } finally {
        await f.clean();
      }
    }
  }
});
test("plain text cloud URL still proves its complete original body without inventing anchors", async () => {
  const f = await fixture("success", {
    own: true,
    nestedListAuthor: true,
    linkHref: "https://pan.baidu.com/s/1Fixture",
    plainLink: true,
  });
  try {
    const result = await f.adapter.reconcile(
      account,
      "111",
      f.p,
      new Date(Date.now() - 1000).toISOString(),
      topicUnknown(f.p, "断线"),
    );
    assert.equal(result.status, "verified");
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.clean();
  }
});
test("preflight existing own same-body topic stops a new publication before checkpoint", async () => {
  const f = await fixture("success", {
    own: true,
    createdAt: "2020-01-01T00:00:00Z",
  });
  try {
    await assert.rejects(f.publish(), /已有本人相同/);
    assert.equal(f.counts.submissions, 0);
    assert.equal(f.counts.checkpoints, 0);
  } finally {
    await f.clean();
  }
});
test("known exact topic ID can reconcile its retained original image bindings read-only", async () => {
  const f = await fixture("success", {
    images: true,
    createdAt: "2020-01-01T00:00:00Z",
  });
  try {
    const r = await f.adapter.reconcile(
      account,
      "111",
      f.p,
      new Date().toISOString(),
      topicUnknown(
        f.p,
        "已知官方TID",
        f.p.images.map((i, n) => ({ sha256: i.sha256, url: f.urls[n] })),
        "1000",
      ),
    );
    assert.equal(r.status, "verified");
    assert.equal(f.counts.submissions, 0);
  } finally {
    await f.clean();
  }
});
