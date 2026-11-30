import { z } from "zod";
import type { CollectionResultSummary } from "./resource-collection";
import { answerStyle } from "./answer-styles";
import { zhidaoAnswerLanguage } from "./zhidao-answer-language";
import {
  generationResource,
  generationRules,
  generationResourceKey,
} from "./zhidao-generation";
import {
  zhidaoPublishLimit,
  zhidaoTaskNameLimit,
  type ZhidaoPublishingRights,
} from "./zhidao-publishing";

export const miningCategories = [
  "小说",
  "电影",
  "电视剧",
  "综艺",
  "动漫",
  "短剧",
  "游戏",
  "软件",
] as const;
export const operationKinds = [
  "mine",
  "collect",
  "answer",
  "template",
  "publish",
] as const;
export type OperationKind = (typeof operationKinds)[number];
export type OperationStatus =
  "draft" | "running" | "paused" | "completed" | "failed";
export const operationLabels: Record<OperationKind, string> = {
  mine: "热门挖词",
  collect: "资源采集",
  answer: "智能问答",
  template: "问答模板",
  publish: "发布任务",
};
export interface ZhidaoAccount {
  id: string;
  alias: string;
  uid: string;
  nickname: string;
  status: "disconnected" | "connected" | "expired";
  bulkPermission: boolean | null;
  publishingRights?: ZhidaoPublishingRights | null;
  checkedAt: string | null;
  message: string;
}
export function zhidaoAccountName(
  account: Pick<ZhidaoAccount, "nickname" | "alias">,
) {
  return account.nickname.trim() || account.alias.trim() || "未命名账号";
}
export function zhidaoAccountLabel(
  account: Pick<ZhidaoAccount, "nickname" | "alias">,
) {
  const name = zhidaoAccountName(account);
  return account.alias.trim() && account.alias.trim() !== name
    ? `${name} · ${account.alias.trim()}`
    : name;
}
export interface OperationRun {
  id: string;
  kind: OperationKind;
  title: string;
  status: OperationStatus;
  config: Record<string, unknown>;
  total: number;
  done: number;
  message: string;
  createdAt: string;
  updatedAt: string;
}
export type ItemStatus =
  "pending" | "ready" | "failed" | "submitted" | "uncertain" | "skipped";
export interface OperationItem {
  workflowSource?: { recordId: string; rowId: string; linkType?: import("./zhidao-workflow").PublishingLinkType; linkRevision?: string };
  id: string;
  runId: string;
  key: string;
  name: string;
  link: string;
  code: string;
  sourceUrl: string;
  sourceName: string;
  question: string;
  answer: string;
  questionId: string;
  questionBase?: number;
  questionCategory?: "emotion" | "general" | "education";
  answerId: string;
  taskId: string;
  uploadBatchId?: string;
  uploadBatchSize?: number;
  copyId: string;
  shareVersion: number;
  /** Standalone question share; never replaces the resource copy's library link. */
  independentShare?: {
    copyId: string;
    operationId: string;
    state: "pending" | "ready" | "failed" | "uncertain";
    linkConflict?: boolean;
  };
  reviewed: boolean;
  status: ItemStatus;
  message: string;
  backups: { name: string; link: string; code: string }[];
  evidence: string;
  createdAt: string;
}
export interface OperationDetail {
  run: OperationRun;
  items: OperationItem[];
  total: number;
  page: number;
  pageSize: number;
  collection?: CollectionResultSummary;
  answerAttention?: OperationItem[];
}
export interface AnswerLogEntry {
  id: number;
  level: "info" | "success" | "warning" | "error";
  message: string;
  createdAt: string;
}
export interface AnswerLogPage {
  runId: string;
  items: AnswerLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}
export interface OperationsSummary {
  runs: OperationRun[];
  accounts: ZhidaoAccount[];
  counts: Record<OperationKind, number>;
  pending: number;
  transferPending: number;
  aiConfigured: boolean;
  pansouConfigured: boolean;
}
const text = z.string().trim();
export const miningInput = z.object({
  category: z.enum(miningCategories),
  count: z.number().int().min(1).max(500),
  live: z.boolean().default(false),
});
export const collectionInput = z
  .object({
    mode: z.enum(["precise", "fuzzy"]),
    keywords: z.array(text.min(1).max(100)).min(1).max(500),
    count: z.number().int().min(1).max(500),
    accountIds: z.array(text.min(1).max(100)).max(2),
    zhidao: z.boolean(),
    pansou: z.boolean(),
    pansoo: z.boolean().default(false),
    haisou: z.boolean().default(false),
    melost: z.boolean().default(false),
    haisouApi: z.boolean().default(false),
  })
  .refine(
    (v) => v.zhidao || v.pansou || v.pansoo || v.haisou || v.melost || v.haisouApi,
    "请至少选择一个采集来源",
  )
  .refine(
    (v) => !v.zhidao || v.accountIds.length > 0,
    "百度知道采集需要选择账号",
  );
