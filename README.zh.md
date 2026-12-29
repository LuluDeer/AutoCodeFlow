<a name="chinese"></a>

# <img src="docs/assets/acf-fox-96.png" width="48" height="48" alt="" align="absmiddle"> AutoCodeFlow

<p align="center">
  <img src="docs/assets/banner-zh.png" alt="AutoCodeFlow — 自托管自动化与数字员工平台" width="100%">
</p>

**AutoCodeFlow 是自托管的自动化与数字员工平台。** 你可以让服务器定时生成报表，让桌面执行器操作浏览器，或让工作流在关键步骤等待人工审批。在控制台里，可以查看任务由哪台机器执行、输出了什么日志、为何失败。

[快速上手](docs/quickstart.md) · [生产部署](docs/deployment.md) · [本地开发](docs/development.md) · [SDK 示例](examples/README.md) · [文档中心](docs/README.md)

## 快速开始

本地演示需要 Git、Bash、curl、Node.js 18+，以及支持 `!override` 的 Docker Compose。请先启动 Docker，无需运行 `npm install` 或配置 AI 模型。

1. **[克隆仓库、初始化并启动演示](docs/quickstart.md#初始化演示配置)**。按指南中的命令在 `.env.demo` 中补齐 `SEC_SECRETS_KEY`，再启动 API。确认 `./scripts/demo.sh` 正常退出，不能只看 `ready` 提示。
2. 用 `admin` 和终端打印的密码登录[控制台](http://localhost:8088)。在「执行记录」里，`demo-hello-fixed` 和 `demo-from-template` 应当成功；`demo-fragile` 是**故意失败**的样本，打开日志可以找到 `demo intentional failure`。
3. 接着[创建第一个定时任务](docs/tutorials/01-first-scheduled-task.md)，或用 `./scripts/demo.sh --down` 停止演示并保留数据。**`./scripts/demo.sh --reset` 会删除演示数据卷和 `.env.demo`**。演示脚本不修改 `.env`。

> **最后更新**：2026-12-26 · [平台源码版本](version.txt) · [发布记录与桌面安装包](https://github.com/LuluDeer/AutoCodeFlow/releases) · [路线图](docs/ROADMAP.md#中文)

## 核心能力

| 使用场景 | 可以做什么 | 从这里开始 |
|---|---|---|
| 调度脚本 | 按时间、Webhook、API 或上下游依赖触发 JS/TS、Python 和 Shell 任务，查看实时日志、重试记录与产物。 | [任务生命周期](docs/atlas/04-flows/task-lifecycle.md) |
| 自动化桌面操作 | 绑定个人节点，在安装了业务应用的机器上运行脚本或浏览器任务。 | [桌面执行器](apps/executor-desktop/README.md) |
| 规范操作流程 | 用标准作业程序（SOP）写明目标、允许的操作、验收条件与人工审批步骤。 | [SOP 教程](docs/tutorials/05-sop-agent-demo.md) |
| 管理数字员工 | 按版本授权，设置配额与预算，对工作流中的单个步骤暂停或重试。 | [产品能力与边界](docs/POSITIONING.md#中文) |

### 与同类方案对比

| 方案 | 擅长领域 | AutoCodeFlow 的差异 |
|---|---|---|
| `crontab` / systemd timer | 单机定时执行 | 补齐集群调度、重试超时、实时日志、RBAC、审计与桌面执行 |
| XXL-JOB / Kestra | 服务端脚本编排 | 补齐跨平台桌面执行器、浏览器/GUI 自动化、SOP 与受控数字员工 |
| n8n / Dify | SaaS 与 API 工作流 | 执行器 Pull 模式无需入站端口、内置私有 npm/PyPI、项目级缺省拒绝与本地个人节点隔离 |
| 商业 RPA（UiPath / 影刀等） | 商业桌面流程自动化 | 开源自托管、代码优先的脚本调度与声明式 SOP 运行在同一底座 |
| **AutoCodeFlow** | 内网自托管的自动化调度与受控数字员工统一运行时 | 非托管 SaaS，也不替代 Spark/Flink 级大数据计算引擎 |

## 边界与已知限制

- **网络边界**：控制面和执行器由你部署。AI 会话需要配置模型服务；处理敏感数据前，请确认模型请求、Webhook 和任务脚本实际访问的网络地址。
- **桌面自动化**：原生 GUI 操作支持 Windows（Beta）和 Linux X11/Xvfb，需通过驱动探测并配置应用白名单。不支持原生 Wayland 和 macOS 窗口；浏览器自动化是独立能力。
- **分布式追踪**：启用追踪后，控制面透传 W3C `traceparent`，可通过 OTLP/HTTP 将 API 链路数据发给自行配置的采集器，不保证覆盖每个执行步骤。详见[可观测性](docs/observability/README.md)。

## 系统架构

<p align="center">
  <img src="docs/assets/architecture-zh.png" alt="AutoCodeFlow 系统架构图" width="100%">
</p>

- **控制面**：`admin-web` 提供工作台和管理控制台，`admin-api` 调度任务、检查权限、记录审批并保存执行历史。
- **执行面**：Node.js、Python 和桌面执行器负责执行任务并上报结果。使用 Pull 模式时，执行器主动向 API 领取任务，控制面无需向各执行器发起连接。

<details>
<summary>展开纯文本拓扑与技术栈</summary>

```text
浏览器 → admin-web · acf CLI · MCP · SDK
                      ↓
              admin-api (:3105) → PostgreSQL · Redis / BullMQ
                      ↑ 注册 / 心跳 / 领任务 / 回调（Pull 模式）
executor-node (:8002) · executor-python (:8001) · executor-desktop
                      ↓ 按需安装依赖
              私有 npm · 私有 PyPI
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

### 治理、知识与运维

- **审批中心与内容安全护栏**
  ![统一审批中心，展示跨源待办、批量审批与 SLA 升级阶梯](docs/assets/screenshots/zh/approval-center.png)
  ![内容安全护栏，展示内置密钥与 PII 脱敏策略](docs/assets/screenshots/zh/guardrails.png)
- **团队知识库与值守排班**
  ![团队知识库，展示分类目录、标签与检索诊断入口](docs/assets/screenshots/zh/knowledge-base.png)
  ![7×24 值守排班，展示每周值守覆盖、员工负载与交接简报](docs/assets/screenshots/zh/shift-roster.png)
- **自动化规则、运行手册包与运行简报**
  ![自动化配方与事件规则，展示审批门禁与风暴抑制](docs/assets/screenshots/zh/automation-rules.png)
  ![企业运行手册包目录，展示 SHA-256 校验通过的内置自动化资产](docs/assets/screenshots/zh/runbook-packs.png)
  ![自动化运行简报，展示运行健康分、任务通过率与优先待办处置清单](docs/assets/screenshots/zh/ops-briefing.png)
- **事故作战室**
  ![事故作战室，展示 SEV 看板、生命周期时间线与复盘导出](docs/assets/screenshots/zh/incident-war-room.png)

### 桌面执行器

![桌面执行器连接向导界面](docs/assets/screenshots/zh/executor-desktop/wizard.png)
![桌面执行器状态监控与实时日志界面](docs/assets/screenshots/zh/executor-desktop/status-live.png)
![桌面执行器执行历史界面](docs/assets/screenshots/zh/executor-desktop/history.png)
![桌面执行器本地应用管理界面](docs/assets/screenshots/zh/executor-desktop/apps-detail.png)
![桌面端本地 AI 工作台，展示工作区会话与 Agent 任务对话](docs/assets/screenshots/zh/executor-desktop/workbench.png)
![桌面端数字员工个人节点，展示员工列表与本机节点连接状态](docs/assets/screenshots/zh/executor-desktop/employee-mode.png)
![桌面端模型提供商设置，展示本地 LM Studio 与逐模型参数](docs/assets/screenshots/zh/executor-desktop/settings-models.png)
![工位体检抽屉，展示 7 维本地环境诊断与加密备份库](docs/assets/screenshots/zh/executor-desktop/doctor-drawer.png)

</details>

## 演示之后

- **检查 API**：使用默认端口时，打开[就绪检查地址](http://127.0.0.1:3105/api/health/ready)。演示以生产模式运行，即使脚本打印了 `/api/docs`，Swagger 也不会开放。接口说明见 [API 参考](docs/api-reference.md)。
- **部署给团队**：按[部署指南](docs/deployment.md)单独配置环境、密钥、允许访问的来源与执行器地址，不要将 `.env.demo` 用于生产。
- **开发平台**：按[开发指南](docs/development.md)准备 Node.js 24+、数据库和迁移，再运行测试。如果端口冲突，请先停止演示。

## CLI、SDK 与 MCP

### `acf` CLI

在交互式终端中使用 Node.js 22.12+，登录时按提示输入密码。

```bash
npm install -g @autocodeflow/cli
acf login --url http://127.0.0.1:3105 --user admin
acf task list
```

要运行任务，请将 `acf task trigger TASK_ID --wait` 中的 `TASK_ID` 替换为列表里的任务 ID。CI 中可通过密钥管理工具注入 `ACF_API_URL` 和限权的 `ACF_API_KEY`，详见 [CLI 命令地图](docs/atlas/05-interfaces/cli.md)。

### Node.js 与 Python SDK

```bash
npm install @autocodeflow/sdk     # Node.js
pip install autoflow-sdk          # Python
```

> 说明：Glue 内联脚本运行在系统运行时中，不安装 `requirements`；如需第三方依赖或引入 SDK，请使用 Git 仓库或 Zip 应用包。任务脚本中需显式引入 `TaskContext`：

```ts
import { TaskContext } from '@autocodeflow/sdk';

const ctx = TaskContext.fromEnv();
ctx.logger.info('Hello from Node.js', { executionId: ctx.executionId });
```

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
ctx.log.info("Hello from Python, execution=%s", ctx.execution_id)
```

两段示例都会把本次执行 ID 写入任务日志。完整任务见 [SDK 使用指南](docs/sdk-guide.md)、[官方可运行示例](examples/README.md)和 [SDK 在线文档站](https://luludeer.github.io/AutoCodeFlow/)。

### MCP Server

准备 Node.js 20.19+ 和限权 API Key。在 MCP 客户端的本地配置中替换占位符，不要把含密钥的配置提交到仓库。

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://127.0.0.1:3105",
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
│               autocodeflow-{ai,db,http,notify} · contract-fixtures ·
│               executor-protocol · docs-site
├── deploy/     frp / gost / 本地部署配置与手册
├── docs/       文档中心（docs/README.md）· 架构图谱 · 教程 · ADR
├── examples/   可运行的任务示例
├── infra/      nginx、监控与基础设施 compose 配置
├── scripts/    演示、构建、校验与 CI 守卫脚本
└── deploy.sh   一键源码 / Docker 部署脚本
```

| 文档 | 说明 |
|---|---|
| [**文档中心**](docs/README.md) | 按角色索引全仓文档的主入口 |
| [快速上手](docs/quickstart.md) · [生产实战教程](docs/tutorials/index.md) | 本地演示与生产实践 |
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

## 社区

- [LINUX DO](https://linux.do) — 社区友链；本项目在该社区按开源推广规则进行分享，欢迎交流反馈。
- **QQ 群**：`140441528` — 交流与反馈。

---

<p align="center"><sub>© 2026 LuluDeer · 使用 TypeScript 与 Python 构建</sub></p>

---

📖 **[View English Version](README.md#english) | 查看英文版**
