import { chromium, type Browser, type BrowserContext } from "playwright-core";
import type { BitWindowMode } from "../shared/bitbrowser";
import {
  browserProcessMode,
  type BrowserProcessMode,
} from "./browser-process-mode";
import { AppError } from "./errors";
import { pageLifecycleStep } from "./browser-page-lifecycle";
import {
  hasBrowserPageDraft,
  requireOperationPage,
  withBrowserPageOperation,
} from "./browser-page-operation";

export async function readBitBrowserMode(
  browser: Browser,
  endpoint: string,
  profileId: string,
  pid: () => Promise<number>,
): Promise<BrowserProcessMode | null> {
  let cdp: Awaited<ReturnType<Browser["newBrowserCDPSession"]>> | undefined;
  try {
    cdp = await pageLifecycleStep("mode-attach", () =>
      browser.newBrowserCDPSession(),
    );
    const { arguments: args } = await pageLifecycleStep("mode-read", () =>
      cdp!.send("Browser.getBrowserCommandLine"),
    );
    return {
      headless: args.some(
        (value) => value === "--headless" || value.startsWith("--headless="),
      ),
      owned: args.includes("--panxu-drive-headless"),
    };
  } catch {
    const debug = new URL(endpoint);
    try {
      if (cdp) {
        const { processInfo } = await pageLifecycleStep("mode-pid", () =>
          cdp!.send("SystemInfo.getProcessInfo"),
        );
        const currentPid = processInfo.find(
          (info) => info.type === "browser",
        )?.id;
        if (currentPid) {
          const mode = await browserProcessMode(
            currentPid,
            profileId,
            Number(debug.port),
            debug.pathname,
          );
          if (mode) return mode;
        }
      }
    } catch {}
    return pageLifecycleStep("mode-process", async () =>
      browserProcessMode(
        await pid(),
        profileId,
        Number(debug.port),
        debug.pathname,
      ),
    ).catch(() => null);
  } finally {
    if (cdp)
      await pageLifecycleStep("mode-detach", () => cdp!.detach()).catch(
        () => {},
      );
  }
}

export class BitBrowserWindowModes {
  constructor(
    private deps: {
      endpoint(profileId: string, connector: string): Promise<string | null>;
      pid(profileId: string, connector: string): Promise<number>;
      close(profileId: string, connector: string): Promise<unknown>;
      open(
        profileId: string,
        connector: string,
        mode: BitWindowMode,
      ): Promise<unknown>;
      busy(profileId: string, connector: string): boolean;
    },
  ) {}

  async status(profileId: string, connector: string) {
    const endpoint = await this.deps.endpoint(profileId, connector);
    if (!endpoint) return { running: false, actual: null };
    const browser = await chromium.connectOverCDP(endpoint, {
      timeout: 8000,
      noDefaults: true,
    });
    try {
      const mode = await readBitBrowserMode(browser, endpoint, profileId, () =>
        this.deps.pid(profileId, connector),
      );
      return {
        running: true,
        actual: mode
          ? mode.headless
            ? ("headless" as const)
            : ("headful" as const)
          : null,
      };
    } finally {
      await browser.close();
    }
  }

  async change(
    profileId: string,
    connector: string,
    requested: BitWindowMode,
    beforeChange: () => void,
  ) {
    if (this.deps.busy(profileId, connector))
      throw new AppError(
        "BIT_WINDOW_BUSY",
        "此浏览器有操作进行中，请稍后切换模式。",
      );
    const endpoint = await this.deps.endpoint(profileId, connector);
    if (!endpoint) return { restarted: false, running: false };
    const browser = await chromium.connectOverCDP(endpoint, {
      timeout: 8000,
      noDefaults: true,
    });
    let stopped = false;
    try {
      const mode = await readBitBrowserMode(browser, endpoint, profileId, () =>
        this.deps.pid(profileId, connector),
      );
      if (!mode)
        throw new AppError(
          "BIT_MODE_UNKNOWN",
          "无法确认当前浏览器模式，请检查比特连接后重试。",
        );
      if (mode.headless === (requested === "headless"))
        return { restarted: false, running: true };
      const context = browser.contexts()[0];
      if (!context)
        throw new AppError("BIT_CONTEXT_MISSING", "未连接到指定指纹窗口。");
      for (const page of context.pages())
        if (!page.isClosed() && (await hasBrowserPageDraft(page)))
          throw new AppError(
            "BIT_DRAFT_PROTECTED",
            "此环境包含未提交草稿或无法确认的编辑状态，请先处理草稿再切换模式。",
          );
      beforeChange();
      await this.clearForRestart(context);
      if (this.deps.busy(profileId, connector))
        throw new AppError(
          "BIT_WINDOW_BUSY",
          "此浏览器有操作进行中，已停止切换模式。",
        );
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onDisconnected: () => void = () => {};
      const disconnected = new Promise<boolean>((resolve) => {
        onDisconnected = () => resolve(true);
        browser.once("disconnected", onDisconnected);
        timer = setTimeout(() => resolve(false), 15000);
      });
      try {
        await this.deps.close(profileId, connector);
        if (!(await disconnected))
          throw new AppError(
            "BIT_MODE_CLOSE_PENDING",
            "原浏览器尚未确认关闭，未重复启动。请在比特中检查状态后重试。",
          );
      } finally {
        clearTimeout(timer);
        browser.off("disconnected", onDisconnected);
      }
      stopped = true;
    } finally {
      await browser.close();
    }
    if (stopped) {
      try {
        await this.deps.open(profileId, connector, requested);
      } catch (error) {
        throw new AppError(
          "BIT_MODE_OPEN_FAILED",
          "原浏览器已关闭，新模式暂未成功启动；模式设置未保存，请检查比特连接后重试。",
          false,
          { reason: error instanceof AppError ? error.code : "launch" },
        );
      }
    }
    return { restarted: true, running: true };
  }

  private async clearForRestart(context: BrowserContext) {
    let placeholder: Awaited<ReturnType<BrowserContext["newPage"]>> | undefined;
    try {
      await withBrowserPageOperation(
        context,
        async () => {
          placeholder = await context.newPage();
          requireOperationPage(context, placeholder);
        },
        () => true,
        true,
      );
      if (
        context.pages().some((page) => !page.isClosed() && page !== placeholder)
      )
        throw new AppError(
          "BIT_DRAFT_PROTECTED",
          "存在草稿、确认离开提示或未确认关闭的页面，已保留浏览器，请先处理后再切换模式。",
        );
    } catch (error) {
      if (placeholder && context.pages().length > 1)
        await placeholder.close().catch(() => {});
      throw error;
    }
  }
}
