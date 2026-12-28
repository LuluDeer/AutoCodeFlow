# 产品定位与能力地图

> 所属: docs/atlas/00-overview · 最后核对: 2026-12-28 · 对应代码: README.md、docs/POSITIONING.md、apps/admin-api/src/modules/、apps/executor-desktop/src/

## 一句话定位

AutoCodeFlow 是**跑在内网或私有化环境中的企业级自动化调度中台与受治理数字员工平台**：定时脚本、应用部署、SOP（标准作业程序）、AI Agent 会话与数字员工共用同一套执行器底座、审批治理面、策略引擎与审计账本。自动化底座、SOP 主线与企业数字员工层（含桌面端个人节点与原生员工界面）均已落地同一运行时。

## 能力地图

标注口径：`已落地` = 当前代码可用并具备中台/双端入口；`部分` = 核心引擎与接口已落地，部分外部生态或跨环境联动按部署按需启用。

```text
┌─ 调度与任务（已落地，稳定底座）──────────────────────────────────────┐
│ 任务 CRUD / Cron 调度 / 手动触发 / 启停 / 批量操作 / 任务模板         │
│ 重试与超时策略 / 失败分支依赖 DAG / 维护窗口与发布冻结 / 漏跑补偿     │
└──────────────────────────────────────────────────────────────────────┘
┌─ 执行侧与运行时安全（已落地）────────────────────────────────────────┐
│ Node.js / Python / Electron 桌面三种执行器（push + pull 零入站回连）  │
│ 稳定设备指纹注册 + 心跳保活（协议 v9：taskSandbox 三态与 attemptSeq） │
│ 双端运维面：/metrics /diagnostics /drain /config/effective /gc-workdir│
│           /probe-egress /sandbox/self-test /telemetry/runtime        │
│ bwrap 隔离沙箱策略（sandbox-policy）+ 出站防火墙 + 流式密钥脱敏       │
└──────────────────────────────────────────────────────────────────────┘
┌─ SOP 执行主线与编排图（已落地）──────────────────────────────────────┐
│ SOP 契约：草稿 / 视频转 SOP → 四眼发布 → 指派 → 桌面/无头执行 → 验收  │
│ 编排图（orchestration）：显式 DAG 图/节点/边、run/node_run、跨 run 追踪│
│ 业务工作台：方案卡、实时会话画布、参数化预设、团队指令片段库          │
└──────────────────────────────────────────────────────────────────────┘
┌─ 数字员工与客户端工位（已落地，中台 + Web + 桌面三端贯通）────────────┐
│ 员工与不可变版本、按人授权收窄、三层配额、成本归因与预算分配          │
│ 私人记忆（SQL 隔离）+ 团队记忆审批升格 + 记忆治理（冲突合并/归档）    │
│ 主动性与协作：跨员工委派（employee-delegation）、值守职责（employee-  │
│   duty）、受控自进化（employee-evolution）、多员工圆桌（employee-     │
│   roundtable）、入职灰度影子演练（employee-shadow）、目标/里程碑/简报 │
│ 客户端员工（executor-desktop）：personal-node 自动绑定与心跳、原生    │
│   员工模式与独立会话窗、本地文件/目录受控授权、离线本地 Agent 工作台  │
└──────────────────────────────────────────────────────────────────────┘
┌─ 多协议 LLM 网关与知识库 RAG（已落地）───────────────────────────────┐
│ 多协议 LLM 网关：OpenAI 兼容 /v1 + Anthropic 桥接、凭据池与故障切换   │
│ 受治理虚拟模型预设、多作用域预算护栏（quota-guardrails）、成本归因    │
│ 知识库 RAG：文档 ACL/版本、分块检索与编号引用、忠实度校验、外部分享、 │
│   网页采集定时同步、新鲜度观察与近重复检测（kb-watch / doc-review）   │
└──────────────────────────────────────────────────────────────────────┘
┌─ 企业治理、审批与 24×7 值守运维（已落地）────────────────────────────┐
│ 统一审批中心（approval-center）：自动放行策略、SLA 分级升级、外出委托 │
│ 安全治理：声明式权限规则与模拟器（permission-rules）、内容安全护栏    │
│   （guardrails）、爆炸半径模拟、策略溯源、合规巡检、证据包与法律保留  │
│ 24×7 值守：值班表与交接单（oncall / shift-handover）、事故作战室      │
│   （incident-war-room / postmortems）、运行手册包（runbook-packs）、  │
│   声明式自动化规则与告警风暴抑制（automation-rules）、定时运维简报    │
└──────────────────────────────────────────────────────────────────────┘
┌─ 多通道接入与开放协议（已落地）──────────────────────────────────────┐
│ IM 战情室（im-warroom / approval-im / im-identity）：防抖缓冲、审批卡 │
│ 入站触发：认证邮件 IMAP 触发（inbound-email）、Webhook/事件主题总线   │
│ A2A 协议（a2a + loop-guard）：Agent Card 发现、入站委派、回调与防环   │
│ 受控虚拟 MCP Hub（mcp-hub / mcp-client）：统一代理、SSRF 闸与漂移监测 │
│ 私有 npm(Verdaccio) / PyPI 仓库 + 产物存储 + Prometheus/OTel 追踪     │
└──────────────────────────────────────────────────────────────────────┘
┌─ 生态入口（已落地）──────────────────────────────────────────────────┐
│ admin-web（100 页面） / executor-desktop（三模桌面端）                │
│ acf CLI（145 子命令） / MCP Server（100 工具 + 7 Prompts + 5 Resources）│
│ Python SDK（autoflow-sdk） / Node SDK（@autocodeflow/sdk）            │
└──────────────────────────────────────────────────────────────────────┘
```

