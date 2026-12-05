import { z } from "zod";
import {
  normalizeResourceKeywords,
  preserveResourceTitleMarks,
} from "../../shared/resource-keywords";
import { shareLinkHosts } from "../../shared/share-link-text";
import {
  tiebaRepostTitleKey,
  tiebaRepostTitleLimit,
  tiebaRepostTitleUnits,
  tiebaResourcePostLengthIssue,
  type TiebaRepostOptimizeInput,
} from "../../shared/tieba-publishing";
import type { AiService } from "../ai";
import { AppError } from "../errors";
import type { Repository } from "../repository";
import { redactPromptText } from "../text-safety";

const copySchema = z.object({
  resourceName: z.string().trim().min(1).max(200),
  title: z.string().trim().min(3).max(tiebaRepostTitleLimit),
  body: z.string().trim().min(1).max(10000),
});
const bareShareLink = new RegExp(
  `\\b(?:${Object.keys(shareLinkHosts)
    .map((host) => host.replaceAll(".", "\\."))
    .join("|")})/[^\\s<>"'，。；！？、）)]+`,
  "gi",
);
const omittedValue = /\[(?:链接|凭据)已省略\]/u;
const bodyBoilerplate =
  /^(?:资源主题(?:就是|是|为)|(?:说明信息|资源信息)(?:较少|有限)|具体内容以实际文件为准|适合(?:想找|正在找|关注).*(?:的读者|的人))|(?:等(?:关键词|检索词|搜索词)的人|按书名和主题自行查找|(?:检索关键词|供大家搜索参考))/u;

function redact(value: string) {
  return redactPromptText(value).replace(bareShareLink, "[链接已省略]");
}

const keywordKey = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[《》\s]+/gu, "");
const containsKeyword = (text: string, keyword: string) =>
  keywordKey(text).includes(keywordKey(keyword));
const looseSearchTerm = /^(?:by|最新|在哪(?:里|儿)?|哪里(?:找|看)?|怎么(?:看|找|下载)|求|有没有)$/iu;
const factClaims = /未删减|无删减|完整版|已完结|无水印|最新|免费|在线观看/gu;

function repostKeywordPhrases(words: readonly string[], work: RegExp, facts: string) {
  return normalizeResourceKeywords(
    words.map((word) => word.replace(work, " ").trim()),
  ).filter((word) =>
    !looseSearchTerm.test(word) &&
    !/^(.{2,})\1$/iu.test(keywordKey(word)) &&
    [...word.matchAll(factClaims)].every(([claim]) => facts.includes(keywordKey(claim))),
  );
}

type TitleWord = {
  text: string;
  key: string;
  source: "search" | "resource" | "suggestion";
};
type TitleChoice = {
  words: TitleWord[];
  searchCount: number;
  resourceCount: number;
  length: number;
  suggestedCount: number;
};

