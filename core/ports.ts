import type { Account } from "../shared/types";

export interface AppPorts {
  /** Official OpenRouter requests through the isolated desktop network stack. */
  openrouterFetch?(url: string, init: RequestInit): Promise<Response>;
  /** Isolated desktop transport for the explicitly allowed AI provider endpoints. */
  aiFetch?(url: string, init: RequestInit): Promise<Response>;
  jianshu?: import("../shared/jianshu").JianshuPort;
  bilibili?: import("../shared/bilibili").BilibiliContentPort;
  localVideoBundlePath?: string;
  localVideoTemplateEntryPoint?: string;
  readVideoImages?(): Promise<{ name: string; bytes: Buffer }[]>;
  readVideoAudio?(): Promise<{
    name: string;
    mime: string;
    bytes: Buffer;
  } | null>;
  tieba?: import("./tieba/types").TiebaAutocareBrowser;
  tiebaParticipation?: import("./tieba/participation-types").TiebaParticipationBrowser;
  tiebaTopics?: import("./tieba/topic-types").TiebaTopicPublisher;
  tiebaInsights?: import("./tieba-insights/types").TiebaInsightsBrowser;
  tiebaPostStats?: import("./tieba-post-stats/types").TiebaPostStatsBrowser;
  /** Isolated TikHub network transport. Never reuses an account's browser cookies. */
  pipixFetch?(url: string, init: RequestInit): Promise<Response>;
  telegramFetch?(url: string, init: RequestInit): Promise<Response>;
  /** Independent music requests and CDN downloads, without account cookies. */
  musicFetch?(url: string, init: RequestInit): Promise<Response>;
  readLandingDocument?(
    name: string,
  ): Promise<{ name: string; bytes: Uint8Array } | null>;
  photoPostBrowser?: {
    open(
      platform: import("../shared/photo-posts").PhotoPlatform,
    ): Promise<void>;
    isOpen(): boolean;
    close(): void;
  };
  read5118PublicKeywords?(
    keyword: string,
    signal: AbortSignal,
  ): Promise<string[]>;
  keywordWebBrowser?: {
    check(signal: AbortSignal): Promise<void>;
    open(): Promise<void>;
    isOpen(): boolean;
    close(): void;
  };
  baiduDiscovery?: import("../shared/baidu-discovery").BaiduDiscoveryPort;
  zhidaoPages?: import("../shared/zhidao-page-discovery").PageDiscoveryPort;
  baiduShareReader?: {
    inspect(
      source: import("../shared/types").ShareInput,
      parentId: string,
      page: number,
    ): Promise<import("../shared/types").ShareInspection>;
    open(source?: import("../shared/types").ShareInput): Promise<void>;
    /** Busy or visible sessions hold workspace changes; idle hidden pages do not. */
    isOpen(): boolean;
    close(force?: boolean): void;
  };
  /** Fixed-entry service requests use the desktop network stack when available. */
  resourceLinksFetch?(url: string, init: RequestInit): Promise<Response>;
  /** Fixed sea-search API requests through Chromium, without account cookies. */
  collectionApiFetch?(url: string, init: RequestInit): Promise<Response>;
  smzdm?: import("../shared/smzdm").SmzdmPort;
  wechat?: import("../shared/wechat").WechatPort;
  wechatBrowserSession?(
    context: import("playwright-core").BrowserContext,
    account: import("../shared/website-accounts").WebsiteAccount,
  ): {
    verify(): Promise<import("../shared/website-accounts").WebsiteSessionState>;
    port: import("../shared/wechat").WechatPort;
  };
  readWechatImage?(): Promise<{ name: string; bytes: Buffer } | null>;
  readWechatClipboardImage?(): Promise<{ name: string; bytes: Buffer } | null>;
  readWechatRemoteImage?(url: string): Promise<{ bytes: Buffer }>;
  collectionWebSession?: {
    search(
      source: import("../shared/resource-collection").CollectionWebSource,
      keyword: string,
      page: number,
      signal: AbortSignal,
    ): Promise<{ status: number; body: string }>;
    open(
      source: import("../shared/resource-collection").CollectionWebSource,
    ): Promise<void>;
    isOpen(): boolean;
  };
  telegramWebSession?: {
    open(channel: string): Promise<void>;
    read(channel: string): Promise<import("./telegram/channel").TelegramWebSnapshot>;
  };
  distributionSessions?: {
    open(
      platformId: import("../shared/distribution").DistributionPlatformId,
      page: "submit" | "login",
    ): Promise<void>;
    fillManualDraft?(
      platformId: import("../shared/distribution").DistributionPlatformId,
      items: readonly import("../shared/distribution").DistributionSubmissionItem[],
      resetCompleted: boolean,
      onReceipt: (receipt: import("../shared/distribution").DistributionManualReceiptState) => void,
    ): Promise<void>;
    readManualReceipts?(
      platformId: import("../shared/distribution").DistributionPlatformId,
    ): Promise<import("../shared/distribution").DistributionManualReceiptState>;
    isOpen(): boolean;
    inspect(
      platformId: import("../shared/distribution").DistributionPlatformId,
      observe?: boolean,
      mode?: import("../shared/distribution").DistributionSubmissionMode,
    ): Promise<import("../shared/distribution").DistributionReadiness>;
    submit(
      platformId: import("../shared/distribution").DistributionPlatformId,
      text: string,
      beforeSubmit: () => Promise<void>,
      signal: AbortSignal,
      onWaiting?: () => void,
      observe?: boolean,
      items?: readonly import("../shared/distribution").DistributionSubmissionItem[],
      mode?: import("../shared/distribution").DistributionSubmissionMode,
    ): Promise<import("../shared/distribution").DistributionSubmitResult>;
    finishRun?(
      platformId: import("../shared/distribution").DistributionPlatformId,
      options?: { resetOfficialForm: boolean },
    ): Promise<void>;
  };
  zhihu?: import("../shared/zhihu").ZhihuBrowserPort;
  zhihuParticipation?: import("../shared/zhihu-participation").ZhihuParticipationBrowserPort;
  zhihuInteraction?: import("../shared/zhihu-interaction").ZhihuInteractionBrowserPort;
  browserEnvironments?: {
    prepare(
      environment: import("../shared/browser-environments").BrowserEnvironmentRuntime,
    ): Promise<void>;
    assertIdle(
      environment: import("../shared/browser-environments").BrowserEnvironment,
    ): Promise<void>;
    checkNetwork?(
      environment: import("../shared/browser-environments").BrowserEnvironmentRuntime,
    ): Promise<string>;
  };
  weiboPublisher?: {
    prepare(
      account: import("../shared/website-accounts").WebsiteAccount,
      payload: import("../shared/weibo-publishing").WeiboEditorPayload,
    ): Promise<import("../shared/weibo-publishing").WeiboEditorState>;
    submit(
      account: import("../shared/website-accounts").WebsiteAccount,
      payload: import("../shared/weibo-publishing").WeiboEditorPayload,
      beforeSubmit: () => Promise<void>,
    ): Promise<import("../shared/weibo-publishing").WeiboSubmitReceipt>;
  };
  readWeiboImages?(
    platform?: "weibo" | "zhihu" | "tieba" | "jianshu",
  ): Promise<{ name: string; bytes: Buffer }[] | null>;
  weiboStatistics?: {
    read(
      account: import("../shared/website-accounts").WebsiteAccount,
      url: string,
    ): Promise<import("../shared/weibo-statistics").WeiboStatisticsReading>;
  };
  weiboCollection?: {
    read(
      account: import("../shared/website-accounts").WebsiteAccount,
      request: import("../shared/weibo-collection").WeiboCollectionRequest,
      signal: AbortSignal,
    ): Promise<unknown>;
  };
  baiduKeywords?: {
    run?(
      account: import("../shared/website-accounts").WebsiteAccount,
      input: import("../shared/baidu-research").BaiduResearchInput,
    ): Promise<import("../shared/baidu-research").BaiduWireResponse>;
    open?(
      account: import("../shared/website-accounts").WebsiteAccount,
      tool: import("../shared/baidu-research").BaiduTool,
    ): Promise<void>;
    upload?(
      account: import("../shared/website-accounts").WebsiteAccount,
      name: string,
      bytes: Buffer,
    ): Promise<import("../shared/baidu-research").BaiduWireResponse>;
    download?(
      account: import("../shared/website-accounts").WebsiteAccount,
      url: string,
    ): Promise<Buffer>;
    query(
      account: import("../shared/website-accounts").WebsiteAccount,
      input: import("../shared/baidu-keywords").BaiduKeywordInput,
    ): Promise<{ status: number; body: string; userId: string }>;
  };
  websiteSessions?: {
    isOpen(): boolean;
    login(
      account: import("../shared/website-accounts").WebsiteAccount,
    ): Promise<void>;
    clear(
      account: import("../shared/website-accounts").WebsiteAccount,
    ): Promise<void>;
    invalidate(
      account: import("../shared/website-accounts").WebsiteAccount,
    ): Promise<void>;
    status(
      account: import("../shared/website-accounts").WebsiteAccount,
    ): Promise<import("../shared/website-accounts").WebsiteSessionState>;
    verify?(
      account: import("../shared/website-accounts").WebsiteAccount,
    ): Promise<import("../shared/website-accounts").WebsiteSessionState>;
    open?(
      account: import("../shared/website-accounts").WebsiteAccount,
      expectedUid: string,
    ): Promise<void>;
    openPost?(
      account: import("../shared/website-accounts").WebsiteAccount,
      url: string,
    ): Promise<void>;
    openWeiboAuthor?(
      account: import("../shared/website-accounts").WebsiteAccount,
      uid: string,
    ): Promise<void>;
    openDocument?(
      account: import("../shared/website-accounts").WebsiteAccount,
      url: string,
    ): Promise<void>;
  };
  zhidaoSession?: {
    isOpen?(): boolean;
    openQuestion?(id: string, questionId: string): Promise<void>;
    login(
      id: string,
      page?: import("../shared/zhidao-rights").ZhidaoAccountPage,
    ): Promise<void>;
    clear(id: string): Promise<void>;
    close(id: string): Promise<void>;
    setCookie(id: string, cookie: string): Promise<void>;
    request(
      id: string,
      url: string,
      init?: RequestInit,
    ): Promise<{ status: number; body: string }>;
  };
  readTable?(
    kind: "keywords" | "resources",
  ): Promise<{ name: string; rows: string[][] } | null>;
  pansouBinary?: string;
  login(account: Account): Promise<void>;
  clearSession(accountId: string): Promise<void>;
  closeAccountWindow(accountId: string): Promise<void>;
  chooseDirectory(
    kind: "vault" | "backup" | "restore" | "content",
    defaultPath?: string,
  ): Promise<string | null>;
  readText(
    kind: "csv" | "summary",
  ): Promise<{ name: string; text: string } | null>;
  activateDataPath(path: string): Promise<void>;
  /** PNG by default for existing content workflows; resource intake requests bounded WebP. */
  normalizeCover(bytes: Buffer, format?: "png" | "webp"): Promise<Buffer>;
  cropImageToSize?(
    bytes: Buffer,
    size: { width: number; height: number },
  ): Buffer;
  openPath(path: string): Promise<void>;
  openAccountPage(account: Account, url: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  copyImage?(bytes: Buffer): Promise<void>;
  copyRichText?(html: string, text: string): Promise<void>;
  saveFile(name: string, bytes: Buffer): Promise<string | null>;
}
