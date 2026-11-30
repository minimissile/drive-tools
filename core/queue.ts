import { pendingResourceCategory } from "../shared/resource-categories";
import type { DriveProvider, OwnShare, TransferSource } from "./providers/provider";
import { saveReturnedSharePassphrase } from "./share-passphrases";
import { assertManifest } from "./providers/provider";
import type { Account, Job, Provider, RemoteFile, ResourceCopy, ShareInput } from "../shared/types";
import { Repository } from "./repository";
import { now } from "./database";
import { AppError, safeMessage } from "./errors";
import { SecretStore } from "./secrets";
import { NoteExporter } from "./notes";
import { parseShare } from "./links";
import { copySource, readDriveSourceCode } from "./resource-drive-links";
import { assertResourceStudioAllowed } from "./resource-studio-policy";
import { resolveDriveDirectory } from "./drive-directory";

export class AccountMutex {
  private locks = new Map<string, Promise<void>>();
  async run<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.locks.set(accountId, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(accountId) === tail) this.locks.delete(accountId);
    }
  }
}
export class TransferQueue {
  onSettled?: (jobId: string) => void;
  onAccountBlocked?: (
    accountId: string,
    stage: "waiting_login" | "needs_review",
    message: string,
  ) => void;
  workers: Partial<Record<Job["kind"], (jobId: string) => Promise<void>>> = {};
  private running = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  get isBusy() {
    return this.running.size > 0;
  }
  busyAccount(accountId: string) {
    return this.running.has(accountId);
  }
  constructor(
    private repo: Repository,
    private providers: Record<Provider, DriveProvider>,
    private secrets: SecretStore,
    private notes: NoteExporter,
    readonly mutex: AccountMutex,
    private changed: () => void,
    private onShareSaved?: (copyId: string) => Promise<void>,
    private withSession: <T>(
      accountId: string,
      action: () => Promise<T>,
    ) => Promise<T> = (_accountId, action) => action(),
  ) {}
  start() {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.pump();
    }, 3000);
    this.timer.unref();
    void this.pump();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopped = true;
  }
  async pump() {
    if (this.stopped) return;
    const active = [
      "queued",
      "preflight",
      "transferring",
      "verifying",
      "sharing",
      "archiving",
    ];
    for (const job of this.repo
      .jobs(true)
      .filter((j) => active.includes(j.stage))
      .reverse()) {
      if (this.running.has(job.accountId) || this.running.size >= 2) continue;
      this.running.add(job.accountId);
      void this.mutex
        .run(job.accountId, () => this.execute(job.id))
        .catch((error) => {
          console.error("任务执行失败:", safeMessage(error));
        })
        .finally(() => {
          this.running.delete(job.accountId);
          this.changed();
          if (!this.stopped) this.onSettled?.(job.id);
        });
    }
    await this.notes.flush();
  }
  private stage(jobId: string, stage: string, checkpoint?: string) {
    const previous = this.repo.getJob(jobId);
    if (previous.stage === "cancelled")
      throw new AppError("CANCELLED", "本地任务已停止，远端操作可能仍在完成。");
    this.repo.db.run(
      "UPDATE jobs SET stage=?,checkpoint=COALESCE(?,checkpoint),error=NULL,updated_at=? WHERE id=?",
      stage,
      checkpoint ?? null,
      now(),
      jobId,
    );
    this.repo.db.run(
      "UPDATE copies SET status=?,error=NULL,updated_at=? WHERE id=?",
      stage,
      now(),
      this.repo.getJob(jobId).copyId,
    );
    const label = (
      {
        preflight: "预检",
        transferring: "转存",
        verifying: "校验文件",
        sharing: "本人分享",
        archiving: "本地归档",
      } as Record<string, string>
    )[stage];
    if (label && previous.stage !== stage)
      this.repo.log(jobId, `开始${label}。`);
    this.changed();
  }
  async execute(jobId: string) {
    const operation = this.repo.getJob(jobId);
    if (operation.kind !== "transfer") {
      const worker = this.workers[operation.kind];
      if (!worker)
        throw new AppError("WORKER_MISSING", "该任务需要更新版本处理。");
      await worker(jobId);
      return;
    }
    if (["completed", "cancelled"].includes(operation.stage)) return;
    const job = this.repo.getJob(jobId),
      copy = this.repo.getCopy(job.copyId),
      account = this.repo.getAccount(copy.accountId),
      resource = this.repo.getResource(copy.resourceId),
      provider = this.providers[account.provider];
    const metadata = this.repo.jobMetadata(jobId);
    const archiveOnly = metadata.archiveOnly === true;
    try {
      if (["new", "folder_ready"].includes(job.checkpoint))
        assertResourceStudioAllowed([resource.title], this.repo.selectedFiles(copy.id));
      const uid = account.uid;
      if (!account.enabled || !uid)
        throw new AppError("AUTH_EXPIRED", "请登录任务创建时选定的本人账号。");
      if (archiveOnly && metadata.expectedUid !== uid)
        throw new AppError("ACCOUNT_UID_MISMATCH", "请使用转存任务原来绑定的移动云盘账号。");
      this.repo.log(jobId, "开始处理任务，核对绑定账号身份。");
      const checkpoint = await this.withSession(account.id, async () => {
        this.repo.log(jobId, "网盘会话已就绪，正在检查账号身份。");
        const assertIdentity = async () => {
          const identity = await provider.identity(account);
          if (identity.uid !== uid)
            throw new AppError(
              "ACCOUNT_UID_MISMATCH",
              "当前会话UID与任务绑定账号不同。请登录原账号，禁止切换身份继续。",
            );
        };
        await assertIdentity();
        let checkpoint = this.repo.getJob(jobId).checkpoint;
        const resumingBeforeSubmit = checkpoint === "folder_ready";
        const origin = copySource(copy, resource);
        // Once a request has been accepted, recovery uses the destination and
        // the checkpoint. It does not require the original extraction code.
        const source: ShareInput = parseShare(
          origin.url,
          ["new", "folder_ready"].includes(checkpoint)
            ? await readDriveSourceCode(this.secrets, origin)
            : "",
        );
        if (source.provider !== account.provider)
          throw new AppError("CROSS_PROVIDER_UNSUPPORTED", "请使用与补充来源相同网盘的账号。");
        let selected = this.repo.selectedFiles(copy.id);
        let folder = copy.folderId;
        let recoveredFiles: RemoteFile[] | undefined;
        let transferSource: TransferSource | undefined;
        if (checkpoint === "new") {
          this.stage(jobId, "preflight");
          if (!archiveOnly && !selected.length)
            throw new AppError(
              "SELECTION_REQUIRED",
              "请先读取分享并选择需要转存的文件。",
            );
          transferSource = await provider.openTransferSource?.(account, source);
          const live: RemoteFile[] = [];
          const wholeRoot = !selected.length;
          const parents = wholeRoot ? ["0"] : [...new Set(selected.map((f) => f.parentId))];
          for (const parentId of parents) {
            const missing = new Set(
              selected.filter((f) => f.parentId === parentId).map((f) => f.id),
            );
            let cursor: string | undefined;
            for (let page = 1; page <= 100; page++) {
              const inspection = transferSource
                ? await transferSource.inspect(parentId, page)
                : await provider.inspect(account, source, parentId, page, cursor);
              assertResourceStudioAllowed([inspection.title]);
              live.push(...inspection.files);
              for (const file of inspection.files) missing.delete(file.id);
              if (wholeRoot && (live.length > 100 || (page === 100 && inspection.hasMore)))
                throw new AppError("BATCH_FILE_LIMIT", "分享根目录超过自动转存上限，请在录入资源中选择文件。");
              if ((!wholeRoot && !missing.size) || !inspection.hasMore) break;
              cursor = inspection.nextCursor;
            }
          }
          if (wholeRoot) {
            if (!live.length || new Set(live.map((file) => file.id)).size !== live.length)
              throw new AppError("UNSTABLE_LIST", "分享目录为空或包含重复项，请核对原分享。");
            selected = live;
          }
          const refreshed = wholeRoot ? live : selected.map((f) =>
            live.find((current) => current.id === f.id),
          );
          if (refreshed.some((f) => !f))
            throw new AppError(
              "SOURCE_CHANGED",
              "已选文件发生变化，请重新读取分享。",
            );
          selected = refreshed as RemoteFile[];
          assertResourceStudioAllowed([], selected);
          if (archiveOnly)
            await provider.assertArchiveTransferSize?.(account, source, selected);
          const destination =
            archiveOnly && metadata.createArchiveFolder === true
              ? await this.prepareArchiveDestination(
                  job, copy, account, provider, metadata.archiveFolderRequested === true,
                )
              : null;
          folder = destination?.folderId ?? (await provider.ensureFolder(account, copy.directory));
          const existing = destination?.files ?? (await provider.list(account, folder));
          if (existing.length)
            throw new AppError(
              "TARGET_NOT_EMPTY",
              "新任务的专用目标目录非空，请人工核对，未重复转存。",
            );
          this.repo.db.transaction(() => {
            this.repo.db.run(
              "UPDATE copies SET folder_id=?,selected_files=? WHERE id=?",
              folder,
              JSON.stringify(selected),
              copy.id,
            );
            this.repo.db.run(
              "UPDATE jobs SET checkpoint='folder_ready',metadata=json_remove(metadata,'$.archiveFolderRequested') WHERE id=?",
              jobId,
            );
          });
          checkpoint = "folder_ready";
          this.repo.log(jobId, "分享与UID已核验，目标专用目录为空；准备转存。");
        }
        if (!folder)
          throw new AppError(
            "INVALID_CHECKPOINT",
            "任务缺少目标目录检查点，请人工核对。",
          );
        if (checkpoint === "transfer_requested") {
          this.stage(jobId, "verifying");
          const actual = await provider.list(account, folder);
          if (!actual.length)
            throw new AppError(
              "UNCERTAIN_REMOTE_RESULT",
              "上次转存请求结果未知，当前目录为空；不自动重复提交，请稍后再次核对或在网盘内处理。",
              true,
            );
          assertManifest(selected, actual);
          recoveredFiles = actual;
          checkpoint = "transferred";
          this.repo.log(
            jobId,
            "已核对先前为空的目标目录，当前文件与清单的名称、类型、数量和大小一致；未获取内容哈希。",
          );
        }
        if (checkpoint === "folder_ready") {
          await assertIdentity();
          if (resumingBeforeSubmit && (await provider.list(account, folder)).length)
            throw new AppError(
              "TARGET_NOT_EMPTY",
              "准备重试时发现目标目录非空，请先核对网盘文件。",
            );
          transferSource ??= await provider.openTransferSource?.(account, source);
          const submit = transferSource
            ? await transferSource.prepare(selected, copy.directory)
            : () => provider.transfer(account, source, selected, folder, copy.directory);
          this.stage(jobId, "transferring", "transfer_requested");
          const transfer = await submit();
          this.repo.db.run(
            "UPDATE jobs SET metadata=json_set(metadata,'$.taskId',?),checkpoint=?,updated_at=? WHERE id=?",
            transfer.taskId ?? null,
            transfer.taskId ? "remote_task" : "transferred",
            now(),
            jobId,
          );
          checkpoint = transfer.taskId ? "remote_task" : "transferred";
          this.repo.log(
            jobId,
            transfer.taskId
              ? "远端任务ID已保存，正在等待服务端处理。"
              : "服务端已响应，开始核验目标文件。",
          );
        }
        if (checkpoint === "remote_task") {
          this.stage(jobId, "transferring");
          const remoteId = String(this.repo.jobMetadata(jobId).taskId ?? "");
          if (!remoteId)
            throw new AppError(
              "INVALID_CHECKPOINT",
              "远端任务ID缺失，不能安全重试。",
            );
          let done = false;
          for (let attempt = 0; attempt < 60; attempt++) {
            if (this.repo.getJob(jobId).stage === "cancelled")
              throw new AppError(
                "CANCELLED",
                "已停止本地等待，未撤销远端任务。",
              );
            const finished = provider.pollTransfer
              ? await provider.pollTransfer(account, remoteId)
              : await provider.poll(account, remoteId);
            if (finished) {
              done = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
          if (!done)
            throw new AppError(
              "REMOTE_STILL_RUNNING",
              "远端任务仍在处理。可稍后恢复查询，不会重复转存。",
              true,
            );
          checkpoint = "transferred";
        }
        if (checkpoint === "transferred") {
          this.stage(jobId, "verifying");
          await assertIdentity();
          const actual =
            recoveredFiles ?? (await provider.list(account, folder));
          assertManifest(selected, actual);
          this.repo.db.run(
            "UPDATE copies SET files=?,owner_uid=?,verified_at=? WHERE id=?",
            JSON.stringify(actual),
            uid,
            now(),
            copy.id,
          );
          this.repo.db.run(
            "UPDATE jobs SET checkpoint=? WHERE id=?",
            "verified",
            jobId,
          );
          checkpoint = "verified";
          this.repo.log(
            jobId,
            "目标文件在绑定账号下已核验：数量、类型、名称与大小一致；目录内容由网盘转存，未声明内容哈希核验。",
          );
        }
        if (archiveOnly && checkpoint === "verified") return checkpoint;
        if (checkpoint === "share_requested") {
          this.stage(jobId, "sharing");
          const files = this.repo.getCopy(copy.id).files;
          const existing = await provider.findOwnShare(account, files);
          if (!existing)
            throw new AppError(
              "UNCERTAIN_SHARE_RESULT",
              "上次建分享结果未知，未找到可核验的本人分享。请在网盘内核对后再处理。",
              true,
            );
          await this.storeShare(copy.id, uid, existing);
          checkpoint = "shared";
        }
        if (checkpoint === "verified") {
          assertResourceStudioAllowed([resource.title], this.repo.getCopy(copy.id).files);
          await assertIdentity();
          this.stage(jobId, "sharing", "share_requested");
          try {
            await this.storeShare(
              copy.id,
              uid,
              await provider.createShare(
                account,
                this.repo.getCopy(copy.id).files,
                resource.title,
              ),
            );
          } catch (error) {
            if (
              error instanceof AppError &&
              !error.uncertain &&
              [
                "AUTH_EXPIRED",
                "USER_ACTION_REQUIRED",
                "QUOTA_EXCEEDED",
              ].includes(error.code)
            ) {
              this.repo.db.run(
                "UPDATE jobs SET checkpoint='verified' WHERE id=?",
                jobId,
              );
              throw error;
            }
            throw new AppError(
              error instanceof AppError ? error.code : "UNCERTAIN_SHARE_RESULT",
              safeMessage(error),
              true,
            );
          }
          checkpoint = "shared";
          this.repo.log(
            jobId,
            "本人分享归属已核验，来源链接不会进入分发内容。",
          );
        }
        return checkpoint;
      });
      if (checkpoint === "shared" || (archiveOnly && checkpoint === "verified")) {
        this.stage(jobId, "archiving", checkpoint);
        this.repo.db.transaction(() => {
          this.repo.db.run(
            "UPDATE copies SET status=?,updated_at=? WHERE id=?",
            archiveOnly ? "recorded" : "ready",
            now(),
            copy.id,
          );
          if (archiveOnly)
            this.repo.db.run(
              "UPDATE resources SET category=?,updated_at=? WHERE id=? AND category=''",
              pendingResourceCategory, now(), resource.id,
            );
          else this.notes.enqueue(copy.id);
          this.repo.db.run(
            "UPDATE jobs SET stage=?,checkpoint=?,error=NULL,updated_at=? WHERE id=?",
            "completed",
            "complete",
            now(),
            jobId,
          );
        });
        if (archiveOnly) this.repo.log(jobId, "文件已核验并入库，可按需创建本人分享。");
        else {
          await Promise.all([this.onShareSaved?.(copy.id), this.notes.flush()]);
          this.repo.log(jobId, "资源已归档；Obsidian导出状态独立记录。");
        }
      }
    } catch (error) {
      const current = this.repo.getJob(jobId);
      if (current.stage === "cancelled") return;
      const appError =
        error instanceof AppError
          ? error
          : new AppError(
              "UNEXPECTED_ERROR",
              safeMessage(error),
              ["transfer_requested", "share_requested"].includes(
                current.checkpoint,
              ),
            );
      const stage =
        appError.code === "AUTH_EXPIRED"
          ? "waiting_login"
          : appError.uncertain ||
              [
                "ACCOUNT_UID_MISMATCH",
                "PARTIAL_SUCCESS",
                "TARGET_NOT_EMPTY",
                "USER_ACTION_REQUIRED",
                "QUOTA_EXCEEDED",
              ].includes(appError.code)
            ? "needs_review"
            : "failed";
      this.repo.db.run(
        "UPDATE jobs SET stage=?,error=?,metadata=json_set(metadata,'$.errorCode',?),updated_at=? WHERE id=?",
        stage,
        appError.message,
        appError.code,
        now(),
        jobId,
      );
      if (
        current.checkpoint === "transfer_requested" &&
        !appError.uncertain &&
        ["AUTH_EXPIRED", "USER_ACTION_REQUIRED", "QUOTA_EXCEEDED"].includes(
          appError.code,
        )
      )
        this.repo.db.run(
          "UPDATE jobs SET checkpoint='folder_ready' WHERE id=?",
          jobId,
        );
      this.repo.db.run(
        "UPDATE copies SET status=?,error=? WHERE id=?",
        stage,
        appError.message,
        copy.id,
      );
      if (stage === "waiting_login")
        this.repo.db.run(
          "UPDATE accounts SET status=?,error=? WHERE id=?",
          "expired",
          appError.message,
          account.id,
        );
      this.repo.log(jobId, appError.message);
      if (
        [
          "AUTH_EXPIRED",
          "USER_ACTION_REQUIRED",
          "ACCOUNT_UID_MISMATCH",
          "QUOTA_EXCEEDED",
        ].includes(appError.code)
      )
        this.onAccountBlocked?.(
          account.id,
          appError.code === "AUTH_EXPIRED" ? "waiting_login" : "needs_review",
          appError.message,
        );
    } finally {
      this.changed();
    }
  }
  private async prepareArchiveDestination(
    job: Job,
    copy: ResourceCopy,
    account: Account,
    provider: DriveProvider,
    requested: boolean,
  ) {
    if (requested) {
      try {
        const separator = copy.directory.lastIndexOf("/");
        const name = copy.directory.slice(separator + 1);
        const parent = await resolveDriveDirectory(
          account, provider, copy.directory.slice(0, separator) || "/",
        );
        const matches = parent.files.filter((file) => file.name === name);
        if (matches.length === 1 && matches[0].isDirectory) {
          const folderId = matches[0].id;
          return { folderId, files: await provider.list(account, folderId) };
        }
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "DIRECTORY_CHANGED") throw error;
      }
      throw new AppError(
        "ARCHIVE_FOLDER_UNCONFIRMED",
        "上次创建目标目录的结果仍待核对，未再次创建。",
        true,
      );
    }
    const create = await provider.prepareArchiveFolder?.(account, copy.directory);
    if (!create) return null;
    const db = this.repo.db;
    db.transaction(() => {
      const occupied = db.get(
        "SELECT 1 FROM copies WHERE account_id=? AND directory=? AND id<>?",
        copy.accountId, copy.directory, copy.id,
      );
      if (occupied)
        throw new AppError("TARGET_ALREADY_ASSIGNED", "目标目录已关联其他资源，请核对原记录。", true);
      const marked = db.run(
        "UPDATE jobs SET metadata=json_set(metadata,'$.archiveFolderRequested',json('true')) WHERE id=? AND checkpoint='new' AND stage='preflight'",
        job.id,
      );
      if (!marked.changes) throw new AppError("CANCELLED", "任务状态已变化，未创建目标目录。");
    });
    let folderId: string;
    try {
      folderId = await create();
    } catch (error) {
      if (error instanceof AppError && !error.uncertain &&
          ["AUTH_EXPIRED", "USER_ACTION_REQUIRED", "QUOTA_EXCEEDED"].includes(error.code))
        db.run("UPDATE jobs SET metadata=json_remove(metadata,'$.archiveFolderRequested') WHERE id=?", job.id);
      throw error;
    }
    return { folderId, files: await provider.list(account, folderId) };
  }
  private async storeShare(copyId: string, uid: string, share: OwnShare) {
    if (share.ownerUid !== uid)
      throw new AppError(
        "OWNERSHIP_UNVERIFIED",
        "本人分享UID与目标账号不一致，禁止分发。",
      );
    const copy = this.repo.getCopy(copyId);
    if (copy.ownerUid !== uid || !copy.verifiedAt)
      throw new AppError(
        "OWNERSHIP_UNVERIFIED",
        "目标文件尚未通过账号归属核验。",
      );
    const parsed = parseShare(share.url);
    const resource = this.repo.getResource(copy.resourceId);
    const origin = copySource(copy, resource);
    if (
      parsed.provider !== origin.provider ||
      parsed.url === origin.url
    )
      throw new AppError(
        "FOREIGN_SHARE_BLOCKED",
        "建分享结果与来源相同或网盘类型错误，未保存为本人分享。",
      );
    await this.secrets.set(`share:${copyId}`, share.code, {
      preserveEmpty: true,
    });
    this.repo.db.run(
      "UPDATE copies SET share_id=?,share_url=?,share_owner_uid=?,share_version=share_version+1,share_verified_at=?,error=NULL WHERE id=?",
      share.id,
      parsed.url,
      uid,
      now(),
      copyId,
    );
    this.repo.db.run(
      "UPDATE jobs SET checkpoint=? WHERE copy_id=? AND kind='transfer' AND stage NOT IN (?,?)",
      "shared",
      copyId,
      "completed",
      "cancelled",
    );
    await saveReturnedSharePassphrase(
      this.secrets,
      {
        key: `share-passphrase:copy:${copyId}`,
        provider: origin.provider,
        accountId: copy.accountId,
        ownerUid: uid,
        shareId: share.id,
        url: parsed.url,
        code: share.code,
      },
      share,
    );
  }
}
