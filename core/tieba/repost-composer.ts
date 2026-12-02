import type { Locator, Page } from "playwright-core";
import type { TiebaTopicReceipt } from "../../shared/tieba-topics";
import { AppError } from "../errors";
import { tiebaForumUrl } from "./autocare-page";
import { clickTiebaControl } from "./browser-runtime";
import {
  officialTiebaImage,
  tiebaReceiptLinkLabel,
  tiebaReceiptLinkTarget,
  topicText,
} from "./topic-page";
import type { TiebaTopicPayload } from "./topic-types";
import {
  normalizedTiebaReply,
  tiebaThreadIdFromUrl,
} from "./participation-page";

export const modernRepostEntry =
  ".forum-info .forum-operate .operate-btn.publish";
export const modernRepostForm = ".main-content .image-post";
const modernRepostSubmit =
  ".footer-safe-issue > .issue-btn:not(.button-wrapper--disabled)";
export const modernReplyEditor =
  '.ql-editor[contenteditable="true"][data-placeholder*="参与讨论"]';
const modernTitle =
  '.ql-editor[contenteditable="true"][data-placeholder*="输入贴子标题"]';
const modernBody =
  '.ql-editor[contenteditable="true"][data-placeholder*="请输入正文"]';
const modernImageInput =
  'input.input-uploadimg[type="file"][accept="image/png, image/jpeg"]';

type EditorPart = string | { label: string; urls: string[] };

