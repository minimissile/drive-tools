import { z } from "zod";
import {
  websiteAccountIdSchema,
  type WebsiteAccount,
} from "./website-accounts";
import {
  tiebaTargetHasIdentityPause,
  type TiebaAutocareTarget,
  type TiebaFollowedForumSync,
} from "./tieba-autocare";
import type { TiebaTopicReceipt } from "./tieba-topics";
import type { TiebaReplyReceipt } from "./tieba-participation";
import type { ContentKeyword } from "./content-sources";
import type { RuntimeLogPage } from "./runtime-logs";
import type { Job, Provider, ShareInput } from "./types";
import { resourceImageLimit } from "./resource-images";
import { isTiebaArticleImageHost } from "./wechat";
import { keyboardSkinDraftInput } from "./keyboard-skins";
import { resourceInputSchema } from "./schemas";
import { resourceKeywordsSchema } from "./resource-keywords";

export const tiebaPublishingResourceLimit = 10;
export const tiebaRepostLinkPlacementSchema = z.enum(["body", "comment"]);
export const tiebaRepostCommentLimit = 800;
export const tiebaRepostCommentHint = "🔗 👉🏻 见首评";
export const tiebaRepostTitleLimit = 60;

/** The legacy editor counts narrow characters once and full-width characters twice. */
export function tiebaRepostTitleUnits(title: string) {
  let units = title.length;
  for (let index = 0; index < title.length; index++) {
    if (title.charCodeAt(index) > 0xff) units++;
  }
  return units;
}

export function fitTiebaRepostTitle(title: string) {
  let units = 0;
  let end = 0;
  for (const character of title) {
    units += tiebaRepostTitleUnits(character);
    if (units > tiebaRepostTitleLimit) break;
    end += character.length;
  }
  return title.slice(0, end).trimEnd();
}

export function withoutTiebaRepostCommentHint(body: string) {
  const trimmed = body.trimEnd();
  let content = trimmed;
  let lastLine = content.lastIndexOf("\n") + 1;
  while (content.slice(lastLine).trim() === tiebaRepostCommentHint) {
    content = content.slice(0, lastLine).trimEnd();
    lastLine = content.lastIndexOf("\n") + 1;
  }
  return content === trimmed ? body : content;
}

export function withTiebaRepostCommentHint(body: string) {
  const content = withoutTiebaRepostCommentHint(body).trimEnd();
  return content ? `${content}\n\n${tiebaRepostCommentHint}` : "";
}

export function tiebaRepostTargetAvailable(
  target: TiebaAutocareTarget,
  account:
    Pick<WebsiteAccount, "id" | "uid" | "status" | "unverified"> | undefined,
) {
  return (
    account?.status === "connected" &&
    account.id === target.accountId &&
    account.uid === target.uid &&
    (!target.paused ||
      (target.followed === true &&
        !account.unverified &&
        tiebaTargetHasIdentityPause(target)))
  );
}

export interface TiebaPublishingResource {
  resourceId: string;
  copyId: string;
  title: string;
  summary: string;
  provider: Provider;
  accountAlias: string;
  url: string;
  code: string;
  resourceRevision: number;
  shareVersion: number;
  matchedTerms: string[];
}

export function tiebaResourcePostLengthIssue(
  title: string,
  body: string,
  manualRepost = false,
) {
  const trimmedTitle = title.trim();
  const titleLength = trimmedTitle.length;
  if (manualRepost) {
    if (titleLength < 3) return "转帖标题至少需要 3 个字符。";
    const units = tiebaRepostTitleUnits(trimmedTitle);
    if (units > tiebaRepostTitleLimit)
      return `转帖标题已占 ${units} 个单位，最多 ${tiebaRepostTitleLimit} 个。`;
  } else if (titleLength < 3 || title.length > 30)
    return `标题当前 ${titleLength} 字，需为 3–30 字。`;
  const bodyLength = body.trim().length;
  if (!bodyLength && manualRepost) return "请填写转帖正文。";
  if (!manualRepost && bodyLength < 80)
    return `正文当前 ${bodyLength} 字，还需补充 ${80 - bodyLength} 字。`;
  if (body.length > 10000) return `正文当前 ${bodyLength} 字，最多 10000 字。`;
  return "";
}
export type TiebaPublishingStatus =
  | "draft"
  | "ready"
  | "submitting"
  | "verified"
  | "pending_review"
  | "uncertain";
