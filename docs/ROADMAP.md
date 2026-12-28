# AutoCodeFlow Roadmap / 路线图

> [English](#english) · [中文](#中文)
> **Audience / 受众**：Developers, platform admins and contributors / 开发者、平台管理员与社区贡献者。
> **Status / 状态**：Stable（稳定） · **Last checked / 最后核对**：2026-12-26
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

#### 2.1 Automation Core (Stable)

- **Execution and recovery:** Schedule tasks via Cron, fixed intervals, webhooks or dependencies. Run them on Node, Python or desktop executors with private npm and PyPI registries. Inspect logs and artifacts and roll back task definitions. Start with the [local walkthrough](quickstart.en.md).
- **Access and operations:** Role-based access control (RBAC), OIDC, TOTP, API keys, encrypted credentials, alerts, audit logs and Prometheus metrics.
- **Optional tracing:** `admin-api` can export spans to an OTLP/HTTP collector with sampling, headers, gzip, timeouts and TLS/mTLS. Export requires `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT`. See the [observability guide](observability/README.md) for configuration and limits.

#### 2.2 SOP & Agent Collaboration (Stable)

- **Reviewed procedures:** Create a draft from a conversation, specify capabilities and acceptance criteria, review and publish, then assign an executor. During execution, users can respond to clarifications and approvals, inspect the timeline and revise the procedure.
- **Workbench and integrations:** Inspect or revoke [session grants](agent-grant-governance.md), investigate failures and connect through the [MCP server](../packages/mcp-server/README.md), [CLI](../packages/acf-cli/README.md) or [SDKs](sdk-guide.md).

#### 2.3 Digital Employees & Explicit Orchestration (Core Closed-Loop Delivered)

- **Governance:** Immutable versions, scoped grants and isolated clones constrain access. Quotas, organizational budgets, approval chains, scoped memory and resource leases govern how work proceeds. Employees can hand off work through bounded delegation chains; a proposal still requires acceptance.
- **Execution:** Graphs support fork/join, checkpoints, human and machine gates, node-level pause, resume, retry and takeover. Once all node executions are terminal and no eligible successor remains to be created, the [completion logic](../apps/admin-api/src/modules/orchestration/trace-writer.util.ts) records the final state, end time and `graph.end`. A node waiting for human intervention is not complete.
- **Diagnostics:** The [run overview](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts) separates session, tool, work item, artifact and cost data. Missing sections are marked `degraded`; unpriced steps are counted separately.

#### 2.4 Client Personal Node & Local Capabilities (Core Closed-Loop Delivered)

- **Personal nodes:** Device binding, heartbeat, offline reporting and user isolation support a dedicated desktop workbench. In employee sessions, [one-time local questions](adr/adr-056-client-employee-directory-access.md) can cover a file or eligible top-level text files in one directory. Native confirmation authorizes sending the question and text to the configured model, not persistent directory access.
- **Runtime provisioning:** The [provisioner](../apps/executor-desktop/src/main/runtime-provisioner.ts) can verify and unpack ZIP entries from a runtime manifest. The [installer configuration](../apps/executor-desktop/electron-builder.yml) still includes Playwright browser resources.

### 3. Near-Term Priorities (P0 / P1)

#### P0: Correctness, Security & Client Delivery Loop

| Focus | Current boundary | Next milestone |
|---|---|---|
| [Smaller desktop installers](plan/desktop-package-slimming.md) | Archive handling exists, but the browser is still bundled. | Validate download, reuse and offline recovery on installed clients before removing bundled resources. |
| [Local consent](adr/adr-056-client-employee-directory-access.md) | File and directory questions are one-time, read-only operations; they do not grant broader desktop control. | Verify denial, expiry and cross-user isolation on real devices before expanding local permissions. |
| [Windows GUI automation](design/agent-and-deployment/README.md) | Windows is in beta. Driver readiness and application permissions are separate checks. | Validate foreground application checks and recovery after locking or disconnecting an interactive desktop. |

#### P1: Observability, Cross-Platform Evolution & Ops Experience

| Focus | Current boundary | Next milestone |
|---|---|---|
| [Distributed tracing](observability/README.md) | Control-plane export does not imply complete traces across every executor or include a storage backend. | Verify trace continuity across dispatch, execution and callbacks with an external collector. |
| [Desktop GUI coverage](design/agent-and-deployment/13-executor-gui-macos.md) | Linux uses X11. Native Wayland windows and macOS have no supported driver. | Evaluate platform permissions and reliable foreground verification before adding drivers. |
| [Orchestration operations](plan/employee-orchestration-p4-tasks.md) | Graph completion is implemented. Automatic claim of eligible root nodes is a separate [system setting](../apps/admin-api/src/modules/orchestration/dispatch/orchestration-run-promoter.service.ts), `orchestration.promoter.enabled`, off by default. | Verify automatic progression and recovery against PostgreSQL, and make waiting nodes easier to locate and handle from the inbox. |

### 4. Mid- to Long-Term Exploration (P2)

- Isolate development, staging and production configuration and explore auditable promotion between them.
- Preview schedule conflicts and maintenance windows on a calendar.
- Evaluate elastic container or Kubernetes executors against concrete workload requirements.
- Extend governance for cross-role delegation and shared memory without weakening tenant isolation.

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

#### 1. 自动化调度核心（稳定）

- **执行与恢复**：通过 Cron、固定间隔、Webhook 或任务依赖调度，使用 Node、Python 或桌面执行器，可搭配 npm 与 PyPI 私有包仓库。执行后可查日志、产物，回滚任务定义。体验入口见[快速上手](quickstart.md)。
- **访问控制与运维**：基于角色的访问控制（RBAC）、OIDC、TOTP、API Key、凭据加密、告警、审计日志与 Prometheus 指标。
- **可选追踪**：`admin-api` 支持向 OTLP/HTTP 采集器导出 span，可配置采样、请求头、gzip、超时与 TLS/mTLS。导出需同时设置 `OTEL_ENABLED=true` 与 `OTEL_EXPORTER_OTLP_ENDPOINT`，配置与限制见[可观测性指南](observability/README.md)。

#### 2. SOP 与 Agent 协作（稳定）

- **受审核的流程**：从对话生成草稿，指定允许的能力与验收条件，审核发布后指派执行器。执行中可以回应澄清、处理审批，之后可查时间线并修订流程。
- **工作台与集成**：巡检或撤销[会话级免审授权](agent-grant-governance.md)，排查执行失败，也可通过 [MCP 服务](../packages/mcp-server/README.md)、[CLI](../packages/acf-cli/README.md) 或 [SDK](sdk-guide.md) 集成。

#### 3. 数字员工与显式编排（核心闭环已交付）

- **治理**：不可变版本、按人授权与隔离分身限定访问范围。配额、组织预算、审批链、分域记忆与资源租约约束执行过程。员工可沿有限深度的委派链交接工作，提议仍需接收方确认。
- **执行**：编排图支持分支与汇合、检查点、人工和机器验收，以及节点级暂停、恢复、重试和接管。所有节点执行进入终态且没有应创建但尚未创建的后继节点时，[收尾逻辑](../apps/admin-api/src/modules/orchestration/trace-writer.util.ts)会记录运行终态、结束时间与 `graph.end`。等待人工干预的节点不算完成。
- **诊断**：[运行概览](../apps/admin-api/src/modules/orchestration/run-overview/run-overview.service.ts)分项展示会话、工具调用、工作项、产物与成本。缺失项标记为 `degraded`，未计价步骤单独统计。

#### 4. 客户端个人节点与本地能力（基础闭环已交付）

- **个人节点**：设备绑定、心跳、离线报告与跨用户隔离支撑独立桌面工作台。员工会话的[一次性本地问答](adr/adr-056-client-employee-directory-access.md)支持单文件或指定目录顶层符合条件的文本文件。原生确认允许将问题与文本发给配置的模型，不授予持久目录访问权。
- **运行时获取**：[运行时下载组件](../apps/executor-desktop/src/main/runtime-provisioner.ts)已能校验和解压清单中的 ZIP 归档。[安装包配置](../apps/executor-desktop/electron-builder.yml)仍包含 Playwright 浏览器资源。

### 三、近期重点（P0 / P1）

#### P0：正确性、安全与客户端交付闭环

| 方向 | 当前边界 | 下一步目标 |
|---|---|---|
| [减小桌面安装包](plan/desktop-package-slimming.md) | 已支持归档处理，浏览器仍随包分发。 | 在实际安装的客户端验证下载、复用与离线恢复，再移除随包资源。 |
| [本地授权](adr/adr-056-client-employee-directory-access.md) | 文件与目录问答均为一次性只读操作，不授予更广泛的桌面控制权。 | 在真机验证拒绝、过期与跨用户隔离，再考虑扩大本地权限。 |
| [Windows GUI 自动化](design/agent-and-deployment/README.md) | Windows 仍为 Beta，驱动就绪与应用授权分别检查。 | 验证前台应用识别，以及交互桌面锁屏、断连后的恢复表现。 |

#### P1：可观测性、跨平台演进与运营体验

| 方向 | 当前边界 | 下一步目标 |
|---|---|---|
| [分布式追踪](observability/README.md) | 控制面支持导出，不等于所有执行器已有完整链路，也不包含存储后端。 | 用外部采集器验证从派发、执行到回调的追踪上下文是否连续。 |
| [桌面 GUI 覆盖](design/agent-and-deployment/13-executor-gui-macos.md) | Linux 使用 X11，原生 Wayland 窗口和 macOS 暂无受支持的驱动。 | 增加驱动前先评估系统授权方式与前台窗口验证的可靠性。 |
| [编排运维](plan/employee-orchestration-p4-tasks.md) | 编排图已支持自动收尾。自动领取符合条件的根节点由独立的[系统配置](../apps/admin-api/src/modules/orchestration/dispatch/orchestration-run-promoter.service.ts) `orchestration.promoter.enabled` 控制，默认关闭。 | 在真实 PostgreSQL 环境验证自动推进与恢复，方便用户从收件箱定位、处理等待中的节点。 |

### 四、中长期探索（P2）

- 隔离开发、预发布和生产环境的配置，探索可审计的跨环境发布流程。
- 用日历预览排期冲突和维护窗口。
- 根据实际负载评估弹性容器或 Kubernetes 执行器。
- 在保持租户隔离的前提下，扩展跨角色委派和记忆共享的治理能力。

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
