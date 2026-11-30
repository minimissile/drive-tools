import { z } from "zod";
import type { HandlerMap, HandlerServices } from "./types";

const settingsPatch = z
  .strictObject({
    enabled: z.boolean().optional(),
    includeShareLinks: z.boolean().optional(),
  })
  .refine(
    (patch) => Object.keys(patch).length > 0,
    "请至少修改一项 MCP 设置。",
  );

export function createResourceMcpHandlers({
  resourceMcp,
  ports,
}: Pick<HandlerServices, "resourceMcp" | "ports">) {
  return {
    "resourceMcp.status": () => resourceMcp.status(),
    "resourceMcp.configure": (input) =>
      resourceMcp.configure(settingsPatch.parse(input)),
    "resourceMcp.copyToken": () =>
      resourceMcp.copyToken((token) => ports.copyText(token)),
    "resourceMcp.rotateToken": () => resourceMcp.rotateToken(),
  } satisfies HandlerMap;
}
