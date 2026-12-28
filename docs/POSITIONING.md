# AutoCodeFlow — Positioning / 产品定位

> **Audience / 受众**: Engineers, platform owners and teams evaluating self-hosted automation / 评估自托管自动化的工程师、平台负责人与业务团队。
> **Status / 状态**: Stable（稳定） · **Last updated / 最后更新**：2026-12-26
> [English](#english) · [中文](#中文) — When to use a task, an SOP or a digital employee, and what each requires / 如何选择任务、标准作业程序或数字员工，以及各自需要的条件。

## English

**AutoCodeFlow runs scripts, standard operating procedures (SOPs) and digital employees on infrastructure you control.** The control plane schedules work and records decisions; executors do the work on machines that can reach the target systems. You can start with a scheduled script without configuring a model.

### Core product paths

| If you need to… | Start with | What to check |
|---|---|---|
| Run a report every morning or react to a webhook | A [script task](app-development-guide.md) | Is the right executor online? Check the execution status, logs and artifacts, not just the schedule. |
| Repeat a reviewed procedure, such as an inspection with an approval step | A [declarative SOP](design/agent-and-deployment/04-sop-protocol.md) | Define the goal, allowed actions and acceptance criteria. Review the draft before publishing; a chat-generated draft is not a published procedure. |
| Let staff ask an authorized assistant to handle a work item | A [digital employee](atlas/01-apps/admin-api/modules/employee.md) | Publish an immutable version, grant the user access, then check the assigned work, approvals and cost. A grant can narrow the version’s capabilities, not extend them. |
| Coordinate scripts, employees and human decisions across branches | An [orchestration graph](atlas/01-apps/admin-api/modules/orchestration.md) | Specify dependencies, joins and checkpoints. Inspect waiting nodes before retrying: an approval or a missing budget is not a failed script. |

### Current capability matrix

This describes the **source tree**, not every published installer. Check the [platform version](../version.txt), [changelog](../CHANGELOG.md) and [release assets](https://github.com/LuluDeer/AutoCodeFlow/releases) for your deployment. Desktop releases are independent of platform releases.

| Area | Available in source | Deployment boundary |
|---|---|---|
| Scheduling and execution | Cron, fixed intervals, webhooks and dependency graphs; templates, task version rollback, logs and artifacts. Node, Python and desktop executors; private npm and PyPI registries. | In pull mode the executor initiates contact. Push dispatch requires a route from the control plane to the executor. Rolling back task code does not undo external writes. |
| SOPs and workbench | Conversation-to-draft conversion, clarification, approvals, acceptance and revision; [session grants](agent-grant-governance.md) can be inspected and revoked. | Model-backed workflows need a configured provider. A task demo does not validate model access or desktop permissions. |
| Employees and governance | Per-user clones, expiring grants, revocation, delegation, business objects and resource leases; user, employee and node quotas; organizational budgets and approval chains. | Private, role, task and team memory have different scopes. Sharing a private entry with the team requires approval. |
| Orchestration | Fork/join, checkpoints, human and machine gates, pause, resume, retry and takeover. The [run overview](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts) combines session, tool, work item, artifact and cost summaries. | A `degraded` section means unavailable data, not zero activity. Check for unpriced steps before interpreting a cost total. |
| Personal nodes | Device binding, heartbeats and an isolated desktop workbench. Employee sessions support one-time, read-only questions about a file or selected [directory](adr/adr-056-client-employee-directory-access.md). | Directory questions use limited excerpts of eligible top-level text files, not recursive access. The separate workbench file picker is for one file. |
| Desktop GUI automation | Windows (Beta) and Linux X11, including suitably configured Xvfb sessions. | The driver must pass its probe and the application must be allowed. Native Wayland windows and macOS GUI automation are not supported. Installing the desktop client does not grant GUI access. |
| Observability | Prometheus metrics, streaming logs and optional [control-plane tracing](observability/README.md). | Tracing is off by default. `OTEL_ENABLED=true` alone produces local trace logs; add `OTEL_EXPORTER_OTLP_ENDPOINT` to export spans via OTLP/HTTP to your own collector. |
| Integration | [Node and Python SDKs](sdk-guide.md), [CLI](../packages/acf-cli/README.md), [MCP server](../packages/mcp-server/README.md) and [REST API](api-reference.md). | Use the interface and permissions appropriate to the operation. SDK support differs by language. |

### Governance & trust model

- **Decide where data may go.** Self-hosting does not block outbound traffic. Review the destinations for model requests, webhooks, alerts and trace exports. For an intranet-only deployment, use approved internal endpoints and enforce network policy.
- **Separate access from consent.** Role-based access control (RBAC), employee grants and approval policies govern who may act. Local file questions also require a native picker and confirmation. The question and selected text are sent to the configured model through the control plane. Do not approve sensitive content for an unsuitable provider.
- **Plan for intervention.** Check the execution record, approvals and artifacts before retrying work that might have written to another system. A timeline is not a deterministic replay or a transaction rollback.

### Quick local verification

Follow the [Quick Start](quickstart.en.md) for prerequisites, first-start configuration and cleanup. Check that the script exits successfully, the seed summary is complete and the latest `demo-hello-fixed` execution shows `SUCCESS` with logs.

### Explicit non-goals

AutoCodeFlow is not a managed SaaS, a public employee marketplace, an unrestricted autonomous agent, a trace storage backend or a general-purpose analytics engine. For planned work rather than available features, see the [roadmap](ROADMAP.md#english).

---

## 中文

**AutoCodeFlow 让你在自己管理的基础设施上运行脚本、标准作业程序（SOP）和数字员工。** 控制面负责调度和记录决策，执行器在能访问目标系统的机器上处理任务。只想定时跑脚本，无需先配置模型。

### 核心产品路径

| 想解决的问题 | 从哪里开始 | 怎么判断是否符合需求 |
|---|---|---|
| 每天早上生成报表，或收到 Webhook 后执行脚本 | [脚本任务](app-development-guide.md) | 确认目标执行器在线，查看执行状态、日志和产物。只看到排期不代表任务已执行。 |
| 反复执行经过审核的流程，例如带审批的巡检 | [声明式 SOP](design/agent-and-deployment/04-sop-protocol.md) | 写明目标、允许的操作和验收标准。对话生成的是草稿，审核发布后才是可用流程。 |
| 让业务人员请获授权的助手处理工作项 | [数字员工](atlas/01-apps/admin-api/modules/employee.md) | 发布不可变版本，按人授权，再核对工作项、审批与成本。授权只能收窄版本能力，不能额外扩权。 |
| 多条分支需要脚本、员工和人工决策配合 | [显式编排图](atlas/01-apps/admin-api/modules/orchestration.md) | 定义依赖、汇合点和检查点。重试前先看节点在等什么：待审批、缺预算都不等于脚本失败。 |

### 当前能力矩阵

下表描述**当前源码**，不代表每个已发布的安装包都包含这些能力。部署前请核对[平台版本](../version.txt)、[变更记录](../CHANGELOG.md)和[发布产物](https://github.com/LuluDeer/AutoCodeFlow/releases)。桌面端独立发版。

| 能力 | 源码已提供 | 使用边界 |
|---|---|---|
| 调度与执行 | Cron、固定间隔、Webhook 与依赖图；任务模板、版本回滚、日志和产物；Node、Python 与桌面执行器，npm 和 PyPI 私有包仓库。 | 拉取模式由执行器主动连接；推送模式要求控制面能访问执行器。回滚任务代码不会撤销已写入外部系统的数据。 |
| SOP 与工作台 | 会话转草稿、澄清、审批、验收和修订；[会话级免审授权](agent-grant-governance.md)可巡检、撤销。 | 依赖模型的流程需要配置模型服务。示例任务成功不代表模型可用或桌面权限已就绪。 |
| 员工与治理 | 按人隔离的分身、限时授权与回收、委派、业务对象与资源租约；用户、员工、节点配额，以及组织预算与审批链。 | 私有、角色、任务与团队记忆范围不同。将私有记忆共享到团队需要审批。 |
| 显式编排 | 分支与汇合、检查点、人工和机器验收、暂停、恢复、重试和接管。[运行概览](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts)汇总会话、工具调用、工作项、产物与成本。 | 某一项为 `degraded` 表示该项数据不可用，不能按零计算。解读成本合计前，先看是否还有未计价步骤。 |
| 个人节点 | 设备绑定、心跳和独立桌面工作台。员工会话可就单个文件或所选[目录](adr/adr-056-client-employee-directory-access.md)发起一次性只读问答。 | 目录问答仅摘录顶层符合条件的文本文件，受容量限制，不递归读取。独立工作台的文件选择入口仍限单文件。 |
| 桌面 GUI 自动化 | Windows（Beta）与 Linux X11，包括符合条件的 Xvfb 会话。 | 必须通过驱动探测并配置应用白名单。不支持原生 Wayland 窗口或 macOS GUI 自动化。安装桌面端不等于获得 GUI 权限。 |
| 可观测性 | Prometheus 指标、实时日志和可选的[控制面追踪](observability/README.md)。 | 追踪默认关闭。仅设 `OTEL_ENABLED=true` 时记录本地追踪日志；另配 `OTEL_EXPORTER_OTLP_ENDPOINT` 才会通过 OTLP/HTTP 向自备的采集器导出 span。 |
| 开发者集成 | [Node 与 Python SDK](sdk-guide.md)、[CLI](../packages/acf-cli/README.md)、[MCP 服务](../packages/mcp-server/README.md) 和 [REST API](api-reference.md)。 | 按实际操作选择接口并分配所需权限，两种语言的 SDK 能力有差异。 |

### 治理与信任模型

- **先确定数据去向。** 自托管不会自动阻断出站请求。上线前核对模型、Webhook、告警和追踪的接收端。若要求数据不出内网，请使用获准的内网端点，并执行相应的网络策略。
- **区分使用权限与本次同意。** 基于角色的访问控制（RBAC）、员工授权与审批策略决定谁能操作。本地文件问答还需要系统选择器和原生确认；问题和选中的文本会经控制面发给配置的模型。请先确认模型服务适合接收这些内容。
- **重试前核对实际结果。** 对可能写入外部系统的操作，先查执行记录、审批和产物。时间线不能确定性重放每一步，也不提供跨系统事务回滚。

### 本地快速验证

按[快速上手](quickstart.md)准备环境、完成首次配置并了解清理方式。确认脚本成功退出、示例数据汇总完整，再查看 `demo-hello-fixed` 的最新执行是否为 `SUCCESS` 且有日志。

### 明确不做

AutoCodeFlow 不提供托管 SaaS、公开员工市场、无限制的自治代理、追踪存储后端或通用数据分析引擎。尚未交付的方向请看[路线图](ROADMAP.md#中文)。
