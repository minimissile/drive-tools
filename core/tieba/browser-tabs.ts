import { prepareOperationPage } from "../browser-page-operation";
import type { BrowserContext, Page } from "playwright-core";
import { createTemporaryPage, pageLedger } from "../browser-page-lifecycle";
import { findEnvironmentPage } from "../browser-pages";
import { AppError } from "../errors";

const tiebaPageLimit = 4;
const openingPages = new WeakMap<ReturnType<typeof pageLedger>, number>();
const managedTiebaPages = new WeakSet<Page>();

async function openTiebaPage(
  context: BrowserContext,
  open: () => Promise<Page>,
) {
  await prepareOperationPage(context);
  const ledger = pageLedger(context);
  const opening = openingPages.get(ledger) ?? 0;
  const existing = context.pages().filter((page) => {
    if (page.isClosed()) return false;
    const url = page.url();
    return (
      (url === "about:blank" && managedTiebaPages.has(page)) ||
      URL.parse(url)?.hostname === "tieba.baidu.com"
    );
  }).length;
  if (existing + opening >= tiebaPageLimit)
    throw new AppError(
      "TIEBA_BROWSER_PAGE_LIMIT",
      `当前浏览器已有 ${tiebaPageLimit} 个或更多贴吧页面。请使用现有页面，或关闭闲置的贴吧标签后重试。`,
    );
  openingPages.set(ledger, opening + 1);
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
) {
  return openTiebaPage(context, () =>
    createTemporaryPage(context, expectedUrl),
  );
}

export function openTiebaEditorPage(
  context: BrowserContext,
  key: string,
  url: string,
) {
  return findEnvironmentPage(context, key, url, undefined, "interactive", () =>
    openTiebaPage(context, () => context.newPage()),
  );
}
