import test from "node:test";
import assert from "node:assert/strict";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import {
  fixture,
  TestProvider,
  removeV7,
  currentSchemaVersion,
} from "./helpers";
import { Database } from "../core/database";
import {
  migrateShareStatisticsHistory,
  ShareStatisticsHistory,
} from "../core/share-statistics-history";
import { shareStatsFilterSchema } from "../core/share-statistics";
import {
  normalizeShareStatistic,
  shareMetric,
  shareTime,
} from "../core/providers/share-statistics";
import { QuarkProvider } from "../core/providers/quark";
import { UcProvider } from "../core/providers/uc";
import { BaiduProvider } from "../core/providers/baidu";
import { XunleiProvider } from "../core/providers/xunlei";
import { PikPakProvider } from "../core/providers/pikpak";
import { GuangyaProvider } from "../core/providers/guangya";
import type { ProviderTransport } from "../core/providers/provider";
import type { Account, Provider } from "../shared/types";
import {
  shareMetricDelta,
  type ProviderShareStatsPage,
  type ProviderShareStatistic,
  type ShareStatsResult,
  type ShareStatsSnapshotPage,
  type ShareStatsRefreshResult,
} from "../shared/share-statistics";
import { AppError } from "../core/errors";
import { inspectBackup, stageRestore } from "../core/backups";

function record(
  shareId = "own-share",
  views: unknown = 12,
  saves: unknown = 0,
  downloads: unknown = 3,
): ProviderShareStatistic {
  return normalizeShareStatistic(
    {
      share_id: shareId,
      title: `分享 ${shareId}`,
      share_url: `https://pan.quark.cn/s/${shareId}?pwd=hide`,
      status: 1,
      click_pv: views,
      save_pv: saves,
      download_pv: downloads,
      created_at: 1730000000000,
    },
    "quark",
  );
}
class StatsProvider extends TestProvider {
  rows = [record()];
  calls: { accountId: string; page: number; cursor?: string }[] = [];
  forcedUid: string | null = null;
  fetch?: (
    account: Account,
    page: number,
    cursor?: string,
  ) => Promise<ProviderShareStatsPage>;
  override async identity(account: Account) {
    return {
      uid: this.forcedUid ?? account.uid ?? this.uid,
      nickname: "测试本人",
    };
  }
  async shareStatistics(
    account: Account,
    page: number,
    cursor?: string,
  ): Promise<ProviderShareStatsPage> {
    this.calls.push({ accountId: account.id, page, cursor });
    return this.fetch
      ? this.fetch(account, page, cursor)
      : { items: this.rows, hasMore: false, total: this.rows.length };
  }
}
async function setup() {
  const provider = new StatsProvider();
  const f = await fixture({
    quark: provider,
    baidu: provider,
    uc: provider,
    xunlei: provider,
    guangya: provider,
    cmcc: provider,
  });
  const refresh = (accountIds = [f.account.id]) =>
    f.app.invoke("shareStats.refresh", { accountIds }) as Promise<
      ShareStatsRefreshResult[]
    >;
  const list = (filter: Record<string, unknown> = {}) =>
    f.app.invoke("shareStats.list", filter) as Promise<ShareStatsResult>;
  const allowRefresh = () =>
    f.app.db.run(
      "UPDATE share_statistics_syncs SET attempted_at='1970-01-01T00:00:00.000Z'",
    );
  return { ...f, statsProvider: provider, refresh, list, allowRefresh };
}

