import { TabList } from "../ui/Tabs";

const items = [
  ["ai", "AI与预算"],
  ["traffic", "5118接口"],
  ["costs", "调用与费用"],
  ["sources", "内容数据源"],
  ["resource-links", "固定入口"],
  ["resource-mcp", "资源库 MCP"],
  ["notes", "知识库"],
  ["browser", "比特连接"],
  ["bindings", "发布映射"],
  ["maintenance", "备份与更新"],
] as const;

export function SettingsNav() {
  return <TabList label="设置分区" className="settings-nav" items={items} />;
}
