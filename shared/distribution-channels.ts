import type { DistributionPlatform, DistributionStatus } from "./distribution";
import { providerIds } from "./providers";

const stages: DistributionStatus[] = [
  "ready",
  "submitted",
  "processing",
  "reviewing",
  "published",
  "rejected",
  "failed",
  "skipped",
];
type Channel = Pick<
  DistributionPlatform,
  "id" | "name" | "submitUrl" | "summary" | "rules" | "submission"
> &
  Partial<
    Pick<
      DistributionPlatform,
      | "availability"
      | "loginUrl"
      | "checkedAt"
      | "login"
      | "batchLimit"
      | "localBatchLimit"
      | "defaultBatchSize"
      | "dailyLimit"
      | "dailyLimitCountsAccepted"
      | "hourlyLimit"
      | "characterLimit"
      | "manualVerification"
      | "manualSubmission"
      | "manualSubmitLabel"
      | "supportedProviders"
      | "codePolicy"
      | "distinctResource"
      | "unknowns"
    >
  >;

function channel(input: Channel): DistributionPlatform {
  return {
    host: new URL(input.submitUrl).hostname,
    format: "links",
    login: "not_observed",
    loginUrl: null,
    batchLimit: null,
    dailyLimit: null,
    characterLimit: null,
    checkedAt: "2026-11-28",
    unknowns: [],
    stages: [
      ...(input.login === "required" ? ["waiting_login" as const] : []),
      ...(input.manualVerification || input.manualSubmission ? ["waiting_verification" as const] : []),
      ...stages,
    ],
    ...input,
  };
}

