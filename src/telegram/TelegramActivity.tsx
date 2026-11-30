import type { TelegramActivity } from "../../shared/telegram-resources";
import { formatMoney } from "../lib/format";
import { Empty, LoadingState, Panel } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";

const logTime = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function TelegramFees({
  fees,
  reading,
  unavailable,
}: {
  fees?: TelegramActivity["fees"];
  reading: boolean;
  unavailable: boolean;
}) {
  return (
    <aside className="telegram-fees" aria-label="AI 分类费用">
      <h3>AI 分类费用</h3>
      {fees ? (
        <>
          <dl>
            <div>
              <dt>今日</dt>
              <dd>{formatMoney(fees.todayMicros, "USD")}</dd>
            </div>
            <div>
              <dt>累计</dt>
              <dd>{formatMoney(fees.totalMicros, "USD")}</dd>
            </div>
          </dl>
          <small>
            {fees.pending
              ? `${fees.pending} 笔费用待确认`
              : "全部电报频道 · 已确认"}
          </small>
        </>
      ) : (
        <small>
          {unavailable ? "费用暂不可读" : reading ? "正在读取…" : "—"}
        </small>
      )}
    </aside>
  );
}

export function TelegramActivityLog({
  activity,
  loading,
  error,
  reload,
}: {
  activity: TelegramActivity | null;
  loading: boolean;
  error: string;
  reload(): void;
}) {
  return (
    <Panel
      id="telegram-activity-log"
      className="telegram-log-panel"
      title="实时日志"
      aria-label="实时日志"
    >
      <QueryError error={error} loading={loading} onRetry={reload} />
      {!activity && !error && <LoadingState label="正在读取日志…" />}
      {activity && !activity.logs.length && (
        <Empty compact title="暂无日志">
          开始采集后，过程会显示在此处。
        </Empty>
      )}
      {activity && activity.logs.length > 0 && (
        <ol
          className="telegram-log-list"
          aria-label="最近运行记录"
          tabIndex={0}
        >
          {activity.logs.map((entry, index) => (
            <li
              key={`${entry.at}-${entry.message}-${index}`}
              data-level={entry.level}
            >
              <time dateTime={entry.at}>
                {logTime.format(new Date(entry.at))}
              </time>
              <span>{entry.message}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
