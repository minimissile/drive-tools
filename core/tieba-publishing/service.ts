import { latestTiebaSubmission } from "../tieba/submissions";
import { setTimeout as delay } from "node:timers/promises";
import type { z } from "zod";
import { id, type Database } from "../database";
import { AppError, safeMessage } from "../errors";
import { requireKeyboardSkinCandidates } from "../keyboard-skins";
import type { Repository } from "../repository";
import type { SearchOperations } from "../search";
import type { SecretStore } from "../secrets";
import type { WebsiteAccounts } from "../website-accounts";
import type { BrowserEnvironments } from "../browser-environments";
import type { BrowserEnvironmentQueue } from "../browser-environment-queue";
import type { AppPorts } from "../ports";
import type { TiebaTopicPayload } from "../tieba/topic-types";
import type { TiebaTopicReceipt } from "../../shared/tieba-topics";
import type { TiebaPublicationRef } from "../../shared/tieba-insights";
import type {
  TiebaPublishingDraft,
  TiebaPublishingSnapshot,
  TiebaPublishingResource,
  TiebaRepostResource,
  TiebaRepostTransferIssue,
  TiebaRepostImageResult,
  tiebaRepostImagesSchema,
  tiebaKeyboardSkinDraftSchema,
  tiebaPublishingSubmitSchema,
  tiebaRepostSaveSchema,
  tiebaRepostTransferSchema,
} from "../../shared/tieba-publishing";
import {
  tiebaPublishingSaveSchema,
  tiebaPublishingSourceKey,
  tiebaRepostTargetAvailable,
  withTiebaRepostCommentHint,
} from "../../shared/tieba-publishing";
import { ContentSources, sameContentWord } from "../content-sources";
import { RuntimeLog } from "../runtime-log";
import {
  TiebaAutocareStore,
  tiebaFollowWriteState,
} from "../tieba-autocare/store";
import { parseShare } from "../links";
import {
  normalizedTiebaReply,
  tiebaThreadIdFromUrl,
  tiebaThreadUrl,
} from "../tieba/participation-page";
import { resourceInputSchema } from "../../shared/schemas";
import type { RemoteFile, ResourceInput, ShareInput } from "../../shared/types";
import { abandonedTransferCheckpoint } from "../../shared/transfer-recovery";
import {
  TiebaPublishingStore,
  tiebaPublishingWriteState,
  type TiebaPublishingRecord,
} from "./store";
import {
  checkResourcePost,
  topicHash,
  topicFingerprint,
  topicSurface,
} from "./policy";
import { formatShareCopyText, normalizeShareCopyText } from "../../shared/share-link-text";
import { officialTiebaImage } from "../tieba/topic-page";
import { loadTiebaRepostImages, normalizeTiebaRepostImageUrls } from "./repost-images";

type Dependencies = {
  db: Database;
  repo: Repository;
  search: Pick<SearchOperations, "assertTarget">;
  accounts: WebsiteAccounts;
  environments: BrowserEnvironments;
  queue: BrowserEnvironmentQueue;
  ports: AppPorts;
  secrets: SecretStore;
  repostTransfer?: {
    inspect(
      accountId: string,
      source: ShareInput,
    ): Promise<{ title: string; selectedFiles: RemoteFile[] }>;
    enqueue(input: ResourceInput): Promise<unknown>;
  };
  saveRepostImages?(
    resourceId: string,
    urls: string[],
  ): Promise<TiebaRepostImageResult>;
  dataPath: string;
  changed(): void;
  clock?(): number;
};
const ref = (id: string) => ({ kind: "website" as const, id });
const day = (time: number) =>
  new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const hash = (draft: TiebaPublishingRecord) =>
  topicHash([
    draft.uid,
    draft.forumId,
    draft.keyword,
    draft.keywordSourceId,
    draft.title,
    draft.body,
    draft.resources,
    draft.ruleNote,
    ...(draft.sourceThreadId ? [draft.sourceThreadId] : []),
    ...(draft.sourceResourceId ? [{ sourceResourceId: draft.sourceResourceId }] : []),
    ...(draft.repostOrder === undefined
      ? []
      : [{ repostOrder: draft.repostOrder }]),
    ...(draft.repostImageUrls?.length ? [draft.repostImageUrls] : []),
    ...(draft.linkPlacement === "comment"
      ? ["comment", draft.commentBody]
      : []),
  ]);

