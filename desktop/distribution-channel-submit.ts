import type { BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { AppError } from "../core/errors";
import { distributionRequiresManualSubmission } from "../shared/distribution";
import type {
  DistributionLinkReceipt,
  DistributionPlatform,
  DistributionSubmissionItem,
  DistributionSubmissionMode,
  DistributionSubmitResult,
} from "../shared/distribution";
import {
  distributionFormScript,
  type DistributionFormState,
} from "./distribution-page";
import {
  channelFields,
  channelForm,
  channelPageReceiptStateScript,
  channelPageScript,
  type ChannelPageReceiptState,
  parsedUploadRows,
  parsedUploadScript,
  qqqBackgroundDialogScript,
  qqqConfirmation,
  usesParsedUpload,
  withoutCode,
} from "./distribution-channel-page";
import {
  channelReceipt,
  channelUnknown,
  parsedUploadReceipt,
  qqqNoticeReceipt,
} from "./distribution-channel-receipts";
import { vde51Draft, vde51PageScript } from "./vde51-distribution-page";
import { matchesWpfxBatch, wpfxBatchData, wpfxPageScript, wpfxSubmitPaths } from "./wpfx-distribution-page";

const paths = {
  vde51: "/api/discussions",
  free4share: "/api/submissions",
  dashengpan: "/api/v1/pan/submitResource",
  yubaipan: "/api/v1/pan/submitResource",
  pansoo97: "/api/submit_resources",
  iwangpan: "/v1/task/import_disk",
  melost: "/v1/task/import_disk",
  hunhepan: "/api/raw-disk/share-text",
  qqq: "/contribute.php",
  cuppaso: "/submit",
  autopan: "/api/submissions",
  wangpansousuo: "/api/share",
} as const;
const channelPaths = (platform: DistributionPlatform): string[] => {
  if (platform.id === "wpfx") return wpfxSubmitPaths;
  const path = paths[platform.id as keyof typeof paths];
  return [path];
};
const parsedUploadApiHost = "fc-resource-node-api.krzb.net";
type Request = {
  url: string;
  method: string;
  postData?: string;
  postDataEntries?: { bytes?: string }[];
};

function submissionPath(platform: DistributionPlatform, request: Request) {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  const host = platform.host.replace(/^www\./, "");
  const expected = channelPaths(platform);
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    (expected.includes(url.pathname) ||
      (platform.id === "iwangpan" && url.pathname === `/api${expected[0]}`)) &&
    (usesParsedUpload(platform.id)
      ? url.hostname === parsedUploadApiHost
      : [host, `www.${host}`].includes(url.hostname) ||
        (platform.id === "iwangpan" && url.hostname === `api.${host}`)) &&
    request.method === (platform.id === "cuppaso" ? "GET" : "POST")
  );
}

