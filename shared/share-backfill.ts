import { z } from "zod";
import type { RuntimeLogEntry } from "./runtime-logs";

export const shareBackfillIntervalSeconds = { min: 2, max: 5 } as const;
export const shareBackfillMaxIntervalSeconds = 2_147_483;
const intervalSeconds = z
  .number({ error: "请填写最短和最长等待时间。" })
  .int("等待时间须为整数秒。")
  .min(0, "等待时间不能小于 0 秒。")
  .max(shareBackfillMaxIntervalSeconds, "等待时间过长。");
export const shareBackfillIntervalInput = z
  .object({ min: intervalSeconds, max: intervalSeconds })
  .refine(({ min, max }) => min <= max, "最短等待不能超过最长等待。");
export type ShareBackfillInterval = z.infer<typeof shareBackfillIntervalInput>;

export interface ShareBackfillScope {
  accountId: string;
  category?: string;
}

export interface ShareBackfillPreview {
  existing: number;
  pending: number;
  unavailable: number;
  skipped: number;
}

export interface ShareBackfillRun {
  id: string;
  status: "running" | "pausing" | "paused" | "blocked" | "completed";
  category?: string;
  total: number;
  pending: number;
  reused: number;
  created: number;
  failed: number;
  skipped: number;
  message: string;
  nextCreateAt: number | null;
  current: {
    id: string;
    title: string;
    state: "checking" | "sending" | "uncertain";
    canConfirmAbsent: boolean;
  } | null;
  logs: RuntimeLogEntry[];
}

export interface ShareBackfillContract {
  "shareBackfill.interval": {
    args: { accountId: string };
    value: ShareBackfillInterval;
  };
  "shareBackfill.saveInterval": {
    args: { accountId: string; interval: ShareBackfillInterval };
    value: ShareBackfillInterval;
  };
  "shareBackfill.preview": {
    args: ShareBackfillScope;
    value: ShareBackfillPreview;
  };
  "shareBackfill.run": {
    args: { accountId: string };
    value: ShareBackfillRun | null;
  };
  "shareBackfill.start": {
    args: ShareBackfillScope & { confirmed: true };
    value: ShareBackfillRun;
  };
  "shareBackfill.pause": { args: { runId: string }; value: ShareBackfillRun };
  "shareBackfill.resume": { args: { runId: string }; value: ShareBackfillRun };
  "shareBackfill.recheck": { args: { runId: string }; value: ShareBackfillRun };
  "shareBackfill.skip": {
    args: { runId: string; itemId: string };
    value: ShareBackfillRun;
  };
  "shareBackfill.confirmAbsent": {
    args: { runId: string; confirmed: true };
    value: ShareBackfillRun;
  };
}
