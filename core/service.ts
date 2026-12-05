import { formatShareCopyText } from "../shared/share-link-text";
import { TelegramResources, type ArchiveTransferAdmission } from "./telegram/service";
import { classifyTelegramTitles } from "./telegram/classification";
import { baiduMembershipParserRevision } from "../shared/drive-membership";
import { indexedOwnSource } from "./drive-sync-resource";
import { migrateResourceCategories } from "./resource-category-migration";
import { normalizeResourceCategory } from "../shared/resource-categories";
import { assertResourceStudioAllowed, sharedTitleFromText } from "./resource-studio-policy";
import { DriveSync } from "./drive-sync";
import { AccountBatches } from "./account-batches";
import { providerSpecs } from "../shared/providers";
import { websiteProviderSpecs } from "../shared/website-accounts";
import { supportsDriveBrowser } from "../shared/drive-browser";
import { TiebaPublishing } from "./tieba-publishing/service";
import { TiebaResourceDiscovery } from "./tieba-resource-discovery/service";
import { WeiboCollection } from "./weibo/collection";
import { WeiboDiscovery } from "./weibo/discovery";
import type { DataChangeScope } from "../shared/data-changes";
import { TiebaForumCache } from "./tieba/forum-cache";
import { stopTiebaPublishingForBackup } from "./tieba-publishing/store";
import { TiebaPostStats } from "./tieba-post-stats/service";
import { ZhihuAutocare } from "./zhihu-autocare/service";
import { TiebaAutocare } from "./tieba-autocare/service";
import { TiebaParticipation } from "./tieba-participation/service";
import { TiebaAutomation } from "./tieba-automation/service";
import { TiebaTopics } from "./tieba-topics/service";
import {
  TiebaInsights,
  stopTiebaInsightsForBackup,
} from "./tieba-insights/service";
import { tiebaReplyPublications } from "./tieba-insights/sources";
import { stopTiebaAutomationForBackup } from "./tieba-automation/store";
import { stopTiebaTopicsForBackup } from "./tieba-topics/store";
import { stopTiebaAutocareForBackup } from "./tieba-autocare/store";
import { stopTiebaParticipationForBackup } from "./tieba-participation/store";
import { ResourceCatalogs } from "./resource-catalog";
import { BaiduDiscovery } from "./baidu-discovery";
import { BaiduDiscoveryQuestions } from "./baidu-discovery-questions";
import { createBrowserPlatformPorts } from "./browser-platform-ports";
import { DriveBrowserSessions } from "./drive-browser-sessions";
import { PhotoPosts } from "./photo-posts";
import { JianshuArticles } from "./jianshu/service";
import { JianshuSourceCollector } from "./jianshu/sources";
import { generateJianshuArticle } from "./jianshu/ai";
import { jianshuHandoff } from "./jianshu/handoff";
import { saveContentImage, readContentImage } from "./content-assets";
import { SmzdmArticles } from "./smzdm/service";
import { WechatArticles } from "./wechat/service";
import { PipixSources } from "./pipix/service";
import { ContentSupply } from "./content-supply/service";
import { ZhihuOperations } from "./zhihu/service";
import { IntelligentOperations } from "./intelligent-operations/service";
import { intelligentOperationsStateKey } from "../shared/intelligent-operations";
import { restoreIntelligentOperationsState } from "./intelligent-operations/state";
import { BitBrowserManagement } from "./bitbrowser-management";
import { createEnvironmentStatus } from "./browser-environment-status";
import { BrowserEnvironments } from "./browser-environments";
import { BrowserEnvironmentQueue } from "./browser-environment-queue";
import { ResourceAnswers } from "./resource-answers";
import { ResourceDeletion } from "./resource-deletion";
import { AccountDeletion } from "./account-deletion";
import { completeAccountAlias } from "./account-alias";
import { queryMethods } from "../shared/ipc";
import { ShareCreation } from "./share-creation";
import { ShareBackfill } from "./share-backfill";
import { ResourceLinks } from "./resource-links";
import { ResourceLanding } from "./resource-landing";
import { readLandingFolder } from "./landing-directory";
import {
  assertResourceUnique,
  duplicateResourceError,
} from "./resource-duplicates";
import { normalizeResourceKeywords } from "../shared/resource-keywords";
import { ZhidaoPublishingWorkflow } from "./zhidao/publishing-workflow";
import { resourceTags } from "./resource-tags";
import { hasVerifiedShare } from "../shared/share-status";
import { Distribution } from "./distribution";
import { verifyRecordedOwnShare } from "./owned-resource-intake";
import { coverFilePattern, prepareResourceImages, readResourceCover } from "./cover-assets";
import { InsertionService } from "./insertion";
import { DriveFiles } from "./drive-files";
import { WebsiteAccounts } from "./website-accounts";
import { ZhihuParticipation } from "./zhihu-participation/service";
import { ZhidaoOperations } from "./zhidao/service";
import { ZhidaoPageDiscovery } from "./zhidao/page-discovery/service";
import { createApplicationHandlers } from "./ipc";
import { ResourceMcp } from "./resource-mcp/service";
import type { AppPorts } from "./ports";
export type { AppPorts } from "./ports";
import { PublicationChecks } from "./publication-checks";
import {
  bindingEditorUrl,
  hasVerifiedFormat,
  linkPositionLabels,
  type ContentFormat,
  type LinkPosition,
} from "../shared/channels";
import { mkdir, writeFile, copyFile, readdir, chmod } from "node:fs/promises";
import { join } from "node:path";
import { Database, id, now } from "./database";
import { assertBackupDatabaseFile, fileHash } from "./backups";
import { Repository } from "./repository";
import { SecretStore, type SecretCodec } from "./secrets";
import { AccountMutex, TransferQueue } from "./queue";
import { NoteExporter } from "./notes";
import { AiService } from "./ai";
import { aiProviderJsonRequest } from "./ai-network";
import { fetchJson } from "./http";
import { KeywordIdeas } from "./ideas";
import { ResourceExports } from "./resource-export";
import { StudioService, studioAssetPattern, studioMediaRequest } from "./studio";
import { VideoService } from "./video-service";
import { MusicService, stopMusicForBackup } from "./music/service";
import { readMusicAsset } from "./music/assets";
import { BilibiliContent } from "./bilibili/content";
import { TrafficService } from "./traffic";
import { BitBrowser } from "./bitbrowser";
import { CsdnWorkflows } from "./csdn/workflow";
import { CsdnBrowserEditor } from "./csdn/editor";
import { WeiboMarketing } from "./weibo/marketing";
import { WeiboPosts } from "./weibo/posts";
import { WeiboStatistics } from "./weibo/statistics";
import { WeiboWorkspace } from "./weibo/workspace";
import {
  canUseLinkPosition,
  includesOwnShareLink,
} from "../shared/publication";
import { BulkImporter } from "./bulk";
import { Operations } from "./operations";
import { SearchOperations } from "./search";
import { ShareStatisticsService } from "./share-statistics";
import { AppError, safeMessage } from "./errors";
import { SystemLogs } from "./system-logs";
import { driveMembershipSchema } from "../shared/drive-membership";
import { driveCapacitySchema } from "../shared/drive-capacity";
import { parseShare, validateOutgoingLinks } from "./links";
import { normalizedDirectory, type DriveProvider } from "./providers/provider";
import { resourceTransferDirectory } from "./resource-records";
import { inspectDriveTransferRoot } from "./drive-transfer-inspection";
import { saveTiebaRepostImages } from "./tieba-publishing/repost-images";
import { copySource } from "./resource-drive-links";
import type {
  Account,
  BrowserBinding,
  Provider,
  ResourceInput,
  ResourceCopy,
  ShareCheck,
} from "../shared/types";

