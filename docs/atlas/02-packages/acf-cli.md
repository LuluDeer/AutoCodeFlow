# acf-cli — 命令行工具

> 所属: docs/atlas/02-packages · 最后核对: 2026-12-28 · 对应代码: packages/acf-cli

## 职责

`acf` 是 AutoCodeFlow 的命令行管理与自动化运维入口（npm 包 `@autocodeflow/cli`，当前版本 **`2.8.0`**，bin `acf`）：面向运维、SRE 与开发者在终端及 CI/CD 中管理任务、执行、应用、执行器、数字员工、编排图、事故作战室、MCP Hub、多员工圆桌、治理策略、值班交接与诊断体检。**它只是 `admin-api` REST 与 SSE 的客户端**，不含调度或执行逻辑。

依赖（`packages/acf-cli/package.json` 核实）：`commander 15.1.0`、`axios ^1.21.1`、`conf ^15.1.0`、`chalk ^6.0.0`、`cli-table3 0.6.5`、`ora ^10.0.0`；engines `node>=22.12.0`（ESM）。测试 Vitest（根目录 `npm run test:cli`）。

## 目录结构与关键文件

```text
packages/acf-cli/
├── package.json          bin: acf → dist/index.js（v2.8.0）
├── src/
│   ├── index.ts          program 装配：全局选项、preAction、全量命令组、根级 --version 处理与退出码映射
│   ├── client.ts         axios 实例：Bearer 头、401 单飞刷新、信封拆包、formatApiError
│   ├── config.ts         conf 持久存储（0600）、多环境 profile、env 覆盖、URL userinfo 脱敏
│   ├── commands/         49 个命令文件（覆盖 38 个命令域，含 tasks/apps/executors/employee/orch/
│   │                     incident/pack/chaos/mcp-hub/roundtable/doctor/trace/shift/drift/profile 等）
│   ├── args.ts · help.ts · error-code.ts · redact.ts · sse.ts · ui.ts · view/
│   └── __tests__/        37 个 *.test.ts（客户端、命令面、安全、交互一致性、守卫与发版元数据）
```

## 命令域总览（38 节 / 145 个子命令 / 161 个叶子动作）

全量命令树由 `scripts/check-cli-doc.mjs` 与源码强对账（**38 节 / 145 个子命令** = 142 个 `.command(` + 3 个根级命令，展开完整可调用叶子共 **161 个动作**）。逐命令参数与示例以单一事实源 [CLI 命令地图](../05-interfaces/cli.md) 为准，此处按能力域归类：

| 能力域 | 代表命令组 | 覆盖能力 |
|---|---|---|
| 身份、配置与多环境 | `login` / `whoami` / `logout`、`config`、`profile`、`completion`、`apikey` | 交互/非交互登录与 TOTP、0600 配置、多环境命名 profile、Shell 补全、`acf_` API Key 生命周期 |
| 任务与执行核心 | `task`（23）、`exec`（含 `tail` / `watch`）、`artifact`、`template`、`run`、`replay` | 任务 CRUD/触发/等待/版本 diff/回滚/导入导出/批量/Webhook/本地 lint、SSE 实时日志、产物下载、无头 CI 运行与回放校验 |
| 应用、执行器与互斥组 | `app`（14）、`deploy`、`executor`、`mutex` | 应用发版/灰度/全量升级/回滚拆分、部署启停、执行器 token 轮换与下线、设备/全局互斥组 |
| SOP、Agent 与数字员工 | `sop`、`agent`、`employee`（8）、`roundtable`、`orch`、`snippets`、`chat` | SOP 列表/发布/指派、Agent 会话、数字员工目录/会话/委派/演进、多员工圆桌、编排图运行、指令片段 |
| 审批、治理与策略 | `approval`（含 `watch`）、`policy`、`evidence`、`maintenance`、`audit`、`plan` | 统一审批决策与流式监听、7 层策略溯源解释、合规证据包导出校验、维护窗口、审计查询 |
| 值守、运维与诊断 | `incident`、`pack`、`shift`、`briefing`、`doctor`、`delivery`、`drift`、`trace`、`profile-session`、`chaos` | 事故作战室、运行手册包安装、值班覆盖与交接单、主动运维简报、诊断体检包、出站投递诊断重放、配置漂移审计、GenAI OTel 追踪、会话剖析、LLM 故障切换混沌演练 |
| 网关、触发与 MCP Hub | `gateway`、`mcp`、`mcp-hub`、`trigger`、`subscriptions`、`presence`、`watch` | LLM 网关状态、MCP 服务管理、受控虚拟 MCP Hub 配置、入站触发与本地持久 Spool、事件订阅健康 |

完整 38 节 / 145 子命令逐条清单见 [CLI 命令地图](../05-interfaces/cli.md)。

## 鉴权、凭据与无人值守安全语义

- **凭据优先级**：全局选项 `--api-url` / `--token` > 环境变量 `ACF_API_URL` / `ACF_TOKEN`（或 `ACF_API_KEY`） / `ACF_REFRESH_TOKEN` > 本地 conf 存储（`0600` 权限，支持 `ACF_CONFIG_DIR` 重定向）。
- **双通道 Bearer**：同时支持用户 JWT（401 时单飞 `POST /auth/refresh` 原子轮换并重放一次）与 `acf_` 前缀 API Key（无 refresh 语义，受 scope 与 JWT-only 面约束）。
- **破坏性操作确认门**：`app delete`、`app upgrade-all`（all）、`task delete`、`task batch delete`、`task kill`、`task webhook enable/rotate/disable`、`apikey revoke`、`deploy stop/remove`、`executor rotate` 等破坏性命令在非 TTY 下缺少 `-y/--yes` 时统一以**退出码 2** 拒绝，绝不静默放行。
- **脱敏与退出码**：URL userinfo 口令在命令回显与配置提示中一律擦除；退出码定义在 `src/ui.ts`（0 成功、2 用法错误、3 认证失败、4 网络失败、130 中断）。
- **根 `--version` 防劫持**：根命令不直接注册 `--version`，由根 `unknownOption` 接管，避免劫持 `app upload --version`、`task rollback --version` 等子命令选项。

## 典型用法

```bash
# 登录并检查身份 / 多环境切换
acf login --url https://acf.example.com --user admin
acf whoami --json
acf profile list

# 触发任务并等待终态 / 实时跟日志 / 本地语法检查
acf task trigger <taskId> --wait --json
acf exec tail <execId>
acf task lint ./scripts/sync.py

# 运维诊断、值班交接与策略溯源
acf doctor --json
acf shift handover --json
acf policy explain --json
```

## 与其他组件的关系

- **依赖**：`apps/admin-api` 全量 REST / SSE 接口，响应信封由 `client.ts` 统一拆包；契约测试消费 [contract-fixtures](contract-fixtures.md)。
- **同源对照**：与 [mcp-server](mcp-server.md) 共享 `admin-api` 控制面能力，前者面向终端与 CI，后者面向 AI Agent。

## 常见改动场景

1. 在 `src/commands/` 新增或扩展命令文件，复写 `get/post/put/del` helper 与 `--json` 分支；
2. 在 `src/index.ts` 注册命令并在 `src/help.ts` 补充示例；
3. 在 `src/__tests__/` 补测并更新 [CLI 命令地图](../05-interfaces/cli.md)，运行 `npm run check:cli-doc && npm run check:cli-doc-flags` 确认绿灯。

## 相关文档

- [包生态总览](README.md) · [CLI 命令地图（38 节 / 145 子命令全表）](../05-interfaces/cli.md)
- [MCP Server](mcp-server.md) · [认证与信任链](../04-flows/security-model.md)
