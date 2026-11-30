import { providerSpecs } from "../../shared/providers";
import { formatShareCopyText } from "../../shared/share-link-text";
import { z } from "zod";
import { now } from "../database";
import { AppError, safeMessage } from "../errors";
import { parseShare, shareUrlWithCode } from "../links";
import { assertManifest } from "../providers/provider";
import { saveReturnedSharePassphrase } from "../share-passphrases";
import { copySource, driveLinkCodeKey, readDriveSourceCode } from "../resource-drive-links";
import { copyShareRequestKey } from "../resource-records";
import type { ShareCheck, ShareValidationResult } from "../../shared/types";

import type { HandlerServices, HandlerMap, IpcHandler } from "./types";

export function createSharingHandlers(
  services: Pick<
    HandlerServices,
    | "account"
    | "assertNoActiveJobs"
    | "authenticated"
    | "changed"
    | "checkShare"
    | "db"
    | "notes"
    | "ports"
    | "repo"
    | "resourceLinks"
    | "secrets"
  >,
) {
  const validationInput = z.object({
    sourceText: z.string().min(1).max(8000),
    code: z.string().max(30).optional(),
    accountId: z.string().min(1).optional(),
    resourceId: z.string().optional(),
    sourceLinkId: z.string().max(100).optional(),
  });
  const validationSource = async (input: z.infer<typeof validationInput>) => {
    const source = parseShare(input.sourceText, input.code);
    if (input.sourceLinkId) {
      const link = services.db.get<{ url: string; needs_code: number }>(
        "SELECT url,needs_code FROM resource_drive_links WHERE id=? AND resource_id=?",
        input.sourceLinkId, input.resourceId ?? "",
      );
      if (!link)
        throw new AppError("RESOURCE_SOURCE_MISSING", "补充来源已变化，请重新打开资料。");
      if (!source.code && link.url === source.url)
        source.code = await readDriveSourceCode(services.secrets, {
          codeKey: driveLinkCodeKey(input.sourceLinkId),
          needsCode: !!link.needs_code,
        });
      return source;
    }
    if (
      !source.code &&
      input.resourceId &&
      services.repo.getResource(input.resourceId).sourceUrl === source.url
    )
      source.code =
        (await services.secrets.get(`source:${input.resourceId}`)) ?? "";
    return source;
  };
  const restoreOwnShare: IpcHandler = async (object, method) => {
    const { copyId, text, code } = z
      .object({
        copyId: z.string(),
        text: z.string().max(8000).default(""),
        code: z.string().max(30).optional(),
      })
      .parse(object);
    const accountId = services.repo.getCopy(copyId).accountId;
    const source = text ? parseShare(text, code) : null;
    services.assertNoActiveJobs(accountId);
    return services.authenticated(accountId, async (a, p) => {
      const copy = services.repo.getCopy(copyId);
      const resource = services.repo.getResource(copy.resourceId);
      const origin = copySource(copy, resource);
      if (
        !copy.folderId || !copy.ownerUid || !copy.verifiedAt || !copy.files.length ||
        (source &&
          ((source.url === origin.url && origin.kind !== "owned") ||
            source.provider !== origin.provider)) ||
        (method === "copy.recoverShare" && !source)
      )
        throw new AppError(
          "OWNERSHIP_UNVERIFIED",
          "请先完成目标文件核验，并填写本人新建的分享链接。",
        );
      if (copy.accountId !== accountId || a.uid !== copy.ownerUid)
        throw new AppError("ACCOUNT_UID_MISMATCH", "文件归属UID不匹配。");
      const actual = await p.list(a, copy.folderId!);
      // Only the explicitly confirmed manifest participates in this share.
      // Other files in a user's existing directory must never be added implicitly.
      const scoped = actual.filter((file) =>
        copy.files.some((expected) => expected.id === file.id),
      );
      assertManifest(copy.files, scoped);
      if (
        scoped.length !== copy.files.length ||
        !copy.files.every((f) => scoped.some((c) => c.id === f.id))
      )
        throw new AppError(
          "TARGET_CHANGED",
          "目标文件发生变化，请先核对网盘目录。",
        );
      let share;
      let freshlyVerified = false;
      const requestKey = copyShareRequestKey(copyId);
      try {
        const recovery = services.db.setting(requestKey, false) || !!services.db.get(
          `SELECT 1 FROM jobs j LEFT JOIN telegram_resource_items i ON i.job_id=j.id
           WHERE j.copy_id=? AND j.kind='transfer'
             AND (j.checkpoint='share_requested' OR i.share_state='review') LIMIT 1`,
          copy.id,
        );
        if (method === "copy.recoverShare") {
          share = await p.recoverOwnShare(a, source!, copy.files);
        } else if (copy.shareId && copy.shareUrl && copy.shareOwnerUid) {
          share = {
            id: copy.shareId,
            url: copy.shareUrl,
            ownerUid: copy.shareOwnerUid,
            code: (await services.secrets.get(`share:${copy.id}`)) ?? "",
          };
        } else if (recovery) {
          share = await p.findOwnShare(a, copy.files);
        } else {
          services.db.transaction(() => {
            services.db.setSetting(requestKey, true);
            services.db.run(
              "UPDATE jobs SET checkpoint=? WHERE copy_id=? AND kind='transfer' AND stage<>?",
              "share_requested",
              copy.id,
              "completed",
            );
          });
          share = await p.createShare(a, copy.files, resource.title);
          freshlyVerified = share.manifestVerified === true;
        }
        if (!share)
          throw new AppError(
            "UNCERTAIN_SHARE_RESULT",
            "原分享请求的结果仍待核对，未创建新分享。",
            true,
          );
      } catch (error) {
        services.db.run(
          "UPDATE copies SET error=? WHERE id=?",
          safeMessage(error),
          copyId,
        );
        services.db.run(
          "UPDATE jobs SET stage=?,error=? WHERE copy_id=? AND kind='transfer' AND stage<>?",
          "needs_review",
          safeMessage(error),
          copyId,
          "completed",
        );
        services.changed();
        throw error;
      }
      const parsedShare = parseShare(share.url);
      if (
        parsedShare.provider !== origin.provider ||
        (parsedShare.url === origin.url && origin.kind !== "owned") ||
        (!freshlyVerified && !(await p.verifyShare(a, share.id, copy.files, share.code)))
      )
        throw new AppError(
          "OWNERSHIP_UNVERIFIED",
          "本人分享仍未通过文件与有效性核验。",
        );
      if (
        share.ownerUid !== a.uid ||
        (source && parsedShare.url !== source.url)
      )
        throw new AppError("OWNERSHIP_UNVERIFIED", "本人分享归属核验失败。");
      const changedVersion =
        copy.shareId !== share.id ||
        copy.shareUrl !== parsedShare.url ||
        (await services.secrets.get(`share:${copyId}`)) !== share.code;
      await services.secrets.set(`share:${copyId}`, share.code, {
        preserveEmpty: true,
      });
      services.db.transaction(() => {
        services.db.run(
          "UPDATE copies SET status=?,share_id=?,share_url=?,share_owner_uid=?,share_version=share_version+?,share_verified_at=?,error=NULL WHERE id=?",
          "ready",
          share.id,
          parsedShare.url,
          a.uid,
          Number(changedVersion),
          now(),
          copyId,
        );
        services.db.run("DELETE FROM settings WHERE key=?", requestKey);
        services.db.run(
          "UPDATE jobs SET stage=?,checkpoint=?,error=NULL,updated_at=? WHERE copy_id=? AND kind='transfer' AND stage<>?",
          "completed",
          "complete",
          now(),
          copyId,
          "completed",
        );
        services.notes.enqueue(copyId);
      });
      await saveReturnedSharePassphrase(
        services.secrets,
        {
          key: `share-passphrase:copy:${copyId}`,
          provider: origin.provider,
          accountId: copy.accountId,
          ownerUid: a.uid,
          shareId: share.id,
          url: parsedShare.url,
          code: share.code,
        },
        share,
      );
      await services.resourceLinks.afterShareSaved(copyId);
      await services.notes.flush();
      services.changed();
      return services.repo.getCopy(copyId);
    });
  };
  return {
    "share.parse": async (object) => {
      const { text, code } = z
        .object({
          text: z.string().max(8000),
          code: z.string().max(30).optional(),
        })
        .parse(object);
      return parseShare(text, code);
    },
    "share.validate": async (object): Promise<ShareValidationResult> => {
      const input = validationInput.parse(object);
      const source = await validationSource(input);
      try {
        let result;
        if (source.provider === "baidu") {
          // Public-link access is independent of the account used for a later transfer.
          if (!services.ports.baiduShareReader)
            throw new AppError(
              "BROWSER_UNAVAILABLE",
              "当前客户端未提供百度分享读取器，请等待源码后台更新后重试。",
            );
          result = await services.ports.baiduShareReader.inspect(
            source,
            "0",
            1,
          );
        } else {
          if (!input.accountId)
            throw new AppError(
              "ACCOUNT_REQUIRED",
              "请选择对应网盘账号后检查链接。",
            );
          result = await services.authenticated(
            input.accountId,
            async (account, provider) => {
              if (account.provider !== source.provider)
                throw new AppError(
                  "CROSS_PROVIDER_UNSUPPORTED",
                  "请选择与分享相同网盘的账号。",
                );
              return provider.inspect(account, source, "0", 1);
            },
          );
        }
        return {
          status: "valid",
          checkedAt: now(),
          message: result.files.length
            ? "链接有效，可读取分享内容。"
            : "链接有效，分享中暂无文件。",
        };
      } catch (error) {
        const errorCode = error instanceof AppError ? error.code : undefined;
        return {
          status: errorCode === "SHARE_EXPIRED" ? "invalid" : "unavailable",
          checkedAt: now(),
          message: safeMessage(error),
          errorCode,
          accountId: source.provider !== "baidu" ? input.accountId : undefined,
          canOpenPage:
            source.provider === "baidu" &&
            [
              "SHARE_VERIFICATION",
              "SHARE_LOGIN",
              "SHARE_PAGE_UNREADY",
              "SHARE_BROWSER_TIMEOUT",
              "SHARE_DIRECTORY_ERROR",
              "SHARE_DIRECTORY_CHANGED",
            ].includes(errorCode ?? ""),
        };
      }
    },
    "share.validationPage": async (object) => {
      const source = await validationSource(validationInput.parse(object));
      if (source.provider !== "baidu" || !services.ports.baiduShareReader)
        throw new AppError(
          "BROWSER_UNAVAILABLE",
          "当前链接没有可查看的百度读取页面，请重新检查。",
        );
      await services.ports.baiduShareReader.open(source);
    },
    "share.open": async (object) => {
      const input = z
        .object({
          accountId: z.string(),
          sourceText: z.string().max(8000),
          code: z.string().max(30).optional(),
          resourceId: z.string().optional(),
          sourceLinkId: z.string().max(100).optional(),
        })
        .parse(object);
      const source = await validationSource(input);
      const account = services.account(input.accountId);
      if (account.provider !== source.provider)
        throw new AppError(
          "CROSS_PROVIDER_UNSUPPORTED",
          "请使用与分享相同网盘的本人账号。",
        );
      services.assertNoActiveJobs(account.id);
      if (source.provider === "baidu" && services.ports.baiduShareReader) {
        await services.ports.baiduShareReader.open(source);
        return true;
      }
      const url = new URL(source.url);
      if (source.code)
        url.searchParams.set(
          source.provider === "guangya" ? "code" : "pwd",
          source.code,
        );
      await services.ports.openAccountPage(account, url.href);
      return true;
    },
    "share.inspect": async (object) => {
      const input = z
          .object({
            accountId: z.string(),
            sourceText: z.string().max(8000),
            code: z.string().max(30).optional(),
            resourceId: z.string().optional(),
            sourceLinkId: z.string().max(100).optional(),
            parentId: z.string().max(1000).default("0"),
            page: z.number().int().min(1).max(100).default(1),
            cursor: z.string().max(8000).optional(),
          })
          .parse(object),
        source = await validationSource(input);
      if (source.provider === "baidu" && services.ports.baiduShareReader) {
        const account = services.account(input.accountId);
        if (account.provider !== source.provider)
          throw new AppError(
            "CROSS_PROVIDER_UNSUPPORTED",
            "请使用与分享相同网盘的目标账号。",
          );
        return services.ports.baiduShareReader.inspect(
          source,
          input.parentId,
          input.page,
        );
      }
      return services.authenticated(input.accountId, async (a, p) => {
        if (a.provider !== source.provider)
          throw new AppError(
            "CROSS_PROVIDER_UNSUPPORTED",
            "首版仅支持同网盘转存。",
          );
        return p.inspect(a, source, input.parentId, input.page, input.cursor);
      });
    },
    "directory.list": async (object) => {
      const { accountId, parentId } = z
        .object({ accountId: z.string(), parentId: z.string().max(1000) })
        .parse(object);
      return services.authenticated(accountId, async (a, p) =>
        (await p.list(a, parentId)).filter((f) => f.isDirectory),
      );
    },
    "copy.link": async (object) => {
      const { copyId } = z.object({ copyId: z.string() }).parse(object);
      const copy = services.repo.getCopy(copyId);
      if (!copy.shareUrl)
        throw new AppError(
          "SHARE_NOT_READY",
          "尚未保存本人分享链接，请先创建或填写分享。",
        );
      const resource = services.repo.getResource(copy.resourceId);
      const origin = copySource(copy, resource);
      if (copy.source && (copy.status !== "ready" || !copy.shareId ||
        !copy.ownerUid || copy.shareOwnerUid !== copy.ownerUid ||
        copy.ownerUid !== services.repo.getAccount(copy.accountId).uid))
        throw new AppError("SHARE_NOT_READY", "补充副本尚未完成本人分享归档。");
      const code = await services.secrets.get(`share:${copy.id}`);
      if (copy.source && code === null)
        throw new AppError("SHARE_NOT_READY", "本机缺少此分享的提取码记录，请先核对本人分享。");
      const share = parseShare(copy.shareUrl, code ?? "");
      if (share.provider !== origin.provider)
        throw new AppError("INVALID_LINK", "本人分享与资源网盘不一致。");
      if (share.url === origin.url && origin.kind !== "owned")
        throw new AppError(
          "FOREIGN_SHARE_BLOCKED",
          "未保存本人分享，不能将来源链接当作本人分享复制。",
        );
      // Copy only the saved address; checking health is a separate explicit action.
      return {
        text:
          share.provider === "baidu" || share.provider === "xunlei"
            ? shareUrlWithCode(share.url, share.code)
            : formatShareCopyText(share.url, share.code),
      };
    },
    "copies.check": async (object) => {
      const { copyIds } = z
        .object({ copyIds: z.array(z.string()).min(1).max(25) })
        .parse(object);
      const results: ShareCheck[] = [];
      for (const copyId of new Set(copyIds))
        results.push(await services.checkShare(copyId));
      return results;
    },
    "copy.open": async (object) => {
      const { id: copyId } = z.object({ id: z.string() }).parse(object);
      const copy = services.repo.getCopy(copyId),
        resource = services.repo.getResource(copy.resourceId);
      const origin = copySource(copy, resource);
      services.assertNoActiveJobs(copy.accountId);
      let target = providerSpecs[origin.provider].home as string;
      if (copy.shareUrl) {
        const source = parseShare(
          copy.shareUrl,
          (await services.secrets.get(`share:${copy.id}`)) ?? "",
        );
        if (source.provider !== origin.provider)
          throw new AppError("INVALID_LINK", "本人分享与资源网盘不一致。");
        target = shareUrlWithCode(source.url, source.code);
      }
      await services.ports.openAccountPage(
        services.account(copy.accountId),
        target,
      );
      return true;
    },
    "copy.createShare": restoreOwnShare,
    "copy.recoverShare": restoreOwnShare,
  } satisfies HandlerMap;
}
