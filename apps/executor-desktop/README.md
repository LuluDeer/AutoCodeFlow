# AutoCodeFlow Executor Desktop

> **受众**：桌面执行器的开发者、打包者与运维工程师。
> **状态**：稳定 · **最后核对**：2026-12-28
> 跨平台桌面执行器、本地 AI 工作台与个人节点客户端（`1.12.5`，独立发版线 `desktop-v1.12.5`，`AGPL-3.0-only`），基于 Electron 45（内置 Node 24）+ React 19 构建，内嵌 `executor-node`（默认 `:8002`）与独立子进程 `agent-worker`。

## 三模式架构与核心能力

桌面端统一收敛为 **3 种核心模式 / 8 个快捷切换视图**，同时在主进程承载本地执行引擎与零外泄安全工作站能力：

### 三模式与视图切分

| 模式 | 视图标识 | 说明 |
| --- | --- | --- |
| 本地 AI 工作台 | `workbench` | 面向本地工程研发、多会话调试、工作区工具与离线演练的桌面 AI 工作台 |
| 数字员工个人节点 | `employee` | 个人节点常驻连接与原生 `AcfConsole` 数字员工会话面板，支持离线草稿/发件箱、审批聚焦、工作排期、会话归档与跨会话检索 |
| 执行器管理（6 视图） | `status` · `logs` · `history` · `apps` · `console` · `config` | 依次承载运行状态概览、实时增量日志、执行历史、本地已部署应用管理、内嵌控制台与运行配置 |

### 本地工程与安全工作站能力

- **内嵌执行引擎与托盘管理**：主进程通过 `ELECTRON_RUN_AS_NODE=1` 拉起打包后的 `executor-node`（唯一源码位于 `apps/executor-node/src`，打包产物落盘至 `resources/executor-node/index.js`，切勿手改）与独立 `agent-worker` 子进程；系统托盘三态指示（在线绿 / 启动中黄 / 离线红），支持 5 步首次配置向导与开机自启。
- **个人节点与本地只读授权**：
  - 设备指纹注册（`desk-<32hex>`），凭据 `machineToken` 经 Electron `safeStorage` 加密存储，支持心跳与离线状态同步，个人节点派发严格按用户隔离（跨用户钉定返回 403，且不参与机队/广播派发）；
  - 独立业务工作台窗口采用隔离的 `persist:acf-workbench` session partition 与严格 IPC 白名单，不向工作台暴露执行器凭据；
  - 目录级与文件级只读本地授权遵循 [ADR-056](../../docs/adr/adr-056-client-employee-directory-access.md)，采用操作系统原生选择器 + 二次确认 + 服务端票据状态机与审计留痕。
- **本地安全护栏与工程工具**：
  - **本地浏览器桥接**（`src/main/local-agent/local-browser-bridge.ts`）：受限 `localhost` 与显式白名单策略，阻断私网/云元数据 SSRF；
  - **声明式 Hooks 与本地 MCP 检视**（`src/main/local-agent/local-hooks-engine.ts`）：支持 `.acf/hooks.json` 声明式规则引擎（零任意 shell 执行）及工作区 `.acf/mcp.json` / `.mcp.json` 只读脱敏检视；
  - **Git Worktree 与检查点**（`src/main/local-agent/git-worktree.ts`、`src/main/local-agent/git-checkpoint.ts`）：支持独立工作树隔离切换与变更回退；
  - **Shell AST 只读策略、CWD 哨兵与 Plan 收窄**（`src/main/local-agent/shell-ast-policy.ts`、`src/main/local-agent/local-plan-exit.ts`）：解析命令 AST 拦截非只读操作与越界工作目录，并在结构化 Plan 退出时收窄执行授权；
  - **后台任务、终端时间轨与流式续传**（`src/main/local-agent/job-registry.ts`）：本地后台任务注册表、OSC 133 终端命令块时间轨与流式 SSE 断线续传；
  - **离线零外泄预览与加密备份库**（`src/main/backup-vault.ts`）：本地解析预览图片 / CSV / PDF / DOCX / XLSX（内容不经云端中转），支持 AES-256-GCM 加密 `.acfvault` 配置与会话备份导出/导入；
  - **7 维 Local Doctor 与 Quit Guard**（`src/main/local-doctor.ts`、`src/main/quit-guard.ts`）：一键体检 Node 运行时、Python 运行时、Git CLI、工作目录、沙箱就绪、控制面配置与执行器健康；退出时检测在途执行、活动流、挂起任务与文件触发器并支持等待排空或强制退出；
  - **触发器、效率工具与全局呼出**：本地文件监听触发器（`src/main/local-triggers/file-watch-triggers.ts`）、工作区布局预设、离线提示词片段库与 Quick Ask 全局浮窗（`src/main/quick-ask-window.ts`）。
- **跨平台 GUI 驱动实况**：
  - **Windows**：PowerShell / Win32 驱动（Beta，含应用白名单与前台窗口校验）；
  - **Linux**：X11 / Xvfb 驱动（依赖 `xdotool` + `ffmpeg`；Wayland 与 GNOME XWayland 环境下不上报 `gui` 能力）；
  - **macOS**：暂未提供 GUI 驱动（支持脚本执行、文件系统、HTTP 与可选浏览器自动化）。
