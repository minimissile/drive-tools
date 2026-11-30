import { BrowserWindow, dialog, session } from "electron";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  distributionPlatform,
  distributionRequiresManualSubmission,
  type DistributionPlatformId,
  type DistributionSubmissionMode,
} from "../shared/distribution";
import type { AppPorts } from "../core/ports";
import { AppError } from "../core/errors";
import { setTimeout as wait } from "node:timers/promises";
import {
  distributionFormScript,
  distributionFillScript,
  distributionClickScript,
  distributionReceipt,
  distributionHttpServerError,
  type DistributionFormState,
} from "./distribution-page";
import { yisoPageScript, type YisoPageResult } from "./yiso-distribution-page";
import { PikasooDistributionSession } from "./pikasoo-distribution-session";
import {
  channelFields,
  channelForm,
  channelPageScript,
  usesParsedUpload,
} from "./distribution-channel-page";
import {
  haisouDraftScript,
  haisouReceiptObserverScript,
  haisouReceiptScript,
  type HaisouDraftState,
} from "./haisou-distribution-page";
import { ziliaohuiPageScript } from "./ziliaohui-distribution-page";
import { vde51PageScript } from "./vde51-distribution-page";
import { wpfxPageScript } from "./wpfx-distribution-page";
import { submitChannelForm } from "./distribution-channel-submit";
import { submitPansearch } from "./pansearch-distribution";
import type {
  DistributionLinkReceipt,
  DistributionManualReceiptState,
  DistributionReadiness,
  DistributionSubmitResult,
} from "../shared/distribution";

const keepsWindowDuringRun = (id: DistributionPlatformId) =>
  id === "qqq" || id === "autopan" || id === "vde51" || id === "wpfx";

