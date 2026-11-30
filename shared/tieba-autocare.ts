import { tiebaCareActions, type TiebaCareAction } from "./tieba-actions";
import { z } from "zod";
import {
  websiteAccountIdSchema,
  type WebsiteAccount,
} from "./website-accounts";
import type { RuntimeLogPage } from "./runtime-logs";
import { tiebaForumNameSchema } from "./tieba-forums";

export interface TiebaForumReading {
  forumId: string;
  name: string;
  url: string;
  level: number | null;
  experience: number | null;
  signed: boolean | null;
  canSign: boolean | null;
  message: string | null;
  checkedAt: string;
  /** Current verified account relationship, never inferred from a missing widget. */
  followed?: boolean | null;
  personalStatsMessage?: string | null;
  memberCount?: number | null;
  postCount?: number | null;
  threadCount?: number | null;
}
export interface TiebaForumFollowReceipt {
  status: "followed" | "uncertain";
  uid: string;
  reading: TiebaForumReading;
  checkedAt: string;
  message: string;
}
export interface TiebaFollowIntent {
  status: "submitting" | "uncertain" | "verified";
  submittedAt: string;
  checkedAt: string | null;
  message: string;
}
export interface TiebaAutocareTarget extends TiebaForumReading {
  /** Legacy targets came from the official followed list. */
  source?: "followed" | "observed";
  id: string;
  accountId: string;
  uid: string;
  paused: boolean;
  pauseReason: string | null;
  pauseCode?: string;
  syncedAt: string;
  followIntent?: TiebaFollowIntent;
}
export interface TiebaFollowedForumSync {
  accountId: string;
  uid: string;
  syncedAt: string;
  count: number;
}
export function tiebaTargetHasIdentityPause(
  target: Pick<TiebaAutocareTarget, "paused" | "pauseCode" | "pauseReason">,
) {
  if (!target.paused) return false;
  return target.pauseCode
    ? /^(TIEBA_.*(?:LOGIN|IDENTITY|UID).*|ENVIRONMENT_CHANGED)$/.test(
        target.pauseCode,
      )
    : [
        "账号环境或登录身份已变化，请重新准备内容后再提交。",
        "贴吧当前身份已变化，已停止原账号任务，请重新核验账号。",
        "当前关注列表中已无此吧，请核实后重新同步",
      ].includes(target.pauseReason ?? "");
}
export const tiebaAutocareConfigSchema = z.object({
  actions: z
    .array(z.enum(tiebaCareActions))
    .min(1, "请选择至少一项自动化操作")
    .max(2)
    .transform((actions) => [...new Set(actions)])
    .optional(),
  targetIds: z
    .array(z.string().regex(/^tiebatarget_[\w-]+$/))
    .max(300)
    .transform((ids) => [...new Set(ids)]),
});
export type TiebaAutocareConfig = z.infer<typeof tiebaAutocareConfigSchema>;
export type TiebaAutocareTaskStatus =
  | "pending"
  | "running"
  | "submitting"
  | "verified"
  | "already_signed"
  | "uncertain"
  | "failed"
  | "skipped"
  | "expired"
  | "cancelled";
