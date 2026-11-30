import { ownPage } from "./own-list-page";
import type { QuarkPassphraseGenerator } from "./quark-passphrase";
import { quarkMembership } from "./membership";
import { quarkIdentity } from "./quark-identity";
import { uploadQuark } from "./quark-upload";
import type { UploadAsset } from "./small-upload";
import type {
  Account,
  RemoteFile,
  ShareInput,
  ShareInspection,
} from "../../shared/types";
import { AppError, ProviderHttpError, safeMessage } from "../errors";
import type {
  DriveProvider,
  JsonObject,
  OwnShare,
  ProviderTransport,
  ShareCreatedHandler,
} from "./provider";
import { normalizeRemoteFile, normalizedDirectory } from "./provider";
import { parseShare } from "../links";
import { normalizeShareStatistic, numericCount } from "./share-statistics";
import { normalizeCapacity } from "./capacity";
import type { ShareCreationOptions } from "../../shared/share-options";
import {
  actualShareExpiry,
  newShareRequest,
  privateShareOptions,
  validateShareOptions,
} from "./share-options";

function limitedCloudShare(row: JsonObject, provider: "quark" | "uc") {
  if (Number(row.expired_type) > 1) return true;
  const expiry = actualShareExpiry(row.expired_at ?? row.expire_timestamp);
  // Quark records permanent shares with a fixed Shanghai timestamp in 2100.
  return (
    !!expiry &&
    !(provider === "quark" && expiry === "2099-12-31T16:00:00.000Z")
  );
}

