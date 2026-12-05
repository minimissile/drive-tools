import {
  prepareOperationPage,
  requireOperationPage,
} from "./browser-page-operation";
import type { BrowserContext, Page } from "playwright-core";
import {
  pageLedger,
  pageTarget,
  recordManagedPage,
  type ManagedPageRole,
} from "./browser-page-lifecycle";

export const officialBrowserPage = (page: Page, hosts: string[]) => {
  const u = new URL(page.url());
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    hosts.includes(u.hostname)
  );
};

export async function lookupEnvironmentPage(
  context: BrowserContext,
  key: string,
  url: string,
  accepts?: (page: Page) => boolean,
) {
  const ledger = pageLedger(context);
  const origin = new URL(url).origin;
  for (const page of context.pages()) {
    if (page.isClosed() || (accepts && !accepts(page))) continue;
    const record = ledger.records.get(await pageTarget(context, page));
    // Target identity survives redirects and CDP reconnects. Page names only permit reuse.
    if (record?.key === key) {
      requireOperationPage(context, page);
      return page;
    }
    if (new URL(page.url()).origin !== origin) continue;
    if (
      await page
        .evaluate((name) => {
          if (window.name === name) return true;
          try {
            return sessionStorage.getItem("panxu:page-key") === name;
          } catch {
            return false;
          }
        }, key)
        .catch(() => false)
    ) {
      requireOperationPage(context, page);
      return page;
    }
  }
  return null;
}

export const findEnvironmentPage = async (
  context: BrowserContext,
  key: string,
  url: string,
  accepts?: (page: Page) => boolean,
  role: ManagedPageRole = "interactive",
  createPage: () => Promise<Page> = () => context.newPage(),
  reuseAddress: boolean | ((page: Page) => boolean) = false,
  beforeNavigation?: (page: Page) => Promise<void>,
): Promise<Page> => {
  const ledger = pageLedger(context);
  const pending = ledger.pending.get(key);
  if (pending) {
    const page = await pending;
    if (!page.isClosed() && (!accepts || accepts(page))) {
      requireOperationPage(context, page);
      return page;
    }
    return findEnvironmentPage(
      context,
      key,
      url,
      accepts,
      role,
      createPage,
      reuseAddress,
    );
  }
  const run = async () => {
    let existing: Page | null = null;
    if (typeof reuseAddress === "function") {
      existing =
        context
          .pages()
          .find(
            (page) =>
              !page.isClosed() &&
              (!accepts || accepts(page)) &&
              reuseAddress(page),
          ) ?? null;
      if (existing) await recordManagedPage(context, existing, { key, role });
    }
    existing ??= await lookupEnvironmentPage(context, key, url, accepts);
    if (!existing && reuseAddress) {
      const address = new URL(url).href;
      existing =
        context
          .pages()
          .find(
            (page) =>
              !page.isClosed() &&
              page.url() === address &&
              (!accepts || accepts(page)),
          ) ?? null;
      if (existing) await recordManagedPage(context, existing, { key, role });
    }
    if (existing) {
      requireOperationPage(context, existing);
      await prepareOperationPage(context);
      return existing;
    }
    await prepareOperationPage(context);
    const page = await createPage();
    requireOperationPage(context, page);
    try {
      const record = {
        key,
        role,
        navigationStatus: undefined as number | undefined,
      };
      await recordManagedPage(context, page, record);
      await beforeNavigation?.(page);
      const navigation = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
      record.navigationStatus = navigation?.status();
      await page.evaluate((name) => {
        window.name = name;
        try {
          sessionStorage.setItem("panxu:page-key", name);
        } catch {}
      }, key);
      return page;
    } catch (error) {
      // Navigation errors can be a login/security page; retain it for inspection.
      throw error;
    }
  };
  const result = run();
  ledger.pending.set(key, result);
  try {
    return await result;
  } finally {
    if (ledger.pending.get(key) === result) ledger.pending.delete(key);
  }
};

export async function environmentPageStatus(
  context: BrowserContext,
  page: Page,
) {
  // Read the current document first: manually recovering a failed editor must
  // not keep reporting the original HTTP failure after a successful refresh.
  const current = await page
    .evaluate(() => {
      const navigation = performance.getEntriesByType("navigation")[0] as
        PerformanceNavigationTiming | undefined;
      const status = (navigation as { responseStatus?: number } | undefined)
        ?.responseStatus;
      return typeof status === "number" && status > 0 ? status : undefined;
    })
    .catch(() => undefined);
  return (
    current ??
    pageLedger(context).records.get(await pageTarget(context, page))
      ?.navigationStatus
  );
}
