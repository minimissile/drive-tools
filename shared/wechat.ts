import { z } from "zod";
import { smzdmSourceSchema, wechatArticleUrl } from "./smzdm";
import type {
  SmzdmSource,
  SmzdmResourceLink,
  SmzdmDetail,
  SmzdmIssue,
} from "./smzdm";
import type { WebsiteAccount } from "./website-accounts";
import type { Job } from "./types";
import type {
  WechatArticleModule,
  WechatDeleteArticleModuleInput,
  WechatSaveArticleModuleInput,
} from "./wechat-article-modules";
import { isWechatImageUrl } from "./wechat-markup";
import {
  wechatCoverVariantSchema,
  wechatImageStyleSchema,
  wechatUnifiedCover,
} from "./wechat-image-styles";
import {
  wechatTemplateSchema,
  type WechatTemplateId,
} from "./wechat-templates";
import {
  wechatReadMoreSchema,
  type WechatCatalogReadMore,
  type WechatReadMoreEntry,
} from "./wechat-read-more";
import type {
  WechatTrafficWords,
  WechatTrafficWordPlan,
  WechatTrafficWordUsage,
} from "./wechat-traffic-words";
import type { WechatRewriteStyleId } from "./wechat-rewrite";
import type {
  KeyboardSkinDraftInput,
  KeyboardSkinOverview,
  KeyboardSkinSample,
  KeyboardSkinSampleInput,
} from "./keyboard-skins";

export { wechatArticleUrl };

export const tiebaArticleUrl = z
  .string()
  .trim()
  .max(4000)
  .transform((value, ctx) => {
    try {
      const url = new URL(value);
      const id = url.pathname.match(/^\/p\/([1-9]\d{0,19})\/?$/)?.[1];
      if (
        id &&
        ["http:", "https:"].includes(url.protocol) &&
        url.hostname === "tieba.baidu.com" &&
        !url.port &&
        !url.username &&
        !url.password
      )
        return `https://tieba.baidu.com/p/${id}`;
    } catch {
      // The shared validation message also covers malformed URLs.
    }
    ctx.addIssue({ code: "custom", message: "请填写百度贴吧帖子链接。" });
    return z.NEVER;
  });

export const wechatImportUrl = z.union([wechatArticleUrl, tiebaArticleUrl], {
  error: "请粘贴微信公众号文章链接或百度贴吧帖子链接。",
});

export const tiebaArticleImageHosts = [
  "tiebapic.baidu.com",
  "imgsrc.baidu.com",
  "imgsa.baidu.com",
  "hiphotos.baidu.com",
] as const;

export function isTiebaArticleImageHost(hostname: string) {
  return tiebaArticleImageHosts.some((host) => host === hostname);
}

export const wechatTiebaSourceSchema = smzdmSourceSchema.extend({
  kind: z.literal("tieba"),
  url: tiebaArticleUrl,
  preservesImageOrder: z.literal(true).optional(),
});
export type WechatTiebaImportSource = z.infer<typeof wechatTiebaSourceSchema>;
export type WechatImportSource = SmzdmSource | WechatTiebaImportSource;

export const wechatLinkQrSizes = ["small", "medium", "large"] as const;
export const wechatLinkQrSchema = z.object({
  enabled: z.boolean(),
  size: z.enum(wechatLinkQrSizes),
});
export const defaultWechatLinkQr = { enabled: false, size: "large" } as const;

