import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { AiIcon } from "../ui/AiIcon";
import { SearchSelect, type SelectOption } from "../ui/SearchSelect";
import { QueryError } from "../ui/QueryError";
import { Button, Empty, Field, LoadingState } from "../ui/primitives";
import { useAppActions, useAppActivity, useAppNavigation } from "../state";
import {
  aiPurposes,
  aiPurposeDetails,
  modelsForPurpose,
  recommendAiModels,
  recommendationCandidates,
  type AiModel,
  type AiModelSelection,
} from "../../shared/ai-models";
import {
  aiModelId,
  aiProviderDetails,
  aiProviderForModel,
  type AiProvider,
} from "../../shared/ai-providers";
import type { MediaModel } from "../../shared/studio";
import { useModelCatalog } from "./useModelCatalog";
import {
  modelDropdownOptions,
  modelPriceSummary,
} from "./model-recommendations";
import type { ModelPriceDraft } from "./model-price-draft";
import "./models.css";

type PurposeModel = AiModel | MediaModel;
function ModelChoice({
  label,
  items,
  value,
  onChange,
  disabled,
  loading,
  emptyMessage,
}: {
  label: string;
  items: SelectOption[];
  value: SelectOption;
  onChange(value: string): void;
  disabled: boolean;
  loading: boolean;
  emptyMessage: string;
}) {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState<string | undefined>(undefined);
  const term = query?.trim().toLocaleLowerCase();
  const filtered = !term
    ? items
    : items.filter((item) =>
        `${item.label} ${item.value} ${aiModelId(item.value)}`
          .toLocaleLowerCase()
          .includes(term),
      );
  return (
    <fieldset className="ai-model-choice" disabled={disabled}>
      <SearchSelect
        label={label}
        items={filtered}
        value={value}
        inputValue={opened ? (query ?? value.label) : value.label}
        onQueryChange={setQuery}
        onOpenChange={(open) => {
          setOpened(open);
          if (!open) setQuery(undefined);
        }}
        onChange={(next) => {
          if (
            !disabled &&
            items.some((item) => item.value === next && !item.disabled)
          )
            onChange(next);
        }}
        placeholder="搜索并选择模型"
        emptyMessage={emptyMessage}
        loading={loading}
      />
    </fieldset>
  );
}
const invalidPrice = (value: string) =>
  value !== "" &&
  (!Number.isFinite(Number(value)) ||
    Number(value) < 0 ||
    Number(value) > 1_000_000_000);
function modelSummary(model: PurposeModel): {
  capability: string;
  price: string;
} {
  if ("promptPrice" in model) {
    const currency =
      aiProviderDetails[aiProviderForModel(model.id)].currency === "CNY"
        ? "¥"
        : "$";
    const amount = (value: number | null) =>
      value == null
        ? "未报价"
        : `${currency}${Number((value * 1e6).toFixed(6))}`;
    return {
      capability: `${model.imageInput ? "文字 / 图片输入" : "文字输入"}${model.tools ? " · 工具调用" : ""}`,
      price: `输入 ${amount(model.promptPrice)} / 输出 ${amount(model.completionPrice)} · 百万令牌`,
    };
  }
  const base = model.kind === "image" ? "图片生成" : "视频生成";
  const options = model.kind === "image" ? model.ratios : model.resolutions;
  return {
    capability: `${base}${options.length ? ` · ${options.slice(0, 3).join(" / ")}` : ""}`,
    price:
      aiProviderForModel(model.id) === "siliconflow"
        ? "价格未提供 · 生成时填写人民币预留"
        : modelPriceSummary(model).rate,
  };
}

