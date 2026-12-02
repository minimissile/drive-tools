import { errors, type Page } from "playwright-core";
import { AppError } from "../errors";
import { hasBrowserPageDraft } from "../browser-page-operation";
import { officialBrowserPage } from "../browser-pages";
import { tiebaThreadIdFromUrl } from "./participation-page";

const labels = ["回旧版", "返回旧版", "切换到旧版", "切换旧版"];
const legacyLabel = new RegExp(`^(?:${labels.join("|")})$`, "u");
const labeledControls = labels.flatMap((label) => [
  `[title="${label}"]`, `[aria-label="${label}"]`,
]).join(", ");

export async function useLegacyTiebaPublishing(page: Page, legacyEditor: string, timeout: number) {
  const editor = page.locator(legacyEditor).filter({ visible: true });
  if (await editor.count()) return;
  const target = new URL(page.url());
  if (!officialBrowserPage(page, ["tieba.baidu.com"]) || await hasBrowserPageDraft(page))
    throw new AppError("TIEBA_REPOST_EDITOR_OCCUPIED", "官网当前页面有未完成的内容，请先在原标签处理再切换旧版。");

  const named = page.getByRole("button", { name: legacyLabel })
    .or(page.getByRole("link", { name: legacyLabel }))
    .or(page.locator(labeledControls))
    .filter({ visible: true });
  try {
    await editor.or(named).first().waitFor({ state: "visible", timeout: Math.min(timeout, 1200) });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
  }
  if (await editor.count()) return;
  if ((await named.count()) === 1) {
    // An official version link can be followed on the same tab if it normally opens a new one.
    await named.evaluate((element) => {
      if (element.getBoundingClientRect().top > 180)
        throw Error("未在贴吧顶部找到版本切换入口");
      const link = element.closest("a[href]");
      if (!(link instanceof HTMLAnchorElement)) return;
      const url = new URL(link.href, location.href);
      if (/^javascript:\s*(?:void\(0\))?;?$/iu.test(link.href)) return;
      if (url.origin !== location.origin || url.username || url.password || url.port)
        throw Error("旧版入口的地址不是贴吧官网");
      link.target = "_self";
    });
    await named.click({ timeout });
  } else if (!(await named.count())) {
    // Some versions show the icon's name only when hovered, beside the header's publish button.
    const publish = page.getByText(/^[+＋]?\s*发帖$/u, { exact: true })
      .filter({ visible: true }).first();
    const box = await publish.boundingBox({ timeout: 600 }).catch(() => null);
    if (box && box.y < 180 && box.width < 260) {
      const tooltip = page.getByText(legacyLabel, { exact: true }).filter({ visible: true });
      const y = box.y + box.height / 2;
      for (const distance of [28, 48, 68, 88]) {
        const x = box.x + box.width + distance;
        await page.mouse.move(x, y);
        try {
          await tooltip.waitFor({ state: "visible", timeout: 400 });
          await page.mouse.click(x, y);
          break;
        } catch (error) {
          if (!(error instanceof errors.TimeoutError)) throw error;
        }
      }
    }
  }

  try {
    await editor.first().waitFor({ state: "visible", timeout });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    throw new AppError("TIEBA_REPOST_LEGACY", "官网旧版编辑器尚未打开，请在当前贴吧标签点击「回旧版」后继续。");
  }
  const current = new URL(page.url());
  const thread = tiebaThreadIdFromUrl(target.href);
  if (!officialBrowserPage(page, ["tieba.baidu.com"]) || (thread
    ? tiebaThreadIdFromUrl(current.href) !== thread
    : !/^\/f\/?$/u.test(current.pathname) || current.searchParams.getAll("kw").length !== 1 ||
      current.searchParams.get("kw") !== target.searchParams.get("kw")))
    throw new AppError("TIEBA_REPOST_LEGACY", "旧版页面未保留原贴吧或主题帖，请核对后重试。");
}
