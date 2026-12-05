import { Select } from "../ui/Select";
import { QueryError } from "../ui/QueryError";
import { useIpcQuery } from "../api/useIpcQuery";
import { Pagination } from "../ui/Pagination";

import { useState } from "react";
import {
  Download,
  RefreshCw,
  ChartNoAxesCombined,
  History,
} from "lucide-react";
import {
  useAppActions,
  useAppData,
  useAppNavigation,
  useAppSelection,
} from "../state";
import {
  Button,
  Empty,
  Header,
  Loading,
  LoadingState,
  Notice,
  Panel,
  SearchField,
  Status,
} from "../ui/primitives";
import { providerName } from "../resources/labels";
import { formatTime } from "../lib/format";
import { providerIds, providerStatisticsNotes } from "../../shared/providers";
import type { Provider } from "../../shared/types";
import {
  countMetricNames,
  metricLabels,
  formatShareMetric,
  shareMetricDelta,
  shareStateLabels,
  type ShareMetric,
  type MetricName,
  type ShareStatsFilter,
  type ShareStatsRefreshResult,
} from "../../shared/share-statistics";
import "../share-statistics.css";
import { HistoryDialog } from "../share-statistics/HistoryDialog";

import { metricValue, summaryValue } from "../share-statistics/format";

function MetricCell({
  name,
  metric,
  previous,
  previousAt,
}: {
  name: MetricName;
  metric?: ShareMetric;
  previous?: ShareMetric;
  previousAt: string | null;
}) {
  const delta = shareMetricDelta(metric, previous);
  const decreased =
    metric?.precision === "exact" &&
    previous?.precision === "exact" &&
    metric.value != null &&
    previous.value != null &&
    metric.value < previous.value;
  const note =
    delta != null
      ? `较上次 +${metricValue(delta, name)}`
      : decreased
        ? "计数回落，增量待核"
        : metric?.precision === "at_least"
          ? "仅为已知下限"
          : previousAt && metric?.value != null
            ? "增量不可计算"
            : null;
  return (
    <>
      <strong
        data-unknown={metric?.value == null || undefined}
        title={metric?.reason}
      >
        {name === "trafficBytes" && metric?.value != null
          ? metricValue(metric.value, name)
          : formatShareMetric(metric)}
      </strong>
      {note ? (
        <small
          className={delta != null && delta > 0 ? "share-stats-gain" : ""}
          title={
            previousAt ? `与${formatTime(previousAt)}的同步值比较` : undefined
          }
        >
          {note}
        </small>
      ) : null}
    </>
  );
}