## 目标用户与典型场景

- **运维 / SRE / 自动化工程师**：把重复脚本与巡检沉淀为有调度、有重试、有维护窗口冻结与告警抑制的正式任务；利用运行手册包、值班表、事故作战室与双端执行器诊断/排空面实现 24×7 稳定运行。
- **开发团队**：按项目（Project）与应用（Application）隔离业务线任务、依赖与部署；用双 SDK、`acf` CLI、A2A 协议或受控 MCP Hub 接入 CI/CD 与内部系统。
- **平台管理员 / 安全合规负责人**：通过多协议 LLM 网关与凭据池统管模型成本与配额护栏；用统一审批中心、自动策略、权限规则模拟器、沙箱策略、出网白名单、SCIM 同步、授权复核与证据包满足企业治理。
- **业务人员 / 流程负责人**：在 Web 工作台或桌面端原生数字员工模式（`apps/executor-desktop/src/renderer/employee/`）下直接向数字员工派活、审批敏感操作、复用知识库 RAG 与指令片段，无需接触 Cron 或脚本细节。
- **AI Agent**：经 MCP Server（100 工具、分级访问策略与 `--doctor` 体检）或 A2A 协议读取 SOP/知识库、触发任务、诊断失败并参与多员工圆桌协作。

## 核心用户旅程

1. **运维 / 自动化主线**：登录 `admin-web` 或 `acf` CLI → 创建项目与应用 → 定义任务（脚本/Git/Glue + Cron/依赖/重试/超时）或安装运行手册包 → 执行器（push 或 pull 回连）领取任务并在可选 `bwrap` 沙箱中执行 → 流式脱敏日志、产物与指标回传 → 异常触发值班路由、自动化规则或事故作战室。
2. **SOP 与编排主线**：业务方在工作台提出目标（或视频转 SOP 生成草稿）→ 四眼审批发布 SOP 契约或组装编排图（`orchestration`）→ 指派给执行器 Agent / 桌面端执行 → 澄清交互、时间线留证与机器验收。
3. **数字员工与个人工位主线**：管理员定义员工不可变版本（岗位人格、能力集、值守职责与审批策略）→ 经影子演练（`employee-shadow`）与评测集回归后发布并按人授权 → 员工在 `executor-desktop` 登录自动绑定 `personal-node`（`apps/executor-desktop/src/main/personal-node/`）→ 在原生员工模式或独立会话窗（`apps/executor-desktop/src/main/employee-window.ts`）直接对话，按需触发跨员工委派（`employee-delegation`）、多员工圆桌（`employee-roundtable`）、周期值守（`employee-duty`）或受控自进化提案（`employee-evolution`）→ 敏感动作落统一审批中心，记忆与求值审计全程留痕。

## 术语表

| 术语 | 含义 | 详见 |
|---|---|---|
| Employee | 数字员工：具备版本、授权、配额、记忆、值守职责与协作关系的组织级一等实体 | [employee.md](../01-apps/admin-api/modules/employee.md) |
| Employee version | 不可变发布版本：岗位人格 + 能力集 + 记忆/审批策略 | 同上 |
| Grant | 员工 × 主体的授权；只能收窄岗位能力，可带三层配额与有效期 | 同上 |
| Personal Node | 桌面端绑定的个人工位节点（`personal-node`），承载设备指纹、心跳与受控本地能力 | [node.md](../01-apps/admin-api/modules/node.md) |
| Workbench | 业务与 AI 工作台：目标提交、方案卡、实时会话画布与员工入口 | [workbench.md](../01-apps/admin-api/modules/workbench.md) |
| SOP | 标准作业程序：带前置能力、约束与验收标准的声明式执行契约 | [sop-lifecycle.md](../04-flows/sop-lifecycle.md) |
| Orchestration | 显式编排图：由图/节点/边组成的跨任务、跨员工协同运行模型 | [orchestration.md](../01-apps/admin-api/modules/orchestration.md) |
| Task / Execution | 可调度的任务定义及其每次运行实例（状态机、日志、产物、耗时） | [05-core-concepts.md](05-core-concepts.md) |
| Executor | 执行器实例（node / python / desktop），按协议 v9 注册、心跳、领任务与回调 | [02-system-architecture.md](02-system-architecture.md) |
| Application / Project | 应用（部署与版本分组边界）与项目（多租户成员角色与资产隔离边界） | [05-core-concepts.md](05-core-concepts.md) |
| Capability | 能力注册表中的统一技能/工具声明，支持版本化、安装订阅与激活审计 | [capability.md](../01-apps/admin-api/modules/capability.md) |
| LLM Gateway | 控制面多协议模型网关（OpenAI `/v1` + Anthropic 桥接 + 凭据池与预算护栏） | [llm-gateway.md](../01-apps/admin-api/modules/llm-gateway.md) |
| A2A | Agent-to-Agent 开放协作协议：Agent Card 发现、入站委派与回调 | [a2a-protocol.md](../05-interfaces/a2a-protocol.md) |

## 相关文档

- 总体架构: [02-system-architecture.md](02-system-architecture.md)
- 仓库目录: [03-repo-layout.md](03-repo-layout.md)
- 产品定位（对外口径）: [POSITIONING.md](../../POSITIONING.md)
- REST 接口地图: [rest-api.md](../05-interfaces/rest-api.md)
- 桌面端三模与窗口拓扑: [desktop-surfaces.md](../01-apps/executor-desktop/desktop-surfaces.md)
