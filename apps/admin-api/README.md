# AutoCodeFlow Admin API

> **受众**：开发、调试或部署控制面后端的工程师。
> **状态**：稳定 · **最后核对**：2026-12-28
> AutoCodeFlow 控制面后端（`AGPL-3.0-only`），承担自动化调度与执行、AI 工作台与 Agent 运行时、数字员工协作与知识记忆、多协议 LLM 网关、企业合规治理以及 SRE 作战室与可观测性能力。

## 技术栈与定位

- **运行时与框架**：Node.js `>= 24` + NestJS 12 + TypeORM 1.1 + PostgreSQL 16 + BullMQ 6 / Redis 7 + OpenTelemetry
- **当前规模基线**：**113 个顶层业务模块目录**（`src/app.module.ts` 共注册 **204 个业务/公共模块** + 4 个基础设施根模块）、**296 个控制器 / 246 个路由前缀**、OpenAPI **1,253 条路径 / 1,520 个操作**、**391 个 TypeORM 迁移**（截至 `src/migrations/1790000000452-AddAutomationRules.ts`）、**246 个审计动作**
- **默认端口与路由前缀**：HTTP 监听 `3105`，所有业务路由挂载于全局 `/api` 前缀下；非 `production` 环境自动开放 Swagger UI（`/api/docs`）
- **配置约束**：新增环境变量须在 `src/app.module.ts` 的 Joi `validationSchema` 中注册，并在 `src/config/configuration.ts` 中完成映射，业务代码统一经 `ConfigService` 读取

## 模块结构

核心业务模块位于 `src/modules/`，基础设施公共模块位于 `src/common/`（含 `leader-gate`、`events`、`metrics`、`tracing` 等），按 **6 大核心能力域** 组织：

### 1. 自动化调度与执行

- **任务、模板与编排**：任务与模板（`task`、`task-template`、`run-presets`、`bulk-ops`）、Cron / 固定间隔 / 依赖 DAG 显式编排（`scheduler`、`orchestration`）、自动化规则与个人自动化（`automation-rules`、`personal-automations`）、维护窗口（`maintenance-windows`）与跨环境配置晋升（`env-promotion`）
- **入站触发与出站投递**：入站触发器与入站邮件触发（`inbound-triggers`、`inbound-email`）、出站事件订阅（`event-subscriptions`）、Webhook 发件箱（`webhook-outbox`）、投递诊断（`delivery-diagnostics`）、告警通知/偏好与站内通知（`notification`、`notification-prefs`、`user-notification`）
- **执行器、应用与制品**：运行时描述、执行器注册/分组/升级包与个人节点（`runtime`、`executor`、`executors`、`executor-package`、`node`）、应用与互斥组及部署审批（`application`）、产物存储（`artifacts`）、私有仓库代理（`registry`）

### 2. AI 工作台与 Agent 运行时

- **工作台与效率入口**：自然语言工作台与固定项（`workbench`、`workbench-pins`）、视图与提示词片段（`saved-views`、`prompt-snippets`、`model-presets`、`my-todo`、`search`、`presence`）、会话工作区（`session-workspace`）
- **Agent 会话与运行时治理**：会话主引擎与自治/评测/反馈/跟进/主题总线（`agent`、`agent-plan`、`agent-evals`、`agent-feedback`、`agent-followups`、`agent-topic-bus`、`ai`、`ai-defaults-cascade`），并在 `src/modules/agent/` 下模块化拆分：
  - 上下文与运行保护：压缩预览（`compaction-preview`）、上下文固定（`context-pins`）、检查点与回退（`checkpoints`、`rewind`）、Kill-Switch 急停（`kill-switch`）、Token 计量（`token-meter`）、会话火焰图剖析（`session-profiler`）、安全分类器与工具回放沙箱（`safety-classifiers`、`tool-replay-sandbox`）；
  - 协作与交互形态：团队任务（`team-task`）、Plan 逐步骤决策（`agent-plan`、`plan-crew-mindmap`）、工作树（`session-worktree`）、思维导图（`mind-map`）、Hooks（`hooks`）、会话分享与实时协作（`session-shares`、`liveshare`）、无痕会话（`ephemeral`）、侧问（`side-question`）、编程式工具调用 PTC（`ptc`）、竞技场（`arena`）；
- **SOP 与文档审查**：SOP（标准作业程序）起草/版本/发布/步骤调试与配方模板（`sop`）、文档审查与来源溯源调查（`doc-review`、`source-investigations`）

### 3. 数字员工、协作与知识记忆

- **数字员工体系**：数字员工版本/授权/组织/主脑裁决/工作项与排班（`employee`）、目标与委派（`employee-goal`、`employee-delegation`）、简报与值班（`employee-digest`、`employee-duty`）、自演进与圆桌协作（`employee-evolution`、`employee-roundtable`）、影子分身（`employee-shadow`）、IM 身份映射与战情室（`im-identity`、`im-warroom`）
- **能力市场与推荐**：能力注册表与用量激活（`capability`、`capability-activation`）、能力安装订阅与权限面扫描（`capability-installation`）、评价收藏（`capability-social`）、能力缺口雷达与技能推荐（`capability-gap-radar`、`skill-recommend`）
- **四域记忆与知识库**：四域记忆主动召回与治理（`memory`、`memory-governance`）、记忆结晶器（`agent/crystallize`）、知识库批量上传/共享/变更监听与混合 RAG（检索增强生成）忠实度评估（`knowledge-base`、`kb-retrieval`、`kb-shares`、`kb-watch`）
- **跨协议生态互通**：A2A（Agent-to-Agent）发现与委派（`a2a`）、虚拟 MCP Hub 与 MCP 客户端桥接（`mcp-hub`、`mcp-client`）

