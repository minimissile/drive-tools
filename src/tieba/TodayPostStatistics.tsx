import { useId } from "react";
import { providerDriveName, providerIds } from "../../shared/providers";
import type { WebsiteAccount } from "../../shared/website-accounts";
import { useIpcQuery } from "../api/useIpcQuery";
import { LoadingState } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { tiebaAccountLabel } from "./account-label";
import "./today-post-statistics.css";

export function useTodayPostStatistics(enabled: boolean) {
  return useIpcQuery("tieba.postStats.today", undefined, {
    enabled,
    keepPrevious: true,
    refreshInterval: 60_000,
  });
}

export type TodayPostStatisticsQuery = ReturnType<
  typeof useTodayPostStatistics
>;

export function TodayPostStatistics({
  accounts,
  activeAccountId,
  query,
}: {
  accounts: readonly Pick<WebsiteAccount, "id" | "alias" | "nickname">[];
  activeAccountId?: string;
  query: TodayPostStatisticsQuery;
}) {
  const titleId = useId();
  const scopeId = useId();
  if (!accounts.length) return null;
  const byAccount = new Map(
    query.data?.accounts.map((row) => [row.accountId, row]),
  );
  const waitingForUpdate =
    /未知.*(?:命令|操作|方法)|未注册|不支持此操作|Unknown IPC method|尚未加载/i.test(
      query.error,
    );

  return (
    <section
      className="tieba-today-post-stats"
      aria-labelledby={titleId}
      aria-describedby={scopeId}
    >
      <div className="tieba-today-post-stats-heading">
        <h3 id={titleId}>今日已发帖</h3>
        <small id={scopeId}>
          {query.data?.day ? `${query.data.day} · ` : ""}
          北京时间 · 盘序已核实的主题帖 · 同帖涉及多个网盘时分别计数
        </small>
      </div>
      <QueryError
        title="暂时无法读取今日发帖统计"
        error={waitingForUpdate ? "请应用顶部的后端更新后重试。" : query.error}
        loading={query.loading}
        onRetry={query.reload}
      />
      {!query.data && !query.error ? (
        <LoadingState compact label="正在读取今日发帖统计…" />
      ) : null}
      {query.data ? (
        <table aria-labelledby={titleId}>
          <thead>
            <tr>
              <th scope="col">贴吧账号</th>
              <th scope="col">合计</th>
              <th scope="col">网盘类型</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => {
              const row = byAccount.get(account.id);
              const counts = row
                ? providerIds.flatMap((type) => {
                    const count = row.providers[type];
                    return count
                      ? [{ label: providerDriveName(type), count }]
                      : [];
                  })
                : [];
              if (row?.unclassified)
                counts.push({ label: "未归类", count: row.unclassified });
              return (
                <tr
                  key={account.id}
                  data-active={account.id === activeAccountId || undefined}
                >
                  <th scope="row">{tiebaAccountLabel(account)}</th>
                  <td>{row ? `${row.total} 帖` : "—"}</td>
                  <td>
                    {counts.length ? (
                      <ul className="tieba-today-post-stats-breakdown">
                        {counts.map(({ label, count }) => (
                          <li key={label}>
                            {label} <strong>{count}</strong> 帖
                          </li>
                        ))}
                      </ul>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
