# orchestration 模块 — P4 编排图与节点运行时

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-15 · 对应代码: apps/admin-api/src/modules/orchestration

## 职责

一张图里多个员工节点 + 人工审批，**失败可重试、可断点续跑、可改派**，全链路一条 trace 可查（[组织模型 §11 P4](../../../../plan/digital-employee-org-model-v1.md)）。覆盖：图 / 节点 / 显式边 / run / node_run、fork 与三种 join、检查点、人工干预、派发 worker、真传输与对账、跨 run trace。

分期与现状：

| 期 | 内容 | 状态 |
|---|---|---|
| P4-A | 图模型（图/节点/显式边/run/node_run）与只读可视化 | 已交付 |
| P4-B | 节点状态机（claim/start/recover/complete）、租约与预算门禁、检查点 | 已交付 |
| P4-C | 干预动作（pause/retry/reassign/takeover/cancel）、trace 写者、UI | 已交付 |
| P4-D | dispatch worker 消费 queued、run 级批量 resume、**agent 节点真传输与对账** | 已交付（切片 T1） |

## 目录结构与关键文件

```text
modules/orchestration/
├── orchestration.module.ts              装配 service / 10 controller / 5 节点传输适配器
├── orchestration-graph.controller.ts    图 / 节点 / 边（ADMIN 写）
├── orchestration-run.controller.ts      run 列表 / 详情 / 非根 node_run 建行 / trace
├── orchestration-intervention.controller.ts  run 级与节点级干预（pause/resume/cancel/retry/reassign/takeover）
├── orchestration-node-run.controller.ts 节点状态机端点（claim/start/recover/complete）
├── orchestration-node-gate.controller.ts 人工处置闸门（approve/reject/cancel，JWT+ADMIN）
├── orchestration-node-gate-machine.controller.ts 闸门机器面（API Key 上报 wait_event，@Public + WriteGuard）
├── checkpoint/checkpoint.controller.ts   agent 检查点端点
├── join/orchestration-join.controller.ts join 决策端点
├── sweep/orchestration-sweep.controller.ts 孤儿预算/租约回收手动触发面
├── sweep/orchestration-dispatch.controller.ts queued 派发手动触发面
├── orchestration.service.ts             图 CRUD、环检测、run 与 node_run 落库、trace 查询
├── dispatch/                            节点状态机（node-runtime）、queued 派发（orchestration-dispatch）、端口定义
├── transport/                           真传输（5 个 adapter）、完成回写（completion）、对账（reconciler）
├── intervention/                        干预实现（含 run 级批量 resume、整 run 回收）
├── join/                                fork 四层快照与 all/any/brain join
├── checkpoint/                          agent 检查点（fencing + seq 单调）
├── sweep/                               孤儿预算/租约回收与派发的手动触发面
└── entities/                            11 张表的 entity（索引与约束只在迁移 DDL 声明）
```

> 注册面以 `orchestration.module.ts` 的 `controllers` / providers 为准：10 个 controller；节点传输端口 `ORCH_NODE_TRANSPORT` 下 5 个适配器——`OrchestrationNodeTransportAdapter`（agent 节点）、`ScriptSopTransportAdapter`（script/sop 落既有 Task 行）、`HumanApprovalTransportAdapter`、`WaitEventTransportAdapter`、`MergeDecisionTransportAdapter`。另有 `OrchestrationBrainDecisionAdapter` 接的是 brain-decision 端口，不计入节点传输适配器。

