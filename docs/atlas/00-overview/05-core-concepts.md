# 领域核心概念与关系

> 所属: docs/atlas/00-overview · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src/modules/、docs/atlas/03-data/entities/

## 概念关系图

```mermaid
erDiagram
    USER ||--o{ PROJECT_MEMBER : joins
    PROJECT ||--o{ PROJECT_MEMBER : has
    PROJECT ||--o{ TASK : isolates
    APPLICATION ||--o{ TASK : groups
    APPLICATION ||--o{ EXECUTOR_PACKAGE : ships
    TASK_TEMPLATE ||--o{ TASK : instantiates
    TASK ||--o{ EXECUTION : runs
    EXECUTOR ||--o{ EXECUTION : executes
    EXECUTION ||--o{ ARTIFACT : produces
    SOP ||--o{ SOP_ASSIGNMENT : assigns
    SOP_ASSIGNMENT ||--o{ AGENT_SESSION : executes-in
    EMPLOYEE ||--o{ EMPLOYEE_VERSION : publishes
    EMPLOYEE ||--o{ EMPLOYEE_GRANT : authorizes
    EMPLOYEE ||--o{ AGENT_SESSION : runs
    EMPLOYEE ||--o{ EMPLOYEE_DELEGATION : delegates
    EMPLOYEE ||--o{ MEMORY : remembers
    CAPABILITY ||--o{ EMPLOYEE_VERSION : equips
    KNOWLEDGE_BASE ||--o{ AGENT_SESSION : grounds
    ORCHESTRATION_GRAPH ||--o{ ORCHESTRATION_RUN : runs
    AGENT_SESSION ||--o{ AGENT_APPROVAL : gates
    USER ||--o{ PERSONAL_NODE : binds
    USER ||--o{ API_KEY : owns
```

## 核心领域实体速览

### 1. 调度与执行底座

| 概念 | 一句话定义 | 生命周期 | 实体 / 模块文档 |
|---|---|---|---|
| **Task** | 调度单元：脚本/Git/Glue + Cron + 依赖 DAG + 重试/超时策略 | 创建 → 启用 → (暂停) → 归档 | [task](../03-data/entities/task.md) |
| **Execution** | Task 的一次运行实例：状态机、日志、耗时、错误分类与重试链 | pending → running → success/failed/timeout/killed/cancelled | [task-execution](../03-data/entities/task-execution.md) |
| **Executor** | 执行器实例（node / python / desktop）：设备指纹、push/pull、心跳与 `taskSandbox` 姿态 | 注册 → online → draining → offline → 移除 | [executor](../03-data/entities/executor.md) |
| **Application** | 任务、部署版本快照、互斥组与安装包的业务分组边界 | 创建 → 发版 → 灰度/全量部署 → 回滚 | [application](../03-data/entities/application.md) |
| **Project** | 多租户项目与成员角色边界（`viewer`/`editor`/`admin`），隔离任务、知识库与默认配置 | 创建 → 成员授权 → 资源归属 | [project](../03-data/entities/project.md) |
| **TaskTemplate** | 任务的预填模板（含策略预设与官方预置镜像） | 保存 → 实例化为 Task | [task-template](../03-data/entities/task-template.md) |
| **ExecutorPackage** | 应用级安装包，经 SHA-256 校验后分发给执行器 | 上传 → 分发 → 升级确认 | [executor-package](../03-data/entities/executor-package.md) |
| **Artifact** | 执行产物文件（及索引表），执行器上传、管理台/工作台下载 | 执行产出 → 校验入库 → 下载/TTL 清理 | [execution-artifact-row](../03-data/entities/execution-artifact-row.md) |
| **User / ApiKey** | 人员（含 RBAC、TOTP、SCIM 同步）与 `acf_` 机器凭证（支持用户/Agent 主体） | 签发 → 轮换/限权 → 吊销 | [user](../03-data/entities/user.md) · [api-key](../03-data/entities/api-key.md) |

