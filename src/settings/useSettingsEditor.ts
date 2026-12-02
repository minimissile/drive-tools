import { useRef, useState } from "react";
import { z } from "zod";
import { aiModelSelection } from "../../shared/ai-models";
import {
  aiConfiguredProvider,
  aiModelsByProvider,
  aiProviderSchema,
  aiProviderModelsSchema,
  type AiProvider,
} from "../../shared/ai-providers";
import { modelPricesDraft, storedModelPrices } from "../ai/model-price-draft";
import { useLocalDraft } from "../hooks/useLocalDraft";
import { useAppActions, useAppData } from "../state";

type Scope = "all" | "ai" | "notes" | "browser";
const parse = (value: unknown) =>
  z
    .object({
      aiModels: aiModelSelection,
      aiProvider: aiProviderSchema.optional(),
      aiProviderModels: aiProviderModelsSchema.optional(),
      exportCodes: z.boolean(),
      bitUrl: z.string(),
      aiBudget: z.string(),
      siliconflowBudget: z.string().default(""),
      siliconflowPrices: z
        .record(
          z.string(),
          z.object({
            input: z.string(),
            output: z.string(),
          }),
        )
        .default({}),
    })
    .transform((draft) => {
      const aiProvider = aiConfiguredProvider(draft);
      const aiProviderModels = aiModelsByProvider(draft);
      return {
        ...draft,
        aiProvider,
        aiProviderModels,
        aiModels: aiProviderModels[aiProvider],
      };
    })
    .parse(value);

/** Only editable, non-secret settings are persisted. Each save owns its scope. */
export function useSettingsEditor() {
  const { data } = useAppData();
  const { command } = useAppActions();
  const settings = data!.settings;
  const editor = useLocalDraft(
    `panxu-settings-v1:${data!.dataPath}`,
    {
      aiModels: aiModelsByProvider(settings)[aiConfiguredProvider(settings)],
      aiProvider: aiConfiguredProvider(settings),
      aiProviderModels: aiModelsByProvider(settings),
      exportCodes: settings.exportCodes,
      bitUrl: settings.bitUrl,
      aiBudget:
        settings.dailyAiBudgetMicros == null
          ? ""
          : String(settings.dailyAiBudgetMicros / 1e6),
      siliconflowBudget:
        settings.dailySiliconflowBudgetMicros == null
          ? ""
          : String(settings.dailySiliconflowBudgetMicros / 1e6),
      siliconflowPrices: modelPricesDraft(settings.siliconflowModelPrices),
    },
    parse,
  );
  const [budgetError, setBudgetError] = useState("");
  const [errorTarget, setErrorTarget] = useState<"budget" | "prices" | null>(
    null,
  );
  const value = editor.value;
  const latest = useRef(value);
  latest.current = value;
  const update: typeof editor.update = (patch) => {
    const current = latest.current;
    const next = { ...current, ...patch };
    if (patch.aiModels)
      next.aiProviderModels = {
        ...current.aiProviderModels,
        [current.aiProvider]: patch.aiModels,
      };
    latest.current = next;
    editor.update(next);
    if (
      patch.aiBudget !== undefined ||
      patch.siliconflowBudget !== undefined ||
      patch.siliconflowPrices !== undefined
    ) {
      setBudgetError("");
      setErrorTarget(null);
    }
  };
  const chooseProvider = (aiProvider: AiProvider) => {
    const current = latest.current;
    if (current.aiProvider === aiProvider) return;
    const aiProviderModels = {
      ...current.aiProviderModels,
      [current.aiProvider]: current.aiModels,
    };
    const next = {
      ...current,
      aiProvider,
      aiProviderModels,
      aiModels: aiProviderModels[aiProvider],
    };
    latest.current = next;
    editor.update(next);
    setBudgetError("");
    setErrorTarget(null);
  };
  const dirty = {
    ai:
      value.aiProvider !== aiConfiguredProvider(settings) ||
      JSON.stringify(value.aiModels) !==
        JSON.stringify(
          aiModelsByProvider(settings)[aiConfiguredProvider(settings)],
        ) ||
      JSON.stringify(value.aiProviderModels) !==
        JSON.stringify(aiModelsByProvider(settings)) ||
      (value.aiProvider === "openrouter"
        ? value.aiBudget !==
          (settings.dailyAiBudgetMicros == null
            ? ""
            : String(settings.dailyAiBudgetMicros / 1e6))
        : value.siliconflowBudget !==
            (settings.dailySiliconflowBudgetMicros == null
              ? ""
              : String(settings.dailySiliconflowBudgetMicros / 1e6)) ||
          JSON.stringify(storedModelPrices(value.siliconflowPrices)) !==
            JSON.stringify(
              storedModelPrices(
                modelPricesDraft(settings.siliconflowModelPrices),
              ),
            )),
    notes: value.exportCodes !== settings.exportCodes,
    browser: value.bitUrl !== settings.bitUrl,
  };
  const save = async (scope: Scope = "all") => {
    const includesAi = scope === "all" || scope === "ai";
    if (includesAi) {
      const amount =
        value.aiProvider === "openrouter"
          ? value.aiBudget
          : value.siliconflowBudget;
      if (
        amount !== "" &&
        (!Number.isFinite(Number(amount)) || Number(amount) < 0)
      ) {
        setErrorTarget("budget");
        setBudgetError("请输入大于或等于 0 的每日预算，或留空取消金额上限。");
        document
          .getElementById(
            value.aiProvider === "openrouter"
              ? "settings-ai-budget"
              : "settings-siliconflow-budget",
          )
          ?.focus();
        return null;
      }
      for (const price of Object.values(
        value.aiProvider === "siliconflow" ? value.siliconflowPrices : {},
      )) {
        if (
          [price.input, price.output].some(
            (amount) =>
              amount !== "" &&
              (!Number.isFinite(Number(amount)) ||
                Number(amount) < 0 ||
                Number(amount) > 1_000_000_000),
          )
        ) {
          setErrorTarget("prices");
          setBudgetError("模型单价须为 0 至 10 亿之间的金额，未知时请留空。");
          return null;
        }
      }
    }
    setBudgetError("");
    setErrorTarget(null);
    const result = await command(
      "settings.save",
      {
        ...(includesAi
          ? {
              model: value.aiModels.copy,
              aiModels: value.aiModels,
              aiProvider: value.aiProvider,
              aiProviderModels: {
                ...value.aiProviderModels,
                [value.aiProvider]: value.aiModels,
              },
              ...(value.aiProvider === "openrouter"
                ? {
                    dailyAiBudgetMicros:
                      value.aiBudget === ""
                        ? null
                        : Math.round(Number(value.aiBudget) * 1e6),
                  }
                : {
                    dailySiliconflowBudgetMicros:
                      value.siliconflowBudget === ""
                        ? null
                        : Math.round(Number(value.siliconflowBudget) * 1e6),
                    siliconflowModelPrices: storedModelPrices(
                      value.siliconflowPrices,
                    ),
                  }),
            }
          : {}),
        ...(scope === "all" || scope === "notes"
          ? { exportCodes: value.exportCodes }
          : {}),
        ...(scope === "all" || scope === "browser"
          ? { bitUrl: value.bitUrl }
          : {}),
      },
      scope === "all" ? "通用设置已保存。" : "此分区设置已保存。",
    );
    if (result && scope === "all" && latest.current === value) editor.clear();
    return result;
  };
  return {
    ...editor,
    update,
    chooseProvider,
    dirty,
    budgetError,
    errorTarget,
    save,
  };
}
