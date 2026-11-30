import type { Provider } from "../shared/types";
import {
  countMetricNames,
  shareMetricDelta,
  type MetricName,
  type MetricTotal,
  type ShareMetrics,
  type ShareStatsHeader,
} from "../shared/share-statistics";

export function summaryMetricNames(
  provider: Provider | undefined,
  rows: { provider: Provider }[],
): readonly MetricName[] {
  return provider === "guangya" || rows.some((r) => r.provider === "guangya")
    ? [...countMetricNames, "trafficBytes"]
    : countMetricNames;
}

export function summarizeShareStats(
  rows: {
    provider: Provider;
    metrics: ShareMetrics;
    previous?: ShareMetrics;
    isNew: boolean | null;
  }[],
  provider?: Provider,
): ShareStatsHeader {
  const summary = Object.fromEntries(
    summaryMetricNames(provider, rows).map((name) => {
      let known = 0;
      let unknown = 0;
      let sum = 0;
      let atLeast = false;
      let added = 0;
      let compared = 0;
      for (const row of rows) {
        if (name === "trafficBytes" && row.provider !== "guangya") continue;
        const metric = row.metrics[name];
        if (metric?.value == null) unknown++;
        else {
          sum += metric.value;
          known++;
          atLeast ||= metric.precision === "at_least";
        }
        const delta = shareMetricDelta(metric, row.previous?.[name]);
        if (delta != null) {
          added += delta;
          compared++;
        }
      }
      const total: MetricTotal = {
        value: known && Number.isSafeInteger(sum) ? sum : null,
        known,
        unknown,
        atLeast,
        added: compared && Number.isSafeInteger(added) ? added : null,
        compared,
      };
      return [name, total];
    }),
  ) as ShareStatsHeader["summary"];
  return {
    total: rows.length,
    summary,
    newShares: rows.some((row) => row.isNew != null)
      ? rows.filter((row) => row.isNew).length
      : null,
  };
}