export class AppService {
  private keywordLookupBusy = false;
  readonly photoPosts: PhotoPosts;
  readonly driveBrowsers: DriveBrowserSessions;
  readonly baiduDiscovery: BaiduDiscovery;
  readonly baiduDiscoveryQuestions: BaiduDiscoveryQuestions;
  readonly accountDeletion: AccountDeletion;
  readonly resourceLinks: ResourceLinks;
  readonly resourceLanding: ResourceLanding;
  readonly shareCreation: ShareCreation;
  readonly shareBackfill: ShareBackfill;
  readonly zhidaoWorkflow: ZhidaoPublishingWorkflow;
  readonly resourceDeletion: ResourceDeletion;
  readonly smzdm: SmzdmArticles;
  readonly jianshu: JianshuArticles;
  readonly wechat: WechatArticles;
  readonly distribution: Distribution;
  readonly zhihu: ZhihuOperations;
  readonly zhihuAutocare: ZhihuAutocare;
  readonly tiebaAutocare: TiebaAutocare;
  readonly tiebaParticipation: TiebaParticipation;
  readonly tiebaAutomation: TiebaAutomation;
  readonly tiebaTopics: TiebaTopics;
  readonly tiebaInsights: TiebaInsights;
  readonly tiebaPublishing: TiebaPublishing;
  readonly tiebaPostStats: TiebaPostStats;
  readonly tiebaResourceDiscovery: TiebaResourceDiscovery;
  readonly tiebaForumCache: TiebaForumCache;
  readonly zhihuParticipation: ZhihuParticipation;
  readonly intelligentOps: IntelligentOperations;
  readonly pipix: PipixSources;
  readonly telegram: TelegramResources;
  readonly contentSupply: ContentSupply;
  readonly weiboPosts: WeiboPosts;
  readonly weiboStatistics: WeiboStatistics;
  readonly weiboWorkspace: WeiboWorkspace;
  readonly weiboCollection: WeiboCollection;
  readonly weiboDiscovery: WeiboDiscovery;
  readonly weibo: WeiboMarketing;
  readonly csdn: CsdnWorkflows;
  readonly csdnEditor: CsdnBrowserEditor;
  readonly websiteAccounts: WebsiteAccounts;
  readonly environments: BrowserEnvironments;
  readonly environmentQueue: BrowserEnvironmentQueue;
  readonly driveFiles: DriveFiles;
  readonly zhidao: ZhidaoOperations;
  readonly zhidaoPages: ZhidaoPageDiscovery;
  readonly db: Database;
  readonly repo: Repository;
  readonly resourceMcp: ResourceMcp;
  readonly secrets: SecretStore;
  readonly queue: TransferQueue;
  readonly notes: NoteExporter;
  readonly ai: AiService;
  readonly ideas: KeywordIdeas;
  readonly resourceExports: ResourceExports;
  readonly studio: StudioService;
  readonly video: VideoService;
  readonly music: MusicService;
  readonly bilibili: BilibiliContent;
  readonly resourceAnswers: ResourceAnswers;
  readonly resourceCatalogs: ResourceCatalogs;
  readonly traffic: TrafficService;
  readonly bit: BitBrowser;
  readonly bitManagement: BitBrowserManagement;
  readonly importer: BulkImporter;
  readonly operations: Operations;
  readonly insertion: InsertionService;
  readonly search: SearchOperations;
  readonly shareStatistics: ShareStatisticsService;
  readonly publicationChecks: PublicationChecks;
  private readonly handlers: ReturnType<typeof createApplicationHandlers>;
  readonly systemLogs: SystemLogs;
  private switchingWorkspace = false;
  private capacityRequests = new Map<string, Promise<Account>>();
  readonly accountBatches: AccountBatches;
  readonly driveSync: DriveSync;
  readonly mutex = new AccountMutex();
  constructor(
    readonly dataPath: string,
    codec: SecretCodec,
    private providers: Record<Provider, DriveProvider>,
    private ports: AppPorts,
    private changed: (scope?: DataChangeScope) => void,
    dbPath = join(dataPath, "panxu.db"),
  ) {
    this.db = new Database(dbPath);
    this.db.transaction(() => migrateResourceCategories(this.db.db));
    this.systemLogs = new SystemLogs(this.db, dataPath);
    this.repo = new Repository(this.db);
    this.baiduDiscovery = new BaiduDiscovery(this.db, ports, changed);
    this.secrets = new SecretStore(this.db, codec);
    this.resourceMcp = new ResourceMcp(this.repo, this.secrets, dataPath, changed);
    this.distribution = new Distribution(this.db, ports, this.secrets, changed);
    this.environments = new BrowserEnvironments(
      this.db,
      this.secrets,
      ports,
      dataPath,
      changed,
    );
    this.environmentQueue = new BrowserEnvironmentQueue(
      this.db,
      this.environments,
      changed,
    );
    const browserPorts = createBrowserPlatformPorts(
      ports,
      this.environments,
      () => this.bit,
      (image) => readContentImage(dataPath, image),
    );
    this.ports = browserPorts;
    this.websiteAccounts = new WebsiteAccounts(
      this.db,
      browserPorts,
      changed,
      this.environments,
      this.environmentQueue,
    );
    this.zhihu = new ZhihuOperations({
      db: this.db,
      accounts: this.websiteAccounts,
      environments: this.environments,
      queue: this.environmentQueue,
      ports: browserPorts,
      dataPath,
      changed,
    });
    this.weiboPosts = new WeiboPosts({
      db: this.db,
      accounts: this.websiteAccounts,
      dataPath: this.dataPath,
      ports: browserPorts,
      changed,
    });
    this.pipix = new PipixSources({
      db: this.db,
      dataPath,
      ports: browserPorts,
      secrets: this.secrets,
      changed,
      destinations: {
        zhihu: (material) => this.zhihu.saveSource(material),
        weibo: (material, accountId) =>
          this.weiboPosts.saveSource(material, accountId),
      },
    });
    this.notes = new NoteExporter(this.repo, this.secrets, dataPath);
    this.queue = new TransferQueue(
      this.repo,
      providers,
      this.secrets,
      this.notes,
      this.mutex,
      changed,
      (copyId) => this.resourceLinks.afterShareSaved(copyId, true),
      (accountId, action) => this.driveBrowsers.isBound(accountId)
        ? this.driveBrowsers.withRequestSession(accountId, action)
        : action(),
    );
    this.ai = new AiService(this.repo, this.secrets, changed,
      aiProviderJsonRequest(browserPorts.aiFetch ?? browserPorts.openrouterFetch), fetchJson);
    this.telegram = new TelegramResources({
      db: this.db,
      secrets: this.secrets,
      changed,
      fetchPage: (url, init) => this.ports.telegramFetch
        ? this.ports.telegramFetch(url, init)
        : Promise.reject(new AppError("TELEGRAM_UNAVAILABLE", "当前环境无法访问 Telegram。")),
      webSession: this.ports.telegramWebSession,
      enqueue: (input, admission) => this.saveResource(input, undefined, admission),
      createShare: (copyId) => this.invoke("copy.createShare", { copyId }),
      classify: (entries, beforeRequest) => classifyTelegramTitles(this.ai, entries, beforeRequest),
    });
    this.queue.onSettled = (jobId) => this.telegram.transferSettled(jobId);
    this.jianshu = new JianshuArticles({
      repo: this.repo,
      accounts: this.websiteAccounts,
      collector: new JianshuSourceCollector(),
      runInEnvironment: (accountId, action) => this.environments.run({kind:"website",id:accountId}, action),
      resourceCover: async copyId => {
        const resource = this.repo.getResource(this.repo.getCopy(copyId).resourceId);
        if (!resource.coverId) return null;
        const cover = await readResourceCover(dataPath,resource.coverId);
        return saveContentImage(dataPath,await browserPorts.normalizeCover(cover.bytes),`${resource.title} · 封面`);
      },
      port: jianshuHandoff(browserPorts.jianshu, browserPorts),
      resourcePublishedUrls: (resourceId) => this.resourceLinks.publishedUrls(resourceId),
      assertOwnCopy: copy => this.assertOwnCopy(copy),
      assertTarget: copyId => this.search.assertTarget(copyId, null),
      environmentStamp: accountId => this.environments.stamp({kind:"website",id:accountId}),
      generateText: input => generateJianshuArticle(this.ai,input),
      readShareCode: copyId => this.secrets.get(`share:${copyId}`),
      importImages: async () => {
        if (!browserPorts.readWeiboImages) throw new AppError("JIANSHU_IMAGES", "当前窗口不支持选择配图，请使用源码桌面窗口。");
        const files = await browserPorts.readWeiboImages("jianshu");
        return files ? Promise.all(files.map(file => saveContentImage(dataPath,file.bytes,file.name))) : null;
      },
      validateImage: image => readContentImage(dataPath,image),
      changed,
    });
    this.smzdm = new SmzdmArticles({
      repo: this.repo,
      secrets: this.secrets,
      ai: this.ai,
      accounts: this.websiteAccounts,
      port: browserPorts.smzdm,
      saveResource: (input) => this.saveResource(input),
      assertOwnCopy: (copy) => this.assertOwnCopy(copy),
      checkShare: (copyId) => this.checkShare(copyId),
      environmentStamp: (accountId) =>
        this.environments.stamp({ kind: "website", id: accountId }),
      changed,
    });
    this.wechat = new WechatArticles({
      repo: this.repo,
      secrets: this.secrets,
      ai: this.ai,
      accounts: this.websiteAccounts,
      port: browserPorts.wechat,
      dataPath,
      readImage: browserPorts.readWechatImage,
      readClipboardImage: browserPorts.readWechatClipboardImage,
      readRemoteImage: browserPorts.readWechatRemoteImage,
      generateImage: (bytes, prompt) =>
        this.studio.generateReferenceImage(bytes, prompt),
      generateThemeImage: (prompt, size, model, styleReference) =>
        this.studio.generateThemeImage(prompt, size, model, styleReference),
      cropImageToSize: browserPorts.cropImageToSize,
      saveResource: (input) => this.saveResource(input, "local-draft"),
      inspectTransfer: (accountId, source) =>
        this.authenticated(accountId, (account, provider) =>
          inspectDriveTransferRoot(account, provider, source),
        ),
      enqueueTransfer: (input) => this.saveResource(input),
      assertOwnCopy: (copy) => this.assertOwnCopy(copy),
      resourcePublishedUrls: (resourceId) =>
        this.resourceLinks.publishedUrls(resourceId),
      catalogs: {
        wechatSite: (catalogId) => this.resourceCatalogs.wechatSite(catalogId),
        publishForWechat: (catalogId, definition) => this.resourceCatalogs.publishForWechat(catalogId, definition),
        get: (catalogId) => this.resourceCatalogs.get(catalogId),
      },
      environmentStamp: (accountId) =>
        this.environments.stamp({ kind: "website", id: accountId }),
      changed,
    });
    this.zhidao = new ZhidaoOperations(
      this.repo,
      this.secrets,
      this.ai,
      this.ports,
      dataPath,
      changed,
      {
        environments: this.environments,
        pauseQuestionImport: (sourceId) =>
          this.baiduDiscoveryQuestions?.pause(sourceId),
        schedule: (refs, label, action, signal) =>
          this.environmentQueue.schedule(refs, label, action, signal),
        verifyCopy: async (copyId) => {
          const check = await this.checkShare(copyId);
          if (check.status !== "valid")
            throw new AppError(
              "SHARE_INVALID",
              "本人分享未通过实时核验，请检查后再生成或发布。",
            );
        },
        validateWorkflowItem: (item) => this.zhidaoWorkflow.validatePublicationItem(item),
      },
    );
    this.zhidaoPages = new ZhidaoPageDiscovery(
      this.db,
      this.ports.zhidaoPages,
      changed,
    );
    this.ideas = new KeywordIdeas(this.repo, this.ai, changed);
    this.resourceExports = new ResourceExports(this.repo, this.ai, changed);
    this.studio = new StudioService(
      this.repo,
      this.secrets,
      this.ai,
      dataPath,
      (bytes) => ports.normalizeCover(bytes),
      changed,
      studioMediaRequest(browserPorts.aiFetch ?? browserPorts.openrouterFetch),
    );
    this.video = new VideoService(this.db, dataPath, changed, {
      bundlePath: ports.localVideoBundlePath,
      templateEntryPoint: ports.localVideoTemplateEntryPoint,
    });
    this.music = new MusicService({
      db: this.db,
      dataPath,
      secrets: this.secrets,
      request: ports.musicFetch,
      changed,
    });
    this.bilibili = new BilibiliContent({
      db: this.db,
      accounts: this.websiteAccounts,
      video: this.video,
      repo: this.repo,
      dataPath,
      port: ports.bilibili,
      changed,
    });
    this.resourceAnswers = new ResourceAnswers(
      this.repo,
      this.ai,
      this.studio,
      ports,
      changed,
    );
    this.photoPosts = new PhotoPosts({
      repo: this.repo,
      db: this.db,
      ports,
      changed,
      assertOwnCopy: (copy) => this.assertOwnCopy(copy),
      checkShare: (copyId) => this.checkShare(copyId),
    });
    this.traffic = new TrafficService(this.db, this.secrets, changed);
    const readWindowMode = (connector: string, profileId: string): import("../shared/bitbrowser").BitWindowMode | null => {
      const value = this.db.setting<unknown>(`bitWindowMode:${JSON.stringify([connector, profileId])}`, null);
      return value === "headful" || value === "headless" ? value : null;
    };
    this.bit = new BitBrowser(
      async () => ({
        url: this.db.setting("bitUrl", ""),
        key: await this.secrets.get("bit"),
      }),
      undefined,
      (binding, action) => {
        this.environments.syncBinding(binding.id);
        return this.environments.run(
          { kind: "binding", id: binding.id },
          action,
        );
      },
      undefined,
      readWindowMode,
    );
    this.environments.setExternalConfigurationReader((profileId) =>
      this.bit.environmentConfiguration(profileId),
    );
    this.environments.setExternalNetworkChecker((profileId, headless) =>
      this.bit.environmentExitIp(profileId, headless),
    );
    this.environments.setExternalIdleGuard((profileId) =>
      this.bit.assertProfileIdle(profileId),
    );
    this.driveBrowsers = new DriveBrowserSessions({
      repo: this.repo,
      bit: this.bit,
      environments: this.environments,
      locked: (id, action) => this.mutex.run(id, action),
      assertIdle: (id) => this.assertNoActiveJobs(id),
      changed,
    });
    this.importer = new BulkImporter(this.repo, (input) =>
      this.saveResource(input),
    );
    this.operations = new Operations(
      this.repo,
      providers,
      this.secrets,
      this.notes,
      (id) => this.verifyAccount(id),
      changed,
      (...args) => this.driveFiles.archiveVerifiedFile(...args),
    );
    this.insertion = new InsertionService(
      this.db,
      this.repo,
      (id, fn) => this.authenticated(id, fn),
      changed,
      (id) => this.assertNoActiveJobs(id),
    );
    this.search = new SearchOperations(this.repo, this.operations, changed);
    this.publicationChecks = new PublicationChecks(
      this.repo,
      this.search,
      changed,
    );
    this.csdnEditor = new CsdnBrowserEditor(this.bit);
    this.csdn = new CsdnWorkflows({
      environmentStamp: (bindingId) =>
        this.environments.stamp({ kind: "binding", id: bindingId }),
      withEnvironment: (bindingId, action) => {
        this.environments.syncBinding(bindingId);
        return this.environmentQueue.schedule(
          [{ kind: "binding", id: bindingId }],
          "CSDN 内容操作",
          action,
        );
      },
      repo: this.repo,
      search: this.search,
      ai: this.ai,
      editor: this.csdnEditor,
      verifyTarget: async (topicId) => {
        const result = (await this.invoke("search.check", {
          id: topicId,
        })) as ShareCheck;
        if (result.status && result.status !== "valid")
          throw new AppError(
            "SHARE_INVALID",
            result.message || "配套本人分享未通过实时核验，请先恢复分享。",
          );
      },
      contentPackage: (draftId, bindingId, includeLink) =>
        this.contentPackage(draftId, bindingId, includeLink),
      record: (input) => this.invoke("publication.mark", input),
      changed,
    });
    this.weibo = new WeiboMarketing({
      repo: this.repo,
      search: this.search,
      ai: this.ai,
      studio: this.studio,
      websiteAccounts: this.websiteAccounts,
      dataPath: this.dataPath,
      ports: this.ports,
      verifyTarget: async (topicId) => {
        const result = (await this.invoke("search.check", {
          id: topicId,
        })) as ShareCheck;
        if (result.status !== "valid")
          throw new AppError(
            "SHARE_INVALID",
            result.message || "配套本人分享未通过实时核验。",
          );
      },
      contentPackage: (draftId, bindingId, includeLink) =>
        this.contentPackage(draftId, bindingId, includeLink),
      record: (input) => this.invoke("publication.mark", input),
      changed,
    });
    this.shareStatistics = new ShareStatisticsService(
      this.repo,
      (id, fn) => this.authenticated(id, fn),
      changed,
      this.secrets,
    );
    for (const kind of [
      "batch_inspect",
      "split_preview",
      "split_share",
    ] as const)
      this.queue.workers[kind] = (jobId) => this.operations.execute(jobId);
    this.queue.onAccountBlocked = (accountId, stage, message) =>
      this.operations.pauseAccount(accountId, stage, message);
    this.driveFiles = new DriveFiles({
      material: (id) => this.insertion.materialDetail(id),
      db: this.db,
      repo: this.repo,
      secrets: this.secrets,
      afterResourceSaved: (resourceId) =>
        this.resourceLinks.afterResourceSaved(resourceId),
      afterShareSaved: (copyId) => this.resourceLinks.afterShareSaved(copyId),
      changed,
      authenticated: (id, action) => this.authenticated(id, action),
      assertNoActiveJobs: (id) => this.assertNoActiveJobs(id),
    });
    this.environments.addGuard((refs) => {
      for (const ref of refs) {
        if (ref.kind === "drive") this.assertNoActiveJobs(ref.id);
        if (ref.kind === "zhidao") this.zhidao.assertAccountIdle(ref.id);
        if (
          ref.kind === "website" &&
          (this.websiteAccounts.isBusy ||
            this.weiboPosts.isBusy ||
            this.weibo.isBusy)
        )
          throw new AppError(
            "ENVIRONMENT_BUSY",
            "此环境的平台任务正在执行，请完成后再修改。",
          );
        if (ref.kind === "binding" && this.csdn.isBusy)
          throw new AppError(
            "ENVIRONMENT_BUSY",
            "发布任务正在执行，请完成后再修改环境。",
          );
      }
    });
    const environmentStatus = createEnvironmentStatus({
      db: this.db,
      environments: this.environments,
      posts: () => this.weiboPosts.list(),
      marketing: () => this.weibo.history(),
      csdn: () => this.csdn.history(),
    });
    this.bitManagement = new BitBrowserManagement({
      readWindowMode,
      saveWindowMode: (connector, profileId, mode) => { this.db.setSetting(`bitWindowMode:${JSON.stringify([connector, profileId])}`, mode); changed(); },
      readIdlePolicy: (key) => this.db.setting<number>(`bitIdle:${key}`, 0),
      saveIdlePolicy: (key, minutes) => { this.db.setSetting(`bitIdle:${key}`, minutes); changed(); },
      bit: this.bit,
      environments: this.environments,
      connector: () => this.db.setting("bitUrl", ""),
      accountState: (ref) => environmentStatus.account(ref),
      pendingOperations: (refs) => environmentStatus.pending(refs),
      openAccount: async (ref) => {
        if (ref.kind === "drive")
          return this.driveBrowsers.open(ref.id).then(() => true);
        if (ref.kind === "website") return this.websiteAccounts.login(ref.id);
        if (ref.kind === "zhidao") return this.zhidao.login(ref.id);
        const binding = this.repo
          .bindings()
          .find((binding) => binding.id === ref.id);
        if (!binding)
          throw new AppError("NOT_FOUND", "发布账号映射不存在，请刷新后重试。");
        return this.openBinding(binding);
      },
    });
    this.weiboStatistics = new WeiboStatistics({
      db: this.db,
      accounts: this.websiteAccounts,
      ports: this.ports,
      changed,
      posts: (accountId) => this.weiboPosts.list(accountId),
      marketing: () => this.weibo.history(),
    });
    this.weiboCollection = new WeiboCollection({ db: this.db, accounts: this.websiteAccounts, ports: this.ports, changed: () => changed("weibo.collection") });
    this.weiboDiscovery = new WeiboDiscovery({ db: this.db, collection: this.weiboCollection, accounts: this.websiteAccounts, changed: () => changed("weibo.collection") });
    this.weiboWorkspace = new WeiboWorkspace({
      db: this.db,
      accounts: this.websiteAccounts,
      posts: this.weiboPosts,
      marketing: this.weibo,
      statistics: this.weiboStatistics,
      ai: this.ai,
      changed,
    });
    this.resourceDeletion = new ResourceDeletion({
      repo: this.repo,
      driveFiles: this.driveFiles,
      hasRunningJobs: () => this.queue.isBusy || this.hasRunningJobs(),
      changed,
    });
    this.resourceLinks = new ResourceLinks({
      repo: this.repo,
      secrets: this.secrets,
      fetch: this.ports.resourceLinksFetch,
      reportSyncError: (resourceId, error) =>
        this.systemLogs.capture("resourceLinks.sync", error, { id: resourceId }),
      changed: () => this.changed(),
      authenticated: (accountId, action) =>
        this.authenticated(accountId, action),
      assertMutable: (resourceId) =>
        this.resourceDeletion.assertMutable(resourceId),
      assertIdle: (accountId) => this.assertNoActiveJobs(accountId),
    });
    this.resourceLanding = new ResourceLanding({
      repo: this.repo,
      ai: this.ai,
      links: this.resourceLinks,
      changed: () => this.changed(),
      readContent: (copyId, fileId, limit) =>
        this.driveFiles.readContent(copyId, fileId, limit),
      readFolderContent: (copyId, folderId) =>
        this.authenticated(
          this.repo.getCopy(copyId).accountId,
          (account, provider) => {
            const copy = this.repo.getCopy(copyId);
            if (copy.accountId !== account.id)
              throw new AppError("COPY_MISMATCH", "资源账号已变化，请重新读取。");
            return readLandingFolder(account, provider, copy, folderId);
          },
        ),
      readLocal: this.ports.readLandingDocument,
    });
    this.accountDeletion = new AccountDeletion({
      repo: this.repo,
      resources: this.resourceDeletion,
      hasRunningJobs: () =>
        this.hasRunningJobs({ ignoreAccountDeletion: true }) ||
        this.resourceDeletion.isBusy,
      locked: (id, action) => this.mutex.run(id, action),
      clearSession: (id) => this.ports.clearSession(id),
      changed,
    });
    this.shareCreation = new ShareCreation({
      withSession: (accountId, action) =>
        this.driveBrowsers.isBound(accountId)
          ? this.driveBrowsers.withRequestSession(accountId, action)
          : action(),
      repo: this.repo,
      secrets: this.secrets,
      driveFiles: this.driveFiles,
      hasRunningJobs: () =>
        this.hasRunningJobs({
          ignoreDiscoveryQuestions: true,
          ignoreResearchWindows: true,
        }),
      assertIdle: (accountId) => this.assertNoActiveJobs(accountId, true),
      assertMutable: (resourceId) =>
        this.resourceDeletion.assertMutable(resourceId),
      authenticated: (accountId, action) =>
        this.authenticated(accountId, action),
      changed,
    });
    this.baiduDiscoveryQuestions = new BaiduDiscoveryQuestions({
      repo: this.repo,
      store: this.zhidao.store,
      shares: this.shareCreation,
      changed,
    });
    this.shareBackfill = new ShareBackfill({
      repo: this.repo,
      secrets: this.secrets,
      authenticated: (accountId, action) => this.authenticated(accountId, action),
      assertIdle: (accountId) => this.assertNoActiveJobs(accountId, false, true),
      assertMutable: (resourceId) => this.resourceDeletion.assertMutable(resourceId),
      afterSaved: async (copyId) => {
        this.notes.enqueue(copyId);
        await this.notes.flush();
      },
      changed,
    });
    this.zhidaoWorkflow = new ZhidaoPublishingWorkflow({
      repo: this.repo,
      ai: this.ai,
      ports: this.ports,
      secrets: this.secrets,
      saveResource: (input) => this.saveResource(input),
      shareCreation: this.shareCreation,
      checkShare: (id) => this.checkShare(id),
      resourcePublishedUrls: (resourceId) => {
        const links = this.resourceLinks.publishedUrls(resourceId);
        return { ...links, revision: links.revision ?? "" };
      },
      publication: {
        get: (id) => this.zhidao.store.run(id),
        start: (...args) => this.zhidao.startWorkflowPublication(...args),
      },
      changed,
    });
    this.resourceCatalogs = new ResourceCatalogs(
      this.repo,
      this.ports,
      this.websiteAccounts,
      changed,
      (key) => this.secrets.get(key),
      this.resourceLinks,
      this.ai,
      (catalogId, snapshot) => this.wechat.createCatalogDraft(catalogId, snapshot),
    );
    this.zhihuParticipation = new ZhihuParticipation({
      db: this.db,
      accounts: this.websiteAccounts,
      ports: browserPorts,
      zhihu: this.zhihu,
      dataPath,
      changed,
    });
    this.intelligentOps = new IntelligentOperations({
      accountOwnedByRules: (accountId) =>
        this.zhihuAutocare?.owns(accountId) ?? false,
      db: this.db,
      repo: this.repo,
      accounts: this.websiteAccounts,
      environments: this.environments,
      zhihu: this.zhihu,
      weiboPosts: this.weiboPosts,
      weiboStatistics: this.weiboStatistics,
      ai: this.ai,
      dataPath: this.dataPath,
      changed,
      zhihuParticipation: this.zhihuParticipation,
    });
    this.contentSupply = new ContentSupply({
      db: this.db,
      dataPath: this.dataPath,
      pipix: this.pipix,
      ai: this.ai,
      changed,
      operations: () => this.intelligentOps.snapshot(),
      linkMaterial: (planId, materialId, accountId) =>
        this.intelligentOps.linkSuppliedMaterial(planId, materialId, accountId),
      destinations: {
        zhihu: (material) => this.zhihu.saveSource(material),
        weibo: (material, accountId) =>
          this.weiboPosts.saveSource(material, accountId),
      },
    });
    this.zhihuAutocare = new ZhihuAutocare({
      db: this.db,
      dataPath,
      zhihu: this.zhihu,
      pipix: this.pipix,
      ai: this.ai,
      operations: this.intelligentOps,
      participation: this.zhihuParticipation,
      changed,
    });
    this.tiebaAutocare = new TiebaAutocare({
      db: this.db,
      accounts: this.websiteAccounts,
      environments: this.environments,
      queue: this.environmentQueue,
      ports: browserPorts,
      dataPath,
      changed,
    });
    this.tiebaParticipation = new TiebaParticipation({
      db: this.db,
      accounts: this.websiteAccounts,
      environments: this.environments,
      queue: this.environmentQueue,
      ports: browserPorts,
      ai: this.ai,
      dataPath,
      changed,
    });
    this.tiebaAutomation = new TiebaAutomation({
      db: this.db,
      participation: this.tiebaParticipation,
      accounts: this.websiteAccounts,
      environments: this.environments,
      dataPath,
      changed,
    });
    this.tiebaTopics = new TiebaTopics({
      db: this.db,
      accounts: this.websiteAccounts,
      environments: this.environments,
      queue: this.environmentQueue,
      ports: browserPorts,
      ai: this.ai,
      dataPath,
      changed,
      readImages: () =>
        ports.readWeiboImages?.("tieba") ?? Promise.resolve(null),
    });
    this.tiebaPublishing = new TiebaPublishing({
      db: this.db,
      repo: this.repo,
      search: this.search,
      accounts: this.websiteAccounts,
      environments: this.environments,
      queue: this.environmentQueue,
      ports: browserPorts,
      secrets: this.secrets,
      repostTransfer: {
        inspect: (accountId, source) =>
          this.authenticated(accountId, (account, provider) =>
            inspectDriveTransferRoot(account, provider, source),
          ),
        enqueue: (input) => this.saveResource(input),
      },
      saveRepostImages: async (resourceId, urls) => {
        const result = await saveTiebaRepostImages(resourceId, urls, {
          db: this.db,
          repo: this.repo,
          dataPath,
          ports: browserPorts,
          assertMutable: (id) => this.resourceDeletion.assertMutable(id),
        });
        if (result.added) {
          for (const copy of this.repo.getResource(resourceId).copies) {
            if (copy.status === "ready") this.notes.enqueue(copy.id);
          }
          await this.notes.flush();
        }
        return result;
      },
      dataPath,
      changed,
    });
    this.tiebaPostStats = new TiebaPostStats({
      db: this.db,
      accounts: this.websiteAccounts,
      environments: this.environments,
      queue: this.environmentQueue,
      browser: browserPorts.tiebaPostStats,
      publications: () => [
        ...this.tiebaPublishing.publications(),
        ...this.tiebaTopics.publications(),
      ],
      changed,
    });
    this.tiebaResourceDiscovery = new TiebaResourceDiscovery(this.db, () =>
      changed("tieba.discovery"),
    );
    this.tiebaForumCache = new TiebaForumCache(this.db, () =>
      changed("tieba.analysis.forumCache"),
    );
    this.tiebaInsights = new TiebaInsights({
      db: this.db,
      accounts: this.websiteAccounts,
      environments: this.environments,
      queue: this.environmentQueue,
      ports: browserPorts,
      automation: this.tiebaAutomation,
      publications: () => [
        ...tiebaReplyPublications(this.db),
        ...this.tiebaTopics.publications(),
      ],
      dataPath,
      changed,
    });
    this.accountBatches = new AccountBatches({
      db: this.db, changed,
      resolve: (scope, accountId, provider) => {
        const kind=scope==="drive"?"drive":provider==="baidu-zhidao"?"zhidao":"website";
        const a=scope==="drive"?this.repo.getAccount(accountId):kind==="zhidao"?{...this.zhidao.store.account(accountId),provider:"baidu-zhidao"}:this.websiteAccounts.get(accountId);
        const link=this.db.get<{environment_id:string}>("SELECT environment_id FROM browser_environment_accounts WHERE kind=? AND account_id=?",kind,accountId);
        return {id:a.id,alias:a.alias,provider:a.provider,providerName:a.provider==="baidu-zhidao"?"百度知道":scope==="drive"?providerSpecs[a.provider as import("../shared/types").Provider].name:websiteProviderSpecs[a.provider as import("../shared/website-accounts").WebsiteProvider].name,enabled:!("enabled" in a)||!!a.enabled,environmentId:link?.environment_id??null,key:link?.environment_id??`${kind}:${a.id}`};
      },
      available: environmentId => this.environments.available([environmentId]),
      perform: async (input, accountId) => {
        if(input.scope==="drive"){
          const account=await this.invoke(input.action==="verify"?"account.check":"account.capacity",{id:accountId}) as Account;
          if(account.status!=="connected")throw new AppError("AUTH_EXPIRED",account.error||"账号登录已失效，请在原环境完成登录。");
          return [...new Set([account.capacity?.error,account.membership?.error].filter(Boolean))].join("；")||null;
        }
        const account=await this.invoke(input.provider==="baidu-zhidao"?"zhidao.account.check":"websiteAccounts.check",{id:accountId}) as {status:string;message?:string;unverified?:boolean};
        if(account.status!=="connected"||account.unverified)throw new AppError("AUTH_EXPIRED",account.message||"当前账号未通过登录核验，请在原环境完成登录。");
        return null;
      },
    });
    this.driveSync = new DriveSync({
      db: this.db,
      account: (accountId) => this.repo.getAccount(accountId),
      supported: (account) => !!this.providers[account.provider].listPage,
      environment: (accountId) => {
        const account = this.repo.getAccount(accountId);
        if (!supportsDriveBrowser(account.provider))
          return JSON.stringify({engine:"electron",profileId:`persist:panxu-${accountId}`,provider:account.provider,uid:account.uid});
        if (!this.db.get("SELECT 1 FROM browser_environment_accounts WHERE kind='drive' AND account_id=?", accountId))
          this.environments.registerAccount({ kind: "drive", id: accountId });
        return JSON.stringify(this.environments.stamp({ kind: "drive", id: accountId }));
      },
      withAccount: (accountId, action, signal) => {
        const account = this.repo.getAccount(accountId);
        if (!supportsDriveBrowser(account.provider))
          return this.authenticated(accountId, action);
        return this.environmentQueue.schedule(
          [{ kind: "drive", id: accountId }], "网盘目录同步与资源登记",
          () => this.authenticated(accountId, action), signal,
        );
      },
      changed,
    });
    this.handlers = createApplicationHandlers({
      driveSync: this.driveSync,
      accountBatches: this.accountBatches,
      systemLogs: this.systemLogs,
      tiebaAutomation: this.tiebaAutomation,
      tiebaTopics: this.tiebaTopics,
      tiebaInsights: this.tiebaInsights,
      tiebaPublishing: this.tiebaPublishing,
      tiebaPostStats: this.tiebaPostStats,
      tiebaResourceDiscovery: this.tiebaResourceDiscovery,
      tiebaForumCache: this.tiebaForumCache,
      tiebaParticipation: this.tiebaParticipation,
      tiebaAutocare: this.tiebaAutocare,
      zhihuAutocare: this.zhihuAutocare,
      zhihuParticipation: this.zhihuParticipation,
      contentSupply: this.contentSupply,
      intelligentOps: this.intelligentOps,
      photoPosts: this.photoPosts,
      lockedAccount: (id, action) => this.mutex.run(id, action),
      driveBrowsers: this.driveBrowsers,
      baiduDiscovery: this.baiduDiscovery,
      baiduDiscoveryQuestions: this.baiduDiscoveryQuestions,
      accountDeletion: this.accountDeletion,
      resourceLinks: this.resourceLinks,
      resourceMcp: this.resourceMcp,
      resourceLanding: this.resourceLanding,
      resourceCatalogs: this.resourceCatalogs,
      shareCreation: this.shareCreation,
      resourceDeletion: this.resourceDeletion,
      shareBackfill: this.shareBackfill,
      smzdm: this.smzdm,
      jianshu: this.jianshu,
      wechat: this.wechat,
      distribution: this.distribution,
      zhihu: this.zhihu,
      pipix: this.pipix,
      telegram: this.telegram,
      weiboStatistics: this.weiboStatistics,
      bitManagement: this.bitManagement,
      environments: this.environments,
      environmentQueue: this.environmentQueue,
      weibo: this.weibo,
      weiboPosts: this.weiboPosts,
      weiboWorkspace: this.weiboWorkspace,
      weiboCollection: this.weiboCollection,
      weiboDiscovery: this.weiboDiscovery,
      csdn: this.csdn,
      websiteAccounts: this.websiteAccounts,
      driveFiles: this.driveFiles,
      zhidao: this.zhidao,
      zhidaoWorkflow: this.zhidaoWorkflow,
      setKeywordLookupBusy: (active) => { this.keywordLookupBusy = active; changed(); },
      zhidaoPages: this.zhidaoPages,
      db: this.db,
      repo: this.repo,
      secrets: this.secrets,
      queue: this.queue,
      notes: this.notes,
      ai: this.ai,
      ideas: this.ideas,
      resourceExports: this.resourceExports,
      studio: this.studio,
      resourceAnswers: this.resourceAnswers,
      video: this.video,
      music: this.music,
      bilibili: this.bilibili,
      traffic: this.traffic,
      bit: this.bit,
      importer: this.importer,
      operations: this.operations,
      insertion: this.insertion,
      search: this.search,
      shareStatistics: this.shareStatistics,
      publicationChecks: this.publicationChecks,
      dataPath: this.dataPath,
      ports: this.ports,
      changed: () => this.changed(),
      snapshot: (resourceId) => this.snapshot(resourceId),
      account: (id) => this.account(id),
      authenticated: (id, fn) => this.authenticated(id, fn),
      assertNoActiveJobs: (id) => this.assertNoActiveJobs(id),
      refreshCapacity: (id) => this.refreshCapacity(id),
      assertOwnCopy: (copy) => this.assertOwnCopy(copy),
      checkShare: (id) => this.checkShare(id),
      saveResource: (input, mode) => this.saveResource(input, mode),
      openBinding: (binding, format, newPage) => this.openBinding(binding, format, newPage),
      contentPackage: (draft, binding, includeLink, position) =>
        this.contentPackage(draft, binding, includeLink, position),
      hasRunningJobs: () => this.hasRunningJobs(),
      backup: () => this.backup(),
      setSwitchingWorkspace: (switching) => {
        if (switching) this.intelligentOps.scheduler(false);
        this.tiebaAutocare.scheduler(!switching);
        this.tiebaAutomation.start(!switching);
        this.tiebaInsights.start(!switching);
        this.music.start(!switching);
        this.telegram.scheduler(!switching);
        this.switchingWorkspace = switching;
      },
      invoke: (method, raw) => this.invoke(method, raw),
    });
    this.tiebaAutocare.scheduler(true);
    this.music.start();
    this.telegram.scheduler(true);
  }
  snapshot(resourceId?: string) {
    return {
      ...this.repo.snapshot((key) => this.secrets.has(key), this.dataPath, resourceId),
      tiebaDiscoveryTasks: this.tiebaResourceDiscovery.activeTasks(),
      telegramTasks: this.telegram.activeTasks(),
    };
  }
  assertUpdateIdle(activeOperations = 0) {
    if (
      this.switchingWorkspace ||
      activeOperations ||
      this.queue.isBusy ||
      this.resourceDeletion.isBusy ||
      this.resourceLinks.isBusy ||
      this.resourceLanding.isBusy ||
      this.hasRunningJobs() ||
      this.ports.collectionWebSession?.isOpen()
    )
      throw new AppError(
        "UPDATE_TASKS_RUNNING",
        "仍有任务、网页采集窗口、工作空间切换或其他操作正在进行，请完成或关闭后再安装更新。",
      );
  }
  private account(id: string) {
    const a = this.repo.getAccount(id);
    if (!a.enabled)
      throw new AppError("ACCOUNT_DISABLED", "该账号已停用，请先启用。");
    return a;
  }
  private async verifyAccount(accountId: string) {
    try {
      const account = this.account(accountId),
        identity = await this.providers[account.provider].identity(account);
      if (account.uid && identity.uid !== account.uid)
        throw new AppError(
          "ACCOUNT_UID_MISMATCH",
          "此登录窗口的UID与原账号不同。请退出后登录原账号，或新建账号记录。",
        );
      const duplicate = this.repo
        .accounts()
        .find(
          (a) =>
            a.id !== account.id &&
            a.provider === account.provider &&
            a.uid === identity.uid,
        );
      if (duplicate)
        throw new AppError(
          "DUPLICATE_ACCOUNT",
          `此UID已绑定「${duplicate.alias}」，请使用该账号记录。`,
        );
      if (supportsDriveBrowser(account.provider)) {
        if (
          !this.db.get(
            "SELECT account_id FROM browser_environment_accounts WHERE kind='drive' AND account_id=?",
            account.id,
          )
        )
          this.environments.registerAccount({ kind: "drive", id: account.id });
        this.environments.confirm(
          { kind: "drive", id: account.id },
          identity.uid,
        );
      }
      this.db.run(
        "UPDATE accounts SET uid=?,status=?,verified_at=?,error=NULL,updated_at=? WHERE id=?",
        identity.uid,
        "connected",
        now(),
        now(),
        account.id,
      );
      completeAccountAlias(this.db, account.id, identity.nickname);
      this.changed();
      return this.repo.getAccount(account.id);
    } catch (error) {
      this.db.run(
        "UPDATE accounts SET status=CASE WHEN ? THEN 'expired' ELSE status END,error=?,updated_at=? WHERE id=?",
        Number(
          error instanceof AppError &&
            [
              "AUTH_EXPIRED",
              "ACCOUNT_UID_MISMATCH",
              "DUPLICATE_ACCOUNT",
            ].includes(error.code),
        ),
        safeMessage(error),
        now(),
        accountId,
      );
      this.changed();
      throw error;
    }
  }
  private capacityError(accountId: string, error: unknown) {
    const account = this.repo.getAccount(accountId);
    if (!account.enabled || !account.uid) return;
    this.db.setSetting(`account:capacity:${accountId}`, {
      ownerUid: account.uid,
      value: account.capacity?.value ?? null,
      updatedAt: account.capacity?.updatedAt ?? null,
      attemptedAt: now(),
      error: safeMessage(error),
    });
    this.db.setSetting(`account:membership:${accountId}`, {
      ownerUid: account.uid,
      value: account.membership?.value ?? null,
      parserRevision: account.membership?.parserRevision,
      updatedAt: account.membership?.updatedAt ?? null,
      attemptedAt: now(),
      error: safeMessage(error),
    });
    this.changed();
  }
  private async readMembership(account: Account) {
    if (!account.uid || !account.enabled || account.status !== "connected") return;
    const previous=account.membership;
    try {
      const provider=this.providers[account.provider];
      const value=driveMembershipSchema.parse(provider.membership ? await provider.membership(account) : {status:"unknown",tier:null,expiresAt:null});
      if (value.status === "unknown" && previous?.value && previous.value.status !== "unknown")
        throw new AppError("MEMBERSHIP_UNAVAILABLE", "平台未返回可确认的会员状态，请稍后刷新。");
      const current=this.repo.getAccount(account.id);
      if (!current.enabled || current.uid!==account.uid) return;
      const time=now();
      this.db.setSetting(`account:membership:${account.id}`,{ownerUid:account.uid,value,parserRevision:account.provider==="baidu"?baiduMembershipParserRevision:undefined,updatedAt:time,attemptedAt:time,error:null});
    } catch(error) {
      const current=this.repo.getAccount(account.id);
      if (!current.enabled || current.uid!==account.uid) return;
      this.db.setSetting(`account:membership:${account.id}`,{ownerUid:account.uid,value:previous?.value??null,parserRevision:previous?.parserRevision,updatedAt:previous?.updatedAt??null,attemptedAt:now(),error:safeMessage(error)});
    }
    this.changed();
  }
  private async readCapacity(account: Account) {
    try {
      const provider = this.providers[account.provider];
      if (!provider.capacity)
        throw new AppError(
          "CAPACITY_UNSUPPORTED",
          "当前网盘连接尚不支持容量查询。",
        );
      const parsed = driveCapacitySchema.safeParse(
        await provider.capacity(account),
      );
      if (!parsed.success)
        throw new AppError(
          "CAPACITY_UNAVAILABLE",
          "网盘返回的容量数据不完整，请稍后刷新。",
        );
      const current = this.repo.getAccount(account.id);
      if (!current.enabled || current.uid !== account.uid) return current;
      const time = now();
      this.db.setSetting(`account:capacity:${account.id}`, {
        ownerUid: account.uid,
        value: parsed.data,
        updatedAt: time,
        attemptedAt: time,
        error: null,
      });
      this.changed();
    } catch (error) {
      if (error instanceof AppError && error.code === "AUTH_EXPIRED") {
        this.db.run(
          "UPDATE accounts SET status='expired',error=?,updated_at=? WHERE id=?",
          safeMessage(error),
          now(),
          account.id,
        );
      }
      this.capacityError(account.id, error);
    }
    await this.readMembership(this.repo.getAccount(account.id));
    return this.repo.getAccount(account.id);
  }
  private refreshCapacity(accountId: string): Promise<Account> {
    const pending = this.capacityRequests.get(accountId);
    if (pending) return pending;
    const task = this.mutex.run(accountId, async () => {
      let account: Account;
      try {
        account = await this.verifyAccount(accountId);
      } catch (error) {
        this.capacityError(accountId, error);
        throw error;
      }
      return this.readCapacity(account);
    });
    this.capacityRequests.set(accountId, task);
    void task
      .finally(() => this.capacityRequests.delete(accountId))
      .catch(() => {});
    return task;
  }
  async authenticated<T>(
    accountId: string,
    fn: (account: Account, provider: DriveProvider) => Promise<T>,
  ) {
    return this.mutex.run(accountId, async () => {
      const a = await this.verifyAccount(accountId);
      return fn(a, this.providers[a.provider]);
    });
  }
  async invoke(method: string, raw: unknown = undefined): Promise<unknown> {
    try {
      if (
        this.accountDeletion?.isBusy &&
        method !== "snapshot" &&
        method !== "account.remove" &&
        !(queryMethods as readonly string[]).includes(method)
      )
        throw new AppError(
          "ACCOUNT_DELETE_BUSY",
          "正在清理本地账号，请等待完成后再操作。",
        );
      if (this.switchingWorkspace && method !== "snapshot")
        throw new AppError(
          "WORKSPACE_SWITCHING",
          "工作空间正在切换，请等待应用重启。",
        );
      const object = raw ?? {};
      return await this.handlers.invoke(method, object);
    } catch (error) {
      this.systemLogs.capture(method, error, raw);
      throw error;
    }
  }

