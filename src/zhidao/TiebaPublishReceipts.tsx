import { ArrowUpRight } from "lucide-react";
import type { TiebaPublishingDraft } from "../../shared/tieba-publishing";
import { tiebaArticleUrl } from "../../shared/wechat";
import { publishingStatus } from "../tieba-publishing/view";
import { Button, Status } from "../ui/primitives";
import { useOperationAction } from "./hooks";

function verifiedThreadUrl(draft: TiebaPublishingDraft) {
  if (draft.status !== "verified" || draft.receipt?.status !== "verified")
    return undefined;
  const { threadId, url } = draft.receipt;
  const parsed = tiebaArticleUrl.safeParse(url);
  return parsed.success && parsed.data === `https://tieba.baidu.com/p/${threadId}`
    ? parsed.data
    : undefined;
}

export function TiebaPublishReceipts({
  groups,
  showResourceTitle,
}: {
  groups: { title: string; drafts: TiebaPublishingDraft[] }[];
  showResourceTitle: boolean;
}) {
  const action = useOperationAction();
  return (
    <section className="publish-audit publish-tieba-receipts" aria-label="贴吧发布状态" aria-live="polite">
      <div className="publish-audit-toolbar"><strong>贴吧发布</strong></div>
      {groups.flatMap(({ title, drafts }) => drafts.map((draft) => {
        const threadUrl = verifiedThreadUrl(draft);
        const status = publishingStatus(draft.status);
        const label = draft.status === "pending_review" ? "审核中"
          : draft.status === "verified" ? "已发布"
          : status.label;
        return (
          <div className="publish-audit-record" key={draft.id}>
            {showResourceTitle ? <span>{title}</span> : null}
            <span>{draft.forumName}</span>
            <Status kind={status.kind}>{label}</Status>
            {threadUrl ? (
              <Button
                size="compact"
                disabled={!!action.pending}
                onClick={() => void action.run("system.external", { url: threadUrl })}
              >
                查看原帖 <ArrowUpRight size={14} aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        );
      }))}
    </section>
  );
}
