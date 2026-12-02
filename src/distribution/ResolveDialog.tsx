import { useLocalDraft } from "../hooks/useLocalDraft";
import {
  distributionIssueStatuses,
  distributionNoteLimit,
  distributionStatusLabels,
  type DistributionRecord,
} from "../../shared/distribution";
import { ipc } from "../api/client";
import { Dialog } from "../ui/Dialog";
import { Button, Field, Notice } from "../ui/primitives";
import { Select } from "../ui/Select";
import type { DistributionModel } from "./useDistribution";

const outcomes = [
  "submitted",
  "processing",
  "reviewing",
  "published",
  "rejected",
  "failed",
  "skipped",
] as const;
type Outcome = (typeof outcomes)[number];
interface Draft {
  status: Outcome;
  note: string;
  receipt: string;
}
export function ResolveDialog({
  task,
  workspace,
  model,
  onClose,
}: {
  task: DistributionRecord;
  workspace: string;
  model: DistributionModel;
  onClose(): void;
}) {
  const currentOutcome = outcomes.find((status) => status === task.status) ?? "submitted";
  const draft = useLocalDraft<Draft>(
    `distribution:resolve:v2:${workspace}:${task.id}`,
    { status: currentOutcome, note: currentOutcome === task.status ? task.message : "", receipt: "" },
    (value) => {
      const saved = value as Partial<Draft & { url: string }>;
      return {
        status:
          saved?.status && outcomes.includes(saved.status)
            ? saved.status
            : currentOutcome,
        note: typeof saved?.note === "string" ? saved.note.slice(0, distributionNoteLimit) : "",
        receipt:
          typeof saved?.url === "string" && saved.url && saved.url.length <= 500
            ? saved.url
            : typeof saved?.receipt === "string" ? saved.receipt.slice(0, 500) : "",
      };
    },
  );
  return (
    <Dialog title="核对平台结果" busy={model.busy} onClose={onClose}>
      <form
        className="distribution-resolve"
        onSubmit={(event) => {
          event.preventDefault();
          const reference = draft.value.receipt.trim();
          const referenceInput = /^https?:\/\//i.test(reference)
            ? { url: reference }
            : { receipt: reference };
          void model
            .run(
              () =>
                ipc("distribution.resolve", {
                  taskId: task.id,
                  status: draft.value.status,
                  note: draft.value.note,
                  ...referenceInput,
                }),
              "平台结果已保存；刷新失败时重试读取即可。",
            )
            .then((result) => {
              if (result) {
                draft.clear();
                onClose();
              }
            });
        }}
      >
        <div className="distribution-resolve-context">
          <strong>{task.title}</strong>
          <p>{task.shareUrl}</p>
          {task.reference ? <p>回执 {task.reference}</p> : null}
        </div>
        <Notice>请根据官网结果登记。结果待核对的链接会跳过自动重投。</Notice>
        <Field label="官网阶段">
          <Select
            value={draft.value.status}
            items={outcomes.map((status) => ({
              value: status,
              label: distributionStatusLabels[status],
            }))}
            onValueChange={(status) =>
              draft.update({
                status: status as Outcome,
                note: status === task.status ? task.message : "",
              })
            }
          />
        </Field>
        {distributionIssueStatuses.includes(draft.value.status) ? (
          <Field label="原因" hint="可选">
            <input
              maxLength={distributionNoteLimit}
              value={draft.value.note}
              onChange={(event) => draft.update({ note: event.target.value })}
            />
          </Field>
        ) : null}
        <Field label="官网回执编号或链接" hint="可选">
          <input
            maxLength={500}
            value={draft.value.receipt}
            onChange={(event) => draft.update({ receipt: event.target.value })}
          />
        </Field>
        {draft.error ? <Notice warning>{draft.error}</Notice> : null}
        <Button
          type="submit"
          primary
          disabled={model.busy}
        >
          保存核对结果
        </Button>
      </form>
    </Dialog>
  );
}
