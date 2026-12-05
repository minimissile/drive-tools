import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Database } from "../core/database";
import { SecretStore } from "../core/secrets";
import { BrowserEnvironments } from "../core/browser-environments";
import { WebsiteAccounts } from "../core/website-accounts";
import type { AppPorts } from "../core/ports";
import {
  BaiduMarketingCredentials,
  type BaiduMarketingCookie,
} from "../core/baidu-marketing-credentials";
import { sendBaiduMarketingRequest } from "../core/baidu-marketing-api";
import { parseBaiduData } from "../core/baidu-research";
import type { WebsiteAccount } from "../shared/website-accounts";

const account: WebsiteAccount = {
  id: "web_marketing",
  provider: "baidu-marketing",
  alias: "营销",
  uid: "94200132",
  status: "connected",
  createdAt: "",
  updatedAt: "",
};
const productCookie = (
  name: string,
  value: string,
  extra: Partial<BaiduMarketingCookie> = {},
): BaiduMarketingCookie => ({
  name,
  value,
  domain: name.endsWith("590") ? "cdp.baidu.com" : "fengchao.baidu.com",
  path: "/",
  secure: true,
  httpOnly: true,
  hostOnly: true,
  ...extra,
});
const loggedCookies = () => [
  productCookie("CPTK_3", "fixture-session-token"),
  productCookie("CPID_3", account.uid!),
  productCookie("CPTK_590", "fixture-industry-token"),
];
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "baidu-api-credentials-")),
    db = new Database(join(dir, "test.db"));
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const key = randomBytes(32);
  const store = new SecretStore(db, {
    available: () => true,
    encrypt: async (text) => {
      const iv = randomBytes(12),
        c = createCipheriv("aes-256-gcm", key, iv);
      const bytes = Buffer.concat([c.update(text, "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), bytes]).toString("base64");
    },
    decrypt: async (text) => {
      const b = Buffer.from(text, "base64"),
        d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString(
        "utf8",
      );
    },
  });
  let cookies = loggedCookies();
  let restored = 0;
  const port = {
    get: async ({ url }: { url: string }) =>
      cookies.filter((c) =>
        new URL(url).hostname.endsWith(c.domain.replace(/^\./, "")),
      ),
    set: async (
      c: Omit<BaiduMarketingCookie, "hostOnly" | "domain"> & {
        domain?: string;
        url: string;
      },
    ) => {
      restored++;
      cookies.push({
        ...c,
        domain: c.domain ?? new URL(c.url).hostname,
        hostOnly: !c.domain,
      } as BaiduMarketingCookie);
    },
    flushStore: async () => {},
  };
  const fresh = (scope = "account-and-profile") =>
    new BaiduMarketingCredentials(() => store, scope, port, account.uid);
  return {
    dir,
    db,
    store,
    fresh,
    get cookies() {
      return cookies;
    },
    set cookies(v) {
      cookies = v;
    },
    get restored() {
      return restored;
    },
  };
}

test("加密保存 token 与两类签名，重启丢失 session cookies 后恢复并直接发送 API", async (t) => {
  const f = await fixture(t),
    first = f.fresh();
  await first.capture("fengchao.baidu.com", {
    uid: account.uid!,
    headers: {
      ds: "keyword-ds",
      tk: "keyword-tk",
      Authorization: "never-save-this",
    },
  });
  await first.capture("cdp.baidu.com", {
    headers: { ds: "industry-ds", tk: "industry-tk" },
  });
  const encrypted = f.db.get<{ value: string }>(
    "SELECT value FROM secrets",
  )!.value;
  assert.ok(!encrypted.includes("fixture-session-token"));
  assert.ok(
    !(await f.store.get("account-and-profile"))!.includes("never-save-this"),
  );
  f.cookies = []; // A fresh browser process discarded session-only cookies.
  const restarted = f.fresh(),
    auth = await restarted.read();
  assert.equal(auth.token, "fixture-session-token");
  assert.equal(auth.industryToken, "fixture-industry-token");
  assert.deepEqual(auth.headers, { ds: "keyword-ds", tk: "keyword-tk" });
  assert.deepEqual(auth.industryHeaders, {
    ds: "industry-ds",
    tk: "industry-tk",
  });
  assert.equal(f.restored, 3);
  let calls = 0;
  for (const host of ["fengchao.baidu.com", "cdp.baidu.com"]) {
    const result = await sendBaiduMarketingRequest(
      account,
      auth,
      { host, path: "fixture/read-only", params: { seed: "资料" } },
      async (url, init) => {
        calls++;
        assert.equal(new URL(url).hostname, host);
        const body = init.body as URLSearchParams;
        assert.equal(body.get("userid"), account.uid);
        assert.equal(
          body.get("token"),
          host === "cdp.baidu.com" ? auth.industryToken : auth.token,
        );
        assert.equal(
          new Headers(init.headers).get("tk"),
          host === "cdp.baidu.com" ? "industry-tk" : "keyword-tk",
        );
        assert.equal(init.redirect, "error");
        return new Response('{"status":0,"data":{"ok":true}}');
      },
    );
    assert.equal(result.userId, account.uid);
  }
  assert.equal(calls, 2);
});

test("内置营销账号环境修订后，直接查询恢复本地凭据核验，不打开登录窗口", async (t) => {
  const f = await fixture(t),
    credentials = f.fresh();
  await credentials.read();
  f.cookies = [];
  const restarted = f.fresh();
  let opened = 0;
  const status = async () => {
    const a = await restarted.read();
    return {
      hasSession: !!a.token && !a.invalid,
      uid: a.uid,
      windowOpen: false,
      error: null,
    };
  };
  const ports = {
    browserEnvironments: {
      prepare: async () => {},
      assertIdle: async () => {},
      checkNetwork: async () => "203.0.113.10",
    },
    websiteSessions: {
      isOpen: () => false,
      status,
      verify: status,
      login: async () => {
        opened++;
      },
      invalidate: () => restarted.invalidate(),
      clear: async () => {},
    },
  } as unknown as AppPorts;
  const environments = new BrowserEnvironments(
    f.db,
    f.store,
    ports,
    f.dir,
    () => {},
  );
  const accounts = new WebsiteAccounts(f.db, ports, () => {}, environments);
  const a = accounts.add("baidu-marketing"),
    ref = { kind: "website" as const, id: a.id };
  await accounts.verify(a.id);
  environments.invalidateIdentity(ref);
  assert.equal(accounts.get(a.id).unverified, true);
  const result = await accounts.use(a.id, "baidu-marketing", async (current) =>
    sendBaiduMarketingRequest(
      current,
      await restarted.read(),
      { host: "fengchao.baidu.com", path: "fixture/read-only", params: {} },
      async () => new Response('{"status":0,"data":{}}'),
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(opened, 0);
  assert.ok(environments.identityCurrent(ref));
});

test("Cookie 更新立即保存，显式退出不复活旧 token；凭据读取失败可重试", async (t) => {
  const f = await fixture(t),
    credentials = f.fresh();
  await credentials.read();
  f.cookies = loggedCookies().map((c) =>
    c.name === "CPTK_3" ? { ...c, value: "rotated-token" } : c,
  );
  await credentials.cookieChanged(f.cookies[0], false, "explicit");
  f.cookies = [];
  const restored = f.fresh();
  assert.equal((await restored.read()).token, "rotated-token");
  f.cookies = [];
  await restored.cookieChanged(
    productCookie("CPTK_3", "rotated-token"),
    true,
    "explicit",
  );
  assert.equal((await f.fresh().read()).token, undefined);
  f.cookies = loggedCookies();
  await credentials.read();
  f.cookies = [];
  await f
    .fresh()
    .cookieChanged(
      productCookie("CPTK_3", "fixture-session-token"),
      true,
      "explicit",
    );
  assert.equal(
    (await f.fresh().read()).token,
    undefined,
    "冷启动时收到退出事件也不能恢复旧 token",
  );
  const get = f.store.get.bind(f.store);
  let fail = true;
  f.store.get = async (key) => {
    if (fail) throw Error("keychain unavailable");
    return get(key);
  };
  const retry = f.fresh();
  await assert.rejects(retry.read(), /keychain unavailable/);
  fail = false;
  assert.equal((await retry.read()).token, undefined);
});

test("明确失效跨重启保留，签名变动不能复活失效 token，新 token 才能恢复", async (t) => {
  const f = await fixture(t),
    saved = f.fresh();
  await saved.read();
  await saved.invalidate();
  f.cookies = [];
  const restarted = f.fresh();
  assert.equal((await restarted.read()).invalid, true);
  await restarted.capture("fengchao.baidu.com", {
    headers: { tk: "new-header" },
  });
  assert.equal((await restarted.read()).invalid, true);
  await assert.rejects(
    sendBaiduMarketingRequest(
      account,
      await restarted.read(),
      { host: "fengchao.baidu.com", path: "fixture", params: {} },
      async () => {
        throw Error("must not send");
      },
    ),
    { code: "BAIDU_LOGIN_REQUIRED" },
  );
  f.cookies = loggedCookies().map((c) =>
    c.name === "CPTK_3" ? { ...c, value: "new-token" } : c,
  );
  assert.equal((await restarted.read()).invalid, false);
});

test("主动退出或过期凭据不复活；新环境不读取旧环境，账号切换不混用原 UID", async (t) => {
  const f = await fixture(t),
    saved = f.fresh();
  await saved.read();
  f.cookies = [];
  await saved.read();
  assert.equal((await f.fresh().read()).token, undefined);
  f.cookies = loggedCookies();
  await saved.read();
  f.cookies = [];
  assert.equal((await f.fresh("another-profile").read()).token, undefined);
  f.cookies = [
    productCookie("CPTK_3", "different-token"),
    productCookie("CPID_3", "987654"),
  ];
  const changed = await f.fresh().read();
  assert.equal(changed.uid, "987654");
  f.cookies = [];
  assert.equal(
    (await f.fresh().read()).uid,
    "987654",
    "重启不能用本地旧 UID 掩盖已经观察到的换号",
  );
  await assert.rejects(
    sendBaiduMarketingRequest(
      account,
      changed,
      { host: "fengchao.baidu.com", path: "fixture", params: {} },
      async () => {
        throw Error("must not send");
      },
    ),
    { code: "BAIDU_LOGIN_REQUIRED" },
  );
});

test("过期 Cookie 和 NLI 不视作可用 token，网络或 403 不清除可重用凭据", async (t) => {
  const f = await fixture(t);
  f.cookies = loggedCookies().map((c) =>
    c.name === "CPTK_3" ? { ...c, expirationDate: Date.now() / 1000 - 1 } : c,
  );
  const saved = f.fresh();
  assert.equal((await saved.read()).token, undefined);
  f.cookies = loggedCookies().map((c) =>
    c.name === "CPTK_3" ? { ...c, value: "NLI" } : c,
  );
  assert.equal((await saved.read()).token, undefined);
  f.cookies = loggedCookies();
  const auth = await saved.read();
  await assert.rejects(
    sendBaiduMarketingRequest(
      account,
      auth,
      { host: "fengchao.baidu.com", path: "fixture", params: {} },
      async () => {
        throw Error("network timeout");
      },
    ),
    { code: "BAIDU_REQUEST_FAILED" },
  );
  assert.equal((await saved.read()).invalid, false);
  assert.throws(
    () => parseBaiduData({ status: 403, body: "denied", userId: account.uid! }),
    { code: "BAIDU_VERIFICATION_REQUIRED" },
  );
  assert.equal((await saved.read()).token, auth.token);
});
