import { useState } from "react";
import { ExternalLink } from "lucide-react";
import {
  telegramDuplicateDetail,
  supportsTelegramTransfer,
  telegramWebChatId,
  type TelegramChannel,
  type TelegramResource,
  type TelegramResourceState,
} from "../../shared/telegram-resources";
import { providerDriveName } from "../../shared/providers";
import { useIpcQuery } from "../api/useIpcQuery";
import { ipc } from "../api/client";
import { useAppActions, useAppNavigation } from "../state";
import { useTaskFocus } from "../tasks/TaskFocus";
import { formatTime } from "../lib/format";
import {
  Button,
  Empty,
  Loading,
  LoadingState,
  Panel,
  Status,
} from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Pagination } from "../ui/Pagination";
import {
  DriveResourceDialog,
  type DriveResourceTarget,
} from "../drive-files/DriveResourceDialog";

const statuses: Record<
  TelegramResourceState,
  [string, "normal" | "good" | "warning"]
> = {
  pending: ["待转存", "normal"],
  queued: ["转存中", "normal"],
  archived: ["已入库", "good"],
  duplicate: ["重复链接", "normal"],
  unsupported: ["暂不转存", "warning"],
  needs_batch: ["待分批", "warning"],
  review: ["待核对", "warning"],
  skipped: ["已跳过", "normal"],
  failed: ["未完成", "warning"],
};

export function TelegramResults({
  source,
  refresh,
  loadingHistory,
  onHistory,
  canTransfer,
  submitting,
  onTransfer,
}: {
  source: TelegramChannel;
  refresh: number;
  loadingHistory: boolean;
  onHistory(): void;
  canTransfer(item: TelegramResource): boolean;
  submitting: string;
  onTransfer(item: TelegramResource): void;
}) {
  const { navigate } = useAppNavigation();
  const { notify } = useAppActions();
  const { request } = useTaskFocus();
  const [page, setPage] = useState(1);
  const [opening, setOpening] = useState(false);
  const [viewing, setViewing] = useState<DriveResourceTarget | null>(null);
  const results = useIpcQuery(
    "telegram.items",
    { channel: source.channel, page },
    { keepPrevious: true, revision: refresh },
  );
  const result = results.data;
  const webSource = !!telegramWebChatId(source.channel);

  async function view(item: TelegramResource) {
    if (
      item.resourceId &&
      (item.state === "archived" || item.state === "duplicate")
    ) {
      setOpening(true);
      try {
        const resource = await ipc("resource.get", { id: item.resourceId });
        setViewing({
          kind: "resource",
          resource,
          copy:
            resource.copies.find((copy) => copy.id === item.copyId) ??
            resource.copies[0],
        });
      } catch (error) {
        notify((error as Error).message, "error");
      } finally {
        setOpening(false);
      }
    } else if (item.jobId) {
      request({ kind: "job", id: item.jobId });
      navigate("tasks");
    }
  }

  return (
    <Panel
      title="采集记录"
      className="telegram-results"
      extra={
        <div className="telegram-actions">
          {result && results.loading && <Loading label="正在更新…" />}
          {source.historyAvailable && (
            <Button
              size="compact"
              disabled={loadingHistory}
              onClick={onHistory}
            >
              手动采集更早一页
            </Button>
          )}
          <Button size="compact" quiet onClick={() => navigate("library")}>
            资源库
          </Button>
        </div>
      }
    >
      <QueryError
        error={results.error}
        loading={results.loading}
        onRetry={results.reload}
      />
      {!result && !results.error && <LoadingState label="正在读取采集记录…" />}
      {result && !result.items.length && (
        <Empty title="暂无采集记录" compact>
          {webSource
            ? "打开 Telegram 采集窗口后，点击「采集窗口帖子」。"
            : "点击「手动查新帖」读取频道的最近帖子。"}
        </Empty>
      )}
      {result && result.items.length > 0 && (
        <>
          <div className="telegram-table-wrap">
            <table className="telegram-table">
              <thead>
                <tr>
                  <th scope="col">资源</th>
                  <th scope="col">大小</th>
                  <th scope="col">分类</th>
                  <th scope="col">状态</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((item) => {
                  const [label, tone] = statuses[item.state];
                  const hasResource =
                    !!item.resourceId &&
                    (item.state === "archived" || item.state === "duplicate");
                  const reimport =
                    item.state === "failed" && !item.resourceId && !item.jobId;
                  const transferLabel = reimport ? "重新录入" : "转存";
                  return (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.title}</strong>
                        <small>
                          {providerDriveName(item.provider)}
                          {item.publishedAt &&
                            ` · ${formatTime(item.publishedAt)}`}
                        </small>
                      </td>
                      <td>{item.size ?? "—"}</td>
                      <td>{item.category ?? "—"}</td>
                      <td>
                        <Status kind={tone}>{label}</Status>
                        {item.error && <small>{item.error}</small>}
                        {item.state === "duplicate" && item.duplicateMatch && (
                          <small>{telegramDuplicateDetail[item.duplicateMatch]}</small>
                        )}
                      </td>
                      <td>
                        <div className="telegram-actions">
                          {(item.state === "pending" || reimport) &&
                            supportsTelegramTransfer(item.provider) && (
                              <Button
                                quiet
                                size="compact"
                                disabled={!canTransfer(item) || !!submitting}
                                aria-label={`${transferLabel}：${item.title}`}
                                onClick={() => onTransfer(item)}
                              >
                                {submitting === item.id ? "正在排队…" : transferLabel}
                              </Button>
                            )}
                          {hasResource || (item.jobId && item.state !== "skipped") ? (
                            <Button
                              quiet
                              size="compact"
                              disabled={opening}
                              onClick={() => void view(item)}
                            >
                              {item.state === "duplicate" ? "查看原记录" : hasResource ? "查看资源" : "转存任务"}
                            </Button>
                          ) : null}
                          <Button
                            quiet
                            size="compact"
                            aria-label={webSource ? "打开来源频道" : `打开原帖：${item.title}`}
                            onClick={() => {
                              const opening = webSource
                                ? ipc("telegram.openWeb", { channel: source.channel })
                                : ipc("system.external", { url: item.postUrl });
                              void opening.catch((error: Error) => notify(error.message, "error"));
                            }}
                          >
                            {webSource ? "来源频道" : "原帖"} <ExternalLink size={13} aria-hidden="true" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            label="采集记录分页"
            page={result.page}
            pageSize={result.pageSize}
            total={result.total}
            onPageChange={setPage}
          />
        </>
      )}
      {viewing && (
        <DriveResourceDialog
          target={viewing}
          onClose={() => setViewing(null)}
        />
      )}
    </Panel>
  );
}
