import type { TiebaPublishingResource } from "../../shared/tieba-publishing";
import { normalizeResourceKeywords } from "../../shared/resource-keywords";
import { formatShareAccessUrl, shareLinkHosts } from "../../shared/share-link-text";
import { generationResource } from "../../shared/zhidao-generation";
import {
  publishingResourceLimit,
  publishingResourceSchema,
} from "../../shared/zhidao-workflow";
import { ipc } from "../api/client";
import { readDraft, writeDraft } from "../storage/local-draft";
import { windowStorage } from "../storage/window-storage";
import {
  emptyPublishingDraft,
  newPublishingResource,
  publishingDraftKey,
  publishingDraftSchema,
  publishingSharePath,
  type PublishingDraftRow,
} from "./publishing-draft";
import { publishingViewKey } from "./usePublishingView";

const summaryLink = new RegExp(
  `(?:https?://|www\\.|\\b(?:${Object.keys(shareLinkHosts).map((host) => host.replaceAll(".", "\\.")).join("|")})/)[^\\s<>"'，。；！？、）)]+`,
  "giu",
);

export async function repostPublishingRows(
  shares: TiebaPublishingResource[],
  intake: {
    title: string;
    category: string;
    summary: string;
    keywords: string[];
  },
  image: string | undefined,
) {
  const byResource = new Map<string, TiebaPublishingResource[]>();
  for (const share of shares) {
    const existing = byResource.get(share.resourceId) ?? [];
    if (!existing.some(({ copyId }) => copyId === share.copyId))
      existing.push(share);
    byResource.set(share.resourceId, existing);
  }
  const candidates = [...byResource].filter(([, copies]) =>
    copies.some(({ provider }) => provider === "baidu"),
  );
  const reads = await Promise.allSettled(
    candidates.map(async ([id, shares]) => {
      const resource = await ipc("resource.get", { id });
      if (resource.provider !== "baidu") return null;
      const share = shares.find(
        (share) =>
          share.provider === "baidu" &&
          resource.copies.some(
            (copy) =>
              copy.id === share.copyId &&
              !!copy.shareUrl &&
              !!copy.shareVerifiedAt &&
              copy.shareVersion === share.shareVersion,
          ),
      );
      if (!share) return null;

      const singleResource = byResource.size === 1;
      const title = (singleResource && intake.title.trim()) || resource.title;
      const summary = (
        (singleResource && intake.summary.trim()) ||
        resource.summary
      )
        .replace(summaryLink, "")
        .replace(
          /(?:提取码|访问码|密码)\s*[:：]?\s*[a-z\d]{4,8}(?![a-z\d])/giu,
          "",
        )
        .trim()
        .slice(0, 5000);
      const keywords = normalizeResourceKeywords([
        ...(singleResource ? intake.keywords : []),
        ...(resource.searchKeywords ?? []),
      ]);
      const row: PublishingDraftRow = {
        ...newPublishingResource(),
        resourceId: id,
        copyId: share.copyId,
        title,
        link: formatShareAccessUrl(share.url, share.code),
        category:
          (singleResource && intake.category.trim()) || resource.category,
        summary,
        image:
          singleResource &&
          generationResource.shape.image.safeParse(image).success
            ? (image ?? "")
            : "",
        keywords: { seeds: title.slice(0, 100), text: keywords.join("\n") },
      };
      return publishingResourceSchema.omit({ keywords: true }).safeParse(row)
        .success
        ? row
        : null;
    }),
  );
  const rows = reads.flatMap((read) =>
    read.status === "fulfilled" && read.value ? [read.value] : [],
  );
  const failure = reads.find((read) => read.status === "rejected");
  if (!rows.length && failure) throw failure.reason;
  return { rows, skipped: byResource.size - rows.length };
}

export function openPublishingResources(
  workspace: string,
  incoming: PublishingDraftRow[],
) {
  const key = publishingDraftKey(workspace);
  const current =
    readDraft(windowStorage, key, publishingDraftSchema.parse) ??
    emptyPublishingDraft;
  const rows = [...current.rows];
  let activeKey = "";
  let full = 0;
  for (const row of incoming) {
    const existing = rows.find(
      (item) =>
        item.resourceId === row.resourceId ||
        publishingSharePath(item.link) === publishingSharePath(row.link),
    );
    if (existing) {
      activeKey ||= existing.key;
    } else if (rows.length < publishingResourceLimit) {
      rows.push(row);
      activeKey ||= row.key;
    } else full++;
  }
  if (
    !writeDraft(windowStorage, publishingViewKey(workspace), {
      tab: "generate",
    }) ||
    (activeKey &&
      !writeDraft(windowStorage, key, { ...current, step: 0, rows, activeKey }))
  )
    throw new Error("未能暂存问答资源，请检查本机暂存空间后重试。");
  return {
    added: rows.length - current.rows.length,
    selected: !!activeKey,
    full,
  };
}
