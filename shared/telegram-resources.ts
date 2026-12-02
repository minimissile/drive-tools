import type { Provider } from "./types";

export const defaultTelegramChannel = "yunpan139";
export const telegramPollMinutes = 30;
export const telegramDefaultDirectory = "/盘序资源";
export const telegramTransferProviders = ["cmcc", "xunlei", "quark"] as const;
export function supportsTelegramTransfer(provider: Provider) {
  return telegramTransferProviders.some((candidate) => candidate === provider);
}

export function telegramWebChatId(channel: string) {
  return /^web-([1-9]\d{4,17})$/.exec(channel)?.[1];
}

export function telegramSourceUrl(channel: string) {
  const chat = telegramWebChatId(channel);
  return chat ? `https://web.telegram.org/k/#-${chat}` : `https://t.me/s/${channel}`;
}

export function telegramPostUrl(channel: string, messageId: number) {
  return telegramWebChatId(channel)
    ? telegramSourceUrl(channel)
    : `https://t.me/${channel}/${messageId}`;
}

export interface TelegramActivity {
  fees: {
    todayMicros: number;
    totalMicros: number;
    pending: number;
    siliconflow?: { todayEstimatedMicros: number; totalEstimatedMicros: number; unknown: number };
  };
  logs: { at: string; message: string; level: "info" | "warning" }[];
  queue?: { pending: number; active: number; needsBatch: number };
}

export interface TelegramActiveTask {
  channel: string;
  title: string;
  phase: "collecting" | "queued" | "transferring" | "sharing" | "classifying";
  pending: number;
  jobIds: string[];
}

export interface TelegramSingleTransfer {
  channel: string;
  itemId: string;
  accountId: string;
  directory: string;
}

export interface TelegramChannel {
  channel: string;
  title: string;
  accountId: string | null;
  directory: string;
  enabled: boolean;
  createShares?: boolean;
  busy: boolean;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  historyAvailable: boolean;
  backfillHistory?: boolean;
  lastHistoryAt?: string | null;
  historyError?: string | null;
  providers?: Provider[];
  error: string | null;
}

export type TelegramResourceState =
  | "pending"
  | "queued"
  | "archived"
  | "duplicate"
  | "unsupported"
  | "needs_batch"
  | "review"
  | "skipped"
  | "failed";

export const telegramDuplicateDetail = {
  archived: "同链接已入库",
  failed: "同链接原转存未完成",
  recorded: "同链接已有处理记录",
} as const;
export type TelegramDuplicateMatch = keyof typeof telegramDuplicateDetail;

export interface TelegramResource {
  id: string;
  title: string;
  postUrl: string;
  publishedAt: string | null;
  provider: import("./types").Provider;
  size: string | null;
  category: string | null;
  state: TelegramResourceState;
  duplicateMatch?: TelegramDuplicateMatch;
  error: string | null;
  resourceId: string | null;
  copyId: string | null;
  jobId: string | null;
}

export interface TelegramDestination {
  channel: string;
  accountId: string | null;
  directory: string;
  enabled: boolean;
  createShares?: boolean;
  backfillHistory?: boolean;
}

export interface TelegramResourcesContract {
  "telegram.activity": {
    args: { channel: string; includeLogs?: boolean };
    value: TelegramActivity;
  };
  "telegram.transferOne": {
    args: TelegramSingleTransfer;
    value: { state: TelegramResourceState; jobId: string | null };
  };
  "telegram.channels": { args: undefined; value: TelegramChannel[] };
  "telegram.items": {
    args: { channel: string; page: number };
    value: {
      items: TelegramResource[];
      page: number;
      pageSize: number;
      total: number;
    };
  };
  "telegram.add": { args: { url: string }; value: TelegramChannel };
  "telegram.openWeb": { args: { channel: string }; value: boolean };
  "telegram.configure": { args: TelegramDestination; value: TelegramChannel };
  "telegram.collect": {
    args: { channel: string; history?: boolean };
    value: { found: number };
  };
}
