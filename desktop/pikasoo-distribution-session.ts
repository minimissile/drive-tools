import { BrowserWindow, type Session } from "electron";
import { setTimeout as wait } from "node:timers/promises";
import type {
  DistributionReadiness,
  DistributionSubmitResult,
} from "../shared/distribution";
import { AppError } from "../core/errors";
import {
  pikasooPageScript,
  pikasooReceipt,
  type PikasooFormCheck,
} from "./pikasoo-distribution-page";
import { distributionHttpServerError } from "./distribution-page";

/** Users submit the official form. The session tracks the request without handling the CAPTCHA. */
export class PikasooDistributionSession {
  private window?: BrowserWindow;
  private key = "";
  private loading?: Promise<void>;
  private phase: "idle" | "waiting" | "submitting" | "uncertain" = "idle";
  private managedText = "";
  private busy = false;
  constructor(
    private profile: () => { key: string; profile: Session },
    private allowed: (url: string) => boolean,
  ) {}
  isOpen() {
    return this.busy || !!this.loading || this.phase !== "idle";
  }
  private async getWindow() {
    const profile = this.profile();
    if (this.window && !this.window.isDestroyed() && this.key !== profile.key)
      this.window.destroy();
    if (!this.window || this.window.isDestroyed()) {
      const window = new BrowserWindow({
        title: "皮卡搜索 · 内容分发 · 人工验证码",
        show: false,
        width: 1120,
        height: 800,
        minWidth: 960,
        minHeight: 640,
        autoHideMenuBar: true,
        webPreferences: {
          session: profile.profile,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          backgroundThrottling: false,
        },
      });
      this.window = window;
      this.key = profile.key;
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event, url) => {
        if (!this.allowed(url)) event.preventDefault();
      });
      window.webContents.on("will-redirect", (event, url) => {
        if (!this.allowed(url)) event.preventDefault();
      });
      window.webContents.on("page-title-updated", (event) =>
        event.preventDefault(),
      );
      window.on("closed", () => {
        if (this.window !== window) return;
        this.window = undefined;
        this.loading = undefined;
        this.phase = "idle";
        this.managedText = "";
      });
      const loading = window
        .loadURL("https://www.pikasoo.top/")
        .then(
          () => {},
          (error) => {
            if (!window.isDestroyed()) window.destroy();
            throw error;
          },
        )
        .finally(() => {
          if (this.loading === loading) this.loading = undefined;
        });
      this.loading = loading;
    }
    await this.loading;
    if (!this.window || this.window.isDestroyed())
      throw new AppError(
        "DISTRIBUTION_PAGE_CLOSED",
        "皮卡搜索窗口已关闭，请重试。",
      );
    return this.window;
  }
  private async ensureForm(window: BrowserWindow, managedText = "") {
    for (let attempt = 0; attempt < 40; attempt++) {
      await window.webContents.executeJavaScript(pikasooPageScript("open"));
      const state = (await window.webContents.executeJavaScript(
        pikasooPageScript("inspect", managedText),
      )) as Pick<DistributionReadiness, "status" | "message">;
      if (state.status === "ready" || state.message.includes("未提交内容"))
        return state;
      await wait(250);
    }
    return {
      status: "unavailable" as const,
      message: "皮卡搜索投稿表单未能加载，请打开官网检查后重试。",
    };
  }
  async open() {
    const window = await this.getWindow();
    if (!this.busy && this.phase === "idle") await this.ensureForm(window);
    if (this.phase === "waiting") await this.restoreForm(window);
    window.setTitle("皮卡搜索 · 内容分发 · 人工验证码");
    window.show();
    window.focus();
  }
  private async restoreForm(window: BrowserWindow) {
    const text = this.managedText;
    const result: PikasooFormCheck = await window.webContents.executeJavaScript(
      pikasooPageScript("check", text),
    );
    if (result.status === "ready") return;
    if (result.status === "invalid")
      throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", result.message);
    const state = await this.ensureForm(window, text);
    if (this.phase !== "waiting" || this.managedText !== text)
      throw new AppError(
        "DISTRIBUTION_STOPPED",
        "当前批次已变动，请返回盘序查看进度。",
      );
    if (state.status !== "ready")
      throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", state.message);
    await window.webContents.executeJavaScript(
      pikasooPageScript("fill", text, text),
    );
  }
  async inspect(): Promise<DistributionReadiness> {
    if (this.busy || this.phase === "uncertain")
      return {
        status: "unavailable",
        message: "皮卡搜索仍有待处理的官网页面，请先核对结果并关闭该窗口。",
        checkedAt: new Date().toISOString(),
      };
    this.busy = true;
    try {
      const window = await this.getWindow();
      if (this.managedText) {
        await window.webContents.executeJavaScript(
          pikasooPageScript("reset", "", this.managedText),
        );
        this.managedText = "";
        await wait(250);
      }
      return {
        ...(await this.ensureForm(window)),
        checkedAt: new Date().toISOString(),
      };
    } finally {
      this.busy = false;
    }
  }
  async submit(
    text: string,
    beforeSubmit: () => Promise<void>,
    signal: AbortSignal,
    onWaiting: () => void,
  ): Promise<DistributionSubmitResult> {
    if (this.busy || this.phase === "uncertain")
      throw new AppError(
        "DISTRIBUTION_PAGE_BUSY",
        "皮卡搜索仍有待处理的批次，请先核对官网。",
      );
    this.busy = true;
    let checkpoint = false;
    try {
      const window = await this.getWindow();
      signal.throwIfAborted();
      if (this.managedText) {
        // Start a fresh official form after a known failure, including a new CAPTCHA.
        await window.webContents.executeJavaScript(
          pikasooPageScript("reset", "", this.managedText),
        );
        this.managedText = "";
      }
      const state = await this.ensureForm(window);
      signal.throwIfAborted();
      if (state.status !== "ready")
        throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", state.message);
      const result = await this.trackSubmission(
        window,
        text,
        signal,
        onWaiting,
        async () => {
          signal.throwIfAborted();
          await beforeSubmit();
          checkpoint = true;
          this.phase = "submitting";
        },
      );
      if (result.status === "uncertain")
        this.phase = !window.isDestroyed() ? "uncertain" : "idle";
      else this.phase = "idle";
      return result;
    } catch (error) {
      if (checkpoint)
        this.phase =
          this.window && !this.window.isDestroyed() ? "uncertain" : "idle";
      throw error;
    } finally {
      this.busy = false;
    }
  }
  private async trackSubmission(
    window: BrowserWindow,
    text: string,
    signal: AbortSignal,
    onWaiting: () => void,
    beforeSubmit: () => Promise<void>,
  ): Promise<DistributionSubmitResult> {
    const debug = window.webContents.debugger;
    debug.attach("1.3");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let requestId = "",
      status = 0;
    let claimed = false;
    let released = false;
    let finish!: (result: DistributionSubmitResult) => void;
    let rejectReceipt!: (error: unknown) => void;
    const uncertain = (): DistributionSubmitResult => ({
      status: "uncertain",
      message:
        "皮卡搜索本批回执未知，已保留官网页面，请核对后关闭；禁止自动重投。",
      receipt: "",
    });
    const receipt = new Promise<DistributionSubmitResult>((resolve, reject) => {
      finish = resolve;
      rejectReceipt = reject;
    });
    void receipt.catch(() => {});
    const onAbort = () => {
      if (!released) rejectReceipt(signal.reason);
    };
    const onClosed = () => {
      if (released) finish(uncertain());
      else
        rejectReceipt(
          new AppError(
            "DISTRIBUTION_VERIFICATION_CLOSED",
            "验证码窗口已关闭，本批尚未发送。",
          ),
        );
    };
    // Pause only the official POST, long enough to durably record it before it leaves the window.
    const releaseRequest = async (params: Record<string, any>) => {
      const { request, requestId: pausedId, networkId } = params;
      if (request.method !== "POST") {
        await debug.sendCommand("Fetch.continueRequest", {
          requestId: pausedId,
        });
        return;
      }
      if (claimed) {
        await debug.sendCommand("Fetch.failRequest", {
          requestId: pausedId,
          errorReason: "Aborted",
        });
        return;
      }
      claimed = true;
      const postData =
        request.postData ??
        (networkId && request.hasPostData
          ? (
              await debug.sendCommand("Network.getRequestPostData", {
                requestId: networkId,
              })
            ).postData
          : "");
      const submittedText = new URLSearchParams(postData)
        .get("content")
        ?.replace(/\r\n/g, "\n");
      if (
        !networkId ||
        !this.allowed(request.url) ||
        new URL(request.url).pathname !== "/share-feedback/" ||
        submittedText !== text
      ) {
        await debug.sendCommand("Fetch.failRequest", {
          requestId: pausedId,
          errorReason: "Aborted",
        });
        throw new AppError(
          "DISTRIBUTION_FORM_CHANGED",
          "官网提交的链接和当前批次不一致，本批尚未发送。",
        );
      }
      requestId = networkId;
      await beforeSubmit();
      released = true;
      timer = setTimeout(() => finish(uncertain()), 35000);
      await debug.sendCommand("Fetch.continueRequest", { requestId: pausedId });
    };
    const listener = (
      _event: Electron.Event,
      method: string,
      params: Record<string, any>,
    ) => {
      if (method === "Fetch.requestPaused") {
        void releaseRequest(params).catch(rejectReceipt);
        return;
      }
      if (!released || params.requestId !== requestId) return;
      if (method === "Network.responseReceived")
        status = params.response.status;
      if (method === "Network.loadingFailed") finish(uncertain());
      if (method === "Network.loadingFinished") {
        const httpError = distributionHttpServerError(status);
        if (httpError) {
          finish(httpError);
          return;
        }
        void debug
          .sendCommand("Network.getResponseBody", { requestId })
          .then((result) => {
            const body = result.base64Encoded
              ? Buffer.from(result.body, "base64").toString("utf8")
              : String(result.body);
            finish(
              body.length <= 256000
                ? pikasooReceipt(status, body)
                : uncertain(),
            );
          })
          .catch(() => finish(uncertain()));
      }
    };
    debug.on("message", listener);
    debug.once("detach", onClosed);
    window.once("closed", onClosed);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await debug.sendCommand("Network.enable");
      await debug.sendCommand("Fetch.enable", {
        patterns: ["www.pikasoo.top", "pikasoo.top"].map((host) => ({
          urlPattern: `https://${host}/share-feedback/*`,
          requestStage: "Request",
        })),
      });
      signal.throwIfAborted();
      await window.webContents.executeJavaScript(
        pikasooPageScript("fill", text),
      );
      signal.throwIfAborted();
      this.managedText = text;
      this.phase = "waiting";
      onWaiting();
      window.show();
      window.focus();
      const result = await receipt;
      await wait(100); // Let the official callback render its receipt.
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      debug.removeListener("detach", onClosed);
      window.removeListener("closed", onClosed);
      if (!window.isDestroyed()) {
        if (!released || !debug.isAttached()) window.destroy();
        else
          await window.webContents
            .executeJavaScript(pikasooPageScript("lock", text))
            .catch(() => window.destroy());
      }
      debug.removeListener("message", listener);
      if (!window.isDestroyed() && debug.isAttached()) debug.detach();
    }
  }
}
