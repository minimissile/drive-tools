import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { website5118IdentityScript } from "../desktop/website-5118-identity.ts";


// Renderer-only fixture. No shared account, browser session, or third-party service is mutated.
async function accountMock(method, args) {
  const state = (window.__site5118Qa ??= {
    calls: [],
    added: false,
    checked: false,
  });
  const account = {
    id: "web_5118_fixture",
    provider: "5118",
    alias: "5118 1",
    uid: null,
    status: state.checked ? "connected" : "disconnected",
    sessionOnly: true,
    nickname: state.checked ? "运营账号" : null,
    windowOpen: false,
    message: "5118 内置登录会话",
    createdAt: "2026-12-02T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
  };
  if (method === "snapshot") {
    const base = await window.panxu.invoke(method, args);
    return {
      ...base,
      dataPath: base.dataPath + "/5118-qa",
      accounts: [],
      bindings: [],
    };
  }
  if (method === "websiteAccounts.list")
    return [
      {
        ...account,
        id: "web_hidden_shimo",
        provider: "shimo",
        alias: "石墨历史账号",
      },
      ...(state.added ? [account] : []),
    ];
  if (["environments.list", "zhidao.accounts", "binding.list"].includes(method)) return [];
  if (method === "accountBatch.current") return null;
  if (method === "websiteAccounts.add") {
    state.calls.push({ method, args });
    state.added = true;
    return account;
  }
  if (method === "websiteAccounts.login") {
    state.calls.push({ method, args });
    return true;
  }
  if (method === "websiteAccounts.check") {
    state.calls.push({ method, args });
    state.checked = true;
    return { ...account, status: "connected" };
  }
  if (/^(?:websiteAccounts\.|environments\.|accountBatch\.)/.test(method))
    throw Error("Blocked QA mutation: " + method);
  return window.panxu.invoke(method, args);
}

export async function run({ page, windowId }) {
  const out = "/private/tmp/panxu-5118-other-account";
  await mkdir(out, { recursive: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/src/api/client.ts*", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const next = body.replace(
      /return window\.panxu\.invoke[^;]+;/,
      "return accountMock(method,args);",
    );
    assert.notEqual(next, body);
    await route.fulfill({
      response,
      body: accountMock.toString() + "\n" + next,
      contentType: "application/javascript",
    });
  });
  const click = async (node) => {
    assert.ok(await node.isVisible());
    assert.ok(await node.isEnabled());
    await node.evaluate((el) => { el.focus(); el.click(); });
  };
  await page.reload();
  await page.bringToFront();
  await page.getByRole("tab", { name: /^全部平台\s+0$/ }).waitFor();
  assert.equal(await page.getByRole("tab", { name: /石墨/ }).count(), 0);
  assert.equal(
    await page.getByText("石墨历史账号", { exact: true }).count(),
    0,
  );
  await page.screenshot({ path: `${out}/before-create-1440.png` });
  await click(page.locator(".accounts-toolbar-actions").getByRole("button", { name: "新增账号", exact: true }));
  const picker = page.getByRole("combobox", { name: "其他账号平台" });
  await click(picker);
  assert.equal(await page.getByRole("option", { name: /石墨/ }).count(), 0);
  await picker.press("Escape");
  await click(picker);
  await click(page.getByRole("option").filter({visible:true}).and(page.locator('[data-value="5118"]')));
  await page.getByRole("listbox").waitFor({state:"hidden"});
  assert.match(
    await page.locator(".website-account-connect").textContent(),
    /独立内置浏览器/,
  );
  assert.equal(
    await page
      .locator(".website-account-connect")
      .getByRole("combobox")
      .count(),
    1,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "登录新账号", exact: true })
      .isEnabled(),
    true,
  );
  await page.screenshot({ path: `${out}/create-5118-1440.png` });
  await click(page.getByRole("button", { name: "登录新账号", exact: true }));
  const row = page.locator(".website-account-row");
  await row.waitFor();
  const calls = await page.evaluate(() => window.__site5118Qa.calls);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["websiteAccounts.add", "websiteAccounts.login"],
  );
  assert.equal(calls[0].args.provider, "5118");
  assert.ok(!calls[0].args.alias);
  assert.ok(!calls[0].args.environmentId);
  await click(row.getByRole("button", { name: "检查登录", exact: true }));
  await row.getByText("会话已保存", { exact: true }).waitFor();
  await click(row.getByRole("button", { name: "更多操作：5118 1" }));
  assert.equal(
    await page.getByRole("menuitem", { name: "关联浏览器环境" }).count(),
    0,
  );
  await page.keyboard.press("Escape");
  await page.screenshot({ path: `${out}/5118-account-1440.png` });
  const script = website5118IdentityScript();
  const cases = await page.evaluate((script) => {
    const host = document.createElement("div");
    document.body.append(host);
    const read = (html, origin = "https://www.5118.com") => {
      host.innerHTML = html;
      return new Function(
        "document",
        "location",
        "getComputedStyle",
        `return ${script}`,
      )(
        { querySelector: (selector) => host.querySelector(selector) },
        { origin, href: origin + "/" },
        getComputedStyle,
      );
    };
    try {
      return {
        guest: read(
          '<div class="account-wrap"><a class="login-dialog-btn">登录/注册</a></div>',
        ),
        authenticated: read(
          '<div class="account-wrap"><a class="user-name">运营账号</a><a href="https://account.5118.com/signin/logout">退出登录</a></div>',
        ),
        noLogout: read(
          '<div class="account-wrap"><a class="user-name">游客昵称</a></div>',
        ),
        hostile: read(
          '<div class="account-wrap"><a href="https://attacker.test/logout">退出登录</a></div>',
        ),
        wrongOrigin: read(
          '<div class="account-wrap"><a href="https://account.5118.com/signin/logout">退出登录</a></div>',
          "https://attacker.test",
        ),
      };
    } finally {
      host.remove();
    }
  }, script);
  assert.deepEqual(cases.authenticated, { uid: null, nickname: "运营账号" });
  for (const key of ["guest", "noLogout", "hostile", "wrongOrigin"])
    assert.equal(cases[key], null, key);
  assert.deepEqual(errors, []);
  return {
    windowId,
    evidence: out,
    scope: "renderer fixtures; no real account mutations",
    checks: [
      "5118 native-only creation and check",
      "Shimo options, rows, counts hidden",
      "session parser success/guest/security boundaries",
    ],
  };
}