export default function ShareStatistics() {
  const { data } = useAppData(),
    { select } = useAppSelection(),
    { navigate } = useAppNavigation(),
    { command, notify } = useAppActions();
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState<Provider | "">("");
  const [accountId, setAccountId] = useState("");
  const [scope, setScope] = useState<ShareStatsFilter["scope"]>("all");
  const [state, setState] = useState<ShareStatsFilter["state"]>("all");
  const [sort, setSort] = useState<ShareStatsFilter["sort"]>("views");
  const [page, setPage] = useState(1);
  const [showHistory, setShowHistory] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [skipped, setSkipped] = useState<ShareStatsRefreshResult[]>([]);
  const filter: ShareStatsFilter = {
    query,
    provider: provider || undefined,
    accountId: accountId || undefined,
    scope,
    state,
    sort,
    page,
    pageSize: 50,
  };
  const {
    data: result,
    loading,
    error,
    reload,
  } = useIpcQuery("shareStats.list", filter, {
    delay: 150,
    keepPrevious: true,
  });
  const hasFilters = !!(query.trim() || scope !== "all" || state !== "all");
  const accounts = data!.accounts.filter(
    (a) => !provider || a.provider === provider,
  );
  const scopedAccounts = accounts.filter(
    (a) => !accountId || a.id === accountId,
  );
  const syncByAccount = new Map(result?.syncs.map((s) => [s.accountId, s]));
  const selectedAccounts = scopedAccounts.filter(
    (a) => a.enabled && a.uid && syncByAccount.get(a.id)?.status !== "disabled",
  );
  const disabledCount = scopedAccounts.filter(
    (a) => syncByAccount.get(a.id)?.status === "disabled",
  ).length;
  const statisticsDisabled =
    disabledCount > 0 && disabledCount === scopedAccounts.length;
  const historySupported = result?.newShares !== undefined;
  const showTraffic = !!result?.summary.trafficBytes;
  const metricNames: readonly MetricName[] = showTraffic
    ? [...countMetricNames, "trafficBytes"]
    : countMetricNames;
  const sortableMetrics: readonly MetricName[] =
    !showTraffic && sort === "trafficBytes"
      ? [...countMetricNames, "trafficBytes"]
      : metricNames;
  const hasSnapshot = scopedAccounts.some(
    (a) =>
      syncByAccount.get(a.id)?.status !== "disabled" &&
      syncByAccount.get(a.id)?.succeededAt,
  );
  const showFilters =
    data!.accounts.length > 0 || !!result?.total || hasFilters;
  const showSummary = !!result && (hasSnapshot || result.total > 0);
  const failedCount = scopedAccounts.filter(
    (a) => syncByAccount.get(a.id)?.status === "failed",
  ).length;
  const runningCount = scopedAccounts.filter(
    (a) => syncByAccount.get(a.id)?.status === "running",
  ).length;
  const shownSkips = skipped.filter((r) =>
    scopedAccounts.some((a) => a.id === r.accountId),
  );
  const running = syncing || runningCount > 0;
  async function sync(ids: string[]) {
    if (!ids.length) return;
    setSyncing(true);
    setSkipped([]);
    try {
      const results = await command("shareStats.refresh", {
        accountIds: ids,
        filter,
      });
      if (results) {
        setSkipped(results.filter((r) => r.status === "skipped"));
        const successes = results.filter((r) => r.status === "success");
        notify(
          `同步完成：${successes.length}个账号成功，${results.filter((r) => r.status === "failed").length}个失败，${results.filter((r) => r.status === "skipped").length}个跳过。`,
          results.some((r) => r.status === "failed")
            ? successes.length
              ? "warning"
              : "error"
            : successes.length
              ? "success"
              : "info",
        );
      }
    } finally {
      setSyncing(false);
      reload();
    }
  }
  return (
    <div className="share-stats-page">
      <Header
        title="分享统计"
        action={
          <div className="row compact">
            <Button
              disabled={!historySupported}
              onClick={() => setShowHistory(true)}
            >
              <History size={15} aria-hidden="true" /> 历史快照
            </Button>
            <Button
              disabled={!result?.total || loading}
              onClick={async () => {
                const path = await command("shareStats.export", filter);
                if (path) notify("已导出当前筛选的全部分享统计。", "success");
              }}
            >
              <Download size={15} aria-hidden="true" /> 导出 CSV
            </Button>
            <Button
              primary
              disabled={running || !selectedAccounts.length}
              onClick={() => void sync(selectedAccounts.map((a) => a.id))}
            >
              <RefreshCw size={15} aria-hidden="true" />{" "}
              {running
                ? "正在同步…"
                : accountId
                  ? "同步此账号"
                  : "同步筛选账号"}
            </Button>
          </div>
        }
      />
      {showHistory ? (
        <HistoryDialog
          accounts={data!.accounts}
          onClose={() => setShowHistory(false)}
        />
      ) : null}
      {shownSkips.length ? (
        <Notice warning>
          {shownSkips.map((r) => (
            <div key={r.accountId}>
              <strong>
                {scopedAccounts.find((a) => a.id === r.accountId)?.alias}
              </strong>
              ：{r.message}
            </div>
          ))}
        </Notice>
      ) : null}
      {scopedAccounts.length ? (
        <details className="panel share-stats-sync">
          <summary>
            账号同步情况
            <small className={failedCount ? "share-stats-error" : undefined}>
              {runningCount ? `${runningCount} 个同步中 · ` : ""}
              {failedCount ? `${failedCount} 个同步失败 · ` : ""}
              {disabledCount ? `${disabledCount} 个统计已禁用 · ` : ""}
              {scopedAccounts.length} 个账号
            </small>
          </summary>
          <p className="muted">手动刷新 · 每账号间隔至少 60 秒</p>
          {scopedAccounts.map((a) => {
            const s = syncByAccount.get(a.id);
            const status = !a.enabled
              ? "账号已停用"
              : s?.status === "disabled"
                ? "统计已禁用"
                : !a.uid
                  ? "待核验登录"
                  : s?.status === "running"
                    ? "同步中"
                    : s?.status === "failed"
                      ? "同步失败"
                      : s?.status === "success"
                        ? "已同步"
                        : "待同步";
            return (
              <div className="share-stats-account" key={a.id}>
                <div>
                  <div className="row compact">
                    <strong>{a.alias}</strong>
                    <span className="muted">{providerName(a.provider)}</span>
                  </div>
                  {s?.succeededAt ? (
                    <small>
                      上次成功 {formatTime(s.succeededAt)} · {s.count} 个分享
                    </small>
                  ) : null}
                  {s?.error ? (
                    <small className="share-stats-error">
                      {s.error}
                      {s.succeededAt ? " · 已保留上次快照" : ""}
                    </small>
                  ) : null}
                </div>
                <Status
                  kind={
                    status === "同步失败"
                      ? "warning"
                      : status === "已同步"
                        ? "good"
                        : "normal"
                  }
                >
                  {status}
                </Status>
                <Button
                  size="compact"
                  aria-label={`同步 ${a.alias}`}
                  disabled={
                    syncing ||
                    s?.status === "running" ||
                    s?.status === "disabled" ||
                    !a.enabled ||
                    !a.uid
                  }
                  onClick={() => void sync([a.id])}
                >
                  同步
                </Button>
              </div>
            );
          })}
        </details>
      ) : null}
      <Panel className="share-stats-list">
        {showSummary ? (
          <dl
            className="share-stats-summary"
            aria-label="分享统计汇总"
            data-traffic={showTraffic || undefined}
          >
            <div>
              <dt>当前筛选分享</dt>
              <dd>
                <div className="share-stats-summary-value">
                  <strong>{result.total.toLocaleString("zh-CN")}</strong>
                  {historySupported ? (
                    <small
                      className={
                        (result.newShares ?? 0) > 0
                          ? "share-stats-gain"
                          : undefined
                      }
                    >
                      较上次{" "}
                      {result.newShares == null
                        ? "—"
                        : `+${result.newShares.toLocaleString("zh-CN")}`}
                    </small>
                  ) : null}
                </div>
              </dd>
            </div>
            {metricNames.map((name) => {
              const total = result.summary[name];
              if (!total) return null;
              return (
                <div key={name}>
                  <dt>{metricLabels[name]}</dt>
                  <dd>
                    <div className="share-stats-summary-value">
                      <strong>{summaryValue(total, name, result.total)}</strong>
                      {historySupported ? (
                        <small
                          className={
                            (total.added ?? 0) > 0
                              ? "share-stats-gain"
                              : undefined
                          }
                          title={`仅汇总 ${total.compared ?? 0} 个链接的可比增量`}
                        >
                          较上次{" "}
                          {total.added == null
                            ? "—"
                            : `+${metricValue(total.added, name)}`}
                        </small>
                      ) : null}
                    </div>
                    {total.known + total.unknown > 0 ? (
                      <small>
                        {total.known.toLocaleString("zh-CN")} 个有值 ·{" "}
                        {total.unknown.toLocaleString("zh-CN")} 个未返回
                      </small>
                    ) : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : null}
        <div className="panel-heading">
          <h2>本人分享明细</h2>
          {loading && result?.items.length ? (
            <Loading label="正在更新本地统计…" />
          ) : hasSnapshot ? (
            <span className="muted">离线可查看最近快照</span>
          ) : null}
        </div>
        {showFilters ? (
          <div className="toolbar share-stats-toolbar">
            <SearchField
              value={query}
              onChange={(v) => {
                setQuery(v);
                setPage(1);
              }}
              label="搜索分享统计"
              placeholder="搜索分享标题、链接或资料"
            />
            <Select
              aria-label="统计网盘"
              value={provider}
              onValueChange={(nextValue) => {
                setProvider(nextValue as Provider | "");
                setAccountId("");
                if (
                  nextValue &&
                  nextValue !== "guangya" &&
                  sort === "trafficBytes"
                )
                  setSort("views");
                setPage(1);
              }}
              items={[
                { value: "", label: "全部网盘" },
                ...providerIds.map((p) => {
                  const configured = data!.accounts.filter(
                    (a) => a.provider === p,
                  );
                  const disabled =
                    configured.length > 0 &&
                    configured.every(
                      (a) => syncByAccount.get(a.id)?.status === "disabled",
                    );
                  return {
                    value: p,
                    label: providerName(p) + (disabled ? "（统计已禁用）" : ""),
                  };
                }),
              ]}
            />
            <Select
              aria-label="统计账号"
              value={accountId}
              onValueChange={(nextValue) => {
                setAccountId(nextValue);
                setPage(1);
              }}
              items={[
                { value: "", label: "全部账号" },
                ...accounts.map((a) => ({ value: a.id, label: a.alias })),
              ]}
            />
            <Select
              aria-label="统计范围"
              value={scope}
              onValueChange={(nextValue) => {
                setScope(nextValue as typeof scope);
                setPage(1);
              }}
              items={[
                { value: "all", label: "全部本人分享" },
                { value: "managed", label: "项目资料与拆分链接" },
              ]}
            />
            <Select
              aria-label="分享状态"
              value={state}
              onValueChange={(nextValue) => {
                setState(nextValue as typeof state);
                setPage(1);
              }}
              items={[
                { value: "all", label: "当前列表全部状态" },
                { value: "firstSync", label: "首次同步" },
                ...Object.entries(shareStateLabels).map(([v, label]) => ({
                  value: v,
                  label: label,
                })),
                { value: "missing", label: "已不在列表（历史）" },
              ]}
            />
            <Select
              aria-label="统计排序"
              value={sort}
              onValueChange={(nextValue) => {
                setSort(nextValue as typeof sort);
                setPage(1);
              }}
              items={[
                ...sortableMetrics.map((n) => ({
                  value: n,
                  label: `${metricLabels[n]}降序`,
                })),
                { value: "createdAt", label: "最新分享优先" },
              ]}
            />
          </div>
        ) : null}
        {provider && providerStatisticsNotes[provider] ? (
          <p className="share-stats-provider-note">
            {providerStatisticsNotes[provider]}
          </p>
        ) : null}
        <QueryError error={error} loading={loading} onRetry={reload} />
        {loading && !result?.items.length ? (
          <LoadingState label="正在读取本地统计…" />
        ) : result?.items.length ? (
          <>
            <div className="table-scroll">
              <table
                className="data-table share-stats-table"
                aria-label="本人分享明细"
                data-traffic={showTraffic || undefined}
              >
                <colgroup>
                  <col />
                  <col className="share-stats-account-col" />
                  {metricNames.map((name) => (
                    <col
                      className="share-stats-count-col"
                      data-metric={name}
                      key={name}
                    />
                  ))}
                  <col className="share-stats-state-col" />
                  <col className="share-stats-actions-col" />
                </colgroup>
                <thead>
                  <tr>
                    <th>分享 / 关联资料</th>
                    <th>网盘 / 账号</th>
                    {metricNames.map((name) => (
                      <th key={name}>{metricLabels[name]}</th>
                    ))}
                    <th>状态 / 快照时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {result.items.map((r) => {
                    const link = r.url ?? `分享 ID：${r.shareId}`;
                    const association = r.resourceTitle
                      ? `${r.splitItemId ? "拆分" : "整份"} · ${r.resourceTitle}`
                      : null;
                    return (
                      <tr key={`${r.accountId}:${r.shareId}`}>
                        <td className="share-stats-title">
                          <strong>{r.title}</strong>
                          <small className="share-stats-link" title={link}>
                            {link}
                          </small>
                          {association ? (
                            <small
                              className="share-stats-association"
                              title={
                                r.targetPath
                                  ? `${association} · ${r.targetPath}`
                                  : association
                              }
                            >
                              {association}
                              {r.targetPath ? (
                                <span> · {r.targetPath}</span>
                              ) : null}
                            </small>
                          ) : null}
                        </td>
                        <td>
                          {providerName(r.provider)}
                          <small>{r.accountAlias}</small>
                        </td>
                        {metricNames.map((name) => (
                          <td className="share-stats-count" key={name}>
                            {name === "trafficBytes" &&
                            r.provider !== "guangya" ? (
                              <span className="muted" aria-label="不适用">
                                —
                              </span>
                            ) : (
                              <MetricCell
                                name={name}
                                metric={r.metrics[name]}
                                previous={r.previousMetrics?.[name]}
                                previousAt={r.previousAt}
                              />
                            )}
                          </td>
                        ))}
                        <td className="share-stats-state">
                          <Status
                            kind={
                              !r.present ||
                              r.state === "expired" ||
                              r.state === "unavailable"
                                ? "warning"
                                : r.state === "active"
                                  ? "good"
                                  : "normal"
                            }
                          >
                            {r.present
                              ? shareStateLabels[r.state]
                              : "已不在列表"}
                          </Status>
                          <small>{formatTime(r.syncedAt)}</small>
                          {!r.present ? (
                            <small>保留历史快照</small>
                          ) : !r.previousAt ? (
                            <small>首次同步</small>
                          ) : null}
                        </td>
                        <td>
                          <div className="share-stats-actions">
                            {r.resourceId ? (
                              <Button
                                quiet
                                size="compact"
                                onClick={() => {
                                  select(r.resourceId!, r.copyId ?? undefined);
                                  navigate("library");
                                }}
                              >
                                查看资料
                              </Button>
                            ) : null}
                            {r.url ? (
                              <Button
                                quiet
                                size="compact"
                                onClick={() =>
                                  historySupported
                                    ? void command("shareStats.open", {
                                        accountId: r.accountId,
                                        shareId: r.shareId,
                                      })
                                    : r.copyId && !r.splitItemId
                                      ? void command("copy.open", {
                                          id: r.copyId,
                                        })
                                      : void command("share.open", {
                                          accountId: r.accountId,
                                          sourceText: r.url!,
                                        })
                                }
                              >
                                查看分享
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              label="分享统计翻页"
              page={result.page}
              pageSize={result.pageSize}
              total={result.total}
              disabled={loading}
              onPageChange={setPage}
            >
              第 {result.page} /{" "}
              {Math.max(1, Math.ceil(result.total / result.pageSize))} 页 · 共{" "}
              {result.total} 个分享
            </Pagination>
          </>
        ) : error ? null : (
          <Empty
            compact
            icon={ChartNoAxesCombined}
            title={
              hasFilters
                ? "没有符合条件的分享"
                : statisticsDisabled
                  ? "所选网盘的统计已禁用"
                  : hasSnapshot
                    ? "所选范围没有分享记录"
                    : "还没有分享统计"
            }
            action={
              hasFilters ? (
                <Button
                  size="compact"
                  onClick={() => {
                    setQuery("");
                    setScope("all");
                    setState("all");
                    setPage(1);
                  }}
                >
                  清除明细筛选
                </Button>
              ) : !selectedAccounts.length && !statisticsDisabled ? (
                <Button size="compact" onClick={() => navigate("accounts")}>
                  前往账号管理
                </Button>
              ) : null
            }
          >
            {hasFilters
              ? "可以清除搜索、范围和状态筛选，保留所选网盘与账号。"
              : statisticsDisabled
                ? "官网当前未提供可用的浏览次数。"
                : hasSnapshot
                  ? "可切换到「已不在列表（历史）」查看保留的记录。"
                  : selectedAccounts.length
                    ? "点击右上角同步，读取已启用、已核验账号的本人分享。"
                    : "添加本人网盘账号并完成登录核验后即可同步。"}
          </Empty>
        )}
        <details className="share-stats-help">
          <summary>统计口径与可用范围</summary>
          <p>
            百度、夸克、UC 和迅雷按接口实际返回值显示累计浏览、保存 /
            转存、下载次数。PikPak
            接入浏览和转存次数。移动云盘显示浏览、转存和下载次数，光鸭读取官网返回的浏览、转存和免登录下载流量。
          </p>
          <p>
            「未返回」表示没有可用计数。「100+」等数值表示已知下限。浏览次数可能包含同一人多次访问，下载计数也可能只表示点击下载。同步仅查询本人分享列表，手动打开分享页可能计入浏览次数。
          </p>
          <p>
            首次同步建立基线，「较上次」汇总相邻同步的可比增量。每轮成功同步保存一份顶部汇总，消失的链接可在「已不在列表（历史）」中查看。
          </p>
        </details>
      </Panel>
    </div>
  );
}
