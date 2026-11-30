import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import packageInfo from "../../package.json" with { type: "json" };
import { providerSchema } from "../../shared/schemas";
import type { Resource } from "../../shared/types";
import { AppError } from "../errors";
import type { Repository } from "../repository";
import { readSavedCopyShare } from "../saved-copy-share";
import type { SecretStore } from "../secrets";

const annotations = { readOnlyHint: true, openWorldHint: false };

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
    const missing = error instanceof AppError && error.code === "NOT_FOUND";
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: missing
            ? "资源不存在或已移出资源库。"
            : "读取资源库失败，请稍后重试。",
        },
      ],
    };
  }
}

export function createResourceMcpTools(
  repo: Repository,
  secrets: SecretStore,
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
        "按资源 ID 读取详情和说明。只有桌面端授权后，才返回本机已保存的本人分享及提取码。",
      inputSchema: z.strictObject({
        id: z.string().trim().min(1).max(100).describe("资源 ID"),
      }),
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
