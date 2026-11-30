import { File, FileArchive, FileText, Folder } from "lucide-react";
import type { RemoteFile } from "../../shared/types";
import { resourceKind } from "../lib/resource-kind";
import "./resource-kind.css";

const icons = {
  folder: [Folder, "文件夹"],
  archive: [FileArchive, "压缩包"],
  file: [File, "文件"],
  document: [FileText, "文档"],
} as const;

export function ResourceKindIcon({
  files,
  title,
}: {
  files: RemoteFile[];
  title?: string;
}) {
  const kind = resourceKind(files, title);
  const [Icon, label] = icons[kind];
  return (
    <span
      className="resource-kind-icon"
      data-kind={kind}
      role="img"
      aria-label={label}
      title={label}
    >
      <Icon size={22} strokeWidth={1.5} aria-hidden="true" />
    </span>
  );
}
