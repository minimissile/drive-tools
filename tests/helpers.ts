import { mkdtemp, rm } from "node:fs/promises";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AppService, type AppPorts } from "../core/service";
import { databaseSchemaVersion } from "../core/database";
import type { Account, RemoteFile, ShareInput } from "../shared/types";
import type { DriveProvider, OwnShare } from "../core/providers/provider";
import type { SecretCodec } from "../core/secrets";
export const file: RemoteFile = {
  id: "source-file",
  name: "自主练习清单.pdf",
  parentId: "0",
  isDirectory: false,
  size: 120,
};
export const currentSchemaVersion = databaseSchemaVersion;
// Legacy fixtures start from today's schema before reconstructing their old
// version. Remove later tables too, so a fixture cannot retain future schema.
export const removeV34 = `
  DROP TABLE IF EXISTS weibo_collection_samples;
  DROP TABLE IF EXISTS weibo_collection_members;
  DROP TABLE IF EXISTS weibo_collected_posts;
  DROP TABLE IF EXISTS weibo_collection_jobs;
  DROP TRIGGER IF EXISTS drive_links_insert;
  DROP TRIGGER IF EXISTS drive_links_update;
  DROP TABLE IF EXISTS drive_resource_entries;
  DROP TABLE IF EXISTS drive_index_entries;
  DROP TABLE IF EXISTS drive_sync_folders;
  DROP TABLE IF EXISTS drive_sync_runs;
  DROP INDEX IF EXISTS copies_supplemental_source;
  ALTER TABLE copies DROP COLUMN source_link_id;
  DROP TABLE IF EXISTS resource_drive_links;
  ALTER TABLE resources DROP COLUMN additional_image_ids;
  DROP TABLE IF EXISTS tieba_forum_cache_posts;
  DROP TABLE IF EXISTS tieba_forum_cache;
  DROP TRIGGER IF EXISTS traffic_queries_revision_insert;
  DROP TRIGGER IF EXISTS traffic_queries_revision_update;
  DROP TRIGGER IF EXISTS traffic_queries_revision_delete;
  CREATE TABLE traffic_items_fixture_legacy(
    id TEXT PRIMARY KEY,query_id TEXT NOT NULL REFERENCES traffic_queries(id),
    kind TEXT NOT NULL,word TEXT NOT NULL,normalized_word TEXT NOT NULL,platform TEXT,
    source TEXT NOT NULL,metrics TEXT NOT NULL,data TEXT NOT NULL,observed_at TEXT,source_updated_at TEXT);
  INSERT INTO traffic_items_fixture_legacy
    SELECT id,query_id,kind,word,normalized_word,platform,source,metrics,data,observed_at,source_updated_at
    FROM traffic_items;
  DROP VIEW traffic_items;
  DROP TABLE traffic_observations;
  DROP TABLE traffic_entries;
  DROP TABLE traffic_knowledge_state;
  ALTER TABLE traffic_items_fixture_legacy RENAME TO traffic_items;
  CREATE INDEX traffic_items_word ON traffic_items(normalized_word,platform,observed_at DESC);
  CREATE INDEX traffic_items_query ON traffic_items(query_id);
  DROP INDEX traffic_queries_endpoint;
  ALTER TABLE traffic_queries DROP COLUMN item_count;
  ALTER TABLE traffic_queries DROP COLUMN legacy_items;
`;
export const removeV23 = removeV34 + [
  "tieba_visibility_checks", "tieba_forum_metrics", "tieba_topic_generations",
  "tieba_topic_rules", "tieba_topic_drafts", "tieba_automation_tasks",
  "tieba_reply_generations", "tieba_reply_drafts", "tieba_thread_candidates",
  "tieba_autocare_tasks", "tieba_autocare_targets", "runtime_logs",
  "resource_landing_generations", "resource_landing_pages", "zhidao_answer_logs",
  "resource_links", "distribution_attempts", "distribution_batch_items",
  "distribution_batches", "distribution_events", "distribution_task_sources",
  "distribution_runs", "distribution_tasks",
].map((name) => `DROP TABLE IF EXISTS ${name};`).join("");
export const removeV22 = removeV23 + "DROP TABLE content_knowledge_hits; DROP TABLE content_knowledge_items; DROP TABLE content_source_responses;";
export const removeV21 = removeV22 + "DROP TABLE content_source_exports;";
export const removeV20 = removeV21 + "DROP TABLE pipix_sources;";
export const removeV19 = removeV20 + "DROP TABLE zhihu_contents; DROP TABLE zhihu_tasks; DROP TABLE zhihu_plans;";
export const removeV18 = removeV19 + "DROP TABLE browser_environment_jobs;";
export const removeV17 = removeV18 + "DROP TABLE browser_environment_accounts; DROP TABLE browser_environment_identities; DROP TABLE browser_environments;";
export const removeV16 = removeV17 + "DROP INDEX binding_website_account; ALTER TABLE browser_bindings DROP COLUMN website_account_id; ALTER TABLE website_accounts DROP COLUMN nickname; ALTER TABLE website_accounts DROP COLUMN checked_at;";
export const removeV15 = removeV16 + "DROP TABLE website_accounts;";
export const removeV14 =
  removeV15 + "ALTER TABLE resources DROP COLUMN source_kind; DROP TABLE drive_share_intents; DROP TABLE mining_history; DROP TABLE operation_items; DROP TABLE operation_runs; DROP TABLE zhidao_accounts;";
export const removeV13 =
  removeV14 + "DROP TABLE insertion_runs; DROP TABLE insertion_materials;";
