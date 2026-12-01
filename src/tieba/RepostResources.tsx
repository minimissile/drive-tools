import { useState, type ReactNode } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import type {
  TiebaRepostIntake,
  TiebaRepostResource,
  TiebaRepostSource,
} from "../../shared/tieba-publishing";
import { resourceImageLimit } from "../../shared/resource-images";
import { ipc } from "../api/client";
import type { useIpcQuery } from "../api/useIpcQuery";
import { useAppData } from "../state";
import { useFeedbackActions } from "../state/feedback";
import {
  Button,
  Empty,
  LoadingState,
  Notice,
  Panel,
  Status,
} from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Select } from "../ui/Select";
import { providerName, stageName } from "../resources/labels";
import { publishingBackendPending } from "../tieba-publishing/view";

type RepostLink = Omit<TiebaRepostSource["links"][number], "location"> & {
  location: TiebaRepostSource["links"][number]["location"] | "手动补录";
};
type ResourceSelection = {
  drives: Record<string, string>;
  excluded: string[];
};
const recoverable = (stage: string) =>
  ["waiting_login", "needs_review", "failed", "cancelled"].includes(stage);

const needsAccountAction = (code?: string | null) =>
  code === "AUTH_EXPIRED" || code === "USER_ACTION_REQUIRED";

