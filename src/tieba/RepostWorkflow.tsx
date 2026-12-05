import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { z } from "zod";
import type {
  TiebaPublishingDraft,
  TiebaPublishingResource,
  TiebaPublishingSnapshot,
  TiebaRepostCopy,
} from "../../shared/tieba-publishing";
import { tiebaTargetHasIdentityPause } from "../../shared/tieba-autocare";
import {
  fitTiebaRepostTitle,
  tiebaRepostCommentHint,
  tiebaRepostCommentLimit,
  tiebaRepostLinkPlacementSchema,
  tiebaPublishingResourceLimit,
  tiebaRepostImageUrl,
  tiebaRepostIntakeSchema,
  tiebaPublishingSourceKey,
  tiebaRepostTitleKey,
  tiebaRepostTitleLimit,
  tiebaRepostTitleUnits,
  tiebaResourcePostLengthIssue,
  withTiebaRepostCommentHint,
  withoutTiebaRepostCommentHint,
} from "../../shared/tieba-publishing";
import {
  parseResourceKeywordText,
  preserveResourceTitleMarks,
  resourceKeywordLimit,
} from "../../shared/resource-keywords";
import { resourceImageLimit } from "../../shared/resource-images";
import { providerSchema } from "../../shared/schemas";
import {
  formatShareCopyText,
  normalizeShareCopyText,
} from "../../shared/share-link-text";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { formatTime } from "../lib/format";
import { parseResourceTagInput } from "../lib/resource-tag-input";
import { useAppNavigation } from "../state";
import { useFeedbackActions } from "../state/feedback";
import {
  Button,
  Empty,
  Field,
  LoadingState,
  Notice,
  Panel,
  Status,
} from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Select } from "../ui/Select";
import { ActionBar } from "../ui/ActionBar";
import { WorkflowProgress } from "../ui/WorkflowProgress";
import { Workspace } from "../ui/Workspace";
import { wechatImagePreviewUrl } from "../wechat/image-preview";
import {
  openPublishingResources,
  repostPublishingRows,
} from "../zhidao/repost-handoff";
import {
  publishingBackendPending,
  publishingStatus,
} from "../tieba-publishing/view";
import { tiebaAccountLabel } from "./account-label";
import { TodayPostStatistics, useTodayPostStatistics } from "./TodayPostStatistics";
import { AddForums } from "./AddForums";
import { RepostResources } from "./RepostResources";
import {
  emptyRepostIntake,
  RepostIntake,
  repostIntakeDraftSchema,
  repostIntakeKeywords,
  type RepostIntakeDraft,
} from "./RepostIntake";
import "./repost.css";

const steps = [
  "读取原帖",
  "确认录入数据",
  "转存与分享",
  "选择账号与贴吧",
  "审阅并发帖",
  "标记已入库",
] as const;
const [
  readStep,
  intakeStep,
  transferStep,
  accountStep,
  publishStep,
  recordStep,
] = [0, 1, 2, 3, 4, 5] as const;
const librarySteps = [
  "读取资源",
  "确认资源信息",
  "本人分享",
  steps[accountStep],
  steps[publishStep],
];

export const repostPostSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  forum: z.string(),
  resourceRecorded: z.boolean().optional(),
});
const linkSchema = z.object({
  provider: providerSchema,
  shareKey: z.string(),
  url: z.string(),
  code: z.string(),
  location: z.enum(["正文", "评论", "楼主回复", "手动补录"]),
});
type RepostLink = z.infer<typeof linkSchema>;

function formatRepostLinks(links: RepostLink[]) {
  return links
    .map(({ url, code }) => formatShareCopyText(url, code))
    .join("\n");
}

function withoutShareSuffix(text: string, suffix: string) {
  const normalized = normalizeShareCopyText(text);
  const body = normalized.trimEnd();
  const managed = normalizeShareCopyText(suffix).trim();
  return managed && (body === managed || body.endsWith(`\n${managed}`))
    ? body.slice(0, -managed.length).trimEnd()
    : normalized;
}

