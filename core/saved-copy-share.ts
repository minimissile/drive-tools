import type { Resource, ResourceCopy } from "../shared/types";
import { AppError } from "./errors";
import { parseShare } from "./links";
import type { Repository } from "./repository";
import { copySource } from "./resource-drive-links";
import type { SecretStore } from "./secrets";

export async function readSavedCopyShare(
  repo: Pick<Repository, "getAccount">,
  secrets: Pick<SecretStore, "get">,
  resource: Resource,
  copy: ResourceCopy,
) {
  if (!copy.shareUrl)
    throw new AppError(
      "SHARE_NOT_READY",
      "尚未保存本人分享链接，请先创建或填写分享。",
    );
  const origin = copySource(copy, resource);
  if (
    copy.source &&
    (copy.status !== "ready" ||
      !copy.shareId ||
      !copy.ownerUid ||
      copy.shareOwnerUid !== copy.ownerUid ||
      copy.ownerUid !== repo.getAccount(copy.accountId).uid)
  )
    throw new AppError("SHARE_NOT_READY", "补充副本尚未完成本人分享归档。");
  const code = await secrets.get(`share:${copy.id}`);
  if (copy.source && code === null)
    throw new AppError(
      "SHARE_NOT_READY",
      "本机缺少此分享的提取码记录，请先核对本人分享。",
    );
  const share = parseShare(copy.shareUrl, code ?? "");
  if (share.provider !== origin.provider)
    throw new AppError("INVALID_LINK", "本人分享与资源网盘不一致。");
  if (share.url === origin.url && origin.kind !== "owned")
    throw new AppError(
      "FOREIGN_SHARE_BLOCKED",
      "未保存本人分享，不能将来源链接当作本人分享复制。",
    );
  return share;
}
