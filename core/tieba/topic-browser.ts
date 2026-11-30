import { errors, type Page } from "playwright-core";
import { createHash } from "node:crypto";
import { AppError, safeMessage } from "../errors";
import type { TiebaBrowserProfile } from "./types";
import type { WebsiteAccount } from "../../shared/website-accounts";
import type { BrowserContext } from "playwright-core";
import { lookupEnvironmentPage, officialBrowserPage } from "../browser-pages";
import { openTiebaEditorPage } from "./browser-tabs";
import {
  modernRepostEntry,
  modernRepostForm,
  prepareModernRepost,
} from "./repost-composer";
import type {
  TiebaTopicPublisher,
  TiebaTopicPayload,
  TiebaTopicEvidence,
  TiebaRepostComment,
} from "./topic-types";
import type { TiebaTopicReceipt } from "../../shared/tieba-topics";
import {
  assertTiebaAccount,
  assertTiebaViewer,
  withTiebaBusinessPage,
} from "./browser-runtime";
import { tiebaForumUrl } from "./autocare-page";
import {
  prepareTiebaTopicLocalImageInput,
  type TiebaTopicLocalImageInput,
} from "./topic-upload";
import {
  ensureTiebaAiContentDeclaration,
  assertTiebaAiContentDeclaration,
} from "./content-declaration";
import {
  assertTiebaThreadIdentity,
  canReplyToTiebaPage,
  findTiebaReplyReceipt,
  normalizedTiebaReply,
  tiebaParticipationPageScript,
  tiebaReplyEditorSelector,
  tiebaSafeThreadPage,
  tiebaThreadIdFromUrl,
  tiebaThreadUrl,
  type TiebaParticipationPageSnapshot,
} from "./participation-page";
import {
  assertTopicEditor,
  assertTopicForum,
  officialTiebaImage,
  tiebaTopicPageScript,
  tiebaTopicTitleSelector,
  tiebaTopicEditorSelector,
  tiebaTopicSubmitSelector,
  topicReceipt,
  topicReceiptBody,
  topicUnknown,
  topicOwnCandidates,
  topicCreationTime,
  topicText,
  type TiebaTopicPageSnapshot,
} from "./topic-page";