export function matchesChannelRequest(
  platform: DistributionPlatform,
  request: Request,
  items: readonly DistributionSubmissionItem[],
  mode: DistributionSubmissionMode = items.length > 1 ? "batch" : "single",
): string | undefined {
  if (!items.length || !submissionPath(platform, request)) return;
  if (platform.id === "cuppaso") {
    const link = new URL(request.url).searchParams.get("s");
    return items.find((item) => withoutCode(item.link) === link)?.link;
  }
  const text = request.postData ?? "";
  const normalized = (value: string) => value.replace(/\r\n/g, "\n").trim();
  const lines = items.map(({ link }) => link);
  if (platform.id === "wpfx")
    return matchesWpfxBatch(text, wpfxBatchData(items)) ? lines[0] : undefined;
  if (platform.id === "free4share") {
    if (items.length !== 1) return;
    // The official editor sends one JSON Blob named payload in its multipart request.
    const serialized =
      /\r?\nContent-Disposition: form-data; name="payload"; filename="blob"\r?\nContent-Type: application\/json\r?\n\r?\n([^\r\n]+)\r?\n--/i.exec(text)?.[1];
    if (!serialized) return;
    try {
      const payload = JSON.parse(serialized);
      const fields = channelFields(platform.id, "", items);
      const links = payload?.links;
      const tags = payload?.tags;
      if (
        payload?.action === "SUBMIT_REVIEW" &&
        payload.title === fields.title &&
        payload.description === fields.description &&
        payload.coverAction === "KEEP" &&
        Array.isArray(tags) &&
        tags.length === 1 &&
        tags[0] === fields.category &&
        Array.isArray(links) &&
        links.length === 1 &&
        links[0]?.url === fields.link &&
        (links[0]?.accessCode ?? "") === fields.code
      )
        return lines[0];
    } catch {}
    return;
  }
  if (platform.id === "qqq") {
    const fields = new URLSearchParams(text);
    if (mode === "batch") {
      const batch = fields.get("batch_content");
      const category = fields.get("batch_category_id") ?? "";
      return fields.get("submit_type") === "batch" &&
        /^[1-9]\d*$/.test(category) &&
        batch !== null &&
        normalized(batch) === channelFields("qqq", "", items, mode).link
        ? lines[0]
        : undefined;
    }
    if (lines.length !== 1 || fields.get("submit_type") === "batch") return;
    const link = withoutCode(lines[0]);
    const multipart = /name="download_url"\r?\n\r?\n([^\r\n]+)/.exec(text)?.[1];
    return (multipart ?? fields.get("download_url")) === link
      ? lines[0]
      : undefined;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return;
  }
  if (platform.id === "vde51") {
    if (items.length !== 1) return;
    const draft = vde51Draft(items[0]);
    const discussion = data?.data;
    const tags = discussion?.relationships?.tags?.data;
    if (
      discussion?.type === "discussions" &&
      discussion.attributes?.title === draft.title &&
      discussion.attributes?.content === draft.content &&
      Array.isArray(tags) &&
      tags.length === draft.tags.length &&
      draft.tags.every(({ id }) => tags.some(
        (tag) => tag?.type === "tags" && tag.id === id,
      ))
    )
      return lines[0];
    return;
  }
  if (usesParsedUpload(platform.id)) {
    const rows = data?.data;
    return Array.isArray(rows) && rows.length === items.length &&
      parsedUploadRows(items).every(({ url, pwd }, index) =>
        rows[index]?.url === url && rows[index]?.pwd === pwd,
      )
      ? lines[0]
      : undefined;
  }
  if (platform.id === "pansoo97")
    return Array.isArray(data?.urls) &&
      data.urls.length === lines.length &&
      data.urls.every(
        (row: unknown, index: number) =>
          (row as { url?: unknown })?.url === lines[index],
      )
      ? lines[0]
      : undefined;
  if (
    platform.id === "iwangpan" ||
    platform.id === "melost" ||
    platform.id === "hunhepan"
  )
    return typeof data?.text === "string" &&
      normalized(data.text) === lines.join("\n")
      ? lines[0]
      : undefined;
  return data?.url === withoutCode(lines[0]) ? lines[0] : undefined;
}

