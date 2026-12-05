import { BrowserWindow, session, type Session } from "electron";
import { createHash } from "node:crypto";
import type { AppPorts } from "../core/ports";
import type { WebsiteAccount } from "../shared/website-accounts";
import { websiteAccountIdSchema } from "../shared/website-accounts";
import { baiduKeywordInputSchema } from "../shared/baidu-keywords";
import { baiduResearchInputSchema } from "../shared/baidu-research";
import { buildBaiduResearchRequest } from "../core/baidu-research";
import { AppError } from "../core/errors";
import { readLimitedBytes } from "../core/http";
import { createWeiboSessions } from "./weibo-session";
import { createZhihuIdentitySession } from "./zhihu-session";
import { createBilibiliIdentitySession } from "./bilibili-session";
import { createBilibiliContent } from "./bilibili-content";
import { createWebsiteIdentitySession } from "./website-identity-session";
import { website5118IdentityScript } from "./website-5118-identity";
import { tiebaIdentityScript } from "../core/tieba/identity";
import { createSmzdmSession } from "./smzdm-session";
import { createWechatSession } from "./wechat-session";
import { createWechatBitSession } from "./wechat-bit-session";
import { createTiebaArticleSession } from "./tieba-article-session";
import { tiebaArticleUrl, type WechatPort } from "../shared/wechat";
import { createJianshuSession } from "./jianshu-session";
import { readContentImage } from "../core/content-assets";
import { createDocumentSessions } from "./document-session";
import { isDocumentProvider } from "../shared/document-platforms";
import { browserSessionFetch } from "./browser-session-fetch";
import { BaiduMarketingCredentials } from "../core/baidu-marketing-credentials";
import { sendBaiduMarketingRequest } from "../core/baidu-marketing-api";
import type { SecretStore } from "../core/secrets";
import {
  baiduKeywordPath,
  buildBaiduKeywordRequest,
} from "../core/baidu-keywords";
import {
  baiduIdentityFromUrl,
  isAbortedNavigation,
  websiteLoginSpecs,
  websiteNavigationAllowed,
  websitePostLoginUrl,
} from "./website-session-policy";