### 4. 多协议 LLM 网关与成本护栏

- **多协议网关核心**（`llm-gateway`）：OpenAI / Anthropic 协议桥接、模型目录同步、灰度与影子路由、多 Key 加密凭据池与故障演练
- **成本与循环护栏**：多维配额护栏（`quota-guardrails`）、组织/项目/员工成本归因（`cost-attribution`）、Agent 循环防线与熔断（`loop-guard`）

### 5. 企业安全、审批与合规治理

- **身份、授权与租户边界**：JWT / TOTP / OIDC SSO 认证（`auth`）、用户与 RBAC（基于角色的访问控制，`users`）、作用域 API Key（`api-keys`）、SCIM 2.0 目录同步（`scim`）、OAuth2 第三方应用与同意/撤销（`app-clients`、`app-authorizations`）、用户级凭据库（`user-credentials`）、多项目隔离与资产移交（`project`、`asset-transfer`）
- **审批流与策略引擎**：审批中心、自动审批策略、审批委托、超时升级与 IM 审批卡（`approval-center`、`approval-auto-policy`、`approval-delegation`、`approval-escalation`、`approval-im`）；权限规则引擎与策略可解释性（`permission-rules`、`policy-explain`）
- **内容安全、沙箱与合规证据**：双向内容护栏与出站防火墙 / DLP（数据防泄漏，`guardrails`）、沙箱策略（`sandbox-policy`）、定期权限复核（`access-review`）、全量审计与哈希链证据包导出（`audit`、`evidence-packs`）、合规检查、变更账本与影响面分析（`compliance-checks`、`change-ledger`、`change-impact`）、数据保留与隐私 DSAR（数据主体访问请求，`data-retention`、`privacy`）、系统配置与加密注册表（`config`）

### 6. SRE 作战室、值班与可观测性

- **值班与事故响应**：24×7 值班排班与班次交接（`oncall`、`shift-handover`）、事故作战室与事后复盘（`incident-war-room`、`incident-postmortems`）、标准化运行手册包（`runbook-packs`）、运维简报与定时简报（`ops-briefing`、`briefing-schedules`、`operation-quality`）
- **可观测性与运行时运维**：健康探针与 Prometheus 指标（`health`、`metrics`）、GenAI OpenTelemetry 链路追踪（`src/common/tracing/`）、配置漂移检查、脱敏诊断包与三泳道流量隔离（`runtime-ops`）

## 快速开始

前置依赖：Node.js `>= 24`、PostgreSQL 16、Redis 7（可在仓库根目录执行 `make infra-up` 拉起依赖容器）。

```bash
cd apps/admin-api
npm install

# 显式运行数据库迁移（migrationsRun=false，启动前必须先执行迁移）
npm run migration:run

# 开发模式（默认监听 3105，非生产环境暴露 /api/docs）
npm run start:dev
```

生产构建与启动：

```bash
npm run build
npm run migration:run:prod
npm run start:prod
```

## 默认端口与端点

| 端点 | 默认地址 / 路径 | 说明 |
| --- | --- | --- |
| HTTP API 根路径 | `http://localhost:3105/api` | 由 `PORT` 控制，默认 `3105` |
| Swagger / OpenAPI | `http://localhost:3105/api/docs` | 仅非 `production` 环境启用，支持中英文描述 |
| 存活 / 就绪探针 | `/api/health/live` · `/api/health/ready` | 容器与负载均衡健康检查 |
| Prometheus 指标 | `/api/metrics` | 默认需认证；可通过 `METRICS_PROMETHEUS_ENABLED=false` 关闭 |

## 常用环境变量

完整清单见仓库根 `.env.example` 与 [部署指南](../../docs/deployment.md)：

| 变量 | 说明 | 默认值 / 要求 |
| --- | --- | --- |
| `PORT` | HTTP 监听端口 | `3105` |
| `NODE_ENV` | 运行环境（`development` / `production` / `test`） | `development` |
| `DB_HOST` / `DB_PORT` / `DB_USERNAME` / `DB_PASSWORD` / `DB_DATABASE` | PostgreSQL 连接参数（亦支持 `DATABASE_URL`） | 必填 |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | Redis / BullMQ 连接参数 | 必填 |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | 访问与刷新令牌签名密钥 | 生产必填 |
| `EXECUTOR_SECRET` | 执行器共享注册密钥 | 生产必填 |
| `INITIAL_ADMIN_PASSWORD` | 首次启动初始化 `admin` 密码（`>= 8` 位强口令） | 首次启动必填 |
| `API_BASE_URL` / `ADMIN_API_URL` | 对外可达基址（供执行器下载包与回连） | 按部署环境填写 |
| `ALLOW_LOOPBACK_CORS` | 是否在 `NODE_ENV=production` 放行 `localhost` CORS | `false` |
| `ALLOW_PRIVATE_NETWORK` | 出站 SSRF 守卫是否放行 RFC1918 私网（loopback 恒拒） | `false` |

## 常用脚本与测试

```bash
npm run typecheck           # 应用源码类型检查
npm run typecheck:specs     # 测试用例类型检查
npm run lint                # ESLint 只读检查（自动修复用 npm run lint:fix）
npm test                    # Jest 单元测试
npm run test:e2e            # Jest E2E 测试（需可用 PG / Redis）
npm run check:route-authz   # 路由鉴权矩阵守卫
npm run swagger:export      # 导出 openapi.json 并注入英文翻译
npm run migration:show      # 查看 TypeORM 迁移状态
```

## 相关文档

- [API 参考](../../docs/api-reference.md)
- [部署指南](../../docs/deployment.md)
- [开发指南](../../docs/development.md)
- [运维手册](../../docs/operations.md)
- [架构图谱（Atlas）](../../docs/atlas/README.md)
