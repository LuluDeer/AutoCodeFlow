# acf-cli — 命令行工具

> 所属: docs/atlas/02-packages · 最后核对: 2026-10-09 · 对应代码: packages/acf-cli

## 职责

`acf` 是 AutoCodeFlow 的命令行管理入口（npm 包名 `@autocodeflow/cli`，版本随 package.json，bin `acf`）：面向运维/开发者在终端里完成任务 CRUD、触发与跟日志、应用部署、执行器管理与审计查询。**它只是 admin-api REST 的客户端**——所有业务能力都来自 admin-api，CLI 不含调度/执行逻辑。

依赖（package.json 核实）：`commander 15`、`axios 1.21.0`、`conf 15`（持久配置）、`chalk 6`、`cli-table3 0.6.5`、`ora 9`；engines `node>=22.12.0`（ESM）。测试 vitest（根目录 `npm run test:cli`）。

## 目录结构与关键文件

```text
packages/acf-cli/
├── package.json          bin: acf → dist/index.js
├── src/
│   ├── index.ts          program 装配：全局选项、preAction、15 个命令组、根级 --version 处理
│   ├── client.ts         axios 实例：Bearer 头、401 单飞刷新、信封拆包、formatApiError
│   ├── config.ts         conf 持久存储（0600）、env 覆盖、clearAuth、showConfig
│   ├── commands/         15 个命令组文件：login / tasks / apps / executors / deploy /
│   │                     audit / exec / projects / sop / agent / apikeys / approval /
│   │                     mutex / artifact / template
│   ├── help.ts           帮助渲染（分组与示例统一格式）
│   ├── error-code.ts     错误码 → 人话（与 admin-api AppError 对齐）
│   ├── ui.ts             输出层（表格 / 颜色 / 进度）
│   └── __tests__/        client、commands、cli-gaps、config-security、exec、
│                         executors-nf07、ux-uniform、release-metadata、projects
```

## 命令清单（自 src/commands/ 注册代码核实，共 74 个子命令 / 15 个组；含 3 个根级 `login`/`whoami`/`logout`）

| 组 | 子命令 |
|---|---|
| `acf login`（3） | `login` 交互式（或 `--url/--user/--password`，TOTP 加 `--code`）登录，存双 token；`whoami` 打印当前身份/角色（ADMIN 面自检）；`logout` 服务端吊销 + 清本地（2026-10-08 补，CLI-AGENT-UX-AUDIT） |
| `acf task`（23） | `list`（`--search` 走 name OR description）`get` `create` `update` `delete` `trigger`（`--params` 按 run 覆盖；`--wait` 等待完成）`executions` `logs` `stats` `versions` `rollback --version` `compare` `analyze` `suggest-schedule` `pause` `resume` `kill` `export` `import` `batch` `webhook` `glue` `lint <file>`（本地语法检查 js/mjs/cjs/py/sh） |
| `acf app`（14） | `list` `get` `create`（`--body`，`--json <body>` 过渡别名）`update` `delete` `analyze`（AI 健康分析）`deploy`（缺省 `-m scheduled`——仅部署、中台触发；显式 once/daemon 预警"立即执行"）`deployments [appId]` `versions <id>` `releases <appId>`（DEP-01 统一发布追溯）`upload <zip>`（multipart upsert）`upgrade-all <appId>`（全量/灰度）`set-current-version <appId> <versionId>` `deploy-version <appId> <versionId>`（按版本直发，跳过升级链） |
| `acf artifact`（3） | `list` `preview <execId> <name>` `download <execId> <name>`（执行产物：列 / 预览 / 落盘，路径来自回调 artifacts） |
| `acf template`（2） | `list` `use <id>`（任务模板实例化，等价 `task create` 走模板路径） |
| `acf executor`（4） | `list` `get` `rotate <nameOrId>`（ADMIN，新 token 只显示一次）`offline <nameOrId>`（ADMIN，不中断运行中任务） |
| `acf deploy`（4） | `list [appId]`（与 `app deployments` 同源）`upgrade <deploymentId>`（overlay 升级拉最新应用版本）`stop <deploymentId>` `remove <deploymentId>`（删除终态记录 failed/stopped，其余 409） |
| `acf approval`（4） | `list`（待办队列）`approve <id> --note` `reject <id> --note` `cancel <id>` |
| `acf mutex`（4） | `list`（互斥组，与中台应用表单下拉同源，含 `applicationCount`）`create --name [--max-concurrent 1..100] [--scope device\|global] [--description]` `update <id>`（至少一个字段，空 patch 本地拒）`delete <id> [-f\|--force] [-y]`（挂载中需 `--force`，否则服务端 409 并告知数量）。写面 ADMIN；**挂应用仍走 `acf app update <appId> --body '{"mutexGroupId":"<id>"}'`**（2026-10 补，MUTEX-CLI） |
| `acf apikey`（3） | `create --name --scope [--expires]`（明文只回显一次）`list` `revoke <id>` |
| `acf audit`（1） | `list`（审计日志，倒序分页过滤） |
| `acf exec`（1） | `tail <execId>`（SSE 实时跟踪执行日志；已终结则打印后退出） |
| `acf project`（2） | `list` `members <id>` |
| `acf sop`（2） | `list` `show <id>` |
| `acf agent`（1） | `sessions`（Agent 会话） |
| `acf config`（3） | `show` `set-url <url>` `set-token <token>` |

## 鉴权与凭据

