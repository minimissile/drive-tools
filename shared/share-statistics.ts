import type { Provider } from "./types";

export const countMetricNames = ["views", "saves", "downloads"] as const;
export type CountMetricName = (typeof countMetricNames)[number];
export type MetricName = CountMetricName | "trafficBytes";
export interface ShareMetric {
  value: number | null;
  precision: "exact" | "at_least" | "unknown";
  reason?: string;
}
export type ShareMetrics = Record<CountMetricName, ShareMetric> &
  Partial<Record<"trafficBytes", ShareMetric>>;
export type ShareState = "active" | "expired" | "unavailable" | "unknown";
export interface ProviderShareStatistic {
  shareId: string;
  title: string;
  url: string | null;
  state: ShareState;
  createdAt: string | null;
  expiresAt: string | null;
  metrics: ShareMetrics;
}
export interface ProviderShareStatsPage {
  items: (ProviderShareStatistic & { accessCode?: string })[];
  hasMore: boolean;
  nextCursor?: string;
  total: number | null;
}
export interface ShareStatistic extends ProviderShareStatistic {
  accountId: string;
  accountAlias: string;
  provider: Provider;
  ownerUid: string;
  present: boolean;
  syncedAt: string;
  previousAt: string | null;
  previousMetrics: ShareMetrics | null;
  resourceId: string | null;
  copyId: string | null;
  splitItemId: string | null;
  resourceTitle: string | null;
  targetPath: string | null;
}
export interface ShareStatsSync {
  accountId: string;
  status: "never" | "running" | "success" | "failed" | "disabled";
  attemptedAt: string | null;
  succeededAt: string | null;
  count: number;
  error: string | null;
}
export interface ShareStatsFilter {
  provider?: Provider;
  accountId?: string;
  query: string;
  scope: "all" | "managed";
  state: "all" | ShareState | "firstSync" | "missing";
  sort: MetricName | "createdAt";
  page: number;
  pageSize: number;
}
export interface MetricTotal {
  value: number | null;
  atLeast: boolean;
  known: number;
  unknown: number;
  added?: number | null;
  compared?: number;
}
export interface ShareStatsHeader {
  total: number;
  summary: Record<CountMetricName, MetricTotal> &
    Partial<Record<"trafficBytes", MetricTotal>>;
  newShares: number | null;
}
export interface ShareStatsSnapshot extends ShareStatsHeader {
  id: number;
  capturedAt: string;
  baseline: boolean;
  provider?: Provider;
  accountId?: string;
  filtered: boolean;
}
export interface ShareStatsSnapshotPage {
  items: ShareStatsSnapshot[];
  total: number;
  page: number;
  pageSize: number;
}
export interface ShareStatsResult extends ShareStatsHeader {
  items: ShareStatistic[];
  page: number;
  pageSize: number;
  syncs: ShareStatsSync[];
}

export const shareStatsDisabledMessage =
  "网盘当前未提供可用的浏览次数，分享统计已禁用。";
export interface ShareStatsRefreshResult {
  accountId: string;
  status: "success" | "failed" | "skipped";
  count: number;
  message: string;
}

export const metricLabels: Record<MetricName, string> = {
  views: "浏览次数",
  saves: "保存 / 转存次数",
  downloads: "下载次数",
  trafficBytes: "下载流量",
};
export const shareStateLabels: Record<ShareState, string> = {
  active: "有效",
  expired: "已过期",
  unavailable: "已失效 / 受限",
  unknown: "状态未返回",
};
export function formatShareMetric(metric?: ShareMetric) {
  return metric?.value == null
    ? "未返回"
    : `${metric.value.toLocaleString("zh-CN")}${metric.precision === "at_least" ? "+" : ""}`;
}
export function shareMetricDelta(
  current: ShareMetric | undefined,
  previous?: ShareMetric,
) {
  if (
    current?.precision !== "exact" ||
    previous?.precision !== "exact" ||
    current.value == null ||
    previous.value == null ||
    current.value < previous.value
  )
    return null;
  return current.value - previous.value;
}