test("统计字段保留真实0、未知、受限值；不接受空串、布尔、负数、精度溢出", () => {
  for (const raw of [
    undefined,
    null,
    "",
    "  ",
    false,
    true,
    -1,
    "-1",
    1.2,
    "1.2",
    "NaN",
    Number.MAX_SAFE_INTEGER + 1,
  ])
    assert.equal(shareMetric(raw).value, null, String(raw));
  assert.deepEqual(shareMetric("0"), { value: 0, precision: "exact" });
  assert.equal(shareMetric("100+").precision, "at_least");
  assert.equal(shareMetric("100+").value, 100);
  const q = normalizeShareStatistic(
    {
      share_id: "q",
      click_pv: "22",
      save_pv: 0,
      download_pv: "8",
      download_pvlimited: true,
      share_url: "https://pan.quark.cn/s/abc?pwd=secret",
    },
    "quark",
  );
  assert.equal(q.url, "https://pan.quark.cn/s/abc");
  assert.equal(q.metrics.downloads.precision, "at_least");
  const x = normalizeShareStatistic(
    { share_id: "x", view_count: "-1" },
    "xunlei",
  );
  for (const provider of ["quark", "uc"] as const) {
    const row = normalizeShareStatistic(
      { share_id: "view-hidden", click_pv: -1, visit_user_count: 0 },
      provider,
    );
    assert.equal(row.metrics.views.value, null);
    assert.match(row.metrics.views.reason!, /-1/);
  }
  assert.deepEqual(
    [x.metrics.views.value, x.metrics.views.precision, x.metrics.saves.value],
    [100, "at_least", null],
  );
  assert.equal(
    normalizeShareStatistic({ share_id: "x", view_count: 175 }, "xunlei")
      .metrics.views.value,
    175,
  );
  assert.equal(
    normalizeShareStatistic(
      { share_id: "q", share_url: "https://pan.quark.cn.evil.invalid/s/a" },
      "quark",
    ).url,
    null,
  );
  assert.equal(
    normalizeShareStatistic({ share_id: "q", pwd_id: "abc123" }, "uc").url,
    "https://drive.uc.cn/s/abc123",
  );
  assert.throws(() => normalizeShareStatistic({}, "uc"), /分享ID/);
  assert.throws(
    () =>
      normalizeShareStatistic(
        { share_id: Number.MAX_SAFE_INTEGER + 1 },
        "quark",
      ),
    /分享ID/,
  );
  assert.equal(
    normalizeShareStatistic(
      { shareId: 123, typicalPath: "/资料/安装指南" },
      "baidu",
    ).title,
    "安装指南",
  );
  assert.equal(shareTime(1730000000), shareTime(1730000000000));
  assert.equal(shareTime("bad date"), null);
  assert.equal(shareMetricDelta(shareMetric(5), shareMetric(10)), null);
  assert.equal(shareMetricDelta(shareMetric("100+"), shareMetric(90)), null);
});

for (const kind of ["quark", "uc", "baidu", "xunlei", "pikpak"] as const) {
  test(`${kind}：使用现有隔离账号只读接口，提取真实统计字段及分页信息`, async () => {
    const requests: { url: URL; method: string }[] = [];
    const transport: ProviderTransport = {
      text: async () => {
        throw new Error("不应打开公开分享页");
      },
      authHeaders: async () => ({ authorization: "Bearer test-only" }),
      json: async (_id, text, init) => {
        const url = new URL(text);
        requests.push({ url, method: init?.method ?? "GET" });
        const row =
          kind === "baidu"
            ? {
                shareId: "bd",
                title: "百度分享",
                shortlink: "https://pan.baidu.com/s/1abc",
                vCnt: "19",
                tCnt: "0",
                dCnt: 2,
                status: 0,
              }
            : kind === "xunlei" || kind === "pikpak"
              ? {
                  share_id: "xl",
                  share_url:
                    kind === "pikpak"
                      ? "https://mypikpak.com/s/abc"
                      : "https://pan.xunlei.com/s/abc",
                  view_count: 20,
                  restore_count: 4,
                  ...(kind === "pikpak" ? { download_count: 99 } : {}),
                  share_status: "OK",
                }
              : {
                  share_id: "q",
                  title: "云盘分享",
                  click_pv: 7,
                  save_pv: 3,
                  download_pv: 0,
                  status: 1,
                };
        return kind === "baidu"
          ? { errno: 0, list: [row], total: 1 }
          : kind === "xunlei" || kind === "pikpak"
            ? { data: [row], next_page_token: "next" }
            : {
                code: 0,
                status: 200,
                data: { list: [row] },
                metadata: { _total: 1 },
              };
      },
    };
    const provider =
      kind === "quark"
        ? new QuarkProvider(transport)
        : kind === "uc"
          ? new UcProvider(transport)
          : kind === "baidu"
            ? new BaiduProvider(transport)
            : kind === "xunlei"
              ? new XunleiProvider(transport)
              : new PikPakProvider(transport);
    const usesCursor = kind === "xunlei" || kind === "pikpak";
    const account = { id: "isolated-account", provider: kind } as Account;
    const page: ProviderShareStatsPage = await provider.shareStatistics(
      account,
      1,
      "before",
    );
    assert.equal(page.items.length, 1);
    assert.equal(
      page.items[0].metrics.views.value,
      kind === "baidu" ? 19 : usesCursor ? 20 : 7,
    );
    assert.equal(
      page.items[0].metrics.saves.value,
      kind === "baidu" ? 0 : usesCursor ? 4 : 3,
    );
    assert.equal(
      page.items[0].metrics.downloads.value,
      usesCursor ? null : kind === "baidu" ? 2 : 0,
    );
    assert.equal(page.items[0].state, "active");
    assert.ok(requests.every((r) => r.method === "GET"));
    assert.equal(
      requests[0].url.hostname,
      {
        quark: "drive-pc.quark.cn",
        uc: "pc-api.uc.cn",
        baidu: "pan.baidu.com",
        xunlei: "api-pan.xunlei.com",
        pikpak: "api-drive.mypikpak.com",
      }[kind],
    );
    assert.equal(page.hasMore, usesCursor);
    if (usesCursor) {
      assert.equal(requests[0].url.searchParams.get("page_token"), "before");
      assert.equal(page.nextCursor, "next");
    }
  });
}

