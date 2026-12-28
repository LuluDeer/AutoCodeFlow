# AutoCodeFlow Roadmap / 路线图

> [English](#english) · [中文](#中文)
> **Audience / 受众**：Developers, platform admins and contributors / 开发者、平台管理员与社区贡献者。
> **Status / 状态**：Stable（稳定） · **Last checked / 最后核对**：2026-12-28
> **Version sources / 版本依据**：[version.txt](../version.txt) · [Changelog / 变更记录](../CHANGELOG.md) · [GitHub Releases](https://github.com/LuluDeer/AutoCodeFlow/releases)

## English

### 1. Product Positioning & Capability Layers

AutoCodeFlow brings scheduled tasks, desktop executors, standard operating procedures (SOPs) and digital employees into a self-hosted platform. For help choosing a workflow, see [product positioning](POSITIONING.md#english).

**How to read this roadmap:** Section 2 describes what is implemented in this checkout. Sections 3 and 4 describe goals, not release promises. The metrics in section 5 are targets, not measured results.

#### Current Release Baseline

| Track | What to check before upgrading |
|---|---|
| Platform | Compare [version.txt](../version.txt) with the [changelog](../CHANGELOG.md) and the matching `v…` release. The Node and Python SDKs, CLI and MCP server follow the platform version. |
| Desktop executor | Check the `desktop-v…` tag and installers in [Releases](https://github.com/LuluDeer/AutoCodeFlow/releases). A platform upgrade does not update installed desktop clients. |
| Python task helpers | Check the individual `autocodeflow-{ai,db,http,notify}` package tags. These helpers do not follow the Python SDK version. |

### 2. Delivered Milestones

#### 2.1 Automation Core & Release Operations (Stable)

- **Execution and recovery:** Schedule tasks via Cron, fixed intervals, webhooks, email/IM inbound triggers or dependency graphs (with DAG blast-radius simulation). Run them on Node, Python, Shell or desktop executors with private npm and PyPI registries. Inspect logs and artifacts, roll back task definitions, and use declarative automation rules, ops recipes, runbook packs and reliable webhook outbox / delivery diagnostics. Start with the [local walkthrough](quickstart.en.md).
- **Change control & scheduling calendars:** Maintenance windows and release freezes (`maintenance-windows`) with conflict previews and 31-day schedule calendars; auditable cross-environment configuration promotion (`env-promotion`) with preflight diffs, four-eye approval and atomic rollback snapshots.
- **Access, observability and executor hardening:** Role-based access control (RBAC), OIDC, TOTP, API keys, encrypted credentials, alerts, audit logs, GenAI OpenTelemetry traces, config drift checks, sanitized diagnostic bundles, three-lane traffic isolation, and dual-executor Prometheus `/metrics`, graceful `/api/drain`, egress probing, sandbox self-test, streaming secret scrubbing and DNS-pinning SSRF protection. Optional OTLP/HTTP span export from `admin-api` requires `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT` (see the [observability guide](observability/README.md)).

#### 2.2 SOP, AI Workbench & Developer Ecosystem (Stable)

- **Reviewed procedures & interactive workbench:** Create SOP drafts from conversations, define capabilities and acceptance criteria, review and publish, then assign executors. The AI workbench includes Plan mode & task team checklists, split-screen comparison, session branching/rewind, ephemeral sessions, model presets & multi-model arena, context budget pinning & compaction preview, tool sandbox preflight, live artifact canvas, offline Mermaid/chart & diff rendering, cross-session search, sub-session peek and flamegraph profiling.
- **Grants and integrations:** Inspect or revoke [session grants](agent-grant-governance.md), connect via the [MCP server](../packages/mcp-server/README.md) (100 tools across 27 domains + 5 Resources + 7 Prompts) and virtual MCP Hub, [CLI](../packages/acf-cli/README.md) (161 leaf commands across 38 domains), [A2A protocol](atlas/05-interfaces/a2a-protocol.md) Agent Card & callbacks, or [SDKs](sdk-guide.md).

#### 2.3 Digital Employees, Collaboration, Memory & Explicit Orchestration (Core Closed-Loop Delivered)

- **Collaboration & governance:** Immutable versions, scoped grants and isolated clones constrain access; quotas, organizational budgets, approval chains, scoped memory and resource leases govern work. Multi-employee roundtables, 7×24 shift rosters (`shift-roster`) with handoff briefings, employee goals & proactive digests, skill matrices, memory half-life decay & crystallizer, and an enterprise knowledge base with hybrid RAG faithfulness verification are implemented.
- **Execution:** Graphs support fork/join, checkpoints, human and machine gates, node-level pause, resume, retry and takeover. Once all node executions are terminal and no eligible successor remains to be created, the [completion logic](../apps/admin-api/src/modules/orchestration/trace-writer.util.ts) records the final state, end time and `graph.end`. A node waiting for human intervention is not complete.
- **Diagnostics:** The [run overview](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts) separates session, tool, work item, artifact and cost data. Missing sections are marked `degraded`; unpriced steps are counted separately.

#### 2.4 LLM Gateway, Enterprise Security & Compliance Governance (Delivered)

- **Multi-protocol LLM gateway & DLP:** OpenAI-compatible (`/api/v1/chat/completions`, `/api/v1/embeddings`, `/api/v1/models`) and Anthropic (`/api/v1/messages`) gateway endpoints, AES-256-GCM encrypted credential pool & fallback simulation, reversible PII/secret masking, egress firewall (DLP) and bidirectional safety guardrails with built-in red-team probes.
- **Enterprise governance & forensics:** Declarative permission rules with unified policy provenance explain, approval auto-policy & SLA escalation ladders, SCIM 2.0 user/group provisioning, SOC2 / ISO-27001 SHA-256 hash-chain compliance evidence export & posture checks, data retention policies & legal holds, DSAR privacy export/erasure workflows, and incident war rooms with deterministic postmortem generation.

#### 2.5 Client Personal Node & Local Engineering Workstation (Core Closed-Loop Delivered)

- **Three-mode desktop client:** Supports local workbench, executor and digital-employee personal node modes with device binding, heartbeats, offline reporting, user isolation and local browser bridging. Includes declarative Hooks/MCP inspection, Git worktree isolation, Shell AST policy & structured Plan exit, local background tasks, OSC 133 terminal command-block gutter, offline binary preview, encrypted backup vault, Local Doctor self-check, quit guard, file-watcher triggers and Quick Ask. In employee sessions, [one-time local questions](adr/adr-056-client-employee-directory-access.md) cover a file or eligible top-level text files in one directory via native confirmation.
- **Runtime provisioning:** The [provisioner](../apps/executor-desktop/src/main/runtime-provisioner.ts) can verify and unpack ZIP entries from a runtime manifest. The [installer configuration](../apps/executor-desktop/electron-builder.yml) still includes Playwright browser resources.

### 3. Near-Term Priorities (P0 / P1)

#### P0: Full-Stack Verification, Security & Client Delivery Loop

| Focus | Current boundary | Next milestone |
|---|---|---|
| Real PostgreSQL / Redis end-to-end regression | Unit tests and targeted real-PG suites cover core modules, while several newer enterprise governance flows still rely heavily on unit/in-memory coverage. | Expand real PostgreSQL + Redis + live control-plane regression suites across LLM gateway, env promotion, compliance export, approval escalation and orchestration paths. |
| [Smaller desktop installers](plan/desktop-package-slimming.md) | Archive handling exists, but the browser is still bundled. | Validate download, reuse and offline recovery on installed clients before removing bundled resources. |
| [Local consent](adr/adr-056-client-employee-directory-access.md) | File and directory questions are one-time, read-only operations; they do not grant broader desktop control. | Verify denial, expiry and cross-user isolation on real devices before expanding local permissions. |
| [Windows GUI automation](design/agent-and-deployment/README.md) | Windows is in beta. Driver readiness and application permissions are separate checks. | Validate foreground application checks and recovery after locking or disconnecting an interactive desktop. |

#### P1: Observability Continuity, Cross-Platform GUI & Orchestration Ops

| Focus | Current boundary | Next milestone |
|---|---|---|
| [Distributed tracing continuity](observability/README.md) | Control-plane OTLP export, GenAI trace queries and dual-executor `/metrics` exist, but end-to-end trace continuity across every executor type still needs external-collector verification. | Verify uninterrupted trace propagation across dispatch, execution, callbacks and GenAI tool loops with an external OTLP collector. |
| [Desktop GUI evolution](design/agent-and-deployment/13-executor-gui-macos.md) | Linux uses X11 and Windows is Beta; native Wayland windows and macOS have no supported GUI driver. | Evaluate platform permissions, accessibility APIs and reliable foreground verification across Windows, Linux Wayland and macOS before adding drivers. |
| [Orchestration operations](plan/employee-orchestration-p4-tasks.md) | Graph completion is implemented. Automatic claim of eligible root nodes is a separate [system setting](../apps/admin-api/src/modules/orchestration/dispatch/orchestration-run-promoter.service.ts), `orchestration.promoter.enabled`, off by default. | Verify automatic progression and recovery against PostgreSQL, and streamline inbox triage for waiting nodes. |

### 4. Mid- to Long-Term Exploration (P2)

- Evaluate elastic container or Kubernetes executors against concrete workload and cold-start requirements.
- Deepen multi-cluster / cross-organization federation and load-tested capacity baselines for large executor fleets.
- Continue tightening real-device reliability and installer footprint across Windows, Linux and macOS desktop clients.

### 5. North-Star & Leading Metrics

**North star:** weekly automated executions with a [business-confirmed result](plan/north-star-business-confirmed.md), grouped by active installation. `SUCCESS` plus an artifact is a useful proxy, not confirmation that someone accepted the result.

| Leading metric | Target | Definition or collection point |
|---|---|---|
| Median time from installation to first successful execution | ≤ 10 min | [Activation funnel](plan/ttfv-funnel-instrumentation.md) |
| 24-hour activation | ≥ 60% | [Health collector](../scripts/metrics-health-collect.mjs) |
| Week-four instance retention | ≥ 40% | [Retention definition](plan/w4-retention.md) |
| Desktop SOP success / human takeover | ≥ 90% / ≤ 10% | [SOP measurement](plan/sop-success-rate.md) |

Missing samples are `no_data`, not a pass. See [health rules](plan/metrics-health.md) and [collection details](plan/metrics-health-collect.md).

### 6. Explicit Non-Goals

The focus remains self-hosted execution with explicit permissions and audit, not managed SaaS, a public employee marketplace, unrestricted autonomy or general-purpose analytics. New interfaces should solve a concrete workflow problem, not increase tool counts.

### 7. Contributing

Follow the [Quick Start](quickstart.en.md), then compare your use case with the priorities above and [open decisions](OPEN-DECISIONS.md). Include the expected result, acceptance criteria and relevant limitations in your issue or pull request. See [contributing](../CONTRIBUTING.md) and [development](development.md) for setup and tests.

---

## 中文

### 一、产品定位与能力分层

AutoCodeFlow 将定时任务、桌面执行器、标准作业程序（SOP）和数字员工放在同一个自托管平台上。如何选择适合的工作方式，见[产品定位](POSITIONING.md#中文)。

**如何阅读这份路线图：** 第二节介绍当前检出源码已实现的能力。第三、四节列出目标，不承诺发版日期。第五节是指标目标，不是实测结果。

#### 当前发布基线

| 发布线 | 升级前核对什么 |
|---|---|
| 平台 | 对照 [version.txt](../version.txt)、[变更记录](../CHANGELOG.md)和对应的 `v…` 发布条目。Node 与 Python SDK、CLI、MCP 服务跟随平台版本。 |
| 桌面执行器 | 在[发布页](https://github.com/LuluDeer/AutoCodeFlow/releases)核对 `desktop-v…` 标签与安装包。升级平台不会同步更新已安装的桌面客户端。 |
| Python 任务辅助库 | 分别查看 `autocodeflow-{ai,db,http,notify}` 各包的标签。辅助库不跟随 Python SDK 版本。 |

### 二、已交付里程碑

#### 1. 自动化调度核心与变更运维（稳定）

- **执行与恢复**：通过 Cron、固定间隔、Webhook、邮件/IM 入站触发或任务依赖图（含依赖 DAG 爆炸半径模拟）调度，运行在 Node、Python、Shell 或桌面执行器上，可搭配 npm 与 PyPI 私有包仓库；内置声明式自动化规则、运维配方、运行手册包以及 Webhook 可靠发件箱与投递诊断。体验入口见[快速上手](quickstart.md)。
- **变更控制与排期日历**：提供维护窗口与发布冻结（`maintenance-windows`），支持排程冲突预演与最长 31 天日历总览；支持可审计的跨环境配置晋升（`env-promotion`），具备预检 Diff、双人四眼审批、原子应用与回滚快照。
- **访问控制、可观测与执行器加固**：基于角色的访问控制（RBAC）、OIDC、TOTP、API Key、凭据加密、告警、审计日志、GenAI OpenTelemetry 追踪、配置漂移检查、脱敏诊断包与三泳道流量隔离；双端执行器提供 Prometheus `/metrics`、优雅排空 `/api/drain`、出网探测与沙箱自检、流式密钥脱敏及 DNS Pinning SSRF 防护。`admin-api` 可选 OTLP/HTTP span 导出需同时设置 `OTEL_ENABLED=true` 与 `OTEL_EXPORTER_OTLP_ENDPOINT`，见[可观测性指南](observability/README.md)。

#### 2. SOP、AI 工作台与开发者生态（稳定）

- **受审核流程与交互工作台**：支持对话生成 SOP 草稿、澄清、审批、验收与修订；工作台落地 Plan 模式与任务团队清单、分屏对比、会话分支/回溯与无痕会话、模型预设与多模型竞技场、上下文预算固定与压缩预览、工具沙箱预检、产物实时画布、离线 Mermaid/图表与 Diff、跨会话检索、子会话窥视及会话火焰图剖析。
- **授权与集成**：巡检或撤销[会话级免审授权](agent-grant-governance.md)，通过 [MCP 服务](../packages/mcp-server/README.md)（100 工具 / 27 域 + 5 Resources + 7 Prompts）与虚拟 MCP Hub、[CLI](../packages/acf-cli/README.md)（161 叶子命令 / 38 域）、[A2A 协议](atlas/05-interfaces/a2a-protocol.md) Agent Card 与回调或 [SDK](sdk-guide.md) 集成。

#### 3. 数字员工、多角色协作、记忆治理与显式编排（核心闭环已交付）

- **协作与治理**：不可变版本、按人授权与隔离分身限定访问范围，配额、组织预算、审批链、分域记忆与资源租约约束执行过程；已落地多数字员工圆桌协作、7×24 值守排班（`shift-roster`）与交接简报、员工目标与主动汇报、技能矩阵与交接规划、记忆半衰期衰减与结晶器，以及企业知识库与混合 RAG 忠实度校验。
- **执行**：编排图支持分支与汇合、检查点、人工和机器验收，以及节点级暂停、恢复、重试和接管。所有节点执行进入终态且没有应创建但尚未创建的后继节点时，[收尾逻辑](../apps/admin-api/src/modules/orchestration/trace-writer.util.ts)会记录运行终态、结束时间与 `graph.end`。等待人工干预的节点不算完成。
- **诊断**：[运行概览](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts)分项展示会话、工具调用、工作项、产物与成本。缺失项标记为 `degraded`，未计价步骤单独统计。

#### 4. LLM 网关、企业安全护栏与合规取证（已交付）

- **多协议 LLM 网关与 DLP**：提供 OpenAI 兼容（`/api/v1/chat/completions`、`/api/v1/embeddings`、`/api/v1/models`）与 Anthropic 兼容（`/api/v1/messages`）网关端点、AES-256-GCM 加密凭据池与多 Provider 故障演练、可逆 PII/密钥脱敏、出站防火墙（DLP）以及内置红队探针的 AI 双向安全护栏。
- **企业治理与取证**：提供声明式权限规则与统一策略溯源诊断、条件式审批自动策略与 SLA 分级升级阶梯、SCIM 2.0 用户与组同步、SOC2 / ISO-27001 SHA-256 哈希链合规证据包导出与态势体检、数据保留策略与法律保留单、隐私请求（DSAR）导出/匿名化流程，以及事故作战室与自动复盘生成。

#### 5. 客户端个人节点与本地工程工作站（核心闭环已交付）

- **三模式桌面端**：支持本地工作台、执行器与数字员工个人节点三种模式，覆盖设备绑定、心跳、离线报告、跨用户隔离与本地浏览器桥接；落地声明式 Hooks/MCP 检视、Git Worktree 隔离、Shell AST 策略与结构化 Plan 退出、本地后台任务、OSC 133 终端命令块导轨、离线二进制预览、加密备份库、Local Doctor 自检、退出守卫、文件监听触发器与 Quick Ask。员工会话的[一次性本地问答](adr/adr-056-client-employee-directory-access.md)支持单文件或指定目录顶层符合条件的文本文件，需经系统原生确认授权。
- **运行时获取**：[运行时下载组件](../apps/executor-desktop/src/main/runtime-provisioner.ts)已能校验和解压清单中的 ZIP 归档。[安装包配置](../apps/executor-desktop/electron-builder.yml)仍包含 Playwright 浏览器资源。

### 三、近期重点（P0 / P1）

#### P0：全链路真实回归、安全与客户端交付闭环

| 方向 | 当前边界 | 下一步目标 |
|---|---|---|
| 真实 PostgreSQL / Redis 全链路回归 | 核心模块已有单测与部分真库用例，部分新落地企业治理链路仍以单测/内存替身为主。 | 扩充真实 PG + Redis + 真控制面集成回归，覆盖 LLM 网关、跨环境晋升、合规证据导出、审批升级与编排主链。 |
| [减小桌面安装包](plan/desktop-package-slimming.md) | 已支持归档处理，浏览器仍随包分发。 | 在实际安装的客户端验证下载、复用与离线恢复，再移除随包资源。 |
| [本地授权](adr/adr-056-client-employee-directory-access.md) | 文件与目录问答均为一次性只读操作，不授予更广泛的桌面控制权。 | 在真机验证拒绝、过期与跨用户隔离，再考虑扩大本地权限。 |
| [Windows GUI 自动化](design/agent-and-deployment/README.md) | Windows 仍为 Beta，驱动就绪与应用授权分别检查。 | 验证前台应用识别，以及交互桌面锁屏、断连后的恢复表现。 |

#### P1：追踪连续性、跨平台 GUI 演进与编排运营

| 方向 | 当前边界 | 下一步目标 |
|---|---|---|
| [分布式追踪连续性](observability/README.md) | 已具备控制面 OTLP 导出、GenAI 追踪查询与双端执行器 `/metrics`，跨全类型执行器的端到端链路仍需外部采集器联调验证。 | 用外部 OTLP 采集器验证从派发、执行、回调到 GenAI 工具循环的追踪上下文连续性。 |
| [桌面 GUI 演进](design/agent-and-deployment/13-executor-gui-macos.md) | Linux 使用 X11、Windows 处于 Beta，原生 Wayland 窗口和 macOS 暂无受支持驱动。 | 在引入新驱动前评估 Windows、Linux Wayland 与 macOS 的系统授权机制与前台窗口校验可靠性。 |
| [编排运维](plan/employee-orchestration-p4-tasks.md) | 编排图已支持自动收尾。自动领取符合条件的根节点由独立的[系统配置](../apps/admin-api/src/modules/orchestration/dispatch/orchestration-run-promoter.service.ts) `orchestration.promoter.enabled` 控制，默认关闭。 | 在真实 PostgreSQL 环境验证自动推进与恢复，持续优化从收件箱定位和处理等待中节点的体验。 |

### 四、中长期探索（P2）

- 根据实际负载与冷启动诉求评估弹性容器或 Kubernetes 执行器。
- 探索多集群与跨组织联邦协同，以及大机队高并发场景下的压测容量基线演进。
- 持续收紧 Windows、Linux 与 macOS 桌面客户端的真机稳定性与安装包体积。

### 五、北极星与先行指标

**北极星指标**：按活跃实例统计每周获得[业务确认](plan/north-star-business-confirmed.md)的自动化执行数。`SUCCESS` 且有产物可作近似参考，不能代替业务方确认结果。

| 先行指标 | 目标值 | 定义或采集入口 |
|---|---|---|
| 从安装到首次成功执行的时间中位数 | ≤ 10 分钟 | [激活漏斗](plan/ttfv-funnel-instrumentation.md) |
| 24 小时激活率 | ≥ 60% | [健康度采集脚本](../scripts/metrics-health-collect.mjs) |
| 第四周实例留存率 | ≥ 40% | [留存定义](plan/w4-retention.md) |
| 桌面 SOP 成功率 / 人工接管率 | ≥ 90% / ≤ 10% | [SOP 统计口径](plan/sop-success-rate.md) |

没有样本时标记为 `no_data`，不算达标。详见[健康度判定规则](plan/metrics-health.md)与[采集说明](plan/metrics-health-collect.md)。

### 六、明确不做（Non-goals）

平台专注有权限约束和审计记录的自托管执行，不做托管 SaaS、公开员工市场、无限制的自治执行或通用数据分析。新增接口应解决具体流程问题，不以工具数量为目标。

### 七、参与共建

先按[快速上手](quickstart.md)体验，再将实际需求与近期重点及[待决策清单](OPEN-DECISIONS.md)对照。提交 Issue 或 PR 时请说明预期结果、验收标准和限制条件。环境配置与测试见[贡献指南](../CONTRIBUTING.md)和[开发指南](development.md)。
