# AutoCodeFlow Roadmap / 路线图

> 🌐 **Language**: [English](#english) · [中文](#中文)
> **Audience / 受众**：Developers, platform admins, and community contributors / 关注产品演进方向的开发者、平台管理员与社区贡献者。
> **Status / 状态**：Stable（稳定） · **Last checked / 最后核对**：2026-12-17（校验：本行日期不得早于文内任一 YYYY-MM-DD 日期）
> **Baseline / 版本事实源**：[version.txt](../version.txt) & GitHub Releases — platform `v2.6.0` (Pre-release, 4-package lockstep), desktop executor `desktop-v1.12.4` (Latest Release), Python task helper libraries `0.3.5`（当前平台基线 `v2.6.0` 四包 lockstep 对齐、桌面执行器 `desktop-v1.12.4`、Python 任务辅助库 `0.3.5`）。

---

## English

### 1. Product Positioning & Capability Layers

AutoCodeFlow is a self-hosted, intranet-first automation and digital-employee platform: deterministic tasks, desktop executors, declarative SOPs, and governed digital employees all run on one execution, permission, and audit foundation. See [POSITIONING.md](POSITIONING.md#english) for external positioning and verified capability boundaries.

- **Automation core (stable foundation)**: Consolidate ad-hoc scripts, scheduled tasks, desktop actions, and private dependencies into one observable, rollback-capable, auditable runtime.
- **SOP & Agent collaboration (stable)**: Describe goals and acceptance criteria as declarative SOPs, publish through human approval gates, and execute long-tail workflows on real executors within approval and audit guardrails.
- **Digital employee & explicit orchestration layer (core closed-loop delivered)**: Layer immutable employee versions, per-user grants, isolated Clones, layered quotas and budgets, 4-domain memory, org approval chains, and explicit orchestration graphs onto the existing runtime.
- **Client personal node (core closed-loop delivered)**: Extend the workbench and digital-employee experience to endpoint devices with explicit local consent and cross-user isolation.

#### Current Release Baseline

| Release Track | Current Version | Components & Scope |
|---|---|---|
| Platform mainline | `v2.6.0` (Pre-release) | Control plane, Web console, executors, and 4 lockstep packages (`@autocodeflow/sdk`, `autoflow-sdk`, `@autocodeflow/cli`, `autocodeflow-mcp-server`), matching [version.txt](../version.txt) |
| Desktop executor | `desktop-v1.12.4` (Latest Release) | Electron desktop app, personal node binding, isolated workbench window, and controlled local file access |
| Python task helpers | `0.3.5` | `autocodeflow-{ai,db,http,notify}` independent release track |

### 2. Delivered Milestones

#### 2.1 Automation Core (Stable)

- **Control plane & Web console**: 39-module `admin-api` (NestJS 12 + TypeORM + PostgreSQL 16 + Redis/BullMQ) and `admin-web` (React 19 + Vite 8 + Ant Design 6).
- **Three executor types & dual private registries**: Node executor, Python executor (`uv` dependency management + optional `bwrap` sandbox), Electron desktop executor; bundled Verdaccio npm registry and FastAPI PyPI registry.
- **Scheduling, security & operations loop**: Cron / fixed-rate / Webhook / DAG scheduling, task templates and version rollback, artifact management, RBAC / OIDC / TOTP / API Keys / encrypted credentials, 6-channel alerting, audit logs, and Prometheus metrics; plus the isolated one-command local demo stack (`scripts/demo.sh`).

#### 2.2 SOP & Agent Collaboration (Stable)

- **Full SOP lifecycle**: Declarative SOP drafts, capability registry, human publish approval, executor assignment, multimodal collaborative execution, clarification and acceptance loop, and controlled revision.
- **Governance & workbench entry**: Human approvals, session-level grant governance, ops-Agent failure diagnostics, and a prompt-first conversational workbench (session-to-SOP draft conversion and `?view=cockpit` operational cockpit view).
- **Developer & integration interfaces**: 63-tool MCP Server (`autocodeflow-mcp-server`), 74-command `acf` CLI (`@autocodeflow/cli`), and Node / Python SDKs.

#### 2.3 Digital Employees & Explicit Orchestration (Core Closed-Loop Delivered)

- **Employees, grants & governance**: Employee entities with immutable versions; per-user grants (batch grant/revoke, automatic expiration, self-service request-approval, one-action offboarding revocation); 3-layer quotas (`user` / `employee` / `node`); and 4-domain memory (`private` / `team` / `role` / `task`, with admin-approved team promotion).
- **Org, objects & cost**: Isolated per-user Clones and employee brain decisions (`/employee-decisions`), business objects / work items / fencing-token resource leases, org hierarchy with L2 manager approval chains, hierarchical budget allocation, and cost reports.
- **Explicit orchestration graphs (`Orchestration`)**: Directed orchestration graphs, Fork-Join, checkpoints, human and machine gates, node-level `pause` / `resume` / `retry` / `takeover` intervention; real transports covering `agent` / `script` / `sop` / `human_approval` / `wait_event` / `merge`, backed by reconciler loops and SLA escalation notifications.

#### 2.4 Client Personal Node & Local Capabilities (Core Closed-Loop Delivered)

- **Personal node binding & isolation**: Idempotent device-fingerprinted registration, heartbeats, automatic offline reporting on screen lock or exit, and personal-node isolation dispatch gates.
- **Workbench & controlled local access**: Isolated desktop workbench window and `AcfConsole` employee session entry; read-only local file access gated by the OS native file picker, native confirmation, and capability audit logs.

### 3. Near-Term Priorities (P0 / P1)

#### P0: Correctness, Security & Client Delivery Loop

| Focus | Current Boundary | Next Milestone | Reference |
|---|---|---|---|
| **On-demand desktop runtime & package slimming** | On-demand download does not unpack archives yet, so Playwright Chromium remains bundled (macOS `.dmg` size ceiling 240 MiB, enforced by `scripts/check-desktop-installer-size.mjs`). | Complete runtime manifest verification and archive extraction, remove the bundled browser from initial installers, and hold the installer size baseline. | [desktop-package-slimming.md](plan/desktop-package-slimming.md) |
| **Tiered client local capability authorization** | Local capability authorization currently covers read-only local file access only. | Expand directory-level and local desktop capability grants for digital employees under least-privilege and explicit-consent principles, while strengthening cross-user personal-node isolation checks. | [client-employee-local-file-access-v1.md](plan/client-employee-local-file-access-v1.md) |
| **Windows desktop GUI stabilization** | The desktop GUI driver currently supports Linux X11/Xvfb and Windows (Beta). | Close focus control, application allowlisting, and screen-lock / disconnect recovery gaps on interactive Windows desktops to reach stable readiness. | [design/agent-and-deployment/](design/agent-and-deployment/README.md) |

#### P1: Observability, Cross-Platform Evolution & Ops Experience

| Focus | Current Boundary | Next Milestone | Reference |
|---|---|---|---|
| **Distributed tracing OTLP / Jaeger export** | Currently provides W3C `traceparent` propagation and in-process `[trace]` logs only; OTLP / Jaeger export is not wired. | Add standard OTLP span export and sampling controls for end-to-end trace visualization across control plane, orchestration, and executors. | [observability/README.md](observability/README.md) |
| **Cross-platform desktop GUI evolution** | Linux Wayland and macOS do not advertise the `gui` capability yet. | After stabilizing the Windows track, evaluate and phase in governed GUI drivers and permission prompts for Wayland and macOS. | [13-executor-gui-macos.md](design/agent-and-deployment/13-executor-gui-macos.md) |
| **Orchestration ops & stability polish** | Core node transports and interventions are delivered; graph-level finalization and inbox linkage are still being refined. | Deliver automatic graph settlement once all nodes reach terminal states, tighten operational inbox and intervention workflows, and harden high-frequency workbench and list views. | [employee-orchestration-p4-tasks.md](plan/employee-orchestration-p4-tasks.md) |

### 4. Mid- to Long-Term Exploration (P2)

- **Multi-environment isolation & governed promote**: Build on existing staging orchestration to explore `dev` / `staging` / `prod` configuration isolation and auditable one-click promotion.
- **Visual scheduling calendar**: Provide a schedule calendar and conflict preview view for high-frequency tasks and complex maintenance windows.
- **Elastic container / Kubernetes executors**: Evaluate on-demand elastic containerized executors once concrete production and community demand warrants it.
- **Cross-employee collaboration & multi-tenant boundaries**: Explore higher-order cross-role collaboration governance and memory boundaries with explicit isolation and audit semantics.

### 5. North-Star & Leading Metrics

**North-Star Metric**: Weekly automated executions that produce verifiable business outcomes (with artifacts, evidence, and business confirmation). Definitions live in [north-star-business-confirmed.md](plan/north-star-business-confirmed.md) and [ttfv-funnel-instrumentation.md](plan/ttfv-funnel-instrumentation.md).

| Leading Metric | Target | Collection Entry |
|---|---|---|
| Median TTFV (install to first successful execution) | ≤ 10 min | [ttfv-funnel-instrumentation.md](plan/ttfv-funnel-instrumentation.md) |
| 24h activation rate | ≥ 60% | `scripts/metrics-health-collect.mjs` |
| W4 instance retention | ≥ 40% | [w4-retention.md](plan/w4-retention.md) |
| Desktop SOP success rate / human takeover rate | ≥ 90% / ≤ 10% | [sop-success-rate.md](plan/sop-success-rate.md) |

> Collection is fail-closed: missing real samples report `no_data` (never treated as passing). Health-check rules are specified in [metrics-health.md](plan/metrics-health.md) and [metrics-health-collect.md](plan/metrics-health-collect.md).

### 6. Explicit Non-Goals

- **No digital-employee shell detached from the automation core**: Scheduling, executors, and the auditable runtime remain the platform's foundation.
- **No managed SaaS or public multi-tenant employee marketplace**: Self-hosted, intranet-reachable deployment with data staying in the user's environment is non-negotiable.
- **No unguarded autonomous execution**: Version publishing, capability grants, and sensitive writes stay behind human approvals or explicit policy gates; models cannot self-escalate privileges or bypass audit.
- **No surface-area inflation for vanity counts**: MCP tools, CLI commands, and REST endpoints are added based on real workflow value, not headcount targets.
- **No Spark / Flink-class big-data compute engine and no general BI reporting suite.**

### 7. Contributing

1. Run `./scripts/demo.sh` first to experience the full isolated local stack, then open an Issue or PR aligned with near-term priorities or [OPEN-DECISIONS.md](OPEN-DECISIONS.md).
2. For feature proposals or PRs, describe the concrete use case, expected acceptance criteria, and boundary constraints.
3. Contribution rules, local development setup, and test gates live in [CONTRIBUTING.md](../CONTRIBUTING.md) and [development.md](development.md).

---

## 中文

### 一、产品定位与能力分层

AutoCodeFlow 是一套面向内网自托管的自动化调度与数字员工平台：确定性任务、桌面执行器、声明式 SOP 与受治理的数字员工运行在同一套执行、权限与审计底座之上。完整对外定位与能力边界见 [POSITIONING.md](POSITIONING.md#中文)。

- **自动化调度核心（稳定底座）**：把零散脚本、定时任务、桌面操作与私有依赖收敛到可观测、可回滚、可审计的统一运行时。
- **SOP 与 Agent 协作（稳定）**：用声明式 SOP 描述目标与验收标准，经人工发布闸进入真实执行器，在审批与审计护栏内完成长尾操作。
- **数字员工与显式编排层（核心闭环已交付）**：在既有底座上叠加岗位版本、按人授权、分身隔离、配额预算、四域记忆、组织审批与显式编排图。
- **客户端个人节点（基础闭环已交付）**：将工作台与员工能力延伸到终端设备，以显式授权与跨用户隔离承载本地协作。

#### 当前发布基线

| 发布线 | 当前版本 | 包含组件与形态 |
|---|---|---|
| 平台主线 | `v2.6.0`（Pre-release） | 控制面、Web 中台、执行器与四包 lockstep（`@autocodeflow/sdk`、`autoflow-sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server`），与 [version.txt](../version.txt) 一致 |
| 桌面执行器 | `desktop-v1.12.4`（Latest Release） | Electron 桌面端、个人节点绑定、独立工作台窗口与本地文件受控访问 |
| Python 任务辅助库 | `0.3.5` | `autocodeflow-{ai,db,http,notify}` 独立版本线 |

### 二、已交付里程碑

#### 1. 自动化调度核心（稳定）

- **控制面与中台界面**：39 模块 `admin-api`（NestJS 12 + TypeORM + PostgreSQL 16 + Redis/BullMQ）与 `admin-web`（React 19 + Vite 8 + Ant Design 6）。
- **三类执行器与双私服**：Node 执行器、Python 执行器（`uv` 依赖管理 + 可选 `bwrap` 沙箱）、Electron 桌面执行器；内置 Verdaccio npm 与自研 FastAPI PyPI 双私服。
- **调度、安全与运维闭环**：Cron / 固定间隔 / Webhook / DAG 调度、任务模板与版本回滚、产物管理、RBAC / OIDC / TOTP / API Key / 凭据加密、6 渠道告警通知、审计日志与 Prometheus 指标；提供 `scripts/demo.sh` 一键隔离本地体验栈。

#### 2. SOP 与 Agent 协作（稳定）

- **SOP 全生命周期**：声明式 SOP 草稿、能力注册表、人工发布审批、执行器指派、多模态协作执行、澄清与验收闭环、受控版本修订。
- **治理与交互入口**：人工审批与会话级免审授权治理、运营 Agent 故障诊断、Prompt-first 对话工作台（支持会话转 SOP 草稿与 `?view=cockpit` 驾驶舱视图）。
- **开发与集成接口**：63 工具 MCP Server（`autocodeflow-mcp-server`）、74 命令 `acf` CLI（`@autocodeflow/cli`）以及 Node / Python 双 SDK。

#### 3. 数字员工与显式编排（核心闭环已交付）

- **员工、授权与治理**：员工实体与不可变版本、按人授权（批量授权/撤销、到期自动失效、自助申请审批、一键离职回收）、三层配额（`user` / `employee` / `node`）与四域记忆（`private` / `team` / `role` / `task`，含团队记忆升格审批）。
- **组织、对象与成本**：分身（Clone）隔离与主脑裁决（`/employee-decisions`）、业务对象 / 工作项 / 资源租约（Fencing Token）、组织架构与 L2 主管审批链、层级预算分配与成本报表。
- **显式编排图（Orchestration）**：支持有向编排图、Fork-Join、检查点（Checkpoint）、人工与机器闸门、节点级 `pause` / `resume` / `retry` / `takeover` 干预；真实传输层已覆盖 `agent` / `script` / `sop` / `human_approval` / `wait_event` / `merge` 节点，并配套 Reconciler 对账与 SLA 升级通知。

#### 4. 客户端个人节点与本地能力（基础闭环已交付）

- **个人节点绑定与隔离**：桌面端支持设备指纹幂等注册、心跳保活、锁屏与退出自动离线，以及个人节点隔离派发闸。
- **工作台与受控本地访问**：独立工作台窗口与 `AcfConsole` 员工会话入口已落地；支持只读本地文件访问（OS 原生文件选择器 + 原生确认 + 能力审计）。

### 三、近期重点（P0 / P1）

#### P0：正确性、安全与客户端交付闭环

| 方向 | 当前边界 | 下一步目标 | 参考入口 |
|---|---|---|---|
| **桌面运行时按需下载闭环与瘦身** | 按需下载尚未实现压缩包解压，Playwright Chromium 仍随包打包（macOS `.dmg` 体积硬闸 240 MiB，见 `scripts/check-desktop-installer-size.mjs`）。 | 补齐运行时清单校验与压缩包解压流程，移除首装随包浏览器并守住安装包体积基线。 | [desktop-package-slimming.md](plan/desktop-package-slimming.md) |
| **客户端本地能力分级扩展** | 当前本地能力授权仅覆盖只读本地文件访问。 | 按最小权限与显式确认原则，扩展面向数字员工的目录级与本地桌面能力授权，并持续加强个人节点跨用户隔离验证。 | [client-employee-local-file-access-v1.md](plan/client-employee-local-file-access-v1.md) |
| **Windows 桌面 GUI 稳定化** | 桌面 GUI 驱动当前支持 Linux X11/Xvfb 与 Windows（Beta）。 | 补齐 Windows 真实交互桌面下的焦点控制、应用白名单与锁屏/断连恢复边界，推进至稳定可用。 | [design/agent-and-deployment/](design/agent-and-deployment/README.md) |

#### P1：可观测性、跨平台演进与运营体验

| 方向 | 当前边界 | 下一步目标 | 参考入口 |
|---|---|---|---|
| **分布式追踪 OTLP / Jaeger 外发** | 当前仅具备 W3C `traceparent` 透传与进程内 `[trace]` 日志，未接入 OTLP / Jaeger 外发。 | 补齐标准 OTLP Span 导出与采样配置，实现跨控制面、编排与执行器的端到端链路可视化。 | [observability/README.md](observability/README.md) |
| **桌面跨平台 GUI 演进** | Linux Wayland 与 macOS 暂不上报 `gui` 能力。 | 在 Windows 主线收口后，分阶段评估并推进 Wayland / macOS 的受控 GUI 驱动与权限提示路径。 | [13-executor-gui-macos.md](design/agent-and-deployment/13-executor-gui-macos.md) |
| **编排运营与稳定性打磨** | 核心节点与干预闭环已交付，图级收束与收件箱联动仍在完善。 | 推进全节点终态后的编排图自动收束、运营收件箱与干预面的无缝衔接，以及高频工作台与列表场景的稳定性优化。 | [employee-orchestration-p4-tasks.md](plan/employee-orchestration-p4-tasks.md) |

### 四、中长期探索（P2）

- **多环境隔离与受控 Promote**：在现有 staging 编排基础上，探索 `dev` / `staging` / `prod` 配置隔离与可审计的一键晋升流程。
- **可视化调度日历**：面向高频任务与复杂维护窗口，提供直观的排期日历与冲突预览视图。
- **弹性容器 / Kubernetes 执行器**：在有明确生产与社区场景驱动时，评估按任务弹性扩缩的容器化执行器形态。
- **跨员工协作与多租户边界演进**：在明确隔离与审计语义的前提下，探索更高阶的跨角色协作治理与记忆边界。

### 五、北极星与先行指标

**北极星指标**：每周产生可验证业务结果（有产物、有证据、被业务确认）的自动化运行数，口径见 [north-star-business-confirmed.md](plan/north-star-business-confirmed.md) 与 [ttfv-funnel-instrumentation.md](plan/ttfv-funnel-instrumentation.md)。

| 先行指标 | 目标值 | 采集入口 |
|---|---|---|
| TTFV 中位数（安装到首次成功执行） | ≤ 10 分钟 | [ttfv-funnel-instrumentation.md](plan/ttfv-funnel-instrumentation.md) |
| 24h 激活率 | ≥ 60% | `scripts/metrics-health-collect.mjs` |
| W4 实例留存率 | ≥ 40% | [w4-retention.md](plan/w4-retention.md) |
| 桌面 SOP 成功率 / 人工接管率 | ≥ 90% / ≤ 10% | [sop-success-rate.md](plan/sop-success-rate.md) |

> 采集口径坚持 fail-closed：无真实样本时标记 `no_data`（不视作达标），健康度判定规则见 [metrics-health.md](plan/metrics-health.md) 与 [metrics-health-collect.md](plan/metrics-health-collect.md)。

### 六、明确不做（Non-goals）

- **不做脱离自动化底座的纯数字员工壳子**：定时调度、执行器与审计运行时始终是平台根基。
- **不做托管 SaaS 或公开多租户员工市场**：坚持内网可达、数据留在用户环境内的自托管定位。
- **不做无护栏的自治执行**：版本发布、能力授权与敏感写入坚持人工审批或显式策略闸门，模型不得自我提权或绕过审计。
- **不为堆数量膨胀接口面**：MCP 工具、CLI 命令与 REST 端点按真实使用收益准入，不追求数字增长。
- **不做 Spark / Flink 级大数据计算引擎，也不做通用 BI 报表套件。**

### 七、参与共建

1. 先运行 `./scripts/demo.sh` 体验完整本地隔离栈，再结合本文近期重点或 [待决策清单](OPEN-DECISIONS.md) 提 Issue / PR。
2. 提交功能提案或 PR 时，请说明真实使用场景、预期验收标准与边界约束。
3. 贡献流程、开发环境与测试守卫见 [CONTRIBUTING.md](../CONTRIBUTING.md) 与 [development.md](development.md)。
