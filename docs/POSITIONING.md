# AutoCodeFlow — Positioning / 产品定位

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Audience / 受众**: Engineers, platform owners, and evaluators comparing self-hosted automation platforms / 评估与对比自托管自动化平台的工程师、平台负责人与架构师。
> **Status / 状态**: Stable（稳定） · **Last checked / 最后核对**：2026-12-17
> External product positioning and verified capability boundaries. Internal plans, ADRs, and handoff logs live under `docs/` as working records rather than marketing claims. / 对外产品定位与经核实的真实能力边界；内部规划、ADR 与交接记录仅作为 `docs/` 下的工作台账，不作对外宣传口径。

---

## English

### The one promise

**A self-hosted automation platform inside your network — scheduled scripts, desktop executors, and declarative SOPs on one auditable runtime, extended with governed digital employees and explicit orchestration on the same foundation.**

The **automation core** is the stable primary foundation. **SOP & Agent collaboration**, the **digital-employee and explicit orchestration layer**, and **client personal nodes** all run on the same scheduler, executors, permission gates, and audit trail — additive capabilities, not a separate stack.

### Primary audience

- **Ops and automation engineers** — replace ad-hoc crontabs with observable jobs, automate internal systems without APIs, and run audited SOPs across Node, Python, and desktop executors. Comfortable with Docker and a CLI.
- **Platform admins and governance owners** — self-host the control plane and private registries, manage RBAC/OIDC/credentials, publish immutable employee versions, configure scoped grants, layered quotas, org hierarchy, and hierarchical budgets.
- **Business users and process owners** — work in a prompt-first conversational workbench, invoke granted digital employees, handle approvals, convert validated sessions into SOP drafts, and monitor operations through the cockpit view without authoring Cron expressions or glue scripts.

### Core product paths

1. **Automation core path (stable).** Start an isolated local stack with `./scripts/demo.sh` → instantiate a template or script task → schedule via Cron, fixed-rate, Webhook, or DAG → pull-based executors run work inside your network → review logs, artifacts, 6-channel alerts, and ops-Agent diagnostics.
2. **SOP & Agent collaboration path (stable).** Author a declarative SOP from chat or a screen recording → pass the human publish gate → assign to an executor → run multimodal execution with clarifications, human approvals, and machine acceptance → inspect the audited timeline and iterate via controlled revisions, or integrate via the 63-tool MCP Server and 74-command `acf` CLI.
3. **Digital employee & explicit orchestration path (core closed-loop delivered).** Admins define employees and publish immutable versions → issue scoped per-user grants (batch, expiry, request-approval, one-action offboarding) → business users collaborate with isolated per-user Clones backed by employee brain decisions (`/employee-decisions`), business objects, work items, fencing-token resource leases, 3-layer quotas (`user` / `employee` / `node`), 4-domain memory (`private` / `team` / `role` / `task` with admin-approved team promotion), org hierarchy with L2 manager approval chains, hierarchical budget allocation and cost reporting, and explicit `Orchestration` graphs (Fork-Join, checkpoints, human/machine gates, node-level intervention, real transports, reconciler, and SLA escalation).
4. **Client personal node path (core delivered, local capabilities expanding).** The desktop app binds a device-fingerprinted personal node with heartbeat, automatic offline reporting, and isolation dispatch gates; opens an isolated workbench window with `AcfConsole` employee session entry; and supports audited read-only local file access via OS file picker and native confirmation.

### Current capability matrix

Baseline as of 2026-12-17: platform `v2.6.0` (Pre-release, matching `version.txt` and lockstep SDK/CLI/MCP packages), desktop executor `desktop-v1.12.4`, Python task helper libraries `0.3.5`.

#### Automation core (stable)