type Context = {
  profile: Session;
  window?: BrowserWindow;
  uid: string | null;
  owner?: string;
  headers: Record<string, string>;
  industryHeaders: Record<string, string>;
  error: string | null;
  credentialError?: string;
  invalidSignature?: string;
  marketing?: BaiduMarketingCredentials;
  productOpened: boolean;
};
export function createWebsiteSessions(
  workspace: () => string,
  environmentProfile?: (account: WebsiteAccount) => Session,
  credentialStore?: () => Pick<SecretStore, "get" | "set" | "remove">,
) {
  const contexts = new Map<string, Context>();
  const key = (account: WebsiteAccount) =>
    createHash("sha256")
      .update(
        `${workspace()}\0${account.provider}\0${websiteAccountIdSchema.parse(account.id)}${environmentProfile ? `\0${environmentProfile(account).getStoragePath()}` : ""}`,
      )
      .digest("hex")
      .slice(0, 24);
  const context = (account: WebsiteAccount) => {
    const id = key(account),
      old = contexts.get(id);
    if (old) return old;
    const profile =
      environmentProfile?.(account) ??
      session.fromPartition(`persist:panxu-website-${id}`);
    const value: Context = {
      profile,
      uid: account.uid,
      headers: {},
      industryHeaders: {},
      error: null,
      productOpened: false,
    };
    if (account.provider === "baidu-marketing" && credentialStore)
      value.marketing = new BaiduMarketingCredentials(
        credentialStore, `baidu-marketing:${account.id}:${id}`, profile.cookies, account.uid,
      );
    if (value.marketing) profile.cookies.on("changed", (_event, cookie, cause, removed) => {
      void value.marketing!.cookieChanged(cookie, removed, cause).catch(() => {
        value.credentialError = "百度营销登录凭据未能加密保存，请重试检查登录。";
      });
    });
    const capture = (url: string, input: {uid?: string; headers?: Record<string,string>}) => {
      const host = new URL(url).hostname;
      if (host !== "fengchao.baidu.com" && host !== "cdp.baidu.com") return;
      void value.marketing?.capture(host, input).catch(() => {
        value.credentialError = "百度营销登录凭据未能加密保存，请重试检查登录。";
      });
    };
    profile.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    profile.webRequest.onBeforeRequest(
      {
        urls: [
          "https://fengchao.baidu.com/hairuo/request.ajax*",
          "https://cdp.baidu.com/hairuo/request.ajax*",
        ],
      },
      (details, callback) => {
        // Only the account identifier is retained from Baidu's own form envelope.
        for (const upload of details.uploadData ?? []) {
          if (!upload.bytes || upload.bytes.length > 256_000) continue;
          const uid = new URLSearchParams(upload.bytes.toString("utf8")).get(
            "userid",
          );
          if (uid && /^[1-9]\d{0,19}$/.test(uid)) { value.uid = uid; capture(details.url, {uid}); }
        }
        callback({});
      },
    );
    profile.webRequest.onBeforeSendHeaders(
      {
        urls: [
          "https://fengchao.baidu.com/hairuo/request.ajax*",
          "https://cdp.baidu.com/hairuo/request.ajax*",
        ],
      },
      (details, callback) => {
        for (const [name, header] of Object.entries(details.requestHeaders)) {
          if (
            ["ds", "tk"].includes(name.toLowerCase()) &&
            /^[\x20-\x7e]{1,8192}$/.test(header)
          )
            (new URL(details.url).hostname === "cdp.baidu.com"
              ? value.industryHeaders
              : value.headers)[name.toLowerCase()] = header;
        }
        capture(details.url, {headers: details.requestHeaders});
        callback({ requestHeaders: details.requestHeaders });
      },
    );
    contexts.set(id, value);
    return value;
  };
  const credentials = async (account: WebsiteAccount) => {
    const ctx = context(account);
    if (ctx.marketing) {
      const auth = await ctx.marketing.read();
      ctx.credentialError = undefined;
      return auth;
    }
    const cookies = await ctx.profile.cookies.get({
      url: "https://fengchao.baidu.com/",
    });
    const token =
      cookies.find((c) => c.name === "CPTK_3")?.value ||
      cookies.find((c) => c.name === "__cas__st__3")?.value;
    const owner =
      cookies.find((c) => c.name === "CPID_3")?.value ||
      cookies.find((c) => c.name === "__cas__id__3")?.value;
    if (owner && /^[1-9]\d{0,19}$/.test(owner)) {
      if (ctx.owner && ctx.owner !== owner) ctx.uid = null;
      ctx.owner = owner;
      ctx.uid ??= owner;
    }
    const signature = createHash("sha256")
      .update(
        `${token ?? ""}\0${ctx.uid ?? ""}\0${JSON.stringify(ctx.headers)}`,
      )
      .digest("hex");
    return { token, uid: ctx.uid, signature, invalid: ctx.invalidSignature === signature,
      headers: ctx.headers, industryHeaders: ctx.industryHeaders,
      industryToken: (await ctx.profile.cookies.get({url: "https://cdp.baidu.com/"})).find(c => c.name === "CPTK_590")?.value,
    };
  };
  const baiduSessions: NonNullable<AppPorts["websiteSessions"]> = {
    isOpen: () =>
      [...contexts.values()].some(
        (ctx) => ctx.window && !ctx.window.isDestroyed(),
      ),
    async login(account) {
      const ctx = context(account),
        spec = websiteLoginSpecs[account.provider];
      if (account.provider === "baidu-marketing") await credentials(account);
      let win = ctx.window;
      if (win && !win.isDestroyed()) {
        win.show();
        win.focus();
        if (!ctx.error) return;
      } else {
        win = new BrowserWindow({
          width: 1280,
          height: 840,
          title: spec.title,
          webPreferences: {
            session: ctx.profile,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        });
        ctx.window = win;
        const auth = win;
        auth.webContents.setWindowOpenHandler(({ url }) => {
          if (websiteNavigationAllowed(account.provider, url)) {
            ctx.error = null;
            void auth.loadURL(url).catch((error) => {
              if (!isAbortedNavigation(error))
                ctx.error = "官方登录页面加载失败，请重试登录。";
            });
          }
          return { action: "deny" };
        });
        auth.webContents.on("will-navigate", (details) => {
          if (!websiteNavigationAllowed(account.provider, details.url))
            details.preventDefault();
        });
        auth.webContents.on("will-redirect", (details) => {
          if (
            details.isMainFrame &&
            !websiteNavigationAllowed(account.provider, details.url)
          )
            details.preventDefault();
        });
        auth.webContents.on(
          "did-fail-load",
          (_event, code, description, _url, isMainFrame) => {
            if (!isMainFrame || code === -3) return;
            ctx.error = `官方登录页面加载失败（${description.replace(/[^A-Z_0-9-]/gi, "").slice(0, 60)}），请重试登录。`;
          },
        );
        auth.webContents.on(
          "did-frame-navigate",
          (_event, url, _code, _text, isMainFrame) => {
            const uid = baiduIdentityFromUrl(url);
            if (uid) ctx.uid = uid;
            const target =
              isMainFrame && websitePostLoginUrl(account.provider, url);
            if (target && !ctx.productOpened) {
              ctx.productOpened = true;
              void credentials(account)
                .then((identity) => {
                  if (auth.isDestroyed()) return;
                  const destination = new URL(target);
                  if (identity.uid)
                    destination.searchParams.set("userId", identity.uid);
                  return auth.loadURL(destination.toString());
                })
                .catch((error) => {
                  if (!isAbortedNavigation(error))
                    ctx.error = "登录后工具页面加载失败，请重试登录。";
                });
            }
          },
        );
        auth.on("closed", () => {
          if (ctx.window === auth) ctx.window = undefined;
        });
      }
      ctx.error = null;
      ctx.productOpened = false;
      try {
        await win.loadURL(spec.home);
      } catch (error) {
        // A page-initiated/SSO redirect cancels loadURL while the next page keeps loading.
        if (isAbortedNavigation(error)) return;
        ctx.error ??= "官方登录页面加载失败，请重试登录。";
        throw new AppError("WEBSITE_LOGIN_LOAD_FAILED", ctx.error);
      }
    },
    async clear(account) {
      const ctx = context(account);
      if (ctx.window && !ctx.window.isDestroyed()) ctx.window.close();
      await ctx.marketing?.clear();
      await ctx.profile.clearStorageData();
      await ctx.profile.clearCache();
      ctx.uid = null;
      ctx.owner = undefined;
      ctx.headers = {};
      ctx.industryHeaders = {};
      ctx.invalidSignature = undefined;
      ctx.error = null;
    },
    async invalidate(account) {
      const ctx = context(account);
      if (ctx.marketing) await ctx.marketing.invalidate();
      else ctx.invalidSignature = (await credentials(account)).signature;
    },
    async status(account) {
      const ctx = context(account),
        auth = await credentials(account);
      return {
        hasSession:
          !!auth.token && !!auth.uid && !auth.invalid,
        uid: auth.uid,
        windowOpen: !!ctx.window && !ctx.window.isDestroyed(),
        expired: auth.invalid,
        error: ctx.error || ctx.credentialError || (auth.invalid ? "百度营销 token 已失效，请重新登录。" : null),
      };
    },
  };
  const exchange = async (
    account: WebsiteAccount,
    spec: { host: string; path: string; params: object },
    file?: { name: string; bytes: Buffer },
  ) => {
    const ctx = context(account),
      auth = await credentials(account);
    return sendBaiduMarketingRequest(account, auth, spec,
      (url, init) => browserSessionFetch(ctx.profile, url, init), file);
  };
  const baiduKeywords: NonNullable<AppPorts["baiduKeywords"]> = {
    async query(account, raw) {
      const input = baiduKeywordInputSchema.parse(raw),
        params = buildBaiduKeywordRequest(input);
      if (input.combinations) {
        delete (params as Partial<typeof params>).pageNo;
        delete (params as Partial<typeof params>).pageSize;
      }
      return exchange(account, {
        host: "fengchao.baidu.com",
        path: baiduKeywordPath,
        params,
      });
    },
    run: (account, raw) =>
      exchange(
        account,
        buildBaiduResearchRequest(baiduResearchInputSchema.parse(raw)),
      ),
    upload: (account, name, bytes) =>
      exchange(
        account,
        {
          host: "fengchao.baidu.com",
          path: "aigc-boost/GET/FileService/uploadBosFile",
          params: {},
        },
        { name, bytes },
      ),
    async download(_account, value) {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        !/(?:^|\.)(?:bcebos\.com|bdstatic\.com|baidu\.com)$/.test(url.hostname)
      )
        throw new AppError(
          "BAIDU_DOWNLOAD_HOST",
          "百度返回了未受信任的下载地址，请在官方窗口核对。",
        );
      const r = await browserSessionFetch(
        context(_account).profile,
        url.toString(),
        {
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(45000),
        },
      );
      if (!r.ok)
        throw new AppError(
          "BAIDU_DOWNLOAD_FAILED",
          `下载返回 HTTP ${r.status}，请读取最新任务状态后重试。`,
        );
      return readLimitedBytes(r, 50_000_000);
    },
    async open(account, tool) {
      await baiduSessions.login(account);
      const ctx = context(account),
        win = ctx.window;
      if (!win || win.isDestroyed()) return;
      ctx.productOpened = true;
      const uid = (await credentials(account)).uid;
      let target: URL;
      if (tool === "industry") {
        const product = new URL("https://cdp.baidu.com/hairuo/main.do");
        product.search = new URLSearchParams({
          lp: "flowInsight",
          source: "3",
          ...(uid ? { tUserid: uid } : {}),
          rurl: Buffer.from("https://cdp.baidu.com/static/#/main").toString(
            "base64",
          ),
        }).toString();
        target = new URL("https://cas.baidu.com/");
        target.search = new URLSearchParams({
          action: "check",
          appid: "590",
          rb: "1",
          u: product.toString(),
          ...(uid ? { userId: uid } : {}),
        }).toString();
      } else {
        if (!uid)
          throw new AppError("BAIDU_LOGIN_REQUIRED", "请先完成百度营销登录。");
        target = new URL(
          `https://fengchao.baidu.com/fc/toolscenter/orientation/kr/user/${uid}`,
        );
        target.searchParams.set(
          "kr_tab",
          {
            keyword: "new_kr_keyword",
            ranking: "keyword_rank",
            grouping: "keyword_group",
            flow: "new_kr_flow",
            mass: "new_kr_mass_keyword",
          }[tool],
        );
      }
      try {
        await win.loadURL(target.toString());
      } catch (e) {
        if (!isAbortedNavigation(e))
          throw new AppError(
            "BAIDU_TOOL_LOAD_FAILED",
            "官方工具页面加载失败，请重试打开。",
          );
      }
    },
  };
  const weiboSessions = createWeiboSessions(workspace, environmentProfile);
  const zhihuIdentity = createZhihuIdentitySession(context);
  const bilibiliIdentity = createBilibiliIdentitySession(context);
  const jianshu = createJianshuSession(context, (image) =>
    readContentImage(workspace(), image),
  );
  const bilibiliContent = createBilibiliContent(
    context,
    bilibiliIdentity.verify,
  );
  const tiebaIdentity = createWebsiteIdentitySession(context, {
    provider: "tieba",
    label: "贴吧",
    home: websiteLoginSpecs.tieba.home,
    cookieNames: /^(?:BDUSS|BDUSS_BFESS|STOKEN|PTOKEN)$/,
    cookieDomain: /(^|\.)baidu\.com$/,
    script: tiebaIdentityScript(),
  });
  const smzdm = createSmzdmSession(context);
  const site5118 = createWebsiteIdentitySession(context, {
    provider: "5118",
    label: "5118",
    home: "https://www.5118.com/",
    cookieNames: /^(?!Hm_|HMACCOUNT|_ga|_gid).+/i,
    cookieDomain: /(^|\.)5118\.com$/,
    script: website5118IdentityScript(),
    sessionOnly: true,
  });
  const articleReader = smzdm.port.readArticle;
  let articleReading = false;
  smzdm.port.readArticle = async (url) => {
    if (articleReading)
      throw new AppError(
        "WECHAT_ARTICLE_BUSY",
        "另一篇公众号文章正在读取，请等待完成后重试。",
      );
    articleReading = true;
    try { return await articleReader(url); }
    finally { articleReading = false; }
  };
  const tiebaArticles = createTiebaArticleSession();
  const readWechatImport: WechatPort["readArticle"] = (url) => {
    const tiebaUrl = tiebaArticleUrl.safeParse(url);
    return tiebaUrl.success
      ? tiebaArticles.readArticle(tiebaUrl.data)
      : smzdm.port.readArticle(url);
  };
  const wechat = createWechatSession(context, workspace, readWechatImport);
  const documents = createDocumentSessions(context, (account) =>
    baiduSessions.login(account),
  );
  const adapter = (account: WebsiteAccount) =>
    account.provider === "weibo" ? weiboSessions : baiduSessions;
  const sessions: NonNullable<AppPorts["websiteSessions"]> = {
    isOpen: () =>
      baiduSessions.isOpen() ||
      weiboSessions.isOpen() ||
      smzdm.isOpen() ||
      tiebaArticles.isOpen() ||
      bilibiliContent.isOpen() ||
      jianshu.isOpen(),
    login: (account) => adapter(account).login(account),
    status: (account) =>
      account.provider === "5118"
        ? Promise.resolve(site5118.status(account))
        : account.provider === "jianshu"
          ? Promise.resolve(jianshu.status(account))
          : isDocumentProvider(account.provider)
            ? Promise.resolve(documents.status(account))
            : account.provider === "wechat"
              ? Promise.resolve(wechat.status(account))
              : account.provider === "bilibili"
                ? Promise.resolve(bilibiliIdentity.status(account))
                : account.provider === "smzdm"
                  ? Promise.resolve(smzdm.status(account))
                  : account.provider === "tieba"
                    ? Promise.resolve(tiebaIdentity.status(account))
                    : account.provider === "zhihu"
                      ? Promise.resolve(zhihuIdentity.status(account))
                      : adapter(account).status(account),
    clear: (account) => adapter(account).clear(account),
    invalidate: async (account) =>
      account.provider === "5118"
        ? site5118.invalidate(account)
        : account.provider === "jianshu"
          ? jianshu.invalidate(account)
          : isDocumentProvider(account.provider)
            ? documents.invalidate(account)
            : account.provider === "wechat"
              ? wechat.invalidate(account)
              : account.provider === "bilibili"
                ? bilibiliIdentity.invalidate(account)
                : account.provider === "smzdm"
                  ? smzdm.invalidate(account)
                  : account.provider === "tieba"
                    ? tiebaIdentity.invalidate(account)
                    : account.provider === "zhihu"
                      ? zhihuIdentity.invalidate(account)
                      : adapter(account).invalidate(account),
    verify: (account) =>
      account.provider === "5118"
        ? site5118.verify(account)
        : account.provider === "jianshu"
          ? jianshu.verify(account)
          : isDocumentProvider(account.provider)
            ? documents.verify(account)
            : account.provider === "wechat"
              ? wechat.verify(account)
              : account.provider === "bilibili"
                ? bilibiliIdentity.verify(account)
                : account.provider === "smzdm"
                  ? smzdm.verify(account)
                  : account.provider === "tieba"
                    ? tiebaIdentity.verify(account)
                    : account.provider === "zhihu"
                      ? zhihuIdentity.verify(account)
                      : account.provider === "weibo"
                        ? weiboSessions.verify(account)
                        : baiduSessions.status(account),
    openDocument: (account, url) => documents.openDocument(account, url),
    open: async (account, expectedUid) => {
      if (account.provider !== "weibo")
        throw new AppError(
          "WEBSITE_PUBLISH_UNSUPPORTED",
          "此平台暂未接入网站发布窗口。",
        );
      await weiboSessions.open(account, expectedUid);
    },
    openWeiboAuthor: (account, uid) => weiboSessions.openWeiboAuthor(account, uid),
    openPost: async (account, url) => {
      if (account.provider !== "weibo")
        throw new AppError(
          "WEBSITE_PUBLISH_UNSUPPORTED",
          "此账号不支持微博回执。",
        );
      await weiboSessions.openPost(account, url);
    },
  };
  return {
    sessions,
    baiduKeywords,
    weiboPublisher: weiboSessions.publisher,
    weiboStatistics: weiboSessions.statistics,
    weiboCollection: weiboSessions.collection,
    smzdm: smzdm.port,
    jianshu: jianshu.port,
    wechat: wechat.port,
    wechatBrowserSession: createWechatBitSession(workspace, readWechatImport),
    bilibili: bilibiliContent.port,
    readWechatPreviewImage: wechat.readPreviewImage,
  };
}
