# 总体架构与数据流

> 所属: docs/atlas/00-overview · 最后核对: 2026-12-28 · 对应代码: docker-compose.yml、apps/*、packages/*

## 架构总图

```mermaid
flowchart LR
    subgraph 入口与协作面
        WEB["admin-web<br/>React 19 管理台与工作台"]
        CLI["acf-cli<br/>145 子命令"]
        MCP["mcp-server<br/>100 工具 / 7 Prompts / 5 Resources"]
        SDK["双 SDK<br/>autoflow-sdk / @autocodeflow/sdk"]
        EXT["外部通道<br/>IM 战情室 / 认证邮件 / Webhook / A2A"]
    end

    subgraph 控制面_admin_api["控制面 admin-api (NestJS :3105 · 113 模块)"]
        CORE["调度与执行内核<br/>Task / Scheduler / SOP / Orchestration"]
        EMP["数字员工域<br/>版本/授权/配额/记忆/委派/值守/演进/圆桌/影子"]
        GOV["审批与治理<br/>ApprovalCenter / 策略规则 / Guardrails / SandboxPolicy / 24x7 值守"]
        AI_RAG["AI 与知识层<br/>多协议 LLM 网关 + 凭据池 / KB RAG + 忠实度校验 / MCP Hub"]
        DB[(PostgreSQL 16)]
        REDIS[(Redis 7 / BullMQ)]
    end

    subgraph 执行面与工位["执行面（协议 v9 · 诊断/遥测/排空面）"]
        EN["executor-node :8002<br/>Express 5 + bwrap 沙箱"]
        EP["executor-python :8001<br/>FastAPI + uv + bwrap 沙箱"]
        ED["executor-desktop<br/>Electron 45 三模桌面端 + personal-node"]
    end

    subgraph 支撑服务
        RNPM["registry-npm<br/>Verdaccio :4873"]
        RPYP["registry-pypi<br/>FastAPI :8003"]
        NOTIFY["通知与出站 Outbox<br/>企微 / 钉钉 / Slack / SMTP / Webhook"]
        LLM["上游模型提供方<br/>OpenAI / Anthropic / Ollama / 私有模型"]
    end

    WEB & CLI & MCP & EXT --> CORE
    WEB & EXT --> EMP & GOV & AI_RAG
    SDK -.->|任务内回调与上报| CORE

    CORE & EMP & GOV & AI_RAG --> DB
    CORE & GOV --> REDIS
    EN & EP & ED -->|注册/心跳 v9/拉取/回调/产物| CORE
    ED -->|personal-node 绑定 + 员工会话/流式审批| EMP
    EN & EP & ED -.->|安装依赖| RNPM & RPYP
    GOV & CORE --> NOTIFY
    AI_RAG --> LLM
```

## 组件职责速览

| 组件 | 角色 | 关键端口 | 详细文档 |
|---|---|---|---|
| admin-api | 控制面单体：113 个业务模块、REST API、BullMQ 调度、多协议 LLM 网关、RAG、审批/值守/治理、数字员工与编排 | 3105 | [../01-apps/admin-api/README.md](../01-apps/admin-api/README.md) |
| admin-web | React 19 + AntD 6 + Vite 8 管理台与 AI 工作台（100 路由描述 / 111 业务路由） | 经 nginx :80 | [../01-apps/admin-web/README.md](../01-apps/admin-web/README.md) |
| executor-node | Node.js 执行器（Express 5）：任务执行、应用部署、包自升级、bwrap 沙箱、诊断/遥测/排空面 | 8002 | [../01-apps/executor-node/README.md](../01-apps/executor-node/README.md) |
| executor-python | Python 执行器（FastAPI + uv）：Python/Shell/Node 任务执行、bwrap 沙箱、诊断/遥测/排空面 | 8001 | [../01-apps/executor-python/README.md](../01-apps/executor-python/README.md) |
| executor-desktop | Electron 45 桌面客户端：托管 executor-node 内核、离线本地 Agent 工作台、原生数字员工模式与 `personal-node` 绑定 | 内核 8002 | [../01-apps/executor-desktop/README.md](../01-apps/executor-desktop/README.md) |
| registry-npm / registry-pypi | 私有 npm（Verdaccio）与自建 PyPI 依赖仓库 | 4873 / 8003 | [../01-apps/registry-npm.md](../01-apps/registry-npm.md) |
| acf-cli / mcp-server / 双 SDK / workbench-ui | 终端、AI Agent、任务运行时与跨端 UI 原语包生态 | - | [../02-packages/README.md](../02-packages/README.md) |

## 关键控制面子域与客户端联动

- **数字员工与客户端工位（已全链落地）**：`admin-api` 内的数字员工域已覆盖员工版本、授权收窄、三层配额、记忆治理、主动值守职责（`employee-duty`）、跨员工委派（`employee-delegation`）、受控自进化（`employee-evolution`）、多员工圆桌（`employee-roundtable`）、灰度影子演练（`employee-shadow`）及编排图（`orchestration`）。客户端侧 `executor-desktop` 已完整落地原生数字员工模式（`apps/executor-desktop/src/renderer/employee/`）、独立员工会话窗（`apps/executor-desktop/src/main/employee-window.ts`）以及登录态驱动的 `personal-node` 设备指纹注册与心跳保活（`apps/executor-desktop/src/main/personal-node/`），并与中台 `node` / `employee` / `agent` 模块双向协同。
- **多协议 LLM 网关与知识库 RAG**：`llm-gateway` 与 `model-presets` 提供 OpenAI 兼容 `/v1` 与 Anthropic 协议桥接、上游凭据池/故障切换、多作用域预算护栏（`quota-guardrails`）与查询时成本归因（`cost-attribution`）；`knowledge-base` / `kb-retrieval` / `kb-watch` / `kb-shares` / `doc-review` 构成带 ACL 隔离、分块溯源引用、忠实度校验与新鲜度观察的完整 RAG 链路。
- **审批、权限与安全防线**：`approval-center` 统一汇聚部署、Agent 工具、记忆升格、权限申请等多源审批，叠加条件自动放行（`approval-auto-policy`）、SLA 分级升级（`approval-escalation`）、外出委托（`approval-delegation`）与 IM 交互审批卡片（`approval-im`）；执行前由 `permission-rules`、`guardrails`、`sandbox-policy` 与执行器出网防火墙（`executors` 出网策略）提供多层阻断与策略溯源（`policy-explain`）。
- **24×7 值守与多通道接入**：`oncall` / `shift-handover` / `incident-war-room` / `incident-postmortems` / `runbook-packs` / `automation-rules` 形成监控触发→防风暴抑制→作战室处置→自动复盘的运维闭环；外部入口支持 IM 战情室（`im-warroom`）、IMAP 认证邮件触发（`inbound-email`）、通用入站触发（`inbound-triggers`）、A2A 协议与回环防护（`a2a` / `loop-guard`），以及受控虚拟 MCP Hub（`mcp-hub` / `mcp-client`）。
- **双端执行器运维观测面**：`executor-node` 与 `executor-python` 对称暴露 `/metrics`、`/api/diagnostics`、`/api/drain`、`/api/config/effective`、`/api/gc-workdir`、`/api/probe-egress`、`/api/sandbox/self-test`、`/api/telemetry/runtime`，配合流式密钥脱敏与 `bwrap` 隔离，实现零停机排空与上线前体检。

## 核心数据流：一次任务执行

```mermaid
sequenceDiagram
    participant U as 用户 / AI / 触发器
    participant API as admin-api
    participant DB as PostgreSQL
    participant Q as Redis / BullMQ
    participant EX as Executor (v9)
    participant N as 通知 / Outbox

    U->>API: 创建或触发任务（脚本 + Cron + 策略 / 维护窗口检查）
    API->>DB: 持久化 Task / Execution
    API->>Q: 调度器按 Cron 或事件入队
    EX->>API: 心跳（含 taskSandbox 三态）+ 拉取或接收派发（含 attemptSeq）
    API-->>EX: 下发任务（Glue/Git + manifest + 上下文 + 凭据）
    EX->>EX: 出网/沙箱检查 → 安装依赖 → bwrap/子进程执行 + 流式密钥脱敏
    EX->>API: 回调终态/日志/产物（回传 attemptSeq 与 deviceFingerprint）
    API->>DB: 落 Execution / Artifacts / 成本与指标
    API->>N: 经 Webhook Outbox / 通知渠道 / 值班路由触达责任人
    U->>API: 查询时间线、下载产物、触发 AI 分析或事故复盘
```

细化拆解见 [../04-flows/task-lifecycle.md](../04-flows/task-lifecycle.md) 与 [../04-flows/sop-lifecycle.md](../04-flows/sop-lifecycle.md)。

## 关键架构决策（速记）

| 决策 | 内容 | 出处 |
|---|---|---|
| 单体控制面 | 控制面状态、策略与账本集中在 `admin-api`，执行器无状态化 | `docs/adr/` |
| Push + Pull 双模派发 | 内网 NAT 场景由执行器长轮询主动拉取任务与控制命令，零入站暴露 | [../04-flows/executor-registration.md](../04-flows/executor-registration.md) |
| 协议单一事实源 | `packages/executor-protocol/protocol.json`（v9）生成 Node/Python 双端 schema 并三向验真 | [../02-packages/executor-protocol.md](../02-packages/executor-protocol.md) |
| 迁移锁机制 | 生产统一 `migrationsRun: false`，由部署脚本或启动引导经 `pg_advisory_lock` 串行执行迁移 | [04-tech-stack.md](04-tech-stack.md) |
| 多实例与 Outbox | `admin-api` 多实例采用 outbox/claim 与 CAS 收敛（ARCH-31） | `docs/ARCH-MULTI-INSTANCE-MATRIX.md` |
| 独立依赖不提升 | monorepo 禁用 workspace hoisting 与 pnpm，各 app/package 独立装包（ARCH-20） | [03-repo-layout.md](03-repo-layout.md) |

## 相关文档

- 领域概念: [05-core-concepts.md](05-core-concepts.md)
- 关键流程: [../04-flows/task-lifecycle.md](../04-flows/task-lifecycle.md) · [../04-flows/sop-lifecycle.md](../04-flows/sop-lifecycle.md)
- 部署拓扑: [../06-infra/docker-compose.md](../06-infra/docker-compose.md)
- 执行器协议契约: [../01-apps/executor-contract.md](../01-apps/executor-contract.md)
