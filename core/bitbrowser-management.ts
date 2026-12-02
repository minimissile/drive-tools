import { requireOperationPage } from "./browser-page-operation";
import type { BitBrowser } from "./bitbrowser";
import type { BrowserEnvironments } from "./browser-environments";
import type {
  BrowserEnvironmentView,
  EnvironmentAccountRef,
} from "../shared/browser-environments";
import type {
  BitBrowserAccountState,
  BitBrowserDiagnostic,
  BitBrowserWindows,
  BitProfileCommand,
  BitWindowMode,
  BitWindowModeStatus,
} from "../shared/bitbrowser";
import { AppError, safeMessage } from "./errors";
import { now } from "./database";

/** Coordinates explicit controls without letting a window list mutate account state. */
export class BitBrowserManagement {
  private active = new Set<string>();
  private timer: ReturnType<typeof setInterval>;
  private sweeping = false;
  constructor(
    private deps: {
      bit: BitBrowser;
      environments: BrowserEnvironments;
      connector(): string;
      accountState(ref: EnvironmentAccountRef): BitBrowserAccountState;
      pendingOperations(refs: EnvironmentAccountRef[]): string[];
      readWindowMode(
        connector: string,
        profileId: string,
      ): BitWindowMode | null;
      saveWindowMode(
        connector: string,
        profileId: string,
        mode: BitWindowMode,
      ): void;
      readIdlePolicy(key: string): number;
      saveIdlePolicy(key: string, minutes: number): void;
      openAccount(ref: EnvironmentAccountRef): Promise<unknown>;
    },
  ) {
    this.timer = setInterval(() => {
      void this.sweepIdle();
    }, 60_000);
    this.timer.unref();
  }
  dispose() {
    clearInterval(this.timer);
  }

  get isBusy() {
    return this.active.size > 0;
  }

  private assertConnector(key: string) {
    if (!key || key !== this.deps.connector())
      throw new AppError(
        "BIT_CONNECTION_CHANGED",
        "比特连接地址已变化，请重新读取窗口列表后操作。",
      );
  }

  private environment(profileId: string) {
    return this.deps.environments
      .list()
      .find(
        (env) => env.engine === "bitbrowser" && env.profileId === profileId,
      );
  }

  private assertEnvironmentConnector(env?: BrowserEnvironmentView) {
    if (env?.connectorKey && env.connectorKey !== this.deps.connector())
      throw new AppError(
        "ENVIRONMENT_CONNECTOR_CHANGED",
        "此环境登记于另一个比特服务，请恢复原连接后操作。",
      );
  }

  async list(): Promise<BitBrowserWindows> {
    const connectorKey = this.deps.connector();
    const profiles = await this.deps.bit.profiles();
    let running: Set<string> | null = null;
    let statusError = "";
    try {
      running = await this.deps.bit.runningProfiles(
        profiles.map((profile) => profile.id),
      );
    } catch (error) {
      statusError = `运行状态读取失败：${safeMessage(error)} 窗口列表已保留，请刷新重试。`;
    }
    this.assertConnector(connectorKey);
    return {
      connectorKey,
      checkedAt: now(),
      statusError,
      windows: profiles.map((profile) => ({
        ...profile,
        running: running ? running.has(profile.id) : null,
      })),
    };
  }

  async diagnose(input: BitProfileCommand): Promise<BitBrowserDiagnostic> {
    this.assertConnector(input.connectorKey);
    const env = this.environment(input.profileId);
    const blockers: string[] = [];
    try {
      this.assertEnvironmentConnector(env);
    } catch (error) {
      blockers.push(safeMessage(error));
    }
    if (env?.busy)
      blockers.push("环境有执行中或排队的任务，请回到原业务完成或取消。");
    if (this.active.has(input.profileId))
      blockers.push("窗口控制操作正在进行，请等待完成。");
    for (const ref of env?.accounts ?? []) {
      try {
        this.deps.environments.assertAccountIdle(ref);
      } catch (error) {
        const message = safeMessage(error);
        if (!blockers.includes(message)) blockers.push(message);
      }
    }
    let configuration: BitBrowserDiagnostic["configuration"] = null;
    let configurationError = "";
    try {
      configuration = await this.deps.bit.profileDetails(input.profileId);
    } catch (error) {
      configurationError = safeMessage(error);
    }
    this.assertConnector(input.connectorKey);
    return {
      checkedAt: now(),
      configuration,
      configurationError,
      blockers,
      accounts: (env?.accounts ?? []).map((ref) => this.deps.accountState(ref)),
      pendingOperations: this.deps.pendingOperations(env?.accounts ?? []),
    };
  }

