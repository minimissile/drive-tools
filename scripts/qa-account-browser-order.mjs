import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

async function orderMock(method, args) {
  const qa = (window.__accountOrderQa ??= { base: null, profileReads: 0 });
  const profiles = [
    { id: "p10", seq: 10, name: "一号自定义名称" },
    { id: "p2", seq: 2, name: "九十九号自定义名称" },
    { id: "p1", seq: 1, name: "归档环境" },
    { id: "unknown", seq: null, name: "88" },
  ];
  const drives = [
    {
      id: "native-a",
      provider: "baidu",
      alias: "内置百度默认",
      isDefault: true,
    },
    { id: "bit10", provider: "baidu", alias: "百度第十环境", profile: "p10" },
    { id: "bit2", provider: "baidu", alias: "百度第二环境", profile: "p2" },
    { id: "bit1a", provider: "baidu", alias: "百度第一环境甲", profile: "p1" },
    { id: "bit1b", provider: "quark", alias: "夸克第一环境乙", profile: "p1" },
    {
      id: "unknown",
      provider: "quark",
      alias: "夸克缺号环境",
      profile: "unknown",
    },
    { id: "native-b", provider: "uc", alias: "内置UC账号" },
  ].map((a) => ({
    uid: a.id,
    enabled: true,
    status: "connected",
    isDefault: false,
    defaultDirectory: "/",
    lastVerifiedAt: null,
    error: null,
    resourceCopies: 0,
    ...a,
    browserEngine: a.profile ? "bitbrowser" : "electron",
    browser: a.profile
      ? {
          profileId: a.profile,
          profileName: profiles.find((p) => p.id === a.profile).name,
          environmentId: a.profile,
        }
      : null,
  }));
  if (method === "snapshot") {
    const base = (qa.base ??= await window.panxu.invoke(method, args));
    return {
      ...base,
      dataPath: base.dataPath + "/account-order-qa",
      settings: { ...base.settings, bitUrl: "http://127.0.0.1:54345" },
      accounts: drives,
      resources: [],
      jobs: [],
      drafts: [],
      publications: [],
      bindings: [],
    };
  }
  if (method === "bit.profiles") {
    qa.profileReads++;
    return {
      connectorKey: "http://127.0.0.1:54345",
      checkedAt: new Date().toISOString(),
      statusError: "",
      windows: profiles.map((p) => ({
        ...p,
        groupId: "",
        groupName: "",
        remark: "",
        running: false,
      })),
    };
  }
  if (method === "websiteAccounts.list")
    return [
      { id: "native-web", provider: "feishu", alias: "内置文档" },
      {
        id: "web10",
        provider: "tieba",
        alias: "贴吧第十环境",
        environmentId: "p10",
      },
      {
        id: "web1a",
        provider: "wechat",
        alias: "公众号第一环境甲",
        environmentId: "p1",
      },
      {
        id: "web1b",
        provider: "weibo",
        alias: "微博第一环境乙",
        environmentId: "p1",
      },
      {
        id: "web-unknown",
        provider: "tieba",
        alias: "贴吧缺号环境",
        environmentId: "unknown",
      },
      {
        id: "native-marketing",
        provider: "baidu-marketing",
        alias: "内置营销",
      },
    ].map((a) => ({
      ...a,
      uid: a.id,
      status: "connected",
      windowOpen: false,
      message: "已登录",
    }));
  if (method === "zhidao.accounts")
    return [
      {
        id: "z2",
        alias: "知道第二环境",
        uid: "z2",
        status: "connected",
        bulkPermission: null,
      },
    ];
  if (method === "environments.list")
    return profiles.map((p) => ({
      id: p.id,
      name: p.name,
      engine: "bitbrowser",
      profileId: p.id,
      revision: 1,
      accounts: p.id === "p2" ? [{ kind: "zhidao", id: "z2" }] : [],
      busy: false,
    }));
  if (method === "accountBatch.current") return null;
  if (
    /(?:\.add|\.login|\.check|\.remove|\.save|\.start|\.openProfile)$/.test(
      method,
    )
  )
    throw Error("排序验收不执行业务操作：" + method);
  return window.panxu.invoke(method, args);
}

const expectedDrive = [
  "百度第一环境甲",
  "夸克第一环境乙",
  "百度第二环境",
  "百度第十环境",
  "夸克缺号环境",
  "内置百度默认",
  "内置UC账号",
];
const expectedOther = [
  "公众号第一环境甲",
  "微博第一环境乙",
  "知道第二环境",
  "贴吧第十环境",
  "贴吧缺号环境",
  "内置文档",
  "内置营销",
];
async function checkRows(page, selector, expected) {
  await page.waitForFunction(
    ({ selector, expected }) =>
      JSON.stringify(
        Array.from(document.querySelectorAll(selector), (e) =>
          e.textContent.trim(),
        ),
      ) === JSON.stringify(expected),
    { selector, expected },
  );
  assert.deepEqual(await page.locator(selector).allTextContents(), expected);
}