/** One persistent website session per workspace and platform; no account pool. */
export function createDistributionSessions(
  workspace: () => string,
): NonNullable<AppPorts["distributionSessions"]> {
  const windows = new Map<string, BrowserWindow>();
  const trackedWindows = new WeakSet<BrowserWindow>();
  const workers = new Map<DistributionPlatformId, BrowserWindow>();
  const refreshBeforeNext = new WeakSet<BrowserWindow>();
  const backgroundRunWindows = new WeakSet<BrowserWindow>();
  const manualReceiptWorld = 1002;
  const manualObservers = new WeakMap<BrowserWindow, object>();
  const manualReceipts = new WeakMap<BrowserWindow, DistributionManualReceiptState>();
  let yisoObservation:
    | {
        window: BrowserWindow;
        refreshBeforeNext: boolean;
        hideOnClose(event: Electron.Event): void;
      }
    | undefined;
  const profile = (platformId: DistributionPlatformId) => {
    const key = createHash("sha256")
      .update(`${workspace()}\0distribution\0${platformId}`)
      .digest("hex")
      .slice(0, 24);
    const value = session.fromPartition(`persist:panxu-distribution-${key}`);
    value.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    value.setPermissionCheckHandler(() => false);
    return { key, profile: value };
  };
  const pikasoo = new PikasooDistributionSession(
    () => profile("pikasoo"),
    (url) => allowedNavigation("pikasoo", url),
  );
  const retain = (
    platformId: DistributionPlatformId,
    window: BrowserWindow,
  ) => {
    if (window.isDestroyed()) return;
    const key = profile(platformId).key;
    if (windows.get(key) === window) return;
    windows.set(key, window);
    window.setTitle(`${distributionPlatform(platformId).name} · 内容分发`);
    if (trackedWindows.has(window)) return;
    trackedWindows.add(window);
    window.once("closed", () => {
      if (windows.get(key) === window) windows.delete(key);
    });
  };
  const createWindow = (
    platformId: DistributionPlatformId,
    browserProfile: ReturnType<typeof session.fromPartition>,
    show = false,
  ) => {
    const platform = distributionPlatform(platformId);
    const allowed = (url: string) => allowedNavigation(platformId, url);
    const window = new BrowserWindow({
      show,
      title: `${platform.name} · 内容分发`,
      width: 1120,
      height: 800,
      minWidth: 960,
      minHeight: 640,
      autoHideMenuBar: true,
      webPreferences: {
        session: browserProfile,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: show,
      },
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if ((show || platform.submission === "official_form") && allowed(url))
        void window.loadURL(url).catch(() => {});
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
      if (!allowed(url)) event.preventDefault();
    });
    window.webContents.on("will-redirect", (event, url) => {
      if (!allowed(url)) event.preventDefault();
    });
    window.webContents.on("page-title-updated", (event) =>
      event.preventDefault(),
    );
    return window;
  };
  const showWebsiteWindow = (window: BrowserWindow) => {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  const releaseYisoPage = async (window: BrowserWindow) => {
    if (window.isDestroyed()) return;
    // Leaving the posting page lets the site release its single-page registration.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        window.loadURL("https://yiso.fun/"),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 5000);
        }),
      ]);
    } catch {
      // The window may already be closing.
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  };
  const withWorker = async <T>(
    platformId: DistributionPlatformId,
    action: (
      window: BrowserWindow,
      assertActive: () => void,
      setDeadline: (timeoutMs?: number) => void,
    ) => Promise<T>,
    observe = false,
    retainDuringRun = false,
  ): Promise<T> => {
    const { key, profile: browserProfile } = profile(platformId);
    const observed =
      platformId === "yiso" ? yisoObservation?.window : undefined;
    const existing = observed ?? windows.get(key);
    const reusable =
      existing &&
      !existing.isDestroyed() &&
      (platformId !== "qqq" ||
        retainDuringRun ||
        observe ||
        !existing.isVisible())
        ? existing
        : undefined;
    if (workers.has(platformId))
      throw new AppError(
        "DISTRIBUTION_PAGE_BUSY",
        "该平台正在处理，请等待当前操作完成。",
      );
    const reader = reusable ?? createWindow(platformId, browserProfile);
    workers.set(platformId, reader);
    if (retainDuringRun && keepsWindowDuringRun(platformId)) {
      retain(platformId, reader);
      if (observe) backgroundRunWindows.delete(reader);
      else {
        if (reader.isVisible()) reader.hide();
        backgroundRunWindows.add(reader);
      }
    }
    if (platformId === "yiso" && observe && !yisoObservation) {
      const hideOnClose = (event: Electron.Event) => {
        event.preventDefault();
        reader.hide();
      };
      if (windows.get(key) === reader) windows.delete(key);
      yisoObservation = {
        window: reader,
        refreshBeforeNext: false,
        hideOnClose,
      };
      reader.on("close", hideOnClose);
      reader.setTitle("易搜 · 内容分发观察");
      reader.show();
      reader.focus();
    } else if (observe && platformId !== "yiso") {
      reader.setTitle(`${distributionPlatform(platformId).name} · 内容分发`);
      if (!reader.isVisible()) reader.showInactive();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let rejectDeadline!: (error: AppError) => void;
    const deadline = new Promise<never>((_resolve, reject) => {
      rejectDeadline = reject;
    });
    const setDeadline = (timeoutMs?: number) => {
      if (timer) clearTimeout(timer);
      timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(
              () =>
                rejectDeadline(
                  new AppError(
                    "DISTRIBUTION_TIMEOUT",
                    "平台响应超时，已保留本地提交断点。",
                  ),
                ),
              timeoutMs,
            );
    };
    setDeadline(65_000);
    try {
      return await Promise.race([
        action(
          reader,
          () => {
            if (!active)
              throw new AppError(
                "DISTRIBUTION_TIMEOUT",
                "平台处理窗口已超时，未继续发送。",
              );
          },
          setDeadline,
        ),
        deadline,
      ]);
    } finally {
      active = false;
      if (timer) clearTimeout(timer);
      const dispose =
        windows.get(key) !== reader && yisoObservation?.window !== reader;
      if (platformId === "yiso" && dispose) await releaseYisoPage(reader);
      workers.delete(platformId);
      if (!reader.isDestroyed() && dispose) reader.destroy();
    }
  };
  const loadForm = async (
    window: BrowserWindow,
    platformId: DistributionPlatformId,
    count = 1,
    mode?: DistributionSubmissionMode,
  ): Promise<DistributionFormState> => {
    const platform = distributionPlatform(platformId);
    const target = platform.submitUrl;
    const form = channelForm(platformId, count, mode);
    const customForm = platformId === "vde51" ? vde51PageScript("inspect")
      : platformId === "wpfx" ? wpfxPageScript("inspect") : undefined;
    const observation = platformId === "yiso" ? yisoObservation : undefined;
    if (observation?.window === window && observation.refreshBeforeNext) {
      await releaseYisoPage(window);
      await window.loadURL(target);
      observation.refreshBeforeNext = false;
    }
    if (refreshBeforeNext.has(window)) {
      if (
        (platformId === "autopan" || usesParsedUpload(platformId)) &&
        window.webContents.getURL().split("#")[0] === target.split("#")[0]
      ) {
        // Navigating to the same hash route can leave the old form in place.
        const closed = new AbortController();
        const onClosed = () => closed.abort();
        window.once("closed", onClosed);
        try {
          await Promise.all([
            once(window.webContents, "did-finish-load", {
              signal: AbortSignal.any([
                closed.signal,
                AbortSignal.timeout(25_000),
              ]),
            }),
            Promise.resolve().then(() => window.webContents.reload()),
          ]);
        } catch {
          throw new AppError(
            "DISTRIBUTION_FORM_UNAVAILABLE",
            `${platform.name}的投稿页未能刷新，请检查官网窗口后继续。`,
          );
        } finally {
          window.removeListener("closed", onClosed);
        }
      } else {
        await window.loadURL(target);
      }
      refreshBeforeNext.delete(window);
    }
    const current = window.webContents.getURL();
    // Some login flows return to the site's home page instead of the form.
    const onLoginLandingPage =
      platform.submission === "official_form" &&
      platform.login === "required" &&
      current !== target &&
      allowedNavigation(platformId, current) &&
      (new URL(current).pathname === "/" ||
        (platformId === "wpfx" && ["/user.html", "/pages/user.php"].includes(new URL(current).pathname)));
    if (!current || current === "about:blank" || onLoginLandingPage)
      await window.loadURL(target);
    else if (current !== target && !form && !customForm)
      return {
        status: /\/login(?:[/?#]|$)/.test(current)
          ? "login_required"
          : "unavailable",
        message: "请在已打开的官网完成登录或验证，并回到投稿页后更新链接。",
      };
    let state: DistributionFormState = {
      status: "unavailable",
      message: "平台表单未加载。",
    };
    for (let attempt = 0; attempt < 40; attempt++) {
      if (platformId === "yiso")
        await window.webContents.executeJavaScript(yisoPageScript("dismiss"));
      state = (await window.webContents.executeJavaScript(
        platformId === "yiso"
          ? yisoPageScript("inspect")
          : customForm ?? (form
            ? channelPageScript("inspect", form, platform.host)
            : distributionFormScript()),
      )) as DistributionFormState;
      if (state.status !== "unavailable") return state;
      await wait(250);
    }
    return state;
  };
  const watchManualReceipts = (
    window: BrowserWindow,
    observerName: string,
    onReceipt: (receipt: DistributionManualReceiptState) => void,
  ) => {
    const observer = {};
    manualObservers.set(window, observer);
    void (async () => {
      while (!window.isDestroyed() && manualObservers.get(window) === observer) {
        const snapshot: DistributionManualReceiptState | null =
          await window.webContents.executeJavaScriptInIsolatedWorld(manualReceiptWorld, [
            { code: `globalThis[${JSON.stringify(observerName)}]?.next() ?? null` },
          ]);
        if (!snapshot || manualObservers.get(window) !== observer) return;
        if (snapshot.complete) manualReceipts.set(window, snapshot);
        else manualReceipts.delete(window);
        onReceipt(snapshot);
        if (snapshot.complete) return;
      }
    })().catch(() => {
      // A navigation or closed window ends observation. Clicked links remain held for review.
    });
  };
  return {
    isOpen: () =>
      pikasoo.isOpen() ||
      workers.size > 0 ||
      !!yisoObservation ||
      [...windows.values()].some((window) => !window.isDestroyed()),
    async fillManualDraft(platformId, items, resetCompleted, onReceipt) {
      if (platformId !== "haisou" && platformId !== "ziliaohui")
        throw new AppError("UNAVAILABLE", "此渠道的官网填表不可用。");
      const target = distributionPlatform(platformId).submitUrl;
      await withWorker(platformId, async (window, assertActive) => {
        retain(platformId, window);
        showWebsiteWindow(window);
        const current = window.webContents.getURL();
        if (!current || current === "about:blank" || current === new URL("/", target).href)
          await window.loadURL(target);
        if (platformId === "ziliaohui") {
          if (items.length !== 1)
            throw new AppError("DISTRIBUTION_BATCH_LIMIT", "资源荟每次准备一条分享。");
          if (window.webContents.getURL() !== target) await window.loadURL(target);
          for (let attempt = 0; attempt < 60; attempt++) {
            assertActive();
            const state = await window.webContents.executeJavaScriptInIsolatedWorld(manualReceiptWorld, [
              { code: ziliaohuiPageScript(items[0]) },
            ]);
            if (state.status === "unavailable")
              throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", state.message);
            if (state.status === "ready") {
              watchManualReceipts(window, "panxuZiliaohuiReceipts", onReceipt);
              return;
            }
            await wait(250);
          }
          throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", "资源荟发布表单未加载，请核对官网后重试。");
        }
        const submitPage = new URL(window.webContents.getURL());
        if (allowedNavigation(platformId, submitPage.href) && submitPage.pathname === "/submit") {
          const observing: boolean = await window.webContents.executeJavaScriptInIsolatedWorld(manualReceiptWorld, [
            { code: haisouReceiptObserverScript(items.map(({ link }) => link), resetCompleted) },
          ]);
          if (!observing)
            throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", "请先确认官网本批提交结果，再准备下一批。");
          watchManualReceipts(window, "panxuHaisouReceipts", onReceipt);
        }
        const performed: string[] = [];
        for (let attempt = 0; attempt < 120; attempt++) {
          assertActive();
          const state: HaisouDraftState = await window.webContents.executeJavaScript(
            haisouDraftScript(items, performed, resetCompleted),
          );
          if (state.status === "ready") return;
          if (state.status !== "working")
            throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", state.message);
          if (state.action) performed.push(state.action);
          await wait(250);
        }
        throw new AppError("DISTRIBUTION_FORM_UNAVAILABLE", "海搜未完成本批识别或编辑，请在官网核对当前步骤。");
      }, true);
    },
    async readManualReceipts(platformId) {
      const window = windows.get(profile(platformId).key);
      const empty = { complete: false, results: [] };
      if (!window || window.isDestroyed()) return empty;
      if (platformId === "ziliaohui") return manualReceipts.get(window) ?? empty;
      if (platformId !== "haisou") return empty;
      const snapshot: DistributionManualReceiptState = await window.webContents.executeJavaScript(haisouReceiptScript());
      return snapshot.complete ? snapshot : manualReceipts.get(window) ?? snapshot;
    },
    async finishRun(platformId, options) {
      if (keepsWindowDuringRun(platformId)) {
        const window = windows.get(profile(platformId).key);
        if (window && backgroundRunWindows.has(window) && !window.isVisible())
          window.destroy();
        return;
      }
      if (platformId === "cuppaso" && options?.resetOfficialForm) {
        const window = windows.get(profile(platformId).key);
        const platform = distributionPlatform(platformId);
        const form = channelForm(platformId);
        if (
          !window ||
          window.isDestroyed() ||
          !refreshBeforeNext.has(window) ||
          !form
        )
          return;
        await withWorker(
          platformId,
          async (reader, assertActive, setDeadline) => {
            setDeadline(8000);
            const state = await reader.webContents.executeJavaScript(
              channelPageScript("inspectLock", form, platform.host),
            );
            assertActive();
            if (state.status === "ready" && !reader.isDestroyed())
              await reader.loadURL(platform.submitUrl);
          },
        ).catch(() => {});
        return;
      }
      if (platformId !== "yiso" || !yisoObservation) return;
      const { window, hideOnClose } = yisoObservation;
      try {
        if (window.isDestroyed()) return;
        window.removeListener("close", hideOnClose);
        if (windows.get(profile(platformId).key) === window) return;
        await releaseYisoPage(window);
        if (!window.isDestroyed()) window.destroy();
      } finally {
        yisoObservation = undefined;
      }
    },
    async inspect(platformId, observe, mode) {
      if (platformId === "pikasoo") return pikasoo.inspect();
      const platform = distributionPlatform(platformId);
      if (platform.submission === "api" || platformId === "sopanya")
        return {
          status: "ready",
          message:
            platformId === "sopanya"
              ? "可准备一条资料，在用户中心登录投稿。"
              : "官网公开投稿接口已配置。",
          checkedAt: new Date().toISOString(),
        };
      if (platform.format === "unverified")
        return {
          status: "rules_required",
          message: "投稿规则待登录核实，自动分发暂不可用。",
          checkedAt: new Date().toISOString(),
        };
      const observingOfficialForm =
        observe && platform.submission === "official_form";
      const state = await withWorker(
        platformId,
        async (window) => {
          if (
            observingOfficialForm &&
            (platformId === "autopan" || platformId === "vde51" || platformId === "wpfx" || usesParsedUpload(platformId) || platformId === "melost" || platformId === "free4share")
          ) {
            retain(platformId, window);
            showWebsiteWindow(window);
          }
          const state = await loadForm(window, platformId, 1, mode);
          if (state.status !== "ready" && (platformId !== "qqq" || observe)) {
            retain(platformId, window);
            window.show();
            window.focus();
          } else if (observingOfficialForm) {
            retain(platformId, window);
          }
          return state;
        },
        observe && (platformId === "yiso" || observingOfficialForm),
        mode !== undefined,
      );
      return {
        ...state,
        checkedAt: new Date().toISOString(),
      } as DistributionReadiness;
    },
    async submit(
      platformId,
      text,
      beforeSubmit,
      signal,
      onWaiting,
      observe,
      items = [],
      mode,
    ) {
      if (platformId === "pikasoo")
        return pikasoo.submit(
          text,
          beforeSubmit,
          signal,
          onWaiting ?? (() => {}),
        );
      const platform = distributionPlatform(platformId);
      if (platform.submission === "api" && items[0])
        return submitPansearch(items[0], beforeSubmit, signal);
      if (platformId === "sopanya") {
        signal.throwIfAborted();
        await this.open(platformId, "submit");
        await beforeSubmit();
        return {
          status: "uncertain",
          message:
            "在官网用户中心投稿；可从这条「待核对」记录复制资料并登记结果。",
          receipt: "",
        };
      }
      return withWorker(
        platformId,
        async (window, assertActive, setDeadline) => {
          const state = await loadForm(window, platformId, items.length, mode);
          assertActive();
          signal.throwIfAborted();
          if (state.status !== "ready") {
            if (platformId !== "qqq" || observe) {
              retain(platformId, window);
              window.show();
              window.focus();
            }
            return {
              status:
                state.status === "login_required"
                  ? "login_required"
                  : state.status === "verification_required"
                    ? "verification_required"
                    : "rejected",
              message: state.message,
              receipt: "",
            } as DistributionSubmitResult;
          }
          if (platform.submission === "assisted") {
            const form = channelForm(platformId);
            if (!form)
              throw new AppError(
                "DISTRIBUTION_FORM_UNAVAILABLE",
                "未找到辅助投稿表单。",
              );
            await beforeSubmit();
            const result = await window.webContents.executeJavaScript(
              channelPageScript(
                "fill",
                form,
                platform.host,
                channelFields(platformId, text, items),
              ),
            );
            retain(platformId, window);
            window.show();
            window.focus();
            return {
              status: "uncertain",
              message:
                result.status === "ready"
                  ? "已填写本批。请在官网确认均为文件夹分享并提交，再在盘序登记结果。"
                  : "请在官网处理已有表单；可从盘序的待核对记录复制本批资料。",
              receipt: "",
            };
          }
          if (platform.submission === "official_form") {
            if (platformId === "qqq" || platformId === "autopan") {
              return submitChannelForm(
                window,
                platform,
                text,
                items,
                async () => {
                  await beforeSubmit();
                  refreshBeforeNext.add(window);
                },
                signal,
                onWaiting ?? (() => {}),
                setDeadline,
                () => window.isVisible(),
                mode,
                !observe,
              );
            }
            const key = profile(platformId).key;
            const wasOpen = windows.get(key) === window;
            if (wasOpen) windows.delete(key);
            const keepWindow = () =>
              wasOpen ||
              !!observe ||
              distributionRequiresManualSubmission(platform) ||
              window.isVisible();
            const result = await submitChannelForm(
              window,
              platform,
              text,
              items,
              beforeSubmit,
              signal,
              onWaiting ?? (() => {}),
              setDeadline,
              keepWindow,
            );
            if (!window.isDestroyed() && keepWindow()) {
              retain(platformId, window);
              refreshBeforeNext.add(window);
              if (platformId !== "wpfx")
                window.webContents.once("did-navigate", () =>
                  refreshBeforeNext.delete(window),
                );
            }
            if (
              !window.isDestroyed() &&
              (result.status === "login_required" ||
                result.status === "verification_required")
            ) {
              retain(platformId, window);
              window.show();
              window.focus();
            }
            return result;
          }
          if (platformId === "yiso") {
            await window.webContents.executeJavaScript(
              yisoPageScript("fill", text),
            );
            await wait(100);
            assertActive();
            signal.throwIfAborted();
            await beforeSubmit();
            const key = profile(platformId).key;
            if (windows.get(key) === window) windows.delete(key);
            if (yisoObservation?.window === window)
              yisoObservation.refreshBeforeNext = true;
            // Form loading has its own deadline. Give the submitted link a full
            // receipt window even when the official page took time to load.
            setDeadline(65_000);
            await window.webContents.executeJavaScript(
              yisoPageScript("submit", text),
            );
            const expected = text.split("\n").length;
            const observed = new Map<string, DistributionLinkReceipt>();
            const partial = (): DistributionSubmitResult => ({
              status: "per_link",
              results: [...observed.values()],
              message: "易搜已返回逐条提交结果。",
              receipt: "",
            });
            let deadline = Date.now() + 60_000;
            while (Date.now() < deadline) {
              let result: YisoPageResult;
              try {
                result = await window.webContents.executeJavaScript(
                  yisoPageScript("result", text),
                );
                assertActive();
              } catch (error) {
                if (observed.size) return partial();
                throw error;
              }
              if (
                result?.status === "verification_required" ||
                result?.status === "login_required"
              ) {
                retain(platformId, window);
                window.show();
                window.focus();
                return {
                  status: result.status,
                  message: result.message,
                  receipt: "",
                  results: [...observed.values()],
                };
              }
              if (result?.status === "per_link" && "receipt" in result) {
                const previous = observed.size;
                for (const item of result.results ?? [])
                  observed.set(item.link, item);
                if (!result.processing && observed.size === expected)
                  return partial();
                if (observed.size > previous) {
                  deadline = Date.now() + 60_000;
                  setDeadline(65_000);
                }
                await wait(250);
                continue;
              }
              if (result && "receipt" in result) return result;
              if (result && result.status !== "ready") {
                if (observed.size) return partial();
                return {
                  status: "uncertain",
                  message: `${result.message} 本批留待核对。`,
                  receipt: "",
                };
              }
              await wait(250);
            }
            if (observed.size) return partial();
            return {
              status: "uncertain",
              message: "易搜未返回本批的最终处理结果，本批留待核对。",
              receipt: "",
            };
          }
          await window.webContents.executeJavaScript(
            distributionFillScript(text),
          );
          await wait(100);
          signal.throwIfAborted();
          // Observe the official form's request. CAPTCHA contents and tokens remain on the website.
          const debug = window.webContents.debugger;
          debug.attach("1.3");
          await debug.sendCommand("Network.enable");
          let timer: ReturnType<typeof setTimeout> | undefined;
          let requestId: string | undefined,
            httpStatus = 0;
          let settled = false,
            verificationShown = false;
          let resolveReceipt!: (result: DistributionSubmitResult) => void;
          const receipt = new Promise<DistributionSubmitResult>((resolve) => {
            resolveReceipt = resolve;
          });
          const uncertain = (
            message = "未取得本批明确回执，官网页面已保留，请核对结果，禁止自动重投。",
          ): DistributionSubmitResult => ({
            status: "uncertain",
            message,
            receipt: "",
          });
          const finish = (result: DistributionSubmitResult) => {
            if (settled) return;
            settled = true;
            resolveReceipt(result);
          };
          const armDeadline = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => finish(uncertain()), 35000);
          };
          const closed = () =>
            finish(uncertain("官网窗口已关闭，提交结果待核对，禁止自动重投。"));
          const pause = () => {
            // Once the real request has been observed, pause waits for its receipt.
            if (requestId || settled) return;
            if (!window.isDestroyed()) window.destroy();
            finish(
              uncertain(
                "已停止官网验证流程；本批已进入提交检查点，请核对结果后继续。",
              ),
            );
          };
          const listener = (
            _event: Electron.Event,
            method: string,
            params: Record<string, any>,
          ) => {
            if (
              method === "Network.requestWillBeSent" &&
              params.request?.method === "POST" &&
              allowedNavigation(platformId, params.request.url)
            ) {
              const path = new URL(params.request.url).pathname;
              let content = params.request.postData;
              try {
                content = JSON.parse(content).text;
              } catch {
                content = new URLSearchParams(content ?? "").get("text");
              }
              if (
                content === text &&
                (platformId !== "esoua" || path === "/v1/task/import_disk")
              ) {
                requestId = params.requestId;
                armDeadline();
              }
            }
            if (!requestId || params.requestId !== requestId) return;
            if (method === "Network.responseReceived")
              httpStatus = params.response.status;
            if (method === "Network.loadingFailed")
              finish(
                uncertain(
                  "平台提交请求连接失败，已保留官网页面，请先核对结果。",
                ),
              );
            if (method === "Network.loadingFinished") {
              const httpError = distributionHttpServerError(httpStatus);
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
                      ? distributionReceipt(httpStatus, body)
                      : uncertain("平台回执过大，请在官网核对结果。"),
                  );
                })
                .catch(() =>
                  finish(uncertain("平台回执未能读取，请在官网核对结果。")),
                );
            }
          };
          const watchVerification = async () => {
            try {
              while (!settled && !window.isDestroyed()) {
                const state = (await window.webContents.executeJavaScript(
                  distributionFormScript(),
                )) as DistributionFormState;
                if (settled) return;
                if (
                  state.status === "verification_required" &&
                  !requestId &&
                  !verificationShown
                ) {
                  verificationShown = true;
                  if (timer) clearTimeout(timer);
                  timer = undefined;
                  setDeadline();
                  retain(platformId, window);
                  window.show();
                  window.focus();
                  onWaiting?.();
                } else if (
                  verificationShown &&
                  state.status !== "verification_required" &&
                  !requestId &&
                  !timer
                ) {
                  // A cancelled website verification must not leave an endless hidden task.
                  armDeadline();
                }
                await wait(250);
              }
            } catch {
              if (!settled) finish(uncertain());
            }
          };
          debug.on("message", listener);
          window.once("closed", closed);
          signal.addEventListener("abort", pause);
          try {
            assertActive();
            signal.throwIfAborted();
            await beforeSubmit();
            armDeadline();
            await window.webContents.executeJavaScript(
              distributionClickScript(text),
            );
            void watchVerification();
            const result = await receipt;
            if (result.status === "uncertain") retain(platformId, window);
            return result;
          } finally {
            settled = true;
            if (timer) clearTimeout(timer);
            signal.removeEventListener("abort", pause);
            window.removeListener("closed", closed);
            debug.removeListener("message", listener);
            if (!window.isDestroyed() && debug.isAttached()) debug.detach();
          }
        },
        observe && platformId !== "yiso",
        keepsWindowDuringRun(platformId),
      );
    },
    async open(platformId, page) {
      if (platformId === "pikasoo") return pikasoo.open();
      const active =
        (platformId === "yiso" ? yisoObservation?.window : undefined) ??
        workers.get(platformId);
      if (active && !active.isDestroyed()) {
        showWebsiteWindow(active);
        return;
      }
      const platform = distributionPlatform(platformId);
      const { key, profile: browserProfile } = profile(platformId);
      const target =
        page === "login"
          ? (platform.loginUrl ?? platform.submitUrl)
          : platform.submitUrl;
      const existing = windows.get(key);
      if (existing && !existing.isDestroyed()) {
        showWebsiteWindow(existing);
        if (platformId === "sopanya" && page === "submit") return;
        if ((platformId === "vde51" || platformId === "wpfx") &&
          page === "submit" && refreshBeforeNext.has(existing))
          return;
        if (existing.webContents.getURL() !== target) {
          const destination = page === "login" ? "登录页" : "投稿页";
          const choice = await dialog.showMessageBox(existing, {
            type: "question",
            title: `${platform.name} · 内容分发`,
            message: `前往${destination}？`,
            detail:
              "平台窗口正停留在其他页面。跳转可能丢失尚未提交的表单内容。",
            buttons: ["保留当前页面", `前往${destination}`],
            defaultId: 0,
            cancelId: 0,
          });
          if (choice.response === 1 && !existing.isDestroyed())
            await existing.loadURL(target);
        }
        return;
      }
      const window = createWindow(platformId, browserProfile, true);
      retain(platformId, window);
      try {
        await window.loadURL(target);
      } catch (error) {
        if (!window.isDestroyed()) window.destroy();
        throw error;
      }
    },
  };
}
function allowedNavigation(platformId: DistributionPlatformId, value: string) {
  try {
    const url = new URL(value),
      host = distributionPlatform(platformId).host.replace(/^www\./, "");
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      [host, `www.${host}`].includes(url.hostname)
    );
  } catch {
    return false;
  }
}
