import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, RefreshCw } from "lucide-react";
import { z } from "zod";
import type { TiebaPublishingSnapshot } from "../../shared/tieba-publishing";
import { tiebaTargetHasIdentityPause } from "../../shared/tieba-autocare";
import {
  tiebaRepostCommentLimit,
  tiebaRepostLinkPlacementSchema,
  tiebaPublishingResourceLimit,
  tiebaRepostImageUrl,
  tiebaRepostIntakeSchema,
} from "../../shared/tieba-publishing";
import {
  parseResourceKeywordText,
  resourceKeywordLimit,
} from "../../shared/resource-keywords";
import { resourceImageLimit } from "../../shared/resource-images";
import { providerSchema } from "../../shared/schemas";
import {
  formatShareAccessUrl,
  formatShareCopyText,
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
  publishingBackendPending,
  publishingStatus,
} from "../tieba-publishing/view";
import { tiebaAccountLabel } from "./account-label";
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
    .map(({ url, code, provider }) => {
      const accessUrl = formatShareAccessUrl(url, code, provider);
      return accessUrl === url ? formatShareCopyText(url, code) : accessUrl;
    })
    .join("\n");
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
    accountId: z.string().nullable(),
    targetId: z.string().nullable(),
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
    if (draft.intake) return { ...draft, intake: draft.intake };
    // Older drafts at the transfer step review the metadata first. Drafts that
    // already picked an account or reached publishing resume their original step.
    const resume = (index: number) =>
      index >= transferStep ? Math.min(index + 1, recordStep) : index;
    return {
      ...draft,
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
  accountId: null,
  targetId: null,
  linkPlacement: null,
  version: null,
  step: null,
  furthestStep: 0,
};