export const wechatTextInput = z.object({
  title: z.string().trim().min(1, "请填写文章标题").max(64, "标题最多 64 字"),
  body: z
    .string()
    .min(1, "请填写正文")
    .max(200000)
    .refine((value) => !!value.trim(), "请填写正文"),
  author: z.string().trim().max(16),
  digest: z.string().trim().max(120),
  coverUrl: z
    .string()
    .trim()
    .max(4000)
    .refine((value) => {
      if (!value) return true;
      try {
        const url = new URL(value);
        return isWechatImageUrl(url);
      } catch {
        return false;
      }
    }, "请选择本地图片或填写 HTTPS 图片地址"),
  readMore: wechatReadMoreSchema.optional(),
  linkQr: wechatLinkQrSchema.optional(),
  templateId: wechatTemplateSchema.optional(),
});
export type WechatText = z.infer<typeof wechatTextInput>;
export type WechatStage = "editing" | "sending" | "synced" | "uncertain";
export interface WechatRemote {
  accountId: string;
  uid: string;
  draftId: string;
  url: string;
  revision: number;
  sentAt: string;
}
export interface WechatEdition {
  rootId: string;
  parentId: string;
  number: number;
  requestId: string;
}
export interface WechatDeliveryRecord extends WechatRemote {
  title: string;
  accountName: string;
  action: "created" | "updated" | "verified" | "saved";
  rewriteStyleId?: WechatRewriteStyleId;
  publicationMarkedAt?: string;
  trafficWordUsage?: WechatTrafficWordUsage;
}
export interface WechatEditionSummary {
  id: string;
  number: number;
  title: string;
  stage: WechatStage;
  rewriteStyleId?: WechatRewriteStyleId;
  deliveries: WechatDeliveryRecord[];
}
export type WechatSource =
  | (SmzdmSource & { kind?: never })
  | WechatTiebaImportSource
  | (Omit<SmzdmSource, "url"> & {
      kind: "keyboard-skins";
      url: "";
      batchId: string;
      resourceIds: string[];
    })
  | (Omit<SmzdmSource, "url"> & {
      kind: "resource-catalog";
      url: "";
      catalogId: string;
      snapshotHash: string;
    });
export interface WechatArticle extends WechatText {
  id: string;
  source: WechatSource;
  links: SmzdmResourceLink[];
  revision: number;
  aiAssisted: boolean;
  /** Last explicitly formatted or delivered template, separate from body edits. */
  typesettingVersion?: number;
  /** Last successful article rewrite, separate from the editor's next selected style. */
  rewriteStyleId?: WechatRewriteStyleId;
  /** Editorial input only; never included in the remote draft payload. */
  trafficWords?: WechatTrafficWords;
  edition?: WechatEdition;
  deliveryHistory?: WechatDeliveryRecord[];
  stage: WechatStage;
  message: string;
  remote: WechatRemote | null;
  /** Account intended for a write whose result still needs to be resolved. */
  pendingAccount: { id: string; uid: string } | null;
  /** Persisted immediately after the official save receipt, for crash recovery. No tokens. */
  pendingDraft?: WechatDraftVerification | null;
  createdAt: string;
  updatedAt: string;
}
export interface WechatDetail {
  article: WechatArticle;
  linkQrSupport?: true;
  draftEditorOpened?: boolean;
  resourceTransferSupport?: true;
  templateSupport?: true;
  unifiedCoverSupport?: true;
  coverModelSelection?: true;
  coverVariantSelection?: true;
  coverStyleReferences?: true;
  supportedTemplates?: readonly WechatTemplateId[];
  supportedRewriteStyles?: readonly WechatRewriteStyleId[];
  readMoreEntries?: WechatReadMoreEntry[];
  catalogReadMore?: WechatCatalogReadMore;
  trafficWordPlan?: WechatTrafficWordPlan;
  editions?: WechatEditionSummary[];
  issues: SmzdmIssue[];
  resources: (SmzdmDetail["resources"][number] & {
    transferJob?: Pick<Job, "id" | "stage" | "error">;
  })[];
}
export interface WechatResourceTransferTarget {
  linkId: string;
  accountId?: string;
  copyId?: string;
}
export interface WechatResourceTransferResult {
  detail: WechatDetail;
  queued: number;
  reused: number;
  failed: { linkId: string; message: string }[];
}
export type WechatSummary = Pick<
  WechatArticle,
  | "id"
  | "title"
  | "stage"
  | "updatedAt"
  | "revision"
  | "rewriteStyleId"
  | "edition"
