import { needsTransferBatch } from "../../shared/transfer-recovery";

export type TaskFilter = "attention" | "active" | "needs_batch" | "completed" | "all";
export function taskGroup(
  stage: string,
  errorCode?: string | null,
): Exclude<TaskFilter, "all"> | "cancelled" {
  if (stage === "failed" && needsTransferBatch(errorCode)) return "needs_batch";
  if (["failed", "needs_review", "waiting_login"].includes(stage))
    return "attention";
  if (stage === "completed") return "completed";
  if (stage === "cancelled") return "cancelled";
  return "active";
}
