import { useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  distributionPlatform,
  distributionStatusLabels,
  type DistributionPlatformId,
  type DistributionStatus,
  type DistributionTask,
} from "../../shared/distribution";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import {
  Button,
  Empty,
  LoadingState,
  Panel,
  SearchField,
  Status,
} from "../ui/primitives";
import { Pagination } from "../ui/Pagination";
import { QueryError } from "../ui/QueryError";
import { Select } from "../ui/Select";
import { formatTime } from "../lib/format";
import { providerSpecs } from "../../shared/providers";
import type { Provider } from "../../shared/types";
import { ResolveDialog } from "./ResolveDialog";
import type { DistributionModel } from "./useDistribution";

function statusLabel(status: DistributionStatus, manualSubmission?: boolean) {
  return manualSubmission && status === "waiting_verification"
    ? "等待官网提交"
    : distributionStatusLabels[status];
}

export function TaskBoard({
  model,
  platformId,
  workspace,
  query,
  status,
  onQuery,
  onStatus,
  onPage,
}: {
  model: DistributionModel;
  platformId: DistributionPlatformId;
  workspace: string;
  query: string;
  status: DistributionStatus | "all";
  onQuery(value: string): void;
  onStatus(value: DistributionStatus | "all"): void;
  onPage(value: number): void;
}) {
  const [resolving, setResolving] = useState<DistributionTask | null>(null);
  const { tasks } = model;
  const platform = distributionPlatform(platformId);
  const data = tasks.data?.platformId === platformId ? tasks.data : null;
  return (
    <Panel
      title="分发记录"
      extra={
        <Button
          quiet
          size="compact"
          disabled={model.busy || (tasks.loading && !data)}
          onClick={model.refresh}
        >
          <RefreshCw size={14} />
          刷新
        </Button>
      }
    >
      <div className="distribution-filter">
        <SearchField
          value={query}
          onChange={onQuery}
          placeholder="搜索资源名称…"
        />
        <Select
          aria-label="筛选分发阶段"
          value={status}
          items={[
            { value: "all", label: "全部记录" },
            ...Array.from(
              new Set<DistributionStatus>([
                "ready",
                "uncertain",
                "failed",
                "rejected",
                "submitted",
                "reviewing",
                "published",
                "skipped",
                ...(status === "all" ? [] : [status]),
              ]),
            ).map((value) => ({
              value,
              label: statusLabel(value, platform.manualSubmission),
            })),
          ]}
          onValueChange={(value) =>
            onStatus(value as DistributionStatus | "all")
          }
        />
      </div>
      <QueryError
        error={tasks.error}
        loading={tasks.loading}
        onRetry={tasks.reload}
        title="分发记录读取失败"
      />
      {tasks.loading && !data ? (
        <LoadingState label="正在读取分发记录…" layout="list" />
      ) : data ? (
        <>
          {data.items.length ? (
            <div className="distribution-records">
              {data.items.map((task) => {
                const manualReady =
                  platform.submission === "manual" && task.status === "ready";
                const canCopy =
                  manualReady || (platform.submission === "assisted" && task.status === "uncertain");
                return (
                  <TaskRow
                    key={task.id}
                    task={task}
                    onResolve={() => {
                      if (manualReady) {
                        void model.run(
                          () => ipc("distribution.resolve", {
                            taskId: task.id,
                            status: "submitted",
                            note: "用户确认已在官网提交。",
                          }),
                          "已登记为已提交。",
                        );
                      } else {
                        setResolving(task);
                      }
                    }}
                    onCopy={
                      canCopy
                        ? () =>
                            void model.run(async () => {
                              const text = await ipc(
                                "distribution.copySubmissionDraft",
                                { taskId: task.id },
                              );
                              await ipc("system.copyText", { text });
                            }, manualReady ? "分享链接已复制" : "投稿资料已复制")
                        : undefined
                    }
                    onFill={manualReady
                      ? () => void model.run(
                          () => ipc("distribution.fillManualDraft", { taskId: task.id }),
                          `这条链接已准备好，请在官网点击「${platform.manualSubmitLabel ?? "开始提交"}」。`,
                        )
                      : undefined}
                    busy={model.busy}
                  />
                );
              })}
            </div>
          ) : !tasks.error ? (
            <Empty
              title={
                query || status !== "all"
                  ? "没有符合条件的分发记录"
                  : "还没有分发记录"
              }
            >
              {query || status !== "all"
                ? "调整关键词或阶段后再查看。"
                : "点击上方“准备链接”，读取资源库中已保存的本人分享。"}
            </Empty>
          ) : null}
          <Pagination
            label="分发记录分页"
            page={data.page}
            total={data.total}
            pageSize={data.pageSize}
            onPageChange={onPage}
          />
        </>
      ) : null}
      {resolving ? (
        <ResolveDialog
          task={resolving}
          workspace={workspace}
          model={model}
          onClose={() => setResolving(null)}
        />
      ) : null}
    </Panel>
  );
}
function TaskRow({
  task,
  onResolve,
  onCopy,
  onFill,
  busy,
}: {
  task: DistributionTask;
  onResolve(): void;
  onCopy?(): void;
  onFill?(): void;
  busy: boolean;
}) {
  const [expanded, setExpanded] = useState(false),
    [page, setPage] = useState(1);
  const history = useIpcQuery(
    "distribution.history",
    { taskId: task.id, page },
    { enabled: expanded, keepPrevious: true, revision: task.updatedAt },
  );
  const tone =
    task.status === "published"
      ? "good"
      : ["failed", "rejected"].includes(task.status)
        ? "danger"
        : [
              "uncertain",
              "blocked",
              "waiting_login",
              "waiting_rules",
              "waiting_verification",
            ].includes(task.status)
          ? "warning"
          : "normal";
  const platform = distributionPlatform(task.platformId);
  const manualSubmission = platform.manualSubmission;
  const manualReady = platform.submission === "manual" && task.status === "ready";
  return (
    <article className="distribution-record">
      <div className="distribution-record-top">
        <div>
          <h3>{task.title}</h3>
          <p>
            {providerSpecs[task.provider as Provider]?.name ?? task.provider} ·{" "}
            {formatTime(task.updatedAt)}
          </p>
        </div>
        <Status kind={tone}>{statusLabel(task.status, manualSubmission)}</Status>
      </div>
      {["failed", "rejected", "blocked"].includes(task.status) ? (
        <p className="distribution-record-message">{task.message}</p>
      ) : null}
      <div className="row spread">
        <details
          className="distribution-history"
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary>查看详情</summary>
          {expanded ? (
            <>
              <p className="distribution-share-url">{task.shareUrl}</p>
              <p>{task.message}</p>
              <QueryError
                error={history.error}
                loading={history.loading}
                onRetry={history.reload}
              />
              {history.loading && !history.data ? (
                <LoadingState compact label="正在读取历史…" />
              ) : history.data ? (
                <>
                  <ol>
                    {history.data.items.map((event) => (
                      <li key={event.id}>
                        <strong>
                          {statusLabel(event.status, manualSubmission)}
                        </strong>
                        <time>{formatTime(event.at)}</time>
                        <p>{event.note}</p>
                        {event.receipt ? (
                          <details>
                            <summary>平台回执</summary>
                            <p>{event.receipt}</p>
                          </details>
                        ) : null}
                        {event.url ? <p>{event.url}</p> : null}
                      </li>
                    ))}
                  </ol>
                  <Pagination
                    label="分发记录历史分页"
                    page={history.data.page}
                    pageSize={history.data.pageSize}
                    total={history.data.total}
                    onPageChange={setPage}
                  />
                </>
              ) : null}
            </>
          ) : null}
        </details>
        {manualReady || [
          "submitted",
          "processing",
          "reviewing",
          "published",
          "uncertain",
          "failed",
          "rejected",
          "skipped",
        ].includes(task.status) ? (
          <div className="row">
            {onFill ? (
              <Button quiet size="compact" onClick={onFill} disabled={busy}>
                填入官网
              </Button>
            ) : null}
            {onCopy ? (
              <Button quiet size="compact" onClick={onCopy} disabled={busy}>
                {manualReady ? "复制分享链接" : "复制投稿资料"}
              </Button>
            ) : null}
            <Button quiet size="compact" onClick={onResolve} disabled={manualReady && busy}>
              {manualReady ? "登记已提交" : "核对结果"}
            </Button>
          </div>
        ) : null}
      </div>
    </article>
  );
}
export function BatchHistory({
  platformId,
}: {
  platformId: DistributionPlatformId;
}) {
  const [page, setPage] = useState(1);
  const manualSubmission = distributionPlatform(platformId).manualSubmission;
  const query = useIpcQuery(
    "distribution.batches",
    { platformId, page },
    { keepPrevious: true, refreshInterval: 2000 },
  );
  return (
    <Panel title="提交历史">
      <QueryError
        error={query.error}
        loading={query.loading}
        onRetry={query.reload}
      />
      {query.loading && !query.data ? (
        <LoadingState label="正在读取批次…" />
      ) : query.data ? (
        <>
          {query.data.items.length ? (
            <div className="distribution-batches">
              {query.data.items.map((batch) => (
                <article key={batch.id}>
                  <div className="row spread">
                    <strong>{batch.count} 条链接</strong>
                    <Status
                      kind={
                        batch.status === "uncertain"
                          ? "warning"
                          : batch.status === "failed"
                            ? "danger"
                            : "normal"
                      }
                    >
                      {statusLabel(batch.status as DistributionStatus, manualSubmission) ??
                        (batch.status === "preparing"
                          ? "准备中"
                          : batch.status === "paused"
                            ? "已暂停"
                            : batch.status === "checked"
                              ? "已核对"
                              : batch.status === "partial"
                                ? "部分完成"
                                : batch.status)}
                    </Status>
                  </div>
                  <small>{formatTime(batch.createdAt)}</small>
                  <p>{batch.message}</p>
                  {batch.receipt ? (
                    <details className="distribution-history">
                      <summary>查看平台回执</summary>
                      <p>{batch.receipt}</p>
                    </details>
                  ) : null}
                </article>
              ))}
            </div>
          ) : (
            <Empty title="还没有提交批次">
              开始分发后，会按批保存提交记录和回执。
            </Empty>
          )}
          <Pagination
            label="提交批次分页"
            page={query.data.page}
            pageSize={query.data.pageSize}
            total={query.data.total}
            onPageChange={setPage}
          />
        </>
      ) : null}
    </Panel>
  );
}
