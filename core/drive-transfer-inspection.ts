import type { Account, RemoteFile, ShareInput } from "../shared/types";
import { AppError } from "./errors";
import type { DriveProvider } from "./providers/provider";

export async function inspectDriveTransferRoot(
  account: Account,
  provider: DriveProvider,
  share: ShareInput,
) {
  const files = new Map<string, RemoteFile>();
  let title = "";
  let cursor: string | undefined;
  for (let page = 1; page <= 100; page++) {
    const result = await provider.inspect(account, share, "0", page, cursor);
    title ||= result.title.trim();
    for (const file of result.files) {
      if (files.has(file.id))
        throw new AppError(
          "UNSTABLE_LIST",
          "分享列表出现重复文件，请重新读取。",
        );
      files.set(file.id, file);
    }
    if (files.size > 100)
      throw new AppError(
        "BATCH_FILE_LIMIT",
        "分享根目录超过自动转存的读取上限，请在单份录入中选择文件。",
      );
    if (result.hasMore) {
      cursor = result.nextCursor;
      continue;
    }
    const selectedFiles = [...files.values()];
    if (!selectedFiles.length)
      throw new AppError("SOURCE_EMPTY", "分享中没有可转存的文件。");
    return {
      title: (title || selectedFiles[0].name).slice(0, 200),
      selectedFiles,
    };
  }
  throw new AppError("INCOMPLETE_LIST", "未能完整读取分享目录，请重试。");
}
