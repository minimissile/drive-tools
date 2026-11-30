import { now, type Database } from "../database";
import { needsTransferBatch, telegramSkippedCheckpoint } from "../../shared/transfer-recovery";
import { logTelegram } from "./activity";

type Store = Pick<Database, "all" | "get" | "run" | "transaction">;
type SkippableTransfer = {
  id: string;
  job_id: string;
  channel: string;
  title: string;
  error: string | null;
  error_code: string | null;
};

const failedTransfers = `SELECT i.id,i.channel,i.title,j.id job_id,j.error,
    json_extract(j.metadata,'$.errorCode') error_code
  FROM telegram_resource_items i JOIN jobs j ON j.id=i.job_id
  WHERE j.kind='transfer' AND j.stage IN ('failed','needs_review','waiting_login')`;

function skipTransfer(db: Store, item: SkippableTransfer) {
  db.run(
    `UPDATE jobs SET stage='cancelled',checkpoint=?,updated_at=?,
      metadata=json_set(metadata,'$.telegramSkippedFrom',json_object('stage',stage,'checkpoint',checkpoint))
      WHERE id=?`,
    telegramSkippedCheckpoint, now(), item.job_id,
  );
  db.run(
    "UPDATE telegram_resource_items SET disposition='skipped',share_state='skipped' WHERE id=?",
    item.id,
  );
}

export function skipFailedAutomaticTelegramTransfer(db: Store, jobId: string) {
  db.transaction(() => {
    const item = db.get<SkippableTransfer>(
      `${failedTransfers} AND j.id=? AND i.manual_transfer=0`, jobId,
    );
    if (!item) return;
    skipTransfer(db, item);
    logTelegram(db, item.channel, `已跳过 · ${item.title} · ${item.error ?? "转存未完成"}`, "warning");
  });
}

export function clearTelegramBacklog(db: Store, channel: string) {
  return db.transaction(() => {
    const transfers = db.all<SkippableTransfer>(`${failedTransfers} AND i.channel=?`, channel);
    for (const item of transfers) skipTransfer(db, item);
    const admission = db.run(
      "UPDATE telegram_resource_items SET disposition='skipped' WHERE channel=? AND disposition='review' AND job_id IS NULL",
      channel,
    );
    const shares = db.run(
      "UPDATE telegram_resource_items SET share_state='skipped' WHERE channel=? AND share_state='review' AND manual_transfer=0",
      channel,
    );
    const oversized = transfers.filter((item) => needsTransferBatch(item.error_code)).length;
    const abnormal = transfers.length - oversized + Number(admission.changes);
    const skippedShares = Number(shares.changes);
    if (oversized || abnormal || skippedShares)
      logTelegram(db, channel, `历史任务已清理 · 超限 ${oversized} 条 · 异常 ${abnormal} 条 · 建分享 ${skippedShares} 条`);
    return { oversized, abnormal, skippedShares };
  });
}
