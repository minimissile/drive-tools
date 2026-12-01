import { z } from "zod";
import type { ResourceInput } from "../shared/types";
import type { AiService } from "./ai";

export function suggestIntakeMetadata(
  ai: Pick<AiService, "resourceExport">,
  categories: string[],
  { title, summary }: Pick<ResourceInput, "title" | "summary">,
) {
  return ai.resourceExport(
    "resource_intake_metadata",
    z.object({
      category: z.enum(categories),
      tags: z.array(z.string().trim().min(1).max(60)).max(8),
    }),
    "根据资源标题和说明选择一个现有资源分类。无法判断时选待分类。能判断时生成三到六个有区分度的简短中文标签，可包含资料中已有的专业名称。依据不足时减少标签数量。每个标签只描述一个特征，避免重复、网盘品牌、链接、提取码和资料中未提供的信息。",
    { title, summary: summary.slice(0, 2400) },
    [],
    { maxTokens: 400, timeoutMs: 30_000, disableReasoning: true },
  );
}
