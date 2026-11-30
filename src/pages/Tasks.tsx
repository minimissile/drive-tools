import { Select } from "../ui/Select";
import { Tabs, TabList } from "../ui/Tabs";
import { TaskSection } from "../tasks/TaskSection";
import { taskGroup, type TaskFilter } from "../tasks/task-state";
import { useState, useEffect, useMemo } from "react";
import { useTaskFocus } from "../tasks/TaskFocus";
import { ChevronDown, FileText, LogIn, Pencil, RefreshCw, Square } from "lucide-react";
import {
  useAppActions,
  useAppActivity,
  useAppData,
  useAppNavigation,
} from "../state";
import { Button, Empty, Header, Notice, Panel, Status } from "../ui/primitives";
import { CreateShare } from "../resources/CreateShareDialog";
import { accountLabel, stageName } from "../resources/labels";
import { formatTime } from "../lib/format";
import type { Job } from "../../shared/types";
import { abandonedTransferCheckpoint, canDiscardTransfer, telegramSkippedCheckpoint } from "../../shared/transfer-recovery";
import { Dialog } from "../ui/Dialog";
import { Pagination } from "../ui/Pagination";

const pageSize = 20;
const taskTabs = [
  ["active", "进行中"],
  ["attention", "需要处理"],
  ["needs_batch", "待分批"],
  ["completed", "已完成"],
  ["all", "全部任务"],
] as const;
const taskOrder = { active: 0, attention: 1, needs_batch: 2, completed: 3, cancelled: 4 };
const groupOf = (job: Job) => taskGroup(job.stage, job.errorCode);

