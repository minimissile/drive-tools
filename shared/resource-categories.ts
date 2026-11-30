export const pendingResourceCategory = "待分类";
export const defaultIntakeCategory = "软件与办公";

export const defaultResourceCategories = [
  "影视",
  "学习与考试",
  "图书文献",
  "音乐音频",
  "AI 与自动化",
  "技术开发",
  defaultIntakeCategory,
  "求职与运营",
  "创作素材",
  "游戏与互动",
  "键盘皮肤",
  "生活兴趣",
  "擦边",
  "数据档案",
  "其他",
  pendingResourceCategory,
];

export const resourceCategoryRenames = new Map<string, string>([
  ["影视资源", "影视"],
  ["学习", "学习与考试"],
  ["技能学习", "学习与考试"],
  ["学习资料", "学习与考试"],
  ["效率办公", defaultIntakeCategory],
  ["设计素材", "创作素材"],
  ["游戏", "游戏与互动"],
  ["未分类", pendingResourceCategory],
]);

export function normalizeResourceCategory(value: string, title = "") {
  const name = value.trim();
  if (name === "测试")
    return /问卷|二选一|测验|性格测试|原因测试|判定测试|问你\s*\d+\s*个问题/u.test(title)
      ? "游戏与互动"
      : pendingResourceCategory;
  return resourceCategoryRenames.get(name) ?? name;
}

export function resourceCategoryOptions(values: Iterable<string> = []) {
  const categories = new Set(defaultResourceCategories);
  categories.delete(pendingResourceCategory);
  for (const value of values) {
    const category = normalizeResourceCategory(value);
    if (category && category !== pendingResourceCategory) categories.add(category);
  }
  return [...categories, pendingResourceCategory];
}
