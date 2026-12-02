import { storageRequest } from "../core/providers/small-upload";
import { runtimeDataPath } from "./runtime-paths";
import { createVideoInputs } from "./video-inputs";
import { landingDocumentExtensions } from "../shared/landing-document";
import { resourceLinksTarget } from "./resource-links-network";
import { aiProviderTarget } from "../core/ai-network";
import { pipixNetworkTarget } from "./pipix-network";
import { musicNetworkTarget } from "../core/music/network";
import { cropImageToSize, normalizeCover } from "./cover-image";
import { watchDevParent } from "./dev-parent";
import { loadProviderPage } from "./provider-navigation";
import { WorkbenchWindows, type WorkbenchWindowIdentity } from "./workbench-windows";
import { tiebaAnalysisPage, tiebaAnalysisTitle, tiebaAnalysisWindowId } from "../shared/workbench-windows";
import type { DevUpdateState } from "../shared/dev-updates";
import { allowDevelopmentWorkbenchReload } from "./workbench-navigation";
import { devSessionIdSchema, type DevSession, type OpenDevSession } from "../shared/dev-sessions";
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  session,
  shell,
  protocol,
} from "electron";
import { mkdirSync, existsSync, readFileSync } from "node:fs";
import { createReadStream } from "node:fs";
import { stat, readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { isAbsolute, join, basename } from "node:path";
import { AppService, type AppPorts } from "../core/service";
import { createZhidaoSession } from "./zhidao-session";
import { createCollectionWebSession } from "./collection-web-session";
import { collectionApiTarget } from "./collection-api-network";
import { createTelegramWebSession } from "./telegram-web-session";
import { createResourceKeywordWeb } from "./resource-keyword-web";
import { createBaiduDiscoverySession } from "./baidu-discovery-session";
import { createZhidaoPageDiscovery } from "./zhidao-page-discovery";
import { createBaiduShareReader } from "./baidu-share-reader";
import { createWebsiteSessions } from "./website-sessions";
import { wechatPreviewImageSource } from "./wechat-image-policy";
import { createDistributionSessions } from "./distribution-sessions";
import { createEnvironmentSessions } from "./browser-environment-session";
import { readTableBytes } from "../core/table-files";
import { QuarkProvider } from "../core/providers/quark";
import { createQuarkPassphrases } from "../core/providers/quark-passphrase";
import { QuarkShareSigner } from "./quark-share-signer";
import { createPhotoPostSessions } from "./photo-post-session";
import { UcProvider } from "../core/providers/uc";
import { PikPakProvider } from "../core/providers/pikpak";
import { GuangyaProvider } from "../core/providers/guangya";
import { CmccProvider } from "../core/providers/cmcc";
import { providerRequestReferer } from "../core/providers/request-context";
import { XunleiProvider } from "../core/providers/xunlei";
import { WebTokenSession } from "../core/providers/web-token-session";
import { refreshThunderPage } from "./thunder-session-refresh";
import {
  providerSpecs,
  providerAuthAllowed,
  providerApiAllowed,
} from "../shared/providers";
import { BaiduProvider } from "../core/providers/baidu";
import type { ProviderTransport } from "../core/providers/provider";
import { documentDownloadAllowed } from "./resource-document-network";
import type { Account, Result } from "../shared/types";
import { dataChangeChannel, type DataChangeScope } from "../shared/data-changes";
import { AppError, ProviderHttpError, safeMessage } from "../core/errors";
import { readLimited, retryAfterMilliseconds } from "../core/http";
import { ZodError } from "zod";
import { createUpdater } from "./updater";
import type { UpdateManager } from "../core/updates";
import { snapshotBeforeUpdate } from "../core/update-backup";

app.setName("盘序");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "panxu-media",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);
const appDataPath = app.getPath("appData");
const defaultDataPath = runtimeDataPath(appDataPath);
mkdirSync(defaultDataPath, { recursive: true, mode: 0o700 });
app.setPath("userData", defaultDataPath);
app.setPath("sessionData", defaultDataPath);
// Both runtimes take the same lock before selecting their workspace.
const locked = app.requestSingleInstanceLock();
const workspaceLocation = join(defaultDataPath, "workspace-location.json");
let startupError: Error | null = null;
let selectedDataPath: string | undefined;
try {
  selectedDataPath = process.env.PANXU_DATA_DIR
    ? runtimeDataPath(appDataPath, process.env.PANXU_DATA_DIR)
    : undefined;
} catch (e) {
  startupError = e instanceof Error ? e : new Error("工作空间路径无效。");
}
if (!selectedDataPath && existsSync(workspaceLocation)) {
  try {
    const saved = JSON.parse(readFileSync(workspaceLocation, "utf8"));
    if (
      typeof saved.path !== "string" ||
      !isAbsolute(saved.path) ||
      !existsSync(join(saved.path, "panxu.db"))
    )
      throw new Error(
        "恢复工作空间的位置无效。请保留数据目录并检查workspace-location.json。",
      );
    selectedDataPath = saved.path;
  } catch (error) {
    startupError =
      error instanceof Error ? error : new Error("工作空间配置无法读取。");
  }
}
if (selectedDataPath && isAbsolute(selectedDataPath)) {
  mkdirSync(selectedDataPath, { recursive: true, mode: 0o700 });
  app.setPath("userData", selectedDataPath);
  app.setPath("sessionData", selectedDataPath);
}
let service: AppService;
let updater: UpdateManager;
let activeOperations = 0;
let installingUpdate = false;
let quitting = false;
let videoQuitPending = false;
let devRestarting = false;
const quarkShareSigner = new QuarkShareSigner();
const quarkPassphrases = createQuarkPassphrases({
  withSigner: (action) => quarkShareSigner.withSigner(action),
  request: (url, init) =>
    session.fromPartition("panxu-quark-utoken-network", { cache: false }).fetch(url, {
      ...init,
      credentials: "omit",
      redirect: "error",
      bypassCustomProtocolHandlers: true,
    }),
});
let devUpdates: DevUpdateState | null = null;
const developmentUrl = `http://127.0.0.1:${Number(process.env.PANXU_DEV_PORT || 8070)}`;
const development =
  !app.isPackaged && process.env.PANXU_DEV_URL === developmentUrl;
const windows = new WorkbenchWindows((sessions) => {
  // app.quit closes every window. Keep the last live list for the supervisor's
  // normal backend restart rather than replacing it with shutdown's empty list.
  if (development && !quitting) process.send?.({ type: "panxu:dev-sessions", sessions });
}, development);
// A crashed/killed dev supervisor must not leave an orphan Dock application.
if (development) {
  watchDevParent(process, () => {
    quitting = true;
    app.quit();
  });
}
// The source runtime has its own DEV artwork; packaged resources keep the brand icon.
const appIconPath = app.isPackaged
  ? join(process.resourcesPath, "brand", "icon.png")
  : join(
      import.meta.dirname,
      "../build",
      development ? "icon-dev.png" : "icon.png",
    );
