import { ArrowLeft, Copy, ExternalLink } from "lucide-react";
import { useIpcQuery } from "../api/useIpcQuery";
import { ipc } from "../api/client";
import { useFeedbackActions } from "../state/feedback";
import { Button, Header, LoadingState, Notice, Panel } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { providerSpecs } from "../../shared/providers";
import type { Provider } from "../../shared/types";
import { formatTime } from "../lib/format";
import { collectionReadError, groupCollectedLinks } from "./collection-view";
import { AuthorLink } from "./AuthorLink";

const sources = {
  body: "正文",
  authorComment: "作者评论",
  comment: "其他用户评论",
};
export function CollectionDetail({
  id,
  accountId,
  onBack,
}: {
  id: string;
  accountId: string;
  onBack(): void;
}) {
  const query = useIpcQuery(
    "weibo.collection.get",
    { id },
    { keepPrevious: true },
  );
  const { notify } = useFeedbackActions();
  const post = query.data?.post;
  const links = post ? groupCollectedLinks(post.links, post.collectedAt) : [];
  const act = async (action: () => Promise<unknown>, message?: string) => {
    try {
      await action();
      if (message) notify(message, "success");
    } catch (e) {
      notify(e instanceof Error ? e.message : "操作失败", "error");
    }
  };
  return (
    <div className="weibo-collection-workspace">
      <Header
        title="微博采集详情"
        action={
          <Button onClick={onBack}>
            <ArrowLeft size={15} />
            返回采集结果
          </Button>
        }
      />
      <QueryError
        error={collectionReadError(query.error)}
        loading={query.loading}
        onRetry={query.reload}
      />
      {query.loading && !post ? (
        <LoadingState label="正在读取微博详情…" />
      ) : null}
      {post ? (
        <>
          <Panel
            title="微博内容"
            extra={
              <Button
                onClick={() =>
                  void act(() => ipc("system.external", { url: post.url }))
                }
              >
                <ExternalLink size={15} />
                查看原帖
              </Button>
            }
          >
            <p className="muted">
              <AuthorLink
                uid={post.authorId}
                name={post.author}
                accountId={accountId}
              />{" "}
              · UID {post.authorId} ·{" "}
              {post.publishedAt
                ? formatTime(post.publishedAt)
                : post.publishedDisplay || "发布时间未提供"}
            </p>
            <div className="weibo-collection-text">{post.text}</div>
            {post.warnings.map((warning, i) => (
              <Notice warning key={i}>
                {warning}
              </Notice>
            ))}
            <p className="muted">
              首次采集 {formatTime(post.firstSeenAt)} · 最新采集{" "}
              {formatTime(post.collectedAt)} · {post.images.length} 张来源图片
            </p>
            <div className="row">
              {post.images.map((url, i) => (
                <Button
                  quiet
                  size="compact"
                  key={url}
                  onClick={() =>
                    void act(() => ipc("system.external", { url }))
                  }
                >
                  查看来源图片 {i + 1}
                </Button>
              ))}
            </div>
          </Panel>
          <Panel title={`提取链接 · ${links.length} 项`}>
            <p className="muted">
              {post.commentScope === "notRequested"
                ? "本次未采集评论。"
                : `评论读取范围内累计 ${post.commentCount} 条（含接口附带的回复），${post.commentScope === "failed" ? "本次读取受阻。" : post.commentScope === "exhausted" ? "当前接口分页已结束。" : "仅取得部分分页。"}`}{" "}
              评论可能折叠或未返回，不能视为全量；链接尚未核验有效性。
              相同链接与提取码合并显示，原始来源记录保留。
              {post.commentsCheckedAt
                ? `评论数据时间 ${formatTime(post.commentsCheckedAt)}。`
                : ""}
            </p>
            {links.length ? (
              <div className="weibo-collection-links">
                {links.map((link) => (
                  <div key={link.key}>
                    <div>
                      <strong>
                        {link.sources
                          .map((source) => sources[source])
                          .join("、")}{" "}
                        ·{" "}
                        {link.provider &&
                        Object.hasOwn(providerSpecs, link.provider)
                          ? providerSpecs[link.provider as Provider].name
                          : "短链接待解析"}
                      </strong>
                      {link.occurrences > 1 ? (
                        <small className="muted">
                          {" "}
                          · {link.occurrences} 条来源记录
                        </small>
                      ) : null}
                      <p>
                        {link.url}
                        {link.code ? `　提取码：${link.code}` : ""}
                      </p>
                      <small className="muted">
                        最近记录于{" "}
                        {formatTime(link.observedAt ?? post.collectedAt)}
                      </small>
                    </div>
                    <Button
                      size="compact"
                      onClick={() =>
                        void act(
                          () =>
                            ipc("system.copyText", {
                              text: `${link.url}${link.code ? ` 提取码：${link.code}` : ""}`,
                            }),
                          "链接已复制。",
                        )
                      }
                    >
                      <Copy size={14} />
                      复制
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">
                当前取得的正文和评论中未发现支持的网盘链接。
              </p>
            )}
          </Panel>
          <Panel title="互动快照 · 最近 30 次">
            <p className="muted">
              阅读、点赞、评论和转发各自保留原始口径。约数不作为精确值；话题阅读、账号累计数据及网盘拉新人数不计入本帖指标。
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>采集时间</th>
                    <th>阅读</th>
                    <th>点赞</th>
                    <th>评论</th>
                    <th>转发</th>
                  </tr>
                </thead>
                <tbody>
                  {query.data!.history.map((sample, i) => (
                    <tr key={`${sample.at}:${i}`}>
                      <td>{formatTime(sample.at)}</td>
                      {(["reads", "likes", "comments", "reposts"] as const).map(
                        (key) => (
                          <td key={key}>
                            {sample.metrics[key].display ?? "未提供"}
                          </td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      ) : null}
    </div>
  );
}
