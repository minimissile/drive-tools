import { isIndexedOwnSource } from "../../shared/owned-file-source";
import {
  IntakeKeywords,
  initialIntakeKeywords,
  intakeKeywordDraftSchema,
} from "../resources/IntakeKeywords";
import { IntakeHeader } from "../resources/IntakeHeader";
import { IntakeOptionField } from "../resources/IntakeOptionField";
import { useIntakeShare } from "../resources/useIntakeShare";
import { IntakeShareStatus } from "../resources/IntakeShareStatus";
import { chooseIntakeAccount } from "../resources/intake-share";
import {
  ResourceSimilarity,
  useResourceSimilarity,
} from "../resources/ResourceSimilarity";
import { useIpcQuery } from "../api/useIpcQuery";
import { QueryError } from "../ui/QueryError";
import {
  defaultIntakeCategory,
  normalizeResourceCategory,
  resourceCategoryOptions,
} from "../../shared/resource-categories";
import {
  parseResourceKeywordText,
  resourceKeywordLimit,
} from "../../shared/resource-keywords";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { Workspace } from "../ui/Workspace";
import { ActionBar } from "../ui/ActionBar";
import { useIntakeImages } from "../resources/useIntakeImages";
import { IntakeImages } from "../resources/IntakeImages";
import { z } from "zod";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { ipc } from "../api/client";
import {
  formatResourceTagInput,
  parseResourceTagInput,
} from "../lib/resource-tag-input";
import { providerIds, providerSpecs, providerDriveName } from "../../shared/providers";
import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  LogIn,
  RotateCcw,
} from "lucide-react";
import {
  useAppActions,
  useAppActivity,
  useAppData,
  useAppNavigation,
  useAppSelection,
} from "../state";
import { Button, Empty, Field, Notice, Panel } from "../ui/primitives";
import { accountLabel, providerName } from "../resources/labels";
import { SourceContents, type ShareParent } from "../resources/SourceContents";
import type { Provider, RemoteFile, ShareInspection } from "../../shared/types";
import { abandonedTransferCheckpoint } from "../../shared/transfer-recovery";
export default function Intake() {
  const { data } = useAppData(),
    { activeAccounts, select, resource } = useAppSelection(),
    { editResourceId, editCopyId, navigate } = useAppNavigation(),
    { command } = useAppActions(),
    { busy } = useAppActivity();
  const existing =
      data!.resources.find((r) => r.id === editResourceId) ??
      (resource?.id === editResourceId ? resource : undefined),
    priorCopy =
      editCopyId === "new"
        ? undefined
        : (existing?.copies.find((c) => c.id === editCopyId) ??
          existing?.copies[0]);
  const indexedOwned = !priorCopy?.source && !!existing && existing.sourceKind === "owned" && isIndexedOwnSource(existing.sourceUrl);
  const priorOwnResource =
    priorCopy?.status === "recorded" ||
    (!!priorCopy &&
      !priorCopy.source &&
      existing?.sourceKind === "owned" &&
      (priorCopy.shareUrl === existing.sourceUrl || indexedOwned));
  const chooseAccount = (p: Provider) =>
    chooseIntakeAccount(data!.accounts, activeAccounts, p);
  const draft = useLocalDraft(
    `panxu-intake-v1:${data!.dataPath}:${editResourceId ?? "new"}:${editCopyId ?? "new"}`,
    {
      provider: priorCopy?.source?.provider ?? existing?.provider ?? "quark",
      accountId:
        priorCopy?.accountId ?? chooseAccount(existing?.provider ?? "quark"),
      sourceText: priorCopy?.source?.url ?? existing?.sourceUrl ?? "",
      code: "",
      title: existing?.title ?? "",
      category: existing
        ? normalizeResourceCategory(existing.category, existing.title)
        : defaultIntakeCategory,
      tags: existing?.tags.join("，") ?? "",
      keywords: initialIntakeKeywords(existing?.searchKeywords),
      summary: existing?.summary ?? "",
      directory:
        priorCopy?.directory.slice(0, priorCopy.directory.lastIndexOf("/")) ??
        data!.accounts.find(
          (a) => a.id === chooseAccount(existing?.provider ?? "quark"),
        )?.defaultDirectory ??
        "/盘序资源",
      isOwnResource: priorOwnResource,
    },
    (value) => {
      const parsed = parseIntakeDraft(value);
      return {
        ...parsed,
        category: normalizeResourceCategory(parsed.category, parsed.title),
        keywords:
          parsed.keywords ?? initialIntakeKeywords(existing?.searchKeywords),
      };
    },
  );
  const {
    provider,
    accountId,
    sourceText,
    code,
    title,
    category,
    tags,
    keywords,
    summary,
    directory,
    isOwnResource: draftOwnResource,
  } = draft.value;
  const hasAccounts = data!.accounts.some((account) => account.enabled);
  const reopenedTransfer = !!priorCopy && priorCopy.status === "draft" &&
    (priorCopy.reopenedTransfer || data!.jobs.find((job) => job.copyId === priorCopy.id && job.kind === "transfer")?.checkpoint === abandonedTransferCheckpoint);
  const canRetarget = priorCopy?.reopenedTransfer === true && existing?.sourceKind === "share" && existing.copies.length === 1;
  const destinationLocked = !!priorCopy && !canRetarget;
  const intakeModeLocked = !!priorCopy && (priorCopy.status !== "draft" || reopenedTransfer);
  const isOwnResource = intakeModeLocked ? priorOwnResource : draftOwnResource;
  const [step, setStep] = useState<"info" | "keywords" | "files">("info");
  const [keywordSearching, setKeywordSearching] = useState(false);
  const [resetRevision, setResetRevision] = useState(0);
  const keywordWords = parseResourceKeywordText(keywords.text);
  const tooManyKeywords = keywordWords.length > resourceKeywordLimit;
  const canTransfer = !priorCopy?.source && !isOwnResource && (!priorCopy || priorCopy.status === "draft");
  const currentStep = step === "files" && !canTransfer ? "keywords" : step;
  const stepRegion = useRef<HTMLDivElement>(null);
  const previousStep = useRef(currentStep);
  useEffect(() => {
    if (!canTransfer)
      setStep((value) => (value === "files" ? "keywords" : value));
  }, [canTransfer]);
  useEffect(() => {
    if (previousStep.current === currentStep) return;
    previousStep.current = currentStep;
    stepRegion.current?.scrollIntoView({ block: "start" });
    stepRegion.current?.focus({ preventScroll: true });
  }, [currentStep]);
  const setCode = (code: string) => draft.update({ code });
  const setTitle = (title: string) => draft.update({ title });
  const setCategory = (category: string) => draft.update({ category });
  const setTags = (tags: string) => draft.update({ tags });
  const setSummary = (summary: string) => draft.update({ summary });
  const setDirectory = (directory: string) => draft.update({ directory });
  const images = useIntakeImages(
    `panxu-intake-cover:${data!.dataPath}:${editResourceId ?? "new"}:${editCopyId ?? "new"}`,
    existing,
  );
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [inspection, setInspection] = useState<ShareInspection | null>(null),
    [selected, setSelected] = useState<RemoteFile[]>([]),
    [inspectionLoading, setInspectionLoading] = useState(false),
    [inspectionError, setInspectionError] = useState(""),
    [parents, setParents] = useState<{ id: string; name: string }[]>([
      { id: "0", name: "分享根目录" },
    ]);
  const inspectionRevision = useRef(0);
  const inspectionPending = useRef<number | null>(null);
  const [requestedCheckAccount, setRequestedCheckAccount] = useState("");
  const account = data!.accounts.find((a) => a.id === accountId);
  const duplicateCopy = !priorCopy
    ? existing?.copies.find(
        (copy) =>
          (data!.accounts.find((item) => item.id === copy.accountId)
            ?.provider ?? existing.provider) === provider,
      )
    : undefined;
  const similarity = useResourceSimilarity({
    title,
    provider,
    excludeId: existing?.id,
    originalTitle:
      priorCopy && existing?.category &&
      provider === (priorCopy.source?.provider ?? existing.provider)
        ? existing.title
        : undefined,
    invalidate: data?.resources,
  });
  const changeProvider = (value: Provider) => {
    setRequestedCheckAccount("");
    const nextAccountId = chooseAccount(value);
    const nextSource = canRetarget && existing
      ? value !== existing.provider && sourceText.trim() === existing.sourceUrl
        ? { sourceText: "", code: "" }
        : value === existing.provider && !sourceText.trim()
          ? { sourceText: existing.sourceUrl, code: "" }
          : undefined
      : undefined;
    draft.update({
      provider: value,
      accountId: nextAccountId,
      directory: data!.accounts.find((a) => a.id === nextAccountId)?.defaultDirectory ?? "/盘序资源",
      ...nextSource,
    });
    setInspection(null);
    setInspectionLoading(false);
    setInspectionError("");
    setSelected([]);
    setParents([{ id: "0", name: "分享根目录" }]);
  };
  const options = useIpcQuery("resource.intakeOptions", { accountId });
  const imageUpdateRequired = images.input !== undefined && !options.data?.imageLimit;
  const linkStatusId = useId();
  const link = useIntakeShare({
    sourceText,
    code,
    provider,
    accountId,
    directory,
    resourceId: existing?.id,
    localSource: priorCopy?.source
      ? { provider: priorCopy.source.provider, url: priorCopy.source.url, shareKey: "", code: "" }
      : indexedOwned
        ? { provider: existing!.provider, url: existing!.sourceUrl, shareKey: "", code: "" }
        : undefined,
    accounts: data!.accounts,
    activeAccounts,
    onParsed: (result) => {
      draft.update({
        code: result.share.code,
        provider: result.provider,
        accountId: result.accountId,
        directory: result.directory,
      });
      if (result.provider !== provider || result.accountId !== accountId) {
        inspectionRevision.current++;
        setInspection(null);
        setInspectionLoading(false);
        setInspectionError("");
        setSelected([]);
        setParents([{ id: "0", name: "分享根目录" }]);
      }
    },
  });
  const changeAccount = (nextAccountId: string) => {
    setRequestedCheckAccount("");
    link.invalidate();
    inspectionRevision.current++;
    draft.update({
      accountId: nextAccountId,
      directory:
        data!.accounts.find((item) => item.id === nextAccountId)
          ?.defaultDirectory ?? "/盘序资源",
    });
    setInspection(null);
    setInspectionLoading(false);
    setInspectionError("");
    setSelected([]);
    setParents([{ id: "0", name: "分享根目录" }]);
  };
  useEffect(() => {
    if (!requestedCheckAccount || requestedCheckAccount !== accountId) return;
    setRequestedCheckAccount("");
    void link.validate(true);
  }, [requestedCheckAccount, accountId]);
  const loginRequired =
    link.validation?.status === "unavailable" &&
    link.validation.errorCode === "AUTH_EXPIRED" &&
    link.validation.accountId === accountId;
  const alternativeAccount = !destinationLocked
    ? data!.accounts.find(
        (item) =>
          item.id === chooseAccount(provider) &&
          item.id !== accountId &&
          item.status === "connected",
      )
    : undefined;
  const inspect = async (
    parentId = "0",
    page = 1,
    cursor?: string,
    nextParents?: ShareParent[],
  ) => {
    if (inspectionPending.current === inspectionRevision.current) return;
    const requestRevision = ++inspectionRevision.current;
    inspectionPending.current = requestRevision;
    setInspectionLoading(true);
    setInspectionError("");
    try {
      const parsed = await link.parse();
      if (
        !parsed ||
        !mounted.current ||
        requestRevision !== inspectionRevision.current
      )
        return;
      const result = await ipc("share.inspect", {
        accountId: parsed.accountId,
        sourceText: parsed.share.url,
        code: parsed.share.code,
        resourceId: existing?.id,
        parentId,
        page,
        cursor,
      });
      if (!mounted.current || requestRevision !== inspectionRevision.current)
        return;
      setInspection((previous) =>
        page > 1 && previous?.parentId === parentId
          ? {
              ...result,
              files: [
                ...new Map(
                  [...previous.files, ...result.files].map((f) => [f.id, f]),
                ).values(),
              ],
            }
          : result,
      );
      if (nextParents) setParents(nextParents);
      // Selection retains its full manifest while browsing another folder.
    } catch (error) {
      if (mounted.current && requestRevision === inspectionRevision.current)
        setInspectionError(
          error instanceof Error ? error.message : "读取分享失败，请重试。",
        );
    } finally {
      if (inspectionPending.current === requestRevision)
        inspectionPending.current = null;
      if (mounted.current && requestRevision === inspectionRevision.current) {
        setInspectionLoading(false);
      }
    }
  };
  const saveInFlight = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const nextInFlight = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const reset = () => {
    if (existing || submitting || preparing) return;
    inspectionRevision.current++;
    inspectionPending.current = null;
    link.invalidate();
    draft.reset({
      provider,
      accountId,
      directory,
      sourceText: "",
      code: "",
      title: "",
      category: defaultIntakeCategory,
      tags: "",
      summary: "",
      keywords: initialIntakeKeywords(),
      isOwnResource: false,
    });
    images.reset();
    setRequestedCheckAccount("");
    setInspection(null);
    setInspectionLoading(false);
    setInspectionError("");
    setSelected([]);
    setParents([{ id: "0", name: "分享根目录" }]);
    setKeywordSearching(false);
    setStep("info");
    setResetRevision((value) => value + 1);
    requestAnimationFrame(() => {
      if (mounted.current) {
        stepRegion.current?.scrollIntoView({ block: "start" });
        stepRegion.current
          ?.querySelector<HTMLTextAreaElement>("textarea")
          ?.focus({ preventScroll: true });
      }
    });
  };
  const resetButton = !existing ? (
    <Button
      disabled={submitting || preparing}
      onClick={reset}
      title="清空资源资料、图片和全部流量词，保留账号与保存目录"
    >
      <RotateCcw size={15} />
      重置
    </Button>
  ) : null;
  const requiredDetailsHint =
    !title.trim() || !sourceText.trim() || !accountId
      ? "请填写资源标题和分享链接，并选择分类和账号。"
      : !category.trim()
        ? "请选择或填写资源分类。"
        : "";
  const formBlocked =
    submitting ||
    preparing ||
    (currentStep !== "info" && (tooManyKeywords || keywordSearching)) ||
    !!duplicateCopy ||
    similarity.blocked ||
    inspectionLoading ||
    images.loading ||
    busy > 0 ||
    !!requiredDetailsHint;
  const next = async (target: "keywords" | "files") => {
    if (
      formBlocked ||
      (target === "files" && !canTransfer) ||
      nextInFlight.current
    )
      return;
    nextInFlight.current = true;
    setPreparing(true);
    try {
      // Moving steps only parses; the blur check never selects or transfers files.
      const parsed = await link.parse();
      if (parsed && mounted.current) {
        setStep(target);
        if (target === "files" && !inspection) void inspect();
      }
    } finally {
      nextInFlight.current = false;
      if (mounted.current) setPreparing(false);
    }
  };
  const save = async (enqueue: boolean) => {
    if (
      enqueue &&
      (!canTransfer || currentStep !== "files" || !selected.length)
    )
      return;
    if (formBlocked || imageUpdateRequired || nextInFlight.current) return;
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setSubmitting(true);
    try {
      const parsed = await link.parse();
      if (!parsed || !mounted.current) return;
      const result = await command(
        "resource.save",
        {
          id: existing?.id,
          copyId: priorCopy?.id,
          title,
          sourceText: parsed.share.url,
          extractionCode: parsed.share.code || undefined,
          category,
          tags: parseResourceTagInput(tags),
          searchKeywords: keywordWords,
          summary,
          images: images.input,
          accountId: parsed.accountId,
          directory: isOwnResource
            ? (priorCopy?.directory ?? "/")
            : parsed.directory,
          isOwnResource,
          selectedFiles: !isOwnResource ? selected : undefined,
          enqueue,
        },
        indexedOwned
          ? "资源资料已更新。"
          : isOwnResource
          ? "自有资源已直接入库，未创建转存任务。"
          : enqueue
            ? "转存任务已创建，目标账号已锁定。"
            : "资源信息已保存在本地。",
      );
      if (result) {
        draft.clear();
        images.clear();
        if (!mounted.current) return;
        select(result.resourceId, result.copyId);
        navigate(enqueue ? "tasks" : "library");
      }
    } finally {
      saveInFlight.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };
  return (
    <Workspace
      className={currentStep === "keywords" ? "intake-keyword-workspace" : ""}
      onPaste={(e) => {
        if (currentStep !== "info" || submitting || preparing) return;
        const files = Array.from(e.clipboardData.items)
          .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);
        if (files.length) {
          e.preventDefault();
          void images.add(files);
        }
      }}
      footer={
        hasAccounts ? (
          <ActionBar
            label="资源保存操作"
            status={
              <>
                {(imageUpdateRequired && !options.loading
                  ? options.error
                    ? "请重试读取录入选项后保存图片。"
                    : "应用后端更新后即可保存图片资源。"
                  : "") || requiredDetailsHint ||
                  (duplicateCopy || similarity.duplicate
                    ? "此类网盘已有这份资源，请编辑已有记录。"
                    : similarity.loading
                      ? "正在检查名称相似的资源…"
                      : similarity.error
                        ? currentStep === "info"
                          ? "名称相似检查失败，请在标题下方重试后保存。"
                          : "名称相似检查失败，请重试读取后再提交。"
                        : currentStep === "info"
                          ? "下一步可检索和编辑流量词。"
                          : currentStep === "keywords"
                            ? keywordSearching
                              ? "正在读取检索来源…"
                              : tooManyKeywords
                                ? `最多可保留 ${resourceKeywordLimit} 个流量词，请删减后继续。`
                                : keywordWords.length
                                  ? `保留 ${keywordWords.length} 个流量词，将随资源保存。`
                                  : "候选关键词可留空。"
                            : selected.length
                              ? `已选 ${selected.length} / 100 项，可创建转存任务。`
                              : inspectionLoading
                                ? "正在读取分享目录…"
                                : "请选择需要转存的文件。")}
              </>
            }
          >
            {currentStep === "files" ? (
              <>
                <Button
                  disabled={submitting || preparing}
                  onClick={() => setStep("keywords")}
                >
                  <ArrowLeft size={15} />
                  上一步：流量词
                </Button>
                <Button
                  primary
                  disabled={formBlocked || imageUpdateRequired || !selected.length}
                  onClick={() => void save(true)}
                >
                  {submitting ? "正在保存…" : "保存并开始转存"}
                  <ArrowDownToLine size={15} />
                </Button>
              </>
            ) : currentStep === "keywords" ? (
              <>
                <Button
                  disabled={submitting || preparing}
                  onClick={() => setStep("info")}
                >
                  <ArrowLeft size={15} />
                  上一步：资源信息
                </Button>
                {!canTransfer ? resetButton : null}
                <Button
                  primary={!canTransfer}
                  disabled={formBlocked || imageUpdateRequired}
                  onClick={() => void save(false)}
                >
                  {submitting
                    ? "正在保存…"
                    : indexedOwned
                      ? "保存资料"
                    : isOwnResource
                      ? "直接入库"
                      : existing
                        ? "保存资料"
                        : "保存资料草稿"}
                </Button>
                {canTransfer ? (
                  <>
                    {resetButton}
                    <Button
                      primary
                      disabled={formBlocked}
                      onClick={() => void next("files")}
                    >
                      {preparing ? "正在识别链接…" : "下一步：选择文件"}
                      <ArrowRight size={15} />
                    </Button>
                  </>
                ) : null}
              </>
            ) : (
              <>
                {resetButton}
                <Button
                  primary
                  disabled={formBlocked}
                  onClick={() => void next("keywords")}
                >
                  {preparing ? "正在识别链接…" : "下一步：检索流量词"}
                  <ArrowRight size={15} />
                </Button>
              </>
            )}
          </ActionBar>
        ) : null
      }
    >
      <IntakeHeader
        editing={!!existing}
        step={currentStep}
        mode={
          !hasAccounts
            ? "setup"
            : canTransfer
              ? "transfer"
              : isOwnResource
                ? "owned"
                : "edit"
        }
        restored={!draft.error && draft.restored && currentStep === "info"}
        needsFileRead={canTransfer && !inspection}
      />
      {images.error ? <Notice danger>{images.error}</Notice> : null}
      {draft.error ? <Notice danger>{draft.error}</Notice> : null}
      {!hasAccounts ? (
        <Empty
          title="先添加一个本人网盘账号"
          action={
            <Button primary onClick={() => navigate("accounts")}>
              前往账号管理
            </Button>
          }
        >
          同一网盘可以添加多个账号，并为新任务选择不同的目标。
        </Empty>
      ) : (
        <>
          <div
            key={resetRevision}
            ref={stepRegion}
            tabIndex={-1}
            className="intake-step-region"
            aria-label={
              currentStep === "info"
                ? "资源信息"
                : currentStep === "keywords"
                  ? "检索资源流量词"
                  : "选择转存文件"
            }
          >
            {currentStep === "info" ? (
              <div className="form-layout intake-info-layout">
                <Panel title="基本信息" className="intake-info-panel">
                  <div className="fields intake-info-fields">
                    <div className="intake-own-resource">
                      <div>
                        <label
                          id="intake-own-label"
                          htmlFor="intake-own-switch"
                        >
                          自有资源
                        </label>
                        <p id="intake-own-description">
                          {isOwnResource
                            ? "已保存在自己的网盘，录入时跳过转存。"
                            : "开启后直接入库，适用于已经在自己网盘中的资源。"}
                        </p>
                      </div>
                      <Switch
                        id="intake-own-switch"
                        aria-labelledby="intake-own-label"
                        aria-describedby="intake-own-description"
                        checked={isOwnResource}
                        disabled={submitting || busy > 0 || intakeModeLocked}
                        onCheckedChange={(checked) => {
                          inspectionRevision.current++;
                          setInspection(null);
                          setInspectionLoading(false);
                          setInspectionError("");
                          setSelected([]);
                          setParents([{ id: "0", name: "分享根目录" }]);
                          draft.update({ isOwnResource: checked });
                        }}
                      />
                    </div>
                    <div className="intake-source-field">
                      <Field
                        label={indexedOwned ? "本人网盘文件来源" : "网盘分享链接"}
                        required
                        hint={indexedOwned ? "本人网盘目录来源已固定，分享在资源中单独创建" : canRetarget ? "更换网盘类型时，请提供该网盘的分享链接" : reopenedTransfer ? "可更换为同一网盘的新分享链接" : "支持整段分享文案"}
                      >
                        <textarea
                          aria-label={indexedOwned ? "本人网盘文件来源" : "网盘分享链接"}
                          aria-required="true"
                          aria-describedby={linkStatusId}
                          aria-invalid={
                            !!link.error ||
                            link.validation?.status === "invalid" ||
                            undefined
                          }
                          value={indexedOwned ? priorCopy?.files.map(file => file.path ?? file.name).join("\n") ?? "本人网盘文件" : sourceText}
                          disabled={!!existing && !reopenedTransfer}
                          placeholder="粘贴百度、夸克、UC、迅雷、光鸭或 PikPak 分享文案"
                          onBlur={() => void link.validate()}
                          onChange={(e) => {
                            link.invalidate();
                            inspectionRevision.current++;
                            draft.update({
                              sourceText: e.target.value,
                              code: "",
                            });
                            setParents([{ id: "0", name: "分享根目录" }]);
                            setInspection(null);
                            setInspectionLoading(false);
                            setInspectionError("");
                            setSelected([]);
                          }}
                        />
                      </Field>
                      <div className="intake-source-hint">
                        <span className="tag">
                          {providerName(provider)}网盘
                        </span>
                        <IntakeShareStatus
                          id={linkStatusId}
                          idleMessage={indexedOwned ? "目录登记已核对本人文件；分享在资源中单独创建。" : undefined}
                          error={link.error}
                          parsing={link.parsing}
                          validation={link.validation}
                          recovery={
                            loginRequired ||
                            (link.validation?.status === "unavailable" &&
                              link.validation.canOpenPage) ? (
                              <>
                                {loginRequired && alternativeAccount ? (
                                  <Button
                                    size="compact"
                                    aria-label={`使用已登录账号${alternativeAccount.alias}检查链接`}
                                    onClick={() => {
                                      changeAccount(alternativeAccount.id);
                                      setRequestedCheckAccount(
                                        alternativeAccount.id,
                                      );
                                    }}
                                  >
                                    使用
                                    <span
                                      className="intake-recovery-account"
                                      title={alternativeAccount.alias}
                                    >
                                      {alternativeAccount.alias}
                                    </span>
                                    检查
                                  </Button>
                                ) : null}
                                {loginRequired ? (
                                  <Button
                                    quiet
                                    size="compact"
                                    disabled={!accountId || busy > 0}
                                    onClick={() =>
                                      void command("account.login", {
                                        id: accountId,
                                      })
                                    }
                                  >
                                    <LogIn size={14} aria-hidden="true" />
                                    登录当前账号
                                  </Button>
                                ) : null}
                                {link.validation?.status === "unavailable" &&
                                link.validation.canOpenPage ? (
                                  <Button
                                    quiet
                                    size="compact"
                                    onClick={() =>
                                      void command("share.validationPage", {
                                        sourceText,
                                        code,
                                        resourceId: existing?.id,
                                      })
                                    }
                                  >
                                    查看异常页面
                                  </Button>
                                ) : null}
                              </>
                            ) : null
                          }
                        />
                      </div>
                    </div>
                    <Field label="资源标题" required>
                      <input
                        aria-label="资源标题"
                        aria-required="true"
                        maxLength={200}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="例如：自制AI办公练习清单"
                      />
                    </Field>
                    <ResourceSimilarity
                      check={similarity}
                      disabled={
                        submitting ||
                        images.loading ||
                        !!draft.error ||
                        !!images.error
                      }
                      onOpen={(id) => {
                        select(id);
                        navigate("library");
                      }}
                    />
                    <div className="field-pair">
                      <Field as="div" label="分类" required>
                        <IntakeOptionField
                          kind="category"
                          label="分类"
                          value={category}
                          items={resourceCategoryOptions(options.data?.categories)}
                          accountId={accountId}
                          onValueChange={setCategory}
                          onAdded={options.reload}
                        />
                      </Field>
                      <Field label="提取码" hint="如有">
                        <input
                          aria-label="提取码"
                          value={code}
                          maxLength={30}
                          onBlur={() => void link.validate()}
                          onChange={(e) => {
                            link.invalidate();
                            inspectionRevision.current++;
                            setCode(e.target.value);
                            setSelected([]);
                            setInspection(null);
                            setInspectionLoading(false);
                            setInspectionError("");
                          }}
                        />
                      </Field>
                    </div>
                    <Field
                      label="标签"
                      hint="支持 #标签 或逗号分隔，离开后自动整理"
                    >
                      <input
                        aria-label="资源标签"
                        value={tags}
                        onChange={(e) => setTags(e.target.value)}
                        onPaste={(e) => {
                          const text = e.clipboardData.getData("text/plain");
                          if (!/[\r\n\u2028\u2029]/u.test(text)) return;
                          // Single-line inputs discard newlines; retain tag boundaries before insertion.
                          e.preventDefault();
                          e.stopPropagation();
                          const input = e.currentTarget;
                          const start =
                            input.selectionStart ?? input.value.length;
                          const end = input.selectionEnd ?? start;
                          const pasted = text.replace(
                            /[\r\n\u2028\u2029]+/gu,
                            "，",
                          );
                          setTags(
                            input.value.slice(0, start) +
                              pasted +
                              input.value.slice(end),
                          );
                          requestAnimationFrame(() => {
                            if (document.activeElement === input)
                              input.setSelectionRange(
                                start + pasted.length,
                                start + pasted.length,
                              );
                          });
                        }}
                        onBlur={(e) =>
                          setTags(formatResourceTagInput(e.target.value))
                        }
                        placeholder="#AI办公 #提示词 #入门"
                      />
                    </Field>
                    <div className="intake-summary-field">
                      <Field label="资源说明" hint="用于AI提词与创作">
                        <textarea
                          className="tall"
                          value={summary}
                          onChange={(e) => setSummary(e.target.value)}
                          placeholder="资源包含什么、适合谁、有哪些可以明确介绍的内容？"
                        />
                      </Field>
                    </div>
                  </div>
                </Panel>
                <div className="intake-info-side">
                  <IntakeImages
                    items={images.items}
                    loading={images.loading}
                    disabled={images.loading || submitting || preparing}
                    onAdd={(files) => void images.add(files)}
                    onRemove={images.remove}
                    onCover={images.setCover}
                  />
                  <Panel
                    title={isOwnResource ? "资源归属" : "保存位置"}
                    className="intake-location-panel"
                  >
                    {duplicateCopy && existing ? (
                      <Notice warning>
                        此资源已存入{providerName(provider)}
                        网盘，同类型网盘只保留一份。
                        <Button
                          size="compact"
                          disabled={
                            submitting ||
                            images.loading ||
                            !!draft.error ||
                            !!images.error
                          }
                          onClick={() => {
                            select(existing.id, duplicateCopy.id);
                            navigate("library");
                          }}
                        >
                          查看已有记录
                        </Button>
                      </Notice>
                    ) : null}
                    <div className="fields">
                      <Field label="网盘类型">
                        <Select
                          aria-label="网盘类型"
                          value={provider}
                          disabled={destinationLocked || submitting || preparing}
                          onValueChange={(nextValue) => {
                            link.invalidate();
                            inspectionRevision.current++;
                            changeProvider(nextValue as Provider);
                          }}
                          items={[
                            ...providerIds.map((id) => ({
                              value: id,
                              label: <>{providerDriveName(id)}</>,
                            })),
                          ]}
                        />
                      </Field>
                      <Field
                        label={
                          isOwnResource ? "资源所属账号" : "转存与分享账号"
                        }
                      >
                        <Select
                          aria-label={
                            isOwnResource ? "资源所属账号" : "转存与分享账号"
                          }
                          value={accountId}
                          disabled={destinationLocked || submitting || preparing}
                          onValueChange={changeAccount}
                          items={[
                            {
                              value: "",
                              label: "选择本人账号",
                              disabled: true,
                            },
                            ...data!.accounts
                              .filter(
                                (a) => a.provider === provider && a.enabled,
                              )
                              .map((a) => ({
                                value: a.id,
                                label: (
                                  <>
                                    {a.alias}
                                    {a.status !== "connected"
                                      ? isOwnResource
                                        ? " · 待核验"
                                        : " · 需登录"
                                      : ""}
                                    {a.isDefault ? " · 默认" : ""}
                                  </>
                                ),
                              })),
                          ]}
                        />
                      </Field>
                      {!isOwnResource ? (
                        <Field
                          as="div"
                          label="目标目录"
                          hint="可新增选项，转存时创建资源专用子目录"
                        >
                          <IntakeOptionField
                            key={accountId}
                            kind="directory"
                            label="目标目录"
                            value={directory}
                            disabled={destinationLocked || submitting || preparing}
                            accountId={accountId}
                            items={
                              options.data?.directories ?? [
                                account?.defaultDirectory ?? "/盘序资源",
                              ]
                            }
                            onValueChange={setDirectory}
                            onAdded={options.reload}
                          />
                        </Field>
                      ) : null}
                      <QueryError
                        error={options.error}
                        onRetry={options.reload}
                      />
                    </div>
                    <small>
                      {isOwnResource
                        ? "选择保存这份资源的本人账号。直接入库无需读取文件或转存，分享归属可在资源库中手动核验。"
                        : destinationLocked
                          ? "当前副本已绑定此账号，用于转存和创建分享。"
                          : "转存和创建分享都使用所选账号，提交任务时锁定。"}
                    </small>
                    {!isOwnResource && account?.status !== "connected" ? (
                      <div className="row" style={{ marginTop: 10 }}>
                        <Button
                          disabled={!accountId || busy > 0}
                          onClick={() =>
                            void command("account.login", { id: accountId })
                          }
                        >
                          登录账号
                        </Button>
                        <Button
                          quiet
                          disabled={!accountId || busy > 0}
                          onClick={() =>
                            void command(
                              "account.check",
                              { id: accountId },
                              "账号UID已核验。",
                            )
                          }
                        >
                          核验登录
                        </Button>
                      </div>
                    ) : null}
                  </Panel>
                </div>
              </div>
            ) : currentStep === "keywords" ? (
              <>
                {link.error ? <Notice danger>{link.error}</Notice> : null}
                <QueryError
                  error={similarity.error}
                  loading={similarity.loading}
                  onRetry={similarity.reload}
                  title="名称相似检查失败"
                />
                <IntakeKeywords
                  layout="columns"
                  selectChannels
                  title={title}
                  value={keywords}
                  onChange={(keywords) => draft.update({ keywords })}
                  wordCount={keywordWords.length}
                  locked={submitting || preparing}
                  running={keywordSearching}
                  onRunningChange={setKeywordSearching}
                />
              </>
            ) : (
              <>
                <dl className="intake-transfer-summary" aria-label="待转存资源">
                  <div>
                    <dt>资源名称</dt>
                    <dd>{title}</dd>
                  </div>
                  <div>
                    <dt>目标账号</dt>
                    <dd>{accountLabel(data!.accounts, accountId)}</dd>
                  </div>
                  <div>
                    <dt>保存目录</dt>
                    <dd>{directory}</dd>
                  </div>
                </dl>
                {link.error ? <Notice danger>{link.error}</Notice> : null}
                <QueryError
                  error={similarity.error}
                  loading={similarity.loading}
                  onRetry={similarity.reload}
                  title="名称相似检查失败"
                />
                {duplicateCopy || similarity.duplicate ? (
                  <Notice warning>
                    此类网盘已有这份资源，请返回资源信息查看已有记录。
                  </Notice>
                ) : null}
                <SourceContents
                  inspection={inspection}
                  provider={provider}
                  selected={selected}
                  parents={parents}
                  loading={inspectionLoading}
                  error={inspectionError}
                  enabled={busy === 0 && !!accountId && !!sourceText}
                  own={false}
                  onRead={(parentId, page, cursor, next) =>
                    void inspect(parentId, page, cursor, next)
                  }
                  onOpenOfficial={() =>
                    void command("share.open", {
                      accountId,
                      sourceText,
                      code,
                      resourceId: existing?.id,
                    })
                  }
                  onSelect={setSelected}
                />
              </>
            )}
          </div>
        </>
      )}
    </Workspace>
  );
}

const parseIntakeDraft = (value: unknown) =>
  z
    .object({
      provider: z.enum(providerIds),
      accountId: z.string(),
      sourceText: z.string(),
      code: z.string(),
      title: z.string(),
      category: z.string(),
      tags: z.string(),
      keywords: intakeKeywordDraftSchema.optional(),
      summary: z.string(),
      directory: z.string(),
      isOwnResource: z.boolean().default(false),
    })
    .parse(value);
