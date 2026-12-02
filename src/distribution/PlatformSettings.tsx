import { useId, useState } from "react";
import {
  distributionDefaultRunSettings,
  distributionBatchSize,
  distributionMaxWaitSeconds,
  distributionRequiresManualSubmission,
  distributionRunSettingsInput,
  qqqDefaultBatchSize,
  qqqSubmissionMode,
  type DistributionPlatformSummary,
  type DistributionRunSettings,
} from "../../shared/distribution";
import { ipc } from "../api/client";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { Button, Field, Notice, Panel } from "../ui/primitives";
import { Switch } from "../ui/Switch";
import { Select } from "../ui/Select";
import type { DistributionModel } from "./useDistribution";

const toDraft = (settings: DistributionRunSettings) => ({
  headed: settings.headed,
  submissionMode: qqqSubmissionMode(settings),
  maxLinks: settings.maxLinks?.toString() ?? "",
  minWait: settings.wait?.minSeconds.toString() ?? "",
  maxWait: settings.wait?.maxSeconds.toString() ?? "",
});

export function PlatformSettings({
  item,
  workspace,
  model,
}: {
  item: DistributionPlatformSummary;
  workspace: string;
  model: DistributionModel;
}) {
  const { platform } = item;
  const isQqq = platform.id === "qqq";
  const manualDraft = platform.submission === "manual";
  const manualSubmission = manualDraft || platform.manualSubmission === true;
  const defaultBatchSize = distributionBatchSize(platform);
  const batchLimit = distributionBatchSize(platform, Infinity);
  const requiresWindow = distributionRequiresManualSubmission(platform);
  const usesApi = platform.submission === "api";
  const settings = item.settings ?? distributionDefaultRunSettings(platform.id);
  const saved = toDraft(settings);
  const [error, setError] = useState("");
  const browserLabel = useId();
  const browserHelp = useId();
  const waitHelp = useId();
  const draft = useLocalDraft(
    `distribution:run-settings:v1:${workspace}:${platform.id}`,
    saved,
    (value) => {
      const fields = value as Partial<typeof saved> | null;
      return {
        headed:
          requiresWindow ||
          (typeof fields?.headed === "boolean" ? fields.headed : saved.headed),
        submissionMode:
          fields?.submissionMode === "single" ||
          fields?.submissionMode === "batch"
            ? fields.submissionMode
            : saved.submissionMode,
        maxLinks:
          typeof fields?.maxLinks === "string"
            ? fields.maxLinks
            : saved.maxLinks,
        minWait:
          typeof fields?.minWait === "string" ? fields.minWait : saved.minWait,
        maxWait:
          typeof fields?.maxWait === "string" ? fields.maxWait : saved.maxWait,
      };
    },
  );
  const { headed, submissionMode, maxLinks, minWait, maxWait } = draft.value;
  const edited =
    headed !== saved.headed ||
    (isQqq && submissionMode !== saved.submissionMode) ||
    maxLinks !== saved.maxLinks ||
    (!manualSubmission &&
      (minWait !== saved.minWait || maxWait !== saved.maxWait));
  const update = (patch: Partial<typeof saved>) => {
    setError("");
    draft.update(patch);
  };
  if (platform.format === "unverified")
    return (
      <Panel>
        <p className="muted">投稿规则核实后可配置自动分发。</p>
      </Panel>
    );

  return (
    <Panel>
      <form
        className="distribution-run-settings"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!edited || model.busy) return;
          if (!manualSubmission && (minWait === "") !== (maxWait === "")) {
            setError("请同时填写最短和最长等待，或都留空使用默认值。");
            return;
          }
          if (maxLinks !== "" && Number(maxLinks) > batchLimit) {
            setError(`每次官网提交最多 ${batchLimit} 条链接。`);
            return;
          }
          const parsed = distributionRunSettingsInput.safeParse({
            headed: requiresWindow || headed,
            ...(isQqq ? { submissionMode } : {}),
            maxLinks: maxLinks === "" ? null : Number(maxLinks),
            wait: manualSubmission
              ? settings.wait
              : minWait === ""
                ? null
                : { minSeconds: Number(minWait), maxSeconds: Number(maxWait) },
          });
          if (!parsed.success) {
            const issue = parsed.error.issues[0];
            setError(
              issue.path[0] === "maxLinks"
                ? "提交链接数请输入正整数，或留空使用默认值。"
                : issue.path.length === 1
                  ? issue.message
                  : "等待时间请输入有效的非负整数秒。",
            );
            return;
          }
          void model
            .run(
              () =>
                ipc("distribution.configureRun", {
                  platformId: platform.id,
                  settings: parsed.data,
                }),
              "分发设置已保存",
            )
            .then((settings) => {
              if (settings) draft.reset(toDraft(settings));
            });
        }}
      >
        {!manualDraft ? <div className="distribution-setting-switch">
          <div>
            <strong id={browserLabel}>显示官网窗口</strong>
            <p className="muted" id={browserHelp}>
              {usesApi
                ? "通过官网投稿接口提交，无需打开窗口。"
                : requiresWindow
                  ? "需要在官网完成投稿，窗口始终开启。"
                  : isQqq
                    ? "开启后可观看分发过程，关闭后在后台投稿。"
                    : "开启后可观看分发过程。后台分发时，官网需要人工验证仍会打开窗口。"}
            </p>
          </div>
          <Switch
            aria-labelledby={browserLabel}
            aria-describedby={browserHelp}
            checked={!usesApi && (requiresWindow || headed)}
            disabled={usesApi || requiresWindow || model.busy}
            onCheckedChange={(headed) => update({ headed })}
          />
        </div> : null}
        <div className="distribution-setting-options">
          <div className="distribution-batch-options">
            {isQqq ? (
              <Field label="投稿方式">
                <Select
                  className="distribution-link-limit"
                  value={submissionMode}
                  items={[
                    { value: "single", label: "单条投稿" },
                    { value: "batch", label: "批量投稿" },
                  ]}
                  onValueChange={(value) =>
                    update({
                      submissionMode: value === "batch" ? "batch" : "single",
                    })
                  }
                />
              </Field>
            ) : null}
            {!isQqq || submissionMode === "batch" ? (
              <Field
                label="每次官网提交的链接数"
                hint={
                  isQqq
                    ? `同分类的链接会合为一批，每批最多 ${batchLimit} 条，留空默认 ${qqqDefaultBatchSize} 条。`
                    : manualDraft
                      ? `盘序默认每批准备 ${defaultBatchSize} 条。`
                      : batchLimit > 1
                      ? `每批最多 ${batchLimit} 条，留空默认 ${defaultBatchSize} 条。`
                      : "此平台每次只提交 1 条。"
                }
              >
                <input
                  className="distribution-link-limit"
                  type="number"
                  min={1}
                  max={batchLimit}
                  step={1}
                  value={batchLimit === 1 ? "1" : maxLinks}
                  readOnly={batchLimit === 1}
                  placeholder={String(
                    isQqq ? qqqDefaultBatchSize : defaultBatchSize,
                  )}
                  onChange={(event) => update({ maxLinks: event.target.value })}
                />
              </Field>
            ) : null}
          </div>
          {!manualSubmission ? (
            <fieldset
              className="distribution-wait-range"
              aria-describedby={waitHelp}
            >
              <legend>随机等待</legend>
              <p className="muted" id={waitHelp}>
                {requiresWindow
                  ? "用于自动重试。留空默认等待 1–3 秒。"
                  : isQqq
                    ? "用于两次投稿之间，留空默认等待 5 秒。"
                    : "用于下一次提交或自动重试。留空时，提交间隔为 5 秒，服务器错误重试等 1–3 秒。"}
              </p>
              <div className="field-pair distribution-wait-inputs">
                <Field label="最短（秒）">
                  <input
                    type="number"
                    min={0}
                    max={distributionMaxWaitSeconds}
                    step={1}
                    value={minWait}
                    placeholder={requiresWindow ? "1" : "5"}
                    onChange={(event) => update({ minWait: event.target.value })}
                  />
                </Field>
                <Field label="最长（秒）">
                  <input
                    type="number"
                    min={0}
                    max={distributionMaxWaitSeconds}
                    step={1}
                    value={maxWait}
                    placeholder={requiresWindow ? "3" : "5"}
                    onChange={(event) => update({ maxWait: event.target.value })}
                  />
                </Field>
              </div>
            </fieldset>
          ) : null}
        </div>
        {error ? (
          <Notice danger>
            <span role="alert">{error}</span>
          </Notice>
        ) : null}
        {draft.error ? <Notice warning>{draft.error}</Notice> : null}
        <div className="row distribution-settings-actions">
          <Button primary type="submit" disabled={!edited || model.busy}>
            保存设置
          </Button>
          <span className="muted">从下一次开始分发时生效</span>
        </div>
      </form>
    </Panel>
  );
}
