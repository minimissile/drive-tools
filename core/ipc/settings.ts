import { z } from "zod";
import { settingsSecretKind } from "../../shared/settings";
import {
  aiProviderForModel,
  aiConfiguredProvider,
  aiModelsByProvider,
  aiProviderSchema,
  aiProviderModelsSchema,
  aiProviders,
  type AiProvider,
  type AiProviderModels,
  siliconflowModelPricesSchema,
} from "../../shared/ai-providers";
import {
  aiModelSelection,
  aiPurposes,
  aiPurposeDetails,
  modelsForPurpose,
  resolveAiModels,
} from "../../shared/ai-models";
import { now } from "../database";
import { AppError } from "../errors";
import { applySiliconflowChatProfile } from "../ai-provider-catalog";
import { validateLoopback } from "../links";

import type { HandlerServices, HandlerMap } from "./types";

export function createSettingsHandlers(
  services: Pick<
    HandlerServices,
    | "changed"
    | "db"
    | "notes"
    | "ports"
    | "repo"
    | "secrets"
    | "environments"
    | "environmentQueue"
    | "bitManagement"
    | "pipix"
  >,
) {
  return {
    "notes.export": async (object) => {
      const { copyId } = z.object({ copyId: z.string() }).parse(object);
      services.notes.enqueue(copyId);
      await services.notes.flush();
      services.changed();
      return services.repo.getCopy(copyId);
    },
    "notes.open": async (object) => {
      const { copyId } = z.object({ copyId: z.string() }).parse(object);
      const row = services.db.get<{ path: string }>(
        "SELECT path FROM note_exports WHERE copy_id=?",
        copyId,
      );
      if (!row)
        throw new AppError("NOTE_NOT_EXPORTED", "此副本尚未导出知识笔记。");
      await services.ports.openPath(row.path);
      return true;
    },
    "settings.vault": async () => {
      const path = await services.ports.chooseDirectory("vault");
      if (path) {
        services.db.setSetting("vaultPath", path);
        for (const c of services.db.all<{ id: string }>(
          "SELECT id FROM copies WHERE status='ready'",
        ))
          services.notes.enqueue(c.id);
        void services.notes.flush().finally(() => services.changed());
        services.changed();
      }
      return path;
    },
    "settings.save": async (object) => {
      const input = z
        .object({
          model: z.string().max(200),
          aiModels: aiModelSelection.optional(),
          aiProvider: aiProviderSchema,
          aiProviderModels: aiProviderModelsSchema,
          exportCodes: z.boolean(),
          bitUrl: z.string().max(300),
          dailyAiBudgetMicros: z.number().int().nonnegative().nullable(),
          dailySiliconflowBudgetMicros: z
            .number()
            .int()
            .nonnegative()
            .nullable(),
          siliconflowModelPrices: siliconflowModelPricesSchema,
        })
        .partial()
        .refine(
          (value) => Object.keys(value).length > 0,
          "请至少修改一项设置。",
        )
        .parse(object);
      if (input.bitUrl) validateLoopback(input.bitUrl);
      if (
        input.bitUrl !== undefined &&
        input.bitUrl !== services.db.setting("bitUrl", "") &&
        (services.environments.isBusy ||
          services.environmentQueue.isBusy ||
          services.bitManagement.isBusy)
      )
        throw new AppError(
          "ENVIRONMENT_BUSY",
          "浏览器环境正在操作或排队，请处理完成后再更换比特连接地址。",
        );
      const hasAiSelection =
        input.aiModels !== undefined ||
        input.aiProvider !== undefined ||
        input.aiProviderModels !== undefined;
      if (hasAiSelection) {
        const legacyModel = services.db.setting("model", "");
        const storedModels = services.db.setting("aiModels", null);
        const previous = {
          aiProvider: services.db.setting<AiProvider | undefined>(
            "aiProvider",
            undefined,
          ),
          aiProviderModels: services.db.setting<AiProviderModels>(
            "aiProviderModels",
            {},
          ),
          aiModels:
            storedModels == null && !legacyModel
              ? undefined
              : resolveAiModels(storedModels, legacyModel),
          model: legacyModel,
        };
        const previousProfiles = aiModelsByProvider(previous);
        const active =
          input.aiProvider ??
          previous.aiProvider ??
          aiConfiguredProvider({
            ...previous,
            aiModels: input.aiModels ?? previous.aiModels,
          });
        const profiles = { ...previousProfiles, ...input.aiProviderModels };
        const current =
          input.aiModels ??
          input.aiProviderModels?.[active] ??
          profiles[active];
        const explicitProvider = input.aiProvider ?? previous.aiProvider;
        if (
          explicitProvider &&
          aiPurposes.some((purpose) => {
            const chosen = current[purpose];
            return chosen && aiProviderForModel(chosen) !== explicitProvider;
          })
        )
          throw new AppError(
            "AI_PROVIDER_MISMATCH",
            "当前模型必须属于所选AI服务商，请切换渠道或重新选择对应模型。",
          );
        for (const provider of aiProviders) {
          const profile = input.aiProviderModels?.[provider];
          if (
            profile &&
            aiPurposes.some(
              (purpose) =>
                profile[purpose] &&
                aiProviderForModel(profile[purpose]) !== provider,
            )
          )
            throw new AppError(
              "AI_PROVIDER_MISMATCH",
              "保存的渠道模型包含其他服务商的模型，请重新选择。",
            );
        }
        const nextProfiles = aiModelsByProvider({
          aiProvider: active,
          aiProviderModels: profiles,
          aiModels: current,
        });
        const catalog = {
          text: services.db.setting<import("../ai").AiModel[]>(
            "modelCatalog",
            [],
          ),
          media: services.db.setting<
            import("../../shared/studio").MediaModel[]
          >("studio:modelCatalog", []),
        };
        for (const provider of aiProviders) {
          for (const purpose of aiPurposes) {
            const chosen = nextProfiles[provider][purpose];
            if (
              chosen &&
              chosen !== previousProfiles[provider][purpose] &&
              !modelsForPurpose(purpose, catalog).some(
                (model) => model.id === chosen,
              )
            )
              throw new AppError(
                "MODEL_CAPABILITY_MISMATCH",
                `${aiPurposeDetails[purpose].label}所选模型不在当前可用目录中，或能力不匹配。请刷新模型目录后重新选择。`,
              );
          }
        }
        input.aiProvider = active;
        input.aiProviderModels = nextProfiles;
        input.aiModels = nextProfiles[active];
        input.model = input.aiModels.copy;
      }
      services.db.transaction(() => {
        for (const [key, value] of Object.entries(input))
          services.db.setSetting(key, value);
        if (input.siliconflowModelPrices) {
          const prices = input.siliconflowModelPrices;
          services.db.setSetting(
            "modelCatalog",
            services.db
              .setting<import("../ai").AiModel[]>("modelCatalog", [])
              .map((model) => {
                if (aiProviderForModel(model.id) !== "siliconflow")
                  return model;
                return {
                  ...applySiliconflowChatProfile(model, prices[model.id]),
                  pricingUpdatedAt: now(),
                };
              }),
          );
        }
      });
      services.changed();
      return true;
    },
    "secret.preview": async (object) => {
      const { kind } = z.object({ kind: settingsSecretKind }).parse(object);
      const value = await services.secrets.get(kind);
      return {
        configured: !!value,
        masked: !value
          ? ""
          : value.length >= 16
            ? `${value.slice(0, 4)}********${value.slice(-4)}`
            : "********",
      };
    },
    "secret.save": async (object) => {
      const input = z
        .object({
          kind: settingsSecretKind,
          value: z.string().max(20000),
        })
        .parse(object);
      if (input.kind === "pipix:tikhub") {
        await services.pipix.saveDiscoveryKey({ value: input.value });
        return true;
      }
      await services.secrets.set(input.kind, input.value);
      services.db.setSetting(
        `keyRevision:${input.kind.replace("5118:", "")}`,
        now(),
      );
      services.changed();
      return true;
    },
  } satisfies HandlerMap;
}
