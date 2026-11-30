import type { PublishingRecord } from "../../shared/zhidao-workflow";
import { Button, Notice } from "../ui/primitives";

export function PublishingGenerationRecovery({
  record,
  busy,
  onCorrect,
  onAdjust,
  onKeep,
}: {
  record: PublishingRecord;
  busy: boolean;
  onCorrect(): void;
  onAdjust(): void;
  onKeep?(): void;
}) {
  const generation = record.generation!;
  const issues = generation.validation!.issues;
  const indexes = [...new Set(issues.map((issue) => issue.index))];
  return (
    <>
      <Notice warning>
        {onKeep
          ? "问答已写好。之前的检查对问法或相似度有建议，可以打开草稿直接检查和编辑。"
          : `有 ${indexes.length} 条问答的信息需要核实。可让 AI 修正标出的内容，或补充资源说明。`}
      </Notice>
      {!onKeep ? (
        <ol
          className="publishing-generation-issues"
          aria-label="需要修正的问答"
        >
          {indexes.map((index) => {
            const draft =
              generation.drafts.find((row) => row.index === index) ??
              generation.rejectedDrafts?.find((row) => row.index === index);
            return (
              <li key={index} value={index + 1}>
                <strong>
                  {draft?.question || record.rows[index]?.question}
                </strong>
                {draft ? <p>{draft.introduction}</p> : null}
                {issues
                  .filter((issue) => issue.index === index)
                  .map((issue, position) => (
                    <p className="publishing-generation-reason" key={position}>
                      {issue.reason}
                    </p>
                  ))}
              </li>
            );
          })}
        </ol>
      ) : null}
      <div className="publishing-generation-actions">
        <Button primary disabled={busy} onClick={onKeep ?? onCorrect}>
          {onKeep ? "查看并编辑草稿" : "修正问题并重新检查"}
        </Button>
        <Button quiet disabled={busy} onClick={onAdjust}>
          调整关键词或资源说明
        </Button>
        {!onKeep ? (
          <small className="muted">
            将调用 AI，仅重写有问题的问答，保留其他草稿。
          </small>
        ) : null}
      </div>
    </>
  );
}
