import { useState } from "react";
import {
  countMetricNames,
  metricLabels,
  type MetricName,
} from "../../shared/share-statistics";
import type { Account } from "../../shared/types";
import { useIpcQuery } from "../api/useIpcQuery";
import { formatTime } from "../lib/format";
import { providerName } from "../resources/labels";
import { Dialog } from "../ui/Dialog";
import { Pagination } from "../ui/Pagination";
import { QueryError } from "../ui/QueryError";
import { Empty, LoadingState } from "../ui/primitives";
import { metricValue, summaryValue } from "./format";

function SnapshotValue({
  value,
  added,
}: {
  value: string;
  added: string | null;
}) {
  return (
    <>
      <strong>{value}</strong>
      <small>较上次 {added == null ? "—" : `+${added}`}</small>
    </>
  );
}

export function HistoryDialog({
  accounts,
  onClose,
}: {
  accounts: Pick<Account, "id" | "alias" | "provider">[];
  onClose(): void;
}) {
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useIpcQuery(
    "shareStats.snapshots",
    { page, pageSize: 15 },
    { keepPrevious: true },
  );
  const items = data?.items ?? [];
  const metrics: readonly MetricName[] = [...countMetricNames, "trafficBytes"];
  return (
    <Dialog
      title="历史统计快照"
      className="share-stats-history"
      onClose={onClose}
      focus="container"
    >
      <QueryError error={error} loading={loading} onRetry={reload} />
      {loading && !data ? (
        <LoadingState label="正在读取历史快照…" />
      ) : items.length ? (
        <>
          {items.some((snapshot) => !snapshot.summary) ? (
            <p className="muted">应用更新后可查看旧快照的汇总数值。</p>
          ) : null}
          <div className="table-scroll">
            <table aria-label="历史统计快照">
              <thead>
                <tr>
                  <th scope="col">快照时间</th>
                  <th scope="col">统计范围</th>
                  <th scope="col">分享数</th>
                  {metrics.map((name) => (
                    <th key={name} scope="col">
                      {metricLabels[name]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((snapshot) => {
                  const account = accounts.find(
                    (a) => a.id === snapshot.accountId,
                  );
                  const provider = snapshot.provider ?? account?.provider;
                  const scope = provider ? providerName(provider) : "全部网盘";
                  const detail = [
                    account ? scope : null,
                    snapshot.filtered ? "含明细筛选" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <tr key={snapshot.id}>
                      <td className="share-stats-history-time">
                        <time dateTime={snapshot.capturedAt}>
                          {formatTime(snapshot.capturedAt)}
                        </time>
                        {snapshot.baseline ? <small>已有统计基线</small> : null}
                      </td>
                      <td className="share-stats-history-scope">
                        <span>{account?.alias ?? scope}</span>
                        {detail ? <small>{detail}</small> : null}
                      </td>
                      <td>
                        {snapshot.summary ? (
                          <SnapshotValue
                            value={snapshot.total.toLocaleString("zh-CN")}
                            added={
                              snapshot.newShares?.toLocaleString("zh-CN") ??
                              null
                            }
                          />
                        ) : (
                          "—"
                        )}
                      </td>
                      {metrics.map((name) => {
                        const metric = snapshot.summary?.[name];
                        return (
                          <td key={name}>
                            {metric ? (
                              <SnapshotValue
                                value={summaryValue(
                                  metric,
                                  name,
                                  snapshot.total,
                                )}
                                added={
                                  metric.added == null
                                    ? null
                                    : metricValue(metric.added, name)
                                }
                              />
                            ) : (
                              "—"
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data ? (
            <Pagination
              label="历史快照翻页"
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              disabled={loading}
              onPageChange={setPage}
            />
          ) : null}
        </>
      ) : error ? null : (
        <Empty compact title="还没有统计快照">
          成功同步分享统计后，快照会出现在这里。
        </Empty>
      )}
    </Dialog>
  );
}