export function RepostResources({
  intake,
  intakeSupported,
  linkEntry,
  imageUrls,
  links,
  byUrl,
  resources,
  value,
  update,
  onCodeChange,
  working,
  handedOff,
  pending,
  run,
}: {
  intake: TiebaRepostIntake | null;
  intakeSupported?: boolean;
  linkEntry?: ReactNode;
  imageUrls: string[];
  links: RepostLink[];
  byUrl: Map<string, TiebaRepostResource>;
  resources: ReturnType<typeof useIpcQuery<"tieba.publishing.repostResources">>;
  value: ResourceSelection;
  update(patch: Partial<ResourceSelection>): void;
  onCodeChange(url: string, code: string): void;
  working: boolean;
  handedOff: boolean;
  pending: string;
  run(key: string, action: () => Promise<unknown>): Promise<void>;
}) {
  const { data } = useAppData();
  const { notify } = useFeedbackActions();
  const [transferIssues, setTransferIssues] = useState<
    Record<
      string,
      | {
          accountId: string;
          submittedCode: string;
          code?: string;
          message: string;
        }
      | undefined
    >
  >({});
  const transferLink = (link: RepostLink, accountId: string) =>
    run(link.url, async () => {
      if (!intake || !intakeSupported) return;
      if (value.drives[link.url] !== accountId)
        update({ drives: { ...value.drives, [link.url]: accountId } });
      let issue: (typeof transferIssues)[string];
      try {
        const result = await ipc("tieba.publishing.repostTransfer", {
          url: link.url,
          code: link.code,
          title: intake.title,
          intake,
          accountId,
        });
        if (result) issue = { ...result, accountId, submittedCode: link.code };
      } catch (error) {
        if (
          !(error instanceof Error) ||
          publishingBackendPending(error.message)
        )
          throw error;
        issue = {
          accountId,
          submittedCode: link.code,
          code:
            "code" in error && typeof error.code === "string"
              ? error.code
              : undefined,
          message: error.message,
        };
      }
      setTransferIssues((previous) => ({ ...previous, [link.url]: issue }));
      resources.reload();
    });
  const saveImages = (resourceId: string) =>
    run(`images:${resourceId}`, async () => {
      const result = await ipc("tieba.publishing.repostImages", {
        resourceId,
        urls: imageUrls,
      });
      resources.reload();
      if (result.failures.length || result.skippedForLimit) {
        notify(
          [
            result.added > 0 ? `已入库 ${result.added} 张。` : "",
            result.skippedForLimit
              ? `资源库每份资源最多 ${resourceImageLimit} 张。`
              : "",
            result.failures[0] ?? "",
          ]
            .filter(Boolean)
            .join(" "),
          "warning",
        );
      } else {
        notify(
          result.added
            ? `已将 ${result.added} 张原帖图片保存到资源库。`
            : "所选图片已在这份资源中。",
          "success",
        );
      }
    });

  return (
    <Panel
      title="转存与准备本人分享"
      extra={
        links.length > 0 && (
          <Button
            size="compact"
            onClick={resources.reload}
            disabled={!!pending}
          >
            <RefreshCw size={14} />
            刷新状态
          </Button>
        )
      }
    >
      {linkEntry}
      {intakeSupported === false &&
        links.some(({ url }) => {
          const existing = byUrl.get(url);
          return !existing || (existing.status === "draft" && !existing.job);
        }) && (
          <Notice warning>
            点击顶部「应用更新并重启」后即可按已确认的资料转存入库。
          </Notice>
        )}
      <QueryError
        error={resources.error}
        loading={resources.loading}
        onRetry={resources.reload}
      />
      {links.length > 0 && !resources.data && !resources.error ? (
        <LoadingState compact label="正在查找已有副本…" />
      ) : links.length === 0 ? (
        <Empty compact title="尚未添加网盘链接">
          可从原帖复制完整的分享链接及提取码，粘贴到上方。
        </Empty>
      ) : (
        <div className="tieba-repost-links">
          {links.map((link) => {
            const existing = byUrl.get(link.url);
            const options = (data?.accounts ?? []).filter(
              (account) =>
                account.provider === link.provider &&
                account.enabled &&
                (!existing || account.id === existing.accountId),
            );
            const drive =
              existing?.accountId ??
              options.find((account) => account.id === value.drives[link.url])
                ?.id ??
              options.find(
                (account) =>
                  account.status === "connected" && account.isDefault,
              )?.id ??
              options.find((account) => account.status === "connected")?.id ??
              (options.find((account) => account.isDefault) ?? options[0])
                ?.id ??
              "";
            const driveAccount = options.find(
              (account) => account.id === drive,
            );
            const selected = !value.excluded.includes(link.url);
            const disabled =
              working || handedOff || !selected || !!resources.error;
            const job = existing?.job;
            const canStart = !existing || (existing.status === "draft" && !job);
            const lastIssue = transferIssues[link.url];
            const issue =
              canStart &&
              lastIssue?.accountId === drive &&
              lastIssue.submittedCode === link.code
                ? lastIssue
                : undefined;
            const errorCode = issue?.code ?? job?.errorCode;
            const accountAction =
              needsAccountAction(errorCode) ||
              job?.stage === "waiting_login" ||
              (!!driveAccount && driveAccount.status !== "connected");
            const openShare =
              link.provider === "xunlei" ||
              link.provider === "pikpak" ||
              (link.provider !== "baidu" &&
                errorCode === "USER_ACTION_REQUIRED");
            const showWindowAction =
              !!driveAccount &&
              (canStart
                ? openShare || accountAction
                : !!job && recoverable(job.stage) && accountAction);
            const busyLabel = pending === link.url;
            return (
              <div className="tieba-repost-link" key={link.url}>
                <input
                  type="checkbox"
                  aria-label={`使用 ${link.url}`}
                  checked={selected}
                  disabled={working || handedOff}
                  onChange={(event) =>
                    update({
                      excluded: event.target.checked
                        ? value.excluded.filter((url) => url !== link.url)
                        : [...value.excluded, link.url],
                    })
                  }
                />
                <div className="tieba-repost-link-info">
                  <strong>
                    {providerName(link.provider)} · {link.location}
                  </strong>
                  <small title={link.url}>{link.url}</small>
                  {existing?.share ? (
                    <small title={existing.share.url}>
                      本人分享 · {existing.share.url}
                    </small>
                  ) : job?.error && !showWindowAction ? (
                    <small>{job.error}</small>
                  ) : null}
                  {(issue || showWindowAction) && (
                    <div className="tieba-repost-link-recovery">
                      {(issue || (showWindowAction && job?.error)) && (
                        <span role="status">
                          {issue?.message || job?.error}
                        </span>
                      )}
                      {showWindowAction && (
                        <Button
                          size="compact"
                          disabled={disabled}
                          onClick={() =>
                            void run(`verify:${link.url}`, () =>
                              openShare
                                ? ipc("share.open", {
                                    accountId: drive,
                                    sourceText: link.url,
                                    code: link.code,
                                  })
                                : ipc("account.login", { id: drive }),
                            )
                          }
                        >
                          {openShare ? "在原账号打开分享" : "登录原账号"}
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  )}
                  {existing && imageUrls.length > 0 && (
                    <div className="tieba-repost-link-controls">
                      {existing.imageCount != null && (
                        <small>
                          资源库图片 {existing.imageCount} /{" "}
                          {resourceImageLimit}
                        </small>
                      )}
                      <Button
                        size="compact"
                        disabled={
                          working ||
                          !selected ||
                          (existing.imageCount ?? 0) >= resourceImageLimit
                        }
                        onClick={() => void saveImages(existing.resourceId)}
                      >
                        {pending === `images:${existing.resourceId}`
                          ? "保存图片中…"
                          : "保存原帖图片"}
                      </Button>
                    </div>
                  )}
                </div>
                {canStart ? (
                  <div className="tieba-repost-link-controls">
                    <input
                      aria-label={`提取码 ${link.url}`}
                      placeholder="提取码"
                      maxLength={30}
                      value={link.code}
                      disabled={disabled}
                      onChange={(event) => {
                        onCodeChange(link.url, event.target.value);
                        setTransferIssues((previous) => ({
                          ...previous,
                          [link.url]: undefined,
                        }));
                      }}
                    />
                    {options.length > 0 ? (
                      <Select
                        aria-label={`转存账号 ${link.url}`}
                        value={drive}
                        disabled={disabled || options.length < 2}
                        items={options.map(({ id, alias }) => ({
                          value: id,
                          label: alias,
                        }))}
                        onValueChange={(id) =>
                          update({
                            drives: { ...value.drives, [link.url]: id },
                          })
                        }
                      />
                    ) : (
                      <small>没有可用的同网盘账号</small>
                    )}
                    <Button
                      size="compact"
                      primary
                      disabled={
                        disabled || !drive || !intake || !intakeSupported
                      }
                      onClick={() => void transferLink(link, drive)}
                    >
                      {busyLabel
                        ? "准备中…"
                        : issue
                          ? "重试转存"
                          : "转存并建链"}
                    </Button>
                  </div>
                ) : (
                  <div className="tieba-repost-link-controls">
                    <small>{existing.accountAlias}</small>
                    <Status
                      kind={
                        existing.share
                          ? "good"
                          : job && recoverable(job.stage)
                            ? "warning"
                            : "normal"
                      }
                    >
                      {existing.share
                        ? "本人分享已就绪"
                        : job && job.stage !== "completed"
                          ? stageName(job.stage)
                          : "待核验分享"}
                    </Status>
                    {!existing.share && job && recoverable(job.stage) && (
                      <Button
                        size="compact"
                        disabled={disabled}
                        onClick={() =>
                          void run(link.url, async () => {
                            await ipc("job.retry", { id: job.id });
                            resources.reload();
                          })
                        }
                      >
                        恢复原任务
                      </Button>
                    )}
                    {!existing.share &&
                      (!job || job.stage === "completed") &&
                      ["ready", "recorded"].includes(existing.status) && (
                        <Button
                          size="compact"
                          disabled={disabled}
                          onClick={() =>
                            void run(link.url, async () => {
                              await ipc("copy.createShare", {
                                copyId: existing.copyId,
                              });
                              resources.reload();
                            })
                          }
                        >
                          准备本人分享
                        </Button>
                      )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