async function parseRepostLinks(text: string, previous: RepostLink[]) {
  const links = new Map<string, RepostLink>();
  const matches = [...text.matchAll(/https?:\/\/[^\s<>"'，。；）)]+/gi)];
  if (!matches.length && text.trim())
    throw new Error("请填写完整的网盘分享链接。");

  for (const [index, match] of matches.entries()) {
    const start = match.index;
    const share = await ipc("share.parse", {
      text: text.slice(start, matches[index + 1]?.index).trim(),
    }).catch((cause: unknown) => {
      const detail = cause instanceof Error ? cause.message : "请检查链接。";
      throw new Error(`第 ${index + 1} 个链接：${detail}`);
    });
    const existing = links.get(share.url);
    const location = previous.find(({ url }) => url === share.url)?.location;
    if (!existing || share.code) {
      links.set(share.url, { ...share, location: location ?? "手动补录" });
    }
    if (links.size > tiebaPublishingResourceLimit)
      throw new Error(
        `每次转帖最多处理 ${tiebaPublishingResourceLimit} 个网盘链接。`,
      );
  }
  return [...links.values()];
}

const sourceSchema = z.object({
  title: z.string(),
  body: z.string(),
  forum: z.string(),
  author: z.string(),
  images: z.array(z.string()),
  links: z.array(linkSchema),
  omittedLinks: z.number(),
  truncated: z.boolean(),
  repliesRead: z.boolean(),
  repliesCount: z.number().optional(),
});
const formSchema = z
  .object({
    source: sourceSchema.nullable(),
    extraLinks: z.array(linkSchema),
    editedLinks: z.array(linkSchema).nullable().default(null),
    linkText: z.string().nullable().default(null),
    excluded: z.array(z.string()),
    drives: z.record(z.string(), z.string()),
    imageSelection: z
      .array(z.string())
      .max(resourceImageLimit)
      .nullable()
      .default(null),
    intake: repostIntakeDraftSchema.optional(),
    title: z.string().nullable(),
    body: z.string().nullable(),
    addedShares: z.string(),
    targetCopies: z.record(z.string(), z.object({ title: z.string(), body: z.string() })).default({}),
    editTargetId: z.string().nullable().default(null),
    accountId: z.string().nullable(),
    targetId: z.string().nullable().default(null),
    targetIds: z.array(z.string()).nullable().default(null),
    draftVersions: z
      .array(z.object({ id: z.string(), version: z.number() }))
      .nullable()
      .default(null),
    linkPlacement: tiebaRepostLinkPlacementSchema.nullable().default(null),
    version: z.number().nullable(),
    step: z
      .number()
      .int()
      .min(0)
      .max(steps.length - 1)
      .nullable()
      .default(null),
    furthestStep: z
      .number()
      .int()
      .min(0)
      .max(steps.length - 1)
      .default(readStep),
  })
  .transform((draft) => {
    const targetIds =
      draft.targetIds ?? (draft.targetId ? [draft.targetId] : null);
    if (draft.intake) {
      const keywords = draft.intake.keywords;
      if (!keywords) return { ...draft, targetIds, intake: draft.intake };
      const source = `${draft.intake.title ?? draft.source?.title ?? ""}\n${keywords.seeds}\n${keywords.text}`;
      const preserveLines = (text: string) =>
        text.split("\n").map((line) => preserveResourceTitleMarks(line, source)).join("\n");
      return {
        ...draft,
        targetIds,
        intake: {
          ...draft.intake,
          keywords: { seeds: preserveLines(keywords.seeds), text: preserveLines(keywords.text) },
        },
      };
    }
    // Older drafts at the transfer step review the metadata first. Drafts that
    // already picked an account or reached publishing resume their original step.
    const resume = (index: number) =>
      index >= transferStep ? Math.min(index + 1, recordStep) : index;
    return {
      ...draft,
      targetIds,
      intake: emptyRepostIntake,
      step: draft.step === null ? null : resume(draft.step),
      furthestStep: resume(draft.furthestStep),
    };
  });
const defaults: z.infer<typeof formSchema> = {
  source: null,
  extraLinks: [],
  editedLinks: null,
  linkText: null,
  excluded: [],
  drives: {},
  imageSelection: null,
  intake: emptyRepostIntake,
  title: null,
  body: null,
  addedShares: "",
  targetCopies: {},
  editTargetId: null,
  accountId: null,
  targetId: null,
  targetIds: null,
  draftVersions: null,
  linkPlacement: null,
  version: null,
  step: null,
  furthestStep: 0,
};

function repostDrafts(
  snapshot: TiebaPublishingSnapshot | null,
  sourceKey: string,
) {
  return (snapshot?.drafts ?? [])
    .filter((draft) => tiebaPublishingSourceKey(draft) === sourceKey)
    .sort((left, right) => (left.repostOrder ?? 0) - (right.repostOrder ?? 0));
}

function repostVersions(drafts: TiebaPublishingDraft[]) {
  return drafts.map(({ id, version }) => ({ id, version }));
}

export function RepostWorkflow({
  workspace,
  post,
  libraryResource,
  librarySnapshot,
  onBack,
  onRecorded,
}: {
  workspace: string;
  onBack(): void;
} & (
  | {
      post: z.infer<typeof repostPostSchema>;
      libraryResource?: never;
      librarySnapshot?: never;
      onRecorded(): void;
    }
  | {
      post?: never;
      libraryResource: TiebaPublishingResource & { category: string; image?: string; savedDraftId?: string };
      librarySnapshot: ReturnType<typeof useIpcQuery<"tieba.publishing.snapshot">>;
      onRecorded?: never;
    }
)) {
  const { navigate } = useAppNavigation();
  const { notify } = useFeedbackActions();
  const threadId = post?.id;
  const sourceResourceId = libraryResource?.resourceId;
  const sourceKey = tiebaPublishingSourceKey({ sourceThreadId: threadId, sourceResourceId });
  const sourceTitle = post ? post.title : libraryResource.title;
  const firstStep = libraryResource ? accountStep : readStep;
  const lastStep = libraryResource ? publishStep : recordStep;
  const form = useLocalDraft(
    `tieba-repost-v1:${workspace}:${threadId ?? sourceKey}`,
    defaults,
    formSchema.parse,
  );
  const { value, update } = form;
  const [openingSavedDraft, setOpeningSavedDraft] = useState(!!libraryResource?.savedDraftId);
  const [pending, setPending] = useState("");
  const [recorded, setRecorded] = useState(post?.resourceRecorded === true);
  const [preview, setPreview] = useState(false);
  const [copyProgress, setCopyProgress] = useState<{
    position: number;
    total: number;
    forumName: string;
  }>();
  const [undoCopies, setUndoCopies] = useState<Record<string, TiebaRepostCopy | undefined>>({});
  const [postedUrls, setPostedUrls] = useState<Record<string, string>>({});
  const [manualLink, setManualLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const [keywordSearching, setKeywordSearching] = useState(false);
  const [syncingForumKey, setSyncingForumKey] = useState("");
  const [forumSyncResults, setForumSyncResults] = useState<
    Record<string, { count?: number; error?: string }>
  >({});
  const forumSyncLock = useRef(false);
  const attemptedForumSync = useRef(new Set<string>());
  const automaticRead = useRef(false);
  const locked = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stepRegion = useRef<HTMLDivElement>(null);
  const sourceLinksInput = useRef<HTMLTextAreaElement>(null);
  const source = value.source;
  const intakeTitle =
    value.intake.title ?? (source?.title || sourceTitle).slice(0, 200);
  const intakeFields = {
    ...value.intake,
    category: libraryResource?.category || value.intake.category,
    title: intakeTitle,
    summary: value.intake.summary ?? source?.body ?? libraryResource?.summary ?? "",
    keywords: value.intake.keywords ?? repostIntakeKeywords(intakeTitle),
  };
  const keywordSource = `${intakeTitle}\n${intakeFields.keywords.seeds}\n${intakeFields.keywords.text}`;
  const searchKeywords = parseResourceKeywordText(
    intakeFields.keywords.text.split("\n").map((word) => preserveResourceTitleMarks(word, keywordSource)).join("\n"),
  );
  const intake = tiebaRepostIntakeSchema.safeParse({
    ...intakeFields,
    tags: parseResourceTagInput(intakeFields.tags),
    searchKeywords,
  });
  const updateIntake = (patch: Partial<RepostIntakeDraft>) =>
    update({ intake: { ...value.intake, ...patch } });
  const links = value.editedLinks ?? [
    ...(source?.links ?? []),
    ...value.extraLinks,
  ];
  const formattedLinks = formatRepostLinks(links);
  const linksChanged =
    value.linkText !== null && value.linkText !== formattedLinks;
  const images = [
    ...new Set(
      (source?.images ?? (libraryResource?.image ? [libraryResource.image] : []))
        .map(tiebaRepostImageUrl)
        .filter((url) => url !== null),
    ),
  ];
  const resources = useIpcQuery(
    "tieba.publishing.repostResources",
    {
      urls: links.map((link) => link.url),
    },
    { enabled: !libraryResource && links.length > 0, keepPrevious: true },
  );
  const repostSnapshot = useIpcQuery("tieba.publishing.snapshot", undefined, {
    enabled: !librarySnapshot,
    keepPrevious: true,
  });
  const publishing = librarySnapshot ?? repostSnapshot;
  const savedDrafts = repostDrafts(publishing.data, sourceKey);
  const awaitingReceipt = savedDrafts.find(
    (draft) =>
      draft.status !== "verified" &&
      (!!draft.submittedAt || draft.status === "submitting"),
  );
  const completed = savedDrafts.filter(
    (draft) => draft.status === "verified",
  ).length;
  const saved =
    awaitingReceipt ??
    savedDrafts.find((draft) => draft.status !== "verified") ??
    savedDrafts[0];
  const handedOff = awaitingReceipt !== undefined;
  const batchLocked = handedOff || completed > 0;
  const postedUrl = saved ? (postedUrls[saved.id] ?? "") : "";
  const imageSelection = value.imageSelection ?? saved?.repostImageUrls;
  const imageUrls = imageSelection
    ? source
      ? images.filter((url) => imageSelection.includes(url))
      : imageSelection
    : images.slice(0, resourceImageLimit);
  const draftImageUrls = batchLocked
    ? (saved?.repostImageUrls ?? [])
    : imageUrls;
  const confirmed = completed > 0 && completed === savedDrafts.length;
  const step = openingSavedDraft
    ? publishStep
    : value.step ?? (confirmed ? lastStep : batchLocked ? publishStep : firstStep);
  const chosen = links.filter(({ url }) => !value.excluded.includes(url));
  const byUrl = new Map(resources.data?.map((item) => [item.url, item]));
  const shares = libraryResource
    ? [libraryResource]
    : chosen.flatMap(({ url }) => {
        const share = byUrl.get(url)?.share;
        return share ? [share] : [];
      });
  const copyIds = [...new Set(shares.map(({ copyId }) => copyId))];
  const transferReady =
    !!libraryResource ||
    (shares.length > 0 && shares.length === chosen.length && !resources.error);
  const repostTargetIds = publishing.data?.repostTargetIds;
  const targets =
    publishing.data?.targets.filter(
      (target) =>
        (repostTargetIds?.includes(target.id) ?? !target.paused) &&
        publishing.data?.accounts.some(
          (account) =>
            account.id === target.accountId &&
            account.uid === target.uid &&
            account.status === "connected",
        ),
    ) ?? [];
  const accounts = publishing.data?.accounts ?? [];
  const todayStats = useTodayPostStatistics(step === accountStep && accounts.length > 0);
  const preferredAccount = batchLocked
    ? saved?.accountId
    : (value.accountId ?? saved?.accountId);
  const accountId =
    accounts.find(({ id }) => id === preferredAccount)?.id ??
    targets[0]?.accountId ??
    accounts.find(({ uid, status }) => !!uid && status === "connected")?.id ??
    accounts[0]?.id ??
    "";
  const account = accounts.find(({ id }) => id === accountId);
  const blockingRepost = publishing.data?.drafts.find(
    (draft) => {
      const key = tiebaPublishingSourceKey(draft);
      return key && key !== sourceKey && draft.accountId === accountId &&
        draft.uid === account?.uid && draft.submittedAt &&
        (draft.status === "uncertain" || draft.status === "pending_review");
    },
  );
  const accountConnected = account?.status === "connected" && !!account.uid;
  const forumSyncKey = accountConnected ? `${accountId}:${account.uid}` : "";
  const currentForumSync = forumSyncResults[forumSyncKey];
  const syncingCurrentForums =
    !!forumSyncKey && syncingForumKey === forumSyncKey;
  const followedForumSyncs = publishing.data?.followedForumSyncs;
  const followedForumSync = followedForumSyncs?.find(
    ({ accountId: id, uid }) => id === accountId && uid === account?.uid,
  );
  const eligibleTargets = targets.filter(
    (target) => target.accountId === accountId,
  );
  const accountTargets =
    publishing.data?.targets.filter(
      (target) => target.accountId === accountId && target.uid === account?.uid,
    ) ?? [];
  const identityPaused = accountTargets.some(tiebaTargetHasIdentityPause);
  const hasCachedFollows = accountTargets.some(
    (target) =>
      target.followed === true ||
      (target.followed == null && target.source === "followed"),
  );
  const syncedCount = followedForumSync?.count ?? currentForumSync?.count;
  const syncStatus = syncingCurrentForums
    ? "正在核验账号并读取官网关注列表。"
    : !accountConnected
      ? "请在账号管理完成该账号登录，返回后会自动同步。"
      : syncedCount === 0
        ? "官网关注列表为空。"
        : followedForumSync
          ? `上次同步 ${formatTime(followedForumSync.syncedAt)}`
          : syncedCount !== undefined
            ? `已同步 ${syncedCount} 个关注吧。`
            : identityPaused
              ? "本地已有关注吧，等待重新核验账号。"
              : hasCachedFollows
                ? "当前显示本地关注吧记录。"
                : "等待同步官网关注列表。";
  const targetIds = batchLocked
    ? savedDrafts.map(({ targetId }) => targetId)
    : (
        value.targetIds ??
        (savedDrafts.length
          ? savedDrafts.map(({ targetId }) => targetId)
          : eligibleTargets.slice(0, 1).map(({ id }) => id))
      ).filter((id) => eligibleTargets.some((target) => target.id === id));
  const manyTargets = targetIds.length > 1;
  const canSaveBatch =
    !manyTargets || publishing.data?.repostBatchSupported === true;
  const canSaveSource = !libraryResource || publishing.data?.resourceHandoffSupported === true;
  const forumCopySupported = publishing.data?.repostForumCopySupported === true;
  const editTargetId = targetIds.find((id) => id === value.editTargetId) ?? targetIds[0];
  const activeTargetId = step === publishStep && forumCopySupported &&
    (manyTargets || !!value.targetCopies[editTargetId]) ? editTargetId : undefined;
  const undoKey = activeTargetId ?? "";
  const beforeOptimization = undoCopies[undoKey];
  const linkPlacement =
    (batchLocked
      ? saved?.linkPlacement
      : (value.linkPlacement ?? saved?.linkPlacement)) ?? "body";
  const inComment = linkPlacement === "comment";
  const commentPending =
    inComment &&
    handedOff &&
    !confirmed &&
    saved?.receipt?.status === "verified";
  const commentSupported = !!publishing.data?.repostCommentSupported;
  const automaticPublishing = !!publishing.data?.automaticRepostSupported;
  const oneClickPublishing = automaticPublishing && publishing.data?.repostResumeSupported &&
    (!handedOff || saved?.automaticRepost);
  const automaticCommentReady =
    automaticPublishing && commentPending && saved?.automaticRepost && !saved.commentSubmittedAt;
  const verificationStage = saved?.waitingForVerification;
  const shareLinks = copyIds.map((id) => {
    const share = shares.find(({ copyId }) => copyId === id)!;
    return formatShareCopyText(share.url, share.code);
  });
  const shareText = shareLinks.join("\n\n");
  const commonDraft = savedDrafts[0];
  const byTarget = new Map(savedDrafts.map((draft) => [draft.targetId, draft]));
  function getCopy(targetId?: string, includeShares = true) {
    const targetDraft = targetId ? byTarget.get(targetId) : undefined;
    const own = targetId ? value.targetCopies[targetId] : undefined;
    const distinct = targetDraft && (
      targetDraft.title !== commonDraft?.title || targetDraft.body !== commonDraft?.body
    ) ? targetDraft : undefined;
    const baseline = distinct ?? commonDraft;
    const title = own?.title ?? distinct?.title ?? value.title ?? baseline?.title ??
      fitTiebaRepostTitle(source?.title ?? sourceTitle);
    const rawBody = own?.body ?? distinct?.body ?? value.body ?? baseline?.body ??
      source?.body.slice(0, 10000) ?? libraryResource?.summary.slice(0, 9500) ?? "";
    const previousShares = baseline?.resources
      .map(({ url, code }) => formatShareCopyText(url, code)).join("\n\n") ?? "";
    const baseBody = withoutTiebaRepostCommentHint(withoutShareSuffix(
      rawBody,
      distinct || own ? previousShares : value.addedShares || previousShares,
    ));
    const existingLinks = new Set(baseBody.match(/https?:\/\/[^\s<>"'，。；）)]+/gu));
    const insertedShares = includeShares && !inComment && transferReady
      ? shareLinks.filter((link) => !(link.includes("\n") ? baseBody.includes(link) : existingLinks.has(link))).join("\n\n")
      : "";
    const body = inComment
      ? withTiebaRepostCommentHint(baseBody.trim())
      : normalizeShareCopyText([baseBody.trim(), insertedShares].filter(Boolean).join("\n\n"));
    return { title, rawBody, baseBody, body, insertedShares };
  }
  const { title, rawBody, baseBody, body, insertedShares } = batchLocked
    ? { title: saved?.title ?? "", rawBody: saved?.body ?? "", baseBody: saved?.body ?? "", body: saved?.body ?? "", insertedShares: "" }
    : getCopy(activeTargetId, step === publishStep);
  const reviewedCopies = batchLocked ? [] : targetIds.map((targetId) => {
    const copy = getCopy(forumCopySupported ? targetId : undefined);
    return { targetId, title: copy.title.trim(), body: copy.body };
  });
  const invalidCopy = reviewedCopies.find((copy) => tiebaResourcePostLengthIssue(copy.title, copy.body, true));
  const commentBody = batchLocked ? (saved?.commentBody ?? "") : shareText;
  const hasChanges =
    !savedDrafts.length ||
    savedDrafts.length !== targetIds.length ||
    savedDrafts.some(
      (draft, index) =>
        draft.targetId !== targetIds[index] ||
        draft.title !== reviewedCopies[index]?.title ||
        draft.body !== reviewedCopies[index]?.body ||
        (draft.linkPlacement ?? "body") !== linkPlacement ||
        (draft.repostImageUrls ?? []).join("\n") !== imageUrls.join("\n") ||
        draft.resources.map(({ copyId }) => copyId).join() !== copyIds.join() ||
        draft.resources.some(
          (resource) =>
            !shares.some(
              (share) =>
                share.copyId === resource.copyId &&
                share.resourceRevision === resource.resourceRevision &&
                share.shareVersion === resource.shareVersion,
            ),
        ),
    );
  const stale =
    !batchLocked &&
    (value.draftVersions
      ? value.draftVersions.length !== savedDrafts.length ||
        value.draftVersions.some(
          ({ id, version }) =>
            !savedDrafts.some(
              (draft) => draft.id === id && draft.version === version,
            ),
        )
      : !!saved && value.version !== null && value.version !== saved.version);
  const working = !!pending || !!publishing.data?.busy;
  const failedBeforeSubmit =
    !working &&
    saved?.automaticRepost &&
    saved.status === "ready" &&
    !saved.submittedAt;
  const ready = batchLocked
    ? saved?.status === "ready" || saved?.status === "draft"
    : !hasChanges && savedDrafts.every((draft) => draft.status === "ready");
  const validTarget = !syncingCurrentForums && targetIds.length > 0;
  const directory = useIpcQuery("tieba.autocare.snapshot", undefined, {
    enabled:
      step === accountStep &&
      !batchLocked &&
      accountConnected &&
      !eligibleTargets.length,
  });
  const maxStep = confirmed
    ? lastStep
    : batchLocked
      ? publishStep
      : !transferReady
        ? transferStep
        : !validTarget || !canSaveBatch
          ? accountStep
          : publishStep;
  const furthestStep = Math.max(step, value.furthestStep);
  const canOpenStep = (index: number) =>
    index >= firstStep &&
    index <= lastStep &&
    !pending &&
    !keywordSearching &&
    (index < step ||
      (index <= maxStep &&
        index <= Math.max(furthestStep, step + 1) &&
        (libraryResource || index <= intakeStep || batchLocked || intake.success) &&
        (step !== readStep ||
          batchLocked ||
          !linksChanged ||
          index === intakeStep)));
  const openStep = (index: number) => {
    if (index === step || !canOpenStep(index)) return;
    const advance = (patch: Partial<typeof value> = {}) => {
      setOpeningSavedDraft(false);
      update({
        ...patch,
        step: index,
        furthestStep: Math.max(furthestStep, index),
      });
      requestAnimationFrame(() => {
        const region = stepRegion.current;
        region?.closest(".workspace-scroll")?.scrollTo({ top: 0 });
        region?.focus({ preventScroll: true });
      });
    };
    const text = value.linkText;
    if (step === readStep && !batchLocked && linksChanged && text !== null) {
      void run("source-links", async () => {
        try {
          const editedLinks = await parseRepostLinks(text, [
            ...links,
            ...(source?.links ?? []),
          ]);
          setLinkError("");
          advance({ editedLinks, extraLinks: [], linkText: null });
        } catch (cause) {
          setLinkError(
            cause instanceof Error ? cause.message : "请检查网盘链接。",
          );
          sourceLinksInput.current?.focus();
        }
      });
      return;
    }
    if (!batchLocked && step === intakeStep && index > intakeStep)
      advance({ intake: intakeFields });
    else advance(step === readStep && !batchLocked ? { linkText: null } : {});
  };
  const stepStatus = [
    source
      ? links.length
        ? "原帖已读取，转帖稿可直接编辑。"
        : "未识别到网盘链接，可在上方补录。"
      : "可抓取原帖，也可手动填写网盘链接和转帖稿。",
    !intakeTitle.trim()
      ? "请填写资源标题。"
      : searchKeywords.length > resourceKeywordLimit
        ? `最多录入 ${resourceKeywordLimit} 个关键词。`
        : intake.success
          ? "确认后继续转存。"
          : "请检查资源分类、标签和说明。",
    transferReady ? "所选本人分享已就绪。" : "请准备所选链接的本人分享。",
    validTarget
      ? `已选 ${targetIds.length} 个贴吧。`
      : "请选择发帖账号与目标贴吧。",
    verificationStage
      ? "等待官网验证，完成后自动继续。"
      : pending === "publish"
        ? saved?.status === "submitting" || (batchLocked && !handedOff)
          ? saved?.message || "正在发布并核对。"
          : "正在发布并核对。"
      : saved?.status === "submitting" && saved.automaticRepost
        ? saved.message
        : confirmed
      ? "官网已核实发布结果。"
      : commentPending
        ? automaticCommentReady
          ? saved.message
          : saved?.automaticRepost
            ? oneClickPublishing ? saved.message : "主题帖已核实，链接评论结果待核对。"
            : "主题帖已核实，待提交并核对链接评论。"
        : pending === "optimize"
          ? copyProgress?.forumName
            ? `正在优化「${copyProgress.forumName}」的标题和正文…`
            : "正在结合资源关键词优化标题和正文…"
          : pending === "save"
            ? "正在保存并检查稿件…"
            : batchLocked && !handedOff
              ? working && automaticPublishing
                ? (saved?.message ?? "正在发布…")
                : `已核实 ${completed} / ${targetIds.length} 个贴吧，可继续到「${saved?.forumName}」。`
              : !handedOff
                ? saved && !hasChanges
                  ? saved.status === "ready"
                    ? failedBeforeSubmit
                      ? "稿件已保留，可以继续发布。"
                      : saved.message
                    : `已保存草稿。${saved.message}`
                  : (invalidCopy && `「${eligibleTargets.find(({ id }) => id === invalidCopy.targetId)?.name ?? "目标贴吧"}」的稿件需调整。 ${tiebaResourcePostLengthIssue(invalidCopy.title, invalidCopy.body, true)}`) ||
                    tiebaResourcePostLengthIssue(title, body, true) ||
                    (oneClickPublishing
                      ? "发布时会自动保存检查，并核对官网结果。"
                      : automaticPublishing ? "保存并检查后可开始发布。"
                      : "保存并检查后可打开官网填稿。")
                : "核对到官网发布结果后可继续。",
    recorded ? "流量帖已标记为已入库。" : "完成后可返回流量帖列表。",
  ][step];

  const run = useCallback(
    async (key: string, action: () => Promise<unknown>) => {
      if (locked.current) return;
      locked.current = true;
      setPending(key);
      try {
        await action();
      } catch (cause) {
        const message =
          cause instanceof Error ? cause.message : "操作暂未完成，请重试。";
        notify(
          publishingBackendPending(message)
            ? "请应用顶部的后端更新后重试。"
            : message,
          "error",
        );
      } finally {
        setPending("");
        locked.current = false;
      }
    },
    [notify],
  );
  const generateIntakeMetadata = () => {
    void run("intake-ai", async () => {
      const { category, tags } = await ipc("resource.suggestIntakeMetadata", {
        title: intakeFields.title,
        summary: intakeFields.summary,
      });
      if (!mounted.current) return;
      const mergedTags = parseResourceTagInput(
        [intakeFields.tags, ...tags.map((tag) => preserveResourceTitleMarks(tag, keywordSource))].join("\n"),
      );
      updateIntake({ category, tags: mergedTags.slice(0, 30).join("，") });
      notify("已填入 AI 建议，请核对分类和标签。", "success");
    });
  };
  const { reload: reloadPublishing, setData: setPublishing } = publishing;
  const { setData: setDirectory } = directory;
  const syncFollowedForums = useCallback(
    async (id: string, key: string, automatic: boolean) => {
      if (forumSyncLock.current || !key) return;
      forumSyncLock.current = true;
      attemptedForumSync.current.add(key);
      setSyncingForumKey(key);
      setForumSyncResults((current) => ({ ...current, [key]: {} }));
      try {
        const synced = await ipc("tieba.autocare.sync", { accountId: id });
        setDirectory(synced);
        const current = synced.accounts.find((item) => item.id === id);
        const count = synced.targets.filter(
          (target) =>
            target.accountId === id &&
            target.uid === current?.uid &&
            target.followed === true,
        ).length;
        setForumSyncResults((results) => ({ ...results, [key]: { count } }));
        let latest: TiebaPublishingSnapshot;
        try {
          latest = await ipc("tieba.publishing.snapshot");
          setPublishing(latest);
        } catch {
          reloadPublishing();
          notify("关注吧已同步，正在重新读取转帖列表。", "warning");
          return;
        }
        if (!automatic) {
          const total =
            latest.followedForumSyncs?.find(
              (sync) => sync.accountId === id && sync.uid === current?.uid,
            )?.count ?? count;
          notify(`已同步 ${total} 个关注吧。`, total ? "success" : "info");
        }
      } catch (cause) {
        const error =
          cause instanceof Error ? cause.message : "关注吧同步失败，请重试。";
        setForumSyncResults((results) => ({ ...results, [key]: { error } }));
      } finally {
        forumSyncLock.current = false;
        setSyncingForumKey("");
      }
    },
    [notify, reloadPublishing, setDirectory, setPublishing],
  );
  const needsForumSync =
    forumSyncKey &&
    (!followedForumSync
      ? !!followedForumSyncs || !hasCachedFollows
      : account?.unverified && identityPaused);
  useEffect(() => {
    if (
      libraryResource || step !== accountStep ||
      batchLocked ||
      working ||
      syncingForumKey ||
      !needsForumSync ||
      attemptedForumSync.current.has(forumSyncKey)
    )
      return;
    void syncFollowedForums(accountId, forumSyncKey, true);
  }, [
    step,
    libraryResource,
    batchLocked,
    working,
    syncingForumKey,
    needsForumSync,
    forumSyncKey,
    accountId,
    syncFollowedForums,
  ]);
  const loadSource = useCallback(
    () => threadId &&
      run("source", async () => {
        const next = await ipc("tieba.publishing.repostSource", {
          threadId,
        });
        const scannedLinks = next.links.filter(
          (link) => !value.extraLinks.some(({ url }) => url === link.url),
        );
        const available =
          tiebaPublishingResourceLimit - value.extraLinks.length;
        update({
          source: {
            ...next,
            links: scannedLinks.slice(0, available),
            omittedLinks:
              next.omittedLinks + Math.max(0, scannedLinks.length - available),
          },
        });
      }),
    [threadId, value.extraLinks, run, update],
  );
  const needsSourceRead =
    source?.repliesCount === undefined ||
    (source.links.length === 0 &&
      value.extraLinks.length === 0 &&
      value.editedLinks === null &&
      value.linkText === null);
  useEffect(() => {
    if (
      step !== readStep ||
      batchLocked ||
      !needsSourceRead ||
      automaticRead.current ||
      (!publishing.data && !publishing.error)
    )
      return;
    automaticRead.current = true;
    void loadSource();
  }, [
    step,
    batchLocked,
    needsSourceRead,
    publishing.data,
    publishing.error,
    loadSource,
  ]);

  const linkEntry = !batchLocked &&
    links.length < tiebaPublishingResourceLimit && (
      <form
        className="tieba-repost-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (!manualLink.trim()) return;
          void run("link", async () => {
            const share = await ipc("share.parse", { text: manualLink });
            if (links.some(({ url }) => url === share.url))
              throw new Error("该网盘链接已添加，可在列表中调整提取码。");
            const link: RepostLink = { ...share, location: "手动补录" };
            update(
              value.editedLinks
                ? { editedLinks: [...links, link] }
                : { extraLinks: [...value.extraLinks, link] },
            );
            setManualLink("");
          });
        }}
      >
        <input
          aria-label="补录网盘链接"
          placeholder="粘贴需要补录的分享链接及提取码"
          value={manualLink}
          maxLength={8000}
          onChange={(event) => setManualLink(event.target.value)}
        />
        <Button
          type="submit"
          size="compact"
          disabled={working || !manualLink.trim()}
        >
          添加链接
        </Button>
      </form>
    );
  const edit = (patch: Partial<typeof value>) =>
    update({
      version: value.version ?? saved?.version ?? null,
      draftVersions:
        value.draftVersions ??
        (publishing.data ? repostVersions(savedDrafts) : null),
      ...patch,
    });
  const editCopy = (patch: Partial<TiebaRepostCopy>) => {
    setUndoCopies((existing) => ({ ...existing, [undoKey]: undefined }));
    if (activeTargetId) {
      edit({ targetCopies: {
        ...value.targetCopies,
        [activeTargetId]: { title, body: baseBody, ...patch },
      } });
    } else edit({ ...patch, ...(patch.body !== undefined && { addedShares: "" }) });
  };
  const optimizeCopy = () =>
    void run("optimize", async () => {
      const forums = targetIds.map((id) => ({
        id: forumCopySupported ? id : undefined,
        name: eligibleTargets.find((target) => target.id === id)?.name ?? "目标贴吧",
      }));
      const targetCopies = { ...value.targetCopies };
      const previousCopies = { ...undoCopies };
      const resourceIds = [...new Set(shares.map(({ resourceId }) => resourceId))];
      const titles = new Map(forums.flatMap(({ id }) =>
        id && (value.targetCopies[id] || byTarget.has(id)) ? [[id, getCopy(id).title] as const] : [],
      ));
      const failures: string[] = [];
      try {
        for (const [index, { id, name }] of forums.entries()) {
          const copy = getCopy(id);
          const otherTitles = manyTargets
            ? [...new Set([...titles]
              .filter(([targetId]) => targetId !== id)
              .map(([, title]) => title.trim())
              .filter((title) => title.length >= 3 && tiebaRepostTitleUnits(title) <= tiebaRepostTitleLimit))]
            : [];
          setCopyProgress({ position: index + 1, total: forums.length, forumName: name });

          let optimized: TiebaRepostCopy;
          try {
            optimized = await ipc("tieba.publishing.optimizeRepost", {
              title: copy.title,
              body: copy.baseBody,
              resourceTitle: intakeTitle,
              summary: intakeFields.summary.slice(0, 30000),
              keywords: searchKeywords,
              resourceIds,
              ...(forumCopySupported && { forumName: name }),
              ...(otherTitles.length > 0 && { otherTitles }),
            });
            if (otherTitles.some((title) => tiebaRepostTitleKey(title) === tiebaRepostTitleKey(optimized.title)))
              throw new Error("优化后的标题与本批其他贴吧重复，请重试优化。");
          } catch (error) {
            if (!mounted.current) return;
            const message = error instanceof Error ? error.message : "请重试优化。";
            if (publishingBackendPending(message)) throw error;
            if (id) titles.set(id, copy.title);
            failures.push(`「${name}」优化失败。${message}`);
            continue;
          }

          if (!mounted.current) return;
          previousCopies[id ?? ""] = { title: copy.title, body: copy.baseBody };
          setUndoCopies({ ...previousCopies });
          if (id) {
            titles.set(id, optimized.title);
            targetCopies[id] = optimized;
            edit({ targetCopies: { ...targetCopies } });
          } else edit({ ...optimized, addedShares: "" });
          setPreview(false);
        }
      } finally {
        if (mounted.current) setCopyProgress(undefined);
      }

      if (failures.length) {
        const updated = forums.length - failures.length;
        if (!updated) throw new Error(failures.join(" "));
        notify(`已优化 ${updated} / ${forums.length} 个贴吧。${failures.join(" ")}`, "warning");
      } else {
        notify(manyTargets ? `已优化 ${forums.length} 个贴吧的标题和正文。` : "已优化标题和正文，可以继续编辑。", "success");
      }
    });
  const titleUnits = tiebaRepostTitleUnits(title.trim());
  const draftFields = (
    <div className="tieba-repost-draft">
      <Field
        label={libraryResource ? "发帖标题" : "转帖标题"}
        hint={`已用 ${titleUnits} / ${tiebaRepostTitleLimit} 个单位 · 汉字和全角符号计 2，英数和半角空格计 1`}
      >
        <input
          value={title}
          maxLength={tiebaRepostTitleLimit}
          aria-invalid={titleUnits > tiebaRepostTitleLimit || undefined}
          disabled={batchLocked || (step === publishStep && working)}
          onChange={(event) => editCopy({ title: event.target.value })}
        />
      </Field>
      <Field
        label={libraryResource ? "发帖正文" : "转帖正文"}
        hint={
          step === readStep
            ? "可先整理正文，本人分享会在审阅时加入。"
            : inComment
              ? batchLocked
                ? "网盘链接挂载在评论。"
                : `网盘链接放在评论，正文末尾自动添加「${tiebaRepostCommentHint}」。`
              : `当前 ${body.trim().length} 字，最多 10000 字，包含自动加入的本人分享。`
        }
      >
        <textarea
          rows={step === readStep ? 4 : 5}
          value={batchLocked ? rawBody : baseBody}
          maxLength={10000}
          disabled={batchLocked || (step === publishStep && working)}
          onChange={(event) =>
            editCopy({ body: event.target.value })
          }
        />
      </Field>
      {insertedShares && (
        <div
          className="tieba-repost-comment"
          aria-label="已自动加入正文的本人分享"
        >
          <h3>本人分享已加入正文</h3>
          <p>{insertedShares}</p>
        </div>
      )}
    </div>
  );
  const accept = (snapshot: TiebaPublishingSnapshot) => {
    publishing.setData(snapshot);
    const drafts = repostDrafts(snapshot, sourceKey);
    if (drafts.length)
      update({
        version: drafts[0].version,
        draftVersions: repostVersions(drafts),
      });
  };

  const openPublished = (url: string) =>
    void run("receipt", () => ipc("system.external", { url }));
  const canSave = !stale && !publishing.error && validTarget && canSaveBatch &&
    canSaveSource && transferReady && !invalidCopy &&
    (!inComment || (commentSupported && body.length <= 10000 && commentBody.length <= tiebaRepostCommentLimit));
  const saveReview = async () => {
    const snapshot = await ipc("tieba.publishing.saveRepost", {
      ...(post ? { threadId: post.id } : { sourceResourceId: libraryResource.resourceId }),
      ...(publishing.data?.repostBatchSupported
        ? {
            targetIds,
            draftVersions: repostVersions(savedDrafts),
            ...(forumCopySupported && { targetCopies: reviewedCopies }),
          }
        : { targetId: targetIds[0], version: saved?.version }),
      copyIds,
      title: reviewedCopies[0]?.title ?? title,
      body: reviewedCopies[0]?.body ?? body,
      imageUrls,
      ...(inComment && { linkPlacement }),
    });
    accept(snapshot);
    const drafts = repostDrafts(snapshot, sourceKey);
    if (drafts.some(({ status }) => status === "draft")) setPreview(false);
    return drafts;
  };
  const submitReview = async (draft: TiebaPublishingDraft) => {
    accept(await ipc("tieba.publishing.submit", {
      id: draft.id,
      version: draft.version,
      confirmed: true,
      ...(oneClickPublishing && draft.submittedAt && {
        resumeRepost: { threadUrl: commentPending ? undefined : postedUrl.trim() || undefined },
      }),
    }));
  };
  const startPublishing = () =>
    saved && void run("browser", () => submitReview(saved));
  const publishReviewed = () => void run("publish", async () => {
    let next = saved;
    if (!batchLocked && !ready) {
      const drafts = await saveReview();
      if (drafts.length !== targetIds.length || drafts.some(({ status }) => status !== "ready")) return;
      next = drafts[0];
    }
    if (next) await submitReview(next);
  });
  const returnToBrowser = (
    <Button
      disabled={working || !saved?.submittedAt}
      onClick={() => saved && void run("browser", async () => {
        accept(await ipc("tieba.publishing.openRepost", { id: saved.id }));
        if (commentPending && !saved.automaticRepost)
          notify("评论已填入官网，请在原浏览器确认并提交。", "success");
      })}
    >
      {commentPending && !saved?.automaticRepost ? "打开官网评论框" : "返回原浏览器"}
    </Button>
  );
  const publishActions =
    confirmed ? (
        !manyTargets &&
        saved?.receipt?.url && (
          <Button onClick={() => openPublished(saved.receipt!.url!)}>
            查看已发布帖子 <ArrowUpRight size={14} />
          </Button>
        )
    ) : oneClickPublishing ? (
      <>
        {handedOff && !working && returnToBrowser}
        <Button
          primary
          disabled={working || !!publishing.error || (batchLocked ? !(handedOff || ready) : !canSave)}
          onClick={publishReviewed}
        >
          {pending === "publish" ? "发布并核对中…" : batchLocked ? "继续发布" : "发布帖子"}
        </Button>
      </>
    ) : handedOff ? (
        <>
          {returnToBrowser}
          {automaticCommentReady && (
            <Button primary disabled={working} onClick={startPublishing}>
              继续发布链接评论
            </Button>
          )}
          <Button
            primary={!automaticCommentReady}
            disabled={working || !saved?.submittedAt}
            onClick={() =>
              saved &&
              void run("receipt", async () =>
                accept(
                  await ipc("tieba.publishing.reconcile", {
                    id: saved.id,
                    threadUrl: commentPending
                      ? undefined
                      : postedUrl.trim() || undefined,
                  }),
                ),
              )
            }
          >
            {commentPending ? "核对评论" : "核对发布结果"}
          </Button>
        </>
    ) : (
      <>
        {!batchLocked && (
          <Button
            primary={!ready}
            disabled={working || !canSave}
            onClick={() => void run("save", saveReview)}
          >
            {pending === "save" ? "正在保存并检查…" : "保存并检查稿件"}
          </Button>
        )}
        <Button
          primary={ready}
          disabled={
            working ||
            stale ||
            !!publishing.error ||
            !canSaveSource ||
            !ready ||
            (!batchLocked && !transferReady) ||
            !validTarget
          }
          onClick={startPublishing}
        >
          {batchLocked
            ? automaticPublishing ? "继续发布" : "打开下一吧并填稿"
            : manyTargets
              ? `开始发布到 ${targetIds.length} 个贴吧`
              : automaticPublishing ? "开始发布" : "打开官网并填稿"}
        </Button>
      </>
    );
  const markAction = (
    <Button
      primary
      disabled={working || !confirmed}
      onClick={() =>
        threadId && void run("mark", async () => {
          await ipc("tieba.discovery.setResourceRecorded", {
            id: threadId,
            recorded: true,
          });
          setRecorded(true);
          onRecorded?.();
          notify("流量帖已标记为已入库。", "success");
        })
      }
    >
      {pending === "mark" ? "标记中…" : "标为已入库"}
    </Button>
  );
  const continueToQuestions = () =>
    void run("questions", async () => {
      const publishedShares = savedDrafts.length
        ? savedDrafts
            .filter((draft) => draft.status === "verified")
            .flatMap((draft) => draft.resources)
        : shares;
      const { rows, skipped } = await repostPublishingRows(
        publishedShares,
        { ...intakeFields, keywords: searchKeywords },
        draftImageUrls[0],
      );
      if (!mounted.current) return;
      const { added, selected, full } = openPublishingResources(workspace, rows);
      const message = [
        added
          ? `已带入 ${added} 份资源，请检查候选关键词。`
          : selected
            ? "本批已有该资源，已定位到原记录。"
            : "已打开问答发布。",
        skipped ? `${skipped} 份资源缺少可复用的本人百度网盘分享。` : "",
        full ? `问答批次已满，${full} 份资源未带入。` : "",
        !selected && !skipped && !full ? "当前没有可带入的本人百度网盘资源。" : "",
      ].filter(Boolean).join("");
      notify(message, skipped || full || !selected ? "warning" : "success");
      navigate("zhidao-publish");
    });
  const waitingForQuestionResources =
    (!publishing.data && publishing.loading) ||
    (!savedDrafts.length && !resources.data && resources.loading);

  const viewOriginal = (
    <Button
      quiet
      size="compact"
      onClick={() =>
        post && void run("original", () => ipc("system.external", { url: post.url }))
      }
    >
      查看原帖 <ArrowUpRight size={14} />
    </Button>
  );

  return (
    <Workspace
      className="tieba-repost"
      footer={
        <ActionBar label={libraryResource ? "发帖步骤操作" : "转帖步骤操作"} status={stepStatus}>
          {step > firstStep && (
            <Button
              disabled={!canOpenStep(step - 1)}
              onClick={() => openStep(step - 1)}
            >
              <ArrowLeft size={15} />
              上一步：{steps[step - 1]}
            </Button>
          )}
          {step === publishStep && publishActions}
          {step === recordStep &&
            (recorded ? (
              <>
                <Button
                  disabled={!!pending || waitingForQuestionResources}
                  onClick={continueToQuestions}
                >
                  {pending === "questions" ? "正在带入资源…" : "去发布问答"}
                  <ArrowRight size={15} />
                </Button>
                <Button primary disabled={!!pending} onClick={onBack}>
                  完成并返回流量帖
                </Button>
              </>
            ) : (
              markAction
            ))}
          {step < lastStep && (
            <Button
              primary={step !== publishStep || confirmed}
              disabled={!canOpenStep(step + 1)}
              onClick={() => openStep(step + 1)}
            >
              下一步：{steps[step + 1]}
              <ArrowRight size={15} />
            </Button>
          )}
        </ActionBar>
      }
    >
      <header className="tieba-repost-heading">
        <Button size="compact" onClick={onBack} disabled={!!pending}>
          <ArrowLeft size={15} />
          {libraryResource ? "返回问答发布" : "返回流量帖"}
        </Button>
        <h1 id="tieba-repost-heading" tabIndex={-1}>
          {libraryResource ? "贴吧资源发帖" : "转帖到我的贴吧"}
        </h1>
        <WorkflowProgress
          label={libraryResource ? "发帖步骤" : "转帖步骤"}
          steps={libraryResource ? librarySteps : steps}
          active={step}
          canOpen={canOpenStep}
          onOpen={openStep}
        />
      </header>
      {step > readStep && (
        <div className="tieba-repost-post">
          <strong>{sourceTitle}</strong>
          {libraryResource ? (
            <small aria-label="本人分享">{formatShareCopyText(libraryResource.url, libraryResource.code)}</small>
          ) : (
            <><small>{post?.forum}</small>{viewOriginal}</>
          )}
        </div>
      )}
      {form.error && <Notice warning>{form.error}</Notice>}
      <div
        ref={stepRegion}
        tabIndex={-1}
        role="region"
        aria-label={steps[step]}
        className="tieba-repost-step"
        data-step={step}
      >
        {step === readStep && post && (
          <Panel
            title={source?.title || post.title}
            extra={
              <div className="tieba-repost-source-actions">
                {viewOriginal}
                <Button
                  size="compact"
                  primary={!source}
                  disabled={!!pending || batchLocked}
                  onClick={() => void loadSource()}
                >
                  {source && <RefreshCw size={14} />}
                  {pending === "source"
                    ? "读取中…"
                    : source
                      ? "重新读取"
                      : "抓取原帖"}
                </Button>
              </div>
            }
          >
            {source ? (
              <div className="tieba-repost-source-summary">
                <p className="muted">
                  {[
                    source.forum || post.forum,
                    source.author,
                    source.repliesCount != null && source.repliesRead
                      ? `已检查 ${source.repliesCount} 条评论`
                      : "",
                    `识别到 ${source.links.length} 个网盘链接`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {source.truncated ||
                source.omittedLinks > 0 ||
                !source.repliesRead ? (
                  <Notice warning>
                    {source.truncated && "原帖首楼过长，仅保留前段。"}
                    {source.omittedLinks > 0 &&
                      `另有 ${source.omittedLinks} 个链接超出本次处理上限。`}
                    {!source.repliesRead &&
                      "暂未读到最近评论，可重新读取或补录链接。"}
                  </Notice>
                ) : null}
                <details className="tieba-repost-source">
                  <summary>查看原帖正文</summary>
                  <div>{source.body || "首楼没有可提取的正文文字。"}</div>
                </details>
              </div>
            ) : (
              <p className="muted">
                {pending === "source"
                  ? "正在检查原帖和最近 20 条评论…"
                  : "读取原帖时会同时检查最近 20 条评论。"}
              </p>
            )}
            <div className="tieba-repost-source-assets">
              <div>
                <Field
                  label="网盘链接"
                  hint="每行一个，可增删或修改，提取码会自动拼接。"
                >
                  <textarea
                    ref={sourceLinksInput}
                    rows={3}
                    maxLength={8000}
                    value={
                      batchLocked
                        ? formattedLinks
                        : (value.linkText ?? formattedLinks)
                    }
                    readOnly={batchLocked || pending === "source-links"}
                    aria-invalid={!!linkError}
                    placeholder="粘贴网盘分享链接，可同时粘贴提取码"
                    onChange={(event) => {
                      update({ linkText: event.target.value });
                      setLinkError("");
                    }}
                  />
                </Field>
                {linkError && (
                  <div role="alert">
                    <Notice danger>{linkError}</Notice>
                  </div>
                )}
              </div>
              {images.length > 0 && (
                <div role="group" aria-label="原帖图片">
                  <strong>原帖图片</strong>
                  <p className="muted">
                    已选 {imageUrls.length} / {resourceImageLimit}{" "}
                    张，随转帖发布，也可在下一步保存到资源库。
                  </p>
                  <div className="tieba-repost-image-list">
                    {images.map((url, index) => {
                      const checked = imageUrls.includes(url);
                      return (
                        <div className="tieba-repost-image-choice" key={url}>
                          <input
                            type="checkbox"
                            aria-label={`选择原图 ${index + 1}`}
                            checked={checked}
                            disabled={
                              !checked && imageUrls.length >= resourceImageLimit
                            }
                            onChange={(event) =>
                              update({
                                imageSelection: event.target.checked
                                  ? [...imageUrls, url]
                                  : imageUrls.filter((image) => image !== url),
                              })
                            }
                          />
                          <Button
                            quiet
                            size="compact"
                            onClick={() =>
                              void run("image", () =>
                                ipc("system.external", { url }),
                              )
                            }
                          >
                            原图 {index + 1} <ArrowUpRight size={14} />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            {draftFields}
          </Panel>
        )}

        {step === intakeStep && (
          <RepostIntake
            value={intakeFields}
            update={updateIntake}
            locked={batchLocked || !!pending}
            generating={pending === "intake-ai"}
            onGenerate={generateIntakeMetadata}
            searching={keywordSearching}
            onSearchingChange={setKeywordSearching}
            wordCount={searchKeywords.length}
          />
        )}

        {!libraryResource && (
          <div hidden={step !== transferStep}>
            <RepostResources
            intake={intake.data ?? null}
            intakeSupported={
              publishing.data
                ? publishing.data.repostIntakeSupported === true
                : undefined
            }
            linkEntry={linkEntry}
            imageUrls={imageUrls}
            links={links}
            byUrl={byUrl}
            resources={resources}
            value={value}
            update={update}
            onCodeChange={(url, code) =>
              update({
                extraLinks: [],
                editedLinks: links.map((link) =>
                  link.url === url ? { ...link, code } : link,
                ),
              })
            }
            working={working}
            handedOff={batchLocked}
            pending={pending}
            run={run}
            />
          </div>
        )}

        {step === accountStep && (
          <Panel
            title="选择账号与贴吧"
            extra={
              <div className="row">
                {!batchLocked && (
                  <Button
                    size="compact"
                    quiet
                    onClick={() => navigate("website-accounts")}
                  >
                    账号管理
                  </Button>
                )}
                <Button
                  size="compact"
                  onClick={() => {
                    if (forumSyncKey && !batchLocked)
                      void syncFollowedForums(accountId, forumSyncKey, false);
                    else publishing.reload();
                  }}
                  disabled={working || !!syncingForumKey}
                >
                  <RefreshCw size={14} />
                  {syncingCurrentForums
                    ? "正在同步关注吧…"
                    : accountConnected && !batchLocked
                      ? "同步关注吧"
                      : "刷新账号"}
                </Button>
              </div>
            }
          >
            <QueryError
              error={publishing.error}
              loading={publishing.loading}
              onRetry={publishing.reload}
            />
            {!publishing.data && !publishing.error ? (
              <LoadingState compact label="正在读取贴吧账号与目标…" />
            ) : batchLocked ? (
              <p>
                {publishing.data?.accounts.find(
                  (item) => item.id === saved?.accountId,
                )?.alias ?? "原账号"}
                {" · "}
                {savedDrafts.map(({ forumName }) => forumName).join("、")}
              </p>
            ) : !publishing.data ? null : accounts.length > 0 ? (
              <>
                <div className="tieba-repost-targets">
                  <Field label="发帖账号" as="div">
                    <Select
                      aria-label="发帖账号"
                      value={accountId}
                      disabled={working}
                      items={accounts.map((item) => {
                        const synced = followedForumSyncs?.find(
                          ({ accountId, uid }) =>
                            accountId === item.id && uid === item.uid,
                        );
                        const suffix =
                          item.status !== "connected" || !item.uid
                            ? "待登录"
                            : item.unverified
                              ? "待核验"
                              : synced
                                ? `已同步 ${synced.count} 个`
                                : "";
                        return {
                          value: item.id,
                          label: [tiebaAccountLabel(item), suffix]
                            .filter(Boolean)
                            .join(" · "),
                        };
                      })}
                      onValueChange={(id) =>
                        edit({
                          accountId: id,
                          targetIds: [],
                        })
                      }
                    />
                  </Field>
                  <Field label="目标贴吧" hint="可多选" as="div">
                    <Select
                      aria-label="目标贴吧"
                      multiple
                      value={targetIds}
                      placeholder={
                        eligibleTargets.length
                          ? "选择一个或多个贴吧"
                          : "当前账号尚无可用贴吧"
                      }
                      disabled={working || !eligibleTargets.length}
                      items={eligibleTargets.map(({ id, name }) => ({
                        value: id,
                        label: name,
                      }))}
                      onValueChange={(ids) => edit({ targetIds: ids })}
                    />
                  </Field>
                  <Field label="链接挂载方式" as="div">
                    <Select
                      aria-label="链接挂载方式"
                      value={linkPlacement}
                      disabled={working}
                      items={[
                        { value: "body", label: "正文" },
                        { value: "comment", label: "评论" },
                      ]}
                      onValueChange={(placement) =>
                        edit({
                          linkPlacement:
                            placement === "comment" ? "comment" : "body",
                        })
                      }
                    />
                  </Field>
                </div>
                {!canSaveBatch && (
                  <Notice warning>应用顶部的后端更新后，即可发布到多个贴吧。</Notice>
                )}
                {currentForumSync?.error ? (
                  <div role="alert">
                    <Notice warning>{currentForumSync.error}</Notice>
                  </div>
                ) : (
                  <p className="muted" role="status">
                    {syncStatus}
                  </p>
                )}
                {accountConnected &&
                  !syncingCurrentForums &&
                  !currentForumSync?.error &&
                  syncedCount !== undefined &&
                  !eligibleTargets.length && (
                    <div className="tieba-repost-target-help">
                      {directory.data ? (
                        <AddForums
                          key={accountId}
                          snapshot={directory.data}
                          workspace={`${workspace}:repost:${accountId}`}
                          busy={working || directory.data.busy}
                          initialAccountId={accountId}
                          purpose="publishing"
                          receive={(snapshot) => {
                            directory.setData(snapshot);
                            publishing.reload();
                          }}
                          reload={() => {
                            directory.reload();
                            publishing.reload();
                          }}
                        />
                      ) : (
                        <QueryError
                          error={directory.error}
                          loading={directory.loading}
                          onRetry={directory.reload}
                        />
                      )}
                    </div>
                  )}
                {inComment && (
                  <p className="muted">
                    {commentSupported
                      ? "主题帖发布并核实后，会在同一账号的官网评论框填入本人分享。"
                      : "应用顶部的后端更新后，即可使用评论挂载。"}
                  </p>
                )}
              </>
            ) : (
              <Empty compact title="尚未添加贴吧账号">
                在账号管理添加并登录百度贴吧账号，返回后会自动同步关注列表。
              </Empty>
            )}
            <TodayPostStatistics accounts={accounts} activeAccountId={accountId} query={todayStats} />
          </Panel>
        )}

        {step === publishStep && (
          <Panel
            title="审阅并发帖"
            extra={
              <div className="row">
                {!batchLocked && (
                  <>
                    {beforeOptimization && (
                      <Button
                        size="compact"
                        quiet
                        disabled={working || stale}
                        onClick={() => editCopy(beforeOptimization)}
                      >
                        {manyTargets ? "撤销本吧优化" : "撤销优化"}
                      </Button>
                    )}
                    <Button
                      size="compact"
                      disabled={
                        working ||
                        stale ||
                        !validTarget ||
                        (manyTargets && !forumCopySupported) ||
                        !intake.success ||
                        !!publishing.error
                      }
                      title={manyTargets
                        ? `分别生成 ${targetIds.length} 份文案，计入全局 AI 预算`
                        : "使用已配置的文案模型，计入全局 AI 预算"}
                      onClick={optimizeCopy}
                    >
                      <Sparkles size={14} aria-hidden="true" />
                      {pending === "optimize"
                        ? copyProgress && copyProgress.total > 1
                          ? `正在优化 ${copyProgress.position} / ${copyProgress.total}…`
                          : "正在优化…"
                        : manyTargets
                          ? `AI 优化 ${targetIds.length} 个贴吧`
                          : "AI 优化文案"}
                    </Button>
                  </>
                )}
                <Button
                  size="compact"
                  aria-pressed={preview}
                  disabled={pending === "optimize"}
                  onClick={() => setPreview(!preview)}
                >
                  {preview ? "返回编辑" : "预览帖子"}
                </Button>
              </div>
            }
          >
            {libraryResource && publishing.data && !canSaveSource ? (
              <Notice warning>应用顶部的后端更新后，即可保存并检查这份稿件。</Notice>
            ) : null}
            {verificationStage && (
              <Notice warning>
                {verificationStage === "topic" ? "主帖" : "链接评论"}
                发布遇到验证码，请在原浏览器完成验证。
              </Notice>
            )}
            {failedBeforeSubmit && (
              <Notice warning>发布未开始。{saved.message}</Notice>
            )}
            {manyTargets && (
              <section
                className="tieba-repost-batch"
                aria-labelledby="tieba-repost-batch-title"
              >
                <div className="tieba-repost-batch-heading">
                  <h3 id="tieba-repost-batch-title">发布进度</h3>
                  <span className="muted" role="status">
                    已核实 {completed} / {targetIds.length} 个贴吧
                  </span>
                </div>
                <ol>
                  {targetIds.map((id, index) => {
                    const draft = savedDrafts.find(
                      ({ targetId }) => targetId === id,
                    );
                    const current =
                      !confirmed &&
                      (batchLocked ? draft?.id === saved?.id : forumCopySupported ? id === editTargetId : index === 0);
                    const status =
                      draft &&
                      (batchLocked || !hasChanges) &&
                      publishingStatus(draft.status);
                    const url =
                      draft?.status === "verified"
                        ? draft.receipt?.url
                        : undefined;
                    return (
                      <li key={id} aria-current={current ? "step" : undefined}>
                        {!batchLocked && forumCopySupported ? (
                          <Button
                            className="tieba-repost-forum-copy"
                            size="compact"
                            quiet
                            aria-pressed={current}
                            disabled={working}
                            onClick={() => update({ editTargetId: id })}
                          >
                            {draft?.forumName ?? eligibleTargets.find((target) => target.id === id)?.name}
                          </Button>
                        ) : (
                          <strong>{draft?.forumName ?? eligibleTargets.find((target) => target.id === id)?.name}</strong>
                        )}
                        <Status kind={status ? status.kind : undefined}>
                          {status ? status.label : "待保存"}
                        </Status>
                        {url && (
                          <Button
                            size="compact"
                            quiet
                            disabled={working}
                            onClick={() => openPublished(url)}
                          >
                            查看帖子 <ArrowUpRight size={14} />
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ol>
                {!batchLocked && (
                  <p className="muted">
                    {forumCopySupported
                      ? "选择贴吧可编辑各自的标题和正文，按顺序发布并核对。"
                      : "应用顶部的后端更新后，即可批量优化各吧的标题和正文。"}
                  </p>
                )}
              </section>
            )}
            {!batchLocked && blockingRepost && (
              <Notice warning>
                此账号的「{blockingRepost.title}」仍待核对。
                <Button
                  size="compact"
                  disabled={working}
                  onClick={() =>
                    void run("previous-repost", async () => {
                      const snapshot = await ipc("tieba.publishing.reconcile", {
                        id: blockingRepost.id,
                      });
                      publishing.setData(snapshot);
                      const next = snapshot.drafts.find(
                        ({ id }) => id === blockingRepost.id,
                      );
                      if (next?.status === "verified")
                        notify("已核实前一条转帖，可继续当前稿件。", "success");
                      else
                        notify(
                          next?.message ?? "前一条转帖仍待核对。",
                          "warning",
                        );
                    })
                  }
                >
                  核对前一条转帖
                </Button>
              </Notice>
            )}
            {stale && (
              <Notice warning>
                另一个窗口更新了草稿。
                <Button
                  size="compact"
                  disabled={working}
                  onClick={() => {
                    if (saved) {
                      setUndoCopies({});
                      update({
                        title: saved.title,
                        body: saved.body,
                        targetCopies: {},
                        accountId: saved.accountId,
                        targetIds: savedDrafts.map(({ targetId }) => targetId),
                        linkPlacement: saved.linkPlacement ?? "body",
                        imageSelection: saved.repostImageUrls ?? null,
                        version: saved.version,
                        draftVersions: repostVersions(savedDrafts),
                        addedShares: "",
                      });
                    }
                  }}
                >
                  载入已保存稿件
                </Button>
              </Notice>
            )}
            {preview ? (
              <article className="tieba-repost-preview">
                <h3>{title || "尚未填写标题"}</h3>
                <p>{body || "尚未填写正文"}</p>
                {draftImageUrls.length > 0 && (
                  <div
                    className="tieba-repost-preview-images"
                    aria-label="转帖配图"
                  >
                    {draftImageUrls.map((url, index) => (
                      <img
                        key={url}
                        src={wechatImagePreviewUrl(url)}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        alt={`转帖配图 ${index + 1}`}
                      />
                    ))}
                  </div>
                )}
              </article>
            ) : (
              draftFields
            )}
            {inComment && (
              <section className="tieba-repost-comment" aria-label="链接评论">
                <h3>链接评论</h3>
                <p>{commentBody || "所选资源的本人分享将在这里显示。"}</p>
                {!batchLocked &&
                  commentBody.length > tiebaRepostCommentLimit && (
                    <Notice warning>
                      链接评论超过 {tiebaRepostCommentLimit}{" "}
                      字，请回到「转存与分享」减少所选资源。
                    </Notice>
                  )}
                {!batchLocked && !commentSupported && (
                  <Notice warning>
                    应用顶部的后端更新后，即可使用评论挂载。
                  </Notice>
                )}
              </section>
            )}
            {!batchLocked && (
              <p className="muted">
                {draftImageUrls.length
                  ? `已选 ${draftImageUrls.length} 张配图，将和标题、正文一起填入官网。`
                  : "当前稿件未选配图。"}{" "}
                {automaticPublishing
                  ? "遇到验证码时，请在原浏览器完成验证。"
                  : "请在官网核对稿件后提交，并在那里完成人机验证。"}
              </p>
            )}
            {handedOff && !confirmed && !saved?.automaticRepost && (
              <Notice warning>
                {commentPending
                  ? "点击「打开官网评论框」，在原浏览器核对并提交评论，再回来点击「核对评论」。"
                  : "回到原浏览器核对稿件和人机验证，提交后点击「核对发布结果」。请保持标题和正文与已保存稿件一致。"}
              </Notice>
            )}
            {handedOff && !confirmed && !commentPending && saved?.status !== "submitting" && saved &&
              (!oneClickPublishing || !working) && (
              <details key={saved.id} className="tieba-repost-source">
                <summary>用已发布的帖子链接核对</summary>
                <Field label="已发布的帖子链接">
                  <input
                    value={postedUrl}
                    onChange={(event) => {
                      const url = event.target.value;
                      setPostedUrls((urls) => ({ ...urls, [saved.id]: url }));
                    }}
                    maxLength={2000}
                  />
                </Field>
              </details>
            )}
            {saved &&
              batchLocked &&
              (handedOff || !manyTargets || saved.status === "draft") && (
                <div className="tieba-repost-receipt" role="status">
                  <Status kind={publishingStatus(saved.status).kind}>
                    {publishingStatus(saved.status).label}
                  </Status>
                  <small>{saved.message}</small>
                </div>
              )}
          </Panel>
        )}

        {step === recordStep && (
          <Panel title="标记流量帖已入库">
            <p className="muted">
              {recorded
                ? "已入库标记已同步到流量帖列表。"
                : "官网已核实发布结果，可为原流量帖加上已入库标记。"}
            </p>
          </Panel>
        )}
      </div>
    </Workspace>
  );
}
