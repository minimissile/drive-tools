import { z } from "zod";
import type { AiService } from "../ai";
import {
  defaultResourceCategories,
  pendingResourceCategory,
} from "../../shared/resource-categories";

export const telegramAiPhase = "telegram_resource_category";

const categories = defaultResourceCategories.filter(
  (item) => item !== pendingResourceCategory,
);
const directCategories: [string, RegExp][] = [
  ["音乐音频", /有声书|有声剧|有声读物|广播剧|专辑|无损音乐/],
  ["影视", /(?:国|日|韩|美|英|泰|港|台|短|电视)剧|电影|纪录片|内封.{0,4}字幕/],
  ["图书文献", /电子书|电子杂志|漫画合集|epub/i],
  ["学习与考试", /真题|备考|题库|考研|高考/],
  ["游戏与互动", /单机游戏|游戏安装包|游戏合集/],
  ["创作素材", /素材模板|剪辑素材|设计素材/],
  [
    "擦边",
    /^(?!.*(?:教程|课程|提示词|插件|变现)).*(?:擦边(?:视频|写真|合集)|美女(?:写真|街拍|热舞|图集|视频合集)|美女主播热舞)/,
  ],
];

export function knownTelegramCategory(title: string, tags: string[]) {
  const clues = `${title} ${tags.join(" ")}`;
  const matches = directCategories.filter(([, pattern]) => pattern.test(clues));
  return matches.length === 1 ? matches[0][0] : null;
}

export function classifyTelegramTitles(
  ai: Pick<AiService, "resourceExport">,
  entries: { title: string; tags: string[] }[],
  beforeRequest: () => void,
): Promise<string[]> {
  const schema = z.object({
    c: z
      .array(z.number().int().min(0).max(categories.length))
      .length(entries.length),
  });
  const clues = entries.map(({ title, tags }) => [
    title.slice(0, 100),
    ...tags
      .filter((tag) => !/^(移动|移动云盘|网盘)$/.test(tag))
      .slice(0, 3)
      .map((tag) => tag.slice(0, 14)),
  ]);
  return ai
    .resourceExport(
      telegramAiPhase,
      schema,
      `按顺序为每条资源选一个分类编号。无法判断选0。${categories.map((name, index) => `${index + 1} ${name}`).join("，")}`,
      clues,
      [],
      {
        maxTokens: 96,
        timeoutMs: 20_000,
        disableReasoning: true,
        beforeRequest,
      },
    )
    .then(({ c }) =>
      c.map((index) => categories[index - 1] ?? pendingResourceCategory),
    );
}