### 2. SOP、Agent 会话与数字员工域

| 概念 | 一句话定义 | 生命周期 / 边界 | 文档 |
|---|---|---|---|
| **SOP** | 标准作业程序：带能力、约束、澄清策略与验收标准的声明式契约（含版本、指派、澄清） | 草稿 → 四眼发布 → 指派执行 → 澄清 → 机器验收 → 修订 | [sop](../03-data/entities/sop.md) · [sop-lifecycle](../04-flows/sop-lifecycle.md) |
| **AgentSession 族** | Agent 会话（`AgentSession` / `AgentStep` / `AgentToolCall` / `AgentApproval` / `AgentEvent`），含上下文折叠、会话检查点、无痕会话与 Plan 授权卡 | 创建 → 步骤循环 → 审批挂起/恢复 → 终态/归档 | [agent-session](../03-data/entities/agent-session.md) · [agent](../01-apps/admin-api/modules/agent.md) |
| **Employee 全族** | 数字员工（`Employee` / 不可变 `EmployeeVersion` / 收窄 `Grant` / 定时触发器 / `Goal` / `Delegation` 跨员工委派 / `Duty` 值守职责 / `Evolution` 自进化提案 / `Roundtable` 多员工圆桌 / `Shadow` 灰度影子演练 / `Memory` 私人与团队记忆） | 草稿 → 影子演练/评测 → 发布 → 授权/值守/委派 → 归档/资产移交 | [employee](../01-apps/admin-api/modules/employee.md) · [employee-delegation](../01-apps/admin-api/modules/employee-delegation.md) · [employee-duty](../01-apps/admin-api/modules/employee-duty.md) |
| **Capability** | 能力注册表中的统一技能/工具声明，支持不可变版本、按人/项目/员工安装订阅、市场评价收藏与运行时激活审计 | 注册 → 发布版本 → 安装订阅 → 求值与激活审计 | [capability](../03-data/entities/capability.md) · [capability-installation](../03-data/entities/capability-installation.md) |
| **KnowledgeBase** | 团队知识库与 RAG 资产：ACL 可见性、版本快照、分块检索与编号引用、忠实度校验、外部分享、网页采集与新鲜度观察（`kb-watch` / `doc-review`） | 导入/编辑 → 分块索引 → 检索引用 → 定期复审/分享撤销 | [knowledge-base](../01-apps/admin-api/modules/knowledge-base.md) |
| **Orchestration** | 显式编排图模型：图/节点/边定义、`run` 与 `node_run` 实例、检查点/汇合/接管与跨 run trace | 建模 → 启动 Run → 节点推进/人工接管 → 归档 | [orchestration](../01-apps/admin-api/modules/orchestration.md) |
| **PersonalNode** | 桌面端绑定的个人工位节点：设备指纹幂等注册、心跳在线态、孤立/撤销治理与本地文件/目录一次性受控授权 | 绑定注册 → online/offline → orphaned/revoked | [node](../01-apps/admin-api/modules/node.md) |

### 3. 企业治理、LLM 网关、值守与开放协议