async function readRepostEditor(editor: Locator, expected: string, timeout: number) {
  const { parts, images, readable } = await editor.evaluate(
    (root) => {
      const parts: EditorPart[] = [];
      const images: string[] = [];
      const reader = {
        read(node: Node): boolean {
          if (node.nodeType === Node.TEXT_NODE) {
            parts.push(node.textContent ?? "");
            return true;
          }
          if (!(node instanceof HTMLElement))
            return node.nodeType === Node.COMMENT_NODE;
          if (node instanceof HTMLAnchorElement) {
            const cards = node.querySelectorAll(".editor-blot-link[data-url]");
            if (cards.length && (cards.length !== 1 || !node.matches("a.blot-link")))
              return false;
            const cardUrl = cards[0]?.getAttribute("data-url");
            const href = node.getAttribute("href");
            const urls = [cardUrl, href].filter((url): url is string => !!url);
            if (!urls.length || (cards.length && !cardUrl)) return false;
            parts.push({ label: node.innerText.trim(), urls });
            return true;
          }
          if (node instanceof HTMLImageElement) {
            images.push(node.currentSrc || node.src);
            return true;
          }
          if (node.matches("video, audio, iframe, object, embed, [data-url]"))
            return false;
          if (![...node.childNodes].every(reader.read)) return false;
          if (node.matches("br, p, div, li")) parts.push("\n");
          return true;
        },
      };
      return { readable: [...root.childNodes].every(reader.read), parts, images };
    },
    undefined,
    { timeout },
  );
  if (!readable) return { text: null, images, priorLinkSplice: false };
  const links = new Set(expected.match(/https:\/\/[^\s<>"'，。；）)]+/gu) ?? []);
  const rendered: string[] = [];
  const cards: number[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      rendered.push(part);
      continue;
    }
    const target = tiebaReceiptLinkTarget(part.urls[0]);
    if (
      !target ||
      !links.has(target) ||
      (!tiebaReceiptLinkLabel(part.label) && part.label !== target) ||
      part.urls.some((url) => tiebaReceiptLinkTarget(url) !== target)
    ) return { text: null, images, priorLinkSplice: false };
    cards.push(rendered.length);
    rendered.push(target);
  }
  // The old one-shot input let Quill move the card two characters too early
  // at a blank paragraph, leaving both the moved text and the URL tail.
  const legacy = /^([\s\S]+)\n\n(https:\/\/[^\s]+)$/u.exec(expected);
  const card = cards[0];
  const priorLinkSplice = !!legacy && links.size === 1 && cards.length === 1 &&
    rendered[card] === legacy[2] &&
    rendered.slice(0, card).join("").replace(/\n+$/u, "") === legacy[1].slice(0, -2) &&
    rendered.slice(card + 1).join("").replace(/\n+$/u, "") === legacy[1].slice(-2) + legacy[2].slice(-2);
  return { text: rendered.join(""), images, priorLinkSplice };
}

async function fillRepostEditor(page: Page, editor: Locator, text: string, timeout: number) {
  await editor.focus({ timeout });
  // Native paragraph breaks keep Quill's document and link-card positions aligned.
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (index) await page.keyboard.press("Enter");
    if (line) await page.keyboard.insertText(line);
  }
}

export async function prepareModernRepostComment(
  page: Page,
  threadId: string,
  text: string,
  timeout: number,
) {
  const entry = page
    .locator(".pc-pb-reply-box .reply-input .box")
    .filter({ visible: true });
  const editor = page
    .locator(modernReplyEditor)
    .filter({ visible: true });
  if (!(await entry.count()) && !(await editor.count())) return null;
  const assertThread = () => {
    if (tiebaThreadIdFromUrl(page.url()) !== threadId)
      throw new AppError(
        "TIEBA_REPOST_THREAD",
        "官网评论框不在本次转帖的帖子里。",
      );
  };
  assertThread();
  if (!(await editor.count())) {
    if ((await entry.count()) !== 1)
      throw new AppError("TIEBA_REPOST_COMMENT_EDITOR", "官网评论入口不唯一。");
    await clickTiebaControl(entry);
  }
  const expected = normalizedTiebaReply(text);
  async function readComment() {
    assertThread();
    const { text: actual, images } = await readRepostEditor(editor, text, timeout);
    assertThread();
    return actual === null || images.length ? null : normalizedTiebaReply(actual);
  }
  const value = await readComment();
  if (value === null || (value && value !== expected))
    throw new AppError(
      "TIEBA_REPOST_COMMENT_EDITOR",
      "官网评论框已有内容，请先在原浏览器处理。",
    );
  if (!value) await fillRepostEditor(page, editor, text, timeout);
  async function checkPrepared() {
    if ((await readComment()) !== expected)
      throw new AppError(
        "TIEBA_REPOST_COMMENT_EDITOR",
        "官网评论内容或网盘链接发生变化，请核对后重试。",
      );
  }
  await checkPrepared();
  await editor.scrollIntoViewIfNeeded();
  return {
    checkPrepared,
    submitButton: page
      .locator(".content-box")
      .filter({ has: editor })
      .locator(".actions .publish-btn:not(.button-wrapper--disabled)")
      .filter({ visible: true }),
  };
}

export async function prepareModernRepost(
  page: Page,
  payload: TiebaTopicPayload,
  verify: () => Promise<void>,
  timeout: number,
  waitForVerification?: () => Promise<void>,
) {
  const form = page.locator(modernRepostForm).filter({ visible: true });
  const entry = page.locator(modernRepostEntry).filter({ visible: true });
  if (!(await form.count()) && !(await entry.count())) return null;

  const target = new URL(tiebaForumUrl(payload.forumName));
  function assertTarget() {
    const url = new URL(page.url());
    if (
      url.origin !== target.origin ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname !== target.pathname ||
      url.searchParams.getAll("kw").length !== 1 ||
      url.searchParams.get("kw") !== target.searchParams.get("kw")
    )
      throw new AppError("TIEBA_REPOST_FORUM", "官网没有打开本次选择的贴吧。");
  }
  assertTarget();
  await verify();
  assertTarget();
  if (!(await form.count())) {
    if (
      (await entry.count()) !== 1 ||
      !/^(?:发贴|发帖)$/.test((await entry.innerText()).trim())
    )
      throw new AppError("TIEBA_REPOST_EDITOR", "官网发帖入口不唯一。");
    await clickTiebaControl(entry);
  }
  await form.waitFor({ state: "visible", timeout });
  const title = form.locator(modernTitle).filter({ visible: true });
  const body = form.locator(modernBody).filter({ visible: true });
  const uploaded: TiebaTopicReceipt["images"] = [];
  function occupied() {
    return new AppError(
      "TIEBA_REPOST_EDITOR_OCCUPIED",
      "官网已有不同内容或未确认的图片。请保留原稿，并在官网检查后重试。",
    );
  }
  async function check(requireText = true) {
    await waitForVerification?.();
    assertTarget();
    const state = await form.evaluate(
      (root, selector) => {
        const titles = [...root.querySelectorAll<HTMLElement>(selector)].filter(
          (element) =>
            !!element.getClientRects().length &&
            getComputedStyle(element).visibility !== "hidden",
        );
        const content = root.closest<HTMLElement>(".main-content");
        const destination =
          content?.innerText
            .split(/\n+/u)
            .map((part) => part.trim())
            .filter(Boolean) ?? [];
        const position = destination.indexOf("发布到吧");
        return {
          title: titles.length === 1 ? titles[0].innerText : null,
          destination: position < 0 ? "" : (destination[position + 1] ?? ""),
          challenge: [
            ...document.querySelectorAll(
              '#captcha,.verify-dialog,iframe[src*="captcha"],iframe[src*="wappass.baidu.com"]',
            ),
          ].some(
            (element) =>
              !!element.getClientRects().length &&
              getComputedStyle(element).visibility !== "hidden",
          ),
        };
      },
      modernTitle,
      { timeout },
    );
    if (
      state.challenge ||
      ![payload.forumName, `${payload.forumName}吧`].some(
        (name) => topicText(name) === topicText(state.destination),
      )
    )
      throw new AppError(
        "TIEBA_REPOST_VERIFY",
        "请核对官网发帖目标，若出现验证请在原窗口完成。",
      );
    if (state.title === null || (await body.count()) !== 1) throw occupied();
    const editor = await readRepostEditor(body, payload.body, timeout);
    const titleMatches = topicText(state.title) === topicText(payload.title);
    const repair =
      !requireText && titleMatches && !editor.images.length && editor.priorLinkSplice;
    assertTarget();
    if (
      editor.text === null ||
      ((requireText || state.title.trim()) && !titleMatches) ||
      (!repair && (requireText || editor.text.trim()) &&
        topicText(editor.text) !== topicText(payload.body))
    )
      throw occupied();
    return { title: state.title, body: editor.text, images: editor.images, repair };
  }
  const before = await check(false);
  if (before.images.length) throw occupied();
  if (!before.title.trim()) {
    await title.focus({ timeout });
    await page.keyboard.insertText(payload.title);
  }
  if (before.repair) {
    await body.selectText({ timeout });
    await page.keyboard.press("Backspace");
    const empty = await check(false);
    if (empty.body.trim() || empty.images.length) throw occupied();
  }
  if (before.repair || !before.body.trim())
    await fillRepostEditor(page, body, payload.body, timeout);
  await check();
  for (const image of payload.images) {
    await body.focus({ timeout });
    const input = page
      .locator(".main-content")
      .filter({ has: page.locator(".image-post").filter({ visible: true }) })
      .locator(modernImageInput);
    if ((await input.count()) !== 1)
      throw new AppError(
        "TIEBA_TOPIC_IMAGE_CONTROL",
        "官网未找到唯一的图片上传控件。",
      );
    await input.setInputFiles(
      {
        name: image.name,
        mimeType: image.mime,
        buffer: Buffer.from(image.bytes),
      },
      { timeout },
    );
    const deadline = Date.now() + timeout;
    let added: string[] = [];
    do {
      const state = await check();
      const known = new Set(uploaded.map(({ url }) => officialTiebaImage(url)));
      const images = state.images.filter((url) => !!officialTiebaImage(url));
      if (
        images.length === uploaded.length + 1 &&
        uploaded.every(({ url }) =>
          images.some(
            (value) => officialTiebaImage(value) === officialTiebaImage(url),
          ),
        )
      ) {
        added = images.filter((url) => !known.has(officialTiebaImage(url)));
        if (added.length === 1) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    if (added.length !== 1)
      throw new AppError(
        "TIEBA_TOPIC_IMAGE_UNCERTAIN",
        "官网尚未回显本次配图，请在原编辑器核对后重试。",
      );
    uploaded.push({ sha256: image.sha256, url: added[0] });
  }
  return {
    uploaded,
    submitButton: page
      .locator(".publisher-container")
      .filter({ has: form })
      .locator(modernRepostSubmit)
      .filter({ visible: true }),
    async checkPrepared() {
      const state = await check();
      if (
        state.images.length !== uploaded.length ||
        uploaded.some(({ url }, index) =>
          officialTiebaImage(url) !== officialTiebaImage(state.images[index]),
        )
      ) throw occupied();
    },
  };
}
