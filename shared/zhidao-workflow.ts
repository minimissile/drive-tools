import { z } from "zod";
import { generationResource } from "./zhidao-generation";
import { zhidaoAnswerIssue, zhidaoQuestionIssue } from "./zhidao-content";
import { zhidaoContentIssue } from "./zhidao-publishing";
import { zhidaoTaskNameLimit } from "./zhidao-publishing";
import type { PublishedResourceUrls } from "./resource-links";
import { formatShareAccessUrl } from "./share-link-text";
import type { Provider, Resource } from "./types";
import {
  normalizeResourceKeywords,
  resourceKeywordsSchema,
} from "./resource-keywords";

export const publishingSteps = [
  "录入资源",
  "检查关键词",
  "生成并检查问答",
  "转存与独立链接",
  "上传与审核",
] as const;
export const publishingResourceLimit = 50;
export const publishingQuestionLimit = 20;
export const publishingSearchProviders: readonly Provider[] = ["baidu", "cmcc"];
export interface PublishingResourceCandidate extends Resource {
  questionPublicationStatus?: "submitted" | "published";
}
export const publishingLinkTypeSchema = z.enum([
  "drive",
  "landing",
  "redirect",
]);
export type PublishingLinkType = z.infer<typeof publishingLinkTypeSchema>;
export interface PublishingPublicLinks extends PublishedResourceUrls {
  revision: string;
}
export interface PublishingDestination {
  type: "landing" | "redirect";
  url: string;
  revision: string;
}
export function publishingTaskName(titles: readonly string[]) {
  const first =
    titles
      .find((title) => title.trim())
      ?.replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "资源";
  const title =
    first.match(/^《[^》]+》/)?.[0] ||
    first
      .replace(
        /\s*(?:百度网盘分享|百度分享|网盘分享|资源分享|下载链接|网盘链接)$/,
        "",
      )
      .trim() ||
    "资源";
  const suffix = titles.length > 1 ? `等${titles.length}份问答` : "问答";
  let short = "";
  for (const character of title) {
    if (short.length + character.length + suffix.length > zhidaoTaskNameLimit)
      break;
    short += character;
  }
  return short.trim() + suffix;
}
export const publishingResourceSchema = z.object({
  key: z.string().uuid(),
  resourceId: z.string().max(100).default(""),
  copyId: z.string().max(100).default(""),
  title: z.string().trim().min(1, "请填写名称").max(200),
  link: generationResource.shape.link,
  category: z.string().trim().min(1, "请选择分类").max(60),
  summary: z.string().trim().max(5000).default(""),
  image: generationResource.shape.image.optional(),
  keywords: resourceKeywordsSchema
    .min(1, "请保留至少一个关键词")
    .refine(
      (words) => normalizeResourceKeywords(words).length === words.length,
      "关键词包含无效或重复内容",
    ),
});
export type PublishingResource = z.infer<typeof publishingResourceSchema>;
export const publishingQuestionSchema = z.object({
  id: z.string().uuid().optional(),
  keyword: z.string().min(1).max(100),
  relatedKeywords: z.array(z.string().min(1).max(100)).max(99).optional(),
  question: z.string().max(500),
  answer: z.string().max(12000),
  reviewed: z.boolean(),
});
export type PublishingQuestion = z.infer<typeof publishingQuestionSchema>;
export interface PublishingGenerationDraft {
  index: number;
  question: string;
  introduction: string;
}
export interface PublishingResearch {
  checkedAt: string;
  sources: { url: string; title: string; content: string }[];
  facts: { statement: string; sourceUrls: string[] }[];
  gaps: string[];
}
export type PublishingTopicKind = "resource" | "knowledge";
export interface PublishingCheckIssue {
  index: number;
  reason: string;
  kind?: "intent" | "unsupported" | "duplicate";
}
export interface PublishingGeneration {
  id: string;
  status: "running" | "paused" | "failed" | "completed";
  targets: number[];
  drafts: PublishingGenerationDraft[];
  writingIssues?: Pick<PublishingCheckIssue, "index" | "reason">[];
  rejectedDrafts?: PublishingGenerationDraft[];
  message?: string;
  upgradeLegacy?: true;
  answerFormat?: "resource-access";
  topics?: {
    id: string;
    keyword: string;
    relatedKeywords: string[];
    intent?: string;
    kind?: PublishingTopicKind;
    answerPoints?: string[];
    suggested?: true;
  }[];
  planVersion?: 2 | 3;
  research?: PublishingResearch;
  replacesRows?: true;
  excludedKeywords?: { keyword: string; reason: string }[];
  validation?: {
    status: "passed" | "failed";
    issues: PublishingCheckIssue[];
    suggestions?: { rowId: string; reason: string; kind?: "unsupported" }[];
  };
}
export function publishingCanKeepDrafts(generation: PublishingGeneration) {
  const validation = generation.validation;
  return (
    generation.status === "failed" &&
    generation.targets.length > 0 &&
    !!generation.topics?.length &&
    validation?.status === "failed" &&
    validation.issues.length > 0 &&
    !generation.rejectedDrafts?.length &&
    generation.targets.every((index) =>
      generation.drafts.some((row) => row.index === index),
    )
  );
}
export function publishingSuggestedCorrections(record: PublishingRecord) {
  const generation = record.generation;
  if (
    generation?.status !== "completed" ||
    generation.topics?.length !== record.rows.length ||
    !generation.topics.every(({ id }, index) => id === record.rows[index].id)
  )
    return [];
  const corrections: PublishingCheckIssue[] = [];
  for (const { rowId, reason, kind } of generation.validation?.suggestions ?? []) {
    if (kind !== "unsupported") continue;
    const index = record.rows.findIndex((row) => row.id === rowId && !row.reviewed);
    if (index >= 0) corrections.push({ index, reason, kind });
  }
  return corrections;
}
export function publishingQuestionIssue(
  row: Pick<PublishingQuestion, "question" | "answer">,
  linkedAnswerFormat = false,
) {
  const issue = zhidaoContentIssue(row);
  if (issue || !linkedAnswerFormat) return issue;
  if (row.question.trim().length < 5) return "问题标题至少需要5字。";
  const introduction = row.answer.replace(
    /<p>\s*<strong>\s*点击链接获取(?:网盘资源|网盘内容|完整素材)[:：]\s*<\/strong>\s*(?:<br\s*\/?>)?\s*<\/p>/i,
    "",
  );
  return zhidaoAnswerIssue(introduction) ? "请填写具体的资源简介。" : "";
}
export const publishingIntroductionTarget = 200;
export function publishingIntroductionCount(text: string) {
  return [...text.replace(/\s/gu, "")].length;
}