- **运行时按需下载实况**：`src/main/runtime-archive.ts` 与 `src/main/runtime-provisioner.ts` 已完成 zip 归档解压内核（含路径穿越防护、压缩比与体积上限、CRC32 / SHA-256 校验）与原子换入，目前待补齐的是清单侧逐文件 SHA-256 与 CDN 分发粒度，因此当前正式安装包仍内置 Playwright Chromium。
- **Python 多版本支持（uv）**：声明 `runtimeVersion` 的 Python 任务按「设置 `uvPath` → 安装包自带 `resources/uv/` → 环境变量 `UV_BIN` → 系统 `PATH`」顺序解析 `uv` 并管理 `<userData>/interpreters` 缓存池（Python 3.7 需离线预填）；不声明版本的任务在宿主已有可用 Python 时直接运行。

## 首次使用与运行配置

### 安装向导与托盘管理

1. 首次启动进入 5 步配置向导，填写 `Admin API` 地址、执行器名称、监听端口、对外可达地址与共享令牌（Token）；
2. 完成配置后自动启动内嵌执行器并注册至控制面；托盘图标以颜色区分状态（在线绿 / 启动中黄 / 离线红）；
3. 右键托盘可启停执行器、切换主窗视图、打开业务工作台或切换开机自启（开机自启开关即时写入系统项）。

### Python 运行环境配置（设置 → Python 运行环境）

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `uvPath` | 空 | 自定义 `uv` 可执行路径；留空时按自带 → `UV_BIN` → `PATH` 自动解析 |
| `uvPythonInstallDir` | 空 | 解释器缓存目录；留空时使用 `<userData>/interpreters`（避免无写权限的安装目录） |
| `uvPythonInstallMirror` | 空 | 内网 Python 解释器镜像源；纯内网环境需配置或离线预填 |
| `interpreterDownloadTimeoutMs` | `0` | 单个解释器下载超时毫秒数（`0` 使用执行器默认） |
| `pypiRegistryUrl` | 空 | 私有 PyPI 索引地址（依赖安装使用，不得内嵌凭据） |

### 自动更新策略

仅生产打包态（`app.isPackaged`）启用自动更新，启动延迟 30 秒检查且失败静默：

- **双源解析**：优先读取 `AUTOUPDATE_URL`（generic feed），未配置时回落 GitHub Releases；
- **显式确认下载**：默认 `autoDownload=false`，发现新版本仅在状态页顶部提示横幅，由用户手动触发下载与重启安装；
- **不做自动降级**：需要回退上一版本时，按 [部署指南](../../docs/deployment.md) 的桌面回退步骤下载旧版本安装包覆盖安装（配置位于 Electron `userData` 目录，覆盖安装不丢配置）。

## 快速开始

### 本地开发

```bash
cd apps/executor-desktop
npm install

# 首次开发前必须先打包内嵌 executor-node 与 agent-worker
npm run build:executor
npm run build:agent-worker

# 启动开发模式
npm run dev
```

### 打包安装包

```bash
npm run dist         # 全平台构建（输出至 dist-electron/）
npm run dist:win     # Windows .exe (NSIS)
npm run dist:mac     # macOS .dmg
npm run dist:linux   # Linux .AppImage
```

本地构建默认不强制随包打入 `uv`；正式发布流水线固定要求携带 `uv`：

```bash
# 本地按需携带 uv（失败仅告警）；正式发布必须带 ACF_UV_REQUIRED=1
ACF_BUNDLE_UV=1 npm run build:executor
ACF_BUNDLE_UV=1 ACF_UV_REQUIRED=1 npm run build:executor
```

> Windows 本机打包请使用 Git Bash 执行 `scripts/bundle-executor.sh`，避免 WindowsApps 的 WSL `bash` shim 丢失 PowerShell 环境变量。

## 安装包体积闸

安装产物的实际字节数由 [`scripts/check-desktop-installer-size.mjs`](../../scripts/check-desktop-installer-size.mjs) 守护，与 `.github/workflows/release-desktop.yml` 保持同步：

```bash
# 出包后检查；越界返回退出码 1 并打印前 10 大条目
node ../../scripts/check-desktop-installer-size.mjs --dir dist-electron

# 运行 15 条守卫自测（根包快捷命令：npm run check:desktop-installer-size:selftest）
node ../../scripts/check-desktop-installer-size.mjs --selftest

# 临时覆写阈值（单位 MiB）或仅记录不判红
DESKTOP_INSTALLER_MAX_MIB=200 node ../../scripts/check-desktop-installer-size.mjs --dir dist-electron
node ../../scripts/check-desktop-installer-size.mjs --dir dist-electron --max-mb 200
node ../../scripts/check-desktop-installer-size.mjs --dir dist-electron --no-enforce
```

