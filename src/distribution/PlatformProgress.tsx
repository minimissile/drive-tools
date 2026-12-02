import { ExternalLink, Pause, Play, RefreshCw } from "lucide-react";
import {
  distributionPlatform,
  distributionRequiresManualSubmission,
  type DistributionPlatformSummary,
} from "../../shared/distribution";
import { ipc } from "../api/client";
import { Button, Notice, Panel, Status } from "../ui/primitives";
import { channelStatus } from "./channel-status";
import type { DistributionModel } from "./useDistribution";

export function PlatformProgress({
  item,
  model,
  onReview,
}: {
  item: DistributionPlatformSummary;
  model: DistributionModel;
  onReview(): void;
}) {
  const platform = distributionPlatform(item.platform.id);
  const unavailable = platform.availability === "unavailable";
  const badge = channelStatus(platform, item);
  const waiting = item.run.state === "waiting_verification";
  const assisted = item.platform.submission === "assisted";
  const manual = item.platform.submission === "manual";
  const manualSubmitLabel = item.platform.manualSubmitLabel ?? "开始提交";
  const officialForm = item.platform.submission === "official_form";
  const websiteVerification = !distributionRequiresManualSubmission(item.platform);
  const nextBatch = item.run.state === "waiting_next_batch";
  const running = [
    "scanning",
    "running",
    "pausing",
    "waiting_verification",
  ].includes(item.run.state);
  const unverified = item.platform.format === "unverified";
  const needsPreparation = item.readiness?.status !== "ready";
  const canStart =
    !unavailable && !unverified && !needsPreparation && item.pending > 0 && !running;
  const canResume =
    canStart && item.run.state === "blocked" && item.uncertain > 0;
  const needsAttention =
    unavailable ||
    item.uncertain > 0 ||
    item.failed > 0 ||
    item.blocked > 0 ||
    unverified ||
    item.run.state === "blocked" ||
    (item.readiness && needsPreparation);
  const message = unavailable
    ? "当前已暂停爱搜投稿。可查看分发记录和提交历史。"
    : manual && !running && item.pending > 0
    ? `准备本批后，在官网点击「${manualSubmitLabel}」，盘序会自动保存回执。`
    : waiting
    ? officialForm
      ? item.run.message
      : websiteVerification
        ? "请在官网窗口完成安全验证，官网随后会继续提交。"
        : "请在官网输入验证码并点击“立即提交”。"
    : unverified
      ? "该平台投稿要求待登录确认，暂时无法自动分发。"
      : needsPreparation && item.readiness
        ? item.readiness.message
        : running ||
            nextBatch ||
            (item.run.state === "blocked" && !canResume && !item.uncertain) ||
            (!websiteVerification &&
              ["paused", "completed"].includes(item.run.state))
          ? item.run.message
          : item.uncertain
            ? `有 ${item.uncertain} 条提交结果待核对。${canStart ? "可以继续分发其他链接。" : ""}`
            : item.readiness && !item.pending
              ? item.failed
                ? "部分链接分发失败，可重试失败项。"
                : item.blocked
                  ? "部分分享尚未就绪，请在资源库补全后更新链接。"
                  : item.total
                    ? "当前没有待分发的链接，新增分享后可更新链接。"
                    : "还没有可分发的本人分享，请先在资源库添加分享链接。"
              : item.run.state === "paused"
                ? item.run.message || "已暂停，继续后从上次进度开始。"
                : item.run.state === "completed"
                  ? "本轮分发已结束，收录结果以平台为准。"
                  : item.readiness
                    ? "链接已准备好，可以开始分发。"
                    : "先准备资源库中的分享链接，再开始分发。";
  const percent = item.total
    ? Math.round((item.delivered / item.total) * 100)
    : 0;
  return (
    <Panel className="distribution-progress-panel">
      <div className="distribution-progress-heading">
        <div className="row">
          <h1>{item.platform.name}</h1>
          {badge ? <Status kind={badge.kind}>{badge.label}</Status> : null}
        </div>
        {unavailable ? null : <div className="row">
          {item.platform.loginUrl ? (
            <Button
              quiet
              size="compact"
              disabled={model.busy}
              onClick={() => void model.open("login")}
            >
              登录平台
            </Button>
          ) : null}
          <Button
            quiet
            size="compact"
            disabled={model.busy}
            onClick={() => void model.open()}
          >
            <ExternalLink size={14} />
            前往官网
          </Button>
        </div>}
      </div>
      <div className="distribution-overview">
        <div className="distribution-progress-summary">
          <div className="distribution-progress-caption">
            <strong>
              已提交 {item.delivered.toLocaleString()} /{" "}
              {item.total.toLocaleString()} 条
            </strong>
            <span>{percent}%</span>
          </div>
          <progress
            className="distribution-progress"
            max={Math.max(1, item.total)}
            value={item.delivered}
            aria-label={`${item.platform.name}分发提交进度`}
          />
        </div>
        <dl className="distribution-counts">
          <div>
            <dt>待分发</dt>
            <dd>{item.pending.toLocaleString()}</dd>
          </div>
          <div>
            <dt>等待收录</dt>
            <dd>{(item.submitted + item.processing + item.reviewing).toLocaleString()}</dd>
          </div>
          <div>
            <dt>已收录</dt>
            <dd>{item.published.toLocaleString()}</dd>
          </div>
          <div>
            <dt>需处理</dt>
            <dd>{(item.failed + item.blocked + item.uncertain).toLocaleString()}</dd>
          </div>
        </dl>
      </div>
      {needsAttention || waiting ? (
        <Notice danger={badge?.kind === "danger"} warning>
          <span role="status">{message}</span>
          {item.uncertain > 0 ? (
            <Button quiet size="compact" onClick={onReview}>
              查看待核对记录
            </Button>
          ) : null}
        </Notice>
      ) : message ? (
        <div className="distribution-run-message" role="status">
          {message}
        </div>
      ) : null}
      {running || !unavailable ? <div className="row distribution-actions">
        {running ? (
          <>
            {waiting && !unavailable ? (
              <Button
                primary
                size="compact"
                disabled={model.busy}
                onClick={() => void model.open()}
              >
                {officialForm ? "打开官网窗口" : "打开验证码窗口"}
              </Button>
            ) : null}
            <Button
              size="compact"
              disabled={model.busy || item.run.state === "pausing"}
              onClick={() =>
                void model.run(() =>
                  ipc("distribution.pause", { platformId: item.platform.id }),
                )
              }
            >
              <Pause size={14} />
              {manual ? "暂停准备" : "暂停分发"}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="compact"
              primary={needsPreparation && !unverified}
              disabled={model.busy}
              onClick={() =>
                void model.run(
                  () =>
                    ipc("distribution.prepare", {
                      platformId: item.platform.id,
                    }),
                  "正在准备分享链接。",
                )
              }
            >
              <RefreshCw size={14} />
              {item.readiness ? "更新链接" : "准备链接"}
            </Button>
            {manual ? (
              <>
                <Button
                  size="compact"
                  primary={!needsPreparation}
                  disabled={model.busy || item.pending === 0}
                  onClick={() => void model.run(
                    () => ipc("distribution.fillManualDraft", { platformId: item.platform.id }),
                    (count) => `已准备 ${count} 条，请在官网点击「${manualSubmitLabel}」。`,
                  )}
                >
                  <Play size={14} />
                  准备本批
                </Button>
                <Button
                  size="compact"
                  disabled={model.busy}
                  onClick={() => void model.run(
                    () => ipc("distribution.syncManualResults", { platformId: item.platform.id }),
                    ({ complete, updated, unresolved }) => {
                      if (!complete) return { text: "官网还没有本批的提交回执。", kind: "info" };
                      if (unresolved)
                        return { text: `已登记 ${updated} 条，还有 ${unresolved} 条请在官网核对。`, kind: "warning" };
                      return updated
                        ? `已登记 ${updated} 条提交结果。`
                        : { text: "本批的提交结果已同步。", kind: "info" };
                    },
                  )}
                >
                  同步官网结果
                </Button>
              </>
            ) : <Button
              size="compact"
              primary={!needsPreparation}
              disabled={model.busy || !canStart}
              onClick={() =>
                void model.run(
                  () =>
                    ipc("distribution.start", { platformId: item.platform.id }),
                  assisted || item.platform.manualSubmission ? undefined : "已开始分发。",
                )
              }
            >
              <Play size={14} />
              {nextBatch
                ? "下一批"
                : assisted
                  ? "准备投稿"
                  : item.platform.manualSubmission
                    ? "准备本批"
                  : item.run.state === "paused" || canResume
                    ? "继续分发"
                    : "自动分发"}
            </Button>}
            {!manual && !assisted && !unverified && item.pending > 0 ? (
              <Button
                size="compact"
                disabled={model.busy}
                onClick={() =>
                  void model.run(() =>
                    ipc("distribution.trial", { platformId: item.platform.id }),
                  )
                }
              >
                试分发 1 条
              </Button>
            ) : null}
            {item.failed > 0 ? (
              <Button
                quiet
                size="compact"
                disabled={model.busy}
                onClick={() =>
                  void model.run(
                    () =>
                      ipc("distribution.retry", {
                        platformId: item.platform.id,
                      }),
                    (result) => `已将 ${result.updated} 条失败记录加入待分发。`,
                  )
                }
              >
                重试失败项
              </Button>
            ) : null}
          </>
        )}
      </div> : null}
    </Panel>
  );
}