/** Resource posting is a distinct workflow; warming topics retain their original no-link policy. */
export class TiebaPublishing {
  readonly store: TiebaPublishingStore;
  readonly logs: RuntimeLog;
  private sources: ContentSources;
  private targets: TiebaAutocareStore;
  private working = false;
  private closed = false;
  private controllers = new Set<AbortController>();
  private repostTransfers = new Set<string>();
  constructor(private d: Dependencies) {
    this.store = new TiebaPublishingStore(d.db);
    this.logs = new RuntimeLog(d.db, d.dataPath, "tieba-publishing");
    this.sources = new ContentSources(d.repo, d.search);
    this.targets = new TiebaAutocareStore(d.db);
    for (const draft of this.store.drafts()) {
      if (!["ready", "submitting"].includes(draft.status)) continue;
      draft.status = draft.submittedAt ? "uncertain" : "draft";
      draft.version++;
      draft.updatedAt = this.now();
      delete draft.waitingForVerification;
      draft.message = draft.submittedAt
        ? "上次发布中断，原结果待核对，不会重新提交。"
        : "应用已重新载入，请审阅并重新保存检查后发布。";
      this.store.save(draft);
    }
  }
  get isBusy() {
    return this.working || this.repostTransfers.size > 0;
  }
  private time() {
    return this.d.clock?.() ?? Date.now();
  }
  private now() {
    return new Date(this.time()).toISOString();
  }
  private alive() {
    if (this.closed)
      throw new AppError("TIEBA_PUBLISHING_CLOSED", "资源发帖已停止。");
  }
  private idle() {
    this.alive();
    if (this.working)
      throw new AppError(
        "TIEBA_PUBLISHING_BUSY",
        "请等待当前资源发帖操作完成。",
      );
  }
  private async operation<T>(action: () => Promise<T>) {
    this.idle();
    this.working = true;
    this.d.changed();
    try {
      return await action();
    } finally {
      this.working = false;
      if (!this.closed) this.d.changed();
    }
  }
  private account(accountId: string, uid: string) {
    const account = this.d.accounts.get(accountId);
    if (account.provider !== "tieba" || !account.uid || account.uid !== uid)
      throw new AppError(
        "TIEBA_PUBLISHING_IDENTITY",
        "原贴吧账号身份已变化，请使用原账号核实。",
      );
    if (this.d.environments.forAccount(ref(accountId)).engine !== "bitbrowser")
      throw new AppError(
        "TIEBA_PUBLISHING_ENVIRONMENT",
        "资源发帖需要账号关联的指纹浏览器环境。",
      );
    return account;
  }
  private target(targetId: string, repost = false) {
    const target = this.targets.target(targetId);
    if (!target)
      throw new AppError(
        "TIEBA_PUBLISHING_TARGET",
        "目标贴吧已不存在，请先添加目标贴吧。",
      );
    const account = this.account(target.accountId, target.uid);
    this.d.environments.assertStamp(ref(account.id), target.stamp);
    if (
      target.paused &&
      !(repost && tiebaRepostTargetAvailable(target, account))
    )
      throw new AppError(
        "TIEBA_PUBLISHING_PAUSED",
        target.pauseReason || "该贴吧已暂停。",
      );
    return { target, account };
  }
  private draft(draftId: string, version?: number) {
    const draft = this.store.draft(draftId);
    if (!draft)
      throw new AppError("TIEBA_PUBLISHING_MISSING", "资源发帖草稿不存在。");
    if (version !== undefined && draft.version !== version)
      throw new AppError(
        "TIEBA_PUBLISHING_VERSION",
        "草稿已在其他窗口更新，请保留正文并重新读取。",
      );
    return draft;
  }
  private async resource(
    copyId: string,
    matchedTerms: string[] = [],
  ): Promise<TiebaPublishingResource> {
    const { copy, account } = this.d.search.assertTarget(copyId, null);
    const resource = this.d.repo.getResource(copy.resourceId);
    const parsed = parseShare(copy.shareUrl!);
    if (
      parsed.provider !== resource.provider ||
      parsed.provider !== account.provider
    )
      throw new AppError(
        "TIEBA_PUBLISHING_RESOURCE",
        "资源分享与所属网盘不一致。",
      );
    const code = await this.d.secrets.get(`share:${copy.id}`);
    this.alive();
    const fresh = this.d.search.assertTarget(copy.id, null);
    if (
      fresh.copy.shareVersion !== copy.shareVersion ||
      fresh.copy.shareUrl !== copy.shareUrl ||
      this.d.repo.getResource(resource.id).revision !== resource.revision ||
      fresh.account.uid !== account.uid
    )
      throw new AppError(
        "TIEBA_PUBLISHING_RESOURCE_CHANGED",
        "读取期间资源或分享版本已变化，请重新选择。",
      );
    if (code === null)
      throw new AppError(
        "TIEBA_PUBLISHING_RESOURCE_CODE",
        "分享提取码记录缺失，请先在资源库核实该分享。",
      );
    return {
      resourceId: resource.id,
      copyId: copy.id,
      title: resource.title,
      summary: resource.summary.slice(0, 400),
      provider: resource.provider,
      accountAlias: account.alias,
      url: parsed.url,
      code,
      resourceRevision: resource.revision,
      shareVersion: copy.shareVersion,
      matchedTerms,
    };
  }
  words(input: { query: string; source?: "all" | "history" | "pool" }) {
    this.alive();
    return this.sources.words(input);
  }
  async resources(input: { query: string }) {
    this.alive();
    const results: TiebaPublishingResource[] = [];
    const failures: string[] = [];
    for (const item of this.sources.matches({ keyword: input.query })) {
      try {
        results.push(await this.resource(item.copyId, item.matchedTerms));
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        if (error.code === "ENCRYPTION_UNAVAILABLE") throw error;
        failures.push(safeMessage(error));
      }
    }
    if (!results.length && failures.length)
      throw new AppError(
        "TIEBA_PUBLISHING_RESOURCE_UNAVAILABLE",
        `本地匹配的${failures.length}份资源暂不可用：${failures[0]}`,
      );
    return results;
  }
  snapshot(): TiebaPublishingSnapshot {
    this.alive();
    const accounts = this.d.db
      .all<{ id: string }>(
        "SELECT id FROM website_accounts WHERE provider='tieba' ORDER BY created_at",
      )
      .map((row) => this.d.accounts.get(row.id));
    const targets = this.targets
      .targets()
      .map(({ stamp: _stamp, ...target }) => target);
    const accountsById = new Map(
      accounts.map((account) => [account.id, account]),
    );
    return {
      busy: this.working,
      repostCommentSupported: this.supportsRepostComment(),
      repostIntakeSupported: !!this.d.repostTransfer,
      repostBatchSupported: true,
      resourceHandoffSupported: true,
      repostForumCopySupported: true,
      automaticRepostSupported: this.supportsAutomaticRepost(),
      repostResumeSupported: this.supportsAutomaticRepost(),
      accounts,
      targets,
      followedForumSyncs: accounts.flatMap(({ id, uid }) => {
        const sync = this.targets.followedSync(id);
        return sync?.uid === uid ? [sync] : [];
      }),
      repostTargetIds: targets
        .filter((target) =>
          tiebaRepostTargetAvailable(
            target,
            accountsById.get(target.accountId),
          ),
        )
        .map(({ id }) => id),
      drafts: this.store
        .drafts()
        .map(
          ({
            stamp: _stamp,
            payloadHash: _hash,
            lastMutationAt: _last,
            keyboardRequestHash: _request,
            repostImageUploads: _uploads,
            ...draft
          }) => draft,
        ),
      logs: this.logs.read({}),
      message: this.working
        ? "正在处理资源发帖"
        : "本地选词、选资源和编辑不会调用付费接口，发布由你明确触发。",
    };
  }
  private event(event: string, draft: TiebaPublishingRecord) {
    if (!this.closed)
      this.logs.record({
        event,
        message: draft.message,
        accountId: draft.accountId,
        taskId: draft.id,
        level: draft.status === "uncertain" ? "warning" : "info",
      });
  }
  async save(input: z.infer<typeof tiebaPublishingSaveSchema>) {
    return this.operation(async () => {
      const savedDraftId = await this.saveDraft(input);
      return { ...this.snapshot(), savedDraftId };
    });
  }
  async saveRepost(input: z.infer<typeof tiebaRepostSaveSchema>) {
    const { threadId, sourceResourceId, copyIds, linkPlacement, imageUrls } = input;
    const source = { sourceThreadId: threadId, sourceResourceId };
    const sourceKey = tiebaPublishingSourceKey(source);
    return this.operation(async () => {
      const currentDrafts = () =>
        this.store
          .drafts()
          .filter((draft) => tiebaPublishingSourceKey(draft) === sourceKey);
      const previous = currentDrafts();
      const targetIds =
        "draftVersions" in input ? input.targetIds : [input.targetId];
      const targetCopies = new Map(
        ("draftVersions" in input ? input.targetCopies ?? [] : [])
          .map((copy) => [copy.targetId, copy]),
      );
      const expected =
        "draftVersions" in input
          ? input.draftVersions
          : previous.length === 1 && input.version !== undefined
            ? [{ id: previous[0].id, version: input.version }]
            : [];
      const versions = new Map(
        expected.map(({ id, version }) => [id, version]),
      );
      const assertEditable = (drafts: TiebaPublishingRecord[]) => {
        if (
          expected.length !== drafts.length ||
          drafts.some((draft) => versions.get(draft.id) !== draft.version)
        )
          throw new AppError(
            "TIEBA_PUBLISHING_VERSION",
            "转帖草稿已更新，请刷新后核对。",
          );
        if (
          drafts.some(
            (draft) =>
              draft.submittedAt || !["draft", "ready"].includes(draft.status),
          )
        )
          throw new AppError(
            "TIEBA_PUBLISHING_NOT_EDITABLE",
            "已有稿件提交或交给官网，请继续核对这批已提交的转帖。",
          );
      };
      assertEditable(previous);
      const destinations = targetIds.map(
        (targetId) => this.target(targetId, true).target,
      );
      const owner = destinations[0];
      if (!owner)
        throw new AppError("TIEBA_REPOST_TARGET", "请至少选择一个贴吧。");
      if (
        destinations.some(
          ({ accountId, uid }) =>
            accountId !== owner.accountId || uid !== owner.uid,
        )
      )
        throw new AppError(
          "TIEBA_REPOST_ACCOUNT",
          "一批转帖只能选择同一账号的贴吧。",
        );
      if (
        new Set(destinations.map(({ forumId }) => forumId)).size !==
        targetIds.length
      )
        throw new AppError("TIEBA_REPOST_TARGET", "请勿重复选择同一个贴吧。");

      const resources = [];
      for (const copyId of new Set(copyIds))
        resources.push(await this.resource(copyId));
      if (
        sourceResourceId &&
        !resources.some(({ resourceId }) => resourceId === sourceResourceId)
      )
        throw new AppError(
          "TIEBA_PUBLISHING_RESOURCE",
          "已选分享与原资源不一致，请重新打开这份稿件。",
        );
      const repostImageUrls = normalizeTiebaRepostImageUrls(
        imageUrls ?? previous[0]?.repostImageUrls ?? [],
      );
      const drafts: TiebaPublishingRecord[] = [];
      for (const [order, targetId] of targetIds.entries()) {
        const { title, body } = targetCopies.get(targetId) ?? input;
        const old =
          previous.find((draft) => draft.targetId === targetId) ??
          (targetIds.length === 1 && previous.length === 1
            ? previous[0]
            : undefined);
        drafts.push(
          await this.buildDraft(
            {
              id: old?.id,
              version: old?.version,
              targetId,
              copyIds,
              title,
              body: linkPlacement === "comment" ? withTiebaRepostCommentHint(body) : body,
              keyword: title || "转帖",
              keywordSourceId: "manual",
              ruleNote: "",
            },
            {
              draftId:
                threadId && previous.length === 0 && order === 0
                  ? `tiebapublishing_repost_${threadId}`
                  : id("tiebapublishing"),
              ...source,
              repostOrder: targetIds.length > 1 ? order : undefined,
              resources,
              linkPlacement,
              repostImageUrls,
            },
          ),
        );
      }
      this.d.db.transaction(() => {
        assertEditable(currentDrafts());
        const retained = new Set(drafts.map((draft) => draft.id));
        for (const old of previous)
          if (!retained.has(old.id)) this.store.removeUnsubmitted(old.id);
        for (const [index, draft] of drafts.entries()) {
          this.contextTarget(draft);
          if (
            draft.accountId !== owner.accountId ||
            draft.uid !== owner.uid ||
            draft.forumId !== destinations[index].forumId
          )
            throw new AppError(
              "TIEBA_REPOST_TARGET",
              "目标贴吧已变化，请重新选择。",
            );
          this.store.save(draft);
        }
      });
      for (const draft of drafts) this.event("resource-post.saved", draft);
      return { ...this.snapshot(), savedDraftId: drafts[0].id };
    });
  }

