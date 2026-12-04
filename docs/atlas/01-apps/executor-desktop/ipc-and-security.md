# executor-desktop IPC 通道白名单与安全收敛
> 所属: docs/atlas/01-apps/executor-desktop · 最后核对: 2026-12-04 · 对应代码: src/main/ipc-handlers.ts、src/main/local-agent/ipc.ts、src/main/acf-console/ipc.ts、src/main/workbench-ipc.ts、src/preload/{index,workbench}.ts、src/main/window-manager.ts、src/main/token-crypto.ts、src/main/path-domain.ts

## 渲染层隔离基线（window-manager.ts `sharedWebPreferences()`）

主窗与向导共用同一份 `webPreferences`（BUG-12 收敛为单一来源）；独立工作台窗口（ADR-044）在此基础上额外换 **独立 partition + 独立 preload**：

```ts
{ preload: PRELOAD_PATH, contextIsolation: true, nodeIntegration: false, devTools: true }
```

- `contextIsolation: true` + `nodeIntegration: false`：渲染层拿不到 Node 能力，只能经 preload 暴露的 `window.electronAPI` 调用；Electron ≥20 sandbox 默认开启，preload 也无法整包引入 Node 模块。
- `devTools` 保留：桌面工具用户需要自诊；渲染层从不接触机密（见下），故不构成安全边界。
- 页面加载：生产 `loadFile(dist/renderer/index.html, {hash})`，dev 走 `VITE_DEV_SERVER_URL` hash 路由。

## IPC 通道分区（四段，合计 93 个 handle + 1 个 on）

通道不再集中在一个文件：按「谁的窗口、谁的权限」拆成四段，每段有**独立的 sender 闸**，互不代管。

| 段 | 源文件 | 通道数 | 前缀 | 谁能发 |
|---|---|---|---|---|
| 主窗/向导 | `main/ipc-handlers.ts`（2134 行，size-caps 棘轮文件，只减不增） | 46 handle + 1 on | `config:*` `executor:*` `history:*` `log:*` `logs:*` `apps:*` `autolaunch:*` `updater:*` `diagnostics:*` `agent:get-status` `window:*` `theme:*` `network:*` `clipboard:*` | 主窗 / 向导（renderer file: 或 Vite dev server） |
| 本地 Agent 工作台 | `main/local-agent/ipc.ts` | 28 handle | `localAgent:*` + 广播 `localAgent:event` | 主窗 workbench tab |
| 中台操作台 | `main/acf-console/ipc.ts` | 15 handle | `acfConsole:*` | 主窗 console tab |
| 独立工作台窗口 | `main/workbench-ipc.ts` | 4 handle | `workbench:getDesktopContext` `cancelAgentAssignment` `pickLocalFiles` `getRecentAgentEvents` + 事件 `workbench:agentEvent` | **仅** `persist:acf-workbench` partition 的窗口 |

主窗段的通道（按功能归组，具体入参防线见源文件逐个 handler）：

| 功能 | 通道 |
|---|---|
| 配置 | `config:get` `config:save` `config:save-and-close-wizard` `config:test-connection` `config:check-port` `config:open-wizard` `config:export` `config:import` `config:python-env-status` `config:test-interpreter-source` |
| 执行器 | `executor:start` `executor:stop` `executor:status` `agent:get-status` |
| 历史与日志 | `history:get` `history:clear` `history:export-log` `history:open-log-folder` `history:reveal-log` `log:read` `log:list-files` `log:open-file` `logs:getToday` |
| 应用 | `apps:list` `apps:log:read` `apps:open-folder` `apps:running` `apps:start` `apps:stop` `apps:uninstall` |
| 诊断 | `diagnostics:export` `diagnostics:health-panel` |
| 更新 | `updater:check` `updater:download` `updater:cancel-download` `updater:install` |
| 窗口与系统 | `window:minimize` `window:close` `window:toggle-maximize` `window:get-state` `autolaunch:get` `autolaunch:set` `network:local-ips` `theme:boot-snapshot` `clipboard:write-text` |