| 概念 | 一句话定义 | 核心职责 | 文档 |
|---|---|---|---|
| **ApprovalCenter** | 统一审批中心：跨源待办汇聚、批量决策、条件自动放行（`approval-auto-policy`）、SLA 分级升级（`approval-escalation`）、外出委托与 IM 交互审批卡片 | 四眼校验、策略指纹防 TOCTOU、超时自动升级 | [approval-center](../01-apps/admin-api/modules/approval-center.md) · [approval-flow](../04-flows/approval-flow.md) |
| **LLMGateway** | 控制面多协议模型网关：OpenAI 兼容 `/v1` 与 Anthropic 桥接、凭据池与故障切换、受治理模型预设、预算护栏（`quota-guardrails`）与成本归因 | 模型路由、配额限流、消耗账本 | [llm-gateway](../01-apps/admin-api/modules/llm-gateway.md) |
| **Guardrails** | 安全与合规治理面：内容安全护栏（PII/密钥/正则脱敏）、声明式权限规则与模拟器、沙箱策略、执行器出网策略、合规巡检、法律保留与证据包 | 执行前阻断、输出脱敏、变更爆炸半径与策略溯源 | [guardrails](../01-apps/admin-api/modules/guardrails.md) |
| **Oncall / ShiftRoster / WarRoom** | 24×7 值守作战体系：值班轮换与一键交接单、事故作战室与自动复盘、IM 战情室、运行手册包（`runbook-packs`）、维护窗口与自动化规则 | 告警分级、风暴抑制、协同处置与复盘行动项 | [oncall](../01-apps/admin-api/modules/oncall.md) |
| **A2A** | Agent-to-Agent 开放协议：Agent Card 发现、入站委派任务、签名回调与回环防护（`loop-guard`） | 跨平台 Agent 互操作与防循环熔断 | [a2a](../01-apps/admin-api/modules/a2a.md) · [a2a-protocol](../05-interfaces/a2a-protocol.md) |
| **Notification / Event / Config / Audit** | 支撑治理基座：通知渠道与免打扰偏好、出站事件订阅与 Webhook Outbox、带历史回滚的系统配置与 append-only 审计日志 | 可观测通知、可靠投递与全链路留痕 | [audit-log](../03-data/entities/audit-log.md) · [system-config](../03-data/entities/system-config.md) · [event-subscription](../03-data/entities/event-subscription.md) |

## 四条贯穿性概念链

1. **调度与执行链**：Task / RunbookPack → Scheduler（维护窗口校验）→ Execution → Executor（push/pull + `bwrap` 沙箱）→ Artifact & Callback（`attemptSeq`）。
2. **SOP 与数字员工链**：Goal / SOP / Orchestration → Employee Version（Capability + KnowledgeBase + Memory）→ AgentSession（Plan / ApprovalCenter / Guardrails）→ PersonalNode 或服务端执行器 → Deliverable & Audit。
3. **模型与成本链**：AgentSession / Employee / 外部应用 → LLMGateway（模型预设 + 凭据池）→ QuotaGuardrails（预算限流）→ CostAttribution（按项目/员工/工作项归因）。
4. **观测与值守链**：Execution / AgentEvent / InboundTrigger → AutomationRules（风暴抑制）→ Oncall / ShiftRoster / WarRoom（IM 战情室）→ IncidentPostmortem & EvidencePack。

## 概念易混点

- **Application vs Project**：`Project` 是多租户权限与资产隔离边界（成员角色 `viewer/editor/admin`）；`Application` 是可版本化、可部署到执行器的业务应用分组单元（可含互斥组与部署包）。
- **Executor vs PersonalNode**：`Executor` 承担任务/应用调度执行；`PersonalNode` 是绑定到具体用户工位的桌面节点，面向数字员工的本地感知与受控本地文件/目录交互。
- **ExecutorPackage vs Artifact**：前者是预分发的执行器安装包，后者是单次任务或会话执行产出的文件。
- **TaskTemplate vs RunPreset vs SOP**：`TaskTemplate` 只用于预填任务表单；`RunPreset` 固化参数化一键实例化入口；`SOP` 则是带能力约束、审批发布与验收标准的完整执行契约。
- **Execution 重试**：每次重试产生**新的 Execution 记录**并挂到同一重试链，分离用户失败预算与引擎内部抖动计数，不覆盖原执行记录。

## 相关文档

- 各实体字段级细节: [../03-data/entities/README.md](../03-data/entities/README.md) · [../03-data/er-core.md](../03-data/er-core.md)
- 任务全流程时序: [../04-flows/task-lifecycle.md](../04-flows/task-lifecycle.md)
- SOP 生命周期: [../04-flows/sop-lifecycle.md](../04-flows/sop-lifecycle.md)
