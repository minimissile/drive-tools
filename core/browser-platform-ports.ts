import { createTemporaryPage, releaseTemporaryPage } from "./browser-page-lifecycle";
import type { BrowserContext } from "playwright-core";
import type { AppPorts } from "./ports";
import type { BrowserEnvironments } from "./browser-environments";
import type { BitBrowser } from "./bitbrowser";
import type {
  WebsiteAccount,
  WebsiteSessionState,
} from "../shared/website-accounts";
import type { EnvironmentAccountRef } from "../shared/browser-environments";
import { AppError, safeMessage } from "./errors";
import type { WeiboPublisher } from "./weibo/browser-publisher";
import { verifyBitWeibo, useBitWeiboPublisher } from "./weibo/bit-session";
import { findEnvironmentPage as pageFor } from "./browser-pages";
import { bitBaiduExchange } from "./baidu-bit-session";
import { weiboReceiptUrl } from "../shared/weibo-marketing";
import { weiboAuthorUrl } from "../shared/weibo-profile";
import { weiboStatisticsScript } from "./weibo/statistics-page";
import { weiboStatisticsReading } from "../shared/weibo-statistics";
import { readBitWeiboCollection } from "./weibo/collection-browser";
import { baiduKeywordPath, buildBaiduKeywordRequest } from "./baidu-keywords";
import { buildBaiduResearchRequest } from "./baidu-research";
import { verifyZhihu, zhihuBrowser } from "./zhihu/browser";
import {
  openZhihuParticipationDocument,
  zhihuParticipationBrowser,
} from "./zhihu-participation/browser";
import { zhihuInteractionBrowser } from "./zhihu-participation/interaction-browser";
import { isDocumentProvider } from "../shared/document-platforms";
import { createZhidaoBrowserSession } from "./zhidao/browser-session";
import { verifyBitTieba } from "./tieba/browser-session";
import { openTiebaEditorPage } from "./tieba/browser-tabs";
import { verifyBitBilibili } from "./bilibili/account-browser";
import { jianshuBrowser, verifyBitJianshu } from "./jianshu/browser";
import type { ContentImage } from "../shared/content-sources";
import { tiebaAutocareBrowser } from "./tieba/autocare-browser";
import { tiebaParticipationBrowser } from "./tieba/participation-browser";
import { tiebaTopicPublisher } from "./tieba/topic-browser";
import { tiebaInsightsBrowser } from "./tieba/insights-browser";
import { tiebaPostStatsBrowser } from "./tieba/post-stats-browser";
import { withEnvironmentBrowser } from "./environment-browser-runtime";

const webRef = (a: WebsiteAccount): EnvironmentAccountRef => ({
  kind: "website",
  id: a.id,
});
const missing = (): never => {
  throw new AppError(
    "BROWSER_SESSION_UNAVAILABLE",
    "当前环境不支持此平台会话，请使用源码桌面窗口。",
  );
};