function stackRepostTitle(
  quoted: string,
  work: RegExp,
  searchWords: string[],
  resourceWords: string[],
  suggestion: string,
  otherTitles: string[],
  facts: string,
) {
  const budget = tiebaRepostTitleLimit - tiebaRepostTitleUnits(quoted);
  const suggestedWords = repostKeywordPhrases(
    suggestion
      .replace(work, " ")
      .split(/[\s、，,｜|]+/u),
    work,
    facts,
  );
  const suggestedOrder = suggestedWords.map(keywordKey);
  const unique = new Map<string, TitleWord>();
  const groups = [
    ["search", searchWords],
    ["resource", resourceWords],
    ["suggestion", suggestedWords],
  ] as const;
  for (const [source, words] of groups) {
    for (const text of words) {
      const key = keywordKey(text);
      if (key && tiebaRepostTitleUnits(text) + 1 <= budget && !unique.has(key))
        unique.set(key, { text, key, source });
    }
  }

  const better = (a: TitleChoice, b: TitleChoice) =>
    (a.searchCount + a.resourceCount) - (b.searchCount + b.resourceCount) ||
    a.length - b.length ||
    a.suggestedCount - b.suggestedCount ||
    a.resourceCount - b.resourceCount;
  const empty: TitleChoice = {
    words: [],
    searchCount: 0,
    resourceCount: 0,
    length: 0,
    suggestedCount: 0,
  };
  const excluded = new Set(otherTitles.map(tiebaRepostTitleKey));
  const choices = Array.from({ length: budget + 1 }, (): TitleChoice[] => []);
  choices[0].push(empty);
  const alternatives = Math.min(12, excluded.size + 4);
  // Retain alternate combinations at each length so a previous forum's title
  // does not force the next forum to settle for a much shorter title.
  for (const word of unique.values()) {
    const cost = tiebaRepostTitleUnits(word.text) + 1;
    for (let length = budget; length >= cost; length--) {
      const next = choices[length - cost].flatMap((previous) =>
        previous.words.some((item) =>
          item.key.includes(word.key) || word.key.includes(item.key),
        ) ? [] : [{
          words: [...previous.words, word],
          searchCount: previous.searchCount + Number(word.source === "search"),
          resourceCount: previous.resourceCount + Number(word.source === "resource"),
          length,
          suggestedCount: previous.suggestedCount + Number(suggestedOrder.includes(word.key)),
        }],
      );
      if (next.length)
        choices[length] = [...choices[length], ...next]
          .sort((a, b) => better(b, a)).slice(0, alternatives);
    }
  }
  const order = (word: TitleWord) => {
    const index = suggestedOrder.indexOf(word.key);
    return index === -1 ? suggestedOrder.length : index;
  };
  const ranked = choices.flat().sort((a, b) => better(b, a));
  for (const { words } of ranked) {
    const title = [quoted, ...words
      .toSorted((a, b) => order(a) - order(b))
      .map(({ text }) => text),
    ].join(" ");
    if (!excluded.has(tiebaRepostTitleKey(title))) return title;
  }
  throw new AppError("TIEBA_REPOST_AI_DUPLICATE", "可用关键词不足以区分本批标题，请补充相关关键词后重试。");
}

