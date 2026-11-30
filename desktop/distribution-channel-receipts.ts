import type {
  DistributionLinkReceipt,
  DistributionPlatformId,
  DistributionSubmitResult,
} from "../shared/distribution";
import {
  distributionHttpServerError,
  distributionReceipt,
  distributionServerErrorPattern,
} from "./distribution-page";
import { usesParsedUpload } from "./distribution-channel-page";

export const channelUnknown = (): DistributionSubmitResult => ({
  status: "uncertain",
  message: "未取得可核对的官网回执，请在官网核对本批。",
  receipt: "",
});

export function parsedUploadReceipt(
  links: readonly string[],
  rows: readonly unknown[],
): DistributionSubmitResult {
  if (!links.length || rows.length !== links.length) return channelUnknown();
  const results: DistributionLinkReceipt[] = links.map((link, index) => {
    const row = rows[index];
    const message = typeof row === "string" ? row.trim().slice(0, 240) : "";
    const status = /^(?:上传成功|提交成功|投稿成功|成功)[。！!]*$/.test(message)
      ? "accepted"
      : /无效|失效|不支持|禁止|失败|拒绝|已存在|重复/.test(message)
        ? "rejected"
        : "uncertain";
    return {
      link,
      status,
      message: message || "官网未返回此链接的上传结果。",
    };
  });
  return {
    status: "per_link",
    results,
    message: "官网已返回逐条上传结果。",
    receipt: "",
  };
}

export function qqqNoticeReceipt(
  message: string,
  expected: number,
): DistributionSubmitResult {
  const text = message.replace(/\s+/g, " ").trim();
  const count =
    /(?:成功(?:提交|投稿|发布|添加|上传)?|(?:提交|投稿|发布|添加|上传)成功)\s*[:：]?\s*(\d+)\s*(?:条|项|个)/.exec(
      text,
    )?.[1] ??
    /(\d+)\s*(?:条|项|个)(?:资源)?\s*(?:(?:提交|投稿|发布|添加|上传)\s*)?成功/.exec(
      text,
    )?.[1] ??
    /(?:^|[，,；。\s])成功\s*[:：]\s*(\d+)/.exec(text)?.[1] ??
    /^批量(?:投稿|提交)成功[！!。，,：:\s]+共(?:提交|投稿)\s*(\d+)\s*条/.exec(
      text,
    )?.[1];
  const complete =
    count !== undefined
      ? Number(count) === expected
      : /^(?:本批(?:资源)?|批量(?:资源)?)?全部(?:提交|投稿|发布|添加|上传)成功(?:[！!。。，,\s]|$)/.test(
          text,
        ) ||
        (expected === 1 &&
          /^(?:(?:资源|本条|单条|恭喜您|您的资源)[ ，,！!：:]*)*(?:提交|投稿|发布|添加|上传)成功(?:[！!。。，,\s]|$)/.test(
            text,
          ));
  if (
    !complete ||
    /(?:失败|重复|跳过)\s*[:：]?\s*[1-9]|[1-9]\d*\s*(?:条|项|个)(?:资源)?\s*(?:失败|重复|跳过)|部分(?:提交|投稿|上传)?(?:成功|失败)/.test(
      text,
    )
  )
    return channelUnknown();
  return {
    status: "accepted",
    message: `3Q 官网提示 ${expected} 条投稿成功。`,
    receipt: "",
  };
}