  private async control<T>(input: BitProfileCommand, action: () => Promise<T>) {
    this.assertConnector(input.connectorKey);
    if (this.active.has(input.profileId))
      throw new AppError(
        "BIT_WINDOW_BUSY",
        "此窗口正在处理其他控制操作，请等待完成。",
      );
    this.assertEnvironmentConnector(this.environment(input.profileId));
    this.active.add(input.profileId);
    try {
      return await action();
    } finally {
      this.active.delete(input.profileId);
    }
  }

  async windowMode(input: BitProfileCommand): Promise<BitWindowModeStatus> {
    this.assertConnector(input.connectorKey);
    this.assertEnvironmentConnector(this.environment(input.profileId));
    const status = await this.deps.bit.windowModeStatus(
      input.profileId,
      input.connectorKey,
    );
    this.assertConnector(input.connectorKey);
    const preference = this.deps.readWindowMode(
      input.connectorKey,
      input.profileId,
    );
    return {
      ...status,
      mode: preference ?? status.actual ?? "headful",
      explicit: preference !== null,
    };
  }
  setWindowMode(input: BitProfileCommand & { mode: BitWindowMode }) {
    return this.control(input, async () => {
      const env = this.environment(input.profileId);
      if (env?.busy)
        throw new AppError(
          "ENVIRONMENT_BUSY",
          "环境有执行中或排队的任务，请完成后再切换模式。",
        );
      for (const ref of env?.accounts ?? [])
        this.deps.environments.assertAccountIdle(ref);
      if (this.deps.pendingOperations(env?.accounts ?? []).length)
        throw new AppError(
          "BIT_PENDING_OPERATION",
          "此环境有待核对的业务结果，请先处理后再切换模式。",
        );
      const options = { invalidate: false };
      const change = async () => {
        const result = await this.deps.bit.changeWindowMode(
          input.profileId,
          input.connectorKey,
          input.mode,
          () => {
            options.invalidate = true;
          },
        );
        this.assertConnector(input.connectorKey);
        this.deps.saveWindowMode(
          input.connectorKey,
          input.profileId,
          input.mode,
        );
        this.deps.bit.lifecycle.touch(this.pageKey(input));
        return {
          mode: input.mode,
          actual: result.running ? input.mode : null,
          running: result.running,
          restarted: result.restarted,
          explicit: true,
        };
      };
      return env
        ? this.deps.environments.controlWindow(
            env.id,
            change,
            env.revision,
            options,
          )
        : change();
    });
  }