type Go = (url: string) => Promise<void>;
export function tiebaTopicPublisher(
  profile: TiebaBrowserProfile,
  options: {
    pageTimeoutMs?: number;
    resultTimeoutMs?: number;
    visibleProfile?: TiebaBrowserProfile;
  } = {},
): TiebaTopicPublisher {
  const snapshot = (p: Page) =>
    p.evaluate<TiebaTopicPageSnapshot>(tiebaTopicPageScript);
  const settled = async (page: Page) => {
    try {
      await page.waitForFunction(
        `(()=>{const s=${tiebaTopicPageScript};return s.challenge||s.login||(s.forum&&(s.topicTitleCount||s.topicPosts.length||s.listRecognized));})()`,
        undefined,
        { timeout: options.pageTimeoutMs ?? 6000 },
      );
    } catch (e) {
      if (!(e instanceof errors.TimeoutError)) throw e;
    }
    return snapshot(page);
  };
  const validate = (p: TiebaTopicPayload) => {
    if (
      !/^[1-9]\d{0,19}$/.test(p.forumId) ||
      p.title.trim().length < 3 ||
      p.title.length > 30 ||
      p.body.trim().length < 80 ||
      p.body.length > 10000 ||
      p.images.length > 6 ||
      new Set(p.images.map((i) => i.sha256)).size !== p.images.length
    )
      throw new AppError(
        "TIEBA_TOPIC_INVALID",
        "待发布主题目标、长度或配图数量无效。",
      );
    tiebaForumUrl(p.forumName);
    for (const i of p.images)
      if (
        i.bytes.length >= 10 * 1024 * 1024 ||
        !i.bytes.length ||
        !["image/png", "image/jpeg"].includes(i.mime) ||
        (i.mime === "image/png"
          ? !Buffer.from(i.bytes)
              .subarray(0, 8)
              .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : !(i.bytes[0] === 255 && i.bytes[1] === 216)) ||
        createHash("sha256").update(i.bytes).digest("hex") !== i.sha256
      )
        throw new AppError(
          "TIEBA_TOPIC_IMAGES",
          "本地配图与已保存的内容指纹不同。",
        );
  };
  const uploadImages = async (
    page: Page,
    uid: string,
    p: TiebaTopicPayload,
    uploaded: TiebaTopicReceipt["images"],
    firstImageInput?: TiebaTopicLocalImageInput | null,
    beforeUpload?: () => Promise<void>,
  ) => {
    // Upload one file at a time: parallel completion order is not evidence
    // that an editor image URL belongs to a particular local hash.
    for (const image of p.images) {
      const input =
        uploaded.length === 0 && firstImageInput
          ? firstImageInput
          : await prepareTiebaTopicLocalImageInput(
              page,
              options.pageTimeoutMs ?? 6000,
            );
      await beforeUpload?.();
      await input.setFile({
        name: image.name,
        mimeType: image.mime,
        buffer: Buffer.from(image.bytes),
      });
      try {
        await page.waitForFunction(
          `(()=>{const s=${tiebaTopicPageScript};return s.challenge||s.login||(!s.topicUploading&&s.topicEditorImages.length===${uploaded.length + 1}&&s.topicEditorImages.every(u=>u.startsWith('https://')));})()`,
          undefined,
          { timeout: options.resultTimeoutMs ?? 20000 },
        );
      } catch (e) {
        if (!(e instanceof errors.TimeoutError)) throw e;
      }
      const s = await snapshot(page);
      assertTopicForum(s, uid, p);
      if (
        s.topicEditorImages.length !== uploaded.length + 1 ||
        s.topicEditorImages.some((u) => !officialTiebaImage(u)) ||
        new Set(s.topicEditorImages.map(officialTiebaImage)).size !==
          uploaded.length + 1 ||
        uploaded.some(
          (i) =>
            !s.topicEditorImages.some(
              (u) => officialTiebaImage(u) === officialTiebaImage(i.url),
            ),
        )
      )
        throw new AppError(
          "TIEBA_TOPIC_IMAGE_UNCERTAIN",
          "官网尚未提供可核对的完整上传图片。",
        );
      const added = s.topicEditorImages.filter(
        (u) =>
          !uploaded.some(
            (i) => officialTiebaImage(i.url) === officialTiebaImage(u),
          ),
      );
      if (added.length !== 1)
        throw new AppError(
          "TIEBA_TOPIC_IMAGE_UNCERTAIN",
          "无法将新图片与本地文件唯一对应。",
        );
      uploaded.push({ sha256: image.sha256, url: added[0] });
    }
  };
  const readReceipt = async (
    page: Page,
    go: Go,
    uid: string,
    p: TiebaTopicEvidence,
    previous?: TiebaTopicReceipt | null,
    initial?: TiebaTopicPageSnapshot,
    submittedAt?: string,
  ) => {
    const images = previous?.images ?? [];
    const known = previous?.threadId;
    if (known) {
      await go(tiebaThreadUrl(known));
      const s = await settled(page),
        r = topicReceipt(s, uid, p, images);
      if (r) return r;
      return topicUnknown(
        p,
        "官网尚未核实原主题的完整首帖和图文，保留原结果，不会再次发布。",
        images,
        known,
      );
    }
    if (initial && tiebaThreadIdFromUrl(initial.url)) {
      const r = topicReceipt(initial, uid, p, images);
      if (r) return r;
      return topicUnknown(
        p,
        "已取得官网主题地址，首帖证据仍待核对。",
        images,
        tiebaThreadIdFromUrl(initial.url),
      );
    }
    // A bounded read of current official forum candidates is reconciliation, never a replay.
    await go(tiebaForumUrl(p.forumName));
    const s = await settled(page);
    assertTopicForum(s, uid, p);
    const rows = topicOwnCandidates(s, uid, p);
    for (const tid of rows) {
      await go(tiebaThreadUrl(tid));
      const current = await settled(page);
      const created = topicCreationTime(current);
      if (
        !submittedAt ||
        created === null ||
        created < Date.parse(submittedAt) - 5000 ||
        created > Date.now() + 5000
      )
        continue;
      const r = topicReceipt(current, uid, p, images);
      if (r) return r;
    }
    return topicUnknown(
      p,
      "官网当前列表未找到可核实的原主题，未知结果继续保留，不重发。",
      images,
    );
  };
  const repostKey = (account: WebsiteAccount) =>
    `panxu-tieba-repost:${account.id}`;
  const visible = options.visibleProfile ?? profile;
  const openRepostPage = async (
    context: BrowserContext,
    account: WebsiteAccount,
    payload: TiebaTopicPayload,
    url = tiebaForumUrl(payload.forumName),
  ) => {
    const page = await openTiebaEditorPage(context, repostKey(account), url);
    await page.bringToFront();
    return page;
  };
  const replySnapshot = (page: Page) =>
    page.evaluate<TiebaParticipationPageSnapshot>(tiebaParticipationPageScript);
  const readComment = (
    context: BrowserContext,
    uid: string,
    { topic, threadId, body }: TiebaRepostComment,
  ) =>
    withTiebaBusinessPage(context, async (page, go) => {
      const url = tiebaThreadUrl(threadId);
      await go(url);
      const first = await settled(page);
      if (topicReceipt(first, uid, topic, [])?.threadId !== threadId)
        throw new AppError(
          "TIEBA_REPOST_THREAD",
          "官网首帖与本次转帖不一致，请核对已发布的帖子。",
        );
      const thread = {
        threadId,
        forumId: topic.forumId,
        forumName: topic.forumName,
      };
      const findReply = (s: TiebaTopicPageSnapshot) =>
        findTiebaReplyReceipt(
          {
            ...s,
            posts: s.topicPosts.flatMap((post) => {
              const text =
                !post.images.length && !post.truncated
                  ? topicReceiptBody(post, body)
                  : null;
              return text === null ? [] : [{ ...post, text, authorName: "" }];
            }),
          },
          uid,
          thread,
          body,
        );
      const reply = findReply(first);
      if (reply) return reply;
      const last =
        first.lastHref && tiebaSafeThreadPage(first.lastHref, threadId);
      if (!last || last === page.url()) return null;
      await go(last);
      return findReply(await settled(page));
    });
  const publisher: TiebaTopicPublisher = {
    prepareRepostComment(account, uid, comment) {
      assertTiebaAccount(account, uid);
      const { topic, threadId, body } = comment;
      return visible(account, async (context) => {
        const url = tiebaThreadUrl(threadId);
        const page = await openRepostPage(context, account, topic, url);
        const current = await settled(page);
        if (
          !officialBrowserPage(page, ["tieba.baidu.com"]) ||
          current.login ||
          current.challenge
        )
          throw new AppError(
            "TIEBA_REPOST_VERIFY",
            "请在原浏览器完成登录或验证，再打开官网评论框。",
          );
        if (tiebaThreadIdFromUrl(page.url()) !== threadId) {
          if (
            current.topicTitle.trim() ||
            current.editorText.trim() ||
            current.topicEditorImages.length ||
            (await replySnapshot(page)).editorText.trim()
          )
            throw new AppError(
              "TIEBA_REPOST_EDITOR_OCCUPIED",
              "官网编辑器已有未完成的内容，请先在原浏览器处理。",
            );
          await page.goto(url, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
          });
        }
        if (
          topicReceipt(await settled(page), uid, topic, [])?.threadId !==
          threadId
        )
          throw new AppError(
            "TIEBA_REPOST_THREAD",
            "官网首帖与本次转帖不一致，请核对已发布的帖子。",
          );
        await assertTiebaViewer(context, uid);
        if (await readComment(context, uid, comment))
          throw new AppError(
            "TIEBA_REPOST_COMMENT_EXISTS",
            "官网已有匹配的本人评论，请返回核对评论。",
          );
        const thread = {
          threadId,
          forumId: topic.forumId,
          forumName: topic.forumName,
        };
        const before = await replySnapshot(page);
        assertTiebaThreadIdentity(before, uid, thread);
        const text = normalizedTiebaReply(body);
        if (
          !canReplyToTiebaPage(before) ||
          (before.editorText.trim() &&
            normalizedTiebaReply(before.editorText) !== text)
        )
          throw new AppError(
            "TIEBA_REPOST_COMMENT_EDITOR",
            "官网评论框暂不可用或已有内容，请在原浏览器处理后重试。",
          );
        const editor = page
          .locator(tiebaReplyEditorSelector)
          .filter({ visible: true });
        if (!before.editorText.trim()) await editor.fill(body);
        const after = await replySnapshot(page);
        assertTiebaThreadIdentity(after, uid, thread);
        if (normalizedTiebaReply(after.editorText) !== text)
          throw new AppError(
            "TIEBA_REPOST_COMMENT_EDITOR",
            "请在原浏览器核对评论框中的内容。",
          );
        await editor.scrollIntoViewIfNeeded();
        await page.bringToFront();
      });
    },
    reconcileRepostComment(account, uid, comment) {
      assertTiebaAccount(account, uid);
      return profile(account, async (context) => {
        await assertTiebaViewer(context, uid);
        return readComment(context, uid, comment);
      });
    },
    prepareRepost(account, uid, p, beforeHandoff) {
      assertTiebaAccount(account, uid);
      validate(p);
      return visible(account, async (context) => {
        const page = await openRepostPage(context, account, p);
        if (!officialBrowserPage(page, ["tieba.baidu.com"]))
          throw new AppError(
            "TIEBA_REPOST_VERIFY",
            "请在已打开的官网窗口完成登录或验证，再回来继续填稿。",
          );
        const forumUrl = tiebaForumUrl(p.forumName);
        const displayedUrl = new URL(page.url());
        const onTarget =
          /^\/f\/?$/u.test(displayedUrl.pathname) &&
          displayedUrl.searchParams.get("kw") ===
            new URL(forumUrl).searchParams.get("kw");
        if (!onTarget) {
          const current = await settled(page);
          if (current.challenge || current.login)
            throw new AppError(
              "TIEBA_REPOST_VERIFY",
              "请在原官网窗口完成登录或验证，再回来继续填稿。",
            );
          if (
            current.topicTitle.trim() ||
            current.editorText.trim() ||
            current.topicEditorImages.length ||
            (await page
              .locator(modernRepostForm)
              .filter({ visible: true })
              .count())
          )
            throw new AppError(
              "TIEBA_REPOST_EDITOR_OCCUPIED",
              "官网编辑器已有未完成的稿件，请先在原浏览器处理。",
            );
          const response = await page.goto(forumUrl, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
          });
          if (
            !response?.ok() ||
            !officialBrowserPage(page, ["tieba.baidu.com"])
          )
            throw new AppError(
              "TIEBA_REPOST_FORUM",
              "请查看已打开的官网窗口，完成登录或验证后重试。",
            );
        }
        await page
          .locator(
            `${modernRepostEntry}, ${modernRepostForm}, ${tiebaTopicTitleSelector}`,
          )
          .filter({ visible: true })
          .first()
          .waitFor({ state: "visible", timeout: options.pageTimeoutMs ?? 6000 })
          .catch((error) => {
            if (!(error instanceof errors.TimeoutError)) throw error;
          });
        const modern = await prepareModernRepost(
          page,
          p,
          () => assertTiebaViewer(context, uid),
          options.resultTimeoutMs ?? 20000,
        );
        if (modern) {
          await beforeHandoff(modern);
          return;
        }
        const current = await settled(page);
        const filled = (s: TiebaTopicPageSnapshot) =>
          topicText(s.topicTitle) === topicText(p.title) &&
          topicText(s.editorText) === topicText(p.body);
        assertTopicEditor(current, uid, p, filled(current));
        await assertTiebaViewer(context, uid);
        await page.bringToFront();
        const title = page
          .locator(tiebaTopicTitleSelector)
          .filter({ visible: true });
        const editor = page
          .locator(tiebaTopicEditorSelector)
          .filter({ visible: true });
        const beforeFill = await snapshot(page);
        assertTopicEditor(beforeFill, uid, p, filled(beforeFill));
        if (!filled(beforeFill)) {
          await title.fill(p.title);
          await editor.fill(p.body);
        }
        assertTopicEditor(await snapshot(page), uid, p, true);
        const uploaded: TiebaTopicReceipt["images"] = [];
        await uploadImages(page, uid, p, uploaded);
        assertTopicEditor(await snapshot(page), uid, p, true, uploaded);
        await beforeHandoff(uploaded);
      });
    },
    openRepost(account, uid, p) {
      assertTiebaAccount(account, uid);
      return visible(account, async (context) => {
        await openRepostPage(context, account, p);
      });
    },
    async reconcileRepost(account, uid, p, at, previous, threadId) {
      assertTiebaAccount(account, uid);
      if (!Number.isFinite(Date.parse(at)))
        throw new AppError("TIEBA_TOPIC_TIME", "原提交时间无效。");
      const fresh = (current: TiebaTopicPageSnapshot) => {
        const created = topicCreationTime(current);
        return (
          created !== null &&
          created >= Date.parse(at) - 5000 &&
          created <= Date.now() + 5000
        );
      };
      const fromTab = await profile(account, async (context) => {
        if (threadId) {
          await assertTiebaViewer(context, uid);
          return withTiebaBusinessPage(context, async (page, go) => {
            await go(tiebaThreadUrl(threadId));
            const current = await settled(page);
            const receipt = fresh(current)
              ? topicReceipt(current, uid, p, p.images)
              : null;
            return (
              receipt ??
              topicUnknown(
                p,
                "该主题未能核对本次发布的账号、时间和正文。请检查主题帖链接。",
                p.images,
              )
            );
          });
        }
        // A retained tab can show the publication before it is listed on the forum.
        const forumUrl = tiebaForumUrl(p.forumName);
        const page = await lookupEnvironmentPage(
          context,
          repostKey(account),
          forumUrl,
        );
        if (!page || !officialBrowserPage(page, ["tieba.baidu.com"]))
          return null;
        const current = await snapshot(page);
        if (current.challenge || current.login) return null;
        if (tiebaThreadIdFromUrl(current.url)) {
          if (!fresh(current)) return null;
          let receipt: TiebaTopicReceipt | null;
          try {
            receipt = topicReceipt(current, uid, p, p.images);
          } catch {
            // The retained tab may now display another forum or a restricted thread.
            return null;
          }
          if (receipt) await assertTiebaViewer(context, uid);
          return receipt;
        } else if (current.topicReview) {
          assertTopicForum(current, uid, p);
          return {
            ...topicUnknown(p, "官网显示发布内容审核中。", p.images),
            status: "pending_review" as const,
          };
        }
        return null;
      });
      if (fromTab) return fromTab;
      return profile(account, async (context) => {
        await assertTiebaViewer(context, uid);
        return withTiebaBusinessPage(context, (page, go) =>
          readReceipt(
            page,
            go,
            uid,
            p,
            previous ?? topicUnknown(p, "", p.images),
            undefined,
            at,
          ),
        );
      });
    },
    publish(account, uid, p, beforeSubmit, beforePublish) {
      assertTiebaAccount(account, uid);
      validate(p);
      return profile(account, async (context) => {
        await assertTiebaViewer(context, uid);
        return withTiebaBusinessPage(context, async (page, go) => {
          await go(tiebaForumUrl(p.forumName));
          let s = await settled(page);
          assertTopicEditor(s, uid, p);
          const existing = topicOwnCandidates(s, uid, p);
          for (const tid of existing) {
            await go(tiebaThreadUrl(tid));
            const old = await settled(page);
            assertTopicForum(old, uid, p);
            if (
              old.topicPosts.some((post) => {
                const data = post.data as {
                  author?: { user_id?: unknown; id?: unknown };
                  content?: { post_no?: unknown };
                } | null;
                return (
                  Number(data?.content?.post_no) === 1 &&
                  String(data?.author?.user_id ?? data?.author?.id ?? "") ===
                    uid &&
                  !post.truncated &&
                  topicText(post.text) === topicText(p.body)
                );
              })
            )
              throw new AppError(
                "TIEBA_TOPIC_DUPLICATE",
                "官网已有本人相同标题正文的主题，本次不新增发布。",
              );
          }
          if (existing.length) {
            await go(tiebaForumUrl(p.forumName));
            s = await settled(page);
            assertTopicEditor(s, uid, p);
          }
          const title = page
              .locator(tiebaTopicTitleSelector)
              .filter({ visible: true }),
            editor = page
              .locator(tiebaTopicEditorSelector)
              .filter({ visible: true }),
            button = page
              .locator(tiebaTopicSubmitSelector)
              .filter({ visible: true });
          if (
            (await title.count()) !== 1 ||
            (await editor.count()) !== 1 ||
            (await button.count()) !== 1
          )
            throw new AppError("TIEBA_TOPIC_EDITOR", "官网主题控件不唯一。");
          await title.fill(p.title);
          await editor.fill(p.body);
          const declaration = await ensureTiebaAiContentDeclaration(
            page,
            p.aiGenerated === true,
          );
          await assertTiebaViewer(context, uid);
          s = await snapshot(page);
          assertTopicEditor(s, uid, p, true, []);
          const firstImageInput = p.images.length
            ? await prepareTiebaTopicLocalImageInput(
                page,
                options.pageTimeoutMs ?? 6000,
              )
            : null;
          await assertTiebaViewer(context, uid);
          s = await snapshot(page);
          assertTopicEditor(s, uid, p, true, []);
          // Checkpoint precedes both local-image upload and the single publish click.
          await beforeSubmit();
          const uploaded: { sha256: string; url: string }[] = [];
          try {
            await assertTiebaViewer(context, uid);
            s = await snapshot(page);
            assertTopicEditor(s, uid, p, true, []);
            await uploadImages(
              page,
              uid,
              p,
              uploaded,
              firstImageInput,
              beforePublish,
            );
            await assertTiebaViewer(context, uid);
            s = await snapshot(page);
            assertTopicEditor(s, uid, p, true, uploaded);
            await assertTiebaAiContentDeclaration(
              page,
              p.aiGenerated === true,
              declaration,
            );
            await beforePublish();
            await button.click({ timeout: 10000 });
            try {
              await page.waitForFunction(
                `(()=>{const s=${tiebaTopicPageScript};return s.challenge||s.login||s.topicReview||/\\/p\\/[1-9]\\d*/.test(s.url);})()`,
                undefined,
                { timeout: options.resultTimeoutMs ?? 12000 },
              );
            } catch (e) {
              if (!(e instanceof errors.TimeoutError)) throw e;
            }
            await assertTiebaViewer(context, uid);
            s = await snapshot(page);
            assertTopicForum(s, uid, p);
            const r = topicReceipt(s, uid, p, uploaded);
            if (r) return r;
            const unknown = topicUnknown(
              p,
              "原主题已尝试提交，官网首帖尚未核实；仅可核对，不会重放。",
              uploaded,
              tiebaThreadIdFromUrl(s.url),
            );
            if (s.topicReview)
              return {
                ...unknown,
                status: "pending_review",
                message:
                  "官网明确显示主题审核中，发布回执与后续可见性分开记录。",
              };
            return unknown;
          } catch (e) {
            return topicUnknown(
              p,
              `${safeMessage(e)}；提交检查点已保留，只能只读核对，不会再次上传或发布。`,
              uploaded,
              tiebaThreadIdFromUrl(page.url()),
            );
          }
        });
      });
    },
    reconcile(account, uid, p, at, previous) {
      assertTiebaAccount(account, uid);
      validate(p);
      if (!Number.isFinite(Date.parse(at)))
        throw new AppError("TIEBA_TOPIC_TIME", "原提交时间无效。");
      return profile(account, async (context) => {
        await assertTiebaViewer(context, uid);
        return withTiebaBusinessPage(context, async (page, go) => {
          const r = await readReceipt(
            page,
            go,
            uid,
            p,
            previous,
            undefined,
            at,
          );
          await assertTiebaViewer(context, uid);
          return r;
        });
      });
    },
  };
  return publisher;
}
