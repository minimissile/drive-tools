import type {
  DistributionPlatformId,
  DistributionSubmissionItem,
  DistributionSubmissionMode,
} from "../shared/distribution";
import { qqqCategory } from "../shared/distribution-qqq-categories";
export const qqqConfirmation =
  /^确认提交投稿吗[？?]请确保分享内容中不含任何广告。/;

function qqqBackgroundDialogs(
  host: string,
  binding: string,
  confirmation: string,
) {
  if (
    window !== window.top ||
    location.protocol !== "https:" ||
    location.hostname.replace(/^www\./, "") !== host ||
    location.pathname !== "/contribute.php"
  )
    return;
  const page = window as unknown as Record<string, unknown>;
  const restoreKey = `${binding}Restore`;
  const send = page[binding];
  if (typeof send !== "function" || page[restoreKey]) return;
  const original = {
    confirm: window.confirm,
    alert: window.alert,
    prompt: window.prompt,
  };
  const expected = new RegExp(confirmation);
  window.confirm = (message) => {
    if (expected.test(String(message))) return true;
    send(JSON.stringify({ kind: "unexpected" }));
    return false;
  };
  window.alert = (message) => {
    send(JSON.stringify({ kind: "alert", message: String(message ?? "") }));
  };
  window.prompt = () => {
    send(JSON.stringify({ kind: "unexpected" }));
    return null;
  };
  page[restoreKey] = () => {
    Object.assign(window, original);
    delete page[restoreKey];
  };
}

export function qqqBackgroundDialogScript(host: string, binding: string) {
  return `(${qqqBackgroundDialogs.toString()})(${JSON.stringify(host.replace(/^www\./, ""))},${JSON.stringify(binding)},${JSON.stringify(qqqConfirmation.source)})`;
}

const diskImportForm = {
  path: "/submit",
  link: "form textarea",
  label: /提交资源|提交中/,
} as const;

const parsedUploadForm = {
  path: "/",
  hash: "#/main/submitResource",
  link: ".submit-page textarea",
  button: ".submit-page .button-wrap button",
  label: /^解析资源$/,
} as const;

export const usesParsedUpload = (id: DistributionPlatformId) =>
  id === "dashengpan" || id === "yubaipan";

const forms = {
  free4share: {
    path: "/submissions/new",
    link: ".submission-link-row .submission-link-url input",
    title: ".submission-title-field input",
    description: ".submission-description-input textarea",
    code: '.submission-link-row input[placeholder="不建议设置提取码！"]',
    tag: ".submission-custom-tags-field input",
    button: ".submission-editor-aside button",
    label: /^投稿$/,
  },
  dashengpan: parsedUploadForm,
  yubaipan: parsedUploadForm,
  pansoo97: {
    path: "/submit",
    link: 'textarea[placeholder*="单次最多支持提交"]',
    label: /提交资源|提交链接|提交中/,
  },
  iwangpan: diskImportForm,
  melost: diskImportForm,
  hunhepan: {
    path: "/submit",
    link: 'textarea[placeholder^="输入分享链接"]',
    label: /^(?:提交|提交资源|(?:提交中|加载验证中)[.…。]*)$/,
  },
  qqq: {
    path: "/contribute.php",
    link: "#download_url",
    title: "#title",
    code: "#extract_code",
    category: "#category_id",
    tab: '.tab-nav-item[data-tab="single"]',
    label: /^提交投稿$/,
  },
  cuppaso: {
    path: "/contribute",
    link: "#submit_url_content",
    label: /提交投稿/,
  },
  autopan: {
    path: "/",
    link: "#submission-url",
    title: "#submission-title",
    code: "#submission-password",
    label: /提交分享/,
  },
  wangpansousuo: {
    path: "/share",
    link: "#url",
    title: "#title",
    code: "#password",
    pan: "#panType",
    category: "#category",
    label: /提交审核/,
  },
} as const;
const qqqBatchForm = {
  path: forms.qqq.path,
  link: "#batch_content",
  category: "#batch_category_id",
  tab: '.tab-nav-item[data-tab="batch"]',
  label: /^批量提交投稿$/,
} as const;
type ChannelForm = (typeof forms)[keyof typeof forms] | typeof qqqBatchForm;
type FormFields = {
  link: string;
  title: string;
  code: string;
  pan: string;
  category: string;
  description?: string;
};