> & {
  sentRevision: number | null;
  sourceTitle?: string;
  materialId?: string;
  editionNumber?: number;
};
export interface WechatDraftPayload extends WechatText {
  key: string;
  uid: string;
  html: string;
  aiAssisted: boolean;
  draftId?: string;
  /** Native “阅读原文” entry; a body anchor is subject to account permissions. */
  sourceUrl?: string;
}
export interface WechatDraftReceipt {
  draftId: string;
  url: string;
}
export interface WechatDraftVerification extends WechatDraftReceipt {
  /** A successful save response, distinct from legacy reconstructed readback proofs. */
  acknowledged?: true;
  title: string;
  html: string;
  coverUrl: string;
  /** Undefined preserves compatibility with previously saved proofs. */
  sourceUrl?: string;
}
export function wechatTargetReceipt(
  article: WechatArticle,
  accountId: string,
): WechatRemote | undefined {
  const value =
    article.remote?.accountId === accountId ? article.remote : undefined;
  if (!value) return undefined;
  const { draftId, url, uid, revision, sentAt } = value;
  return { accountId, draftId, url, uid, revision, sentAt };
}
export interface WechatPort {
  readArticle(url: string): Promise<WechatImportSource>;
  saveDraft(
    account: WebsiteAccount,
    payload: WechatDraftPayload,
    beforeSubmit: () => Promise<void>,
    onReceipt?: (proof: WechatDraftVerification) => Promise<void>,
  ): Promise<WechatDraftReceipt & { draftEditorOpened?: boolean }>;
  verifyDraft?(
    account: WebsiteAccount,
    proof: WechatDraftVerification,
  ): Promise<void>;
  open(account: WebsiteAccount, url?: string): Promise<void>;
}
export const wechatImageBatchLimit = 20;
export type WechatImageGenerationMode =
  "reference" | "theme" | typeof wechatUnifiedCover.id;
const wechatImageTarget = z.object({
  position: z.union([z.literal("cover"), z.number().int().nonnegative()]),
  url: z.string().min(1).max(4000),
});
export const wechatRegenerateImagesInput = z.object({
  id: z.string().min(1).max(100),
  revision: z.number().int().positive(),
  targets: z.array(wechatImageTarget).min(1).max(wechatImageBatchLimit),
  confirmed: z.literal(true),
  style: wechatImageStyleSchema.optional(),
});
export const wechatThemeImagesInput = wechatRegenerateImagesInput
  .extend({
    description: z.string().trim().max(300).optional(),
    style: z.literal(wechatUnifiedCover.id).optional(),
    coverVariant: wechatCoverVariantSchema.optional(),
    model: z.string().trim().min(1).max(200).optional(),
    targets: z
      .array(wechatImageTarget.extend({ url: z.string().max(4000) }))
      .min(1)
      .max(wechatImageBatchLimit),
  })
  .refine(
    ({ style, targets }) =>
      style
        ? targets.length === 1 && targets[0].position === "cover"
        : targets.every(({ url }) => !!url),
    { path: ["targets"], message: "请为当前生成方式选择可用的图片位置。" },
  )
  .refine(
    ({ style, model }) =>
      model === undefined || style === wechatUnifiedCover.id,
    { path: ["model"], message: "仅统一风格封面支持为本次生成指定模型。" },
  )
  .refine(
    ({ style, coverVariant }) =>
      coverVariant === undefined || style === wechatUnifiedCover.id,
    { path: ["coverVariant"], message: "封面风格仅适用于公众号统一风格。" },
  );
export type WechatRegenerateImagesInput = z.infer<
  typeof wechatRegenerateImagesInput
