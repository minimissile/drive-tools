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
          ? "问答已写好。含有审阅意见的条目会在编辑页标出，可以直接核对、修改或移除。"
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
        {onKeep && issues.some((issue) => issue.kind === "unsupported") ? (
          <Button disabled={busy} onClick={onCorrect}>
            用 AI 修正标注项
          </Button>
        ) : null}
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
