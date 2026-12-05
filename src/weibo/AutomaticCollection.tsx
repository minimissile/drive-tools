import { Play, RefreshCw, Square } from "lucide-react";
import { z } from "zod";
import {
  weiboDiscoveryDirections,
  type WeiboAutomaticInput,
} from "../../shared/weibo-collection";
import type { WebsiteAccountView } from "../../shared/website-accounts";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { useFeedbackActions } from "../state/feedback";
import { useState } from "react";
import {
  Button,
  Field,
  LoadingState,
  Notice,
  Panel,
  Status,
} from "../ui/primitives";
import { Select } from "../ui/Select";
import { QueryError } from "../ui/QueryError";
import { Pagination } from "../ui/Pagination";
import { formatTime } from "../lib/format";
import { collectionReadError } from "./collection-view";
import { AuthorLink } from "./AuthorLink";

const inputSchema = z.object({
  accountId: z.string().nullable(),
  direction: z
    .enum(["all", "comics", "movies", "learning", "software"])
    .nullable(),
  intervalMinutes: z.number().nullable(),
  maxPosts: z.number().nullable(),
  commentPages: z.number().nullable(),
});
const phaseLabels = {
  idle: "已暂停",
  search: "自动搜索中",
  authors: "跟进博主中",
  waiting: "等待下一轮",
  blocked: "需要处理",
};

