import { z } from "zod";
import {
  aiProviderForModel,
  aiProviderSchema,
  type SiliconflowModelPrices,
} from "../../shared/ai-providers";
import type { AiModel } from "../../shared/ai-models";
import { applySiliconflowChatProfile } from "../ai-provider-catalog";

import type { HandlerServices, HandlerMap } from "./types";

export function createAiHandlers(
  services: Pick<HandlerServices, "ai" | "db" | "ideas">,
) {
  return {
    "ai.probe": (raw) => {
      const { mode, model, provider, network } = z
        .object({
          authorized: z.literal(true),
          mode: z.enum(["json-schema", "json-object", "prompt-json"]),
          model: z.string().trim().min(1).max(200).optional(),
          provider: z.string().trim().min(1).max(100).optional(),
          network: z.enum(["default", "direct"]).optional(),
        })
        .parse(raw);
      return services.ai.probe({ mode, model, provider, network });
    },
    "ai.connection": async (raw) => {
      const input = z
        .object({ provider: aiProviderSchema.default("openrouter") })
        .parse(raw ?? {});
      return services.ai.connection(input.provider);
    },
    "ai.models": async (raw) => {
      const input = z
        .object({ provider: aiProviderSchema.default("openrouter") })
        .parse(raw ?? {});
      return services.ai.models(input.provider);
    },
    "ai.modelCatalog": async () => {
      const prices = services.db.setting<SiliconflowModelPrices>(
        "siliconflowModelPrices",
        {},
      );
      return {
        text: services.db
          .setting<AiModel[]>("modelCatalog", [])
          .map((model) =>
            aiProviderForModel(model.id) === "siliconflow"
              ? applySiliconflowChatProfile(model, prices[model.id])
              : model,
          ),
        media: services.db.setting("studio:modelCatalog", []),
      };
    },
    "ai.keywords": async (object) => {
      const { resourceId } = z.object({ resourceId: z.string() }).parse(object);
      return services.ai.extract(resourceId);
    },
    "ai.ideas.preview": async (object) => {
      return services.ideas.preview(object);
    },
    "ai.ideas.generate": async (object) => {
      return services.ideas.generate(object);
    },
    "ai.ideas.history": async () => {
      return services.ideas.history();
    },
    "ai.ideas.save": async (object) => {
      const input = z
        .object({
          runId: z.string().max(100),
          selected: z.array(z.string().max(100)).min(1).max(20),
          name: z.string().trim().min(1).max(100),
        })
        .parse(object);
      return services.ideas.save(input.runId, input.selected, input.name);
    },
  } satisfies HandlerMap;
}
