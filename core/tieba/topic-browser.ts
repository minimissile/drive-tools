import { errors, type Locator, type Page } from "playwright-core";
import { createHash } from "node:crypto";
import { AppError, safeMessage } from "../errors";
import type { TiebaBrowserProfile } from "./types";
import type { WebsiteAccount } from "../../shared/website-accounts";
import type { BrowserContext } from "playwright-core";
import { lookupEnvironmentPage, officialBrowserPage } from "../browser-pages";
import { hasBrowserPageDraft, limitOperationPageReplacement } from "../browser-page-operation";
import { openTiebaEditorPage } from "./browser-tabs";
import { selectLegacyTiebaVersion, waitForLegacyTiebaEditor } from "./legacy-publishing";
import { readTiebaPublishedReply } from "./analysis";
import { resolveLegacyReceiptLinks } from "./legacy-receipt";
import { captureTiebaModernPage, tiebaModernThread } from "./modern-page";
import {
  modernRepostEntry,
  modernRepostForm,
  modernReplyEditor,
  prepareModernRepost,
  prepareModernRepostComment,
} from "./repost-composer";
import type {
  TiebaTopicPublisher,
  TiebaTopicPayload,
  TiebaTopicEvidence,
  TiebaRepostComment,
  TiebaRepostVerification,
} from "./topic-types";
import type { TiebaTopicReceipt } from "../../shared/tieba-topics";
import { tiebaResourcePostLengthIssue } from "../../shared/tieba-publishing";
import {
  assertTiebaAccount,
  assertTiebaEditorViewer,
  assertTiebaViewer,
  clickTiebaControl,
  withTiebaBusinessPage,
  withTiebaPageReader,
} from "./browser-runtime";
import { tiebaForumUrl } from "./autocare-page";
import {
  prepareTiebaTopicLocalImageInput,
  tiebaTopicImageConfirmScript,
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
  tiebaReplyButtonSelector,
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
  topicMatchesSubmissionTime,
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
    preferLegacyRepost?: boolean;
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
  const settledRepost = async (page: Page) => {
    const capture = captureTiebaModernPage(page);
    const legacy = await snapshot(page);
    if (
      legacy.forum ||
      legacy.challenge ||
      legacy.login ||
      !tiebaThreadIdFromUrl(legacy.url)
    )
      return settled(page);
    const modern = await capture.waitThread();
    if (!modern || tiebaThreadIdFromUrl(page.url()) !== modern.thread.id)
      return snapshot(page);
    return { ...legacy, ...modern, url: page.url() };
  };
  const validate = (p: TiebaTopicPayload, manualRepost = false) => {
    const lengthIssue = tiebaResourcePostLengthIssue(p.title, p.body, manualRepost);
    if (lengthIssue) throw new AppError("TIEBA_TOPIC_INVALID", lengthIssue);
    if (
      !/^[1-9]\d{0,19}$/.test(p.forumId) ||
      p.images.length > 6 ||
      new Set(p.images.map((i) => i.sha256)).size !== p.images.length
    )
      throw new AppError(
        "TIEBA_TOPIC_INVALID",
        "待发布主题目标或配图数量无效。",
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
    { firstImageInput, beforeUpload, insertOnly = false }: {
      firstImageInput?: TiebaTopicLocalImageInput | null;
      beforeUpload?: () => Promise<void>;
      insertOnly?: boolean;
    } = {},
  ) => {
    const timeout = options.resultTimeoutMs ?? 20000;
    // Upload one file at a time: parallel completion order is not evidence
    // that an editor image URL belongs to a particular local hash.
    for (const [index, image] of p.images.entries()) {
      const expectedCount = index + 1;
      const input =
        index === 0 && firstImageInput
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
      const waitForImage = (allowConfirmation: boolean) => page.waitForFunction<HTMLElement | boolean>(
        `(() => {
          const s = ${tiebaTopicPageScript};
          if (s.challenge || s.login || (!s.topicUploading &&
            s.topicEditorImages.length === ${expectedCount} &&
            ${insertOnly ? 'true' : "s.topicEditorImages.every(url => url.startsWith('https://'))"})) return true;
          return ${allowConfirmation ? tiebaTopicImageConfirmScript : 'false'};
        })()`,
        undefined,
        { timeout, polling: 100 },
      ).catch((error) => {
        if (!(error instanceof errors.TimeoutError)) throw error;
        return null;
      });
      const observed = await waitForImage(true);
      try {
        const confirm = observed?.asElement();
        if (confirm) {
          assertTopicForum(await snapshot(page), uid, p);
          await confirm.click({ timeout });
          await confirm.waitForElementState("hidden", { timeout });
          await (await waitForImage(false))?.dispose();
        }
      } finally {
        await observed?.dispose();
      }
      const s = await snapshot(page);
      assertTopicForum(s, uid, p);
      if (s.topicUploading)
        throw new AppError("TIEBA_TOPIC_IMAGE_UNCERTAIN", "官网仍显示配图上传中，未点击发表。");
      if (s.topicEditorImages.length !== expectedCount)
        throw new AppError("TIEBA_TOPIC_IMAGE_UNCERTAIN", "官网图片尚未完整插入正文，请检查原浏览器中的插图窗口。");
      if (insertOnly) continue;
      if (s.topicEditorImages.some((url) => !officialTiebaImage(url)))
        throw new AppError("TIEBA_TOPIC_IMAGE_UNCERTAIN", "官网正文中已出现图片，但图片地址尚未核实，未点击发表。");
      if (
        new Set(s.topicEditorImages.map(officialTiebaImage)).size !==
          expectedCount ||
        uploaded.some(
          (i) =>
            !s.topicEditorImages.some(
              (u) => officialTiebaImage(u) === officialTiebaImage(i.url),
            ),
        )
      )
        throw new AppError(
          "TIEBA_TOPIC_IMAGE_UNCERTAIN",
          "官网图片尚未完整插入正文，请检查原浏览器中的插图窗口。",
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
  const checkedTopicReceipt = async (
    page: Page,
    current: TiebaTopicPageSnapshot,
    uid: string,
    p: TiebaTopicEvidence,
    images: TiebaTopicReceipt["images"],
  ) => {
    const receipt = topicReceipt(current, uid, p, images);
    if (receipt || topicText(current.title) !== topicText(p.title)) return receipt;
    const originals = current.topicPosts.filter((post) => {
      const data = post.data as { author?: { user_id?: unknown; id?: unknown }; content?: { post_no?: unknown } } | null;
      return Number(data?.content?.post_no) === 1 &&
        String(data?.author?.user_id ?? data?.author?.id) === uid && !post.truncated;
    });
    if (originals.length !== 1) return null;
    const original = originals[0];
    const checked = await resolveLegacyReceiptLinks(page, original, p.body);
    if (checked === original) return null;
    return topicReceipt({ ...current, topicPosts: current.topicPosts.map((post) =>
      post === original ? checked : post) }, uid, p, images);
  };
  const readReceipt = async (
    page: Page,
    go: Go,
    uid: string,
    p: TiebaTopicEvidence,
    previous?: TiebaTopicReceipt | null,
    initial?: TiebaTopicPageSnapshot,
    submittedAt?: string,
    manualRepost = false,
  ) => {
    const images = previous?.images ?? [];
    const known = previous?.threadId;
    if (known) {
      await go(tiebaThreadUrl(known));
      const s = await (manualRepost ? settledRepost(page) : settled(page));
      const r =
        !manualRepost ||
        (submittedAt && topicMatchesSubmissionTime(s, submittedAt))
          ? await checkedTopicReceipt(page, s, uid, p, images)
          : null;
      if (r) return r;
      return topicUnknown(
        p,
        "官网尚未核实原主题的完整首帖和图文，保留原结果，不会再次发布。",
        images,
        known,
      );
    }
    if (initial && tiebaThreadIdFromUrl(initial.url)) {
      const r = await checkedTopicReceipt(page, initial, uid, p, images);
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
    const s = await snapshot(page);
    let rows: string[] | undefined;
    if (
      manualRepost &&
      !s.listRecognized &&
      !s.forum &&
      !s.login &&
      !s.challenge
    ) {
      const observed = await captureTiebaModernPage(page).wait();
      if (observed) {
        assertTopicForum(
          {
            ...s,
            viewer: { id: observed.viewer.uid, is_login: 1 },
            forum: observed.forum,
          },
          uid,
          p,
        );
        const cards = page.locator("a.thread-content-link:has(.thread-title)");
        await cards
          .first()
          .waitFor({ state: "attached", timeout: 1500 })
          .catch((error) => {
            if (!(error instanceof errors.TimeoutError)) throw error;
          });
        const links = await cards.evaluateAll((items) =>
          items.map((link) => ({
            href: (link as HTMLAnchorElement).href,
            title: link.querySelector(".thread-title")?.textContent ?? "",
          })),
        );
        rows = [
          ...new Set(
            links.flatMap(({ href, title }) => {
              const tid = tiebaThreadIdFromUrl(href);
              return tid && topicText(title) === topicText(p.title)
                ? [tid]
                : [];
            }),
          ),
        ].slice(0, 5);
        if (!rows.length)
          return topicUnknown(
            p,
            "目标贴吧已核实。请使用已发布的主题帖链接核对首帖。",
            images,
          );
      }
    }
    if (!rows) {
      if (manualRepost && !s.challenge && !s.login) {
        await page.waitForFunction(
          `(()=>{const s=${tiebaTopicPageScript};return s.challenge||s.login||(s.listRecognized&&(s.rows.length||s.listEmpty));})()`,
          undefined,
          { timeout: options.pageTimeoutMs ?? 6000 },
        ).catch((error) => {
          if (!(error instanceof errors.TimeoutError)) throw error;
        });
      }
      try {
        rows = topicOwnCandidates(await settled(page), uid, p);
      } catch (error) {
        if (manualRepost && error instanceof AppError && error.code === "TIEBA_TOPIC_LIST")
          return topicUnknown(p, "官网主题列表暂未完整显示。稍后重新核对，或用已发布的主题帖链接核对。", images);
        throw error;
      }
    }
    let found: TiebaTopicReceipt | null = null;
    for (const tid of rows) {
      await go(tiebaThreadUrl(tid));
      const current = await (manualRepost
        ? settledRepost(page)
        : settled(page));
      if (!submittedAt || !topicMatchesSubmissionTime(current, submittedAt)) continue;
      const r = await checkedTopicReceipt(page, current, uid, p, images);
      if (!r) continue;
      if (found)
        return topicUnknown(p, "官网有多个符合本次提交时间的同内容主题，请用本次发布的主题帖链接核对。", images);
      found = r;
    }
    return found ?? topicUnknown(
      p,
      "官网当前列表未找到可核实的原主题，未知结果继续保留，不重发。",
      images,
    );
  };
  const repostKey = (account: WebsiteAccount) =>
    `panxu-tieba-repost:${account.id}`;
  const visible = options.visibleProfile ?? profile;
  const preferLegacy = options.preferLegacyRepost ?? true;
  const publicationLimit = /(?:发帖|发布|回帖|回复).{0,24}(?:达到上限|已达上限|数量上限|次数上限|过于频繁)|(?:超过|达到).{0,12}(?:发帖|发布|回复).{0,8}(?:上限|限制)|(?:操作|请求)(?:太|过于|过)?频繁/u;
  const assertPublicationLimit = async (page: Page) => {
    if (publicationLimit.test((await snapshot(page)).statusText))
      throw new AppError("TIEBA_RATE_LIMITED", "官网提示发布频率或数量受限，本次提交已停止。");
  };
  const verificationScript = `(() => {
    const host = location.hostname;
    if (!['tieba.baidu.com','passport.baidu.com','wappass.baidu.com'].includes(host)) return false;
    return (${tiebaParticipationPageScript}).challenge ||
      (host === 'wappass.baidu.com' && /\\/(?:vcode|captcha|verify)(?:[/?]|$)/i.test(location.href));
  })()`;
  const canNavigateRepostPage = async (page: Page) =>
    officialBrowserPage(page, ["tieba.baidu.com"]) &&
    !(await page.evaluate<boolean>(verificationScript)) &&
    !(await hasBrowserPageDraft(page));
  const waitForVerification = async (page: Page, report: TiebaRepostVerification) => {
    if (!(await page.evaluate<boolean>(verificationScript))) return false;
    report(true);
    try {
      await page.bringToFront();
      await page.waitForFunction(`!(${verificationScript})`, undefined, {
        timeout: 180000,
      });
      return true;
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      throw new AppError("TIEBA_REPOST_CAPTCHA_TIMEOUT", "等待验证码超时，请先在原浏览器完成验证。");
    } finally {
      report(false);
    }
  };
  const submitRepost = async (
    page: Page,
    button: Locator,
    check: () => Promise<unknown>,
    checkpoint: () => Promise<void>,
    report: TiebaRepostVerification,
    editorSelector: string,
    label: RegExp,
  ) => {
    await waitForVerification(page, report);
    await assertPublicationLimit(page);
    // The legacy editor's button uses “发 表” with a space between the characters.
    if (
      (await button.count()) !== 1 ||
      !label.test((await button.innerText()).replace(/\s+/gu, ""))
    )
      throw new AppError("TIEBA_REPOST_SUBMIT", "官网未找到唯一可用的发布按钮。");
    const timeout = options.pageTimeoutMs ?? 6000;
    try {
      await button.click({ trial: true, timeout });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError) || !(await waitForVerification(page, report))) throw error;
      await button.click({ trial: true, timeout });
    }
    await check();
    const beforeUrl = page.url();
    const control = await button.elementHandle({ timeout });
    try {
      await checkpoint();
      if (page.url() !== beforeUrl)
        throw new AppError("TIEBA_REPOST_SUBMIT", "官网提交前页面发生变化，请核对原结果。");
      await control.click({ timeout, noWaitAfter: true });
    } finally {
      await control.dispose().catch(() => {});
    }

    const resultScript = `(args) => {
      if (${verificationScript}) return true;
      const state = ${tiebaTopicPageScript};
      if (location.href !== args.url || state.topicReview || (${publicationLimit}).test(state.statusText)) return true;
      const editor = [...document.querySelectorAll(args.selector)].find(el => el.getClientRects().length);
      return !editor || !(editor.value ?? editor.innerText).trim();
    }`;
    do {
      try {
        await page.waitForFunction(resultScript, {
          url: beforeUrl,
          selector: editorSelector,
        }, { timeout: options.resultTimeoutMs ?? 12000, polling: 100 });
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) throw error;
      }
    } while (await waitForVerification(page, report));
    await assertPublicationLimit(page);
  };
  const openRepostPage = async (
    context: BrowserContext,
    account: WebsiteAccount,
    payload: Pick<TiebaTopicPayload, "forumName">,
    url = tiebaForumUrl(payload.forumName),
    verification?: TiebaRepostVerification,
    prepare = false,
    fresh = false,
  ) => {
    limitOperationPageReplacement(context, (page) =>
      officialBrowserPage(page, ["tieba.baidu.com"]),
    );
    const target = new URL(url);
    const threadId = tiebaThreadIdFromUrl(url);
    const legacyEditor = verification && preferLegacy
      ? (threadId ? tiebaReplyEditorSelector : tiebaTopicTitleSelector)
      : null;
    const matchesTarget = (page: Page) => {
      if (!officialBrowserPage(page, ["tieba.baidu.com"])) return false;
      if (threadId) return tiebaThreadIdFromUrl(page.url()) === threadId;
      const current = new URL(page.url());
      return (
        /^\/f\/?$/u.test(current.pathname) &&
        current.searchParams.getAll("kw").length === 1 &&
        current.searchParams.get("kw") === target.searchParams.get("kw")
      );
    };
    let selectedLegacy = false;
    const selectLegacy = async (page: Page) => {
      try {
        await selectLegacyTiebaVersion(page);
      } catch (error) {
        if (!verification || !(await waitForVerification(page, verification)))
          throw error;
        await selectLegacyTiebaVersion(page);
      }
      selectedLegacy = true;
    };
    const page = await openTiebaEditorPage(
      context,
      repostKey(account),
      url,
      matchesTarget,
      legacyEditor ? selectLegacy : undefined,
      fresh,
    );
    const capture = captureTiebaModernPage(page);
    if (verification) await waitForVerification(page, verification);
    if (legacyEditor) {
      await assertPublicationLimit(page);
      // A reused page may still have the previous version. Switch before
      // navigating it to the new target, and keep any existing draft intact.
      const existingEditor = page.locator(legacyEditor).filter({ visible: true });
      if (!selectedLegacy && (!matchesTarget(page) || !(await existingEditor.count()))) {
        if (!(await canNavigateRepostPage(page)))
          throw new AppError("TIEBA_REPOST_EDITOR_OCCUPIED", "请先在原浏览器处理官网验证或未完成的稿件。");
        await selectLegacy(page);
      }
    }
    if (!matchesTarget(page)) {
      const current = await snapshot(page);
      if (
        !officialBrowserPage(page, ["tieba.baidu.com"]) ||
        current.challenge ||
        current.login
      ) {
        await page.bringToFront();
        throw new AppError(
          "TIEBA_REPOST_VERIFY",
          "请在原浏览器完成登录或验证后重试。",
        );
      }
      if (await hasBrowserPageDraft(page))
        throw new AppError(
          "TIEBA_REPOST_EDITOR_OCCUPIED",
          "官网编辑器已有未完成的内容，请先在原浏览器处理。",
        );
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
      if (!response?.ok() || !matchesTarget(page)) {
        await page.bringToFront();
        throw new AppError(
          "TIEBA_REPOST_FORUM",
          "官网未打开本次选择的贴吧或帖子，请在原浏览器检查。",
        );
      }
    } else if (prepare && !capture.observedNavigation() && await canNavigateRepostPage(page)) {
      // A reconnect to an existing tab has no record of the document's first
      // requests. Read them again on that tab while its editor is still empty.
      const response = await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
      if (verification) await waitForVerification(page, verification);
      if (!response?.ok() || !matchesTarget(page))
        throw new AppError("TIEBA_REPOST_FORUM", "未能在原标签重新核实所选贴吧或帖子。");
    }
    if (legacyEditor) {
      if (verification) await waitForVerification(page, verification);
      await waitForLegacyTiebaEditor(page, legacyEditor, options.pageTimeoutMs ?? 6000);
    }
    await page.bringToFront();
    return page;
  };
  const replySnapshot = (page: Page) =>
    page.evaluate<TiebaParticipationPageSnapshot>(tiebaParticipationPageScript);
  const verifyRepostThread = (
    first: TiebaTopicPageSnapshot,
    uid: string,
    { topic, threadId, images = [] }: TiebaRepostComment,
  ) => {
    if (topicReceipt(first, uid, topic, images)?.threadId !== threadId)
      throw new AppError(
        "TIEBA_REPOST_THREAD",
        "官网首帖与本次转帖不一致，请核对已发布的帖子。",
      );
  };
  const findRepostReply = (
    s: TiebaTopicPageSnapshot,
    uid: string,
    { topic, threadId, body }: TiebaRepostComment,
  ) => {
    const thread = {
      threadId,
      forumId: topic.forumId,
      forumName: topic.forumName,
    };
    return findTiebaReplyReceipt(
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
  };
  const findLatestRepostReply = async (
    page: Page,
    first: TiebaTopicPageSnapshot,
    uid: string,
    comment: TiebaRepostComment,
  ) => {
    const match = findRepostReply(first, uid, comment);
    const capture = captureTiebaModernPage(page).thread();
    if (match || !capture || capture.sort === 1) return match;
    const order = page
      .locator(".sub-tab-container .sub-tab-item")
      .filter({ visible: true, hasText: /^倒序$/u });
    if ((await order.count()) !== 1) return null;
    let latest: ReturnType<typeof tiebaModernThread> = null;
    const observed = page
      .waitForResponse(
        async (response) => {
          const url = new URL(response.url());
          if (
            url.origin !== "https://tieba.baidu.com" ||
            url.pathname !== "/c/f/pb/page_pc" ||
            !response.ok() ||
            response.request().frame() !== page.mainFrame()
          )
            return false;
          const data = tiebaModernThread(
            await response.json().catch(() => null),
          );
          if (data?.thread.id !== comment.threadId || data.sort !== 1)
            return false;
          latest = data;
          return true;
        },
        { timeout: options.pageTimeoutMs ?? 6000 },
      )
      .catch((error) => {
        if (!(error instanceof errors.TimeoutError)) throw error;
        return null;
      });
    await Promise.all([clickTiebaControl(order), observed]);
    const thread = latest as ReturnType<typeof tiebaModernThread>;
    if (!thread || tiebaThreadIdFromUrl(page.url()) !== comment.threadId)
      return null;
    const snapshot = { ...first, ...thread, url: page.url() };
    verifyRepostThread(snapshot, uid, comment);
    return findRepostReply(snapshot, uid, comment);
  };
  const readCommentInPage = async (
    page: Page,
    go: Go,
    uid: string,
    comment: TiebaRepostComment,
    first: TiebaTopicPageSnapshot,
    returnToEditor = false,
  ) => {
    verifyRepostThread(first, uid, comment);
    const reply = await findLatestRepostReply(page, first, uid, comment);
    if (reply) return reply;
    const last = first.lastHref && tiebaSafeThreadPage(first.lastHref, comment.threadId);
    if (!last || last === page.url()) return null;
    const original = page.url();
    try {
      await go(last);
      return findRepostReply(await settledRepost(page), uid, comment);
    } finally {
      if (returnToEditor) await go(original);
    }
  };
  const readComment = (
    context: BrowserContext,
    uid: string,
    comment: TiebaRepostComment,
  ) =>
    withTiebaBusinessPage(
      context,
      async (page, go) => {
        const url = tiebaThreadUrl(comment.threadId);
        await go(url);
        return readCommentInPage(page, go, uid, comment, await settledRepost(page));
      },
      true,
    );
  const publisher: TiebaTopicPublisher = {
    automaticRepost: true,
    prepareRepostComment(account, uid, comment, submission) {
      assertTiebaAccount(account, uid);
      const { topic, threadId, body } = comment;
      return visible(account, async (context) => {
        const url = tiebaThreadUrl(threadId);
        const useLegacy = !!submission && preferLegacy;
        const page = await openRepostPage(context, account, topic, url, submission?.verification, true);
        const current = await snapshot(page);
        if (
          !officialBrowserPage(page, ["tieba.baidu.com"]) ||
          current.login ||
          current.challenge
        )
          throw new AppError(
            "TIEBA_REPOST_VERIFY",
            "请在原浏览器完成登录或验证，再打开官网评论框。",
          );
        const capture = captureTiebaModernPage(page);
        const local = current.forum ? null : (capture.thread() ?? await capture.waitThread());
        const canReadHere = await canNavigateRepostPage(page);
        let existing;
        if (canReadHere && (submission || !local)) {
          existing = await withTiebaPageReader(page, async (page, go) => {
            await go(page.url());
            const first = await settledRepost(page);
            await assertTiebaEditorViewer(page, uid, topic.forumName);
            return readCommentInPage(page, go, uid, comment, first, true);
          });
        } else if (local && !submission) {
          const observed = { ...current, ...local, url: page.url() };
          verifyRepostThread(observed, uid, comment);
          existing = await findLatestRepostReply(page, observed, uid, comment);
        } else {
          await assertTiebaEditorViewer(page, uid, topic.forumName);
          existing = await readComment(context, uid, comment);
        }
        if (existing && submission) return;
        if (existing)
          throw new AppError(
            "TIEBA_REPOST_COMMENT_EXISTS",
            "官网已有匹配的本人评论，请返回核对评论。",
          );
        const timeout = options.pageTimeoutMs ?? 6000;
        const modern = useLegacy ? null : await prepareModernRepostComment(page, threadId, body, timeout);
        if (modern) {
          if (submission) {
            await submitRepost(
              page,
              modern.submitButton,
              async () => {
                await assertTiebaEditorViewer(page, uid, topic.forumName);
                await modern.checkPrepared();
              },
              submission.beforeClick,
              submission.verification,
              modernReplyEditor,
              /^(?:发布|回复)$/u,
            );
          }
          return;
        }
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
        if (submission) {
          const button = page.locator(tiebaReplyButtonSelector).filter({ visible: true });
          await submitRepost(page, button, async () => {
            const current = await replySnapshot(page);
            assertTiebaThreadIdentity(current, uid, thread);
            if (!canReplyToTiebaPage(current) || normalizedTiebaReply(current.editorText) !== text)
              throw new AppError("TIEBA_REPOST_COMMENT_EDITOR", "官网评论框内容发生变化。");
          }, submission.beforeClick, submission.verification, tiebaReplyEditorSelector, /^(?:回复|发表|发布)$/u);
        }
      });
    },
    async reconcileRepostComment(account, uid, comment) {
      assertTiebaAccount(account, uid);
      const reply = await profile(account, async (context) => {
        const url = tiebaThreadUrl(comment.threadId);
        const editor = await lookupEnvironmentPage(context, repostKey(account), url);
        if (editor && await canNavigateRepostPage(editor)) {
          return withTiebaPageReader(editor, async (page, go) => {
            await go(tiebaThreadIdFromUrl(page.url()) === comment.threadId ? page.url() : url);
            const first = await settledRepost(page);
            await assertTiebaEditorViewer(page, uid, comment.topic.forumName);
            return readCommentInPage(page, go, uid, comment, first);
          });
        }
        await assertTiebaViewer(context, uid, comment.topic.forumName);
        return readComment(context, uid, comment);
      });
      if (reply || !comment.submittedAt) return reply;
      return readTiebaPublishedReply({
        threadId: comment.threadId, forumId: comment.topic.forumId, title: comment.topic.title,
        uid, body: comment.body, submittedAt: comment.submittedAt,
      }).catch(() => null);
    },
    prepareRepost(account, uid, p, beforeHandoff, verification) {
      assertTiebaAccount(account, uid);
      validate(p, true);
      return visible(account, async (context) => {
        const useLegacy = !!verification && preferLegacy;
        const filled = (s: TiebaTopicPageSnapshot) =>
          topicText(s.topicTitle) === topicText(p.title) &&
          topicText(s.editorText) === topicText(p.body);
        const openTopic = async (fresh = false) => {
          const page = await openRepostPage(context, account, p, tiebaForumUrl(p.forumName), verification, true, fresh);
          if (useLegacy) {
            const current = await settled(page);
            assertTopicEditor(current, uid, p, filled(current));
          }
          return page;
        };
        const page = await openTopic().catch((error) => {
          if (useLegacy && error instanceof AppError && [
            "TIEBA_REPOST_EDITOR_OCCUPIED",
            "TIEBA_TOPIC_EDITOR_OCCUPIED",
            "TIEBA_TOPIC_EDITOR_CHANGED",
          ].includes(error.code))
            return openTopic(true);
          throw error;
        });
        if (!useLegacy)
          await page
            .locator(`${modernRepostEntry}, ${modernRepostForm}, ${tiebaTopicTitleSelector}`)
            .filter({ visible: true })
            .first()
            .waitFor({ state: "visible", timeout: options.pageTimeoutMs ?? 6000 })
            .catch((error) => {
              if (!(error instanceof errors.TimeoutError)) throw error;
            });
        const modern = useLegacy ? null : await prepareModernRepost(
          page,
          p,
          () => assertTiebaEditorViewer(page, uid, p.forumName),
          options.resultTimeoutMs ?? 20000,
          verification ? async () => { await waitForVerification(page, verification); } : undefined,
        );
        if (modern) {
          if (verification) {
            await submitRepost(
              page,
              modern.submitButton,
              async () => {
                await assertTiebaEditorViewer(page, uid, p.forumName);
                await modern.checkPrepared();
              },
              () => beforeHandoff(modern.uploaded),
              verification,
              modernRepostForm,
              /^发布$/u,
            );
          } else {
            await beforeHandoff(modern.uploaded);
          }
          return;
        }
        if (!useLegacy) {
          const current = await settled(page);
          assertTopicEditor(current, uid, p, filled(current));
        }
        await assertTiebaEditorViewer(page, uid, p.forumName);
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
        await uploadImages(page, uid, p, uploaded, { insertOnly: useLegacy });
        const insertedImages = useLegacy && p.images.length ? p.images.length : undefined;
        const checkedImages = insertedImages ?? uploaded;
        assertTopicEditor(await snapshot(page), uid, p, true, checkedImages);
        if (verification) {
          const button = page.locator(tiebaTopicSubmitSelector).filter({ visible: true });
          await submitRepost(page, button, async () => {
            await assertTiebaEditorViewer(page, uid, p.forumName);
            assertTopicEditor(await snapshot(page), uid, p, true, checkedImages);
          }, () => beforeHandoff(uploaded, insertedImages), verification, tiebaTopicEditorSelector, /^(?:发表|发布)$/u);
        } else {
          await beforeHandoff(uploaded);
        }
      });
    },
    openRepost(account, uid, p, threadId, focusExisting) {
      assertTiebaAccount(account, uid);
      return visible(account, async (context) => {
        const url = threadId ? tiebaThreadUrl(threadId) : tiebaForumUrl(p.forumName);
        if (focusExisting) {
          const page = await lookupEnvironmentPage(context, repostKey(account), url);
          if (
            page &&
            ((await page.evaluate<boolean>(verificationScript)) ||
              (officialBrowserPage(page, ["tieba.baidu.com"]) &&
                tiebaThreadIdFromUrl(page.url()) === threadId && !!threadId))
          ) {
            await page.bringToFront();
            return;
          }
        }
        await openRepostPage(context, account, p, url);
      });
    },
    async reconcileRepost(account, uid, p, at, previous, threadId) {
      assertTiebaAccount(account, uid);
      if (!Number.isFinite(Date.parse(at)))
        throw new AppError("TIEBA_TOPIC_TIME", "原提交时间无效。");
      return profile(account, async (context) => {
        const forumUrl = tiebaForumUrl(p.forumName);
        const knownThread = threadId ?? previous?.threadId;
        const retained = await lookupEnvironmentPage(context, repostKey(account), forumUrl);
        const candidates = new Set([
          retained,
          ...context.pages().filter((page) => {
            if (page.isClosed() || !officialBrowserPage(page, ["tieba.baidu.com"])) return false;
            const current = new URL(page.url());
            return (knownThread && tiebaThreadIdFromUrl(current.href) === knownThread) ||
              (current.pathname === "/f" && current.searchParams.getAll("kw").length === 1 &&
                current.searchParams.get("kw") === new URL(forumUrl).searchParams.get("kw"));
          }),
        ]);
        const read = async (action: (page: Page, go: Go) => Promise<TiebaTopicReceipt>) => {
          const checked = async (page: Page, go: Go) => {
            const result = await action(page, go);
            if (result.status !== "uncertain")
              await assertTiebaEditorViewer(page, uid, p.forumName);
            return result;
          };
          for (const candidate of candidates) {
            if (!candidate || !(await canNavigateRepostPage(candidate))) continue;
            const original = candidate.url();
            return withTiebaPageReader(candidate, async (page, go) => {
              try {
                return await checked(page, go);
              } finally {
                if (candidate !== retained && page.url() !== original && await canNavigateRepostPage(page))
                  await go(original).catch(() => {});
              }
            });
          }
          try {
            return await withTiebaBusinessPage(context, checked, true);
          } catch (error) {
            if (error instanceof AppError && error.code === "TIEBA_BROWSER_PAGE_LIMIT")
              return topicUnknown(p, "当前四个贴吧标签均不可用于核对。原提交结果已保留，释放一个闲置标签后可再次核对。", p.images, knownThread);
            throw error;
          }
        };
        if (threadId) {
          return read(async (page, go) => {
              await go(tiebaThreadUrl(threadId));
              const current = await settledRepost(page);
              const receipt = topicMatchesSubmissionTime(current, at)
                ? await checkedTopicReceipt(page, current, uid, p, p.images)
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
        const page = retained;
        if (page && officialBrowserPage(page, ["tieba.baidu.com"])) {
          let current = await snapshot(page);
          const shownThread = tiebaThreadIdFromUrl(current.url);
          if (!current.challenge && !current.login && shownThread) {
            const captured = captureTiebaModernPage(page).thread();
            if (captured) current = { ...current, ...captured };
            else if (!current.forum && await canNavigateRepostPage(page)) {
              current = await withTiebaPageReader(page, async (page, go) => {
                await go(tiebaThreadUrl(shownThread));
                return settledRepost(page);
              });
            }
            let receipt: TiebaTopicReceipt | null = null;
            try {
              if (topicMatchesSubmissionTime(current, at))
                receipt = await checkedTopicReceipt(page, current, uid, p, p.images);
            } catch {
              // The tab can have moved to a different forum after submitting.
            }
            if (receipt) {
              await assertTiebaEditorViewer(page, uid, p.forumName);
              return receipt;
            }
          } else if (!current.challenge && !current.login && current.topicReview) {
            assertTopicForum(current, uid, p);
            await assertTiebaEditorViewer(page, uid, p.forumName);
            return {
              ...topicUnknown(p, "官网显示发布内容审核中。", p.images),
              status: "pending_review" as const,
            };
          }
        }
        return read(
          (page, go) =>
            readReceipt(
              page,
              go,
              uid,
              p,
              previous ?? topicUnknown(p, "", p.images),
              undefined,
              at,
              true,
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
            await uploadImages(page, uid, p, uploaded, { firstImageInput, beforeUpload: beforePublish });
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