export interface TiebaPublishingDraft {
  id: string;
  sourceThreadId?: string;
  sourceResourceId?: string;
  repostOrder?: number;
  targetId: string;
  accountId: string;
  uid: string;
  forumId: string;
  forumName: string;
  keyword: string;
  keywordSourceId: string;
  resources: TiebaPublishingResource[];
  title: string;
  body: string;
  repostImageUrls?: string[];
  repostImagesInserted?: number;
  linkPlacement?: z.infer<typeof tiebaRepostLinkPlacementSchema>;
  commentBody?: string;
  commentReceipt?: TiebaReplyReceipt;
  commentSubmittedAt?: string;
  automaticRepost?: boolean;
  waitingForVerification?: "topic" | "comment";
  ruleNote: string;
  version: number;
  status: TiebaPublishingStatus;
  checks: string[];
  message: string;
  submittedAt: string | null;
  receipt: TiebaTopicReceipt | null;
  createdAt: string;
  updatedAt: string;
}

export function tiebaPublishingSourceKey({
  sourceThreadId,
  sourceResourceId,
}: Pick<TiebaPublishingDraft, "sourceThreadId" | "sourceResourceId">) {
  if (sourceThreadId) return `thread:${sourceThreadId}`;
  return sourceResourceId ? `resource:${sourceResourceId}` : "";
}
export interface TiebaPublishingSnapshot {
  busy: boolean;
  repostCommentSupported?: boolean;
  repostIntakeSupported?: boolean;
  repostBatchSupported?: boolean;
  resourceHandoffSupported?: boolean;
  repostForumCopySupported?: boolean;
  automaticRepostSupported?: boolean;
  repostResumeSupported?: boolean;
  accounts: WebsiteAccount[];
  targets: TiebaAutocareTarget[];
  repostTargetIds?: string[];
  followedForumSyncs?: TiebaFollowedForumSync[];
  drafts: TiebaPublishingDraft[];
  logs: RuntimeLogPage;
  savedDraftId?: string;
  message: string;
}
const identifier = z.string().regex(/^tiebapublishing_[\w-]+$/);
const repostThreadId = z.string().regex(/^[1-9]\d{0,18}$/);
export const tiebaRepostSourceSchema = z.object({ threadId: repostThreadId });
export const tiebaRepostLookupSchema = z.object({
  urls: z.array(z.string().max(4000)).max(tiebaPublishingResourceLimit),
});
export const tiebaRepostIntakeSchema = resourceInputSchema.pick({
  title: true,
  category: true,
  tags: true,
  summary: true,
  searchKeywords: true,
});
export type TiebaRepostIntake = z.infer<typeof tiebaRepostIntakeSchema>;
const repostTitleInput = z.string().trim().max(tiebaRepostTitleLimit);
const repostTitleSchema = repostTitleInput.refine(
  (title) => tiebaRepostTitleUnits(title) <= tiebaRepostTitleLimit,
  `转帖标题最多 ${tiebaRepostTitleLimit} 个单位。`,
);
export const tiebaRepostOptimizeSchema = z.object({
  forumName: z.string().trim().min(1).max(100).optional(),
  otherTitles: z.array(repostTitleSchema).optional(),
  title: repostTitleInput,
  body: z.string().max(10000),
  resourceTitle: z.string().trim().min(1).max(200),
  summary: z.string().max(30000),
  keywords: resourceKeywordsSchema,
  resourceIds: z
    .array(z.string().min(1).max(150))
    .max(tiebaPublishingResourceLimit),
});
export type TiebaRepostOptimizeInput = z.infer<typeof tiebaRepostOptimizeSchema>;
export interface TiebaRepostCopy {
  title: string;
  body: string;
}

