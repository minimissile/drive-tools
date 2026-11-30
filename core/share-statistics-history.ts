import { gunzipSync } from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import type { Provider } from "../shared/types";
import type {
  ProviderShareStatistic,
  ShareMetrics,
  ShareStatsFilter,
  ShareStatsHeader,
  ShareStatsSnapshotPage,
} from "../shared/share-statistics";
import type { Database } from "./database";
import { summarizeShareStats } from "./share-statistics-summary";

export type StoredShareStatistic = {
  account_id: string;
  share_id: string;
  owner_uid: string;
  data: string;
  synced_at: string;
  present: number;
  previous_metrics: string | null;
  previous_at: string | null;
};

export function migrateShareStatisticsHistory(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE share_statistics_syncs ADD COLUMN disabled_uid TEXT;
    CREATE TABLE share_statistics_account_versions(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      owner_uid TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX share_statistics_account_versions_owner
      ON share_statistics_account_versions(account_id,owner_uid,id);
    CREATE TABLE share_statistics_snapshots(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      captured_at TEXT NOT NULL,
      baseline INTEGER NOT NULL
    );
    CREATE TABLE share_statistics_snapshot_members(
      snapshot_id INTEGER NOT NULL REFERENCES share_statistics_snapshots(id) ON DELETE CASCADE,
      version_id INTEGER NOT NULL REFERENCES share_statistics_account_versions(id) ON DELETE CASCADE,
      PRIMARY KEY(snapshot_id,version_id)
    );
    CREATE INDEX share_statistics_snapshot_members_version
      ON share_statistics_snapshot_members(version_id);
    UPDATE share_statistics_syncs
    SET status='disabled', disabled_uid=(SELECT uid FROM accounts WHERE id=account_id), error=NULL
    WHERE account_id IN (
      SELECT a.id FROM accounts a
      WHERE a.provider IN ('quark','uc') AND a.uid IS NOT NULL
        AND EXISTS(
          SELECT 1 FROM share_statistics s
          WHERE s.account_id=a.id AND s.owner_uid=a.uid AND s.present=1
        )
        AND NOT EXISTS(
          SELECT 1 FROM share_statistics s
          WHERE s.account_id=a.id AND s.owner_uid=a.uid AND s.present=1
            AND CASE WHEN json_valid(s.data) THEN json_extract(s.data,'$.metrics.views.value') END >= 0
        )
    );
  `);
}

type Revision = { accountId: string; ownerUid: string; syncedAt: string };
type Comparison = { latest: Revision[]; previous: Revision[] };
type Scope = Pick<ShareStatsFilter, "provider" | "accountId"> & {
  filtered: boolean;
};
const comparisonKey = "share-statistics:summary-comparison";

const enabledStatistics =
  "(sync.disabled_uid IS NULL OR sync.disabled_uid<>a.uid)";
const readRevisions = `
  SELECT a.id accountId,a.uid ownerUid,sync.succeeded_at syncedAt
  FROM accounts a JOIN share_statistics_syncs sync ON sync.account_id=a.id
  WHERE a.uid IS NOT NULL AND sync.succeeded_at IS NOT NULL AND ${enabledStatistics}
  ORDER BY a.id
`;

export function migrateShareStatisticsSummaries(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE share_statistics_summary_snapshots(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      captured_at TEXT NOT NULL,
      baseline INTEGER NOT NULL,
      provider TEXT,
      account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      filtered INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL
    );
    CREATE INDEX share_statistics_summary_snapshots_account
      ON share_statistics_summary_snapshots(account_id);
  `);
  const snapshots = db
    .prepare(
      "SELECT id,captured_at,baseline FROM share_statistics_snapshots ORDER BY id",
    )
    .all() as { id: number; captured_at: string; baseline: number }[];
  const readMembers = db.prepare(`
    SELECT v.account_id,v.owner_uid,v.payload,a.provider
    FROM share_statistics_snapshot_members m
    JOIN share_statistics_account_versions v ON v.id=m.version_id
    JOIN accounts a ON a.id=v.account_id AND a.uid=v.owner_uid
    LEFT JOIN share_statistics_syncs sync ON sync.account_id=a.id
    WHERE m.snapshot_id=? AND ${enabledStatistics}
    ORDER BY v.account_id
  `);
  const insert = db.prepare(`
    INSERT INTO share_statistics_summary_snapshots(id,captured_at,baseline,summary)
    VALUES(?,?,?,?)
  `);
  const latest = db.prepare(readRevisions).all() as Revision[];
  const latestByAccount = new Map(latest.map((row) => [row.accountId, row]));
  let lastRevisions: Revision[] = [];
  let previous: Revision[] = [];
  let lastRows = new Map<string, ShareMetrics | undefined>();
  const rowKey = (row: StoredShareStatistic) =>
    JSON.stringify([row.account_id, row.share_id]);
  for (const snapshot of snapshots) {
    const members = readMembers.all(snapshot.id) as {
      account_id: string;
      owner_uid: string;
      payload: string;
      provider: Provider;
    }[];
    if (!members.length) continue;
    const nextRows = new Map<string, ShareMetrics | undefined>();
    const nextRevisions: Revision[] = [];
    const lastAccounts = new Set(lastRevisions.map((row) => row.accountId));
    const rows = members.flatMap((member) => {
      const saved = JSON.parse(
        gunzipSync(Buffer.from(member.payload, "base64")).toString("utf8"),
      ) as StoredShareStatistic[];
      const present = saved.filter((row) => row.present);
      nextRevisions.push({
        accountId: member.account_id,
        ownerUid: member.owner_uid,
        syncedAt:
          present[0]?.synced_at ??
          latestByAccount.get(member.account_id)?.syncedAt ??
          snapshot.captured_at,
      });
      for (const row of saved) nextRows.set(rowKey(row), undefined);
      return present.map((row) => {
        const key = rowKey(row);
        const { metrics } = JSON.parse(row.data) as ProviderShareStatistic;
        nextRows.set(key, metrics);
        return {
          provider: member.provider,
          metrics,
          previous: lastRows.get(key),
          isNew: lastAccounts.has(member.account_id)
            ? !lastRows.has(key)
            : null,
        };
      });
    });
    insert.run(
      snapshot.id,
      snapshot.captured_at,
      snapshot.baseline,
      JSON.stringify(summarizeShareStats(rows)),
    );
    previous = lastRevisions;
    lastRevisions = nextRevisions;
    lastRows = nextRows;
  }
  if (lastRevisions.length) {
    db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(
      comparisonKey,
      JSON.stringify({ latest: lastRevisions, previous } satisfies Comparison),
    );
  }
  db.exec(`
    DROP TABLE share_statistics_snapshot_members;
    DROP TABLE share_statistics_account_versions;
    DROP TABLE share_statistics_snapshots;
  `);
}