function conversationalBody(body: string) {
  return body
    .replace(/[^。！？\n]+[。！？]?/gu, (sentence) => {
      if (bodyBoilerplate.test(sentence.trim())) return "";
      return sentence
        .replace(
          /^(\s*)(?:这份资源|本资源)是(《[^》\n]+》)(?:小说)?的电子书(?=[，。！？]|$)/u,
          "$1$2的电子版",
        )
        .replace(/^(\s*)(?:这份资源|本资源)(?:包含|包括|提供)\s*/u, "$1有")
        .replace(/，(?:包含|包括)(?=\s*(?:txt|epub|pdf|mobi|azw3)\b)/iu, "，有")
        .replace(/[，,]\s*(?:方便|便于)(?:按|根据)(?:阅读设备|设备|个人需求)(?:进行)?选择(?=[。！？]?$)/u, "")
        .replace(/((?:txt|epub|pdf|mobi|azw3))\s*(?:两|二|三|四|五|六|七|\d+)种(?:常见|主流)?格式(?=[。！？]?$)/iu, "$1");
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function optimizeTiebaRepost(
  ai: Pick<AiService, "resourceExport">,
  repo: Pick<Repository, "getResource">,
  input: TiebaRepostOptimizeInput,
) {
  const resources = [...new Set(input.resourceIds)].map((id) =>
    repo.getResource(id),
  );
  const sourceTitles = [
    input.resourceTitle,
    input.title,
    ...resources.map(({ title }) => title),
  ].map(redact);
  const namedWork = sourceTitles
    .map((title) => /《([^》\n]+)》/u.exec(title)?.[1].trim())
    .find(Boolean);
  const storedKeywords = resources.flatMap(
    ({ searchKeywords }) => searchKeywords ?? [],
  );
  const markedNames = [
    ...sourceTitles,
    ...input.keywords,
    ...storedKeywords,
  ].join("\n");
  const normalize = (words: string[]) =>
    normalizeResourceKeywords(
      words
        .filter((word) => redact(word) === word)
        .map((word) => preserveResourceTitleMarks(word, markedNames)),
    );
  const searchWords = normalize(input.keywords);
  const resourceWords = normalize(storedKeywords);
  const keywords = normalizeResourceKeywords(
    [...searchWords.slice(0, 24), ...resourceWords.slice(0, 24)],
  );
  const otherTitles = [...new Set((input.otherTitles ?? []).filter((title) => redact(title) === title))];
  const descriptions = [input.summary, input.body, ...resources.map(({ summary }) => summary)]
    .map(redact);
  const facts = keywordKey([...sourceTitles, ...descriptions].join(" "));
  const titleKeywords = keywords.filter((word) => tiebaRepostTitleUnits(word) <= tiebaRepostTitleLimit);
  const newKeywords = titleKeywords.filter(
    (word) => !containsKeyword(input.title, word),
  );
  const result = await ai.resourceExport(
    "tieba_repost_copy",
    copySchema,
    [
      "为百度贴吧资源转帖改写中文标题和正文，返回 resourceName、title 和 body。resourceName 是原资料里确切的资源名，去掉书名号、宣传语和格式后缀。",
      "标题先写《资源名》，综合候选流量词、资源库已有关键词，尽量用满旧版贴吧的 60 个计数单位。汉字和全角符号各占 2 个单位，英文字母、数字和半角空格各占 1 个。优先用完整的作者、格式、版本、合集或主题词组，同一个词或作品名只写一次。",
      "保留原关键词里的《》；涉及带书名号的作品时，长尾词也把书名号留在作品名两侧。",
      ...(input.forumName
        ? [
            "这份稿件只面向目标贴吧。按吧名提示选择相关的关键词和分享角度，避免套用通用开场。吧名是背景信息，不需要写进帖子。",
          ]
        : []),
      ...(otherTitles.length
        ? ["其他贴吧的标题已经列出。给本吧选择另一组有事实依据的关键词和分享角度，避免只改标点或调换相同词的顺序。"]
        : []),
      "正文第一次提到资源名时也加《》。像在吧里跟人分享，用两到三小段写清楚这份资源具体有什么、有哪些格式，以及原资料提到的作者、文件或合集内容。材料充分时写约 90–180 字，信息少时写完整的几句。",
      "正文也要尽可能用上与本吧相关、原资料能证实的候选流量词和资源库关键词。将标题未能容纳的作者、内容、格式、版本或合集词放进具体句子。长搜索词可以拆成自然说法，保留有意义的短语，不复述标题串，也不列关键词清单。",
      "避免电商介绍、SEO 写作和说明书口吻。不写“适合……的读者”“关注……等关键词的人”“资源主题就是”“具体内容以实际文件为准”。不分析受众，不让读者自行搜索，不列关键词或重复标题凑篇幅。",
      "句式参考：“《书名》的电子版整理在一起了，TXT 和 EPUB 都有。合集里还放了同一个作者的几本书，每本是单独的文件，翻目录找就行。” 只参考口吻，示例中的事实不可复用。",
      "去掉“这份资源是”“包含多种常见格式”“方便按阅读设备选择”之类的包装语。原稿已有介绍腔时，只提取里面能核实的事实，用口语重新写。",
      "只用原资料和资源说明里能确认的内容。版权版本、作者、文件数量、剧情和格式以原资料为准。别用虚构体验、空泛推荐或总结句凑字数。",
      "输出纯文本。省略链接、提取码、获取位置和任何已省略的占位符，应用会按已选位置附上分享链接。",
    ].join("\n"),
    {
      title: redact(input.title),
      body: conversationalBody(redact(input.body)).slice(0, 8000),
      resourceTitle: redact(input.resourceTitle),
      knownResourceName: namedWork,
      ...(input.forumName && { forumName: redact(input.forumName) }),
      ...(otherTitles.length && { otherTitles }),
      summary: redact(input.summary).slice(0, 2400),
      keywords,
      resourceKeywords: resourceWords.slice(0, 24),
      newTitleKeywords: newKeywords,
      resources: resources.map(({ title, summary }) => ({
        title: redact(title).slice(0, 200),
        summary: redact(summary).slice(0, 1000),
      })),
    },
    [],
    { maxTokens: 1500, timeoutMs: 45_000, disableReasoning: true },
  );
  if (
    [result.resourceName, result.title, result.body].some(
      (value) => redact(value) !== value || omittedValue.test(value),
    )
  )
    throw new AppError(
      "TIEBA_REPOST_AI_LINK",
      "AI 文案含链接或提取码，请重试优化。",
    );
  const name =
    namedWork ?? result.resourceName.replace(/^《([^》]+)》$/u, "$1");
  const quoted = `《${name}》`;
  if (
    /[《》\r\n]/u.test(name) ||
    tiebaRepostTitleUnits(quoted) > tiebaRepostTitleLimit ||
    !sourceTitles.some((source) => containsKeyword(source, name))
  )
    throw new AppError(
      "TIEBA_REPOST_AI_NAME",
      "未能确认标题容量内可用的资源名，请检查资源标题后重试。",
    );

  const bareName = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const work = new RegExp(`《${bareName}》|${bareName}`, "giu");
  const searchPhrases = repostKeywordPhrases(searchWords, work, facts);
  const resourcePhrases = repostKeywordPhrases(resourceWords, work, facts);
  const nameOrQuotedText = new RegExp(`《[^》\\n]+》|${bareName}`, "giu");
  const quoteName = (text: string) =>
    text.replace(nameOrQuotedText, (match) =>
      match.startsWith("《") ? match : quoted,
    );
  let body = quoteName(conversationalBody(result.body));
  if (!body)
    throw new AppError(
      "TIEBA_REPOST_AI_COPY",
      "AI 没有写出可用的正文，请补充资源说明或重试优化。",
    );
  if (!body.includes(quoted)) body = `${quoted}\n\n${body}`;
  if (body.length < 240) {
    const terms = normalizeResourceKeywords([...searchPhrases, ...resourcePhrases]);
    const compared = (text: string) =>
      text
        .replace(/[\p{P}\s]+/gu, "")
        .normalize("NFKC")
        .toLowerCase();
    const extra: string[] = [];
    const bodyKey = keywordKey(body);
    const missing = terms.map(keywordKey).filter((term) => !bodyKey.includes(term));
    const details = (conversationalBody(descriptions.join("\n")).match(/[^。！？\n]+[。！？]?/gu) ?? [])
      .map((sentence) => quoteName(sentence.trim()))
      .filter((detail) => detail.length >= 12 && detail.length <= 100 && !omittedValue.test(detail))
      .map((detail) => {
        const key = keywordKey(detail);
        return { detail, matches: missing.filter((term) => key.includes(term)) };
      })
      .sort((a, b) => b.matches.length - a.matches.length);
    for (const { detail, matches } of details) {
      const current = [body, ...extra].join("\n");
      if (
        current.length + detail.length + 2 <= 240 &&
        !compared(current).includes(compared(detail)) &&
        (body.length < 75 || matches.some((term) => !keywordKey(current).includes(term)))
      )
        extra.push(detail);
      if (extra.length === 2) break;
    }
    if (extra.length) body += `\n\n${extra.join("\n")}`;
  }

  const title = stackRepostTitle(
    quoted,
    work,
    searchPhrases,
    resourcePhrases,
    result.title,
    otherTitles,
    facts,
  );
  const issue = tiebaResourcePostLengthIssue(title, body, true);
  if (issue) throw new AppError("TIEBA_REPOST_AI_LENGTH", issue);
  return { title, body };
}
