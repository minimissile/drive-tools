import type {
  DistributionPlatform,
  DistributionPlatformSummary,
  DistributionRunState,
} from "../../shared/distribution";

type ChannelStatus = {
  label: string;
  kind: "normal" | "good" | "warning" | "danger";
  unavailable?: true;
};

const unavailableStatus: ChannelStatus = {
  label: "暂不可用",
  kind: "danger",
  unavailable: true,
};
const rulesRequiredStatus: ChannelStatus = { label: "待核实规则", kind: "warning" };

const runStatus: Partial<Record<DistributionRunState, ChannelStatus>> = {
  scanning: { label: "准备中", kind: "normal" },
  running: { label: "运行中", kind: "good" },
  waiting_next_batch: { label: "等待下一批", kind: "warning" },
  pausing: { label: "正在暂停", kind: "normal" },
  paused: { label: "已暂停", kind: "normal" },
  completed: { label: "本轮已结束", kind: "good" },
};

export function channelStatus(
  platform: DistributionPlatform,
  item?: DistributionPlatformSummary,
): ChannelStatus | undefined {
  if (platform.availability === "unavailable") return unavailableStatus;
  if (platform.format === "unverified") return rulesRequiredStatus;
  if (!item) return;

  const { state } = item.run;
  if (state === "waiting_verification")
    return {
      label: platform.manualSubmission || platform.submission === "manual"
        ? "等待提交"
        : "等待验证",
      kind: "warning",
    };
  if (state === "scanning" || state === "running" || state === "pausing" ||
    state === "waiting_next_batch")
    return runStatus[state];

  const readiness = item.readiness?.status;
  if (readiness === "login_required") return { label: "需登录", kind: "warning" };
  if (readiness === "verification_required") return { label: "等待验证", kind: "warning" };
  if (readiness === "unavailable") return { label: "投稿页待检查", kind: "warning" };
  if (readiness === "rules_required") return rulesRequiredStatus;
  if (state === "blocked" || (readiness === "ready" && !item.pending &&
    (item.failed || item.blocked || item.uncertain))) {
    return readiness === "ready" && item.pending > 0 && item.uncertain > 0
      ? { label: "等待分发", kind: "warning" }
      : { label: "需要处理", kind: "warning" };
  }
  return runStatus[state] ?? {
    label: readiness === "ready" ? (item.pending ? "等待分发" : "暂无待分发") : "待准备",
    kind: "normal",
  };
}