  private assertNoActiveJobs(
    accountId: string,
    allowShareCreation = false,
    allowShareBackfill = false,
  ) {
    if (!allowShareBackfill && this.shareBackfill?.busyAccount(accountId))
      throw new AppError(
        "ACTIVE_JOBS",
        "此夸克账号正在补录分享，请先暂停并等待核对完成。",
      );
    if (
      !allowShareCreation &&
      this.baiduDiscoveryQuestions?.busyAccount(accountId)
    )
      throw new AppError(
        "ACTIVE_JOBS",
        "此账号正在为长尾词创建分享，请等待完成。",
      );
    if (!allowShareCreation && this.shareCreation?.busyAccount(accountId))
      throw new AppError("ACTIVE_JOBS", "此账号正在创建新分享，请等待完成。");
    if (this.driveFiles?.busyAccount(accountId))
      throw new AppError("ACTIVE_JOBS", "此账号正在管理网盘文件，请等待完成。");
    if (this.insertion?.busyAccount(accountId))
      throw new AppError(
        "ACTIVE_JOBS",
        "此账号正在执行批量插入，请先取消并等待结束。",
      );
    if (
      this.db.get(
        "SELECT j.id FROM jobs j JOIN copies c ON c.id=j.copy_id WHERE c.account_id=? AND j.stage IN ('queued','preflight','transferring','verifying','sharing','archiving') LIMIT 1",
        accountId,
      )
    )
      throw new AppError(
        "ACTIVE_JOBS",
        "此账号有正在执行的任务，请先停止等待并核对远端结果。",
      );
  }
  async saveResource(
    input: ResourceInput,
    mode?: "local-draft",
    archiveTransfer?: ArchiveTransferAdmission,
  ) {
    input = { ...input, category: normalizeResourceCategory(input.category, input.title) };
    if (
      mode === "local-draft" &&
      (input.enqueue ||
        input.isOwnResource ||
        input.id !== undefined ||
        input.copyId !== undefined)
    )
      throw new AppError(
        "RESOURCE_LOCAL_DRAFT_ONLY",
        "仅可将新的第三方资料存为本地草稿。",
      );
    if (input.isOwnResource && input.enqueue)
      throw new AppError(
        "OWNED_TRANSFER_BLOCKED",
        "自有资源直接入库，不创建转存任务。",
      );
    const indexedSource = indexedOwnSource(this.db, input);
    const source = indexedSource ?? parseShare(input.sourceText, input.extractionCode),
      account = this.account(input.accountId);
    const attachedCopy = input.copyId ? this.repo.getCopy(input.copyId) : undefined;
    if (attachedCopy?.source && (input.enqueue || input.isOwnResource))
      throw new AppError("SUPPLEMENTAL_TRANSFER_EXISTS", "已有补充副本，请在原转存任务中核对或恢复。");
    if (source.provider !== account.provider)
      throw new AppError(
        "CROSS_PROVIDER_UNSUPPORTED",
        "来源与目标账号网盘类型不同，首版仅支持同网盘转存。",
      );
    if (input.enqueue && !archiveTransfer && !input.selectedFiles?.length)
      throw new AppError(
        "SELECTION_REQUIRED",
        "开始转存前，请读取并选择需要保存的文件。",
      );
    const existing = this.db.get<{ id: string; title: string }>(
      "SELECT id,title FROM resources WHERE source_url=?",
      source.url,
    );
    if (mode === "local-draft" && existing)
      throw duplicateResourceError(existing.title, account.provider);
    const resourceId = input.id ?? existing?.id ?? id("resource");
    this.resourceDeletion.assertMutable(resourceId);
    const editedResource = input.id
      ? this.repo.getResource(input.id)
      : undefined;
    const replacingSource = !!editedResource &&
      (attachedCopy?.source?.url ?? editedResource.sourceUrl) !== source.url;
    const reopened = !input.isOwnResource && editedResource?.sourceKind === "share" &&
      editedResource.copies.length === 1 && attachedCopy?.resourceId === resourceId &&
      attachedCopy.reopenedTransfer;
    if (replacingSource && !reopened)
      throw new AppError(
        "SOURCE_IMMUTABLE",
        "已有资源的来源链接不能直接更换，请新建资源。",
      );
    if (
      !editedResource ||
      input.enqueue ||
      replacingSource ||
      input.title !== editedResource.title ||
      (input.isOwnResource && editedResource.sourceKind !== "owned")
    )
      assertResourceStudioAllowed(
        [input.title, sharedTitleFromText(input.sourceText)],
        input.selectedFiles,
      );
    const uniqueness = {
      resourceId,
      sourceUrl: source.url,
      title: input.title,
      provider: account.provider,
      accountId: reopened && attachedCopy ? attachedCopy.accountId : account.id,
      copyId: input.copyId,
      provisionalTitle: mode === "local-draft" && input.category === "",
      changingProvider: !!reopened && editedResource?.provider !== source.provider,
    };
    assertResourceUnique(this.db, uniqueness);
    const previousImageIds = editedResource?.imageIds ?? [];
    const legacyImages = input.coverData === null
      ? []
      : input.coverData
        ? [{ data: input.coverData }]
        : undefined;
    const imageInput = input.images ?? legacyImages;
    const changedImageIds = imageInput === undefined
      ? undefined
      : await prepareResourceImages(
          this.dataPath,
          imageInput,
          previousImageIds,
          (bytes) => this.ports.normalizeCover(bytes, "webp"),
        );
    if (changedImageIds && input.images === undefined)
      changedImageIds.push(...previousImageIds.slice(1));
    const saveSourceCode = !attachedCopy?.source && (source.code || replacingSource)
      ? await this.secrets.prepareSet(`source:${resourceId}`, source.code)
      : undefined;
    const resourceExists = !!existing || !!input.id;
    const editedCopy = attachedCopy;
    const completingDraft =
      !!input.title.trim() &&
      !!input.category.trim() &&
      editedResource?.category === "" &&
      this.repo.getResource(editedResource.id).category === "";
    // Use the confirmed title for the resource folder when completing the draft.
    const draftParent =
      completingDraft && !input.isOwnResource && editedCopy?.status === "draft"
        ? editedCopy.directory.slice(0, editedCopy.directory.lastIndexOf("/")) ||
          "/"
        : undefined;
    const parentDirectory =
      draftParent ?? (input.directory || account.defaultDirectory);
    const changingAccount = !!reopened && editedCopy?.accountId !== account.id;
    const previousParent = editedCopy && reopened
      ? normalizedDirectory(editedCopy.directory.slice(0, editedCopy.directory.lastIndexOf("/")))
      : "";
    const newParent = reopened && input.directory !== editedCopy?.directory
      ? normalizedDirectory(parentDirectory)
      : previousParent;
    const changingDestination = !!reopened && (changingAccount || previousParent !== newParent);
    const directory = changingDestination
      ? resourceTransferDirectory(newParent, input.title, id("retry"))
      : editedCopy && !draftParent
        ? editedCopy.directory
        : input.isOwnResource
          ? normalizedDirectory(input.directory || "/")
          : resourceTransferDirectory(parentDirectory, input.title, resourceId);
    const priorCopy = input.copyId
      ? this.db.get<{ id: string; status: string }>(
          "SELECT id,status FROM copies WHERE id=?",
          input.copyId,
        )
      : this.db.get<{ id: string; status: string }>(
          "SELECT id,status FROM copies WHERE resource_id=? AND account_id=? AND directory=?",
          resourceId,
          account.id,
          directory,
        );
    if (
      input.isOwnResource &&
      priorCopy &&
      !["draft", "recorded"].includes(priorCopy.status) &&
      this.repo.getResource(resourceId).sourceKind !== "owned"
    )
      throw new AppError(
        "COPY_EXISTS",
        "该资源已有转存副本，请保留其原有归档方式，勿改写正在执行或已完成的记录。",
      );
    if (
      input.isOwnResource &&
      priorCopy &&
      !["draft", "recorded", "ready"].includes(priorCopy.status)
    )
      throw new AppError(
        "COPY_EXISTS",
        "该资源仍有转存进度，请先到转存任务中核对。",
      );
    if (
      input.isOwnResource &&
      priorCopy?.status === "ready" &&
      !indexedSource &&
      this.repo.getCopy(priorCopy.id).shareUrl !== source.url
    )
      throw new AppError(
        "COPY_EXISTS",
        "此副本使用的是另一条本人分享，请按原有归档方式编辑，不改写已有链接。",
      );
    if (
      input.isOwnResource &&
      priorCopy?.status === "draft" &&
      this.db.get(
        "SELECT id FROM jobs WHERE copy_id=? AND kind='transfer' LIMIT 1",
        priorCopy.id,
      )
    )
      throw new AppError(
        "COPY_EXISTS",
        "该副本已有转存记录，请先核对原任务，不能改为自有资源入库。",
      );
    if (!input.isOwnResource && priorCopy?.status === "recorded")
      throw new AppError(
        "OWNED_TRANSFER_BLOCKED",
        "此记录为已入库的自有资源，请使用自有资源方式编辑。",
      );
    if (input.enqueue && priorCopy && priorCopy.status !== "draft")
      throw new AppError(
        "COPY_EXISTS",
        "该账号和目录已有此资源副本，请到转存任务中核对或恢复，避免重复转存。",
      );
    const copyId = priorCopy?.id ?? id("copy"),
      time = now();
    const ownedCodeChanged = !!(
      input.isOwnResource &&
      priorCopy?.status === "ready" &&
      source.code &&
      (await this.secrets.get(`share:${copyId}`)) !== source.code
    );
    if (input.isOwnResource && source.code)
      await this.secrets.set(`share:${copyId}`, source.code);
    let jobId: string | null = null;
    this.resourceDeletion.assertMutable(resourceId);
    this.db.transaction(() => {
      if (archiveTransfer) {
        archiveTransfer.beforeWrite();
        if (this.account(account.id).uid !== archiveTransfer.expectedUid)
          throw new AppError("ACCOUNT_UID_MISMATCH", "目标账号已变化，请核对网盘登录。");
        if (existing)
          throw duplicateResourceError(existing.title, account.provider);
      }
      assertResourceUnique(this.db, uniqueness);
      const current = editedResource && this.repo.getResource(resourceId);
      if (current && current.sourceUrl !== editedResource?.sourceUrl)
        throw new AppError("RESOURCE_CHANGED", "来源链接已在其他窗口修改，请重新打开资料。");
      if (reopened && current && editedCopy) {
        if (current.revision !== editedResource?.revision || current.copies.length !== 1 ||
            !current.copies.find((copy) => copy.id === editedCopy.id)?.reopenedTransfer)
          throw new AppError("RESOURCE_CHANGED", "原转存状态已变化，请重新打开资料。");
        // The account may have been disabled while assets and the source code were prepared.
        this.account(account.id);
      }
      if (
        input.enqueue && priorCopy &&
        this.repo.getCopy(priorCopy.id).status !== "draft"
      )
        throw new AppError("COPY_EXISTS", "该副本已创建转存任务，请查看原任务进度。");
      if (editedResource && changedImageIds &&
        JSON.stringify(this.repo.getResource(editedResource.id).imageIds) !== JSON.stringify(previousImageIds))
        throw new AppError("RESOURCE_IMAGE_CHANGED", "图片资源已在其他窗口更新，请重新打开资料后再保存。");
      if (!resourceExists)
        this.db.run(
          "INSERT INTO resources(id,title,source_url,source_key,provider,category,tags,summary,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
          resourceId,
          input.title,
          source.url,
          source.shareKey,
          source.provider,
          input.category,
          JSON.stringify(resourceTags(input.tags)),
          input.summary,
          time,
          time,
        );
      else if (input.id)
        this.db.run(
          "UPDATE resources SET title=?,category=?,tags=?,summary=?,revision=revision+1,updated_at=? WHERE id=?",
          input.title,
          input.category,
          JSON.stringify(resourceTags(input.tags)),
          input.summary,
          time,
          resourceId,
        );
      if (replacingSource)
        this.db.run(
          "UPDATE resources SET source_url=?,source_key=?,provider=? WHERE id=?",
          source.url, source.shareKey, source.provider, resourceId,
        );
      saveSourceCode?.();
      if ((!resourceExists || input.id) && changedImageIds !== undefined)
        this.db.run(
          "UPDATE resources SET cover_id=?,additional_image_ids=? WHERE id=?",
          changedImageIds[0] ?? null,
          JSON.stringify(changedImageIds.slice(1)),
          resourceId,
        );
      if ((!resourceExists || input.id) && input.searchKeywords !== undefined)
        this.db.run(
          "UPDATE resources SET search_keywords=? WHERE id=?",
          JSON.stringify(normalizeResourceKeywords(input.searchKeywords)),
          resourceId,
        );
      if (!priorCopy)
        this.db.run(
          "INSERT INTO copies(id,resource_id,account_id,directory,selected_files,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
          copyId,
          resourceId,
          account.id,
          directory,
          JSON.stringify(input.selectedFiles ?? []),
          input.isOwnResource ? "recorded" : "draft",
          time,
          time,
        );
      else if (!input.isOwnResource && input.selectedFiles?.length)
        this.db.run(
          "UPDATE copies SET selected_files=? WHERE id=?",
          JSON.stringify(input.selectedFiles),
          copyId,
        );
      if (changingDestination && editedCopy) {
        if (changingAccount)
          this.db.run(
            "UPDATE jobs SET metadata=json_insert(metadata,'$.originalAccountId',?) WHERE copy_id=? AND stage='cancelled'",
            editedCopy.accountId, copyId,
          );
        this.db.run(
          "UPDATE copies SET account_id=?,directory=?,updated_at=? WHERE id=?",
          account.id, directory, time, copyId,
        );
      } else if (draftParent)
        this.db.run(
          "UPDATE copies SET directory=? WHERE id=?",
          directory,
          copyId,
        );
      if (input.isOwnResource && !indexedSource) {
        this.db.run(
          "UPDATE resources SET source_kind='owned' WHERE id=?",
          resourceId,
        );
        if (!priorCopy || priorCopy.status !== "ready" || ownedCodeChanged)
          this.db.run(
            "UPDATE copies SET status='recorded',share_url=?,share_verified_at=NULL,selected_files='[]',error=NULL,updated_at=? WHERE id=?",
            source.url,
            time,
            copyId,
          );
      }
      if (input.enqueue) {
        jobId = id("job");
        this.db.run(
          "INSERT INTO jobs(id,copy_id,stage,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)",
          jobId,
          copyId,
          account.uid ? "queued" : "waiting_login",
          time,
          time,
          archiveTransfer
            ? JSON.stringify({ archiveOnly: true, expectedUid: archiveTransfer.expectedUid, createArchiveFolder: true })
            : "{}",
        );
        this.db.run("UPDATE copies SET status=? WHERE id=?", "queued", copyId);
        archiveTransfer?.enqueued({ resourceId, copyId, jobId });
      }
      if (input.id) {
        for (const copy of this.repo.getResource(resourceId).copies) {
          if (copy.status === "ready") this.notes.enqueue(copy.id);
        }
      }
    });
    if (
      (!resourceExists || completingDraft) &&
      mode !== "local-draft" &&
      !input.enqueue
    )
      await this.resourceLinks.afterResourceSaved(resourceId);
    if (input.id) await this.notes.flush();
    this.changed();
    if (input.enqueue) void this.queue.pump();
    return { resourceId, copyId, jobId };
  }

