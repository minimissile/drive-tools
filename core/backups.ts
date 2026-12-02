import { stopTiebaPublishingForBackup } from "./tieba-publishing/store";
import { readJianshuBackupSettings } from "./jianshu/backup";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Database, databaseSchemaVersion, id, now, parseJson } from "./database";
import { AppError } from "./errors";
import { coverFilePattern } from "./cover-assets";
import { resourceImageIdPattern, resourceImageLimit } from "../shared/resource-images";
import { sourceWeiboPostBackup, weiboPostBackup } from "../shared/weibo-posts";
import { intelligentOperationsStateKey } from "../shared/intelligent-operations";
import { restoreIntelligentOperationsState } from "./intelligent-operations/state";
import { studioWorkingCopy } from "../shared/studio";
import { readSupplyDrafts, storeSupplyDraft } from "./content-supply/state";
import {
  readSupplyAcquireRuns,
  restoreSupplyAcquireRun,
} from "./content-supply/acquisition";
import {
  readAutocareState,
  restoreAutocareState,
} from "./zhihu-autocare/state";
import { stopTiebaAutocareForBackup } from "./tieba-autocare/store";
import { stopTiebaParticipationForBackup } from "./tieba-participation/store";
import { stopTiebaAutomationForBackup } from "./tieba-automation/store";
import { stopTiebaTopicsForBackup } from "./tieba-topics/store";
import { stopTiebaInsightsForBackup } from "./tieba-insights/service";
import { stopMusicForBackup } from "./music/service";
import { pipixPolicyKey, readPipixPolicy } from "./pipix/request-budget";
import {
  readParticipationState,
  zhihuParticipationStateKey,
} from "./zhihu-participation/state";

export async function fileHash(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
/** Allow multi-GiB local databases with a finite import/export cap; assets keep smaller limits. */
export const backupDatabaseLimitBytes = 8 * 1024 ** 3;

async function regularFile(
  path: string,
  max: number,
  message = "备份包含异常文件或文件超过大小限制。",
) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > max)
    throw new AppError("INVALID_BACKUP", message);
}
export async function assertBackupDatabaseFile(path: string) {
  await regularFile(
    path,
    backupDatabaseLimitBytes,
    "备份数据库必须是普通文件，大小不能超过8GiB。",
  );
}
const musicFilePattern = /^[a-f0-9]{64}\.(mp3|wav|ogg|m4a|aac)$/;
const musicSettingPattern =
  /^music:(?:state:v1|raw:chart:v1|raw:detail:\d{1,30}:v1|audio:\d{1,30}:v1)$/;