export class QuarkProvider implements DriveProvider {
  constructor(
    private transport: ProviderTransport,
    readonly id: "quark" | "uc" = "quark",
    private passphrases?: QuarkPassphraseGenerator,
  ) {}
  private get label() {
    return this.id === "uc" ? "UC" : "夸克";
  }
  async readFile(account: Account, file: RemoteFile, maxBytes: number) {
    if (!this.transport.fileBytes)
      throw new AppError("UNSUPPORTED", "当前环境不能读取文件正文。");
    const result = await this.request(
      account,
      "file/download",
      {},
      { fids: [file.id] },
    );
    const item = Array.isArray(result.data)
      ? result.data.find((v: JsonObject) => String(v.fid) === file.id)
      : null;
    if (!item?.download_url)
      throw new AppError(
        "DOWNLOAD_UNAVAILABLE",
        "网盘未返回此文件的读取地址，请检查登录或使用本地文件。",
      );
    return this.transport.fileBytes(
      account.id,
      String(item.download_url),
      maxBytes,
    );
  }
  private url(path: string, query: Record<string, string | number> = {}) {
    const url = new URL(
      `https://${this.id === "uc" ? "pc-api.uc.cn" : "drive-pc.quark.cn"}/1/clouddrive/${path}`,
    );
    Object.entries({
      pr: this.id === "uc" ? "UCBrowser" : "ucpro",
      fr: "pc",
      uc_param_str: "",
      ...query,
    }).forEach(([k, v]) => url.searchParams.set(k, String(v)));
    return url.href;
  }
  private async request(
    account: Account,
    path: string,
    query: Record<string, string | number> = {},
    body?: unknown,
  ): Promise<JsonObject> {
    const shareRequest =
      this.id === "quark" &&
      (path === "share" || path === "share/password" || path.startsWith("share/sharepage/"));
    const result = await this.transport
      .json(
        account.id,
        this.url(path, query),
        body === undefined
          ? undefined
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            },
      )
      .catch((error: unknown) => {
        if (shareRequest && error instanceof ProviderHttpError && error.remoteCode === "41010")
          throw this.shareContentRestricted();
        if (error instanceof ProviderHttpError && error.remoteCode === "32011")
          throw this.realNameRequired();
        throw error;
      });
    if (shareRequest && Number(result.code) === 41010)
      throw this.shareContentRestricted();
    if (Number(result.code) === 32011) throw this.realNameRequired();
    if (
      Number(result.code ?? 0) !== 0 ||
      (result.status != null && Number(result.status) !== 200)
    ) {
      const code = Number(result.code ?? result.status);
      const message = String(result.message ?? `${this.label}请求失败`);
      if (code === 429 || Number(result.status) === 429)
        throw new AppError("RATE_LIMITED", `${this.label}限制了请求频率。`);
      if (
        [401, 31001, 31002].includes(code) ||
        /登录|login|cookie/i.test(message)
      )
        throw new AppError(
          "AUTH_EXPIRED",
          `${this.label}登录已失效，请在原账号窗口重新登录。`,
        );
      if (/容量|空间|quota|capacity/i.test(message))
        throw new AppError(
          "QUOTA_EXCEEDED",
          `${this.label}可用空间不足，请处理后重试。`,
        );
      if (/验证码|验证|频繁|风控|captcha|risk/i.test(message))
        throw new AppError(
          "USER_ACTION_REQUIRED",
          `${this.label}要求人工验证，请在登录窗口处理后重试。`,
        );
      if (/提取码|passcode/i.test(message))
        throw new AppError("BAD_CODE", `${this.label}分享提取码不正确。`);
      throw new AppError(
        "REMOTE_ERROR",
        `${this.label}请求失败（${code}）：${message.slice(0, 160)}`,
      );
    }
    return result;
  }
  private shareContentRestricted() {
    return new AppError("SHARE_CONTENT_RESTRICTED", "夸克判定此分享涉及受限内容（41010）。");
  }
  private realNameRequired() {
    return new AppError(
      "USER_ACTION_REQUIRED",
      `${this.label}要求当前账号完成实名认证后才能创建分享（32011）。请在${this.label}官方客户端或官网处理，再创建分享。已保存文件无需重复转存。`,
    );
  }
  async identity(account: Account) {
    const result = await this.transport.json(
      account.id,
      `https://${this.id === "uc" ? "drive.uc.cn" : "pan.quark.cn"}/account/info?fr=pc&platform=pc`,
    );
    return quarkIdentity(
      result,
      this.label,
      () =>
        this.transport.principalId?.(account.id, this.id) ??
        Promise.resolve(null),
    );
  }

  async membership(account: Account) {
    const result = await this.request(account, "member", {
      fetch_subscribe: "true",
      _ch: "home",
      fetch_identity: "true",
    });
    return quarkMembership(result.data ?? {});
  }
  async capacity(account: Account) {
    const result = await this.request(account, "member", {
      fetch_subscribe: "false",
      _ch: "home",
      fetch_identity: "false",
    });
    return normalizeCapacity(
      result.data?.total_capacity,
      result.data?.use_capacity,
    );
  }
  private async sharedRows(
    account: Account,
    source: ShareInput,
    parentId = "0",
    page = 1,
  ) {
    const token = await this.request(
      account,
      this.id === "uc" ? "share/sharepage/v2/detail" : "share/sharepage/token",
      {},
      { pwd_id: source.shareKey, passcode: source.code },
    );
    const stoken =
      this.id === "uc" ? token.data?.token_info?.stoken : token.data?.stoken;
    if (!stoken)
      throw new AppError(
        "SHARE_EXPIRED",
        `${this.label}分享已失效或提取码错误。`,
      );
    const result = await this.request(account, "share/sharepage/detail", {
      pwd_id: source.shareKey,
      stoken,
      pdir_fid: parentId,
      _page: page,
      _size: 50,
      _fetch_total: 1,
      _sort: "file_type:asc,file_name:asc",
      force: 0,
      _fetch_share: 1,
    });
    if (!Array.isArray(result.data?.list))
      throw new AppError(
        "REMOTE_SCHEMA_CHANGED",
        `${this.label}未返回文件列表，未继续操作。`,
      );
    return {
      rows: result.data.list as JsonObject[],
      stoken: String(stoken),
      total: Number(result.metadata?._total ?? result.data.list.length),
      title: String(result.data.share?.title ?? ""),
    };
  }
  async inspect(
    account: Account,
    source: ShareInput,
    parentId = "0",
    page = 1,
  ): Promise<ShareInspection> {
    const result = await this.sharedRows(account, source, parentId, page);
    return {
      shareKey: source.shareKey,
      title: result.title,
      files: result.rows.map((r) => normalizeRemoteFile(r, this.id, parentId)),
      hasMore: page * 50 < result.total,
      page,
      parentId,
    };
  }
  async listPage(account: Account, parentId: string, cursor = "") {
    const page = ownPage(cursor);
    const result = await this.request(account, "file/sort", {
      pdir_fid: parentId,
      _page: page,
      _size: 100,
      _fetch_total: 1,
      _sort: "file_type:asc,file_name:asc",
      fetch_all_file: 1,
    });
    const rows = result.data?.list;
    if (!Array.isArray(rows))
      throw new AppError(
        "REMOTE_SCHEMA_CHANGED",
        `${this.label}目标文件列表格式变化。`,
      );
    const total = result.metadata?._total;
    const hasTotal =
      total != null && Number.isFinite(Number(total)) && Number(total) >= 0;
    const more = hasTotal ? page * 100 < Number(total) : rows.length >= 100;
    if (!rows.length && more)
      throw new AppError(
        "INCOMPLETE_LIST",
        "平台返回空分页但仍有剩余文件，请重试此目录。",
      );
    return {
      files: rows.map((r: JsonObject) =>
        normalizeRemoteFile(r, this.id, parentId),
      ),
      next: more ? String(page + 1) : null,
    };
  }
  async list(account: Account, parentId: string) {
    const files: RemoteFile[] = [];
    for (let page = 1; page <= 200; page++) {
      const result = await this.request(account, "file/sort", {
        pdir_fid: parentId,
        _page: page,
        _size: 100,
        _fetch_total: 1,
        _sort: "file_type:asc,file_name:asc",
        fetch_all_file: 1,
      });
      if (!Array.isArray(result.data?.list))
        throw new AppError(
          "REMOTE_SCHEMA_CHANGED",
          `${this.label}目标文件列表格式变化。`,
        );
      files.push(
        ...result.data.list.map((r: JsonObject) =>
          normalizeRemoteFile(r, this.id, parentId),
        ),
      );
      if (
        result.data.list.length < 100 ||
        files.length >= Number(result.metadata?._total ?? Infinity)
      )
        return files;
    }
    throw new AppError("TOO_MANY_FILES", "目录过大，请选择更小的目标目录。");
  }
  async upload(account: Account, parentId: string, asset: UploadAsset) {
    await uploadQuark(
      this.id,
      parentId,
      asset,
      (path, body) => this.request(account, path, {}, body),
      this.transport.storageRequest
        ? (_provider, url, init) =>
            this.transport.storageRequest!(account.id, url.href, init)
        : undefined,
    );
  }
  async manageFile(
    account: Account,
    input: import("../../shared/drive-files").ProviderFileMutation,
  ) {
    if (input.action === "mkdir") {
      await this.request(
        account,
        "file",
        {},
        {
          pdir_fid: input.parentId,
          file_name: input.name,
          dir_path: "",
          dir_init_lock: false,
        },
      );
    } else if (input.action === "rename") {
      await this.request(
        account,
        "file/rename",
        {},
        { fid: input.file!.id, file_name: input.name },
      );
    } else {
      const result = await this.request(
        account,
        "file/delete",
        {},
        { action_type: 2, filelist: [input.file!.id], exclude_fids: [] },
      );
      if (result.data?.task_id) {
        for (let attempt = 0; attempt < 20; attempt++) {
          if (await this.poll(account, String(result.data.task_id))) return;
          await new Promise((resolve) => setTimeout(resolve, 800));
        }
        throw new AppError(
          "UNCERTAIN_REMOTE_RESULT",
          "删除已提交，结果待核对。",
          true,
        );
      }
    }
  }
  async ensureFolder(account: Account, path: string) {
    let parent = "0";
    for (const name of normalizedDirectory(path).split("/").filter(Boolean)) {
      const matches = (await this.list(account, parent)).filter(
        (f) => f.name === name && f.isDirectory,
      );
      if (matches.length > 1)
        throw new AppError(
          "AMBIGUOUS_FOLDER",
          "发现多个同名目标目录，请先在网盘中整理。",
        );
      if (matches[0]) {
        parent = matches[0].id;
        continue;
      }
      const created = await this.request(
        account,
        "file",
        {},
        {
          pdir_fid: parent,
          file_name: name,
          dir_path: "",
          dir_init_lock: false,
        },
      );
      parent = String(created.data?.fid ?? "");
      if (!parent)
        throw new AppError(
          "REMOTE_SCHEMA_CHANGED",
          `${this.label}创建目录未返回ID，请核对远端目录后重试。`,
          true,
        );
    }
    return parent;
  }
  async transfer(
    account: Account,
    source: ShareInput,
    selected: RemoteFile[],
    folderId: string,
  ) {
    if (!selected.length || selected.length > 100)
      throw new AppError(
        "FILE_SELECTION_LIMIT",
        "单次请选择1–100个顶层文件或目录。目录内文件由网盘转存。",
      );
    const parents = new Set(selected.map((f) => f.parentId));
    if (parents.size !== 1)
      throw new AppError(
        "FILE_SELECTION_LIMIT",
        "请在同一分享目录中选择文件，或选择上级目录整体转存。",
      );
    const parent = selected[0].parentId;
    const tokens = new Map<string, string>();
    let stoken = "";
    for (let page = 1; page <= 100; page++) {
      const result = await this.sharedRows(account, source, parent, page);
      stoken = result.stoken;
      for (const row of result.rows)
        tokens.set(String(row.fid), String(row.share_fid_token ?? ""));
      if (selected.every((f) => tokens.has(f.id)) || page * 50 >= result.total)
        break;
    }
    if (!selected.every((f) => tokens.get(f.id)))
      throw new AppError(
        "SOURCE_CHANGED",
        "部分已选文件不再存在或分享令牌缺失，请重新读取资源。",
      );
    const result = await this.request(
      account,
      "share/sharepage/save",
      { app: "clouddrive" },
      {
        fid_list: selected.map((f) => f.id),
        fid_token_list: selected.map((f) => tokens.get(f.id)),
        to_pdir_fid: folderId,
        pwd_id: source.shareKey,
        stoken,
        pdir_fid: parent,
        scene: "link",
      },
    );
    if (!result.data?.task_id)
      throw new AppError(
        "UNCERTAIN_REMOTE_RESULT",
        `${this.label}未返回转存任务ID，请核对目标目录，不能直接重复转存。`,
        true,
      );
    return { taskId: String(result.data.task_id) };
  }
  async poll(account: Account, taskId: string) {
    const result = await this.request(account, "task", {
      task_id: taskId,
      retry_index: 0,
    });
    if (Number(result.data?.status) === 2) return true;
    if ([3, 4].includes(Number(result.data?.status)))
      throw new AppError(
        "REMOTE_TASK_FAILED",
        `${this.label}远端任务未完成，请核对文件结果。`,
        true,
      );
    return false;
  }
  async shareStatistics(account: Account, page: number) {
    const result = await this.request(account, "share/mypage/detail", {
      _page: page,
      _size: 100,
      _order_field: "created_at",
      _order_type: "desc",
      _fetch_total: 1,
    });
    const rows = result.data?.list;
    if (!Array.isArray(rows))
      throw new AppError(
        "REMOTE_SCHEMA_CHANGED",
        `${this.label}本人分享统计列表结构已变化。`,
      );
    const total = numericCount(
      result.metadata?._total ?? result.metadata?.total,
    );
    return {
      items: rows.map((row) => normalizeShareStatistic(row, this.id)),
      hasMore: total == null ? rows.length === 100 : page * 100 < total,
      total,
    };
  }
  private async ownRows(
    account: Account,
    shareId?: string,
    complete = false,
    signal?: AbortSignal,
  ) {
    const rows: JsonObject[] = [];
    const seenPages = new Set<string>();
    for (let page = 1; complete || page <= 30; page++) {
      signal?.throwIfAborted();
      const result = await this.request(account, "share/mypage/detail", {
        _page: page,
        _size: 100,
        _order_field: "created_at",
        _order_type: "desc",
        _fetch_total: 1,
      });
      const data = result.data?.list;
      if (!Array.isArray(data))
        throw new AppError(
          "REMOTE_SCHEMA_CHANGED",
          "未能读取本人分享记录，不能核验分享归属。",
        );
      rows.push(...data);
      if (shareId && data.some((row) => String(row.share_id) === shareId)) break;
      if (complete) {
        const total = numericCount(result.metadata?._total ?? result.metadata?.total);
        const fingerprint = JSON.stringify(data.map((row) => [row.share_id, row.created_at, row.title]));
        if ((data.length && seenPages.has(fingerprint)) ||
            (!data.length && total != null && rows.length < total))
          throw new AppError("INCOMPLETE_SHARE_HISTORY", "本人分享记录分页未读完，等待核对后再补录。");
        if (total != null ? rows.length >= total : data.length < 100) break;
        seenPages.add(fingerprint);
        continue;
      }
      if (data.length < 100) break;
    }
    return rows;
  }
  async ownShareLookup(account: Account, signal?: AbortSignal) {
    const byId = new Map<string, JsonObject>();
    const byFirstFile = new Map<string, JsonObject[]>();
    const withoutFiles: JsonObject[] = [];
    const restrictedRows = new Set<JsonObject>();
    for (const row of await this.ownRows(account, undefined, true, signal)) {
      if (
        !row.share_id ||
        (row.status != null && Number(row.status) !== 1) ||
        limitedCloudShare(row, this.id)
      )
        continue;
      byId.set(String(row.share_id), row);
      const ids = row.fid_list ?? row.fids ?? row.file_list?.map((file: JsonObject) => file.fid);
      if (Array.isArray(ids) && ids.length) {
        for (const fid of ids.map(String)) {
          const known = byFirstFile.get(fid) ?? [];
          known.push(row);
          byFirstFile.set(fid, known);
        }
      } else if (row.first_fid && Number(row.file_num) === 1) {
        const fid = String(row.first_fid);
        const known = byFirstFile.get(fid) ?? [];
        known.push(row);
        byFirstFile.set(fid, known);
      } else withoutFiles.push(row);
    }
    return async (files: RemoteFile[], shareId?: string) => {
      const exact = shareId ? byId.get(shareId) : undefined;
      const candidates = shareId
        ? exact ? [exact] : []
        : [...(byFirstFile.get(files[0]?.id ?? "") ?? []), ...withoutFiles];
      let restricted: AppError | undefined;
      for (const row of candidates) {
        signal?.throwIfAborted();
        try {
          if (restrictedRows.has(row)) throw this.shareContentRestricted();
          if (await this.containsFiles(account, row, files)) {
            const { share, detail } = await this.shareDetails(
              account,
              String(row.share_id),
            );
            if (!limitedCloudShare(detail, this.id)) return share;
          }
        } catch (error) {
          if (!(error instanceof AppError && error.code === "SHARE_CONTENT_RESTRICTED"))
            throw error;
          restrictedRows.add(row);
          if (shareId || this.matches(row, files)) restricted = error;
        }
      }
      if (restricted) throw restricted;
      return null;
    };
  }
  private matches(row: JsonObject, files: RemoteFile[]) {
    if (
      files.length === 1 &&
      Number(row.file_num) === 1 &&
      row.first_fid != null
    )
      return String(row.first_fid) === files[0].id;
    const fids =
      row.fid_list ?? row.fids ?? row.file_list?.map((f: JsonObject) => f.fid);
    return (
      Array.isArray(fids) &&
      fids.length === files.length &&
      files.every((f) => fids.map(String).includes(f.id))
    );
  }
  private async shareDetails(
    account: Account,
    shareId: string,
    ownerUid?: string,
    commandPlan = false,
  ) {
    const result = await this.request(
      account,
      "share/password",
      {},
      {
        share_id: shareId,
        ...(commandPlan
          ? {
              fetch_file_category_num: 0,
              distribute_share_plan: 1,
              utoken_version: "v2",
            }
          : {}),
      },
    );
    const identity = ownerUid
      ? { uid: ownerUid }
      : await this.identity(account);
    const parsed = parseShare(
      String(result.data?.share_url ?? result.data?.url ?? ""),
    );
    if (parsed.provider !== this.id)
      throw new AppError("INVALID_OWN_SHARE", "返回的本人分享链接类型不正确。");
    return {
      share: {
        id: shareId,
        url: parsed.url,
        code: String(
          result.data?.passcode ?? result.data?.pass_code ?? parsed.code ?? "",
        ),
        ownerUid: identity.uid,
      } satisfies OwnShare,
      detail: result.data as JsonObject,
    };
  }
  private async shareInfo(
    account: Account,
    shareId: string,
  ): Promise<OwnShare> {
    return (await this.shareDetails(account, shareId)).share;
  }
  async createShare(account: Account, files: RemoteFile[], title: string) {
    return this.createNewShare(account, files, title);
  }
  async readSharePassphrase(account: Account, share: OwnShare) {
    if (this.id !== "quark" || !this.passphrases)
      throw new AppError(
        "QUARK_SIGN_UNAVAILABLE",
        "当前客户端没有可用的夸克官方签名组件。",
      );
    const { share: current, detail } = await this.shareDetails(
      account,
      share.id,
      undefined,
      true,
    );
    if (
      current.ownerUid !== share.ownerUid ||
      current.url !== share.url ||
      current.code !== share.code
    )
      throw new AppError(
        "PASSPHRASE_SHARE_MISMATCH",
        "分享归属、地址或提取码已变化，请先核对原分享。",
      );
    return this.commandForShare(
      current,
      detail,
      String(detail.title || "分享资源"),
    );
  }
  private commandForShare(share: OwnShare, detail: JsonObject, title: string) {
    if (
      !this.passphrases ||
      Number(detail.command_type) !== 1 ||
      !detail.plan_id
    )
      throw new AppError(
        "QUARK_CHINESE_PASSPHRASE_UNAVAILABLE",
        "当前分享未获得中文口令生成方案，分享链接已保留。",
      );
    return this.passphrases.create(share, title, String(detail.plan_id));
  }
  async createShareWithOptions(
    account: Account,
    files: RemoteFile[],
    title: string,
    options: ShareCreationOptions,
    onCreated?: ShareCreatedHandler,
  ) {
    const settings = privateShareOptions(this.id, options);
    const identity = await this.identity(account);
    if (account.uid && identity.uid !== account.uid)
      throw new AppError(
        "ACCOUNT_UID_MISMATCH",
        "当前登录账号与资源所属账号不一致，未创建分享。",
      );
    return this.createNewShare(
      account,
      files,
      title,
      settings,
      onCreated,
      identity.uid,
    );
  }
  private async createNewShare(
    account: Account,
    files: RemoteFile[],
    title: string,
    options?: ReturnType<typeof privateShareOptions>,
    onCreated?: ShareCreatedHandler,
    ownerUid?: string,
  ): Promise<OwnShare> {
    // QuarkPanTool and the UC batch-share implementation use these web-protocol values.
    // https://github.com/ihmily/QuarkPanTool/blob/main/quark.py
    // https://greasyfork.org/en/scripts/476388/code
    const expiredType = options
      ? ({ 0: 1, 1: 2, 7: 3, 30: 4 } as Record<number, number>)[
          options.expiresInDays
        ]
      : 1;
    const submit = () =>
      this.request(
        account,
        "share",
        {},
        {
          fid_list: files.map((file) => file.id),
          title,
          url_type: options ? 2 : 1,
          expired_type: expiredType,
          ...(options ? { passcode: options.extractionCode } : {}),
        },
      );
    const result = options ? await newShareRequest(submit) : await submit();
    try {
      // UC may nest an immediately completed task in task_resp.data.
      let shareId =
        result.data?.share_id ?? result.data?.task_resp?.data?.share_id;
      const taskId =
        result.data?.task_id ?? result.data?.task_resp?.data?.task_id;
      if (!shareId && taskId) {
        for (let attempt = 0; attempt < 30; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          const task = await this.request(account, "task", {
            task_id: taskId,
            retry_index: attempt,
          });
          shareId = task.data?.share_id ?? task.data?.share?.share_id;
          if (shareId) break;
        }
      }
      if (!shareId)
        throw new AppError(
          "UNCERTAIN_SHARE_RESULT",
          `${this.label}分享未返回ID，请先核对本人分享记录。`,
          true,
        );
      if (onCreated && ownerUid)
        await onCreated({
          id: String(shareId),
          url: "",
          code: options?.extractionCode ?? "",
          ownerUid,
        });
      const { share, detail } = await this.shareDetails(
        account,
        String(shareId),
        ownerUid,
        this.id === "quark" && !!this.passphrases,
      );
      await onCreated?.(share);
      const row = (await this.ownRows(account, share.id)).find(
        (item) => String(item.share_id) === share.id,
      );
      if (
        !options?.expiresInDays &&
        (limitedCloudShare(detail, this.id) ||
          (row && limitedCloudShare(row, this.id)))
      )
        throw new AppError(
          "SHARE_OPTIONS_UNVERIFIED",
          `${this.label}返回了限期分享，请核对原建链结果。`,
          true,
        );
      if (
        options &&
        (!row ||
          !this.shareSettingsMatch(
            share,
            detail,
            row,
            options,
            options.extractionCode,
          ))
      )
        throw new AppError(
          "SHARE_OPTIONS_UNVERIFIED",
          `${this.label}已返回新分享，但有效期或提取码未通过核对，请查看官方网盘分享记录。`,
          true,
        );
      if (!row || !(await this.containsFiles(account, row, files)))
        throw new AppError(
          "OWNERSHIP_UNVERIFIED",
          "未在本人分享记录中确认目标文件，暂不允许分发。",
        );
      const completed: OwnShare = options
        ? {
            ...share,
            expiresAt:
              Number(detail.expired_type ?? row?.expired_type) === 1
                ? null
                : actualShareExpiry(
                    detail.expired_at ??
                      detail.expire_timestamp ??
                      row?.expired_at,
                  ),
          }
        : share;
      if (this.id === "quark" && this.passphrases) {
        try {
          completed.passphrase = await this.commandForShare(
            completed,
            detail,
            title,
          );
        } catch (error) {
          completed.passphraseIssue = safeMessage(error);
        }
        await onCreated?.(completed);
      }
      return completed;
    } catch (error) {
      throw new AppError(
        error instanceof AppError ? error.code : "UNCERTAIN_SHARE_RESULT",
        safeMessage(error),
        true,
        error instanceof ProviderHttpError && error.retryAfterMs != null
          ? { retryAfterMs: error.retryAfterMs }
          : error instanceof AppError
            ? error.details
            : undefined,
      );
    }
  }
  private shareSettingsMatch(
    share: OwnShare,
    detail: JsonObject,
    row: JsonObject,
    options: ShareCreationOptions,
    code = "",
  ) {
    const expectedCode = options.extractionCode?.trim() || code;
    const expectedType = (
      { 0: 1, 1: 2, 7: 3, 30: 4 } as Record<number, number>
    )[options.expiresInDays];
    const actualType =
      detail.expired_type == null || detail.expired_type === ""
        ? row.expired_type
        : detail.expired_type;
    const actualUrlType =
      detail.url_type == null || detail.url_type === ""
        ? row.url_type
        : detail.url_type;
    return (
      /^[A-Za-z0-9]{4}$/.test(share.code) &&
      (!expectedCode || share.code === expectedCode) &&
      (options.expiresInDays !== 0 ||
        (!limitedCloudShare(detail, this.id) &&
          !limitedCloudShare(row, this.id))) &&
      (actualType == null ||
        actualType === "" ||
        Number(actualType) === expectedType) &&
      (actualUrlType == null ||
        actualUrlType === "" ||
        Number(actualUrlType) === 2)
    );
  }
  async verifyShareWithOptions(
    account: Account,
    shareId: string,
    files: RemoteFile[],
    options: ShareCreationOptions,
    code = "",
  ) {
    validateShareOptions(this.id, options);
    const { share, detail } = await this.shareDetails(account, shareId);
    if (account.uid && share.ownerUid !== account.uid) return false;
    const row = (await this.ownRows(account)).find(
      (item) => String(item.share_id) === shareId,
    );
    return (
      !!row &&
      this.shareSettingsMatch(share, detail, row, options, code) &&
      this.containsFiles(account, row, files)
    );
  }
  async readCreatedShare(
    account: Account,
    shareId: string,
    options: ShareCreationOptions,
    code = "",
  ) {
    validateShareOptions(this.id, options);
    const { share, detail } = await this.shareDetails(account, shareId);
    if (account.uid && share.ownerUid !== account.uid) return null;
    const row = (await this.ownRows(account)).find(
      (item) => String(item.share_id) === shareId,
    );
    if (!row || !this.shareSettingsMatch(share, detail, row, options, code))
      return null;
    return {
      ...share,
      expiresAt:
        Number(detail.expired_type ?? row.expired_type) === 1
          ? null
          : actualShareExpiry(
              detail.expired_at ?? detail.expire_timestamp ?? row.expired_at,
            ),
    };
  }
  private async containsFiles(
    account: Account,
    row: JsonObject,
    files: RemoteFile[],
  ) {
    if (row.status != null && Number(row.status) !== 1) return false;
    if (
      files.length === 1 &&
      Number(row.file_num) === 1 &&
      row.first_fid != null &&
      String(row.first_fid) !== files[0].id
    )
      return false;
    const expiration = Number(row.expired_at ?? 0);
    if (
      expiration > 0 &&
      (expiration < 1e12 ? expiration * 1000 : expiration) < Date.now()
    )
      return false;
    const knownIds =
      row.fid_list ?? row.fids ?? row.file_list?.map((f: JsonObject) => f.fid);
    if (Array.isArray(knownIds) && !this.matches(row, files)) return false;
    if (row.file_num != null && Number(row.file_num) !== files.length)
      return false;
    // The authenticated record proves ownership. Verify its public manifest too,
    // because some web versions omit file IDs from the record list.
    const share = await this.shareInfo(account, String(row.share_id));
    const source = parseShare(share.url, share.code),
      actual: RemoteFile[] = [];
    for (let page = 1; page <= 3; page++) {
      let inspection: ShareInspection;
      try {
        inspection = await this.inspect(account, source, "0", page);
      } catch (error) {
        if (
          error instanceof AppError &&
          (error.code === "SHARE_EXPIRED" || /41019/.test(error.message))
        )
          return false;
        throw error;
      }
      actual.push(...inspection.files);
      if (!inspection.hasMore) break;
    }
    return (
      actual.length === files.length &&
      files.every((f) =>
        actual.some(
          (a) =>
            a.id === f.id &&
            a.name === f.name &&
            a.isDirectory === f.isDirectory,
        ),
      )
    );
  }
  async findOwnShare(account: Account, files: RemoteFile[]) {
    const candidates = (await this.ownRows(account))
      .filter(
        (r) =>
          r.share_id &&
          !limitedCloudShare(r, this.id) &&
          (r.file_num == null || Number(r.file_num) === files.length),
      )
      .slice(0, 30);
    for (const row of candidates) {
      if (!(await this.containsFiles(account, row, files))) continue;
      const { share, detail } = await this.shareDetails(
        account,
        String(row.share_id),
      );
      if (!limitedCloudShare(detail, this.id)) return share;
    }
    return null;
  }
  async verifyShare(account: Account, shareId: string, files: RemoteFile[]) {
    const row = (await this.ownRows(account, shareId)).find(
      (r) => String(r.share_id) === shareId,
    );
    return !!row && this.containsFiles(account, row, files);
  }
  async recoverOwnShare(
    account: Account,
    source: ShareInput,
    files: RemoteFile[],
  ): Promise<OwnShare> {
    const candidates = (await this.ownRows(account))
      .filter(
        (r) =>
          r.share_id &&
          (r.file_num == null || Number(r.file_num) === files.length),
      )
      .slice(0, 30);
    for (const row of candidates) {
      const share = await this.shareInfo(account, String(row.share_id));
      if (
        share.url === source.url &&
        (await this.containsFiles(account, row, files))
      )
        return share;
    }
    throw new AppError(
      "OWNERSHIP_UNVERIFIED",
      "此链接未出现在当前账号的对应文件分享记录中。",
    );
  }
}
