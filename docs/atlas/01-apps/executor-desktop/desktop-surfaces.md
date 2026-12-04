# 桌面端窗口与页面（渲染面：6 tab + 独立工作台窗口 + 中台操作台）

> 所属: docs/atlas/01-apps/executor-desktop · 最后核对: 2026-12-04 · 对应代码: `apps/executor-desktop/src/renderer/`

## 窗口拓扑

| 窗口 | 入口 | 隔离 |
|---|---|---|
| 首次配置向导 Wizard | `pages/Wizard.tsx`（935 行） | 与主窗同 session，仅首跑显示（配置写入后转仪表盘） |
| 主窗 | `App.tsx`（418 行）+ 6 个 tab | `sharedWebPreferences()`，`window-manager.ts` 统一 |
| 独立工作台窗口 | `workbench-window.ts`（353 行，ADR-044） | **独立 BrowserWindow + 独立 partition `persist:acf-workbench` + 独立 preload** |
| 托盘菜单 | `tray.ts` / `tray-texts.ts` / `tray-stop-gate.ts` | online / offline / pending / stopped 四态 |

## 主窗 6 个 tab（`App.tsx` 的 TAB 常量，顺序即事实源）

| tab | 页面 | 行数 | 职责与关键约束 |
|---|---|---|---|
| `status` | `pages/StatusWindow.tsx` | 1323 | 执行器在线状态 + 实时日志流 + 运行中任务 chip（`RunningTaskChip.tsx`）；状态由子进程日志推断，**不是** health 探针的存活信号 |
| `workbench` | `pages/LocalWorkbench.tsx` | 317 | 离线本地 Agent 工作台（会话/步骤/审批/撤销），见 [local-agent.md](local-agent.md) |
| `history` | `pages/HistoryPage.tsx` | 1203 | 读 `workDir/meta/*.json` 的任务史；日志只读增量扫描（`log-tail-scan` / `log-incremental`），不整文件重读 |
| `apps` | `pages/AppsPage.tsx` | 1283 | 已部署应用：列出/启停/卸载/打开目录/看日志；卸载走 `app-uninstall.ts` 的危险动作门 |
| `console` | `pages/AcfConsole.tsx` | 435 | 中台操作台（用户 JWT 管理面，见下） |
| `config` | `pages/ConfigPage.tsx` | 1720 | 全部设置；含 Agent 权限矩阵（`config/AgentPermissionMatrix.tsx`）与本地模型区（`config/LocalModelSection.tsx`）、配置搜索（`ConfigSearchBox.tsx`） |

- tab 选择按 key 存 localStorage（不是位次），旧值无损；`←/→` 循环导航与 roving tabindex 共用同一 TAB 常量。
- 单实例锁 + `before-quit` 等子进程退出后才 quit；`switch-tab` 是主进程 → 渲染层的单向通道（托盘跳转用）。
- 渲染层拿不到 Node：只能经 `preload/index.ts`（1447 行）暴露的 `window.electronAPI`。

## 中台操作台（`acf-console/` + `renderer/acf-console/`）

给业务人员在**桌面端**做中台管理动作，用**用户 JWT**（不是执行器 token）：

- 主进程侧 `acf-console/`：`client.ts`（薄 HTTP 客户端，只做 URL 归一/Bearer/信封拆封/401 刷新一次/超时归一，不持状态）、`auth.ts`（JWT 登录态）、`operations.ts`（12 个操作门面）、`ipc.ts`（15 个 `acfConsole:*` 通道，独立 sender 闸）。
- 操作面：`listPendingApprovals` / `decideApproval` / `listSopDrafts` / `publishSop` / `assignSop` / `listExecutors` / `listProjects` / `getSystemConfig` / `registerForUser` / `listMyExecutors` / `requestBinding` / `testConnection`。
- 渲染侧 `renderer/acf-console/`：`api.ts`（桥调用）、`view-model.ts`、`texts-gate.ts`（文案门控 selftest）。
- **错误串一律 sanitize**：Bearer / JWT 原文永不出现在 UI 与日志里。

## 独立工作台窗口（ADR-044 阶段 A）

把「业务人员的中台 Workbench 页面」装进一个**与执行器四页隔离**的窗口：

- 独立 partition ⇒ 不共享 defaultSession 的 cache / cookie / localStorage / 权限闸门。
- 独立 preload（`preload/workbench.ts`，40 行）：只暴露 `workbench:getDesktopContext` / `cancelAgentAssignment` / `pickLocalFiles` / `getRecentAgentEvents` 四个 invoke + `workbench:agentEvent` 单向事件。执行器配置 / 凭据 / 子进程 / 卸载 / 更新通道**刻意不暴露**。
- 只 `loadURL` 配置里的中台地址 + `/workbench`；导航守卫同源 http(s) 白名单，`javascript:` / `file:` / 任意 host 一律拒绝；webview tag 全局关闭。
- 反方向同样封闭：工作台窗口即使发执行器通道，既有 handler 的 sender 策略也会拒绝。

## 常见改动

- **加 tab**：`App.tsx` 的 TAB 常量 + `preload/index.ts` 对应的数据通道 + i18n（`ui-texts.ts` / `i18n.ts`，`i18n-keys-wiring.selftest.ts` 会拦漏键）；新页面不得直接 `require('fs')`。
- **加中台操作**：`acf-console/operations.ts` 加门面 → `acf-console/ipc.ts` 注册 `acfConsole:*` → `renderer/acf-console/api.ts` 加桥 → 文案门 selftest。
- **动窗口安全基线**：只改 `window-manager.ts` 的 `sharedWebPreferences()`，禁止在单个窗口里自定义 webPreferences 绕过。
- 通道白名单与入参防线见 [ipc-and-security.md](ipc-and-security.md)。

## 相关文档

- [桌面总览](README.md) · [执行器 Agent](agent.md) · [离线本地 Agent](local-agent.md)
- [中台 Workbench 页面](../../01-apps/admin-web/pages-business.md)