test("同步完整列表、统计全筛选而非当前页、增量只比较快照，导出无提取码且防CSV公式", async () => {
  const f = await setup();
  try {
    const p = f.statsProvider;
    p.rows = Array.from({ length: 55 }, (_, i) =>
      record(`s-${i}`, i === 54 ? null : i, i === 0 ? 0 : null),
    );
    p.rows[0].title = "=HYPERLINK(危险)";
    p.fetch = async (_account, page) => ({
      items: p.rows.slice((page - 1) * 30, page * 30),
      hasMore: page === 1,
      total: 55,
    });
    assert.equal((await f.refresh())[0].status, "success");
    assert.deepEqual(
      p.calls.map((c) => c.page),
      [1, 2],
    );
    const first = await f.list({ pageSize: 10 });
    assert.equal(first.items.length, 10);
    assert.equal(first.total, 55);
    assert.deepEqual(
      [
        first.summary.views.known,
        first.summary.views.unknown,
        first.summary.views.value,
      ],
      [54, 1, 1431],
    );
    assert.equal(
      (await f.list({ query: "HYPERLINK" })).items[0].previousMetrics,
      null,
    );
    let exported = "";
    f.ports.saveFile = async (_name, bytes) => {
      exported = bytes.toString();
      return "/tmp/statistics.csv";
    };
    await f.app.invoke("shareStats.export", { pageSize: 10 });
    assert.equal(exported.split("\r\n").length, 57);
    assert.ok(exported.includes("'=HYPERLINK"));
    assert.ok(!exported.includes("pwd="));
    assert.ok(!exported.includes("Bearer"));
    assert.ok(exported.includes("未返回"));
    f.allowRefresh();
    p.rows[0].metrics.views = shareMetric(8);
    p.rows[1].metrics.views = shareMetric(0);
    p.rows[2].metrics.views = shareMetric("100+");
    await f.refresh();
    const changed = await f.list({ query: "HYPERLINK" });
    assert.equal(
      shareMetricDelta(
        changed.items[0].metrics.views,
        changed.items[0].previousMetrics!.views,
      ),
      8,
    );
    const all = await f.list({ pageSize: 100 });
    assert.equal(
      shareMetricDelta(
        all.items.find((r) => r.shareId === "s-1")!.metrics.views,
        all.items.find((r) => r.shareId === "s-1")!.previousMetrics!.views,
      ),
      null,
    );
    assert.equal(all.summary.views.atLeast, true);
    assert.equal(f.provider.transfers, 0);
    assert.equal(f.provider.shares, 0);
  } finally {
    await f.cleanup();
  }
});

test("分页中断、游标重复、身份变化均不覆盖成功快照；完整空列表保留消失链接历史", async () => {
  const f = await setup();
  try {
    await f.refresh();
    const initial = (await f.list()).items[0];
    for (const mode of [
      "error",
      "repeated",
      "overlap",
      "cursor",
      "identity",
      "incomplete",
    ] as const) {
      f.allowRefresh();
      f.statsProvider.fetch = async (_a, page) => {
        if (mode === "identity") {
          f.statsProvider.forcedUid = "other-owner";
          return { items: [record("changed", 1000)], hasMore: false, total: 1 };
        }
        if (mode === "error" && page === 2)
          throw new AppError("REMOTE_ERROR", "网络失败");
        if (mode === "incomplete")
          return { items: [record("new")], hasMore: false, total: 2 };
        if (mode === "overlap")
          return {
            items:
              page === 1
                ? [record("repeat")]
                : [record("repeat"), record("new")],
            hasMore: page === 1,
            total: null,
          };
        return {
          items: [record(mode === "repeated" ? "repeat" : `new-${page}`)],
          hasMore: true,
          total: null,
          ...(mode === "cursor" ? { nextCursor: "repeated-cursor" } : {}),
        };
      };
      assert.equal((await f.refresh())[0].status, "failed", mode);
      f.statsProvider.forcedUid = null;
      const old = await f.list();
      assert.equal(old.items.length, 1);
      assert.equal(old.items[0].shareId, initial.shareId);
      assert.equal(old.items[0].syncedAt, initial.syncedAt);
      assert.equal(old.syncs[0].status, "failed");
    }
    f.allowRefresh();
    f.statsProvider.fetch = async () => ({
      items: [],
      hasMore: false,
      total: 0,
    });
    assert.equal((await f.refresh())[0].status, "success");
    assert.equal((await f.list()).total, 0);
    const historical = await f.list({ state: "missing" });
    assert.equal(historical.items.length, 1);
    assert.equal(historical.items[0].metrics.views.value, 12);
    assert.equal(historical.items[0].present, false);
  } finally {
    await f.cleanup();
  }
});