主进程 → 渲染层单向推送（`webContents.send`）：`executor:log-line`、`executor:status-change`、`switch-tab`、`updater:available`、`updater:downloaded`、`updater:error`（通道名常量 `UPDATE_EVENTS` 在 updater.ts）；本地 Agent 另有 `localAgent:event`，工作台窗口另有 `workbench:agentEvent`。

```text
renderer ──invoke('log:read', executionId)──▶ ipcMain
                                               │ ① isValidExecutionId（防 ../）
                                               │ ② checkPathWithinDomains(路径, 允许域)
                                               ▼
   允许域 = [workDir/logs, workDir/apps, userData/logs]（getAllowedLogDomains()）
```

## 凭据处理（token-crypto.ts + config-store.ts，SEC-NEW-1 / ADR-012）

1. **落盘加密**：`executorToken` 经 Electron `safeStorage` 加密，存为 `enc:ss:<base64>` 信封；启动时 `migratePlaintextToken()` 对旧明文一次性就地加密（原子替换，无双字段兼容窗口）。safeStorage 不可用时按 ADR-012 降级为保留明文 + 一次性告警（绝不丢弃可用凭据）。
2. **IPC 不回传明文**：`getAllMasked()` 把 token 换成 `******`；渲染层保存时若回传掩码或空串（语义为"清除"），config-store 映射为"保持原值"，明文/密文永远只在主进程内存与磁盘之间流转。
3. **唯一明文消费点**：`executor-process.ts resolveToken()` 解密后注入内核子进程 env（`EXECUTOR_SHARED_TOKEN`）——这是整个应用唯一需要明文的地方。
4. 加解密逻辑为纯 Node + 注入式 safeStorage 适配器，可在无 Electron 环境跑 selftest（`npm run test:main` 的 token-crypto.selftest.js）。

## 文件访问域（path-domain.ts，R13）

- `isValidExecutionId()`：渲染层提供的 executionId 必须匹配 `^[A-Za-z0-9_-]+$`（与 admin-api 心跳消毒同规则），从源头杜绝 `../`。
- `checkPathWithinDomains()`：resolve 后校验目标必须落在允许域内（真实 resolve 对抗 symlink/相对路径）。
- `hasAllowedLogExtension()`：`log:open-file` 只放行 `.log/.txt`，防止 `shell.openPath` 在 Windows 上执行任意脚本。

## 安全事件面小结

| 攻击面 | 收敛手段 |
|---|---|
| 渲染层 RCE → Node | contextIsolation + nodeIntegration:false + sandbox 默认 |
| token 经 IPC 泄露 | 掩码返回 + 保存哨兵值语义 + safeStorage 落盘加密 |
| 任意文件读/执行 | executionId 白名单 + 路径域校验 + 扩展名白名单 |
| 配置注入（store 深抛） | `isPlainConfig` 平面对象校验 |
| 内核 env 泄露到渲染层 | env 只在主进程构造（executor-process.ts），渲染层拿到的永远是掩码 |
| 第二实例抢占 | `requestSingleInstanceLock`，二次启动仅聚焦已有窗口 |
| 工作台窗口越权发执行器通道 | 独立 partition + 独立 preload（根本没 expose）+ 既有 handler 的 sender 策略拒绝 |
| 批量危险动作（卸载/清理） | `destructive-actions.ts` 统一拦截点 + `lifecycle-mutex.ts` 防重入 |

## 常见改动场景

- **加一个只读通道**：handler 内先做入参白名单，再走 `checkPathWithinDomains`；preload 只加透传，不拼路径。
- **加一个敏感设置**：先在 config-store 定义掩码语义（参照 `TOKEN_MASKS`），再接 UI；禁止把敏感值放 `executor:status` 等已有载荷。
- **改窗口形态**：新增窗口必须复用 `sharedWebPreferences()`，不得单独传宽松 webPreferences。

## 相关文档

- [executor-desktop 总览](README.md) —— 架构/打包/更新
- [executor-node](../executor-node/README.md) —— 被托管内核（token 由其消费）
- [安全模型](../../04-flows/security-model.md) —— 全平台认证与信任链
- [admin-api executor 模块](../admin-api/modules/executor.md) —— 注册/令牌轮换的服务端视角