export async function submitChannelForm(
  window: BrowserWindow,
  platform: DistributionPlatform,
  text: string,
  items: readonly DistributionSubmissionItem[],
  beforeSubmit: () => Promise<void>,
  signal: AbortSignal,
  onWaiting: () => void,
  setDeadline: (timeout?: number) => void,
  keepWindow: () => boolean = () => false,
  mode?: DistributionSubmissionMode,
  background = false,
): Promise<DistributionSubmitResult> {
  const form = channelForm(platform.id, items.length, mode);
  const vde51 = platform.id === "vde51";
  const wpfx = platform.id === "wpfx";
  if ((!form && !vde51 && !wpfx) || !items.length)
    throw new AppError(
      "DISTRIBUTION_FORM_UNAVAILABLE",
      "缺少可投稿的资源资料。",
    );
  const fields = channelFields(platform.id, text, items, mode);
  const forumDraft = vde51 ? vde51Draft(items[0]) : undefined;
  const wpfxData = wpfx ? wpfxBatchData(items) : undefined;
  const pageScript = (action: Parameters<typeof channelPageScript>[0]) => {
    if (action === "fill" || action === "click" || action === "lock") {
      if (forumDraft) return vde51PageScript(action, forumDraft);
      if (wpfxData !== undefined) return wpfxPageScript(action, wpfxData);
    }
    return channelPageScript(action, form!, platform.host, fields);
  };
  const manual = distributionRequiresManualSubmission(platform);
  const qqq = platform.id === "qqq";
  const parsedUpload = usesParsedUpload(platform.id);
  const melost = platform.id === "melost";
  const uploadLinks = parsedUpload ? items.map(({ link }) => link) : undefined;
  const dialogBinding =
    qqq && background
      ? `panxuQqq${randomUUID().replaceAll("-", "")}`
      : undefined;
  const perLink = platform.id === "cuppaso";
  const checkpointOnRequest = qqq || parsedUpload || melost || perLink || vde51 || wpfx || platform.id === "free4share";
  const captureBeforeSend = manual || checkpointOnRequest;
  const pansoo97 = platform.id === "pansoo97";
  const pageReceiptScript = channelPageReceiptStateScript(platform.id);
  const responseLimit = pansoo97 ? 8 * 1024 * 1024 : 256_000;
  const debug = window.webContents.debugger;
  debug.attach("1.3");
  const requests = new Map<string, { link: string; status: number }>();
  const qqqContexts = new Set<number>();
  const results = new Map<string, DistributionLinkReceipt>();
  const claimedLinks = new Set<string>();
  let manualConfirmation: Promise<boolean> | undefined;
  let checkpoint: Promise<void> | undefined;
  let rateLimit: DistributionSubmitResult | undefined;
  let sent = false;
  let verification = false;
  let clickedQqq = false;
  let dialogScriptId: string | undefined;
  let done = false;
  let initialPageReceipt: ChannelPageReceiptState | undefined;
  let watchingPageReceipt = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: (value: DistributionSubmitResult) => void;
  let reject!: (error: unknown) => void;
  const receipt = new Promise<DistributionSubmitResult>((resolve, fail) => {
    finish = resolve;
    reject = fail;
  });
  void receipt.catch(() => {});
  const partial = (): DistributionSubmitResult => {
    if (rateLimit) return { ...rateLimit, results: [...results.values()] };
    return results.size
      ? {
          status: "per_link",
          message: "已收到逐条回执。",
          receipt: "",
          results: [...results.values()],
        }
      : channelUnknown();
  };
  const arm = () => {
    clearTimeout(timer);
    const timeout = wpfx ? 305_000 : 60_000;
    setDeadline(timeout + 5_000);
    timer = setTimeout(() => finish(partial()), timeout);
  };
  const waitForRequest = () => {
    clearTimeout(timer);
    setDeadline(65_000);
    timer = setTimeout(
      () =>
        reject(new AppError(
          "DISTRIBUTION_FORM_UNAVAILABLE",
          `${platform.name}官网未发出投稿请求，本批未提交。`,
        )),
      wpfx ? 35_000 : 12_000,
    );
  };
  const watchWpfxPrecheck = async () => {
    const script = wpfxPageScript("skipDuplicates", wpfxData);
    while (!done && !sent && !checkpoint && !window.isDestroyed()) {
      const state = await window.webContents.executeJavaScript(script);
      if (state.status !== "ready")
        throw new AppError("DISTRIBUTION_FORM_CHANGED", state.message);
      await wait(250);
    }
  };
  const watchPageReceipt = async (
    script: string,
    alreadyShowingSuccess: boolean,
  ) => {
    let freshNotice = !alreadyShowingSuccess;
    while (!done && !window.isDestroyed()) {
      const { message, formCleared }: ChannelPageReceiptState =
        await window.webContents.executeJavaScript(script);
      if (done) return;
      if (freshNotice && message && formCleared && (!melost || sent)) {
        finish({ status: "accepted", message, receipt: "" });
        return;
      }
      if (!message) freshNotice = true;
      if ((platform.id === "iwangpan" || melost) && !requests.size) {
        const state: DistributionFormState =
          await window.webContents.executeJavaScript(distributionFormScript());
        if (done) return;
        if (requests.size) continue;
        if (state.status === "verification_required" && !verification) {
          verification = true;
          clearTimeout(timer);
          setDeadline();
          window.show();
          window.focus();
          onWaiting();
        } else if (verification && state.status !== "verification_required") {
          verification = false;
          if (melost) waitForRequest();
          else arm();
        }
      }
      await wait(250);
    }
  };
  const watchOfficialSuccess = () => {
    if (pageReceiptScript && !done && !watchingPageReceipt) {
      watchingPageReceipt = true;
      void watchPageReceipt(
        pageReceiptScript,
        !!initialPageReceipt?.message,
      ).catch(() => {
        if (!melost || sent) finish(partial());
      });
    }
  };
  const abort = () => {
    if (!sent) reject(signal.reason);
    else if (verification && !requests.size) finish(channelUnknown());
  };
  const closed = () => {
    if (sent) finish(partial());
    else
      reject(
        new AppError(
          "DISTRIBUTION_FORM_CLOSED",
          "官网窗口已关闭，本批尚未发出。",
        ),
      );
  };
  const release = async (params: Record<string, any>) => {
    const request = params.request as Request;
    const requestId = params.requestId as string;
    if (!submissionPath(platform, request)) {
      await debug.sendCommand("Fetch.continueRequest", { requestId });
      return;
    }
    if (!request.postData && request.postDataEntries?.length) {
      request.postData = Buffer.concat(
        request.postDataEntries.map(({ bytes }) =>
          Buffer.from(bytes ?? "", "base64"),
        ),
      ).toString("utf8");
    }
    if (!request.postData && params.networkId) {
      const data = await debug
        .sendCommand("Network.getRequestPostData", {
          requestId: params.networkId,
        })
        .catch(() => undefined);
      request.postData = data?.postData;
    }
    const link = matchesChannelRequest(platform, request, items, mode);
    if (platform.manualSubmission && link && !checkpoint) {
      const confirmed = await (manualConfirmation ??= window.webContents
        .executeJavaScript(
          pageScript("inspectManualSubmission"),
        )
        .then((state) => state.status === "ready"));
      if (!confirmed) {
        manualConfirmation = undefined;
        await debug.sendCommand("Fetch.failRequest", {
          requestId,
          errorReason: "Aborted",
        });
        return;
      }
    }
    if (
      !link ||
      !params.networkId ||
      claimedLinks.has(link) ||
      (!perLink && checkpoint)
    ) {
      await debug.sendCommand("Fetch.failRequest", {
        requestId,
        errorReason: "Aborted",
      });
      if (!checkpoint)
        reject(
          new AppError(
            "DISTRIBUTION_FORM_CHANGED",
            "官网投稿内容已变化，本批没有发出。",
          ),
        );
      return;
    }
    claimedLinks.add(link);
    checkpoint ??= (async () => {
      signal.throwIfAborted();
      await beforeSubmit();
      sent = true;
    })();
    await checkpoint;
    requests.set(params.networkId, { link, status: 0 });
    arm();
    await debug.sendCommand("Fetch.continueRequest", { requestId });
    watchOfficialSuccess();
  };
  const observe = (
    _event: Electron.Event,
    method: string,
    params: Record<string, any>,
  ) => {
    if (dialogBinding && method === "Runtime.executionContextCreated") {
      const context = params.context;
      if (
        context.auxData?.isDefault &&
        submissionPath(platform, {
          url: `${context.origin}/contribute.php`,
          method: "POST",
        })
      )
        qqqContexts.add(context.id);
      return;
    }
    if (dialogBinding && method === "Runtime.executionContextDestroyed")
      qqqContexts.delete(params.executionContextId);
    if (dialogBinding && method === "Runtime.executionContextsCleared")
      qqqContexts.clear();
    if (
      dialogBinding &&
      method === "Runtime.bindingCalled" &&
      params.name === dialogBinding
    ) {
      if (
        !qqqContexts.has(params.executionContextId) ||
        typeof params.payload !== "string" ||
        params.payload.length > 8000
      )
        return;
      let notice: { kind?: string; message?: string };
      try {
        notice = JSON.parse(params.payload);
      } catch {
        return;
      }
      if (
        notice?.kind === "alert" &&
        sent &&
        requests.size &&
        typeof notice.message === "string"
      ) {
        const result = qqqNoticeReceipt(notice.message, items.length);
        if (result.status === "accepted") finish(result);
      } else if (notice?.kind === "unexpected" && !sent) {
        reject(
          new AppError(
            "DISTRIBUTION_FORM_CHANGED",
            "3Q 官网出现其他提示，请打开官网核对后重试。",
          ),
        );
      }
      return;
    }
    if (wpfx && method === "Page.javascriptDialogOpening") {
      // The site asks whether to continue when precheck fails. Stop this batch.
      void debug.sendCommand("Page.handleJavaScriptDialog", { accept: false })
        .catch(() => {})
        .then(() => {
          if (!sent) reject(new AppError(
            "DISTRIBUTION_FORM_UNAVAILABLE",
            "王牌分享官网预检未通过，本批未提交。",
          ));
        });
      return;
    }
    if (qqq && method === "Page.javascriptDialogOpening") {
      const samePage = submissionPath(platform, {
        url: params.url,
        method: "POST",
      });
      const receiptAlert =
        sent && requests.size > 0 && samePage && params.type === "alert";
      const accept =
        clickedQqq &&
        params.type === "confirm" &&
        samePage &&
        qqqConfirmation.test(params.message);
      void debug
        .sendCommand("Page.handleJavaScriptDialog", {
          accept: accept || receiptAlert,
        })
        .then(() => {
          if (receiptAlert) {
            const result = qqqNoticeReceipt(params.message, items.length);
            if (result.status === "accepted") finish(result);
          } else if (!accept && !sent) {
            reject(
              new AppError(
                "DISTRIBUTION_FORM_CHANGED",
                "3Q 官网出现其他提示，请在官网核对后重试。",
              ),
            );
          }
        })
        .catch((error) => {
          if (!sent && !accept) reject(error);
        });
      return;
    }
    if (method === "Fetch.requestPaused") {
      void release(params).catch((error) => {
        if (!qqq || !sent) reject(error);
      });
      return;
    }
    if (
      !captureBeforeSend &&
      method === "Network.requestWillBeSent" &&
      params.request
    ) {
      const link = matchesChannelRequest(platform, params.request, items);
      if (link) {
        requests.set(params.requestId, { link, status: 0 });
        arm();
      }
    }
    const observed = requests.get(params.requestId);
    if (!observed) return;
    if (method === "Network.responseReceived")
      observed.status = params.response.status;
    if (
      method !== "Network.loadingFinished" &&
      method !== "Network.loadingFailed"
    )
      return;
    void (async () => {
      const data =
        method === "Network.loadingFinished"
          ? await debug
              .sendCommand("Network.getResponseBody", {
                requestId: params.requestId,
              })
              .catch(() => undefined)
          : undefined;
      const body = data?.base64Encoded
        ? Buffer.from(data.body, "base64").toString("utf8")
        : data?.body;
      let result = channelReceipt(
        platform.id,
        observed.status,
        typeof body === "string" && Buffer.byteLength(body) <= responseLimit
          ? body
          : "",
        items.length,
        uploadLinks,
      );
      if (
        uploadLinks &&
        method === "Network.loadingFinished" &&
        (observed.status === 0 || (observed.status >= 200 && observed.status < 300)) &&
        (result.status === "uncertain" ||
          result.results?.some((receipt) => receipt.status === "uncertain"))
      ) {
        const readResult = parsedUploadScript(platform.host, items, "receipt");
        for (let attempt = 0; attempt < 6 && !done && !window.isDestroyed(); attempt++) {
          const page = await window.webContents.executeJavaScript(readResult).catch(() => undefined);
          if (page?.status === "ready" && Array.isArray(page.messages)) {
            const rendered = parsedUploadReceipt(uploadLinks, page.messages);
            if (rendered.results) {
              const received = result.results;
              result = {
                ...rendered,
                results: rendered.results.map((receipt, index) => {
                  const original = received?.[index];
                  return original && original.status !== "uncertain" ? original : receipt;
                }),
              };
            }
            break;
          }
          await wait(250);
        }
      }
      if (
        qqq &&
        result.status === "uncertain" &&
        observed.status >= 200 &&
        observed.status < 300
      ) {
        // Native navigation can make Network.getResponseBody unavailable. Read
        // only the feedback elements on the same official result page.
        for (
          let attempt = 0;
          attempt < 6 && !done && !window.isDestroyed();
          attempt++
        ) {
          if (
            submissionPath(platform, {
              url: window.webContents.getURL(),
              method: "POST",
            })
          ) {
            const html = await window.webContents
              .executeJavaScript(
                `Array.from(document.querySelectorAll('.alert-success,.alert-warning,.alert-danger,.success-message,.error-message')).filter(node => node.getClientRects().length).map(node => node.outerHTML).join('\\n')`,
              )
              .catch(() => "");
            if (typeof html === "string" && html.length <= responseLimit) {
              const displayed = channelReceipt(
                platform.id,
                observed.status,
                html,
                items.length,
              );
              if (displayed.status === "accepted") {
                result = displayed;
                break;
              }
            }
          }
          await wait(250);
        }
      }
      // The official form also reports success and clears its input. Keep
      // observing that confirmation when this response cannot be decoded.
      if (pageReceiptScript && result.status === "uncertain") return;
      if (!perLink) {
        finish(result);
        return;
      }
      if (result.status === "rate_limited") {
        rateLimit ??= result;
      }
      const status =
        result.status === "accepted" ||
        result.status === "server_error" ||
        result.status === "rejected" ||
        result.status === "rate_limited"
          ? result.status
          : "uncertain";
      results.set(observed.link, {
        link: observed.link,
        status,
        message: result.message,
      });
      if (results.size >= items.length) finish(partial());
    })().catch(() => finish(partial()));
  };
  debug.on("message", observe);
  debug.once("detach", closed);
  window.once("closed", closed);
  signal.addEventListener("abort", abort, { once: true });
  try {
    await debug.sendCommand(
      "Network.enable",
      pansoo97
        ? {
            maxPostDataSize: Math.max(
              256_000,
              Buffer.byteLength(text) + items.length * 64 + 65_536,
            ),
            maxResourceBufferSize: responseLimit,
            maxTotalBufferSize: responseLimit * 2,
          }
        : { maxPostDataSize: 256_000 },
    );
    if (qqq || wpfx) await debug.sendCommand("Page.enable");
    if (dialogBinding) {
      // Native dialogs can reveal a hidden BrowserWindow during navigation.
      await debug.sendCommand("Runtime.enable");
      await debug.sendCommand("Runtime.addBinding", { name: dialogBinding });
      const script = await debug.sendCommand(
        "Page.addScriptToEvaluateOnNewDocument",
        {
          source: qqqBackgroundDialogScript(platform.host, dialogBinding),
          runImmediately: true,
        },
      );
      dialogScriptId = script.identifier;
    }
    if (captureBeforeSend) {
      const domain = platform.host.replace(/^www\./, "");
      const hosts = parsedUpload ? [parsedUploadApiHost] : [domain, `www.${domain}`];
      await debug.sendCommand("Fetch.enable", {
        patterns: hosts.flatMap((host) => channelPaths(platform).map((path) => ({
          urlPattern: `https://${host}${path}*`,
          requestStage: "Request",
        }))),
      });
    }
    signal.throwIfAborted();
    const filled = await window.webContents.executeJavaScript(
      pageScript(platform.manualSubmission ? "fillForManualSubmission" : "fill"),
    );
    if (filled.status !== "ready")
      throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", filled.message);
    if (pageReceiptScript)
      initialPageReceipt =
        await window.webContents.executeJavaScript(pageReceiptScript);
    if (manual) {
      setDeadline();
      onWaiting();
      window.show();
      window.focus();
    } else {
      await wait(100, undefined, { signal });
      if (checkpointOnRequest) {
        clickedQqq = qqq;
        waitForRequest();
      } else {
        await beforeSubmit();
        sent = true;
        arm();
      }
      const click = window.webContents.executeJavaScript(
        pageScript("click"),
      );
      if (qqq) {
        // A native form replaces its document while Electron is still waiting
        // for the click script to return. The POST checkpoint owns the outcome.
        void click.then(
          (clicked) => {
            if (clicked.status !== "ready" && !checkpoint)
              reject(
                new AppError("DISTRIBUTION_FORM_CHANGED", clicked.message),
              );
          },
          () => {},
        );
      } else {
        const clicked = await click;
        if (clicked.status !== "ready")
          throw new AppError("DISTRIBUTION_FORM_CHANGED", clicked.message);
        if (wpfx) void watchWpfxPrecheck().catch((error) => {
          if (!done && !sent) reject(error);
        });
        if (parsedUpload) {
          signal.throwIfAborted();
          const uploaded = await window.webContents.executeJavaScript(parsedUploadScript(platform.host, items));
          if (uploaded.status !== "ready")
            throw new AppError("DISTRIBUTION_FORM_CHANGED", uploaded.message);
        }
        watchOfficialSuccess();
      }
    }
    return await receipt;
  } finally {
    done = true;
    clearTimeout(timer);
    if (dialogBinding && !window.isDestroyed() && debug.isAttached()) {
      if (dialogScriptId) {
        await debug
          .sendCommand("Page.removeScriptToEvaluateOnNewDocument", {
            identifier: dialogScriptId,
          })
          .catch(() => {});
        await window.webContents
          .executeJavaScript(
            `window[${JSON.stringify(`${dialogBinding}Restore`)}]?.()`,
          )
          .catch(() => {});
      }
      await debug
        .sendCommand("Runtime.removeBinding", { name: dialogBinding })
        .catch(() => {});
    }
    if (sent && !window.isDestroyed() && keepWindow() && parsedUpload) {
      await window.webContents
        .executeJavaScript(parsedUploadScript(platform.host, items, "lock"))
        .catch(() => null);
    } else if (sent && !window.isDestroyed() && keepWindow()) {
      // Keep the receipt visible, but close the submitted form before releasing
      // the request checkpoint. The next batch loads a fresh form in this window.
      const locked = await window.webContents
        .executeJavaScript(pageScript("lock"))
        .catch(() => null);
      if (
        !qqq &&
        !vde51 &&
        !wpfx &&
        platform.id !== "autopan" &&
        locked?.status !== "ready" &&
        !window.isDestroyed()
      ) {
        // A site can dismiss its form after submission. Keep the same window,
        // but discard the old document before detaching its submission observer.
        await window.loadURL(platform.submitUrl).catch(() => {
          if (!window.isDestroyed()) window.destroy();
        });
      }
    }
    signal.removeEventListener("abort", abort);
    window.removeListener("closed", closed);
    debug.removeListener("detach", closed);
    debug.removeListener("message", observe);
    if (manual && !sent && !window.isDestroyed()) window.destroy();
    if (!window.isDestroyed() && debug.isAttached()) debug.detach();
  }
}
