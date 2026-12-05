import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DistributionStore } from "../core/distribution/store";
import { distributionPlatform, type DistributionManualReceiptState, type DistributionOverview } from "../shared/distribution";
import type { Account } from "../shared/types";
import { fixture } from "./helpers";

async function until(predicate: () => boolean) {
  for (let i = 0; i < 450; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("分发状态未在预期时间内更新");
}

test("海搜复制本人分享后保留待分发，用户确认后才登记提交", async () => {
  const platformId = "haisou";
  const filled: string[] = [];
  const f = await fixture({}, {
    distributionSessions: {
      async open() { assert.fail("准备或登记海搜链接时不打开官网"); },
      isOpen: () => false,
      async inspect() { assert.fail("海搜准备链接不查官网"); },
      async fillManualDraft(platform, items) {
        assert.equal(platform, platformId);
        filled.push(...items.map(({ link }) => link));
      },
      async submit() { assert.fail("海搜由用户提交"); },
    },
  });
  try {
    const { copyId } = await f.add(false, {
      title: "海搜本人分享示例",
      sourceText: "https://pan.quark.cn/s/sourceHaisou",
    });
    f.app.db.run(
      `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
       verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
      f.provider.uid, f.provider.uid, "Haisou", "https://pan.quark.cn/s/Haisou?pwd=abcd", copyId,
    );
    const progress = () => f.app.distribution.overview().platforms.find(({ platform }) => platform.id === platformId)!;
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.equal(progress().pending, 1);
    const [task] = f.app.distribution.list({ platformId, status: "ready", query: "", page: 1 }).items;
    assert.equal(await f.app.invoke("distribution.copySubmissionDraft", { taskId: task.id }), "https://pan.quark.cn/s/Haisou?pwd=abcd");
    assert.equal(await f.app.invoke("distribution.fillManualDraft", { taskId: task.id }), 1);
    assert.deepEqual(filled, ["https://pan.quark.cn/s/Haisou?pwd=abcd"]);
    assert.equal(progress().pending, 1);
    assert.equal(progress().uncertain, 0);
    assert.equal(progress().delivered, 0);
    assert.throws(() => f.app.distribution.start(platformId), /由你在官网提交/);
    assert.throws(() => f.app.distribution.trial(platformId), /由你在官网提交/);
    assert.equal(await f.app.invoke("distribution.resolve", {
      taskId: task.id, status: "submitted", note: "用户确认已在官网提交。",
    }), true);
    assert.equal(progress().pending, 0);
    assert.equal(progress().delivered, 1);
    assert.equal(progress().submitted, 1);
    assert.equal(progress().submittedToday, 0);
    assert.equal(
      f.app.distribution.list({ platformId, status: "all", query: "", page: 1 }).items[0].status,
      "submitted",
    );
    assert.equal(f.app.distribution.batches(platformId, 1).total, 0);
    await assert.rejects(f.app.invoke("distribution.copySubmissionDraft", { taskId: task.id }), /没有可复制/);
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.equal(progress().pending, 0);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("海搜按设置准备多个链接，逐条核对回执后复用窗口准备下一批", async () => {
  const platformId = "haisou";
  const drafts: { links: string[]; resetCompleted: boolean }[] = [];
  let receipts: DistributionManualReceiptState = { complete: false, results: [] };
  let observe: (receipt: DistributionManualReceiptState) => void = () => assert.fail("尚未打开官网草稿");
  const f = await fixture({}, {
    distributionSessions: {
      async open() {},
      isOpen: () => true,
      async inspect() { assert.fail("海搜准备队列无需请求官网"); },
      async fillManualDraft(platform, items, resetCompleted, onReceipt) {
        assert.equal(platform, platformId);
        drafts.push({ links: items.map(({ link }) => link), resetCompleted });
        observe = onReceipt;
      },
      async readManualReceipts(platform) {
        assert.equal(platform, platformId);
        return receipts;
      },
      async submit() { assert.fail("海搜由用户点击最终提交"); },
    },
  });
  try {
    for (const suffix of ["HaisouA", "HaisouB", "HaisouC"]) {
      const { copyId } = await f.add(false, {
        title: suffix,
        sourceText: `https://pan.quark.cn/s/source${suffix}`,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid, f.provider.uid, suffix, `https://pan.quark.cn/s/${suffix}?pwd=abcd`, copyId,
      );
    }
    const progress = () => f.app.distribution.overview().platforms.find(({ platform }) => platform.id === platformId)!;
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    f.app.distribution.configureRun(platformId, { headed: true, maxLinks: 2, wait: null });
    const prepare = () => f.app.invoke("distribution.fillManualDraft", { platformId });
    const sync = () => f.app.invoke("distribution.syncManualResults", { platformId });

    assert.equal(await prepare(), 2);
    assert.equal(progress().delivered, 0);
    const firstBatch = drafts[0].links;
    assert.equal(drafts[0].resetCompleted, false);
    const [firstResult, secondResult] = firstBatch.map((link) => ({
      link: new URL(link).origin + new URL(link).pathname,
      status: "accepted" as const,
      message: "提交成功，已加入队列",
    }));
    observe({ complete: false, results: [] });
    assert.equal(progress().uncertain, 2);
    assert.equal(progress().pending, 1);
    observe({ complete: false, results: [firstResult] });
    assert.equal(progress().delivered, 1);
    const mixed = {
      complete: true,
      results: [firstResult, { ...secondResult, status: "uncertain" as const, message: "提交失败" }],
    };
    observe(mixed);
    assert.deepEqual(await sync(), { updated: 0, unresolved: 0, complete: false });
    receipts = mixed;
    assert.deepEqual(await sync(), { updated: 0, unresolved: 1, complete: true });
    assert.equal(progress().delivered, 1);
    receipts = { complete: true, results: [firstResult, secondResult] };
    observe(receipts);
    assert.deepEqual(await sync(), { updated: 0, unresolved: 0, complete: true });
    assert.equal(await prepare(), 1);
    assert.equal(drafts[1].resetCompleted, true);
    assert.equal(firstBatch.includes(drafts[1].links[0]), false);
    assert.equal(progress().delivered, 2);
    assert.equal(progress().pending, 1);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("海搜排除新旧移动云盘链接，保留已提交记录", async () => {
  const platformId = "haisou";
  const filled: string[] = [];
  const f = await fixture({}, {
    distributionSessions: {
      async open() {},
      isOpen: () => false,
      async inspect() { assert.fail("准备海搜不请求官网"); },
      async fillManualDraft(platform, items) {
        assert.equal(platform, platformId);
        filled.push(...items.map(({ link }) => link));
      },
      async submit() { assert.fail("海搜由用户提交"); },
    },
  });
  try {
    const account = await f.app.invoke("account.add", {
      provider: "cmcc",
      alias: "移动云盘本人",
    }) as Account;
    await f.app.invoke("account.check", { id: account.id });
    const addShare = async (title: string, prefix: string, accountId: string) => {
      const link = `${prefix}${title}`;
      const { resourceId, copyId } = await f.add(false, {
        title,
        sourceText: `${prefix}source-${title}`,
        accountId,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP,share_version=1 WHERE id=?`,
        f.provider.uid, f.provider.uid, title, link, copyId,
      );
      return { resourceId, copyId, link };
    };
    const quark = await addShare("PublicQuark", "https://pan.quark.cn/s/", f.account.id);
    const cmccPrefix = "https://yun.139.com/shareweb/#/w/i/";
    await addShare("NewMobile", cmccPrefix, account.id);
    const at = new Date().toISOString();
    for (const [title, status] of [["OldMobile", "ready"], ["SubmittedMobile", "submitted"]]) {
      const { resourceId, copyId, link } = await addShare(title, cmccPrefix, account.id);
      const accepted = status === "submitted" ? at : null;
      f.app.db.run(
        `INSERT INTO distribution_tasks(id,platform_id,share_record_id,resource_id,copy_id,title,
         provider,share_key,share_url,share_version,status,created_at,updated_at,submitted_at,accepted_at)
         VALUES(?,'haisou',?,?,?,?,'cmcc',?,?,1,?,'2000-01-01',?,?,?)`,
        title, `copy:${copyId}`, resourceId, copyId, title, `cmcc:${title}`, link, status, at, accepted, accepted,
      );
    }

    await assert.rejects(
      f.app.invoke("distribution.copySubmissionDraft", { taskId: "OldMobile" }),
      /移动云盘/,
    );
    await assert.rejects(
      f.app.invoke("distribution.fillManualDraft", { taskId: "OldMobile" }),
      /不可用于此渠道/,
    );
    assert.deepEqual(filled, []);

    new DistributionStore(f.app.db).recover();
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    const current = f.app.distribution.overview().platforms.find(({ platform }) => platform.id === platformId)!;
    assert.equal(current.pending, 1);
    assert.equal(current.delivered, 1);
    assert.equal(current.total, 2);
    const history = f.app.distribution.list({ platformId, status: "all", query: "Mobile", page: 1 });
    assert.deepEqual(
      history.items.map(({ id, status }) => [id, status]).sort(),
      [["OldMobile", "skipped"], ["SubmittedMobile", "submitted"]],
    );
    assert.equal(await f.app.invoke("distribution.fillManualDraft", { platformId }), 1);
    assert.deepEqual(filled, [quark.link]);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("Free4Share 用已保存的简介投稿，缺少简介的分享留待处理", async () => {
  const platformId = "free4share";
  const submitted: string[] = [];
  const f = await fixture({}, {
    distributionSessions: {
      async open() {},
      isOpen: () => false,
      async inspect() {
        return { status: "ready", message: "官网投稿表单可用", checkedAt: new Date().toISOString() };
      },
      async submit(_platform, text, beforeSubmit, _signal, _waiting, _headed, items) {
        assert.equal(items?.length, 1);
        assert.equal(items?.[0].description, "已保存的真实资料简介。");
        await beforeSubmit();
        submitted.push(text);
        return { status: "accepted", message: "官网已接收", receipt: "102" };
      },
    },
  });
  try {
    for (const [suffix, summary] of [["NoSummary", ""], ["WithSummary", "已保存的真实资料简介。"]]) {
      const { copyId, resourceId } = await f.add(false, {
        title: suffix,
        sourceText: `https://pan.quark.cn/s/source${suffix}`,
      });
      f.app.db.run("UPDATE resources SET summary=? WHERE id=?", summary, resourceId);
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid, f.provider.uid, suffix, `https://pan.quark.cn/s/${suffix}`, copyId,
      );
    }
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    f.app.distribution.configureRun(platformId, {
      headed: true, maxLinks: 1, wait: { minSeconds: 0, maxSeconds: 0 },
    });
    f.app.distribution.start(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.deepEqual(submitted, ["https://pan.quark.cn/s/WithSummary"]);
    const result = f.app.distribution.overview().platforms.find(({ platform }) => platform.id === platformId);
    assert.equal(result?.delivered, 1);
    assert.equal(result?.blocked, 1);
    assert.equal(result?.uncertain, 0);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});
test("暂停接入和已下架的渠道阻止分发操作，已有记录可读", async () => {
  const f = await fixture();
  try {
    const { copyId } = await f.add(false, {
      title: "历史渠道记录",
      sourceText: "https://pan.quark.cn/s/archiveSource",
    });
    f.app.db.run(
      `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,
       share_url=?,verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
      f.provider.uid, f.provider.uid, "archiveShare", "https://pan.quark.cn/s/archiveShare", copyId,
    );
    f.app.distribution.prepare("haisou");
    await until(() => !f.app.distribution.isBusy);
    f.app.db.run(
      "UPDATE distribution_tasks SET platform_id='repanso' WHERE platform_id='haisou'",
    );
    const { platforms } = f.app.distribution.overview();
    for (const id of ["esoua", "sopanya"]) {
      assert.equal(platforms.find(({ platform }) => platform.id === id)?.platform.availability, "unavailable");
    }
    assert.ok(!platforms.some(({ platform }) => ["panku8", "repanso"].includes(platform.id)));
    for (const [platformId, reason] of [
      ["esoua", /暂不可用/],
      ["sopanya", /暂不可用/],
      ["panku8", /已下架/],
      ["repanso", /已下架/],
    ] as const) {
      assert.throws(() => f.app.distribution.prepare(platformId), reason);
      assert.throws(() => f.app.distribution.start(platformId), reason);
      assert.throws(() => f.app.distribution.trial(platformId), reason);
      assert.throws(() => f.app.distribution.retry(platformId), reason);
      await assert.rejects(
        f.app.invoke("distribution.open", { platformId, page: "submit" }),
        reason,
      );
    }
    const history = f.app.distribution.list({ platformId: "repanso", status: "all", query: "", page: 1 });
    assert.equal(history.total, 1);
    assert.equal(history.items[0]?.title, "历史渠道记录");
    f.app.db.run("UPDATE distribution_tasks SET platform_id='sopanya' WHERE platform_id='repanso'");
    const sopanyaHistory = f.app.distribution.list({ platformId: "sopanya", status: "all", query: "", page: 1 });
    assert.equal(sopanyaHistory.items[0]?.title, "历史渠道记录");
  } finally {
    await f.cleanup();
  }
});

test("皮卡搜索单条试分发绕开无关的未知批次，只发送一次并记录平台回执", async () => {
  const events: string[] = [];
  let completeVerification!: () => void;
  const humanVerification = new Promise<void>((resolve) => {
    completeVerification = resolve;
  });
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open(platformId, page) {
          events.push(`open:${platformId}:${page}`);
        },
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "官网投稿表单可用",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(platformId, text, beforeSubmit, _signal, onWaiting) {
          assert.equal(platformId, "pikasoo");
          assert.equal(text, "https://pan.quark.cn/s/firstEligible");
          events.push("submit:one");
          await beforeSubmit();
          onWaiting?.();
          await humanVerification;
          return {
            status: "accepted",
            message: "平台已接收",
            receipt: "trial-receipt",
          };
        },
      },
    },
  );
  const addShare = async (suffix: string) => {
    const result = await f.add(false, {
      title: suffix,
      sourceText: `https://pan.quark.cn/s/source-${suffix}`,
    });
    f.app.db.run(
      `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
       verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
      f.provider.uid,
      f.provider.uid,
      suffix,
      `https://pan.quark.cn/s/${suffix}`,
      result.copyId,
    );
    return result;
  };
  try {
    const unknown = await addShare("uncertainOriginal");
    await addShare("firstEligible");
    await addShare("nextEligible");
    f.app.distribution.prepare("pikasoo");
    await until(() => !f.app.distribution.isBusy);

    f.app.db.run(
      "UPDATE distribution_tasks SET status='uncertain', created_at='2000-01-01' WHERE resource_id=?",
      unknown.resourceId,
    );
    f.app.db.run(
      "UPDATE distribution_tasks SET created_at='2000-01-02' WHERE title='firstEligible'",
    );
    f.app.db.run(
      "UPDATE distribution_tasks SET created_at='2000-01-03' WHERE title='nextEligible'",
    );
    const alias = f.app.db.get<{ id: string }>(
      "SELECT id FROM distribution_tasks WHERE title='nextEligible'",
    )!;
    f.app.db.run(
      "INSERT INTO distribution_task_sources VALUES('pikasoo','copy:old-alias',?,?,?,NULL,0)",
      alias.id,
      unknown.resourceId,
      unknown.copyId,
    );
    const storeStatus = (title: string) =>
      f.app.db.get<{ status: string }>(
        "SELECT status FROM distribution_tasks WHERE title=?",
        title,
      )?.status;
    await f.app.invoke("distribution.trial", { platformId: "pikasoo" });
    await until(
      () =>
        f.app.db.get<{ state: string }>(
          "SELECT state FROM distribution_runs WHERE platform_id='pikasoo'",
        )?.state === "waiting_verification",
    );
    assert.equal(storeStatus("firstEligible"), "submitting");
    assert.deepEqual(events, ["open:pikasoo:submit", "submit:one"]);
    completeVerification();
    await until(() => !f.app.distribution.isBusy);

    assert.equal(storeStatus("firstEligible"), "submitted");
    assert.equal(storeStatus("uncertainOriginal"), "uncertain");
    assert.equal(storeStatus("nextEligible"), "ready");
    assert.deepEqual(
      f.app.db
        .all<{ item_count: number; status: string; receipt: string }>(
          "SELECT item_count, status, receipt FROM distribution_batches",
        )
        .map((row) => ({ ...row })),
      [{ item_count: 1, status: "submitted", receipt: "trial-receipt" }],
    );
    assert.equal(
      f.app.db.get<{ n: number }>(
        "SELECT count(*) n FROM distribution_attempts",
      )?.n,
      1,
    );
    assert.throws(() => f.app.distribution.trial("pikasoo"), /没有可安全试分发/);
  } finally {
    completeVerification();
    f.app.distribution.pause("pikasoo");
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("易搜准备时过滤 URL 和加密记录中的提取码，只试投已确认免码的链接", async () => {
  const platformId = "yiso";
  const publicLink = "https://pan.quark.cn/s/YisoPublic";
  const sent: string[] = [];
  const f = await fixture({}, {
    distributionSessions: {
      async open() {},
      isOpen: () => false,
      async inspect() {
        return { status: "ready", message: "官网就绪", checkedAt: new Date().toISOString() };
      },
      async submit(platform, text, beforeSubmit) {
        assert.equal(platform, platformId);
        await beforeSubmit();
        sent.push(text);
        return { status: "per_link", message: "逐条回执", receipt: "", results: [
          { link: text, status: "accepted", message: "已接收" },
        ] };
      },
    },
  });
  try {
    const copies = new Map<string, string>();
    for (const [name, url, code] of [
      ["YisoEmbedded", "https://pan.quark.cn/s/YisoEmbedded?pwd=abcd", null],
      ["YisoEncrypted", "https://pan.quark.cn/s/YisoEncrypted", "efgh"],
      ["YisoMissing", "https://pan.quark.cn/s/YisoMissing", null],
      ["YisoPublic", publicLink, ""],
      ["YisoDuplicate", "https://pan.quark.cn/s/YisoEncrypted", ""],
    ] as const) {
      const { copyId } = await f.add(false, {
        title: name,
        sourceText: `https://pan.quark.cn/s/source${name}`,
      });
      copies.set(name, copyId);
      if (code !== null) await f.app.secrets.set(`share:${copyId}`, code, { preserveEmpty: true });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid, f.provider.uid, name, url, copyId,
      );
    }
    f.app.db.run(
      `INSERT INTO split_items(id,copy_id,file_id,file,ancestors,path,depth,status,share_id,share_url,owner_uid,verified_at)
       VALUES(?,?,'fixture-file',?,'[]','/拆分分享',1,'ready','YisoSplit',?,?,CURRENT_TIMESTAMP)`,
      "yiso-split", copies.get("YisoPublic")!, JSON.stringify({ name: "拆分分享" }),
      "https://pan.quark.cn/s/YisoSplit", f.provider.uid,
    );
    await f.app.secrets.set("split:yiso-split", "s493");
    const progress = () => f.app.distribution.overview().platforms
      .find(({ platform }) => platform.id === platformId)!;
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.equal(progress().pending, 1);
    assert.equal(progress().total, 1);
    assert.equal(progress().skipped, 1, "已确认带提取码的链接不计入易搜统计");
    assert.equal(f.app.distribution.list({ platformId, query: "", page: 1, status: "skipped" }).total, 4);
    f.app.distribution.trial(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.deepEqual(sent, [publicLink]);
    assert.equal(progress().delivered, 1);
    await f.app.secrets.set(`share:${copies.get("YisoEncrypted")}`, "", { preserveEmpty: true });
    await f.app.secrets.set(`share:${copies.get("YisoPublic")}`, "rj49");
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.equal(progress().pending, 1, "改为免码的同一分享重新进入队列");
    assert.equal(progress().skipped, 1);
    assert.equal(progress().delivered, 0, "已提交的带码链接也不参与当前进度");
    assert.equal(f.app.distribution.list({ platformId, query: "YisoPublic", page: 1, status: "submitted" }).total, 1);
    assert.equal(await f.app.secrets.get(`share:${copies.get("YisoPublic")}`), "rj49");
    await f.app.secrets.set(`share:${copies.get("YisoPublic")}`, "", { preserveEmpty: true });
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.equal(progress().delivered, 1, "恢复免码后沿用已有提交结果");
    assert.deepEqual(sent, [publicLink]);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("易搜准备后新增提取码时，放行投稿前拦截旧队列链接", async () => {
  let copyId: string;
  let submitted = 0;
  const f = await fixture({}, {
    distributionSessions: {
      async open() {},
      isOpen: () => false,
      async inspect() {
        return { status: "ready", message: "官网就绪", checkedAt: new Date().toISOString() };
      },
      async submit(_platform, _text, beforeSubmit) {
        await f.app.secrets.set(`share:${copyId}`, "late");
        await beforeSubmit();
        submitted++;
        return { status: "accepted", message: "已接收", receipt: "" };
      },
    },
  });
  try {
    ({ copyId } = await f.add(false));
    await f.app.secrets.set(`share:${copyId}`, "", { preserveEmpty: true });
    f.app.db.run(
      `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id='YisoLateCode',
       share_url='https://pan.quark.cn/s/YisoLateCode',
       verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
      f.provider.uid, f.provider.uid, copyId,
    );
    f.app.distribution.prepare("yiso");
    await until(() => !f.app.distribution.isBusy);
    f.app.distribution.start("yiso");
    await until(() => !f.app.distribution.isBusy);
    assert.equal(submitted, 0);
    const items = f.app.distribution.list({ platformId: "yiso", status: "skipped", page: 1, query: "" }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.status, "skipped_access");
    assert.equal(f.app.db.get<{ n: number }>("SELECT COUNT(*) n FROM distribution_attempts")?.n, 0);
  } finally {
    f.app.distribution.pause("yiso");
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("首次读取分发进度时排除易搜的旧带码记录，并保留官网历史", async () => {
  let inspections = 0;
  const f = await fixture({}, {
    distributionSessions: {
      async open() { assert.fail("核对历史应只读取本地数据"); },
      isOpen: () => false,
      async inspect() {
        inspections++;
        return { status: "ready", message: "", checkedAt: new Date().toISOString() };
      },
      async submit() { assert.fail("核对历史应只读取本地数据"); },
    },
  });
  try {
    const entries = [
      ["oldPending", "ready", "code"],
      ["oldFailure", "failed", "code"],
      ["oldUnknown", "uncertain", "code"],
      ["oldSuccess", "submitted", "code"],
      ["publicPending", "ready", ""],
      ["publicSuccess", "submitted", ""],
      ["publicReview", "uncertain", ""],
    ] as const;
    const copies = new Map<string, string>();
    for (const [title] of entries) {
      const { copyId } = await f.add(false, {
        title,
        sourceText: `https://pan.quark.cn/s/source-${title}`,
      });
      copies.set(title, copyId);
      await f.app.secrets.set(`share:${copyId}`, "", { preserveEmpty: true });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
          verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid, f.provider.uid, title, `https://pan.quark.cn/s/${title}`, copyId,
      );
    }
    for (const platformId of ["yiso", "qqq"] as const) {
      f.app.distribution.prepare(platformId);
      await until(() => !f.app.distribution.isBusy);
    }
    const at = new Date().toISOString();
    for (const [title, status, code] of entries) {
      if (code) await f.app.secrets.set(`share:${copies.get(title)}`, code);
      f.app.db.run(
        "UPDATE distribution_tasks SET status=?,accepted_at=? WHERE platform_id='yiso' AND title=?",
        status, status === "submitted" ? at : null, title,
      );
      if (status !== "ready") f.app.db.run(
        "INSERT INTO distribution_attempts(id,platform_id,task_id,sent_at) SELECT title,platform_id,id,? FROM distribution_tasks WHERE title=? AND platform_id='yiso'",
        at, title,
      );
    }
    f.app.db.run("UPDATE copies SET share_verified_at=NULL WHERE id=?", copies.get("oldFailure")!);
    f.app.db.run("DELETE FROM settings WHERE key='distribution:yiso-progress-reconciled'");

    const { platforms, library } = await f.app.invoke("distribution.overview") as DistributionOverview;
    const yiso = platforms.find(({ platform }) => platform.id === "yiso")!;
    assert.deepEqual(
      [yiso.total, yiso.pending, yiso.delivered, yiso.submitted, yiso.failed, yiso.uncertain, yiso.submittedToday],
      [3, 1, 1, 1, 0, 1, 2],
    );
    assert.equal(platforms.find(({ platform }) => platform.id === "qqq")?.total, 7);
    assert.equal(library.readyShares, 6);
    assert.equal(inspections, 2);
    assert.equal(f.app.distribution.retry("yiso").updated, 0);
    const history = f.app.distribution.list({ platformId: "yiso", status: "all", page: 1, query: "old" });
    assert.deepEqual(history.items.map(({ status }) => status).sort(), ["failed", "ready", "submitted", "uncertain"]);
    assert.equal(f.app.db.get<{ n: number }>("SELECT COUNT(*) n FROM distribution_attempts")?.n, 5);
  } finally {
    f.app.distribution.pause("yiso");
    f.app.distribution.pause("qqq");
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("咔帕搜索收到逐条回执后停止试投，未知回执也不会重发", async (t) => {
  for (const status of ["accepted", "uncertain"] as const) {
    await t.test(status, async () => {
      const platformId = "cuppaso";
      const link = "https://pan.quark.cn/s/TrialLink";
      let submits = 0;
      const f = await fixture(
        {},
        {
          distributionSessions: {
            async open() {},
            isOpen: () => false,
            async inspect() {
              return {
                status: "ready",
                message: "官网投稿表单可用",
                checkedAt: new Date().toISOString(),
              };
            },
            async submit(id, text, beforeSubmit) {
              assert.equal(id, platformId);
              assert.equal(text, link);
              assert.equal(++submits, 1);
              await beforeSubmit();
              return {
                status: "per_link",
                message: "已收到逐条回执。",
                receipt: "",
                results: [
                  {
                    link,
                    status,
                    message:
                      status === "accepted" ? "提交成功" : "没有明确回执",
                  },
                ],
              };
            },
          },
        },
      );
      try {
        const { copyId } = await f.add(false);
        f.app.db.run(
          `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
           verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
          f.provider.uid,
          f.provider.uid,
          "TrialLink",
          link,
          copyId,
        );
        f.app.distribution.prepare(platformId);
        await until(() => !f.app.distribution.isBusy);
        f.app.distribution.trial(platformId);
        await until(() => !f.app.distribution.isBusy);
        const progress = f.app.distribution
          .overview()
          .platforms.find(({ platform }) => platform.id === platformId)!;
        assert.equal(submits, 1);
        assert.equal(
          progress.run.state,
          status === "accepted" ? "paused" : "blocked",
        );
        assert.equal(progress.delivered, status === "accepted" ? 1 : 0);
        assert.equal(progress.uncertain, status === "uncertain" ? 1 : 0);
        assert.equal(f.app.distribution.batches(platformId, 1).items.length, 1);
      } finally {
        f.app.distribution.pause(platformId);
        await until(() => !f.app.distribution.isBusy);
        await f.cleanup();
      }
    });
  }
});

test("咔帕搜索试投翻过带提取码的链接，只为合规样本打开官网", async () => {
  const platformId = "cuppaso";
  const publicLink = "https://pan.quark.cn/s/PublicShare";
  const submissions: string[] = [];
  let opens = 0;
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {
          opens++;
        },
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "官网投稿表单可用",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(id, text, beforeSubmit) {
          assert.equal(id, platformId);
          await beforeSubmit();
          submissions.push(text);
          return { status: "accepted", message: "提交成功", receipt: "" };
        },
      },
    },
  );
  const progress = () =>
    f.app.distribution
      .overview()
      .platforms.find(({ platform }) => platform.id === platformId)!;
  const add = async (id: string, code = "") => {
    const { copyId } = await f.add(false, {
      title: `试投候选 ${id}`,
      sourceText: `https://pan.quark.cn/s/source${id}`,
    });
    f.app.db.run(
      `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
       verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
      f.provider.uid,
      f.provider.uid,
      id,
      `https://pan.quark.cn/s/${id}`,
      copyId,
    );
    await f.app.secrets.set(`share:${copyId}`, code, { preserveEmpty: true });
  };
  try {
    for (let index = 0; index < 51; index++)
      await add(`Protected${index}`, "abcd");
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    f.app.db.run(
      "UPDATE distribution_tasks SET created_at='2000-01-01' WHERE platform_id=?",
      platformId,
    );

    f.app.distribution.trial(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.match(progress().run.message, /可试投的分享均有提取码/);
    assert.equal(progress().pending, 51);
    assert.equal(opens, 0);
    assert.deepEqual(submissions, []);
    assert.equal(f.app.distribution.batches(platformId, 1).total, 0);

    await add("PublicShare");
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    f.app.distribution.trial(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.equal(opens, 1);
    assert.deepEqual(submissions, [publicLink]);
    assert.equal(progress().pending, 51);
    assert.equal(progress().delivered, 1);
    assert.equal(f.app.distribution.batches(platformId, 1).total, 1);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("咔帕搜索明确失败的公开链接重新入队后可以试投一条", async () => {
  const platformId = "cuppaso";
  const publicLink = "https://pan.quark.cn/s/RetryLink";
  const attempts: string[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "官网投稿表单可用",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(id, text, beforeSubmit) {
          assert.equal(id, platformId);
          await beforeSubmit();
          attempts.push(text);
          return {
            status: "per_link",
            message: "逐条回执",
            receipt: "",
            results: [
              attempts.length === 1
                ? { link: text, status: "rejected", message: "官网拒绝提交" }
                : { link: text, status: "accepted", message: "提交成功" },
            ],
          };
        },
      },
    },
  );
  const progress = () =>
    f.app.distribution
      .overview()
      .platforms.find(({ platform }) => platform.id === platformId)!;
  try {
    for (const [suffix, link] of [
      ["Public", publicLink],
      ["Protected", "https://pan.quark.cn/s/CodeOnly?pwd=abcd"],
    ]) {
      const { copyId } = await f.add(false, {
        title: `重试分发样本 ${suffix}`,
        sourceText: `https://pan.quark.cn/s/source${suffix}`,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid,
        f.provider.uid,
        suffix,
        link,
        copyId,
      );
    }
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    f.app.distribution.trial(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.equal(progress().failed, 1);

    f.app.distribution.trial(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.match(progress().run.message, /重试失败项/);
    assert.deepEqual(attempts, [publicLink]);

    assert.equal(f.app.distribution.retry(platformId).updated, 1);
    f.app.distribution.trial(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.deepEqual(attempts, [publicLink, publicLink]);
    assert.equal(progress().delivered, 1);
    assert.equal(progress().failed, 0);

    f.app.distribution.trial(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.deepEqual(attempts, [publicLink, publicLink]);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("咔帕搜索批量分发只发送无提取码的夸克和迅雷链接", async () => {
  const platformId = "cuppaso";
  assert.deepEqual(distributionPlatform(platformId).supportedProviders, [
    "quark",
    "xunlei",
  ]);
  const links: string[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "官网投稿表单可用",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(id, text, beforeSubmit) {
          assert.equal(id, platformId);
          await beforeSubmit();
          links.push(...text.split("\n"));
          return { status: "accepted", message: "提交成功", receipt: "" };
        },
      },
    },
  );
  try {
    const addAccount = async (provider: "baidu" | "xunlei") => {
      const account = (await f.app.invoke("account.add", {
        provider,
        alias: provider,
      })) as { id: string };
      await f.app.invoke("account.check", { id: account.id });
      return account.id;
    };
    const baidu = await addAccount("baidu");
    const xunlei = await addAccount("xunlei");
    const quarkLink = "https://pan.quark.cn/s/QuarkTest";
    const thunderLink = "https://pan.xunlei.com/s/ThunderTest";
    for (const [accountId, sourceText, link] of [
      [
        baidu,
        "https://pan.baidu.com/s/source",
        "https://pan.baidu.com/s/BaiduTest",
      ],
      [f.account.id, "https://pan.quark.cn/s/source", quarkLink],
      [xunlei, "https://pan.xunlei.com/s/source", thunderLink],
      [
        xunlei,
        "https://pan.xunlei.com/s/source2",
        "https://pan.xunlei.com/s/Protected?pwd=abcd",
      ],
    ]) {
      const { copyId } = await f.add(false, {
        accountId,
        sourceText,
        title: `分发样本 ${sourceText}`,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid,
        f.provider.uid,
        link,
        link,
        copyId,
      );
    }
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    f.app.distribution.start(platformId);
    await until(() => !f.app.distribution.isBusy);
    assert.deepEqual(new Set(links), new Set([quarkLink, thunderLink]));
    const progress = f.app.distribution
      .overview()
      .platforms.find(({ platform }) => platform.id === platformId)!;
    assert.equal(progress.delivered, 2);
    assert.equal(progress.skipped, 1);
    assert.equal(progress.blocked, 1);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("咔帕搜索自动重试服务器错误后继续下一批", async () => {
  const platformId = "cuppaso";
  const acceptedLink = "https://pan.quark.cn/s/AcceptBatch";
  const failureLink = "https://pan.quark.cn/s/FailBatch";
  const sent: string[] = [];
  const resets: boolean[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "官网投稿表单可用",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(id, text, beforeSubmit, _signal, onWaiting, headed) {
          assert.equal(id, platformId);
          assert.equal(headed, false);
          assert.equal(typeof onWaiting, "function");
          await beforeSubmit();
          sent.push(text);
          return {
            status: "per_link",
            message: "官网逐条回执",
            receipt: "",
            results: [
              text === acceptedLink
                ? { link: text, status: "accepted", message: "提交成功" }
                : {
                    link: text,
                    status: "server_error",
                    message: "官网服务器返回 HTTP 500",
                  },
            ],
          };
        },
        async finishRun(_id, options) {
          resets.push(options?.resetOfficialForm === true);
        },
      },
    },
  );
  try {
    for (const [suffix, link] of [
      ["Accepted", acceptedLink],
      ["Failed", failureLink],
    ]) {
      const { copyId } = await f.add(false, {
        title: `连续投稿样本 ${suffix}`,
        sourceText: `https://pan.quark.cn/s/source${suffix}`,
      });
      f.app.db.run(
        `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
         verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
        f.provider.uid,
        f.provider.uid,
        suffix,
        link,
        copyId,
      );
    }
    f.app.distribution.prepare(platformId);
    await until(() => !f.app.distribution.isBusy);
    f.app.db.run(
      "UPDATE distribution_tasks SET created_at='2000-01-01' WHERE platform_id=? AND share_url=?",
      platformId,
      failureLink,
    );
    f.app.distribution.configureRun(platformId, {
      headed: false,
      maxLinks: 1,
      wait: { minSeconds: 0, maxSeconds: 0 },
    });
    const progress = () =>
      f.app.distribution
        .overview()
        .platforms.find(({ platform }) => platform.id === platformId)!;
    f.app.distribution.start(platformId);
    await until(() => !f.app.distribution.isBusy);
    const result = progress();
    assert.deepEqual(sent, [failureLink, failureLink, failureLink, acceptedLink]);
    assert.deepEqual(resets, [false, true]);
    assert.equal(result.pending, 0);
    assert.equal(result.delivered, 1);
    assert.equal(result.failed, 1);
    assert.equal(result.run.state, "blocked");
    assert.match(result.run.message, /已提交 1 条.*仍失败/);
  } finally {
    f.app.distribution.pause(platformId);
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});

test("本轮批次上限约束连续分发和官网报错重试", async (t) => {
  for (const thirdStatus of ["accepted", "server_error"] as const) {
    await t.test(thirdStatus, async () => {
      const platformId = "iwangpan";
      const sent: string[] = [];
      const resets: boolean[] = [];
      const f = await fixture(
        {},
        {
          distributionSessions: {
            async open() {},
            isOpen: () => false,
            async inspect() {
              return {
                status: "ready",
                message: "官网投稿表单可用",
                checkedAt: new Date().toISOString(),
              };
            },
            async submit(id, text, beforeSubmit, _signal, _onWaiting, headed) {
              assert.equal(id, platformId);
              assert.equal(headed, false);
              assert.equal(text.split("\n").length, 1);
              await beforeSubmit();
              sent.push(text);
              const status = sent.length === 3 ? thirdStatus : "accepted";
              return {
                status: "per_link",
                message: "逐条回执",
                receipt: "",
                results: [
                  {
                    link: text,
                    status,
                    message:
                      status === "accepted"
                        ? "提交成功"
                        : "官网服务器返回 HTTP 500",
                  },
                ],
              };
            },
            async finishRun(_id, options) {
              resets.push(options?.resetOfficialForm === true);
            },
          },
        },
      );
      try {
        for (let index = 1; index <= 4; index++) {
          const key = `LimitBatch${index}`;
          const { copyId } = await f.add(false, {
            title: `批次上限样本 ${index}`,
            sourceText: `https://pan.quark.cn/s/source${index}`,
          });
          f.app.db.run(
            `UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,
             verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?`,
            f.provider.uid,
            f.provider.uid,
            key,
            `https://pan.quark.cn/s/${key}`,
            copyId,
          );
        }
        f.app.distribution.prepare(platformId);
        await until(() => !f.app.distribution.isBusy);
        const saved = f.app.distribution.configureRun(platformId, {
          headed: false,
          maxLinks: 100,
          wait: { minSeconds: 0, maxSeconds: 0 },
        });
        await f.app.invoke("distribution.start", {
          platformId,
          limits: { maxBatches: 3, maxLinks: 1 },
        });
        await until(() => !f.app.distribution.isBusy);
        const result = f.app.distribution
          .overview()
          .platforms.find(({ platform }) => platform.id === platformId)!;
        assert.equal(sent.length, 3);
        assert.equal(new Set(sent).size, 3);
        assert.deepEqual(resets, [false, true]);
        assert.equal(result.run.state, "paused");
        assert.match(result.run.message, /已达到本轮 3 批的上限/);
        assert.equal(result.delivered, thirdStatus === "accepted" ? 3 : 2);
        assert.equal(result.pending, thirdStatus === "accepted" ? 1 : 2);
        assert.equal(result.failed, 0);
        assert.deepEqual(result.settings, saved);
      } finally {
        f.app.distribution.pause(platformId);
        await until(() => !f.app.distribution.isBusy);
        await f.cleanup();
      }
    });
  }
});

test("皮卡搜索首批最多 200 条，收到回执后才可提交剩余链接", async () => {
  let submitFirst!: () => void;
  let submitSecond!: () => void;
  const first = new Promise<void>((resolve) => {
    submitFirst = resolve;
  });
  const second = new Promise<void>((resolve) => {
    submitSecond = resolve;
  });
  const sizes: number[] = [];
  const f = await fixture(
    {},
    {
      distributionSessions: {
        async open() {},
        isOpen: () => false,
        async inspect() {
          return {
            status: "ready",
            message: "官网投稿表单可用",
            checkedAt: new Date().toISOString(),
          };
        },
        async submit(platformId, text, beforeSubmit, signal, onWaiting) {
          assert.equal(platformId, "pikasoo");
          const submission = sizes.length ? second : first;
          sizes.push(text.split("\n").length);
          onWaiting?.();
          await submission;
          signal.throwIfAborted();
          await beforeSubmit();
          return {
            status: "accepted",
            message: "平台已接收",
            receipt: "official",
          };
        },
      },
    },
  );
  const platform = () =>
    f.app.distribution
      .overview()
      .platforms.find((item) => item.platform.id === "pikasoo")!;
  try {
    for (let i = 0; i < 201; i++) {
      const share = `pikasooShare${i}`;
      const { copyId } = await f.add(false, {
        title: share,
        sourceText: `https://pan.quark.cn/s/source-${share}`,
      });
      f.app.db.run(
        "UPDATE copies SET status='ready',owner_uid=?,share_owner_uid=?,share_id=?,share_url=?,verified_at=CURRENT_TIMESTAMP,share_verified_at=CURRENT_TIMESTAMP WHERE id=?",
        f.provider.uid,
        f.provider.uid,
        share,
        `https://pan.quark.cn/s/${share}`,
        copyId,
      );
    }
    f.app.distribution.prepare("pikasoo");
    await until(() => !f.app.distribution.isBusy);
    f.app.distribution.start("pikasoo");
    await until(() => platform().run.state === "waiting_verification");
    assert.deepEqual(sizes, [200]);
    assert.equal(platform().delivered, 0);
    assert.throws(() => f.app.distribution.start("pikasoo"), /仍有任务/);
    submitFirst();
    await until(() => !f.app.distribution.isBusy);
    assert.equal(platform().run.state, "waiting_next_batch");
    assert.equal(platform().delivered, 200);
    assert.equal(platform().pending, 1);
    assert.deepEqual(sizes, [200]);

    f.app.distribution.start("pikasoo");
    await until(() => platform().run.state === "waiting_verification");
    assert.deepEqual(sizes, [200, 1]);
    submitSecond();
    await until(() => !f.app.distribution.isBusy);
    assert.equal(platform().run.state, "completed");
    assert.equal(platform().delivered, 201);
    assert.equal(platform().pending, 0);
  } finally {
    f.app.distribution.pause("pikasoo");
    submitFirst();
    submitSecond();
    await until(() => !f.app.distribution.isBusy);
    await f.cleanup();
  }
});
