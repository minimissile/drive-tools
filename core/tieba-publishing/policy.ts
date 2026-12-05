import {
  tiebaRepostCommentLimit,
  tiebaResourcePostLengthIssue,
  type TiebaPublishingDraft,
} from "../../shared/tieba-publishing";
import { AppError } from "../errors";
import { parseShare } from "../links";
import {
  topicFingerprint,
  topicHash,
  topicSurface,
} from "../tieba-topics/policy";
export { topicFingerprint, topicHash, topicSurface };
const urls = (text: string) =>
  text.match(/https?:\/\/[^\s<>"'，。；）)]+/giu) ?? [];
export function checkResourcePost(
  draft: Pick<
    TiebaPublishingDraft,
    | "title"
    | "body"
    | "resources"
    | "linkPlacement"
    | "commentBody"
    | "sourceThreadId"
    | "sourceResourceId"
  >,
) {
  const lengthIssue = tiebaResourcePostLengthIssue(
    draft.title,
    draft.body,
    !!(draft.sourceThreadId || draft.sourceResourceId),
  );
  if (lengthIssue) throw new AppError("TIEBA_PUBLISHING_LENGTH", lengthIssue);
  if (!draft.resources.length || draft.resources.length > 10)
    throw new AppError(
      "TIEBA_PUBLISHING_RESOURCES",
      "请选择1至10份已核验的本人网盘资源。",
    );
  if (urls(draft.title).length)
    throw new AppError(
      "TIEBA_PUBLISHING_TITLE_LINK",
      "标题不能包含链接，请将链接放到所选的挂载位置。",
    );
  const comment = draft.linkPlacement === "comment";
  const placement = comment ? "评论" : "正文";
  const content = comment ? (draft.commentBody ?? "") : draft.body;
  if (comment && urls(draft.body).length)
    throw new AppError(
      "TIEBA_REPOST_BODY_LINK",
      "当前链接挂载在评论，请先移除正文中的链接。",
    );
  if (comment && content.length > tiebaRepostCommentLimit)
    throw new AppError(
      "TIEBA_REPOST_COMMENT_LENGTH",
      `链接评论超过 ${tiebaRepostCommentLimit} 字，请减少所选资源。`,
    );
  const found = new Set<string>();
  const links = [...content.matchAll(/https?:\/\/[^\s<>"'，。；）)]+/giu)];
  for (const [index, match] of links.entries()) {
    const text = match[0];
    const url = new URL(text);
    if (
      url.protocol !== "https:" ||
      [...url.searchParams.keys()].some(
        (key) => !["pwd", "code", "surl"].includes(key),
      )
    )
      throw new AppError(
        "TIEBA_PUBLISHING_LINK",
        `${placement}仅允许所选资源的HTTPS网盘分享链接。`,
      );
    const parsed = parseShare(text),
      resource = draft.resources.find((item) => item.url === parsed.url);
    if (!resource || (parsed.code && parsed.code !== resource.code))
      throw new AppError(
        "TIEBA_PUBLISHING_LINK",
        `${placement}链接或提取码与所选本人分享不一致，请核对资源链接。`,
      );
    const suffix = content.slice(
      match.index! + text.length,
      links[index + 1]?.index ?? content.length,
    );
    const codes = [
      ...suffix.matchAll(
        /(?:提取码|访问码|密码)\s*[:：]?\s*([a-z0-9]{4,8})(?![a-z0-9])/giu,
      ),
    ].map((code) => code[1]);
    if (
      codes.some((code) => code !== resource.code) ||
      (resource.code &&
        parsed.code !== resource.code &&
        !codes.includes(resource.code))
    )
      throw new AppError(
        "TIEBA_PUBLISHING_CODE",
        `所选分享需要提取码，请将已保存的提取码一并放入${placement}。`,
      );
    found.add(resource.copyId);
  }
  if (draft.resources.some((resource) => !found.has(resource.copyId)))
    throw new AppError(
      "TIEBA_PUBLISHING_MISSING_LINK",
      `${placement}尚未包含全部所选资源的网盘链接，请核对后再保存检查。`,
    );
  if (/互关|互赞|关注必回|加群|私信领取|扫码领取/u.test(draft.body))
    throw new AppError(
      "TIEBA_PUBLISHING_EXCHANGE",
      "正文含交换互动或群聊导流内容，请修改后再发布。",
    );
  return [
    "所选资源均为已核验的本人分享",
    `${placement}网盘链接与提取码和所选资源一致`,
    "标题与正文长度通过检查",
    "未触发转存、建链或付费生成",
  ];
}
