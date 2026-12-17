<a name="chinese"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-zh.png" alt="AutoCodeFlow — 自托管自动化与数字员工平台" width="100%">
</p>

**AutoCodeFlow 是自托管的自动化与数字员工平台。** 定时脚本调度、跨平台桌面执行器、声明式 SOP 与受控 AI 数字员工共用同一套可审计运行时——全部部署在你自己的私网内，数据、凭据与任务执行均不出内网。

> **当前发布基线**：平台 `v2.6.0`（GitHub Pre-release，与 `@autocodeflow/sdk`、`autoflow-sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server` 同步 lockstep）· 桌面执行器 `desktop-v1.12.4`（独立发版线 Latest Release）· Python 任务辅助库 `0.3.5` · **最后核对**：2026-12-17

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git && cd AutoCodeFlow && ./scripts/demo.sh
```

一条命令启动隔离本地栈（不修改已有 `.env`），自动注入演示任务与 SOP、执行首跑并打印管理界面（`http://localhost:8088`）、API 文档（`http://127.0.0.1:3105/api/docs`）与管理员口令。停止使用 `./scripts/demo.sh --down`，清理数据卷使用 `--reset`。详见[快速上手](docs/quickstart.md)与[产品定位](docs/POSITIONING.md#中文)。

## 核心能力

AutoCodeFlow 在同一套执行与审计底座上提供三层能力，并由**工作台与管理中台一体化壳层**（`admin-web`，融合业务工作台对话流、驾驶舱 `?view=cockpit` 与运维管理台）统一承载：

| 能力层 | 状态 | 核心能力 |
|---|---|---|
| **自动化调度核心** | 稳定 | Cron、固定间隔、Webhook、API 与 DAG 依赖链调度；支持 JS/TS、Python（`uv` 多版本隔离）与 Shell；互斥组与阻塞策略；任务模板、版本快照与一键回滚；SSE 实时日志流与产物归档；RBAC 与项目级缺省拒绝、JWT + TOTP 2FA + OIDC SSO + 限权 API Key + 凭据加密隔离；6 渠道告警通知（企微 / 钉钉 / 飞书 / Slack / Email / Webhook）；内置私有 npm（Verdaccio `:4873`）与自研 FastAPI 私有 PyPI（`:8003`）；全量审计日志与 Prometheus 指标。 |
| **SOP 与 Agent 协作** | 稳定 | 声明式 SOP（目标、验收标准、能力边界与版本发布）；AI 执行器多模态协作（含截图诊断闭环）；人工审批流与会话级免审授权治理；运营值守 Agent（`ops_watch`）；业务工作台对话转 SOP 草稿；63 工具 MCP Server 与 74 命令 `acf` CLI。 |
| **数字员工与显式编排层** | 已交付核心闭环 | 员工实体与不可变版本、用户授权 Grant（批量授权/撤销、到期控制、申请审批、离职一键回收）、分身（Clone）与隔离、主脑裁决（红线与低置信度自动转人工）；业务对象、工作项与资源租约（Fencing Token 防并发冲突）、三层配额（用户 / 员工 / 节点）、四域记忆（私人 / 岗位 / 任务 / 经审批升格的团队记忆）、组织架构与主管审批链（L1/L2）、层级预算分配与成本报表；显式编排图（`Orchestration`：Graph / Fork-Join / Checkpoint / 人工与机器闸门 / 节点级暂停·重试·接管 / Reconciler 与 SLA 升级通知）；客户端个人节点设备指纹绑定、个人节点隔离派发闸、独立工作台窗口，以及经系统文件选择器与原生二次确认的只读本地文件授权与审计留痕。 |

### 与同类方案对比

