# mcp-server — AI Agent 的 MCP 入口

<!-- PK-25：版本号以 package.json 为准；工具数与注册函数数以 src/tools.ts + src/tools/*.ts 实际注册为准 -->
> 所属: docs/atlas/02-packages · 最后核对: 2026-12-28 · 对应代码: packages/mcp-server

## 职责

npm 包 `autocodeflow-mcp-server`（bin `autocodeflow-mcp`；当前版本 **`2.8.0`**，与四发布包 lockstep 同步）：把 AutoCodeFlow 的任务、执行、应用部署、执行器、SOP、数字员工、企业治理、诊断运维与可观测能力以 **MCP（Model Context Protocol）** 协议暴露给 Claude、Cursor 等 AI Agent。当前提供 **100 个工具（27 个 `register*Tools` 注册函数）**、**7 个运维 Prompts**、**5 个只读 Resources**、**三级访问策略收敛** 与 **`--doctor` 联机自检**。

依赖（`packages/mcp-server/package.json` 核实）：`@modelcontextprotocol/sdk 1.32.3`、`zod ^4.6.5`（使用 Node 原生 `fetch`）；engines `node>=20.19`。测试 Vitest（根目录 `npm run test:mcp`）。

## 目录结构与关键文件

```text
packages/mcp-server/
├── package.json          bin: autocodeflow-mcp → dist/index.js（v2.8.0）
├── src/
│   ├── index.ts          McpServer 装配、withStructuredToolErrors + withAccessGuard 包装、CLI（--help/--version/--doctor）
│   ├── api.ts            apiRequest：Bearer 头、30s 超时、401 自愈刷新、信封 unwrap、错误翻译
│   ├── access-policy.ts  100 工具三级访问策略表（readonly 66 / mutating 15 / destructive 19）与本地拒绝守卫
│   ├── prompts.ts        7 个企业自动化与 SRE 诊断 Prompt 模板
│   ├── resources.ts      5 个严格只读 acf:// ResourceTemplate（经脱敏投影，零越权）
│   ├── doctor.ts         --doctor / --doctor --json 自检引擎（连通性、鉴权身份、策略统计、密钥擦除）
│   ├── tools.ts          聚合与核心工具注册（Application/Mutex/SOP/Observability + tool_search + TASK_TEMPLATES）
│   ├── tool-search.ts    tool_search 元工具检索实现
│   ├── redact.ts · error-hints.ts
│   ├── tools/            21 个分域工具注册文件 + shared.ts
│   └── __tests__/        29 个 *.test.ts（src/__tests__/ 28 个 + src/tools/__tests__/ 1 个；工具面、访问策略、Prompts、Resources、Doctor 与契约测试）
```

## 传输、鉴权、访问策略与 `--doctor`

- **传输：仅 stdio**（`StdioServerTransport`，JSON-RPC over stdin/stdout）。
- **鉴权：Bearer（API Key 或用户 JWT 二选一）**：
  - `AUTOCODEFLOW_API_URL`（默认 `http://localhost:3105`）；
  - `AUTOCODEFLOW_API_TOKEN`（或 `AUTOCODEFLOW_API_KEY`，缺失启动即 exit 1，fail-closed）：常驻推荐 `acf_…` API Key；ADMIN-only 与 JWT-only 管理工具需用户 JWT；
  - `AUTOCODEFLOW_API_REFRESH_TOKEN`（仅 JWT 有效）：401 时单飞 `POST /auth/refresh` 并重放一次，新 token 仅存内存不落盘。
- **三级访问策略（`src/access-policy.ts`）**：最外层 `withAccessGuard` 在发 HTTP 前按静态表判定 100 个工具（**`readonly` 66 / `mutating` 15 / `destructive` 19**；未登记工具 fail-closed 视作 `destructive`）：
  - `AUTOCODEFLOW_MCP_READONLY=1|true`：只读模式，一律拒绝全部 `mutating` 与 `destructive`（返回 `MCP_READONLY_MODE`）；
  - `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE`：逗号分隔白名单或 `*`/`all`；未配置时全部 `destructive` 工具默认拒绝（返回 `MCP_DESTRUCTIVE_TOOL_DISABLED`）。
- **内置体检（`src/doctor.ts`）**：执行 `autocodeflow-mcp --doctor`（支持 `--json`）不启动 stdio 循环，直接检查 `admin-api` 连通性、凭据类型与身份/presence 摘要、生效访问策略下各层级工具启用/拦截数以及 Prompts/Resources 数量，所有输出自动擦除凭据原文，失败返回 exit 1。

## MCP Prompts（7 个，`src/prompts.ts`）与 Resources（5 个，`src/resources.ts`）

### Prompts（7 个）

| Prompt 名称 | 必填 / 可选参数 | 用途 |
|---|---|---|
| `triage_execution_failure` | `executionId` | 结合时间线、分页日志、任务定义与 SOP 契约做失败根因分诊 |
| `author_sop_from_context` | `goal`, `targetSystem?` | 按 YAML front-matter 规范起草可发布的企业 SOP 草稿 |
| `review_pending_approvals` | — | 审阅待审批部署、SOP 澄清与 Agent 审批门并输出风险核查表 |
| `distill_incident_to_asset` | `sessionId` | 将已解决事故会话提炼为脱敏参数化 SOP 草稿或个人自动化规则 |
| `diagnose_control_plane_health` | `windowHours?` | 只读 SRE 控制面体检（运维简报、出站投递诊断、死信积压与维护窗口） |
| `assess_change_blast_radius` | `targetKind`, `targetId`, `proposedAction?`, `projectId?` | 变更前评估下游依赖、单点故障、维护冻结窗与策略裁决 |
| `investigate_delivery_failures` | `windowHours?` | 关联出站投递诊断、事件订阅健康与回调死信积压定位投递退化 |

### Resources（5 个只读 `acf://` 模板）

| 名称 | URI 模板 | 底层只读端点 |
|---|---|---|
| `sop_by_slug` | `acf://sops/{slug}` | `GET /sop/by-slug/:slug` |
| `employee_profile` | `acf://employees/{employeeId}/profile` | `GET /employees/:employeeId` |
| `execution_timeline` | `acf://executions/{executionId}/timeline` | `GET /tasks/executions/:executionId`（大日志剥离） |
| `kb_document` | `acf://kb/{docId}` | `GET /kb-docs/:docId` |
| `orchestration_run` | `acf://orchestration/runs/{runId}` | `GET /orchestration-runs/:runId` |

## 工具清单（100 个，27 个 `register*Tools` 函数；由 `scripts/mcp-tools-probe.cjs --check` 与 `scripts/check-interface-maps.mjs` 守卫）

按源文件与注册函数分布（27 个函数 = 2 个聚合入口 `registerTaskTools` / `registerDeploymentTools` + 25 个叶子注册函数；`tools.ts` 注册 20 个工具 + `src/tools/*.ts` 21 个文件注册 80 个工具 = **100**）：

| 源文件 | 注册函数 | 工具数 | 职责域 |
|---|---|---|---|
| `src/tools.ts` | `registerTaskTools` / `registerDeploymentTools` | 0（聚合） | 保持对外聚合导出，依次调用子注册函数 |
| `src/tools.ts` | `registerApplicationTools` / `registerMutexTools` / `registerSopTools` / `registerObservabilityTools` + `tool_search` | 20 | 应用（6）、互斥组（4）、SOP 与会话（6）、可观测（3）、`tool_search` 元工具（1） |
| `src/tools/task-*.ts`（6 文件） | `registerTaskDefinition/Update/Execution/Operation/Version/TemplateTools` | 21 | 任务定义（3）、更新（1）、执行日志（8）、启停导入导出（4）、版本（3）、模板（2） |
| `src/tools/deployment-*.ts`（3 文件） | `registerDeploymentDeploy/Lifecycle/ApprovalTools` | 9 | 部署下发（3）、升级停止（2）、DEP-04 审批流（4） |
| `src/tools/executor.ts` / `audit.ts` / `project.ts` | `registerExecutor/Audit/ProjectTools` | 7 | 执行器（3）、审计日志（1）、项目与成员角色（3） |
| `src/tools/turnaround-tools.ts` / `employee.ts` | `registerTurnaroundTools` / `registerEmployeeTools` | 10 | 协作反转（6）、数字员工（4） |
| `src/tools/enterprise.ts` / `governance.ts` | `registerEnterpriseTools` / `registerGovernanceTools` | 13 | 企业资产/在场/凭据/证据包/MCP 探测（9）、策略溯源/爆炸半径/维护窗/投递诊断（4） |
| `src/tools/wave48-diagnostics.ts` / `wave55..58-enterprise.ts`（5 文件） | `registerWave48DiagnosticTools`、`registerWave55..58EnterpriseTools` | 20 | 执行对比/简报/员工预检/SOP diff（4）、控制面 Doctor/环境晋升/编排蓝图（4）、Shell 只读分类/Cron 冲突/能力面/BM25 检索（4）、依赖 DAG/技能矩阵/沙箱预检/LLM 混沌演练（4）、MCP Hub/圆桌/KB 索引健康/流量泳道（4） |

### 高频任务与执行工具参数速查（含守卫对账行）

| 工具 | 关键参数 | 语义 |
|---|---|---|
| `list_tasks` | page/pageSize/status/name(模糊) | 分页列任务 |
| `get_task` | taskId | 任务详情（脚本源、cron、超时、依赖） |
| `trigger_task` | taskId, params? | 手动触发；**无 executorId 参数**（DTO 白名单会 400，执行器绑定是任务级字段） |
| `update_task` | taskId + PATCH 字段（含 executorId 可置 null、executeMode、executorGroup/Tags 等） | 部分更新；executorId 与 broadcast 互斥（400） |
| `list_task_versions` / `rollback_task_version` / `compare_task_versions` | taskId（三者必填）；rollback 另需 versionId；compare 另需 versionId1, versionId2（均必填） | 版本史 / 回滚 / 字段级 diff |
| `list_executions` | taskId?/status?/page?/pageSize? | 列执行（status: pending/running/success/failed/timeout/killed/cancelled） |
| `get_execution` | executionId, waitSeconds?(0–60), fromLine?, includeProgress? | 执行详情 + AI 分析（若有）；`waitSeconds` 等服务端轮询到终态，`includeProgress` 返回状态派生进度 + 内联日志页，日志已剥离，用 `get_execution_logs` 继续分页 |
| `analyze_execution` | taskId, executionId | 触发 AI 失败分析 |
| `get_execution_stats` | taskId | 成功率/平均时长/近 20 次 |
| `suggest_schedule` | taskId | AI 建议 cron |
| `get_execution_logs` | executionId, fromLine?, limit?(≤2000), level? | 行分页日志（level 可选 ERROR/WARN/INFO/DEBUG，设置后 fromLine 为过滤后序号） |
| `kill_execution` | taskId, executionId | 强杀（路由 task-scoped 所以要 taskId） |
| `retry_execution` | taskId, executionId, params? | 重跑=新建执行（admin-api 无原生 retry 端点），自动回放原执行 params（NF-06） |
| `pause_task` / `resume_task` | taskId | 停/恢复排程（不影响进行中执行） |
| `export_task` / `import_task` | taskId → 任务 JSON；import 反向 | 任务定义可移植（跨环境搬运不带执行史） |
| `list_task_templates` | — | 列出可实例化模板 |
| `create_task_from_template` | template, name, description?, overrides? | 从内置模板建任务 |

### 其余工具域摘要（全量 100 工具清单见 [MCP 工具地图](../05-interfaces/mcp-tools.md)）

- **应用（6） / 互斥组（4） / 部署与审批（9） / 执行器（3） / 可观测（3） / 审计（1） / 项目（3）**：覆盖应用 CRUD、AI 健康分析、互斥组、部署与 DEP-04 四眼审批、时间线/死信/调度健康及项目角色查询。
- **SOP（6） / 协作反转（6） / 数字员工（4）**：涵盖 SOP 列表/待认领/澄清回复、产物检索、会话消息注入/审批裁决、员工目录/对话/任务板。
- **企业运维与治理扩展（33，`enterprise.ts`、`governance.ts`、`wave48-diagnostics.ts`、`wave55..58-enterprise.ts`）**：涵盖在场概览、会话 Markdown 导出、指令片段、事件订阅健康、临期凭据、证据包核验、MCP 服务探测与 BM25 检索、策略溯源（`explain_policy`）、变更爆炸半径模拟、维护窗口检查、投递诊断、执行对比与 SOP diff、控制面 Doctor、环境晋升预览、Cron 冲突巡检、依赖 DAG、员工技能矩阵、沙箱预检、LLM 故障切换混沌演练、MCP Hub 配置、多员工圆桌、知识库索引健康与流量泳道状态。

## `TASK_TEMPLATES` 与 `admin-api` 官方模板对齐

`tools.ts` 导出的 5 个预置模板（`scheduled_backup` / `health_check` / `data_sync` / `log_cleanup` / `webhook_ping`）与 `apps/admin-api/src/modules/task-template/task-template.constants.ts` 保持镜像对齐，改模板须双侧同批更新。

## 常见改动场景

1. 在 `src/tools/` 对应域注册 `server.tool(...)`，并在 `src/access-policy.ts` 补录该工具的三级定级（漏登记单测必红）；
2. 同步更新 [MCP 工具地图](../05-interfaces/mcp-tools.md)，运行 `npm run test:mcp && npm run test:mcp-tool-surface && node scripts/mcp-doc-params-guard.mjs && node scripts/check-interface-maps.mjs` 验证全绿。

## 相关文档

- [包生态总览](README.md) · [acf-cli](acf-cli.md)
- [MCP 工具地图（100 工具全表）](../05-interfaces/mcp-tools.md) · [MCP 审批流（DEP-04）](../04-flows/approval-flow.md)
- [契约夹具](contract-fixtures.md)
