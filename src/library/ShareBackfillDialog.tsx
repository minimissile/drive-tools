import { useEffect, useId, useRef, useState } from "react";
import type { ShareBackfillRun } from "../../shared/share-backfill";
import {
  shareBackfillIntervalInput,
  shareBackfillIntervalSeconds,
  shareBackfillMaxIntervalSeconds,
} from "../../shared/share-backfill";
import type { Account } from "../../shared/types";
import { providerDriveName } from "../../shared/providers";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { formatTime } from "../lib/format";
import { CheckboxField } from "../ui/CheckboxField";
import { Dialog } from "../ui/Dialog";
import { LogWindow } from "../ui/LogWindow";
import {
  Button,
  Empty,
  Field,
  LoadingState,
  Notice,
  Status,
} from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Select } from "../ui/Select";

const statuses: Record<ShareBackfillRun["status"], string> = {
  running: "补录中",
  pausing: "正在暂停",
  paused: "已暂停",
  blocked: "待核对",
  completed: "本批已结束",
};

export function ShareBackfillDialog({
  accounts,
  accountId,
  onAccountChange,
  categories,
  category,
  onClose,
}: {
  accounts: Account[];
  accountId: string;
  onAccountChange(id: string): void;
  categories: string[];
  category: string;
  onClose(): void;
}) {
  return (
    <Dialog
      title="批量补录分享"
      className="share-backfill-dialog"
      onClose={onClose}
    >
      {accounts.length ? (
        <>
          <div className="share-backfill-account-picker">
            <Field label="本人网盘账号">
              <Select
                aria-label="本人网盘账号"
                value={accountId}
                onValueChange={onAccountChange}
                items={accounts.map((account) => ({
                  value: account.id,
                  label: `${providerDriveName(account.provider)} · ${account.alias}`,
                }))}
              />
            </Field>
          </div>
          <ShareBackfillAccount
            key={accountId}
            accountId={accountId}
            categories={categories}
            initialCategory={category}
          />
        </>
      ) : (
        <Empty compact title="请先连接并核验网盘账号" />
      )}
    </Dialog>
  );
}

