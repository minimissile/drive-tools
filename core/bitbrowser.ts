import {
  BitBrowserWindowModes,
  readBitBrowserMode,
} from "./bitbrowser-window-mode";
import type { BitWindowMode } from "../shared/bitbrowser";
import {
  withBrowserPageOperation,
  hasBrowserPageDraft,
  requireOperationPage,
} from "./browser-page-operation";
import { chromium, type BrowserContext } from "playwright-core";
import type { BrowserBinding } from "../shared/types";
import { validateEditorUrl, validateLoopback } from "./links";
import { AppError } from "./errors";
import { fetchJson } from "./http";
import { platformSpecs } from "../shared/platforms";
import { createHash } from "node:crypto";
import { browserExitIp } from "./browser-exit-ip";
import {
  browserProcessMode,
  type BrowserProcessMode,
} from "./browser-process-mode";
import { existingBitBrowserEndpoint } from "./bitbrowser-existing";
import type {
  BitBrowserProfile,
  BitProfileConfiguration,
} from "../shared/bitbrowser";

import { BitBrowserLifecycle } from "./bitbrowser-lifecycle";
import { freezePageLedger } from "./browser-page-lifecycle";
import { findEnvironmentPage, environmentPageStatus } from "./browser-pages";

// BitBrowser retains extraction settings on custom proxies too. Only proxyMethod=3
// activates them; the switch alone does not mean a SOCKS/HTTP proxy rotates on launch.
const changesProxyOnLaunch = (profile: {
  proxyMethod?: unknown;
  isDynamicIpChangeIp?: unknown;
}) =>
  String(profile.proxyMethod) === "3" && profile.isDynamicIpChangeIp === true;