const loginWindows = new Map<string, BrowserWindow>();
const backgroundAccountWindows = new Set<BrowserWindow>();
const nativeSessionRefreshes = new Map<string, Promise<void>>();
const clearingSessions = new Set<string>();
const partition = (accountId: string) =>
  session.fromPartition(`persist:panxu-${accountId}`);
function allowedProviderUrl(accountId: string, text: string) {
  const account = service.repo.getAccount(accountId);
  if (!providerApiAllowed(account.provider, text))
    throw new AppError(
      "PROVIDER_URL_BLOCKED",
      "请求目标不属于此网盘账号的允许接口。",
    );
  return new URL(text);
}
async function providerResponse(
  accountId: string,
  text: string,
  init: RequestInit = {},
) {
  const url = allowedProviderUrl(accountId, text);
  let response: Response;
  if (service.driveBrowsers.isBound(accountId)) {
    const result = await service.driveBrowsers.request(accountId, url.href, init);
    response = new Response(
      [204, 205, 304].includes(result.status) ? null : result.body,
      { status: result.status },
    );
  } else {
    const referrer = providerRequestReferer(
      service.repo.getAccount(accountId).provider,
      url,
    );
    response = await partition(accountId).fetch(url.href, {
      ...init,
      credentials: init.credentials ?? "include",
      signal: AbortSignal.timeout(45_000),
      headers: { Referer: referrer, ...init.headers },
    });
  }
  if (![200, 201, 202, 204].includes(response.status)) {
    let detail = "";
    let remoteCode = "";
    try {
      const data = JSON.parse(await readLimited(response, 64000));
      remoteCode = String(
        data.code ?? data.errno ?? data.error_code ?? "",
      ).slice(0, 30);
      detail = `（${String(data.code ?? data.errno ?? data.error_code ?? "").slice(0, 30)}：${String(data.message ?? data.errmsg ?? data.error_msg ?? data.error_description ?? data.error ?? "").slice(0, 180)}）`;
    } catch {}
    throw new ProviderHttpError(
      response.status,
      remoteCode,
      safeMessage(
        new Error(
          `网盘接口 ${url.pathname} 返回 HTTP ${response.status}${detail}，未确认操作成功。`,
        ),
      ),
      !!init.method && !["GET", "HEAD"].includes(init.method),
      retryAfterMilliseconds(response.headers.get("retry-after")),
    );
  }
  return response;
}
const captureErrors = new Map<string, Error>();
const transport: ProviderTransport = {
  refreshSession: (accountId) => refreshNativeSession(accountId),
  async storageRequest(accountId, url, init) {
    if (service.driveBrowsers.isBound(accountId))
      return service.driveBrowsers.storageRequest(accountId, url, init);
    const account = service.repo.getAccount(accountId);
    if (account.provider !== "quark" && account.provider !== "uc" && account.provider !== "cmcc")
      throw new AppError("UPLOAD_UNSUPPORTED", "此网盘不支持该存储传输方式。");
    return storageRequest(account.provider, new URL(url), init);
  },
  async fileBytes(accountId, address, maxBytes) {
    const account = service.repo.getAccount(accountId);
    const url = new URL(address);
    if (!documentDownloadAllowed(account.provider, address))
      throw new AppError("DOCUMENT_HOST_BLOCKED", `网盘文件地址不属于允许的下载服务（${url.hostname}）。`);
    if (service.driveBrowsers.isBound(accountId))
      return service.driveBrowsers.fileBytes(accountId, address, maxBytes);
    try {
      const response = await partition(accountId).fetch(url.href, {
        credentials: "include", redirect: "error", signal: AbortSignal.timeout(90_000),
        headers: { Referer: providerSpecs[account.provider].home },
      });
      if (!response.ok || !response.body) throw new Error("download");
      if (Number(response.headers.get("content-length")) > maxBytes) throw new Error("size");
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) throw new Error("size");
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      return Buffer.concat(chunks);
    } catch {
      // Signed URLs may contain credentials: never surface the underlying error.
      throw new AppError("DOCUMENT_READ_FAILED", "文件读取失败或超过20MB，请检查网盘登录，或导入同名本地文件。");
    }
  },
  async ownShareCode(accountId, shareId) {
    const copy = service.db.get<{ id: string }>(
      "SELECT id FROM copies WHERE account_id=? AND share_id=? LIMIT 1",
      accountId,
      shareId,
    );
    if (copy) return service.secrets.get(`share:${copy.id}`);
    const item = service.db.get<{ id: string }>(
      "SELECT i.id FROM split_items i JOIN copies c ON c.id=i.copy_id WHERE c.account_id=? AND i.share_id=? LIMIT 1",
      accountId,
      shareId,
    );
    return item ? service.secrets.get(`split:${item.id}`) : null;
  },
  async authHeaders(accountId, refresh) {
    const error = captureErrors.get(accountId);
    if (error) throw error;
    return tokenSession(service.repo.getAccount(accountId).provider).headers(
      accountId,
      refresh,
    );
  },
  async principalId(accountId, provider) {
    if (provider !== "quark" && provider !== "uc") return null;
    if (service.driveBrowsers.isBound(accountId))
      return service.driveBrowsers.principalId(accountId);
    const uid = (
      await partition(accountId).cookies.get({
        url: providerSpecs[provider].home,
      })
    ).find((c) => c.name === "__uid")?.value;
    // Only the provider-assigned user ID is exposed to adapters; credentials
    // and the rest of the cookie jar stay inside Electron's session.
    return uid && /^[a-zA-Z0-9_-]{4,128}$/.test(uid) ? uid : null;
  },
  async json(accountId, url, init) {
    const response = await providerResponse(accountId, url, init);
    const text = await readLimited(response);
    if (response.status === 204 && !text.trim()) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new AppError(
        "REMOTE_SCHEMA_CHANGED",
        "网盘返回非JSON数据，可能需要重新登录或人工验证。",
        !!init?.method && !["GET", "HEAD"].includes(init.method),
      );
    }
  },
  async text(accountId, url, init) {
    return readLimited(await providerResponse(accountId, url, init));
  },
  async setCookie(accountId, url, name, value) {
    allowedProviderUrl(accountId, url);
    if (service.driveBrowsers.isBound(accountId)) return service.driveBrowsers.setCookie(accountId, url, name, value);
    await partition(accountId).cookies.set({
      url,
      name,
      value,
      secure: true,
      httpOnly: true,
      sameSite: "lax",
    });
  },
};
const thunderSessions = new WebTokenSession(() => service.secrets, transport);
const pikpakSessions = new WebTokenSession(
  () => service.secrets,
  transport,
  "pikpak",
);
const guangyaSessions = new WebTokenSession(
  () => service.secrets,
  transport,
  "guangya",
);
const cmccSessions = new WebTokenSession(() => service.secrets, transport, "cmcc");
const usesTokenSession = (provider: string) =>
  ["xunlei", "pikpak", "guangya", "cmcc"].includes(provider);