export const newDistributionPlatforms = [
  channel({
    id: "wpfx",
    name: "王牌分享",
    submitUrl: "https://wpfx.net/submit.html",
    login: "required",
    submission: "official_form",
    batchLimit: 40,
    defaultBatchSize: 20,
    supportedProviders: ["quark"],
    checkedAt: "2026-11-29",
    summary: "登录后批量导入夸克分享，默认每批 20 条",
    rules: [
      "在官网登录，盘序使用资源库的标题和本人分享链接填写批量表单。",
      "默认每批 20 条，最多 40 条。官网会预检重复链接，导入时跳过重复项。",
      "官网明确接收整批时登记为已提交。部分成功而官网只返回总数时，保留本批待核对。",
    ],
  }),
  channel({
    id: "vde51",
    name: "51 影源网",
    submitUrl: "https://51vde.com/",
    login: "required",
    submission: "official_form",
    batchLimit: 1,
    supportedProviders: ["quark"],
    distinctResource: true,
    checkedAt: "2026-11-29",
    summary: "登录后逐条发布夸克分享，收到官网主题编号后登记",
    rules: [
      "在官网登录有发帖权限的账号。每个主题发布一条夸克本人分享。",
      "盘序填写标题、资源说明和链接，选择对应分类和夸克网盘标签。",
      "同一资源的其他分享链接会跳过，避免重复发帖。",
      "官网返回新主题编号后登记为已提交，后续审核以官网状态为准。",
    ],
  }),
  channel({
    id: "ziliaohui",
    name: "资源荟",
    submitUrl: "https://ziliao.popc.top/#/publish",
    login: "required",
    submission: "manual",
    manualSubmitLabel: "立即发布",
    batchLimit: 1,
    supportedProviders: ["quark", "baidu", "aliyun", "xunlei", "uc"],
    checkedAt: "2026-11-29",
    summary: "逐条填好标题、分类和网盘链接，由你在官网登录并发布",
    rules: [
      "每份资料单独发布。盘序用已保存的本人分享填写标题、分类和链接。",
      "支持夸克、百度、阿里、迅雷和 UC，可另填提取码。",
      "登录后点击官网的“立即发布”。盘序看到“资料发布成功”即登记为已提交。",
    ],
  }),
  channel({
    id: "yubaipan",
    name: "玉白盘",
    submitUrl: "https://www.yubaipan.com/#/main/submitResource",
    submission: "official_form",
    login: "not_required",
    batchLimit: 500,
    localBatchLimit: 500,
    supportedProviders: ["baidu", "aliyun", "quark", "xunlei"],
    checkedAt: "2026-11-29",
    summary: "批量解析并上传网盘分享，按链接登记官网回执",
    rules: [
      "官网支持百度、迅雷、阿里和夸克分享，单批最多 500 条。",
      "一行一个分享链接，有提取码时以英文逗号分隔。",
      "盘序使用已入库的本人分享，在官网解析并上传，按逐条回执更新进度。",
    ],
  }),
  channel({
    id: "haisou",
    name: "海搜",
    submitUrl: "https://haisou.cc/submit",
    login: "required",
    submission: "manual",
    defaultBatchSize: 10,
    supportedProviders: providerIds.filter((provider) => provider !== "cmcc"),
    summary: "盘序批量填写、识别和编辑，最后由你在官网提交",
    rules: [
      "准备链接时跳过移动云盘分享。",
      "盘序批量填写分享链接、标题和提取码，完成识别和编辑后停在“开始提交”。",
      "你在官网点击“开始提交”后，盘序会自动保存逐条回执。",
    ],
  }),
  channel({
    id: "free4share",
    name: "Free4Share",
    submitUrl: "https://www.free4share.com/submissions/new",
    loginUrl: "https://www.free4share.com/login",
    login: "required",
    submission: "official_form",
    batchLimit: 1,
    supportedProviders: ["quark"],
    summary: "登录后逐条投稿，使用资源库的标题、简介和分类",
    rules: [
      "当前分发夸克本人分享。官网要求标题、简介和至少一个分类或标签。",
      "盘序使用已入库的简介和分类标签；缺少简介时，先在资源库补充。",
      "官网允许同一稿件附多条链接，盘序每稿填写一条，以便分别登记。",
      "官网接收并生成投稿编号后，盘序即登记为已提交。",
    ],
  }),
  channel({
    id: "melost",
    name: "影盘社",
    submitUrl: "https://www.melost.cn/submit",
    loginUrl: "https://www.melost.cn/login?redirect=%2Fsubmit",
    login: "required",
    submission: "official_form",
    characterLimit: 50_000,
    supportedProviders: ["quark", "baidu", "xunlei", "uc"],
    summary: "登录后批量投稿，收到官网接收回执后登记",
    rules: [
      "一行一条链接，有提取码时附在分享链接中。官网表单最多填写 50,000 字符。",
      "盘序分发已入库的夸克、百度、迅雷和 UC 本人分享。",
      "在影盘社官网登录。若官网要求安全验证，请在同一窗口完成。",
    ],
  }),
  channel({
    id: "dashengpan",
    name: "大圣盘",
    submitUrl: "https://www.dashengpan.com/#/main/submitResource",
    submission: "official_form",
    batchLimit: 500,
    localBatchLimit: 500,
    supportedProviders: ["baidu", "aliyun", "quark", "xunlei"],
    summary: "批量解析并上传网盘分享，按链接登记官网回执",
    rules: [
      "官网支持百度、阿里、夸克和迅雷分享，单次最多 500 条。",
      "每行填写一条链接，有提取码时以英文逗号分隔。",
      "盘序在官网依次解析和上传，收到逐条上传回执后登记。",
    ],
  }),
  channel({
    id: "pansoo97",
    name: "97 盘搜",
    submitUrl: "https://pansoo.net/submit",
    submission: "official_form",
    manualVerification: true,
    batchLimit: 2000,
    localBatchLimit: 2000,
    supportedProviders: [
      "baidu",
      "aliyun",
      "quark",
      "xunlei",
      "pan123",
      "pan115",
    ],
    summary: "批量填入链接，在官网完成验证并提交",
    rules: [
      "一行一条分享链接。官网单次最多接受 2000 条。",
      "官网支持百度、阿里、夸克、迅雷、123 云盘和 115 网盘。",
      "盘序填写本批链接，请在官网完成验证并提交。盘序按链接登记回执。",
    ],
  }),
  channel({
    id: "iwangpan",
    name: "爱网盘",
    submitUrl: "https://www.iwangpan.cc/submit",
    loginUrl: "https://www.iwangpan.cc/login?redirect=%2Fsubmit",
    login: "required",
    submission: "official_form",
    localBatchLimit: 100,
    dailyLimit: 800,
    dailyLimitCountsAccepted: true,
    characterLimit: 50000,
    supportedProviders: ["baidu", "xunlei", "quark"],
    summary: "登录后批量提交，官网每日上限 800 条",
    rules: [
      "一行一条，可将提取码附在分享链接中。",
      "此渠道提交百度、迅雷和夸克分享，官网自动解析去重。",
      "遇到官网安全验证请在打开的窗口完成。",
    ],
  }),
  channel({
    id: "hunhepan",
    name: "混合盘",
    submitUrl: "https://hunhepan.com/submit",
    loginUrl: "https://hunhepan.com/login",
    login: "required",
    submission: "official_form",
    manualVerification: true,
    characterLimit: 15000,
    supportedProviders: ["baidu", "aliyun", "quark", "uc", "xunlei"],
    codePolicy: "baidu_xunlei_only",
    distinctResource: true,
    summary: "登录后批量填入文件夹分享，在官网提交",
    rules: [
      "仅收百度、阿里、夸克、UC、迅雷的文件夹分享。",
      "百度、迅雷有提取码时需附在链接上，其余网盘须为无提取码分享。",
      "同一份资源只投稿一次，已提交的其他分享链接会跳过。",
      "一行一个链接，官网表单每次最多填写 15,000 字符。",
      "盘序跳过入库时已明确为单文件的分享；请在官网确认其余链接并提交，官网提示提交成功后自动登记。",
    ],
  }),
  channel({
    id: "qqq",
    name: "3Q 网盘",
    submitUrl: "https://qqq.wiki/contribute.php",
    submission: "official_form",
    login: "not_required",
    supportedProviders: [
      "baidu",
      "aliyun",
      "quark",
      "xunlei",
      "uc",
      "tianyi",
      "cmcc",
      "pan115",
      "pan123",
    ],
    summary: "支持单条投稿和同分类批量投稿",
    rules: [
      "在设置中选择单条投稿或批量投稿。批量投稿时，同一批资源使用同一个分类。",
      "盘序按官网分类映射入库分类，例如图书文献选书籍，学习与考试选教育。未分类或无法匹配时选择“其他”。",
    ],
    unknowns: ["未知回执可在盘序核对。"],
  }),
  channel({
    id: "cuppaso",
    name: "咔帕搜索",
    submitUrl: "https://www.cuppaso.com/contribute",
    submission: "official_form",
    batchLimit: 500,
    codePolicy: "public_only",
    supportedProviders: ["quark", "xunlei"],
    summary: "自动提交夸克和迅雷链接，按逐条回执登记",
    rules: [
      "此渠道仅分发夸克和迅雷的分享。",
      "官网要求永久有效且无提取码的链接。",
      "一行一个链接，盘序按链接登记回执。",
      "盘序自动填表并提交，收到回执后继续下一批。",
    ],
  }),
  channel({
    id: "pansearch",
    name: "盘搜索",
    submitUrl: "https://www.wangpanbao.com/submit",
    submission: "api",
    login: "not_required",
    batchLimit: 1,
    hourlyLimit: 10,
    supportedProviders: [
      "baidu",
      "aliyun",
      "quark",
      "xunlei",
      "uc",
      "tianyi",
      "pan123",
      "pan115",
      "cmcc",
    ],
    summary: "通过公开接口逐条投稿，每 IP 每小时最多 10 次",
    rules: [
      "提交资源标题、网盘类型、公开链接及可选提取码。",
      "官网按链接去重，明确成功后保存资源编号。",
    ],
    unknowns: ["同一网络的其他请求也会消耗官网配额。"],
  }),
  channel({
    id: "autopan",
    name: "Auto Pan",
    submitUrl: "https://www.autopan.org/#submit",
    submission: "official_form",
    batchLimit: 1,
    supportedProviders: ["baidu", "quark", "aliyun", "xunlei"],
    summary: "逐条提交公开分享链接、标题和可选提取码",
    rules: [
      "使用官网首页的资源分享表单。",
      "本站提供百度、夸克、阿里和迅雷的分享入口。",
    ],
  }),
  channel({
    id: "sopanya",
    name: "搜盘鸭",
    availability: "unavailable",
    submitUrl: "https://sopanya.com/login.html?next=submit-resource",
    loginUrl: "https://sopanya.com/login.html?next=submit-resource",
    login: "required",
    submission: "assisted",
    manualVerification: true,
    batchLimit: 1,
    supportedProviders: ["baidu", "quark", "aliyun", "uc", "xunlei"],
    summary: "准备单条资料，在官网用户中心投稿并登记结果",
    rules: [
      "在用户中心填写资源名称、公开分享链接、提取码和真实说明。",
      "可在官网“我的投稿”查看审核结果。",
    ],
  }),
  channel({
    id: "wangpansousuo",
    name: "网盘搜索",
    submitUrl: "https://wangpansousuo.net/share",
    loginUrl: "https://wangpansousuo.net/login",
    login: "required",
    submission: "official_form",
    batchLimit: 1,
    supportedProviders: ["quark", "baidu", "aliyun", "xunlei", "uc", "pan115"],
    summary: "登录后逐条投稿，审核通过后公开",
    rules: [
      "投稿需填写标题、网盘类型和分享链接，提取码可选。",
      "收到投稿回执后进入待审核队列。",
    ],
  }),
];