export const removeV12 = removeV13 + "DROP TABLE publication_targets;";
export const removeV11 = removeV12 + "DROP TABLE publication_delivery_checks;";
export const removeV10 =
  removeV11 +
  "ALTER TABLE drafts DROP COLUMN content_format; ALTER TABLE browser_bindings DROP COLUMN capabilities;";
export const removeV9 =
  removeV10 +
  "DROP TABLE studio_jobs; DROP TABLE studio_packages; DROP TABLE studio_templates;";
export const removeV8 =
  removeV9 +
  "DROP TABLE traffic_items; DROP TABLE traffic_queries; DROP TABLE traffic_knowledge_meta;";
export const removeV7 =
  removeV8 +
  "DROP TABLE share_statistics_summary_snapshots;" +
  "DROP TABLE share_statistics; DROP TABLE share_statistics_syncs;";
export const removeV6 =
  removeV7 +
  "DROP TABLE effect_records; DROP INDEX drafts_topic; ALTER TABLE drafts DROP COLUMN topic_id; ALTER TABLE drafts DROP COLUMN split_item_id; ALTER TABLE drafts DROP COLUMN split_share_version; DROP TABLE search_topics;";
export const removeV5 =
  removeV6 +
  "DROP TABLE split_run_items; DROP TABLE split_items; DROP TABLE split_runs; DROP TABLE transfer_batch_items; DROP TABLE transfer_batches; DROP INDEX jobs_kind_target; ALTER TABLE jobs DROP COLUMN kind; ALTER TABLE jobs DROP COLUMN target_id; ALTER TABLE jobs DROP COLUMN batch_id;";
export class TestProvider implements DriveProvider {
  readonly id = "quark" as const;
  uid = "owner-1";
  transfers = 0;
  shares = 0;
  actual: RemoteFile[] = [];
  failTransfer = false;
  failShare = false;
  ownUrl = "https://pan.quark.cn/s/own123";
  ownValid = true;
  async identity(_a: Account) {
    return { uid: this.uid, nickname: "测试账号" };
  }
  async inspect(_a: Account, source: ShareInput, parentId = "0", page = 1) {
    return {
      shareKey: source.shareKey,
      title: "自主练习",
      files: [file],
      parentId,
      page,
      hasMore: false,
    };
  }
  async list() {
    return this.actual;
  }
  async ensureFolder() {
    return "target-folder";
  }
  async transfer() {
    this.transfers++;
    this.actual = [{ ...file, id: "own-file", parentId: "target-folder" }];
    if (this.failTransfer) throw new Error("连接中断");
    return { taskId: "task-1" };
  }
  async poll() {
    return true;
  }
  async createShare(): Promise<OwnShare> {
    this.shares++;
    if (this.failShare) throw new Error("分享响应中断");
    return {
      id: "own-share",
      url: this.ownUrl,
      code: "test",
      ownerUid: this.uid,
    };
  }
  async findOwnShare() {
    return this.shares
      ? { id: "own-share", url: this.ownUrl, code: "test", ownerUid: this.uid }
      : null;
  }
  async verifyShare() {
    return this.ownValid;
  }
  async recoverOwnShare() {
    return {
      id: "own-share",
      url: this.ownUrl,
      code: "test",
      ownerUid: this.uid,
    };
  }
}
export async function fixture(
  overrides: Partial<
    Record<import("../shared/types").Provider, DriveProvider>
  > = {},
  portOverrides: Partial<AppPorts> = {},
  changed: ConstructorParameters<typeof AppService>[4] = () => {},
) {
  const dir = await mkdtemp(join(tmpdir(), "panxu-test-")),
    provider = new TestProvider(),
    key = randomBytes(32);
  const codec: SecretCodec = {
    available: () => true,
    async encrypt(text) {
      const iv = randomBytes(12),
        c = createCipheriv("aes-256-gcm", key, iv);
      return (() => {
        const encrypted = Buffer.concat([c.update(text), c.final()]);
        return Buffer.concat([iv, c.getAuthTag(), encrypted]).toString(
          "base64",
        );
      })();
    },
    async decrypt(value) {
      const b = Buffer.from(value, "base64"),
        c = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
      c.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([c.update(b.subarray(28)), c.final()]).toString();
    },
  };
  const ports: AppPorts = {
    login: async () => {},
    clearSession: async () => {},
    closeAccountWindow: async () => {},
    chooseDirectory: async () => null,
    readText: async () => null,
    activateDataPath: async () => {},
    normalizeCover: async (b) => b,
    openPath: async () => {},
    openAccountPage: async () => {},
    openExternal: async () => {},
    copyText: async () => {},
    saveFile: async () => null,
    ...portOverrides,
  };
  const app = new AppService(
    dir,
    codec,
    {
      quark: provider,
      baidu: provider,
      uc: provider,
      xunlei: provider,
      guangya: provider,
      pikpak: provider,
      cmcc: provider,
      ...overrides,
    },
    ports,
    changed,
  );
  // The real queue is exercised explicitly in tests, avoiding background races.
  app.queue.pump = async () => {};
  const account = (await app.invoke("account.add", {
    provider: "quark",
    alias: "夸克本人",
  })) as Account;
  await app.invoke("account.check", { id: account.id });
  const add = async (enqueue = true, override: Record<string, unknown> = {}) =>
    app.invoke("resource.save", {
      title: "AI办公练习清单",
      sourceText: "https://pan.quark.cn/s/source123",
      category: "效率办公",
      tags: ["AI"],
      summary: "独立制作的办公练习材料",
      accountId: account.id,
      directory: "/盘序资源",
      rightsConfirmed: true,
      selectedFiles: [file],
      enqueue,
      ...override,
    }) as Promise<{ resourceId: string; copyId: string; jobId: string }>;
  return {
    app,
    dir,
    provider,
    account,
    add,
    ports,
    codec,
    async cleanup() {
      app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
