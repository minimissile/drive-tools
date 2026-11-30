import {
  normalizeResourceCategory,
  pendingResourceCategory,
} from "./resource-categories";

export const qqqCategories = [
  "书籍",
  "电影",
  "剧集",
  "音乐",
  "软件",
  "文档",
  "教育",
  "素材",
  "源码",
  "游戏",
  "其他",
] as const;
type QqqCategory = (typeof qqqCategories)[number];
const officialCategories = new Set<string>(qqqCategories);

const directMapping = new Map<string, QqqCategory>([
  ["图书文献", "书籍"],
  ["学习与考试", "教育"],
  ["音乐音频", "音乐"],
  ["软件与办公", "软件"],
  ["创作素材", "素材"],
  ["键盘皮肤", "素材"],
  ["游戏与互动", "游戏"],
  ["数据档案", "文档"],
  ["擦边", "其他"],
]);

const contentRules = new Map<
  string,
  { types: readonly QqqCategory[]; fallback: QqqCategory }
>([
  ["影视", { types: ["电影", "剧集"], fallback: "其他" }],
  [
    "AI 与自动化",
    {
      types: ["源码", "软件", "教育", "书籍", "文档", "素材"],
      fallback: "其他",
    },
  ],
  [
    "技术开发",
    { types: ["源码", "软件", "教育", "书籍", "文档"], fallback: "其他" },
  ],
  [
    "求职与运营",
    { types: ["教育", "书籍", "文档", "素材", "软件"], fallback: "文档" },
  ],
  [
    "生活兴趣",
    {
      types: [
        "教育",
        "书籍",
        "文档",
        "电影",
        "剧集",
        "音乐",
        "素材",
        "游戏",
        "软件",
      ],
      fallback: "其他",
    },
  ],
]);

const tagTypes = new Map<string, QqqCategory>([
  ["影片", "电影"],
  ["院线电影", "电影"],
  ["电视剧", "剧集"],
  ["短剧", "剧集"],
  ["综艺", "剧集"],
  ["电子书", "书籍"],
  ["图书", "书籍"],
  ["专辑", "音乐"],
  ["原声带", "音乐"],
  ["课程", "教育"],
  ["教程", "教育"],
  ["源代码", "源码"],
  ["开源项目", "源码"],
  ["客户端", "软件"],
  ["插件", "软件"],
  ["表格", "文档"],
  ["简历模板", "文档"],
]);

const titleHints: Record<Exclude<QqqCategory, "其他">, RegExp> = {
  书籍: /电子书|图书|书籍|\bepub\b|\bmobi\b/i,
  电影: /电影|院线|影版/,
  剧集: /电视剧|剧集|短剧|综艺|剧版|第[\d一二三四五六七八九十]+季|全\s*\d+\s*集|\bS\d{1,2}E\d{1,3}\b/i,
  音乐: /音乐|歌曲|专辑|原声带|\bflac\b|\bmp3\b/i,
  软件: /软件|安装包|客户端|便携版|插件|\bapk\b/i,
  文档: /文档|表格|简历模板|汇报模板|\b(?:pptx?|docx?|xlsx?)\b/i,
  教育: /课程|教程|训练营|公开课|入门到精通/,
  素材: /素材|字体包|预设包|贴图包|音效包/,
  源码: /源码|源代码|代码仓库|脚本|\bSDK\b/i,
  游戏: /游戏|模拟器|游戏存档/,
};

function sourceCategory(value: string, title: string) {
  const category = normalizeResourceCategory(value, title);
  return !category ||
    category === pendingResourceCategory ||
    category === "其它"
    ? "其他"
    : category;
}

function readTags(value: string): string[] {
  try {
    const tags: unknown = JSON.parse(value);
    return Array.isArray(tags)
      ? tags.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

export function qqqCategory(
  value: string,
  title = "",
  tagsJson = "[]",
): QqqCategory {
  const category = sourceCategory(value, title);
  if (officialCategories.has(category)) return category as QqqCategory;
  const direct = directMapping.get(category);
  if (direct) return direct;
  const rule = contentRules.get(category);
  if (!rule) return "其他";

  const tags = readTags(tagsJson).map((tag) => {
    const name = tag.trim();
    if (officialCategories.has(name)) return name;
    return (
      tagTypes.get(name) ??
      directMapping.get(normalizeResourceCategory(name, title))
    );
  });
  const fromTags = rule.types.filter((type) => tags.includes(type));
  if (fromTags.length === 1) return fromTags[0];
  if (fromTags.length > 1) return rule.fallback;
  const fromTitle = rule.types.filter(
    (type) => type !== "其他" && titleHints[type].test(title),
  );
  return fromTitle.length === 1 ? fromTitle[0] : rule.fallback;
}

export function qqqBatchCategoryKey(
  value: string,
  title: string,
  tagsJson: string,
) {
  return JSON.stringify([
    sourceCategory(value, title),
    qqqCategory(value, title, tagsJson),
  ]);
}
