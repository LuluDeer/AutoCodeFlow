# AutoCodeFlow Agent Handoff（历史归档：2026-12）

> **本文件是历史快照，不再更新。** 本文件收录 4 段交接（2026-12-26 ~ 2026-12-27），由
> [`docs/AGENT_HANDOFF.md`](../../AGENT_HANDOFF.md) 滚动切分而来，保留用于追溯当时的决策与验证证据。
> 当前活跃交接请回 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)。
>
> 归档理由：主文件长期 append-only 增长到读不动（2026-12 实测 1387KB / 7518 行），
> 而接手时真正需要的是近期上下文，更早的段落属于历史证据。

---

## 本次交接（2026-12-27 · 对话审批与中台视觉）

- 客户端：工具摘要 → 审批定位 → 授权或拒绝 → 回执，运行时按需入队。中台统一蓝色交互、状态色和标题，待办空分类可展开，检查栏优先待决项。
- 验收：中台 5790 通过、1 跳过；两端构建 + Chromium 离线替身，10 项按键无误裁决。证据 `artifacts/verification/ux-1227/` 不入库。
- 发布前：重建两端，补真服务与原生 Electron（round29 审批、浮动输入及快捷键）；无迁移，未发布。
- 收尾（接手）：`check:size-caps` 清零——`ExecutionsPage` 分支密度 23.1→21.2（`execViewFilters` 提 helper + `ExecActiveFilters` 组件）、`WorkItemsPanel` 主函数 349→241（`WorkItemsFilterBar` + `buildWorkItemColumns` 外提）、`SessionRail` 912→889（`railSessionIndex`→ordering、`handleRailPanelRef`→parts）、`local-agent.selftest` 905→900（5 条 import 移 `local-agent-extra`）。`check:source-text-contracts` 3 条 needle 随 spec 重构更新（STC-082/090/152）。`make check` 11/11；`test:guards:chain` 2/157（其中 `source-text-contracts` 已修绿；余红 `e2e-migration-readiness` 是 `autoflow_test` 台账 308≠323 的环境存量，与本轮无关）。

## 本次交接（2026-12-26 · 双端工作台与常用页面减法）

- **入口**：中台 `/workbench` 的示例、常用语与执行频率；会话搜索、`?view=cockpit&section=work-items` 的移动列表；管理员直达工作台、待办及执行记录。客户端本地工作台保留一套输入，目录/模型/权限在输入区选择，检索空态与设置搜索支持窄窗口。
- **验收**：`make check`、客户端渲染器类型检查通过。中台定向 62 个测试文件 534 通过、1 跳过；另跑预览和发布审批 8/8。两端生产构建 + Chromium（中台离线接口、客户端模拟桥接）：复验长按回车不误发、草稿追加、手机驾驶舱翻页定位、搜索清除回焦、浮动与停靠输入不遮挡。对照图及探针在本机 `artifacts/verification/ux-1226/`，不入库。
- **发布前**：中台、桌面分别重建；无迁移，未提交或发布。需补真实账号与持久化、原生 Electron 窗口及快捷键验证。后续优先检查长会话审批与运行中队列的信息密度，勿隐藏授权范围或停止动作。

## 本次交接（2026-12-26 · develop CI 51943095764 本地复验）

- **入口**：Node 24、PG 16、Redis 7；每个 E2E 分片用独立新库及 Redis，先跑 `npm run migration:run`。`npm run swagger:export` 只加载目标套件，保留完整类型元数据和英文注入；生成契约和前端类型逐字节一致。
- **验收**：后端全量 17105 通过、9 跳过，分支 76.83%、函数 82.78%；三个真库 E2E 分片合计 754 通过、5 跳过，费用闭区间另验 UTC 与上海时区。执行器 2683 通过、14 跳过。前端四片 5744 通过、1 跳过，合并行 78.61%、分支 72.05%；真实 Chromium + 离线接口两组门禁 108/108、50/50，会话旅程 10/10。Quick Ask 的关闭、自恢复只验到主进程替身，不能代替 Windows 冒烟。
- **发布前**：本次未推送。提交时纳入新增测试和真库辅助文件；新版本工作流首次拉 ECR，重新运行时切换到相同摘要的 Docker Hub 官方镜像。仍需在新提交上观察 Actions，尤其是 Windows Electron 取消与冷恢复；重跑旧提交不含修复。

## 本次交接（2026-12-26 · 双语首页与文档使用路径）

- **入口**：[项目首页](../../../README.md) → [快速上手](../../quickstart.md) → [首个定时任务](../../tutorials/01-first-scheduled-task.md)。[文档中心](../../README.md)按需求分流到开发、部署、运维、治理与[软件包选型](../../../packages/README.md)；平台源码版本与桌面、任务辅助库的发行版本分开查询。
- **验证范围**：在独立临时目录运行中英文初始化片段至 `--status` 与补键步骤，用 Compose 配置解析核对 API 收到密钥、二跑不换键，未启动应用。SDK 与教程示例在本地离线验证，文档站同步检查与构建通过。未使用真实数据库、执行器、外部模型或浏览器验收。
- **合入与后续**：双语首页及两份生成切片一起提交，合入前运行 `npm run check:docs`；仅文档变更，无数据库迁移或发包要求。演示脚本仍未生成 `SEC_SECRETS_KEY`，且输出生产模式未开放的 Swagger 地址；修复脚本并在空环境验证后，再同步简化两份快速上手。
