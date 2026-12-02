import { useRef, useState } from "react";
import type { BitProfileCommand } from "../../shared/bitbrowser";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useAppActions } from "../state";
import { Button, LoadingState } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Switch } from "../ui/Switch";

export function BitBrowserModeControl({
  command,
  disabled,
  revision,
}: {
  command: BitProfileCommand;
  disabled: boolean;
  revision: string;
}) {
  const query = useIpcQuery("bit.windowMode", command, {
    keepPrevious: true,
    revision,
  });
  const { notify } = useAppActions();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const change = async (headless: boolean) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setFailure("");
    try {
      const result = await ipc("bit.setWindowMode", {
        ...command,
        mode: headless ? "headless" : "headful",
      });
      query.setData(result);
      const label = headless ? "无头模式" : "有头模式";
      notify(
        result.restarted
          ? `已切换为${label}。`
          : result.running
            ? `已保存${label}，当前浏览器已按此模式运行。`
            : `已保存${label}，下次打开此环境时生效。`,
        "success",
      );
    } catch (cause) {
      setFailure(
        cause instanceof Error
          ? cause.message
          : "模式切换未完成，请刷新后重试。",
      );
      query.reload();
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const mode = query.data;
  return (
    <section
      className="bit-mode-controls"
      aria-label="浏览器运行模式"
      aria-busy={pending}
    >
      <div className="row spread">
        <h3>浏览器运行模式</h3>
        <Button
          quiet
          size="compact"
          disabled={query.loading || pending}
          onClick={() => {
            setFailure("");
            query.reload();
          }}
        >
          刷新模式
        </Button>
      </div>
      <QueryError
        error={failure ? "" : query.error}
        loading={query.loading}
        onRetry={query.reload}
        title="暂时无法读取浏览器运行模式"
      />
      {!mode && !query.error ? (
        <LoadingState compact label="正在读取浏览器模式…" />
      ) : null}
      {mode ? (
        <>
          <div className="bit-mode-switch-row">
            <div>
              <label htmlFor={`bit-mode-${command.profileId}`}>无头模式</label>
              <p className="muted" id={`bit-mode-help-${command.profileId}`}>
                开启后在后台运行，不显示浏览器窗口；关闭后使用有头模式，便于登录和处理验证。
              </p>
            </div>
            <Switch
              id={`bit-mode-${command.profileId}`}
              aria-label="无头模式"
              aria-describedby={`bit-mode-help-${command.profileId}`}
              checked={
                (mode.running && mode.actual ? mode.actual : mode.mode) ===
                "headless"
              }
              disabled={disabled || pending || query.loading || !!query.error}
              onCheckedChange={(checked) => void change(checked)}
            />
          </div>
          <p className="bit-mode-status" role="status">
            {pending
              ? "正在安全切换浏览器模式…"
              : query.error
                ? "当前运行状态待核实，请刷新模式"
                : mode.running
                  ? mode.actual
                    ? `当前运行：${mode.actual === "headless" ? "无头模式（后台）" : "有头模式（窗口可见）"}`
                    : "浏览器运行中，实际模式待核实"
                  : mode.explicit
                    ? `未运行，下次打开：${mode.mode === "headless" ? "无头模式" : "有头模式"}`
                    : "尚未手动指定模式，沿用原有启动方式"}
          </p>
          <p className="muted">
            模式按环境保存。切换运行中的环境会重新打开浏览器；有草稿、任务占用或待核对结果时不会切换。
          </p>
        </>
      ) : null}
      {failure ? (
        <p className="danger-text" role="alert">
          {failure}
        </p>
      ) : null}
    </section>
  );
}