const musicBackupAsset = z.object({
  file: z.string().regex(musicFilePattern),
  mime: z.enum(["audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4", "audio/aac"]),
});
function readMusicBackupSettings(db: DatabaseSync) {
  const settings: { key: string; value: Record<string, unknown> }[] = [];
  const required: string[] = [];
  for (const row of db
    .prepare("SELECT key,value FROM settings WHERE key LIKE 'music:%'")
    .all()) {
    const key = String(row.key);
    if (!musicSettingPattern.test(key)) continue;
    let value: Record<string, unknown>;
    try {
      value = z.record(z.string(), z.unknown()).parse(JSON.parse(String(row.value)));
      if (key === "music:state:v1") {
        z.object({ enabled: z.boolean(), tracks: z.array(z.unknown()) }).parse(value);
      } else if (key.startsWith("music:raw:")) {
        z.object({ at: z.string(), body: z.string(), status: z.number().int() }).parse(value);
      } else {
        const musicId = key.slice("music:audio:".length, -":v1".length);
        const audio = z.object({
          track: z.object({ id: z.literal(musicId) }),
          asset: musicBackupAsset.optional(),
          lastAttemptAt: z.string(),
          error: z.string().nullable(),
        }).parse(value);
        if (audio.asset) required.push(audio.asset.file);
      }
    } catch {
      throw new AppError("INVALID_BACKUP", "备份中的音乐缓存记录不完整。");
    }
    settings.push({ key, value });
  }
  return { settings, required };
}
export async function inspectBackup(folder: string) {
  const root = await lstat(folder);
  if (!root.isDirectory() || root.isSymbolicLink())
    throw new AppError(
      "INVALID_BACKUP",
      "请选择真实备份目录，不能使用符号链接。",
    );
  for (const sidecar of ["panxu.db-wal", "panxu.db-shm", "panxu.db-journal"]) {
    try {
      await lstat(join(folder, sidecar));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    throw new AppError(
      "INVALID_BACKUP",
      "备份包含数据库工作日志，请先关闭其他程序并重新导出一致性备份。",
    );
  }
  await regularFile(join(folder, "manifest.json"), 1_000_000);
  const manifest = z
    .object({
      product: z.literal("panxu-studio"),
      schemaVersion: z.number().int().min(1).max(databaseSchemaVersion),
      createdAt: z.string(),
      credentialsIncluded: z.literal(false),
      databaseSha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .parse(JSON.parse(await readFile(join(folder, "manifest.json"), "utf8")));
  const file = join(folder, "panxu.db");
  await assertBackupDatabaseFile(file);
  if ((await fileHash(file)) !== manifest.databaseSha256)
    throw new AppError("BACKUP_HASH_MISMATCH", "备份数据库校验失败，未恢复。");
  // Immutable reads never create SQLite sidecars in the source backup.
  const db = new DatabaseSync(pathToFileURL(file).href + "?immutable=1", {
    readOnly: true,
  });
  let resources: number,
    accounts: number,
    drafts: number,
    required: string[],
    requiredMedia: string[] = [],
    requiredZhihu: string[] = [],
    requiredContent: string[] = [],
    requiredMusic: string[] = [];
  try {
    db.exec("PRAGMA trusted_schema=OFF;");
    if (
      db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
      Number(db.prepare("PRAGMA user_version").get()?.user_version) !==
        manifest.schemaVersion
    )
      throw new AppError("INVALID_BACKUP", "备份数据库结构或完整性检查失败。");
    if (Number(db.prepare("SELECT COUNT(*) n FROM secrets").get()?.n) !== 0)
      throw new AppError(
        "BACKUP_CONTAINS_SECRETS",
        "此备份包含凭据记录，请使用盘序的导出备份功能重新生成。",
      );
    resources = Number(db.prepare("SELECT COUNT(*) n FROM resources").get()!.n);
    accounts = Number(db.prepare("SELECT COUNT(*) n FROM accounts").get()!.n);
    drafts = Number(db.prepare("SELECT COUNT(*) n FROM drafts").get()!.n);
    requiredMusic = readMusicBackupSettings(db).required;
    for (const image of readJianshuBackupSettings(db).required)
      (image.storage === "zhihu-assets" ? requiredZhihu : requiredContent).push(image.file);
    required = db
      .prepare(
        "SELECT DISTINCT cover_id FROM resources WHERE cover_id IS NOT NULL",
      )
      .all()
      .map((r) => String(r.cover_id));
    if (manifest.schemaVersion >= 46) {
      const schema = z.array(z.string().regex(resourceImageIdPattern)).max(resourceImageLimit - 1);
      for (const row of db.prepare("SELECT DISTINCT additional_image_ids FROM resources WHERE additional_image_ids <> '[]'").all()) {
        const images = schema.safeParse(parseJson(row.additional_image_ids, null));
        if (!images.success)
          throw new AppError("INVALID_BACKUP", "备份中的资源图片记录不正确。");
        required.push(...images.data);
      }
    }
    if (manifest.schemaVersion >= 9)
      requiredMedia = db
        .prepare(
          "SELECT DISTINCT json_extract(data,'$.asset')||'.'||json_extract(data,'$.extension') name FROM studio_jobs WHERE json_extract(data,'$.status')='completed' AND json_extract(data,'$.asset') IS NOT NULL",
        )
        .all()
        .map((r) => String(r.name));
    if (manifest.schemaVersion >= 19) {
      for (const row of db.prepare("SELECT value FROM settings WHERE key LIKE 'local-video:job:%'").all()) {
        const job = JSON.parse(String(row.value));
        if (job.status === "completed") {
          if (!/^[a-f0-9]{64}\.mp4$/.test(job.videoAsset) || !/^[a-f0-9]{64}\.png$/.test(job.coverAsset))
            throw new AppError("INVALID_BACKUP", "本地视频任务的素材记录不正确。");
          requiredMedia.push(job.videoAsset, job.coverAsset);
        }
      }
      for (const row of db
        .prepare(
          "SELECT json_extract(image.value,'$.file') name,json_extract(image.value,'$.storage') storage FROM zhihu_contents content, json_each(content.data,'$.images') image",
        )
        .all())
        (row.storage === "content-assets"
          ? requiredContent
          : requiredZhihu
        ).push(String(row.name));
    }
    if (manifest.schemaVersion >= 20) {
      for (const row of db
        .prepare(
          "SELECT json_extract(image.value,'$.asset.file') name,json_extract(image.value,'$.asset.storage') storage FROM settings draft, json_each(draft.value,'$.source.images') image WHERE draft.key LIKE 'contentSupply:draft:v1:%' AND json_extract(image.value,'$.asset.file') IS NOT NULL",
        )
        .all())
        (row.storage === "zhihu-assets" ? requiredZhihu : requiredContent).push(
          String(row.name),
        );
      for (const row of db
        .prepare(
          "SELECT json_extract(image.value,'$.asset.file') name,json_extract(image.value,'$.asset.storage') storage FROM pipix_sources source, json_each(source.data,'$.images') image WHERE json_extract(image.value,'$.asset.file') IS NOT NULL",
        )
        .all())
        (row.storage === "content-assets"
          ? requiredContent
          : requiredZhihu
        ).push(String(row.name));
    }
    if (manifest.schemaVersion >= 21) {
      for (const row of db
        .prepare(
          "SELECT json_extract(image.value,'$.asset.file') name,json_extract(image.value,'$.asset.storage') storage FROM settings post, json_each(post.value,'$.images') image WHERE post.key LIKE 'weiboPosts:v1:%' AND json_extract(image.value,'$.asset.file') IS NOT NULL",
        )
        .all())
        (row.storage === "zhihu-assets" ? requiredZhihu : requiredContent).push(
          String(row.name),
        );
    }
  } finally {
    db.close();
  }
  const covers: string[] = [];
  let entries: string[] = [];
  try {
    const info = await lstat(join(folder, "covers"));
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new AppError("INVALID_BACKUP", "封面目录不正确。");
    entries = await readdir(join(folder, "covers"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (entries.length > 10000)
    throw new AppError("INVALID_BACKUP", "一次恢复最多10000张封面。");
  for (const name of entries) {
    if (!coverFilePattern.test(name))
      throw new AppError("INVALID_BACKUP", "备份封面文件名不正确。");
    const path = join(folder, "covers", name);
    await regularFile(path, 16 * 1024 * 1024);
    if ((await fileHash(path)) !== name.slice(0, 64))
      throw new AppError("BACKUP_HASH_MISMATCH", "封面校验失败，未恢复。");
    covers.push(name);
  }
  const availableImages = new Set(covers.map((name) => name.slice(0, 64)));
  if (
    required.some(
      (cover) => !availableImages.has(cover),
    )
  )
    throw new AppError("INVALID_BACKUP", "备份缺少资源引用的图片。");
  let media: string[] = [];
  try {
    const info = await lstat(join(folder, "media"));
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new AppError("INVALID_BACKUP", "营销素材目录不正确。");
    media = await readdir(join(folder, "media"));
    if (media.length > 20000)
      throw new AppError("INVALID_BACKUP", "一次恢复最多20000份营销素材。");
    for (const name of media) {
      if (!/^[a-f0-9]{64}\.(png|mp4)$/.test(name))
        throw new AppError("INVALID_BACKUP", "营销素材文件名不正确。");
      const path = join(folder, "media", name);
      await regularFile(path, 128 * 1024 * 1024);
      if ((await fileHash(path)) !== name.slice(0, 64))
        throw new AppError(
          "BACKUP_HASH_MISMATCH",
          "营销素材校验失败，未恢复。",
        );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (requiredMedia.some((name) => !media.includes(name)))
    throw new AppError("INVALID_BACKUP", "备份缺少已完成的营销素材。");
  const zhihuAssets = await inspectImageDirectory(folder, "zhihu-assets"),
    contentAssets = await inspectImageDirectory(folder, "content-assets");
  if (requiredZhihu.some((name) => !zhihuAssets.includes(name)))
    throw new AppError("INVALID_BACKUP", "备份缺少知乎内容引用的配图。");
  if (requiredContent.some((name) => !contentAssets.includes(name)))
    throw new AppError("INVALID_BACKUP", "备份缺少公共内容引用的配图。");
  const music = await inspectMusicDirectory(folder);
  if (requiredMusic.some((name) => !music.includes(name)))
    throw new AppError("INVALID_BACKUP", "备份缺少音乐缓存引用的音频。");
  return {
    createdAt: manifest.createdAt,
    databaseSha256: manifest.databaseSha256,
    resources,
    accounts,
    drafts,
    covers,
    media,
    zhihuAssets,
    contentAssets,
    music,
  };
}

export async function stageRestore(
  folder: string,
  dataPath: string,
  expectedHash: string,
) {
  const source = await inspectBackup(folder);
  if (source.databaseSha256 !== expectedHash)
    throw new AppError("BACKUP_CHANGED", "备份在预检后发生变化，请重新预检。");
  const destination = join(dataPath, "restored-workspaces", id("workspace"));
  await mkdir(join(destination, "covers"), { recursive: true, mode: 0o700 });
  try {
    const file = join(destination, "panxu.db");
    await copyFile(join(folder, "panxu.db"), file);
    if ((await fileHash(file)) !== expectedHash)
      throw new AppError(
        "BACKUP_CHANGED",
        "复制期间备份发生变化，未启用恢复副本。",
      );
    for (const cover of source.covers) {
      const target = join(destination, "covers", cover);
      await copyFile(join(folder, "covers", cover), target);
      if ((await fileHash(target)) !== cover.slice(0, 64))
        throw new AppError(
          "BACKUP_CHANGED",
          "复制期间封面发生变化，未启用恢复副本。",
        );
    }
    await mkdir(join(destination, "media"), { mode: 0o700 });
    for (const name of source.media) {
      await copyFile(
        join(folder, "media", name),
        join(destination, "media", name),
      );
      if (
        (await fileHash(join(destination, "media", name))) !== name.slice(0, 64)
      )
        throw new AppError(
          "BACKUP_CHANGED",
          "复制期间营销素材发生变化，请重新预检。",
        );
    }
    await mkdir(join(destination, "zhihu-assets"), { mode: 0o700 });
    for (const name of source.zhihuAssets) {
      await copyFile(
        join(folder, "zhihu-assets", name),
        join(destination, "zhihu-assets", name),
      );
      if (
        (await fileHash(join(destination, "zhihu-assets", name))) !==
        name.slice(0, 64)
      )
        throw new AppError("BACKUP_CHANGED", "复制期间知乎配图发生变化。");
    }
    await mkdir(join(destination, "content-assets"), { mode: 0o700 });
    for (const name of source.contentAssets) {
      await copyFile(
        join(folder, "content-assets", name),
        join(destination, "content-assets", name),
      );
      if (
        (await fileHash(join(destination, "content-assets", name))) !==
        name.slice(0, 64)
      )
        throw new AppError("BACKUP_CHANGED", "复制期间公共配图发生变化。");
    }
    await mkdir(join(destination, "music"), { mode: 0o700 });
    for (const name of source.music) {
      const target = join(destination, "music", name);
      await regularFile(join(folder, "music", name), 20 * 1024 * 1024);
      await copyFile(join(folder, "music", name), target);
      await regularFile(target, 20 * 1024 * 1024);
      if ((await fileHash(target)) !== name.slice(0, 64))
        throw new AppError("BACKUP_CHANGED", "复制期间音乐缓存发生变化。");
    }
    const db = new Database(file);
    try {
      db.transaction(() => {
        // Working text is user content and travels with drafts. Connection
        // settings are still reset; only validated, associated edits survive.
        const workingCopies = db.all<{ key: string; value: string }>(
          "SELECT key,value FROM settings WHERE key LIKE 'studio:working:%'",
        );
        const musicSettings = readMusicBackupSettings(db.db).settings;
        const jianshuSettings = readJianshuBackupSettings(db.db, true).settings;
        const sourcePosts = db
          .all<{ data: string }>(
            "SELECT data FROM content_source_exports WHERE channel='weibo'",
          )
          .map((row) => {
            const delivery = JSON.parse(row.data);
            const parsed = sourceWeiboPostBackup.safeParse(
              db.setting(`weiboPosts:v1:${delivery.targetId}`, null),
            );
            if (
              !parsed.success ||
              parsed.data.accountId !== delivery.accountId ||
              parsed.data.source.itemId !== delivery.sourceId
            )
              throw new AppError(
                "INVALID_BACKUP",
                "公共素材关联的微博草稿缺失或不完整。",
              );
            return parsed.data;
          });
        const rawOperations = db.setting<unknown>(
          intelligentOperationsStateKey,
          null,
        );
        const supplyDrafts = readSupplyDrafts(db);
        const supplyAcquireRuns = readSupplyAcquireRuns(db);
        const pipixPolicy = readPipixPolicy(db);
        const participationState = readParticipationState(db);
        const autocareState = readAutocareState(db);
        let operationsState: ReturnType<
          typeof restoreIntelligentOperationsState
        > | null = null;
        try {
          operationsState =
            rawOperations == null
              ? null
              : restoreIntelligentOperationsState(rawOperations);
        } catch {
          throw new AppError(
            "INVALID_BACKUP",
            "备份中的智能运营计划不完整，未启用恢复副本。",
          );
        }
        // Settings are reset below. Preserve only validated local posts actually
        // referenced by the restored operations history or its content scope.
        const operationPostIds = new Set(
          [
            ...supplyDrafts.flatMap((draft) =>
              draft.deliveries
                .filter((delivery) => delivery.channel === "weibo")
                .map((delivery) => `weibo:${delivery.targetId}`),
            ),
            ...(operationsState?.plans.flatMap((plan) => plan.materialIds) ??
              []),
            ...(operationsState?.tasks.flatMap((task) =>
              task.materialId ? [task.materialId] : [],
            ) ?? []),
            ...(operationsState?.brain.provenance.map(
              (item) => item.materialId,
            ) ?? []),
          ]
            .filter((materialId) => materialId.startsWith("weibo:"))
            .map((materialId) => materialId.slice(6)),
        );
        const restoredPosts = new Map<string, z.output<typeof weiboPostBackup>>(
          sourcePosts.map((post) => [post.id, post]),
        );
        for (const postId of operationPostIds) {
          const raw = db.setting<unknown>(`weiboPosts:v1:${postId}`, null);
          // Missing historical drafts stay missing; never fabricate a replacement.
          if (raw == null) continue;
          const parsed = weiboPostBackup.safeParse(raw);
          if (!parsed.success || parsed.data.id !== postId)
            throw new AppError(
              "INVALID_BACKUP",
              "备份中的运营微博草稿不完整，未启用恢复副本。",
            );
          restoredPosts.set(postId, parsed.data);
        }
        stopTiebaAutocareForBackup(db);
        stopTiebaParticipationForBackup(db);
        stopTiebaAutomationForBackup(db);
        stopTiebaTopicsForBackup(db);
        stopTiebaPublishingForBackup(db);
        stopTiebaInsightsForBackup(db);
        db.run("DELETE FROM settings");
        for (const row of jianshuSettings) db.setSetting(row.key, row.value);
        for (const row of musicSettings) db.setSetting(row.key, row.value);
        stopMusicForBackup(db);
        restoreAutocareState(db, autocareState);
        db.setSetting(pipixPolicyKey, pipixPolicy);
        db.setSetting(zhihuParticipationStateKey, {
          ...participationState,
          discoveryCache: [],
        });
        for (const run of supplyAcquireRuns) restoreSupplyAcquireRun(db, run);
        for (const draft of supplyDrafts)
          storeSupplyDraft(db, {
            ...draft,
            stage: ["queued", "collecting"].includes(draft.stage)
              ? "blocked"
              : draft.stage,
            reason: ["queued", "collecting"].includes(draft.stage)
              ? "从备份恢复，需明确继续原素材采集"
              : draft.reason,
          });
        if (operationsState)
          db.setSetting(intelligentOperationsStateKey, operationsState);
        for (const post of restoredPosts.values()) {
          db.setSetting(`weiboPosts:v1:${post.id}`, {
            ...post,
            stage: ["editing", "attention"].includes(post.stage)
              ? "attention"
              : "uncertain",
            message: "从备份恢复，请检查账号和原发布结果，未自动填写或发布。",
          });
        }
        if (restoredPosts.size)
          db.setSetting("weiboPosts:index:v1", [...restoredPosts.keys()]);
        for (const row of workingCopies) {
          let raw: unknown;
          try {
            raw = JSON.parse(row.value);
          } catch {
            raw = null;
          }
          const parsed = studioWorkingCopy.safeParse(raw);
          if (
            !parsed.success ||
            row.key !== `studio:working:${parsed.data.draftId}` ||
            !db.get("SELECT id FROM drafts WHERE id=?", parsed.data.draftId)
          )
            throw new AppError(
              "INVALID_BACKUP",
              "备份中的草稿暂存记录不完整，未启用恢复副本。",
            );
          db.setSetting(row.key, parsed.data);
        }
        db.run("DELETE FROM secrets");
        db.run("UPDATE browser_environment_identities SET revision=revision+1");
        db.run("UPDATE browser_environment_accounts SET verified_revision=0");
        db.run(
          "UPDATE browser_environments SET data=json_remove(json_set(data,'$.revision',json_extract(data,'$.revision')+1),'$.network')",
        );
        for (const row of db.all<{ data: string }>(
          "SELECT data FROM browser_environment_jobs WHERE status IN ('queued','running')",
        )) {
          const job = {
            ...JSON.parse(row.data),
            status: "attention",
            message:
              "从备份恢复，请先核对原平台结果，再手动继续；不会自动重发。",
            updatedAt: now(),
          };
          db.run(
            "UPDATE browser_environment_jobs SET status='attention',data=?,updated_at=? WHERE id=?",
            JSON.stringify(job),
            job.updatedAt,
            job.id,
          );
        }
        db.run("DELETE FROM note_exports");
        db.run("DELETE FROM outbox");
        db.run("DELETE FROM share_checks");
        db.run(
          "UPDATE share_statistics_syncs SET status='failed',error='从备份恢复的历史统计，请重新登录并同步。'",
        );
        db.run(
          "UPDATE accounts SET status='disconnected',verified_at=NULL,error=NULL",
        );
        db.run("UPDATE website_accounts SET status='disconnected'");
        db.run(
          "UPDATE copies SET share_verified_at=NULL,note_status='not_configured',error=NULL",
        );
        db.run(
          "UPDATE split_items SET status=CASE WHEN share_url IS NULL THEN 'draft' ELSE 'needs_review' END,verified_at=NULL,error='从备份恢复，请先登录并复核本人子链接。'",
        );
        db.run(
          "UPDATE split_runs SET status='failed',error='从备份恢复，请重新预览目录。' WHERE status IN ('pending','inspecting')",
        );
        db.run(
          "UPDATE transfer_batch_items SET state='failed',error='从备份恢复，请重新读取分享。' WHERE state IN ('pending','inspecting','ready')",
        );
        db.run("UPDATE drafts SET reviewed=0");
        db.run(
          "UPDATE zhihu_contents SET data=json_set(data,'$.reviewed',json('false'))",
        );
        db.run(
          "UPDATE zhihu_plans SET data=json_remove(json_set(data,'$.active',json('false'),'$.progress',NULL,'$.message','备份恢复后请重新检查身份和等级'),'$.environment','$.uid','$.lastOfficialScore','$.officialProgressFailedAt')",
        );
        db.run(
          "UPDATE zhihu_tasks SET data=json_set(data,'$.status','attention','$.message','从备份恢复，请核对原账号发布结果后处理') WHERE json_extract(data,'$.status') IN ('queued','running','submitting')",
        );
        db.run(
          "UPDATE zhidao_accounts SET data=json_set(data,'$.status','disconnected','$.bulkPermission',NULL,'$.publishingRights',NULL,'$.checkedAt',NULL,'$.message','从备份恢复，请重新登录并检查')",
        );
        db.run(
          "UPDATE operation_runs SET status='paused',message='从备份恢复，请核对账号、费用和远端结果后继续' WHERE status!='completed'",
        );
        db.run(
          "UPDATE operation_items SET data=json_set(data,'$.reviewed',json('false'))",
        );
        db.run(
          "UPDATE browser_bindings SET link_permission='none',verified_at=NULL,last_checked_at=NULL,last_opened_at=NULL,open_error=NULL",
        );
        db.run(
          "UPDATE jobs SET stage='needs_review',error='从备份恢复：请登录原账号并核对远端结果后手动恢复任务。' WHERE stage NOT IN ('completed','cancelled')",
        );
        db.run(
          "UPDATE jobs SET stage='cancelled' WHERE kind IN ('batch_inspect','split_preview') AND stage='needs_review'",
        );
        db.run(
          "UPDATE copies SET status='needs_review' WHERE status!='ready' AND id IN (SELECT copy_id FROM jobs WHERE stage='needs_review' AND kind='transfer')",
        );
        db.run("UPDATE telegram_channels SET enabled=0,create_shares=0,backfill_history=0,next_check_at=NULL,next_history_at=NULL");
        db.run("UPDATE telegram_resource_items SET manual_transfer=0,share_state='none'");
        db.setSetting("dailyAiBudgetMicros", 0);
        db.setSetting("dailySiliconflowBudgetMicros", 0);
        db.setSetting("restorePreviousDataPath", dataPath);
      });
    } finally {
      db.close();
    }
    return {
      dataPath: destination,
      resources: source.resources,
      accounts: source.accounts,
      drafts: source.drafts,
    };
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

async function inspectMusicDirectory(folder: string) {
  const directory = join(folder, "music");
  let info;
  try {
    info = await lstat(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new AppError("INVALID_BACKUP", "音乐缓存目录不正确。");
  const entries = await readdir(directory);
  if (entries.length > 10000)
    throw new AppError("INVALID_BACKUP", "音乐缓存数量超过恢复上限。");
  for (const name of entries) {
    if (!musicFilePattern.test(name))
      throw new AppError("INVALID_BACKUP", "音乐缓存文件名不正确。");
    const path = join(directory, name);
    await regularFile(path, 20 * 1024 * 1024);
    if ((await fileHash(path)) !== name.slice(0, 64))
      throw new AppError("BACKUP_HASH_MISMATCH", "音乐缓存校验失败，未恢复。");
  }
  return entries;
}

async function inspectImageDirectory(folder: string, name: string) {
  try {
    const directory = join(folder, name),
      info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new AppError("INVALID_BACKUP", "内容图片目录不正确。");
    const entries = await readdir(directory);
    if (entries.length > 20000)
      throw new AppError("INVALID_BACKUP", "内容图片数量超过恢复上限。");
    for (const file of entries) {
      if (!/^[a-f0-9]{64}\.(png|jpg|gif)$/.test(file))
        throw new AppError("INVALID_BACKUP", "内容图片名称不正确。");
      await regularFile(join(directory, file), 20 * 1024 * 1024);
      if ((await fileHash(join(directory, file))) !== file.slice(0, 64))
        throw new AppError("BACKUP_HASH_MISMATCH", "内容图片校验失败。");
    }
    return entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
