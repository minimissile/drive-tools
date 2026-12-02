import { z } from "zod";
import {
  normalizeResourceKeywords,
  preserveResourceTitleMarks,
} from "../../shared/resource-keywords";
import { shareLinkHosts } from "../../shared/share-link-text";
import {
  tiebaResourcePostLengthIssue,
  type TiebaRepostOptimizeInput,
} from "../../shared/tieba-publishing";
import type { AiService } from "../ai";
import { AppError } from "../errors";
import type { Repository } from "../repository";
import { redactPromptText } from "../text-safety";

const copySchema = z.object({
  resourceName: z.string().trim().min(1).max(200),
  title: z.string().trim().min(3).max(30),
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

function containsKeyword(text: string, keyword: string) {
  const key = (value: string) =>
    value.normalize("NFKC").toLowerCase().replace(/[《》\s]+/gu, "");
  return key(text).includes(key(keyword));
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
  const sourceTitles = [input.resourceTitle, input.title, ...resources.map(({ title }) => title)].map(redact);
  const namedWork = sourceTitles.map((title) => /《([^》\n]+)》/u.exec(title)?.[1].trim()).find(Boolean);
  const markedNames = [...sourceTitles, ...input.keywords].join("\n");
  const keywords = normalizeResourceKeywords(
    [
      ...input.keywords,
      ...resources.flatMap(({ searchKeywords }) => searchKeywords ?? []),
    ].filter((word) => redact(word) === word)
      .map((word) => preserveResourceTitleMarks(word, markedNames)),
    24,
  );
  const titleKeywords = keywords.filter((word) => word.length <= 30);
  const newKeywords = titleKeywords.filter(
    (word) => !containsKeyword(input.title, word),
  );
  const result = await ai.resourceExport(
    "tieba_repost_copy",
    copySchema,
    [
      "为百度贴吧资源转帖改写中文标题和正文，返回 resourceName、title 和 body。resourceName 是原资料里确切的资源名，去掉书名号、宣传语和格式后缀。",
      "标题先写《资源名》，再组合两到四个匹配的关键词，尽量用满 30 字。优先作者、格式、版本、合集或主题相关的词，同一个词或作品名只写一次。",
      "保留原关键词里的《》；涉及带书名号的作品时，长尾词也把书名号留在作品名两侧。",
      ...(input.forumName ? ["这份稿件只面向目标贴吧。按吧名提示选择相关的关键词和分享角度，避免套用通用开场。吧名是背景信息，不需要写进帖子。"] : []),
      "正文第一次提到资源名时也加《》。像在吧里跟人分享，用两到三小段写清楚这份资源具体有什么、有哪些格式，以及原资料提到的作者、文件或合集内容。材料充分时写约 90–180 字，信息少时写完整的几句。",
      "给定关键词主要用于标题。正文用日常说法，长搜索词可以拆开，不必逐字塞进正文。正文不复述标题串，不解释为什么选了关键词。",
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
      summary: redact(input.summary).slice(0, 2400),
      keywords,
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
  const name = namedWork ?? result.resourceName.replace(/^《([^》]+)》$/u, "$1");
  const quoted = `《${name}》`;
  if (
    /[《》\r\n]/u.test(name) ||
    quoted.length > 30 ||
    !sourceTitles.some((source) => containsKeyword(source, name))
  )
    throw new AppError("TIEBA_REPOST_AI_NAME", "未能确认 30 字内可用的资源名，请检查资源标题后重试。");

  const bareName = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const nameOrQuotedText = new RegExp(`《[^》\\n]+》|${bareName}`, "giu");
  const quoteName = (text: string) =>
    text.replace(nameOrQuotedText, (match) => match.startsWith("《") ? match : quoted);
  let body = quoteName(conversationalBody(result.body));
  if (!body)
    throw new AppError(
      "TIEBA_REPOST_AI_COPY",
      "AI 没有写出可用的正文，请补充资源说明或重试优化。",
    );
  if (!body.includes(quoted)) body = `${quoted}\n\n${body}`;
  if (body.length < 75) {
    const sources = [input.summary, input.body, ...resources.map(({ summary }) => summary)];
    const compared = (text: string) =>
      text.replace(/[\p{P}\s]+/gu, "").normalize("NFKC").toLowerCase();
    const extra: string[] = [];
    for (const sentence of conversationalBody(redact(sources.join("\n")))
      .match(/[^。！？\n]+[。！？]?/gu) ?? []) {
      const detail = quoteName(sentence.trim());
      if (
        detail.length >= 12 && detail.length <= 100 &&
        !omittedValue.test(detail) &&
        !compared([body, ...extra].join("")).includes(compared(detail))
      ) extra.push(detail);
      if (extra.length === 2) break;
    }
    if (extra.length) body += `\n\n${extra.join("\n")}`;
  }

  const suggestion = quoteName(result.title);
  const suffix = suggestion.startsWith(quoted) ? suggestion.slice(quoted.length).trim() : "";
  const namePrefix = new RegExp(`^(?:《${bareName}》|${bareName})\\s*`, "iu");
  const titleWord = (keyword: string) => keyword.replace(namePrefix, "").trim();
  const includesTitleKeyword = (title: string) =>
    !titleKeywords.length || titleKeywords.some((keyword) => {
      const word = titleWord(keyword);
      return !word || containsKeyword(title, word);
    });
  const appendTitleWords = (base: string, words: string[]) => {
    let title = base;
    for (const keyword of words) {
      const word = titleWord(keyword);
      if (word && !containsKeyword(title, word) && title.length + word.length + 1 <= 30)
        title += ` ${word}`;
    }
    return title;
  };
  const keywordsInOrder = [...newKeywords, ...titleKeywords];
  const forumTitle = input.forumName && suffix && quoted.length + suffix.length < 30
    ? appendTitleWords(`${quoted} ${suffix}`, keywordsInOrder)
    : "";
  const title = forumTitle && includesTitleKeyword(forumTitle)
    ? forumTitle
    : appendTitleWords(quoted, [...keywordsInOrder, ...suffix.split(/[\s、，,·｜|]+/u)]);
  const issue = tiebaResourcePostLengthIssue(title, body, true);
  if (issue) throw new AppError("TIEBA_REPOST_AI_LENGTH", issue);
  if (!includesTitleKeyword(title))
    throw new AppError(
      "TIEBA_REPOST_AI_KEYWORDS",
      "AI 标题未纳入资源关键词，请重试优化。",
    );
  return { title, body };
}
