import { z } from "zod";
import {
  aiModelSelection,
  aiPurposes,
  type AiModelSelection,
  type AiPurpose,
} from "./ai-models";

export const aiProviders = ["openrouter", "siliconflow"] as const;
export const aiProviderSchema = z.enum(aiProviders);
export type AiProvider = (typeof aiProviders)[number];
export type AiCurrency = "USD" | "CNY";
export const aiProviderDetails = {
  openrouter: { label: "OpenRouter", currency: "USD" },
  siliconflow: { label: "硅基流动", currency: "CNY" },
} as const satisfies Record<
  AiProvider,
  { label: string; currency: AiCurrency }
>;

/** Unqualified IDs and persisted legacy jobs always belong to OpenRouter. */
export function aiProviderForModel(model: string): AiProvider {
  return model.startsWith("siliconflow:") ? "siliconflow" : "openrouter";
}
export function aiModelId(model: string): string {
  return aiProviderForModel(model) === "siliconflow"
    ? model.slice("siliconflow:".length)
    : model;
}
export function qualifyAiModel(provider: AiProvider, model: string): string {
  return provider === "siliconflow" ? `siliconflow:${model}` : model;
}

export const aiProviderModelsSchema = z
  .object({
    openrouter: aiModelSelection.optional(),
    siliconflow: aiModelSelection.optional(),
  })
  .strict();
export type AiProviderModels = z.infer<typeof aiProviderModelsSchema>;

type AiConfigurationSettings = {
  aiProvider?: AiProvider;
  aiProviderModels?: AiProviderModels;
  aiModels?: Partial<AiModelSelection>;
  model?: string;
};

/** The first configured purpose selects the active provider for legacy mixed settings. */
export function aiConfiguredProvider(
  settings: AiConfigurationSettings,
): AiProvider {
  if (
    settings.aiProvider === "openrouter" ||
    settings.aiProvider === "siliconflow"
  )
    return settings.aiProvider;
  for (const purpose of aiPurposes) {
    const model = settings.aiModels?.[purpose];
    if (typeof model === "string" && model.trim())
      return aiProviderForModel(model);
  }
  return settings.model?.trim()
    ? aiProviderForModel(settings.model)
    : "openrouter";
}

/** Preserve both providers' remembered choices, including pre-channel mixed settings. */
export function aiModelsByProvider(
  settings: AiConfigurationSettings,
): Record<AiProvider, AiModelSelection> {
  const result: Record<AiProvider, AiModelSelection> = {
    openrouter: aiModelSelection.parse({}),
    siliconflow: aiModelSelection.parse({}),
  };
  for (const provider of aiProviders) {
    const profile = aiModelSelection.safeParse(
      settings.aiProviderModels?.[provider],
    );
    if (!profile.success) continue;
    for (const purpose of aiPurposes) {
      const model = profile.data[purpose];
      if (!model || aiProviderForModel(model) === provider)
        result[provider][purpose] = model;
    }
  }
  const active = aiConfiguredProvider(settings);
  const current =
    settings.aiModels ??
    (settings.model
      ? {
          copy: settings.model,
          analysis: settings.model,
          vision: settings.model,
        }
      : {});
  for (const purpose of aiPurposes) {
    if (!Object.hasOwn(current, purpose)) continue;
    const model = current[purpose];
    if (typeof model !== "string") continue;
    result[model ? aiProviderForModel(model) : active][purpose] = model;
  }
  return result;
}

export const siliconflowModelPricesSchema = z
  .record(
    z.string().startsWith("siliconflow:").max(200),
    z.object({
      input: z.number().finite().nonnegative().max(1_000_000_000).nullable(),
      output: z.number().finite().nonnegative().max(1_000_000_000).nullable(),
    }),
  )
  .refine(
    (prices) => Object.keys(prices).length <= 1000,
    "最多配置1000个模型报价。",
  );
/** User-supplied CNY per million tokens. These are estimates, never provider bills. */
export type SiliconflowModelPrices = z.infer<
  typeof siliconflowModelPricesSchema
>;

type AiReadinessSettings = AiConfigurationSettings & {
  openrouterConfigured: boolean;
  siliconflowConfigured?: boolean;
};
export function aiPurposeConfigured(
  settings: AiReadinessSettings,
  purpose: AiPurpose,
): boolean {
  const provider = aiConfiguredProvider(settings);
  if (!aiModelsByProvider(settings)[provider][purpose]) return false;
  return provider === "siliconflow"
    ? settings.siliconflowConfigured === true
    : settings.openrouterConfigured;
}
