import type { PublishingRecord } from "../../shared/zhidao-workflow";

export function PublishingKeywordPlan({
  record,
}: {
  record: PublishingRecord;
}) {
  const generation = record.generation;
  if (!generation?.topics) return null;
  const topics = record.keywordPlan?.topics ?? generation.topics;
  const excluded =
    record.keywordPlan?.excludedKeywords ?? generation.excludedKeywords ?? [];
  const used = new Set(
    topics.flatMap((topic) => [topic.keyword, ...topic.relatedKeywords]),
  );
  const accounted = new Set([
    ...used,
    ...excluded.map((entry) => entry.keyword),
  ]);
  const unknown = record.resource.keywords.filter(
    (keyword) => !accounted.has(keyword),
  );
  const additionalCount = topics.filter((topic) => topic.suggested).length;
  return (
    <details className="publishing-keyword-plan">
      <summary>
        关键词覆盖 · {record.resource.keywords.length}个原词 · {topics.length}
        组问答
        {additionalCount ? ` · AI 补充 ${additionalCount} 个词` : ""}
        {excluded.length ? ` · ${excluded.length} 个词未采用` : ""}
        {unknown.length ? ` · ${unknown.length}个词未记录原因` : ""}
      </summary>
      <p className="publishing-help">
        同一需求的词合并回答。AI
        补充词用于覆盖更多可回答的需求，原关键词照常保留。
      </p>
      <ol className="publishing-keyword-groups">
        {topics.map((topic) => (
          <li key={topic.id}>
            <strong>{topic.keyword}</strong>
            {topic.suggested ? <span>AI 补充词</span> : null}
            {topic.kind === "knowledge" ? <span>内容解答</span> : null}
            {topic.intent ? <span>{topic.intent}</span> : null}
            {topic.relatedKeywords.length ? (
              <span>并入：{topic.relatedKeywords.join("、")}</span>
            ) : null}
          </li>
        ))}
      </ol>
      {excluded.length ? (
        <ul
          className="publishing-keyword-exclusions"
          aria-label="未采用的关键词与原因"
        >
          {excluded.map((entry) => (
            <li key={entry.keyword}>
              <strong>{entry.keyword}</strong>
              <span>{entry.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {unknown.length ? (
        <p className="publishing-help">
          旧记录未保存以下词的取舍原因：{unknown.join("、")}
          。已发布内容保留，重新生成时才使用新检查规则。
        </p>
      ) : null}
      {generation.research ? (
        <details className="publishing-research">
          <summary>
            补充资料 · {generation.research.sources.length} 个来源
          </summary>
          <p className="publishing-help">
            检索时间：
            {new Date(generation.research.checkedAt).toLocaleString("zh-CN")}
            。用于核对回答事实，不代表网盘文件进度。
          </p>
          <ul className="publishing-keyword-exclusions">
            {generation.research.sources.map((source) => (
              <li key={source.url}>
                <a href={source.url} target="_blank" rel="noreferrer">
                  {source.title}
                </a>
              </li>
            ))}
            {generation.research.gaps.map((gap, index) => (
              <li key={index}>{gap}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </details>
  );
}
