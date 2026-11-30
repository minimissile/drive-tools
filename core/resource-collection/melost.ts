import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { AppError, ServiceHttpError } from "../errors";
import { fetchJson } from "../http";
import { plainHtml } from "../zhidao/parsers";
import {
  collectionShare,
  type CollectionCandidate,
} from "../../shared/resource-collection";

const pageSize = 20;
const envelope = z.object({ code: z.number().int(), data: z.unknown() });
const pageData = z.object({
  total: z.number().int().nonnegative(),
  per_size: z.number().int().positive().max(50),
  list: z
    .array(
      z.object({
        disk_name: z.string().nullish(),
        disk_pass: z.string().nullish(),
        link: z.string(),
      }),
    )
    .max(50)
    .nullable(),
});

/** The documented public search endpoint needs no account, cookie or API key. */
export class Melost {
  private nextRequestAt = 0;
  constructor(private request: typeof fetch = fetch) {}

  async search(keyword: string, page: number, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!keyword.trim() || !Number.isSafeInteger(page) || page < 1)
      throw new AppError("MELOST_INPUT", "影盘社搜索需要关键词和有效页码。");
    // Reserve request starts across concurrent tasks: stay below the site's 2 QPS guidance.
    const wait = Math.max(0, this.nextRequestAt - Date.now());
    this.nextRequestAt = Date.now() + wait + 600;
    if (wait) await delay(wait, undefined, { signal });
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
    let response: unknown;
    try {
      response = await fetchJson(
        "https://www.melost.cn/v1/search/disk",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ q: keyword.trim(), page, size: pageSize }),
          signal: requestSignal,
        },
        25000,
        undefined,
        this.request,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ServiceHttpError && error.status === 429)
        throw new AppError(
          "MELOST_LIMITED",
          "影盘社请求被限流，请稍后继续任务。",
        );
      throw new AppError(
        "MELOST_REQUEST",
        "影盘社请求未完成，请检查网络或稍后继续任务，已有结果已保留。",
      );
    }
    signal.throwIfAborted();
    const parsed = envelope.safeParse(response);
    if (!parsed.success) throw this.responseError();
    if (![200, 417].includes(parsed.data.code))
      throw new AppError(
        "MELOST_SEARCH",
        parsed.data.code === 421
          ? "影盘社未接受搜索关键词，请调整关键词后重试。"
          : `影盘社搜索未完成（业务码 ${parsed.data.code}），请稍后继续任务。`,
      );
    const data = pageData.safeParse(parsed.data.data);
    if (!data.success) throw this.responseError();
    const { total, per_size, list } = data.data;
    // Code 417 is only an empty page when the documented empty payload agrees.
    if (
      (parsed.data.code === 417 && (total !== 0 || !!list?.length)) ||
      (total > 0 && !list?.length) ||
      (total === 0 && !!list?.length)
    )
      throw this.responseError();
    const rows: CollectionCandidate[] = [];
    for (const item of list ?? []) {
      const share = collectionShare(item.link, item.disk_pass ?? "");
      if (!share) continue;
      rows.push({
        ...share,
        name: (plainHtml(item.disk_name ?? "") || keyword).slice(0, 200),
        sourceName: "影盘社",
        sourceUrl: share.link,
        verified: false,
      });
    }
    return { rows, hasMore: !!list?.length && page * per_size < total };
  }

  private responseError() {
    return new AppError(
      "MELOST_RESPONSE",
      "影盘社结果或分页格式已变化，未记作搜索无结果。",
    );
  }
}
