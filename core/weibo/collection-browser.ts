import type { BrowserContext } from "playwright-core";
import type { WeiboCollectionRequest } from "../../shared/weibo-collection";
import {
  createTemporaryPage,
  expectTemporaryPageNavigation,
  releaseTemporaryPage,
} from "../browser-page-lifecycle";
import { AppError } from "../errors";
import { collectionWire, readCollectionWithFallback } from "./collection-api";
import { weiboSearchScript } from "./collection-search-page";

export async function readBitWeiboCollection(
  context: BrowserContext,
  request: WeiboCollectionRequest,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const page = await createTemporaryPage(context, "https://m.weibo.cn/");
  const abort = () => {
    void releaseTemporaryPage(page).catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  const navigate = async (url: string) => {
    signal.throwIfAborted();
    expectTemporaryPageNavigation(page, url);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
  };
  try {
    return await readCollectionWithFallback(
      request,
      signal,
      async (url) => {
        const origin = new URL(url).origin;
        if (new URL(page.url()).origin !== origin) await navigate(`${origin}/`);
        if (new URL(page.url()).origin !== origin)
          throw new AppError(
            "WEIBO_COLLECTION_LOGIN",
            "请在所选账号环境完成微博登录或安全验证后继续。",
          );
        const result = await page.evaluate(async (url) => {
          const response = await fetch(url, {
            credentials: "include",
            headers: {
              Accept: "application/json",
              "X-Requested-With": "XMLHttpRequest",
            },
            signal: AbortSignal.timeout(25_000),
          });
          return { status: response.status, text: await response.text() };
        }, url);
        signal.throwIfAborted();
        return collectionWire(result.status, result.text);
      },
      async (url) => {
        await navigate(url);
        return page.evaluate(weiboSearchScript);
      },
    );
  } finally {
    signal.removeEventListener("abort", abort);
    await releaseTemporaryPage(page);
  }
}
