# mcp-server — AI Agent 的 MCP 入口

<!-- PK-25（DEEP_REVIEW 0ef3bbe）：版本号不写死，以 package.json 为准；工具组数/工具数以 src/tools.ts 实际 server.tool() 为准 -->
> 所属: docs/atlas/02-packages · 最后核对: 2026-12-04 · 对应代码: packages/mcp-server

## 职责

npm 包 `autocodeflow-mcp-server`（bin `autocodeflow-mcp`；版本以 `packages/mcp-server/package.json` 为准，当前 2.4.0）：把 AutoCodeFlow 的任务/执行/应用/部署/执行器/审计/项目能力以 **MCP（Model Context Protocol）工具**形式暴露给 Claude、Cursor 等 AI Agent。本质是 admin-api REST 的一个"带语义包装"的客户端——每个工具做参数校验、端点调用、信封拆包与错误翻译，不含任何调度/执行逻辑。

依赖（package.json 核实）：`@modelcontextprotocol/sdk 1.32.2`、`node-fetch 3.3.2`、zod；engines `node>=20`。测试 vitest（根目录 `npm run test:mcp`）。

## 目录结构与关键文件

```text
packages/mcp-server/
├── package.json        bin: autocodeflow-mcp → dist/index.js
├── src/
│   ├── index.ts        McpServer 装配 + bin CLI（--help/--version）；VERSION 带 x-release-please-version 标记
│   ├── api.ts          apiRequest：Bearer 头、30s 超时、401 自愈刷新、信封 unwrap、错误翻译
│   ├── tools.ts        registerTask/Application/Mutex/Deployment/Observability/Sop 聚合入口 + tool_search + TASK_TEMPLATES + buildExecutionTimeline
│   ├── tool-search.ts  tool_search 元工具的检索实现
│   ├── redact.ts       日志/错误体脱敏；error-hints.ts 错误码→修复提示
│   ├── tools/          15 个按域拆分的注册模块（task-* / deployment-* / executor / project / audit / turnaround-tools）
│   └── __tests__/      api / tools / cli 测试
```

## 传输与鉴权（以代码为准）

- **传输：仅 stdio**（`StdioServerTransport`，JSON-RPC over stdin/stdout）。代码中无 HTTP/SSE transport——若需远程 MCP 需自行扩展。
- **鉴权：Bearer（API Key 或用户 JWT 二选一）**——服务端按 `acf_` 前缀把 API Key 分流到 scope 校验链，其余按 JWT。环境变量：
  - `AUTOCODEFLOW_API_URL`（默认 `http://localhost:3105`）；
  - `AUTOCODEFLOW_API_TOKEN`（**必填**，缺失直接退出 exit 1，W-07）：推荐填中台「系统设置 → API Keys」创建的 `acf_…`（可设有效期/永不过期，吊销即时生效；scope 决定可用工具，JWT-only 面 `/api-keys` `/auth` `/users` `/config` 对本包 67 个工具均不涉及）；ADMIN-only 工具（`approve_deployment` / `list_pending_approvals` 等）必须用用户 JWT；
  - `AUTOCODEFLOW_API_REFRESH_TOKEN`（可选，**仅 JWT 有意义**）：401 时单飞 `POST /auth/refresh` 换发并重放一次，新 refreshToken 只存内存（BUG-14 自愈；进程重启重新注入）。API Key 无 refresh 语义，设了也不起作用。
  - **没有账号密码登录、没有 `--token` 参数、不落盘**——凭据只能经环境变量注入。
- 每次 API 调用 30s 超时（N12）；成功响应剥掉 admin-api 全局 `{code,message,data}` 信封。unwrap 判据（WIKI-OPT-4 收紧）：对象含 `data` 键且 `code` 为**数值**即视为信封（对齐 ResponseInterceptor 的 `code` 恒为 `statusCode ?? 200`）；`message` 不再作为判据——实体自带 data+message 而无数值 code 时原样透传，不再被误解包截断成 data 值。
- bin 入口支持 `--help` / `--version`；无参即启动 stdio server。

## 工具清单（67 个，自 `src/tools.ts` + `src/tools/*.ts` 的 `server.tool()` 逐个核实；由 `scripts/mcp-tools-probe.cjs --check` 真实 stdio 握手断言）