| 方案 | 擅长领域 | AutoCodeFlow 的差异 |
|---|---|---|
| `crontab` / systemd timer | 单机定时执行 | 补齐集群调度、重试超时、实时日志、RBAC、审计与桌面执行 |
| XXL-JOB / Kestra | 服务端脚本编排 | 补齐跨平台桌面执行器、浏览器/GUI 自动化、SOP 与受控数字员工 |
| n8n / Dify | SaaS 与 API 工作流 | 执行器 Pull 模式无需入站端口、内置私有 npm/PyPI、项目级缺省拒绝与本地个人节点隔离 |
| 商业 RPA（UiPath / 影刀等） | 商业桌面流程自动化 | 开源自托管、代码优先的脚本调度与声明式 SOP 运行在同一底座 |
| **AutoCodeFlow** | 内网自托管的自动化调度与受控数字员工统一运行时 | 非托管 SaaS，也不替代 Spark/Flink 级大数据计算引擎 |

## 边界与已知限制

以下边界按当前源码现状如实说明：

- **分布式追踪**：已全链路透传 W3C `traceparent` 并输出结构化 `[trace]` 日志，OTLP / Jaeger 外部上报尚未接入。
- **桌面 GUI 驱动**：Windows（PowerShell/Win32，Beta）与 Linux X11/Xvfb 可用；Wayland 与 macOS 暂不上报 `gui` 能力（macOS 仍完整支持脚本执行、文件系统、HTTP 与可选浏览器自动化）。
- **客户端本地能力**：已落地个人节点绑定/隔离与只读本地文件授权；面向数字员工的通用任意本地桌面能力仍在持续扩展中。
- **桌面安装包体积**：按需运行时下载的压缩包解压尚未闭环，当前发布包仍内置 Playwright Chromium（macOS `.dmg` 体积上限 240 MiB）。

## 系统架构

<p align="center">
  <img src="docs/assets/architecture-zh.png" alt="AutoCodeFlow 系统架构图" width="100%">
</p>

- **控制面（Control Plane）**：`admin-api`（NestJS 12 + TypeORM + PostgreSQL 16 + Redis 7 / BullMQ，默认 `:3105`，39 个模块）负责调度决策、显式编排、数字员工治理、审批与全量审计；`admin-web`（React 19 + Vite 8 + Ant Design 6）提供一体化的业务工作台、驾驶舱与管理控制台。
- **执行面（Execution Plane，Pull 模式）**：`executor-node`（`:8002`，Node `>=24`）、`executor-python`（`:8001`，Python 3.12 + `uv` + 可选 `bwrap` 沙箱）与 `executor-desktop`（Electron 桌面端，内嵌执行器与 Agent Worker，含系统托盘、安装向导与独立工作台窗口）。执行器主动注册、心跳并拉取任务，无需在内网开放入站端口。

<details>
<summary>展开纯文本拓扑与技术栈</summary>

```text
浏览器（业务工作台 / 驾驶舱 / 管理台）· acf CLI（74 命令）· MCP（63 工具）· 双 SDK
                                  │  REST + SSE
                                  ▼
┌──────────────────────────────────────────────────────────────────────┐
│ admin-api (NestJS 12 · :3105 · 39 个模块)                             │
│  · 调度核心：Cron / 固定间隔 / Webhook / API / DAG / 互斥组            │
│  · SOP 与 Agent 协作 · 显式编排图（Graph / Fork-Join / Checkpoint）    │
│  · 数字员工：版本 · 授权 · 分身 · 租约 · 三层配额 · 四域记忆            │
│  · 组织与预算 · RBAC 缺省拒绝 · 6 渠道告警 · 全量审计                  │
└──────────────┬──────────────────────────────────┬────────────────────┘
          PostgreSQL 16                    Redis 7 + BullMQ
               ▲
               │ 注册 / 心跳 / 领任务 / 回调（Pull 模式）
┌──────────────┴──────────┬───────────────────────┬────────────────────┐
│ executor-node (:8002)   │ executor-python (:8001)│ executor-desktop  │
│ JS/TS · Shell (Node 24) │ Python 3.12 · uv · bwrap│ Electron · Agent  │
└─────────────────────────┴───────────────────────┴────────────────────┘
               │ 按需拉取内网依赖
               ▼
   私有 npm（Verdaccio :4873）· 私有 PyPI（FastAPI :8003）
```