| Capability | Status | What works today |
|---|---|---|
| Control plane & UI | Stable | 39-module `admin-api` (NestJS 12, TypeORM, PostgreSQL 16, Redis/BullMQ) and `admin-web` (React 19, Vite 8, Ant Design 6). |
| Scheduling & runtime | Stable | Cron, fixed-rate, Webhook, and DAG scheduling; templates, version rollback, artifacts; Node, Python (`uv` + optional `bwrap` sandbox), and Electron desktop pull executors. |
| Private registries | Stable | Bundled Verdaccio npm registry and FastAPI PyPI registry for air-gapped or internal dependency workflows. |
| Security & governance | Stable | RBAC, OIDC SSO, TOTP, API Keys, encrypted credentials, 6-channel alerting and notifications, and append-only audit trail. |
| Observability | Partial | Prometheus metrics, SSE log streaming, and W3C `traceparent` propagation with in-process `[trace]` logs. **Boundary**: OTLP/Jaeger export is not wired yet. |

#### SOP & Agent collaboration (stable)

| Capability | Status | What works today |
|---|---|---|
| Declarative SOP lifecycle | Stable | Draft, human publish gate, capability registry, assignment, multimodal executor collaboration, clarifications, acceptance, and controlled revision. |
| Approvals & grant governance | Stable | Human approval workflows, four-eyes controls, and session-level grant governance with inspection, revocation, and audit. |
| Conversational workbench | Stable | Prompt-first session stream, session-to-SOP draft conversion, ops Agent diagnostics, and operational cockpit view (`?view=cockpit`). |
| Developer interfaces | Stable | 63-tool MCP Server (`autocodeflow-mcp-server`), 74-command `acf` CLI (`@autocodeflow/cli`), and Node/Python SDKs (`@autocodeflow/sdk`, `autoflow-sdk`). |

#### Digital employee & explicit orchestration (core closed-loop delivered)

| Capability | Status | What works today |
|---|---|---|
| Employees, versions & grants | Delivered | Employee lifecycle with immutable versions; per-user narrow-only grants with batch operations, expiry, request-approval workflow, and one-action offboarding revocation. |
| Clones, objects & leases | Delivered | Isolated per-user Clones, employee brain decisions (`/employee-decisions`), business objects, work items, and fencing-token resource leases. |
| Quotas, memory & org budgets | Delivered | 3-layer quotas (`user` / `employee` / `node`), 4-domain memory (`private` / `team` / `role` / `task` with approved team promotion), org hierarchy with L2 manager approval chains, hierarchical budget allocation, and cost reports. |
| Explicit orchestration graph | Delivered | `Orchestration` graphs with Fork-Join, checkpoints, human and machine gates, node-level `pause` / `resume` / `retry` / `takeover`, real transports for `agent` / `script` / `sop` / `human_approval` / `wait_event` / `merge`, reconciler, and SLA escalation notifications. |

#### Client personal node & desktop boundaries

| Capability | Status | What works today & honest boundaries |
|---|---|---|
| Personal node & workbench window | Delivered | Device-fingerprinted registration, heartbeat, automatic offline handling, isolation dispatch gates, isolated desktop workbench window, and `AcfConsole` employee session entry. |
| Local capability authorization | Expanding | Read-only local file access works with OS picker, native confirmation, and audit logging. Broader local desktop capabilities for digital employees are still being expanded. |
| Desktop GUI driver | Platform-scoped | Supports Windows (Beta) and Linux X11/Xvfb. **Boundary**: Linux Wayland and macOS do not advertise the `gui` capability yet. |
| Desktop runtime packaging | In progress | **Boundary**: On-demand runtime download does not unpack archives yet, so Playwright Chromium remains bundled (macOS `.dmg` size ceiling 240 MiB). |

### Governance & trust model

- **Intranet-first pull architecture**: Executors poll the control plane for work and control commands; no inbound public ports are required on worker hosts.
- **Narrow-only capability ceiling**: Published employee versions are immutable; per-user grants can only narrow capabilities and quotas, never widen them.
- **Fail-closed operational guards**: Layered quotas (`user` / `employee` / `node`), hierarchical budget reservation and settlement, fencing-token leases on shared business objects, and explicit human publish/approval gates prevent runaway execution.
- **Explicit local-device consent**: Personal nodes reject cross-user task dispatch, and local file reads require an OS picker, native user confirmation, and an audit entry.

