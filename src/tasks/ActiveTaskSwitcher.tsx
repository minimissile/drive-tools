import { useIpcQuery } from "../api/useIpcQuery";
import { useAppData, useAppNavigation } from "../state";
import { Select } from "../ui/Select";
import { Button } from "../ui/primitives";
import { useTaskFocus } from "./TaskFocus";
import { activeTaskOptions, telegramTaskStatus } from "./active-task-options";

export function ActiveTaskSwitcher() {
  const { data } = useAppData();
  const { navigate } = useAppNavigation();
  const { request } = useTaskFocus();
  const runs = useIpcQuery("zhidao.activeRuns", undefined, {
    enabled: !!data,
    keepPrevious: true,
    refreshInterval: 2000,
  });
  const discovery = useIpcQuery("baiduDiscovery.list", undefined, {
    enabled: !!data,
    keepPrevious: true,
    refreshInterval: 2000,
  });
  const tiebaTasks = useIpcQuery("tieba.discovery.tasks", undefined, {
    enabled: !!data,
    revision: data?.dataPath,
    keepPrevious: true,
  });
  const telegram = data?.telegramTasks ?? [];
  const options = activeTaskOptions(
    runs.data ?? [],
    data?.jobs ?? [],
    discovery.data ?? [],
    tiebaTasks.data ?? data?.tiebaDiscoveryTasks,
    telegram,
  );
  const label = options.length
    ? options.length === 1 && telegram.length === 1
      ? `电报采集 · ${telegramTaskStatus(telegram[0])}`
      : `进行中任务（${options.length}）`
    : (runs.loading && !runs.data) || (discovery.loading && !discovery.data)
      ? "正在读取任务…"
      : runs.error || discovery.error
        ? "任务读取失败"
        : "暂无进行中任务";
  return (
    <div className="active-task-switcher">
      <Select
        aria-label="查看进行中任务"
        value=""
        className="active-task-select"
        disabled={!options.length}
        items={[{ value: "", label, disabled: true }, ...options]}
        onValueChange={(value) => {
          const task = options.find((option) => option.value === value);
          if (!task) return;
          if (task.focus) request(task.focus);
          navigate(task.page);
        }}
      />
      {runs.error || discovery.error ? (
        <Button
          quiet
          size="compact"
          onClick={() => {
            runs.reload();
            discovery.reload();
          }}
          aria-label="重新读取进行中任务"
        >
          重试
        </Button>
      ) : null}
    </div>
  );
}
