import { useRef, useState } from "react";
import { z } from "zod";
import {
  autocareConfigSchema,
  type AutocareConfig,
  type AutocareSnapshot,
} from "../../shared/zhihu-autocare";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { useAppActions, useAppData, useAppNavigation } from "../state";
import {
  Button,
  Header,
  LoadingState,
  Notice,
  Panel,
  Status,
} from "../ui/primitives";
import { Switch } from "../ui/Switch";
import { QueryError } from "../ui/QueryError";
import { formatTime } from "../lib/format";
import { ZhihuCreatorProgress } from "./CreatorProgress";
import { AutocareParticipation } from "./AutocareParticipation";
import { AutocareLogs } from "./AutocareLogs";
import { AutocareSettings } from "./AutocareSettings";
import { AutocareAgenda } from "./AutocareAgenda";
import { getAutocareRunView } from "./autocare-agenda";
import type { ZhihuAdvancedTab } from "./Workflow";
import "./autocare.css";
export default function AutocarePanel({
  openAdvanced,
}: {
  openAdvanced(tab?: ZhihuAdvancedTab): void;
}) {
  const q = useIpcQuery("zhihu.autocare.snapshot", undefined, {
    keepPrevious: true,
    refreshInterval: 3000,
  });
  const { data } = useAppData();
  return (
    <div className="autocare">
      <Header
        title="知乎自动养号"
        description="每轮选择参与账号和操作，启动后查看排期与执行日志。"
        action={
          <Button size="compact" onClick={() => openAdvanced()}>
            历史与高级功能
          </Button>
        }
      />
      <QueryError error={q.error} loading={q.loading} onRetry={q.reload} />
      {!q.data && !q.error ? (
        <LoadingState label="正在读取养号设置与账号…" />
      ) : null}
      {q.data ? (
        <AutocareControl
          key={q.data.revision}
          snapshot={q.data}
          workspace={data!.dataPath}
          reload={q.reload}
          receiveSnapshot={q.setData}
          openAdvanced={openAdvanced}
        />
      ) : null}
    </div>
  );
}
function AutocareControl({
  snapshot: s,
  workspace,
  reload,
  receiveSnapshot,
  openAdvanced,
}: {
  snapshot: AutocareSnapshot;
  workspace: string;
  reload(): void;
  receiveSnapshot(snapshot: AutocareSnapshot): void;
  openAdvanced(tab?: ZhihuAdvancedTab): void;
}) {
  const { notify } = useAppActions(),
    { navigate, openSettings } = useAppNavigation();
  const draft = useLocalDraft(
    `zhihu-autocare-config:${workspace}`,
    { config: s.config, revision: s.revision },
    (v) =>
      z
        .object({ config: autocareConfigSchema, revision: z.number().int() })
        .parse(v),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false);
  const availableIds = new Set(
    s.accounts
      .filter((a) => a.uid && a.engine === "bitbrowser")
      .map((a) => a.id),
  );
  const cfg = {
    ...draft.value.config,
    accountIds: draft.value.config.accountIds.filter((id) =>
      availableIds.has(id),
    ),
  };
  const stale = draft.value.revision !== s.revision;
  const run = getAutocareRunView(s);
  const active = s.enabled && !run.ended;
  const update = (patch: Partial<AutocareConfig>) =>
    draft.update({ config: { ...cfg, ...patch } });
  const action = async (
    fn: () => Promise<AutocareSnapshot>,
    message: string,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      draft.reset({ config: result.config, revision: result.revision });
      receiveSnapshot(result);
      notify(message, "success");
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作未完成，请重试");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const start = () =>
    void action(
      () => ipc("zhihu.autocare.start", { config: cfg, revision: s.revision }),
      "本轮养号已启动",
    );
  const stop = () =>
    void action(
      () =>
        ipc("zhihu.autocare.toggle", {
          enabled: false,
          revision: s.revision,
          confirmed: true,
        }),
      "已停止新任务，已提交的任务继续核对结果",
    );
  const blockedAccountIds = new Set(
    s.blockers
      ? s.blockers
          .filter((entry) => entry.blocking)
          .map((entry) => entry.accountId)
      : s.blockedAccountIds,
  );
  const latest = s.jobs.filter(
    (j) =>
      s.config.accountIds.includes(j.accountId) &&
      (j.kind === "answer" ? s.config.answerRecommended : s.config.publish) &&
      ["queued", "ready", "collecting", "generating"].includes(j.status),
  );
  const next =
    s.enabled && run.supported && !run.ended && !!run.startedAt
      ? [
          ...latest
            .filter((j) => j.scheduledAt && !blockedAccountIds.has(j.accountId))
            .map((j) => j.scheduledAt!),
          ...Object.entries(s.cycles)
            .filter(
              ([id]) =>
                s.config.accountIds.includes(id) && !blockedAccountIds.has(id),
            )
            .map(([, c]) => c.at),
        ]
          .filter(
            (at) =>
              !run.deadlineAt || Date.parse(at) < Date.parse(run.deadlineAt),
          )
          .sort()[0]
      : undefined;
  const blockedCount = s.config.accountIds.filter((id) =>
    blockedAccountIds.has(id),
  ).length;
  const needsAttention =
    (!s.blockers && s.needsAttention) ||
    (s.config.accountIds.length > 0 &&
      blockedCount === s.config.accountIds.length);
  const statusMessage = !run.supported
    ? "两小时方案待应用后端更新"
    : s.busy
      ? s.message
      : active
        ? needsAttention
          ? "账号任务暂停，处理下方原因后重新检查安排"
          : next
            ? `下一项安排 ${formatTime(next)}`
            : "暂无可执行安排，请检查下方原因"
        : run.ended
          ? "可以选择下一轮参与账号"
          : s.message;
  const published = s.jobs.filter((j) => j.status === "published" && j.url);
  const names = new Map(s.accounts.map((a) => [a.id, a.nickname || a.alias]));
  return (
    <>
      {active || s.busy || run.ended ? (
        <Panel className="autocare-master">
          <div>
            <Status
              kind={
                !run.supported
                  ? "warning"
                  : active
                    ? blockedCount || needsAttention
                      ? "warning"
                      : "good"
                    : "normal"
              }
            >
              {!run.supported
                ? "待应用更新"
                : run.ended && !s.busy
                  ? "本轮已结束"
                  : active
                    ? needsAttention
                      ? "需要处理"
                      : s.busy
                        ? "正在处理"
                        : blockedCount
                          ? "部分需处理"
                          : "等待执行"
                    : s.busy
                      ? "正在收尾"
                      : "已关闭"}
            </Status>
            <strong>{statusMessage}</strong>
            {run.startedAt && run.deadlineAt ? (
              <small>
                开始 {formatTime(run.startedAt)} · 截止{" "}
                {formatTime(run.deadlineAt)}
              </small>
            ) : null}
            {active ? (
              <small>
                本轮参与{" "}
                {s.config.accountIds
                  .map((id) => names.get(id) || id)
                  .join("、")}
              </small>
            ) : null}
            {s.lastHeartbeatAt ? (
              <small>最近检查 {formatTime(s.lastHeartbeatAt)}</small>
            ) : null}
          </div>
          {active ? (
            <div className="autocare-master-controls">
              {run.supported ? (
                <Button
                  size="compact"
                  disabled={busy || s.busy || !s.todayPlan}
                  title={
                    !s.todayPlan
                      ? "应用后端更新后可用"
                      : "检查本地状态并补齐未执行安排"
                  }
                  onClick={() =>
                    void action(
                      () =>
                        ipc("zhihu.autocare.recheck", { revision: s.revision }),
                      "已重新检查本地状态与未执行安排",
                    )
                  }
                >
                  重新检查安排
                </Button>
              ) : null}
              <label className="autocare-power">
                <span>自动养号</span>
                <Switch
                  aria-label="自动养号总开关"
                  checked
                  disabled={busy}
                  onCheckedChange={stop}
                />
              </label>
            </div>
          ) : null}
        </Panel>
      ) : null}
      {error ? <Notice danger>{error}</Notice> : null}
      {draft.error ? <Notice warning>{draft.error}</Notice> : null}
      {!s.supportsRunSetup ? (
        <Notice warning>点击顶部“应用更新并重启”加载每轮选账号功能。</Notice>
      ) : null}
      {!active && stale ? (
        <Notice warning>
          设置已在其他窗口更新。
          <Button
            size="compact"
            onClick={() =>
              draft.reset({ config: s.config, revision: s.revision })
            }
          >
            载入最新设置
          </Button>
        </Notice>
      ) : null}
      {!active ? (
        <AutocareSettings
          snapshot={s}
          config={cfg}
          update={update}
          disabled={busy || s.busy || stale}
          starting={busy}
          onStart={start}
          onManageAccounts={() => navigate("website-accounts")}
          openSettings={openSettings}
        />
      ) : null}
      <AutocareAgenda
        snapshot={s}
        onOpenTasks={() => openAdvanced("tasks")}
        onOpenParticipation={() => openAdvanced("participation")}
        onManageAccount={() => navigate("website-accounts")}
      />
      <AutocareLogs names={names} />
      <details className="panel autocare-history">
        <summary>
          账号创作分与发布历史{" "}
          <span className="muted">累计发布 {published.length} 篇</span>
        </summary>
        <div className="autocare-history-content">
          <div className="autocare-overview">
            <span>
              本模式累计发布 <strong>{published.length}</strong> 篇
            </span>
            <span>
              官方曝光 / 浏览 <strong>暂不可获取</strong>
            </span>
            <span>
              随机点赞：{s.config.randomLikes ? "已启用" : "未启用"} ·
              随机评论：
              {s.config.randomComments ? "已启用" : "未启用"}
            </span>
            <Button quiet size="compact" onClick={() => openAdvanced("tasks")}>
              文章与任务详情
            </Button>
          </div>
          <div className="autocare-status-list">
            {s.accounts
              .filter((a) => s.config.accountIds.includes(a.id))
              .map((a) => (
                <div className="autocare-account-status" key={a.id}>
                  <div>
                    <strong>{a.nickname || a.alias}</strong>
                    <small>
                      {s.accountMessages[a.id] ||
                        "开启后先安排计划，到时再核对账号和素材"}
                    </small>
                    <small>
                      今日已尝试 {a.today} / 有效上限{" "}
                      {Math.min(a.plan.dailyLimit, s.config.dailyLimit)} · 本周{" "}
                      {a.week} /{" "}
                      {Math.min(a.plan.weeklyLimit, s.config.weeklyLimit)}
                    </small>
                  </div>
                  <ZhihuCreatorProgress
                    account={a}
                    targetLevel={s.config.targetLevel}
                  />
                </div>
              ))}
          </div>
          {published.length ? (
            <div className="autocare-receipts">
              {published
                .slice(-3)
                .reverse()
                .map((j) => (
                  <Button
                    key={j.id}
                    size="compact"
                    onClick={() => void ipc("system.external", { url: j.url! })}
                  >
                    {names.get(j.accountId)} · 查看已发布
                    {j.kind === "answer" ? "回答" : "文章"}
                  </Button>
                ))}
            </div>
          ) : null}
          {s.jobs.some(
            (j) => j.status === "attention" || j.status === "skipped",
          ) ? (
            <details className="autocare-more">
              <summary>跳过与需处理记录</summary>
              {s.jobs
                .filter((j) => ["attention", "skipped"].includes(j.status))
                .slice(-10)
                .reverse()
                .map((j) => (
                  <p key={j.id} className="autocare-wrap">
                    {names.get(j.accountId)} · {j.message} <small>{j.id}</small>
                  </p>
                ))}
            </details>
          ) : null}
        </div>
      </details>
      <details className="autocare-records">
        <summary>自动互动结果与历史记录</summary>
        <AutocareParticipation snapshot={s} reload={reload} />
      </details>
    </>
  );
}
