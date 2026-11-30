import type { DistributionLinkReceipt, DistributionSubmissionItem } from "../shared/distribution";

export type HaisouDraftState =
  | { status: "working"; action?: string }
  | { status: "ready" | "unavailable" | "login_required"; message: string };

export interface HaisouReceiptState {
  complete: boolean;
  results: DistributionLinkReceipt[];
}

function haisouLinkKey(value: string) {
  try {
    const url = new URL(value.trim());
    url.searchParams.delete("pwd");
    url.searchParams.delete("code");
    return url.href;
  } catch {
    return "";
  }
}

function haisouDraftPage(
  drafts: readonly Pick<DistributionSubmissionItem, "link" | "title" | "code">[],
  performed: readonly string[],
  resetCompleted: boolean,
  normalize: typeof haisouLinkKey,
): HaisouDraftState {
  const unavailable = (message: string) => ({ status: "unavailable" as const, message });
  const working = { status: "working" as const };
  const ready = { status: "ready" as const, message: "本批已编辑完成，请核对并点击官网「开始提交」。" };
  if (
    location.protocol !== "https:" ||
    !["haisou.cc", "www.haisou.cc"].includes(location.hostname) ||
    location.pathname !== "/submit"
  )
    return unavailable("请打开海搜的提交分享页。");
  if (document.body?.innerText.includes("登录后即可提交分享"))
    return { status: "login_required", message: "请在海搜窗口登录后再准备本批链接。" };
  const visible = (element: Element) =>
    element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const active = document.querySelector(".v-stepper-item--selected");
  const step = active?.textContent?.replace(/\s+/g, "");
  const scope = active?.closest(".v-stepper");
  if (!scope) return working;

  const buttons = [...scope.querySelectorAll("button")].filter(visible);
  const buttonText = (button: HTMLButtonElement) => button.textContent?.trim() ?? "";
  const click = (label: string, action: string): HaisouDraftState => {
    const candidates = buttons.filter((button) => !button.disabled && buttonText(button) === label);
    if (candidates.length !== 1 || performed.includes(action)) return working;
    candidates[0].click();
    return { status: "working", action };
  };
  const expected = new Map(drafts.map((draft) => [normalize(draft.link), draft]));
  const panel = scope.querySelector(".v-stepper-window-item.v-window-item--active") ?? scope;
  const rows = [...panel.querySelectorAll("tbody tr")].filter(visible);
  const exactBatch = (links: string[]) =>
    links.length === drafts.length &&
    new Set(links).size === drafts.length &&
    links.every((link) => expected.has(link));
  const fill = (input: HTMLInputElement | HTMLTextAreaElement, text: string) => {
    const proto = input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  if (step === "1提示") return click("下一步", "notice");
  if (step === "2输入") {
    const fields = [...scope.querySelectorAll("textarea")].filter(
      (input) => visible(input) && !input.readOnly && !input.disabled &&
        [...(input.labels ?? [])].some((label) => label.textContent?.trim() === "输入链接和提取码"),
    );
    if (fields.length !== 1) return working;
    const [input] = fields;
    const text = drafts.map(({ link }) => link).join("\n");
    if (input.value.trim() && input.value.replace(/\r\n/g, "\n").trim() !== text)
      return unavailable("官网已有另一批链接，请先处理当前表单。");
    if (input.maxLength > 0 && text.length > input.maxLength)
      return unavailable("本批链接超出官网输入框长度，请调低每批条数。");
    if (input.value !== text) {
      fill(input, text);
      return input.value === text ? working : unavailable("官网输入框没有保留链接。");
    }
    return click("识别", "recognize");
  }
  if (step === "3识别") {
    if (!rows.length) return working;
    const links = rows.map((row) => [...row.querySelectorAll("td")].map((cell) =>
      normalize(cell.textContent ?? ""),
    ).find(Boolean) ?? "");
    if (exactBatch(links)) return click("下一步", "review");
    const nextChoice = buttons.find((button) =>
      !button.disabled &&
      /^\d+$/.test(buttonText(button)) &&
      !button.classList.contains("v-btn--active") &&
      !performed.includes("choice:" + buttonText(button)),
    );
    if (!nextChoice)
      return unavailable("海搜的识别结果与本批链接不一致，已停在识别页供核对。");
    const action = "choice:" + buttonText(nextChoice);
    nextChoice.click();
    return { status: "working", action };
  }
  if (step === "4编辑") {
    const fields = rows.map((row) =>
      [...row.querySelectorAll<HTMLInputElement>('input[type="text"]')].filter(visible),
    ).filter((row) => row.length > 0);
    if (!fields.length) return working;
    if (fields.some((row) => row.length !== 3) ||
        !exactBatch(fields.map((row) => normalize(row[1].value))))
      return unavailable("官网正在编辑另一批链接，已保留当前表单。");
    for (const [, url, code] of fields) {
      const draft = expected.get(normalize(url.value))!;
      const parsed = new URL(url.value);
      const existingCode = code.value.trim() || parsed.searchParams.get("pwd") || parsed.searchParams.get("code");
      if (existingCode && existingCode !== draft.code)
        return unavailable("官网编辑页的提取码与资源库不一致，请核对。");
    }
    for (const [title, url, code] of fields) {
      const draft = expected.get(normalize(url.value))!;
      if (!title.value.trim() && draft.title.trim())
        fill(title, title.maxLength > 0 ? draft.title.slice(0, title.maxLength) : draft.title);
      if (!code.value.trim() && draft.code) fill(code, draft.code);
    }
    return buttons.some((button) => !button.disabled && buttonText(button) === "开始提交")
      ? ready
      : unavailable("官网编辑页还有字段需要处理，请核对后提交。");
  }
  if (step === "5提交") {
    if (!resetCompleted)
      return unavailable("请先确认官网本批提交结果，再准备下一批。");
    return click("提交更多", "reset");
  }
  return working;
}

function haisouReceiptPage(): HaisouReceiptState {
  const empty = { complete: false, results: [] };
  if (
    location.protocol !== "https:" ||
    !["haisou.cc", "www.haisou.cc"].includes(location.hostname) ||
    location.pathname !== "/submit"
  )
    return empty;
  const active = document.querySelector(".v-stepper-item--selected");
  const scope = active?.closest(".v-stepper");
  if (!scope || active?.textContent?.replace(/\s+/g, "") !== "5提交")
    return empty;
  const visible = (el: Element) => el.getClientRects().length > 0;
  const finished = [...scope.querySelectorAll("button")].some(
    (button) => visible(button) && !button.disabled && button.textContent?.trim() === "提交更多",
  );
  const panel = scope.querySelector(".v-stepper-window-item.v-window-item--active") ?? scope;
  const rows = [...panel.querySelectorAll("tbody tr")].filter(visible);
  const results: DistributionLinkReceipt[] = rows.flatMap((row) => {
    const cells = [...row.querySelectorAll("td")].map((cell) => cell.textContent?.trim() ?? "");
    const link = cells.find((cell) => /^https?:\/\/[^\s]+$/.test(cell));
    const message = cells.at(-1);
    if (!link || !message) return [];
    const status = /^提交成功，已加入队列[。！]?$/.test(message) ? "accepted" : "uncertain";
    return [{ link, status, message: message.slice(0, 240) }];
  });
  return { complete: finished && rows.length > 0 && rows.length === results.length, results };
}

type ReceiptObserver = {
  next(): Promise<HaisouReceiptState | null>;
  stop(): void;
};

function haisouReceiptObserver(
  links: string[],
  resetCompleted: boolean,
  read: typeof haisouReceiptPage,
  normalize: typeof haisouLinkKey,
) {
  const step = document.querySelector(".v-stepper-item--selected");
  if (!resetCompleted && step?.textContent?.replace(/\s+/g, "") === "5提交")
    return false;
  const world = globalThis as typeof globalThis & { panxuHaisouReceipts?: ReceiptObserver };
  world.panxuHaisouReceipts?.stop();
  const expected = new Set(links.map(normalize));
  const queue: HaisouReceiptState[] = [];
  let waiting: ((value: HaisouReceiptState | null) => void) | undefined;
  let started = false;
  let stopped = false;
  let last = "";

  function emit(value: HaisouReceiptState) {
    if (waiting) {
      const resolve = waiting;
      waiting = undefined;
      resolve(value);
    } else queue.push(value);
  }

  function inspect() {
    if (!started || stopped) return;
    const { complete, results } = read();
    const matching = results.filter(({ link, status }) =>
      expected.has(normalize(link)) && (complete || status === "accepted"),
    );
    if (!matching.length && !complete) return;
    const snapshot = { complete, results: matching };
    const signature = JSON.stringify(snapshot);
    if (signature !== last) {
      last = signature;
      emit(snapshot);
    }
    if (complete) stop();
  }

  function start(event: MouseEvent) {
    if (!event.isTrusted || started) return;
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (!button || button.textContent?.trim() !== "开始提交") return;
    const stepper = button.closest(".v-stepper");
    if (stepper?.querySelector(".v-stepper-item--selected")?.textContent?.replace(/\s+/g, "") !== "4编辑")
      return;
    const panel = stepper.querySelector(".v-stepper-window-item.v-window-item--active") ?? stepper;
    const fields = panel.querySelectorAll<HTMLInputElement>('tbody input[type="text"]');
    if (![...fields].some((field) => expected.has(normalize(field.value)))) return;
    started = true;
    emit({ complete: false, results: [] });
    queueMicrotask(inspect);
  }

  const observer = new MutationObserver(inspect);
  function stop() {
    stopped = true;
    observer.disconnect();
    document.removeEventListener("click", start, true);
    waiting?.(null);
    waiting = undefined;
  }
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "disabled"],
  });
  document.addEventListener("click", start, true);
  world.panxuHaisouReceipts = {
    next: () => {
      const snapshot = queue.shift();
      if (snapshot || stopped) return Promise.resolve(snapshot ?? null);
      return new Promise((resolve) => { waiting = resolve; });
    },
    stop,
  };
  return true;
}

export function haisouDraftScript(
  drafts: readonly Pick<DistributionSubmissionItem, "link" | "title" | "code">[],
  performed: readonly string[] = [],
  resetCompleted = false,
) {
  return `(${haisouDraftPage.toString()})(${JSON.stringify(drafts)},${JSON.stringify(performed)},${JSON.stringify(resetCompleted)},(${haisouLinkKey.toString()}))`;
}

export function haisouReceiptScript() {
  return `(${haisouReceiptPage.toString()})()`;
}

export function haisouReceiptObserverScript(links: string[], resetCompleted = false) {
  return `(${haisouReceiptObserver.toString()})(${JSON.stringify(links)},${resetCompleted},(${haisouReceiptPage.toString()}),(${haisouLinkKey.toString()}))`;
}
