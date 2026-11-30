import { useEffect, useId, useState } from "react";
import { Plus } from "lucide-react";
import { z } from "zod";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useAppActions, useAppData, useAppNavigation } from "../state";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { OperationsWorkspace } from "../workbench/OperationsWorkspace";
import { Button, Field, LoadingState, Notice, Panel } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { Dialog } from "../ui/Dialog";
import {
  telegramPollMinutes,
  telegramDefaultDirectory,
  supportsTelegramTransfer,
  telegramSourceUrl,
  telegramWebChatId,
  type TelegramResource,
  type TelegramDestination,
  type TelegramChannel,
} from "../../shared/telegram-resources";
import {
  TelegramActivityLog,
  TelegramFees,
} from "../telegram/TelegramActivity";
import { TelegramResults } from "../telegram/TelegramResults";
import { formatTime } from "../lib/format";
import { providerDriveName } from "../../shared/providers";
import { useTaskFocus } from "../tasks/TaskFocus";
import "../telegram/telegram-resources.css";

export default function TelegramResources() {
  const { data } = useAppData();
  const { notify } = useAppActions();
  const { focus, consume } = useTaskFocus();
  const channels = useIpcQuery("telegram.channels", undefined, {
    keepPrevious: true,
  });
  const selection = useLocalDraft(
    `telegram:selected:${data!.dataPath}`,
    { channel: "" },
    (value) => z.object({ channel: z.string() }).parse(value),
  );
  const [adding, setAdding] = useState(false);
  const [logChannel, setLogChannel] = useState<string | null>(null);
  const updateSelection = selection.update;
  useEffect(() => {
    if (focus?.kind !== "telegram" || !channels.data) return;
    if (channels.data.some((item) => item.channel === focus.id)) {
      updateSelection({ channel: focus.id });
      setLogChannel(focus.id);
    }
    consume();
  }, [channels.data, consume, focus, updateSelection]);
  const source =
    channels.data?.find((item) => item.channel === selection.value.channel) ??
    channels.data?.[0];
  const webSource = !!source && !!telegramWebChatId(source.channel);

  function acceptSource(saved: TelegramChannel, select = false) {
    const previous = channels.data ?? [];
    channels.setData(
      previous.some((item) => item.channel === saved.channel)
        ? previous.map((item) =>
            item.channel === saved.channel ? saved : item,
          )
        : [...previous, saved],
    );
    channels.reload();
    if (select) {
      updateSelection({ channel: saved.channel });
      setLogChannel(null);
    }
  }

  return (
    <OperationsWorkspace
      title="电报资源采集"
      description="采集 Telegram 频道的网盘资源，转存到同类型网盘后入库。"
      action={
        <Button size="compact" onClick={() => setAdding(true)}>
          <Plus size={15} />
          添加频道
        </Button>
      }
    >
      <QueryError
        error={channels.error}
        loading={channels.loading}
        onRetry={channels.reload}
      />
      {!channels.data && !channels.error && (
        <LoadingState label="正在读取频道…" />
      )}
      {source && (
        <>
          <section className="telegram-source-bar" aria-label="当前采集频道">
            <Field label="采集频道">
              <Select
                value={source.channel}
                items={channels.data!.map((item) => ({
                  value: item.channel,
                  label:
                    telegramWebChatId(item.channel) || item.title === `@${item.channel}`
                      ? item.title
                      : `${item.title} · @${item.channel}`,
                }))}
                onValueChange={(channel) => {
                  updateSelection({ channel });
                  setLogChannel(null);
                }}
              />
            </Field>
            <Button
              size="compact"
              quiet
              onClick={() => {
                const opening = webSource
                  ? ipc("telegram.openWeb", { channel: source.channel })
                  : ipc("system.external", { url: telegramSourceUrl(source.channel) });
                void opening.catch((error: Error) => notify(error.message, "error"));
              }}
            >
              {webSource ? "打开 Telegram 采集窗口" : "打开频道"}
            </Button>
          </section>
          <TelegramChannelPanel
            key={source.channel}
            source={source}
            onSave={acceptSource}
            showLogs={logChannel === source.channel}
            onToggleLogs={() => setLogChannel(logChannel === source.channel ? null : source.channel)}
          />
        </>
      )}
      {adding && (
        <AddChannel
          onClose={() => setAdding(false)}
          onAdd={(channel) => {
            acceptSource(channel, true);
            setAdding(false);
          }}
        />
      )}
    </OperationsWorkspace>
  );
}

