import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import packageInfo from "../../package.json" with { type: "json" };
import { resourceImageLimit } from "../../shared/resource-images";
import { providerSchema } from "../../shared/schemas";
import type { Resource } from "../../shared/types";
import { readResourceCover } from "../cover-assets";
import { AppError } from "../errors";
import type { Repository } from "../repository";
import { readSavedCopyShare } from "../saved-copy-share";
import type { SecretStore } from "../secrets";

const annotations = { readOnlyHint: true, openWorldHint: false };
const resourceId = z.string().trim().min(1).max(100).describe("资源 ID");
const readErrors = new Map([
  ["NOT_FOUND", "资源不存在或已移出资源库。"],
  ["RESOURCE_IMAGE_NOT_FOUND", "资源没有指定序号的图片。"],
  ["COVER_MISSING", "本机图片文件已丢失，请重新上传或恢复备份。"],
  ["INVALID_COVER", "本机图片文件与记录不符，请重新上传或恢复备份。"],
]);

function resourceSummary(resource: Resource) {
  return {
    id: resource.id,
    title: resource.title,
    category: resource.category,
    tags: resource.tags,
    provider: resource.provider,
    providers: [
      ...new Set([resource.provider, ...(resource.driveLinkProviders ?? [])]),
    ],
    updatedAt: resource.updatedAt,
  };
}

async function toolResult(
  read: () => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<CallToolResult> {
  try {
    const data = await read();
    return {
      structuredContent: data,
      content: [{ type: "text", text: JSON.stringify(data) }],
    };
  } catch (error) {
    return toolReadError(error);
  }
}

function toolReadError(error: unknown): CallToolResult {
  const message =
    error instanceof AppError ? readErrors.get(error.code) : undefined;
  return {
    isError: true,
    content: [
      { type: "text", text: message ?? "读取资源库失败，请稍后重试。" },
    ],
  };
}

export function createResourceMcpTools(
  repo: Repository,
  secrets: SecretStore,
  dataPath: string,
  includeShareLinks: () => boolean,
) {
  const mcp = new McpServer({
    name: "panxu-resources",
    version: packageInfo.version,
  });
  mcp.registerTool(
    "search_resources",
    {
      title: "搜索盘序资源库",
      description:
        "按标题、标签或说明搜索本地资源。默认支持连续片段、空格分隔的多个关键词及相近标题。可按分类、网盘和页码筛选。留空关键词可浏览资源库。返回资源 ID 供 get_resource 查询。",
      inputSchema: z.strictObject({
        query: z
          .string()
          .trim()
          .max(200)
          .default("")
          .describe("搜索关键词，多个词用空格分隔"),
        match: z
          .enum(["fuzzy", "literal"])
          .default("fuzzy")
          .describe("fuzzy 为默认模糊匹配，literal 仅匹配连续片段"),
        category: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .default("all")
          .describe("分类名称，all 表示全部"),
        provider: providerSchema
          .or(z.literal("all"))
          .default("all")
          .describe("网盘类型，包含补充网盘"),
        page: z
          .number()
          .int()
          .min(1)
          .max(100_000)
          .default(1)
          .describe("从 1 开始的页码"),
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("每页资源数，最多 50 条"),
      }),
      annotations,
    },
    (input) =>
      toolResult(() => {
        const { items, total, page, pageSize } = repo.resourcePage({
          ...input,
          accountId: "all",
        });
        return {
          items: items.map(resourceSummary),
          total,
          page,
          pageSize,
          nextPage: page * pageSize < total ? page + 1 : null,
        };
      }),
  );
  mcp.registerTool(
    "get_resource",
    {
      title: "读取盘序资源详情",
      description:
        "按资源 ID 读取详情、说明和图片数量。可用 get_resource_image 读取图片。只有桌面端授权后，才返回本机已保存的本人分享及提取码。",
      inputSchema: z.strictObject({ id: resourceId }),
      annotations,
    },
    ({ id }) =>
      toolResult(async () => {
        const resource = repo.getResource(id, { libraryOnly: true });
        const details = {
          ...resourceSummary(resource),
          summary: resource.summary,
          searchKeywords: resource.searchKeywords ?? [],
          createdAt: resource.createdAt,
          imageCount: resource.imageIds?.length ?? 0,
        };
        if (!includeShareLinks()) return details;

        const shareLinks: { provider: string; url: string; code: string }[] =
          [];
        for (const copy of resource.copies) {
          if (!copy.shareUrl) continue;
          try {
            const { provider, url, code } = await readSavedCopyShare(
              repo,
              secrets,
              resource,
              copy,
            );
            shareLinks.push({ provider, url, code });
          } catch (error) {
            if (
              !(error instanceof AppError) ||
              ![
                "SHARE_NOT_READY",
                "INVALID_LINK",
                "FOREIGN_SHARE_BLOCKED",
              ].includes(error.code)
            )
              throw error;
          }
        }
        return includeShareLinks() ? { ...details, shareLinks } : details;
      }),
  );
  mcp.registerTool(
    "get_resource_image",
    {
      title: "读取盘序资源图片",
      description:
        "按资源 ID 和图片序号读取本机保存的封面或附图。序号从 0 开始，0 为封面。返回 MCP 图片内容，保留已保存的格式。",
      inputSchema: z.strictObject({
        id: resourceId,
        index: z
          .number()
          .int()
          .min(0)
          .max(resourceImageLimit - 1)
          .default(0)
          .describe("图片序号，0 为封面"),
      }),
      annotations,
    },
    async ({ id, index }) => {
      try {
        const resource = repo.getResource(id, { libraryOnly: true });
        const imageId = resource.imageIds?.[index];
        if (!imageId)
          throw new AppError(
            "RESOURCE_IMAGE_NOT_FOUND",
            "资源没有指定序号的图片。",
          );
        const { bytes, mime } = await readResourceCover(dataPath, imageId);
        if (createHash("sha256").update(bytes).digest("hex") !== imageId)
          throw new AppError("INVALID_COVER", "本机图片文件与记录不符。");
        return {
          structuredContent: {
            id,
            index,
            mimeType: mime,
            byteLength: bytes.length,
          },
          content: [
            { type: "image", mimeType: mime, data: bytes.toString("base64") },
          ],
        };
      } catch (error) {
        return toolReadError(error);
      }
    },
  );
  mcp.registerTool(
    "list_resource_categories",
    {
      title: "列出盘序资源分类",
      description: "列出资源库可用于搜索筛选的分类，包括本机自定义分类。",
      inputSchema: z.strictObject({}),
      annotations,
    },
    () => toolResult(() => ({ categories: repo.resourceCategories() })),
  );
  return mcp;
}