按源文件分布（14 个源文件：`tools.ts` 20 个 + `tools/*.ts` 47 个，`grep -c "server.tool("` 逐个点算）：

| 源文件 | 数 | 组 |
|---|---|---|
| `tools.ts` · `registerApplicationTools` | 6 | 应用 CRUD + AI 分析 |
| `tools.ts` · `registerMutexTools` | 4 | 互斥组 |
| `tools.ts` · `registerSopTools` | 6 | SOP 与 Agent 会话、澄清回复 |
| `tools.ts` · `registerObservabilityTools` | 3 | 时间线 / 死信 / 调度健康 |
| `tools.ts` · `withStructuredToolErrors` | 1 | 结构化错误包装（其余工具共用） |
| `tools/task-definition.ts` | 3 | 任务定义 |
| `tools/task-update.ts` | 1 | 任务部分更新 |
| `tools/task-execution.ts` | 8 | 执行与日志 |
| `tools/task-operations.ts` | 4 | 停 / 恢复 / 导出 / 导入 |
| `tools/task-version.ts` | 3 | 版本史 |
| `tools/task-template.ts` | 2 | 模板 |
| `tools/deployment-deploy.ts` | 3 | 部署下发 |
| `tools/deployment-lifecycle.ts` | 2 | 升级 / 停止 |
| `tools/deployment-approval.ts` | 4 | 审批（DEP-04） |
| `tools/executor.ts` | 3 | 执行器 |
| `tools/audit.ts` | 1 | 审计 |
| `tools/project.ts` | 3 | 项目与成员 |
| `tools/turnaround-tools.ts` | 6 | 协作反转：建 / 删任务、产物、Agent 消息 / 会话 / 审批 |
| `tools/employee.ts` | 4 | 数字员工：列表/目录、开会话、会话历史、任务板 |

小计校验：20 + 3 + 1 + 8 + 4 + 3 + 2 + 3 + 2 + 4 + 3 + 1 + 3 + 6 + 4 = 67。
| tools.ts | 1 | `tool_search` 元工具 |

**任务组（21，分布在 task-definition / task-update / task-execution / task-operations / task-version / task-template）**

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
| `create_task_from_template` | template, name, description?, overrides? | 从内置模板建任务（见下） |

**SOP 组（6，tools.ts）**：`sop_list`、`sop_get`、`sop_assignments_pending`（执行侧待认领队列，带钉住的版本号）、`sop_clarification_reply`（对执行器澄清作结论：`answered` / `sop_amended` / `escalated_to_human`）、`agent_session_list`、`agent_session_get`。SOP 主线语义见 [sop-lifecycle](../04-flows/sop-lifecycle.md)。

**协作反转组 registerTurnaroundTools（6，tools/turnaround-tools.ts）**：`create_task` / `delete_task`（按名或 id）、`list_artifacts`（产物检索，支持多查询参数）、`send_agent_message`（向执行中的 Agent 会话注入消息）、`cancel_agent_session`、`decide_agent_approval`（Agent 请求人工确认时的裁决入口）。这组是"AI 反过来驱动平台"的入口，与 SOP/Agent 会话共用状态机。

**数字员工组 registerEmployeeTools（4，tools/employee.ts）**：`employee_list`（我的员工/目录）、`employee_chat_start`（开会话派活，grant 门控）、`employee_sessions`、`employee_task_board`（只读）。

**应用组 registerApplicationTools（6）**：`list_applications` `get_application` `create_application` `update_application` `delete_application` `analyze_application`（AI 健康分析）。

**互斥组 registerMutexTools（4，MUTEX-01）**：`list_mutex_groups`（列可选组 + `applicationCount`，与中台应用表单下拉同源）、`create_mutex_group`（`name` / `maxConcurrentPerDevice` 1..100 / `scope` device\|global / `description`）、`update_mutex_group`（同字段部分更新，热生效）、`delete_mutex_group`（挂载中后端 409，`force:true` 才解除互斥；挂载应用经 FK SET NULL 静默解组）。**挂应用不在本组**——走 `update_application` 的 `mutexGroupId`（uuid，可空；组不存在 404）。语义：同组应用在**同一台设备上**永不并发（`maxConcurrentPerDevice` 默认 1 = 串行）；`scope=global` 时升为全平台串行（单点登录顶号类场景）。