function AddChannel({
  onClose,
  onAdd,
}: {
  onClose(): void;
  onAdd(channel: TelegramChannel): void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function add() {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      onAdd(await ipc("telegram.add", { url }));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title="添加电报频道"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            primary
            type="submit"
            form="telegram-add-form"
            disabled={busy || !url.trim()}
          >
            添加频道
          </Button>
        </>
      }
    >
      <form
        id="telegram-add-form"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Field label="Telegram 频道地址">
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://t.me/s/yunpan139"
            maxLength={180}
          />
        </Field>
        {error && <Notice danger>{error}</Notice>}
      </form>
    </Dialog>
  );
}

const destinationFields = z.object({
  accountId: z.string().nullable().optional(),
  directory: z.string().optional(),
});
function TelegramChannelPanel({
  source,
  onSave,
  showLogs,
  onToggleLogs,
}: {
  source: TelegramChannel;
  onSave(source: TelegramChannel): void;
  showLogs: boolean;
  onToggleLogs(): void;
}) {
  const { data } = useAppData();
  const { notify } = useAppActions();
  const { navigate } = useAppNavigation();
  const webSource = !!telegramWebChatId(source.channel);
  const automation = webSource ? "自动转存" : "自动采集与转存";
  const accounts = data!.accounts.filter(
    (account) =>
      supportsTelegramTransfer(account.provider) &&
      (!source.providers?.length || source.providers.includes(account.provider)) &&
      account.enabled &&
      account.uid &&
      account.status === "connected",
  );
  const defaultAccount = source.enabled || accounts.some(({ id }) => id === source.accountId)
    ? source.accountId
    : accounts.length === 1 ? accounts[0].id : null;
  const settings = useLocalDraft<z.infer<typeof destinationFields>>(
    `telegram:destination:${data!.dataPath}:${source.channel}`,
    {},
    (value) => {
      const parsed = destinationFields.parse(value);
      return parsed.directory === "/电报采集"
        ? { ...parsed, directory: telegramDefaultDirectory }
        : parsed;
    },
  );
  const saved = {
    accountId: defaultAccount,
    directory: source.directory,
  };
  const destination = { ...saved, ...settings.value };
  const selectedAccount = accounts.find(
    (account) => account.id === destination.accountId,
  );
  const connected = !!selectedAccount;
  const changed =
    destination.accountId !== source.accountId ||
    destination.directory !== source.directory;
  const canSave = changed && (source.enabled || Object.keys(settings.value).length > 0);
  const shareToggleId = useId();
  const historyToggleId = useId();
  const recentCollectNoteId = useId();
  const [saving, setSaving] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [collectError, setCollectError] = useState("");
  const [cycle, setCycle] = useState(0);
  const [submitting, setSubmitting] = useState("");
  const activity = useIpcQuery(
    "telegram.activity",
    { channel: source.channel, includeLogs: showLogs },
    { keepPrevious: true, refreshInterval: showLogs ? 2500 : 0 },
  );
  const reading = collecting || source.busy;

  async function save(enabled: boolean, pause = false) {
    setSaving(true);
    try {
      const result = await ipc("telegram.configure", {
        channel: source.channel,
        accountId: pause ? source.accountId : destination.accountId,
        directory: pause ? source.directory : destination.directory,
        enabled,
      });
      if (!pause) settings.reset({});
      onSave(result);
      notify(
        pause
          ? `已暂停${automation}`
          : enabled && !source.enabled
            ? `已开启${automation}`
            : "转存设置已保存",
        "success",
      );
    } catch (error) {
      notify((error as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  async function setAutomationPreference(
    values: Pick<TelegramDestination, "createShares" | "backfillHistory">,
    message: string,
  ) {
    setSaving(true);
    try {
      onSave(
        await ipc("telegram.configure", {
          channel: source.channel,
          accountId: source.accountId,
          directory: source.directory,
          enabled: source.enabled,
          ...values,
        }),
      );
      notify(message, "success");
    } catch (error) {
      notify((error as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  async function collect(history = false) {
    setCollecting(true);
    setCollectError("");
    try {
      const result = await ipc("telegram.collect", {
        channel: source.channel,
        history,
      });
      notify(
        result.found ? `新增 ${result.found} 条采集记录` : "本次没有新增资源",
        result.found ? "success" : "info",
      );
    } catch (error) {
      setCollectError((error as Error).message);
    } finally {
      setCollecting(false);
      setCycle((value) => value + 1);
    }
  }

  async function transferOne(item: TelegramResource) {
    if (submitting || !destination.accountId || !connected) return;
    setSubmitting(item.id);
    try {
      const result = await ipc("telegram.transferOne", {
        channel: source.channel,
        itemId: item.id,
        accountId: destination.accountId,
        directory: destination.directory || telegramDefaultDirectory,
      });
      if (result.state === "duplicate") notify("同链接已有处理记录", "info");
      else if (result.state === "queued") notify("已加入转存队列", "success");
      else notify("请查看该条记录的转存状态", "info");
    } catch (error) {
      notify((error as Error).message, "error");
    } finally {
      setSubmitting("");
      setCycle((value) => value + 1);
    }
  }

  return (
    <>
      <Panel
        title="采集与转存"
        extra={
          <div className="telegram-actions">
            <Button
              size="compact"
              quiet
              aria-expanded={showLogs}
              aria-controls={showLogs ? "telegram-activity-log" : undefined}
              onClick={onToggleLogs}
            >
              {showLogs ? "收起实时日志" : "实时日志"}
            </Button>
            <Button
              size="compact"
              aria-describedby={recentCollectNoteId}
              onClick={() => void collect()}
              disabled={reading}
            >
              {reading ? "正在采集…" : webSource ? "采集窗口帖子" : "手动查新帖"}
            </Button>
          </div>
        }
      >
        <div className="telegram-control-layout">
          <div>
            <div className="telegram-destination">
              <Field label="转存网盘账号">
                <Select
                  value={destination.accountId ?? ""}
                  onValueChange={(accountId) =>
                    settings.update({ accountId: accountId || null })
                  }
                  items={[
                    { value: "", label: "选择同类型网盘账号" },
                    ...(destination.accountId && !connected
                      ? [
                          {
                            value: destination.accountId,
                            label: "原账号待登录或不可用",
                          },
                        ]
                      : []),
                    ...accounts.map((account) => ({
                      value: account.id,
                      label: `${providerDriveName(account.provider)} · ${account.alias}`,
                    })),
                  ]}
                />
              </Field>
              <Field label="目标目录">
                <input
                  value={destination.directory}
                  placeholder={telegramDefaultDirectory}
                  maxLength={500}
                  onChange={(event) =>
                    settings.update({ directory: event.target.value })
                  }
                />
              </Field>
              {canSave && (
                <Button
                  disabled={saving || (source.enabled && !connected)}
                  onClick={() => void save(source.enabled)}
                >
                  保存设置
                </Button>
              )}
              {source.enabled ? (
                <Button
                  disabled={saving}
                  onClick={() => void save(false, true)}
                >
                  暂停{automation}
                </Button>
              ) : (
                <Button
                  primary
                  disabled={saving || !connected}
                  onClick={() => void save(true)}
                >
                  开启{automation}
                </Button>
              )}
            </div>
            <div className="telegram-schedule">
              <span>
                {webSource
                  ? `自动转存${source.enabled ? "已开启" : "未开启"}`
                  : source.enabled
                    ? `自动采集已开启 · 每 ${telegramPollMinutes} 分钟查新帖`
                    : "自动采集与转存未开启"}
                {source.lastCheckedAt &&
                  ` · 上次${webSource ? "采集" : "查新帖"} ${formatTime(source.lastCheckedAt)}`}
                {source.nextCheckAt &&
                  ` · 下次检查 ${formatTime(source.nextCheckAt)}`}
              </span>
              {!connected && (
                <Button
                  quiet
                  size="compact"
                  onClick={() => navigate("accounts")}
                >
                  管理网盘账号
                </Button>
              )}
            </div>
            {source.createShares !== undefined && (
              <div className="telegram-share-toggle">
                <Switch
                  id={shareToggleId}
                  aria-label="入库后自动建分享"
                  checked={source.createShares}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    void setAutomationPreference(
                      { createShares: checked },
                      checked
                        ? "转存入库后将自动创建本人分享"
                        : "已关闭自动创建本人分享",
                    )
                  }
                />
                <label htmlFor={shareToggleId}>入库后自动建分享</label>
              </div>
            )}
            {!webSource && source.backfillHistory !== undefined && (
              <div className="telegram-share-toggle">
                <Switch
                  id={historyToggleId}
                  aria-label="自动翻旧帖"
                  checked={source.backfillHistory}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    void setAutomationPreference(
                      { backfillHistory: checked },
                      checked ? "已开启自动翻旧帖" : "已关闭自动翻旧帖",
                    )
                  }
                />
                <label htmlFor={historyToggleId}>自动翻旧帖</label>
                {source.backfillHistory && (
                  <span className="muted">
                    {!source.enabled
                      ? "开启自动采集后才会翻页"
                      : source.historyAvailable
                        ? "这一页处理完再翻下一页"
                        : source.lastHistoryAt
                          ? "已读到最早的公开帖子"
                          : source.lastCheckedAt
                            ? "暂无更早的公开帖子"
                            : "首次查新帖后开始翻页"}
                  </span>
                )}
              </div>
            )}
            <p id={recentCollectNoteId} className="telegram-note muted">
              {webSource
                ? "在 Telegram 采集窗口登录并打开频道后，点击「采集窗口帖子」。"
                : source.enabled
                  ? "手动查新帖会立即检查一次，符合条件的资源会自动转存。"
                  : "手动查新帖会更新采集记录，可在列表里逐条转存。"}
            </p>
            {activity.data?.queue && (
              <p className="telegram-note telegram-queue" aria-label="频道转存队列">
                待转存 {activity.data.queue.pending} · 转存中 {activity.data.queue.active} · 待分批 {activity.data.queue.needsBatch}
              </p>
            )}
            {settings.error && <Notice danger>{settings.error}</Notice>}
            {(collectError || source.error) && (
              <QueryError
                error={source.error || collectError}
                loading={reading}
                onRetry={() => void collect()}
              />
            )}
            {source.historyError && (
              <QueryError
                error={source.historyError}
                loading={reading}
                onRetry={() => void collect(true)}
              />
            )}
          </div>
          <TelegramFees
            fees={activity.data?.fees}
            reading={activity.loading}
            unavailable={!!activity.error}
          />
        </div>
      </Panel>
      {showLogs && (
        <TelegramActivityLog
          activity={activity.data}
          loading={activity.loading}
          error={activity.error}
          reload={activity.reload}
        />
      )}
      <TelegramResults
        source={source}
        canTransfer={(item) => item.provider === selectedAccount?.provider}
        submitting={submitting}
        onTransfer={(item) => void transferOne(item)}
        refresh={cycle}
        loadingHistory={reading}
        onHistory={() => void collect(true)}
      />
    </>
  );
}
