import { aiPurposeConfigured } from "../../shared/ai-providers";
import type { OperationRun } from "../../shared/zhidao";
import { useState } from "react";
import { operationLabels, zhidaoAccountLabel } from "../../shared/zhidao";
import { templateUsesAi } from "../../shared/zhidao-generation";
import {
  zhidaoAnswerLanguage,
  zhidaoAnswerLanguageLabels,
} from "../../shared/zhidao-answer-language";
import { useAppData, useAppNavigation } from "../state";
import { useIpcQuery } from "../api/useIpcQuery";
import { Dialog } from "../ui/Dialog";
import { Button, Notice } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { useOperationAction } from "./hooks";
import "./operation-dialogs.css";

export function ResumeRunDialog({
  run,
  onClose,
  onResumed,
}: {
  run: OperationRun;
  onClose(): void;
  onResumed(): void;
}) {
  const action = useOperationAction();
  const [haisouApiConfirmed, setHaisouApiConfirmed] = useState(false);
  const apiCollection = run.kind === "collect" && run.config.haisouApi === true;
  const collectionSettings = useIpcQuery("zhidao.settings", undefined, {
    enabled: apiCollection,
  });
  const { data } = useAppData();
  const { openSettings, navigate } = useAppNavigation();
  const accountId =
    typeof run.config.accountId === "string" ? run.config.accountId : "";
  const accounts = useIpcQuery("zhidao.accounts", undefined, {
    enabled: !!accountId,
  });
  const account = accounts.data?.find((entry) => entry.id === accountId);
  const missingAccount = !!accountId && !!accounts.data && !account;
  const aiIssue =
    run.kind !== "answer" &&
    !(run.kind === "template" && templateUsesAi(run.config))
      ? ""
      : !aiPurposeConfigured(data!.settings, "copy")
        ? "请先保存当前文案服务商的 API Key，再继续任务。"
        : !data!.settings.aiModels.copy
          ? "请先选择文案创作模型并保存设置，再继续任务。"
          : "";
  const automatic = run.kind === "answer" && run.config.mode === "auto";
  const language = zhidaoAnswerLanguage.safeParse(
    run.config.language ?? "mandarin",
  );
  const webCollection =
    run.kind === "collect" &&
    (run.config.haisou === true || run.config.pansoo === true);
  return (
    <Dialog
      title={
        run.kind === "answer"
          ? "继续答题任务"
          : run.kind === "publish"
            ? "继续发布任务"
            : `继续${operationLabels[run.kind]}任务`
      }
      onClose={onClose}
      busy={!!action.pending}
      footer={
        <>
          <Button disabled={!!action.pending} onClick={onClose}>
            取消
          </Button>
          <Button
            primary
            disabled={
              !!action.pending ||
              !!aiIssue ||
              missingAccount ||
              (apiCollection &&
                (!haisouApiConfirmed ||
                  !collectionSettings.data?.haisouApiConfigured ||
                  !!collectionSettings.error)) ||
              (!!accountId && (!accounts.data || !!accounts.error))
            }
            onClick={() =>
              void action.run(
                "zhidao.resume",
                {
                  id: run.id,
                  authorized: true,
                  haisouApiConfirmed: apiCollection && haisouApiConfirmed,
                },
                () => {
                  onClose();
                  onResumed();
                },
                "任务已继续",
              )
            }
          >
            {action.pending ? "正在继续…" : "继续任务"}
          </Button>
        </>
      }
    >
      <dl className="operation-resume-summary">
        <div className="operation-summary-title">
          <dt>任务</dt>
          <dd>{run.title}</dd>
        </div>
        {accountId ? (
          <div>
            <dt>账号</dt>
            <dd>
              {account
                ? zhidaoAccountLabel(account)
                : missingAccount
                  ? "原账号已移除"
                  : accounts.error
                    ? "账号暂未读取"
                    : "正在读取账号…"}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>{automatic ? "已提交" : "已完成"}</dt>
          <dd>
            {run.done} / {run.total}
          </dd>
        </div>
        {automatic && typeof run.config.style === "string" ? (
          <div>
            <dt>回答风格</dt>
            <dd>{run.config.style}</dd>
          </div>
        ) : null}
        {run.kind === "answer" ? (
          <div>
            <dt>回答语言</dt>
            <dd>
              {language.success
                ? zhidaoAnswerLanguageLabels[language.data]
                : "语言配置无效"}
            </dd>
          </div>
        ) : null}
      </dl>
      <QueryError
        error={accounts.error}
        loading={accounts.loading}
        onRetry={accounts.reload}
      />
      {missingAccount ? (
        <Notice warning>
          请先在账号管理中恢复任务绑定的账号，再继续此任务。
          <Button
            quiet
            onClick={() => {
              onClose();
              navigate("zhidao-accounts");
            }}
          >
            管理知道账号
          </Button>
        </Notice>
      ) : null}
      {aiIssue ? (
        <Notice warning>
          {aiIssue}
          <Button
            quiet
            onClick={() => {
              onClose();
              openSettings("ai");
            }}
          >
            配置 AI 连接与模型
          </Button>
        </Notice>
      ) : null}
      <Notice>
        {apiCollection
          ? "继续海搜 API 采集可能消耗新的 iDataRiver 积分。已保存的成功页面会复用；上次未取得完整结果的请求可能已扣费，继续前请核对平台调用记录。"
          : webCollection
            ? "将从保存的网页采集进度继续，复用已读取的搜索页。原站要求登录、安全验证或提示请求频繁时，请先在原站处理或稍后继续。"
            : run.kind === "publish"
              ? "将从已保存进度继续上传到绑定账号。已提交批次不会重传；结果未知的批次需先核对，本操作不会调用 AI 生成内容。"
              : automatic
                ? "将从已保存进度继续，可能产生新的 AI 费用并向绑定账号提交内容。已提交记录会保留，结果未知的条目需先人工核对。"
                : run.kind === "template" && !templateUsesAi(run.config)
                  ? "将跳过已生成的问答，仅整理未完成的资料。不调用AI，也不会自动上传。"
                  : run.kind === "answer" || run.kind === "template"
                    ? "将从已保存进度继续生成，可能产生新的 AI 费用。已生成的结果会保留。"
                    : "将从已保存进度继续。已有结果会保留，已授权的 AI 操作可能产生新的费用。"}
      </Notice>
      {apiCollection ? (
        <>
          <QueryError
            error={collectionSettings.error}
            loading={collectionSettings.loading}
            onRetry={collectionSettings.reload}
          />
          {collectionSettings.data &&
          !collectionSettings.data.haisouApiConfigured ? (
            <Notice warning>
              请先返回资源采集页面保存海搜 API Key，再继续任务。
            </Notice>
          ) : null}
          <label className="check">
            <input
              type="checkbox"
              checked={haisouApiConfirmed}
              disabled={
                !!action.pending ||
                !collectionSettings.data?.haisouApiConfigured
              }
              onChange={(event) => setHaisouApiConfirmed(event.target.checked)}
            />
            我已核对调用记录，同意本次继续使用海搜 API
          </label>
        </>
      ) : null}
    </Dialog>
  );
}
