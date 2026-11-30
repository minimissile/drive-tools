import type { Page } from "playwright-core";
import type { TiebaTopicReceipt } from "../../shared/tieba-topics";
import { AppError } from "../errors";
import { tiebaForumUrl } from "./autocare-page";
import { clickTiebaControl } from "./browser-runtime";
import { officialTiebaImage, topicText } from "./topic-page";
import type { TiebaTopicPayload } from "./topic-types";

export const modernRepostEntry =
  ".forum-info .forum-operate .operate-btn.publish";
export const modernRepostForm = ".main-content .image-post";
const modernTitle =
  '.ql-editor[contenteditable="true"][data-placeholder*="输入贴子标题"]';
const modernBody =
  '.ql-editor[contenteditable="true"][data-placeholder*="请输入正文"]';
const modernImageInput =
  'input.input-uploadimg[type="file"][accept="image/png, image/jpeg"]';

export async function prepareModernRepost(
  page: Page,
  payload: TiebaTopicPayload,
  verify: () => Promise<void>,
  timeout: number,
): Promise<TiebaTopicReceipt["images"] | null> {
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
    assertTarget();
    const state = await form.evaluate(
      (root, selectors) => {
        const editors = selectors.map((selector) =>
          [...root.querySelectorAll<HTMLElement>(selector)].filter(
            (element) =>
              !!element.getClientRects().length &&
              getComputedStyle(element).visibility !== "hidden",
          ),
        );
        const content = root.closest<HTMLElement>(".main-content");
        const destination =
          content?.innerText
            .split(/\n+/u)
            .map((part) => part.trim())
            .filter(Boolean) ?? [];
        const position = destination.indexOf("发布到吧");
        return {
          title: editors[0].length === 1 ? editors[0][0].innerText : null,
          body: editors[1].length === 1 ? editors[1][0].innerText : null,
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
          images:
            editors[1].length === 1
              ? [...editors[1][0].querySelectorAll("img")].map(
                  (image) => image.currentSrc || image.src,
                )
              : [],
        };
      },
      [modernTitle, modernBody],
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
    if (
      state.title === null ||
      state.body === null ||
      ((requireText || state.title.trim()) &&
        topicText(state.title) !== topicText(payload.title)) ||
      ((requireText || state.body.trim()) &&
        topicText(state.body) !== topicText(payload.body))
    )
      throw occupied();
    return state;
  }
  const before = await check(false);
  if (before.images.length) throw occupied();
  if (!before.title?.trim()) {
    await title.focus({ timeout });
    await page.keyboard.insertText(payload.title);
  }
  if (!before.body?.trim()) {
    await body.focus({ timeout });
    await page.keyboard.insertText(payload.body);
  }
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
  return uploaded;
}
