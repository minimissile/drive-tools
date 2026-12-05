import {
  expectTemporaryPageNavigation,
  releaseTemporaryPage,
} from "../browser-page-lifecycle";
import { captureTiebaModernPage } from "./modern-page";
import { tiebaPageError } from "./page-errors";
import type { BrowserContext, Page, Locator, Route } from "playwright-core";
import type { WebsiteAccount } from "../../shared/website-accounts";
import { AppError } from "../errors";
import { officialBrowserPage } from "../browser-pages";
import { hasBrowserPageDraft } from "../browser-page-operation";
import { verifyBitTieba, type TiebaPageViewer } from "./browser-session";
import { tiebaCurrentUser, tiebaPageIdentityScript } from "./identity";
import { openTiebaTemporaryPage } from "./browser-tabs";

const legacyViewerScript = `(() => {
  if (location.origin !== 'https://tieba.baidu.com') return null;
  const viewer = (${tiebaCurrentUser.toString()})({ ...window.PageData?.user, open_uid: undefined });
  return viewer ? { uid: viewer.uid, document: performance.timeOrigin } : null;
})()`;
type LegacyViewer = { uid: string; document: number };
const verifiedLegacyViewers = new WeakMap<Page, LegacyViewer & { alias: string }>();

/** A background forum can stop producing the animation frames used by a
 * coordinate click. Recheck the ordinary control in the current document and
 * invoke its DOM click once, without activating the user's browser window. */
export async function clickTiebaControl(control: Locator) {
  await control.evaluate(
    (element) => {
      const node = element as HTMLElement & { disabled?: boolean };
      const style = getComputedStyle(node);
      if (
        !node.isConnected ||
        !node.getClientRects().length ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        node.disabled ||
        node.getAttribute("aria-disabled") === "true"
      )
        throw new Error("官网操作控件已不可用，未点击。");
      node.click();
    },
    undefined,
    { timeout: 10000 },
  );
}

export async function assertTiebaViewer(
  context: BrowserContext,
  expectedUid: string,
  forumName?: string,
) {
  const state = await verifyBitTieba(context, forumName);
  assertExpectedViewer(state.hasSession ? state.uid : null, expectedUid);
}

export async function assertTiebaEditorViewer(
  page: Page,
  expectedUid: string,
  forumName: string,
) {
  let viewer: TiebaPageViewer | null;
  try {
    viewer = await page.evaluate(tiebaPageIdentityScript());
  } catch (error) {
    const classified = tiebaPageError(error);
    if (classified instanceof AppError) throw classified;
    throw new AppError(
      "TIEBA_IDENTITY_FAILED",
      "未能在当前贴吧页面核实账号，请在原浏览器检查登录或完成验证后重试。",
    );
  }
  if (viewer?.openUidOnly) {
    const document = page.url();
    const legacy = await page.evaluate<LegacyViewer | null>(legacyViewerScript);
    const verified = verifiedLegacyViewers.get(page);
    if (legacy && verified?.document === legacy.document &&
        verified.uid === legacy.uid && verified.alias === viewer.uid) {
      assertExpectedViewer(legacy.uid, expectedUid);
      return;
    }
    if (legacy && !(await hasBrowserPageDraft(page))) {
      // Recheck the alias against a fresh legacy document before the editor
      // contains user input. A cached PageData UID alone is not sufficient.
      const response = await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
      if (!response?.ok() || page.url() !== document)
        throw new AppError("TIEBA_IDENTITY_UNVERIFIED", "旧版贴吧页面发生变化，请在原标签核对登录。");
      const reloaded = await page.evaluate<LegacyViewer | null>(legacyViewerScript);
      const repeated = await page.evaluate<TiebaPageViewer | null>(tiebaPageIdentityScript());
      if (!reloaded || !repeated?.openUidOnly || repeated.uid !== viewer.uid)
        throw new AppError("TIEBA_IDENTITY_UNVERIFIED", "旧版贴吧页面的登录身份发生变化，请在原标签核对。");
      assertExpectedViewer(reloaded.uid, expectedUid);
      verifiedLegacyViewers.set(page, { ...reloaded, alias: repeated.uid });
      return;
    }
    const current = legacy ? null : await captureTiebaModernPage(page).readCurrentViewer();
    if (current) {
      const repeated = await page.evaluate<TiebaPageViewer | null>(tiebaPageIdentityScript());
      if (page.url() !== document || !repeated?.openUidOnly || repeated.uid !== viewer.uid)
        throw new AppError(
          "TIEBA_IDENTITY_UNVERIFIED",
          "贴吧编辑页的登录身份已变化，请在原浏览器检查后重试。",
        );
      assertExpectedViewer(current.uid, expectedUid);
      return;
    }
    const checked = await verifyBitTieba(page.context(), forumName);
    if (checked.tiebaOpenUid !== viewer.uid)
      throw new AppError(
        "TIEBA_IDENTITY_UNVERIFIED",
        "官网编辑页与后台核验的贴吧登录身份不同，请在原浏览器检查后重试。",
      );
    assertExpectedViewer(checked.uid, expectedUid);
  } else {
    assertExpectedViewer(viewer?.uid, expectedUid);
  }
}

