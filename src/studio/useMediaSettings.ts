import { useEffect, useRef, useState } from "react";
import { useIpcQuery } from "../api/useIpcQuery";
import { ipc } from "../api/client";
import { useAppData } from "../state";
import {
  aiProviderDetails,
  aiProviderForModel,
  type AiProvider,
} from "../../shared/ai-providers";
import type { CreativePackage, MediaModel } from "../../shared/studio";
const noModels: MediaModel[] = [];
export function useMediaSettings(value: CreativePackage) {
  const { data } = useAppData();
  const initialModel =
    value.format === "video"
      ? data!.settings.aiModels.video
      : data!.settings.aiModels.image;
  const [refreshed, setModels] = useState<MediaModel[] | null>(null),
    [imageModel, setImageModel] = useState(data!.settings.aiModels.image),
    [videoModel, setVideoModel] = useState(data!.settings.aiModels.video),
    [reserve, setReserve] = useState(
      aiProviderForModel(initialModel) === "siliconflow"
        ? ""
        : value.format === "video"
          ? "1"
          : "0.10",
    ),
    [duration, setDuration] = useState(8),
    [resolution, setResolution] = useState("1080p"),
    [audio, setAudio] = useState(false),
    [reference, setReference] = useState(false),
    [refreshing, setRefreshing] = useState(false),
    [refreshError, setRefreshError] = useState("");
  const query = useIpcQuery("studio.modelCatalog", undefined, {
    keepPrevious: true,
  });
  const active = useRef(true),
    inFlight = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const models = refreshed ?? query.data ?? noModels;
  const refresh = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    const configured: AiProvider[] = [
      ...(data!.settings.openrouterConfigured ? ["openrouter" as const] : []),
      ...(data!.settings.siliconflowConfigured ? ["siliconflow" as const] : []),
    ];
    const providers: AiProvider[] = configured.length
      ? configured
      : ["openrouter"];
    const results = await Promise.allSettled(
      providers.map((provider) => ipc("studio.models", { provider })),
    );
    inFlight.current = false;
    if (!active.current) return;
    let next = models;
    const failures: string[] = [];
    results.forEach((result, index) => {
      const provider = providers[index];
      if (result.status === "rejected")
        failures.push(aiProviderDetails[provider].label);
      else
        next = [
          ...next.filter((model) => aiProviderForModel(model.id) !== provider),
          ...result.value.filter(
            (model) => aiProviderForModel(model.id) === provider,
          ),
        ];
    });
    setModels(next);
    setRefreshError(
      failures.length
        ? `${failures.join("、")}素材目录刷新失败，当前选择与已读取目录已保留。`
        : "",
    );
    setRefreshing(false);
  };
  useEffect(() => {
    setImageModel(
      (current) =>
        current || models.find((model) => model.kind === "image")?.id || "",
    );
    setVideoModel(
      (current) =>
        current || models.find((model) => model.kind === "video")?.id || "",
    );
  }, [models]);
  const kind: "image" | "video" = value.format === "video" ? "video" : "image",
    selectedId = kind === "video" ? videoModel : imageModel,
    provider = aiProviderForModel(selectedId),
    model = models.find(
      (candidate) => candidate.id === selectedId && candidate.kind === kind,
    );
  const previousProvider = useRef(provider);
  useEffect(() => {
    if (provider !== previousProvider.current) {
      setReserve("");
      previousProvider.current = provider;
    }
  }, [provider]);
  useEffect(() => {
    if (!model || kind !== "video") return;
    setDuration((current) =>
      !model.durations.length || model.durations.includes(current)
        ? current
        : model.durations[0],
    );
    setResolution((current) =>
      !model.resolutions.length || model.resolutions.includes(current)
        ? current
        : model.resolutions.includes("1080p")
          ? "1080p"
          : model.resolutions[0],
    );
    if (!model.audio) setAudio(false);
    if (!model.reference) setReference(false);
  }, [model, kind]);
  return {
    models,
    setModels,
    imageModel,
    setImageModel,
    videoModel,
    setVideoModel,
    reserve,
    setReserve,
    duration,
    setDuration,
    resolution,
    setResolution,
    audio,
    setAudio,
    reference,
    setReference,
    kind,
    model,
    provider,
    currency: aiProviderDetails[provider].currency,
    refresh,
    refreshing,
    loading: query.loading,
    error: refreshError || query.error,
    retry: refreshError ? refresh : query.reload,
  };
}
export type MediaSettingsModel = ReturnType<typeof useMediaSettings>;
