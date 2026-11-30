import { z } from "zod";
import { AppError } from "../errors";
import { readLimited } from "../http";
import { plainHtml } from "../zhidao/parsers";
import {
  collectionShare,
  type CollectionCandidate,
} from "../../shared/resource-collection";

export const haisouApiKey = "collection:haisou-idatariver";
export const haisouApiKeyInput = z.object({
  value: z
    .string()
    .trim()
    .max(2000)
    .refine(
      (value) => !/[\s\x00-\x1f\x7f]/.test(value),
      "API Key 不能包含空白或控制字符",
    ),
});
const envelopeSchema = z.object({
  code: z.number().int(),
  credits: z.number().finite().nonnegative().optional(),
  requestId: z
    .string()
    .max(200)
    .regex(/^[\w-]+$/)
    .optional(),
  result: z.unknown().optional(),
});
const resultSchema = z.object({
  items: z
    .array(
      z.object({
        hsid: z.string().max(200),
        title: z.string().nullish(),
        shareUrl: z.string(),
        sharePwd: z.string().nullish(),
      }),
    )
    .max(100),
  pagination: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive().max(100),
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }),
});

/** Explicit, single-attempt paid transport. Never echo a credential-bearing URL. */
export class HaisouApi {
  constructor(
    private key: () => Promise<string | null>,
    private request: (
      url: string,
      init: RequestInit,
    ) => Promise<Response> = fetch,
  ) {}
  async search(keyword: string, page: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const key = await this.key();
    if (!key)
      throw new AppError(
        "HAISOU_API_KEY",
        "请先保存海搜 API 的 iDataRiver Key。",
      );
    if (
      !keyword.trim() ||
      keyword.trim().length > 100 ||
      !Number.isSafeInteger(page) ||
      page < 1
    )
      throw new AppError(
        "HAISOU_API_INPUT",
        "海搜 API 需要1–100字关键词和有效页码。",
      );
    signal.throwIfAborted();
    const url = new URL("https://apiok.us/api/b9d1/search");
    url.searchParams.set("apikey", key);
    let raw: unknown;
    let status: number | undefined;
    let phase = "connection";
    try {
      const response = await this.request(url.href, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: keyword.trim(),
          searchIn: "title",
          page,
          pageSize: 20,
          platforms: [
            "ali",
            "baidu",
            "quark",
            "xunlei",
            "tianyi",
            "yidong",
            "115",
            "123",
            "uc",
            "guangya",
          ],
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(75000)]),
      });
      status = response.status;
      phase = "response";
      const body = await readLimited(response, 2_000_000);
      if (!response.ok) throw new Error("HTTP");
      phase = "json";
      raw = JSON.parse(body);
    } catch (error) {
      const cause =
        error instanceof Error
          ? (error.cause as { code?: unknown } | undefined)?.code
          : undefined;
      const transportCode =
        typeof cause === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(cause)
          ? cause
          : undefined;
      throw new AppError(
        "HAISOU_API_UNCERTAIN",
        `海搜 API ${phase === "json" ? "未返回有效JSON结果" : "请求未取得完整结果"}${status ? `（HTTP ${status}）` : ""}，计费状态未知；请先核对 iDataRiver 记录，再决定是否继续，应用不会自动重试。`,
        true,
        { phase, status, transportCode },
      );
    }
    const parsed = envelopeSchema.safeParse(raw);
    if (!parsed.success)
      throw new AppError(
        "HAISOU_API_RESPONSE",
        "海搜 API 响应格式已变化，计费状态未知；请核对 iDataRiver 记录后再继续。",
        true,
      );
    const receipt = {
      credits: parsed.data.credits,
      requestId: parsed.data.requestId,
    };
    const charge =
      receipt.credits === undefined
        ? "计费状态未知"
        : `本次消耗 ${receipt.credits} 积分`;
    if (parsed.data.code !== 0) {
      const message =
        (
          {
            1001: "搜索参数未被接受",
            1002: "资源不存在",
            1003: "服务繁忙",
            1004: "Key 无权限或已失效",
            1005: "余额不足",
          } as Record<number, string>
        )[parsed.data.code] ?? `服务返回业务码 ${parsed.data.code}`;
      throw new AppError(
        "HAISOU_API_FAILED",
        `海搜 API：${message}；${charge}。请核对后再继续，应用不会自动重试。`,
        receipt.credits !== 0,
        receipt,
      );
    }
    const result = resultSchema.safeParse(parsed.data.result);
    const pagination = result.success ? result.data.pagination : null;
    if (
      !result.success ||
      !pagination ||
      pagination.page !== page ||
      (pagination.total > 0 &&
        (pagination.totalPages !==
          Math.ceil(pagination.total / pagination.pageSize) ||
          (page <= pagination.totalPages && !result.data.items.length))) ||
      (pagination.total === 0 &&
        (result.data.items.length > 0 || pagination.totalPages > 1))
    )
      throw new AppError(
        "HAISOU_API_RESULT",
        `海搜 API 结果或分页格式已变化；${charge}。未记作无结果，请核对后再继续。`,
        true,
        receipt,
      );
    const rows: CollectionCandidate[] = [];
    for (const item of result.data.items) {
      const share = collectionShare(item.shareUrl, item.sharePwd ?? "");
      if (!share) continue;
      rows.push({
        ...share,
        name: (plainHtml(item.title ?? "") || keyword).slice(0, 200),
        sourceName: "海搜 API · iDataRiver",
        sourceUrl: `https://haisou.cc/s/${encodeURIComponent(item.hsid)}`,
        verified: false,
      });
    }
    // Return even after a late stop so the worker can checkpoint this billed page first.
    return {
      rows,
      hasMore:
        pagination.page < pagination.totalPages && result.data.items.length > 0,
      receipt,
    };
  }
}
