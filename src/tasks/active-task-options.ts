import type { Job } from "../../shared/types";
import type { DiscoverySummary } from "../../shared/baidu-discovery";
import type { TiebaDiscoveryTask } from "../../shared/tieba-resource-discovery";
import type { TelegramActiveTask } from "../../shared/telegram-resources";
import {
  tiebaAnalysisPage,
  tiebaAnalysisTitle,
} from "../../shared/workbench-windows";
import { operationLabels, type OperationRun } from "../../shared/zhidao";
import { stageName } from "../resources/labels";
import { operationPage } from "../zhidao/navigation";
import type { Page } from "../state";
import type { TaskFocus } from "./TaskFocus";

const tiebaTaskLabels: Record<TiebaDiscoveryTask["kind"], string> = {
  survey: "资源巡查",
  expand: "扩散扫描",
  history: "老帖扫描",
  resourceCheck: "资源线索核验",
  refresh: "帖子核对",
};

interface ActiveTaskOption {
  value: string;
  label: string;
  page: Page;
  focus?: TaskFocus;
}

const telegramPhaseLabels: Record<TelegramActiveTask["phase"], string> = {
  collecting: "正在采集",
  queued: "待转存",
  transferring: "正在转存",
  sharing: "正在建分享",
  classifying: "分类处理中",
};

export function telegramTaskStatus(task: TelegramActiveTask) {
  return task.phase === "queued"
    ? `待转存 ${task.pending} 条`
    : telegramPhaseLabels[task.phase];
}

export function activeTaskOptions(
  runs: Omit<OperationRun, "config">[],
  jobs: Job[],
  discovery: DiscoverySummary[] = [],
  tiebaTasks: TiebaDiscoveryTask[] = [],
  telegramTasks: TelegramActiveTask[] = [],
): ActiveTaskOption[] {
  const telegramJobIds = new Set(telegramTasks.flatMap(({ jobIds }) => jobIds));
  return [
    ...telegramTasks.map<ActiveTaskOption>((task) => ({
      value: `telegram:${task.channel}`,
      label: `电报采集 · ${task.title} · ${telegramTaskStatus(task)}`,
      page: "telegram-resources",
      focus: { id: task.channel, kind: "telegram" },
    })),
    ...tiebaTasks.map<ActiveTaskOption>(({ kind, forum, page }) => ({
      value: `tieba-discovery:${kind}`,
      label: [
        tiebaAnalysisTitle,
        tiebaTaskLabels[kind],
        forum && `「${forum}」`,
        page !== undefined && `第 ${page} 页`,
      ]
        .filter(Boolean)
        .join(" · "),
      page: tiebaAnalysisPage,
    })),
    ...discovery
      .filter((run) => run.status === "running")
      .map((run) => ({
        value: `baidu-discovery:${run.id}`,
        label: `百度批量扩词 · ${run.input.seeds[0]} · ${run.completedCount}/${run.queryCount}`,
        page: "baidu-discovery" as Page,
        focus: { id: run.id, kind: "baidu-discovery" } as TaskFocus,
      })),
    ...runs
      .filter((run) => run.status === "running")
      .map((run) => ({
        value: `operation:${run.id}`,
        label: `${run.kind === "answer" ? "百度知道答题" : run.kind === "publish" ? "百度知道上传内容" : operationLabels[run.kind]} · ${run.title} · ${run.done}/${run.total || "…"}`,
        page: operationPage[run.kind] as Page,
        focus: { id: run.id, kind: run.kind } as TaskFocus,
      })),
    ...jobs
      .filter((job) =>
        !telegramJobIds.has(job.id) && [
          "queued",
          "preflight",
          "transferring",
          "verifying",
          "sharing",
          "archiving",
        ].includes(job.stage),
      )
      .map((job) => ({
        value: `job:${job.id}`,
        label: `网盘任务 · ${job.title} · ${stageName(job.stage)}`,
        page: "tasks" as Page,
        focus: { id: job.id, kind: "job" } as TaskFocus,
      })),
  ];
}