| 层级 | 技术栈 |
|---|---|
| 控制面 | NestJS 12 · TypeORM · PostgreSQL 16 · Redis 7 · BullMQ |
| Web 控制台与工作台 | React 19 · Vite 8 · Ant Design 6 · TypeScript |
| 执行器 | Node.js `>=24` · Python 3.12 + `uv` + 可选 `bwrap` · Electron |
| 私有包仓库 | Verdaccio（npm `:4873`）· 自研 FastAPI（PyPI `:8003`） |
| 工具链与可观测 | Commander.js（`acf`）· MCP SDK · Prometheus · Grafana · Loki · Alertmanager |

</details>

## 界面预览

![AutoCodeFlow 控制台仪表盘，展示预置演示任务、成功率指标与执行器在线状态](docs/assets/screenshots/zh/dashboard.png)

<details>
<summary>展开完整界面截图（管理中台与桌面执行器）</summary>

> 品牌视觉说明：狐狸形象作为产品吉祥物用于控制台、文档站与页头；六边形图形保留为执行器托盘状态语汇与架构图符号，详见 [design-system/brand/README.md](design-system/brand/README.md)。

### 工作台、数字员工与编排图

- **AI Agent 工作台与工作台驾驶舱**
  ![AI Agent 业务工作台，展示我的员工侧栏、对话协作流与起步快捷卡](docs/assets/screenshots/zh/workbench.png)
  ![工作台驾驶舱，展示分身台账、待裁决、工作项与组织树视图](docs/assets/screenshots/zh/workbench-cockpit.png)
- **数字员工管理与显式编排图**
  ![数字员工管理页面，展示已发布员工版本、角色与授权申请入口](docs/assets/screenshots/zh/employees.png)
  ![显式编排图列表页面，展示编排图版本、启用状态与去重键](docs/assets/screenshots/zh/orchestration-graphs.png)

### 管理中台

- **任务调度与内置模板**
  ![任务调度列表页面，展示 Cron、固定频率与手动任务](docs/assets/screenshots/zh/tasks.png)
  ![内置任务模板库页面](docs/assets/screenshots/zh/task-templates.png)
- **执行记录与实时详情**
  ![执行记录列表页面](docs/assets/screenshots/zh/executions.png)
  ![执行详情页面，展示实时日志流、时间线与产物下载](docs/assets/screenshots/zh/execution-detail.png)
- **执行器、应用部署、SOP 与审计**
  ![执行器集群列表页面](docs/assets/screenshots/zh/executors.png)
  ![应用管理与批量升级页面](docs/assets/screenshots/zh/applications.png)
  ![SOP 标准作业程序管理页面](docs/assets/screenshots/zh/sops.png)
  ![全量审计日志页面](docs/assets/screenshots/zh/audit.png)
- **桌面 Agent SOP 执行**
  ![桌面 Agent 在 Linux X11 会话中执行 SOP 的演示界面](docs/assets/screenshots/zh/desktop-agent-sop.png)

### 桌面执行器

![桌面执行器连接向导界面](docs/assets/screenshots/zh/executor-desktop/wizard.png)
![桌面执行器状态监控与实时日志界面](docs/assets/screenshots/zh/executor-desktop/status-live.png)
![桌面执行器执行历史界面](docs/assets/screenshots/zh/executor-desktop/history.png)
![桌面执行器本地应用管理界面](docs/assets/screenshots/zh/executor-desktop/apps-detail.png)

</details>

## 快速开始

