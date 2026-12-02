import type { MediaModel } from "../shared/studio";
import { aiModelId, qualifyAiModel } from "../shared/ai-providers";
import { AppError } from "./errors";

export const siliconflowMediaBase = "https://api.siliconflow.cn/v1";
type MediaRequest = (
  url: string,
  init?: RequestInit,
) => Promise<Record<string, any>>;

// The public models endpoint returns IDs, not capability metadata. Only expose
// model/parameter combinations implemented from the provider's official docs.
const imageSizes: Record<string, Record<string, string>> = {
  "Kwai-Kolors/Kolors": {
    "1:1": "1024x1024",
    "3:4": "960x1280",
    "9:16": "720x1280",
  },
  "Qwen/Qwen-Image": {
    "1:1": "1328x1328",
    "16:9": "1664x928",
    "9:16": "928x1664",
    "4:3": "1472x1140",
    "3:4": "1140x1472",
    "3:2": "1584x1056",
    "2:3": "1056x1584",
  },
  "OpenMOSS-Team/MOSS-Image": {
    "1:1": "1024x1024",
    "2:3": "832x1216",
    "3:2": "1216x832",
    "3:4": "896x1152",
    "4:3": "1152x896",
    "9:16": "768x1344",
    "16:9": "1344x768",
    "21:9": "1568x672",
  },
};
const videoModel = "MiniMaxAI/MiniMax-H3";
const videoRatios = ["1:1", "3:4", "4:3", "9:16", "16:9", "21:9"];

export async function loadSiliconflowMediaModels(
  request: MediaRequest,
  key: string,
  issues: Record<string, string>,
): Promise<MediaModel[]> {
  const results = await Promise.all(
    ["text-to-image", "text-to-video"].map(async (subtype) => {
      const response = await request(
        `${siliconflowMediaBase}/models?sub_type=${subtype}`,
        { headers: { Authorization: `Bearer ${key}` } },
      );
      if (!Array.isArray(response.data))
        throw new AppError(
          "MEDIA_MODELS_INVALID",
          "硅基流动未返回有效的素材模型列表，请稍后刷新。",
        );
      return response.data.flatMap((item: unknown): MediaModel[] => {
        if (
          !item ||
          typeof item !== "object" ||
          !("id" in item) ||
          typeof item.id !== "string"
        )
          return [];
        const rawId = item.id;
        if (
          subtype === "text-to-image"
            ? !Object.hasOwn(imageSizes, rawId)
            : rawId !== videoModel
        )
          return [];
        const id = qualifyAiModel("siliconflow", rawId);
        return [
          {
            id,
            name: rawId,
            serviceProvider: "siliconflow",
            currency: "CNY",
            kind: subtype === "text-to-image" ? "image" : "video",
            ratios:
              subtype === "text-to-image"
                ? Object.keys(imageSizes[rawId])
                : videoRatios,
            durations:
              subtype === "text-to-video"
                ? Array.from({ length: 11 }, (_, i) => i + 5)
                : [],
            resolutions: subtype === "text-to-video" ? ["480p", "768p"] : [],
            audio: false,
            reference: rawId === "Kwai-Kolors/Kolors" || rawId === videoModel,
            priceLines: [],
            pricing:
              "模型列表未提供报价；请在生成前填写单次人民币预算预留，实际扣费以硅基流动账单为准。",
            lastError: issues[id],
            description:
              "按硅基流动已适配的官方参数调用；目录不会推断未提供的价格或模型能力。",
          },
        ];
      });
    }),
  );
  return [
    ...new Map(results.flat().map((model) => [model.id, model])).values(),
  ];
}

export function siliconflowMediaPayload(
  kind: "image" | "video",
  payload: Record<string, unknown>,
) {
  const rawId = aiModelId(String(payload.model)),
    ratio = String(payload.aspect_ratio);
  if (kind === "image") {
    const size = Object.hasOwn(imageSizes, rawId)
      ? imageSizes[rawId][ratio]
      : undefined;
    if (!size)
      throw new AppError(
        "MEDIA_CAPABILITY_MISMATCH",
        "硅基流动图片模型或画面比例尚未适配，请刷新列表后选择。",
      );
    const references = payload.input_references as
      { image_url?: { url?: string } }[] | undefined;
    const reference = references?.[0]?.image_url?.url;
    if (reference && rawId !== "Kwai-Kolors/Kolors")
      throw new AppError(
        "MEDIA_CAPABILITY_MISMATCH",
        "此硅基流动图片模型未适配参考封面。",
      );
    return {
      model: rawId,
      prompt: payload.prompt,
      image_size: size,
      ...(reference ? { image: reference } : {}),
    };
  }
  if (
    rawId !== videoModel ||
    !videoRatios.includes(ratio) ||
    !Number.isInteger(payload.duration) ||
    Number(payload.duration) < 5 ||
    Number(payload.duration) > 15 ||
    !["480p", "768p"].includes(String(payload.resolution)) ||
    payload.generate_audio === true
  )
    throw new AppError(
      "MEDIA_CAPABILITY_MISMATCH",
      "硅基流动视频模型不支持当前时长、比例、分辨率或音频设置。",
    );
  const references = payload.frame_images as
    { image_url?: { url?: string } }[] | undefined;
  return {
    model: rawId,
    prompt: payload.prompt,
    duration: payload.duration,
    resolution: payload.resolution,
    ratio,
    ...(references?.[0]?.image_url?.url
      ? {
          images: [{ url: references[0].image_url.url, role: "first_frame" }],
        }
      : {}),
  };
}

export function siliconflowVideoResponse(
  response: Record<string, any>,
): Record<string, any> {
  const statuses: Record<string, string> = {
    Succeed: "completed",
    InQueue: "pending",
    InProgress: "in_progress",
    Failed: "failed",
  };
  return {
    ...response,
    id: response.requestId,
    status:
      statuses[response.status] ??
      (response.requestId && !response.status ? "pending" : response.status),
    ...(response.status === "Failed"
      ? {
          error:
            response.reason || "硅基流动视频生成失败，请核对平台任务及费用。",
        }
      : {}),
  };
}

/** CDN downloads never receive the API credential or follow redirects. */
export function siliconflowAssetUrl(value: unknown) {
  let url: URL;
  try {
    url = new URL(typeof value === "string" ? value : "");
  } catch {
    throw new AppError(
      "MEDIA_OUTPUT_INVALID",
      "硅基流动未返回可下载的素材地址，已保留费用记录。",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.includes(".") ||
    /^\d+(?:\.\d+){3}$/.test(url.hostname) ||
    /(?:^|\.)(?:localhost|local|internal|test)$/.test(url.hostname) ||
    url.hostname.startsWith("[")
  )
    throw new AppError(
      "MEDIA_OUTPUT_INVALID",
      "硅基流动素材地址不符合下载要求，已保留费用记录。",
    );
  return url.href;
}
