import { AiIcon } from "../ui/AiIcon";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  ExternalLink,
  Eye,
  ListPlus,
  LoaderCircle,
  Maximize2,
  Save,
  Send,
  Tags,
} from "lucide-react";
import type { WechatDetail, WechatText } from "../../shared/wechat";
import {
  defaultWechatLinkQr,
  wechatLinkQrSchema,
  wechatTargetReceipt,
} from "../../shared/wechat";
import { wechatPreviewHtml } from "./image-preview";
import {
  defaultWechatRewriteStyle,
  legacyWechatRewriteStyleIds,
  wechatRewriteStyleSchema,
  type WechatRewriteStyleId,
} from "../../shared/wechat-rewrite";
import {
  planWechatTrafficWords,
  wechatTrafficWordUsage,
  type WechatTrafficWords,
} from "../../shared/wechat-traffic-words";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { useAppActions, useAppData, useAppNavigation } from "../state";
import {
  Button,
  Field,
  LoadingState,
  Notice,
  Panel,
  Status,
} from "../ui/primitives";
import { Dialog } from "../ui/Dialog";
import { CheckboxField } from "../ui/CheckboxField";
import { QueryError } from "../ui/QueryError";
import { Select } from "../ui/Select";
import { Tabs, TabList, TabPanel } from "../ui/Tabs";
import {
  ArticleResources,
  type ArticleResourceActions,
} from "../articles/ArticleResources";
import { ArticleImages } from "./ArticleImages";
import { ArticleComparison } from "./ArticleComparison";
import { ArticleSourcePreview } from "./ArticleSourcePreview";
import { ArticleRewriteDialog } from "./ArticleRewriteDialog";
import { TrafficWordsDialog } from "./TrafficWordsDialog";
import { stageLabel } from "./labels";
import {
  linkifyWechatMarkdown,
  wechatArticleShareUrl,
} from "../../shared/wechat-markup";
import { wechatUnifiedCover } from "../../shared/wechat-image-styles";
import { ArticleEditionsDialog } from "./ArticleEditionsDialog";
import { ArticleEditionSwitcher } from "./ArticleEditionSwitcher";
import { ArticleTitlesDialog } from "./ArticleTitlesDialog";
import { ArticleReadMore } from "./ArticleReadMore";
import { ArticleTemplateSelect } from "./ArticleTemplateSelect";
import { InsertArticleModule } from "./ArticleModules";
import {
  currentWechatTemplateId,
  defaultWechatTemplate,
  wechatTemplateSchema,
} from "../../shared/wechat-templates";
import {
  resolveWechatReadMore,
  wechatReadMoreSchema,
} from "../../shared/wechat-read-more";
const actions: ArticleResourceActions<WechatDetail> = {
  sync: (id) => ipc("wechat.syncLinks", { id }),
  replace: (id, revision, linkId, shareText, code) =>
    ipc("wechat.replaceLink", { id, revision, linkId, shareText, code }),
  bind: (id, linkId, copyId) =>
    ipc("wechat.bindResource", { id, linkId, copyId }),
  transfer: (id, revision, targets) =>
    ipc("wechat.transferResources", { id, revision, targets }),
  create: (id, linkId, accountId) =>
    ipc("wechat.resource", { id, linkId, accountId }),
};
const text = (article: WechatText) => ({
  title: article.title,
  body: article.body,
  author: article.author,
  digest: article.digest,
  coverUrl: article.coverUrl,
  readMore: article.readMore,
  linkQr: article.linkQr,
  templateId: currentWechatTemplateId(article.templateId),
});
const bodyLimit = 200_000;
const editorSchema = z.object({
  title: z.string().max(200),
  body: z.string().max(bodyLimit),
  author: z.string().max(200),
  digest: z.string().max(500),
  coverUrl: z.string().max(4000),
  readMore: wechatReadMoreSchema.optional(),
  linkQr: wechatLinkQrSchema.optional(),
  templateId: wechatTemplateSchema
    .default(defaultWechatTemplate)
    .transform((id): WechatText["templateId"] => currentWechatTemplateId(id)),
  coverAddress: z.string().max(4000).nullable().default(null),
  imageAddress: z.string().max(4000).nullable().default(null),
  revision: z.number().int().positive(),
  textEdited: z.boolean().optional(),
  tab: z.enum(["body", "resources", "images", "source"]),
  instruction: z.string().max(1000),
  styleId: wechatRewriteStyleSchema.default(defaultWechatRewriteStyle),
  accountId: z.string().max(100),
});
type EditorTab = z.infer<typeof editorSchema>["tab"];
type ActionError = {
  target: "editor" | "delivery" | "rewrite" | "title";
  message: string;
};
const emptyTrafficWords: WechatTrafficWords = { words: [], revision: 0 };

