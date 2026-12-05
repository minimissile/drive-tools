import { useState } from "react";
import { z } from "zod";
import { Download, ExternalLink, Play, RefreshCw, Square } from "lucide-react";
import {
  weiboCollectionFilter,
  weiboCollectionInput,
} from "../../shared/weibo-collection";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { useAppData, useAppNavigation } from "../state";
import { useFeedbackActions } from "../state/feedback";
import {
  Button,
  Empty,
  Field,
  Header,
  Loading,
  LoadingState,
  Notice,
  Panel,
  SearchField,
  Status,
} from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Select } from "../ui/Select";
import { SearchSelect } from "../ui/SearchSelect";
import { Pagination } from "../ui/Pagination";
import { formatTime } from "../lib/format";
import { CollectionDetail } from "./CollectionDetail";
import { AutomaticCollection } from "./AutomaticCollection";
import { AuthorLink } from "./AuthorLink";
import { collectionReadError } from "./collection-view";
import "./collection.css";

export const collectionJobLabels = {
  running: "采集中",
  paused: "已停止",
  failed: "采集受阻",
  completed: "已完成",
};
const defaults = {
  accountId: "",
  kind: "links" as "links" | "author" | "search",
  targets: "",
  pages: 3,
  maxPosts: 50,
  commentPages: 1,
};
const draftSchema = z.object({
  accountId: z.string(),
  kind: z.enum(["links", "author", "search"]),
  targets: z.string().max(50_000),
  pages: z.number(),
  maxPosts: z.number(),
  commentPages: z.number(),
});
const targetCopy = {
  links: {
    label: "微博链接",
    placeholder: "每行一条微博详情链接，最多 100 条",
    help: "支持微博桌面版和移动版详情链接。",
  },
  author: {
    label: "博主主页或 UID",
    placeholder: "每行一个博主 UID 或主页链接",
    help: "按官网当前返回的分页采集，结果保留原作者。",
  },
  search: {
    label: "搜索关键词",
    placeholder: "每行一个关键词，例如：考研资料 网盘",
    help: "读取官网搜索结果，不代表全部帖子或搜索热度。",
  },
};

