import type { IpcMethod, IpcValue } from "../shared/ipc";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers";
import { websiteProviderSchema } from "../shared/website-accounts";
import {
  websiteLoginSpecs,
  websiteNavigationAllowed,
} from "../desktop/website-session-policy";

test("5118 uses a native environment and saves a verified local session without inventing a UID", async () => {
  const f = await fixture();
  const invoke = <M extends IpcMethod>(method: M, args?: unknown) =>
    f.app.invoke(method, args) as Promise<IpcValue<M>>;
  try {
    let loggedIn = false;
    f.ports.websiteSessions = {
      isOpen: () => false,
      login: async () => {
        loggedIn = true;
      },
      clear: async () => {},
      invalidate: async () => {},
      status: async () => ({
        hasSession: false,
        uid: null,
        windowOpen: false,
        error: null,
      }),
      verify: async () => ({
        hasSession: loggedIn,
        sessionOnly: true,
        uid: null,
        nickname: "运营账号",
        checkedAt: new Date().toISOString(),
        windowOpen: false,
        error: null,
      }),
    };
    const a = await invoke("websiteAccounts.add", { provider: "5118" });
    assert.equal(a.alias, "5118 1");
    const ref = { kind: "website" as const, id: a.id };
    assert.equal(f.app.environments.forAccount(ref).engine, "electron");
    await invoke("websiteAccounts.login", { id: a.id });
    const checked = await invoke("websiteAccounts.check", { id: a.id });
    assert.equal(checked.status, "connected");
    assert.equal(checked.uid, null);
    assert.equal(checked.sessionOnly, true);
    assert.equal(checked.nickname, "运营账号");
    assert.match(checked.message, /5118/);
    assert.ok(f.app.environments.identityCurrent(ref));
    const bit = await f.app.environments.save({
      name: "指纹环境",
      engine: "bitbrowser",
      profileId: "5118-native-only",
    });
    await assert.rejects(
      invoke("websiteAccounts.add", {
        provider: "5118",
        environmentId: bit.id,
      }),
      { code: "WEBSITE_NATIVE_SESSION" },
    );
    assert.throws(() => f.app.environments.registerAccount(ref, bit.id), {
      code: "WEBSITE_NATIVE_SESSION",
    });
    assert.equal(f.app.environments.forAccount(ref).engine, "electron");
    loggedIn = false;
    assert.equal(
      (await invoke("websiteAccounts.check", { id: a.id })).status,
      "disconnected",
    );
    assert.equal(
      f.app.db.get<{ n: number }>(
        "SELECT count(*) n FROM website_accounts WHERE provider='5118'",
      )?.n,
      1,
    );
  } finally {
    await f.cleanup();
  }
});

test("5118 login navigation is restricted to official HTTPS hosts; Shimo remains supported in storage", () => {
  assert.equal(
    websiteLoginSpecs["5118"].home,
    "https://account.5118.com/signin",
  );
  for (const url of [
    "https://account.5118.com/signin",
    "https://www.5118.com/",
    "https://ci.5118.com/",
    "https://open.weixin.qq.com/connect/qrconnect",
  ])
    assert.ok(websiteNavigationAllowed("5118", url));
  for (const url of [
    "http://account.5118.com/",
    "https://account.5118.com.attacker.test/",
    "https://www.5118.com:8443/",
    "https://user:password@www.5118.com/",
    "javascript:alert(1)",
  ])
    assert.equal(websiteNavigationAllowed("5118", url), false);
  assert.equal(websiteProviderSchema.parse("shimo"), "shimo");
  assert.equal(websiteProviderSchema.parse("5118"), "5118");
});
