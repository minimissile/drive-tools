import { z } from "zod";
import {
  shareStatsFilterSchema,
  shareStatsSnapshotScopeSchema,
} from "../share-statistics";
import { shareUrlWithCode } from "../links";

import type { HandlerServices, HandlerMap } from "./types";

export function createShareStatisticsHandlers(
  services: Pick<
    HandlerServices,
    "ports" | "shareStatistics" | "account" | "assertNoActiveJobs"
  >,
) {
  return {
    "shareStats.list": async (object) => {
      return services.shareStatistics.list(
        shareStatsFilterSchema.parse(object),
      );
    },
    "shareStats.snapshots": (object) =>
      services.shareStatistics.snapshots(
        shareStatsSnapshotScopeSchema.parse(object),
      ),
    "shareStats.open": async (object) => {
      const { accountId, shareId } = z
        .object({
          accountId: z.string().min(1).max(100),
          shareId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
        })
        .parse(object);
      services.assertNoActiveJobs(accountId);
      const source = await services.shareStatistics.openSource(
        accountId,
        shareId,
      );
      if (source.provider === "baidu" && services.ports.baiduShareReader)
        await services.ports.baiduShareReader.open(source);
      else
        await services.ports.openAccountPage(
          services.account(accountId),
          shareUrlWithCode(source.url, source.code),
        );
      return true;
    },
    "shareStats.refresh": async (object) => {
      const { accountIds, filter } = z
        .object({
          accountIds: z
            .array(z.string().min(1).max(100))
            .min(1)
            .max(100)
            .optional(),
          filter: shareStatsFilterSchema.optional(),
        })
        .parse(object);
      return services.shareStatistics.refresh(accountIds, filter);
    },
    "shareStats.export": async (object) => {
      return services.ports.saveFile(
        "盘序-网盘分享统计.csv",
        Buffer.from(
          services.shareStatistics.export(shareStatsFilterSchema.parse(object)),
          "utf8",
        ),
      );
    },
  } satisfies HandlerMap;
}
