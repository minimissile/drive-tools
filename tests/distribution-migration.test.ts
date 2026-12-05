import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Database, databaseSchemaVersion } from "../core/database";
import { legacyDistributionShareIndexes } from "../core/distribution/migration";
import { DistributionStore } from "../core/distribution/store";
import { distributionNoteLimit } from "../shared/distribution";

test("分发历史瘦身保留进度、去重、当前结果和核对依据", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panxu-distribution-history-"));
  const path = join(dir, "library.db");
  let db: Database | undefined;
  try {
    db = new Database(path);
    const at = new Date().toISOString();
    db.db.exec(`
      DROP TABLE weibo_collection_samples;
      DROP TABLE weibo_collection_members;
      DROP TABLE weibo_collected_posts;
      DROP TABLE weibo_collection_jobs;
      DROP INDEX distribution_task_batch;
      ALTER TABLE distribution_tasks DROP COLUMN result_reference;
      CREATE TABLE distribution_events(id INTEGER PRIMARY KEY,task_id TEXT NOT NULL REFERENCES distribution_tasks(id),
        status TEXT NOT NULL,note TEXT NOT NULL,receipt TEXT NOT NULL DEFAULT '',url TEXT NOT NULL DEFAULT '',at TEXT NOT NULL);
      CREATE INDEX distribution_task_events ON distribution_events(task_id,id DESC);
      CREATE TABLE distribution_batch_items(batch_id TEXT NOT NULL REFERENCES distribution_batches(id),
        task_id TEXT NOT NULL REFERENCES distribution_tasks(id),PRIMARY KEY(batch_id,task_id));
      PRAGMA user_version=55;
    `);
    db.setSetting("library-sentinel", "unchanged");
    db.run(
      "INSERT INTO distribution_batches(id,platform_id,status,item_count,message,receipt,created_at,submitted_at) VALUES('batch','yiso','uncertain',2,'有 1 条待核对','official-batch-1',?,?)",
      at,
      at,
    );
    for (const [id, status, batch, acceptedAt, message] of [
      ["known", "submitted", "batch", at, "官网上传成功"],
      ["unclear", "uncertain", "batch", null, "结果未知，请核对。".repeat(40)],
      ["pending", "ready", null, null, "已从资源库全量扫描入队，尚未投稿。"],
    ] as const) {
      db.run(
        `INSERT INTO distribution_tasks(id,platform_id,share_record_id,resource_id,copy_id,title,provider,
         share_key,share_url,share_version,status,created_at,updated_at,submitted_at,accepted_at,message,batch_id)
         VALUES(?,'yiso',?,?,?,?,'quark',?,?,1,?,?,?,?,?,?,?)`,
        id,
        `copy:${id}`,
        `resource:${id}`,
        id,
        id,
        `quark:${id}`,
        `https://pan.quark.cn/s/${id}`,
        status,
        at,
        at,
        batch ? at : null,
        acceptedAt,
        message,
        batch,
      );
      db.run(
        "INSERT INTO distribution_task_sources(platform_id,share_record_id,task_id,resource_id,copy_id,active) VALUES('yiso',?,?,?,?,1)",
        `copy:${id}`,
        id,
        `resource:${id}`,
        id,
      );
      if (batch)
        db.run("INSERT INTO distribution_batch_items VALUES(?,?)", batch, id);
      db.run(
        "INSERT INTO distribution_events(task_id,status,note,receipt,at) VALUES(?,?,?,?,?)",
        id,
        status,
        message,
        batch ? "official-batch-1" : "",
        at,
      );
    }
    db.run(
      "INSERT INTO distribution_events(task_id,status,note,url,at) VALUES('unclear','uncertain','手动核对','https://yiso.fun/results/one',?)",
      at,
    );
    db.run(
      "INSERT INTO distribution_attempts(id,platform_id,task_id,sent_at) VALUES('old','yiso','known','2000-01-01T00:00:00.000Z'),('recent','yiso','unclear',?)",
      at,
    );
    db.close();
    db = undefined;

    db = new Database(path);
    assert.equal(
      db.get<{ user_version: number }>("PRAGMA user_version")!.user_version,
      databaseSchemaVersion,
    );
    assert.equal(db.setting("library-sentinel", ""), "unchanged");
    assert.equal(
      db.get(
        "SELECT 1 FROM sqlite_schema WHERE name IN ('distribution_events','distribution_batch_items')",
      ),
      undefined,
    );
    assert.deepEqual(
      db
        .all<{ id: string }>("SELECT id FROM distribution_attempts")
        .map(({ id }) => id),
      ["recent"],
    );
    assert.deepEqual(db.all("PRAGMA foreign_key_check"), []);
    assert.equal(
      db.get<{ n: number }>("SELECT COUNT(*) n FROM distribution_task_sources")!
        .n,
      3,
    );

    const store = new DistributionStore(db);
    store.recover();
    const result = new Map(
      store
        .list({ platformId: "yiso", status: "all", query: "", page: 1 })
        .items.map((record) => [record.id, record]),
    );
    assert.equal(result.get("pending")?.message, "");
    assert.equal(result.get("known")?.message, "");
    assert.equal(result.get("known")?.reference, "official-batch-1");
    assert.equal(result.get("known")?.status, "submitted");
    assert.equal(store.findByShareKey("yiso", "quark:known")?.id, "known");
    assert.equal(
      result.get("unclear")?.reference,
      "https://yiso.fun/results/one",
    );
    assert.equal(result.get("unclear")?.message.length, distributionNoteLimit);
    const summary = () =>
      store.summary().find(({ platform }) => platform.id === "yiso")!;
    assert.equal(summary().delivered, 1);
    assert.equal(summary().pending, 1);
    assert.equal(summary().uncertain, 1);
    assert.equal(summary().submittedToday, 1);
    store.reconcileBatch("batch");
    assert.equal(store.batches("yiso", 1).items[0].status, "uncertain");
    store.setTaskStatus("unclear", "submitted", "");
    store.reconcileBatch("batch");
    assert.equal(summary().delivered, 2);
    assert.equal(store.batches("yiso", 1).items[0].status, "checked");

    const backupName = (await readdir(dir)).find((name) =>
      name.startsWith("library.db.before-v56-"),
    );
    assert.ok(backupName);
    const backup = new DatabaseSync(join(dir, backupName), { readOnly: true });
    try {
      assert.equal(
        backup.prepare("SELECT COUNT(*) n FROM distribution_events").get()?.n,
        4,
      );
    } finally {
      backup.close();
    }
    db.close();
    db = undefined;
    db = new Database(path);
    assert.equal(
      db.get<{ status: string }>(
        "SELECT status FROM distribution_tasks WHERE id='unclear'",
      )?.status,
      "submitted",
    );
    assert.equal(
      (await readdir(dir)).filter((name) =>
        name.startsWith("library.db.before-v56-"),
      ).length,
      1,
    );
  } finally {
    db?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("97 盘搜迁移旧分享约束后可入队换链，保留历史提交与唯一去重", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panxu-distribution-rebind-"));
  const path = join(dir, "library.db");
  const platformId = "pansoo97";
  const share = {
    sourceRow: 1,
    shareRecordId: "copy:source",
    resourceId: "resource",
    copyId: "source",
    splitItemId: null,
    title: "资源",
    category: "",
    tagsJson: "[]",
    provider: "quark",
    shareUrl: "https://pan.quark.cn/s/oldLink",
    shareId: "oldLink",
    shareVersion: 1,
    eligible: 1,
  };
  const replacement = {
    ...share,
    shareUrl: "https://pan.quark.cn/s/newLink",
    shareId: "newLink",
    shareVersion: 2,
  };
  let db: Database | undefined;
  try {
    db = new Database(path);
    const table = db.get<{ sql: string }>("SELECT sql FROM sqlite_schema WHERE name='distribution_tasks'")!.sql;
    const indexes = db.all<{ sql: string }>(
      "SELECT sql FROM sqlite_schema WHERE tbl_name='distribution_tasks' AND type='index' AND sql IS NOT NULL",
    );
    db.db.exec("DROP TABLE distribution_tasks;");
    db.db.exec(table.replace(/\)\s*$/, ", UNIQUE(platform_id,share_record_id))"));
    for (const { sql } of indexes) db.db.exec(sql);
    db.db.exec("PRAGMA user_version=58;");

    let store = new DistributionStore(db);
    store.recover();
    store.sync(share, platformId);
    const oldTask = store.findByShareKey(platformId, "quark:oldLink")!;
    const batchId = store.createBatch(platformId, [oldTask]);
    store.sent(batchId, [oldTask]);
    store.finishBatch(batchId, [oldTask], "submitted", "官网已接收", "original-receipt");
    const submitted = store.get(oldTask.id);
    assert.equal(legacyDistributionShareIndexes(db.db).length, 1);
    assert.throws(
      () => db!.transaction(() => store.sync(replacement, platformId)),
      /UNIQUE constraint failed: distribution_tasks\.platform_id, distribution_tasks\.share_record_id/,
    );
    db.close();
    db = undefined;

    db = new Database(path);
    assert.equal(legacyDistributionShareIndexes(db.db).length, 0);
    assert.equal(db.get<{ foreign_keys: number }>("PRAGMA foreign_keys")?.foreign_keys, 1);
    assert.deepEqual(db.all("PRAGMA foreign_key_check"), []);
    store = new DistributionStore(db);
    assert.deepEqual(store.get(oldTask.id), submitted);
    assert.equal(store.batches(platformId, 1).items[0].receipt, "original-receipt");
    assert.equal(db.get<{ n: number }>("SELECT COUNT(*) n FROM distribution_attempts WHERE task_id=?", oldTask.id)?.n, 1);
    db.transaction(() => store.sync(replacement, platformId));
    db.transaction(() => store.sync(replacement, platformId));
    const newTask = store.findByShareKey(platformId, "quark:newLink")!;
    assert.equal(newTask.status, "ready");
    assert.notEqual(newTask.id, oldTask.id);
    assert.deepEqual(
      db.all<{ task_id: string; active: number }>(
        "SELECT task_id,active FROM distribution_task_sources WHERE platform_id=? AND share_record_id=? ORDER BY active",
        platformId,
        share.shareRecordId,
      ).map(({ task_id, active }) => [task_id, active]),
      [[oldTask.id, 0], [newTask.id, 1]],
    );
    const stats = store.summary().find(({ platform }) => platform.id === platformId)!;
    assert.deepEqual([stats.delivered, stats.pending, stats.total], [1, 1, 2]);
    assert.equal(store.list({ platformId, status: "all", query: "", page: 1 }).items
      .find(({ id }) => id === oldTask.id)?.reference, "original-receipt");
    assert.throws(
      () => db!.run("UPDATE distribution_tasks SET share_key='quark:oldLink' WHERE id=?", newTask.id),
      /UNIQUE constraint failed: distribution_tasks\.platform_id, distribution_tasks\.share_key/,
    );
    assert.throws(
      () => db!.run("UPDATE distribution_task_sources SET active=1 WHERE task_id=?", oldTask.id),
      /UNIQUE constraint failed: distribution_task_sources\.platform_id, distribution_task_sources\.share_record_id/,
    );
    assert.equal((await readdir(dir)).filter((name) => name.startsWith("library.db.before-v59-")).length, 1);
  } finally {
    db?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