test("多账号和四盘筛选、同ID隔离、整份/拆分资料关联不混用来源链接", async () => {
  const f = await setup();
  try {
    const saved = await f.add(false);
    const uid = f.app.repo.getAccount(f.account.id).uid!;
    f.app.db.run(
      "UPDATE copies SET share_id='own-share',share_url='https://pan.quark.cn/s/own-share',share_owner_uid=? WHERE id=?",
      uid,
      saved.copyId,
    );
    f.app.db.run(
      "INSERT INTO split_items(id,copy_id,file_id,file,ancestors,path,depth,status,share_id,share_url,owner_uid) VALUES('child',?,'f','{}','[]','课程 / 第一节',1,'ready','child-share','https://pan.quark.cn/s/child-share',?)",
      saved.copyId,
      uid,
    );
    f.statsProvider.rows.push(record("child-share", 9), record("source123", 7));
    const ids = [f.account.id];
    for (const provider of ["baidu", "uc", "xunlei"] as Provider[]) {
      const account = (await f.app.invoke("account.add", {
        provider,
        alias: `${provider}本人`,
      })) as Account;
      await f.app.invoke("account.check", { id: account.id });
      ids.push(account.id);
    }
    const results = await f.refresh(ids);
    assert.equal(results.filter((r) => r.status === "success").length, 4);
    assert.equal((await f.list()).total, 12);
    assert.equal((await f.list({ provider: "uc" })).total, 3);
    const managed = await f.list({ scope: "managed" });
    assert.equal(managed.total, 2);
    assert.equal(
      managed.items.find((r) => r.shareId === "own-share")!.copyId,
      saved.copyId,
    );
    assert.equal(
      managed.items.find((r) => r.shareId === "child-share")!.splitItemId,
      "child",
    );
    assert.equal((await f.list({ query: "第一节" })).total, 1);
    assert.equal((await f.list({ accountId: ids[2] })).total, 3);
    f.app.db.run("UPDATE accounts SET uid='changed' WHERE id=?", ids[2]);
    assert.equal((await f.list({ accountId: ids[2] })).total, 0);
    assert.equal((await f.list()).total, 9);
  } finally {
    await f.cleanup();
  }
});