function ShareBackfillAccount({
  accountId,
  categories,
  initialCategory,
}: {
  accountId: string;
  categories: string[];
  initialCategory: string;
}) {
  const [category, setCategory] = useState(initialCategory);
  const [confirmed, setConfirmed] = useState(false);
  const [follow, setFollow] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const runQuery = useIpcQuery(
    "shareBackfill.run",
    { accountId },
    { keepPrevious: true },
  );
  const run = runQuery.data;
  const editable = !runQuery.error && (!run || run.status === "completed");
  const scope = {
    accountId,
    category: category === "all" ? undefined : category,
  };
  const preview = useIpcQuery("shareBackfill.preview", scope, {
    enabled: editable && (!runQuery.loading || !!run),
  });
  const perform = async (action: () => Promise<ShareBackfillRun>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailure("");
    try {
      const result = await action();
      if (mounted.current) {
        runQuery.setData(result);
        setConfirmed(false);
      }
    } catch (error) {
      if (mounted.current)
        setFailure(
          error instanceof Error ? error.message : "操作未完成，请重试。",
        );
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const runError =
    runQuery.error === "不支持此操作。"
      ? "应用后端更新后可使用批量补录分享。"
      : runQuery.error;
  const uncertainItem =
    run?.current?.state === "uncertain" ? run.current : null;

  const showSetup = editable && (!runQuery.loading || !!run);
  const totals = preview.data;
  const showStart = showSetup && !!totals?.pending;

  return (
    <>
      <div className="share-backfill-body">
        <div className="share-backfill-settings">
          <ShareBackfillIntervalFields
            accountId={accountId}
            defaultExpanded={showSetup || !run}
          />
          {failure ? <Notice danger>{failure}</Notice> : null}
          <QueryError
            error={runError}
            loading={runQuery.loading}
            onRetry={runQuery.reload}
          />
          {!run && runQuery.loading ? (
            <LoadingState compact label="正在读取补录任务…" />
          ) : null}
          {showSetup ? (
            <section className="share-backfill-setup" aria-label="补录范围">
              <Field label="补录范围">
                <Select
                  aria-label="补录范围"
                  value={category}
                  onValueChange={(value) => {
                    setCategory(value);
                    setConfirmed(false);
                  }}
                  items={[
                    { value: "all", label: "该账号的全部分类" },
                    ...categories.map((label) => ({ value: label, label })),
                  ]}
                />
              </Field>
              <QueryError
                error={preview.error}
                loading={preview.loading}
                onRetry={preview.reload}
              />
              {preview.loading && !totals ? (
                <LoadingState compact label="正在统计待补录资源…" />
              ) : null}
              {totals ? (
                <>
                  <dl className="share-backfill-totals">
                    <div>
                      <dt>已有分享</dt>
                      <dd>{totals.existing} 项</dd>
                    </div>
                    <div>
                      <dt>待匹配或建链</dt>
                      <dd>{totals.pending} 项</dd>
                    </div>
                    <div>
                      <dt>待核验文件</dt>
                      <dd>{totals.unavailable} 项</dd>
                    </div>
                    {totals.skipped ? (
                      <div>
                        <dt>已跳过</dt>
                        <dd>{totals.skipped} 项</dd>
                      </div>
                    ) : null}
                  </dl>
                  {totals.pending ? (
                    <p className="muted">
                      优先复用本人分享。需要新建时，同账号逐条处理。
                    </p>
                  ) : (
                    <Empty compact title="该范围暂无待补录资源" />
                  )}
                </>
              ) : null}
            </section>
          ) : null}
        </div>
        {run ? (
          <section className="share-backfill-run" aria-label="补录进度">
            <div className="share-backfill-run-summary">
              <div className="share-backfill-status">
                <div>
                  <Status
                    kind={
                      run.status === "blocked"
                        ? "warning"
                        : run.status === "completed"
                          ? "good"
                          : "normal"
                    }
                  >
                    {statuses[run.status]}
                  </Status>
                  <span>
                    {run.category || "全部分类"} · 共 {run.total} 项
                  </span>
                  {run.logs.length ? (
                    <Button
                      quiet
                      size="compact"
                      disabled={follow}
                      onClick={() => setFollow(true)}
                    >
                      查看最新
                    </Button>
                  ) : null}
                </div>
                <span role="status">
                  复用 {run.reused} · 新建 {run.created} · 待处理 {run.pending}
                  {run.skipped ? ` · 已跳过 ${run.skipped}` : ""}
                  {run.failed ? ` · 未完成 ${run.failed}` : ""}
                </span>
              </div>
              {run.current ? (
                <p className="share-backfill-current" title={run.current.title}>
                  当前资源 · <strong>{run.current.title}</strong>
                </p>
              ) : null}
              {run.nextCreateAt ? (
                <p className="muted">
                  最早可再次建链 ·{" "}
                  {formatTime(new Date(run.nextCreateAt).toISOString())}
                </p>
              ) : null}
              {run.message ? (
                <p className="share-backfill-summary-text" title={run.message}>
                  {run.message}
                </p>
              ) : null}
            </div>
            {run.logs.length ? (
              <LogWindow
                items={run.logs}
                label="分享补录日志"
                newestFirst
                simple
                follow={follow}
                onFollowChange={setFollow}
              />
            ) : null}
          </section>
        ) : null}
      </div>
      <div className="share-backfill-actions">
        {run && uncertainItem ? (
          <>
            <div className="share-backfill-action-help">
              {uncertainItem.canConfirmAbsent ? (
                <p className="muted">
                  在网盘官网确认上次未创建后，再点击「确认未建链」。
                </p>
              ) : null}
              {uncertainItem.id ? (
                <p className="muted">跳过后，此资源将退出自动补录。</p>
              ) : null}
            </div>
            <div className="share-backfill-action-buttons">
              {uncertainItem.id ? (
                <Button
                  quiet
                  disabled={busy}
                  onClick={() =>
                    void perform(() =>
                      ipc("shareBackfill.skip", {
                        runId: run.id,
                        itemId: uncertainItem.id,
                      }),
                    )
                  }
                >
                  跳过此资源
                </Button>
              ) : null}
              {uncertainItem.canConfirmAbsent ? (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void perform(() =>
                      ipc("shareBackfill.confirmAbsent", {
                        runId: run.id,
                        confirmed: true,
                      }),
                    )
                  }
                >
                  确认未建链
                </Button>
              ) : null}
              <Button
                primary
                disabled={busy}
                onClick={() =>
                  void perform(() =>
                    ipc("shareBackfill.recheck", { runId: run.id }),
                  )
                }
              >
                只读核对
              </Button>
            </div>
          </>
        ) : run && run.status !== "completed" ? (
          <div className="share-backfill-action-buttons">
            {run.status === "running" || run.status === "pausing" ? (
              <Button
                disabled={busy || run.status === "pausing"}
                onClick={() =>
                  void perform(() =>
                    ipc("shareBackfill.pause", { runId: run.id }),
                  )
                }
              >
                暂停补录
              </Button>
            ) : (
              <Button
                primary
                disabled={busy || !!runError}
                onClick={() =>
                  void perform(() =>
                    ipc("shareBackfill.resume", { runId: run.id }),
                  )
                }
              >
                继续补录
              </Button>
            )}
          </div>
        ) : showStart ? (
          <>
            <CheckboxField
              label="我确认有权分享本批资源"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <div className="share-backfill-action-buttons">
              <Button
                primary
                disabled={busy || preview.loading || !confirmed}
                onClick={() =>
                  void perform(() =>
                    ipc("shareBackfill.start", { ...scope, confirmed: true }),
                  )
                }
              >
                开始补录
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}

function ShareBackfillIntervalFields({
  accountId,
  defaultExpanded,
}: {
  accountId: string;
  defaultExpanded: boolean;
}) {
  const helpId = useId();
  const labelId = useId();
  const interval = useIpcQuery(
    "shareBackfill.interval",
    { accountId },
    { keepPrevious: true },
  );
  const [draft, setDraft] = useState<{ min: string; max: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState("");
  const current = interval.data ?? shareBackfillIntervalSeconds;
  const values = draft ?? {
    min: String(current.min),
    max: String(current.max),
  };
  const parsed = shareBackfillIntervalInput.safeParse({
    min: values.min ? Number(values.min) : NaN,
    max: values.max ? Number(values.max) : NaN,
  });
  const changed =
    values.min !== String(current.min) || values.max !== String(current.max);
  const disabled = !interval.data || saving;
  const validation =
    draft && !parsed.success ? parsed.error.issues[0]?.message : "";
  const queryError =
    interval.error === "不支持此操作。"
      ? "应用后端更新后可保存等待时间。"
      : interval.error;

  const update = (field: "min" | "max", value: string) => {
    setDraft({ ...values, [field]: value });
    setSaved(false);
    setFailure("");
  };
  const save = async () => {
    if (disabled || !changed || !parsed.success) return;
    setSaving(true);
    setFailure("");
    try {
      interval.setData(
        await ipc("shareBackfill.saveInterval", {
          accountId,
          interval: parsed.data,
        }),
      );
      setDraft(null);
      setSaved(true);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="share-backfill-interval" open={defaultExpanded}>
      <summary id={labelId}>
        随机等待
        {interval.data ? (
          <span>
            {current.min === current.max
              ? current.min
              : `${current.min}–${current.max}`}{" "}
            秒
          </span>
        ) : null}
      </summary>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset
          className="share-backfill-interval-fields"
          aria-describedby={helpId}
          aria-labelledby={labelId}
        >
          <div className="share-backfill-interval-row">
            {(["min", "max"] as const).map((field) => (
              <Field
                key={field}
                label={field === "min" ? "最短（秒）" : "最长（秒）"}
              >
                <input
                  type="number"
                  min={0}
                  max={shareBackfillMaxIntervalSeconds}
                  step={1}
                  value={values[field]}
                  disabled={disabled}
                  aria-invalid={!!validation}
                  aria-describedby={helpId}
                  onChange={(event) => update(field, event.target.value)}
                />
              </Field>
            ))}
            <Button
              type="submit"
              disabled={disabled || !changed || !parsed.success}
            >
              {saving ? "正在保存…" : "保存等待设置"}
            </Button>
          </div>
          <p
            id={helpId}
            className={validation ? "share-backfill-interval-error" : "muted"}
            aria-live="polite"
          >
            {validation ||
              `${saved ? "已保存。 " : ""}用于新建分享之间的等待，两个值相同即为固定等待。`}
          </p>
        </fieldset>
        <QueryError
          error={queryError}
          loading={interval.loading}
          onRetry={interval.reload}
        />
        {failure ? <Notice danger>{failure}</Notice> : null}
      </form>
    </details>
  );
}
