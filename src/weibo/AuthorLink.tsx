import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { weiboAuthorUidSchema } from "../../shared/weibo-profile";
import { ipc } from "../api/client";
import { useFeedbackActions } from "../state/feedback";

export function AuthorLink({
  uid,
  name,
  accountId,
}: {
  uid: string;
  name: string;
  accountId: string;
}) {
  const [pending, setPending] = useState(false);
  const { notify } = useFeedbackActions();
  const label = name || uid;
  if (!weiboAuthorUidSchema.safeParse(uid).success) return <span>{label}</span>;
  const open = async () => {
    if (pending) return;
    if (!accountId) {
      notify("请先选择用于查看主页的微博采集账号。", "warning");
      return;
    }
    setPending(true);
    try {
      await ipc("websiteAccounts.openWeiboAuthor", { id: accountId, uid });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "微博主页暂时无法打开，请重试。";
      notify(
        /UNKNOWN_METHOD|未注册.*操作|不支持此操作/.test(message)
          ? "微博主页入口尚未加载，请点击顶部「应用更新并重启」后重试。"
          : message,
        "error",
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <button
      type="button"
      className="weibo-author-link"
      aria-label={`查看${label}的微博主页`}
      title="使用采集账号的浏览器环境查看主页"
      disabled={pending}
      aria-busy={pending}
      onClick={() => void open()}
    >
      <span>{label}</span>
      <ExternalLink size={12} aria-hidden="true" />
    </button>
  );
}