export default function ModelSettings({
  provider,
  value,
  onChange,
  prices,
  onPricesChange,
  priceError = "",
}: {
  provider: AiProvider;
  value: AiModelSelection;
  onChange(value: AiModelSelection): void;
  prices: ModelPriceDraft;
  onPricesChange(value: ModelPriceDraft): void;
  priceError?: string;
}) {
  const { notify } = useAppActions(),
    { busy } = useAppActivity();
  const { settingsSection } = useAppNavigation();
  const visible = useRef(settingsSection === "ai");
  visible.current = settingsSection === "ai";
  const advanced = useRef<HTMLDetailsElement>(null);
  const { catalog, loading, refreshing, refresh, error, retry } =
    useModelCatalog();
  const currentCatalog = {
    text: catalog.text.filter(
      (model) => aiProviderForModel(model.id) === provider,
    ),
    media: catalog.media.filter(
      (model) => aiProviderForModel(model.id) === provider,
    ),
  };
  const locked = busy > 0 || refreshing;
  const empty = !currentCatalog.text.length && !currentCatalog.media.length;
  const pricedModels = [
    ...new Set([
      value.copy,
      value.analysis,
      value.vision,
      ...(priceError
        ? Object.entries(prices)
            .filter(([, quote]) =>
              [quote.input, quote.output].some(invalidPrice),
            )
            .map(([id]) => id)
        : []),
    ]),
  ].filter((id) => id && aiProviderForModel(id) === "siliconflow");
  useEffect(() => {
    if (!priceError || !advanced.current) return;
    advanced.current.open = true;
    advanced.current
      .querySelector<HTMLInputElement>('input[aria-invalid="true"]')
      ?.focus();
  }, [priceError]);
  const readModels = async () => {
    const result = await refresh(provider);
    if (result && visible.current)
      notify(
        result.priceFailures
          ? "模型目录已更新，部分报价暂缺，当前选择已保留。"
          : "模型目录已更新，当前选择已保留。",
        result.priceFailures ? "warning" : "success",
      );
  };
  return (
    <section className="ai-model-settings" aria-label="按用途配置AI模型">
      <div className="ai-model-toolbar">
        <h3>默认模型</h3>
        <div className="row">
          <Button
            size="compact"
            disabled={locked}
            onClick={() => void readModels()}
          >
            <RefreshCw size={13} />
            {refreshing ? "正在读取…" : "读取模型"}
          </Button>
          <Button
            size="compact"
            quiet
            disabled={locked || loading || empty}
            onClick={() => {
              const preferred = recommendAiModels(currentCatalog);
              const recommended = Object.fromEntries(
                aiPurposes.map((purpose) => [
                  purpose,
                  preferred[purpose] ||
                    recommendationCandidates(purpose, currentCatalog)[0]?.id ||
                    "",
                ]),
              ) as AiModelSelection;
              onChange(
                Object.fromEntries(
                  aiPurposes.map((purpose) => [
                    purpose,
                    recommended[purpose] || value[purpose],
                  ]),
                ) as AiModelSelection,
              );
              const missing = aiPurposes.filter(
                (purpose) => !recommended[purpose],
              );
              notify(
                missing.length
                  ? "已填写目录内可用推荐，其余用途保留当前选择。"
                  : "已按当前目录填入可用模型，请保存AI配置。",
                missing.length ? "info" : "success",
              );
            }}
          >
            <AiIcon size={13} />
            使用推荐
          </Button>
        </div>
      </div>
      {error ? (
        <QueryError
          title="模型目录读取失败"
          error={error}
          loading={refreshing || loading}
          onRetry={() => void retry()}
        >
          已保存的选择和已读取目录仍保留。
        </QueryError>
      ) : null}
      {loading && empty && !error ? (
        <LoadingState label="正在读取本地模型目录…" compact />
      ) : null}
      {!loading && empty && !error ? (
        <Empty compact title="尚未读取当前渠道的模型目录">
          保存{aiProviderDetails[provider].label}密钥后，点击“读取模型”。
        </Empty>
      ) : null}
      <div className="ai-model-table-wrap">
        <table className="ai-model-table" aria-label="用途与默认模型">
          <colgroup>
            <col className="ai-model-purpose-column" />
            <col />
            <col className="ai-model-summary-column" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">用途</th>
              <th scope="col">模型</th>
              <th scope="col">能力与费用</th>
            </tr>
          </thead>
          <tbody>
            {aiPurposes.map((purpose) => {
              const detail = aiPurposeDetails[purpose],
                choices = modelsForPurpose(purpose, currentCatalog),
                selected = choices.find((model) => model.id === value[purpose]),
                saved = value[purpose],
                options = modelDropdownOptions(currentCatalog, purpose),
                summary = selected ? modelSummary(selected) : null;
              return (
                <tr key={purpose}>
                  <th scope="row" title={detail.description}>
                    {detail.label}
                  </th>
                  <td>
                    <ModelChoice
                      label={`${detail.label}默认模型`}
                      items={[{ value: "", label: "暂不配置" }, ...options]}
                      value={{
                        value: saved,
                        label:
                          selected?.name ??
                          (saved ? aiModelId(saved) : "暂不配置"),
                      }}
                      onChange={(next) => {
                        if (
                          !locked &&
                          (next === "" ||
                            choices.some((model) => model.id === next))
                        )
                          onChange({ ...value, [purpose]: next });
                      }}
                      disabled={locked}
                      emptyMessage={
                        choices.length
                          ? "没有匹配模型，请调整关键词"
                          : refreshing || loading
                            ? "正在读取模型目录…"
                            : "当前目录暂无适合此用途的模型，请读取目录"
                      }
                      loading={refreshing || loading}
                    />
                    {saved && !selected ? (
                      <small className="ai-model-warning">
                        当前选择未在目录确认，已保留
                      </small>
                    ) : null}
                  </td>
                  <td>
                    {summary ? (
                      <>
                        <span
                          className="ai-model-capability"
                          title={selected?.description}
                        >
                          {summary.capability}
                        </span>
                        <small>{summary.price}</small>
                      </>
                    ) : (
                      <span className="muted">
                        {saved ? "待读取或更换模型" : "暂不配置"}
                      </span>
                    )}
                    {selected?.lastError ? (
                      <small
                        className="ai-model-warning"
                        title={selected.lastError}
                      >
                        上次调用失败，请检查连接或更换
                      </small>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <details ref={advanced} className="ai-model-advanced">
        <summary>高级设置与费用说明</summary>
        {provider === "siliconflow" ? (
          <>
            <p>
              文字、分析和识图按所选模型调用；自主运营和联网检索目前需要OpenRouter。硅基流动未提供实扣金额，本地估算与控制台账单可能不同。
            </p>
            {pricedModels.length ? (
              <section
                className="ai-provider-prices"
                aria-label="硅基流动模型估算单价"
              >
                <h4>模型估算单价</h4>
                <p>
                  人民币／百万令牌。有参考价的模型可留空沿用参考价，其余模型设置金额预算前需填写。
                </p>
                {pricedModels.map((id) => (
                  <div className="ai-provider-price-row" key={id}>
                    <strong>{aiModelId(id)}</strong>
                    {(["input", "output"] as const).map((direction) => (
                      <Field
                        key={direction}
                        label={direction === "input" ? "输入单价" : "输出单价"}
                      >
                        <input
                          type="number"
                          min="0"
                          max="1000000000"
                          step="0.001"
                          aria-label={`${aiModelId(id)}${direction === "input" ? "输入" : "输出"}单价`}
                          value={prices[id]?.[direction] ?? ""}
                          aria-invalid={
                            (!!priceError &&
                              invalidPrice(prices[id]?.[direction] ?? "")) ||
                            undefined
                          }
                          aria-describedby={
                            priceError &&
                            invalidPrice(prices[id]?.[direction] ?? "")
                              ? "settings-budget-error"
                              : undefined
                          }
                          disabled={busy > 0}
                          placeholder="未填写"
                          onChange={(event) =>
                            onPricesChange({
                              ...prices,
                              [id]: {
                                input: prices[id]?.input ?? "",
                                output: prices[id]?.output ?? "",
                                [direction]: event.target.value,
                              },
                            })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                ))}
              </section>
            ) : (
              <p>选定文字模型后，可在这里填写预算估算单价。</p>
            )}
          </>
        ) : (
          <p>
            OpenRouter按接口返回的实际费用记录美元金额；目录报价用于预留估算。自主运营使用具备工具调用能力的分析模型。
          </p>
        )}
        <p>
          AI调用会发送本次任务需要的资料和参考图片。更换默认配置后，已有内容和远端任务保留原模型与服务商记录。
        </p>
      </details>
    </section>
  );
}