export function ArticleEditor({
  initial,
  onChanged,
  onBusy,
  onSelect,
  focusEdition,
}: {
  initial: WechatDetail;
  onChanged(): void;
  onBusy(value: boolean): void;
  onSelect(id: string): void;
  focusEdition?: boolean;
}) {
  const { data } = useAppData(),
    { notify } = useAppActions(),
    { navigate } = useAppNavigation();
  const [detail, setDetail] = useState(initial),
    [pending, setPending] = useState(""),
    [error, setError] = useState<ActionError | null>(null),
    [resourceBusy, setResourceBusy] = useState(false),
    [preview, setPreview] = useState(false),
    [moduleOpen, setModuleOpen] = useState(false),
    [comparisonOpen, setComparisonOpen] = useState(false),
    [rewriteOpen, setRewriteOpen] = useState(false),
    [trafficWordsOpen, setTrafficWordsOpen] = useState(false),
    [historyOpen, setHistoryOpen] = useState(false),
    [deliveryOpen, setDeliveryOpen] = useState(false);
  const [titleCandidates, setTitleCandidates] = useState<string[] | null>(null);
  const article = detail.article;
  const supportedRewriteStyles: readonly WechatRewriteStyleId[] =
    detail.supportedRewriteStyles ?? legacyWechatRewriteStyleIds;
  const editions = detail.editions ?? [
    {
      id: article.id,
      number: article.edition?.number ?? 1,
      title: article.title,
      stage: article.stage,
      rewriteStyleId: article.rewriteStyleId,
      deliveries: [],
    },
  ];
  const trafficWords = article.trafficWords ?? emptyTrafficWords;
  const trafficWordPlan =
    detail.trafficWordPlan ?? planWechatTrafficWords(trafficWords.words);
  const draft = useLocalDraft(
    `panxu:wechat:${data!.dataPath}:${article.id}:editor`,
    {
      ...text(article),
      coverAddress: null as string | null,
      imageAddress: null as string | null,
      revision: article.revision,
      textEdited: false as boolean | undefined,
      tab: "body" as EditorTab,
      instruction: "",
      styleId: article.rewriteStyleId ?? defaultWechatRewriteStyle,
      accountId: article.remote?.accountId || "",
    },
    (v) => editorSchema.parse(v),
  );
  const accounts = useIpcQuery("websiteAccounts.list", undefined, {
    keepPrevious: true,
  });
  const available = accounts.data?.filter((a) => a.provider === "wechat") ?? [];
  const accountId =
    article.pendingAccount?.id ||
    article.remote?.accountId ||
    available.find((a) => a.id === draft.value.accountId)?.id ||
    available.find((a) => a.status === "connected")?.id ||
    available[0]?.id ||
    "";
  const account = available.find((a) => a.id === accountId);
  const readMoreSelection =
    draft.value.readMore ??
    (detail.catalogReadMore ? { kind: "catalog" as const } : undefined);
  const readMore = resolveWechatReadMore(
    draft.value.body,
    detail.readMoreEntries ?? [],
    readMoreSelection,
    detail.catalogReadMore,
  );
  const linkQr = draft.value.linkQr ?? defaultWechatLinkQr;
  const target = wechatTargetReceipt(article, accountId);
  const dirty =
    draft.value.textEdited !== false &&
    JSON.stringify(text(draft.value)) !== JSON.stringify(text(article));
  const wordUsage = useMemo(
    () =>
      wechatTrafficWordUsage(
        trafficWords.words,
        draft.value.title,
        draft.value.body,
      ),
    [trafficWords.words, draft.value.title, draft.value.body],
  );
  const busy = !!pending || resourceBusy,
    editable = !["sending", "uncertain"].includes(article.stage);
  const conflict = draft.value.revision !== article.revision && dirty;
  const synced = !dirty && target?.revision === article.revision;
  const targetStage = ["sending", "uncertain"].includes(article.stage)
    ? article.stage
    : synced
      ? "synced"
      : "editing";
  const uncertain = article.stage === "uncertain";
  const missingCover = !draft.value.coverUrl.trim();
  const missingLinks =
    draft.value.body === article.body &&
    article.links.some(
      (link) => !link.manual && (!link.copyId || !link.ownUrl),
    );
  const sendBlocked =
    missingCover ||
    missingLinks ||
    (!dirty && detail.issues.some((issue) => issue.severity === "error"));
  const lock = useRef(false),
    editionRequest = useRef<string | null>(null),
    alive = useRef(true),
    received = useRef(initial),
    rewriteButton = useRef<HTMLButtonElement>(null),
    titleButton = useRef<HTMLButtonElement>(null),
    editorTabs = useRef<HTMLDivElement>(null);
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  const bodyCursor = useRef<number | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);
  useEffect(() => {
    if (
      busy ||
      !editable ||
      draft.value.textEdited !== false ||
      draft.value.revision !== article.revision
    )
      return;
    const body = linkifyWechatMarkdown(draft.value.body);
    if (body !== draft.value.body) draft.update({ body, textEdited: true });
  }, [
    busy,
    editable,
    article.revision,
    draft.value.body,
    draft.value.textEdited,
    draft.value.revision,
    draft.update,
  ]);
  useEffect(() => {
    let latest = article;
    if (!busy && received.current !== initial) {
      received.current = initial;
      const next = initial.article;
      if (
        next.revision >= article.revision &&
        (next.trafficWords?.revision ?? 0) >=
          (article.trafficWords?.revision ?? 0) &&
        next.updatedAt >= article.updatedAt
      ) {
        latest = next;
        setDetail(initial);
        if (next.stage === "synced" && article.stage === "uncertain") {
          setError(null);
          setDeliveryOpen(false);
        }
      }
    }
    if (
      !dirty &&
      (draft.value.revision !== latest.revision ||
        draft.value.textEdited === true)
    )
      draft.update({
        ...text(latest),
        revision: latest.revision,
        textEdited: false,
      });
  }, [
    initial,
    busy,
    article,
    dirty,
    draft.value.revision,
    draft.value.textEdited,
    draft.update,
  ]);
  const update = (patch: Partial<WechatText>) => {
    draft.update({ ...patch, textEdited: true });
  };
  const insertModule = (content: string) => {
    if (busy || !editable || conflict)
      return "当前稿件暂不能编辑，请返回正文查看状态。";
    const body = draft.value.body;
    const offset = Math.min(bodyCursor.current ?? body.length, body.length);
    const before = body.slice(0, offset);
    const after = body.slice(offset);
    const lineBreak = (text: string, pattern: RegExp) =>
      text.trim()
        ? "\n".repeat(Math.max(0, 2 - (text.match(pattern)?.[0].length ?? 0)))
        : "";
    const block = content.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
    const addition = lineBreak(before, /\n*$/) + block;
    const combined = before + addition + lineBreak(after, /^\n*/) + after;
    if (combined.length > bodyLimit) return "添加后正文将超过 200,000 字。";
    const cursor = before.length + addition.length;
    bodyCursor.current = cursor;
    update({ body: combined });
    setPreview(false);
    requestAnimationFrame(() => {
      bodyInput.current?.focus({ preventScroll: true });
      bodyInput.current?.setSelectionRange(cursor, cursor);
    });
  };
  const apply = (next: WechatDetail) => {
    if (!alive.current) return;
    setDetail(next);
    draft.update({
      ...text(next.article),
      revision: next.article.revision,
      textEdited: false,
    });
    onChanged();
  };
  const requireTemplateSupport = () => {
    const supported = detail.supportedTemplates ?? [defaultWechatTemplate];
    if (!supported.includes(draft.value.templateId ?? defaultWechatTemplate))
      throw new Error(
        "排版模板更新尚未加载，请点击顶部“应用更新并重启”后保存。模板选择已保留在本窗口。",
      );
  };
  const saved = async () => {
    requireTemplateSupport();
    if (!dirty) return detail;
    const next = await ipc("wechat.save", {
      id: article.id,
      revision: draft.value.revision,
      ...text(draft.value),
      body: linkifyWechatMarkdown(draft.value.body),
    });
    apply(next);
    return next;
  };
  const run = async (
    label: string,
    action: () => Promise<WechatDetail>,
    success?: string,
    target: ActionError["target"] = "editor",
  ) => {
    if (lock.current || resourceBusy) return;
    lock.current = true;
    setPending(label);
    setError(null);
    try {
      const next = await action();
      apply(next);
      if (alive.current && next.article.stage === "uncertain")
        setDeliveryOpen(false);
      else if (success && alive.current) notify(success, "success");
    } catch (cause) {
      if (alive.current)
        setError({
          target,
          message:
            cause instanceof Error ? cause.message : "操作未完成，请重试。",
        });
    } finally {
      lock.current = false;
      if (alive.current) setPending("");
    }
  };
  const send = () =>
    void run(
      "发送到微信草稿箱",
      async () => {
        const current = await saved();
        const next = await ipc("wechat.send", {
          id: article.id,
          revision: current.article.revision,
          accountId,
          confirmed: true,
        });
        if (alive.current && next.article.stage === "synced") {
          setDeliveryOpen(false);
          if (next.draftEditorOpened === false)
            notify(
              "微信草稿已保存，编辑页暂未打开。请点击「查看微信草稿」。",
              "warning",
            );
          else
            notify(
              next.draftEditorOpened
                ? "已保存并打开微信草稿。"
                : "已保存到微信草稿箱。",
              "success",
            );
        }
        return next;
      },
      undefined,
      deliveryOpen ? "delivery" : "editor",
    );
  const generateTitles = async () => {
    if (lock.current || resourceBusy) return;
    lock.current = true;
    setPending("生成标题");
    setError(null);
    try {
      const titles = await ipc("wechat.generateTitles", {
        id: article.id,
        revision: draft.value.revision,
        text: text(draft.value),
      });
      if (alive.current) setTitleCandidates(titles);
    } catch (cause) {
      if (alive.current)
        setError({
          target: "title",
          message:
            cause instanceof Error ? cause.message : "标题未生成，请重试。",
        });
    } finally {
      lock.current = false;
      if (alive.current) setPending("");
    }
  };
  const openDraft = async (errorTarget: ActionError["target"] = "editor") => {
    if (lock.current || resourceBusy) return;
    lock.current = true;
    setPending("打开微信草稿");
    setError(null);
    try {
      await ipc("wechat.open", { accountId, id: article.id });
    } catch (cause) {
      if (alive.current)
        setError({
          target: errorTarget,
          message:
            cause instanceof Error
              ? cause.message
              : "微信草稿打开失败，请重试。",
        });
    } finally {
      lock.current = false;
      if (alive.current) setPending("");
    }
  };
  const createEdition = async () => {
    if (lock.current || resourceBusy) return;
    lock.current = true;
    setPending("创建新稿");
    setError(null);
    try {
      requireTemplateSupport();
      editionRequest.current ??= crypto.randomUUID();
      const next = await ipc("wechat.newEdition", {
        id: article.id,
        revision: draft.value.revision,
        requestId: editionRequest.current,
        text: {
          ...text(draft.value),
          body: linkifyWechatMarkdown(draft.value.body),
        },
      });
      if (alive.current) {
        editionRequest.current = null;
        onChanged();
        onSelect(next.article.id);
        notify(
          `已创建第 ${next.article.edition?.number ?? 2} 稿，可继续改写、换图或保存到微信并查看。`,
          "success",
        );
      }
    } catch (cause) {
      if (alive.current)
        setError({
          target: "editor",
          message:
            cause instanceof Error ? cause.message : "新稿创建失败，请重试。",
        });
    } finally {
      lock.current = false;
      if (alive.current) setPending("");
    }
  };
  const openTab = (tab: EditorTab) => {
    setDeliveryOpen(false);
    draft.update({ tab });
    requestAnimationFrame(() => {
      const selectedTab = editorTabs.current?.querySelector<HTMLButtonElement>(
        '[role="tab"][aria-selected="true"]',
      );
      selectedTab?.scrollIntoView({ block: "nearest" });
      selectedTab?.focus({ preventScroll: true });
    });
  };
  const pendingDraftId =
    article.pendingDraft?.draftId ??
    article.message.match(/微信已返回草稿编号\s+(\d{1,30})(?!\d)/)?.[1] ??
    "unknown";
  return (
    <div className="wechat-editor">
      <ArticleEditionSwitcher
        currentId={article.id}
        editions={editions}
        busy={busy}
        canCreate={editable && !conflict}
        creating={pending === "创建新稿"}
        focusOnMount={focusEdition}
        onSelect={onSelect}
        onCreate={() => void createEdition()}
        onHistory={() => setHistoryOpen(true)}
      />
      <div className="wechat-editor-bar">
        <div className="wechat-editor-status" role="status">
          <Status
            kind={
              targetStage === "uncertain"
                ? "warning"
                : targetStage === "synced"
                  ? "good"
                  : "normal"
            }
          >
            {stageLabel[targetStage]}
          </Status>
          <span>
            {pending
              ? `正在${pending}…`
              : dirty
                ? draft.error
                  ? "编辑尚未保存"
                  : "编辑已在本窗口暂存"
                : "本地已保存"}
          </span>
          {trafficWords.words.length ? (
            <span>
              本稿已用 {wordUsage.used.length}/{trafficWords.words.length}{" "}
              个流量词
            </span>
          ) : null}
          {account && article.remote ? (
            <span>目标公众号：{account.nickname || account.alias}</span>
          ) : null}
        </div>
        <div className="wechat-editor-actions">
          <Button
            quiet
            disabled={busy || !editable}
            aria-haspopup="dialog"
            onClick={() => setTrafficWordsOpen(true)}
          >
            <Tags size={14} /> 流量词
            {trafficWords.words.length
              ? `（${trafficWords.words.length}）`
              : ""}
          </Button>
          <Button
            ref={rewriteButton}
            disabled={busy || !editable || conflict}
            aria-haspopup="dialog"
            onClick={() => {
              setError(null);
              setRewriteOpen(true);
            }}
          >
            <AiIcon size={14} /> AI 改写
          </Button>
          <Button
            disabled={busy || !editable || !dirty || conflict}
            onClick={() => void run("保存本地草稿", saved, "本地草稿已保存。")}
          >
            <Save size={14} />
            保存本地草稿
          </Button>
          {synced && (detail.linkQrSupport || detail.catalogReadMore) ? (
            <Button
              disabled={busy}
              aria-haspopup="dialog"
              onClick={() => {
                setError(null);
                setDeliveryOpen(true);
              }}
            >
              {detail.linkQrSupport ? "送稿设置" : "资源清单"}
            </Button>
          ) : null}
          <Button
            primary
            disabled={busy}
            aria-haspopup={editable && !synced ? "dialog" : undefined}
            aria-busy={pending === "打开微信草稿" || undefined}
            onClick={() => {
              if (synced || uncertain) void openDraft();
              else {
                setError(null);
                setDeliveryOpen(true);
              }
            }}
          >
            {pending === "打开微信草稿" ? (
              <LoaderCircle size={14} className="spin" aria-hidden="true" />
            ) : synced || uncertain ? (
              <ExternalLink size={14} />
            ) : (
              <Send size={14} />
            )}
            {pending === "打开微信草稿"
              ? "正在打开微信…"
              : pending === "发送到微信草稿箱"
                ? "正在保存到微信…"
                : uncertain
                  ? pendingDraftId === "unknown"
                    ? "打开微信草稿箱"
                    : "查看微信草稿"
                  : synced
                    ? "查看微信草稿"
                    : target
                      ? "更新并查看草稿"
                      : "保存并查看草稿"}
          </Button>
        </div>
      </div>
      {uncertain ? (
        <Notice warning>
          <span role="status">
            未收到有效的微信保存成功回执，本地稿件已保留。请打开微信草稿箱查看，避免重复发送。
          </span>
          {article.message ? (
            <details className="wechat-verification-reason">
              <summary>查看原因</summary>
              <p>{article.message}</p>
            </details>
          ) : null}
        </Notice>
      ) : null}
      {error?.target === "editor" ? (
        <Notice danger>
          <span role="alert">{error.message}</span>
        </Notice>
      ) : null}
      {draft.error ? <Notice warning>{draft.error}</Notice> : null}
      {conflict ? (
        <Notice warning>
          此草稿已有更新，本机未保存文字已保留。请先复制需要保留的文字，再载入最新版本。
          <Button
            quiet
            disabled={busy}
            onClick={() => {
              draft.update({
                ...text(article),
                revision: article.revision,
                textEdited: false,
              });
            }}
          >
            载入最新版本
          </Button>
        </Notice>
      ) : null}
      <Panel className="wechat-content-panel">
        <div className="wechat-title-row">
          <Field label="文章标题" hint={`${draft.value.title.length}/64`}>
            <input
              value={draft.value.title}
              maxLength={64}
              disabled={busy || !editable}
              onChange={(e) => update({ title: e.target.value })}
            />
          </Field>
          <Button
            ref={titleButton}
            disabled={busy || !editable || conflict}
            aria-label="AI 生成标题"
            aria-busy={pending === "生成标题" || undefined}
            onClick={() => void generateTitles()}
          >
            {pending === "生成标题" ? (
              <LoaderCircle size={14} className="spin" aria-hidden="true" />
            ) : (
              <AiIcon size={14} />
            )}
            {pending === "生成标题" ? "正在生成…" : "生成标题"}
          </Button>
        </div>
        {error?.target === "title" ? (
          <Notice danger>
            <span role="alert">{error.message}</span>
          </Notice>
        ) : null}
        <Tabs
          className="wechat-editor-tabs"
          value={draft.value.tab}
          onChange={(tab) => draft.update({ tab })}
        >
          <div className="wechat-tab-heading" ref={editorTabs}>
            <TabList
              label="草稿编辑区"
              items={[
                ["body", "正文"],
                ["resources", `网盘链接 · ${article.links.length}`],
                ["images", "插图与封面"],
                ["source", "原文"],
              ]}
            />
            <Button
              quiet
              size="compact"
              aria-haspopup="dialog"
              onClick={() => setComparisonOpen(true)}
            >
              <Maximize2 size={14} /> 全屏预览
            </Button>
          </div>
          <TabPanel value="body">
            <div className="wechat-body-toolbar">
              <div className="wechat-body-heading">
                <strong id="wechat-body-label">
                  {preview ? "正文预览" : "文章正文"}
                </strong>
                {!preview ? <small>支持 Markdown</small> : null}
              </div>
              <div className="wechat-editor-actions">
                <Button
                  size="compact"
                  aria-haspopup="dialog"
                  disabled={busy || !editable || conflict}
                  onClick={() => setModuleOpen(true)}
                >
                  <ListPlus size={14} aria-hidden="true" />
                  添加模块
                </Button>
                <ArticleTemplateSelect
                  value={draft.value.templateId}
                  disabled={busy || !editable || conflict}
                  onChange={(templateId) => {
                    update({ templateId });
                    setPreview(true);
                  }}
                />
                <Button
                  quiet
                  size="compact"
                  onClick={() => setPreview(!preview)}
                >
                  <Eye size={14} />
                  {preview ? "继续编辑" : "排版预览"}
                </Button>
              </div>
            </div>
            {preview ? (
              <article
                className="wechat-preview"
                dangerouslySetInnerHTML={{
                  __html: wechatPreviewHtml(
                    draft.value.body,
                    readMore.driveUrl,
                    draft.value.templateId,
                  ),
                }}
              />
            ) : (
              <textarea
                ref={bodyInput}
                className="wechat-body"
                aria-labelledby="wechat-body-label"
                value={draft.value.body}
                maxLength={bodyLimit}
                disabled={busy || !editable}
                onChange={(e) => update({ body: e.target.value })}
                onBlur={(event) => {
                  bodyCursor.current = event.currentTarget.selectionEnd;
                }}
              />
            )}
            <div className="wechat-body-options">
              <details className="wechat-options">
                <summary>作者与摘要（可选）</summary>
                <div className="wechat-metadata">
                  <Field label="作者" hint="留空使用公众号默认署名">
                    <input
                      disabled={busy || !editable}
                      value={draft.value.author}
                      maxLength={16}
                      onChange={(e) => update({ author: e.target.value })}
                    />
                  </Field>
                  <Field label="摘要" hint="留空由微信截取正文">
                    <textarea
                      disabled={busy || !editable}
                      value={draft.value.digest}
                      maxLength={120}
                      rows={2}
                      onChange={(e) => update({ digest: e.target.value })}
                    />
                  </Field>
                </div>
              </details>
            </div>
          </TabPanel>
          <TabPanel value="resources" keepMounted>
            <ArticleResources
              detail={detail}
              actions={actions}
              allowTransfer={!!detail.resourceTransferSupport}
              partialSync
              busy={busy || conflict || !editable}
              onBusy={setResourceBusy}
              beforeAction={saved}
              onChanged={apply}
              onOpenLink={(link) =>
                ipc("system.external", {
                  url: wechatArticleShareUrl(article.body, link),
                })
              }
            />
          </TabPanel>
          <TabPanel value="images" keepMounted>
            <ArticleImages
              id={article.id}
              body={draft.value.body}
              coverUrl={draft.value.coverUrl}
              coverAddress={draft.value.coverAddress}
              imageAddress={draft.value.imageAddress}
              disabled={busy || !editable || conflict}
              coverModelSelection={!!detail.coverModelSelection}
              coverStyleReferences={!!detail.coverStyleReferences}
              onRegenerate={async ({
                targets,
                mode,
                style,
                coverVariant,
                description,
                model,
              }) => {
                if (
                  mode === wechatUnifiedCover.id &&
                  !detail.coverStyleReferences
                )
                  throw new Error(
                    "请先点击顶部「应用更新并重启」，再使用新封面风格。",
                  );
                if (
                  mode === wechatUnifiedCover.id &&
                  model &&
                  !detail.coverModelSelection
                )
                  throw new Error(
                    "请先点击顶部「应用更新并重启」，再换模型生成封面。",
                  );
                const current = await saved();
                const input = {
                  id: article.id,
                  revision: current.article.revision,
                  targets,
                  confirmed: true as const,
                };
                const result =
                  mode === "reference"
                    ? await ipc("wechat.regenerateImages", { ...input, style })
                    : await ipc("wechat.generateThemeImages", {
                        ...input,
                        description,
                        style: mode === "theme" ? undefined : mode,
                        ...(mode === wechatUnifiedCover.id
                          ? { coverVariant, model }
                          : {}),
                      });
                apply(result.detail);
                if (alive.current && result.replaced && !result.failed.length) {
                  const coverOnly =
                    targets.length === 1 && targets[0].position === "cover";
                  notify(
                    coverOnly
                      ? targets[0].url
                        ? "已更换封面。"
                        : "已生成封面。"
                      : `已替换 ${result.replaced} 处配图。`,
                    "success",
                  );
                }
                return result;
              }}
              onBody={(body) => update({ body })}
              onCover={(coverUrl) => update({ coverUrl })}
              onCoverAddress={(coverAddress) => draft.update({ coverAddress })}
              onImageAddress={(imageAddress) => draft.update({ imageAddress })}
              onBusy={setResourceBusy}
            />
          </TabPanel>
          <TabPanel value="source">
            <ArticleSourcePreview key={article.id} source={article.source} />
          </TabPanel>
        </Tabs>
      </Panel>
      {moduleOpen ? (
        <InsertArticleModule
          templateId={draft.value.templateId}
          onInsert={insertModule}
          onClose={() => setModuleOpen(false)}
        />
      ) : null}
      {trafficWordsOpen ? (
        <TrafficWordsDialog
          storageKey={`panxu:wechat:${data!.dataPath}:${article.id}:traffic-words`}
          saved={trafficWords}
          plan={trafficWordPlan}
          title={draft.value.title}
          body={draft.value.body}
          onClose={() => setTrafficWordsOpen(false)}
          onSave={async (words, wordsRevision) => {
            if (lock.current || resourceBusy)
              throw new Error("草稿正在处理，请稍后保存流量词。");
            lock.current = true;
            setPending("保存流量词");
            try {
              const next = await ipc("wechat.saveTrafficWords", {
                id: article.id,
                wordsRevision,
                words,
              });
              if (alive.current) {
                setDetail(next);
                onChanged();
              }
            } finally {
              lock.current = false;
              if (alive.current) setPending("");
            }
          }}
        />
      ) : null}
      {rewriteOpen ? (
        <ArticleRewriteDialog
          styleId={draft.value.styleId}
          supportedStyles={supportedRewriteStyles}
          instruction={draft.value.instruction}
          wordCount={trafficWords.words.length}
          wordPlan={trafficWordPlan}
          busy={pending === "AI 改写"}
          disabled={busy || !editable || conflict}
          error={
            error?.target === "rewrite"
              ? error.message
              : conflict
                ? "草稿已在其他窗口更新，请关闭弹窗并载入最新版本后再改写。"
                : undefined
          }
          onStyle={(styleId) => draft.update({ styleId })}
          onInstruction={(instruction) => draft.update({ instruction })}
          onClose={() => {
            setRewriteOpen(false);
            setError(null);
          }}
          onRewrite={() => {
            const { styleId, instruction } = draft.value;
            if (!supportedRewriteStyles.includes(styleId)) return;
            void run(
              "AI 改写",
              async () => {
                await saved();
                const result = await ipc("wechat.rewrite", {
                  id: article.id,
                  styleId,
                  instruction: instruction || undefined,
                });
                if (alive.current) {
                  setRewriteOpen(false);
                  setPreview(true);
                  draft.update({ tab: "body" });
                  requestAnimationFrame(() =>
                    rewriteButton.current?.focus({ preventScroll: true }),
                  );
                }
                return result;
              },
              "标题、正文和摘要已改写，请对照原文审阅。",
              "rewrite",
            );
          }}
        />
      ) : null}
      {comparisonOpen ? (
        <ArticleComparison
          source={article.source}
          current={draft.value}
          readMoreResourceUrl={readMore.driveUrl}
          templateDisabled={busy || !editable || conflict}
          onTemplateChange={(templateId) => update({ templateId })}
          onClose={() => setComparisonOpen(false)}
        />
      ) : null}
      {titleCandidates ? (
        <ArticleTitlesDialog
          titles={titleCandidates}
          disabled={busy || !editable || conflict}
          onSelect={(title) => {
            update({ title });
            setTitleCandidates(null);
            requestAnimationFrame(() =>
              titleButton.current?.focus({ preventScroll: true }),
            );
          }}
          onClose={() => {
            setTitleCandidates(null);
            requestAnimationFrame(() =>
              titleButton.current?.focus({ preventScroll: true }),
            );
          }}
        />
      ) : null}
      {historyOpen ? (
        <ArticleEditionsDialog
          currentId={article.id}
          editions={editions}
          onSelect={(id) => {
            setHistoryOpen(false);
            onSelect(id);
          }}
          onClose={() => setHistoryOpen(false)}
          onRecorded={(next) => {
            setDetail((current) => ({
              ...current,
              editions: next.editions,
              article:
                current.article.id === next.article.id
                  ? next.article
                  : current.article,
            }));
            onChanged();
          }}
        />
      ) : null}
      {deliveryOpen && !uncertain ? (
        <Dialog
          className="wechat-delivery"
          focus="first-control"
          busy={!!pending}
          title={synced ? "微信草稿已保存" : "送到微信草稿箱"}
          onClose={() => {
            setDeliveryOpen(false);
          }}
          footer={
            <>
              <Button
                disabled={busy}
                onClick={() => {
                  setDeliveryOpen(false);
                }}
              >
                {synced ? "关闭" : "继续编辑"}
              </Button>
              {editable && !synced ? (
                <Button
                  primary
                  disabled={
                    busy ||
                    conflict ||
                    !accountId ||
                    sendBlocked ||
                    !!readMore.issue ||
                    accounts.loading ||
                    !!accounts.error
                  }
                  aria-busy={pending === "发送到微信草稿箱" || undefined}
                  onClick={send}
                >
                  {pending === "发送到微信草稿箱" ? (
                    <LoaderCircle
                      size={14}
                      className="spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Send size={14} />
                  )}
                  {pending === "发送到微信草稿箱"
                    ? "正在保存到微信…"
                    : target
                      ? "更新并查看草稿"
                      : "保存并查看草稿"}
                </Button>
              ) : null}
              {accountId && target ? (
                <Button
                  primary={synced}
                  disabled={busy}
                  aria-busy={pending === "打开微信草稿" || undefined}
                  onClick={() => void openDraft("delivery")}
                >
                  {pending === "打开微信草稿" ? (
                    <LoaderCircle
                      size={14}
                      className="spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <ExternalLink size={14} />
                  )}
                  {pending === "打开微信草稿"
                    ? "正在打开微信…"
                    : "打开微信草稿箱"}
                </Button>
              ) : null}
            </>
          }
        >
          <p className="wechat-delivery-caption muted">
            保存后会打开微信草稿编辑页，可在微信后台预览和发文。
          </p>
          <QueryError
            error={accounts.error}
            loading={accounts.loading}
            onRetry={accounts.reload}
          />
          {!accounts.data && !accounts.error ? (
            <LoadingState label="正在读取公众号账号…" compact />
          ) : accounts.data ? (
            <div className="wechat-delivery-account">
              <Field label="目标公众号" as="div">
                <div className="wechat-delivery-account-control">
                  {available.length ? (
                    <Select
                      aria-label="目标公众号"
                      value={accountId}
                      disabled={busy || !!article.remote}
                      items={available.map((a) => ({
                        value: a.id,
                        label: a.nickname || a.alias,
                      }))}
                      onValueChange={(accountId) => draft.update({ accountId })}
                    />
                  ) : (
                    <strong>尚未连接账号</strong>
                  )}
                  {account ? (
                    <Status
                      kind={
                        account.unverified
                          ? "normal"
                          : account.status === "connected"
                            ? "good"
                            : "warning"
                      }
                    >
                      {account.unverified
                        ? "登录已缓存"
                        : account.status === "connected"
                          ? "已登录"
                          : "需登录"}
                    </Status>
                  ) : null}
                </div>
              </Field>
            </div>
          ) : null}
          {editable && (!synced || detail.catalogReadMore) ? (
            <ArticleReadMore
              body={draft.value.body}
              entries={detail.readMoreEntries ?? []}
              value={readMoreSelection}
              catalog={detail.catalogReadMore}
              publishing={pending === "发布资源清单"}
              onPublishCatalog={() =>
                void run(
                  "发布资源清单",
                  async () => {
                    const current = await saved();
                    return ipc("wechat.publishResourceCatalog", {
                      id: current.article.id,
                      revision: current.article.revision,
                    });
                  },
                  "资源清单已发布，文末阅读原文将打开清单。",
                  "delivery",
                )
              }
              disabled={busy || conflict}
              onChange={(readMore) => update({ readMore })}
            />
          ) : null}
          {editable && detail.linkQrSupport ? (
            <div className="wechat-delivery-qr">
              <CheckboxField
                label="为链接添加二维码"
                checked={linkQr.enabled}
                disabled={busy || conflict}
                onChange={(event) =>
                  update({ linkQr: { ...linkQr, enabled: event.target.checked } })
                }
              />
              {linkQr.enabled ? (
                <Field label="二维码大小" as="div">
                  <Select
                    aria-label="二维码大小"
                    value={linkQr.size}
                    disabled={busy || conflict}
                    items={[
                      { value: "small", label: "小" },
                      { value: "medium", label: "中" },
                      { value: "large", label: "大" },
                    ]}
                    onValueChange={(size) =>
                      update({
                        linkQr: {
                          ...linkQr,
                          size: wechatLinkQrSchema.shape.size.parse(size),
                        },
                      })
                    }
                  />
                </Field>
              ) : null}
            </div>
          ) : null}
          {accounts.data &&
          !account?.unverified &&
          account?.status !== "connected" ? (
            <div className="wechat-delivery-repair">
              <span>
                {account ? "请重新登录目标公众号。" : "请添加并登录公众号。"}
              </span>
              <Button
                size="compact"
                disabled={busy}
                onClick={() => navigate("wechat-accounts")}
              >
                管理账号
              </Button>
            </div>
          ) : null}
          {error?.target === "delivery" ? (
            <Notice danger>
              <span role="alert">{error.message}</span>
            </Notice>
          ) : null}
          {article.message && !synced && !uncertain && !error ? (
            <details className="wechat-options">
              <summary>上次操作记录</summary>
              <p className="wechat-delivery-caption muted">{article.message}</p>
            </details>
          ) : null}
          {target ? (
            <p className="wechat-delivery-caption muted">
              后续发送会更新同一篇微信草稿。
            </p>
          ) : null}
          {editable && dirty ? (
            <p className="wechat-delivery-caption muted">
              保存到微信前会先保存本地修改并检查文章。
            </p>
          ) : editable && !synced && detail.issues.length ? (
            <ul className="wechat-issues">
              {detail.issues.map((issue, i) => (
                <li key={i} data-severity={issue.severity}>
                  {issue.text}
                </li>
              ))}
            </ul>
          ) : null}
          {editable && !synced ? (
            <>
              {missingCover || missingLinks ? (
                <div className="wechat-delivery-repair">
                  {missingCover ? (
                    <Button
                      size="compact"
                      disabled={busy}
                      onClick={() => openTab("images")}
                    >
                      添加封面
                    </Button>
                  ) : null}
                  {missingLinks ? (
                    <Button
                      size="compact"
                      disabled={busy}
                      onClick={() => openTab("resources")}
                    >
                      处理网盘链接
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}