### Quick local verification

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh
```

- `scripts/demo.sh` boots an isolated local stack (leaving your `.env` untouched), seeds demo tasks and SOPs, runs an end-to-end execution, and prints the UI URL (`http://localhost:8088`), API docs (`http://127.0.0.1:3105/api/docs`), and admin password.
- Stop or clean the demo stack with `./scripts/demo.sh --down` or `./scripts/demo.sh --reset`.
- To explore the digital-employee workbench on the same stack, run `scripts/demo-employee-desk-seed.mjs`.
- Full walkthrough and upcoming priorities: [quickstart.en.md](quickstart.en.md) and [ROADMAP.md](ROADMAP.md#english).

### Explicit non-goals

- **Not a managed SaaS or public multi-tenant employee marketplace** — self-hosted and intranet-first by design.
- **Not a digital-employee wrapper without an execution core** — the automation scheduler, executors, and audit trail remain the primary foundation.
- **Not an unrestricted autonomous agent or org designer** — admins publish versions and issue grants; grants only narrow capabilities; sensitive actions remain gated and audited.
- **Not a deterministic step-by-step replay engine** — run timelines reflect stored timestamps, checkpoints, and artifacts rather than VM-level execution replay.
- **Not an OTLP/Jaeger trace backend today** — W3C `traceparent` propagates and spans are written to in-process `[trace]` logs only.
- **Not a cross-platform Wayland or macOS GUI driver today** — GUI automation currently targets Windows (Beta) and Linux X11/Xvfb.
- **Not a Spark/Flink big-data processing engine or general BI suite.**

---

## 中文

### 一句话承诺

**一套运行在企业内网中的自托管自动化平台——将定时脚本、桌面执行器与声明式 SOP（标准作业程序）统一在同一套可审计运行时之上，并在同一底座上自然扩展受治理的数字员工与显式编排。**

**自动化核心**是稳定且首要的产品底座；**SOP 与 Agent 协作**、**数字员工与显式编排层**以及**客户端个人节点**全部复用同一套调度器、执行器、权限闸门与审计链路，是增量叠加的能力层，而非另起炉灶的独立技术栈。

### 核心受众

- **运维与自动化工程师**——用可观测、可回滚的任务取代零散 crontab，自动化无 API 的内网系统，在 Node、Python 与桌面执行器上运行受审计的 SOP；熟悉 Docker 与命令行工具。
- **平台管理员与治理负责人**——自托管控制面与私有包仓库，管理 RBAC（基于角色的访问控制）/ OIDC / 加密凭据，发布不可变员工版本，配置按人授权、三层配额、组织架构与层级预算。
- **业务人员与流程负责人**——在 Prompt-first 对话工作台中调用已获授权的数字员工、处理人工审批、把验证过的会话一键转为 SOP 草稿，并通过驾驶舱视图监控日常运营，无需手写 Cron 表达式或胶水脚本。

### 核心产品路径

1. **自动化核心路径（稳定）**：运行 `./scripts/demo.sh` 启动隔离本地栈 → 从模板或脚本新建任务 → 通过 Cron、固定间隔、Webhook 或 DAG 调度 → 内网拉取式执行器领单执行 → 查看日志、产物、6 渠道告警与运维 Agent 故障诊断。
2. **SOP 与 Agent 协作路径（稳定）**：从对话或录屏生成声明式 SOP 草稿 → 通过人工发布审批闸 → 指派给执行器 → 在澄清、人工审批与机器验收护栏内执行多模态协作 → 审阅可审计时间线并受控修订，或通过 63 工具 MCP Server 与 74 命令 `acf` CLI 集成外部工作流。
3. **数字员工与显式编排路径（核心闭环已交付）**：管理员定义员工并发布不可变版本 → 下发按人窄化授权（批量授权/撤销、到期失效、自助申请审批、一键离职回收）→ 业务人员与按人隔离的专属分身（Clone）协作，背后接入主脑裁决（`/employee-decisions`）、业务对象、工作项、Fencing Token 资源租约、三层配额（`user` / `employee` / `node`）、四域记忆（`private` / `team` / `role` / `task`，含管理员审批的团队记忆升格）、带 L2 主管审批链的组织架构、层级预算分配与成本报表，以及显式 `Orchestration` 编排图（Fork-Join、检查点、人工/机器闸门、节点级干预、真实传输层、Reconciler 对账与 SLA 升级通知）。
4. **客户端个人节点路径（核心闭环已交付，本地能力持续扩展）**：桌面应用通过设备指纹幂等绑定个人节点，具备心跳保活、锁屏/退出自动离线与跨用户隔离派发闸；提供独立工作台窗口与 `AcfConsole` 员工会话入口，并支持经 OS 原生文件选择器与原生确认的只读本地文件受控访问及审计。

### 当前能力矩阵

截至 2026-12-17 基线：平台主线 `v2.6.0`（Pre-release，与 `version.txt` 及 SDK/CLI/MCP 四包 lockstep 一致）、桌面执行器 `desktop-v1.12.4`、Python 任务辅助库 `0.3.5`。

#### 自动化核心（稳定）

| 能力域 | 状态 | 当前已落地能力 |
|---|---|---|
| 控制面与 Web 中台 | 稳定 | 39 模块 `admin-api`（NestJS 12、TypeORM、PostgreSQL 16、Redis/BullMQ）与 `admin-web`（React 19、Vite 8、Ant Design 6）。 |
| 调度与执行运行时 | 稳定 | Cron、固定间隔、Webhook 与 DAG 调度；任务模板、版本回滚、产物管理；Node、Python（`uv` + 可选 `bwrap` 沙箱）与 Electron 桌面拉取式执行器。 |
| 私有包仓库 | 稳定 | 内置 Verdaccio npm 私服与 FastAPI PyPI 私服，支撑离线或内网依赖闭环。 |
| 安全与治理 | 稳定 | RBAC、OIDC 单点登录、TOTP、API Key、凭据加密、6 渠道告警通知与只追加审计日志。 |
| 可观测性 | 部分交付 | Prometheus 指标、SSE 实时日志流，以及 W3C `traceparent` 透传与进程内 `[trace]` 日志。**边界**：暂未接入 OTLP / Jaeger 外发。 |

#### SOP 与 Agent 协作（稳定）

| 能力域 | 状态 | 当前已落地能力 |
|---|---|---|
| 声明式 SOP 生命周期 | 稳定 | 草稿生成、人工发布闸、能力注册表、执行器指派、多模态协作执行、澄清、验收与受控版本修订。 |
| 审批与授权治理 | 稳定 | 人工审批流、双人复核（four-eyes）约束，以及会话级免审授权的巡检、撤销与审计。 |
| 对话工作台 | 稳定 | Prompt-first 会话流、会话转 SOP 草稿、运维 Agent 诊断与运营驾驶舱视图（`?view=cockpit`）。 |
| 开发者集成面 | 稳定 | 63 工具 MCP Server（`autocodeflow-mcp-server`）、74 命令 `acf` CLI（`@autocodeflow/cli`）以及 Node / Python 双 SDK（`@autocodeflow/sdk`、`autoflow-sdk`）。 |

#### 数字员工与显式编排（核心闭环已交付）

| 能力域 | 状态 | 当前已落地能力 |
|---|---|---|
| 员工、版本与授权 | 已交付 | 员工生命周期与不可变版本；按人仅可收窄的授权，支持批量操作、到期失效、自助申请审批与一键离职回收。 |
| 分身、对象与租约 | 已交付 | 按人隔离分身（Clone）、主脑裁决（`/employee-decisions`）、业务对象、工作项与 Fencing Token 资源租约。 |
| 配额、记忆与组织预算 | 已交付 | 三层配额（`user` / `employee` / `node`）、四域记忆（`private` / `team` / `role` / `task`，含审批制团队升格）、带 L2 主管审批链的组织架构、层级预算分配与成本报表。 |
| 显式编排图 | 已交付 | `Orchestration` 编排图支持 Fork-Join、检查点、人工与机器闸门、节点级 `pause` / `resume` / `retry` / `takeover` 干预、`agent` / `script` / `sop` / `human_approval` / `wait_event` / `merge` 真实传输层、Reconciler 对账与 SLA 升级通知。 |

#### 客户端个人节点与桌面边界

| 能力域 | 状态 | 当前能力与诚实边界 |
|---|---|---|
| 个人节点与独立工作台窗口 | 已交付 | 设备指纹注册、心跳保活、自动离线处理、隔离派发闸、独立桌面工作台窗口与 `AcfConsole` 员工会话入口。 |
| 本地能力授权 | 扩展中 | 只读本地文件访问已落地（OS 文件选择器 + 原生确认 + 能力审计）；面向数字员工的更多本地桌面能力仍在分级扩展中。 |
| 桌面 GUI 驱动 | 按平台限定 | 支持 Windows（Beta）与 Linux X11/Xvfb。**边界**：Linux Wayland 与 macOS 暂不上报 `gui` 能力。 |
| 桌面运行时打包 | 进行中 | **边界**：按需下载尚未实现压缩包解压，Playwright Chromium 仍随包打包（macOS `.dmg` 体积硬闸 240 MiB）。 |

### 治理与信任模型

- **内网优先拉取架构**：执行器主动向控制面轮询领单与拉取控制指令，执行宿主机无需向公网暴露入站端口。
- **能力天花板只收不放**：已发布的员工版本不可变；按人下发的授权只能收窄能力与配额上限，绝不可向上突破。
- **Fail-closed 运行护栏**：三层配额（`user` / `employee` / `node`）、层级预算预占与结算、共享业务对象的 Fencing Token 租约，以及显式人工发布/审批闸，防止失控执行。
- **终端显式授权同意**：个人节点拒绝跨用户任务派发；读取本地文件必须经由 OS 原生文件选择器、用户原生确认并写入审计记录。

### 本地快速验证

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh
```

- `scripts/demo.sh` 会拉起完全隔离的本地体验栈（不触碰你的 `.env`），自动注入示例任务与 SOP、跑完一次端到端执行，并在终端打印 Web 入口（`http://localhost:8088`）、API 文档（`http://127.0.0.1:3105/api/docs`）及管理员密码。
- 使用 `./scripts/demo.sh --down` 停止服务，或 `./scripts/demo.sh --reset` 彻底清理数据卷与 `.env.demo`。
- 如需在同一栈上体验数字员工工位，可接着运行 `scripts/demo-employee-desk-seed.mjs`。
- 完整上手流程与近期演进重点见 [quickstart.md](quickstart.md) 与 [ROADMAP.md](ROADMAP.md#中文)。

### 明确不做

- **不做托管 SaaS 或公开多租户员工市场**——产品按自托管与内网优先原则设计。
- **不做脱离执行底座的纯数字员工外壳**——自动化调度器、执行器与审计运行时始终是首要根基。
- **不做无护栏的自治代理或组织设计器**——版本由管理员发布、授权只能收窄能力，敏感写入始终受审批与审计约束。
- **不做虚拟机级确定性单步回放引擎**——执行时间线基于持久化时间戳、检查点与产物呈现，而非指令级重演。
- **当前不做 OTLP / Jaeger 追踪后端**——目前仅实现 W3C `traceparent` 透传与进程内 `[trace]` 日志落盘。
- **当前不做跨平台 Wayland 或 macOS GUI 驱动**——桌面 GUI 自动化现阶段面向 Windows（Beta）与 Linux X11/Xvfb。
- **不做 Spark / Flink 级大数据计算引擎，也不做通用 BI 报表套件。**
