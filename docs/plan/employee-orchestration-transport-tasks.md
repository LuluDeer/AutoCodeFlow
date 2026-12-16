# 数字员工 P4-D 真传输层任务书（契约草案）

> 状态：**T1（agent 节点真传输）与 T2（script/sop 走 Task）已交付；T3 的 SLA 部分已交付，工具级 `before_tool`/`after_tool` 检查点与 T4 待做**（2026-12-15，第 16/17 批） · 来源：组织模型 §11 P4、[P4 任务书](employee-orchestration-p4-tasks.md) §3.1 / §4.3
> 受众：transport 实现 agent / 复核 agent · 前置：[ADR-049](../adr/adr-049-agent-checkpoint.md) / [ADR-050](../adr/adr-050-graph-vs-task-dag.md) / [ADR-051](../adr/adr-051-fork-join-snapshot.md) / [ADR-052](../adr/adr-052-cross-run-trace.md) / [ADR-053](../adr/adr-053-takeover-reassignment.md) 均已 Accepted
> 验收口径见 §5；不许用单测/静态探查冒充真 PG 或真队列结论。

## 0. 命题与边界

P4-D 的最后一块缺口：dispatch worker 已把 `node_run` 从 `queued` 拉到 `running`，但 `agent_run.session_id/thread_id` 仍为 `NULL`，没有真实 LLM 会话或执行器 Task 在执行；需要在**不重做状态机**的前提下把 running 句柄接到真实载体，并在载体终态/审批等待时幂等回写。

范围内（切片 1）：`agent_run` 节点的真实会话接线、完成/失败/审批等待回写、对账 reconciler、租约续期与旧 token 拒绝。
明确不做（切片 1）：`script`/`sop` 的 Task 映射（切片 2）、工具级 `before_tool`/`after_tool` 检查点（切片 3）、真模型验收（切片 4）、任何迁移或错误码新增。

## 1. 现状与关键缺口（代码锚点）

- `NodeRuntimeService.start`（`apps/admin-api/src/modules/orchestration/dispatch/node-runtime.service.ts:254`）只落 `employee_node` / `agent_run` / `node.start` span，不调 LLM/执行器；`agent_run.session_id`、`thread_id` 均为空。
- `recover`（同文件 `:491`）把节点置回 `queued` 但**不递增 attempt**；再次 `start` 会为同 `(node_run_id, attempt)` 插第二条 `agent_run` 撞唯一键。第十五批已让 `start` 对既有 `(nodeRunId, attempt)` 复用 `agent_run`/`employee_node`/span，但**真实传输层仍须复用既有 session**，不能新建第二条。
- 节点租约 TTL 300s（`node-runtime.service.ts:31`），而 Agent 会话 wallClock 默认 30min；长跑必须心跳 `renew`（`employee/lease/employee-lease.service.ts:221`），否则会被 fencing。
- Agent 运行时入口：`AgentSessionService.create`（`agent/runtime/agent-session.service.ts:775`）、`AgentRuntimeService.run`（`:608`）、`AgentEventStreamService.sendMessageAndResume`（`:859`，唯一写 step + 入队入口）、`agent.processor.ts` 消费 `agent-jobs`；不要在传输层直接 `runtime.run()`。
- 审批等待：runtime 遇需审批工具返回 `waiting_input`，session 已 `markWaiting`；grant/deny 走既有 wakeup → AgentProcessor → terminal，传输层只写 `await_approval` 检查点并保持 node running。
- 完成事实回写：现有 `NodeRuntimeService.complete`（`:548`）**没有** fencing token / attempt 谓词、也不回写 `agent_run`；传输层必须新增完成服务，不得直接拿它当对账入口。
- 预算：`EmployeeBudgetService.settle` 可传 manager（`:466`），`release` 无 manager 参数；失败释放必须由条件写赢家执行一次，sweep 兜底。
- 本机真模型：`.env` `AI_PROVIDER=disabled`、LM Studio 仅 embedding；切片 1 用脚本化 `AiService`（`jest.spyOn(...).mockImplementation`）做可重复 E2E，真模型仅 `ORCH_E2E_REAL_LLM=1` 的 opt-in 验收。

## 2. 切片计划

