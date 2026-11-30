import { id, now, parseJson } from "./database";
import type { Database } from "./database";
import type { Repository } from "./repository";
import type { SecretStore } from "./secrets";
import { AppError, safeMessage } from "./errors";
import { parseShare } from "./links";
import { assertResourceStudioAllowed } from "./resource-studio-policy";
import { saveReturnedSharePassphrase } from "./share-passphrases";
import {
  normalizedDirectory,
  type DriveProvider,
  type OwnShare,
} from "./providers/provider";
import type { Account, RemoteFile, Resource } from "../shared/types";
import { pendingResourceCategory } from "../shared/resource-categories";
import { cmccAutofillUrl } from "../shared/share-link-text";
import type { DriveShareResult } from "../shared/zhidao";
import { DriveManagement } from "./drive-management";
import { locateResourceParent } from "./drive-resource-location";
import type { DriveCopyLocation } from "../shared/drive-files";
import {
  assertResourceUnique,
  duplicateResourceError,
  exactTitleResource,
} from "./resource-duplicates";

interface Dependencies {
  material: import("./insertion").InsertionService["materialDetail"];
  db: Database;
  repo: Repository;
  secrets: SecretStore;
  changed(): void;
  authenticated<T>(
    accountId: string,
    action: (account: Account, provider: DriveProvider) => Promise<T>,
  ): Promise<T>;
  assertNoActiveJobs(accountId: string): void;
  afterResourceSaved?(resourceId: string): Promise<void>;
  afterShareSaved?(copyId: string): Promise<void>;
}
interface Intent {
  state: "requested" | "created" | "verified" | "uncertain";
  file: RemoteFile;
  share?: Omit<OwnShare, "code">;
  message?: string;
}
export class DriveFiles {
  readonly management: DriveManagement;
  private busy = new Set<string>();
  busyAccount(accountId: string) {
    return this.busy.has(accountId) || this.management.busyAccount(accountId);
  }
  get isBusy() {
    return this.busy.size > 0 || this.management.isBusy;
  }
  constructor(private d: Dependencies) {
    this.management = new DriveManagement(d);
  }
  async locateCopy(copyId: string): Promise<DriveCopyLocation> {
    const requested = this.d.repo.getCopy(copyId);
    const found = await this.d.authenticated(
      requested.accountId,
      async (account, provider) => {
        const copy = this.d.repo.getCopy(copyId);
        if (copy.accountId !== account.id)
          throw new AppError(
            "COPY_MISMATCH",
            "资源账号已变化，请重新打开资源。",
          );
        const directory = await locateResourceParent(account, provider, copy);
        return { copy, directory, ownerUid: account.uid };
      },
    );
    // Reuse the normal browser snapshot, including pending-write recovery and
    // current provider capabilities, without nesting the account mutex.
    const directory = await this.management.browse(
      found.copy.accountId,
      found.directory.path,
    );
    const account = this.d.repo.getAccount(found.copy.accountId);
    if (
      account.uid !== found.ownerUid ||
      directory.folderId !== found.directory.folderId
    )
      throw new AppError("FILES_CHANGED", "账号或资源目录已变化，请重新定位。");
    const files = found.copy.files.map((file) =>
      directory.files.find(
        (actual) =>
          actual.id === file.id && actual.isDirectory === file.isDirectory,
      ),
    );
    if (files.some((file) => !file))
      throw new AppError(
        "FILES_CHANGED",
        "资源文件在定位期间发生变化，请重新读取。",
      );
    return { copyId, directory, files: files as RemoteFile[] };
  }
  list(accountId: string, path: string) {
    return this.d.authenticated(accountId, async (account, provider) =>
      provider.list(
        account,
        account.provider === "baidu" ? normalizedDirectory(path) : path,
      ),
    );
  }
  async readContent(copyId: string, fileId: string, maxBytes: number) {
    const located = await this.locateCopy(copyId);
    const file = located.files.find((f) => f.id === fileId && !f.isDirectory);
    if (!file) throw new AppError("FILES_CHANGED", "此文件已不在当前资源中，请重新核验资源。");
    if (file.size != null && file.size > maxBytes)
      throw new AppError("DOCUMENT_TOO_LARGE", "正文读取支持 20MB 以内的文件。");
    return this.d.authenticated(located.directory.accountId, async (account, provider) => {
      if (!provider.readFile) throw new AppError("UNSUPPORTED", "此网盘暂不支持直接读取正文，请导入同名本地 PDF、DOCX 或文本原文件。");
      return provider.readFile(account, file, maxBytes);
    });
  }
  async manage(v: {
    accountId: string;
    action: "mkdir" | "rename" | "delete";
    path: string;
    name?: string;
    fileId?: string;
  }) {
    this.d.assertNoActiveJobs(v.accountId);
    this.busy.add(v.accountId);
    try {
      const path = normalizedDirectory(v.path);
      if (v.action !== "mkdir" && (path === "/" || !v.fileId))
        throw new AppError(
          "ROOT_PROTECTED",
          "请选择具体文件，不能修改网盘根目录。",
        );
      await this.d.authenticated(v.accountId, async (account, provider) => {
        if (account.provider !== "baidu" || !provider.manage)
          throw new AppError("UNSUPPORTED", "当前网盘暂不支持文件管理操作。");
        if (v.action !== "mkdir") {
          const parent = path.slice(0, path.lastIndexOf("/")) || "/";
          const files = await provider.list(account, parent);
          if (
            !files.some(
              (f) =>
                f.id === v.fileId &&
                (f.path ?? parent.replace(/\/$/, "") + "/" + f.name) === path,
            )
          )
            throw new AppError(
              "FILES_CHANGED",
              "所选文件或路径已变化，请刷新目录再操作。",
            );
        }
        await provider.manage(account, v.action, path, v.name);
      });
      if (v.action !== "mkdir")
        this.d.db.transaction(() => {
          const copies = this.d.db
            .all<{ id: string; directory: string; files: string }>(
              "SELECT id,directory,files FROM copies WHERE account_id=?",
              v.accountId,
            )
            .filter(
              (copy) =>
                copy.directory === path ||
                copy.directory.startsWith(path + "/") ||
                parseJson<RemoteFile[]>(copy.files, []).some(
                  (file) =>
                    file.id === v.fileId ||
                    (file.isDirectory &&
                      path.startsWith(
                        (file.path ??
                          copy.directory.replace(/\/$/, "") + "/" + file.name) +
                          "/",
                      )),
                ),
            );
          for (const copy of copies) {
            this.d.db.run(
              "UPDATE copies SET share_verified_at=NULL,verified_at=NULL,error='网盘目录发生变更，请重新核对' WHERE id=?",
              copy.id,
            );
            this.d.db.run(
              "UPDATE drafts SET reviewed=0 WHERE copy_id=?",
              copy.id,
            );
          }
        });
      this.d.changed();
      return true;
    } finally {
      this.busy.delete(v.accountId);
    }
  }
  private intent(accountId: string, fileId: string) {
    return parseJson<Intent | null>(
      this.d.db.get<{ data: string }>(
        "SELECT data FROM drive_share_intents WHERE account_id=? AND file_id=?",
        accountId,
        fileId,
      )?.data,
      null,
    );
  }
  private saveIntent(accountId: string, fileId: string, value: Intent) {
    this.d.db.run(
      "INSERT INTO drive_share_intents(account_id,file_id,data) VALUES(?,?,?) ON CONFLICT(account_id,file_id) DO UPDATE SET data=excluded.data",
      accountId,
      fileId,
      JSON.stringify(value),
    );
  }
  async share(
    accountId: string,
    path: string,
    fileIds: string[],
  ): Promise<DriveShareResult> {
    this.d.assertNoActiveJobs(accountId);
    this.busy.add(accountId);
    try {
      const result: DriveShareResult = { urls: [], failures: [] };
      await this.d.authenticated(accountId, async (account, provider) => {
        const { folderId: parent, files } =
          await this.management.resolveDirectory(account, provider, path);
        const selected = files.filter((f) => fileIds.includes(f.id));
        if (selected.length !== new Set(fileIds).size)
          throw new AppError("FILES_CHANGED", "所选文件已变化，请刷新目录。");
        for (const file of selected) {
          let intent = this.intent(accountId, file.id);
          let sent = false;
          try {
            assertResourceStudioAllowed(path.split("/"), [file]);
            if (
              intent &&
              (intent.file.name !== file.name ||
                intent.file.isDirectory !== file.isDirectory ||
                intent.file.size !== file.size)
            )
              throw new AppError(
                "FILES_CHANGED",
                "文件清单已变化，请在网盘核对原分享。",
              );
            let share: OwnShare | null = null;
            if (intent?.share) {
              const code = await this.d.secrets.get(
                `drive-share:${accountId}:${file.id}`,
              );
              share = { ...intent.share, code: code ?? "" };
            } else if (intent) {
              share = await provider.findOwnShare(account, [file]);
            }
            if (!share && intent)
              throw new AppError(
                "UNCERTAIN_REMOTE_RESULT",
                "先前分享请求尚未找到结果，请核对原分享；不会重复创建。",
                true,
              );
            if (!share) {
              const duplicate = exactTitleResource(
                this.d.db,
                file.name,
                account.provider,
              );
              if (duplicate)
                throw duplicateResourceError(duplicate.title, account.provider);
              this.saveIntent(accountId, file.id, { state: "requested", file });
              sent = true;
              share = await provider.createShare(account, [file], file.name);
            }
            // Existing remote shares are reads, not fresh writes. Reject local
            // duplicates before recording any recovery intent for their archive.
            if (!sent) this.archivePlan(account, file, share);
            if (sent || (intent && intent.state !== "verified"))
              this.saveIntent(accountId, file.id, {
                state: "created",
                file,
                share: {
                  id: share.id,
                  url: share.url,
                  ownerUid: share.ownerUid,
                },
              });
            await this.d.secrets.set(
              `drive-share:${accountId}:${file.id}`,
              share.code,
            );
            if (
              share.ownerUid !== account.uid ||
              !(await provider.verifyShare(
                account,
                share.id,
                [file],
                share.code,
              ))
            )
              throw new AppError(
                "SHARE_UNVERIFIED",
                "分享已创建但核验未完成，请稍后重新核对。",
                true,
              );
            const copyId = await this.archiveVerifiedFile(
              account,
              file,
              normalizedDirectory(path),
              parent,
              share,
            );
            this.saveIntent(accountId, file.id, {
              state: "verified",
              file,
              share: { id: share.id, url: share.url, ownerUid: share.ownerUid },
              message: copyId,
            });
            result.urls.push(cmccAutofillUrl(share.url, share.code) ?? share.url);
          } catch (error) {
            const current = this.intent(accountId, file.id);
            const uncertain =
              !!current && (current.state !== "verified" || sent);
            if (current?.state === "requested") {
              const rejected =
                error instanceof AppError &&
                !error.uncertain &&
                [
                  "AUTH_EXPIRED",
                  "USER_ACTION_REQUIRED",
                  "REMOTE_ERROR",
                  "QUOTA_EXCEEDED",
                ].includes(error.code);
              if (rejected)
                this.d.db.run(
                  "DELETE FROM drive_share_intents WHERE account_id=? AND file_id=?",
                  accountId,
                  file.id,
                );
              else
                this.saveIntent(accountId, file.id, {
                  ...current,
                  state: "uncertain",
                  message: safeMessage(error),
                });
            }
            result.failures.push({
              id: file.id,
              name: file.name,
              message: safeMessage(error),
              uncertain,
            });
          }
        }
      });
      this.d.changed();
      return result;
    } finally {
      this.busy.delete(accountId);
    }
  }
  private archivePlan(account: Account, file: RemoteFile, share: OwnShare) {
    const prior = this.d.db.get<{ id: string; resource_id: string }>(
      "SELECT id,resource_id FROM copies WHERE account_id=? AND share_url=?",
      account.id,
      share.url,
    );
    const oldResource = prior
      ? this.d.repo.getResource(prior.resource_id)
      : this.d.db.get<{ id: string; title: string; sourceUrl: string }>(
          "SELECT id,title,source_url sourceUrl FROM resources WHERE source_url=?",
          share.url,
        );
    const resourceId = oldResource?.id ?? id("resource");
    const uniqueness = {
      resourceId,
      sourceUrl: oldResource?.sourceUrl ?? share.url,
      title: oldResource?.title ?? file.name,
      provider: account.provider,
      accountId: account.id,
      copyId: prior?.id,
    };
    assertResourceUnique(this.d.db, uniqueness);
    return { prior, oldResource, resourceId, uniqueness };
  }
  /** Internal workflow entry; caller holds the account lock and has verified the share/files. */
  async archiveVerifiedFile(
    account: Account,
    file: RemoteFile,
    parent: string,
    folderId: string,
    share: OwnShare,
    metadata?: Pick<Resource, "category" | "tags" | "coverId" | "summary">,
  ) {
    assertResourceStudioAllowed(parent.split("/"), [file]);
    if (
      !account.uid ||
      share.ownerUid !== account.uid ||
      parseShare(share.url).provider !== account.provider
    )
      throw new AppError(
        "OWNERSHIP_UNVERIFIED",
        "资源分享与当前本人账号不一致。",
      );
    // A new share for the same owned file must not create a second resource.
    const sameFile = this.d.db
      .all<{ id: string; files: string }>(
        "SELECT id,files FROM copies WHERE account_id=? AND owner_uid=? AND status='ready' AND verified_at IS NOT NULL",
        account.id,
        account.uid,
      )
      .find((row) => {
        const files = parseJson<RemoteFile[]>(row.files, []);
        return (
          files.length === 1 &&
          files[0].id === file.id &&
          files[0].isDirectory === file.isDirectory
        );
      });
    if (sameFile) return sameFile.id;
    const { prior, oldResource, resourceId, uniqueness } = this.archivePlan(
      account,
      file,
      share,
    );
    if (prior) {
      this.d.db.transaction(() => {
        assertResourceUnique(this.d.db, uniqueness);
        this.d.db.run(
          "UPDATE copies SET share_verified_at=?,verified_at=?,files=?,directory=?,folder_id=?,owner_uid=?,share_id=?,share_owner_uid=?,error=NULL WHERE id=?",
          now(),
          now(),
          JSON.stringify([file]),
          parent,
          folderId,
          account.uid,
          share.id,
          share.ownerUid,
          prior.id,
        );
      });
      await this.savePassphrase(prior.id, account, share);
      await this.d.afterShareSaved?.(prior.id);
      return prior.id;
    }
    const copyId = id("copy"),
      time = now();
    await this.d.secrets.set(`share:${copyId}`, share.code, {
      preserveEmpty: true,
    });
    await this.d.secrets.set(`source:${resourceId}`, share.code);
    this.d.db.transaction(() => {
      assertResourceUnique(this.d.db, uniqueness);
      if (!oldResource)
        this.d.db.run(
          "INSERT INTO resources(id,title,source_url,source_key,provider,category,tags,summary,cover_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          resourceId,
          file.name,
          share.url,
          parseShare(share.url, share.code).shareKey,
          account.provider,
          metadata?.category || pendingResourceCategory,
          JSON.stringify(metadata?.tags ?? []),
          metadata?.summary ?? "本人网盘已有文件",
          metadata?.coverId ?? null,
          time,
          time,
        );
      this.d.db.run(
        "UPDATE resources SET source_kind='owned' WHERE id=?",
        resourceId,
      );
      this.d.db.run(
        "INSERT INTO copies(id,resource_id,account_id,directory,folder_id,files,status,owner_uid,verified_at,share_id,share_url,share_owner_uid,share_version,share_verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        copyId,
        resourceId,
        account.id,
        parent,
        folderId,
        JSON.stringify([file]),
        "ready",
        account.uid,
        time,
        share.id,
        share.url,
        share.ownerUid,
        1,
        time,
        time,
        time,
      );
    });
    await this.savePassphrase(copyId, account, share);
    if (!oldResource) await this.d.afterResourceSaved?.(resourceId);
    await this.d.afterShareSaved?.(copyId);
    return copyId;
  }
  private savePassphrase(copyId: string, account: Account, share: OwnShare) {
    return saveReturnedSharePassphrase(
      this.d.secrets,
      {
        key: `share-passphrase:copy:${copyId}`,
        provider: account.provider,
        accountId: account.id,
        ownerUid: account.uid!,
        shareId: share.id,
        url: parseShare(share.url).url,
        code: share.code,
      },
      share,
    );
  }
  reset(accountId: string, fileIds: string[]) {
    this.d.assertNoActiveJobs(accountId);
    this.d.repo.getAccount(accountId);
    for (const fileId of fileIds) {
      const intent = this.intent(accountId, fileId);
      if (intent?.share)
        throw new AppError(
          "SHARE_EXISTS",
          "已有分享记录，请重新核对已有分享，不能清除后重复创建。",
        );
    }
    this.d.db.transaction(() => {
      for (const fileId of fileIds)
        this.d.db.run(
          "DELETE FROM drive_share_intents WHERE account_id=? AND file_id=?",
          accountId,
          fileId,
        );
    });
    return true;
  }
}
