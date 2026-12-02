import type { BrowserContext } from "playwright-core";
import type { EnvironmentAccountRef } from "../shared/browser-environments";
import type { BrowserEnvironments } from "./browser-environments";
import type { BitBrowser } from "./bitbrowser";
import { AppError } from "./errors";

/** Caller holds the environment lease; visible opens additionally require window-control guards. */
export async function withEnvironmentBrowser<T>(
  environments: BrowserEnvironments,
  bit: BitBrowser,
  ref: EnvironmentAccountRef,
  action: (context: BrowserContext) => Promise<T>,
  visible = false,
): Promise<T> {
  const env = environments.forAccount(ref);

  if (env.engine !== "bitbrowser")
    throw new AppError(
      "ENVIRONMENT_ENGINE_MISMATCH",
      "此操作需要指纹浏览器环境。",
    );
  if (visible) await bit.keepWindow(env.profileId, env.connectorKey);
  const sharesDrive = environments
    .list()
    .find((e) => e.id === env.id)
    ?.accounts.some((a) => a.kind === "drive");
  const isZhihu = environments
    .list()
    .find((e) => e.id === env.id)
    ?.accounts.some(
      (a) => a.kind === ref.kind && a.id === ref.id && a.platform === "zhihu",
    );
  const isTieba = environments
    .list()
    .find((e) => e.id === env.id)
    ?.accounts.some(
      (a) => a.kind === ref.kind && a.id === ref.id && a.platform === "tieba",
    );
  // A forum job may share a profile with a drive account without becoming a
  // drive background request. Keep the held lease and reuse the current profile.
  if (isTieba && !visible)
    return bit.withProfile(env.profileId, action, env.connectorKey, {
      replacePages: false,
    });
  if ((sharesDrive || isZhihu) && !visible)
    return bit.withDriveProfile(env.profileId, false, action, env.connectorKey);
  if ((sharesDrive || isZhihu) && visible && await bit.preferredWindowMode(env.profileId, env.connectorKey) === null)
    return bit
      .stopDriveHeadless(env.profileId, env.connectorKey)
      .then(() =>
        bit.withProfile(env.profileId, action, env.connectorKey, {
          replacePages: visible,
        }),
      );
  return bit.withProfile(env.profileId, action, env.connectorKey, {
    replacePages: visible || undefined,
  });
}