| 切片 | 内容 | 前置 | 验收级别与硬判据 |
|---|---|---|---|
| **T1 agent 节点真传输** | `orchestration/transport/**`：`dispatchAgentNode` 接线（employee_run session/thread + 入队）、`AgentNodeCompletionService`（reconcile/await/fail）、`@Cron` reconciler；`agent-session.service.ts` 仅加性生命周期钩子；module 注册 | 第十五批 `ORCH_NODE_TRANSPORT` 端口与 start 幂等 | **真 PG + 真 Nest + 真 Redis/BullMQ + 脚本化 AiService**：1 session/thread/agent_run/1 job；成功/失败/审批等待/旧 token 409/并发完成幂等/跳过钩子后 reconciler 收口 |
| **T2 script/sop Task 传输** | `transport/script-sop*`：复用 `TaskService.create/trigger`，`params._dagRunId=runId`，不改 `Task.dependencies`；`task_execution` 终态映射 node_run | T1 端口 | **真 PG + 真 Nest + 假执行器回调/真 executor-node**：task_execution success/failed/timeout 映射；personal 节点 owner 不符 403；`trigger_source` 取值需先拍板 |
| **T3 恢复/检查点/超时** | `transport/checkpoint-hook*` + 工具层窄端口 + `node-runtime.service.ts` 恢复复用 `agent_run` + 租约续期 + SLA sweep | T1 | **真 PG + 假模型 + 真 OS kill**：recover→queued 复用原 agent_run；旧 token 409 零写；SLA 到点 escalated+sla_at；无重复 LLM/副作用 |
| **T4 真栈/真模型验收** | 仅 `apps/admin-api/test/**`、`apps/admin-web/e2e/**`、验收脚本 | T1–T3 | **真 PG + 真 Nest + 真模型（opt-in）**：pause→resume→queued 被真实 worker 取回执行；真执行器；真模型只断言结构（终态/结论非空/时序/无敏感值） |

## 3. T1 契约（下一步立即派发）

### 3.1 端口（第十五批已定型）

```ts
export interface OrchestrationDispatchAgentNodeInput {
  nodeRunId: string; runId: string; nodeId: string; attempt: number;
  agentRunId: string; workItemId: string; employeeId: string;
  cloneId: string | null; ownerUserId: number | null;
  budgetAllocationId: string | null; traceId: string | null;
  inputSnapshot: Record<string, unknown>;
  lease: { leaseId: string; fencingToken: number };
  correlationId?: string | null;
}
export interface OrchestrationNodeTransportPort {
  dispatchAgentNode(input: OrchestrationDispatchAgentNodeInput): Promise<void>;
}
```

调用方是 dispatch worker：`NodeRuntimeService.start` 成功（`idempotent !== true`）后调用；端口必须**异步快返回**（只创建 session/thread 并入队），LLM 在 `AgentProcessor` 中跑。`dispatchAgentNode` 必须幂等：同一 `agentRunId` 重复调用零新增 session/thread/job。

### 3.2 会话与绑定

- session kind 复用既有 `employee_run`（不改 `AGENT_SESSION_KINDS` / 工具白名单）；`createdBy=system:orchestration`、`principalKind=system`；`context` 至少带 `employeeId/versionId/instruction/capabilitySet/projectId/workItemId/runId/nodeRunId/attempt/traceId`。
- thread 用 `EmployeeThreadService.createForSession`（`:192`）：`sessionCapabilities = grant_snapshot ∩ 发布版本 capability_set`，`sessionResourceScope = project:<id>|global`；`assigned_clone_id !== null` 或 personal 节点的 user principal 先 fail-closed，留待主体模型拍板。
- 绑定用 `agent_run` 条件写：`WHERE id=$1 AND node_run_id=$2 AND attempt=$3 AND state='running' AND session_id IS NULL`；冲突说明已有 worker 赢，清理刚建的孤儿 session 并让位，不新建第二条。
- 入队只走 `AgentEventStreamService.sendMessageAndResume`；不要绕过队列直接 `runtime.run()`。

### 3.3 完成 / 失败 / 审批等待