function assertExpectedViewer(
  uid: string | null | undefined,
  expectedUid: string,
) {
  if (!uid)
    throw new AppError(
      "TIEBA_LOGIN_REQUIRED",
      "贴吧登录已失效，请在该账号的官方窗口重新登录。",
    );
  if (uid !== expectedUid)
    throw new AppError(
      "TIEBA_IDENTITY_MISMATCH",
      "贴吧当前身份与任务账号不一致，已停止执行。",
    );
}

/** All requests and navigation belong to a new disposable business page. */
export async function withTiebaBusinessPage<T>(
  context: BrowserContext,
  action: (page: Page, go: (url: string) => Promise<void>) => Promise<T>,
  protectOnView = false,
) {
  const page = await openTiebaTemporaryPage(
    context,
    undefined,
    protectOnView,
  ).catch((error) => {
    throw tiebaPageError(error);
  });
  try {
    return await withTiebaPageReader(page, action);
  } finally {
    await releaseTemporaryPage(page);
  }
}

/** Read on a task-owned tab whose caller has already checked for a draft. */
export async function withTiebaPageReader<T>(
  page: Page,
  action: (page: Page, go: (url: string) => Promise<void>) => Promise<T>,
) {
  captureTiebaModernPage(page);
  let blocked = false;
  const guardNavigation = async (route: Route) => {
      const request = route.request();
      if (
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame()
      ) {
        const url = new URL(request.url());
        if (
          url.origin !== "https://tieba.baidu.com" ||
          url.username ||
          url.password ||
          url.port
        ) {
          blocked = true;
          await route.abort();
          return;
        }
      }
      await route.fallback();
  };
  try {
    await page.route("**/*", guardNavigation);
    const go = async (url: string) => {
      try {
        const target = new URL(url);
        if (
          target.origin === "https://tieba.baidu.com" &&
          !target.username &&
          !target.password &&
          !target.port
        )
          expectTemporaryPageNavigation(page, url);
        const response = await page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: 30000,
        });
        // Chromium can upgrade an HTTP redirect through HSTS before routing it.
        // Inspect the actual chain as well as the final document URL.
        for (
          let request = response?.request() ?? null;
          request;
          request = request.redirectedFrom()
        ) {
          const redirected = await request.response();
          const location = redirected?.headers().location;
          if (location) {
            const destination = new URL(location, request.url());
            if (
              destination.origin !== "https://tieba.baidu.com" ||
              destination.username ||
              destination.password ||
              destination.port
            )
              blocked = true;
          }
        }
        if (
          blocked ||
          !officialBrowserPage(page, ["tieba.baidu.com"]) ||
          (!response?.ok() && page.url() !== new URL(url).href)
        )
          throw new AppError(
            "TIEBA_PAGE_REDIRECT",
            "贴吧页面跳转到登录、验证或非官方地址，已停止本次执行。",
          );
        if (!response?.ok())
          throw new AppError(
            "TIEBA_PAGE_HTTP",
            `贴吧页面暂时不可用（HTTP ${response?.status() ?? "未知"}），请稍后重新检查。`,
          );
      } catch (error) {
        if (blocked)
          throw new AppError(
            "TIEBA_PAGE_REDIRECT",
            "贴吧页面要求跳转到登录、验证或非 HTTPS 地址，已停止本次执行。",
          );
        throw error;
      }
    };
    return await action(page, go);
  } catch (error) {
    throw tiebaPageError(error);
  } finally {
    await page.unroute("**/*", guardNavigation).catch(() => {});
  }
}

export function assertTiebaAccount(
  account: WebsiteAccount,
  expectedUid: string,
) {
  if (
    account.provider !== "tieba" ||
    !/^[1-9]\d{0,19}$/.test(expectedUid) ||
    account.uid !== expectedUid
  )
    throw new AppError(
      "TIEBA_ACCOUNT_INVALID",
      "请使用已核验身份的贴吧账号执行该任务。",
    );
}