export function AutomaticCollection({
  query,
  workspace,
  accounts,
  defaultAccountId,
}: {
  query: ReturnType<typeof useIpcQuery<"weibo.collection.automatic">>;
  workspace: string;
  accounts: WebsiteAccountView[];
  defaultAccountId: string;
}) {
  const draft = useLocalDraft(
    `weibo-automatic-input:${workspace}`,
    {
      accountId: null,
      direction: null,
      intervalMinutes: null,
      maxPosts: null,
      commentPages: null,
    } as z.infer<typeof inputSchema>,
    (value) => inputSchema.parse(value),
  );
  const { notify } = useFeedbackActions();
  const [pending, setPending] = useState(false),
    [sourcePage, setSourcePage] = useState(1);
  const state = query.data;
  const running = state?.enabled || state?.busy;
  const base = state?.config;
  const config: WeiboAutomaticInput = {
    accountId:
      (running
        ? base?.accountId
        : (draft.value.accountId ?? base?.accountId)) || defaultAccountId,
    direction:
      (running
        ? base?.direction
        : (draft.value.direction ?? base?.direction)) || "all",
    intervalMinutes:
      (running
        ? base?.intervalMinutes
        : (draft.value.intervalMinutes ?? base?.intervalMinutes)) ?? 30,
    maxPosts:
      (running ? base?.maxPosts : (draft.value.maxPosts ?? base?.maxPosts)) ??
      10,
    commentPages:
      (running
        ? base?.commentPages
        : (draft.value.commentPages ?? base?.commentPages)) ?? 1,
  };
  const act = async (action: "start" | "stop" | "now") => {
    if (pending) return;
    setPending(true);
    try {
      const result =
        action === "start"
          ? await ipc("weibo.collection.automaticStart", config)
          : action === "stop"
            ? await ipc("weibo.collection.automaticStop")
            : await ipc("weibo.collection.automaticRun");
      query.setData(result);
      notify(
        action === "stop"
          ? "自动采集已暂停，结果和进度保留。"
          : "自动采集已启动，会自行发现并持续跟进资源来源。",
        "info",
      );
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "自动采集操作失败。",
        "error",
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <Panel title="自动发现与持续采集" className="weibo-automatic-panel">
      <p className="muted">
        选择账号即可运行。自动寻找资源帖、提取网盘链接、发现资源博主，并按周期持续更新。
      </p>
      <div className="weibo-automatic-controls">
        <Field label="自动采集账号">
          <Select
            value={config.accountId}
            disabled={!!running || !accounts.length}
            onValueChange={(accountId) => draft.update({ accountId })}
            items={
              accounts.length
                ? accounts.map((a) => ({
                    value: a.id,
                    label: `${a.nickname || a.alias}${a.status === "connected" && !a.unverified ? " · 已登录" : " · 启动时核实身份"}`,
                  }))
                : [{ value: "", label: "请先添加微博账号" }]
            }
          />
        </Field>
        <Field label="资源方向">
          <Select
            value={config.direction}
            disabled={!!running}
            onValueChange={(direction) =>
              draft.update({
                direction: direction as WeiboAutomaticInput["direction"],
              })
            }
            items={Object.entries(weiboDiscoveryDirections).map(
              ([value, item]) => ({ value, label: item.label }),
            )}
          />
        </Field>
        <Button
          primary={!state?.enabled}
          disabled={
            pending ||
            !state ||
            !config.accountId ||
            (!!state.busy && !state.enabled)
          }
          onClick={() => void act(state?.enabled ? "stop" : "start")}
        >
          {state?.enabled ? <Square size={15} /> : <Play size={15} />}
          {pending
            ? "正在处理…"
            : state?.enabled
              ? "暂停自动采集"
              : state?.config
                ? "继续自动采集"
                : "启动自动采集"}
        </Button>
        {state?.enabled && !state.busy ? (
          <Button disabled={pending} onClick={() => void act("now")}>
            <RefreshCw size={14} />
            立即采一轮
          </Button>
        ) : null}
      </div>
      <small className="muted">
        内置搜索方向：
        {weiboDiscoveryDirections[config.direction].queries
          .slice(0, 3)
          .join("、")}
        。发现资源帖后自动扩展博主与相关话题，无须填写链接或关键词。
      </small>
      <QueryError
        error={collectionReadError(query.error)}
        loading={query.loading}
        onRetry={query.reload}
        title="自动采集暂不可用"
      />
      {query.loading && !state ? (
        <LoadingState compact label="正在读取自动采集状态…" />
      ) : null}
      {draft.error ? <Notice warning>{draft.error}</Notice> : null}
      {state ? (
        <div className="weibo-automatic-progress" aria-live="polite">
          <div className="row">
            <Status
              kind={
                state.phase === "blocked"
                  ? "warning"
                  : state.enabled
                    ? "good"
                    : "normal"
              }
            >
              {!state.config ? "尚未启动" : phaseLabels[state.phase]}
            </Status>
            <span>{state.message}</span>
          </div>
          <small className="muted">
            已完成 {state.rounds} 轮 · 发现 {state.sources.length} 个资源博主 ·
            扩展 {state.keywords.length} 个相关词
            {state.nextAt ? ` · 下轮 ${formatTime(state.nextAt)}` : ""}
          </small>
          {state.lastRun ? (
            <small className="muted">
              最近一轮：新增 {state.lastRun.added} 条，更新{" "}
              {state.lastRun.updated} 条，识别 {state.lastRun.resources}{" "}
              条资源帖。
            </small>
          ) : null}
        </div>
      ) : null}
      <details className="weibo-automatic-settings">
        <summary>采集设置（默认即可运行）</summary>
        <div className="weibo-collection-numbers">
          <Field label="每轮间隔（分钟）">
            <input
              type="number"
              min={5}
              max={1440}
              value={config.intervalMinutes}
              disabled={!!running}
              onChange={(e) =>
                draft.update({ intervalMinutes: Number(e.target.value) })
              }
            />
          </Field>
          <Field label="每个来源最多帖子">
            <input
              type="number"
              min={1}
              max={50}
              value={config.maxPosts}
              disabled={!!running}
              onChange={(e) =>
                draft.update({ maxPosts: Number(e.target.value) })
              }
            />
          </Field>
          <Field label="自动采集评论">
            <Select
              value={String(config.commentPages)}
              disabled={!!running}
              onValueChange={(v) => draft.update({ commentPages: Number(v) })}
              items={[
                { value: "0", label: "仅正文" },
                { value: "1", label: "评论前 1 页（推荐）" },
                { value: "3", label: "评论最多 3 页" },
                { value: "5", label: "评论最多 5 页" },
              ]}
            />
          </Field>
        </div>
        <small className="muted">
          同一账号环境串行读取；登录失效、安全验证或限流时会暂停并保留断点。修改设置前先暂停。
        </small>
      </details>
      {state && (state.sources.length || state.logs.length) ? (
        <details className="weibo-automatic-settings">
          <summary>发现的来源与运行日志</summary>
          {state.sources.length ? (
            <>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>资源博主</th>
                      <th>UID</th>
                      <th>最近跟进</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.sources
                      .slice((sourcePage - 1) * 20, sourcePage * 20)
                      .map((author) => (
                        <tr key={author.uid}>
                          <td>
                            <AuthorLink
                              uid={author.uid}
                              name={author.name}
                              accountId={
                                state.config?.accountId || config.accountId
                              }
                            />
                          </td>
                          <td>{author.uid}</td>
                          <td>
                            {author.checkedAt
                              ? formatTime(author.checkedAt)
                              : "待自动跟进"}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={sourcePage}
                pageSize={20}
                total={state.sources.length}
                onPageChange={setSourcePage}
                label="自动发现博主分页"
              />
            </>
          ) : null}
          <div className="weibo-automatic-logs">
            {[...state.logs].reverse().map((entry, index) => (
              <p key={`${entry.at}:${index}`}>
                <time>{formatTime(entry.at)}</time> {entry.message}
              </p>
            ))}
          </div>
        </details>
      ) : null}
    </Panel>
  );
}