const answerOptions = {
  style: answerStyle.default("清晰实用"),
  language: zhidaoAnswerLanguage.default("mandarin"),
  count: z.number().int().min(1).max(200).default(1),
  categories: z
    .array(z.enum(["emotion", "general", "education"]))
    .min(1)
    .max(1, "一次只能选择一种答题分类，请重新选择后开始")
    .default(["emotion"]),
  intervalSeconds: z.number().int().min(18).max(600).default(18),
  instructions: text.max(2000).default(""),
};
export const zhidaoAnswerAccountLimit = 20;
export const zhidaoAnswerPageLimit = 1000;
export const autoAnswersStart = z.object({
  ...answerOptions,
  accountIds: z
    .array(text.min(1).max(100))
    .min(1, "请选择答题账号")
    .max(zhidaoAnswerAccountLimit, "一次最多选择20个答题账号")
    .refine((ids) => new Set(ids).size === ids.length, "答题账号不能重复"),
  authorized: z.literal(true),
});
export type AutoAnswersStart = z.infer<typeof autoAnswersStart>;
export const answerInput = z
  .object({
    ...answerOptions,
    mode: z.enum(["manual", "auto"]),
    question: text.max(5000).default(""),
    accountId: text.max(100).default(""),
  })
  .refine(
    (v) => (v.mode === "manual" ? !!v.question : !!v.accountId),
    "请填写问题或选择答题账号",
  );
export const templateInput = z
  .object({
    copyIds: z.array(text.min(1).max(100)).max(100).default([]),
    resources: z.array(generationResource).max(100).default([]),
    rules: generationRules.optional(),
    confirmedResources: z.boolean().default(false),
    verifyFacts: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (!v.copyIds.length && !v.resources.length)
      ctx.addIssue({ code: "custom", message: "请导入或选择资料" });
    if (
      v.copyIds.length + v.resources.length > 100 ||
      (v.copyIds.length && v.resources.length)
    )
      ctx.addIssue({
        code: "custom",
        message: "请选择一种资料来源，单次最多100份",
      });
    if (new Set(v.copyIds).size !== v.copyIds.length)
      ctx.addIssue({ code: "custom", message: "请勿重复选择资料" });
    if (
      new Set(v.resources.map(generationResourceKey)).size !==
      v.resources.length
    )
      ctx.addIssue({
        code: "custom",
        message: "导入资料包含同名同链接的重复行，请先合并",
      });
    if (v.resources.length && !v.confirmedResources)
      ctx.addIssue({
        code: "custom",
        message: "请先确认导入资料的内容和使用权限",
      });
  });
export const publishInput = z.object({
  itemIds: z
    .array(text.min(1).max(100))
    .min(1)
    .max(zhidaoPublishLimit)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "请勿重复选择同一条问答",
    ),
  accountId: text.min(1).max(100),
  taskName: text.min(1).max(zhidaoTaskNameLimit),
  selectionRevision: text.length(64).optional(),
});
export const runStartInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("mine"),
    input: miningInput,
    authorized: z.literal(true),
  }),
  z.object({
    kind: z.literal("collect"),
    input: collectionInput,
    authorized: z.literal(true),
    haisouApiConfirmed: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("answer"),
    input: answerInput,
    authorized: z.literal(true),
  }),
  z.object({
    kind: z.literal("template"),
    input: templateInput,
    authorized: z.literal(true),
  }),
  z.object({
    kind: z.literal("publish"),
    input: publishInput,
    authorized: z.literal(true),
  }),
]);
export type RunStartInput = z.input<typeof runStartInput>;
export const operationItemEdit = z.object({
  id: text.min(1).max(100),
  name: text.min(1).max(200),
  question: text.max(5000),
  answer: text.max(25000),
  reviewed: z.boolean(),
});
export const operationItemReview = operationItemEdit
  .omit({ reviewed: true })
  .extend({ confirmed: z.literal(true) });
export interface ZhidaoSettings {
  pansouUrl: string;
  haisouApiConfigured: boolean;
}
export interface DriveShareResult {
  urls: string[];
  failures: { id: string; name: string; message: string; uncertain: boolean }[];
}
