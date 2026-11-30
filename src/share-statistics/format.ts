import type { MetricName, MetricTotal } from "../../shared/share-statistics";

export function metricValue(value: number, name: MetricName) {
  if (name !== "trafficBytes") return value.toLocaleString("zh-CN");
  const unit =
    value >= 1024 ** 3
      ? "GiB"
      : value >= 1024 ** 2
        ? "MiB"
        : value >= 1024
          ? "KiB"
          : "B";
  const scale =
    unit === "GiB"
      ? 1024 ** 3
      : unit === "MiB"
        ? 1024 ** 2
        : unit === "KiB"
          ? 1024
          : 1;
  return `${(value / scale).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} ${unit}`;
}

export function summaryValue(
  total: MetricTotal,
  name: MetricName,
  shareCount: number,
) {
  if (total.value == null)
    return total.known ? "超出汇总范围" : shareCount ? "未返回" : "—";
  return `${total.unknown ? "已知 " : ""}${metricValue(total.value, name)}${total.atLeast ? "+" : ""}`;
}
