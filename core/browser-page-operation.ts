import { AsyncLocalStorage } from "node:async_hooks";
import type { BrowserContext, Page } from "playwright-core";
import {
  pageLedger,
  pageLifecycleStep,
  pageTarget,
  type ManagedPageRecord,
} from "./browser-page-lifecycle";

interface PageOperation {
  context: BrowserContext;
  previous: Set<Page>;
  required: Set<Page>;
  allowReplacement: boolean;
  replacing: boolean;
  eligibleForReplacement?(page: Page): boolean;
  canClean(): boolean;
}
const operations = new AsyncLocalStorage<PageOperation>();

export function limitOperationPageReplacement(
  context: BrowserContext,
  eligible: (page: Page) => boolean,
) {
  const operation = operations.getStore();
  if (operation?.context === context)
    operation.eligibleForReplacement = eligible;
}

export function requireOperationPage(context: BrowserContext, page: Page) {
  const operation = operations.getStore();
  if (operation?.context === context) {
    operation.required.add(page);
    operation.replacing = operation.allowReplacement;
  }
}

export async function hasBrowserPageDraft(page: Page) {
  // An editor may keep its model outside visible inputs. Retain these surfaces
  // even if its current model cannot be read; never read draft text into Node.
  const url = URL.parse(page.url());
  if (
    url &&
    (/(^|\.)editor\.csdn\.net$/.test(url.hostname) ||
      (url.hostname === "mp.csdn.net" &&
        /creation|editor/.test(url.pathname)) ||
      (url.hostname === "www.jianshu.com" &&
        url.pathname.startsWith("/writer")) ||
      (url.hostname === "zhuanlan.zhihu.com" &&
        /write|edit/.test(url.pathname)) ||
      (url.hostname === "mp.weixin.qq.com" &&
        /appmsg|operate_appmsg/.test(url.pathname)) ||
      (url.hostname === "member.bilibili.com" && /upload/.test(url.pathname)))
  )
    return true;
  try {
    for (const frame of page.frames()) {
      if (
        await pageLifecycleStep("old-page-draft", () =>
          frame.evaluate(() => {
            if (
              document.designMode === "on" &&
              document.body?.textContent?.trim()
            )
              return true;
            if (document.querySelector(".monaco-editor,.CodeMirror"))
              return true;
            return [
              ...document.querySelectorAll(
                "textarea,input,[contenteditable=true]",
              ),
            ].some((element) => {
              if (element instanceof HTMLTextAreaElement)
                return !!element.value.trim();
              if (element instanceof HTMLInputElement) {
                if (element.type === "file") return !!element.files?.length;
                if (
                  [
                    "hidden",
                    "button",
                    "submit",
                    "reset",
                    "image",
                    "checkbox",
                    "radio",
                    "search",
                  ].includes(element.type)
                )
                  return false;
                if (/^(q|kw|wd|query|search|keyword)$/i.test(element.name))
                  return false;
                if (
                  location.origin === "https://tieba.baidu.com" &&
                  element.matches("#tb_header_search_form #wd1[name='kw1']")
                )
                  return false;
                return (
                  !!element.value &&
                  (element.value !== element.defaultValue ||
                    /title|subject|content|正文|标题/i.test(
                      element.name + " " + element.id,
                    ))
                );
              }
              return (
                !!element.textContent?.trim() ||
                !!element.querySelector(
                  "img[src],video,audio,canvas,object,embed",
                )
              );
            });
          }),
        )
      )
        return true;
    }
    return false;
  } catch {
    return true;
  }
}

