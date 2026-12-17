# AutoCodeFlow Executor Desktop

> **受众**：桌面执行器的开发者、打包者与运维工程师。
> **状态**：稳定 · **最后核对**：2026-12-17
> 跨平台桌面执行器与个人节点客户端（`1.12.4`，独立发版线 `desktop-v1.12.4`，`AGPL-3.0-only`），基于 Electron 45（内置 Node 24）+ React 19 构建，内嵌 `executor-node`（默认 `:8002`）与独立子进程 `agent-worker`。

## 核心能力与运行架构

- **内嵌执行引擎**：主进程通过 `ELECTRON_RUN_AS_NODE=1` 拉起打包后的 `executor-node`（唯一源码位于 `apps/executor-node/src`，打包产物落盘至 `resources/executor-node/index.js`，切勿手改）与独立 `agent-worker` 子进程。
- **桌面管理与托盘**：常驻系统托盘（在线绿 / 启动中黄 / 离线红）、5 步首次配置向导、实时日志与执行历史、本地已部署应用管理、自动更新横幅（仅生产包启用，`autoDownload=false`，不提供自动降级）。
- **个人节点与业务工作台**：
  - 设备指纹注册（`desk-<32hex>`），凭据 `machineToken` 经 Electron `safeStorage` 加密存储，支持心跳与离线状态同步；
  - 独立业务工作台窗口采用隔离的 `persist:acf-workbench` session partition 与严格 IPC 白名单，不向工作台暴露执行器凭据，内置原生 `AcfConsole` 员工会话面板；
  - 只读本地文件访问采用操作系统原生文件选择器 + 二次确认 + 服务端票据状态机与审计留痕；
  - 个人节点派发严格隔离（跨用户钉定返回 403，且不参与机队 / 广播派发）。
- **跨平台 GUI 驱动实况**：
  - **Windows**：PowerShell / Win32 驱动（Beta，含应用白名单与前台窗口校验）；
  - **Linux**：X11 / Xvfb 驱动（依赖 `xdotool` + `ffmpeg`；Wayland 与 GNOME XWayland 环境下不上报 `gui` 能力）；
  - **macOS**：暂未提供 GUI 驱动（支持脚本执行、文件系统、HTTP 与可选浏览器自动化）。
- **运行时按需下载实况**：已实现 SHA-256 校验、原子落盘与冷却退避，zip 解压器待补齐，因此当前正式发布包仍内置 Playwright Chromium。
- **Python 多版本支持（uv）**：声明 `runtimeVersion` 的 Python 任务按「设置 `uvPath` → 安装包自带 `resources/uv/` → 环境变量 `UV_BIN` → 系统 `PATH`」顺序解析 `uv` 并管理 `<userData>/interpreters` 缓存池（Python 3.7 需离线预填）；不声明版本的任务在宿主已有可用 Python 时直接运行。

## 首次使用与运行配置

### 安装向导与托盘管理

1. 首次启动进入 5 步配置向导，填写 `Admin API` 地址、执行器名称、监听端口、对外可达地址与共享令牌（Token）；
2. 完成配置后自动启动内嵌执行器并注册至控制面；托盘图标以颜色区分状态（在线绿 / 启动中黄 / 离线红）；
3. 右键托盘可启停执行器、打开状态与日志主窗、打开业务工作台或切换开机自启（开机自启开关即时写入系统项）。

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
- **不支持自动降级**：需要回退上一版本时，按 [部署指南](../../docs/deployment.md) 的桌面回退步骤下载旧版本安装包覆盖安装（配置位于 Electron `userData` 目录，覆盖安装不丢配置）。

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
| macOS `.dmg` | **240 MiB** | 基于 `desktop-v1.12.3` / `desktop-v1.12.4` 发布产物实测校准；待 Playwright 按需下载落地后再同步收紧 |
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
│   ├── main/                 # 主进程（托盘、窗口、执行器/worker 生命周期、个人节点、工作台、本地文件授权、自动更新）
│   ├── preload/              # contextBridge 最小白名单预加载脚本
│   ├── renderer/             # React 19 管理界面（向导、状态、历史、应用、配置、本地 Agent）
│   └── agent-worker/         # 独立子进程 Agent 运行时（含 GUI / 浏览器驱动）
├── resources/executor-node/  # ncc 打包产物（由 npm run build:executor 生成）
├── assets/                   # 应用与托盘图标（由 npm run brand:build 生成）
├── scripts/                  # 打包与校验脚本
└── e2e/                      # Electron Playwright 测试与 UI 几何巡检脚本
```

## 测试与 UI 巡检

```bash
npm run test:main      # 主进程纯函数与模块自测（含个人节点、工作台、本地文件访问、运行时下载器等）
npm run test:renderer  # 渲染层守卫（无障碍、IPC 接线、安全姿态与本地 Agent UI）
npm run test:e2e       # Playwright _electron 冒烟测试
npm run lint           # main / renderer / worker 三端 ESLint
```

真实 Electron 窗口几何巡检（产物仅落本地 `e2e/` 隐藏目录，不入库）：

```bash
npm run audit:ui       # 触控目标、文本裁切、对比度规则体检
npm run audit:metrics  # 内容覆盖率、字阶与对齐网格指标
npm run audit:deep     # 多分辨率/多语言/缩放下的挤压与溢出深度扫描
```

## 注意事项

- **共享密钥**：向导中的 Token 需与 `admin-api` 的 `EXECUTOR_SECRET` 保持一致（兼容旧变量 `EXECUTOR_SHARED_TOKEN`）。
- **对外地址**：Push 模式下需填写可被 `admin-api` 访问的本机内网 `IP:端口`，不要填 `0.0.0.0` 或 `127.0.0.1`。
- **平台差异**：Windows 不支持 `SIGTERM`，主进程通过执行器 `/api/shutdown` 触发排空；macOS 非签名 DMG 首次启动需右键选择「打开」。

## 相关文档

- [Node.js 执行器（executor-node）](../executor-node/README.md)
- [部署指南（含桌面回退路径）](../../docs/deployment.md)
- [安装包瘦身计划](../../docs/plan/desktop-package-slimming.md)
- [品牌资产规范](../../design-system/brand/README.md)
