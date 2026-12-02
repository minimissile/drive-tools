import { useEffect, useRef, useState } from "react";
import { Link } from "lucide-react";
import {
  aiProviderDetails,
  aiProviders,
  type AiProvider,
} from "../../shared/ai-providers";
import type { AiConnection } from "../../shared/types";
import ModelSettings from "../ai/ModelSettings";
import { formatMoney } from "../lib/format";
import { useAppActions, useAppActivity, useAppData } from "../state";
import { Button, Field, Notice, Panel, Status } from "../ui/primitives";
import { Select } from "../ui/Select";
import { SecretField } from "./SecretField";
import { SettingsActions } from "./SettingsActions";
import type { useSettingsEditor } from "./useSettingsEditor";
import "./ai-providers-settings.css";

type Editor = ReturnType<typeof useSettingsEditor>;
function ProviderConnection({
  provider,
  configured,
}: {
  provider: AiProvider;
  configured: boolean;
}) {
  const { command } = useAppActions(),
    { busy } = useAppActivity();
  const [connection, setConnection] = useState<AiConnection | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const detail = aiProviderDetails[provider];
  const amount = (value: number | null) =>
    value == null ? "未提供" : formatMoney(value, detail.currency);
  return (
    <section
      className="ai-provider-connection"
      aria-label={`${detail.label}连接`}
    >
      <SecretField
        kind={provider}
        configured={configured}
        label={`${detail.label} API Key`}
        onSaved={() => setConnection(null)}
        extraActions={
          <Button
            disabled={!configured || busy > 0}
            title="仅验证已保存Key，不提交生成任务"
            onClick={async () => {
              setConnection(null);
              const result = await command("ai.connection", { provider });
              if (active.current && result) setConnection(result);
            }}
          >
            <Link size={14} />
            验证连接
          </Button>
        }
      />
      {connection ? (
        <div className="ai-provider-check">
          {connection.managementKey ? (
            <Notice warning>这是管理Key，请换用普通推理Key后生成内容。</Notice>
          ) : (
            <span className="ai-provider-verified" role="status">
              连接已验证
            </span>
          )}
          <details>
            <summary>连接详情</summary>
            {provider === "openrouter" ? (
              <>
                <div className="property">
                  <span>Key累计用量</span>
                  <span>{amount(connection.usageMicros)}</span>
                </div>
                <div className="property">
                  <span>Key今日用量</span>
                  <span>{amount(connection.usageDailyMicros)}</span>
                </div>
                <div className="property">
                  <span>Key额度上限</span>
                  <span>
                    {connection.limitMicros == null
                      ? "未返回或未设上限"
                      : amount(connection.limitMicros)}
                  </span>
                </div>
                <div className="property">
                  <span>Key剩余额度</span>
                  <span>{amount(connection.remainingMicros)}</span>
                </div>
                <p>
                  服务商用量包含其他客户端；本地台账只记录本应用发出的请求。
                </p>
              </>
            ) : (
              <p>
                {connection.note ??
                  "当前接口不提供余额和累计实扣金额，请在硅基流动控制台核对。"}
              </p>
            )}
            <p>查询于 {new Date(connection.checkedAt).toLocaleString()}</p>
          </details>
        </div>
      ) : null}
    </section>
  );
}

export function AiProvidersSettings({ editor }: { editor: Editor }) {
  const { data } = useAppData(),
    { busy } = useAppActivity();
  const {
    value,
    update,
    budgetError,
    errorTarget,
    dirty,
    save,
    chooseProvider,
  } = editor;
  const provider = value.aiProvider,
    detail = aiProviderDetails[provider],
    configured =
      provider === "openrouter"
        ? data!.settings.openrouterConfigured
        : !!data!.settings.siliconflowConfigured;
  return (
    <Panel aria-label="AI配置" className="ai-settings-panel">
      <div className="ai-channel-row">
        <Field label="AI渠道">
          <Select
            aria-label="AI渠道"
            value={provider}
            disabled={busy > 0}
            onValueChange={(next) => chooseProvider(next as AiProvider)}
            items={aiProviders.map((service) => ({
              value: service,
              label: aiProviderDetails[service].label,
            }))}
          />
        </Field>
        <Field
          label={`每日预算（${detail.currency === "CNY" ? "人民币" : "美元"}）`}
          hint="留空不限额，0暂停付费"
        >
          <input
            id={
              provider === "siliconflow"
                ? "settings-siliconflow-budget"
                : "settings-ai-budget"
            }
            aria-label={`${detail.label}每日预算`}
            aria-invalid={errorTarget === "budget" && !!budgetError}
            aria-describedby={
              errorTarget === "budget" && budgetError
                ? "settings-budget-error"
                : undefined
            }
            type="number"
            min="0"
            step="0.01"
            value={
              provider === "openrouter"
                ? value.aiBudget
                : value.siliconflowBudget
            }
            disabled={busy > 0}
            onChange={(event) =>
              update(
                provider === "openrouter"
                  ? { aiBudget: event.target.value }
                  : { siliconflowBudget: event.target.value },
              )
            }
          />
        </Field>
        <Status kind={configured ? "good" : "warning"}>
          {configured ? "已保存Key" : "尚未配置"}
        </Status>
      </div>
      <ProviderConnection
        key={`connection:${data!.dataPath}:${provider}`}
        provider={provider}
        configured={configured}
      />
      <ModelSettings
        key={`models:${data!.dataPath}:${provider}`}
        provider={provider}
        value={value.aiModels}
        onChange={(aiModels) => update({ aiModels })}
        prices={value.siliconflowPrices}
        onPricesChange={(siliconflowPrices) => update({ siliconflowPrices })}
        priceError={errorTarget === "prices" ? budgetError : ""}
      />
      {budgetError ? (
        <p id="settings-budget-error" className="settings-error" role="alert">
          {budgetError}
        </p>
      ) : null}
      <SettingsActions
        dirty={dirty.ai}
        disabled={busy > 0}
        onSave={() => void save("ai")}
      >
        保存AI配置
      </SettingsActions>
    </Panel>
  );
}