test("重复同步合并、60秒限频、账号锁保护、同步时阻止更新与空间切换", async () => {
  const f = await setup();
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.statsProvider.fetch = async () => {
      await gate;
      return { items: [record()], hasMore: false, total: 1 };
    };
    const one = f.refresh(),
      two = f.refresh();
    assert.throws(() => f.app.assertUpdateIdle(), /任务/);
    await assert.rejects(f.app.invoke("system.previousWorkspace"), /没有/);
    f.app.db.setSetting("restorePreviousDataPath", "/tmp/previous");
    await assert.rejects(f.app.invoke("system.previousWorkspace"), /停止任务/);
    let otherEntered = false;
    const locked = f.app.authenticated(f.account.id, async () => {
      otherEntered = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(otherEntered, false);
    release();
    await Promise.all([one, two, locked]);
    assert.equal(f.statsProvider.calls.length, 1);
    assert.equal(otherEntered, true);
    assert.equal((await f.refresh())[0].status, "skipped");
    assert.equal(f.statsProvider.calls.length, 1);
    await assert.rejects(
      f.app.invoke("shareStats.refresh", {
        accountIds: [f.account.id, "does-not-exist"],
      }),
      /账号/,
    );
    f.app.db.run("UPDATE accounts SET enabled=0 WHERE id=?", f.account.id);
    f.allowRefresh();
    assert.equal((await f.refresh())[0].status, "skipped");
  } finally {
    await f.cleanup();
  }
});

test("v6升级快照、重开不重复迁移，备份恢复保留统计并明确要求重新同步", async () => {
  const f = await setup();
  try {
    const path = join(f.dir, "v6.db");
    new Database(path).close();
    const old = new DatabaseSync(path);
    old.exec(removeV7 + "PRAGMA user_version=6;");
    old.prepare("INSERT INTO settings VALUES('kept','true')").run();
    old.close();
    const db = new Database(path);
    assert.equal(db.setting("kept", false), true);
    assert.equal(
      db.get<any>("PRAGMA user_version").user_version,
      currentSchemaVersion,
    );
    db.close();
    new Database(path).close();
    const backups = (await readdir(f.dir)).filter((n) =>
      n.startsWith("v6.db.before-v7-"),
    );
    assert.equal(backups.length, 1);
    assert.equal((await stat(join(f.dir, backups[0]))).mode & 0o777, 0o600);
    const snap = new DatabaseSync(join(f.dir, backups[0]), { readOnly: true });
    assert.equal(snap.prepare("PRAGMA user_version").get()!.user_version, 6);
    snap.close();
    await f.refresh();
    f.ports.chooseDirectory = async () => f.dir;
    const folder = await f.app.backup();
    const inspected = await inspectBackup(folder!);
    const restored = await stageRestore(
      folder!,
      f.dir,
      inspected.databaseSha256,
    );
    const restoredDb = new Database(join(restored.dataPath, "panxu.db"));
    assert.equal(
      restoredDb.get<any>("SELECT COUNT(*) n FROM share_statistics").n,
      1,
    );
    assert.match(
      restoredDb.get<any>("SELECT error FROM share_statistics_syncs").error,
      /历史统计/,
    );
    assert.equal(restoredDb.get<any>("SELECT COUNT(*) n FROM secrets").n, 0);
    restoredDb.close();
  } finally {
    await f.cleanup();
  }
});

test("统计筛选IPC边界验证", () => {
  assert.equal(shareStatsFilterSchema.parse({}).pageSize, 50);
  assert.throws(() => shareStatsFilterSchema.parse({ page: 0 }));
  assert.throws(() => shareStatsFilterSchema.parse({ provider: "evil" }));
  assert.throws(() => shareStatsFilterSchema.parse({ pageSize: 10000 }));
});

test("系统时钟回调或恢复未来快照不会造成数小时同步锁定", async () => {
  const f = await setup();
  try {
    await f.refresh();
    f.app.db.run(
      "UPDATE share_statistics_syncs SET attempted_at='2099-01-01T00:00:00.000Z'",
    );
    assert.equal((await f.refresh())[0].status, "success");
  } finally {
    await f.cleanup();
  }
});

test("适配器不支持统计时明确失败，不保存虚假零值", async () => {
  const f = await fixture();
  try {
    const result = (await f.app.invoke("shareStats.refresh", {
      accountIds: [f.account.id],
    })) as ShareStatsRefreshResult[];
    assert.equal(result[0].status, "failed");
    assert.match(result[0].message, /尚未提供分享统计/);
    assert.equal(
      ((await f.app.invoke("shareStats.list", {})) as ShareStatsResult).total,
      0,
    );
  } finally {
    await f.cleanup();
  }
});

test("光鸭只读本人列表，下载流量按字节读取，保留真实 0 与未开启状态", async () => {
  const requests: number[] = [];
  const provider = new GuangyaProvider({
    authHeaders: async () => ({ authorization: "Bearer fixture-only" }),
    text: async () => {
      throw new Error("不应打开公开分享页");
    },
    json: async (_id, address, init) => {
      assert.equal(new URL(address).pathname, "/userres/v1/get_share_list");
      assert.equal(init?.method, "POST");
      const { page, pageSize } = JSON.parse(String(init?.body));
      assert.equal(pageSize, 100);
      requests.push(page);
      return {
        data: {
          total: 103,
          list: [
            {
              id: "zero",
              title: "流量为零",
              downloadType: 2,
              usedTraffic: "0",
              maxRestoreCount: 999,
              shareStatus: 1,
            },
            {
              id: "off",
              title: "流量未开启",
              downloadType: 1,
              usedTraffic: 0,
              shareStatus: 2,
            },
            {
              id: "known",
              title: "有下载流量",
              downloadType: 2,
              usedTraffic: 2048,
              browseCount: 12,
              restoreCount: 2,
              shareStatus: 1,
              shareUrl: "https://www.guangyapan.com/s/known?code=safe",
            },
          ],
        },
      };
    },
  });
  const result = await provider.shareStatistics(
    { id: "guangya" } as Account,
    2,
  );
  assert.deepEqual(requests, [1]);
  assert.equal(result.hasMore, false);
  assert.equal(result.total, 103);
  assert.equal(result.items[0].metrics.trafficBytes?.value, 0);
  assert.equal(result.items[0].metrics.saves.value, null);
  assert.equal(result.items[1].metrics.trafficBytes?.value, null);
  assert.equal(result.items[1].state, "expired");
  assert.equal(result.items[2].metrics.trafficBytes?.value, 2048);
  assert.equal(result.items[2].metrics.views.value, 12);
  assert.equal(result.items[2].metrics.saves.value, 2);
  assert.equal(result.items[2].metrics.downloads.value, null);
  assert.equal(result.items[2].url, "https://www.guangyapan.com/s/known");
});

test("光鸭与移动云盘可同步，流量汇总覆盖光鸭记录并按字节导出", async () => {
  const f = await setup();
  try {
    const ids = [];
    for (const provider of ["guangya", "cmcc"] as const) {
      const account = (await f.app.invoke("account.add", {
        provider,
        alias: `${provider}本人`,
      })) as Account;
      await f.app.invoke("account.check", { id: account.id });
      ids.push(account.id);
    }
    f.statsProvider.fetch = async (account) => {
      const row = record(account.provider, undefined, null, null);
      row.metrics.views = shareMetric(undefined);
      if (account.provider === "guangya")
        row.metrics.trafficBytes = shareMetric(2048);
      return { items: [row], total: 1, hasMore: false };
    };
    assert.deepEqual(
      (await f.refresh(ids)).map((r) => r.status),
      ["success", "success"],
    );
    assert.equal(f.statsProvider.calls.length, 2);
    const result = await f.list({ sort: "trafficBytes" });
    assert.equal(result.total, 2);
    assert.deepEqual(result.summary.trafficBytes, {
      value: 2048,
      atLeast: false,
      known: 1,
      unknown: 0,
      added: null,
      compared: 0,
    });
    assert.equal(result.items[0].provider, "guangya");
    assert.equal(
      (await f.list({ provider: "cmcc" })).summary.trafficBytes,
      undefined,
    );
    const exported = f.app.shareStatistics.export(
      shareStatsFilterSchema.parse({}),
    );
    assert.match(exported, /下载流量（字节）/);
    assert.match(exported, /2048/);
    assert.match(exported, /不适用/);
  } finally {
    await f.cleanup();
  }
});

test("每轮只保存顶部汇总，增量覆盖全部筛选结果并跳过不可比链接", async () => {
  const f = await setup();
  try {
    const snapshots = (args = {}) =>
      f.app.invoke(
        "shareStats.snapshots",
        args,
      ) as Promise<ShareStatsSnapshotPage>;
    const p = f.statsProvider;
    p.rows = [
      record("unchanged", 12),
      record("lower-bound", "100+"),
      record("removed", 5),
    ];
    await f.refresh();
    const first = (await snapshots()).items[0];
    assert.equal(first.total, 3);
    assert.equal(first.summary.views.value, 117);
    assert.equal(first.summary.views.atLeast, true);
    assert.equal(first.summary.views.added, null);
    assert.equal((await f.list()).summary.views.added, null);
    f.allowRefresh();
    p.rows = [
      record("unchanged", 21),
      record("lower-bound", 140),
      record("new", 7),
    ];
    await f.refresh();
    const latest = await snapshots({ pageSize: 1 });
    assert.equal(latest.total, 2);
    assert.equal(latest.items.length, 1);
    assert.notEqual(latest.items[0].id, first.id);
    const current = await f.list({ pageSize: 1 });
    assert.equal(current.summary.views.added, 9);
    assert.equal(current.summary.views.compared, 1);
    assert.equal(current.newShares, 1);
    assert.equal(
      (await f.list({ query: "lower-bound" })).summary.views.added,
      null,
    );
    assert.deepEqual(latest.items[0].summary, current.summary);
    assert.equal(latest.items[0].newShares, current.newShares);
    assert.deepEqual((await snapshots({ page: 2, pageSize: 1 })).items, [
      first,
    ]);
    const stored = f.app.db.all<{ summary: string }>(
      "SELECT summary FROM share_statistics_summary_snapshots",
    );
    for (const row of stored) {
      assert.deepEqual(Object.keys(JSON.parse(row.summary)).sort(), [
        "newShares",
        "summary",
        "total",
      ]);
      assert.doesNotMatch(
        row.summary,
        /unchanged|lower-bound|removed|https:\/\//,
      );
    }
    assert.equal(
      (await f.list({ state: "missing" })).items[0].shareId,
      "removed",
    );
    f.allowRefresh();
    p.fetch = async () => {
      throw new AppError("REMOTE_ERROR", "网络失败");
    };
    assert.equal((await f.refresh())[0].status, "failed");
    assert.equal((await snapshots()).total, 2);
  } finally {
    await f.cleanup();
  }
});

test("首次同步仅筛出当前列表中的首读分享，汇总、导出和快照使用相同范围", async () => {
  const f = await setup();
  try {
    const p = f.statsProvider;
    p.rows = [record("already-seen", 15), record("removed-after-first", 90)];
    await f.refresh();

    f.allowRefresh();
    p.rows = [
      record("already-seen", 25),
      record("first-a", 8),
      record("first-b", 3),
    ];
    const filter = shareStatsFilterSchema.parse({
      accountId: f.account.id,
      state: "firstSync",
      pageSize: 1,
    });
    await f.app.invoke("shareStats.refresh", {
      accountIds: [f.account.id],
      filter,
    });
    const firstPage = await f.list({ ...filter, page: 1 });
    const secondPage = await f.list({ ...filter, page: 2 });
    assert.deepEqual(
      [...firstPage.items, ...secondPage.items].map((item) => item.shareId),
      ["first-a", "first-b"],
    );
    assert.equal(firstPage.total, 2);
    assert.equal(firstPage.summary.views.value, 11);
    assert.equal(firstPage.summary.views.added, null);
    assert.equal(firstPage.newShares, 2);
    assert.equal((await f.list({ state: "active" })).total, 3);
    assert.equal((await f.list({ state: "missing" })).total, 1);

    const exported = f.app.shareStatistics.export(filter);
    assert.match(exported, /first-a/);
    assert.match(exported, /first-b/);
    assert.doesNotMatch(exported, /already-seen|removed-after-first/);
    const history = (await f.app.invoke(
      "shareStats.snapshots",
      {},
    )) as ShareStatsSnapshotPage;
    assert.equal(history.items[0].filtered, true);
    assert.deepEqual(history.items[0].summary, firstPage.summary);

    f.allowRefresh();
    await f.refresh();
    assert.equal((await f.list(filter)).total, 0);
  } finally {
    await f.cleanup();
  }
});

test("同步将当时账号和明细筛选的顶部数值写入历史列表", async () => {
  const f = await setup();
  try {
    f.statsProvider.rows = [record("focus", 21), record("other-share", 100)];
    const filter = shareStatsFilterSchema.parse({
      accountId: f.account.id,
      provider: "quark",
      query: "focus",
      pageSize: 1,
    });
    await f.app.invoke("shareStats.refresh", {
      accountIds: [f.account.id],
      filter,
    });
    const { items } = (await f.app.invoke(
      "shareStats.snapshots",
      {},
    )) as ShareStatsSnapshotPage;
    assert.equal(items.length, 1);
    assert.equal(items[0].total, 1);
    assert.equal(items[0].summary.views.value, 21);
    assert.equal(items[0].accountId, f.account.id);
    assert.equal(items[0].provider, "quark");
    assert.equal(items[0].filtered, true);
    assert.doesNotMatch(JSON.stringify(items), /focus|other-share/);
  } finally {
    await f.cleanup();
  }
});

test("v54 历史明细迁移为逐轮汇总，保留时间、可比增量和旧库备份", async () => {
  const f = await setup();
  try {
    const path = join(f.dir, "v54.db");
    new Database(path).close();
    const old = new DatabaseSync(path);
    old.exec(`
      DROP TABLE share_statistics_summary_snapshots;
      ALTER TABLE share_statistics_syncs DROP COLUMN disabled_uid;
    `);
    migrateShareStatisticsHistory(old);
    old.exec("PRAGMA user_version=54;");
    const { id: accountId } = f.account;
    old
      .prepare(
        `
      INSERT INTO accounts(id,provider,alias,uid,enabled,status,created_at,updated_at)
      VALUES(?,'quark','迁移测试','migration-owner',1,'connected',?,?)
    `,
      )
      .run(accountId, "2026-11-01T00:00:00Z", "2026-11-01T00:00:00Z");
    const snapshots = [
      ["2026-11-01T01:00:00Z", [record("private-share", 8)]],
      [
        "2026-11-02T01:00:00Z",
        [record("private-share", 12), record("later-share", 1)],
      ],
    ] as const;
    for (const [index, [time, rows]] of snapshots.entries()) {
      const id = index + 1;
      const payload = gzipSync(
        JSON.stringify(
          rows.map((row) => ({
            account_id: accountId,
            owner_uid: "migration-owner",
            share_id: row.shareId,
            data: JSON.stringify(row),
            synced_at: time,
            present: 1,
            previous_at: null,
            previous_metrics: null,
          })),
        ),
      ).toString("base64");
      old
        .prepare(
          "INSERT INTO share_statistics_account_versions VALUES(?,?,'migration-owner',?)",
        )
        .run(id, accountId, payload);
      old
        .prepare("INSERT INTO share_statistics_snapshots VALUES(?,?,?)")
        .run(id, time, Number(index === 0));
      old
        .prepare("INSERT INTO share_statistics_snapshot_members VALUES(?,?)")
        .run(id, id);
    }
    old.close();
    const db = new Database(path);
    try {
      const page = new ShareStatisticsHistory(db).list({
        page: 1,
        pageSize: 10,
      });
      assert.deepEqual(
        page.items.map((s) => [
          s.capturedAt,
          s.total,
          s.summary.views.value,
          s.summary.views.added,
          s.newShares,
          s.baseline,
        ]),
        [
          [snapshots[1][0], 2, 13, 4, 1, false],
          [snapshots[0][0], 1, 8, null, null, true],
        ],
      );
      assert.doesNotMatch(
        JSON.stringify(page),
        /private-share|later-share|https:\/\//,
      );
      assert.equal(
        db.get(
          "SELECT name FROM sqlite_master WHERE name='share_statistics_account_versions'",
        ),
        undefined,
      );
    } finally {
      db.close();
    }
    new Database(path).close();
    const backups = (await readdir(f.dir)).filter((name) =>
      name.startsWith("v54.db.before-v55-"),
    );
    assert.equal(backups.length, 1);
    assert.equal((await stat(join(f.dir, backups[0]))).mode & 0o777, 0o600);
  } finally {
    await f.cleanup();
  }
});

test("单独同步账号时，顶部仅比较相邻快照，不重复累加未同步账号的旧增量", async () => {
  const f = await setup();
  try {
    const other = (await f.app.invoke("account.add", {
      provider: "baidu",
      alias: "百度本人",
    })) as Account;
    await f.app.invoke("account.check", { id: other.id });
    const views = new Map([
      [f.account.id, 10],
      [other.id, 20],
    ]);
    f.statsProvider.fetch = async (a) => ({
      items: [record(a.id, views.get(a.id))],
      total: 1,
      hasMore: false,
    });
    await f.refresh([f.account.id, other.id]);
    f.allowRefresh();
    views.set(other.id, 25);
    await f.refresh([other.id]);
    assert.equal((await f.list()).summary.views.added, 5);
    views.set(f.account.id, 12);
    await f.refresh([f.account.id]);
    assert.equal((await f.list()).summary.views.added, 2);
    assert.equal((await f.list({ provider: "baidu" })).summary.views.added, 0);
  } finally {
    await f.cleanup();
  }
});

test("夸克缺少可用浏览计数时禁用统计，后续批量同步跳过该账号", async () => {
  const f = await setup();
  try {
    f.statsProvider.rows = [record("valid", 10)];
    await f.refresh();
    f.allowRefresh();
    f.statsProvider.rows = [record("valid", -1, 0, 0)];
    assert.equal((await f.refresh())[0].status, "skipped");
    const disabled = await f.list();
    assert.equal(disabled.syncs[0].status, "disabled");
    assert.equal(disabled.total, 0);
    assert.equal(disabled.summary.views.value, null);
    const calls = f.statsProvider.calls.length;
    await f.refresh();
    assert.equal(f.statsProvider.calls.length, calls);
    assert.equal(f.app.repo.getAccount(f.account.id).enabled, true);
  } finally {
    await f.cleanup();
  }
});

test("查看本人分享使用加密提取码，快照与导出不含提取码", async () => {
  const f = await setup();
  try {
    const account = (await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "移动云盘",
    })) as Account;
    await f.app.invoke("account.check", { id: account.id });
    f.statsProvider.fetch = async () => ({
      items: [
        {
          ...record("mobile-link"),
          url: "https://yun.139.com/shareweb/#/w/i/mobile-link",
          accessCode: "Ab12",
        },
      ],
      total: 1,
      hasMore: false,
    });
    assert.equal((await f.refresh([account.id]))[0].status, "success");
    let opened: string | null = null;
    f.ports.openAccountPage = async (_account, url) => {
      opened = url;
    };
    await f.app.invoke("shareStats.open", {
      accountId: account.id,
      shareId: "mobile-link",
    });
    assert.equal(
      opened,
      "https://yun.139.com/shareweb/#/w/i/mobile-link&pwd=Ab12",
    );
    assert.ok(!JSON.stringify(await f.list()).includes("Ab12"));
    const snapshot = (
      (await f.app.invoke("shareStats.snapshots", {})) as ShareStatsSnapshotPage
    ).items[0];
    assert.doesNotMatch(
      JSON.stringify(snapshot),
      /Ab12|mobile-link|https:\/\//,
    );
    assert.ok(
      !f.app.shareStatistics
        .export(shareStatsFilterSchema.parse({}))
        .includes("Ab12"),
    );
    await assert.rejects(
      f.app.invoke("shareStats.open", {
        accountId: f.account.id,
        shareId: "mobile-link",
      }),
      /没有可打开/,
    );
  } finally {
    await f.cleanup();
  }
});

test("已归档分享在官网列表未返回提取码时沿用本人副本的本机记录", async () => {
  const f = await setup();
  try {
    const copy = await f.add(false);
    const owner = f.app.repo.getAccount(f.account.id).uid!;
    f.app.db.run(
      "UPDATE copies SET share_id=?,share_url=?,share_owner_uid=? WHERE id=?",
      "own-share",
      "https://pan.quark.cn/s/own-share",
      owner,
      copy.copyId,
    );
    await f.app.secrets.set(`share:${copy.copyId}`, "Ef34");
    f.statsProvider.rows = [
      normalizeShareStatistic(
        {
          share_id: "own-share",
          share_url: "https://pan.quark.cn/s/own-share",
          click_pv: 12,
        },
        "quark",
      ),
    ];
    await f.refresh();
    let opened: string | null = null;
    f.ports.openAccountPage = async (_account, url) => {
      opened = url;
    };
    await f.app.invoke("shareStats.open", {
      accountId: f.account.id,
      shareId: "own-share",
    });
    assert.equal(opened, "https://pan.quark.cn/s/own-share?pwd=Ef34");
  } finally {
    await f.cleanup();
  }
});