export interface TiebaAutocareTask {
  id: string;
  targetId: string;
  accountId: string;
  uid: string;
  forumId: string;
  forumName: string;
  action: TiebaCareAction;
  threadId?: string;
  threadTitle?: string;
  threadUrl?: string;
  authorUid?: string;
  day: string;
  status: TiebaAutocareTaskStatus;
  plannedAt: string;
  deadlineAt: string;
  startedAt: string | null;
  submittedAt: string | null;
  checkedAt: string | null;
  message: string;
  configRevision: number;
  createdAt: string;
  updatedAt: string;
}
export interface TiebaAutocareRun {
  id: string;
  day: string;
  startedAt: string;
  deadlineAt: string;
  status: "running" | "ended" | "stopped";
}
export interface TiebaAutocareSnapshot {
  availableActions?: TiebaCareAction[];
  startResult?: {
    accounts: {
      accountId: string;
      status: "ready" | "failed";
      targets: number;
      message: string;
    }[];
  };
  addition?: {
    accountId: string;
    items: {
      name: string;
      targetId?: string;
      status: "followed" | "uncertain" | "failed";
      message: string;
    }[];
  };
  /** Feedback from one explicit follow/reconciliation request; the intent also persists on its target. */
  followResult?: {
    targetId: string;
    status: "followed" | "uncertain" | "failed";
    message: string;
  };
  /** One explicit observation request only; never persists or authorizes actions. */
  observation?: {
    accountId: string;
    succeeded: string[];
    failed: { name: string; message: string }[];
  };
  revision: number;
  enabled: boolean;
  busy: boolean;
  config: TiebaAutocareConfig;
  run: TiebaAutocareRun | null;
  accounts: WebsiteAccount[];
  targets: TiebaAutocareTarget[];
  tasks: TiebaAutocareTask[];
  logs: RuntimeLogPage;
  message: string;
}
export const tiebaAutocareApplySchema = z.object({
  config: tiebaAutocareConfigSchema,
  revision: z.number().int().positive(),
  confirmed: z.literal(true),
});
export const tiebaAutocareSaveSchema = z.object({
  config: tiebaAutocareConfigSchema,
  revision: z.number().int().positive(),
});
export const tiebaAutocareToggleSchema = z.object({
  enabled: z.boolean(),
  revision: z.number().int().positive(),
  confirmed: z.literal(true),
});
export const tiebaAutocareSyncSchema = z.object({
  accountId: websiteAccountIdSchema,
});
export const tiebaAutocareStartSchema = z.object({
  accountIds: z
    .array(websiteAccountIdSchema)
    .min(1)
    .transform((ids) => [...new Set(ids)]),
  revision: z.number().int().positive(),
  confirmed: z.literal(true),
});
export const tiebaAutocareObserveSchema = z.object({
  accountId: websiteAccountIdSchema,
  forumNames: z
    .array(tiebaForumNameSchema)
    .min(1, "请选择至少一个观察吧")
    .transform((names) => [...new Set(names)]),
});
export const tiebaAutocareAddSchema = z.object({
  accountId: websiteAccountIdSchema,
  forumNames: z
    .array(tiebaForumNameSchema)
    .min(1, "请选择至少一个贴吧")
    .transform((names) => {
      const seen = new Set<string>();
      return names.filter((name) => {
        const key = name.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }),
  revision: z.number().int().positive(),
  confirmed: z.literal(true),
});
export const tiebaAutocarePauseSchema = z.object({
  targetId: z.string().regex(/^tiebatarget_[\w-]+$/),
  paused: z.boolean(),
  revision: z.number().int().positive(),
});
export const tiebaAutocareReconcileSchema = z.object({
  taskId: z.string().regex(/^tiebatask_[\w-]+$/),
});
export const tiebaAutocareFollowSchema = z.object({
  targetId: z.string().regex(/^tiebatarget_[\w-]+$/),
  revision: z.number().int().positive(),
  confirmed: z.literal(true),
});
type Contract<A> = { args: A; value: TiebaAutocareSnapshot };
export interface TiebaAutocareContract {
  "tieba.autocare.snapshot": Contract<undefined>;
  "tieba.autocare.apply": Contract<z.infer<typeof tiebaAutocareApplySchema>>;
  "tieba.autocare.save": Contract<z.infer<typeof tiebaAutocareSaveSchema>>;
  "tieba.autocare.sync": Contract<z.infer<typeof tiebaAutocareSyncSchema>>;
  "tieba.autocare.start": Contract<z.infer<typeof tiebaAutocareStartSchema>>;
  "tieba.autocare.observe": Contract<
    z.infer<typeof tiebaAutocareObserveSchema>
  >;
  "tieba.autocare.add": Contract<z.infer<typeof tiebaAutocareAddSchema>>;
  "tieba.autocare.follow": Contract<z.infer<typeof tiebaAutocareFollowSchema>>;
  "tieba.autocare.toggle": Contract<z.infer<typeof tiebaAutocareToggleSchema>>;
  "tieba.autocare.pause": Contract<z.infer<typeof tiebaAutocarePauseSchema>>;
  "tieba.autocare.reconcile": Contract<
    z.infer<typeof tiebaAutocareReconcileSchema>
  >;
}