  private async openBinding(
    binding: BrowserBinding,
    contentFormat?: ContentFormat,
    newPage = false,
  ) {
    try {
      const result = binding.websiteAccountId
        ? await this.websiteAccounts.open(binding.websiteAccountId)
        : await this.bit.open({
            ...binding,
            editorUrl: bindingEditorUrl(binding, contentFormat),
          }, newPage);
      this.db.run(
        "UPDATE browser_bindings SET last_checked_at=?,last_opened_at=?,open_error=NULL WHERE id=?",
        now(),
        now(),
        binding.id,
      );
      return result;
    } catch (error) {
      this.db.run(
        "UPDATE browser_bindings SET last_checked_at=?,open_error=? WHERE id=?",
        now(),
        safeMessage(error),
        binding.id,
      );
      throw error;
    } finally {
      this.changed();
    }
  }
  private hasRunningJobs({
    ignoreAccountDeletion = false,
    ignoreDiscoveryQuestions = false,
    ignoreResearchWindows = false,
  }: {
    ignoreAccountDeletion?: boolean;
    ignoreDiscoveryQuestions?: boolean;
    ignoreResearchWindows?: boolean;
  } = {}) {
    return (
      this.keywordLookupBusy ||
      this.photoPosts.isBusy ||
      !!this.ports.photoPostBrowser?.isOpen() ||
      (!ignoreAccountDeletion && this.accountDeletion?.isBusy) ||
      this.baiduDiscovery.isBusy ||
      (!ignoreDiscoveryQuestions && this.baiduDiscoveryQuestions?.isBusy) ||
      (!ignoreDiscoveryQuestions && this.zhidaoWorkflow?.isBusy) ||
      this.accountBatches?.isBusy ||
      this.driveSync?.isBusy ||
      this.driveBrowsers.isBusy ||
      // Visible research pages hold workspace updates, but do not occupy a drive account.
      // Real lookups, transfer jobs and account/environment locks remain checked separately.
      (!ignoreResearchWindows && !!this.ports.baiduDiscovery?.isOpen()) ||
      (!ignoreResearchWindows && !!this.ports.keywordWebBrowser?.isOpen()) ||
      (!ignoreResearchWindows && !!this.ports.baiduShareReader?.isOpen()) ||
      this.resourceLinks?.isBusy ||
      this.resourceLanding?.isBusy ||
      this.shareCreation?.isBusy ||
      this.shareBackfill?.isBusy ||
      this.smzdm.isBusy ||
      this.jianshu.isBusy ||
      this.wechat.isBusy ||
      this.distribution.isBusy ||
      !!this.ports.distributionSessions?.isOpen() ||
      this.environmentQueue.isBusy ||
      this.bitManagement.isBusy ||
      this.environments.isBusy ||
      this.driveFiles.isBusy ||
      this.websiteAccounts.isBusy ||
      this.weibo.isBusy ||
      this.weiboPosts.isBusy ||
      this.weiboWorkspace?.isBusy ||
      this.weiboCollection?.isBusy ||
      this.weiboDiscovery?.isBusy ||
      this.zhihuAutocare?.isBusy ||
      this.tiebaAutocare?.isBusy ||
      this.tiebaParticipation?.isBusy ||
      this.tiebaAutomation?.isBusy ||
      this.tiebaTopics?.isBusy ||
      this.tiebaInsights?.isBusy ||
      this.tiebaPublishing?.isBusy ||
      this.tiebaPostStats?.isBusy ||
      this.tiebaResourceDiscovery?.isBusy ||
      this.zhihu.isBusy ||
      this.zhihuParticipation?.isBusy ||
      this.intelligentOps?.isBusy ||
      this.pipix.isBusy ||
      this.telegram.isBusy ||
      this.contentSupply?.isBusy ||
      this.csdn.isBusy ||
      this.zhidao.isBusy ||
      this.zhidaoPages.isBusy ||
      this.insertion.isBusy ||
      this.studio.isBusy ||
      this.video.isBusy ||
      this.music.isBusy ||
      this.bilibili.isBusy ||
      this.resourceAnswers.isBusy ||
      this.resourceCatalogs.isBusy ||
      this.shareStatistics.isBusy ||
      !!this.db.get(
        "SELECT id FROM jobs WHERE stage IN ('queued','preflight','transferring','verifying','sharing','archiving') LIMIT 1",
      )
    );
  }
  private async checkShare(copyId: string): Promise<ShareCheck> {
    const requested = this.repo.getCopy(copyId);
    let status: ShareCheck["status"] = "unavailable",
      message = "";
    try {
      const valid = await this.authenticated(
        requested.accountId,
        async (account, provider) => {
          const copy = this.repo.getCopy(copyId);
          const resource = this.repo.getResource(copy.resourceId);
          const origin = copySource(copy, resource);
          if (copy.accountId !== account.id)
            throw new AppError(
              "COPY_MISMATCH",
              "资源所属账号已变化，请重新打开资源。",
            );
          if (copy.status === "recorded" && origin.kind === "owned") {
            await verifyRecordedOwnShare(
              this.repo,
              this.secrets,
              account,
              provider,
              resource,
              copy,
            );
            return true;
          }
          if (
            copy.status !== "ready" ||
            !copy.shareId ||
            !copy.shareUrl ||
            (copy.shareUrl === origin.url && origin.kind !== "owned") ||
            !copy.files.length ||
            !copy.verifiedAt ||
            copy.ownerUid !== account.uid ||
            copy.shareOwnerUid !== account.uid
          )
            throw new AppError(
              "OWNERSHIP_UNVERIFIED",
              "资源或分享尚未完成归属核验，请先完成归档后检查有效性。",
            );
          const code = (await this.secrets.get(`share:${copy.id}`)) ?? "";
          return provider.verifyShare(account, copy.shareId, copy.files, code);
        },
      );
      status = valid ? "valid" : "invalid";
      message = valid
        ? "本人分享记录与文件清单核验通过。"
        : "原分享已失效或文件不匹配，可查看网盘并单独创建新分享。";
      this.db.run(
        "UPDATE copies SET share_verified_at=?,error=? WHERE id=?",
        valid ? now() : null,
        valid ? null : message,
        copyId,
      );
    } catch (error) {
      message = safeMessage(error);
    }
    const checkedAt = now();
    this.db.run(
      "INSERT INTO share_checks(copy_id,status,checked_at,message) VALUES(?,?,?,?) ON CONFLICT(copy_id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,message=excluded.message",
      copyId,
      status,
      checkedAt,
      message,
    );
    if (status === "valid") await this.resourceLinks.afterShareSaved(copyId);
    this.changed();
    return { copyId, status, checkedAt, message };
  }