## 路由

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/orchestration-graphs` | JWT+ADMIN | 创建图（dedupeKey 命中原样返回既有图） |
| POST | `/orchestration-graphs/:id/nodes` `·edges` | JWT+ADMIN | 追加节点（七类闭集）/ 显式边（成环 409） |
| GET | `/orchestration-graphs/:id` | JWT | 图定义 + 节点/边（可视化读模型） |
| POST | `/orchestration-graphs/:id/runs` | JWT+ADMIN | 启动 run（幂等；只落根 node_run） |
| POST | `/orchestration-runs/:id/node-runs` | JWT+ADMIN | 非根节点建实例（幂等，只落 `created`） |
| GET | `/orchestration-runs/:id` `·/trace` | JWT | run 状态 + 全部 node_run / 按 traceId 查 span |
| POST | `/orchestration-node-runs/:id/claim` `·start` `·recover` `·complete` | JWT+ADMIN | 节点状态机（条件写 + 租约/预算门禁） |
| POST | `/orchestration/runs/:runId/pause` `·resume` `·cancel` | JWT | run 级：暂停全部在途节点 / **批量恢复全部 blocked** / 整 run 回收 |
| POST | `/orchestration/nodes/:nodeRunId/pause` `·resume` `·retry` `·reassign` `·takeover` `·cancel` | JWT | 节点级干预（含 fork 子树回收） |
| POST | `/orchestration-sweeps/budget-reclaim` `·dispatch` | JWT+ADMIN | 手动触发孤儿回收 / 派发（与 cron 同一实现，参数不可覆盖） |
| POST | `/orchestration-node-gates/:nodeRunId/approval` | JWT+ADMIN/USER | 人工处置闸门（approve/reject/cancel） |
| POST | `/orchestration-node-gates/:nodeRunId/event` | JWT+ADMIN | 人工事件上报 |
| POST | `/orchestration-node-gates/machine/:nodeRunId/event` | `@Public` + WriteGuard(token) | 机器面上报 wait_event（API Key manage 档，不接受 JWT） |
| POST | `/orchestration/nodes/:nodeRunId/fork` `·report-result` | JWT | join 节点分叉快照 / 结果上报 |
| POST / GET | `/orchestration-node-runs/:id/checkpoints` `·/latest` | JWT | agent 检查点写入 / 读最新 |

## 关键机制

- **状态机只在一处**：`created → queued → running → 终态`（以及 `blocked`/`escalated`）。所有迁移都是**条件写**（带状态或 fencing 谓词），命中 0 行即让位，绝不整行覆盖；`resume`/`retry`/`recover` 再次 `start` 时复用同 `(node_run_id, attempt)` 的 `agent_run`、同一 `employee_node` 绑定与同一 `node.start` span（否则撞唯一键）。
- **`created → queued` 由谁推**：唯一的状态机入口仍是 `NodeRuntimeService.claim`（条件写 + 租约），仓内有两个调用方——HTTP `POST /orchestration-node-runs/:id/claim` 与**节点 claim 推进器**（`dispatch/orchestration-run-promoter.service.ts`，每 30s 推根节点，kill-switch `orchestration.promoter.enabled` **默认关**）。
  **run 停在 `created` 是正确状态**：`orchestration_run.state` 的 CHECK 里没有 `queued`，且 dispatch 候选集要求 `run.state IN ('created','running')`——把 run 改成别的状态会让它下面的节点**永久派不出去**。推进器因此只写 `node_run`，绝不写 run。
- **派发 worker**：每分钟扫 `node_run.state='queued'` 且 `run.state IN ('created','running')`，按 `input_snapshot.workItemId` → 根节点回退 `run.root_work_item_id`、`assignedEmployeeId` → `node.config.employeeId` 派生 start 入参；缺前置条件记 skipped、坏节点不中断整批、不自动改终态。
  预算不可用分**两种**处理：还没预留 ⇒ 写 `result.dispatch.budget.deferCount` 并进退避（退避谓词在候选 SQL 里，未到点的节点不进候选集，这是「退出队首」的本体）；耗尽 / 分配行不存在 ⇒ `blocked` + `sla_at` + 一条 `decision` span（`payload.event='node.budget_unavailable'`）。每拍的 skipped 归一成闭集 reason code 打一行 warn（`failed` 与 `skipped` 分开计数）。
- **真传输（P4-D T1）**：`start` 成功后才调用 `ORCH_NODE_TRANSPORT.dispatchAgentNode`——建 `employee_run` 会话与 `agent_thread` 锚点（capabilities = 版本能力 ∩ grant 快照）、条件绑定 `agent_run.session_id/thread_id`、经 `AgentEventStreamService` 入队后快返回；LLM 在 `AgentProcessor` 中跑。会话终态由 `AgentNodeCompletionService` 幂等回写（`agent_run` + `node_run` + 检查点 + `node.end` span + 预算 settle/release + 租约释放），审批等待写 `await_approval` 且保持节点 running；reconciler 兜底钩子丢失并续租。
- **锁序（实测钉住）**：所有写 `orchestration_run` 的路径统一「先节点行后 run 行」。反序会与 pause 构成 AB/BA 死锁——`test/orchestration-lock-order` 用行锁门控真的抓到过 40P01，改成统一锁序后 0 死锁。
- **预算与租约**：节点切片在 fork 时预留、pause/cancel 释放、succeeded 结算；孤儿预留与持有者已终态的租约由定时 sweep 回收（grace 可配）。
- **trace**（ADR-052）：`trace_id` 与 ADR-048 `correlation_id` 对齐；span 不写敏感 payload，写者幂等（同 spanId 不重复）。
  `node.start.parentSpanId` 挂**上游节点的 `node.end`**（不是 `graph.start`：后者已用 `node_run_id` 锚定根节点，都挂它会令同 run 内节点成为并列兄弟、DAG 形状丢失）；多前驱主因取 `(nodeId, nodeRunId, attempt)` 稳定序首条，其余进 `payload.causal.upstreamSpanIds`；根节点回落 `graph.start`，两者皆无则 `null` + `causalSource="none"`。

## 迁移与门禁

- 迁移 **243~246**：11 表 / 21 索引 / 3 内联 UNIQUE，零回填、零 ALTER、up/down 幂等。session 类型复用既有 `employee_run`（不新增枚举值）。
- 真 PG 验收：`src/modules/orchestration/**/__tests__/*.real-pg.spec.ts`（独立 schema）、`test/orchestration-transport.e2e-spec.ts`（真 Nest + 真 Redis/BullMQ + 脚本化 `AiService`）、`test/orchestration-lock-order/` 与 `test/orchestration-sweep-concurrency/`（真 OS 子进程并发）；`check:migrations` 202/202。