export async function run({ page, windowId }) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await mkdir("/private/tmp/panxu-account-order", { recursive: true });
  if (process.env.PANXU_ACCOUNT_ORDER_REAL === "1") {
    const real = await page.evaluate(async () => ({
      accounts: (await window.panxu.invoke("snapshot", {})).accounts,
      profiles: await window.panxu.invoke("bit.profiles"),
    }));
    const positions = new Map(
      real.profiles.windows.map((p) => [p.id, p.seq ?? Infinity]),
    );
    const sorted = [...real.accounts].sort((a, b) => {
      const aBit =
          a.browserEngine === "bitbrowser" || (!a.browserEngine && !!a.browser),
        bBit =
          b.browserEngine === "bitbrowser" || (!b.browserEngine && !!b.browser);
      if (aBit !== bBit) return aBit ? -1 : 1;
      if (!aBit) return 0;
      const x = positions.get(a.browser?.profileId) ?? Infinity,
        y = positions.get(b.browser?.profileId) ?? Infinity;
      return x === y ? 0 : x - y;
    });
    await checkRows(
      page,
      ".accounts-list .account-row h3",
      sorted.map((a) => a.alias),
    );
    await page.screenshot({
      path: "/private/tmp/panxu-account-order/real-drives.png",
      fullPage: true,
    });
    const others = await page.evaluate(async () => ({
      websites: await window.panxu.invoke("websiteAccounts.list"),
      zhidao: await window.panxu.invoke("zhidao.accounts"),
      environments: await window.panxu.invoke("environments.list"),
    }));
    const environments = new Map(others.environments.map((e) => [e.id, e]));
    const otherRows = [
      ...others.zhidao.map((a) => ({
        ...a,
        environmentId: others.environments.find((e) =>
          e.accounts.some((ref) => ref.kind === "zhidao" && ref.id === a.id),
        )?.id,
      })),
      ...others.websites,
    ];
    otherRows.sort((a, b) => {
      const x = environments.get(a.environmentId),
        y = environments.get(b.environmentId);
      if ((x?.engine === "bitbrowser") !== (y?.engine === "bitbrowser"))
        return x?.engine === "bitbrowser" ? -1 : 1;
      if (x?.engine !== "bitbrowser") return 0;
      const first = positions.get(x.profileId) ?? Infinity,
        second = positions.get(y.profileId) ?? Infinity;
      return first === second ? 0 : first - second;
    });
    await page.getByRole("tab", { name: "其他账号", exact: true }).click();
    await checkRows(
      page,
      ".website-account-list .website-account-row h3",
      otherRows.map((a) => a.nickname || a.alias),
    );
    await page.screenshot({
      path: "/private/tmp/panxu-account-order/real-others.png",
      fullPage: true,
    });
    console.log(
      JSON.stringify({
        windowId,
        scope: "real account display only",
        otherAccounts: otherRows.length,
        order: sorted.map((a) => ({
          alias: a.alias,
          sequence:
            a.browserEngine === "bitbrowser"
              ? positions.get(a.browser?.profileId)
              : null,
          browser: a.browserEngine,
        })),
      }),
    );
  } else {
    await page.route("**/src/api/client.ts*", async (route) => {
      const response = await route.fetch(),
        body = await response.text(),
        next = body.replace(
          /return window\.panxu\.invoke[^;]+;/,
          "return orderMock(method,args);",
        );
      assert.notEqual(next, body);
      await route.fulfill({
        response,
        body: orderMock.toString() + "\n" + next,
        contentType: "application/javascript",
      });
    });
    await page.reload();
    await checkRows(page, ".accounts-list .account-row h3", expectedDrive);
    await page.getByRole("tab", { name: /^百度\s+4$/ }).click();
    await checkRows(page, ".accounts-list .account-row h3", [
      "百度第一环境甲",
      "百度第二环境",
      "百度第十环境",
      "内置百度默认",
    ]);
    await page
      .getByRole("searchbox", { name: "搜索网盘账号", exact: true })
      .fill("第");
    await checkRows(page, ".accounts-list .account-row h3", [
      "百度第一环境甲",
      "百度第二环境",
      "百度第十环境",
    ]);
    await page
      .getByRole("searchbox", { name: "搜索网盘账号", exact: true })
      .fill("");
    await page.getByRole("tab", { name: /^全部网盘\s+7$/ }).click();
    await checkRows(page, ".accounts-list .account-row h3", expectedDrive);
    await page.screenshot({
      path: "/private/tmp/panxu-account-order/drives.png",
      fullPage: true,
    });
    await page.getByRole("tab", { name: "其他账号", exact: true }).click();
    await checkRows(
      page,
      ".website-account-list .website-account-row h3",
      expectedOther,
    );
    await page
      .getByRole("searchbox", { name: "搜索其他账号", exact: true })
      .fill("环境");
    await checkRows(
      page,
      ".website-account-list .website-account-row h3",
      expectedOther.slice(0, 5),
    );
    await page
      .getByRole("searchbox", { name: "搜索其他账号", exact: true })
      .fill("");
    await checkRows(
      page,
      ".website-account-list .website-account-row h3",
      expectedOther,
    );
    await page.screenshot({
      path: "/private/tmp/panxu-account-order/others.png",
      fullPage: true,
    });
    console.log(
      JSON.stringify({
        windowId,
        scope: "page-only fixtures; no account changes",
        driveOrder: expectedDrive,
        otherOrder: expectedOther,
      }),
    );
  }
  assert.deepEqual(errors, []);
}