  private assertOwnCopy(copy: ResourceCopy) {
    const account = this.account(copy.accountId);
    if (!hasVerifiedShare(copy, account))
      throw new AppError(
        "OWNERSHIP_UNVERIFIED",
        "资源副本与本人分享尚未通过同账号UID核验，禁止分发。",
      );
    if (
      copy.shareUrl === this.repo.getResource(copy.resourceId).sourceUrl &&
      this.repo.getResource(copy.resourceId).sourceKind !== "owned"
    )
      throw new AppError(
        "FOREIGN_SHARE_BLOCKED",
        "本人分享与来源链接相同，禁止分发。",
      );
    return account;
  }
  async contentPackage(
    draftId: string,
    bindingId: string | null,
    includeLink: boolean,
    linkPosition: LinkPosition = "body",
  ) {
    const draft = this.repo.draft(draftId),
      copy = this.repo.getCopy(draft.copyId),
      resource = this.repo.getResource(draft.resourceId),
      split = draft.splitItemId
        ? this.search.assertTarget(copy.id, draft.splitItemId).split
        : null,
      account = split
        ? this.repo.getAccount(copy.accountId)
        : this.assertOwnCopy(copy);
    if (!draft.reviewed)
      throw new AppError("REVIEW_REQUIRED", "请先保存并人工审阅当前内容版本。");
    this.studio.assertWorkingCopySaved(draftId);
    await this.studio.assertReady(draftId);
    if (
      draft.resourceRevision !== resource.revision ||
      (split
        ? draft.splitShareVersion !== split.shareVersion
        : draft.shareVersion !== copy.shareVersion)
    )
      throw new AppError(
        "STALE_DRAFT",
        "资源信息或分享链接已更新，请重新审阅草稿。",
      );
    const binding = bindingId
      ? this.repo.bindings().find((b) => b.id === bindingId)
      : null;
    if (bindingId && (!binding || binding.platform !== draft.platform))
      throw new AppError("BINDING_MISMATCH", "所选发布账号与草稿平台不匹配。");
    if (binding && !hasVerifiedFormat(binding, draft.contentFormat))
      throw new AppError(
        "CHANNEL_FORMAT_UNVERIFIED",
        "此发布账号尚未核实当前内容形式，请在连接与设置中补充账号能力。",
      );
    const allowLinks = canUseLinkPosition(
      draft.platform,
      binding,
      draft.contentFormat,
      linkPosition,
    );
    const allowBodyLinks = canUseLinkPosition(
      draft.platform,
      binding,
      draft.contentFormat,
      "body",
    );
    if (includeLink && !allowLinks)
      throw new AppError(
        "CHANNEL_LINK_BLOCKED",
        "此发布场景未核实允许网盘链接，或权限核实记录已超过30天。",
      );
    let body = draft.body;
    let text = `${draft.title}\n\n${body}\n\n${draft.tags.join(" ")}`;
    const ownUrl = split?.shareUrl ?? copy.shareUrl!;
    validateOutgoingLinks(text, ownUrl, allowBodyLinks);
    if (split) {
      await this.authenticated(account.id, () =>
        this.operations.splitLink(split.id, false),
      );
    } else
      await this.authenticated(account.id, async (a, p) => {
        if (!(await p.verifyShare(a, copy.shareId!, copy.files))) {
          this.db.run(
            "UPDATE copies SET share_verified_at=NULL,error=? WHERE id=?",
            "本人分享已失效或文件不匹配，请重新处理分享。",
            copy.id,
          );
          this.changed();
          throw new AppError(
            "SHARE_INVALID",
            "未能重新确认本人分享有效性，已阻止分发。",
          );
        }
      });
    if (!split)
      this.db.run(
        "UPDATE copies SET share_verified_at=? WHERE id=?",
        now(),
        copy.id,
      );
    let delivery: {
      position: LinkPosition;
      label: string;
      url: string;
      code: string;
      instruction: string;
    } | null = null;
    if (includeLink) {
      const code = await this.secrets.get(
        split ? `split:${split.id}` : `share:${copy.id}`,
      );
      const linkText = `\n\n资源链接：${formatShareCopyText(ownUrl, code ?? "")}`;
      delivery = {
        position: linkPosition,
        label: linkPositionLabels[linkPosition],
        url: ownUrl,
        code: code ?? "",
        instruction:
          linkPosition === "body"
            ? "正文已附加；发布后点击核验。"
            : "仅供填写已获准的平台字段；尚未挂载，勿粘贴到正文，发布后点击核验。",
      };
      if (linkPosition === "body") {
        text += linkText;
        body += linkText;
      }
    }
    return {
      text,
      body,
      delivery,
      contentFormat: draft.contentFormat,
      includesOwnLink: includesOwnShareLink(body, ownUrl),
      coverId: resource.coverId,
      title: draft.title,
      platform: draft.platform,
    };
  }
  async backup() {
    const selected = await this.ports.chooseDirectory("backup");
    if (!selected) return null;
    const folder = join(selected, `盘序备份-${now().replace(/[:.]/g, "-")}`);
    await mkdir(folder, { mode: 0o700 });
    const file = join(folder, "panxu.db");
    this.db.run("VACUUM INTO ?", file);
    const copy = new Database(file);
    copy.run("PRAGMA secure_delete=ON");
    copy.run("DELETE FROM secrets");
    copy.run("UPDATE accounts SET status=?,verified_at=NULL", "disconnected");
    copy.run("UPDATE website_accounts SET status='disconnected'");
    stopTiebaAutocareForBackup(copy);
    stopTiebaParticipationForBackup(copy);
    stopTiebaAutomationForBackup(copy);
    stopTiebaTopicsForBackup(copy);
    stopTiebaPublishingForBackup(copy);
    stopTiebaInsightsForBackup(copy);
    stopMusicForBackup(copy);
    const operationsState = copy.setting<unknown>(
      intelligentOperationsStateKey,
      null,
    );
    if (operationsState != null)
      copy.setSetting(
        intelligentOperationsStateKey,
        restoreIntelligentOperationsState(operationsState),
      );
    copy.run(
      "UPDATE zhidao_accounts SET data=json_set(data,'$.status','disconnected','$.bulkPermission',NULL,'$.publishingRights',NULL,'$.checkedAt',NULL,'$.message','从备份恢复，请重新登录并检查')",
    );
    copy.run("VACUUM");
    copy.run("PRAGMA journal_mode=DELETE");
    copy.close();
    await chmod(file, 0o600);
    await assertBackupDatabaseFile(file);
    const covers = join(this.dataPath, "covers");
    await mkdir(join(folder, "covers"), { mode: 0o700 });
    try {
      for (const entry of await readdir(covers))
        if (coverFilePattern.test(entry))
          await copyFile(join(covers, entry), join(folder, "covers", entry));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await mkdir(join(folder, "media"), { mode: 0o700 });
    try {
      for (const entry of await readdir(join(this.dataPath, "media")))
        if (studioAssetPattern.test(entry))
          await copyFile(
            join(this.dataPath, "media", entry),
            join(folder, "media", entry),
          );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await mkdir(join(folder, "music"), { mode: 0o700 });
    try {
      for (const entry of await readdir(join(this.dataPath, "music")))
        if (/^[a-f0-9]{64}\.(mp3|wav|ogg|m4a|aac)$/.test(entry)) {
          const mime = {
            mp3: "audio/mpeg",
            wav: "audio/wav",
            ogg: "audio/ogg",
            m4a: "audio/mp4",
            aac: "audio/aac",
          }[entry.split(".").at(-1)!]!;
          const src = await readMusicAsset(this.dataPath, {
            file: entry,
            mime,
          });
          await writeFile(
            join(folder, "music", entry),
            Buffer.from(src.slice(src.indexOf(",") + 1), "base64"),
            { mode: 0o600 },
          );
        }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const directory of ["zhihu-assets", "content-assets"]) {
      await mkdir(join(folder, directory), { mode: 0o700 });
      try {
        for (const entry of await readdir(join(this.dataPath, directory)))
          if (/^[a-f0-9]{64}\.(png|jpg|gif)$/.test(entry))
            await copyFile(
              join(this.dataPath, directory, entry),
              join(folder, directory, entry),
            );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    await writeFile(
      join(folder, "manifest.json"),
      JSON.stringify(
        {
          product: "panxu-studio",
          schemaVersion: Number(
            this.db.get<{ user_version: number }>("PRAGMA user_version")
              ?.user_version ?? 2,
          ),
          createdAt: now(),
          credentialsIncluded: false,
          databaseSha256: await fileHash(file),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    return folder;
  }
  close() {
    this.resourceMcp.close();
    this.bitManagement.dispose();
    this.video.close();
    this.music.close();
    this.bilibili.close();
    this.tiebaAutomation.dispose();
    this.tiebaInsights.dispose();
    this.tiebaTopics.dispose();
    this.tiebaPublishing.dispose();
    this.tiebaPostStats.dispose();
    this.tiebaResourceDiscovery.dispose();
    this.tiebaForumCache.dispose();
    this.tiebaParticipation.dispose();
    this.tiebaAutocare.dispose();
    this.zhihuAutocare.close();
    this.intelligentOps.close();
    this.ports.photoPostBrowser?.close();
    this.ports.keywordWebBrowser?.close();
    this.baiduDiscovery.close();
    this.ports.baiduShareReader?.close(true);
    this.smzdm.close();
    this.jianshu.close();
    this.wechat.close();
    this.distribution.close();
    this.pipix.close();
    this.telegram.scheduler(false);
    this.contentSupply.close();
    this.zhihuParticipation.close();
    this.zhihu.close();
    this.weibo.close();
    this.weiboDiscovery.close();
    this.weiboCollection.close();
    this.csdn.close();
    this.zhidao.close();
    this.zhidaoPages.close();
    this.queue.stop();
    this.driveSync.close();
    this.shareBackfill.close();
    this.accountBatches.close();
    this.environmentQueue.close();
    this.db.close();
  }
}