export function channelReceipt(
  platform: DistributionPlatformId,
  status: number,
  body: string,
  expected = 1,
  links?: readonly string[],
): DistributionSubmitResult {
  if (status === 429)
    return {
      status: "rate_limited",
      message: "官网限制提交频率，请等额度恢复后继续。",
      receipt: "",
    };
  if (status === 401)
    return {
      status: "login_required",
      message: "请在官网重新登录。",
      receipt: "",
      notAccepted: true,
    };
  if (platform === "vde51" && status === 403)
    return {
      status: "verification_required",
      message: "51 影源网拒绝发帖，请在官网核对账号权限或完成验证。",
      receipt: "",
      notAccepted: true,
    };
  const http = distributionHttpServerError(status);
  if (http)
    return platform === "qqq" || usesParsedUpload(platform) || platform === "melost" || platform === "free4share" || platform === "vde51" || platform === "wpfx"
      ? { ...channelUnknown(), message: `${http.message} 本批结果待核对。` }
      : http;
  const good = status >= 200 && status < 300;
  if (platform === "qqq") {
    if (!good) return channelUnknown();
    const html = body.replace(
      /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi,
      "",
    );
    const messages = [
      ...html.matchAll(
        /<(div|p|span|section)\b[^>]*class=["'][^"']*\b(alert-success|alert-warning|alert-danger|success-message|error-message)\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi,
      ),
    ];
    const readable = (value: string) =>
      value
        .replace(/<[^>]*>|&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (
      messages.some(
        ([, , kind, message]) =>
          kind === "alert-danger" ||
          kind === "error-message" ||
          (kind === "alert-warning" &&
            /未接收|失败|重复|未通过/.test(readable(message))),
      )
    )
      return channelUnknown();
    const success = messages
      .filter(
        ([, , kind]) => kind === "alert-success" || kind === "success-message",
      )
      .map(([, , , message]) => readable(message))
      .join(" ");
    return qqqNoticeReceipt(success, expected);
  }
  let data: Record<string, unknown>;
  const unreadable = () =>
    platform === "iwangpan"
      ? distributionReceipt(status, body)
      : channelUnknown();
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return unreadable();
    data = parsed;
  } catch {
    return unreadable();
  }
  if (platform === "vde51") {
    const discussion = data.data as { type?: string; id?: string; attributes?: { title?: string } } | undefined;
    if (good && !data.errors && discussion?.type === "discussions" &&
      typeof discussion.id === "string" && /^[1-9]\d{0,19}$/.test(discussion.id) &&
      typeof discussion.attributes?.title === "string" && discussion.attributes.title.trim())
      return {
        status: "accepted",
        message: "51 影源网已接收本条投稿。",
        receipt: discussion.id,
      };
    if (status === 400 || status === 422)
      return {
        status: "rejected",
        message: "51 影源网未接受发帖资料，请查看官网编辑器的提示。",
        receipt: "",
      };
    return channelUnknown();
  }
  const message =
    [data.message, data.msg, data.error]
      .find((value): value is string => typeof value === "string")
      ?.slice(0, 300) ?? "";
  if (platform === "wpfx") {
    if (/请先登录|请重新登录|登录后|尚未登录|未登录|会话已过期/.test(message))
      return { status: "login_required", message: "请在王牌分享官网登录。", receipt: "", notAccepted: true };
    const count = typeof data.count === "number"
      ? data.count
      : typeof data.count === "string" && /^\d{1,2}$/.test(data.count)
        ? Number(data.count)
        : undefined;
    if (good && data.success === true && count === expected && expected > 0)
      return {
        status: "accepted",
        message: `王牌分享成功导入 ${count} 条资源。`,
        receipt: `成功导入 ${count} 条资源`,
      };
    if (good && data.success === true && count !== undefined && count < expected)
      return { ...channelUnknown(), message: `官网报告导入 ${count}/${expected} 条，具体结果待核对。` };
    return channelUnknown();
  }
  if (platform === "iwangpan" || platform === "melost") {
    if (
      data.code === 429 ||
      (data.code !== 200 && /频率|请求过多|额度已用完|达到.*上限/.test(message))
    )
      return {
        status: "rate_limited",
        message: message || "官网限制提交频率，请等额度恢复后继续。",
        receipt: "",
      };
    if (platform === "iwangpan") return distributionReceipt(status, body);
  }
  if (/请先登录|登录后|尚未登录/.test(message))
    return {
      status: "login_required",
      message: "请在官网登录后继续。",
      receipt: "",
      notAccepted: true,
    };
  if (/人机验证|验证码|安全验证/.test(message))
    return {
      status: "verification_required",
      message: "官网要求重新完成安全验证。",
      receipt: "",
      notAccepted: true,
    };
  if (platform === "melost") return distributionReceipt(status, body);
  if (
    (platform === "hunhepan" && data.code === 429) ||
    (platform === "free4share" && data.code === 429) ||
    /频率|请求过多|额度已用完|达到.*上限/.test(message)
  )
    return {
      status: "rate_limited",
      message: "官网报告提交频率或额度限制。",
      receipt: "",
    };
  if (platform === "free4share" && good && data.code === 0) {
    const group = data.data as {
      groupId?: unknown;
      moderationState?: unknown;
      reviewStatus?: unknown;
    } | undefined;
    const id = group?.groupId;
    if (
      (typeof id === "string" || (typeof id === "number" && Number.isSafeInteger(id))) &&
      /^[1-9]\d{0,19}$/.test(String(id)) &&
      group?.moderationState !== "DRAFT" &&
      group?.reviewStatus !== "DRAFT"
    )
      return { status: "accepted", message: "Free4Share 已接收本条投稿。", receipt: String(id) };
    return channelUnknown();
  }
  if (usesParsedUpload(platform) && good && data.code === 0) {
    const rows = data.data;
    if (!links || !Array.isArray(rows)) return channelUnknown();
    // The official result table uses data[index] || "上传成功" once the API succeeds.
    return parsedUploadReceipt(links, rows.map((row) => row || "上传成功"));
  }
  if (platform === "pansoo97" && good && Array.isArray(data.initial_results)) {
    const results: DistributionLinkReceipt[] = [];
    for (const item of data.initial_results) {
      if (typeof item?.url !== "string" || typeof item.status !== "string")
        continue;
      const result = item.status.toLowerCase();
      if (["accepted", "failed_duplicate", "pending_parse"].includes(result))
        results.push({
          link: item.url,
          status: "accepted",
          message:
            result === "accepted"
              ? "97 盘搜已接收该链接，等待处理。"
              : "97 盘搜已存在该链接或正在处理。",
        });
      else if (result === "invalid_url" || /^failed_/.test(result))
        results.push({
          link: item.url,
          status: "rejected",
          message:
            typeof item.message === "string"
              ? item.message.slice(0, 240)
              : "官网未接收此链接。",
        });
    }
    return {
      status: "per_link",
      message: "97 盘搜已返回逐条反馈。",
      receipt: "",
      results,
    };
  }
  const submission = data.submission as { id?: unknown } | undefined;
  if (
    good &&
    ((platform === "autopan" &&
      (typeof submission?.id === "string" ||
        typeof submission?.id === "number" ||
        data.duplicate === true)) ||
      (platform === "wangpansousuo" && data.code === 0) ||
      (platform === "pansearch" &&
        data.ok === true &&
        typeof data.id === "number") ||
      (platform === "cuppaso" &&
        /(?:^|[，。\s])(?:提交|投稿|收录|添加)成功|已收录|已存在|重复投稿/.test(
          message,
        ) &&
        !/失败|未成功|不支持/.test(message)))
  ) {
    const id = data.id ?? submission?.id;
    return {
      status: "accepted",
      message: message || "官网已接收投稿，后续处理以平台为准。",
      receipt:
        typeof id === "number" || typeof id === "string"
          ? String(id).slice(0, 200)
          : "",
    };
  }
  if (distributionServerErrorPattern.test(message))
    return { status: "server_error", message, receipt: "" };
  if (status >= 400 || /无效|不支持|禁止|失败|拒绝/.test(message))
    return {
      status: "rejected",
      message: message || "官网拒绝了本次提交。",
      receipt: "",
    };
  return channelUnknown();
}
