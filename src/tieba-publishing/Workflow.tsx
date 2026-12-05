import { ArrowRight, Plus } from "lucide-react";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { useIpcQuery } from "../api/useIpcQuery";
import { useAppActions, useAppData, useAppNavigation } from "../state";
import {
  Button,
  Empty,
  Header,
  LoadingState,
  Panel,
  Notice,
  Status,
} from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Tabs, TabList, TabPanel } from "../ui/Tabs";
import { formatTime } from "../lib/format";
import { RepostWorkflow } from "../tieba/RepostWorkflow";
import { PublishingEditor } from "./PublishingEditor";
import { PostStatistics } from "./PostStatistics";
import { useTodayPostStatistics } from "../tieba/TodayPostStatistics";
import {
  tiebaDraftSelectionDefaults,
  tiebaDraftSelectionKey,
  tiebaDraftSelectionSchema,
  type TiebaResourceHandoff,
} from "./draft-selection";
import { publishingBackendPending, publishingStatus } from "./view";
import "./publishing.css";

export default function TiebaPublishingWorkflow() {
  const { data } = useAppData();
  const { command } = useAppActions();
  const { navigate, goBack, previousPage } = useAppNavigation();
  const selection = useLocalDraft(
    tiebaDraftSelectionKey(data!.dataPath),
    tiebaDraftSelectionDefaults,
    tiebaDraftSelectionSchema.parse,
  );
  const snapshot = useIpcQuery("tieba.publishing.snapshot", undefined, {
    keepPrevious: true,
  });
  const todayStats = useTodayPostStatistics(!!snapshot.data?.accounts.length);
  const drafts = snapshot.data?.drafts.filter((draft) => !draft.sourceThreadId && !draft.sourceResourceId) ?? [];
  const current = drafts.find(
    (draft) => draft.id === selection.value.id,
  );
  const unavailable = !!selection.value.id && !!snapshot.data && !current;
  const newDraft = () =>
    selection.update({ id: "", newKey: crypto.randomUUID() });
  if (selection.value.handoff) {
    const handoff = selection.value.handoff;
    return (
      <ResourceHandoff
        key={`${handoff.resourceId}:${handoff.copyId}`}
        workspace={data!.dataPath}
        handoff={handoff}
        snapshot={snapshot}
        onBack={() => {
          selection.update({ handoff: null });
          if (previousPage === "zhidao-publish") goBack();
          else navigate("zhidao-publish");
        }}
      />
    );
  }
  return (
    <div className="tieba-publishing">
      <Header
        title="贴吧资源发帖"
        description="选流量词与网盘资料，审阅后发布到指定贴吧，并核对帖子数据。"
        action={
          <Button quiet onClick={() => navigate("tieba-autocare")}>
            贴吧养号 <ArrowRight size={14} />
          </Button>
        }
      />
      <Tabs
        className="tieba-publishing-tabs"
        value={selection.value.tab}
        onChange={(tab) => selection.update({ tab })}
      >
        <TabList
          label="贴吧资源发帖工作区"
          items={[
            ["compose", "资源发帖"],
            ["statistics", "帖子统计"],
          ]}
        />
        <TabPanel value="compose" keepMounted>
          {publishingBackendPending(snapshot.error) ? (
            <Notice warning>
              贴吧资源发帖等待后端更新。请点击顶部“应用更新并重启”，完成后重试读取。
              <Button quiet size="compact" onClick={snapshot.reload}>
                重试读取
              </Button>
            </Notice>
          ) : (
            <QueryError
              error={snapshot.error}
              loading={snapshot.loading}
              onRetry={snapshot.reload}
            />
          )}
          {!snapshot.data && !snapshot.error ? (
            <LoadingState label="正在读取贴吧发帖工作区…" />
          ) : snapshot.data ? (
            <div className="tieba-publishing-layout">
              <div className="tieba-publishing-main">
                {unavailable ? (
                  <Empty
                    title="原稿件已不在当前空间"
                    action={<Button onClick={newDraft}>新建稿件</Button>}
                  >
                    没有切换到其他稿件，请选择历史记录或新建。
                  </Empty>
                ) : (
                  <PublishingEditor
                    key={`${data!.dataPath}:${current?.id ?? `new-${selection.value.newKey}`}`}
                    formKey={current?.id ?? `new-${selection.value.newKey}`}
                    draft={current}
                    snapshot={snapshot.data}
                    todayStats={todayStats}
                    command={command}
                    onSaved={(value) => {
                      snapshot.setData(value);
                      if (value.savedDraftId)
                        selection.update({ id: value.savedDraftId });
                    }}
                    onDirectoryChange={snapshot.reload}
                    onNewDraft={newDraft}
                  />
                )}
              </div>
              <aside className="tieba-publishing-history">
                <Panel
                  title="发帖记录"
                  extra={
                    <Button size="compact" onClick={newDraft}>
                      <Plus size={14} />
                      新建
                    </Button>
                  }
                >
                  {drafts.length ? (
                    <div
                      className="tieba-publishing-draft-list"
                      aria-label="资源发帖记录"
                    >
                      {drafts.map((draft) => (
                        <button
                          type="button"
                          key={draft.id}
                          aria-current={
                            current?.id === draft.id ? "true" : undefined
                          }
                          onClick={() => selection.update({ id: draft.id })}
                        >
                          <strong>
                            {draft.title || draft.keyword || "未命名稿件"}
                          </strong>
                          <span>
                            {draft.forumName} · {formatTime(draft.updatedAt)}
                          </span>
                          <Status kind={publishingStatus(draft.status).kind}>
                            {publishingStatus(draft.status).label}
                          </Status>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <Empty compact title="还没有资源帖子">
                      先选择流量词、资源和目标贴吧，准备第一篇资源帖子。
                    </Empty>
                  )}
                </Panel>
              </aside>
            </div>
          ) : null}
        </TabPanel>
        <TabPanel value="statistics" keepMounted>
          <PostStatistics todayStats={todayStats} />
        </TabPanel>
      </Tabs>
    </div>
  );
}

function ResourceHandoff({ workspace, handoff, snapshot, onBack }: {
  workspace: string;
  handoff: TiebaResourceHandoff;
  snapshot: ReturnType<typeof useIpcQuery<"tieba.publishing.snapshot">>;
  onBack(): void;
}) {
  const editingSaved = !!handoff.savedDraftId;
  const resources = useIpcQuery("tieba.publishing.repostResources", { urls: [handoff.lookupUrl] }, {
    enabled: !editingSaved,
  });
  const saved = editingSaved ? snapshot.data?.drafts.find((draft) =>
    draft.id === handoff.savedDraftId && draft.sourceResourceId === handoff.resourceId,
  ) : undefined;
  const share = editingSaved
    ? saved?.resources.find(({ resourceId }) => resourceId === handoff.resourceId)
    : resources.data?.find(({ copyId, resourceId }) =>
        copyId === handoff.copyId && resourceId === handoff.resourceId,
      )?.share;
  if (share) {
    const summary = (handoff.summary || share.summary)
      .replace(/https?:\/\/[^\s<>"'，。；）)]+/gi, "")
      .replace(/(?:提取码|访问码)\s*[:：]?\s*[a-z0-9]{4,8}(?![a-z0-9])/gi, "")
      .trim();
    return <RepostWorkflow
      workspace={workspace}
      libraryResource={{ ...share, title: handoff.title, summary, category: handoff.category, image: handoff.image, savedDraftId: saved?.id }}
      librarySnapshot={snapshot}
      onBack={onBack}
    />;
  }
  const read = editingSaved ? snapshot : resources;
  return (
    <Panel title={handoff.title} extra={<Button onClick={onBack}>返回问答发布</Button>}>
      <QueryError error={read.error} loading={read.loading} onRetry={read.reload} />
      {read.loading && !read.data ? (
        <LoadingState compact label={editingSaved ? "正在打开已保存的贴吧草稿…" : "正在读取资源库的本人分享…"} />
      ) : read.data && !read.error ? (
        <Notice warning>
          {editingSaved
            ? "这份草稿已变化，请返回问答发布后重新打开。"
            : "此资源的本人分享暂不可用。请在资源库核对分享后重试。"}
          <Button quiet size="compact" onClick={read.reload}>重试读取</Button>
        </Notice>
      ) : null}
    </Panel>
  );
}
