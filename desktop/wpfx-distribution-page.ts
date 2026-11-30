import type { DistributionSubmissionItem } from "../shared/distribution";

export function wpfxBatchData(items: readonly DistributionSubmissionItem[]) {
  const clean = (value: string, length: number) =>
    value.replace(/[|｜\s]+/gu, " ").trim().slice(0, length).trimEnd();
  return items.map(({ title, link, description }) =>
    [clean(title, 100) || "夸克网盘分享", link, clean(description ?? "", 1000)]
      .filter(Boolean).join(" | "),
  ).join("\n");
}

export function matchesWpfxBatch(postData: string, expected: string) {
  const [boundary, ...lines] = postData.replace(/\r\n/g, "\n").split("\n");
  if (!/^--[-\w]+$/.test(boundary)) return false;
  const fields = lines.join("\n").split(`\n${boundary}`);
  const get = (name: string) => {
    const prefix = `Content-Disposition: form-data; name="${name}"\n\n`;
    const matches = fields.map((field) => field.trimStart())
      .filter((field) => field.startsWith(prefix));
    return matches.length === 1 ? matches[0].slice(prefix.length) : undefined;
  };
  return get("batch_data") === expected && ["0", "1"].includes(get("skip_duplicates") ?? "");
}

type Action = "inspect" | "fill" | "click" | "skipDuplicates" | "lock";
export const wpfxSubmitPaths = ["/submit.html", "/pages/submit.php"];

function wpfxPage(action: Action, expected: string, submitPaths: string[]) {
  const unavailable = (message: string) => ({ status: "unavailable", message });
  const ready = { status: "ready", message: "官网批量投稿表单已就绪。" };
  const visible = (element?: Element | null): element is Element =>
    !!element && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden";
  if (
    window.top !== window || location.protocol !== "https:" || location.port ||
    !["wpfx.net", "www.wpfx.net"].includes(location.hostname)
  )
    return unavailable("请返回王牌分享官网投稿页。");
  if (["/login.html", "/pages/login.php"].includes(location.pathname) || visible(document.querySelector("#loginForm")))
    return { status: "login_required", message: "请在王牌分享官网登录，再继续分发。" };
  if (!submitPaths.includes(location.pathname))
    return unavailable("请回到王牌分享的投稿页。");

  const form = document.querySelector<HTMLFormElement>("#batchForm");
  const field = form?.querySelector<HTMLTextAreaElement>("textarea#batch_data[name='batch_data']");
  const button = form?.querySelector<HTMLButtonElement>("button[type='submit'], input[type='submit']");
  const toggle = document.querySelector<HTMLInputElement>("input#batchModeToggle");
  if (!form || !field || !button || !toggle || !form.querySelector("#skipDuplicates"))
    return unavailable("官网批量表单尚未加载。");
  const endpoint = new URL(form.action || location.href);
  if (endpoint.origin !== location.origin || !submitPaths.includes(endpoint.pathname) ||
    form.method.toLowerCase() !== "post")
    return unavailable("官网批量表单的提交地址已变化。");
  const hasSingleDraft = [...document.querySelectorAll<HTMLInputElement>("#submitForm #link, #submitForm #title")]
    .some((input) => input.value.trim());
  if (action === "inspect")
    return field.value.trim() || hasSingleDraft
      ? unavailable("官网表单已有草稿，请先处理。")
      : ready;
  if (action === "fill") {
    if (field.value.trim() || hasSingleDraft)
      return unavailable("官网表单已有草稿，请先处理。");
    if (!toggle.checked) toggle.click();
    if (!toggle.checked || !visible(field) || field.disabled || field.readOnly ||
      (field.maxLength > 0 && expected.length > field.maxLength))
      return unavailable("官网批量输入框无法容纳本批内容。");
    field.value = expected;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return ready;
  }
  if (field.value !== expected)
    return unavailable("官网批量表单内容已变化。");
  if (action === "skipDuplicates") {
    const modal = document.querySelector("#batchPrecheckModal");
    const skip = modal?.querySelector<HTMLInputElement>("#confirmSkipDupes");
    const confirm = modal?.querySelector<HTMLButtonElement>("#batchPrecheckConfirm");
    if (visible(modal) && skip?.checked && confirm && !confirm.disabled) confirm.click();
    return ready;
  }
  if (action === "lock") {
    field.readOnly = true;
    button.disabled = true;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    return ready;
  }
  if (!visible(field) || !visible(button) || button.disabled)
    return unavailable("官网导入按钮尚未就绪。");
  button.click();
  return ready;
}

export function wpfxPageScript(action: Action, expected = "") {
  return `(${wpfxPage.toString()})(${JSON.stringify(action)},${JSON.stringify(expected)},${JSON.stringify(wpfxSubmitPaths)})`;
}
