import {
  ChartNoAxesCombined,
  FileOutput,
  FilePlus2,
  Files,
  Fingerprint,
  FolderTree,
  Keyboard,
  LayoutDashboard,
  Library,
  ListChecks,
  NotebookPen,
  Plug,
  Radar,
  Send,
  Share2,
  Users,
  Workflow,
  BrainCircuit,
  ScrollText,
  type LucideIcon,
} from "lucide-react";
import type { Page } from "./state";
import { operationEntries } from "./zhidao/navigation";
import { discoveryEntries, driveFilesEntry } from "./resources/navigation";

interface NavigationEntry {
  page: Page;
  title: string;
  Icon: LucideIcon;
  group?: string;
}
export interface WorkbenchEntry extends NavigationEntry {
  description: string;
}

export const sidebarEntries: NavigationEntry[] = [
  { page: "workbench", title: "工作台", Icon: LayoutDashboard },
  { page: "library", title: "资源库", Icon: Library, group: "内容资产" },
  { page: "resource-catalog", title: "资源清单", Icon: ListChecks },
  { page: "traffic", title: "流量词库", Icon: Radar, group: "内容规划" },
  { page: "intelligent-operations", title: "智能运营", Icon: BrainCircuit },
  { page: "search", title: "搜索运营", Icon: Workflow },
  { page: "distribution", title: "内容分发", Icon: Share2 },
  {
    page: "share-statistics",
    title: "分享统计",
    Icon: ChartNoAxesCombined,
    group: "运营复盘",
  },
  { page: "accounts", title: "账号管理", Icon: Users, group: "工作空间" },
  { page: "photo-posts", title: "资源图文营销", Icon: NotebookPen },
  { page: "browser-environments", title: "指纹浏览器", Icon: Fingerprint },
  { page: "settings", title: "连接与设置", Icon: Plug },
  { page: "system-logs", title: "异常日志", Icon: ScrollText },
];
export const resourceOperations: WorkbenchEntry[] = [
  driveFilesEntry,
  {
    page: "intake",
    title: "录入资源",
    description: "整理链接、资料说明与封面",
    Icon: FilePlus2,
  },
  {
    page: "resource-export",
    title: "AI 资源导出",
    description: "按需求筛选资源并导出清单",
    Icon: FileOutput,
  },
  {
    page: "batch",
    title: "批量处理",
    description: "导入资料、批量转存与插入素材",
    Icon: Files,
  },
  {
    page: "split",
    title: "资料拆分",
    description: "选择目录项，生成独立本人分享",
    Icon: FolderTree,
  },
  {
    page: "tasks",
    title: "转存任务",
    description: "查看进度、核对异常与恢复任务",
    Icon: ListChecks,
  },
];
export const contentOperations: WorkbenchEntry[] = [
  {page:"photo-posts",title:"资源图文营销",description:"补填中文口令，制作三张图并交付到抖音、快手、小红书",Icon:NotebookPen},
  { page: "pipix-sources", title: "皮皮虾采集", description: "采集图文与评论，共用于知乎、微博等渠道草稿", Icon: Library },
  {page:"resource-answers", title:"资源问答", description:"围绕问题和资源生成文字、图片与图文，逐版校准", Icon:NotebookPen},
  {
    page: "studio",
    title: "内容工作室",
    description: "制作文案、图片、组图与视频",
    Icon: NotebookPen,
  },
  {
    page: "publish",
    title: "发布准备",
    description: "审阅交付内容，打开窗口并回填链接",
    Icon: Send,
  },
  {
    page: "keyboard-skins",
    title: "键盘皮肤分发",
    description: "随机抽取键盘皮肤，制作分发合辑",
    Icon: Keyboard,
  },
];
export const csdnOperations: WorkbenchEntry[] = [
  {
    page: "csdn-workflow",
    title: "CSDN 自动创作与发布",
    description: "选词配资料，审阅后自动填写与提交",
    Icon: Workflow,
  },
  {
    page: "csdn-studio",
    title: "CSDN 教程创作",
    description: "关联本人资料，创作与审阅技术教程",
    Icon: NotebookPen,
  },
  {
    page: "csdn-publish",
    title: "CSDN 发布准备",
    description: "交付 Markdown，记录提交与审核结果",
    Icon: Send,
  },
];
export const weiboOperations: WorkbenchEntry[] = [
  { page: "weibo-collection", title: "微博数据采集", description: "自动发现资源帖与博主，持续采集网盘链接和互动数据", Icon: Radar },
  { page: "weibo-marketing", title: "微博内容", description: "按账号管理选题、草稿、发布与数据复盘", Icon: Send },
];
export const bilibiliOperations: WorkbenchEntry[] = [
  {
    page: "bilibili-content",
    title: "哔哩哔哩内容",
    description: "连接账号，制作视频、图文动态与专栏稿件并准备投稿",
    Icon: NotebookPen,
  },
];
export const zhihuOperations: WorkbenchEntry[] = [
  { page: "zhihu-operations", title: "知乎自动养号", description: "规则发文、推荐回答、随机点赞与评论、关注待办", Icon: Send },
];
export const tiebaOperations: WorkbenchEntry[] = [
  { page: "tieba-autocare", title: "贴吧自动养号", description: "同步关注吧，按目标签到并核对官网结果", Icon: ListChecks },
  { page: "tieba-publishing", title: "贴吧资源发帖", description: "选流量词和网盘资源，发布并统计帖子数据", Icon: Send },
  {
    page: "tieba-analysis",
    title: "贴吧数据分析",
    description: "查询贴吧帖子、浏览量和互动数据，查看资源发现结果",
    Icon: ChartNoAxesCombined,
  },
];
export const wechatOperations: WorkbenchEntry[] = [
  { page: "wechat-workflow", title: "公众号草稿箱", description: "导入文章、替换资源与插图，发送到微信草稿箱", Icon: NotebookPen },
];
export const jianshuOperations: WorkbenchEntry[] = [
  {page:"jianshu-workflow",title:"简书内容",description:"采集素材或关联资源，编辑文章并交接简书发布",Icon:NotebookPen},
];
export const smzdmOperations: WorkbenchEntry[] = [
  {
    page: "smzdm-workflow",
    title: "什么值得买文章分发",
    description: "导入公众号文章，关联本人资源，编辑检查后发布",
    Icon: NotebookPen,
  },
];

export const workbenchEntries: readonly WorkbenchEntry[] = [
  ...discoveryEntries,
  ...resourceOperations,
  ...operationEntries,
  ...csdnOperations,
  ...weiboOperations,
  ...bilibiliOperations,
  ...zhihuOperations,
  ...tiebaOperations,
  ...smzdmOperations,
  ...jianshuOperations,
  ...wechatOperations,
  ...contentOperations,
];

const accountPages: Page[] = [
  "accounts",
  "website-accounts",
  "bilibili-accounts",
  "smzdm-accounts",
  "jianshu-accounts",
  "wechat-accounts",
  "zhidao-accounts",
];
export function sidebarPage(page: Page): Page {
  if (accountPages.includes(page)) return "accounts";
  return sidebarEntries.some((entry) => entry.page === page)
    ? page
    : "workbench";
}
export function pageTitle(page: Page) {
  if (accountPages.includes(page)) return "账号管理";
  const target = page === "bulk" ? "batch" : page;
  return [...sidebarEntries, ...workbenchEntries].find(
    (entry) => entry.page === target,
  )?.title;
}