### 1. 一键隔离体验

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh          # 界面：http://localhost:8088 · API 文档：http://127.0.0.1:3105/api/docs
# ./scripts/demo.sh --down  （停止）  |  ./scripts/demo.sh --reset  （清理数据卷）
```

`scripts/` 下另提供专项演示脚本：
- 数字员工工作台演示数据：`scripts/demo-employee-desk-seed.mjs`
- Linux X11 桌面 Agent 与截图诊断闭环：`scripts/demo-desktop-agent.sh`、`scripts/demo-desktop-agent-diagnose.sh`
- 中台运营值守 Agent：`scripts/demo-ops-agent.mjs`

### 2. Docker Compose 或生产部署

```bash
cp .env.example .env
# 必填强口令与密钥：INITIAL_ADMIN_PASSWORD（>= 8 位）、POSTGRES_PASSWORD、
# JWT_SECRET、JWT_REFRESH_SECRET、EXECUTOR_SECRET；本地试跑还需设置 ALLOW_LOOPBACK_CORS=true
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d
```

生产环境推荐使用 `./deploy.sh`（支持源码模式与 Docker 模式，自动执行预检、备份与数据库迁移；可执行 `./deploy.sh doctor` 提前体检）。详见[部署指南](docs/deployment.md)。

### 3. 本地源码开发

前置依赖：Node.js `>=24`、Python 3.12 + `uv`、Docker（提供 PostgreSQL 16 与 Redis 7）。

```bash
make install
make dev
```

### 默认服务端点

| 服务 | 默认地址 | 说明 |
|---|---|---|
| 管理后台与业务工作台 | `http://localhost`（演示模式 `:8088`） | 含工作台对话流与驾驶舱 `?view=cockpit` |
| Admin API 与 Swagger 文档 | `http://127.0.0.1:3105/api/docs` | 健康检查：`/api/health/live`、`/api/health/ready` |
| Prometheus 指标 | `http://127.0.0.1:3105/api/metrics` | 需 JWT 或 `METRICS_SCRAPER_TOKEN` 鉴权；可选 `--profile monitoring` 监控栈 |
| 私有 npm / PyPI 仓库 | `:4873`（Verdaccio）· `:8003`（FastAPI） | 经 nginx 反代暴露为 `/npm/` 与 `/pypi/` |
| 执行器 | `:8001`（Python）· `:8002`（Node） | 默认绑定回环地址，通过 Pull 模式连接控制面 |

## CLI、SDK 与 MCP

### `acf` CLI（74 个命令）

```bash
npm install -g @autocodeflow/cli
acf login --url http://localhost:3105 --user admin
acf task list
acf task trigger <taskId> --wait
# CI 或自动化脚本通过环境变量注入限权 API Key：
ACF_API_URL=http://localhost:3105 ACF_API_KEY=acf_... acf task list
```

完整子命令与选项见 [CLI 命令地图](docs/atlas/05-interfaces/cli.md)。

### Node.js 与 Python SDK

```bash
npm install @autocodeflow/sdk     # Node.js
pip install autoflow-sdk          # Python
```

> 说明：Glue 内联脚本运行在系统运行时中，不安装 `requirements`；如需第三方依赖或引入 SDK，请使用 Git 仓库或 Zip 应用包。任务脚本中需显式引入 `TaskContext`：

```ts
import { TaskContext } from '@autocodeflow/sdk';

const ctx = TaskContext.fromEnv();
async function main() {
  const res = await ctx.http.get('/api/tasks?pageSize=5');
  ctx.logger.info('tasks fetched', { count: res.list.length });
  return ctx.success('done', { count: res.list.length });
}
main().catch((err) => { ctx.logger.error(err.message); process.exitCode = 1; });
```

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
rows = load_rows()
ctx.log.info("rows=%d", len(rows))
ctx.report_success(summary="etl done", duration_ms=412)
```

详见 [SDK 使用指南](docs/sdk-guide.md)、[8 组官方可运行示例](examples/README.md) 以及 [SDK 在线文档站](https://luludeer.github.io/AutoCodeFlow/)。

### MCP Server（63 个工具）

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<你的 API Key>"
      }
    }
  }
}
```

