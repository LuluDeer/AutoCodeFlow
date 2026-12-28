# AutoCodeFlow — Positioning / 产品定位

> **Audience / 受众**: Engineers, platform owners and teams evaluating self-hosted automation / 评估自托管自动化的工程师、平台负责人与业务团队。
> **Status / 状态**: Stable（稳定） · **Last checked / 最后核对**：2026-12-28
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
| Scheduling and execution | Cron, fixed intervals, webhooks, email/IM inbound triggers and dependency graphs (with DAG blast-radius simulation); maintenance windows, cross-environment config promotion, declarative automation rules & ops recipes, runbook packs, templates, task version rollback, webhook reliable outbox & delivery diagnostics, logs and artifacts. Node, Python, Shell and desktop executors; private npm and PyPI registries; dual-executor Prometheus `/metrics`, graceful `/api/drain`, egress probing & sandbox self-test, streaming secret scrubbing and DNS-pinning SSRF protection. | In pull mode the executor initiates contact. Push dispatch requires a route from the control plane to the executor. Rolling back task code or promoting configuration does not undo external writes. |
| SOPs and workbench | Conversation-to-draft conversion, clarification, approvals, acceptance and revision; Plan mode & task team checklist, split-screen comparison, session branching/rewind and ephemeral sessions, model presets & multi-model arena, context budget pinning & compaction preview, tool sandbox preflight, live artifact canvas, offline Mermaid/chart & diff rendering, cross-session search, sub-session peek and session flamegraph profiling; [session grants](agent-grant-governance.md) can be inspected and revoked. | Model-backed workflows need a configured provider. A task demo does not validate model access, sandbox boundaries or desktop permissions. |
| Employees, collaboration and knowledge memory | Per-user clones, expiring grants, revocation, delegation, business objects and resource leases; user, employee and node quotas; organizational budgets and approval chains; multi-employee roundtable collaboration, 7×24 shift roster & handoff briefs, employee goals & proactive digests, skill matrix & handoff planning; memory half-life decay & crystallizer; enterprise knowledge base with hybrid RAG faithfulness verification. | Private, role, task and team memory have different scopes. Sharing a private entry with the team requires approval. Knowledge-base retrieval depends on indexed sources and configured embedding routes. |
| Orchestration | Fork/join, checkpoints, human and machine gates, pause, resume, retry and takeover. The [run overview](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts) combines session, tool, work item, artifact and cost summaries. | A `degraded` section means unavailable data, not zero activity. Check for unpriced steps before interpreting a cost total. |
| LLM gateway and enterprise governance | Multi-protocol LLM gateway (OpenAI-compatible `/api/v1/*` and Anthropic `/api/v1/messages` bridge), encrypted credential pool & fallback drills, reversible masking & egress firewall (DLP), bidirectional AI safety guardrails, approval auto-policy & SLA escalation ladder, declarative permission rules & unified policy provenance, SCIM 2.0 directory sync, compliance evidence export (SOC2 / ISO-27001 SHA-256 hash chain), data retention & legal holds, privacy requests (DSAR), incident war room & postmortem generation. | Gateway policies, guardrails and DLP only govern traffic routed through AutoCodeFlow. Compliance evidence exports reflect platform-recorded audit trails and do not replace external legal review. |
| Personal nodes and local engineering workstation | Three-mode desktop client (local workbench / executor / digital-employee personal node); device binding, heartbeats, isolated desktop workbench and local browser bridge; declarative Hooks/MCP inspector, Git worktree isolation, Shell AST policy & structured Plan exit, local background tasks, OSC 133 terminal command-block gutter, offline binary preview, encrypted backup vault, Local Doctor diagnostics, quit guard, file-watcher triggers and Quick Ask. Employee sessions support one-time, read-only questions about a file or selected [directory](adr/adr-056-client-employee-directory-access.md). | Directory questions use limited excerpts of eligible top-level text files, not recursive access. The separate workbench file picker is for one file. Local workstation features operate within explicit host permissions and do not imply unrestricted remote control. |
| Desktop GUI automation | Windows (Beta) and Linux X11, including suitably configured Xvfb sessions. | The driver must pass its probe and the application must be allowed. Native Wayland windows and macOS GUI automation are not supported. Installing the desktop client does not grant GUI access. |
| Observability | Prometheus metrics, GenAI OpenTelemetry traces, configuration drift checks, sanitized diagnostic bundles, three-lane traffic isolation, streaming logs, dual-executor `/metrics` & runtime telemetry, and optional [control-plane tracing](observability/README.md). | Control-plane OTLP export is off by default. `OTEL_ENABLED=true` alone produces local trace logs; add `OTEL_EXPORTER_OTLP_ENDPOINT` to export spans via OTLP/HTTP to your own collector. |
| Integration | [Node and Python SDKs](sdk-guide.md), [CLI](../packages/acf-cli/README.md) (161 leaf commands across 38 domains / 145 subcommands), [MCP server](../packages/mcp-server/README.md) (100 tools across 27 domains + 5 Resources + 7 Prompts) & virtual MCP Hub, [A2A protocol](atlas/05-interfaces/a2a-protocol.md) Agent Card & webhook callbacks, and [REST API](api-reference.md). | Use the interface and permissions appropriate to the operation. SDK support differs by language, and destructive MCP tools are disabled by default. |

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
| 调度与执行 | Cron、固定间隔、Webhook、邮件与 IM 入站触发及依赖图（含依赖 DAG 爆炸半径模拟）；维护窗口、跨环境配置晋升、声明式自动化规则与运维配方、运行手册包、任务模板、版本回滚、Webhook 可靠发件箱与投递诊断、日志与产物；Node、Python、Shell 与桌面执行器，npm 与 PyPI 私有包仓库；双端执行器 Prometheus `/metrics`、优雅排空 `/api/drain`、出网探测与沙箱自检、流式密钥脱敏及 DNS Pinning SSRF 防护。 | 拉取模式由执行器主动连接；推送模式要求控制面能访问执行器。回滚任务代码或晋升配置不会撤销已写入外部系统的数据。 |
| SOP 与工作台 | 会话转草稿、澄清、审批、验收和修订；Plan 模式与任务团队清单、分屏对比、会话分支/回溯与无痕会话、模型预设与多模型竞技场、上下文预算固定与压缩预览、工具沙箱预检、产物实时画布、离线 Mermaid/图表与 Diff、跨会话检索、子会话窥视、会话火焰图剖析；[会话级免审授权](agent-grant-governance.md)可巡检、撤销。 | 依赖模型的流程需要配置模型服务。示例任务成功不代表模型可用、沙箱策略已收敛或桌面权限已就绪。 |
| 员工、协作与知识记忆 | 按人隔离的分身、限时授权与回收、委派、业务对象与资源租约；用户、员工、节点配额，以及组织预算与审批链；多数字员工圆桌协作、7×24 值守排班与交接、员工目标与主动汇报、技能矩阵与交接规划；记忆半衰期衰减与结晶器；企业知识库与混合 RAG 忠实度校验。 | 私有、角色、任务与团队记忆范围不同。将私有记忆共享到团队需要审批。知识库检索效果依赖已入库语料与配置的向量模型路由。 |
| 显式编排 | 分支与汇合、检查点、人工和机器验收、暂停、恢复、重试和接管。[运行概览](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts)汇总会话、工具调用、工作项、产物与成本。 | 某一项为 `degraded` 表示该项数据不可用，不能按零计算。解读成本合计前，先看是否还有未计价步骤。 |
| LLM 网关与企业治理 | 多协议 LLM 网关（OpenAI 兼容 `/api/v1/*` 与 Anthropic `/api/v1/messages` 桥接）、加密凭据池与故障演练、可逆脱敏与出站防火墙（DLP）、AI 双向安全护栏、审批自动策略与 SLA 升级阶梯、声明式权限规则与策略溯源、SCIM 2.0 目录同步、合规证据包导出（SOC2 / ISO-27001 SHA-256 哈希链）、数据保留与法律保留、隐私请求（DSAR）、事故作战室与复盘。 | 网关策略、安全护栏与 DLP 仅对经由 AutoCodeFlow 路由的流量生效。合规证据包反映平台审计留痕，不能替代外部法务与第三方审计结论。 |
| 个人节点与本地工程工作站 | 三模式桌面端（本地工作台 / 执行器 / 数字员工个人节点）；设备绑定、心跳、独立桌面工作台与本地浏览器桥接；声明式 Hooks/MCP 检视、Git Worktree 隔离、Shell AST 策略与结构化 Plan 退出、本地后台任务、OSC 133 终端命令块导轨、离线二进制预览、加密备份库、Local Doctor 自检、退出守卫、文件监听触发器与 Quick Ask。员工会话可就单个文件或所选[目录](adr/adr-056-client-employee-directory-access.md)发起一次性只读问答。 | 目录问答仅摘录顶层符合条件的文本文件，受容量限制，不递归读取。独立工作台的文件选择入口仍限单文件。本地工作站能力受宿主机权限边界约束，不授予无限制远控权。 |
| 桌面 GUI 自动化 | Windows（Beta）与 Linux X11，包括符合条件的 Xvfb 会话。 | 必须通过驱动探测并配置应用白名单。不支持原生 Wayland 窗口或 macOS GUI 自动化。安装桌面端不等于获得 GUI 权限。 |
| 可观测性 | Prometheus 指标、GenAI OpenTelemetry 追踪、配置漂移检查、脱敏诊断包、三泳道流量隔离、实时日志、双端执行器 `/metrics` 与运行时遥测，以及可选的[控制面追踪](observability/README.md)。 | 控制面 OTLP 导出默认关闭。仅设 `OTEL_ENABLED=true` 时记录本地追踪日志；另配 `OTEL_EXPORTER_OTLP_ENDPOINT` 才会通过 OTLP/HTTP 向自备的采集器导出 span。 |
| 开发者集成 | [Node 与 Python SDK](sdk-guide.md)、[CLI](../packages/acf-cli/README.md)（161 叶子命令，38 域 / 145 子命令）、[MCP 服务](../packages/mcp-server/README.md)（100 工具，27 域 + 5 Resources + 7 Prompts）与虚拟 MCP Hub、[A2A 协议](atlas/05-interfaces/a2a-protocol.md) Agent Card 与 Webhook 回调、[REST API](api-reference.md)。 | 按实际操作选择接口并分配所需权限；两种语言的 SDK 能力有差异，MCP 破坏性工具默认关闭。 |

### 治理与信任模型

- **先确定数据去向。** 自托管不会自动阻断出站请求。上线前核对模型、Webhook、告警和追踪的接收端。若要求数据不出内网，请使用获准的内网端点，并执行相应的网络策略。
- **区分使用权限与本次同意。** 基于角色的访问控制（RBAC）、员工授权与审批策略决定谁能操作。本地文件问答还需要系统选择器和原生确认；问题和选中的文本会经控制面发给配置的模型。请先确认模型服务适合接收这些内容。
- **重试前核对实际结果。** 对可能写入外部系统的操作，先查执行记录、审批和产物。时间线不能确定性重放每一步，也不提供跨系统事务回滚。

### 本地快速验证

按[快速上手](quickstart.md)准备环境、完成首次配置并了解清理方式。确认脚本成功退出、示例数据汇总完整，再查看 `demo-hello-fixed` 的最新执行是否为 `SUCCESS` 且有日志。

### 明确不做

AutoCodeFlow 不提供托管 SaaS、公开员工市场、无限制的自治代理、追踪存储后端或通用数据分析引擎。尚未交付的方向请看[路线图](ROADMAP.md#中文)。
