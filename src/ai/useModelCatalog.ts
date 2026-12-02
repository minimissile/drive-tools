import { useEffect, useRef, useState } from "react";
import { ipc } from "../api/client";
import { useIpcQuery } from "../api/useIpcQuery";
import { useAppData } from "../state";
import type { AiCatalog } from "../../shared/ai-models";
import {
  aiProviderDetails,
  aiProviderForModel,
  type AiProvider,
} from "../../shared/ai-providers";

const empty: AiCatalog = { text: [], media: [] };
export function useModelCatalog() {
  const { data } = useAppData();
  const query = useIpcQuery("ai.modelCatalog", undefined, {
    keepPrevious: true,
  });
  const [refreshed, setRefreshed] = useState<AiCatalog | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const active = useRef(true);
  const inFlight = useRef(false);
  const lastProvider = useRef<AiProvider | undefined>(undefined);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const catalog = refreshed ?? query.data ?? empty;
  const refresh = async (provider?: AiProvider) => {
    if (inFlight.current) return false;
    lastProvider.current = provider;
    const configured: AiProvider[] = [
      ...(data?.settings.openrouterConfigured ? ["openrouter" as const] : []),
      ...(data?.settings.siliconflowConfigured ? ["siliconflow" as const] : []),
    ];
    const providers: AiProvider[] = provider
      ? [provider]
      : configured.length
        ? configured
        : ["openrouter"];
    inFlight.current = true;
    setRefreshing(true);
    const reads = providers.flatMap((service) => [
      {
        service,
        kind: "text" as const,
        read: ipc("ai.models", { provider: service }),
      },
      {
        service,
        kind: "media" as const,
        read: ipc("studio.models", { provider: service }),
      },
    ]);
    const results = await Promise.allSettled(reads.map((read) => read.read));
    inFlight.current = false;
    if (!active.current) return false;
    const next: AiCatalog = { ...catalog };
    const failures: string[] = [];
    results.forEach((result, index) => {
      const { service, kind } = reads[index];
      if (result.status === "rejected") {
        failures.push(
          `${aiProviderDetails[service].label}${kind === "text" ? "文字模型" : "图片与视频模型"}`,
        );
        return;
      }
      const entries = result.value.filter(
        (model) => aiProviderForModel(model.id) === service,
      );
      if (kind === "text") {
        next.text = [
          ...next.text.filter(
            (model) => aiProviderForModel(model.id) !== service,
          ),
          ...(entries as AiCatalog["text"]),
        ];
      } else {
        next.media = [
          ...next.media.filter(
            (model) => aiProviderForModel(model.id) !== service,
          ),
          ...(entries as AiCatalog["media"]),
        ];
      }
    });
    setRefreshed(next);
    setRefreshError(
      failures.length
        ? `${failures.join("、")}刷新失败，已保留旧目录及当前选择。请检查连接后重试。`
        : "",
    );
    setRefreshing(false);
    return failures.length === 0
      ? {
          catalog: next,
          priceFailures: next.media.filter(
            (model) =>
              aiProviderForModel(model.id) === "openrouter" &&
              model.pricingError,
          ).length,
        }
      : false;
  };
  return {
    catalog,
    refresh,
    refreshing,
    loading: query.loading && !refreshed,
    error: refreshError || (!refreshed ? query.error : ""),
    retry: refreshError ? () => refresh(lastProvider.current) : query.reload,
  };
}
