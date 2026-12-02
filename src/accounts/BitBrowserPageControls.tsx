import { useRef, useState } from "react";
import type { BitProfileCommand } from "../../shared/bitbrowser";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useAppActions } from "../state";
import { Button, Field, LoadingState } from "../ui/primitives";
import { Select } from "../ui/Select";
import { QueryError } from "../ui/QueryError";

export function BitBrowserPageControls({
  command,
  disabled,
  revision,
}: {
  command: BitProfileCommand;
  disabled: boolean;
  revision: string;
}) {
  const query = useIpcQuery("bit.pages", command, {
    keepPrevious: true,
    revision,
  });
  const { notify } = useAppActions();
  const lock = useRef(false);
  const [pending, setPending] = useState<"clean" | "policy" | null>(null);
  const [failure, setFailure] = useState("");
  const perform = async (minutes?: number) => {
    if (lock.current) return;
    lock.current = true;
    setPending(minutes === undefined ? "clean" : "policy");
    setFailure("");
    try {
      if (minutes !== undefined) {
        await ipc("bit.idlePolicy", {
          ...command,
          idleMinutes: minutes as 0 | 10 | 30 | 60,
        });
        notify(
          minutes
            ? `已设置空闲 ${minutes} 分钟后自动关闭。`
            : "已关闭自动关闭空闲窗口。",
          "success",
        );
      } else {
        const result = await ipc("bit.cleanPages", command);
        notify(
          result.closed
            ? `已清理 ${result.closed} 个临时页面。`
            : "没有可安全关闭的临时页面，已保留其他页面。",
          result.closed ? "success" : "info",
        );
      }
      query.reload();
    } catch (cause) {
      setFailure(
        cause instanceof Error ? cause.message : "操作未完成，请重试。",
      );
    } finally {
      lock.current = false;
      setPending(null);
    }
  };
  return (
    <section
      className="bit-page-controls"
      aria-label="页面保留与清理"
      aria-busy={!!pending}
    >
      <div className="row spread">
        <h3>页面保留与清理</h3>
        <Button
          quiet
          size="compact"
          disabled={!!pending || query.loading}
          onClick={() => {
            setFailure("");
            query.reload();
          }}
        >
          刷新页面状态
        </Button>
      </div>
      <QueryError
        error={failure ? "" : query.error}
        loading={query.loading}
        onRetry={() => {
          setFailure("");
          query.reload();
        }}
        title="暂时无法读取页面状态"
      />
      {!query.data && !query.error ? (
        <LoadingState compact label="正在读取页面状态…" />
      ) : null}
      {query.data ? (
        <>
          <p className="muted">
            打开任务或平台页面时，仅保留本次需要的页面和未提交草稿；其他旧标签会关闭，包括手动打开的阅读页。
          </p>
          <div className="bit-page-control-actions">
            <p className="bit-page-count" role="status">
              {query.data.connected
                ? `${query.data.temporary} 个空闲临时页 · ${query.data.protected} 个其他页面`
                : query.data.busy
                  ? "窗口任务进行中，稍后刷新页面状态"
                  : "尚无临时页检查记录；打开平台时会清理旧标签并保护草稿"}
            </p>
            <Button
              size="compact"
              disabled={
                disabled ||
                !!pending ||
                query.loading ||
                !!query.error ||
                !query.data.connected ||
                !query.data.temporary ||
                query.data.busy
              }
              onClick={() => void perform()}
            >
              {pending === "clean" ? "正在清理…" : "清理临时页面"}
            </Button>
          </div>
          <Field
            label={
              pending === "policy" ? "正在保存空闲设置…" : "自动关闭空闲窗口"
            }
          >
            <Select
              aria-label="自动关闭空闲窗口"
              value={String(query.data.idleMinutes)}
              disabled={disabled || !!pending || query.loading || !!query.error}
              onValueChange={(value) => void perform(Number(value))}
              items={[
                { value: "0", label: "不自动关闭" },
                { value: "10", label: "空闲 10 分钟" },
                { value: "30", label: "空闲 30 分钟" },
                { value: "60", label: "空闲 60 分钟" },
              ]}
            />
          </Field>
          <p className="muted">
            {query.data.owner === "panxu"
              ? "仅关闭盘序自动启动、没有任务和保留页面的窗口。"
              : "此窗口由你打开或已保留，自动关闭设置仅适用于之后由盘序自动启动的窗口。"}{" "}
            最后一个标签页会保留，避免清理时关闭整个窗口。
          </p>
        </>
      ) : null}
      {failure ? (
        <p role="alert" className="danger-text">
          {failure}
        </p>
      ) : null}
    </section>
  );
}