async function closeOldPage(page: Page, record: ManagedPageRecord) {
  if (record.protectionFailure === "old-close-unknown") return;
  let prompted = false;
  const closed = page.waitForEvent("close", { timeout: 2500 }).then(
    () => true,
    () => false,
  );
  const onDialog = async (dialog: import("playwright-core").Dialog) => {
    if (dialog.type() === "beforeunload") prompted = true;
    await dialog.dismiss().catch(() => {});
  };
  page.on("dialog", onDialog);
  // Like temporary cleanup, an already-sent close with an unknown outcome may
  // not be retried. beforeunload confirmation always retains the page.
  record.role = "interactive";
  record.touched = true;
  record.protectionFailure = "old-close-unknown";
  try {
    await pageLifecycleStep("old-page-close", () =>
      page.close({ runBeforeUnload: true }),
    );
    if (await closed) record.protectionFailure = undefined;
    else if (prompted) record.protectionFailure = "before-unload";
  } catch {
    /* Keep an unknown close outcome; do not retry it. */
  } finally {
    page.off("dialog", onDialog);
  }
}

/** User-authorized replacement: old reading tabs, including manually opened
 * ones, are discarded only in the exact profile being used by this operation. */
async function clearPreviousPages(operation: PageOperation) {
  if (!operation.replacing || !operation.canClean()) return;
  const context = operation.context;
  const ledger = pageLedger(context);
  for (const page of operation.previous) {
    if (!operation.canClean()) return;
    if (
      page.isClosed() ||
      operation.eligibleForReplacement?.(page) === false ||
      operation.required.has(page) ||
      context.pages().length <= 1
    )
      continue;
    try {
      const id = await pageTarget(context, page);
      const record = ledger.records.get(id) ?? {
        key: "",
        role: "interactive" as const,
      };
      if (
        ["close-in-flight", "close-unknown", "old-close-unknown"].includes(
          record.protectionFailure ?? "",
        )
      )
        continue;
      if (await hasBrowserPageDraft(page)) {
        record.role = "interactive";
        record.touched = true;
        ledger.records.set(id, record);
        operation.required.add(page);
        continue;
      }
      if (!operation.canClean() || operation.required.has(page)) continue;
      ledger.records.set(id, record);
      await closeOldPage(page, record);
      if (page.isClosed()) ledger.records.delete(id);
      else operation.required.add(page);
    } catch {
      /* Unreadable pages retain their contents and the business result. */
    }
  }
}

/** Before allocating a task tab, release obsolete readers so protected drafts
 * are the only old pages counted toward the platform's tab limit. */
export async function prepareOperationPage(context: BrowserContext) {
  const operation = operations.getStore();
  if (operation?.context === context && operation.allowReplacement) {
    operation.replacing = true;
    await clearPreviousPages(operation);
  }
}

export async function withBrowserPageOperation<T>(
  context: BrowserContext,
  action: () => Promise<T>,
  canClean: () => boolean,
  replacePrevious?: boolean,
): Promise<T> {
  const operation: PageOperation = {
    context,
    previous: new Set(context.pages()),
    required: new Set(),
    allowReplacement: replacePrevious !== false,
    replacing: replacePrevious === true,
    canClean,
  };
  return operations.run(operation, async () => {
    try {
      return await action();
    } finally {
      if (operation.replacing) {
        // Newly opened business pages (and pages the user opened during this call)
        // are current, not old. Existing pages must have been explicitly reused.
        const current = context
          .pages()
          .filter(
            (page) =>
              !page.isClosed() &&
              (!operation.previous.has(page) || operation.required.has(page)),
          );
        if (!current.length && !operation.eligibleForReplacement && canClean()) {
          let hasDraft = false;
          for (const page of context.pages()) {
            if (!page.isClosed() && (await hasBrowserPageDraft(page))) {
              hasDraft = true;
              break;
            }
          }
          if (!hasDraft) {
            const blank = context
              .pages()
              .find((page) => !page.isClosed() && page.url() === "about:blank");
            try {
              operation.required.add(blank ?? (await context.newPage()));
            } catch {}
          }
        }
        if (current.length || !operation.eligibleForReplacement)
          await clearPreviousPages(operation).catch(() => {});
      }
    }
  });
}
