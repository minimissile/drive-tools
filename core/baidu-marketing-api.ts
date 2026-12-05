import { createHash, randomUUID } from "node:crypto";
import { AppError } from "./errors";
import { readLimited } from "./http";
import type { WebsiteAccount } from "../shared/website-accounts";
import type { BaiduMarketingCredentials } from "./baidu-marketing-credentials";

/** Send authenticated API requests without navigating or opening a browser page. */
export async function sendBaiduMarketingRequest(
  account: WebsiteAccount,
  auth: Awaited<ReturnType<BaiduMarketingCredentials["read"]>>,
  spec: { host: string; path: string; params: object },
  send: (url: string, init: RequestInit) => Promise<Response>,
  file?: { name: string; bytes: Buffer },
) {
  if (!["fengchao.baidu.com", "cdp.baidu.com"].includes(spec.host))
    throw new AppError("BAIDU_HOST_INVALID", "百度营销接口地址无效。");
  if (
    account.provider !== "baidu-marketing" ||
    (account.uid !== null && account.uid !== auth.uid) ||
    !auth.token ||
    !auth.uid ||
    auth.invalid
  )
    throw new AppError(
      "BAIDU_LOGIN_REQUIRED",
      "请先在账号管理中登录百度营销账号，身份将自动识别。",
    );
  let token: string | undefined = auth.token;
  if (spec.host === "cdp.baidu.com") {
    token = auth.industryToken;
    if (!token || token === "NLI")
      throw new AppError(
        "BAIDU_INDUSTRY_LOGIN_REQUIRED",
        "请先打开行业流量洞察官方窗口，完成同一账号的登录验证。",
      );
  }
  const reqid = randomUUID(),
    url = new URL(`https://${spec.host}/hairuo/request.ajax`);
  url.search = new URLSearchParams({
    path: spec.path,
    reqid,
  }).toString();
  try {
    const fields = {
      reqid,
      userid: auth.uid,
      token,
      path: spec.path,
      params: JSON.stringify(spec.params),
    };
    let body: URLSearchParams | FormData = new URLSearchParams(fields);
    if (file) {
      body = new FormData();
      for (const [k, v] of Object.entries(fields)) body.append(k, v);
      body.append("filename", file.name);
      body.append(
        "signature",
        createHash("md5").update(file.bytes).digest("hex"),
      );
      body.append(
        "file",
        new Blob([new Uint8Array(file.bytes)], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        file.name,
      );
    }
    const response = await send(url.toString(), {
      method: "POST",
      redirect: "error",
      credentials: "include",
      signal: AbortSignal.timeout(45000),
      headers: {
        ...(file
          ? {}
          : {
              "Content-Type":
                "application/x-www-form-urlencoded; charset=UTF-8",
            }),
        Accept: "application/json",
        Referer:
          spec.host === "cdp.baidu.com"
            ? `https://cdp.baidu.com/static/?targetUserId=${auth.uid}`
            : `https://fengchao.baidu.com/fc/toolscenter/orientation/kr/user/${auth.uid}`,
        ...(spec.host === "cdp.baidu.com"
          ? auth.industryHeaders
          : auth.headers),
      },
      body,
    });
    return {
      status: response.status,
      body: await readLimited(response, 8_000_000),
      userId: auth.uid,
    };
  } catch {
    throw new AppError(
      "BAIDU_REQUEST_FAILED",
      "百度关键词请求未完成，请检查网络；若需安全验证，请在账号管理中打开官方窗口处理后手动重试。",
    );
  }
}