  private pageKey(input: BitProfileCommand) {
    return this.deps.bit.lifecycle.key(input.connectorKey, input.profileId);
  }
  async pages(input: BitProfileCommand) {
    this.assertConnector(input.connectorKey);
    this.assertEnvironmentConnector(this.environment(input.profileId));
    const key = this.pageKey(input);
    const info = this.deps.bit.lifecycle.info(key);
    const counts = info.busy
      ? { temporary: 0, protected: 0, closed: 0, connected: false }
      : await this.deps.bit.lifecycle.inspect(key);
    this.assertConnector(input.connectorKey);
    return { ...counts, ...info, idleMinutes: this.deps.readIdlePolicy(key) };
  }
  idlePolicy(input: BitProfileCommand & { idleMinutes: number }) {
    this.assertConnector(input.connectorKey);
    this.assertEnvironmentConnector(this.environment(input.profileId));
    this.deps.saveIdlePolicy(this.pageKey(input), input.idleMinutes);
    this.deps.bit.lifecycle.touch(this.pageKey(input));
    return true;
  }
  cleanPages(input: BitProfileCommand) {
    return this.control(input, async () => {
      const env = this.environment(input.profileId);
      const clean = async () => {
        const key = this.pageKey(input);
        const result = await this.deps.bit.lifecycle.inspect(key, true);
        return {
          ...result,
          ...this.deps.bit.lifecycle.info(key),
          idleMinutes: this.deps.readIdlePolicy(key),
        };
      };
      if (env?.busy)
        throw new AppError(
          "ENVIRONMENT_BUSY",
          "环境有执行中或排队的任务，请稍后清理。",
        );
      for (const ref of env?.accounts ?? [])
        this.deps.environments.assertAccountIdle(ref);
      return env
        ? this.deps.environments.controlWindow(env.id, clean, env.revision, {
            invalidate: false,
          })
        : clean();
    });
  }
  async sweepIdle(clock = Date.now()) {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      for (const key of this.deps.bit.lifecycle.candidates()) {
        try {
          const [connectorKey, profileId] = JSON.parse(key) as [string, string];
          if (connectorKey !== this.deps.connector()) continue;
          const input = { connectorKey, profileId };
          const minutes = this.deps.readIdlePolicy(key);
          const info = this.deps.bit.lifecycle.info(key);
          if (
            !minutes ||
            info.owner !== "panxu" ||
            info.busy ||
            !info.lastUsed ||
            clock - info.lastUsed < minutes * 60_000
          )
            continue;
          const env = this.environment(profileId);
          if (
            !env ||
            env.busy ||
            this.deps.pendingOperations(env.accounts).length
          )
            continue;
          const eligible = await this.deps.bit.lifecycle.inspect(key);
          if (!eligible.connected || eligible.protected) continue;
          await this.control(input, () =>
            this.deps.environments.controlWindow(
              env.id,
              async () => {
                // Recheck under the environment control lease; no checks may open a browser.
                const current = this.deps.bit.lifecycle.info(key);
                if (
                  current.owner !== "panxu" ||
                  current.busy ||
                  !current.lastUsed ||
                  clock - current.lastUsed < minutes * 60_000
                )
                  return;
                const pages = await this.deps.bit.lifecycle.inspect(key);
                if (pages.connected && !pages.protected)
                  await this.deps.bit.closeProfile(profileId, connectorKey);
              },
              env.revision,
            ),
          );
        } catch {
          /* Fail closed: network, ownership or business uncertainty retains the window. */
        }
      }
    } finally {
      this.sweeping = false;
    }
  }

  open(input: BitProfileCommand) {
    return this.control(input, async () => {
      await this.deps.bit.keepWindow(input.profileId, input.connectorKey);
      const env = this.environment(input.profileId);
      const drive = env?.accounts.find((a) => a.kind === "drive");
      const target = drive ?? env?.accounts.find(
        (a) => a.kind === "website" && a.platform === "tieba",
      );
      if (target) {
        await this.deps.openAccount(target);
        return true;
      }
      const action = () =>
        this.deps.bit.withProfile(
          input.profileId,
          async (context) => {
            const page =
              context
                .pages()
                .find(
                  (page) => !page.isClosed() && page.url() === "about:blank",
                ) ?? (await context.newPage());
            requireOperationPage(context, page);
            await page.bringToFront();
            return true;
          },
          input.connectorKey,
        );
      return env
        ? this.deps.environments.runEnvironment(env.id, "window:open", action)
        : action();
    });
  }

  close(input: BitProfileCommand & { expectedRevision?: number }) {
    return this.control(input, async () => {
      const env = this.environment(input.profileId);
      const action = async () => {
        this.assertConnector(input.connectorKey);
        await this.deps.bit.closeProfile(input.profileId, input.connectorKey);
        return true;
      };
      return env
        ? this.deps.environments.controlWindow(
            env.id,
            action,
            input.expectedRevision,
          )
        : action();
    });
  }

  openAccount(input: BitProfileCommand & { account: EnvironmentAccountRef }) {
    return this.control(input, async () => {
      const env = this.deps.environments.forAccount(input.account);
      if (env.engine !== "bitbrowser" || env.profileId !== input.profileId)
        throw new AppError(
          "ENVIRONMENT_CHANGED",
          "账号关联的窗口已变化，请刷新列表后操作。",
        );
      this.assertEnvironmentConnector({ ...env, accounts: [], busy: false });
      await this.deps.bit.keepWindow(input.profileId, input.connectorKey);
      await this.deps.openAccount(input.account);
      return true;
    });
  }
}
