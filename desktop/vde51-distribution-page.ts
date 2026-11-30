import type { DistributionSubmissionItem } from "../shared/distribution";
import { normalizeResourceCategory } from "../shared/resource-categories";

const forumCategories = {
  影视: "1",
  音乐: "2",
  图片: "3",
  书籍: "4",
  软件: "5",
  游戏: "6",
  动漫: "7",
  学习: "8",
  其他: "9",
  纪录片: "22",
  综艺: "23",
};
type ForumCategory = keyof typeof forumCategories;
const categoryMap: Record<string, ForumCategory> = {
  音乐音频: "音乐",
  创作素材: "图片",
  图书文献: "书籍",
  软件与办公: "软件",
  游戏与互动: "游戏",
  学习与考试: "学习",
  "AI 与自动化": "学习",
  技术开发: "学习",
  求职与运营: "学习",
};

export function vde51Draft(item: DistributionSubmissionItem) {
  const name = item.title.replace(/\s+/gu, " ").trim();
  const title = [...name].slice(0, 80).join("").trimEnd();
  const localCategory = normalizeResourceCategory(item.category, title);
  let category = Object.hasOwn(categoryMap, localCategory) ? categoryMap[localCategory] : undefined;
  if (!category && Object.hasOwn(forumCategories, localCategory))
    category = localCategory as ForumCategory;
  if (category === "影视") {
    if (/纪录片|纪实片/u.test(title)) category = "纪录片";
    else if (/综艺/u.test(title)) category = "综艺";
    else if (/动漫|动画片|番剧/u.test(title)) category = "动漫";
  }
  category ??= "其他";
  const description = item.description?.trim().replace(/\r\n?/g, "\n").slice(0, 2000)
    || `资源名称：${name}\n资源分类：${category}`;
  return {
    title,
    content: `${description}\n\n夸克网盘分享\n${item.link}`,
    tags: [
      { name: category, id: forumCategories[category] },
      { name: "夸克网盘", id: "12" },
    ],
  };
}

type Draft = ReturnType<typeof vde51Draft>;
type Action = "inspect" | "fill" | "click" | "lock";

async function vde51Page(action: Action, draft?: Draft) {
  const unavailable = (message: string) => ({ status: "unavailable", message });
  const ready = { status: "ready" };
  const visible = (node?: Element | null): node is Element =>
    !!node && node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== "hidden";
  const control = <T extends HTMLElement>(selector: string) =>
    [...document.querySelectorAll<T>(selector)].find(visible);
  const until = async <T>(read: () => T | undefined) => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const result = read();
      if (result !== undefined) return result;
      await new Promise<void>((resolve) => setTimeout(resolve, 125));
    }
  };

  if (
    window !== window.top || location.protocol !== "https:" || location.port ||
    !["51vde.com", "www.51vde.com"].includes(location.hostname)
  )
    return unavailable("请返回 51 影源网官网。");
  if (control(".LogInModal, #header-secondary .item-logIn"))
    return { status: "login_required", message: "请在 51 影源网登录，然后返回盘序继续。" };
  if (!["/", "/all"].includes(location.pathname))
    return unavailable("请返回 51 影源网首页发帖。");

  const composer = ".ComposerBody--discussion";
  const titleField = () => control<HTMLInputElement>(`${composer} .ComposerBody-header input.FormControl`);
  const contentField = () => control<HTMLTextAreaElement>(`${composer} textarea.TextEditor-editor`);
  const submit = () => control<HTMLButtonElement>(`${composer} .TextEditor-controls .item-submit button`);
  const start = control<HTMLButtonElement>("button.IndexPage-newDiscussion");
  if (action === "inspect") {
    if (start?.disabled)
      return { status: "verification_required", message: "当前账号无法发帖，请在官网核对发帖权限。" };
    return start || titleField() ? ready : unavailable("51 影源网发帖入口尚未加载。");
  }
  if (!draft || [...draft.title].length < 3)
    return unavailable("缺少符合要求的发帖标题。");

  if (action === "fill" && !titleField()) {
    if (!start || start.disabled || control("#composer .ComposerBody, .Modal"))
      return unavailable("请先处理官网已有的对话框或草稿。");
    start.click();
  }
  const editor = () => {
    const title = titleField(), content = contentField(), button = submit();
    if (title && content && button) return { title, content, button };
  };
  const fields = action === "fill" ? await until(editor) : editor();
  if (!fields) return unavailable("51 影源网的发帖编辑器尚未加载。");
  const { title, content, button } = fields;
  const expectedTags = draft.tags.map(({ name }) => name);
  const chosenTags = () => [...document.querySelectorAll(`${composer} .DiscussionComposer-changeTags .TagLabel-name`)]
    .filter(visible).map((node) => node.textContent?.trim() ?? "");
  const tagsMatch = () => {
    const selected = chosenTags();
    return selected.length === expectedTags.length && expectedTags.every((name) => selected.includes(name));
  };
  if (action === "click" || action === "lock") {
    if (title.value !== draft.title || content.value !== draft.content || !tagsMatch())
      return unavailable("官网表单与这条待分发资源不一致。");
    if (action === "lock") {
      title.readOnly = content.readOnly = button.disabled = true;
      content.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey))
          event.stopImmediatePropagation();
      }, true);
      return ready;
    }
    if (button.disabled || !/^(发布|Post Discussion)$/u.test(button.textContent?.trim() ?? ""))
      return unavailable("官网发布按钮尚未就绪。");
    button.click();
    return ready;
  }

  if (
    (title.value && title.value !== draft.title) ||
    (content.value && content.value !== draft.content) ||
    chosenTags().some((name) => !expectedTags.includes(name)) ||
    control(".Modal")
  )
    return unavailable("官网编辑器已有草稿，请先处理。");
  if (!tagsMatch()) {
    const picker = await until(() => control<HTMLElement>(
      `${composer} .DiscussionComposer-changeTags:not(.disabled)`,
    ));
    if (!picker) return unavailable("官网分类选择器尚未加载。");
    picker.click();
    for (const tag of draft.tags) {
      const option = await until(() => control<HTMLElement>(
        `.TagSelectionModal .TagSelectionModal-list li[data-index="${tag.id}"]`,
      ));
      if (option?.querySelector(".SelectTagListItem-name")?.textContent?.trim() !== tag.name)
        return unavailable(`当前账号无法选择官网分类或标签 ${tag.name}。`);
      if (!option.classList.contains("selected")) option.click();
    }
    const confirm = await until(() => control<HTMLButtonElement>(
      '.TagSelectionModal .TagSelectionModal-form-submit button[type="submit"]:not(:disabled)',
    ));
    if (!confirm) return unavailable("官网分类尚未确认。");
    confirm.click();
    if (!await until(() => tagsMatch() ? true : undefined))
      return unavailable("官网分类与本条资源不一致。");
  }
  for (const [input, value] of [[title, draft.title], [content, draft.content]] as const) {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return ready;
}

export function vde51PageScript(action: Action, draft?: Draft) {
  return `(${vde51Page.toString()})(${JSON.stringify(action)},${JSON.stringify(draft)})`;
}