function sameRevisions(left: Revision[], right: Revision[]) {
  return (
    left.length === right.length &&
    left.every(
      (row, index) =>
        row.accountId === right[index].accountId &&
        row.ownerUid === right[index].ownerUid &&
        row.syncedAt === right[index].syncedAt,
    )
  );
}

export class ShareStatisticsHistory {
  constructor(private db: Database) {}

  revisions() {
    return this.db.all<Revision>(readRevisions);
  }

  comparison() {
    return this.db.setting<Comparison>(comparisonKey, {
      latest: [],
      previous: [],
    });
  }

  basis() {
    const { latest, previous } = this.comparison();
    const revisions = sameRevisions(this.revisions(), latest)
      ? previous
      : latest;
    return new Map(revisions.map((row) => [row.accountId, row]));
  }

  capture(
    capturedAt: string,
    scope: Scope,
    summarize: (basis: Map<string, Revision>) => ShareStatsHeader,
    baseline = false,
  ) {
    const latest = this.revisions();
    const previous = this.comparison().latest;
    if (!latest.length || sameRevisions(latest, previous)) return false;
    const values = summarize(
      new Map(previous.map((row) => [row.accountId, row])),
    );
    this.db.run(
      `INSERT INTO share_statistics_summary_snapshots(captured_at,baseline,provider,account_id,filtered,summary)
       VALUES(?,?,?,?,?,?)`,
      capturedAt,
      Number(baseline),
      scope.provider ?? null,
      scope.accountId ?? null,
      Number(scope.filtered),
      JSON.stringify(values),
    );
    this.db.setSetting(comparisonKey, {
      latest,
      previous,
    } satisfies Comparison);
    return true;
  }

  list({
    page: requested,
    pageSize,
  }: {
    page: number;
    pageSize: number;
  }): ShareStatsSnapshotPage {
    const total = this.db.get<{ total: number }>(
      "SELECT COUNT(*) total FROM share_statistics_summary_snapshots",
    )!.total;
    const page = Math.min(requested, Math.max(1, Math.ceil(total / pageSize)));
    const items = this.db
      .all<{
        id: number;
        captured_at: string;
        baseline: number;
        provider: Provider | null;
        account_id: string | null;
        filtered: number;
        summary: string;
      }>(
        `SELECT * FROM share_statistics_summary_snapshots
       ORDER BY id DESC LIMIT ? OFFSET ?`,
        pageSize,
        (page - 1) * pageSize,
      )
      .map((row) => ({
        ...(JSON.parse(row.summary) as ShareStatsHeader),
        id: row.id,
        capturedAt: row.captured_at,
        baseline: !!row.baseline,
        provider: row.provider ?? undefined,
        accountId: row.account_id ?? undefined,
        filtered: !!row.filtered,
      }));
    return { items, total, page, pageSize };
  }
}