export function tiebaRepostTitleKey(title: string) {
  return (title.normalize("NFKC").toLowerCase().match(/《[^》]+》|[\p{L}\p{N}]+/gu) ?? [])
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .sort()
    .join(" ");
}
export const tiebaRepostTransferSchema = z.object({
  url: z.string().max(4000),
  code: z.string().max(30),
  title: z.string().trim().min(1).max(200),
  intake: tiebaRepostIntakeSchema.optional(),
  accountId: z.string().min(1).max(150),
});
export interface TiebaRepostTransferIssue {
  code: "AUTH_EXPIRED" | "USER_ACTION_REQUIRED" | "BAD_CODE";
  message: string;
}
export function tiebaRepostImageUrl(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    !isTiebaArticleImageHost(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname === "/"
  )
    return null;
  url.protocol = "https:";
  url.hash = "";
  return url.href;
}
export const tiebaRepostImagesSchema = z.object({
  resourceId: z.string().min(1).max(150),
  urls: z.array(z.string().min(1).max(4000)).min(1).max(resourceImageLimit),
});
export interface TiebaRepostImageResult {
  added: number;
  total: number;
  skippedForLimit: number;
  failures: string[];
}
export interface TiebaRepostSource {
  title: string;
  body: string;
  forum: string;
  author: string;
  images: string[];
  links: (ShareInput & { location: "正文" | "评论" | "楼主回复" })[];
  omittedLinks: number;
  truncated: boolean;
  repliesRead: boolean;
  repliesCount?: number;
}
export interface TiebaRepostResource {
  url: string;
  resourceId: string;
  copyId: string;
  accountId: string;
  accountAlias: string;
  share: TiebaPublishingResource | null;
  status: string;
  job: Pick<Job, "id" | "stage" | "error" | "errorCode"> | null;
  imageCount?: number;
}
const repostTargetId = z.string().regex(/^tiebatarget_[\w-]+$/);
const repostVersion = z.number().int().positive();
const repostContent = z.object({
  copyIds: z
    .array(z.string().min(1).max(150))
    .min(1)
    .max(tiebaPublishingResourceLimit),
  title: repostTitleSchema,
  body: z.string().trim().max(10000),
  linkPlacement: tiebaRepostLinkPlacementSchema.optional(),
  imageUrls: z
    .array(z.string().min(1).max(4000))
    .max(resourceImageLimit)
    .optional(),
});
const repostOrigin = z.union([
  z.object({ threadId: repostThreadId, sourceResourceId: z.never().optional() }),
  z.object({
    sourceResourceId: z.string().trim().min(1).max(150),
    threadId: z.never().optional(),
  }),
]);
export const tiebaRepostSaveSchema = repostOrigin.and(z.union([
  repostContent.extend({
    targetIds: z.array(repostTargetId).min(1),
    targetCopies: z.array(repostContent.pick({ title: true, body: true }).extend({
      targetId: repostTargetId,
    })).optional(),
    draftVersions: z.array(
      z.object({ id: identifier, version: repostVersion }),
    ),
  }).refine(({ targetIds, targetCopies = [] }) =>
    new Set(targetCopies.map(({ targetId }) => targetId)).size === targetCopies.length &&
    targetCopies.every(({ targetId }) => targetIds.includes(targetId)),
    { path: ["targetCopies"], message: "逐吧稿件必须对应所选贴吧且不能重复。" },
  ),
  repostContent.extend({
    targetId: repostTargetId,
    version: repostVersion.optional(),
    targetIds: z.never().optional(),
    targetCopies: z.never().optional(),
  }),
]));
export const tiebaPublishingQuerySchema = z.object({
  query: z.string().trim().max(100).default(""),
});
export const tiebaPublishingWordsSchema = tiebaPublishingQuerySchema.extend({
  source: z.enum(["all", "history", "pool"]).default("all"),
});
export const tiebaPublishingSaveSchema = z.object({
  id: identifier.optional(),
  version: z.number().int().positive().optional(),
  targetId: z.string().regex(/^tiebatarget_[\w-]+$/),
  keyword: z.string().trim().min(1).max(100),
  keywordSourceId: z.string().max(250).default("manual"),
  copyIds: z
    .array(z.string().min(1).max(150))
    .min(1)
    .max(tiebaPublishingResourceLimit),
  title: z.string().trim().max(30),
  body: z.string().trim().max(10000),
  ruleNote: z.string().trim().max(2000).default(""),
});
export const tiebaKeyboardSkinDraftSchema = keyboardSkinDraftInput.extend({
  resourceIds: keyboardSkinDraftInput.shape.resourceIds.max(
    tiebaPublishingResourceLimit,
  ),
  title: z.string().trim().min(3).max(30),
  targetId: tiebaPublishingSaveSchema.shape.targetId,
  accountId: websiteAccountIdSchema,
});
export const tiebaPublishingSubmitSchema = z.object({
  id: identifier,
  version: z.number().int().positive(),
  /** Marks an explicit publish-button request; it does not require another UI confirmation. */
  confirmed: z.literal(true),
  resumeRepost: z.object({ threadUrl: z.string().trim().min(1).max(2000).optional() }).optional(),
});
export const tiebaPublishingReconcileSchema = z.object({
  id: identifier,
  threadUrl: z.string().trim().min(1).max(2000).optional(),
});
type Contract<A> = { args: A; value: TiebaPublishingSnapshot };
export interface TiebaPublishingContract {
  "tieba.publishing.repostSource": {
    args: z.infer<typeof tiebaRepostSourceSchema>;
    value: TiebaRepostSource;
  };
  "tieba.publishing.repostResources": {
    args: z.infer<typeof tiebaRepostLookupSchema>;
    value: TiebaRepostResource[];
  };
  "tieba.publishing.repostTransfer": {
    args: z.infer<typeof tiebaRepostTransferSchema>;
    value: TiebaRepostTransferIssue | void;
  };
  "tieba.publishing.repostImages": {
    args: z.infer<typeof tiebaRepostImagesSchema>;
    value: TiebaRepostImageResult;
  };
  "tieba.publishing.optimizeRepost": {
    args: TiebaRepostOptimizeInput;
    value: TiebaRepostCopy;
  };
  "tieba.publishing.saveRepost": Contract<
    z.infer<typeof tiebaRepostSaveSchema>
  >;
  "tieba.publishing.openRepost": Contract<
    z.infer<typeof tiebaPublishingReconcileSchema>
  >;
  "tieba.publishing.snapshot": Contract<undefined>;
  "tieba.publishing.words": {
    args: z.infer<typeof tiebaPublishingWordsSchema>;
    value: ContentKeyword[];
  };
  "tieba.publishing.resources": {
    args: z.infer<typeof tiebaPublishingQuerySchema>;
    value: TiebaPublishingResource[];
  };
  "tieba.publishing.save": Contract<z.infer<typeof tiebaPublishingSaveSchema>>;
  "tieba.publishing.saveKeyboardSkins": {
    args: z.infer<typeof tiebaKeyboardSkinDraftSchema>;
    value: { id: string };
  };
  "tieba.publishing.submit": Contract<
    z.infer<typeof tiebaPublishingSubmitSchema>
  >;
  "tieba.publishing.reconcile": Contract<
    z.infer<typeof tiebaPublishingReconcileSchema>
  >;
}
