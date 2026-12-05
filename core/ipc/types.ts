import type {
  Account,
  AppSnapshot,
  BrowserBinding,
  ResourceCopy,
  ResourceInput,
  ShareCheck,
} from "../../shared/types";
import type { ContentFormat, LinkPosition } from "../../shared/channels";
import type { IpcMethod } from "../../shared/ipc";
import type { PublicationPackage } from "../../shared/ipc-commands";
import type { AppPorts } from "../ports";
import type { Database } from "../database";
import type { Repository } from "../repository";
import type { SecretStore } from "../secrets";
import type { TransferQueue } from "../queue";
import type { NoteExporter } from "../notes";
import type { AiService } from "../ai";
import type { KeywordIdeas } from "../ideas";
import type { ResourceExports } from "../resource-export";
import type { StudioService } from "../studio";
import type { TrafficService } from "../traffic";
import type { BitBrowser } from "../bitbrowser";
import type { BulkImporter } from "../bulk";
import type { Operations } from "../operations";
import type { SearchOperations } from "../search";
import type { ShareStatisticsService } from "../share-statistics";
import type { PublicationChecks } from "../publication-checks";
import type { DriveProvider } from "../providers/provider";

/** The transport boundary stays unknown until each handler validates its own input. */
export type IpcHandler = (
  input: unknown,
  method: string,
) => unknown | Promise<unknown>;
export type HandlerMap = Partial<Record<IpcMethod, IpcHandler>>;

/** Composition-root dependencies. Each domain requests only the members it uses. */
export interface HandlerServices {
  driveSync: import("../drive-sync").DriveSync;
  setKeywordLookupBusy(active: boolean): void;
  zhidaoWorkflow: import("../zhidao/publishing-workflow").ZhidaoPublishingWorkflow;
  systemLogs: import("../system-logs").SystemLogs;
  bilibili: import("../bilibili/content").BilibiliContent;
  tiebaParticipation: import("../tieba-participation/service").TiebaParticipation;
  tiebaAutocare: import("../tieba-autocare/service").TiebaAutocare;
  tiebaAutomation: import("../tieba-automation/service").TiebaAutomation;
  tiebaTopics: import("../tieba-topics/service").TiebaTopics;
  tiebaInsights: import("../tieba-insights/service").TiebaInsights;
  tiebaPublishing: import("../tieba-publishing/service").TiebaPublishing;
  tiebaPostStats: import("../tieba-post-stats/service").TiebaPostStats;
  tiebaResourceDiscovery: import("../tieba-resource-discovery/service").TiebaResourceDiscovery;
  tiebaForumCache: import("../tieba/forum-cache").TiebaForumCache;
  zhihuAutocare: import("../zhihu-autocare/service").ZhihuAutocare;
  contentSupply: import("../content-supply/service").ContentSupply;
  intelligentOps: import("../intelligent-operations/service").IntelligentOperations;
  photoPosts: import("../photo-posts").PhotoPosts;
  driveBrowsers: import("../drive-browser-sessions").DriveBrowserSessions;
  baiduDiscovery: import("../baidu-discovery").BaiduDiscovery;
  baiduDiscoveryQuestions: import("../baidu-discovery-questions").BaiduDiscoveryQuestions;
  accountDeletion: import("../account-deletion").AccountDeletion;
  resourceLinks: import("../resource-links").ResourceLinks;
  resourceMcp: import("../resource-mcp/service").ResourceMcp;
  resourceLanding: import("../resource-landing").ResourceLanding;
  resourceCatalogs: import("../resource-catalog").ResourceCatalogs;
  shareCreation: import("../share-creation").ShareCreation;
  shareBackfill: import("../share-backfill").ShareBackfill;
  resourceDeletion: import("../resource-deletion").ResourceDeletion;
  jianshu: import("../jianshu/service").JianshuArticles;
  smzdm: import("../smzdm/service").SmzdmArticles;
  wechat: import("../wechat/service").WechatArticles;
  distribution: import("../distribution").Distribution;
  pipix: import("../pipix/service").PipixSources;
  telegram: import("../telegram/service").TelegramResources;
  zhihu: import("../zhihu/service").ZhihuOperations;
  zhihuParticipation: import("../zhihu-participation/service").ZhihuParticipation;
  environments: import("../browser-environments").BrowserEnvironments;
  environmentQueue: import("../browser-environment-queue").BrowserEnvironmentQueue;
  resourceAnswers: import("../resource-answers").ResourceAnswers;
  weiboPosts: import("../weibo/posts").WeiboPosts;
  weiboWorkspace: import("../weibo/workspace").WeiboWorkspace;
  weiboCollection: import("../weibo/collection").WeiboCollection;
  weiboDiscovery: import("../weibo/discovery").WeiboDiscovery;
  weiboStatistics: import("../weibo/statistics").WeiboStatistics;
  weibo: import("../weibo/marketing").WeiboMarketing;
  csdn: import("../csdn/workflow").CsdnWorkflows;
  websiteAccounts: import("../website-accounts").WebsiteAccounts;
  driveFiles: import("../drive-files").DriveFiles;
  zhidao: import("../zhidao/service").ZhidaoOperations;
  zhidaoPages: import("../zhidao/page-discovery/service").ZhidaoPageDiscovery;
  db: Database;
  repo: Repository;
  secrets: SecretStore;
  queue: TransferQueue;
  notes: NoteExporter;
  ai: AiService;
  ideas: KeywordIdeas;
  resourceExports: ResourceExports;
  studio: StudioService;
  video: import("../video-service").VideoService;
  music: import("../music/service").MusicService;
  traffic: TrafficService;
  bit: BitBrowser;
  bitManagement: import("../bitbrowser-management").BitBrowserManagement;
  importer: BulkImporter;
  operations: Operations;
  insertion: import("../insertion").InsertionService;
  search: SearchOperations;
  shareStatistics: ShareStatisticsService;
  publicationChecks: PublicationChecks;
  dataPath: string;
  ports: AppPorts;
  changed(): void;
  snapshot(resourceId?: string): AppSnapshot;
  account(id: string): Account;
  lockedAccount<T>(id: string, action: () => Promise<T>): Promise<T>;
  authenticated<T>(
    id: string,
    action: (account: Account, provider: DriveProvider) => Promise<T>,
  ): Promise<T>;
  assertNoActiveJobs(id: string): void;
  accountBatches: import("../account-batches").AccountBatches;
  refreshCapacity(id: string): Promise<Account>;
  assertOwnCopy(copy: ResourceCopy): Account;
  checkShare(id: string): Promise<ShareCheck>;
  saveResource(
    input: ResourceInput,
    mode?: "local-draft",
  ): Promise<{ resourceId: string; copyId: string; jobId: string | null }>;
  openBinding(
    binding: BrowserBinding,
    format?: ContentFormat,
    newPage?: boolean,
  ): Promise<{ opened: boolean; url: string }>;
  contentPackage(
    draft: string,
    binding: string | null,
    includeLink: boolean,
    position?: LinkPosition,
  ): Promise<PublicationPackage>;
  hasRunningJobs(): boolean;
  backup(): Promise<string | null>;
  setSwitchingWorkspace(switching: boolean): void;
  invoke(method: string, input?: unknown): Promise<unknown>;
}