export function assertEditorPage(
  editor: string,
  current: string,
  extensionText = "",
  httpStatus = 200,
) {
  const target = new URL(editor),
    page = new URL(current);
  if (page.protocol === "chrome-extension:") {
    if (
      /实名认证/.test(extensionText) &&
      /无法访问|不支持|认证/.test(extensionText)
    )
      throw new AppError(
        "BIT_REALNAME_REQUIRED",
        "比特客户端要求实名认证后才能访问此网站。请本人在比特个人中心完成认证并检查客户端版本，再回到盘序重试；当前未进入平台编辑器。",
      );
    throw new AppError(
      "BIT_CLIENT_BLOCKED",
      "比特客户端扩展拦截了网站访问。请在已打开的指纹窗口查看具体原因，处理后回到盘序重试。",
    );
  }
  const platform = platformSpecs.find((p) => p.hosts.includes(target.hostname));
  if (
    page.protocol !== "https:" ||
    page.username ||
    page.password ||
    page.port ||
    !(platform?.hosts ?? [target.hostname]).includes(page.hostname)
  )
    throw new AppError(
      "EDITOR_REDIRECTED",
      "已打开窗口，但页面跳转到登录或其他域名，请在窗口核对平台账号后重试。",
    );
  if (httpStatus >= 400)
    throw new AppError(
      "EDITOR_HTTP_ERROR",
      `编辑器返回HTTP ${httpStatus}，页面未能正常加载。请检查平台入口，或在比特窗口查看提示后重试。`,
    );
  if (/(^|\/)(login|signin|passport|auth)(\/|$)/i.test(page.pathname))
    throw new AppError(
      "EDITOR_LOGIN_REQUIRED",
      "已打开平台登录页。请本人在指定指纹窗口完成登录，再回到盘序打开编辑器。",
    );
}
export class BitBrowser {
  readonly lifecycle = new BitBrowserLifecycle();
  async keepWindow(profileId: string, expectedUrl?: string) {
    const config = await this.config();
    if (expectedUrl && config.url !== expectedUrl)
      throw new AppError(
        "BIT_CONNECTION_CHANGED",
        "比特连接已变化，请刷新后重试。",
      );
    this.lifecycle.keep(this.lifecycle.key(config.url, profileId));
  }
  constructor(
    private config: () => Promise<{ url: string; key: string | null }>,
    private requestJson = fetchJson,
    private lease?: <T>(
      binding: BrowserBinding,
      action: () => Promise<T>,
    ) => Promise<T>,
    private existingEndpoint = existingBitBrowserEndpoint,
    private readWindowMode?: (
      connector: string,
      profileId: string,
    ) => BitWindowMode | null,
  ) {}
  async preferredWindowMode(profileId: string, expectedUrl?: string) {
    const connector = (await this.config()).url;
    if (expectedUrl && connector !== expectedUrl)
      throw new AppError(
        "BIT_CONNECTION_CHANGED",
        "比特连接已变化，请刷新后重试。",
      );
    return this.readWindowMode?.(connector, profileId) ?? null;
  }
  private launchArgs(headless: boolean) {
    return headless
      ? [
          "--headless",
          "--enable-automation",
          "--panxu-drive-headless",
          this.lifecycle.token,
        ]
      : [this.lifecycle.token];
  }
  private async profilePid(profileId: string, connector: string) {
    const response = (
      await this.call("/browser/pids", { ids: [profileId] }, connector)
    ).data;
    if (!response || typeof response !== "object" || Array.isArray(response))
      throw new AppError(
        "BIT_PROFILE_STATUS_UNKNOWN",
        "无法确认浏览器运行状态，请刷新后重试。",
      );
    const raw = response[profileId];
    if (
      raw !== undefined &&
      ((typeof raw !== "number" && typeof raw !== "string") ||
        (typeof raw === "string" && !raw.trim()))
    )
      throw new AppError(
        "BIT_PROFILE_STATUS_UNKNOWN",
        "浏览器进程状态未知，请检查比特连接。",
      );
    const pid = Number(raw ?? 0);
    if (!Number.isSafeInteger(pid) || pid < 0)
      throw new AppError(
        "BIT_PROFILE_STATUS_UNKNOWN",
        "浏览器进程状态未知，请检查比特连接。",
      );
    return pid;
  }
  private async modeEndpoint(profileId: string, connector: string) {
    if ((await this.config()).url !== connector)
      throw new AppError(
        "BIT_CONNECTION_CHANGED",
        "比特连接已变化，请刷新后重试。",
      );
    const existing = await this.existingEndpoint(profileId);
    if (existing) return existing;
    if (!(await this.profilePid(profileId, connector))) return null;
    const ports = (await this.call("/browser/ports", {}, connector)).data;
    const port = Number(ports?.[profileId]);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
      throw new AppError(
        "BIT_MODE_UNKNOWN",
        "未读取到当前窗口的调试端口，请检查比特连接。",
      );
    const version = await this.requestJson(
      `http://127.0.0.1:${port}/json/version`,
      {},
      5000,
    );
    const endpoint = String(version.webSocketDebuggerUrl ?? "");
    const debug = validateLoopback(endpoint, true);
    if (
      !["ws:", "wss:"].includes(debug.protocol) ||
      Number(debug.port) !== port
    )
      throw new AppError(
        "BIT_DEBUG_ADDRESS",
        "浏览器调试地址与所选环境不一致。",
      );
    return endpoint;
  }
  private windowModes() {
    return new BitBrowserWindowModes({
      endpoint: (id, connector) => this.modeEndpoint(id, connector),
      pid: (id, connector) => this.profilePid(id, connector),
      close: (id, connector) => this.closeProfile(id, connector),
      busy: (id, connector) =>
        this.lifecycle.info(this.lifecycle.key(connector, id)).busy,
      open: (id, connector, mode) =>
        this.withProfile(
          id,
          async (context) => {
            const page =
              context
                .pages()
                .find(
                  (page) => !page.isClosed() && page.url() === "about:blank",
                ) ?? (await context.newPage());
            requireOperationPage(context, page);
          },
          connector,
          { mode, replacePages: true },
        ),
    });
  }
  windowModeStatus(profileId: string, connector: string) {
    return this.windowModes().status(profileId, connector);
  }
  changeWindowMode(
    profileId: string,
    connector: string,
    mode: BitWindowMode,
    beforeChange: () => void,
  ) {
    return this.windowModes().change(profileId, connector, mode, beforeChange);
  }
  private async call(path: string, data: unknown = {}, expectedUrl?: string) {
    const config = await this.config();
    if (expectedUrl !== undefined && config.url !== expectedUrl)
      throw new AppError(
        "BIT_CONNECTION_CHANGED",
        "比特连接地址已变化，请重新读取窗口列表后操作。",
      );
    const base = validateLoopback(config.url);
    if (base.pathname !== "/" && base.pathname !== "")
      throw new AppError(
        "INVALID_LOCAL_URL",
        "比特接口应填写服务根地址，不包含路径。",
      );
    const result = await this.requestJson(
      new URL(path, base).href,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(config.key ? { "x-api-key": config.key } : {}),
        },
        body: JSON.stringify(data),
      },
      30_000,
    ).catch((error: unknown) => {
      if (
        !(error instanceof AppError) &&
        error instanceof Error &&
        (/fetch failed|failed to fetch|networkerror/i.test(error.message) ||
          ["AbortError", "TimeoutError"].includes(error.name))
      )
        throw new AppError(
          "BIT_CONNECTION_UNAVAILABLE",
          "无法连接比特浏览器本地服务。请启动比特客户端并开启本地 API，核对连接地址后重试；账号与本地资源已保留。",
        );
      throw error;
    });
    if (result.success === false)
      throw new AppError(
        "BIT_ERROR",
        `比特接口未成功：${String(result.msg ?? result.message ?? "请检查客户端和权限").slice(0, 160)}`,
      );
    return result;
  }
  async health() {
    await this.call("/health");
    return { connected: true };
  }
  async profileDetails(profileId: string): Promise<BitProfileConfiguration> {
    const response = await this.call("/browser/detail", { id: profileId });
    const data = response.data;
    if (
      !data ||
      data.id !== profileId ||
      !data.browserFingerPrint ||
      typeof data.browserFingerPrint !== "object" ||
      Array.isArray(data.browserFingerPrint)
    )
      throw new AppError(
        "BIT_PROFILE_INVALID",
        "比特未返回完整配置，请确认窗口仍存在且具有访问权限。",
      );
    // Only return display fields. Detail responses also contain cookies and credentials.
    return {
      proxyType: String(data.proxyType ?? "unknown").slice(0, 40),
      proxyHost: String(data.host ?? "").slice(0, 253),
      proxyPort: String(data.port ?? "").slice(0, 10),
      dynamicIp: changesProxyOnLaunch(data),
      stopWhileNetError: data.stopWhileNetError === true,
      randomFingerprint: data.randomFingerprint === true,
      os: String(data.browserFingerPrint.os ?? "").slice(0, 80),
      coreVersion: String(
        data.browserFingerPrint.version ?? data.coreVersion ?? "",
      ).slice(0, 80),
    };
  }
  async runningProfiles(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const parse = (data: unknown) => {
      if (!data || typeof data !== "object" || Array.isArray(data))
        throw new AppError(
          "BIT_PROFILE_STATUS_UNKNOWN",
          "比特未返回有效的窗口进程状态，请刷新重试。",
        );
      const running = new Set<string>();
      for (const [id, pid] of Object.entries(data)) {
        if (
          (typeof pid !== "number" && typeof pid !== "string") ||
          !String(pid).trim() ||
          !Number.isSafeInteger(Number(pid)) ||
          Number(pid) < 0
        )
          throw new AppError(
            "BIT_PROFILE_STATUS_UNKNOWN",
            "窗口进程状态无法识别，请检查比特客户端版本。",
          );
        if (Number(pid) > 0) running.add(id);
      }
      return running;
    };
    try {
      return parse((await this.call("/browser/pids/all")).data);
    } catch {
      const running = new Set<string>();
      for (let start = 0; start < ids.length; start += 100)
        for (const id of parse(
          (
            await this.call("/browser/pids", {
              ids: ids.slice(start, start + 100),
            })
          ).data,
        ))
          running.add(id);
      return running;
    }
  }
  async closeProfile(profileId: string, expectedUrl?: string) {
    await this.call("/browser/close", { id: profileId }, expectedUrl);
    this.lifecycle.forget(
      this.lifecycle.key(expectedUrl ?? (await this.config()).url, profileId),
    );
    return true;
  }
  async environmentConfiguration(profileId: string) {
    const response = await this.call("/browser/detail", { id: profileId });
    const data = response.data;
    if (
      !data ||
      data.id !== profileId ||
      !data.browserFingerPrint ||
      typeof data.browserFingerPrint !== "object"
    )
      throw new AppError(
        "BIT_PROFILE_INVALID",
        "比特未返回完整环境配置，请确认配置仍存在且具有访问权限。",
      );
    if (changesProxyOnLaunch(data))
      throw new AppError(
        "BIT_ROTATING_PROXY",
        "此环境使用提取 IP，且每次打开都会提取新 IP。请在比特客户端关闭该环境的每次打开提取新 IP 后重试。",
      );
    // Whitelist configuration only: never retain or return profile cookies or saved website credentials.
    const fingerprint = Object.fromEntries(
      Object.entries(data.browserFingerPrint)
        .filter(
          ([key]) =>
            ![
              "id",
              "seq",
              "browserId",
              "createdBy",
              "createdTime",
              "updateBy",
              "updateTime",
            ].includes(key),
        )
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    const config = {
      proxyMethod: data.proxyMethod,
      proxyType: data.proxyType,
      host: data.host,
      port: data.port,
      proxyUserName: data.proxyUserName,
      proxyPassword: data.proxyPassword,
      dynamicIpUrl: data.dynamicIpUrl,
      isGlobalProxyInfo: data.isGlobalProxyInfo,
      fingerprint,
    };
    return {
      signature: createHash("sha256")
        .update(JSON.stringify(config))
        .digest("hex"),
      proxy:
        data.proxyType === "noproxy"
          ? ("direct" as const)
          : ("configured" as const),
      stopWhileNetError: data.stopWhileNetError === true,
    };
  }
  async environmentExitIp(profileId: string, headless = false) {
    const read = (context: BrowserContext) => browserExitIp(context);
    return headless
      ? this.withDriveProfile(profileId, false, read)
      : this.withProfile(profileId, read);
  }
  async assertProfileIdle(profileId: string) {
    const response = await this.call("/browser/pids", { ids: [profileId] });
    if (
      !response.data ||
      typeof response.data !== "object" ||
      Array.isArray(response.data)
    )
      throw new AppError(
        "BIT_PROFILE_STATUS_UNKNOWN",
        "无法确认指纹环境是否已关闭，请检查比特连接后重试。",
      );
    if (Number(response.data[profileId]) > 0)
      throw new AppError(
        "ENVIRONMENT_WINDOW_OPEN",
        "请先关闭此指纹环境的浏览器窗口，再修改配置或迁移账号；登录状态会保留。",
      );
  }
  async profiles(): Promise<BitBrowserProfile[]> {
    const windows: BitBrowserProfile[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < 1000; page++) {
      const response = await this.call("/browser/list", {
        page,
        pageSize: 100,
      });
      const rows = response.data?.list ?? response.data;
      if (!Array.isArray(rows))
        throw new AppError("BIT_SCHEMA_CHANGED", "比特窗口列表格式无法识别。");
      for (const r of rows as Record<string, any>[]) {
        if (!r || typeof r.id !== "string" || !r.id.trim())
          throw new AppError(
            "BIT_SCHEMA_CHANGED",
            "比特窗口缺少有效ID，未建立账号映射。",
          );
        if (seen.has(r.id))
          throw new AppError(
            "BIT_LIST_CHANGED",
            "读取期间窗口列表发生变化或分页重复，请重新刷新；未展示不完整结果。",
          );
        seen.add(r.id);
        windows.push({
          id: r.id,
          name: String(r.name || r.id).slice(0, 300),
          seq: typeof r.seq === "number" ? r.seq : null,
          groupId: String(r.groupId ?? "").slice(0, 200),
          groupName: String(r.groupName ?? "").slice(0, 200),
          remark: String(r.remark ?? "").slice(0, 2000),
        });
      }
      if (rows.length < 100) return windows;
    }
    throw new AppError(
      "TOO_MANY_WINDOWS",
      "窗口列表超出单次读取范围，未展示不完整结果，请在比特客户端整理后重试。",
    );
  }
  async windows() {
    return (await this.profiles()).map(({ id, name, seq }) => ({
      id,
      name,
      seq,
    }));
  }
  async open(binding: BrowserBinding, newPage = false) {
    await this.keepWindow(binding.windowId);
    const editor = validateEditorUrl(binding.platform, binding.editorUrl);
    await this.withContext(binding, async (context) => {
      // Reuse the editor without navigating away from an existing draft.
      const page = await findEnvironmentPage(
        context,
        `panxu:editor:${binding.id}:${new URL(editor).pathname}${newPage ? `:${Date.now()}:${Math.random()}` : ""}`,
        editor,
      );
      const navigation = await environmentPageStatus(context, page);
      await page.bringToFront();
      const current = page.url();
      const extensionText =
        new URL(current).protocol === "chrome-extension:"
          ? await page
              .locator("body")
              .innerText({ timeout: 3000 })
              .catch(() => "")
          : "";
      assertEditorPage(
        editor,
        current,
        extensionText.slice(0, 12000),
        navigation,
      );
    });
    return { opened: true, url: editor };
  }
  async withContext<T>(
    binding: BrowserBinding,
    action: (context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    validateEditorUrl(binding.platform, binding.editorUrl);
    const run = () =>
      this.withProfile(binding.windowId, action, undefined, {
        replacePages: true,
      });
    return this.lease ? this.lease(binding, run) : run();
  }
  async withProfile<T>(
    profileId: string,
    action: (context: BrowserContext) => Promise<T>,
    expectedUrl?: string,
    options: { replacePages?: boolean; mode?: BitWindowMode } = {},
  ): Promise<T> {
    const config = await this.config();
    const connector = expectedUrl ?? config.url;
    if (connector !== config.url)
      throw new AppError(
        "BIT_CONNECTION_CHANGED",
        "比特连接地址已变化，请重新读取窗口列表后操作。",
      );
    const local = validateLoopback(connector);
    if (local.pathname !== "/" && local.pathname !== "")
      throw new AppError(
        "INVALID_LOCAL_URL",
        "比特接口应填写服务根地址，不包含路径。",
      );
    const preference =
      options.mode ?? this.readWindowMode?.(connector, profileId) ?? null;
    const key = this.lifecycle.key(connector, profileId);
    this.lifecycle.begin(key);
    try {
      // A live, exact profile is already the requested environment. Reusing its
      // attested PID/lock/CDP endpoint avoids Local API launch calls (and their
      // timeouts) for every identity read and business action. No process changes.
      let endpoint = await this.existingEndpoint(profileId);
      let launched = false;
      if (!endpoint) {
        try {
          const response = await this.call(
            "/browser/open",
            {
              id: profileId,
              loadExtensions: true,
              ignoreDefaultUrls: true,
              newPageUrl: "about:blank",
              args: this.launchArgs(preference === "headless"),
            },
            connector,
          );
          endpoint = String(response.data?.ws ?? "");
          launched = true;
        } catch (error) {
          if (
            !(error instanceof AppError) ||
            error.code !== "BIT_ERROR" ||
            !error.message.includes("打开窗口失败")
          )
            throw error;
          // A browser may outlive the client's registry. Only reconnect to the
          // locally attested process of this exact profile; retain all auth errors.
          const existing = await this.existingEndpoint(profileId);
          if (!existing) throw error;
          endpoint = existing;
        }
      }
      const debug = validateLoopback(endpoint, true);
      if (!["ws:", "wss:"].includes(debug.protocol))
        throw new AppError(
          "BIT_DEBUG_ADDRESS",
          "比特未返回本机WebSocket调试地址。",
        );
      const browser = await chromium.connectOverCDP(endpoint, {
        timeout: 15_000,
        noDefaults: true,
      });
      try {
        const context = browser.contexts()[0];
        if (!context)
          throw new AppError("BIT_CONTEXT_MISSING", "未连接到指定指纹窗口。");
        if (preference) {
          const mode = await readBitBrowserMode(
            browser,
            endpoint,
            profileId,
            () => this.profilePid(profileId, connector),
          );
          if (!mode || mode.headless !== (preference === "headless"))
            throw new AppError(
              "BIT_MODE_MISMATCH",
              "浏览器当前模式与所选模式不一致，请在窗口详情中切换模式后重试。",
            );
        }
        await this.lifecycle.attach(
          key,
          endpoint,
          context,
          async () => {
            const pids = (
              await this.call("/browser/pids", { ids: [profileId] }, connector)
            ).data;
            const mode = await browserProcessMode(
              Number(pids?.[profileId]),
              profileId,
              Number(debug.port),
              debug.pathname,
              this.lifecycle.token,
            );
            return mode?.owned === true;
          },
          { freshLaunch: launched, profileId },
        );
        await this.lifecycle.cleanOperationPages(key, context);
        try {
          return await withBrowserPageOperation(
            context,
            () => action(context),
            () => this.lifecycle.canCleanOperation(key),
            options.replacePages ?? (launched || undefined),
          );
        } finally {
          await this.lifecycle.cleanOperationPages(key, context);
        }
      } finally {
        for (const context of browser.contexts())
          await freezePageLedger(context).catch(() => {});
        await browser.close();
      } // CDP disconnects the client; the existing BitBrowser window is not closed.
    } finally {
      this.lifecycle.end(key);
    }
  }
  /** Adopt an idle associated window. The saved mode controls fresh launches. */
  async withDriveProfile<T>(
    profileId: string,
    allowHeadful: boolean,
    action: (
      context: BrowserContext,
      mode: { headless: boolean; owned: boolean },
    ) => Promise<T>,
    expectedUrl?: string,
  ): Promise<T> {
    const connector = expectedUrl ?? (await this.config()).url;
    const preference = this.readWindowMode?.(connector, profileId) ?? null;
    const key = this.lifecycle.key(connector, profileId);
    if (this.lifecycle.info(key).busy)
      throw new AppError("ENVIRONMENT_BUSY", "关联浏览器环境正在执行其他操作。");
    this.lifecycle.begin(key);
    try {
      const profile = (
        await this.call("/browser/detail", { id: profileId }, expectedUrl)
      ).data;
      if (!profile || profile.id !== profileId)
        throw new AppError("BIT_PROFILE_INVALID", "未读取到所选比特环境。");
      if (
        profile.randomFingerprint === true ||
        profile.clearCookiesBeforeLaunch === true
      )
        throw new AppError(
          "BIT_DRIVE_PROFILE_UNSTABLE",
          "后台环境需要保留登录态与固定指纹，请在比特中关闭每次启动随机指纹及启动清理 Cookie。",
        );
      let endpoint = await this.existingEndpoint(profileId);
      let launched = false;
      if (!endpoint) {
        const response = await this.call(
          "/browser/open",
          {
            id: profileId,
            args: this.launchArgs(preference !== "headful"),
            loadExtensions: true,
            ignoreDefaultUrls: true,
            newPageUrl: "about:blank",
          },
          connector,
        );
        endpoint = String(response.data?.ws ?? "");
        launched = true;
      }
      const debug = validateLoopback(endpoint, true);
      if (!["ws:", "wss:"].includes(debug.protocol))
        throw new AppError(
          "BIT_DEBUG_ADDRESS",
          "比特未返回有效的本机调试地址。",
        );
      const browser = await chromium.connectOverCDP(endpoint, {
        timeout: 15000,
        noDefaults: true,
      });
      try {
        let mode = await readBitBrowserMode(browser, endpoint, profileId, () =>
          this.profilePid(profileId, connector),
        );
        if (
          launched && preference &&
          (!mode || mode.headless !== (preference === "headless"))
        )
          throw new AppError(
            "BIT_MODE_MISMATCH",
            "浏览器当前模式与所选模式不一致，请在窗口详情中切换模式后重试。",
          );
        if (!mode && !allowHeadful)
          throw new AppError(
            "BIT_HEADLESS_UNKNOWN",
            "无法核验关联浏览器的运行状态，请检查该环境后重试。",
          );
        mode ??= { headless: false, owned: false };
        const context = browser.contexts()[0];
        if (!context)
          throw new AppError("BIT_CONTEXT_MISSING", "未连接到指定比特环境。");
        await this.lifecycle.attach(
          key,
          endpoint,
          context,
          async () => {
            const pids = (
              await this.call("/browser/pids", { ids: [profileId] }, connector)
            ).data;
            const mode = await browserProcessMode(
              Number(pids?.[profileId]),
              profileId,
              Number(debug.port),
              debug.pathname,
              this.lifecycle.token,
            );
            return mode?.owned === true;
          },
          { freshLaunch: launched, profileId },
        );
        await this.lifecycle.cleanOperationPages(key, context);
        try {
          return await withBrowserPageOperation(
            context,
            () => action(context, mode),
            () => this.lifecycle.canCleanOperation(key),
            launched,
          );
        } finally {
          await this.lifecycle.cleanOperationPages(key, context);
        }
      } finally {
        for (const context of browser.contexts())
          await freezePageLedger(context).catch(() => {});
        await browser.close();
      }
    } finally {
      this.lifecycle.end(key);
    }
  }
  async stopDriveHeadless(profileId: string, expectedUrl?: string) {
    if (!(await this.runningProfiles([profileId])).has(profileId)) return;
    const mode = await this.withDriveProfile(
      profileId,
      true,
      async (context, mode) => {
        if (mode.headless && mode.owned) {
          for (const page of context.pages()) {
            if (!page.isClosed() && (await hasBrowserPageDraft(page)))
              throw new AppError(
                "BIT_DRAFT_PROTECTED",
                "此后台环境包含未提交草稿或无法确认的编辑状态，已保留窗口。请先处理草稿，再打开可见窗口。",
              );
          }
        }
        return mode;
      },
      expectedUrl,
    );
    if (mode.headless && !mode.owned)
      throw new AppError(
        "BIT_HEADLESS_NOT_OWNED",
        "此环境由其他程序以无头模式运行，请先在比特中关闭，再打开登录窗口。",
      );
    if (mode.headless && mode.owned)
      await this.closeProfile(profileId, expectedUrl);
  }
}