// Prefer the work name when the title contains surrounding catalog metadata.
export function publishingAccessName(title: string) {
  const quoted = title.match(/《([^》]{1,30})》/u)?.[1].trim();
  if (quoted) return quoted;
  const label = title
    .replace(/^(?:分享(?:一个|个|一下)?|推荐一款)\s*/u, "")
    .replace(/(?:百度云网盘|百度网盘|网盘链接|网盘分享|下载链接).*$/u, "")
    .trim();
  return label.length <= 30 && /^[\p{L}\p{N}\s.·+\-]+$/u.test(label) ? label : "";
}

export function publishingTextKey(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]/gu, "");
}

export function publishingAccessTitleIssue(title: string, resourceTitle: string) {
  const titleIssue = zhidaoQuestionIssue(title);
  if (titleIssue) return titleIssue;
  const question = title.trim().normalize("NFKC");
  const asksForAccess = /[?]$|^(?:求|想找|想要|谁有|求问)|(?:链接|地址)(?:获取|下载)$/u.test(question);
  if (
    question.length < 5 ||
    !asksForAccess ||
    !/(?:网盘|百度云)/u.test(question) ||
    !/(?:链接|入口|地址|获取|下载|分享|转存|哪[里儿]|在哪|有吗)/u.test(question)
  )
    return "标题需为5～49字，写成咨询网盘链接或获取方式的问题。";
  const name = publishingTextKey(publishingAccessName(resourceTitle));
  const subject = publishingTextKey(question);
  const nameCandidates = (text: string) =>
    publishingTextKey(text.replace(/(?:百度云网盘|百度网盘|百度云|网盘|链接|获取|下载|分享)/gu, " "));
  const fullTitle = nameCandidates(resourceTitle);
  const containsName = name
    ? subject.includes(name)
    : [...nameCandidates(question)].some((_, index, chars) =>
        index + 4 <= chars.length && fullTitle.includes(chars.slice(index, index + 4).join("")),
      );
  return containsName ? "" : "请在标题中写出可辨认的资源名称。";
}

