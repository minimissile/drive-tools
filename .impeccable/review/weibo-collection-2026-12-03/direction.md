# 微博采集界面方向与验收范围

- 用户要求：优先做微博网盘相关数据采集，参考百度贴吧现有数据采集形式；本轮不扩展发布和归因。
- 模式：Operate。沿用 DESIGN.md 的白色紧凑桌面系统和既有 Field、Panel、Select、SearchSelect、QueryError、Empty、Pagination。既有参考为 src/tieba/ResourceDiscovery.tsx、src/tieba/resource-discovery.css；保留现有世界，没有视觉重设计或批准的图片参考。
- 页面结构：新建任务（来源与参数两列）→ 紧凑任务进度 → 全宽结果工具栏和表格 → 单条详情页。主操作“开始采集”；停止和继续紧邻运行状态。
- 重要状态：本地首次加载／刷新失败保留内容、空筛选、缺失／零／约数、作者评论来源、链接发现时间、任务中断恢复、未提交输入刷新恢复。
- 尺寸：1440×900。AGENTS.md 指定桌面产品，不运行移动、平板专项。
- 边界：不操作 main；UI 自动化仅使用准确 ID 的 test:session 窗口、独立临时业务数据库；测试结束关闭自己的窗口。共享后端未重启，真实登录路径尚待用户手动应用更新后验证。
- PRODUCT.md 不存在；本地扩展依据用户请求、DESIGN.md、既有贴吧实现和 docs/features/weibo-collection.md，不创建或改写全产品规范。
- Context/detector launcher: `.agents/skills/impeccable/scripts/impeccable` 无执行权限；上下文改为直接读取，本轮不声称检测器通过。
- 代码入口：src/weibo/Collection.tsx、CollectionDetail.tsx、collection.css、collection-view.ts；导航见 src/navigation.ts、src/App.tsx、src/state.tsx。
- 关键证据：results.png、detail.png、empty.png、validation.json。截图只用于已实现的夹具交互和布局，不能作为真实账号接口验收。