**部署组 registerDeploymentTools（9）**：`list_deployments`、`deploy_application`（applicationId，executorId 省略自动选最低负载）、`deploy_app`（按 name 先查 applications 再走同一路由，NF-06）、`upgrade_deployment`、`stop_deployment`，以及 **DEP-04 审批工具组**：`list_pending_approvals`（ADMIN）、`approve_deployment`（ADMIN，第二人规则：审批人≠发起人，否则后端报错）、`reject_deployment`（ADMIN）、`cancel_deployment`（仅发起人可撤）。审批启用时 deploy 工具返回 `approvalStatus=pending_approval` + `dispatched:false` + 下一步提示——**未审批前不会下发任何东西**。

**执行器组（3）**：`list_executors` `get_executor` `get_executor_metrics`。
**可观测组（3）**：`get_execution_timeline`（OBS-04：created→started→finished + 失败分诊卡）、`list_dead_letters`（按执行器聚合回调死信积压）、`get_scheduler_health`（leader、BullMQ 队列深度、P99 触发延迟）。
**审计组（1）**：`list_audit_logs`（page/pageSize/action/resource/userId/username/startTime/endTime，字段白名单外 400）。

**项目组 registerProjectTools（3）**：`list_projects`（当前凭据可见项目，每行带 myRole 供写前能力判断）、`get_project_members`（projectId，列 userId+role）、`get_my_project_roles`（返回 { userId, isAdmin, memberships:[{ projectId, role }] }，用于能力感知自动化——viewer 项目跳过写操作）。

## TASK_TEMPLATES 与 admin-api 官方模板的对齐

`tools.ts` 导出 `TASK_TEMPLATES`，含 5 个模板：`scheduled_backup` / `health_check` / `data_sync` / `log_cleanup` / `webhook_ping`。它与 admin-api 的官方预置模板是**同一口径的两份镜像**：

- 对齐声明在 `apps/admin-api/src/modules/task-template/task-template.constants.ts`（CORE-03）头部注释：五个 key、定位、config 字段集合**逐项对齐**，避免 admin 与 MCP 两套模板语义漂移；config 字段名/默认值以 CreateTaskDto 白名单为准，落库前经 `assertValidTaskTemplateConfig` 校验。
- 两侧都省略 `name`（实例化时提供）；`create_task_from_template` 的 `overrides` 可覆盖任意 CreateTaskDto 字段。
- **改动纪律**：改模板必须 admin-api 常量与本文件 `TASK_TEMPLATES` 同批改，两侧单测（task-template.service.spec / tools.test）都会拦漂移。

## 常见改动场景

**如何加一个 MCP 工具**：
1. 在 `tools.ts` 对应 `register*Tools` 里 `server.tool("my_tool", "<描述含语义与陷阱>", { zod 参数 }, handler)`；handler 只做 `call(method, path, body)` + `JSON_CONTENT`，HTTP 细节留给注入的 `call`（可 mock 单测）。
2. 新参数一律过 zod 并 `.describe()`；注意后端 `forbidNonWhitelisted`——不要透传 DTO 白名单外的字段（参考 `trigger_task` 无 executorId 的注释）。
3. 在 `src/__tests__/tools.test.ts` 用 mock `call` 补断言；若涉及新 REST 端点先看 [admin-api](../01-apps/admin-api/README.md)。
4. 新增/删除工具后同步 `src/tools/` 的分组归属与本文档工具表；跑 `node scripts/mcp-tools-probe.cjs --check` 确认工具面 67 与注解完整。
5. 更新 [MCP 工具地图](../05-interfaces/mcp-tools.md)。

## 相关文档

- [包生态总览](README.md) · [acf-cli（同源能力的终端入口）](acf-cli.md)
- [MCP 审批流（DEP-04）](../04-flows/approval-flow.md) · [审批工具语义](../05-interfaces/mcp-tools.md)
- [契约夹具](contract-fixtures.md)（api.test.ts 消费）
