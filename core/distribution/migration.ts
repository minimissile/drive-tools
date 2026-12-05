import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  distributionIssueStatuses,
  distributionNoteLimit,
} from "../../shared/distribution";

export function legacyDistributionShareIndexes(db: DatabaseSync) {
  const indexedColumns = db.prepare("SELECT name FROM pragma_index_info(?)");
  return db.prepare(`
    SELECT name FROM pragma_index_list('distribution_tasks') WHERE "unique"=1
  `).all().map(({ name }) => String(name)).filter((name) => {
    const columns = indexedColumns.all(name).map((column) => column.name);
    return columns.length === 2 && columns.includes("platform_id") && columns.includes("share_record_id");
  });
}

/** Only active sources must be unique. Each older link keeps its own task and receipt. */
export function repairDistributionShareHistory(db: DatabaseSync, legacyIndexes: readonly string[]) {
  const schemaObjects = db.prepare(`
    SELECT name,sql FROM sqlite_schema WHERE tbl_name='distribution_tasks'
      AND type IN ('index','trigger') AND sql IS NOT NULL
    ORDER BY type,name
  `).all();
  db.exec(`
    CREATE TABLE distribution_tasks_rebuilt(
      id TEXT PRIMARY KEY,platform_id TEXT NOT NULL,share_record_id TEXT NOT NULL,
      resource_id TEXT NOT NULL,copy_id TEXT NOT NULL,split_item_id TEXT,
      title TEXT NOT NULL,provider TEXT NOT NULL,share_key TEXT NOT NULL,share_url TEXT NOT NULL,
      share_version INTEGER NOT NULL,status TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',
      batch_id TEXT,submitted_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
      accepted_at TEXT,result_reference TEXT NOT NULL DEFAULT '',yiso_has_code INTEGER NOT NULL DEFAULT 0,
      UNIQUE(platform_id,share_key)
    );
    INSERT INTO distribution_tasks_rebuilt(rowid,id,platform_id,share_record_id,resource_id,copy_id,split_item_id,
      title,provider,share_key,share_url,share_version,status,message,batch_id,submitted_at,
      created_at,updated_at,accepted_at,result_reference,yiso_has_code)
    SELECT rowid,id,platform_id,share_record_id,resource_id,copy_id,split_item_id,
      title,provider,share_key,share_url,share_version,status,message,batch_id,submitted_at,
      created_at,updated_at,accepted_at,result_reference,yiso_has_code FROM distribution_tasks;
    DROP TABLE distribution_tasks;
    ALTER TABLE distribution_tasks_rebuilt RENAME TO distribution_tasks;
  `);
  for (const { name, sql } of schemaObjects) {
    if (!legacyIndexes.includes(String(name))) db.exec(String(sql));
  }
  if (
    db.prepare("PRAGMA foreign_key_check(distribution_task_sources)").get() ||
    db.prepare("PRAGMA foreign_key_check(distribution_attempts)").get()
  ) {
    throw new Error("分发记录索引升级失败，关联记录未通过校验。");
  }
}