  private repostCopies(url: string) {
    return this.d.db.all<{ id: string; jobId: string | null }>(
      `SELECT c.id, (SELECT CASE WHEN j.checkpoint<>? THEN j.id END FROM jobs j
         WHERE j.copy_id=c.id AND j.kind='transfer' ORDER BY j.created_at DESC,j.rowid DESC LIMIT 1) AS jobId
       FROM copies c JOIN resources r ON r.id=c.resource_id
       LEFT JOIN resource_drive_links link ON link.id=c.source_link_id
       WHERE COALESCE(link.url,r.source_url)=? OR c.share_url=?
       ORDER BY (c.share_verified_at IS NOT NULL) DESC, (c.status<>'draft') DESC, c.created_at DESC`,
      abandonedTransferCheckpoint,
      url,
      url,
    );
  }

  async repostResources(urls: string[]): Promise<TiebaRepostResource[]> {
    this.alive();
    const results: TiebaRepostResource[] = [];
    for (const url of new Set(urls.map((url) => parseShare(url).url))) {
      const candidates = this.repostCopies(url);
      let first: TiebaRepostResource | undefined;
      for (const { id, jobId } of candidates) {
        const copy = this.d.repo.getCopy(id);
        const account = this.d.repo.getAccount(copy.accountId);
        const { status } = copy;
        const job = jobId ? this.d.repo.getJob(jobId) : null;
        const share = copy.shareVerifiedAt
          ? await this.resource(id).catch(() => null)
          : null;
        const result = {
          url,
          resourceId: copy.resourceId,
          copyId: id,
          accountId: account.id,
          accountAlias: account.alias,
          share,
          status,
          imageCount:
            this.d.repo.getResource(copy.resourceId).imageIds?.length ?? 0,
          job: job && {
            id: job.id,
            stage: job.stage,
            error: job.error,
            errorCode: job.errorCode,
          },
        };
        if (share) {
          first = result;
          break;
        }
        first ??= result;
      }
      if (first) results.push(first);
    }
    return results;
  }

  async transferRepost(
    input: z.infer<typeof tiebaRepostTransferSchema>,
  ): Promise<TiebaRepostTransferIssue | void> {
    this.alive();
    const transfer = this.d.repostTransfer;
    if (!transfer)
      throw new AppError("TIEBA_REPOST_TRANSFER", "当前后台暂不可转存。");
    const source = parseShare(input.url, input.code);
    if (this.repostTransfers.has(source.url))
      throw new AppError(
        "TIEBA_REPOST_TRANSFER_BUSY",
        "此链接正在准备转存，请稍候。",
      );
    this.repostTransfers.add(source.url);
    try {
      const [existing] = await this.repostResources([source.url]);
      if (
        existing?.share ||
        existing?.job ||
        (existing && existing.status !== "draft")
      )
        return;
      const copy = existing ? this.d.repo.getCopy(existing.copyId) : undefined;
      const resource = copy
        ? this.d.repo.getResource(copy.resourceId)
        : undefined;
      const account = this.d.repo.getAccount(
        copy?.accountId ?? input.accountId,
      );
      if (
        account.provider !== source.provider ||
        account.id !== input.accountId
      )
        throw new AppError(
          "TIEBA_REPOST_ACCOUNT",
          "请使用来源同网盘的账号，已有草稿沿用原账号。",
        );
      let inspected: Awaited<ReturnType<typeof transfer.inspect>>;
      try {
        inspected = await transfer.inspect(account.id, source);
      } catch (error) {
        if (
          error instanceof AppError &&
          (error.code === "AUTH_EXPIRED" ||
            error.code === "USER_ACTION_REQUIRED" ||
            error.code === "BAD_CODE")
        ) {
          return { code: error.code, message: safeMessage(error) };
        }
        throw error;
      }
      this.alive();
      const latest = this.repostCopies(source.url)[0];
      if (latest && (latest.id !== copy?.id || latest.jobId)) return;
      const { title, category, tags, summary, searchKeywords } =
        resource ?? input.intake ?? {};
      await transfer.enqueue(
        resourceInputSchema.parse({
          id: resource?.id,
          copyId: copy?.id,
          title: title || inspected.title || input.title,
          sourceText: source.url,
          extractionCode: source.code,
          category: category || "其他",
          tags: tags ?? [],
          summary: summary ?? "",
          searchKeywords,
          accountId: account.id,
          directory: copy?.directory ?? account.defaultDirectory,
          selectedFiles: inspected.selectedFiles,
          enqueue: true,
        }),
      );
    } finally {
      this.repostTransfers.delete(source.url);
    }
  }

