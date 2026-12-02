import "../settings/settings.css";
import { useEffect, useRef, useState } from "react";
import { Tabs, TabPanel } from "../ui/Tabs";
import type { SettingsSection } from "../state";
import { SettingsNav } from "../settings/SettingsNav";
import { SettingsActions } from "../settings/SettingsActions";
import { useSettingsEditor } from "../settings/useSettingsEditor";
import { BrowserBindings } from "../settings/BrowserBindings";
import { WorkspaceBackup } from "../settings/WorkspaceBackup";
import { SecretField } from "../settings/SecretField";
import { ApiPlanForm } from "../settings/ApiPlanForm";
import { ContentSourcesSettings } from "../settings/ContentSources";
import { ResourceLinksSettings } from "../settings/ResourceLinksSettings";
import { ResourceMcpSettings } from "../settings/ResourceMcpSettings";
import { ApiUsage } from "../settings/ApiUsage";

import { Database, FolderOpen, Link } from "lucide-react";
import {
  useAppActions,
  useAppActivity,
  useAppData,
  useAppNavigation,
} from "../state";
import { Button, Field, Header, Notice, Panel } from "../ui/primitives";

import { AiProvidersSettings } from "../settings/AiProvidersSettings";
import { UpdatePanel } from "../UpdatePanel";
export default function Settings() {
  const { data } = useAppData(),
    { command } = useAppActions(),
    { busy } = useAppActivity();
  const { settingsSection, openSettings } = useAppNavigation();
  const pageRef = useRef<HTMLDivElement>(null);
  const [visited, setVisited] = useState<SettingsSection[]>([settingsSection]);
  useEffect(() => {
    pageRef.current?.closest("main")?.scrollTo({ top: 0 });
    setVisited((sections) =>
      sections.includes(settingsSection)
        ? sections
        : [...sections, settingsSection],
    );
  }, [settingsSection]);
  // Inspections and restore confirmation must be repeated after leaving maintenance.
  const show = (section: SettingsSection) =>
    settingsSection === section ||
    (section !== "maintenance" && visited.includes(section));
  const editor = useSettingsEditor();
  const { exportCodes, bitUrl } = editor.value;
  const { save, dirty } = editor;
  const setExportCodes = (exportCodes: boolean) =>
    editor.update({ exportCodes });
  const setBitUrl = (bitUrl: string) => {
    editor.update({ bitUrl });
    setWindows([]);
    setWindowsRead(false);
  };
  const [windowsRead, setWindowsRead] = useState(false);
  const [windows, setWindows] = useState<
    { id: string; name: string; seq: number | null }[]
  >([]);
  return (
    <div className="settings-page" ref={pageRef}>
      <Header title="连接与设置" />
      <Tabs
        className="settings-layout"
        value={settingsSection}
        onChange={openSettings}
        orientation="vertical"
      >
        <SettingsNav />
        <div className="settings-content">
          {editor.error ? <Notice danger>{editor.error}</Notice> : null}
          {show("ai") ? (
            <TabPanel value="ai" keepMounted>
              <AiProvidersSettings editor={editor} />
            </TabPanel>
          ) : null}
          {show("traffic") ? (
            <TabPanel value="traffic" keepMounted>
              <Panel
                title="5118：各接口分别配置"
                extra={
                  <Button
                    quiet
                    onClick={() =>
                      void command("system.external", {
                        url: "https://www.5118.com/apistore",
                      })
                    }
                  >
                    官方API商城
                  </Button>
                }
              >
                <Notice>
                  一个网站会员不等于已购买所有API。按实际接口填Key与套餐单价；本地估算不会冒充官方实扣。
                </Notice>
                <div className="api-plan-grid">
                  {data!.plans.map((plan) => (
                    <ApiPlanForm key={plan.endpoint} plan={plan} />
                  ))}
                </div>
              </Panel>
            </TabPanel>
          ) : null}
          {show("costs") ? (
            <TabPanel value="costs" keepMounted>
              <h2 id="settings-costs-title" className="settings-section-title">
                调用与费用
              </h2>
              <ApiUsage />
            </TabPanel>
          ) : null}
          {show("sources") ? (
            <TabPanel value="sources" keepMounted>
              <ContentSourcesSettings />
            </TabPanel>
          ) : null}
          {show("resource-links") ? (
            <TabPanel value="resource-links" keepMounted>
              <ResourceLinksSettings />
            </TabPanel>
          ) : null}
          {show("resource-mcp") ? (
            <TabPanel value="resource-mcp" keepMounted>
              <ResourceMcpSettings />
            </TabPanel>
          ) : null}
          {show("notes") ? (
            <TabPanel value="notes" keepMounted>
              <Panel
                title="Obsidian / 本地知识库"
                extra={<Database size={18} />}
              >
                <div className="settings-path-row">
                  <Field label="Vault根目录">
                    <input
                      readOnly
                      value={data!.settings.vaultPath ?? ""}
                      placeholder="可选；不安装Obsidian也能使用盘序"
                    />
                  </Field>
                  <Button
                    disabled={busy > 0}
                    onClick={() => void command("settings.vault")}
                  >
                    <FolderOpen size={14} />
                    选择目录
                  </Button>
                </div>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={exportCodes}
                    onChange={(e) => setExportCodes(e.target.checked)}
                  />
                  在知识笔记中明文导出本人分享提取码
                </label>
                {exportCodes ? (
                  <Notice warning>
                    提取码将进入此Vault的同步与备份；默认关闭。更改后点击下方保存知识库设置。
                  </Notice>
                ) : null}
                <small>
                  SQLite保管资源与任务，笔记导出到Vault/盘序。检测到生成区域被外部修改时保留原文件并报告冲突。
                </small>
                <SettingsActions
                  dirty={dirty.notes}
                  disabled={busy > 0}
                  onSave={() => void save("notes")}
                >
                  保存知识库设置
                </SettingsActions>
              </Panel>
            </TabPanel>
          ) : null}
          {show("browser") ? (
            <TabPanel value="browser" keepMounted>
              <Panel title="比特浏览器 Local API">
                <Field
                  label="本地接口根地址"
                  hint="从比特浏览器设置复制，不写死端口"
                >
                  <input
                    disabled={busy > 0}
                    aria-label="比特接口地址"
                    value={bitUrl}
                    onChange={(e) => setBitUrl(e.target.value)}
                    placeholder="http://127.0.0.1:你的端口"
                  />
                </Field>
                <SecretField
                  onSaved={() => {
                    setWindows([]);
                    setWindowsRead(false);
                  }}
                  kind="bit"
                  configured={data!.settings.bitConfigured}
                  label="Local API Key（客户端需要时填写）"
                />
                <div className="settings-operation-row">
                  <Button
                    disabled={!bitUrl || busy > 0}
                    onClick={async () => {
                      if (await save("browser"))
                        await command(
                          "bit.health",
                          undefined,
                          "比特本地服务连接正常。",
                        );
                    }}
                  >
                    <Link size={14} />
                    检测连接
                  </Button>
                  <Button
                    disabled={!bitUrl || busy > 0}
                    onClick={async () => {
                      if (await save("browser")) {
                        const result = await command("bit.windows");
                        if (result) {
                          setWindows(result);
                          setWindowsRead(true);
                        }
                      }
                    }}
                  >
                    读取指纹窗口列表
                  </Button>
                </div>
                {windowsRead ? (
                  <p className="settings-result" role="status">
                    {windows.length
                      ? `已读取 ${windows.length} 个指纹窗口，可在发布映射中选择。`
                      : "未找到指纹窗口。请先在比特浏览器中创建窗口，再重新读取。"}
                  </p>
                ) : null}
                <SettingsActions
                  dirty={dirty.browser}
                  disabled={busy > 0}
                  onSave={() => void save("browser")}
                >
                  保存比特地址
                </SettingsActions>
              </Panel>
            </TabPanel>
          ) : null}
          {show("bindings") ? (
            <TabPanel value="bindings" keepMounted>
              <BrowserBindings windows={windows} />
            </TabPanel>
          ) : null}
          {show("maintenance") ? (
            <TabPanel value="maintenance" keepMounted>
              <WorkspaceBackup />
              <UpdatePanel />
            </TabPanel>
          ) : null}
        </div>
      </Tabs>
    </div>
  );
}
