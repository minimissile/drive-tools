import { useEffect, useId, useRef, useState } from "react";
import type { ShareBackfillRun } from "../../shared/share-backfill";
import {
  shareBackfillIntervalInput,
  shareBackfillIntervalSeconds,
  shareBackfillMaxIntervalSeconds,
} from "../../shared/share-backfill";
import type { Account } from "../../shared/types";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { formatTime } from "../lib/format";
import { CheckboxField } from "../ui/CheckboxField";
import { Dialog } from "../ui/Dialog";
import { LogWindow } from "../ui/LogWindow";
import { Button, Empty, Field, LoadingState, Notice } from "../ui/primitives";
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
          <Field label="本人夸克账号">
            <Select
              aria-label="本人夸克账号"
              value={accountId}
              onValueChange={onAccountChange}
              items={accounts.map((account) => ({
                value: account.id,
                label: account.alias,
              }))}
            />
          </Field>
          <ShareBackfillAccount
            key={accountId}
            accountId={accountId}
            categories={categories}
            initialCategory={category}
          />
        </>
      ) : (
        <Empty compact title="请先连接并核验夸克账号" />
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
  const [absent, setAbsent] = useState(false);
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
        setAbsent(false);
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

  return (
    <div className="share-backfill-body">
      <ShareBackfillIntervalFields accountId={accountId} />
      {failure ? <Notice danger>{failure}</Notice> : null}
      <QueryError
        error={runError}
        loading={runQuery.loading}
        onRetry={runQuery.reload}
      />
      {!run && runQuery.loading ? (
        <LoadingState compact label="正在读取补录任务…" />
      ) : null}
      {run ? (
        <section className="share-backfill-run" aria-label="补录进度">
          <div className="share-backfill-status" role="status">
            <strong>{statuses[run.status]}</strong>
            <span>
              {run.category || "全部分类"} · 共 {run.total} 项
            </span>
            <span>
              复用 {run.reused} · 新建 {run.created} · 待处理 {run.pending}
              {run.skipped ? ` · 已跳过 ${run.skipped}` : ""}
              {run.failed ? ` · 未完成 ${run.failed}` : ""}
            </span>
          </div>
          {run.current ? <p>当前资源 · {run.current.title}</p> : null}
          {run.nextCreateAt ? (
            <p className="muted">
              最早可再次建链 ·{" "}
              {formatTime(new Date(run.nextCreateAt).toISOString())}
            </p>
          ) : null}
          {run.message ? <p>{run.message}</p> : null}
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
          {!follow ? (
            <Button quiet size="compact" onClick={() => setFollow(true)}>
              查看最新
            </Button>
          ) : null}
          {uncertainItem ? (
            <div className="share-backfill-recovery">
              {uncertainItem.canConfirmAbsent ? (
                <CheckboxField
                  label="我已在夸克官网核实，上次未创建链接"
                  checked={absent}
                  onChange={(event) => setAbsent(event.target.checked)}
                />
              ) : null}
              <div className="row compact">
                <Button
                  disabled={busy}
                  onClick={() =>
                    void perform(() =>
                      ipc("shareBackfill.recheck", { runId: run.id }),
                    )
                  }
                >
                  只读核对
                </Button>
                {uncertainItem.canConfirmAbsent ? (
                  <Button
                    disabled={busy || !absent}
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
              </div>
              {uncertainItem.id ? (
                <p className="muted">跳过后，此资源将退出自动补录。</p>
              ) : null}
            </div>
          ) : run.status !== "completed" ? (
            <div className="row compact">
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
          ) : null}
        </section>
      ) : null}
      {editable && (!runQuery.loading || run) ? (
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
          {preview.loading && !preview.data ? (
            <LoadingState compact label="正在统计待补录资源…" />
          ) : null}
          {preview.data ? (
            <>
              <p>
                已有分享 {preview.data.existing} 项 · 待匹配或建链{" "}
                {preview.data.pending} 项 · 待核验文件{" "}
                {preview.data.unavailable} 项
                {preview.data.skipped
                  ? ` · 已跳过 ${preview.data.skipped} 项`
                  : ""}
              </p>
              {preview.data.pending ? (
                <>
                  <p className="muted">
                    优先复用本人分享。需要新建时，同账号逐条处理。
                  </p>
                  <CheckboxField
                    label="我确认有权分享本批资源"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  <Button
                    primary
                    disabled={busy || preview.loading || !confirmed}
                    onClick={() =>
                      void perform(() =>
                        ipc("shareBackfill.start", {
                          ...scope,
                          confirmed: true,
                        }),
                      )
                    }
                  >
                    开始补录
                  </Button>
                </>
              ) : (
                <Empty compact title="该范围暂无待补录资源" />
              )}
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function ShareBackfillIntervalFields({ accountId }: { accountId: string }) {
  const helpId = useId();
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
  const values = draft ?? { min: String(current.min), max: String(current.max) };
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
    <form
      className="share-backfill-interval"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset
        className="share-backfill-interval-fields"
        aria-describedby={helpId}
      >
        <legend>随机等待</legend>
        <div className="share-backfill-interval-row">
          {(["min", "max"] as const).map((field) => (
            <Field key={field} label={field === "min" ? "最短（秒）" : "最长（秒）"}>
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
          <Button type="submit" disabled={disabled || !changed || !parsed.success}>
            {saving ? "正在保存…" : "保存等待设置"}
          </Button>
        </div>
        <p
          id={helpId}
          className={validation ? "share-backfill-interval-error" : "muted"}
          aria-live="polite"
        >
          {validation || `${saved ? "已保存。 " : ""}用于新建分享之间的等待，两个值相同即为固定等待。`}
        </p>
      </fieldset>
      <QueryError
        error={queryError}
        loading={interval.loading}
        onRetry={interval.reload}
      />
      {failure ? <Notice danger>{failure}</Notice> : null}
    </form>
  );
}