export function RepostWorkflow({
  workspace,
  post,
  onBack,
  onRecorded,
}: {
  workspace: string;
  post: z.infer<typeof repostPostSchema>;
  onBack(): void;
  onRecorded(): void;
}) {
  const { navigate } = useAppNavigation();
  const { notify } = useFeedbackActions();
  const form = useLocalDraft(
    `tieba-repost-v1:${workspace}:${post.id}`,
    defaults,
    formSchema.parse,
  );
  const { value, update } = form;
  const [pending, setPending] = useState("");
  const [recorded, setRecorded] = useState(post.resourceRecorded === true);
  const [preview, setPreview] = useState(false);
  const [postedUrl, setPostedUrl] = useState("");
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
    value.intake.title ?? (source?.title || post.title).slice(0, 200);
  const intakeFields = {
    ...value.intake,
    title: intakeTitle,
    summary: value.intake.summary ?? source?.body ?? "",
    keywords: value.intake.keywords ?? repostIntakeKeywords(intakeTitle),
  };
  const searchKeywords = parseResourceKeywordText(intakeFields.keywords.text);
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
      (source?.images ?? [])
        .map(tiebaRepostImageUrl)
        .filter((url) => url !== null),
    ),
  ];
  const resources = useIpcQuery(
    "tieba.publishing.repostResources",
    {
      urls: links.map((link) => link.url),
    },
    { enabled: links.length > 0, keepPrevious: true },
  );
  const publishing = useIpcQuery("tieba.publishing.snapshot", undefined, {
    keepPrevious: true,
  });
  const saved = publishing.data?.drafts.find(
    (draft) => draft.sourceThreadId === post.id,
  );
  const handedOff = !!saved?.submittedAt || saved?.status === "submitting";
  const imageSelection = value.imageSelection ?? saved?.repostImageUrls;
  const imageUrls = imageSelection
    ? source
      ? images.filter((url) => imageSelection.includes(url))
      : imageSelection
    : images.slice(0, resourceImageLimit);
  const draftImageUrls = handedOff ? (saved?.repostImageUrls ?? []) : imageUrls;
  const confirmed = saved?.status === "verified";
  const chosen = links.filter(({ url }) => !value.excluded.includes(url));
  const byUrl = new Map(resources.data?.map((item) => [item.url, item]));
  const shares = chosen.flatMap(({ url }) => {
    const share = byUrl.get(url)?.share;
    return share ? [share] : [];
  });
  const copyIds = [...new Set(shares.map(({ copyId }) => copyId))];
  const transferReady =
    shares.length > 0 && shares.length === chosen.length && !resources.error;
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
  const preferredAccount = value.accountId ?? saved?.accountId;
  const accountId =
    accounts.find(({ id }) => id === preferredAccount)?.id ??
    targets[0]?.accountId ??
    accounts.find(({ uid, status }) => !!uid && status === "connected")?.id ??
    accounts[0]?.id ??
    "";
  const account = accounts.find(({ id }) => id === accountId);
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
  const preferredTarget = value.targetId ?? saved?.targetId;
  const targetId =
    eligibleTargets.find(({ id }) => id === preferredTarget)?.id ??
    eligibleTargets[0]?.id ??
    "";
  const title = handedOff
    ? (saved?.title ?? "")
    : (value.title ??
      saved?.title ??
      [...(source?.title ?? post.title)].slice(0, 30).join("").slice(0, 30));
  const body = handedOff
    ? (saved?.body ?? "")
    : (value.body ?? saved?.body ?? source?.body.slice(0, 10000) ?? "");
  const linkPlacement =
    (handedOff
      ? saved?.linkPlacement
      : (value.linkPlacement ?? saved?.linkPlacement)) ?? "body";
  const inComment = linkPlacement === "comment";
  const commentPending =
    inComment &&
    handedOff &&
    !confirmed &&
    saved?.receipt?.status === "verified";
  const commentSupported = !!publishing.data?.repostCommentSupported;
  const shareText = copyIds
    .map((id) => {
      const share = shares.find(({ copyId }) => copyId === id)!;
      return formatShareCopyText(share.url, share.code);
    })
    .join("\n\n");
  const commentBody = handedOff ? (saved?.commentBody ?? "") : shareText;
  const hasChanges =
    !saved ||
    saved.title !== title.trim() ||
    saved.body !== body.trim() ||
    saved.targetId !== targetId ||
    (saved.linkPlacement ?? "body") !== linkPlacement ||
    (saved.repostImageUrls ?? []).join("\n") !== imageUrls.join("\n") ||
    saved.resources.map(({ copyId }) => copyId).join() !== copyIds.join() ||
    saved.resources.some(
      (resource) =>
        !shares.some(
          (share) =>
            share.copyId === resource.copyId &&
            share.resourceRevision === resource.resourceRevision &&
            share.shareVersion === resource.shareVersion,
        ),
    );
  const stale =
    !!saved &&
    value.version !== null &&
    value.version !== saved.version &&
    !handedOff;
  const working = !!pending || !!publishing.data?.busy;
  const ready = !hasChanges && saved?.status === "ready";
  const validTarget =
    !syncingCurrentForums &&
    eligibleTargets.some((target) => target.id === targetId);
  const step =
    value.step ?? (confirmed ? recordStep : handedOff ? publishStep : readStep);
  const directory = useIpcQuery("tieba.autocare.snapshot", undefined, {
    enabled:
      step === accountStep &&
      !handedOff &&
      accountConnected &&
      !eligibleTargets.length,
  });
  const maxStep = confirmed
    ? recordStep
    : handedOff
      ? publishStep
      : !transferReady
        ? transferStep
        : !validTarget
          ? accountStep
          : publishStep;
  const furthestStep = Math.max(step, value.furthestStep);
  const canOpenStep = (index: number) =>
    !pending &&
    !keywordSearching &&
    (index < step ||
      (index <= maxStep &&
        index <= Math.max(furthestStep, step + 1) &&
        (index <= intakeStep || handedOff || intake.success) &&
        (step !== readStep ||
          handedOff ||
          !linksChanged ||
          index === intakeStep)));
  const openStep = (index: number) => {
    if (index === step || !canOpenStep(index)) return;
    const advance = (patch: Partial<typeof value> = {}) => {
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
    if (step === readStep && !handedOff && linksChanged && text !== null) {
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
    if (!handedOff && step === intakeStep && index > intakeStep)
      advance({ intake: intakeFields });
    else advance(step === readStep && !handedOff ? { linkText: null } : {});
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
    handedOff || validTarget
      ? "发帖账号与目标贴吧已选定。"
      : "请选择发帖账号与目标贴吧。",
    confirmed
      ? "官网已核实发布结果。"
      : commentPending
        ? "主题帖已核实，待提交并核对链接评论。"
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
        [intakeFields.tags, ...tags].join("\n"),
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
      step !== accountStep ||
      handedOff ||
      working ||
      syncingForumKey ||
      !needsForumSync ||
      attemptedForumSync.current.has(forumSyncKey)
    )
      return;
    void syncFollowedForums(accountId, forumSyncKey, true);
  }, [
    step,
    handedOff,
    working,
    syncingForumKey,
    needsForumSync,
    forumSyncKey,
    accountId,
    syncFollowedForums,
  ]);
  const loadSource = useCallback(
    () =>
      run("source", async () => {
        const next = await ipc("tieba.publishing.repostSource", {
          threadId: post.id,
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
    [post.id, value.extraLinks, run, update],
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
      handedOff ||
      !needsSourceRead ||
      automaticRead.current ||
      (!publishing.data && !publishing.error)
    )
      return;
    automaticRead.current = true;
    void loadSource();
  }, [
    step,
    handedOff,
    needsSourceRead,
    publishing.data,
    publishing.error,
    loadSource,
  ]);

  const linkEntry = !handedOff &&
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
    update({ version: value.version ?? saved?.version ?? null, ...patch });
  const draftFields = (
    <div className="tieba-repost-draft">
      <Field label="转帖标题" hint="3–30 字">
        <input
          value={title}
          maxLength={30}
          disabled={handedOff || (step === publishStep && working)}
          onChange={(event) => edit({ title: event.target.value })}
        />
      </Field>
      <Field
        label="转帖正文"
        hint={
          step === readStep
            ? "可先整理正文，本人分享可在发帖前插入。"
            : inComment
              ? "80–10000 字，网盘链接放在评论。"
              : "80–10000 字，包含所选本人分享和提取码。"
        }
      >
        <textarea
          rows={step === readStep ? 4 : 6}
          value={body}
          maxLength={10000}
          disabled={handedOff || (step === publishStep && working)}
          onChange={(event) => edit({ body: event.target.value })}
        />
      </Field>
    </div>
  );
  const accept = (snapshot: TiebaPublishingSnapshot) => {
    publishing.setData(snapshot);
    const draft = snapshot.drafts.find(
      ({ sourceThreadId }) => sourceThreadId === post.id,
    );
    if (draft) update({ version: draft.version });
  };
  const bodyWithoutInsertedShares = () => {
    const trimmed = body.trim();
    return value.addedShares && trimmed.endsWith(value.addedShares)
      ? trimmed.slice(0, -value.addedShares.length).trim()
      : trimmed;
  };
  const insertShares = () => {
    edit({
      body: [bodyWithoutInsertedShares(), shareText]
        .filter(Boolean)
        .join("\n\n"),
      addedShares: shareText,
    });
  };

  const publishActions = handedOff ? (
    confirmed ? (
      <Button
        onClick={() =>
          saved?.receipt?.url &&
          void run("receipt", () =>
            ipc("system.external", { url: saved.receipt!.url! }),
          )
        }
      >
        查看已发布帖子 <ArrowUpRight size={14} />
      </Button>
    ) : (
      <>
        <Button
          disabled={working || !saved?.submittedAt}
          onClick={() =>
            saved &&
            void run("browser", async () => {
              accept(
                await ipc("tieba.publishing.openRepost", {
                  id: saved.id,
                }),
              );
              if (commentPending)
                notify("评论已填入官网，请在原浏览器确认并提交。", "success");
            })
          }
        >
          {commentPending ? "打开官网评论框" : "返回原浏览器"}
        </Button>
        <Button
          primary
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
    )
  ) : (
    <>
      <Button
        primary={!ready}
        disabled={
          working ||
          stale ||
          !!publishing.error ||
          !validTarget ||
          !transferReady ||
          (inComment &&
            (!commentSupported ||
              commentBody.length > tiebaRepostCommentLimit)) ||
          !title.trim() ||
          !body.trim()
        }
        onClick={() =>
          void run("save", async () =>
            accept(
              await ipc("tieba.publishing.saveRepost", {
                threadId: post.id,
                version: saved?.version,
                targetId,
                copyIds,
                title,
                body,
                imageUrls,
                ...(inComment && { linkPlacement }),
              }),
            ),
          )
        }
      >
        保存并检查稿件
      </Button>
      <Button
        primary={ready}
        disabled={
          working ||
          stale ||
          !!publishing.error ||
          !ready ||
          !transferReady ||
          !validTarget
        }
        onClick={() =>
          saved &&
          void run("browser", async () =>
            accept(
              await ipc("tieba.publishing.submit", {
                id: saved.id,
                version: saved.version,
                confirmed: true,
              }),
            ),
          )
        }
      >
        打开官网并填稿
      </Button>
    </>
  );
  const markAction = (
    <Button
      primary
      disabled={working || !confirmed}
      onClick={() =>
        void run("mark", async () => {
          await ipc("tieba.discovery.setResourceRecorded", {
            id: post.id,
            recorded: true,
          });
          setRecorded(true);
          onRecorded();
          notify("流量帖已标记为已入库。", "success");
        })
      }
    >
      {pending === "mark" ? "标记中…" : "标为已入库"}
    </Button>
  );

  const viewOriginal = (
    <Button
      quiet
      size="compact"
      onClick={() =>
        void run("original", () => ipc("system.external", { url: post.url }))
      }
    >
      查看原帖 <ArrowUpRight size={14} />
    </Button>
  );

  return (
    <Workspace
      className="tieba-repost"
      footer={
        <ActionBar label="转帖步骤操作" status={stepStatus}>
          {step > readStep && (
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
              <Button primary disabled={!!pending} onClick={onBack}>
                完成并返回流量帖
              </Button>
            ) : (
              markAction
            ))}
          {step < recordStep && (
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
          返回流量帖
        </Button>
        <h1 id="tieba-repost-heading" tabIndex={-1}>
          转帖到我的贴吧
        </h1>
        <WorkflowProgress
          label="转帖步骤"
          steps={steps}
          active={step}
          canOpen={canOpenStep}
          onOpen={openStep}
        />
      </header>
      {step > readStep && (
        <div className="tieba-repost-post">
          <strong>{post.title}</strong>
          <small>{post.forum}</small>
          {viewOriginal}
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
        {step === readStep && (
          <Panel
            title={source?.title || post.title}
            extra={
              <div className="tieba-repost-source-actions">
                {viewOriginal}
                <Button
                  size="compact"
                  primary={!source}
                  disabled={!!pending || handedOff}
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
                      handedOff
                        ? formattedLinks
                        : (value.linkText ?? formattedLinks)
                    }
                    readOnly={handedOff || pending === "source-links"}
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
            locked={handedOff || !!pending}
            generating={pending === "intake-ai"}
            onGenerate={generateIntakeMetadata}
            searching={keywordSearching}
            onSearchingChange={setKeywordSearching}
            wordCount={searchKeywords.length}
          />
        )}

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
            handedOff={handedOff}
            pending={pending}
            run={run}
          />
        </div>

        {step === accountStep && (
          <Panel
            title="选择账号与贴吧"
            extra={
              <div className="row">
                {!handedOff && (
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
                    if (forumSyncKey && !handedOff)
                      void syncFollowedForums(accountId, forumSyncKey, false);
                    else publishing.reload();
                  }}
                  disabled={working || !!syncingForumKey}
                >
                  <RefreshCw size={14} />
                  {syncingCurrentForums
                    ? "正在同步关注吧…"
                    : accountConnected && !handedOff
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
            ) : handedOff ? (
              <p>
                {saved?.forumName} ·{" "}
                {publishing.data?.accounts.find(
                  (item) => item.id === saved?.accountId,
                )?.alias ?? "原账号"}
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
                          targetId:
                            targets.find((item) => item.accountId === id)?.id ??
                            "",
                        })
                      }
                    />
                  </Field>
                  <Field label="目标贴吧" as="div">
                    <Select
                      aria-label="目标贴吧"
                      value={targetId}
                      disabled={working || !eligibleTargets.length}
                      items={
                        eligibleTargets.length
                          ? eligibleTargets.map(({ id, name }) => ({
                              value: id,
                              label: name,
                            }))
                          : [{ value: "", label: "当前账号尚无可用贴吧" }]
                      }
                      onValueChange={(id) => edit({ targetId: id })}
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
                          ...(placement === "comment" && value.addedShares
                            ? {
                                body: bodyWithoutInsertedShares(),
                                addedShares: "",
                              }
                            : {}),
                        })
                      }
                    />
                  </Field>
                </div>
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
          </Panel>
        )}

        {step === publishStep && (
          <Panel
            title="审阅并发帖"
            extra={
              <div className="row">
                {!handedOff && !inComment && (
                  <Button
                    size="compact"
                    disabled={working || !transferReady}
                    onClick={insertShares}
                  >
                    插入本人分享
                  </Button>
                )}
                <Button
                  size="compact"
                  aria-pressed={preview}
                  onClick={() => setPreview(!preview)}
                >
                  {preview ? "返回编辑" : "预览帖子"}
                </Button>
              </div>
            }
          >
            {stale && (
              <Notice warning>
                另一个窗口更新了草稿。
                <Button
                  size="compact"
                  onClick={() => {
                    if (saved)
                      update({
                        title: saved.title,
                        body: saved.body,
                        accountId: saved.accountId,
                        targetId: saved.targetId,
                        linkPlacement: saved.linkPlacement ?? "body",
                        imageSelection: saved.repostImageUrls ?? null,
                        version: saved.version,
                        addedShares: "",
                      });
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
                {!handedOff && commentBody.length > tiebaRepostCommentLimit && (
                  <Notice warning>
                    链接评论超过 {tiebaRepostCommentLimit}{" "}
                    字，请回到「转存与分享」减少所选资源。
                  </Notice>
                )}
                {!handedOff && !commentSupported && (
                  <Notice warning>
                    应用顶部的后端更新后，即可使用评论挂载。
                  </Notice>
                )}
              </section>
            )}
            {!handedOff && (
              <p className="muted">
                {draftImageUrls.length
                  ? `已选 ${draftImageUrls.length} 张配图，将和标题、正文一起填入官网。`
                  : "当前稿件未选配图。"}{" "}
                请在官网核对稿件后提交，并在那里完成人机验证。
              </p>
            )}
            {handedOff && !confirmed && (
              <Notice warning>
                {commentPending
                  ? "点击「打开官网评论框」，在原浏览器核对并提交评论，再回来点击「核对评论」。"
                  : "回到原浏览器核对稿件和人机验证，提交后点击「核对发布结果」。请保持标题和正文与已保存稿件一致。"}
              </Notice>
            )}
            {handedOff && !confirmed && !commentPending && (
              <details className="tieba-repost-source">
                <summary>用已发布的帖子链接核对</summary>
                <Field label="已发布的帖子链接">
                  <input
                    value={postedUrl}
                    onChange={(event) => setPostedUrl(event.target.value)}
                    maxLength={2000}
                  />
                </Field>
              </details>
            )}
            {saved && (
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
