import type { BrowserContext, Page } from "playwright-core";
import type { WebsiteSessionState } from "../../shared/website-accounts";
import {
  expectTemporaryPageNavigation,
  releaseTemporaryPage,
} from "../browser-page-lifecycle";
import { officialBrowserPage } from "../browser-pages";
import { AppError } from "../errors";
import {
  tiebaCurrentUser,
  tiebaPageIdentityScript,
  tiebaHomeIdentityScript,
} from "./identity";
import { tiebaForumUrl } from "./autocare-page";
import { captureTiebaModernPage } from "./modern-page";
import { tiebaPageError } from "./page-errors";
import { openTiebaTemporaryPage } from "./browser-tabs";

const home = "https://tieba.baidu.com/";
const identityDocument = `${home}?panxu_identity_check=1`;
type Viewer = { uid: string; nickname: string; tiebaOpenUid?: string };
export type TiebaPageViewer = {
  uid: string;
  nickname: string;
  openUidOnly?: boolean;
};

async function readViewer(
  page: Page,
  forumName: string,
): Promise<Viewer | null> {
  // Only this disposable document is served locally. The actual same-origin
  // requests still run in the bound profile with its cookies and network.
  await page.route(identityDocument, (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { "Cache-Control": "no-store" },
      body: "<!doctype html><title>贴吧账号检查</title>",
    }),
  );
  const opened = await page.goto(identityDocument, {
    waitUntil: "domcontentloaded",
    timeout: 10000,
  });
  if (!opened?.ok() || page.url() !== identityDocument)
    throw new AppError("TIEBA_IDENTITY_LOAD", "未能初始化贴吧账号检查。");
  // Only this reader may navigate. Keep login cookies on the official HTTPS origin.
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (
      request.isNavigationRequest() &&
      request.frame() === page.mainFrame() &&
      new URL(request.url()).origin !== "https://tieba.baidu.com"
    )
      return route.abort();
    await route.fallback();
  });
  let identity: TiebaPageViewer | null;
  try {
    identity = await page.evaluate<TiebaPageViewer | null>(
      tiebaPageIdentityScript(true),
    );
  } catch (error) {
    // Some legacy pages supply only home PageData. Read that compatibility
    // source in this same background reader, never by opening a JSON document.
    if (!(error instanceof Error) || !error.message.includes("未返回账号数据"))
      throw error;
    expectTemporaryPageNavigation(page, home);
    const response = await page.goto(home, {
      waitUntil: "domcontentloaded",
      timeout: 10000,
    });
    const viewer =
      response?.ok() && officialBrowserPage(page, ["tieba.baidu.com"])
        ? await page.evaluate<Viewer | null>(tiebaHomeIdentityScript(true))
        : null;
    if (!viewer) throw error;
    return viewer;
  }
  if (!identity?.openUidOnly) return identity;

  // The forum front end sends its own request. Wait for its evidence rather
  // than guessing request parameters or using an open UID as the canonical ID.
  const capture = captureTiebaModernPage(page);
  const target = tiebaForumUrl(forumName);
  expectTemporaryPageNavigation(page, target);
  const response = await page.goto(target, {
    waitUntil: "domcontentloaded",
    timeout: 15000,
  });
  const current = new URL(page.url());
  if (
    !response?.ok() ||
    !officialBrowserPage(page, ["tieba.baidu.com"]) ||
    !/^\/f\/?$/u.test(current.pathname) ||
    current.searchParams.get("kw") !== new URL(target).searchParams.get("kw")
  )
    throw new AppError(
      "TIEBA_IDENTITY_LOAD",
      "未能打开用于核验账号的目标贴吧，请在原浏览器检查官网页面。",
    );
  const legacy = await page.evaluate<Viewer | null>(`(() => {
    const user = window.PageData?.user;
    return (${tiebaCurrentUser.toString()})({ ...user, open_uid: undefined });
  })()`);
  const canonical =
    legacy ?? (await capture.wait())?.viewer ?? capture.viewer();
  const repeated =
    canonical &&
    (await page.evaluate<TiebaPageViewer | null>(tiebaPageIdentityScript()));
  if (!canonical || !repeated?.openUidOnly || repeated.uid !== identity.uid)
    throw new AppError(
      "TIEBA_IDENTITY_UNVERIFIED",
      "目标贴吧未返回可与当前账号对应的原始 UID，请在原浏览器检查登录后重试。",
    );
  return { ...canonical, tiebaOpenUid: identity.uid };
}

export async function verifyBitTieba(
  context: BrowserContext,
  forumName = "贴吧",
): Promise<WebsiteSessionState> {
  const page = await openTiebaTemporaryPage(
    context,
    identityDocument,
    true,
  ).catch((error) => {
    throw tiebaPageError(error);
  });
  try {
    const identity = await readViewer(page, forumName);
    return {
      ...(identity?.tiebaOpenUid
        ? { tiebaOpenUid: identity.tiebaOpenUid }
        : {}),
      hasSession: !!identity,
      uid: identity?.uid ?? null,
      nickname: identity?.nickname ?? null,
      checkedAt: new Date().toISOString(),
      windowOpen: false,
      expired: !identity,
      error: identity
        ? null
        : "贴吧尚未登录，请打开此账号的指纹窗口登录后再检查。",
    };
  } catch (error) {
    const classified = tiebaPageError(error);
    if (classified instanceof AppError) throw classified;
    throw new AppError(
      "TIEBA_IDENTITY_FAILED",
      "贴吧身份检查未完成，请检查此指纹环境的网络并在官方窗口完成登录或安全验证后重试。",
    );
  } finally {
    await releaseTemporaryPage(page);
  }
}