export default function Tasks() {
  const { data } = useAppData(),
    { navigate, edit } = useAppNavigation(),
    { command } = useAppActions(),
    { busy } = useAppActivity(),
    [logs, setLogs] = useState<string | null>(null),
    [abandoning, setAbandoning] = useState<Job | null>(null),
    [accountFilter, setAccountFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<TaskFilter>(() =>
    taskTabs.find(([group]) => data!.jobs.some((job) => groupOf(job) === group))?.[0] ?? "all",
  );
  const sortedJobs = useMemo(
    () => data!.jobs.filter((job) => job.checkpoint !== telegramSkippedCheckpoint)
      .sort((a, b) => taskOrder[groupOf(a)] - taskOrder[groupOf(b)]),
    [data!.jobs],
  );
  const { focus } = useTaskFocus();
  const accountJobs = useMemo(
    () => sortedJobs.filter((j) => accountFilter === "all" || j.accountId === accountFilter),
    [accountFilter, sortedJobs],
  );
  const filtered = useMemo(
    () => accountJobs.filter((job) => filter === "all" || groupOf(job) === filter),
    [accountJobs, filter],
    );
  useEffect(() => {
    if (focus?.kind !== "job") return;
    let index = filtered.findIndex((job) => job.id === focus.id);
    if (index < 0) {
      index = sortedJobs.findIndex((job) => job.id === focus.id);
      if (index < 0) return;
      setFilter("all");
      setAccountFilter("all");
    }
    setPage(Math.floor(index / pageSize) + 1);
    setLogs(focus.id);
  }, [focus, filtered, sortedJobs]);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const jobs = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return (
    <>
      <Header title="转存任务" />
      <div className="toolbar">
        <Select
          aria-label="任务账号筛选"
          value={accountFilter}
          onValueChange={(nextValue) => {
            setAccountFilter(nextValue);
            setPage(1);
          }}
          items={[
            { value: "all", label: "全部账号任务" },
            ...data!.accounts.map((a) => ({ value: a.id, label: a.alias })),
          ]}
        />
        <Button size="compact" quiet onClick={() => navigate("telegram-resources")}>
          查看电报采集队列
        </Button>
      </div>
      <Tabs<TaskFilter> value={filter} onChange={(next) => {
        setFilter(next);
        setPage(1);
      }}>
        <TabList
          label="任务状态"
          items={taskTabs.map(
            ([id, label]) =>
              [
                id,
                `${label} ${accountJobs.filter((job) => id === "all" || groupOf(job) === id).length}`,
              ] as const,
          )}
        />
      </Tabs>
      {jobs.length ? (
        jobs.map((job) => {
          if (job.kind !== "transfer")
            return <OperationTask key={job.id} job={job} />;
          const resource = data!.resources.find((r) => r.id === job.resourceId);
          const copy = resource?.copies.find((c) => c.id === job.copyId);
          const abandoned = job.checkpoint === abandonedTransferCheckpoint;
          const canAbandon = !!copy && !copy.source &&
            resource?.sourceKind === "share" && resource.copies.length === 1 &&
            data!.jobs.find((j) => j.copyId === job.copyId && j.kind === "transfer")?.id === job.id &&
            canDiscardTransfer(job, copy);
          const finished = job.stage === "completed";
          const batchRequired = groupOf(job) === "needs_batch";
          const collapsed = job.stage === "failed" || job.stage === "needs_review";
          const statusText = abandoned
            ? "已放弃转存"
            : batchRequired ? "待分批" : stageName(job.stage);
          const paused = [
            "failed",
            "needs_review",
            "waiting_login",
            "cancelled",
          ].includes(job.stage);
          const stageIndex = finished
            ? 5
            : ((
                {
                  queued: 0,
                  preflight: 0,
                  transferring: 1,
                  verifying: 2,
                  sharing: 3,
                  archiving: 4,
                } as Record<string, number>
              )[job.stage] ??
              (
                {
                  new: 0,
                  folder_ready: 1,
                  transfer_requested: 1,
                  remote_task: 1,
                  transferred: 2,
                  verified: 3,
                  share_requested: 3,
                  shared: 4,
                } as Record<string, number>
              )[job.checkpoint] ??
              0);
          return (
            <TaskSection
              key={job.id}
              job={job}
              summary={collapsed ? (
                <summary>
                  <div className="task-summary-content">
                    <strong>{job.title}</strong>
                    {job.error ? <small>{job.error}</small> : null}
                  </div>
                  <Status kind="warning">{statusText}</Status>
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
              ) : undefined}
            >
              <Panel className="task-panel">
                <div className="task-header">
                  <div>
                    {!collapsed ? <h3>{job.title}</h3> : null}
                    <p>
                      {accountLabel(data!.accounts, job.accountId)}
                      <span className="tag">{abandoned ? "原转存账号" : "目标账号已锁定"}</span>
                    </p>
                    {!abandoned ? <small>{copy?.directory}</small> : null}
                  </div>
                  {!collapsed && <Status
                    kind={finished ? "good" : paused ? "warning" : "normal"}
                  >
                    {statusText}
                  </Status>}
                </div>
                {!abandoned ? <div className="task-stages">
                  {["预检", "转存", "核验文件", "本人分享", "本地归档"].map(
                    (x, i) => (
                      <span
                        key={x}
                        className={
                          i < stageIndex
                            ? "done"
                            : i === stageIndex
                              ? "active"
                              : ""
                        }
                      >
                        {i < stageIndex ? "✓ " : ""}
                        {x}
                      </span>
                    ),
                  )}
                </div> : null}
                {job.error && !collapsed ? <Notice warning>{job.error}</Notice> : null}
                <div className="row task-actions">
                  {job.stage === "waiting_login" ? (
                    <>
                      <Button
                        primary
                        disabled={busy > 0}
                        onClick={() =>
                          void command("account.login", { id: job.accountId })
                        }
                      >
                        <LogIn size={14} />
                        登录原账号
                      </Button>
                      <Button
                        disabled={busy > 0}
                        onClick={() =>
                          void command(
                            "account.check",
                            { id: job.accountId },
                            "UID核验完成，任务可恢复。",
                          )
                        }
                      >
                        核验并恢复
                      </Button>
                    </>
                  ) : paused && !abandoned && !batchRequired ? (
                    <Button
                      primary
                      disabled={busy > 0}
                      onClick={() =>
                        void command(
                          "job.retry",
                          { id: job.id },
                          "已恢复查询；已有检查点会用于核对结果。",
                        )
                      }
                    >
                      <RefreshCw size={14} />
                      核对并恢复
                    </Button>
                  ) : null}
                  {!finished && job.stage !== "cancelled" && !batchRequired ? (
                    <Button
                      disabled={busy > 0}
                      onClick={() =>
                        void command(
                          "job.cancel",
                          { id: job.id },
                          "已停止本地等待；网盘已执行的操作不会自动撤销。",
                        )
                      }
                    >
                      <Square size={13} />
                      停止本地等待
                    </Button>
                  ) : null}
                  <Button
                    quiet
                    onClick={() => setLogs(logs === job.id ? null : job.id)}
                  >
                    <FileText size={14} />
                    {logs === job.id ? "收起日志" : "查看日志"}
                  </Button>
                  {paused && !abandoned && !batchRequired && copy ? <CreateShare copy={copy} /> : null}
                  {canAbandon ? (
                    <Button disabled={busy > 0} onClick={() => setAbandoning(job)}>
                      <Pencil size={14} />
                      放弃转存并修改
                    </Button>
                  ) : paused && copy ? (
                    <Button quiet onClick={() => edit(job.resourceId, job.copyId)}>
                      修改资源资料
                    </Button>
                  ) : null}
                  <Button quiet onClick={() => navigate("library")}>
                    资源库
                  </Button>
                </div>
                {logs === job.id ? (
                  <div className="task-log">
                    {job.logs.length ? (
                      job.logs.map((l, i) => (
                        <div key={i}>
                          <time>{formatTime(l.at)}</time>
                          {l.message}
                        </div>
                      ))
                    ) : (
                      <span>任务已建立，尚未执行远端操作。</span>
                    )}
                    <small>
                      检查点：{job.checkpoint} · 恢复次数：{job.attempts}
                    </small>
                  </div>
                ) : null}
              </Panel>
            </TaskSection>
          );
        })
      ) : (
        <Empty
          title={data!.jobs.length ? "此筛选下没有任务" : "暂时没有转存任务"}
          action={
            data!.jobs.length ? (
              <Button
                onClick={() => {
                  setAccountFilter("all");
                  setFilter("all");
                  setPage(1);
                }}
              >
                查看全部任务
              </Button>
            ) : (
              <Button primary onClick={() => navigate("intake")}>
                录入资源
              </Button>
            )
          }
        >
          {filter === "active" && data!.jobs.length
            ? "电报采集中的待转存条目会按账号依次进入此处。"
            : "开始转存后，这里会显示任务阶段与处理日志。"}
        </Empty>
      )}
      {filtered.length > pageSize && (
        <Pagination label="转存任务分页" page={currentPage} pageSize={pageSize}
          total={filtered.length} onPageChange={setPage} />
      )}
      {abandoning ? (
        <Dialog
          title="放弃这次转存？"
          busy={busy > 0}
          onClose={() => setAbandoning(null)}
          footer={
            <>
              <Button disabled={busy > 0} onClick={() => setAbandoning(null)}>取消</Button>
              <Button primary disabled={busy > 0} onClick={async () => {
                const result = await command("job.abandonTransfer", { id: abandoning.id, confirmed: true });
                if (result) {
                  setAbandoning(null);
                  edit(result.resourceId, result.copyId);
                }
              }}>放弃并修改</Button>
            </>
          }
        >
          <p>盘序会结束这次转存任务，已发出的网盘请求仍可能完成。资源资料会保留，返回录入后可重新选择目标账号和目录。</p>
        </Dialog>
      ) : null}
    </>
  );
}
function OperationTask({ job }: { job: Job }) {
  const { command } = useAppActions(),
    { busy } = useAppActivity(),
    [logs, setLogs] = useState(false);
  const title = {
    batch_inspect: "批量预检",
    split_preview: "拆分预览",
    split_share: "子链接创建",
    transfer: "转存",
  }[job.kind];
  const paused = [
    "failed",
    "needs_review",
    "waiting_login",
    "cancelled",
  ].includes(job.stage);
  return (
    <TaskSection job={job}>
      <Panel className="task-panel">
        <div className="row spread">
          <h3>
            {title} · {job.title}
          </h3>
          <Status
            kind={
              job.stage === "completed" ? "good" : paused ? "warning" : "normal"
            }
          >
            {stageName(job.stage)}
          </Status>
        </div>
        <small>
          {job.kind === "split_share"
            ? "仅为本人已有文件创建或恢复分享，不重新转存。"
            : "此任务只读取目录和记录预检，不转存或创建分享。"}
        </small>
        {job.error ? <Notice warning>{job.error}</Notice> : null}
        <div className="actions">
          {paused ? (
            <Button
              disabled={busy > 0}
              onClick={() => void command("job.retry", { id: job.id })}
            >
              核对并恢复
            </Button>
          ) : null}
          {!["completed", "cancelled"].includes(job.stage) ? (
            <Button
              disabled={busy > 0}
              onClick={() => void command("job.cancel", { id: job.id })}
            >
              停止本地等待
            </Button>
          ) : null}
          <Button quiet onClick={() => setLogs((v) => !v)}>
            {logs ? "收起日志" : "查看日志"}
          </Button>
        </div>
        {logs ? (
          <div className="task-log">
            {job.logs.map((l, i) => (
              <div key={i}>
                <time>{formatTime(l.at)}</time>
                {l.message}
              </div>
            ))}
            <small>检查点：{job.checkpoint}</small>
          </div>
        ) : null}
      </Panel>
    </TaskSection>
  );
}
