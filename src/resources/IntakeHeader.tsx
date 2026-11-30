import { History } from "lucide-react";
import { Header } from "../ui/primitives";
import { WorkflowProgress } from "../ui/WorkflowProgress";
import "./intake-header.css";

const stages = ["资源信息", "检索流量词", "校验与转存", "本人分享", "本地归档"];

export function IntakeHeader({
  editing,
  step,
  mode,
  restored,
  needsFileRead,
}: {
  editing: boolean;
  step: "info" | "keywords" | "files";
  mode: "transfer" | "owned" | "edit" | "setup";
  restored: boolean;
  needsFileRead: boolean;
}) {
  const active = step === "info" ? 0 : step === "keywords" ? 1 : 2;
  const labels = mode === "transfer" ? stages : stages.slice(0, 2);
  return (
    <div className="intake-header">
      <Header
        title={editing ? "继续整理这份资源。" : "录入一份资源。"}
        action={
          mode !== "setup" ? (
            <WorkflowProgress
              label="资源归档流程"
              steps={labels}
              active={active}
            />
          ) : null
        }
      />
      {restored ? (
        <p className="intake-draft-restored" role="status">
          <History size={14} aria-hidden="true" />
          <span>
            已恢复未保存的输入
            {needsFileRead ? "，转存前请重新读取并选择文件。" : "。"}
          </span>
        </p>
      ) : null}
    </div>
  );
}
