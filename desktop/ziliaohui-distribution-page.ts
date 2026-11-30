import type { DistributionManualReceiptState, DistributionSubmissionItem } from "../shared/distribution";
import { normalizeResourceCategory } from "../shared/resource-categories";
import { withoutCode } from "./distribution-channel-page";

const categories: Record<string, string> = {
  影视: "video",
  学习与考试: "study",
  图书文献: "ebook",
  音乐音频: "audio",
  "AI 与自动化": "software",
  技术开发: "course",
  软件与办公: "software",
  求职与运营: "office",
  创作素材: "design",
  游戏与互动: "game",
  键盘皮肤: "design",
};

type Draft = { title: string; category: string; link: string; code: string; provider: string };
type ReceiptObserver = {
  next(): Promise<DistributionManualReceiptState | null>;
  stop(): void;
};

export function ziliaohuiFields(item: DistributionSubmissionItem): Draft {
  return {
    title: item.title.trim().slice(0, 80).trimEnd(),
    category: categories[normalizeResourceCategory(item.category, item.title)] ?? "pack",
    link: withoutCode(item.link),
    code: item.code,
    provider: item.provider === "aliyun" ? "ali" : item.provider,
  };
}

function ziliaohuiPage(draft: Draft) {
  if (location.origin !== "https://ziliao.popc.top" || location.hash !== "#/publish")
    return { status: "unavailable", message: "请打开资源荟的发布资料页。" };
  const form = document.querySelector<HTMLFormElement>("#publishForm");
  const title = form?.querySelector<HTMLInputElement>('input[name="title"]');
  const category = form?.querySelector<HTMLSelectElement>("#publishCat");
  const provider = form?.querySelector<HTMLSelectElement>('select[name="panType"]');
  const links = form?.querySelectorAll<HTMLInputElement>("input.lk-url");
  const code = form?.querySelector<HTMLInputElement>("input.lk-code");
  const button = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const link = links?.[0];
  if (!form || !title || !category || !provider || !link || !code || !button ||
      !form.getClientRects().length || button.textContent?.trim() !== "立即发布")
    return { status: "working" };
  if (links.length !== 1)
    return { status: "unavailable", message: "官网表单已有多个链接，请先处理当前草稿。" };
  if (!draft.title || ![...category.options].some((option) => option.value === draft.category) ||
      ![...provider.options].some((option) => option.value === draft.provider))
    return { status: "unavailable", message: "资源的标题或分类无法填入官网，请核对后再试。" };

  if ((title.value.trim() && title.value.trim() !== draft.title) ||
      (link.value.trim() && link.value.trim() !== draft.link) ||
      (code.value.trim() && code.value.trim() !== draft.code))
    return { status: "unavailable", message: "官网还有另一份草稿，已保留当前内容。" };
  const toast = document.getElementById("toast");
  if (!toast) return { status: "working" };
  const world = globalThis as typeof globalThis & { panxuZiliaohuiReceipts?: ReceiptObserver };
  world.panxuZiliaohuiReceipts?.stop();
  const queue: DistributionManualReceiptState[] = [];
  let waiting: ((value: DistributionManualReceiptState | null) => void) | undefined;
  let started = false;
  let stopped = false;
  function emit(value: DistributionManualReceiptState) {
    if (!waiting) {
      queue.push(value);
      return;
    }
    const deliver = waiting;
    waiting = undefined;
    deliver(value);
  }
  const observer = new MutationObserver(() => {
    const message = toast.textContent?.trim() ?? "";
    if (!started || !toast.classList.contains("show") || !toast.classList.contains("ok") ||
        !/^资料发布成功[。！!]?$/.test(message)) return;
    emit({ complete: true, results: [{ link: draft.link, status: "accepted", message }] });
    stop();
  });
  const submitted = (event: SubmitEvent) => {
    if (!event.isTrusted || event.submitter !== button || started ||
        link.value.trim() !== draft.link || code.value.trim() !== draft.code ||
        form.querySelectorAll("input.lk-url").length !== 1 ||
        [...document.querySelectorAll("button")].some((candidate) =>
          candidate.getClientRects().length && /^登录\s*\/\s*注册$/.test(candidate.textContent?.trim() ?? ""),
        )) return;
    started = true;
    emit({ complete: false, results: [] });
  };
  const stop = () => {
    stopped = true;
    form.removeEventListener("submit", submitted, true);
    observer.disconnect();
    waiting?.(null);
    waiting = undefined;
  };
  observer.observe(toast, {
    childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class"],
  });
  form.addEventListener("submit", submitted, true);
  world.panxuZiliaohuiReceipts = {
    next: () => {
      const pending = queue.shift();
      if (pending || stopped) return Promise.resolve(pending ?? null);
      return new Promise((resolve) => { waiting = resolve; });
    },
    stop,
  };
  for (const [field, value] of [
    [title, draft.title], [category, draft.category], [provider, draft.provider],
    [link, draft.link], [code, draft.code],
  ] as const) {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { status: "ready" };
}

export function ziliaohuiPageScript(item: DistributionSubmissionItem) {
  return `(${ziliaohuiPage.toString()})(${JSON.stringify(ziliaohuiFields(item))})`;
}
