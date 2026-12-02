import { now, type Database } from "../database";
import { budgetDayStart } from "../traffic";
import type { TelegramActivity } from "../../shared/telegram-resources";
import { archiveTransferBatchErrors } from "../../shared/transfer-recovery";
import { pendingResourceCategory } from "../../shared/resource-categories";
import { telegramAiPhase } from "./classification";

type Entry = TelegramActivity["logs"][number];

// Older records from newly supported providers retain their original disposition.
export const telegramPending = "(i.disposition='pending' OR (i.disposition='unsupported' AND i.provider IN ('xunlei','quark')))";
export const telegramActiveStages = "'queued','preflight','transferring','verifying','sharing','archiving'";

type ChannelWork = {
  channel: string;
  pending: number;
  transferring: number;
  sharing: number;
  classifying: number;
  jobIds: string | null;
};

export function readTelegramChannelWork(db: Database) {
  return db.all<ChannelWork>(
    `SELECT i.channel,
      COUNT(CASE WHEN j.stage='queued' OR
        (t.enabled=1 AND a.provider=i.provider AND a.enabled=1 AND a.status='connected'
          AND a.uid IS NOT NULL AND ${telegramPending}) THEN 1 END) pending,
      COUNT(CASE WHEN j.stage IN (${telegramActiveStages}) AND j.stage<>'queued' THEN 1 END) transferring,
      COUNT(CASE WHEN j.stage='completed' AND t.create_shares=1
        AND (t.enabled=1 OR i.manual_transfer=1) AND i.share_state IN ('pending','creating')
        AND EXISTS(SELECT 1 FROM accounts owner WHERE owner.id=c.account_id AND owner.uid=c.owner_uid
          AND owner.enabled=1 AND owner.status='connected') THEN 1 END) sharing,
      COUNT(CASE WHEN j.stage='completed' AND (t.enabled=1 OR i.manual_transfer=1)
        AND r.category=? AND i.classification='pending'
        AND (i.classification_retry_at IS NULL OR i.classification_retry_at<=?) THEN 1 END) classifying,
      GROUP_CONCAT(CASE WHEN j.stage IN (${telegramActiveStages}) THEN j.id END) jobIds
     FROM telegram_resource_items i JOIN telegram_channels t ON t.channel=i.channel
     LEFT JOIN accounts a ON a.id=t.account_id
     LEFT JOIN jobs j ON j.id=i.job_id
     LEFT JOIN copies c ON c.id=j.copy_id AND i.share_state IN ('pending','creating')
     LEFT JOIN resources r ON r.id=i.resource_id AND i.classification='pending'
     GROUP BY i.channel HAVING pending+transferring+sharing+classifying > 0`,
    pendingResourceCategory,
    now(),
  );
}

export function logTelegram(
  db: Pick<Database, "run">,
  channel: string,
  message: string,
  level: Entry["level"] = "info",
) {
  db.run(
    "INSERT INTO telegram_activity(channel,at,message,level) VALUES(?,?,?,?)",
    channel,
    now(),
    message,
    level,
  );
  db.run(
    `DELETE FROM telegram_activity WHERE channel=? AND id < COALESCE(
      (SELECT id FROM telegram_activity WHERE channel=? ORDER BY id DESC LIMIT 1 OFFSET 79),0)`,
    channel,
    channel,
  );
}

export function readTelegramActivity(
  db: Database,
  channel: string,
  includeLogs: boolean,
): TelegramActivity {
  const fees = db.get<TelegramActivity["fees"]>(
    `SELECT COALESCE(SUM(CASE WHEN created_at>=? THEN confirmed_micros END),0) todayMicros,
       COALESCE(SUM(confirmed_micros),0) totalMicros,
       COALESCE(SUM(confirmed_micros IS NULL AND status IN ('success','uncertain','reserved')),0) pending
     FROM api_calls WHERE endpoint='openrouter' AND phase=?`,
    budgetDayStart(),
    telegramAiPhase,
  )!;
  const siliconflow = db.get<{
    count: number; todayEstimatedMicros: number; totalEstimatedMicros: number; unknown: number;
  }>(
    `SELECT COUNT(*) count,
       COALESCE(SUM(CASE WHEN created_at>=? THEN estimated_micros END),0) todayEstimatedMicros,
       COALESCE(SUM(estimated_micros),0) totalEstimatedMicros,
       COALESCE(SUM(estimated_micros IS NULL),0) unknown
     FROM api_calls WHERE endpoint='siliconflow' AND phase=? AND status IN ('success','uncertain','reserved')`,
    budgetDayStart(), telegramAiPhase,
  )!;
  if (siliconflow.count) fees.siliconflow = {
    todayEstimatedMicros: siliconflow.todayEstimatedMicros,
    totalEstimatedMicros: siliconflow.totalEstimatedMicros,
    unknown: siliconflow.unknown,
  };
  const queue = db.get<NonNullable<TelegramActivity["queue"]>>(
    `SELECT COALESCE(SUM(${telegramPending}),0) pending,
      COALESCE(SUM(j.stage IN (${telegramActiveStages})),0) active,
      COALESCE(SUM(j.stage='failed' AND json_extract(j.metadata,'$.errorCode') IN (?,?)),0) needsBatch
     FROM telegram_resource_items i LEFT JOIN jobs j ON j.id=i.job_id WHERE i.channel=?`,
    ...archiveTransferBatchErrors,
    channel,
  )!;
  // Existing queue logs provide real transfer and verification milestones, including jobs
  // created before the Telegram activity panel was added.
  const logs = includeLogs
    ? db.all<Entry>(
        `WITH recent_jobs AS (
       SELECT j.logs,j.updated_at,j.error,i.title FROM telegram_resource_items i
       JOIN jobs j ON j.id=i.job_id WHERE i.channel=? ORDER BY j.updated_at DESC LIMIT 30
     ), transfer_logs AS (
       SELECT json_extract(e.value,'$.at') at,
         json_extract(e.value,'$.message') || ' · ' || title message,'info' level
       FROM recent_jobs, json_each(recent_jobs.logs) e
       WHERE json_extract(e.value,'$.message') IN ('开始转存。','开始校验文件。','文件已核验并入库，可按需创建本人分享。')
       UNION ALL
       SELECT updated_at,error || ' · ' || title,'warning' FROM recent_jobs WHERE error IS NOT NULL
     )
     SELECT at,message,level FROM (
       SELECT at,message,level FROM telegram_activity WHERE channel=?
       UNION ALL SELECT at,message,level FROM transfer_logs
     ) ORDER BY at DESC LIMIT 30`,
        channel,
        channel,
      )
    : [];
  return { fees, logs, queue };
}