| 产物类型 | 当前上限 | 说明 |
| --- | --- | --- |
| macOS `.dmg` | **240 MiB** | 基于 `desktop-v1.12.5` 发布产物实测校准；待 Playwright 清单分发粒度补齐后再同步收紧 |
| Windows `.exe` / Linux `.AppImage` / `.deb` / `.zip` | 暂未设限（只记录） | 当前仅采集并输出字节基线，不触发门禁判红 |

规则要点：

- 单位固定为 **MiB（1024²）**，判定按整数字节比较；目录不存在或为空产物目录一律返回退出码 1。
- 阈值优先级为 `--max-mb <n>` > `$DESKTOP_INSTALLER_MAX_MIB` > 脚本内置常量，非法数值直接报错退出，不静默回退默认值。
- 仅记录不阻断须显式传 `--no-enforce`；发布流水线先以 `--no-enforce` 打印基线，再执行硬闸拦截。
- 体积优化手段见 [desktop-package-slimming.md](../../docs/plan/desktop-package-slimming.md)，**不要靠调高阈值绕过体积闸**。

## 安全姿态与配置边界

- **进程隔离**：渲染进程强制 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，仅经 `contextBridge` 白名单通道通信；所有窗口挂载 `will-navigate`、`setWindowOpenHandler` 与 `will-attach-webview` 导航守卫，且 `renderer/index.html` 内置严格 CSP（`script-src 'self'`、`object-src 'none'`、`base-uri 'none'`）。
- **凭据加密**：执行器令牌与个人节点 `machineToken` 使用 Electron `safeStorage` 加密落盘，IPC 读接口仅返回掩码，不向渲染层泄露明文；OS keyring 不可用时降级明文并记录告警。
- **路径与输入边界**：渲染层传入日志/文件路径须经 `realpath` 归并校验并限制在允许目录内；设置页数值项统一走边界钳制与主进程保存前消毒，清空回落默认值。
- **图标资产**：应用图标（狐狸）与三态托盘图标（六边形）由仓库根 `npm run brand:build` 自动生成至 `assets/`，切勿手绘修改，细节见 [design-system/brand/README.md](../../design-system/brand/README.md)。

## 目录结构

```text
apps/executor-desktop/
├── src/
│   ├── main/                 # 主进程（托盘、窗口、执行器/worker 生命周期、个人节点、本地工作台引擎、备份库、Local Doctor、退出守卫、文件触发器、自动更新）
│   ├── preload/              # contextBridge 最小白名单预加载脚本
│   ├── renderer/             # React 19 三模式界面（工作台、数字员工节点、执行器 6 视图与向导）
│   └── agent-worker/         # 独立子进程 Agent 运行时（含 GUI / 浏览器驱动）
├── resources/executor-node/  # ncc 打包产物（由 npm run build:executor 生成）
├── assets/                   # 应用与托盘图标（由 npm run brand:build 生成）
├── scripts/                  # 打包、i18n 与设计系统校验脚本
└── e2e/                      # Electron Playwright 测试与 UI 几何/视觉巡检脚本
```

## 测试与 UI 巡检

```bash
npm run test:main              # 主进程纯函数与模块自测（含个人节点、工作台、本地授权、归档解压与下载器等）
npm run test:renderer          # 渲染层守卫（无障碍、IPC 接线、安全姿态、本地工作台与数字员工 UI）
npm run test:desktop-upgrades  # 主进程打包与升级兼容链路自测
npm run test:e2e               # Playwright _electron 冒烟测试
npm run check:i18n             # 桌面端中英文文案键位与占位符一致性守卫
npm run check:ui-design-system # UI 设计系统令牌与组件守卫
npm run lint                   # main / renderer / worker 三端 ESLint
```

真实窗口几何与视觉巡检（本地产物不入库）：

```bash
npm run audit:ui       # 触控目标、文本裁切、对比度规则体检
npm run audit:visual   # 多尺寸全页视觉与越界巡检
npm run audit:metrics  # 内容覆盖率、字阶与对齐网格指标
npm run audit:deep     # 多分辨率/多语言/缩放下的挤压与溢出深度扫描

# 仓库根目录运行跨端统一 25 维前端几何与视觉审计探针
make ui-audit TARGET=desktop
```

## 注意事项

- **共享密钥**：向导中的 Token 需与 `admin-api` 的 `EXECUTOR_SECRET` 保持一致（兼容旧变量 `EXECUTOR_SHARED_TOKEN`）。
- **对外地址**：Push 模式下需填写可被 `admin-api` 访问的本机内网 `IP:端口`，不要填 `0.0.0.0` 或 `127.0.0.1`。
- **平台差异**：Windows 不支持 `SIGTERM`，主进程通过执行器 `/api/shutdown` 触发排空；macOS 非签名 DMG 首次启动需右键选择「打开」。

## 相关文档

- [Node.js 执行器（executor-node）](../executor-node/README.md)
- [部署指南（含桌面回退路径）](../../docs/deployment.md)
- [目录级只读本地授权决策（ADR-056）](../../docs/adr/adr-056-client-employee-directory-access.md)
- [安装包瘦身计划](../../docs/plan/desktop-package-slimming.md)
- [品牌资产规范](../../design-system/brand/README.md)
