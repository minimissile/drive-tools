import { errors, type Page } from "playwright-core";
import { AppError } from "../errors";

// The official desktop “回旧版” control saves this preference before reloading.
const legacyPreferenceUrl =
  "https://tieba.baidu.com/c/s/pc/updateSwitch?status=0&_client_type=20&subapp_type=pc";

export async function selectLegacyTiebaVersion(page: Page) {
  const response = await page.goto(legacyPreferenceUrl, {
    waitUntil: "domcontentloaded",
    timeout: 15000,
  });
  const confirmed =
    response?.ok() &&
    !response.request().redirectedFrom() &&
    page.url() === legacyPreferenceUrl &&
    (await page.evaluate(() => {
      const body = document.body?.textContent?.trim();
      if (!body || body.length > 16384) return false;
      try {
        const data = JSON.parse(body);
        const code =
          data?.no ??
          data?.errno ??
          data?.error_code ??
          data?.error?.errno ??
          data?.error;
        return code === 0 || code === "0";
      } catch {
        return false;
      }
    }));
  if (!confirmed)
    throw new AppError(
      "TIEBA_REPOST_LEGACY",
      "官网未确认旧版设置，稿件已保留，可重试发布。",
    );
}

export async function waitForLegacyTiebaEditor(
  page: Page,
  selector: string,
  timeout: number,
) {
  try {
    await page
      .locator(selector)
      .filter({ visible: true })
      .first()
      .waitFor({ state: "visible", timeout });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    throw new AppError(
      "TIEBA_REPOST_LEGACY",
      "目标贴吧未加载旧版编辑器，稿件已保留，可重试发布。",
    );
  }
}
