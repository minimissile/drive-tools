import type { DatabaseSync } from "node:sqlite";
import {
  defaultTelegramChannel,
  telegramDefaultDirectory,
} from "../../shared/telegram-resources";

export function migrateTelegramResources(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_channels(
      channel TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '',
      account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      directory TEXT NOT NULL DEFAULT '${telegramDefaultDirectory}', enabled INTEGER NOT NULL DEFAULT 0,
      newest INTEGER, history_before INTEGER, catchup_before INTEGER, catchup_head INTEGER,
      last_checked_at TEXT, next_check_at TEXT, error TEXT, failures INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS telegram_resource_items(
      id TEXT PRIMARY KEY, channel TEXT NOT NULL REFERENCES telegram_channels(channel),
      message_id INTEGER NOT NULL, source_url TEXT NOT NULL, provider TEXT NOT NULL,
      title TEXT NOT NULL, summary TEXT NOT NULL, tags TEXT NOT NULL, size TEXT,
      published_at TEXT, disposition TEXT NOT NULL DEFAULT 'pending', error TEXT,
      resource_id TEXT REFERENCES resources(id) ON DELETE SET NULL,
      job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
      classification TEXT NOT NULL DEFAULT 'pending', classification_retry_at TEXT,
      UNIQUE(channel,message_id,source_url)
    );
    CREATE INDEX IF NOT EXISTS telegram_items_channel ON telegram_resource_items(channel,message_id DESC);
    CREATE INDEX IF NOT EXISTS telegram_items_source ON telegram_resource_items(source_url);
    CREATE INDEX IF NOT EXISTS telegram_items_resource ON telegram_resource_items(resource_id) WHERE resource_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS telegram_items_job ON telegram_resource_items(job_id) WHERE job_id IS NOT NULL;
  `);
  db.prepare(
    "INSERT OR IGNORE INTO telegram_channels(channel,title) VALUES(?,?)",
  ).run(defaultTelegramChannel, "网盘资源收藏（移动云盘）");
}

export function migrateTelegramActivity(db: DatabaseSync) {
  const manualColumn = db
    .prepare(
      "SELECT name FROM pragma_table_info('telegram_resource_items') WHERE name='manual_transfer'",
    )
    .get();
  if (!manualColumn)
    db.exec(
      "ALTER TABLE telegram_resource_items ADD COLUMN manual_transfer INTEGER NOT NULL DEFAULT 0",
    );
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_activity(
      id INTEGER PRIMARY KEY, channel TEXT NOT NULL REFERENCES telegram_channels(channel),
      at TEXT NOT NULL, message TEXT NOT NULL, level TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS telegram_activity_channel ON telegram_activity(channel,id DESC);
  `);
  db.prepare(
    "UPDATE telegram_channels SET directory=? WHERE directory='/电报采集'",
  ).run(telegramDefaultDirectory);
}

export function migrateTelegramAutomaticShares(db: DatabaseSync) {
  const hasColumn = (
    table: "telegram_channels" | "telegram_resource_items",
    name: string,
  ) =>
    db
      .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`)
      .get(name);
  if (!hasColumn("telegram_channels", "create_shares"))
    db.exec(
      "ALTER TABLE telegram_channels ADD COLUMN create_shares INTEGER NOT NULL DEFAULT 0",
    );
  if (!hasColumn("telegram_resource_items", "share_state"))
    db.exec(
      "ALTER TABLE telegram_resource_items ADD COLUMN share_state TEXT NOT NULL DEFAULT 'none'",
    );
}

export function migrateTelegramBackfill(db: DatabaseSync) {
  const exists = db.prepare(
    "SELECT 1 FROM pragma_table_info('telegram_channels') WHERE name=?",
  );
  for (const [name, type] of [
    ["backfill_history", "INTEGER NOT NULL DEFAULT 0"],
    ["last_history_at", "TEXT"],
    ["next_history_at", "TEXT"],
    ["history_error", "TEXT"],
  ]) {
    if (!exists.get(name))
      db.exec(`ALTER TABLE telegram_channels ADD COLUMN ${name} ${type}`);
  }
}

export function migrateTelegramSizeLimit(db: DatabaseSync) {
  const column = db.prepare(
    "SELECT 1 FROM pragma_table_info('telegram_channels') WHERE name='max_size_gb'",
  ).get();
  if (!column)
    db.exec("ALTER TABLE telegram_channels ADD COLUMN max_size_gb REAL NOT NULL DEFAULT 10");
}
