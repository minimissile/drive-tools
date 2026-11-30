import { Copy, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import type { ResourceMcpStatus } from "../../shared/resource-mcp";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useAppActions } from "../state";
import { DataState } from "../ui/DataState";
import { Button, Field, LoadingState, Panel, Status } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Switch } from "../ui/Switch";
import "./resource-mcp-settings.css";

export function ResourceMcpSettings() {
  const { data, error, loading, reload, setData } = useIpcQuery(
    "resourceMcp.status",
    undefined,
  );
  const { notify } = useAppActions();
  const [pending, setPending] = useState(false);
  const serviceId = useId();
  const sharesId = useId();
  const url = data?.url;

  const run = async (
    action: () => Promise<ResourceMcpStatus | true>,
    success?: string,
  ) => {
    setPending(true);
    try {
      const result = await action();
      if (result !== true) setData(result);
      if (success && (result === true || !result.error))
        notify(success, "success");
    } catch (cause) {
      notify(
        cause instanceof Error ? cause.message : "操作失败，请重试。",
        "error",
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <Panel
      title="资源库 MCP"
      extra={
        data && (
          <Status
            kind={data.url ? "good" : data.enabled ? "warning" : "normal"}
          >
            {data.url ? "运行中" : data.enabled ? "未启动" : "已关闭"}
          </Status>
        )
      }
    >
      {error ? (
        <QueryError error={error} loading={loading} onRetry={reload} />
      ) : null}
      {loading && !data && !error ? (
        <LoadingState compact label="正在读取 MCP 状态…" />
      ) : null}
      {data ? (
        <div className="resource-mcp-settings">
          <div className="resource-mcp-setting">
            <div>
              <label htmlFor={serviceId}>允许外部工具读取资源库</label>
              <p id={`${serviceId}-help`}>
                盘序运行时，本机工具可凭令牌搜索资源并读取详情。
              </p>
            </div>
            <Switch
              id={serviceId}
              aria-describedby={`${serviceId}-help`}
              checked={data.enabled}
              disabled={pending}
              onCheckedChange={(enabled) =>
                void run(() => ipc("resourceMcp.configure", { enabled }))
              }
            />
          </div>
          {data.enabled ? (
            <>
              <div className="resource-mcp-setting">
                <div>
                  <label htmlFor={sharesId}>允许读取本人分享</label>
                  <p id={`${sharesId}-help`}>
                    开启后，资源详情会一同返回已保存的分享链接和提取码。
                  </p>
                </div>
                <Switch
                  id={sharesId}
                  aria-describedby={`${sharesId}-help`}
                  checked={data.includeShareLinks}
                  disabled={pending}
                  onCheckedChange={(includeShareLinks) =>
                    void run(() =>
                      ipc("resourceMcp.configure", { includeShareLinks }),
                    )
                  }
                />
              </div>
              {data.error ? (
                <DataState
                  kind="error"
                  compact
                  title="MCP 启动失败"
                  action={
                    <Button
                      size="compact"
                      disabled={pending}
                      onClick={() =>
                        void run(() =>
                          ipc("resourceMcp.configure", { enabled: true }),
                        )
                      }
                    >
                      重试启动
                    </Button>
                  }
                >
                  {data.error}
                </DataState>
              ) : null}
              <div className="resource-mcp-connection">
                {url ? (
                  <>
                    <div className="settings-path-row">
                      <Field label="MCP 连接地址">
                        <input readOnly value={url} />
                      </Field>
                      <Button
                        disabled={pending}
                        onClick={() =>
                          void run(async () => {
                            await ipc("system.copyText", { text: url });
                            return true;
                          }, "连接地址已复制。")
                        }
                      >
                        <Copy size={14} /> 复制地址
                      </Button>
                      <Button
                        primary
                        disabled={pending}
                        onClick={() =>
                          void run(
                            () => ipc("resourceMcp.copyToken"),
                            "连接令牌已复制。",
                          )
                        }
                      >
                        <Copy size={14} /> 复制令牌
                      </Button>
                    </div>
                    <p>
                      客户端选择 Streamable HTTP，并将令牌填入 Bearer Token。
                    </p>
                  </>
                ) : null}
                <div className="resource-mcp-token">
                  <Button
                    quiet
                    size="compact"
                    disabled={pending}
                    onClick={() =>
                      void run(
                        () => ipc("resourceMcp.rotateToken"),
                        "已生成新令牌，请更新客户端配置。",
                      )
                    }
                  >
                    <RefreshCw size={14} /> 重新生成令牌
                  </Button>
                  <small>更换后，已连接的客户端需要使用新令牌。</small>
                </div>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}