export default function WeiboCollection() {
  const { data } = useAppData(),
    { navigate } = useAppNavigation(),
    { notify } = useFeedbackActions();
  const workspace = data!.dataPath;
  const draft = useLocalDraft(
    `weibo-collection-input:${workspace}`,
    defaults,
    (raw) => draftSchema.parse(raw),
  );
  const filters = useLocalDraft(
    `weibo-collection-filter:${workspace}`,
    weiboCollectionFilter.parse({}),
    (raw) => weiboCollectionFilter.parse(raw),
  );
  const selection = useLocalDraft(
    `weibo-collection-detail:${workspace}`,
    { id: "" },
    (raw) => z.object({ id: z.string() }).parse(raw),
  );
  const accountsQuery = useIpcQuery("websiteAccounts.list", undefined, {
    keepPrevious: true,
  });
  const overview = useIpcQuery("weibo.collection.overview", undefined, {
    keepPrevious: true,
    refreshInterval: 1500,
  });
  const automatic = useIpcQuery("weibo.collection.automatic", undefined, {
    keepPrevious: true,
    refreshInterval: 1500,
  });
  const results = useIpcQuery("weibo.collection.list", filters.value, {
    keepPrevious: true,
    delay: 180,
  });
  const [pending, setPending] = useState("");
  const accounts = (accountsQuery.data ?? []).filter(
    (a) => a.provider === "weibo",
  );
  const accountId =
    draft.value.accountId ||
    accounts.find((a) => a.status === "connected")?.id ||
    accounts[0]?.id ||
    "";
  const jobs = overview.data?.jobs ?? [];
  const job =
    jobs.find((j) => j.status === "running") ||
    jobs.find((j) => j.id === filters.value.jobId) ||
    jobs[0];
  const busy = !!pending || !!overview.data?.busy;
  const run = async (name: string, action: () => Promise<unknown>) => {
    if (pending) return;
    setPending(name);
    try {
      await action();
      if (["start", "stop", "resume"].includes(name)) {
        overview.reload();
        results.reload();
      }
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "操作失败，请重试。",
        "error",
      );
    } finally {
      setPending("");
    }
  };
  const jobItems = [
    { value: "", label: "全部采集结果" },
    ...jobs.map((j) => ({
      value: j.id,
      label: `${formatTime(j.createdAt)} · ${collectionJobLabels[j.status]} · ${j.input.targets[0]}${j.input.targets.length > 1 ? ` 等 ${j.input.targets.length} 项` : ""}`,
    })),
  ];
  const selectedJob = jobItems.find((j) => j.value === filters.value.jobId) ?? {
    value: filters.value.jobId,
    label: "历史采集任务",
  };
  const profileAccountId =
    jobs.find((j) => j.id === filters.value.jobId)?.input.accountId ||
    automatic.data?.config?.accountId ||
    accountId;
  if (selection.value.id)
    return (
      <CollectionDetail
        id={selection.value.id}
        accountId={profileAccountId}
        onBack={() => selection.update({ id: "" })}
      />
    );
  return (
    <div className="weibo-collection-workspace">
      <Header
        title="微博数据采集"
        description="自动发现网盘资源帖，持续跟进资源博主并更新互动与链接数据。"
        action={
          <Button quiet onClick={() => navigate("website-accounts")}>
            管理微博账号
          </Button>
        }
      />
      <AutomaticCollection
        query={automatic}
        workspace={workspace}
        accounts={accounts}
        defaultAccountId={accountId}
      />
      <details className="weibo-manual-collection">
        <summary>补充采集：指定链接、博主或关键词</summary>
        <Panel title="补充采集任务">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run("start", async () => {
                const input = weiboCollectionInput.parse({
                  ...draft.value,
                  accountId,
                  targets: draft.value.targets
                    .split(/\r?\n/)
                    .map((t) => t.trim())
                    .filter(Boolean),
                });
                await ipc("weibo.collection.start", input);
                notify("采集任务已启动，可在下方查看进度和结果。", "info");
              });
            }}
          >
            <div className="weibo-collection-settings">
              <div className="weibo-collection-source">
                <Field label="采集方式">
                  <Select
                    value={draft.value.kind}
                    onValueChange={(kind) =>
                      draft.update({ kind: kind as typeof draft.value.kind })
                    }
                    items={[
                      { value: "links", label: "批量微博链接" },
                      { value: "author", label: "博主主页" },
                      { value: "search", label: "关键词搜索" },
                    ]}
                  />
                </Field>
                <Field
                  label={targetCopy[draft.value.kind].label}
                  hint={targetCopy[draft.value.kind].help}
                >
                  <textarea
                    aria-label={targetCopy[draft.value.kind].label}
                    value={draft.value.targets}
                    rows={4}
                    maxLength={50_000}
                    placeholder={targetCopy[draft.value.kind].placeholder}
                    onChange={(e) => draft.update({ targets: e.target.value })}
                  />
                </Field>
              </div>
              <div className="weibo-collection-options">
                <Field
                  label="采集账号"
                  hint={
                    accountsQuery.data && !accounts.length
                      ? "请先在账号管理添加微博账号并登录。"
                      : "复用账号关联的浏览器环境与网络配置。"
                  }
                >
                  <Select
                    value={accountId}
                    disabled={!accounts.length}
                    onValueChange={(accountId) => draft.update({ accountId })}
                    items={
                      accounts.length
                        ? accounts.map((a) => ({
                            value: a.id,
                            label: `${a.nickname || a.alias} · ${a.status === "connected" ? "已登录" : "需检查登录"}`,
                          }))
                        : [
                            {
                              value: "",
                              label: accountsQuery.loading
                                ? "正在读取账号…"
                                : "暂无微博账号",
                            },
                          ]
                    }
                  />
                </Field>
                <div className="weibo-collection-numbers">
                  <Field label="每个来源最多页数">
                    <input
                      type="number"
                      min={1}
                      max={10}
                      disabled={draft.value.kind === "links"}
                      value={draft.value.pages}
                      onChange={(e) =>
                        draft.update({ pages: Number(e.target.value) })
                      }
                    />
                  </Field>
                  <Field label="本次最多帖子">
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={draft.value.maxPosts}
                      onChange={(e) =>
                        draft.update({ maxPosts: Number(e.target.value) })
                      }
                    />
                  </Field>
                </div>
                <Field label="评论采集">
                  <Select
                    value={String(draft.value.commentPages)}
                    onValueChange={(v) =>
                      draft.update({ commentPages: Number(v) })
                    }
                    items={[
                      { value: "0", label: "仅采集正文" },
                      { value: "1", label: "评论前 1 页（推荐）" },
                      { value: "3", label: "评论最多 3 页" },
                      { value: "5", label: "评论最多 5 页" },
                    ]}
                  />
                </Field>
              </div>
            </div>
            <QueryError
              error={accountsQuery.error}
              loading={accountsQuery.loading}
              onRetry={accountsQuery.reload}
              title="无法读取微博账号"
            />
            {draft.error ? <Notice warning>{draft.error}</Notice> : null}
            <div className="row spread weibo-collection-submit">
              <small className="muted">
                采集只读取数据，无需购买数据接口；评论、短链接和阅读量按实际返回情况记录。
              </small>
              <Button
                primary
                type="submit"
                disabled={
                  busy ||
                  !overview.data ||
                  !accountId ||
                  !draft.value.targets.trim()
                }
              >
                <Play size={15} />
                {pending === "start" ? "正在启动…" : "开始采集"}
              </Button>
            </div>
          </form>
        </Panel>
        <QueryError
          error={collectionReadError(overview.error)}
          loading={overview.loading}
          onRetry={overview.reload}
          title="无法读取采集任务"
        />
        {job ? (
          <Panel aria-label="采集进度">
            <div className="row spread weibo-collection-progress">
              <div>
                <Status
                  kind={
                    job.status === "failed"
                      ? "warning"
                      : job.status === "completed"
                        ? "good"
                        : "normal"
                  }
                >
                  {collectionJobLabels[job.status]}
                </Status>
                <span>{job.message}</span>
              </div>
              <div className="row">
                {job.status === "running" ? (
                  <Button
                    disabled={!!pending}
                    onClick={() =>
                      void run("stop", () =>
                        ipc("weibo.collection.stop", { id: job.id }),
                      )
                    }
                  >
                    <Square size={14} />
                    停止采集
                  </Button>
                ) : job.status !== "completed" ? (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run("resume", () =>
                        ipc("weibo.collection.resume", { id: job.id }),
                      )
                    }
                  >
                    <Play size={14} />
                    继续采集
                  </Button>
                ) : null}
              </div>
            </div>
            <small className="muted">
              已完成 {job.processed} 条 · 新增 {job.added} · 更新 {job.updated}{" "}
              · 跳过 {job.failed} · {formatTime(job.updatedAt)}
            </small>
            {job.warnings.length ? (
              <details className="weibo-collection-warnings">
                <summary>查看 {job.warnings.length} 条采集说明</summary>
                {job.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </details>
            ) : null}
          </Panel>
        ) : overview.loading ? (
          <Loading label="正在读取采集任务…" />
        ) : null}
      </details>
      <Panel
        title="采集结果"
        extra={
          <div className="row">
            <Button
              quiet
              onClick={() => {
                results.reload();
                overview.reload();
              }}
              disabled={results.loading}
            >
              <RefreshCw size={15} />
              刷新本地记录
            </Button>
            <Button
              disabled={!results.data?.total || !!pending}
              onClick={() =>
                void run("export", async () => {
                  const path = await ipc(
                    "weibo.collection.export",
                    filters.value,
                  );
                  if (path) notify("已导出当前筛选的采集结果。", "success");
                })
              }
            >
              <Download size={15} />
              导出筛选结果
            </Button>
          </div>
        }
      >
        <div className="weibo-collection-toolbar">
          <SearchField
            value={filters.value.query}
            placeholder="搜索正文、作者或 UID"
            onChange={(query) => filters.update({ query, page: 1 })}
          />
          <SearchSelect
            label="采集任务"
            items={jobItems}
            value={selectedJob}
            onChange={(jobId) => filters.update({ jobId, page: 1 })}
            placeholder="搜索历史任务"
          />
          <Select
            aria-label="链接筛选"
            value={filters.value.links}
            onValueChange={(links) =>
              filters.update({
                links: links as typeof filters.value.links,
                page: 1,
              })
            }
            items={[
              { value: "all", label: "全部链接类型" },
              { value: "drive", label: "已提取网盘链接" },
              { value: "short", label: "含未解析短链接" },
              { value: "none", label: "未发现链接" },
            ]}
          />
          <Select
            aria-label="结果排序"
            value={filters.value.sort}
            onValueChange={(sort) =>
              filters.update({
                sort: sort as typeof filters.value.sort,
                page: 1,
              })
            }
            items={[
              { value: "collectedAt", label: "最近采集" },
              { value: "publishedAt", label: "最近发布" },
              { value: "likes", label: "点赞最多" },
              { value: "comments", label: "评论最多" },
              { value: "reposts", label: "转发最多" },
            ]}
          />
        </div>
        <QueryError
          error={overview.error ? "" : collectionReadError(results.error)}
          loading={results.loading}
          onRetry={results.reload}
          title="无法读取采集结果"
        />
        {results.loading && !results.data ? (
          <LoadingState label="正在读取采集结果…" />
        ) : results.data?.items.length ? (
          <>
            <div className="table-scroll">
              <table className="weibo-collection-table">
                <thead>
                  <tr>
                    <th>微博内容</th>
                    <th>作者 / 发布时间</th>
                    <th>赞 / 评 / 转</th>
                    <th>阅读</th>
                    <th>资源链接</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {results.data.items.map((post) => (
                    <tr key={post.id}>
                      <td>
                        <button
                          type="button"
                          className="weibo-content-title"
                          onClick={() => selection.update({ id: post.id })}
                        >
                          {post.text.slice(0, 110)}
                          {post.text.length > 110 ? "…" : ""}
                        </button>
                        <small className="muted">
                          采集于 {formatTime(post.collectedAt)}
                        </small>
                      </td>
                      <td>
                        <AuthorLink
                          uid={post.authorId}
                          name={post.author}
                          accountId={profileAccountId}
                        />
                        <small className="muted">
                          {post.publishedAt
                            ? formatTime(post.publishedAt)
                            : post.publishedDisplay || "未提供时间"}
                        </small>
                      </td>
                      <td className="weibo-collection-metric">
                        {post.metrics.likes.display ?? "—"} /{" "}
                        {post.metrics.comments.display ?? "—"} /{" "}
                        {post.metrics.reposts.display ?? "—"}
                      </td>
                      <td>
                        {post.metrics.reads.display ?? (
                          <span className="muted">未提供</span>
                        )}
                      </td>
                      <td>
                        <span>
                          {post.links.some((l) => l.provider)
                            ? `${new Set(post.links.filter((l) => l.provider).map((l) => l.url)).size} 个网盘链接`
                            : "未发现网盘链接"}
                        </span>
                        {post.links.some((l) => !l.resolved) ? (
                          <small className="muted">含未解析短链接</small>
                        ) : null}
                        <small className="muted">
                          {post.commentScope === "notRequested"
                            ? "未采集评论"
                            : post.commentScope === "failed"
                              ? "评论读取受阻"
                              : "评论仅限已取得范围"}
                        </small>
                      </td>
                      <td>
                        <div className="row">
                          <Button
                            quiet
                            size="compact"
                            onClick={() => selection.update({ id: post.id })}
                          >
                            详情
                          </Button>
                          <Button
                            quiet
                            size="compact"
                            aria-label={`查看 ${post.author} 的原帖`}
                            onClick={() =>
                              void run("external", () =>
                                ipc("system.external", { url: post.url }),
                              )
                            }
                          >
                            <ExternalLink size={14} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={results.data.page}
              pageSize={results.data.pageSize}
              total={results.data.total}
              onPageChange={(page) => filters.update({ page })}
              label="微博采集结果分页"
            />
          </>
        ) : results.data ? (
          <Empty
            title={
              filters.value.query ||
              filters.value.jobId ||
              filters.value.links !== "all"
                ? "没有符合筛选的微博"
                : "还没有采集结果"
            }
            compact
          >
            {filters.value.query ||
            filters.value.jobId ||
            filters.value.links !== "all"
              ? "调整筛选条件查看已有结果。"
              : "自动发现并采集的微博会显示在这里，可在上方查看运行状态。"}
          </Empty>
        ) : null}
      </Panel>
    </div>
  );
}
