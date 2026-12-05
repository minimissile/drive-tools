import { prepareOperationPage } from "../browser-page-operation";
import type { BrowserContext, Page } from "playwright-core";
import {
  createTemporaryPage,
  openBackgroundPage,
  pageLedger,
} from "../browser-page-lifecycle";
import { findEnvironmentPage, officialBrowserPage } from "../browser-pages";
import { AppError } from "../errors";
import { captureTiebaModernPage } from "./modern-page";

const tiebaPageLimit = 4;
const openingPages = new WeakMap<ReturnType<typeof pageLedger>, number>();
const managedTiebaPages = new WeakSet<Page>();

async function openTiebaPage(
  context: BrowserContext,
  open: () => Promise<Page>,
) {
  const ledger = pageLedger(context);
  const opening = () => openingPages.get(ledger) ?? 0;
  const countPages = () =>
    context.pages().filter((page) => {
      if (page.isClosed()) return false;
      const url = page.url();
      return (
        (url === "about:blank" && managedTiebaPages.has(page)) ||
        URL.parse(url)?.hostname === "tieba.baidu.com"
      );
    }).length;
  if (countPages() + opening() >= tiebaPageLimit)
    await prepareOperationPage(context);
  if (countPages() + opening() >= tiebaPageLimit)
    throw new AppError(
      "TIEBA_BROWSER_PAGE_LIMIT",
      `当前浏览器已有 ${tiebaPageLimit} 个或更多贴吧页面。请使用现有页面，或关闭闲置的贴吧标签后重试。`,
    );
  openingPages.set(ledger, opening() + 1);
  try {
    const page = await open();
    managedTiebaPages.add(page);
    return page;
  } finally {
    const pending = (openingPages.get(ledger) ?? 1) - 1;
    if (pending) openingPages.set(ledger, pending);
    else openingPages.delete(ledger);
  }
}

export function openTiebaTemporaryPage(
  context: BrowserContext,
  expectedUrl?: string,
  protectOnView = false,
) {
  return openTiebaPage(context, () =>
    createTemporaryPage(
      context,
      expectedUrl,
      () => openBackgroundPage(context),
      protectOnView,
    ),
  );
}

export function openTiebaEditorPage(
  context: BrowserContext,
  key: string,
  url: string,
  matchesTarget?: (page: Page) => boolean,
  beforeNavigation?: (page: Page) => Promise<void>,
  fresh = false,
) {
  const existing = fresh ? new Set(context.pages()) : undefined;
  return findEnvironmentPage(
    context,
    key,
    url,
    (page) => {
      if (existing?.has(page)) return false;
      if (
        !officialBrowserPage(page, [
          "tieba.baidu.com",
          "passport.baidu.com",
          "wappass.baidu.com",
        ])
      )
        return false;
      const current = new URL(page.url());
      return (
        current.pathname !== "/f/user/json_userinfo" &&
        current.pathname !== "/dc/common/tbs" &&
        !current.searchParams.has("panxu_identity_check")
      );
    },
    "interactive",
    () =>
      openTiebaPage(context, async () => {
        const page = await (beforeNavigation
          ? openBackgroundPage(context)
          : context.newPage());
        captureTiebaModernPage(page);
        return page;
      }),
    matchesTarget ?? true,
    beforeNavigation,
  );
}
