import { createHash } from "node:crypto";
import {
  resourceImageLimit,
  resourceImageMaxBytes,
} from "../../shared/resource-images";
import {
  tiebaRepostImageUrl,
  type TiebaRepostImageResult,
} from "../../shared/tieba-publishing";
import { saveResourceCover } from "../cover-assets";
import { now, type Database } from "../database";
import { AppError, safeMessage } from "../errors";
import type { Repository } from "../repository";
import type { AppPorts } from "../ports";
import type { TiebaTopicPayload } from "../tieba/topic-types";

export function normalizeTiebaRepostImageUrls(urls: string[]) {
  return [
    ...new Set(
      urls.map((url) => {
        const source = tiebaRepostImageUrl(url);
        if (!source)
          throw new AppError(
            "TIEBA_REPOST_IMAGE_URL",
            "请使用原帖里的贴吧图片。",
          );
        return source;
      }),
    ),
  ];
}

export async function loadTiebaRepostImages(
  sources: string[],
  reader: AppPorts["readWechatRemoteImage"],
): Promise<TiebaTopicPayload["images"]> {
  if (!sources.length) return [];
  if (!reader)
    throw new AppError("TIEBA_REPOST_IMAGES", "当前环境暂不支持读取原帖图片。");
  const images: TiebaTopicPayload["images"] = [];
  for (const [index, source] of sources.entries()) {
    try {
      const { bytes } = await reader(source);
      if (
        bytes.length < 8 ||
        bytes.length >= 10 * 1024 * 1024 ||
        bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
      )
        throw new AppError(
          "TIEBA_REPOST_IMAGE_FORMAT",
          "无法取得符合官网要求的 PNG 图片（小于 10MB）。",
        );
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      images.push({
        name: `tieba-${index + 1}.png`,
        mime: "image/png",
        sha256,
        bytes,
      });
    } catch (error) {
      throw new AppError(
        "TIEBA_REPOST_IMAGE_READ",
        `第 ${index + 1} 张原图读取失败。${safeMessage(error)}`,
      );
    }
  }
  return images;
}

export async function saveTiebaRepostImages(
  resourceId: string,
  urls: string[],
  d: {
    db: Database;
    repo: Repository;
    dataPath: string;
    ports: Pick<AppPorts, "normalizeCover" | "readWechatRemoteImage">;
    assertMutable(id: string): void;
  },
): Promise<TiebaRepostImageResult> {
  const reader = d.ports.readWechatRemoteImage;
  if (!reader)
    throw new AppError("TIEBA_REPOST_IMAGES", "当前环境暂不支持读取原帖图片。");
  const sources = normalizeTiebaRepostImageUrls(urls);
  d.assertMutable(resourceId);
  const { imageIds = [] } = d.repo.getResource(resourceId);
  if (imageIds.length >= resourceImageLimit)
    return {
      added: 0,
      total: imageIds.length,
      skippedForLimit: sources.length,
      failures: [],
    };

  const savedIds = new Set<string>();
  const failures: string[] = [];
  for (const [index, source] of sources.entries()) {
    try {
      const { bytes } = await reader(source);
      if (bytes.length > resourceImageMaxBytes)
        throw new AppError(
          "TIEBA_REPOST_IMAGE_SIZE",
          "图片超过资源库的 8MB 上限。",
        );
      const id = await saveResourceCover(
        d.dataPath,
        await d.ports.normalizeCover(bytes, "webp"),
      );
      savedIds.add(id);
    } catch (error) {
      failures.push(`第 ${index + 1} 张图：${safeMessage(error)}`);
    }
  }
  return d.db.transaction(() => {
    d.assertMutable(resourceId);
    const { imageIds: current = [] } = d.repo.getResource(resourceId);
    const additions = [...savedIds].filter((id) => !current.includes(id));
    const available = Math.max(0, resourceImageLimit - current.length);
    const accepted = additions.slice(0, available);
    const combined = [...current, ...accepted];
    if (accepted.length) {
      d.db.run(
        "UPDATE resources SET cover_id=?,additional_image_ids=?,revision=revision+1,updated_at=? WHERE id=?",
        combined[0],
        JSON.stringify(combined.slice(1)),
        now(),
        resourceId,
      );
    }
    return {
      added: accepted.length,
      total: combined.length,
      skippedForLimit: additions.length - accepted.length,
      failures,
    };
  });
}