function tokenSession(provider: string) {
  if (provider === "cmcc") return cmccSessions;
  if (provider === "pikpak") return pikpakSessions;
  if (provider === "guangya") return guangyaSessions;
  if (provider === "xunlei") return thunderSessions;
  throw new AppError("AUTH_EXPIRED", "该网盘不使用令牌会话。");
}
const authHostAllowed = providerAuthAllowed;

async function captureTokenStorage(account: Account, auth: BrowserWindow) {
  if (account.provider === "cmcc") return;
  let origin = "";
  if (!auth.isDestroyed()) {
    try {
      origin = new URL(auth.webContents.getURL()).origin;
    } catch {}
  }
  if (
    !usesTokenSession(account.provider) ||
    auth.isDestroyed() ||
    origin !== new URL(providerSpecs[account.provider].home).origin
  )
    return;
  const candidates = await auth.webContents.executeJavaScript(`(() => {
    const values = [];
    for (const key of Object.keys(localStorage).filter(k => k.startsWith('credentials_')).slice(0, 10)) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw || raw.length > 64000) continue;
        const entry = JSON.parse(raw);
        const value = entry && typeof entry.value === 'object' ? entry.value : entry;
        if (value && typeof value.access_token === 'string' && typeof value.refresh_token === 'string') values.push({ access_token: value.access_token, refresh_token: value.refresh_token });
      } catch {}
    }
    return values;
  })()`);
  await tokenSession(account.provider).captureRefresh(account.id, candidates);
}
async function openAccountWindow(
  account: Account,
  url?: string,
  background = false,
): Promise<BrowserWindow> {
  const existing = loginWindows.get(account.id);
  if (existing && !existing.isDestroyed()) {
    if (!background) {
      backgroundAccountWindows.delete(existing);
      existing.show();
      existing.focus();
      if (url) await loadProviderPage(existing, account.provider, url);
    }
    return existing;
  }
  const authSession = partition(account.id);
  authSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  authSession.setPermissionCheckHandler(() => false);
  const auth = new BrowserWindow({
    show: !background,
    width: 1100,
    height: 790,
    title: `${account.alias} · 盘序隔离账号窗口`,
    autoHideMenuBar: true,
    webPreferences: {
      session: authSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: !background,
    },
  });
  loginWindows.set(account.id, auth);
  if (background) backgroundAccountWindows.add(auth);
  if (usesTokenSession(account.provider)) {
    const captureFailure = (error: unknown) => {
      if (auth.isDestroyed() || clearingSessions.has(account.id) || quitting)
        return;
      captureErrors.set(
        account.id,
        error instanceof Error
          ? error
          : new AppError(
              "AUTH_CAPTURE_FAILED",
              "网盘本机会话未能安全保存，请重新登录。",
            ),
      );
    };
    authSession.webRequest.onBeforeSendHeaders(
      {
        urls:
          account.provider === "cmcc"
            ? ["https://yun.139.com/*", "https://*.yun.139.com/*"]
            : providerSpecs[account.provider].apiHosts.map(
                (host) => `https://${host}/*`,
              ),
      },
      (details, callback) => {
        callback({ requestHeaders: details.requestHeaders });
        if (auth.isDestroyed() || details.webContentsId !== auth.webContents.id)
          return;
        void tokenSession(account.provider)
          .capture(account.id, details.requestHeaders)
          .then(async (captured) => {
            if (!captured) return;
            captureErrors.delete(account.id);
            await captureTokenStorage(account, auth);
          })
          .catch(captureFailure);
      },
    );
    auth.webContents.on("did-finish-load", () => {
      void captureTokenStorage(account, auth).catch(captureFailure);
    });
    let closing = false;
    auth.on("close", (event) => {
      if (closing || quitting) return;
      event.preventDefault();
      closing = true;
      void captureTokenStorage(account, auth)
        .catch(captureFailure)
        .finally(() => {
          if (!auth.isDestroyed()) auth.destroy();
        });
    });
  }

  auth.webContents.setWindowOpenHandler(({ url: target }) => {
    if (authHostAllowed(account.provider, target))
      void loadProviderPage(auth, account.provider, target).catch((error) => {
        if (auth.isDestroyed() || quitting) return;
        void dialog
          .showMessageBox(auth, {
            type: "error",
            title: "网盘页面未能打开",
            message: safeMessage(error),
            buttons: ["关闭"],
          })
          .catch(() => {
            /* The parent may close while the error is displayed. */
          });
      });
    return { action: "deny" };
  });
  auth.webContents.on("will-navigate", (event, target) => {
    if (!authHostAllowed(account.provider, target)) event.preventDefault();
  });
  auth.on("closed", () => {
    loginWindows.delete(account.id);
    if (backgroundAccountWindows.delete(auth)) return;
    if (clearingSessions.has(account.id) || quitting) return;
    void service.invoke("account.check", { id: account.id }).catch(() => {
      /* status remains unverified until user checks */
    });
  });
  await loadProviderPage(
    auth,
    account.provider,
    url ?? providerSpecs[account.provider].home,
  );
  return auth;
}
async function refreshNativeSession(accountId: string): Promise<void> {
  const pending = nativeSessionRefreshes.get(accountId);
  if (pending) return pending;
  const account = service.repo.getAccount(accountId);
  if (account.provider !== "xunlei" || service.driveBrowsers.isBound(accountId))
    throw new AppError(
      "USER_ACTION_REQUIRED",
      "请在该账号已关联的浏览器环境中完成安全验证。",
    );
  const previous = loginWindows.get(accountId);
  const task = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          const window = await openAccountWindow(account, undefined, true);
          await refreshThunderPage(window);
          await captureTokenStorage(account, window);
          await thunderSessions.headers(accountId);
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new AppError(
                  "USER_ACTION_REQUIRED",
                  "迅雷官网会话恢复超时，请在原账号窗口核对登录或安全验证。",
                ),
              ),
            25000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
      const window = loginWindows.get(accountId);
      if (
        window &&
        window !== previous &&
        backgroundAccountWindows.has(window) &&
        !window.isDestroyed() &&
        !window.isVisible()
      )
        window.destroy();
    }
  })().finally(() => {
    if (nativeSessionRefreshes.get(accountId) === task)
      nativeSessionRefreshes.delete(accountId);
  });
  nativeSessionRefreshes.set(accountId, task);
  return task;
}
const pendingChanges = new Set<string>();
function changed(scope?: DataChangeScope) {
  const channel = dataChangeChannel(scope);
  if (pendingChanges.has(channel)) return;
  pendingChanges.add(channel);
  setTimeout(() => {
    pendingChanges.delete(channel);
    windows.broadcast(channel);
  }, 80);
}
const environmentSessions = createEnvironmentSessions((ref) => service.environments.forAccount(ref));
const websiteSessions = createWebsiteSessions(() => service.dataPath, (account) => environmentSessions.profile({ kind: "website", id: account.id }));
const keywordWebBrowser = createResourceKeywordWeb(
  () => service.websiteAccounts,
  (account) => environmentSessions.profile({ kind: "website", id: account.id }),
);
const ports: AppPorts = {
  aiFetch(url, init) {
    const target = aiProviderTarget(url, init.method);
    const partition = target.hostname === "api.siliconflow.cn"
      ? "panxu-siliconflow-network" : "panxu-openrouter-network";
    return session.fromPartition(partition, {cache: false}).fetch(target.href, {
      ...init,
      credentials: "omit",
      redirect: "error",
      bypassCustomProtocolHandlers: true,
    });
  },
  telegramFetch(url, init) {
    const target = new URL(url);
    if (target.origin !== "https://t.me" || target.username || target.password ||
        target.hash || !/^\/s\/[a-z][a-z0-9_]{4,31}$/.test(target.pathname) ||
        !/^(?:\?before=[1-9]\d*)?$/.test(target.search))
      throw new Error("电报频道地址无效。");
    return session.fromPartition("panxu-telegram-network", { cache: false }).fetch(target.href, {
      ...init, method: "GET", credentials: "omit", redirect: "error",
      bypassCustomProtocolHandlers: true,
    });
  },
  pipixFetch(url, init) {
    const target = pipixNetworkTarget(url, init.method ?? "GET");
    return session
      .fromPartition("panxu-pipix-network", { cache: false })
      .fetch(target.href, {
        ...init,
        credentials: "omit",
        redirect: "error",
        bypassCustomProtocolHandlers: true,
      });
  },
  musicFetch(url, init) {
    const target = musicNetworkTarget(url, init.method ?? "GET");
    return session
      .fromPartition("panxu-music-network", { cache: false })
      .fetch(target.href, {
        ...init,
        credentials: "omit",
        redirect: "error",
        bypassCustomProtocolHandlers: true,
      });
  },
  resourceLinksFetch(url, init) {
    const method = (init.method ?? "GET").toUpperCase();
    const target = resourceLinksTarget(url, method);
    // An isolated in-memory session uses Chromium's system proxy without account cookies.
    return session
      .fromPartition("panxu-resource-links-network", { cache: false })
      .fetch(target.href, {
        ...init,
        credentials: "omit",
        redirect: "error",
        bypassCustomProtocolHandlers: true,
      });
  },
  collectionWebSession: createCollectionWebSession(() => service.dataPath),
  collectionApiFetch(url, init) {
    const target = collectionApiTarget(url, init.method ?? "POST");
    return session.fromPartition("panxu-collection-api-network", { cache: false }).fetch(target.href, {
      ...init,
      method: "POST",
      credentials: "omit",
      redirect: "error",
      bypassCustomProtocolHandlers: true,
    });
  },
  telegramWebSession: createTelegramWebSession(() => service.dataPath),
  read5118PublicKeywords: keywordWebBrowser.read,
  keywordWebBrowser,
  baiduDiscovery: createBaiduDiscoverySession(() => service.dataPath),
  zhidaoPages: createZhidaoPageDiscovery(() => service.dataPath),
  baiduShareReader: createBaiduShareReader(() => service.dataPath),
  distributionSessions: createDistributionSessions(() => service.dataPath),
  photoPostBrowser: createPhotoPostSessions(() => service.dataPath),
  ...createVideoInputs(() => windows.owner()),
  localVideoBundlePath: app.isPackaged ? join(process.resourcesPath, "video-remotion") : undefined,
  localVideoTemplateEntryPoint: app.isPackaged ? undefined : join(process.env.PANXU_DEV_ROOT || process.cwd(), "video-templates/index.tsx"),
  browserEnvironments: environmentSessions,
  zhidaoSession: createZhidaoSession((id) => environmentSessions.profile({ kind: "zhidao", id })),
  baiduKeywords: websiteSessions.baiduKeywords,
  websiteSessions: websiteSessions.sessions,
  jianshu: websiteSessions.jianshu,
  bilibili: websiteSessions.bilibili,
  smzdm: websiteSessions.smzdm,
  wechat: websiteSessions.wechat,
  wechatBrowserSession: websiteSessions.wechatBrowserSession,
  readWechatRemoteImage: websiteSessions.readWechatPreviewImage,
  weiboPublisher: websiteSessions.weiboPublisher,
  weiboStatistics: websiteSessions.weiboStatistics,
  async readWechatClipboardImage() {
    for (const item of await clipboard.read()) {
      for (const [mime, extension] of [
        ["image/png", "png"],
        ["image/jpeg", "jpg"],
        ["image/gif", "gif"],
      ] as const) {
        if (!item.types.includes(mime)) continue;
        const image = await item.getType(mime);
        if (!image.size) continue;
        if (image.size > 10 * 1024 * 1024)
          throw new AppError("WECHAT_IMAGE", "请使用不超过 10MB 的图片。");
        return {
          name: `剪贴板图片.${extension}`,
          bytes: Buffer.from(await image.arrayBuffer()),
        };
      }
    }
    return null;
  },
  async readWechatImage() {
    const result = await dialog.showOpenDialog(windows.owner(), {
      title: "选择公众号插图",
      properties: ["openFile"],
      filters: [{ name: "文章插图", extensions: ["png", "jpg", "jpeg", "gif"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const path = result.filePaths[0], info = await stat(path);
    if (!info.isFile() || info.size <= 0 || info.size > 10 * 1024 * 1024)
      throw new AppError("WECHAT_IMAGE_INVALID", "请选择 10MB 以内的 PNG、JPG 或 GIF 图片。");
    return { name: basename(path), bytes: await readFile(path) };
  },
  async readLandingDocument(name) {
    const result = await dialog.showOpenDialog(windows.owner(), {
      title: `导入资源正文：${name}`, properties: ["openFile"],
      filters: [{ name: "资源正文", extensions: [...landingDocumentExtensions] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const path = result.filePaths[0], info = await stat(path);
    if (!info.isFile() || info.size <= 0 || info.size > 20 * 1024 * 1024)
      throw new AppError("DOCUMENT_TOO_LARGE", "请选择20MB以内的 PDF、DOCX 或文本文件。");
    return { name: basename(path), bytes: await readFile(path) };
  },
  async readWeiboImages(platform = "weibo") {
    const result = await dialog.showOpenDialog(windows.owner(), {
      title: `选择${platform === "jianshu" ? "简书" : platform === "tieba" ? "贴吧" : platform === "zhihu" ? "知乎" : "微博"}配图（最多 ${platform === "tieba" ? 6 : 9} 张）`,
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "内容图片", extensions: platform === "jianshu" || platform === "zhihu" || platform === "tieba" ? ["png", "jpg", "jpeg"] : ["png", "jpg", "jpeg", "gif"] }],
    });
    if (result.canceled) return null;
    const imageLimit = platform === "tieba" ? 6 : 9;
    if (result.filePaths.length > imageLimit) throw new AppError(platform === "tieba" ? "TIEBA_IMAGE_LIMIT" : "WEIBO_IMAGE_LIMIT", `一次最多选择 ${imageLimit} 张图片。`);
    const images = [];
    for (const path of result.filePaths) {
      const info = await stat(path);
      const imageSize = platform === "tieba" ? 10 : 20;
      if (!info.isFile() || info.size <= 0 || info.size >= imageSize * 1024 * 1024) throw new AppError(platform === "tieba" ? "TIEBA_IMAGE_INVALID" : "WEIBO_IMAGE_INVALID", `每张图片必须为小于 ${imageSize}MB 的本地文件。`);
      images.push({ name: basename(path), bytes: await readFile(path) });
    }
    return images;
  },
  pansouBinary: join(
    app.isPackaged
      ? process.resourcesPath
      : join(import.meta.dirname, "../build"),
    "pansou",
    `${process.platform}-${process.arch}`,
    process.platform === "win32" ? "pansou-server.exe" : "pansou-server",
  ),
  async readTable(kind) {
    const selected = await dialog.showOpenDialog(windows.owner(), {
      title: kind === "keywords" ? "导入关键词文件" : "导入资源表",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "表格与文本",
          extensions:
            kind === "keywords" ? ["txt", "csv", "xlsx"] : ["csv", "xlsx"],
        },
      ],
    });
    if (selected.canceled || !selected.filePaths.length) return null;
    if (selected.filePaths.length > 20)
      throw new AppError("FILE_LIMIT", "一次最多导入20份文件。");
    const rows: string[][] = [];
    for (const path of selected.filePaths) {
      if ((await stat(path)).size > 8_000_000)
        throw new AppError("FILE_TOO_LARGE", "每份导入文件不能超过8MB。");
      rows.push(
        ...readTableBytes(
          path,
          await import("node:fs/promises").then((fs) => fs.readFile(path)),
        ),
      );
      if (rows.length > 501)
        throw new AppError("ROW_LIMIT", "一次最多导入500条记录。");
    }
    return {
      name: selected.filePaths
        .map((path) => path.split(/[\\/]/).pop()!)
        .join("、"),
      rows,
    };
  },
  login: async (a) => {
    if (service.driveBrowsers.isBound(a.id)) await service.driveBrowsers.open(a.id);
    else await openAccountWindow(a);
  },
  async closeAccountWindow(accountId) {
    if (service.driveBrowsers.isBound(accountId)) return;
    clearingSessions.add(accountId);
    try {
      const win = loginWindows.get(accountId);
      if (win && !win.isDestroyed())
        await new Promise<void>((resolve) => {
          win.once("closed", () => resolve());
          win.close();
        });
    } finally {
      clearingSessions.delete(accountId);
    }
  },
  async clearSession(accountId) {
    if (service.driveBrowsers.isBound(accountId)) {
      await service.driveBrowsers.clearSession(accountId);
    }
    clearingSessions.add(accountId);
    try {
      const win = loginWindows.get(accountId);
      if (win && !win.isDestroyed())
        await new Promise<void>((resolve) => {
          win.once("closed", () => resolve());
          win.close();
        });
      if (usesTokenSession(service.repo.getAccount(accountId).provider))
        await tokenSession(service.repo.getAccount(accountId).provider).clear(
          accountId,
        );
      captureErrors.delete(accountId);
      await partition(accountId).clearStorageData();
      await partition(accountId).clearCache();
    } finally {
      clearingSessions.delete(accountId);
    }
  },
  async chooseDirectory(kind, defaultPath) {
    const result = await dialog.showOpenDialog(windows.owner(), {
      title: {
        vault: "选择Obsidian Vault根目录",
        backup: "选择备份保存目录",
        restore: "选择盘序备份文件夹",
        content: "选择内容包保存目录",
      }[kind],
      properties: ["openDirectory", "createDirectory"],
      defaultPath,
    });
    return result.canceled ? null : result.filePaths[0];
  },
  async readText(kind) {
    const result = await dialog.showOpenDialog(windows.owner(), {
      title: kind === "csv" ? "选择资源CSV" : "选择资源说明文本",
      properties: ["openFile"],
      filters: [
        {
          name: kind === "csv" ? "CSV表格" : "文本或Markdown",
          extensions: kind === "csv" ? ["csv"] : ["txt", "md"],
        },
      ],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const { readFile, stat } = await import("node:fs/promises");
    const path = result.filePaths[0];
    if ((await stat(path)).size > 2_000_000)
      throw new AppError("FILE_TOO_LARGE", "文本文件不能超过2MB。");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await readFile(path),
    );
    return {
      name: path.split(/[\\/]/).pop()!,
      text: text.replace(/^\uFEFF/, ""),
    };
  },
  async activateDataPath(path) {
    if (windows.testing) throw new AppError("TEST_RUNNING", "请先结束或接管自动化测试，再切换工作空间。");
    if (!isAbsolute(path) || !existsSync(join(path, "panxu.db")))
      throw new AppError(
        "WORKSPACE_MISSING",
        "恢复工作空间不存在，未重启应用。",
      );
    service.intelligentOps.scheduler(false);
    service.tiebaAutocare.scheduler(false);
    service.tiebaAutomation.start(false);
    service.tiebaInsights.start(false);
    if (process.env.PANXU_DATA_DIR) process.env.PANXU_DATA_DIR = path;
    else {
      const { mkdir, writeFile, rename } = await import("node:fs/promises");
      await mkdir(defaultDataPath, { recursive: true, mode: 0o700 });
      const temp = workspaceLocation + ".tmp";
      await writeFile(temp, JSON.stringify({ path }), { mode: 0o600 });
      await rename(temp, workspaceLocation);
    }
    setTimeout(() => {
      quitting = true;
      service.queue.stop();
      app.relaunch();
      app.exit(0);
    }, 300);
  },
  normalizeCover,
  cropImageToSize,
  async openPath(path) {
    const error = await shell.openPath(path);
    if (error)
      throw new AppError(
        "OPEN_PATH_FAILED",
        "无法打开本地路径，请检查文件是否仍存在。",
      );
  },
  openAccountPage: async (a, url) => {
    if (service.driveBrowsers.isBound(a.id)) await service.driveBrowsers.open(a.id, url);
    else await openAccountWindow(a, url);
  },
  async openExternal(url) {
    await shell.openExternal(url);
  },
  async copyImage(bytes) {
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new AppError("IMAGE_INVALID", "图片读取失败，未复制。");
    await clipboard.write([new ClipboardItem({"image/png": new Blob([new Uint8Array(image.toPNG())], {type:"image/png"})})]);
  },
  async copyRichText(html, text) { await clipboard.write([new ClipboardItem({"text/html":html,"text/plain":text})]); },
  async copyText(text) {
    await clipboard.writeText(text);
  },
  async saveFile(name, bytes) {
    const extension =
      name.match(/\.(csv|xlsx|md|json|txt|png|webp|mp4)$/)?.[1] ?? "txt";
    const result = await dialog.showSaveDialog(windows.owner(), {
      defaultPath: name,
      filters: [
        {
          name: (
            {
              csv: "CSV表格",
              xlsx: "Excel工作簿",
              md: "Markdown文档",
              json: "JSON档案",
              txt: "文本文件",
              png: "PNG图片",
              webp: "WebP图片",
              mp4: "MP4视频",
            } as Record<string, string>
          )[extension],
          extensions: [extension],
        },
      ],
    });
    if (result.canceled || !result.filePath) return null;
    const { writeFile } = await import("node:fs/promises");
    await writeFile(result.filePath, bytes);
    return result.filePath;
  },
};
function createWindow(input: OpenDevSession = { label: "主工作台" }, identity?: WorkbenchWindowIdentity) {
  const info = windows.createInfo(input, identity);
  const window = new BrowserWindow({
    show: false,
    width: 1320,
    height: 900,
    minWidth: 840,
    minHeight: 650,
    title: development
      ? "盘序 · 开发调试（源码实时更新）"
      : "盘序 · 内容营销工作台",
    backgroundColor: "#f6f8fc",
    icon: appIconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      additionalArguments: [
        `--panxu-window-id=${info.id}`,
        ...(info.initialPage ? [`--panxu-initial-page=${info.initialPage}`] : []),
      ],
      devTools: !app.isPackaged,
      // Keep job state and frames in sync while the workbench is in the background.
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  windows.add(window, info);
  window.once("ready-to-show", () => {
    if (windows.size === 1) window.maximize();
    window.show();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, target) => {
    if (!allowDevelopmentWorkbenchReload(development, developmentUrl, window.webContents.getURL(), target)) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler(
    (_contents, permission, callback) =>
      callback(permission === "clipboard-sanitized-write"),
  );
  window.on("close", (event) => {
    if (quitting || windows.size > 1) return;
    const running = service.repo
      .jobs(true)
      .filter((j) =>
        [
          "preflight",
          "transferring",
          "verifying",
          "sharing",
          "archiving",
        ].includes(j.stage),
      );
    if (
      running.length ||
      service.resourceLinks.isBusy ||
      service.baiduDiscovery.isBusy ||
      !!ports.baiduShareReader?.isOpen() ||
      service.accountDeletion.isBusy ||
      service.studio.isBusy ||
      service.video.isBusy ||
      service.music.isBusy ||
      service.bilibili.isBusy ||
      service.websiteAccounts.isBusy ||
      service.zhihu.isBusy ||
      service.pipix.isBusy ||
      service.telegram.isBusy ||
      service.weibo.isBusy ||
      service.csdn.isBusy ||
      service.zhidao.isBusy ||
      service.zhidaoPages.isBusy ||
      service.driveFiles.isBusy
    ) {
      const choice = dialog.showMessageBoxSync(window!, {
        type: "question",
        title: "任务仍在执行",
        message: "关闭窗口后继续运行任务，还是退出盘序？",
        buttons: ["后台继续", "退出盘序"],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice === 0) {
        event.preventDefault();
        window!.hide();
      } else quitting = true;
    }
  });
  window.once("closed", () => {
    if (!windows.size) {
      ports.keywordWebBrowser?.close();
      ports.baiduDiscovery?.close();
      ports.baiduShareReader?.close(true);
      ports.zhidaoPages?.close();
    }
  });
  const devUrl = !app.isPackaged ? process.env.PANXU_DEV_URL : undefined;
  if (devUrl) {
    const u = new URL(devUrl);
    if (u.origin !== developmentUrl || u.pathname !== "/" || u.search || u.hash)
      throw new Error("开发服务地址不在允许范围。");
    void window.loadURL(devUrl);
  } else void window.loadFile(join(import.meta.dirname, "../dist/index.html"));
  return info;
}
function sessionRequest(action: string, args: unknown) {
  if (!development) throw new AppError("DEV_ONLY", "会话窗口管理仅在源码开发环境可用。");
  if (devRestarting || installingUpdate) throw new AppError("DEV_RESTARTING", "后台正在重启，请稍后重试。");
  switch (action) {
    case "dev.sessions": return windows.list();
    case "dev.session.open": return createWindow(args as OpenDevSession);
    case "dev.session.update": return windows.update(args);
    case "dev.session.close": return windows.close(devSessionIdSchema.parse(args).id);
    case "dev.session.focus": return windows.focus(devSessionIdSchema.parse(args).id);
    default: throw new AppError("INVALID_REQUEST", "未知的会话操作。");
  }
}
if (!locked) app.quit();
else {
  app.on("second-instance", () => {
    const existing = windows.list()[0];
    if (existing) windows.focus(existing.id);
  });
  void app
    .whenReady()
    .then(async () => {
      if (startupError) throw startupError;
      if (process.platform === "darwin") app.dock?.setIcon(appIconPath);
      const codec = {
        available: () => safeStorage.isEncryptionAvailable(),
        async encrypt(text: string) {
          return (await safeStorage.encryptStringAsync(text)).toString(
            "base64",
          );
        },
        async decrypt(value: string) {
          return (
            await safeStorage.decryptStringAsync(Buffer.from(value, "base64"))
          ).result;
        },
      };
      protocol.handle("panxu-media", async (request) => {
        try {
          const url = new URL(request.url);
          if (url.hostname === "wechat-image") {
            const source = wechatPreviewImageSource(request.url, request.method);
            const image = await websiteSessions.readWechatPreviewImage(source);
            return new Response(request.method === "HEAD" ? null : new Uint8Array(image.bytes), {
              headers: { "Content-Type": image.mime, "Content-Length": String(image.bytes.length), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
            });
          }
          if (url.hostname === "wechat" && ["GET", "HEAD"].includes(request.method) && !url.search && !url.hash) {
            const image = await service.wechat.image(url.pathname.slice(1));
            return new Response(request.method === "HEAD" ? null : new Uint8Array(image.bytes), {
              headers: { "Content-Type": image.mime, "Content-Length": String(image.bytes.length), "Cache-Control": "no-store" },
            });
          }
          if (
            !["asset", "local-video"].includes(url.hostname) ||
            !["GET", "HEAD"].includes(request.method) || url.search || url.hash
          )
            return new Response("Not found", { status: 404 });
          const name = url.pathname.slice(1),
            path = url.hostname === "local-video" ? await service.video.assetPath(name) : await service.studio.assetPath(name),
            size = (await stat(path)).size;
          let start = 0,
            end = size - 1,
            status = 200;
          const range = request.headers.get("range");
          if (range) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range);
            if (!match || (!match[1] && !match[2]))
              return new Response(null, {
                status: 416,
                headers: { "Content-Range": `bytes */${size}` },
              });
            start = match[1]
              ? Number(match[1])
              : Math.max(0, size - Number(match[2]));
            end =
              match[1] && match[2]
                ? Math.min(size - 1, Number(match[2]))
                : size - 1;
            if (start > end || start >= size)
              return new Response(null, {
                status: 416,
                headers: { "Content-Range": `bytes */${size}` },
              });
            status = 206;
          }
          const headers: Record<string, string> = {
            "Content-Type": name.endsWith(".mp4") ? "video/mp4" : "image/png",
            "Content-Length": String(end - start + 1),
            "Accept-Ranges": "bytes",
            "Access-Control-Allow-Origin": "*",
          };
          if (status === 206)
            headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
          return new Response(
            request.method === "HEAD"
              ? null
              : (Readable.toWeb(
                  createReadStream(path, { start, end }),
                ) as BodyInit),
            { status, headers },
          );
        } catch {
          return new Response("Not found", { status: 404 });
        }
      });
      service = new AppService(
        app.getPath("userData"),
        codec,
        {
          quark: new QuarkProvider(transport, "quark", quarkPassphrases),
          baidu: new BaiduProvider(transport),
          uc: new UcProvider(transport),
          xunlei: new XunleiProvider(transport),
          pikpak: new PikPakProvider(transport),
          guangya: new GuangyaProvider(transport),
          cmcc: new CmccProvider(transport),
        },
        ports,
        changed,
      );
      service.tiebaAutocare.scheduler(true);
      void service.resourceMcp.start().catch((error) => {
        console.error("启动资源库 MCP 失败:", safeMessage(error));
      });
      service.tiebaAutomation.start(true);
      service.tiebaInsights.start(true);
      updater = createUpdater(
        service,
        (state) => {
          windows.broadcast("panxu:update", state);
        },
        async (version) => {
          const assertIdle = () => {
            if (windows.testing) throw new AppError("TEST_RUNNING", "请先结束或接管自动化测试，再安装更新。");
            service.assertUpdateIdle(activeOperations);
          };
          assertIdle();
          const result = await dialog.showMessageBox(windows.owner(), {
            type: "question",
            title: "重启并安装更新",
            message: `即将从 ${app.getVersion()} 更新到 ${version}`,
            detail:
              "请先保存正在编辑的内容。盘序会保存本机数据库快照，然后关闭并重启；工作空间和登录数据保留。",
            buttons: ["稍后", "重启并安装"],
            defaultId: 0,
            cancelId: 0,
          });
          if (result.response !== 1) return false;
          assertIdle();
          installingUpdate = true;
          service.intelligentOps.scheduler(false);
          service.tiebaAutocare.scheduler(false);
          service.tiebaAutomation.start(false);
          service.tiebaInsights.start(false);
          service.queue.stop();
          await service.notes.flush();
          const backup = await snapshotBeforeUpdate(
            service.db,
            service.dataPath,
          );
          service.db.setSetting("updater.lastInstall", {
            from: app.getVersion(),
            to: version,
            backup,
            at: new Date().toISOString(),
          });
          service.db.run("PRAGMA wal_checkpoint(FULL)");
          quitting = true;
          return true;
        },
        () => {
          if (!installingUpdate) return;
          installingUpdate = false;
          quitting = false;
          service.queue.start();
          service.tiebaAutocare.scheduler(true);
          service.tiebaAutomation.start(true);
          service.tiebaInsights.start(true);
        },
      );
      ipcMain.handle(
        "panxu:invoke",
        async (event, request: unknown): Promise<Result<unknown>> => {
          const entry = windows.fromSender(event.sender.id);
          if (!entry || event.senderFrame !== entry.window.webContents.mainFrame)
            return {
              ok: false,
              error: {
                code: "UNTRUSTED_SENDER",
                message: "此页面无权调用桌面服务。",
              },
            };
          return windows.run(entry.window, async () => {
            try {
              if (
                !request ||
                typeof request !== "object" ||
                !("method" in request) ||
                typeof request.method !== "string" ||
                request.method.length > 100
              )
                throw new AppError("INVALID_REQUEST", "请求格式不正确。");
              const args = "args" in request ? request.args : undefined;
              if (development && request.method === "dev.status")
                return {
                  ok: true,
                  value: {
                    mode: "development",
                    root: process.env.PANXU_DEV_ROOT,
                    revision: process.env.PANXU_DEV_REVISION,
                    builtAt: process.env.PANXU_DEV_BUILT_AT,
                    pid: process.pid,
                    updatePolicy: devUpdates ? "manual" : "legacy",
                  },
                };
              if (development && request.method === "dev.session")
                return { ok: true, value: windows.info(entry.info.id) };
              if (development && request.method === "dev.updates")
                return { ok: true, value: devUpdates };
              if (development && request.method === "dev.applyUpdates") {
                if (!devUpdates?.pending || devUpdates.compiling || devUpdates.buildError)
                  throw new AppError("DEV_UPDATE_NOT_READY", "后端更新尚未准备好，请等待编译完成。");
                if (devRestarting || devUpdates.applying)
                  throw new AppError("DEV_RESTARTING", "正在应用后端更新，请稍候。");
                await new Promise<void>((resolve, reject) => {
                  if (!process.send || !process.connected) return reject(new Error("开发监听器连接已断开。"));
                  process.send({ type: "panxu:dev-apply-updates" }, (error: Error | null) => error ? reject(error) : resolve());
                });
                return { ok: true, value: true };
              }
              if (development && (request.method === "dev.sessions" || request.method.startsWith("dev.session.")))
                return { ok: true, value: sessionRequest(request.method, args) };
              if (development && request.method === "dev.tools") {
                entry.window.webContents.toggleDevTools();
                return { ok: true, value: true };
              }
              if (devRestarting && request.method !== "snapshot")
                throw new AppError(
                  "DEV_RESTARTING",
                  "后端源码已更新，正在重启开发窗口，请稍候。",
                );
              if (request.method.startsWith("updater."))
                return {
                  ok: true,
                  value: await updater.invoke(request.method, args),
                };
              if (installingUpdate && request.method !== "snapshot")
                throw new AppError(
                  "UPDATE_INSTALLING",
                  "正在准备重启安装更新，请稍候。",
                );
              if (request.method === "workbench.openTiebaAnalysis") {
                if (args !== undefined)
                  throw new AppError("INVALID_INPUT", "打开贴吧数据分析无需参数。");
                if (!windows.focusIfOpen(tiebaAnalysisWindowId)) {
                  createWindow(
                    { label: tiebaAnalysisTitle, initialPage: tiebaAnalysisPage },
                    { id: tiebaAnalysisWindowId },
                  );
                }
                return { ok: true, value: true };
              }
              if (request.method !== "snapshot") activeOperations++;
              try {
                return {
                  ok: true,
                  value: await service.invoke(request.method, args),
                };
              } finally {
                if (request.method !== "snapshot") activeOperations--;
              }
            } catch (error) {
              return {
                ok: false,
                error: {
                  code:
                    error instanceof AppError
                      ? error.code
                      : error instanceof ZodError
                        ? "INVALID_INPUT"
                        : "OPERATION_FAILED",
                  message:
                    error instanceof ZodError
                      ? "输入格式不正确，请检查必填字段及长度。"
                      : safeMessage(error),
                },
              };
            }
          });
        },
      );
      const restored = development && process.env.PANXU_DEV_SESSIONS
        ? JSON.parse(process.env.PANXU_DEV_SESSIONS) as DevSession[] : [];
      if (restored.length) {
        for (const info of restored) createWindow(info, info);
      } else createWindow({
        label: process.env.PANXU_DEV_LABEL || "主工作台",
        session: process.env.PANXU_DEV_SESSION || "",
      }, { id: "main" });
      service.queue.start();
      updater.start();
      if (development && process.send) {
        process.send({
          type: "panxu:dev-ready",
          revision: process.env.PANXU_DEV_REVISION,
        });
        process.on("message", async (message) => {
          if (message && typeof message === "object" && "type" in message && message.type === "panxu:dev-updates" && "state" in message) {
            devUpdates = message.state as DevUpdateState;
            return;
          }
          if (message && typeof message === "object" && "type" in message && message.type === "panxu:session-request") {
            const request = message as { requestId?: string; action?: string; args?: unknown };
            try {
              const value = sessionRequest(request.action ?? "", request.args);
              process.send?.({ type: "panxu:session-result", requestId: request.requestId, value });
            } catch (error) {
              process.send?.({ type: "panxu:session-result", requestId: request.requestId, error: safeMessage(error) });
            }
            return;
          }
          if (
            !message ||
            typeof message !== "object" ||
            !("type" in message) ||
            message.type !== "panxu:dev-restart" ||
            devRestarting
          )
            return;
          try {
            if (windows.testing) throw new Error("自动化会话仍在运行或暂停中。");
            service.assertUpdateIdle(activeOperations);
            if (
              loginWindows.size ||
              clearingSessions.size ||
              ports.zhidaoSession?.isOpen?.() ||
              ports.distributionSessions?.isOpen() ||
              ports.websiteSessions?.isOpen() ||
              ports.collectionWebSession?.isOpen()
            )
              throw new Error("请先完成并关闭账号登录窗口。");
            devRestarting = true;
            service.intelligentOps.scheduler(false);
            service.tiebaAutocare.scheduler(false);
            service.tiebaAutomation.start(false);
            service.tiebaInsights.start(false);
            service.queue.stop();
            await service.notes.flush();
            service.db.run("PRAGMA wal_checkpoint(FULL)");
            quitting = true;
            app.quit();
          } catch (error) {
            if (devRestarting) {
              devRestarting = false;
              service.queue.start();
              service.tiebaAutocare.scheduler(true);
              service.tiebaAutomation.start(true);
              service.tiebaInsights.start(true);
            }
            process.send?.({
              type: "panxu:dev-busy",
              reason: `${error instanceof AppError && error.code === "UPDATE_TASKS_RUNNING" ? "仍有任务、接口或账号操作正在进行。" : safeMessage(error)} 完成当前操作后，请再次点击“应用更新并重启”。`,
            });
          }
        });
      }
      app.on("activate", () => {
        const existing = windows.list()[0];
        if (existing) windows.focus(existing.id);
        else createWindow();
      });
    })
    .catch((error) => {
      console.error("启动失败:", safeMessage(error));
      dialog.showErrorBox(
        "盘序启动失败",
        safeMessage(error) +
          "\n原有文件未删除。请保留数据目录后排查或恢复备份。",
      );
      app.quit();
    });
  app.on("before-quit", (event) => {
    quitting = true;
    service?.resourceMcp.close();
    if (service?.video.isBusy) {
      event.preventDefault();
      if (!videoQuitPending) {
        videoQuitPending = true;
        void service.video.shutdown()
          .catch((error) => console.error("结束本地视频制作失败:", safeMessage(error)))
          .finally(() => app.quit());
      }
    } else service?.video.close();
    service?.intelligentOps.close();
    service?.music.close();
    service?.tiebaAutomation.dispose();
    service?.tiebaInsights.dispose();
    service?.tiebaTopics.dispose();
    service?.tiebaPublishing.dispose();
    service?.tiebaPostStats.dispose();
    service?.tiebaAutocare.dispose();
    service?.tiebaParticipation.dispose();
    service?.baiduDiscovery.close();
    ports.keywordWebBrowser?.close();
    service?.zhidaoPages.close();
    ports.baiduShareReader?.close(true);
    service?.distribution.close();
    service?.telegram.scheduler(false);
    service?.queue.stop();
    updater?.dispose();
    quarkShareSigner.close();
  });
  app.on("window-all-closed", () => app.quit());
}
