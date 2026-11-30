import type { Job, ResourceCopy } from "./types";

export const abandonedTransferCheckpoint = "abandoned";
export const telegramSkippedCheckpoint = "telegram_skipped";
export const archiveTransferBatchErrors = [
  "BATCH_FILE_LIMIT",
  "ARCHIVE_TRANSFER_BATCH_REQUIRED",
] as const;

export function needsTransferBatch(errorCode?: string | null) {
  return archiveTransferBatchErrors.some((code) => code === errorCode);
}

export function canDiscardTransfer(job: Job, copy: ResourceCopy) {
  return (
    job.kind === "transfer" &&
    !job.batchId &&
    !job.targetId &&
    ["failed", "waiting_login", "needs_review", "cancelled"].includes(job.stage) &&
    ["new", "folder_ready", "transfer_requested", "remote_task"].includes(job.checkpoint) &&
    !copy.verifiedAt &&
    !copy.shareId &&
    !copy.shareUrl &&
    !copy.files.length
  );
}