- `acf login` → `POST /auth/login`，保存 `accessToken` + `refreshToken`（BUG-13：refresh 一并入库，供 401 自愈）。
- **401 自愈**：client.ts 收到 401 且本地有 refresh token 时做**单飞**（并发 401 共享一次）`POST /auth/refresh`，成功换发双 token（DR-07 原子轮换，新 refreshToken 必须跟进）并重放原请求一次；彻底失败则 `clearAuth()` 清凭据回未登录态。
- **凭据解析优先级**：`ACF_API_URL` / `ACF_TOKEN` / `ACF_REFRESH_TOKEN` 环境变量 > conf 存储；全局选项 `--api-url` / `--token` 会在 preAction 里转写为环境变量。CI/cron 推荐纯 env 注入（不落盘）。
- **`ACF_TOKEN` 可填 API Key（`acf_…`）**：与 JWT 同一条 `Bearer` 通道，无需先 `acf login`；scope 决定可用子命令（readonly / trigger / manage）。两条边界：① `/api-keys`、`auth`、`users`、`config` 是 JWT-only 面——`acf login`、`acf apikey …` 用 API Key 会 401（`API_KEY_JWT_ONLY_SURFACE`）；② API Key 没有 refresh token，401 时自愈失败会 `clearAuth()` 清掉**本地已保存**的登录态（env 注入的 `ACF_TOKEN` 本身不受影响）。
- **落盘安全**（SEC-NEW-4）：conf 存储 projectName `acf-cli`，文件 0600；加载时 `hardenConfigPermissions()` 尽力修复旧文件权限；`ACF_CONFIG_DIR` 可重定向目录（测试/气隙 CI 用）。
- `executor rotate` / `executor offline` 要求 ADMIN 角色（403 时 client 会透出后端 message）。

## 配置与输出格式

- 配置文件：conf 按平台默认用户配置目录存储（`acf config show` 打印实际路径）；`apiUrl` 默认 `http://localhost:3105`。
- 输出：列表用 `cli-table3` 表格 + chalk 着色，长操作用 `ora` spinner；所有列表类命令支持 `--json` 输出原始 JSON（CI 可消费、无表格）。错误经 `formatApiError` 透出后端 message（信封/校验数组 `"; "` 连接），而非 axios 泛化文案。

## 典型用法

```bash
# 首次登录（交互式，或 --url/--user/--password 免交互）
acf login

# 触发任务并等待执行完成（脚本里常用）
acf task trigger <taskId> --wait

# 跟踪一次执行的实时日志（SSE；已终结的执行直接打印后退出）
acf exec tail <execId>

# 本地语法检查 glue 脚本（不上传、不执行；支持 js/mjs/cjs/py/sh）
acf task lint ./scripts/sync.py

# CI 环境：纯 env 注入凭据，不落盘
ACF_API_URL=https://acf.example.com ACF_TOKEN=<jwt> acf task list --json

# 管理操作（需 ADMIN 角色）
acf executor rotate <nameOrId>    # 轮换执行器 token，新 token 只在输出里出现一次
acf deploy upgrade <deploymentId> # 应用 overlay 升级
```

版本与帮助：`acf --version` / `acf -V` 打印 package.json 的 version（**根命令不注册 --version 选项**——Commander 根层扫描会劫持子命令 `app upload` / `app upgrade-all` / `task rollback` 的同名选项，改由根 unknownOption 接管根级请求，子命令的 `--version` 各归其位）；每个命令组支持 `--help`（根帮助顶部有 `acf v<version>` 横幅）。进程退出码：成功 0，用法错误 2，认证失败 3，网络失败 4，中断 130（表见 [包 README](../../../packages/acf-cli/README.md)「退出码」，单一事实源在 `src/ui.ts`）。

## 与其他组件的关系

- **依赖**：apps/admin-api（REST：`/auth/*`、`/tasks*`、`/applications*`、`/app-deployments*`、`/executors*`、`/audit*`、SSE 日志端点）。
- **被依赖**：无（终端用户直接使用；docs-site 文档引用其用法）。契约测试消费 [contract-fixtures](contract-fixtures.md)（client.test.ts）。
- admin-api 的 [响应信封](../04-flows/security-model.md) 由 client.ts 统一拆包；`exec tail` 依赖 admin-api 的 SSE 推送（见 [执行回调链路](../04-flows/execution-callback.md)）。

## 常见改动场景

**如何加一个命令**（以 `task` 组为例）：
1. 在 `src/commands/tasks.ts` 的 `tasksCommand()` 里 `cmd.command('xxx <id>').description(...).option(...)` 并写 action（用 `get/put/post/del` helper，自动带鉴权与拆包）；
2. 需要新 REST 端点时先在 admin-api 落地（见 [新增后端模块](../08-workflows/add-new-api-module.md)）；
3. 在 `src/__tests__/commands.test.ts` 补测试；表格输出复用现有 Table 模式，机读字段记得加 `--json` 分支；
4. 更新 `src/index.ts` 头部 Usage 注释与本文件命令表，勾选"最后核对"。

## 相关文档

- [包生态总览](README.md) · [MCP Server（同源能力的 AI 入口）](mcp-server.md)
- [CLI 对外接口地图](../05-interfaces/cli.md) · [认证与信任链](../04-flows/security-model.md)
- admin-api 对应模块：[task](../01-apps/admin-api/README.md)、[executor](../01-apps/admin-api/README.md)、[audit](../01-apps/admin-api/README.md)
