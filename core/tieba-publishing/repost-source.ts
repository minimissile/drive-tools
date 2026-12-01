import {
  tiebaPublishingResourceLimit,
  tiebaRepostImageUrl,
  type TiebaRepostSource,
} from "../../shared/tieba-publishing";
import { AppError } from "../errors";
import { parseShare } from "../links";
import { readTiebaRepostMaterials } from "../tieba/analysis";
import {
  tiebaOutboundLinkPattern,
  tiebaOutboundUrl,
} from "../tieba/outbound-link";

type Materials = Awaited<ReturnType<typeof readTiebaRepostMaterials>>;
const codeLabel =
  /(?:提取码|访问码|密码)\s*[:：]?\s*[a-z0-9]{4,8}(?![a-z0-9])/giu;

export async function readTiebaRepostSource(
  threadId: string,
  read = readTiebaRepostMaterials,
): Promise<TiebaRepostSource> {
  const source: Materials = await read(threadId);
  const floor = source.firstFloor;
  if (!floor)
    throw new AppError(
      "TIEBA_REPOST_SOURCE",
      "未读到楼主首楼，请打开原帖核对后重试。",
    );
  const links = new Map<string, TiebaRepostSource["links"][number]>();

  function collect(
    post: NonNullable<Materials["firstFloor"]>,
    location: "正文" | "评论",
  ) {
    // An inline link and its following extraction code can be separate protobuf fragments.
    const text =
      post.parts
        ?.map((part) =>
          part.kind === "text"
            ? part.href
              ? ` ${part.href} `
              : part.text
            : "\n",
        )
        .join("")
        .slice(0, 50_000) ?? post.text;
    const matches = [...text.matchAll(tiebaOutboundLinkPattern)];
    for (const [index, match] of matches.entries()) {
      const target = tiebaOutboundUrl(match[0]);
      if (!target) continue;
      try {
        const suffix = text.slice(
          match.index + match[0].length,
          matches[index + 1]?.index,
        );
        const explicit = parseShare(target);
        const code =
          explicit.code || parseShare(`${target} ${suffix.slice(0, 120)}`).code;
        const previous = links.get(explicit.url);
        if (!previous || (!previous.code && code))
          links.set(explicit.url, {
            ...explicit,
            code,
            location: previous?.location ?? location,
          });
      } catch {
        // Only parsed drive shares become transfer candidates.
      }
    }
  }

  collect(floor, "正文");
  for (const reply of source.replies) collect(reply, "评论");
  return {
    title: source.title,
    forum: source.forum,
    author: source.author,
    body: floor.text
      .replace(tiebaOutboundLinkPattern, "")
      .replace(codeLabel, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    images: [
      ...new Set(
        floor.images.flatMap((image) => {
          const url = tiebaRepostImageUrl(image);
          return url ? [url] : [];
        }),
      ),
    ].slice(0, 12),
    links: [...links.values()].slice(0, tiebaPublishingResourceLimit),
    omittedLinks: Math.max(0, links.size - tiebaPublishingResourceLimit),
    truncated: floor.truncated,
    repliesRead: source.repliesRead,
    repliesCount: source.replies.length,
  };
}
