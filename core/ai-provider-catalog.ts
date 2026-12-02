import type { AiModel } from "../shared/ai-models";
import { aiModelId, qualifyAiModel } from "../shared/ai-providers";
import { AppError } from "./errors";
import type { fetchJson } from "./http";
import { nonnegativePrice } from "./model-pricing";

export const siliconflowApiBase = "https://api.siliconflow.cn/v1";
const deepSeekV41Flash = "deepseek-ai/DeepSeek-V4.1-Flash";

// https://www.siliconflow.cn/models/deepseek-ai%2FDeepSeek-V4.1-Flash
// Public peak rates (CNY per million tokens). This also covers off-peak usage.
const deepSeekV41FlashQuote = { input: 2, output: 8 };

/** Only documented hybrid-thinking variants receive this provider-specific switch. */
export function siliconflowCanDisableThinking(model: string) {
  const id = aiModelId(model);
  return (
    id === deepSeekV41Flash ||
    /(?:^|\/)Qwen3-(?:0\.6B|1\.7B|4B|8B|14B|32B|30B-A3B|235B-A22B)$/i.test(
      id,
    ) || /(?:^|\/)DeepSeek-V3\.2$/i.test(id)
  );
}

/** max_tokens excludes reasoning; these families have no verified bound in this adapter. */
export function siliconflowHasUnboundedThinking(
  model: string,
  selected?: AiModel,
) {
  if (siliconflowCanDisableThinking(model)) return false;
  const id = aiModelId(model);
  return (
    (selected?.reasoningEfforts?.length ?? 0) > 0 ||
    /-Thinking(?:-|$)/i.test(id) ||
    /(?:^|\/)(?:DeepSeek-R1|DeepSeek-V3\.[12]|DeepSeek-V4|QwQ|GLM-(?:4\.[5-9]|[5-9])|Kimi-K2\.|Qwen3(?![^/]*(?:Instruct|Coder)))/i.test(
      id,
    )
  );
}

export interface SiliconflowTokenPrice {
  /** CNY per million tokens, supplied explicitly; the model list has no prices. */
  input: number | null;
  output: number | null;
}

export function applySiliconflowChatProfile(
  model: Omit<AiModel, "promptPrice" | "completionPrice">,
  quote?: SiliconflowTokenPrice,
): AiModel {
  const isDeepSeekV41Flash = aiModelId(model.id) === deepSeekV41Flash;
  const reference = isDeepSeekV41Flash ? deepSeekV41FlashQuote : undefined;
  const configuredInput = nonnegativePrice(quote?.input);
  const configuredOutput = nonnegativePrice(quote?.output);
  const input = configuredInput ?? reference?.input;
  const output = configuredOutput ?? reference?.output;
  return {
    ...model,
    promptPrice: input == null ? null : input / 1_000_000,
    completionPrice: output == null ? null : output / 1_000_000,
    // The public model card documents JSON mode for this exact model.
    responseFormat: isDeepSeekV41Flash ? "json_object" : model.responseFormat,
    pricingNote:
      reference && (configuredInput == null || configuredOutput == null)
        ? "未填写的单价按硅基流动公开峰时报价估算，实扣以服务商账单为准。"
        : "按本机配置的人民币单价估算，实扣以服务商账单为准。",
  };
}

/** Token arithmetic is an estimate, never a confirmed provider debit. */
export function siliconflowUsageEstimate(
  usage: unknown,
  prices: { promptPrice: number | null; completionPrice: number | null },
) {
  const value = usage as {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
  } | null;
  if (
    !value ||
    typeof value.prompt_tokens !== "number" ||
    !Number.isSafeInteger(value.prompt_tokens) ||
    value.prompt_tokens < 0 ||
    typeof value.completion_tokens !== "number" ||
    !Number.isSafeInteger(value.completion_tokens) ||
    value.completion_tokens < 0 ||
    prices.promptPrice == null ||
    prices.completionPrice == null
  )
    return null;
  const estimate = Math.ceil(
    (value.prompt_tokens * prices.promptPrice +
      value.completion_tokens * prices.completionPrice) *
      1_000_000,
  );
  return Number.isSafeInteger(estimate) ? estimate : null;
}

/** The official models API has a chat subtype, but no vision subtype. */
function hasVisionInput(model: Record<string, any>, id: string) {
  const modalities =
    model.architecture?.input_modalities ?? model.input_modalities;
  if (Array.isArray(modalities)) return modalities.includes("image");
  // Recognized vision families only; an arbitrary chat model is never assumed to see images.
  return /(?:^|\/)(?:Qwen[^/]*-VL(?:-|$)|InternVL[^/]*|GLM-[^/]*V(?:-|$)|Kimi-K2\.(?:6|7-Code)(?:-|$))/i.test(
    id,
  );
}

/** Refreshing the authenticated catalog does not perform inference or return account billing. */
export async function loadSiliconflowChatCatalog(
  request: typeof fetchJson,
  key: string,
  prices: Record<string, SiliconflowTokenPrice>,
  issues: Record<string, string>,
): Promise<AiModel[]> {
  const response = await request(`${siliconflowApiBase}/models?sub_type=chat`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!Array.isArray(response.data))
    throw new AppError("INVALID_RESPONSE", "SiliconFlow模型列表格式无法识别。");
  const result = new Map<string, AiModel>();
  for (const model of response.data) {
    if (
      !model ||
      typeof model !== "object" ||
      Array.isArray(model) ||
      typeof model.id !== "string" ||
      !model.id.trim() ||
      model.id.length > 180
    )
      throw new AppError(
        "INVALID_RESPONSE",
        "SiliconFlow模型列表包含无效模型标识。",
      );
    // Some compatible mocks/upstream versions include metadata; do not admit non-chat entries.
    if (model.sub_type != null && model.sub_type !== "chat") continue;
    if (model.type != null && model.type !== "text") continue;
    const id = qualifyAiModel("siliconflow", model.id),
      quote = prices[id],
      imageInput = hasVisionInput(model, model.id);
    result.set(
      id,
      applySiliconflowChatProfile(
        {
          id,
          name: typeof model.name === "string" ? model.name : model.id,
          serviceProvider: "siliconflow",
          currency: "CNY",
          structured: true,
          responseFormat:
            imageInput ||
            siliconflowHasUnboundedThinking(model.id) ||
            /(?:^|\/)(?:DeepSeek-(?:R1|V3)|QwQ)|-Thinking(?:-|$)/i.test(model.id)
              ? "prompt_json"
              : "json_object",
          tools: false,
          imageInput,
          textOutput: true,
          description:
            typeof model.description === "string" ? model.description : "",
          contextLength:
            typeof model.context_length === "number"
              ? model.context_length
              : undefined,
          lastError: issues[id],
        },
        quote,
      ),
    );
  }
  return [...result.values()];
}