>;
export interface WechatRegenerateImagesResult {
  detail: WechatDetail;
  replaced: number;
  failed: {
    position: WechatRegenerateImagesInput["targets"][number]["position"];
    message: string;
    code?: string;
    model?: string;
  }[];
}
type Contract<A, V> = { args: A; value: V };
export interface WechatContract {
  "wechat.list": Contract<undefined, WechatSummary[]>;
  "wechat.get": Contract<{ id: string }, WechatDetail>;
  "wechat.listModules": Contract<undefined, WechatArticleModule[]>;
  "wechat.saveModule": Contract<
    WechatSaveArticleModuleInput,
    WechatArticleModule[]
  >;
  "wechat.deleteModule": Contract<
    WechatDeleteArticleModuleInput,
    WechatArticleModule[]
  >;
  "wechat.keyboardSkinsOverview": Contract<undefined, KeyboardSkinOverview>;
  "wechat.sampleKeyboardSkins": Contract<
    KeyboardSkinSampleInput,
    KeyboardSkinSample
  >;
  "wechat.createKeyboardSkinsDraft": Contract<
    KeyboardSkinDraftInput,
    WechatDetail
  >;
  "wechat.delete": Contract<{ id: string; revision: number }, WechatSummary[]>;
  "wechat.replaceLink": Contract<
    {
      id: string;
      revision: number;
      linkId: string;
      shareText: string;
      code?: string;
    },
    WechatDetail
  >;
  "wechat.newEdition": Contract<
    { id: string; revision: number; requestId: string; text?: WechatText },
    WechatDetail
  >;
  "wechat.markPublished": Contract<
    {
      id: string;
      sentRevision: number;
      published: boolean;
      accountId?: string;
    },
    WechatDetail
  >;
  "wechat.import": Contract<{ url: string }, WechatDetail>;
  "wechat.save": Contract<
    WechatText & { id: string; revision: number },
    WechatDetail
  >;
  "wechat.resource": Contract<
    { id: string; linkId: string; accountId: string },
    { resourceId: string; copyId: string }
  >;
  "wechat.bindResource": Contract<
    { id: string; linkId: string; copyId: string },
    WechatDetail
  >;
  "wechat.transferResources": Contract<
    { id: string; revision: number; targets: WechatResourceTransferTarget[] },
    WechatResourceTransferResult
  >;
  "wechat.syncLinks": Contract<{ id: string }, WechatDetail>;
  "wechat.publishResourceCatalog": Contract<
    { id: string; revision: number },
    WechatDetail
  >;
  "wechat.format": Contract<{ id: string }, WechatDetail>;
  "wechat.rewrite": Contract<
    { id: string; instruction?: string; styleId?: WechatRewriteStyleId },
    WechatDetail
  >;
  "wechat.saveTrafficWords": Contract<
    { id: string; wordsRevision: number; words: string[] },
    WechatDetail
  >;
  "wechat.generateTitles": Contract<
    { id: string; revision: number; text?: WechatText },
    string[]
  >;
  "wechat.pickImage": Contract<
    { id: string },
    { url: string; name: string } | null
  >;
  "wechat.pasteImage": Contract<
    { id: string },
    { url: string; name: string } | null
  >;
  "wechat.regenerateImages": Contract<
    WechatRegenerateImagesInput,
    WechatRegenerateImagesResult
  >;
  "wechat.generateThemeImages": Contract<
    z.infer<typeof wechatThemeImagesInput>,
    WechatRegenerateImagesResult
  >;
  "wechat.send": Contract<
    { id: string; revision: number; accountId: string; confirmed: true },
    WechatDetail
  >;
  "wechat.recheck": Contract<{ id: string }, WechatDetail>;
  "wechat.resolve": Contract<
    {
      id: string;
      result: "saved" | "not_saved";
      draftId?: string;
      url?: string;
      confirmed: true;
    },
    WechatDetail
  >;
  "wechat.open": Contract<{ accountId: string; id?: string }, boolean>;
}
