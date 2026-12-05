import { z } from "zod";
import { websiteAccountIdSchema } from "./website-accounts";

export const weiboCollectionInput = z.object({
  accountId: websiteAccountIdSchema,
  kind: z.enum(["links", "author", "search"]),
  targets: z.array(z.string().trim().min(1).max(500)).min(1).max(100),
  pages: z.number().int().min(1).max(10).default(3),
  maxPosts: z.number().int().min(1).max(200).default(50),
  commentPages: z.number().int().min(0).max(5).default(1),
});
export type WeiboCollectionInput = z.infer<typeof weiboCollectionInput>;
export type WeiboCollectionMetric = {
  value: number | null;
  display: string | null;
};
export type WeiboCollectedLink = {
  url: string;
  provider: string | null;
  code: string;
  source: "body" | "authorComment" | "comment";
  commentId: string | null;
  resolved: boolean;
  observedAt?: string;
};
export interface WeiboCollectedPost {
  id: string;
  bid: string;
  url: string;
  authorId: string;
  author: string;
  text: string;
  publishedAt: string | null;
  publishedDisplay: string;
  topics: string[];
  images: string[];
  metrics: Record<
    "reads" | "likes" | "comments" | "reposts",
    WeiboCollectionMetric
  >;
  links: WeiboCollectedLink[];
  commentScope: "notRequested" | "partial" | "exhausted" | "failed";
  commentCount: number;
  commentsCheckedAt: string | null;
  warnings: string[];
  collectedAt: string;
  firstSeenAt: string;
}
export interface WeiboCollectionJob {
  id: string;
  input: WeiboCollectionInput;
  status: "running" | "paused" | "completed" | "failed";
  targetIndex: number;
  page: number;
  processed: number;
  added: number;
  updated: number;
  failed: number;
  warnings: string[];
  message: string;
  createdAt: string;
  updatedAt: string;
  errorCode?: string;
  pauseReason?: "user" | "restart";
}

export const weiboDiscoveryDirections = {
  all: {
    label: "综合资源",
    queries: [
      "漫剧 网盘",
      "学习资料 网盘",
      "影视 夸克网盘",
      "软件 资源 网盘",
      "电子书 网盘",
      "迅雷网盘 合集",
    ],
  },
  comics: {
    label: "漫剧与动漫",
    queries: ["漫剧 网盘", "动漫合集 网盘", "短剧 网盘"],
  },
  movies: {
    label: "影视剧集",
    queries: ["电影 夸克网盘", "电视剧 网盘", "影视合集 迅雷网盘"],
  },
  learning: {
    label: "学习与资料",
    queries: ["学习资料 网盘", "考研资料 网盘", "电子书 网盘"],
  },
  software: {
    label: "软件与工具",
    queries: ["软件 网盘", "工具 夸克网盘", "设计素材 网盘"],
  },
} as const;
export const weiboAutomaticInput = z.object({
  accountId: websiteAccountIdSchema,
  direction: z
    .enum(["all", "comics", "movies", "learning", "software"])
    .default("all"),
  intervalMinutes: z.number().int().min(5).max(1440).default(30),
  maxPosts: z.number().int().min(1).max(50).default(10),
  commentPages: z.number().int().min(0).max(5).default(1),
});
export type WeiboAutomaticInput = z.infer<typeof weiboAutomaticInput>;
export interface WeiboDiscoveryAuthor {
  uid: string;
  name: string;
  foundAt: string;
  checkedAt: string | null;
  evidenceUrl: string;
}
export interface WeiboAutomaticState {
  enabled: boolean;
  busy: boolean;
  config: WeiboAutomaticInput | null;
  phase: "idle" | "search" | "authors" | "waiting" | "blocked";
  message: string;
  nextAt: string | null;
  rounds: number;
  sources: WeiboDiscoveryAuthor[];
  keywords: string[];
  activeJobId: string | null;
  lastRun: {
    at: string;
    added: number;
    updated: number;
    resources: number;
  } | null;
  logs: { at: string; message: string }[];
}
export const weiboCollectionFilter = z.object({
  page: z.number().int().min(1).max(1_000_000).default(1),
  query: z.string().trim().max(200).default(""),
  jobId: z.string().max(100).default(""),
  links: z.enum(["all", "drive", "short", "none"]).default("all"),
  sort: z
    .enum(["collectedAt", "publishedAt", "likes", "comments", "reposts"])
    .default("collectedAt"),
});
export type WeiboCollectionFilter = z.infer<typeof weiboCollectionFilter>;
export type WeiboCollectionPage = {
  items: WeiboCollectedPost[];
  total: number;
  page: number;
  pageSize: number;
};
export type WeiboCollectionRequest =
  | { kind: "detail"; target: string }
  | { kind: "author"; target: string; page: number }
  | { kind: "search"; target: string; page: number }
  | {
      kind: "comments";
      target: string;
      authorId: string;
      cursor: string;
      cursorType: number;
    };
export interface WeiboCollectionContract {
  "weibo.collection.automatic": { args: undefined; value: WeiboAutomaticState };
  "weibo.collection.automaticStart": {
    args: z.input<typeof weiboAutomaticInput>;
    value: WeiboAutomaticState;
  };
  "weibo.collection.automaticStop": {
    args: undefined;
    value: WeiboAutomaticState;
  };
  "weibo.collection.automaticRun": {
    args: undefined;
    value: WeiboAutomaticState;
  };
  "weibo.collection.overview": {
    args: undefined;
    value: { busy: boolean; jobs: WeiboCollectionJob[] };
  };
  "weibo.collection.list": {
    args: z.input<typeof weiboCollectionFilter>;
    value: WeiboCollectionPage;
  };
  "weibo.collection.get": {
    args: { id: string };
    value: {
      post: WeiboCollectedPost;
      history: { at: string; metrics: WeiboCollectedPost["metrics"] }[];
    };
  };
  "weibo.collection.start": {
    args: z.input<typeof weiboCollectionInput>;
    value: WeiboCollectionJob;
  };
  "weibo.collection.stop": { args: { id: string }; value: void };
  "weibo.collection.resume": {
    args: { id: string };
    value: WeiboCollectionJob;
  };
  "weibo.collection.export": {
    args: z.input<typeof weiboCollectionFilter>;
    value: string | null;
  };
}
