# executor-desktop 应用总览（Electron 桌面执行器与工位客户端）

> 所属: docs/atlas/01-apps/executor-desktop · 最后核对: 2026-12-28 · 对应代码: apps/executor-desktop/src（main/、preload/、renderer/、agent-worker/）

## 一句话定位

executor-desktop（当前版本 **`1.12.5`**）是 AutoCodeFlow 的 **Electron 45 三模桌面客户端与执行器宿主**，统一承载六项核心能力：

1. **执行器内核托管**：以 `ELECTRON_RUN_AS_NODE=1` 拉起 `@vercel/ncc` 打包的 `executor-node` 内核；对 `admin-api` 表现为标准执行器实例（支持 push / pull 回连、协议 v9 与 `bwrap` 姿态上报）。
2. **离线本地 Agent 工作台（`workbench` 模式）**：脱离中台也可在本机项目目录中驱动 Agent 协作，集成 Git Worktree、Shell AST 策略、受限 Plan 退出、本地 Hooks/MCP 引擎、本地浏览器桥接、OSC 133 终端导轨、本地后台任务、离线产物/二进制预览、布局预设与指令片段库。
3. **原生数字员工与个人工位节点（`employee` 模式，ADR-054 第三模式）**：通过 `personal-node`（`src/main/personal-node/`）自动完成设备指纹绑定与心跳保活；在原生员工视图（`src/renderer/employee/`）及独立员工会话窗（`src/main/employee-window.ts`）中直接对话、处理审批、管理任务板、主动简报、流式消息、本地文件/目录一次性受控授权。
4. **执行器 Agent 托管**：中台派发的 SOP 指派由独立 `agent-worker` 子进程与 `src/main/agent/` 领取、规划、GUI/浏览器操作、试跑与机器验收（见 [agent.md](agent.md)）。
5. **中台操作台与独立工作台窗**：用用户 JWT 在桌面端处理 SOP/审批/设备管理（`src/main/acf-console/`），并支持隔离分区加载中台 `/workbench`（`src/main/workbench-window.ts`，ADR-044）与全局悬浮快问窗（`src/renderer/pages/QuickAskOverlay.tsx`）。
6. **工位运维安全套件**：加密便携备份库（`backup-vault.ts`）、Local Doctor 工位 7 维体检（`local-doctor.ts`）、活跃运行态退出守卫（`quit-guard.ts`）与本地文件监听触发器（`local-triggers/file-watch-triggers.ts`）。

主窗 **8 视图架构**（顶部 `ModeSwitch` 2 视图 + 执行器侧栏 6 tab）与多窗口拓扑见 [desktop-surfaces.md](desktop-surfaces.md)。

## 技术栈与版本（摘自 apps/executor-desktop/package.json）

| 类别 | 依赖 | 版本 |
|---|---|---|
| 应用版本 | `executor-desktop` | `1.12.5` |
| 运行时 | electron | `^45.8.2` |
| UI 与样式 | react / react-dom · tailwindcss / @tailwindcss/vite · radix-ui · lucide-react | `^19.3.1` / `^4.3.5` / `^1.9.1` / `^1.94.0` |
| 构建 | electron-builder / vite / vite-plugin-electron / typescript | `^26.18.0` / `^8.4.4` / `^1.2.0` / `^5.9.3` |
| 存储 / 更新 / 日志 / 自启 | electron-store · electron-updater · electron-log · auto-launch | `^12.0.0` / `6.8.11` / `5.4.4` / `5.0.6` |
| 内核打包 | @vercel/ncc / esbuild | `^0.45.1` / `^0.28.2` |

常用命令（`apps/executor-desktop` 下）：
- `npm run dev`（Vite 开发）、`npm run build`（`build:executor` → `build:agent-worker` → `build:main` → `build:renderer`）、`npm run dist:win|mac|linux`；
- `npm run test:main`：共 **144 步**（构建 worker + 编译 selftest + 142 项主进程/协议/个人节点/员工/安全自检）；
- `npm run test:renderer`：共 **67 步**（设计系统守卫 + 渲染层/员工/工作台/终端/备份/触发器/Shell 策略等自检）；
- `npm run test:e2e`（Playwright 冒烟）与仓库根 `make ui-audit TARGET=desktop`（真浏览器 25 维几何审计）。

