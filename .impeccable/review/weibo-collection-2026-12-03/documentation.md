# 微博采集文档核对

2026-12-03。结论：既有 Operate 系统的局部扩展，功能文档经修订后与当前源码及所给截图一致。独立审查 [finish-review.md](finish-review.md) 的 `disposition: ship` 限定于夹具界面与交互，本记录不扩大该范围。

## 源码与功能文档核对

已读取 `src/weibo/Collection.tsx`、`CollectionDetail.tsx`、`collection.css`、`collection-view.ts`，以及 `core/weibo/collection.ts`、`collection-parser.ts`、`collection-api.ts`、`collection-store.ts`。同时核对参数契约、导航／工作台入口、IPC 注册、账号身份与环境队列、内置和比特浏览器读取、草稿隔离及公共 CSV 编码。

核对结果：

- 来源支持批量链接、数字 UID／主页、关键词，默认值及数量限制与实现一致；页面只读本地数据，官网请求由开始／继续显式触发。
- 指标分别保留真实零、缺失及约数；正文／作者评论／其他评论的链接来源、评论范围和链接发现时间均有对应存储及界面。
- 任务去重、停止与继续、异常恢复为停止、保留旧评论链接、最近 30 次快照、筛选分页及最多 10000 条筛选导出均有实现，不扩展发布或归因。
- 功能文档修订评论可选档位为不采集、1／3／5 页，说明批量链接不使用来源页数；补入正文 200000 字符上限及超限／未展开提示。
- 验证记录按自动化检查、夹具 UI 和真实公开 HTTP 分开表述，补入相应证据链接，避免把 UI 记录当成全部测试报告。

## 截图与既有系统核对

独立打开 [results.png](results.png)、[results-table.png](results-table.png)、[detail.png](detail.png)、[empty.png](empty.png)，均为有效的 1440×900 截图，分别显示配置与主操作、多行表格、链接出处与互动快照、筛选无匹配状态。

与 [direction.md](direction.md) 和根目录 `DESIGN.md` 对照：白色平面面板、品牌蓝、紧凑桌面布局、来源与参数两列、全宽结果区、表格对齐、长内容换行、公共控件及焦点表现符合既有系统。本轮没有新视觉世界或批准的系统改动；不改 `DESIGN.md`、`.impeccable/design.json`，不创建 `PRODUCT.md`，不借此修复无关漂移。

## 验证证据与未验证范围

- [validation.json](validation.json)：准确的专属窗口 ID、1440×900、16 项界面／交互检查，页面和控制台错误列表均为空；共享后端未重启、共享业务数据未变更。检查使用夹具业务传输与独立临时数据库。
- 构建线程报告已通过采集专项 15 项（含应用注册表到实际采集端口集成）、既有微博相关 24 项、数据库／IPC 3 项，以及 TypeScript 和差异空白检查。源码中的采集专项用例与所报覆盖范围相符；本次文档核对未重新执行业务测试。
- [live-public-reading.json](live-public-reading.json)：无 Cookie／登录凭据的公开 HTTP 只读解析核对了用户给定帖子的身份、赞评转及作者评论中的百度／迅雷链接；阅读量未提供。评论分页结束不承诺全量评论，指标数值仅为观察时快照。
- 公开 HTTP 解析不是已暂存 Electron 后端的端到端执行。已登录账号环境的博主、关键词及桌面回退真实路径尚未验证；共享源码后端仅编译待应用，仍等待用户手动应用更新，不自动重启。
- `context`／`detect` 因技能启动脚本无执行权限未运行，本轮没有检测器通过结论。未提供独立 QUALITY BAR 卡或批准 comp；不补造这些输入。

## 本次写入与静态检查

仅写入 `docs/features/weibo-collection.md` 和本记录。没有操作窗口、官网账号或业务数据，没有重启后端。功能文档的本地证据链接已逐项核对存在；两个 Markdown 文件的空白、末尾换行及差异检查通过。