  async saveRepostImages(input: z.infer<typeof tiebaRepostImagesSchema>) {
    return this.operation(async () => {
      if (!this.d.saveRepostImages)
        throw new AppError(
          "TIEBA_REPOST_IMAGES",
          "当前后台暂不可保存原帖图片。",
        );
      return this.d.saveRepostImages(input.resourceId, input.urls);
    });
  }
  async saveKeyboardSkins(input: z.infer<typeof tiebaKeyboardSkinDraftSchema>) {
    return this.operation(async () => {
      const draftId = `tiebapublishing_${input.requestId}`;
      const requestHash = topicHash([
        input.accountId,
        input.targetId,
        input.resourceIds,
        input.title,
      ]);
      const existing = this.store.draft(draftId);
      if (existing) {
        if (existing.keyboardRequestHash !== requestHash)
          throw new AppError(
            "KEYBOARD_SKINS_REQUEST",
            "这批皮肤已有帖子草稿，请打开原稿或重新抽取。",
          );
        return { id: draftId };
      }
      const { target } = this.target(input.targetId);
      if (target.accountId !== input.accountId)
        throw new AppError(
          "TIEBA_PUBLISHING_TARGET_CHANGED",
          "请选择当前账号下的发布贴吧。",
        );
      const candidates = requireKeyboardSkinCandidates(
        this.d.repo,
        input.resourceIds,
      );
      const resources = await Promise.all(
        candidates.map(({ copyId }) => this.resource(copyId)),
      );
      const current = requireKeyboardSkinCandidates(
        this.d.repo,
        input.resourceIds,
      );
      if (JSON.stringify(current) !== JSON.stringify(candidates))
        throw new AppError(
          "KEYBOARD_SKINS_CHANGED",
          "所选资源或分享状态已变化，请重新抽取。",
        );
      const body = [
        `整理了 ${resources.length} 款手机键盘皮肤，下面按名称列出对应的网盘链接。下载前请核对文件名和输入法要求，下载后按你使用的输入法步骤导入。`,
        ...resources.map((resource, index) => {
          const name =
            resource.title
              .replace(/https?:\/\/\S+/giu, "")
              .replace(
                /(?:提取码|访问码|密码)\s*[:：]?\s*[a-z0-9]{4,8}\b/giu,
                "",
              )
              .replace(/\s+/g, " ")
              .trim() || "键盘皮肤";
          return `${index + 1}. ${name}\n网盘链接：${formatShareCopyText(resource.url, resource.code)}`;
        }),
      ].join("\n\n");
      await this.saveDraft(
        tiebaPublishingSaveSchema.parse({
          targetId: target.id,
          copyIds: resources.map(({ copyId }) => copyId),
          keyword: "手机键盘皮肤",
          title: input.title,
          body,
        }),
        { draftId, resources, requestHash },
      );
      return { id: draftId };
    });
  }
  private async saveDraft(...args: Parameters<TiebaPublishing["buildDraft"]>) {
    const draft = await this.buildDraft(...args);
    this.store.save(draft);
    this.event("resource-post.saved", draft);
    return draft.id;
  }
  private async buildDraft(
    input: z.infer<typeof tiebaPublishingSaveSchema>,
    prepared?: {
      draftId: string;
      resources?: TiebaPublishingResource[];
      requestHash?: string;
      sourceThreadId?: string;
      sourceResourceId?: string;
      repostOrder?: number;
      linkPlacement?: TiebaPublishingDraft["linkPlacement"];
      repostImageUrls?: string[];
    },
  ) {
    const repost = !!(prepared && tiebaPublishingSourceKey(prepared));
    const { target } = this.target(input.targetId, repost);
    const old = input.id ? this.draft(input.id, input.version) : null;
    if (
      old &&
      (!input.version ||
        old.submittedAt ||
        !["draft", "ready"].includes(old.status))
    )
      throw new AppError(
        "TIEBA_PUBLISHING_NOT_EDITABLE",
        "已提交的原稿只能核对，不可修改后重新发出。",
      );
    if (
      old &&
      !repost &&
      (old.targetId !== target.id ||
        old.accountId !== target.accountId ||
        old.uid !== target.uid ||
        old.forumId !== target.forumId)
    )
      throw new AppError(
        "TIEBA_PUBLISHING_TARGET_CHANGED",
        "编辑原稿不能切换账号或贴吧，请另建草稿。",
      );
    if (
      input.keywordSourceId !== "manual" &&
      !this.words({
        query: input.keyword,
        source: input.keywordSourceId.startsWith("pool:") ? "pool" : "history",
      }).some(
        (word) =>
          word.id === input.keywordSourceId &&
          sameContentWord(word.word) === sameContentWord(input.keyword),
      )
    )
      throw new AppError(
        "TIEBA_PUBLISHING_KEYWORD",
        "所选流量词来源已变化，请重新选择或明确使用手工词。",
      );
    const resources = prepared?.resources ?? [];
    if (!prepared?.resources)
      for (const copyId of new Set(input.copyIds))
        resources.push(await this.resource(copyId));
    this.alive();
    this.target(target.id, repost);
    if (old) this.draft(old.id, old.version);
    const draft: TiebaPublishingRecord = {
      id: old?.id ?? prepared?.draftId ?? id("tiebapublishing"),
      sourceThreadId: prepared?.sourceThreadId ?? old?.sourceThreadId,
      sourceResourceId: prepared?.sourceResourceId ?? old?.sourceResourceId,
      repostOrder: prepared?.repostOrder,
      targetId: target.id,
      accountId: target.accountId,
      uid: target.uid,
      forumId: target.forumId,
      forumName: target.name,
      keyword: input.keyword,
      keywordSourceId: input.keywordSourceId,
      resources,
      title: input.title,
      body: normalizeShareCopyText(input.body),
      ...(prepared?.repostImageUrls && {
        repostImageUrls: prepared.repostImageUrls,
      }),
      ...(prepared?.linkPlacement === "comment" && {
        linkPlacement: "comment" as const,
        commentBody: resources
          .map(({ url, code }) => formatShareCopyText(url, code))
          .join("\n\n"),
      }),
      ruleNote: input.ruleNote,
      version: (old?.version ?? 0) + 1,
      status: "draft",
      checks: [],
      message: "草稿已保存。",
      submittedAt: null,
      receipt: null,
      createdAt: old?.createdAt ?? this.now(),
      updatedAt: this.now(),
      stamp: this.d.environments.stamp(ref(target.accountId)),
      payloadHash: "",
      lastMutationAt: null,
      keyboardRequestHash: prepared?.requestHash ?? old?.keyboardRequestHash,
    };
    try {
      draft.checks = checkResourcePost(draft);
      draft.status = "ready";
      draft.message = tiebaPublishingSourceKey(draft)
        ? this.supportsAutomaticRepost()
          ? "已保存，检查通过，可以开始发布。"
          : "已保存，检查通过，可打开官网填稿。"
        : "草稿已保存，可直接发布当前版本。";
    } catch (error) {
      draft.message = safeMessage(error);
    }
    draft.payloadHash = hash(draft);
    return draft;
  }
  private contextTarget(draft: TiebaPublishingRecord) {
    const { target, account } = this.target(
      draft.targetId,
      !!tiebaPublishingSourceKey(draft),
    );
    if (
      target.uid !== draft.uid ||
      target.accountId !== draft.accountId ||
      target.forumId !== draft.forumId ||
      target.name !== draft.forumName
    )
      throw new AppError(
        "TIEBA_PUBLISHING_TARGET_CHANGED",
        "原稿账号或目标贴吧发生变化，请重新保存检查。",
      );
    this.d.environments.assertStamp(ref(account.id), draft.stamp);
    return account;
  }
  private context(draft: TiebaPublishingRecord) {
    const account = this.contextTarget(draft);
    if (hash(draft) !== draft.payloadHash)
      throw new AppError(
        "TIEBA_PUBLISHING_CHANGED",
        "原稿内容已变化，请重新保存检查。",
      );
    checkResourcePost(draft);
    return account;
  }
  private async allowed(draft: TiebaPublishingRecord, afterCheckpoint = false) {
    const account = this.context(draft);
    const stored = this.draft(draft.id, draft.version);
    if (
      stored.payloadHash !== draft.payloadHash ||
      stored.status !== "submitting"
    )
      throw new AppError(
        "TIEBA_PUBLISHING_CHANGED",
        "发布版本已变化，未继续提交。",
      );
    for (const selected of draft.resources) {
      const current = await this.resource(selected.copyId);
      if (
        current.resourceRevision !== selected.resourceRevision ||
        current.shareVersion !== selected.shareVersion ||
        current.url !== selected.url ||
        current.code !== selected.code
      )
        throw new AppError(
          "TIEBA_PUBLISHING_RESOURCE_CHANGED",
          "资源或分享版本已变化，请重新插入链接并保存检查。",
        );
    }
    this.alive();
    this.context(draft);
    const state = tiebaPublishingWriteState(this.d.db, draft.uid, draft.id);
    const follow = tiebaFollowWriteState(this.d.db, draft.uid);
    if (
      state.uncertain ||
      follow.uncertain ||
      this.d.db.get(
        "SELECT id FROM tieba_topic_drafts WHERE uid=? AND status IN ('submitting','uncertain','pending_review') LIMIT 1",
        draft.uid,
      ) ||
      this.d.db.get(
        "SELECT id FROM tieba_reply_drafts WHERE uid=? AND status IN ('submitting','uncertain') LIMIT 1",
        draft.uid,
      ) ||
      this.d.db.get(
        "SELECT id FROM tieba_autocare_tasks WHERE json_extract(data,'$.accountId')=? AND day=? AND status IN ('submitting','uncertain') LIMIT 1",
        draft.accountId,
        day(this.time()),
      )
    )
      throw new AppError(
        "TIEBA_PUBLISHING_UNCERTAIN",
        "此账号仍有贴吧操作结果待核对，请先核对原结果。",
      );
    const fingerprint = topicFingerprint(draft.body);
    if (
      this.store
        .drafts()
        .some(
          (item) =>
            item.id !== draft.id &&
            item.submittedAt &&
            !(
              draft.repostOrder !== undefined &&
              item.repostOrder !== undefined &&
              item.status === "verified" &&
              tiebaPublishingSourceKey(item) === tiebaPublishingSourceKey(draft) &&
              item.accountId === draft.accountId &&
              item.uid === draft.uid &&
              item.forumId !== draft.forumId
            ) &&
            topicFingerprint(item.body) === fingerprint,
        ) ||
      this.d.db
        .all<{ data: string }>(
          "SELECT data FROM tieba_topic_drafts WHERE submitted_at IS NOT NULL",
        )
        .some(
          (row) =>
            topicFingerprint(
              (JSON.parse(row.data) as { body: string }).body,
            ) === fingerprint,
        )
    )
      throw new AppError(
        "TIEBA_PUBLISHING_DUPLICATE",
        "相同正文已有账号提交，不重复发布，请根据目标贴吧重新编辑内容。",
      );
    const latest = latestTiebaSubmission(this.d.db, draft.uid);
    const last = [latest, state.lastMutationAt, follow.lastMutationAt]
      .filter((value): value is string => !!value)
      .sort()
      .at(-1);
    if (last && Date.parse(last) + 60000 > this.time())
      throw new AppError(
        "TIEBA_PUBLISHING_INTERVAL",
        "距离上次贴吧提交不足60秒，请稍后明确发布。",
      );
    if (draft.submittedAt && !afterCheckpoint)
      throw new AppError(
        "TIEBA_PUBLISHING_CHECKPOINT",
        "原稿已有提交检查点，仅可核对，不能再次发布。",
      );
    return account;
  }
  private payload(draft: TiebaPublishingRecord): TiebaTopicPayload {
    return {
      forumId: draft.forumId,
      forumName: draft.forumName,
      title: draft.title,
      body: draft.body,
      aiGenerated: false,
      images: [],
    };
  }
  private browser() {
    if (!this.d.ports.tiebaTopics)
      throw new AppError(
        "TIEBA_PUBLISHING_UNAVAILABLE",
        "当前后台尚未加载资源发帖，请应用更新后继续。",
      );
    return this.d.ports.tiebaTopics;
  }
  private supportsRepostComment() {
    const browser = this.d.ports.tiebaTopics;
    return !!(browser?.prepareRepostComment && browser.reconcileRepostComment);
  }
  private supportsAutomaticRepost() {
    const browser = this.d.ports.tiebaTopics;
    return !!(browser?.automaticRepost && browser.prepareRepost && browser.reconcileRepost);
  }
  private verification(draft: TiebaPublishingRecord, stage: "topic" | "comment") {
    return (waiting: boolean) => {
      this.alive();
      if (waiting) draft.waitingForVerification = stage;
      else delete draft.waitingForVerification;
      this.store.save(draft);
      this.d.changed();
    };
  }
  private repostEvidence(draft: TiebaPublishingRecord) {
    return {
      ...this.payload(draft),
      images: draft.repostImageUploads ?? [],
      ...(draft.repostImagesInserted !== undefined && { imagePolicy: "inserted" as const }),
    };
  }
  private comment(draft: TiebaPublishingRecord, threadId: string) {
    return {
      topic: this.repostEvidence(draft),
      images: draft.repostImageUploads,
      threadId,
      body: draft.commentBody!,
      submittedAt: draft.commentSubmittedAt,
    };
  }
  private async checkRepostComment(draft: TiebaPublishingRecord, threadId: string, stamp = draft.stamp) {
    const browser = this.browser();
    if (!browser.reconcileRepostComment)
      throw new AppError("TIEBA_REPOST_COMMENT", "当前后台尚未加载评论挂载。");
    const reply = await browser.reconcileRepostComment(
      this.account(draft.accountId, draft.uid), draft.uid, this.comment(draft, threadId),
    );
    this.alive();
    this.d.environments.assertStamp(ref(draft.accountId), stamp);
    if (
      reply?.status === "verified" &&
      reply.threadId === threadId &&
      !!reply.postId &&
      /^[1-9]\d{0,19}$/.test(reply.postId) &&
      reply.postId !== draft.receipt?.postId &&
      reply.url === tiebaThreadUrl(threadId, reply.postId) &&
      reply.authorUid === draft.uid &&
      normalizedTiebaReply(reply.body ?? "") === normalizedTiebaReply(draft.commentBody!) &&
      Date.parse(reply.checkedAt) >= Date.parse(draft.commentSubmittedAt ?? draft.submittedAt!) &&
      Date.parse(reply.checkedAt) <= this.time() + 5000
    ) {
      draft.commentReceipt = reply;
      draft.status = "verified";
      draft.message = "官网已核实主题帖及带网盘链接的本人评论。";
      return;
    }
    draft.status = "uncertain";
    draft.message = draft.automaticRepost
      ? draft.commentSubmittedAt
        ? "链接评论结果待核对。可重新核对官网结果。"
        : "主题帖已核实，可以继续发布链接评论。"
      : "主题帖已核实，尚未找到匹配的本人评论。请在官网确认后再核对。";
  }
  private async submitRepostComment(draft: TiebaPublishingRecord, threadId: string) {
    const browser = this.browser();
    if (!browser.prepareRepostComment || draft.commentSubmittedAt)
      throw new AppError("TIEBA_REPOST_COMMENT", "当前链接评论无法再次提交，请核对原结果。");
    draft.status = "submitting";
    draft.message = "主题帖已核实，正在发布链接评论。";
    this.store.save(draft);
    this.d.changed();
    await browser.prepareRepostComment(
      this.account(draft.accountId, draft.uid), draft.uid, this.comment(draft, threadId),
      {
        beforeClick: async () => {
          await this.allowed(draft, true);
          if (this.draft(draft.id, draft.version).commentSubmittedAt)
            throw new AppError("TIEBA_PUBLISHING_CHECKPOINT", "链接评论已有提交检查点，请核对结果。");
          draft.commentSubmittedAt = this.now();
          draft.lastMutationAt = draft.commentSubmittedAt;
          draft.updatedAt = draft.commentSubmittedAt;
          this.store.save(draft);
          this.d.changed();
        },
        verification: this.verification(draft, "comment"),
      },
    );
    draft.message = "正在核对官网链接评论。";
    this.store.save(draft);
    this.d.changed();
    await this.pollRepostReceipt(async () => {
      await this.checkRepostComment(draft, threadId);
      return draft.status === "verified";
    });
  }
  private verifiedTopic(draft: TiebaPublishingRecord) {
    return draft.receipt && this.exact(draft, draft.receipt)
      ? draft.receipt.threadId
      : null;
  }
  private exact(draft: TiebaPublishingRecord, receipt: TiebaTopicReceipt) {
    try {
      const url = new URL(receipt.url ?? "");
      const at = Date.parse(receipt.checkedAt);
      const uploaded = draft.repostImageUploads ?? [];
      const expectedImages = draft.repostImageUrls?.length ?? 0;
      const imagesChecked = draft.repostImagesInserted !== undefined
        ? draft.repostImagesInserted === expectedImages && !receipt.images.length
        : receipt.images.length === uploaded.length &&
          uploaded.length === expectedImages &&
          uploaded.every(({ sha256, url }) => receipt.images.some((image) =>
            image.sha256 === sha256 && !!officialTiebaImage(url) && officialTiebaImage(url) === officialTiebaImage(image.url),
          ));
      return (
        !!draft.submittedAt &&
        receipt.status === "verified" &&
        receipt.threadId !== draft.sourceThreadId &&
        receipt.forumId === draft.forumId &&
        /^[1-9]\d{0,19}$/.test(receipt.threadId ?? "") &&
        /^[1-9]\d{0,19}$/.test(receipt.postId ?? "") &&
        url.origin === "https://tieba.baidu.com" &&
        !url.username &&
        !url.password &&
        !url.port &&
        url.pathname === `/p/${receipt.threadId}` &&
        url.searchParams.getAll("pid").length === 1 &&
        url.searchParams.get("pid") === receipt.postId &&
        (!url.hash ||
          url.hash === `#${receipt.postId}` ||
          url.hash === `#post_${receipt.postId}`) &&
        receipt.authorUid === draft.uid &&
        topicSurface(receipt.title ?? "") === topicSurface(draft.title) &&
        topicSurface(receipt.body ?? "") === topicSurface(draft.body) &&
        imagesChecked &&
        Number.isFinite(at) &&
        at >= Date.parse(draft.submittedAt) &&
        at <= this.time() + 5000
      );
    } catch {
      return false;
    }
  }
  private receipt(draft: TiebaPublishingRecord, receipt: TiebaTopicReceipt) {
    draft.receipt = receipt;
    const at = Date.parse(receipt.checkedAt);
    draft.status = this.exact(draft, receipt)
      ? "verified"
      : draft.submittedAt &&
          receipt.status === "pending_review" &&
          receipt.forumId === draft.forumId &&
          Number.isFinite(at) &&
          at >= Date.parse(draft.submittedAt) &&
          at <= this.time() + 5000
        ? "pending_review"
        : draft.submittedAt
          ? "uncertain"
          : "draft";
    draft.message =
      draft.status === "verified"
        ? "官网已核实本账号、主题和完整首帖正文，可在帖子统计中刷新官网数据。"
        : draft.status === "pending_review"
          ? "官网提示审核中，保留原记录，可只读核对。"
          : draft.submittedAt
            ? "原发布结果尚未核实，仅可只读核对，不会重复发布。"
            : "未取得官网提交检查点，未记作发布成功，请重新检查。";
  }
  private async queued<T>(
    accountId: string,
    label: string,
    action: () => Promise<T>,
  ) {
    this.alive();
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      return await this.d.queue.schedule(
        [ref(accountId)],
        label,
        () => {
          this.alive();
          return action();
        },
        controller.signal,
      );
    } finally {
      this.controllers.delete(controller);
    }
  }
  private async waitForRepost(ms: number) {
    if (ms <= 0) return;
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      await delay(ms, undefined, { signal: controller.signal });
    } finally {
      this.controllers.delete(controller);
    }
    this.alive();
  }
  private async pollRepostReceipt(read: () => Promise<boolean>) {
    for (const pause of [0, 1000, 2500]) {
      await this.waitForRepost(pause);
      try {
        if (await read()) return;
      } catch (error) {
        if (!(error instanceof AppError && error.code === "TIEBA_TOPIC_LIST") || pause === 2500)
          throw error;
      }
    }
  }
  private async checkAutomaticRepostTopic(draft: TiebaPublishingRecord, stamp = draft.stamp, threadId?: string) {
    const account = this.account(draft.accountId, draft.uid);
    const browser = this.browser();
    await this.pollRepostReceipt(async () => {
      this.d.environments.assertStamp(ref(draft.accountId), stamp);
      const receipt = await browser.reconcileRepost!(
        account, draft.uid, this.repostEvidence(draft), draft.submittedAt!, draft.receipt, threadId,
      );
      this.alive();
      this.d.environments.assertStamp(ref(draft.accountId), stamp);
      this.receipt(draft, receipt);
      return draft.status !== "uncertain";
    });
    if (draft.status === "verified" && draft.linkPlacement === "comment") {
      draft.status = "uncertain";
      draft.message = "主题帖已核实，链接评论待发布。";
    }
  }
  private async resumeAutomaticRepost(draft: TiebaPublishingRecord, threadUrl?: string) {
    const threadId = threadUrl ? tiebaThreadIdFromUrl(threadUrl) : undefined;
    if (threadUrl && (!threadId || threadId === draft.sourceThreadId))
      throw new AppError("TIEBA_REPOST_RECEIPT_URL", "请填写本次发布后的贴吧主题帖链接。");
    const stamp = this.d.environments.stamp(ref(draft.accountId));
    if (draft.linkPlacement === "comment" && this.verifiedTopic(draft) && !draft.commentSubmittedAt)
      return this.submitDraft(draft);
    try {
      await this.queued(draft.accountId, `核对资源帖 · ${draft.title}`, async () => {
        this.d.environments.assertStamp(ref(draft.accountId), stamp);
        const topic = draft.linkPlacement === "comment" && this.verifiedTopic(draft);
        if (topic) {
          await this.pollRepostReceipt(async () => {
            await this.checkRepostComment(draft, topic, stamp);
            return draft.status === "verified";
          });
        } else {
          await this.checkAutomaticRepostTopic(draft, stamp, threadId ?? undefined);
        }
      });
    } catch (error) {
      if (this.closed) throw error;
      draft.message = safeMessage(error);
    }
    this.alive();
    draft.version++;
    draft.updatedAt = this.now();
    this.store.save(draft);
    this.event("resource-post.reconciled", draft);
    this.d.changed();
    if (draft.linkPlacement === "comment" && !draft.commentSubmittedAt && this.verifiedTopic(draft))
      return this.submitDraft(draft);
    return draft;
  }
  private async verify(accountId: string, uid: string) {
    const result = await this.d.accounts.verify(accountId);
    this.alive();
    if (result.status !== "connected" || result.uid !== uid)
      throw new AppError(
        "TIEBA_PUBLISHING_LOGIN",
        result.message || "请先核实原贴吧账号登录。",
      );
    return this.account(accountId, uid);
  }
  async submit(input: z.infer<typeof tiebaPublishingSubmitSchema>) {
    await this.operation(async () => {
      if (input.confirmed !== true)
        throw new AppError("TIEBA_PUBLISHING_CONFIRM", "请明确开始发布当前稿件。");
      const first = this.draft(input.id, input.version);
      const sourceKey = tiebaPublishingSourceKey(first);
      const remaining = sourceKey && first.repostOrder !== undefined && this.supportsAutomaticRepost()
        ? this.store.drafts().filter((draft) =>
            tiebaPublishingSourceKey(draft) === sourceKey &&
            draft.accountId === first.accountId &&
            draft.uid === first.uid &&
            draft.repostOrder !== undefined &&
            draft.repostOrder > first.repostOrder! &&
            !draft.submittedAt &&
            ["draft", "ready"].includes(draft.status),
          ).sort((a, b) => a.repostOrder! - b.repostOrder!)
        : [];
      const resume = input.resumeRepost && sourceKey && first.automaticRepost && first.submittedAt &&
        ["uncertain", "pending_review"].includes(first.status) && this.supportsAutomaticRepost();
      let result = resume
        ? await this.resumeAutomaticRepost(first, input.resumeRepost?.threadUrl)
        : await this.submitDraft(first);
      for (const next of remaining) {
        if (result.status !== "verified") break;
        this.context(next);
        next.message = "正在等待同一账号的下一次发帖间隔。";
        this.store.save(next);
        this.d.changed();
        const nextAt = Date.parse(result.lastMutationAt ?? result.submittedAt!) + 60000;
        await this.waitForRepost(Math.max(0, nextAt - this.time()));
        result = await this.submitDraft(this.draft(next.id, next.version));
      }
    });
    return this.snapshot();
  }
  private async submitDraft(draft: TiebaPublishingRecord) {
    const sourceKey = tiebaPublishingSourceKey(draft);
    const automatic = !!sourceKey && this.supportsAutomaticRepost();
    const commentThread =
      automatic && draft.automaticRepost && draft.status === "uncertain" &&
      draft.linkPlacement === "comment" && !draft.commentSubmittedAt
        ? this.verifiedTopic(draft)
        : null;
    const canResume =
      draft.status === "draft" &&
      draft.repostOrder !== undefined &&
      this.store
        .drafts()
        .some(
          (item) =>
            tiebaPublishingSourceKey(item) === sourceKey &&
            item.repostOrder !== undefined &&
            item.status === "verified" &&
            item.accountId === draft.accountId &&
            item.uid === draft.uid,
        );
    if (!commentThread && ((!canResume && draft.status !== "ready") || draft.submittedAt))
      throw new AppError(
        "TIEBA_PUBLISHING_CONFIRM",
        "当前版本尚未就绪，请先检查稿件；已提交记录只能核对，不能重复发布。",
      );
    this.context(draft);
    if (draft.linkPlacement === "comment" && !this.supportsRepostComment())
      throw new AppError(
        "TIEBA_REPOST_COMMENT",
        "当前后台尚未加载评论挂载。",
      );
    const browser = this.browser();
    if (sourceKey && !browser.prepareRepost)
      throw new AppError(
        "TIEBA_REPOST_BROWSER",
        "当前后台尚未加载有头转帖，请应用更新后重试。",
      );
    const previous = draft.version;
    draft = {
      ...draft,
      status: "submitting",
      ...(automatic && { automaticRepost: true }),
      version: previous + 1,
      updatedAt: this.now(),
      message: "等待账号环境，尚未提交官网。",
    };
    this.d.db.transaction(() => {
      const original = this.draft(draft.id, previous);
      if (
        original.status !== (commentThread ? "uncertain" : canResume ? "draft" : "ready") ||
        (!commentThread && original.submittedAt)
      )
        throw new AppError(
          "TIEBA_PUBLISHING_VERSION",
          "原稿已被其他操作领取。",
        );
      this.store.save(draft);
    });
    this.d.changed();
    try {
      await this.queued(
        draft.accountId,
        `发布资源 · ${draft.title}`,
        async () => {
          const account = sourceKey
            ? this.account(draft.accountId, draft.uid)
            : await this.verify(draft.accountId, draft.uid);
          if (commentThread) {
            await this.submitRepostComment(draft, commentThread);
            return;
          }
          await this.allowed(draft);
          const checkpoint = async (images: TiebaTopicReceipt["images"] = [], insertedImages?: number) => {
            await this.allowed(draft);
            if (this.draft(draft.id, draft.version).submittedAt)
              throw new AppError(
                "TIEBA_PUBLISHING_CHECKPOINT",
                "原稿已有提交检查点，禁止再次发布。",
              );
            if ((insertedImages ?? images.length) !== (draft.repostImageUrls?.length ?? 0))
              throw new AppError("TIEBA_REPOST_IMAGE_UPLOAD", "官网配图未全部确认，请检查官网编辑器中的图片。");
            if (insertedImages !== undefined) draft.repostImagesInserted = insertedImages;
            else if (images.length) draft.repostImageUploads = images;
            draft.submittedAt = this.now();
            draft.lastMutationAt = draft.submittedAt;
            draft.updatedAt = this.now();
            draft.message =
              "已保存原发布检查点，等待官网回执；未知结果不会重复发出。";
            this.store.save(draft);
            this.event("resource-post.submitting", draft);
            this.d.changed();
          };
          if (sourceKey) {
            const images = await loadTiebaRepostImages(
              draft.repostImageUrls ?? [],
              this.d.ports.readWechatRemoteImage,
            );
            await this.allowed(draft);
            await browser.prepareRepost!(
              account,
              draft.uid,
              { ...this.payload(draft), images },
              checkpoint,
              automatic ? this.verification(draft, "topic") : undefined,
            );
            if (automatic) {
              this.alive();
              if (!draft.submittedAt)
                throw new AppError("TIEBA_PUBLISHING_CHECKPOINT", "未取得主帖提交检查点。");
              await this.checkAutomaticRepostTopic(draft);
              const threadId = draft.linkPlacement === "comment" && this.verifiedTopic(draft);
              if (threadId) await this.submitRepostComment(draft, threadId);
              return;
            }
            draft.status = "uncertain";
            draft.message =
              "稿件已填入官网。请在原浏览器核对并提交，完成后返回核对发布结果。";
            return;
          }
          const result = await browser.publish(
            account,
            draft.uid,
            this.payload(draft),
            checkpoint,
            async () => {
              await this.allowed(draft, true);
              const current = this.draft(draft.id, draft.version);
              if (
                !current.submittedAt ||
                current.submittedAt !== draft.submittedAt
              )
                throw new AppError(
                  "TIEBA_PUBLISHING_CHECKPOINT",
                  "原发布检查点已变化，停止提交。",
                );
              draft.lastMutationAt = this.now();
              draft.updatedAt = this.now();
              this.store.save(draft);
            },
          );
          this.alive();
          this.receipt(draft, result);
        },
      );
    } catch (error) {
      if (this.closed) throw error;
      draft.status = draft.submittedAt ? "uncertain" : automatic ? "ready" : "draft";
      draft.message = safeMessage(error);
    }
    this.alive();
    delete draft.waitingForVerification;
    draft.updatedAt = this.now();
    this.store.save(draft);
    this.event("resource-post.submitted", draft);
    this.d.changed();
    return draft;
  }
  async openRepost({ id }: { id: string }) {
    return this.operation(async () => {
      const draft = this.draft(id);
      if (
        !tiebaPublishingSourceKey(draft) ||
        !draft.submittedAt ||
        draft.status === "verified"
      )
        throw new AppError("TIEBA_REPOST_OPEN", "当前没有等待处理的官网转帖。");
      const browser = this.browser();
      if (!browser.openRepost)
        throw new AppError(
          "TIEBA_REPOST_BROWSER",
          "当前后台尚未加载有头转帖。",
        );
      const account = this.account(draft.accountId, draft.uid);
      const commentThread =
        draft.linkPlacement === "comment" ? this.verifiedTopic(draft) : null;
      const stamp = this.d.environments.stamp(ref(account.id));
      await this.queued(
        account.id,
        `打开转帖现场 · ${draft.title}`,
        async () => {
          this.d.environments.assertStamp(ref(account.id), stamp);
          if (draft.automaticRepost) {
            await browser.openRepost!(account, draft.uid, this.payload(draft), commentThread ?? undefined, true);
            return;
          }
          if (commentThread && draft.commentBody) {
            if (!browser.prepareRepostComment)
              throw new AppError(
                "TIEBA_REPOST_COMMENT",
                "当前后台尚未加载评论挂载。",
              );
            await browser.prepareRepostComment(account, draft.uid, this.comment(draft, commentThread));
            return;
          }
          await browser.openRepost!(account, draft.uid, this.payload(draft));
        },
      );
      return this.snapshot();
    });
  }
  async reconcile(input: { id: string; threadUrl?: string }) {
    return this.operation(async () => {
      const draft = this.draft(input.id);
      const sourceKey = tiebaPublishingSourceKey(draft);
      const threadId =
        input.threadUrl && sourceKey
          ? tiebaThreadIdFromUrl(input.threadUrl)
          : undefined;
      if (input.threadUrl && (!threadId || threadId === draft.sourceThreadId))
        throw new AppError(
          "TIEBA_REPOST_RECEIPT_URL",
          "请填写本次发布后的贴吧主题帖链接。",
        );
      if (
        !draft.submittedAt ||
        !["uncertain", "pending_review"].includes(draft.status)
      )
        throw new AppError(
          "TIEBA_PUBLISHING_RECONCILE",
          "仅可核对已提交未知或审核中的原记录。",
        );
      this.account(draft.accountId, draft.uid);
      const stamp = this.d.environments.stamp(ref(draft.accountId));
      await this.queued(
        draft.accountId,
        `核对资源帖 · ${draft.title}`,
        async () => {
          this.d.environments.assertStamp(ref(draft.accountId), stamp);
          const browser = this.browser();
          const payload = this.payload(draft);
          const commentThread =
            draft.linkPlacement === "comment"
              ? this.verifiedTopic(draft)
              : null;
          // The repost adapter verifies the active session against the actual
          // destination. A generic account probe cannot see that forum's viewer.
          const account = sourceKey && (browser.reconcileRepost || commentThread)
            ? this.account(draft.accountId, draft.uid)
            : await this.verify(draft.accountId, draft.uid);
          this.d.environments.assertStamp(ref(draft.accountId), stamp);
          if (commentThread && draft.commentBody) {
            await this.checkRepostComment(draft, commentThread, stamp);
            draft.version++;
            draft.updatedAt = this.now();
            this.store.save(draft);
            this.event("resource-post.reconciled", draft);
            return;
          }
          const receipt =
            sourceKey && browser.reconcileRepost
              ? await browser.reconcileRepost(
                  account,
                  draft.uid,
                  this.repostEvidence(draft),
                  draft.submittedAt!,
                  draft.receipt,
                  threadId ?? undefined,
                )
              : await browser.reconcile(
                  account,
                  draft.uid,
                  payload,
                  draft.submittedAt!,
                  draft.receipt,
                );
          this.alive();
          this.d.environments.assertStamp(ref(draft.accountId), stamp);
          this.receipt(draft, receipt);
          if (
            draft.linkPlacement === "comment" &&
            draft.status === "verified"
          ) {
            draft.status = "uncertain";
            draft.message = draft.automaticRepost
              ? "主题帖已核实，可以继续发布链接评论。"
              : "主题帖已核实。请打开官网评论框，确认并提交链接评论。";
          }
          draft.version++;
          draft.updatedAt = this.now();
          this.store.save(draft);
          this.event("resource-post.reconciled", draft);
        },
      );
      return this.snapshot();
    });
  }
  publications(): TiebaPublicationRef[] {
    return this.store.drafts().flatMap((draft) => {
      if (!draft.submittedAt) return [];
      const topicVerified = draft.status === "verified" ||
        (draft.linkPlacement === "comment" && !!this.verifiedTopic(draft));
      if (!topicVerified && !["uncertain", "pending_review"].includes(draft.status))
        return [];
      return [{
        id: draft.id,
        kind: "topic",
        accountId: draft.accountId,
        uid: draft.uid,
        forumId: draft.forumId,
        forumName: draft.forumName,
        threadId: draft.receipt?.threadId ?? null,
        postId: draft.receipt?.postId ?? null,
        title: draft.title,
        url: draft.receipt?.url ?? null,
        body: draft.body,
        submittedAt: draft.submittedAt,
        submissionStatus: draft.status === "verified" || draft.status === "pending_review"
          ? draft.status : "uncertain",
        topicVerified,
        driveProviders: draft.resources.map(({ provider }) => provider),
      }];
    });
  }
  dispose() {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
  }
}