## 架构（主进程 / 预加载 / 渲染 / 子进程）

```text
┌─ main 进程（src/main/，tsc 编译到 dist/main）───────────────────────────────────┐
│ index.ts           装配 + 单实例锁 + quit-guard 活跃态退出拦截 + 全局快捷键     │
│ config-store.ts    electron-store 12 配置（defaults 补缺 + config-sanitize 消毒）│
│ executor-process   spawn ncc 打包的 executor-node 内核 + 日志推断注册/心跳状态   │
│ personal-node/     个人工位节点：设备指纹、自动注册、心跳与生命周期状态机       │
│ acf-console/       用户 JWT 中台操作台 + 员工会话/流/产物/任务板/本地文件授权   │
│ local-agent/       离线本地 Agent：会话、Git Worktree、Hooks/MCP 引擎、浏览器   │
│                    桥接、Shell AST 策略、受限 Plan 退出、本地后台任务、OSC 133  │
│ local-triggers/    基于 fs.watch 的本地文件监听自动化触发器（防抖/冷却/限流）   │
│ backup-vault.ts    加密便携备份库（scrypt + AES-256-GCM + manifest SHA-256）   │
│ local-doctor.ts    本地工位 7 维环境体检（node/python/git/workDir/sandbox/...） │
│ quit-guard.ts      活跃任务/流/文件触发器未排空时的退出确认与等待排空协调器     │
│ window-manager · workbench-window · employee-window · quick-ask-window · tray   │
│ agent/ + agent-worker 子进程：SOP 指派执行、沙箱、GUI/浏览器感知与机器验收      │
└─────────────────────────────────────────────────────────────────────────────────┘
        ▲ ipcRenderer.invoke（分域白名单 + sender 闸）   │ 单向事件推送
┌─ preload（src/preload/index.ts & workbench.ts）─┐      │ executor:* / switch-tab /
│ contextBridge.exposeInMainWorld('electronAPI')  │◀─────┘ updater:* / employee-stream
└─────────────────────────────────────────────────┘
┌─ renderer（src/renderer/，React 19 + Tailwind 4 + Radix UI）────────────────────┐
│ 顶部 ModeSwitch：workbench（本地工作台） / employee（数字员工，ADR-054 第三模式）│
│ 侧栏 6 tab：status / logs / history / apps / console / config                   │
│ 辅助面：Wizard · QuickAskOverlay · 独立员工会话窗 · 独立中台工作台窗（ADR-044） │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## 核心子系统亮点（核实于源码）

| 能力 | 关键文件 | 说明 |
|---|---|---|
| `personal-node` 自动绑定 | `apps/executor-desktop/src/main/personal-node/` | 跨重启稳定设备指纹生成、登录态自动注册/心跳保活、节点生命周期收敛与中台同步 |
| 原生员工模式与独立窗 | `apps/executor-desktop/src/renderer/employee/`、`src/main/employee-window.ts` | 顶部 `ModeSwitch` 一键切入，支持流式对话、任务板编辑、主动通知、本地文件/目录受控授权与单例独立会话窗 |
| 本地浏览器桥接 | `apps/executor-desktop/src/main/local-agent/local-browser-bridge.ts` | 本地 Agent 受控驱动浏览器检查与页面交互 |
| Hooks / MCP 引擎 | `apps/executor-desktop/src/main/local-agent/local-hooks-engine.ts` | 本地工作台生命周期钩子与外部 MCP 工具接入 |
| Git Worktree 隔离 | `apps/executor-desktop/src/main/local-agent/git-worktree.ts` | 会话级独立 worktree 创建、变更审查、hunk 桥接与检查点回滚 |
| Shell AST 策略与受限 Plan 退出 | `apps/executor-desktop/src/main/local-agent/shell-ast-policy.ts`、`local-plan-exit.ts` | AST 级命令风险判定（区分只读/写/危险命令）与 Plan 模式退出授权门 |
| 本地后台任务与 OSC 133 导轨 | `apps/executor-desktop/src/main/local-agent/job-registry.ts`、`terminal-block-index.ts` | 本地长跑任务注册追踪；解析终端 `OSC 133 A/B/C/D` 标记形成命令块导轨与退出码跳转 |
| 离线产物与二进制预览 | `apps/executor-desktop/src/renderer/components/EmbeddedArtifactPreviewPane.tsx`、`src/renderer/employee/artifact-preview.tsx` | 离线渲染代码、Diff、Markdown 与常见二进制/媒体预览 |
| 加密便携备份库 | `apps/executor-desktop/src/main/backup-vault.ts`、`backup-vault-ipc.ts` | `scrypt` + `AES-256-GCM` + AAD 与条目 SHA-256 双重校验，支持跨机迁移本地配置与状态 |
| Local Doctor & 退出守卫 | `apps/executor-desktop/src/main/local-doctor.ts`、`quit-guard.ts` | 7 维工位环境体检；存在活跃执行/流/触发器时拦截 `before-quit` 提供取消、立即退出或等待排空后退出 |
| 本地文件监听触发器 | `apps/executor-desktop/src/main/local-triggers/file-watch-triggers.ts` | `fs.watch` 路径安全守卫 + 防抖合并 + 冷却抑制 + 小时令牌桶限流 + dry-run 模拟 |
| 布局预设与指令片段库 | `apps/executor-desktop/src/renderer/components/WorkspaceLayoutPresetBar.tsx`、`src/renderer/local-agent/local-snippets-store.ts` | 一键切换工作区多栏布局预设与本地可复用指令片段管理 |

## 内核托管、打包与网络回连

- **内核托管（`executor-process.ts`）**：通过 `apps/executor-desktop/scripts/bundle-executor.sh` 将 `apps/executor-node` 打包为单文件，以 `ELECTRON_RUN_AS_NODE=1` 拉起；在线状态由子进程注册/心跳日志推断，停机走 8s 优雅等待与进程树兜底回收。
- **回连模式（pull mode，ARCH-32/33）**：面向「公网中台 + 内网办公机」场景，打开设置页回连开关后自动向子进程注入 `EXECUTOR_PULL_MODE=true`，由执行器主动长轮询领取任务与控制命令，免去办公机公网入站配置。
- **打包与自更新（`electron-builder.yml`、`updater.ts`）**：支持 Win NSIS（x64/arm64）、macOS dmg、Linux AppImage/deb；更新源优先 `AUTOUPDATE_URL` 泛用源，默认回退 GitHub Releases，启动延迟检查且需用户确认安装。

## 常见改动场景

- **新增设置项**：更新 `config-store.ts` defaults 与类型 → `config-sanitize.ts` 消毒规则 → `ipc-handlers.ts` 校验 → `renderer/pages/settings/` 对应分区；敏感凭据必须走 `token-crypto.ts` 加密与掩码投影。
- **新增 IPC 通道**：在对应分域注册 handler 并配置 `ipc-sender-guard.ts` 白名单 → 在 `preload/index.ts` 暴露；涉及本机路径必须过 `path-domain.ts` 域校验。
- **升级内置执行内核**：执行 `npm run build:executor` 重新打包 `executor-node`；内核行为变更同步 [executor-node](../executor-node/README.md)。

## 相关文档

- [IPC 通道白名单与安全收敛](ipc-and-security.md)
- [窗口与页面（desktop-surfaces）](desktop-surfaces.md) —— 8 视图架构、ModeSwitch、QuickAsk 与独立窗口
- [Agent 子系统（执行器 Agent）](agent.md) · [离线本地 Agent 工作台](local-agent.md)
- [executor-node](../executor-node/README.md) · [三种执行器对比](../executors-comparison.md)
