# 桌面端窗口与页面（8 视图三模架构与多窗口拓扑）

> 所属: docs/atlas/01-apps/executor-desktop · 最后核对: 2026-12-28 · 对应代码: apps/executor-desktop/src/renderer/、apps/executor-desktop/src/main/

## 窗口拓扑

| 窗口 | 入口与控制 | 隔离与安全基线 |
|---|---|---|
| 首次配置向导 Wizard | `apps/executor-desktop/src/renderer/pages/Wizard.tsx` | 与主窗同 session，仅首跑或强制向导态显示，配置落盘后进入主界面 |
| 主窗（8 视图三模壳） | `apps/executor-desktop/src/renderer/App.tsx` + `ShellContent.tsx` | 经 `window-manager.ts` 统一 `sharedWebPreferences()`（contextIsolation + sandbox + 统一 preload） |
| 独立数字员工会话窗 | `apps/executor-desktop/src/main/employee-window.ts` | 单例独立窗，复用主窗安全基线与同一 preload；入口仅带 `#employee`，会话定位在 `did-finish-load` 后通过 `switch-tab` 深链投递（不将 `sessionId` 拼入 URL） |
| 悬浮快问窗 QuickAsk | `apps/executor-desktop/src/main/quick-ask-window.ts` + `src/renderer/pages/QuickAskOverlay.tsx` | 全局快捷键呼出，支持快速提问、智能错误检测与一键展开回主工作台/员工会话 |
| 独立中台工作台窗（ADR-044） | `apps/executor-desktop/src/main/workbench-window.ts` | **独立 BrowserWindow + 独立 partition `persist:acf-workbench` + 独立极简 preload（`src/preload/workbench.ts`）**，仅加载配置中台 `/workbench` 且拒绝执行器管理通道 |
| 托盘与退出守卫 | `tray.ts` / `tray-employee.ts` / `quit-guard.ts` | online / offline / pending / stopped 四态托盘 + 员工待关注角标 + 活跃运行态退出确认（取消 / 立即退出 / 等待排空后退出） |

## 主窗 8 视图架构（`src/renderer/components/shell/nav.ts` 事实源）

主窗通过 `TAB_ORDER`（决定 Ctrl/⌘+1..8 快捷键顺序）统一编排 **8 个视图**，在界面布局上分为「**顶部 `ModeSwitch` 双主模式**」与「**执行器侧栏 6 个页签**」两层：

### 1. 顶部 `ModeSwitch`（`src/renderer/components/shell/ModeSwitch.tsx`）

| 视图键 | 渲染组件 | 快捷键位 | 职责与核心体验 |
|---|---|---|---|
| `workbench` | `pages/LocalWorkbench.tsx` | Ctrl/⌘+1 | **离线本地 Agent 工作台**：本地/中台混合模型对话、Git Worktree 隔离与 hunk 审查、Shell AST 策略与受限 Plan 退出门、本地 Hooks/MCP 引擎、本地浏览器桥接、本地后台任务追踪、OSC 133 终端块导轨、离线/二进制产物预览（`EmbeddedArtifactPreviewPane.tsx`）、布局预设条（`WorkspaceLayoutPresetBar.tsx`）与本地片段库（`local-snippets-store.ts`） |
| `employee` | `employee/EmployeeModule.tsx` | Ctrl/⌘+8 | **原生数字员工模式（ADR-054 第三模式）**：员工列表与发现/申请、流式会话、待办审批历史与到期倒计时、本地文件/目录一次性受控授权、本地执行链接、任务板编辑、主动简报、通知中心、会话搜索/归档/导出与一键弹出独立员工会话窗 |

### 2. 执行器侧栏 6 个 tab（`SIDEBAR_TAB_ORDER`）

| tab | 渲染组件 | 职责与关键约束 |
|---|---|---|
| `status` | `pages/executor/OverviewPage.tsx` | 执行器总览与在线状态、运行中任务概览与资源健康卡片（在线态由子进程日志推断，非单纯 health 探活） |
| `logs` | `pages/executor/LogsPage.tsx` | 独立实时日志与按日期文件浏览视图（文件轨 + 流式查看窗，与状态总览解耦） |
| `history` | `pages/executor/HistoryPageV2.tsx` | 读 `workDir/meta/*.json` 的任务执行史、增量日志扫描（`log-tail-scan`）与深链定位 |
| `apps` | `pages/executor/AppsPageV2.tsx` | 已部署应用清单：查看状态、启停、查看应用日志、打开目录与危险卸载门（`app-uninstall.ts`） |
| `console` | `pages/AcfConsole.tsx` | **中台操作台**：用户 JWT 管理面、SOP 发布/指派、审批、执行器列表与 `personal-node` 个人工位绑定状态卡片 |
| `config` | `pages/ConfigPage.tsx` → `pages/settings/*` | 分区设置中心（常规/连接与回连模式/外观/模型/Agent 权限/快捷键/存储用量/知识库同步/系统与备份库/Local Doctor/本地文件监听触发器） |

- **壳层布局不变量**：工作台与执行器模式共用侧栏宽度基线（默认 256px、可拖拽 220–340px 并去抖持久化到 `acf-wb-rail-width`；窗宽 `<= 1100px` 自动收折为 56px 图标轨），切模式无横向跳动。
- **渲染层零 Node 权限**：所有系统与本地能力一律经 `src/preload/index.ts` 白名单桥接，并受 `ipc-sender-guard.ts` 与 `path-domain.ts` 保护。

## 中台操作台与个人工位节点（`acf-console/` + `personal-node/`）

- **用户 JWT 通道**：`src/main/acf-console/` 承接中台管理与员工会话 API（含流式 SSE、产物预览/打开、任务板写入、会话搜索与归档、通知已读同步、知识库文件夹同步），Bearer / JWT 原文在错误与日志输出前一律脱敏。
- **个人节点自动绑定**：`src/main/personal-node/` 在用户登录态下基于本机稳定设备指纹自动完成 `POST /api/nodes/register` 注册、周期心跳与下线清理，驱动中台 `node` 模块与桌面员工的本地文件/目录受控授权链路。

## 独立工作台窗口（ADR-044）

将中台 `/workbench` 放入与执行器/本地工作台完全隔离的窗口：

- 独立 partition `persist:acf-workbench`，不共享 defaultSession 的 cookie、cache 与权限闸门。
- 独立 `src/preload/workbench.ts` 仅暴露极简受控桥接（桌面上下文、取消指派、挑选本地文件、近期 Agent 事件），刻意不暴露任何执行器配置、凭据、卸载或更新通道。
- 同源 http(s) 导航白名单拦截非预期跳转，关闭 webview tag。

## 常见改动

- **调整视图或侧栏顺序**：修改 `src/renderer/components/shell/nav.ts` 的 `TAB_ORDER` / `SIDEBAR_TAB_ORDER` 与 `ShellContent.tsx`，并同步更新 `ui-texts` 国际化键（`check:i18n` 会校验零漏键）。
- **新增设置分区**：在 `src/renderer/pages/settings/` 新增 Section 组件并接入 `SettingsNav.tsx` 与 `SettingsPage.tsx`。
- **调整窗口安全基线**：统一改 `src/main/window-manager.ts` 的 `sharedWebPreferences()`，禁止单窗口绕过；改动布局后执行 `make ui-audit TARGET=desktop` 验证几何与层级。

## 相关文档

- [桌面总览](README.md) · [IPC 与安全收敛](ipc-and-security.md)
- [执行器 Agent](agent.md) · [离线本地 Agent](local-agent.md)
- [中台 Workbench 页面](../admin-web/pages-business.md)