- 新增 `AgentNodeCompletionService.reconcile({agentRunId, sessionId, reason})` 与 `failTransport({nodeRunId, attempt, fencingToken, errorCode})`。
- reconcile 先查 active lease（holder=`nodeRunId`、未过期、BigInt 比较 token），不匹配 409 `ORCH_CHECKPOINT_FENCED` 且**零写入**；再按 session 状态：running/pending no-op；waiting_input 写 `await_approval` checkpoint（cursor 含 approvalKey/waitingFor/lastEventSeq）并保持 node running；终态才在同一事务条件写 `agent_run` + `node_run` + `node.end` span + `writeGraphEndIfComplete`。
- 成功：`agent_run.state=succeeded`、`output.conclusion`、`finished_at`；`node_run=succeeded`；`agent_checkpoint` 写 `node_done` 且 `checkpoint_seq` 同事务推进；`node.end` span 带 `sessionId`/`agentRunId`；预算 `settle` 满额 reserved；租约释放。失败：`agent_run.failed` + 内部稳定 `error_code`（`AGENT_SESSION_FAILED` / `AGENT_BUDGET_EXCEEDED` / `AGENT_SESSION_ABORTED` / `TRANSPORT_SETUP_FAILED`）、`node_failed` checkpoint、`node_run=failed`、预算 `release`、租约释放；HTTP 不新增错误码。
- 触发：在 `AgentSessionService` 的 `markWaiting` / `finish` 条件写命中后挂**加性**生命周期钩子（仿 `attachVerificationSettle`，`:641`），按 `session_id` 查 running `agent_run` 调 reconcile；另加 `@Cron` + LeaderGate reconciler（可注入 `reconcileOnce(now)`）兜底钩子后崩溃/丢失的 waiting_input，并给 running 节点续租。
- 并发：两次 reconcile 只允许一次赢；第二次幂等（不重复 span/预算/租约）；不允许覆盖他人 terminal。

## 4. 文件边界

- 允许：新增 `apps/admin-api/src/modules/orchestration/transport/**`（service/port/dto/spec）；`apps/admin-api/src/modules/agent/runtime/agent-session.service.ts` **仅加性**钩子；`orchestration.module.ts` 仅 provider/import 注册；新增 `apps/admin-api/test/orchestration-transport/**`。
- 禁止：`orchestration/dispatch/**`（第十五批已交付，端口只消费不改）、`task/**`、`employee/**` 公开契约、迁移、错误码 catalog、admin-web、docs（lead 维护）、生成物。

## 5. T1 验收（真实进程内集成）

1. dispatch 后恰 1 session / 1 thread / 1 agent_run 绑定 / 1 job；重复 dispatch 零新增；`sessionCapabilities` 是版本能力与 grant 的子集交集。
2. 脚本成功 → session succeeded、agent_run succeeded+output.conclusion、node_run succeeded、1 条 `node_done` checkpoint 且 seq 推进、node.end span 带 sessionId、租约释放、预算 settled。
3. 脚本触发审批工具 → waiting_input、node 仍 running、`await_approval` checkpoint（cursor 含 approvalKey）；真 HTTP approve → 唤醒 job → node succeeded，LLM 调用次数不翻倍。
4. 脚本失败/空响应 → failed 全链 + `node_failed` + 预算 release + 租约释放。
5. pause 释放租约后用旧 token 调完成/checkpoint → 409 `ORCH_CHECKPOINT_FENCED`，node_run/agent_run/span/预算零变化；并发两次 reconcile 只 1 条 node.end、1 次预算操作。
6. 跳过钩子（直接改 session 终态或重建 app）→ reconciler 收口，零新增 session/agent_run/LLM；reconciler 对 running 节点续租成功。

跑法示例（独立 schema 内手工 up 243–246）：`DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test npx jest --config ./test/jest-e2e.json --runInBand orchestration-transport`；另跑 `make check FILES=...`，但 `make check` 只到单测级，不得冒充上述真 PG/真队列结论。

## 6. 风险与未决

1. 审批挂起期间 node 长期 running，无节点级 SLA 清扫；`start` 不写 `sla_at`，超时动作（escalated/abort）需拍板。
2. 会话预算（steps/tokens/wallClock）与 RU allocation 无换算；成功 `settle` 满额 reserved 是占位，失败 `release` 与 sweep 并发须单赢家。
3. `agent_run` 无 user_id；clone/personal 节点需要 user principal + owner 匹配，当前 slice 1 fail-closed。
4. 恢复语义：`recover→queued→start` 已能复用 agent_run，但真实传输必须复用既有 session；工具级 `before_tool/after_tool` 未接前，进程被杀仍可能 NO_CHECKPOINT fail-closed。
5. 跨实例并发：finish 钩子、reconciler、审批唤醒 job、手动 resume 可并发，必须全部走条件写+fencing+`markRunning` CAS。
6. `script`/`sop` 映射 Task 时 `Task.ownerUserId` 必须=节点 owner（personal 节点 D-11 闸），`trigger_source` 需先拍板是否新增 orchestration 值。
