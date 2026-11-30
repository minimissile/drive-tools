import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { XunleiProvider } from "../core/providers/xunlei";
import { AppError, ProviderHttpError } from "../core/errors";
import type { Account } from "../shared/types";
import { refreshThunderPage } from "../desktop/thunder-session-refresh";

const account = { id: "a", provider: "xunlei", uid: "owner" } as Account;
test("official page redirect can settle without reloading a user page", async () => {
  let calls = 0;
  await refreshThunderPage({
    isDestroyed: () => false,
    webContents: {
      getURL: () => "https://pan.xunlei.com/",
      executeJavaScript: async () => {
        if (++calls === 1)
          throw Error("Execution context destroyed during navigation");
        return { ok: true };
      },
    },
  });
  assert.equal(calls, 2);
});
function fixture(kind: "json" | "http" | "missing" = "json") {
  let fresh = false,
    refreshes = 0,
    reads = 0,
    writes = 0,
    uid = "owner",
    rejected = false;
  const provider = new XunleiProvider({
    text: async () => "",
    authHeaders: async (id, refresh) => {
      assert.equal(id, "a");
      assert.ok(
        !refresh,
        "official renewal must not rotate access token again",
      );
      return {
        authorization: "Bearer fixture",
        ...(kind === "missing" && !fresh
          ? {}
          : { "x-captcha-token": fresh ? "fresh" : "stale" }),
      };
    },
    refreshSession: async (id) => {
      assert.equal(id, "a");
      refreshes++;
      fresh = true;
    },
    json: async (_id, address, init) => {
      if (init?.method === "POST") {
        writes++;
        throw new ProviderHttpError(400, "9", "captcha_invalid", true);
      }
      if (address.includes("/v1/user/me")) return { sub: uid };
      reads++;
      if (!fresh || rejected) {
        if (kind !== "json")
          throw new ProviderHttpError(
            400,
            kind === "missing" ? "3" : "9",
            "captcha_invalid",
            false,
          );
        return { error_code: 9, error: "captcha_invalid" };
      }
      return {
        quota: { usage: "25", limit: "100" },
        files: [],
        next_page_token: "",
      };
    },
  });
  return {
    provider,
    counts: () => ({ refreshes, reads, writes }),
    changeUser: () => (uid = "other"),
    reject: () => (rejected = true),
  };
}
for (const type of ["json", "http", "missing"] as const)
  test(`Thunder ${type} stale official session recovers quota once and checks UID`, async () => {
    const f = fixture(type);
    assert.deepEqual(await f.provider.capacity(account), {
      usedBytes: 25,
      totalBytes: 100,
    });
    assert.deepEqual(await f.provider.list(account, "0"), []);
    assert.deepEqual(f.counts(), { refreshes: 1, reads: 3, writes: 0 });
  });
test("Thunder still requiring a challenge stops after one official renewal", async () => {
  const f = fixture();
  f.reject();
  await assert.rejects(f.provider.capacity(account), {
    code: "USER_ACTION_REQUIRED",
  });
  assert.deepEqual(f.counts(), { refreshes: 1, reads: 2, writes: 0 });
});
test("Thunder official account switch blocks quota retry and index updates", async () => {
  const f = fixture();
  f.changeUser();
  await assert.rejects(f.provider.capacity(account), {
    code: "ACCOUNT_UID_MISMATCH",
  });
  assert.deepEqual(f.counts(), { refreshes: 1, reads: 1, writes: 0 });
});
test("Thunder rejected writes are not renewed or replayed", async () => {
  const f = fixture();
  await assert.rejects(
    f.provider.manageFile(account, {
      action: "mkdir",
      parentId: "0",
      path: "/",
      name: "folder",
    }),
    { code: "USER_ACTION_REQUIRED" },
  );
  assert.deepEqual(f.counts(), { refreshes: 0, reads: 0, writes: 1 });
});
test("Thunder rate limits never start a background session", async () => {
  let refreshes = 0;
  const provider = new XunleiProvider({
    text: async () => "",
    authHeaders: async () => ({ authorization: "Bearer fixture" }),
    refreshSession: async () => {
      refreshes++;
    },
    json: async () => {
      throw new ProviderHttpError(429, "9", "limited", false);
    },
  });
  await assert.rejects(provider.capacity(account), {
    code: "USER_ACTION_REQUIRED",
  });
  assert.equal(refreshes, 0);
});
test("official page initialization uses only the normal SDK read action", async () => {
  const calls: unknown[] = [];
  const page = {
    isDestroyed: () => false,
    webContents: {
      getURL: () => "https://pan.xunlei.com/",
      executeJavaScript: async (source: string) =>
        runInNewContext(source, {
          window: {
            $nuxt: {
              $store: {
                _actions: { "drive/getAbout": [] },
                dispatch: async (...args: unknown[]) => {
                  calls.push(args);
                },
              },
            },
          },
          Date,
          setTimeout,
        }),
    },
  };
  await refreshThunderPage(page);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["drive/getAbout", { space: "" }],
  ]);
  page.webContents.getURL = () => "https://pan.xunlei.com.evil.invalid/";
  await assert.rejects(refreshThunderPage(page), {
    code: "USER_ACTION_REQUIRED",
  });
  assert.equal(calls.length, 1);
});
test("official SDK security rejection stays actionable without leaking credentials", async () => {
  const page = {
    isDestroyed: () => false,
    webContents: {
      getURL: () => "https://pan.xunlei.com/",
      executeJavaScript: async (source: string) =>
        runInNewContext(source, {
          window: {
            $nuxt: {
              $store: {
                _actions: { "drive/getAbout": [] },
                dispatch: async () => {
                  throw new Error("captcha credential must not escape");
                },
              },
            },
          },
          Date,
          setTimeout,
        }),
    },
  };
  await assert.rejects(
    refreshThunderPage(page),
    (e: unknown) =>
      e instanceof AppError &&
      e.code === "USER_ACTION_REQUIRED" &&
      !e.message.includes("credential"),
  );
});