export function compactDistributionRecords(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE distribution_tasks ADD COLUMN result_reference TEXT NOT NULL DEFAULT '';
    UPDATE distribution_tasks AS task
    SET message=CASE WHEN status IN (${distributionIssueStatuses.map((status) => `'${status}'`).join(",")})
      THEN substr(trim(message),1,${distributionNoteLimit}) ELSE '' END,
    result_reference=COALESCE((
      SELECT CASE WHEN e.url<>'' THEN e.url ELSE trim(e.receipt) END
      FROM distribution_events e
      WHERE e.task_id=task.id AND (e.url<>'' OR (
        trim(e.receipt)<>'' AND e.receipt<>COALESCE((
          SELECT b.receipt FROM distribution_batches b WHERE b.id=task.batch_id
        ),'')
      ))
      ORDER BY e.id DESC LIMIT 1
    ),'');
    UPDATE distribution_batches
    SET message=substr(trim(message),1,${distributionNoteLimit})
    WHERE length(message)>${distributionNoteLimit};
    DELETE FROM distribution_attempts WHERE sent_at<strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day');
    DROP TABLE distribution_events;
    DROP TABLE distribution_batch_items;
    CREATE INDEX distribution_task_batch ON distribution_tasks(batch_id) WHERE batch_id IS NOT NULL;
  `);
}

/** Normalize the early assisted-posting records without dropping their receipts. */
export function migrateDistribution(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE distribution_tasks RENAME TO distribution_tasks_v1;
    DROP INDEX distribution_platform_status;
    CREATE TABLE distribution_tasks(
      id TEXT PRIMARY KEY,platform_id TEXT NOT NULL,share_record_id TEXT NOT NULL,
      resource_id TEXT NOT NULL,copy_id TEXT NOT NULL,split_item_id TEXT,
      title TEXT NOT NULL,provider TEXT NOT NULL,share_key TEXT NOT NULL,share_url TEXT NOT NULL,
      share_version INTEGER NOT NULL,status TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',
      batch_id TEXT,submitted_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
      UNIQUE(platform_id,share_key));
    CREATE INDEX distribution_pending ON distribution_tasks(platform_id,status,created_at,id);
    CREATE INDEX distribution_resource ON distribution_tasks(platform_id,resource_id);
    CREATE TABLE distribution_task_sources(platform_id TEXT NOT NULL,share_record_id TEXT NOT NULL,
      task_id TEXT NOT NULL REFERENCES distribution_tasks(id),resource_id TEXT NOT NULL,
      copy_id TEXT NOT NULL,split_item_id TEXT,PRIMARY KEY(platform_id,share_record_id));
    CREATE INDEX distribution_source_task ON distribution_task_sources(task_id);
    CREATE TABLE distribution_events(id INTEGER PRIMARY KEY,task_id TEXT NOT NULL REFERENCES distribution_tasks(id),
      status TEXT NOT NULL,note TEXT NOT NULL,receipt TEXT NOT NULL DEFAULT '',url TEXT NOT NULL DEFAULT '',at TEXT NOT NULL);
    CREATE INDEX distribution_task_events ON distribution_events(task_id,id DESC);
    CREATE TABLE distribution_batches(id TEXT PRIMARY KEY,platform_id TEXT NOT NULL,status TEXT NOT NULL,
      item_count INTEGER NOT NULL,message TEXT NOT NULL DEFAULT '',receipt TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,submitted_at TEXT,completed_at TEXT);
    CREATE INDEX distribution_batch_history ON distribution_batches(platform_id,created_at DESC);
    CREATE TABLE distribution_batch_items(batch_id TEXT NOT NULL REFERENCES distribution_batches(id),
      task_id TEXT NOT NULL REFERENCES distribution_tasks(id),PRIMARY KEY(batch_id,task_id));
    CREATE TABLE distribution_attempts(id TEXT PRIMARY KEY,platform_id TEXT NOT NULL,
      task_id TEXT NOT NULL REFERENCES distribution_tasks(id),batch_id TEXT,sent_at TEXT NOT NULL);
    CREATE INDEX distribution_daily_attempts ON distribution_attempts(platform_id,sent_at);
    CREATE TABLE distribution_runs(platform_id TEXT PRIMARY KEY,state TEXT NOT NULL DEFAULT 'idle',
      scan_kind TEXT NOT NULL DEFAULT 'copy',scan_cursor INTEGER NOT NULL DEFAULT 0,
      copy_ceiling INTEGER NOT NULL DEFAULT 0,split_ceiling INTEGER NOT NULL DEFAULT 0,
      scanned INTEGER NOT NULL DEFAULT 0,readiness TEXT,message TEXT NOT NULL DEFAULT '',
      started_at TEXT,updated_at TEXT NOT NULL);
  `);
  const insert = db.prepare(
    `INSERT INTO distribution_tasks(id,platform_id,share_record_id,resource_id,copy_id,title,provider,share_key,share_url,share_version,status,message,submitted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const source = db.prepare(
    "INSERT INTO distribution_task_sources VALUES(?,?,?,?,?,NULL)",
  );
  const event = db.prepare(
    "INSERT INTO distribution_events(task_id,status,note,receipt,url,at) VALUES(?,?,?,?,?,?)",
  );
  const attempt = db.prepare(
    "INSERT INTO distribution_attempts(id,platform_id,task_id,sent_at) VALUES(?,?,?,?)",
  );
  for (const row of db
    .prepare("SELECT * FROM distribution_tasks_v1")
    .iterate()) {
    const task = JSON.parse(String(row.data));
    insert.run(
      row.id,
      row.platform_id,
      `copy:${row.copy_id}`,
      row.resource_id,
      row.copy_id,
      task.title,
      task.provider,
      row.share_key,
      task.shareUrl,
      task.shareVersion,
      row.status,
      task.events.at(-1)?.note ?? "",
      row.submitted_at,
      row.created_at,
      row.updated_at,
    );
    source.run(
      row.platform_id,
      `copy:${row.copy_id}`,
      row.id,
      row.resource_id,
      row.copy_id,
    );
    for (const item of task.events) {
      event.run(
        row.id,
        item.status,
        item.note,
        item.receipt ?? "",
        item.url ?? "",
        item.at,
      );
      if (item.submission)
        attempt.run(
          `distribution_${randomUUID()}`,
          row.platform_id,
          row.id,
          item.at,
        );
    }
  }
  db.exec("DROP TABLE distribution_tasks_v1; PRAGMA user_version=24;");
}
