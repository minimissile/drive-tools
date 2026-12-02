import type { WebsiteProvider } from "../shared/website-accounts";
import {
  documentHostMatches,
  documentPlatformSpecs,
  isDocumentProvider,
} from "../shared/document-platforms";

export const websiteLoginSpecs: Record<
  WebsiteProvider,
  { home: string; title: string; hosts: readonly string[] }
> = {
  "5118": {
    home: "https://account.5118.com/signin",
    title: "5118 · 官方登录",
    hosts: [
      "www.5118.com",
      "account.5118.com",
      "ci.5118.com",
      "open.weixin.qq.com",
    ],
  },
  jianshu: {
    home: "https://www.jianshu.com/sign_in",
    title: "简书 · 官方登录",
    hosts: ["www.jianshu.com", "jianshu.com"],
  },
  bilibili: {
    home: "https://passport.bilibili.com/login",
    title: "哔哩哔哩 · 官方扫码登录",
    hosts: [
      "www.bilibili.com",
      "passport.bilibili.com",
      "account.bilibili.com",
      "member.bilibili.com",
      "api.bilibili.com",
      "t.bilibili.com",
      "space.bilibili.com",
    ],
  },
  wechat: {
    home: "https://mp.weixin.qq.com/",
    title: "微信公众号 · 官方扫码登录",
    hosts: ["mp.weixin.qq.com", "open.weixin.qq.com"],
  },
  tieba: {
    home: "https://tieba.baidu.com/",
    title: "百度贴吧 · 官方登录",
    hosts: ["tieba.baidu.com", "passport.baidu.com", "wappass.baidu.com"],
  },
  feishu: {
    home: documentPlatformSpecs.feishu.home,
    title: "飞书 · 官方文档",
    hosts: documentPlatformSpecs.feishu.loginHosts,
  },
  "tencent-docs": {
    home: documentPlatformSpecs["tencent-docs"].home,
    title: "腾讯文档 · 官方文档",
    hosts: documentPlatformSpecs["tencent-docs"].loginHosts,
  },
  shimo: {
    home: documentPlatformSpecs.shimo.home,
    title: "石墨文档 · 官方文档",
    hosts: documentPlatformSpecs.shimo.loginHosts,
  },
  smzdm: {
    home: "https://zhiyou.smzdm.com/user/login/",
    title: "什么值得买 · 官方登录",
    hosts: ["zhiyou.smzdm.com", "post.smzdm.com", "www.smzdm.com", "smzdm.com"],
  },
  zhihu: {
    home: "https://www.zhihu.com/",
    title: "知乎 · 官方登录",
    hosts: ["www.zhihu.com", "zhihu.com", "zhuanlan.zhihu.com"],
  },
  weibo: {
    home: "https://weibo.com/",
    title: "微博 · 官方登录",
    hosts: [
      "weibo.com",
      "www.weibo.com",
      "passport.weibo.com",
      "login.sina.com.cn",
      "passport.sina.cn",
      "passport.weibo.cn",
      "m.weibo.cn",
      "weibo.cn",
      "security.weibo.com",
    ],
  },
  "baidu-marketing": {
    home: "https://qingge.baidu.com/login",
    title: "百度营销 · 官方登录",
    hosts: [
      "qingge.baidu.com",
      "fengchao.baidu.com",
      "cdp.baidu.com",
      "cas.baidu.com",
      "passport.baidu.com",
      "wappass.baidu.com",
      "uc.baidu.com",
    ],
  },
};
export function websiteNavigationAllowed(
  provider: WebsiteProvider,
  value: string,
) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      (isDocumentProvider(provider)
        ? documentHostMatches(url.hostname, websiteLoginSpecs[provider].hosts)
        : websiteLoginSpecs[provider].hosts.includes(url.hostname))
    );
  } catch {
    return false;
  }
}
export function baiduIdentityFromUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !["qingge.baidu.com", "fengchao.baidu.com"].includes(url.hostname)
    )
      return null;
    const uid =
      url.searchParams.get("userId") ||
      url.searchParams.get("userid") ||
      url.pathname.match(/\/user\/(\d+)(?:\/|$)/)?.[1];
    return uid && /^[1-9]\d{0,19}$/.test(uid) ? uid : null;
  } catch {
    return null;
  }
}
export function isAbortedNavigation(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: string | number; errno?: number };
  return (
    value.code === "ERR_ABORTED" || value.code === -3 || value.errno === -3
  );
}
/** Initialize the product session after the shared marketing login succeeds. */
export function websitePostLoginUrl(provider: WebsiteProvider, value: string) {
  if (
    provider !== "baidu-marketing" ||
    !websiteNavigationAllowed(provider, value)
  )
    return null;
  const url = new URL(value);
  return url.hostname === "qingge.baidu.com" && url.pathname === "/ad/overview"
    ? "https://qingge.baidu.com/ad/toolsCenter/kr?globalProduct=1"
    : null;
}
