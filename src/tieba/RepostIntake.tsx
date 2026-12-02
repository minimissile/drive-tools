import { z } from "zod";
import { Sparkles } from "lucide-react";
import { useIpcQuery } from "../api/useIpcQuery";
import { formatResourceTagInput } from "../lib/resource-tag-input";
import {
  IntakeKeywords,
  intakeKeywordDraftSchema,
  type IntakeKeywordDraft,
} from "../resources/IntakeKeywords";
import { resourceCategoryOptions } from "../../shared/resource-categories";
import {
  normalizeResourceKeywords,
  preserveResourceTitleMarks,
  resourceSeedLimit,
} from "../../shared/resource-keywords";
import { Button, Field, Panel } from "../ui/primitives";
import { Select } from "../ui/Select";

export const repostIntakeDraftSchema = z.object({
  title: z.string().nullable(),
  category: z.string(),
  tags: z.string(),
  summary: z.string().nullable(),
  keywords: intakeKeywordDraftSchema.nullable(),
});
export type RepostIntakeDraft = z.infer<typeof repostIntakeDraftSchema>;
export const emptyRepostIntake: RepostIntakeDraft = {
  title: null,
  category: "其他",
  tags: "",
  summary: null,
  keywords: null,
};

export function repostIntakeKeywords(title: string): IntakeKeywordDraft {
  const titles = normalizeResourceKeywords(
    Array.from(title.matchAll(/《[^《》\n]+》/gu), (match) => match[0]),
    resourceSeedLimit,
  );
  const seeds = titles.length
    ? titles
    : normalizeResourceKeywords([title.slice(0, 100)]);
  return { seeds: seeds.join("\n"), text: titles.join("\n") };
}

export function RepostIntake({
  value,
  update,
  locked,
  generating,
  onGenerate,
  searching,
  onSearchingChange,
  wordCount,
}: {
  value: {
    title: string;
    category: string;
    tags: string;
    summary: string;
    keywords: IntakeKeywordDraft;
  };
  update(patch: Partial<RepostIntakeDraft>): void;
  locked: boolean;
  generating: boolean;
  onGenerate(): void;
  searching: boolean;
  onSearchingChange(searching: boolean): void;
  wordCount: number;
}) {
  const options = useIpcQuery(
    "resource.intakeOptions",
    {},
    { keepPrevious: true },
  );
  const categories = resourceCategoryOptions([
    ...(options.data?.categories ?? []),
    value.category,
  ]);
  const disabled = locked || searching;
  return (
    <>
      <Panel
        className="tieba-repost-intake-parameters"
        title="资源参数"
        extra={
          <div className="row compact">
            <small className="muted">用于本次新入库的资源</small>
            <Button
              size="compact"
              disabled={disabled || !value.title.trim()}
              title="使用已配置的分析模型，计入全局 AI 预算"
              onClick={onGenerate}
            >
              <Sparkles size={14} aria-hidden="true" />
              {generating ? "正在生成…" : "AI 生成分类和标签"}
            </Button>
          </div>
        }
      >
        <div className="tieba-repost-intake-fields">
          <Field label="资源标题" required>
            <input
              maxLength={200}
              value={value.title}
              disabled={disabled}
              onChange={(event) => update({ title: event.target.value })}
            />
          </Field>
          <div className="field-pair">
            <Field as="div" label="资源分类" required>
              <Select
                aria-label="资源分类"
                items={categories.map((category) => ({
                  value: category,
                  label: category,
                }))}
                value={value.category}
                disabled={disabled}
                onValueChange={(category) => update({ category })}
              />
            </Field>
            <Field label="资源标签" hint="用逗号分隔">
              <input
                value={value.tags}
                disabled={disabled}
                onChange={(event) => update({ tags: event.target.value })}
                onBlur={(event) =>
                  update({ tags: formatResourceTagInput(event.target.value) })
                }
              />
            </Field>
          </div>
          <Field label="资源说明">
            <textarea
              rows={4}
              maxLength={30000}
              value={value.summary}
              disabled={disabled}
              onChange={(event) => update({ summary: event.target.value })}
            />
          </Field>
        </div>
      </Panel>
      <IntakeKeywords
        title={value.title}
        value={value.keywords}
        onChange={(keywords) => update({ keywords })}
        wordCount={wordCount}
        locked={locked}
        running={searching}
        onRunningChange={onSearchingChange}
        appendResults
        formatCandidate={(word) =>
          preserveResourceTitleMarks(word, `${value.title}\n${value.keywords.seeds}\n${value.keywords.text}`)
        }
        showResourceTitle={false}
      />
    </>
  );
}