function channelPage(
  action:
    | "inspect"
    | "fill"
    | "fillForManualSubmission"
    | "click"
    | "lock"
    | "inspectLock"
    | "inspectManualSubmission",
  definition: {
    path: string;
    hash?: string;
    link: string;
    label: string;
    button?: string;
    title?: string;
    description?: string;
    code?: string;
    tag?: string;
    pan?: string;
    category?: string;
    tab?: string;
  },
  host: string,
  fields: FormFields,
) {
  const unavailable = (message: string) => ({ status: "unavailable", message });
  const visible = (element?: Element | null): element is Element =>
    !!element &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden";
  const body = document.body?.innerText ?? "";
  if (
    location.protocol !== "https:" ||
    location.hostname.replace(/^www\./, "") !== host
  )
    return unavailable("请返回当前平台的官网投稿页。");
  if (
    /\/login(?:[/.?]|$)|loginPage/i.test(location.href) ||
    /请先登录后提交|登录后才能提交|登录后即可投稿|请先\s*登录\s*后提交资源/.test(
      body,
    )
  )
    return {
      status: "login_required",
      message: "请在官网登录后返回投稿页，再更新链接。",
    };
  if (
    location.pathname !== definition.path ||
    (definition.hash && location.hash.split("?")[0] !== definition.hash)
  )
    return unavailable("请在官网打开资源投稿页。");
  const inputs = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      definition.link,
    ),
  ];
  if (
    definition.tab &&
    (action === "inspect" || action === "fill") &&
    !inputs.some(visible)
  ) {
    const activeDraft = document.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement
    >(
      ".tab-content.active input[type='text'], .tab-content.active input[type='url'], .tab-content.active textarea",
    );
    if ([...activeDraft].some((element) => element.value.trim()))
      return unavailable("官网表单已有内容，请先处理，盘序会保留现有内容。");
    document.querySelector<HTMLElement>(definition.tab)?.click();
  }
  const candidates =
    definition.tab && action === "lock" ? inputs : inputs.filter(visible);
  const input = candidates.length === 1 ? candidates[0] : undefined;
  const label = new RegExp(definition.label);
  const hunhepan = host === "hunhepan.com";
  const buttons = hunhepan
    ? [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
        visible,
      )
    : [];
  const disabledWithLabel = (label: string) =>
    buttons.some(
      (button) => button.disabled && button.textContent?.trim() === label,
    );
  if (disabledWithLabel("请先登录"))
    return {
      status: "login_required",
      message: "请在官网登录后返回投稿页，再更新链接。",
    };
  if (disabledWithLabel("需要验证邮箱"))
    return {
      status: "verification_required",
      message: "请在混合盘个人中心验证邮箱，再返回投稿页更新链接。",
    };
  const button =
    (definition.button
      ? [...document.querySelectorAll<HTMLButtonElement>(definition.button)]
          .filter(visible)
          .find((button) => label.test(button.textContent?.trim() ?? ""))
      : undefined) ??
    input
      ?.closest("form")
      ?.querySelector<HTMLButtonElement>('button[type="submit"]') ??
    buttons.find((button) => label.test(button.textContent?.trim() ?? ""));
  if (disabledWithLabel("提交受限"))
    return unavailable("官网暂时限制投稿，请在官网查看原因。");
  if (!input || !button || !label.test(button.textContent?.trim() ?? ""))
    return unavailable("官网投稿表单尚未就绪。");
  if (action === "inspectLock")
    return input.readOnly && input.dataset.panxuDistributionLocked === "true"
      ? { status: "ready" }
      : unavailable("官网表单可编辑。");
  if (action === "inspectManualSubmission")
    return input.dataset.panxuManualSubmissionConfirmed === "true"
      ? { status: "ready" }
      : unavailable("还未在官网点击提交。");
  if (action === "lock") {
    const form = input.closest("form");
    if (!form && !hunhepan && !definition.tag)
      return unavailable("未找到本批使用的官网表单。");
    (form ?? button).addEventListener(
      form ? "submit" : "click",
      (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
    input.readOnly = true;
    input.dataset.panxuDistributionLocked = "true";
    button.disabled = true;
    return { status: "ready" };
  }
  type FieldControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const optional = [
    [definition.title, fields.title],
    [definition.description, fields.description],
    [definition.code, fields.code],
    [definition.pan, fields.pan],
  ]
    .filter(([selector]) => !!selector)
    .map(([selector, value]) => {
      const element =
        input
          .closest("form")
          ?.querySelector<FieldControl>(selector!) ??
        document.querySelector<FieldControl>(selector!);
      const max =
        element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
          ? element.maxLength
          : -1;
      return {
        element,
        value: max > 0 ? (value ?? "").slice(0, max) : (value ?? ""),
      };
    });
  const category = definition.category
    ? input
        .closest("form")
        ?.querySelector<HTMLSelectElement>(definition.category)
    : undefined;
  if (definition.category && !visible(category))
    return unavailable("未找到官网分类字段。");
  if (optional.some(({ element }) => !visible(element)))
    return unavailable("未找到官网投稿所需字段。");
  const tagInput = definition.tag
    ? document.querySelector<HTMLInputElement>(definition.tag)
    : null;
  if (definition.tag && (!visible(tagInput) || tagInput?.disabled))
    return unavailable("未找到官网的分类和标签字段。");
  const hasDraft =
    input.value.trim() ||
    (definition.tag && (
      optional.some(({ element }) => !!element?.value.trim()) ||
      tagInput?.value.trim() ||
      !!document.querySelector(
        '.submission-custom-tags-field .ant-select-selection-item, .submission-category-option[aria-pressed="true"]',
      )
    ));
  if (action === "inspect")
    return hasDraft
      ? unavailable("官网表单已有内容，请先处理，盘序会保留现有内容。")
      : { status: "ready", message: "官网投稿表单已就绪。" };
  if (category) {
    const options = [...category.options].filter((option) => !option.disabled);
    const label = (option: HTMLOptionElement) => option.label.trim();
    const value = (
      options.find((option) => label(option) === fields.category) ??
      options.find((option) => ["其他", "其它"].includes(label(option)))
    )?.value;
    if (!value) return unavailable("官网缺少可用的资源分类。");
    optional.push({ element: category, value });
  }
  if (action === "click") {
    if (
      input.value !== fields.link ||
      button.disabled ||
      optional.some(({ element, value }) => element?.value !== value)
    )
      return unavailable("官网投稿内容已变化或按钮尚未就绪。");
    button.click();
    return { status: "ready" };
  }
  if (
    input.disabled ||
    input.readOnly ||
    hasDraft ||
    optional.some(
      ({ element, value }) =>
        !element ||
        element.disabled ||
        (element instanceof HTMLSelectElement &&
          ![...element.options].some((option) => option.value === value)) ||
        (element instanceof HTMLInputElement && element.value.trim()),
    )
  )
    return unavailable("官网表单已有内容、仍在处理或当前网盘类型不可用。");
  const fill = (
    element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    value: string,
  ) => {
    const type =
      element instanceof HTMLInputElement
        ? HTMLInputElement
        : element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement
          : HTMLSelectElement;
    Object.getOwnPropertyDescriptor(type.prototype, "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };
  for (const { element, value } of optional) fill(element!, value);
  fill(input, fields.link);
  if (tagInput) fill(tagInput, `${fields.category},`);
  if (action === "fillForManualSubmission") {
    input.readOnly = true;
    let submitted = false;
    button.addEventListener(
      "click",
      (event) => {
        if (event.isTrusted && !submitted && input.value === fields.link) {
          submitted = true;
          input.dataset.panxuManualSubmissionConfirmed = "true";
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  }
  return { status: "ready" };
}

export function channelForm(
  platformId: DistributionPlatformId,
  count = 1,
  mode: DistributionSubmissionMode = count > 1 ? "batch" : "single",
): ChannelForm | undefined {
  if (platformId === "qqq" && mode === "batch") return qqqBatchForm;
  return forms[platformId as keyof typeof forms];
}
export function withoutCode(link: string) {
  const url = new URL(link);
  url.searchParams.delete("pwd");
  url.searchParams.delete("code");
  return url.href;
}
export function parsedUploadRows(items: readonly DistributionSubmissionItem[]) {
  return items.map(({ link, code }) => ({ url: withoutCode(link), pwd: code }));
}

function parsedUploadPage(
  action: "upload" | "receipt" | "lock",
  expected: ReturnType<typeof parsedUploadRows>,
  host: string,
  hash: string,
) {
  const unavailable = (message: string) => ({ status: "unavailable", message });
  if (
    location.protocol !== "https:" ||
    location.hostname.replace(/^www\./, "") !== host ||
    location.port ||
    location.pathname !== "/" ||
    location.hash.split("?")[0] !== hash
  ) return unavailable("请返回当前平台的官网投稿页。");
  const rows = [
    ...document.querySelectorAll(".submit-page .el-table__body tbody tr"),
  ].map((row) => [...row.querySelectorAll("td")].map((cell) =>
    cell.textContent?.trim() ?? "",
  ));
  if (
    rows.length !== expected.length ||
    rows.some(([url, pwd], index) =>
      url !== expected[index].url || pwd !== expected[index].pwd,
    )
  )
    return unavailable("官网解析出的链接或提取码与本批不符。");
  const label = action === "receipt" ? "继续上传其他资源" : "立即上传";
  const button = [...document.querySelectorAll<HTMLButtonElement>(".submit-page .button-wrap button")]
    .find((candidate) => candidate.textContent?.trim() === label);
  if (!button || !button.getClientRects().length)
    return unavailable("官网的上传按钮未就绪。");
  if (action === "lock") {
    button.disabled = true;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    return { status: "ready" };
  }
  if (button.disabled) return unavailable("官网的上传按钮未就绪。");
  if (action === "receipt") return { status: "ready", messages: rows.map((row) => row[2] ?? "") };
  button.click();
  return { status: "ready" };
}

export function parsedUploadScript(
  host: string,
  items: readonly DistributionSubmissionItem[],
  action: Parameters<typeof parsedUploadPage>[0] = "upload",
) {
  return `(${parsedUploadPage.toString()})(${JSON.stringify(action)},${JSON.stringify(parsedUploadRows(items))},${JSON.stringify(host.replace(/^www\./, ""))},${JSON.stringify(parsedUploadForm.hash)})`;
}

export const channelPan = (provider: string) =>
  provider === "cmcc" ? "mobile" : provider;
export function channelFields(
  platformId: DistributionPlatformId,
  text: string,
  items: readonly DistributionSubmissionItem[],
  mode: DistributionSubmissionMode = items.length > 1 ? "batch" : "single",
): FormFields {
  const item = items[0];
  const separateCode = ["qqq", "autopan", "wangpansousuo", "free4share"].includes(platformId);
  const free4share = platformId === "free4share";
  const category = item?.category.trim() || "其他";
  const tag = category === "未分类"
    ? "其他"
    : category.replace(/[,，|｜]/g, " ").trim().slice(0, 32).trimEnd() || "其他";
  return {
    link:
      platformId === "qqq" && mode === "batch"
        ? items
            .map(({ title, link, code }) =>
              [
                title
                  .replace(/[\r\n]+/g, " ")
                  .trim()
                  .slice(0, 200),
                withoutCode(link),
                code,
              ]
                .filter(Boolean)
                .join("，"),
            )
            .join("\n")
        : usesParsedUpload(platformId)
          ? parsedUploadRows(items).map(({ url, pwd }) => pwd ? `${url},${pwd}` : url).join("\n")
        : separateCode && item
          ? withoutCode(item.link)
          : text,
    title: free4share
      ? (item?.title.trim() ?? "").slice(0, 200).trimEnd()
      : (item?.title ?? "").slice(0, 200),
    ...(free4share
      ? { description: item?.description?.trim().slice(0, 2000).trimEnd() ?? "" }
      : {}),
    code: free4share ? (item?.code ?? "").trim() : item?.code ?? "",
    pan: channelPan(item?.provider ?? ""),
    category:
      platformId === "qqq"
        ? qqqCategory(item?.category ?? "", item?.title)
        : free4share
          ? tag
          : category,
  };
}
export function channelPageScript(
  action: Parameters<typeof channelPage>[0],
  definition: ChannelForm,
  host: string,
  fields = channelFields("pansoo97", "", []),
) {
  return `(${channelPage.toString()})(${JSON.stringify(action)},${JSON.stringify({ ...definition, label: definition.label.source })},${JSON.stringify(host.replace(/^www\./, ""))},${JSON.stringify(fields)})`;
}

export interface ChannelPageReceiptState {
  message: string;
  formCleared: boolean;
}

function channelPageReceiptState(
  host: string,
  selector: string,
  notice: string,
): ChannelPageReceiptState {
  if (
    location.protocol !== "https:" ||
    ![host, `www.${host}`].includes(location.hostname) ||
    location.pathname !== "/submit"
  )
    return { message: "", formCleared: false };
  const expected = new RegExp(notice);
  const message = (document.body?.innerText ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => expected.test(line));
  const input = document.querySelector<HTMLTextAreaElement>(selector);
  return { message: message ?? "", formCleared: input?.value.trim() === "" };
}

export function channelPageReceiptStateScript(
  platformId: DistributionPlatformId,
) {
  const receipt: [string, string, RegExp] | undefined =
    platformId === "iwangpan" || platformId === "melost"
      ? [
          platformId === "iwangpan" ? "iwangpan.cc" : "melost.cn",
          diskImportForm.link,
          /^资源提交成功，后台正在处理中[.…。]*$/,
        ]
      : platformId === "hunhepan"
        ? [
            "hunhepan.com",
            forms.hunhepan.link,
            /^提交成功，请耐心等待[.!。…！]*$/,
          ]
        : undefined;
  if (!receipt) return;
  const [host, selector, notice] = receipt;
  return `(${channelPageReceiptState.toString()})(${JSON.stringify(host)},${JSON.stringify(selector)},${JSON.stringify(notice.source)})`;
}
