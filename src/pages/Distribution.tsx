import { useEffect } from "react";
import {
  distributionPlatform,
  listedDistributionPlatforms,
  distributionPlatformId,
  distributionStatus,
  type DistributionPlatformId,
  type DistributionStatus,
} from "../../shared/distribution";
import { useAppData } from "../state";
import { LoadingState, Notice, Panel, Status } from "../ui/primitives";
import { QueryError } from "../ui/QueryError";
import { Tabs, TabList, TabPanel } from "../ui/Tabs";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { useDistribution } from "../distribution/useDistribution";
import { PlatformRules } from "../distribution/PlatformRules";
import { PlatformProgress } from "../distribution/PlatformProgress";
import { PlatformSettings } from "../distribution/PlatformSettings";
import { TaskBoard, BatchHistory } from "../distribution/TaskBoard";
import { channelStatus } from "../distribution/channel-status";
import "../ui/workspace.css";
import "../distribution/distribution.css";

type View = "records" | "rules" | "batches" | "settings";
interface PageState {
  platformId: DistributionPlatformId;
  query: string;
  status: DistributionStatus | "all";
  page: number;
  view: View;
}
const defaultPageState: PageState = {
  platformId: listedDistributionPlatforms.find((platform) => !platform.availability)!.id,
  query: "",
  status: "all",
  page: 1,
  view: "records",
};
export default function DistributionPage() {
  const { data } = useAppData();
  const workspace = data!.dataPath;
  return <DistributionWorkspace key={workspace} workspace={workspace} />;
}
function DistributionWorkspace({ workspace }: { workspace: string }) {
  const ui = useLocalDraft<PageState>(
    `distribution:page:v1:${workspace}`,
    defaultPageState,
    (value) => {
      const saved = value as Partial<PageState>;
      const platformId = distributionPlatformId.safeParse(saved?.platformId).data;
      if (!platformId || distributionPlatform(platformId).availability === "retired")
        return defaultPageState;
      return {
        platformId,
        query:
          typeof saved?.query === "string" ? saved.query.slice(0, 200) : "",
        status: distributionStatus.safeParse(saved?.status).data ?? "all",
        page:
          Number.isSafeInteger(saved?.page) && saved.page! > 0
            ? saved.page!
            : 1,
        view:
          saved?.view === "rules" ||
          saved?.view === "batches" ||
          saved?.view === "settings"
            ? saved.view
            : "records",
      };
    },
  );
  const retiredSelection = distributionPlatform(ui.value.platformId).availability === "retired";
  const { platformId, query, status, page, view } = retiredSelection ? defaultPageState : ui.value;
  useEffect(() => {
    if (retiredSelection) ui.update(defaultPageState);
  }, [retiredSelection, ui.update]);
  const model = useDistribution(platformId, query, status, page);
  const overview = model.overview;
  const item = overview.data?.platforms.find(
    (item) => item.platform.id === platformId,
  );
  const channels = listedDistributionPlatforms
    .map((platform) => {
      const summary = overview.data?.platforms.find(
        (item) => item.platform.id === platform.id,
      );
      return { platform, summary, status: channelStatus(platform, summary) };
    })
    .sort((a, b) => Number(!!a.status?.unavailable) - Number(!!b.status?.unavailable));
  const unavailable = distributionPlatform(platformId).availability === "unavailable";
  const manual = item?.platform.submission === "manual";
  const detailTabs: [View, string][] = [["records", "分发记录"], ["rules", "投稿须知"]];
  if (!manual) detailTabs.push(["batches", "提交历史"]);
  if (!unavailable) detailTabs.push(["settings", "设置"]);
  const activeView = detailTabs.some(([value]) => value === view) ? view : "records";
  return (
    <div className="workspace-frame distribution-workspace">
      <aside className="distribution-platforms" aria-label="分发平台">
        <h2 className="distribution-rail-heading">分发平台</h2>
        <nav aria-label="选择分发平台" tabIndex={0}>
          {channels.map(({ platform, summary, status }) => {
            const count = summary
              ? `${summary.delivered.toLocaleString()} / ${summary.total.toLocaleString()}`
              : overview.error ? "进度读取失败" : "正在读取…";
            const progressLabel = summary ? `已提交 ${count} 条` : count;
            return (
              <button
                type="button"
                key={platform.id}
                aria-current={platformId === platform.id ? "page" : undefined}
                aria-label={[platform.name, status?.label, progressLabel].filter(Boolean).join("，")}
                onClick={() =>
                  ui.update({
                    platformId: platform.id,
                    query: "",
                    status: "all",
                    page: 1,
                    view: "records",
                  })
                }
              >
                <span className="distribution-platform-heading">
                  <span className="distribution-platform-name">{platform.name}</span>
                  {status ? <Status kind={status.kind}>{status.label}</Status> : null}
                </span>
                {summary ? (
                  <span className="distribution-platform-progress">
                    <span className="distribution-platform-counts" title={progressLabel}>{count}</span>
                    <progress
                      max={Math.max(1, summary.total)}
                      value={summary.delivered}
                      aria-hidden="true"
                    />
                  </span>
                ) : (
                  <span className="distribution-platform-counts">{count}</span>
                )}
              </button>
            );
          })}
        </nav>
        {overview.data ? (
          <dl className="distribution-library-summary">
            <div>
              <dt>本人分享</dt>
              <dd>{overview.data.library.readyShares.toLocaleString()} 条</dd>
            </div>
            {overview.data.library.unreadyResources > 0 ? (
              <div>
                <dt>尚无分享链接</dt>
                <dd>{overview.data.library.unreadyResources.toLocaleString()} 份</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </aside>
      <div
        key={platformId}
        className="distribution-main"
        role="region"
        aria-label="平台分发内容"
        tabIndex={0}
      >
        {ui.error ? <Notice warning>{ui.error}</Notice> : null}
        <QueryError
          error={overview.error}
          loading={overview.loading}
          onRetry={overview.reload}
          title="分发进度读取失败"
        />
        {!item && overview.loading ? (
          <Panel>
            <LoadingState label="正在读取分发进度…" />
          </Panel>
        ) : item ? (
          <>
            <PlatformProgress
              item={item}
              model={model}
              onReview={() =>
                ui.update({
                  view: "records",
                  status: "uncertain",
                  query: "",
                  page: 1,
                })
              }
            />
            <Tabs<View>
              value={activeView}
              onChange={(view) => ui.update({ view })}
              className="distribution-detail-tabs"
            >
              <TabList
                label="分发详情"
                items={detailTabs}
              />
              <TabPanel value="records">
                <TaskBoard
                  key={`tasks:${platformId}`}
                  workspace={workspace}
                  platformId={platformId}
                  model={model}
                  query={query}
                  status={status}
                  onQuery={(query) => ui.update({ query, page: 1 })}
                  onStatus={(status) => ui.update({ status, page: 1 })}
                  onPage={(page) => ui.update({ page })}
                />
              </TabPanel>
              <TabPanel value="rules">
                <PlatformRules
                  item={item}
                  workspace={workspace}
                  model={model}
                />
              </TabPanel>
              {!manual ? (
                <TabPanel value="batches">
                  <BatchHistory platformId={platformId} />
                </TabPanel>
              ) : null}
              {unavailable ? null : (
                <TabPanel value="settings">
                  <PlatformSettings item={item} workspace={workspace} model={model} />
                </TabPanel>
              )}
            </Tabs>
          </>
        ) : null}
      </div>
    </div>
  );
}