推荐使用 `AUTOCODEFLOW_API_KEY` 传入限权 API Key（`readonly` / `trigger` / `manage`），也可使用 `AUTOCODEFLOW_API_TOKEN`（配合可选的 `AUTOCODEFLOW_API_REFRESH_TOKEN`）传入用户 JWT。详见 [packages/mcp-server/README.md](packages/mcp-server/README.md#中文) 与 [MCP 工具地图](docs/atlas/05-interfaces/mcp-tools.md)。

## 仓库结构与文档

```text
AutoCodeFlow/
├── apps/       admin-api · admin-web · executor-{node,python,desktop} · registry-{npm,pypi}
├── packages/   acf-cli · mcp-server · autocodeflow-node-sdk · autoflow-sdk ·
│               autocodeflow-{ai,db,http,notify} (0.3.5) · contract-fixtures ·
│               executor-protocol · docs-site
├── deploy/     frp / gost / 本地部署配置与手册
├── docs/       文档中心（docs/README.md）· 架构图谱 · 教程 · ADR
├── examples/   8 组官方可运行示例
├── infra/      nginx、监控与基础设施 compose 配置
├── scripts/    演示、构建、校验与 CI 守卫脚本
└── deploy.sh   一键源码 / Docker 部署脚本
```

| 文档 | 说明 |
|---|---|
| [**文档中心**](docs/README.md) | 按角色索引全仓文档的主入口 |
| [快速上手](docs/quickstart.md) · [生产实战教程](docs/tutorials/index.md) | 5 分钟试跑与按上线顺序编排的 5 篇教程 |
| [部署指南](docs/deployment.md) · [运维手册](docs/operations.md) · [升级指南](docs/UPGRADING.md) | 环境要求、变量配置、日常运维、备份与版本升级 |
| [开发指南](docs/development.md) · [架构图谱](docs/atlas/README.md) · [架构决策（ADR）](docs/adr/README.md) | 本地开发、模块拆解与架构决策记录 |
| [SDK 指南](docs/sdk-guide.md) · [API 参考](docs/api-reference.md) · [可观测性](docs/observability/README.md) | 双语言 SDK 对照、REST 接口契约与监控告警 |
| [数字员工规划](docs/plan/digital-employee-program.md) · [SOP 协议](docs/design/agent-and-deployment/04-sop-protocol.md) · [路线图](docs/ROADMAP.md#中文) | 数字员工体系、SOP 契约与演进方向 |
| [获取帮助](SUPPORT.md#中文) · [安全策略](SECURITY.md#中文) · [贡献指南](CONTRIBUTING.md#中文) | 提问渠道、漏洞上报方式与协作规范 |

## 安全、贡献与许可证

- **安全机制**：项目级缺省拒绝 RBAC、JWT + TOTP 2FA + OIDC SSO + 限权 API Key、凭据加密隔离、Python 任务可选 `bwrap` 沙箱、出站 SSRF 防护与 DNS Pinning、数字员工授权收窄与原生二次确认的只读本地文件访问，以及全量操作与审批审计留痕。安全漏洞请按 [SECURITY.md](SECURITY.md#中文) 私下报告。
- **参与贡献**：请遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范并参阅 [CONTRIBUTING.md](CONTRIBUTING.md#中文)。
- **许可证**（自 v1.4.0 起采用分组件许可；v1.3.0 及更早版本保持 MIT）：

| 组件 | 许可证 |
|---|---|
| **平台核心、执行器与文档站**（`apps/*`、`packages/docs-site`） | [AGPL-3.0-only](LICENSE) |
| **客户端 SDK、CLI、MCP、Python 辅助库与协议夹具包**（`@autocodeflow/sdk`、`autoflow-sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server`、`autocodeflow-{ai,db,http,notify}`、`executor-protocol`、`contract-fixtures`） | MIT |

---

<p align="center"><sub>© 2026 LuluDeer · 使用 TypeScript 与 Python 构建</sub></p>

---

📖 **[View English Version](README.md#english) | 查看英文版**