export function publishingAccessIssue(
  row: Pick<PublishingQuestion, "question" | "answer">,
  resourceTitle: string,
) {
  const titleIssue = publishingAccessTitleIssue(row.question, resourceTitle);
  if (titleIssue) return titleIssue;
  if (/https?:\/\/|www\.|<\/?[a-z][^>]*>/i.test(row.question + row.answer))
    return "请使用纯文字简介，完整链接将在下一步插入。";
  if (/内容丰富|干货满满|值得收藏/u.test(row.answer))
    return "请用具体内容替换通用套话。";
  if (!/\p{Script=Han}/u.test(row.answer))
    return "请填写中文素材简介。";
  return zhidaoAnswerIssue(row.answer);
}
export interface PublishingTitlePreview {
  model: string;
  rows: {
    keyword: string;
    originalTitle: string;
    title: string;
    issue?: string;
  }[];
}
export interface PublishingRecord {
  id: string;
  resource: PublishingResource;
  copyId: string;
  libraryResourceId: string;
  accountId: string;
  stage:
    | "draft"
    | "preparing"
    | "transferring"
    | "sharing"
    | "ready"
    | "failed"
    | "uncertain"
    | "paused";
  message: string;
  operations: string[];
  links: { url: string; code: string; expiresAt?: string }[];
  rows: PublishingQuestion[];
  linkedAnswerFormat?: true;
  legacyUpgraded?: true;
  canUpgradeLegacy?: true;
  generation?: PublishingGeneration;
  keywordPlan?: {
    topics: NonNullable<PublishingGeneration["topics"]>;
    excludedKeywords: { keyword: string; reason: string }[];
  };
  contentFirst?: true;
  publicationRunId?: string;
  rowShares?: Record<string, PublishingShare>;
  canonicalShare?: { url: string; version: number };
  updatedAt: string;
  transferBlocked?: boolean;
  shareCheck?: import("./types").ShareCheck;
  transferRecovery?: {
    jobId: string;
    stage: "waiting_login" | "needs_review" | "failed" | "cancelled";
  };
  shareStartedAt?: string;
  lastShareMs?: number;
  connectionMs?: number;
}
export interface PublishingShare {
  url: string;
  code: string;
  expiresAt?: string;
}
export function publishingRecordQuestionIssue(
  record: PublishingRecord,
  row: Pick<PublishingQuestion, "question" | "answer">,
) {
  return record.generation?.answerFormat === "resource-access"
    ? publishingAccessIssue(row, record.resource.title)
    : publishingQuestionIssue(row, record.contentFirst || record.linkedAnswerFormat);
}
export function publishingCanAdoptAccessFormat(record: PublishingRecord) {
  return (
    !!record.contentFirst &&
    !record.rows.some(({ reviewed }) => reviewed) &&
    !record.links.length &&
    !Object.keys(record.rowShares ?? {}).length &&
    !record.publicationRunId
  );
}
export function publishingSelectionRevision(records: PublishingRecord[]) {
  return JSON.stringify(
    records
      .map((record) => [record.id, record.updatedAt])
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
}
const htmlEntities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export const escapePublishingHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => htmlEntities[char]);
export function publishingRowShare(
  record: PublishingRecord,
  row: PublishingQuestion,
  index: number,
) {
  return record.contentFirst
    ? row.id
      ? record.rowShares?.[row.id]
      : undefined
    : record.links[index];
}
export function publishingRowsWithLinks(
  record: PublishingRecord,
  rows = record.rows,
  destination?: PublishingDestination,
  showPendingLink = false,
) {
  if (!record.contentFirst) return rows;
  const image = generationResource.shape.image.safeParse(record.resource.image);
  const cover = image.success && image.data
    ? `\n<p><img src="${escapePublishingHtml(image.data)}" alt="${escapePublishingHtml(record.resource.title)}" /></p>`
    : "";
  return rows.map((row, index) => {
    const share = publishingRowShare(record, row, index);
    const href = share
      ? escapePublishingHtml(destination?.url ?? formatShareAccessUrl(share.url, share.code))
      : "";
    if (record.generation?.answerFormat === "resource-access") {
      if (!href && !showPendingLink) return row;
      const heading = destination?.type === "landing"
        ? "点击查看资源介绍与获取入口："
        : "点击链接获取完整素材：";
      const link = href ? `<a href="${href}">${href}</a>` : "独立链接待准备";
      const intro = escapePublishingHtml(row.answer.replace(/\s+/gu, " ").trim());
      return {
        ...row,
        answer: `<p><strong>${heading}</strong><br/></p>\n<p>${link}<br/></p>\n<p>${intro}</p>${cover}`,
      };
    }
    if (!share) return row;
    const link = `<p><strong>${destination?.type === "landing" ? "点击查看资源介绍与获取入口：" : destination?.type === "redirect" ? "点击直达网盘资源：" : "点击链接获取网盘资源："}</strong><br/></p><p><a href="${href}">${href}</a><br/></p>`;
    const knowledge =
      record.generation?.topics?.find((topic) => topic.id === row.id)?.kind ===
      "knowledge";
    return {
      ...row,
      answer: knowledge ? row.answer + link : link + row.answer,
    };
  });
}
export function publishingContentReviewed(
  record: PublishingRecord | undefined,
) {
  return (
    !!record?.contentFirst &&
    record.rows.length > 0 &&
    record.rows.length <= publishingQuestionLimit &&
    record.generation?.status === "completed" &&
    record.rows.every(
      (row) => row.reviewed && !!row.id && !publishingRecordQuestionIssue(record, row),
    )
  );
}
export function publishingLinkIssue(records: PublishingRecord[]) {
  const used = new Set<string>();
  for (const record of records) {
    if (!record.rows.length || record.rows.length > publishingQuestionLimit)
      return "每份资源需保留1–20条问答。";
    for (const [index, row] of record.rows.entries()) {
      const share = publishingRowShare(record, row, index);
      if (!share) return "还有问答未准备独立链接，请返回第四步继续。";
      let url: URL;
      try {
        url = new URL(share.url);
      } catch {
        return "分享链接无效，请重新核对。";
      }
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        !["pan.baidu.com", "yun.baidu.com"].includes(url.hostname) ||
        !/^\/s\/[\w-]+\/?$/.test(url.pathname)
      )
        return "需为有效的百度网盘分享链接。";
      const key = url.pathname.replace(/\/$/, "");
      if (used.has(key)) return "存在重复分享URL，请为每条问答准备独立链接。";
      if (share.expiresAt && Date.parse(share.expiresAt) <= Date.now())
        return "有分享链接已过期，请核对后重新准备。";
      used.add(key);
    }
  }
  return "";
}
export const preparePublishingSchema = z.object({
  resource: publishingResourceSchema,
  accountId: z.string().max(100).default(""),
  authorized: z.literal(true),
});
export const publishingIdSchema = z.object({ id: z.string().uuid() });
export const savePublishingRowsSchema = publishingIdSchema.extend({
  rows: z.array(publishingQuestionSchema).min(1).max(100),
  generationId: z.string().uuid().optional(),
});
export interface ZhidaoWorkflowContract {
  "zhidao.workflow.planMany": {
    args: { resources: PublishingResource[] };
    value: PublishingRecord[];
  };
  "zhidao.workflow.pause": { args: { id: string }; value: boolean };
  "zhidao.workflow.resources": {
    args: { query: string };
    value: PublishingResourceCandidate[];
  };
  "zhidao.workflow.prepare": {
    args: z.infer<typeof preparePublishingSchema>;
    value: PublishingRecord;
  };
  "zhidao.workflow.get": { args: { ids: string[] }; value: PublishingRecord[] };
  "zhidao.workflow.shares": {
    args: { id: string; authorized: true };
    value: PublishingRecord;
  };
  "zhidao.workflow.generate": {
    args: { id: string; upgradeLegacy?: true; optimize?: true; expand?: true };
    value: PublishingRecord;
  };
  "zhidao.workflow.generateMany": {
    args: { ids: string[] };
    value: PublishingRecord[];
  };
  "zhidao.workflow.recheck": {
    args: { id: string; updatedAt: string };
    value: PublishingRecord;
  };
  "zhidao.workflow.previewTitles": {
    args: { id: string; updatedAt: string; authorized: true };
    value: PublishingTitlePreview;
  };
  "zhidao.workflow.saveRows": {
    args: z.infer<typeof savePublishingRowsSchema>;
    value: PublishingRecord;
  };
  "zhidao.workflow.linkOptions": {
    args: { ids: string[] };
    value: PublishingPublicLinks;
  };
  "zhidao.workflow.export": {
    args: {
      ids: string[];
      linkType?: PublishingLinkType;
      linkRevision?: string;
    };
    value: string | null;
  };
  "zhidao.workflow.publish": {
    args: {
      ids: string[];
      accountId: string;
      taskName: string;
      selectionRevision: string;
      linkType?: PublishingLinkType;
      linkRevision?: string;
      authorized: true;
    };
    value: import("./zhidao").OperationRun;
  };
}
