import { BrowserWindow, type Session } from "electron";
import type { WeiboCollectionRequest } from "../shared/weibo-collection";
import {
  collectionWire,
  readCollectionWithFallback,
} from "../core/weibo/collection-api";
import { weiboSearchScript } from "../core/weibo/collection-search-page";

/** Electron's session network stack retains the selected environment's proxy and cookies. */
export async function readNativeWeiboCollection(
  profile: Session,
  request: WeiboCollectionRequest,
  signal: AbortSignal,
) {
  const read = async (url: string) => {
    const response = await profile.fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Referer: new URL(url).origin + "/",
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
    });
    return collectionWire(response.status, await response.text());
  };
  return readCollectionWithFallback(request, signal, read, async (url) => {
    const reader = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: profile,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    reader.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const allowed = (raw: string) => {
      try {
        const url = new URL(raw);
        return (
          url.protocol === "https:" &&
          (url.hostname === "weibo.com" || url.hostname.endsWith(".weibo.com"))
        );
      } catch {
        return false;
      }
    };
    reader.webContents.on("will-navigate", (event) => {
      if (!allowed(event.url)) event.preventDefault();
    });
    reader.webContents.on("will-redirect", (event) => {
      if (event.isMainFrame && !allowed(event.url)) event.preventDefault();
    });
    const abort = () => {
      if (!reader.isDestroyed()) reader.destroy();
    };
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 30_000);
    try {
      signal.throwIfAborted();
      await reader.loadURL(url);
      return await reader.webContents.executeJavaScript(weiboSearchScript);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      abort();
    }
  });
}