export function createBrowserPlatformPorts(
  native: AppPorts,
  environments: BrowserEnvironments,
  bit: () => BitBrowser,
  readJianshuImage?: (image: ContentImage) => Promise<Buffer>,
): AppPorts {
  const cache = new Map<string, WebsiteSessionState>();
  const profile = <T>(
    ref: EnvironmentAccountRef,
    action: (context: BrowserContext) => Promise<T>,
    visible = false,
  ) => {
    return withEnvironmentBrowser(environments, bit(), ref, action, visible);
  };
  const isBit = (ref: EnvironmentAccountRef) =>
    environments.forAccount(ref).engine === "bitbrowser";
  const observeIdentity = async (a: WebsiteAccount) =>
    profile(webRef(a), async (context) => {
      if (a.provider === "5118")
        throw new AppError(
          "WEBSITE_NATIVE_SESSION",
          "5118 账号请使用内置浏览器环境。",
        );
      if (isDocumentProvider(a.provider))
        throw new AppError(
          "DOCUMENT_NATIVE_SESSION",
          "文档平台当前使用内置浏览器，请在账号管理关联内置环境。",
        );
      if (a.provider === "smzdm")
        throw new AppError(
          "SMZDM_NATIVE_SESSION",
          "什么值得买目前使用内置浏览器，请在账号管理关联内置环境。",
        );
      let state: WebsiteSessionState;
      if (a.provider === "wechat")
        state = await (native.wechatBrowserSession ?? missing())(
          context,
          a,
        ).verify();
      else if (a.provider === "tieba") state = await verifyBitTieba(context);
      else if (a.provider === "jianshu")
        state = await verifyBitJianshu(context);
      else if (a.provider === "bilibili")
        state = await verifyBitBilibili(context);
      else if (a.provider === "zhihu") state = await verifyZhihu(context);
      else if (a.provider === "weibo") state = await verifyBitWeibo(context);
      else {
        const cookies = await context.cookies("https://fengchao.baidu.com/");
        const token = cookies.find((c) =>
          ["CPTK_3", "__cas__st__3"].includes(c.name),
        )?.value;
        const uid =
          cookies.find((c) => ["CPID_3", "__cas__id__3"].includes(c.name))
            ?.value ?? null;
        state = {
          hasSession: !!token && !!uid && /^[1-9]\d{0,19}$/.test(uid),
          uid,
          windowOpen: true,
          error: null,
        };
      }
      cache.set(a.id, state);
      return { ...state };
    });
  const verify = async (a: WebsiteAccount) => {
    try {
      return await observeIdentity(a);
    } catch (error) {
      cache.set(a.id, {
        unverified: true,
        hasSession: false,
        uid: null,
        windowOpen: false,
        error: safeMessage(error),
      });
      throw error;
    }
  };
  const withPublisher = <T>(
    a: WebsiteAccount,
    action: (publisher: WeiboPublisher) => Promise<T>,
  ) =>
    profile(webRef(a), (context) => useBitWeiboPublisher(context, a, action));
  const baiduExchange = (
    a: WebsiteAccount,
    spec: ReturnType<typeof buildBaiduResearchRequest>,
    file?: { name: string; bytes: Buffer },
  ) =>
    profile(webRef(a), (context) => bitBaiduExchange(context, a, spec, file));
  const openJianshuEditor = (account: WebsiteAccount, url: string) =>
    !isBit(webRef(account))
      ? (native.jianshu?.openEditor ?? missing())(account, url)
      : jianshuBrowser((a, action, visible) =>
          profile(webRef(a), action, visible),
        ).openEditor!(account, url);
  return Object.assign(Object.create(native) as AppPorts, {
    jianshu: {
      openEditor: openJianshuEditor,
      prepare: (account, payload, onCheckpoint) =>
        !isBit(webRef(account))
          ? (native.jianshu ?? missing()).prepare(
              account,
              payload,
              onCheckpoint,
            )
          : jianshuBrowser(
              (a, action, visible) => profile(webRef(a), action, visible),
              readJianshuImage,
            ).prepare(account, payload, onCheckpoint),
      checkResult: (account, url, payload) =>
        !isBit(webRef(account))
          ? (native.jianshu ?? missing()).checkResult(account, url, payload)
          : jianshuBrowser((a, action, visible) =>
              profile(webRef(a), action, visible),
            ).checkResult(account, url, payload),
    },
    wechat:
      native.wechat || native.wechatBrowserSession
        ? {
            readArticle: (url) => (native.wechat ?? missing()).readArticle(url),
            saveDraft: (account, payload, beforeSubmit, onReceipt) =>
              !isBit(webRef(account))
                ? (native.wechat ?? missing()).saveDraft(
                    account,
                    payload,
                    beforeSubmit,
                    onReceipt,
                  )
                : profile(
                    webRef(account),
                    (context) =>
                      (native.wechatBrowserSession ?? missing())(
                        context,
                        account,
                      ).port.saveDraft(account, payload, beforeSubmit, onReceipt),
                    true,
                  ),
            verifyDraft: (account, proof) =>
              !isBit(webRef(account))
                ? (native.wechat?.verifyDraft ?? missing())(account, proof)
                : profile(webRef(account), (context) =>
                    (
                      (native.wechatBrowserSession ?? missing())(
                        context,
                        account,
                      ).port.verifyDraft ?? missing()
                    )(account, proof),
                  ),
            open: (account, url) =>
              !isBit(webRef(account))
                ? (native.wechat ?? missing()).open(account, url)
                : profile(
                    webRef(account),
                    (context) =>
                      (native.wechatBrowserSession ?? missing())(
                        context,
                        account,
                      ).port.open(account, url),
                    true,
                  ),
          }
        : undefined,
    tiebaTopics:
      native.tiebaTopics ??
      tiebaTopicPublisher(
        (account, action) => {
          if (!isBit(webRef(account))) return missing();
          return profile(webRef(account), action);
        },
        {
          visibleProfile: (account, action) => {
            if (!isBit(webRef(account))) return missing();
            return profile(webRef(account), action, true);
          },
        },
      ),
    tiebaInsights:
      native.tiebaInsights ??
      tiebaInsightsBrowser((account, action) => {
        if (!isBit(webRef(account))) return missing();
        return profile(webRef(account), action);
      }),
    tiebaPostStats:
      native.tiebaPostStats ??
      tiebaPostStatsBrowser((account, action) => {
        if (!isBit(webRef(account))) return missing();
        return profile(webRef(account), action);
      }),
    tiebaParticipation:
      native.tiebaParticipation ??
      tiebaParticipationBrowser((account, action) => {
        if (!isBit(webRef(account))) return missing();
        return profile(webRef(account), action);
      }),
    tieba:
      native.tieba ??
      tiebaAutocareBrowser((account, action) => {
        if (!isBit(webRef(account))) return missing();
        return profile(webRef(account), action);
      }),
    zhihuInteraction:
      native.zhihuInteraction ??
      zhihuInteractionBrowser((account, action) => {
        if (!isBit(webRef(account))) return missing();
        return profile(webRef(account), action);
      }),
    zhihuParticipation:
      native.zhihuParticipation ??
      zhihuParticipationBrowser((account, action) => {
        if (!isBit(webRef(account))) return missing();
        return profile(webRef(account), action);
      }),
    zhihu:
      native.zhihu ??
      zhihuBrowser((a, action) => {
        if (!isBit(webRef(a))) return missing();
        return profile(webRef(a), action);
      }),
    weiboCollection: {
      read: (account, request, signal) => {
        if (!isBit(webRef(account))) return native.weiboCollection?.read(account, request, signal) ?? missing();
        return profile(webRef(account), context => readBitWeiboCollection(context, request, signal));
      },
    },
    weiboStatistics: {
      read: (account, url) => {
        if (!isBit(webRef(account)))
          return native.weiboStatistics?.read(account, url) ?? missing();
        return profile(webRef(account), async (context) => {
          const page = await createTemporaryPage(
            context,
            weiboReceiptUrl(url, account.uid!),
          );
          try {
            const response = await page.goto(
              weiboReceiptUrl(url, account.uid!),
              { waitUntil: "domcontentloaded", timeout: 20000 },
            );
            if (!response?.ok())
              throw new AppError(
                "WEIBO_STATISTICS_LOAD",
                "微博详情暂时无法访问，请完成登录或安全验证后重试。",
              );
            return weiboStatisticsReading.parse(
              await page.evaluate(weiboStatisticsScript(account.uid!, url)),
            );
          } finally {
            await releaseTemporaryPage(page);
          }
        });
      },
    },
    websiteSessions: {
      isOpen: () => native.websiteSessions?.isOpen() ?? false,
      login: async (a) => {
        if (!isBit(webRef(a)))
          return (native.websiteSessions ?? missing()).login(a);
        if (a.provider === "5118")
          throw new AppError(
            "WEBSITE_NATIVE_SESSION",
            "5118 账号请使用内置浏览器环境。",
          );
        if (isDocumentProvider(a.provider))
          throw new AppError(
            "DOCUMENT_NATIVE_SESSION",
            "文档平台账号请使用内置浏览器环境。",
          );
        if (a.provider === "smzdm")
          throw new AppError(
            "SMZDM_NATIVE_SESSION",
            "什么值得买账号请使用内置浏览器环境。",
          );
        await profile(
          webRef(a),
          async (context) => {
            if (a.provider === "tieba") {
              const page = await openTiebaEditorPage(
                context,
                `panxu:tieba:${a.id}`,
                "https://tieba.baidu.com/",
              );
              await page.bringToFront();
              return;
            }
            const page = await pageFor(
              context,
              `panxu:${a.provider}:${a.id}`,
              a.provider === "jianshu"
                ? "https://www.jianshu.com/sign_in"
                  : a.provider === "wechat"
                    ? "https://mp.weixin.qq.com/"
                    : a.provider === "zhihu"
                      ? "https://www.zhihu.com/"
                      : a.provider === "weibo"
                        ? "https://weibo.com/"
                        : a.provider === "bilibili"
                          ? "https://passport.bilibili.com/login"
                          : "https://qingge.baidu.com/login",
            );
            await page.bringToFront();
          },
          true,
        );
        cache.delete(a.id);
      },
      status: async (a) =>
        !isBit(webRef(a))
          ? (native.websiteSessions ?? missing()).status(a)
          : {
              ...(cache.get(a.id) ?? {
                unverified: true,
                hasSession: false,
                uid: null,
                windowOpen: false,
                error: "请点击检查登录，核实此指纹环境的平台身份。",
              }),
            },
      verify: (a) =>
        isBit(webRef(a))
          ? verify(a)
          : (native.websiteSessions?.verify?.(a) ??
            native.websiteSessions?.status(a) ??
            missing()),
      clear: async () => {
        throw new AppError(
          "ENVIRONMENT_CLEAR_BLOCKED",
          "平台账号不能清空共享浏览器环境。",
        );
      },
      invalidate: async (a) => {
        cache.delete(a.id);
        if (!isBit(webRef(a))) await native.websiteSessions?.invalidate(a);
      },
      open: async (a, uid) => {
        if (!isBit(webRef(a)))
          return native.websiteSessions?.open?.(a, uid) ?? missing();
        const state = await verify(a);
        if (!state.hasSession || state.uid !== uid)
          throw new AppError(
            "WEIBO_ACCOUNT_MISMATCH",
            "指纹环境中的微博身份与任务不一致。",
          );
        await profile(webRef(a), async (context) => {
          await (
            await pageFor(context, `panxu:weibo:${a.id}`, "https://weibo.com/")
          ).bringToFront();
        });
      },
      openPost: async (a, raw) => {
        if (!isBit(webRef(a)))
          return native.websiteSessions?.openPost?.(a, raw) ?? missing();
        const url = weiboReceiptUrl(raw, a.uid!);
        await profile(webRef(a), async (context) => {
          await (
            await pageFor(context, `panxu:receipt:${url}`, url)
          ).bringToFront();
        });
      },
      openWeiboAuthor: async (a, uid) => {
        const url = weiboAuthorUrl(uid);
        if (!isBit(webRef(a)))
          return native.websiteSessions?.openWeiboAuthor?.(a, uid) ?? missing();
        await profile(
          webRef(a),
          async (context) => {
            await (
              await pageFor(
                context,
                `panxu:weibo-author:${a.id}:${uid}`,
                url,
                (page) => page.url() === url,
              )
            ).bringToFront();
          },
          true,
        );
      },
      openDocument: async (a, url) => {
        if (a.provider === "jianshu") {
          await openJianshuEditor(a, url);
          return;
        }
        if (a.provider === "zhihu" && isBit(webRef(a)))
          return profile(
            webRef(a),
            (context) => openZhihuParticipationDocument(context, a, url),
            true,
          );
        if (isBit(webRef(a)))
          throw new AppError(
            "DOCUMENT_NATIVE_SESSION",
            "文档平台账号请使用内置浏览器环境。",
          );
        return native.websiteSessions?.openDocument?.(a, url) ?? missing();
      },
    },
    weiboPublisher: {
      prepare: (a, payload) =>
        isBit(webRef(a))
          ? withPublisher(a, (publisher) => publisher.prepare(payload))
          : (native.weiboPublisher?.prepare(a, payload) ?? missing()),
      submit: (a, payload, before) =>
        isBit(webRef(a))
          ? withPublisher(a, (publisher) => publisher.submit(payload, before))
          : (native.weiboPublisher?.submit(a, payload, before) ?? missing()),
    },
    zhidaoSession: createZhidaoBrowserSession(
      native.zhidaoSession,
      environments,
      bit,
    ),
    baiduKeywords: {
      query: (a, input) =>
        isBit(webRef(a))
          ? baiduExchange(a, {
              host: "fengchao.baidu.com",
              path: baiduKeywordPath,
              params: buildBaiduKeywordRequest(input),
            })
          : (native.baiduKeywords?.query(a, input) ?? missing()),
      run: (a, input) =>
        isBit(webRef(a))
          ? baiduExchange(a, buildBaiduResearchRequest(input))
          : (native.baiduKeywords?.run?.(a, input) ?? missing()),
      upload: (a, name, bytes) =>
        isBit(webRef(a))
          ? baiduExchange(
              a,
              {
                host: "fengchao.baidu.com",
                path: "aigc-boost/GET/FileService/uploadBosFile",
                params: {},
              },
              { name, bytes },
            )
          : (native.baiduKeywords?.upload?.(a, name, bytes) ?? missing()),
      open: async (a, tool) => {
        if (!isBit(webRef(a)))
          return native.baiduKeywords?.open?.(a, tool) ?? missing();
        const target =
          tool === "industry"
            ? "https://cdp.baidu.com/static/#/main"
            : `https://fengchao.baidu.com/fc/toolscenter/orientation/kr/user/${a.uid}`;
        await profile(webRef(a), async (context) => {
          await (
            await pageFor(context, `panxu:baidu-tool:${a.id}:${tool}`, target)
          ).bringToFront();
        });
      },
      download: (a, url) =>
        !isBit(webRef(a))
          ? (native.baiduKeywords?.download?.(a, url) ?? missing())
          : profile(webRef(a), async (context) => {
              const target = new URL(url);
              if (
                target.protocol !== "https:" ||
                target.username ||
                target.password ||
                !/(?:^|\.)(?:bcebos\.com|bdstatic\.com|baidu\.com)$/.test(
                  target.hostname,
                )
              )
                throw new AppError(
                  "BAIDU_DOWNLOAD_HOST",
                  "下载地址不属于百度官方服务。",
                );
              const page = await pageFor(
                context,
                `panxu:baidu-download:${a.id}`,
                "https://fengchao.baidu.com/",
              );
              const bytes = await page.evaluate(async (url) => {
                const response = await fetch(url, {
                  credentials: "omit",
                  redirect: "error",
                  signal: AbortSignal.timeout(45000),
                });
                if (!response.ok) throw Error("下载失败，请重新读取任务状态。");
                const data = new Uint8Array(await response.arrayBuffer());
                if (data.length > 50_000_000) throw Error("下载文件过大。");
                let text = "";
                for (let i = 0; i < data.length; i += 16384)
                  text += String.fromCharCode(...data.subarray(i, i + 16384));
                return btoa(text);
              }, url);
              return Buffer.from(bytes, "base64");
            }),
    },
  } satisfies Partial<AppPorts>);
}
