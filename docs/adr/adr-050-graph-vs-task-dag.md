# ADR-050: 显式编排图/边表与任务 DAG 的边界

状态：Accepted（已实施：迁移 243/244 + 图校验纯函数；2026-12-16 核实）
- 日期：2026-12-14

## 动机（问题与反证）

自动化底座已有 DAG 触发、依赖闸、重试、超时、`task_executions` 审计与 ADR-048 的 `trigger_source` / `correlation_id`。组织模型 §7.1 的裁决是「新增的是节点类型，不是新引擎」（[组织模型 v1](../plan/digital-employee-org-model-v1.md):463-467）。问题在于把编排语义硬塞进既有 DAG 会破坏两条已冻结的语义：

1. **`Task.dependencies` 是 `{显示名: 上游任务 id}`**。`areDependenciesSatisfied()` 对 `Object.values(dependencies)` 逐个当作任务 id 查最新执行行（`dependency-gate.util.ts:382-414`）；写入 `branch_key` / `condition` / `join_policy` 会让依赖闸把非 UUID 当任务 id。
2. **`params._dagRunId` 只是同批优先标记**。`loadDagRunId()` 从执行行 `params._dagRunId` 读字符串批次标记，查询失败一律回落「全量最新执行」语义（`task.service.ts:4226-4237`）；DTO 也只承诺「注入到每个根执行 params._dagRunId」（`dag-chain.dto.ts:51`）。它承载不了 join 策略与取消语义。
3. **依赖闸已带 GIN 表达式索引与 synthetic 过滤**，语义改动会静默改变孙节点的触发判定，属于不可接受的兼容风险。

因此：**新建显式图/边表，不改 `Task.dependencies` 与 `params._dagRunId` 语义**；同时复用调度器的派发/重试/审计底座，不造第二套引擎。

## 方案（决策）

1. 事实源是新建的 `orchestration_graph` / `orchestration_node` / `orchestration_edge`。边显式存 `from_node_id / to_node_id / branch_key / condition`，join 策略存 `orchestration_node.join_policy`；不写进任务的 `dependencies` JSONB。
2. 运行实例是 `orchestration_run` / `orchestration_node_run` / `agent_run`；生命周期、attempt、dedupe/idempotency 在实例层表达，图定义 `version` 只增不改，已启动 run 锁 `graph_version`。
3. **复用**：调度触发与派发、重试计数、超时、`task_executions` 审计、ADR-048 的 `trigger_source` / `correlation_id` / `parent_execution_id`（见 [ADR-048](adr-048-trigger-provenance.md) §2/§5）。编排模块只调用这些底座的公开面，不复刻实现。
4. **不改**：`areDependenciesSatisfied*` 与 `Task.dependencies` 的读写路径逐字保留；`params._dagRunId` 继续仅表示同批匹配。
5. 适配规则：`script` / `sop` / `wait_event` 节点可落既有 Task 执行行，其 `params._dagRunId` 填编排 run id **仅用于同批匹配**，join 策略仍由 `orchestration_node_run` 判定；`agent_run` / `employee_node` / `human_approval` / `merge_decision` 由节点实例驱动。
6. 图写入时同事务取 `pg_advisory_xact_lock` 后做 Kahn 拓扑校验，成环返回 400 `ORCH_GRAPH_CYCLE`；重复 `dedupe_key` 返回既有行，不新增副作用。
7. 任何迁移只 `CREATE TABLE IF NOT EXISTS`，不 `ALTER` `tasks` / `task_executions`。

## 影响面（后果与验收）

- 收益：编排语义可审计、可版本化；既有任务 DAG 行为逐字节不变；调度能力只维护一套。
- 代价：图定义与任务定义并存，读面要同时渲染两个事实源；跨层排障需要同时看 `node_run` 与 `task_execution`。
- 验收（真 PG + 真 Nest HTTP）：
  1. 建「3 员工 + 1 审批」图并读回，`orchestration_edge` 行数与 `branch_key` 唯一约束生效。
  2. 成环 POST 返回 400 `ORCH_GRAPH_CYCLE`；重复 `dedupeKey` POST 零新增行。
  3. 同一 `Task.dependencies` 在改动前后触发结果一致；`_dagRunId` 缺失时仍回退全量最新执行。
  4. `up/down` 可重放，`down()` 后 `tasks.dependencies` 与 `task_executions` 行数不变。

## 回滚

- 代码回滚：停止调用编排模块，既有任务触发链完全不依赖新表。
- 迁移回滚：按逆序 `DROP TABLE IF EXISTS`，不删任何既有表或列。
- 数据回滚：图定义与 run 实例可整批丢弃；`task_executions` 的 ADR-048 字段保留。

## 分步计划（实施前置与重开条件）

| 步 | 内容 | 前置 / 验收 |
|---|---|---|
| S1 | 迁移建图/边/实例表 | 真 PG 约束、索引、up/down 可重放 |
| S2 | 图校验纯函数（环、非法 join_policy、版本锁） | 单测 + 真 HTTP 400 |
| S3 | 节点实例与调度底座接线 | 断言复用既有派发/重试/审计，不新增引擎 |

重开条件：只有当 `Task.dependencies` 被证明可无损承载分支条件与 join 策略、且 GIN 表达式索引与依赖闸测试全绿时，才另立 ADR 收敛为单一事实源。

## 明确不做（否决方案与理由）

- **否决：把 `branch_key` / `condition` / `join_policy` 塞进 `Task.dependencies`**。理由：`dependency-gate.util.ts:391-414` 把每个 value 当任务 id，会造成静默错判。
- **否决：用 `params._dagRunId` 承载 join 策略或取消语义**。理由：`task.service.ts:4226-4237` 明确它是「增强而非依赖」，查询失败即回落，不能作为控制面事实。
- **否决：新建第二套派发/重试/审计引擎**。理由：组织模型 §7.1 与 P4 任务书 §3.2 都要求复用调度底座；第二套引擎会重新制造校验、配额、互斥组、审计分叉（与 ADR-048 同一理由）。

## 关联

- 计划项：P4-A 图模型与 DDL；组织模型 §7.1 / §7.2
- 相关 ADR：[ADR-048 执行触发来源与执行谱系](adr-048-trigger-provenance.md)、[ADR-049 agent 节点检查点](adr-049-agent-checkpoint.md)

## 实施核实注记（2026-12-16）

**已落地**（静态探查 + 真 PG spec，未在本轮回放真实进程迁移）：

- 迁移 `1790000000243-CreateOrchestrationGraph`（图/节点/边）与 `1790000000244-CreateOrchestrationRun`（run/node_run）；图定义 `version` 只增不改，已启动 run 锁 `graph_version`。
- 图校验：写入同事务取 `pg_advisory_xact_lock`，BFS 判环，成环 409/400 `ORCH_GRAPH_CYCLE`；重复 `dedupe_key` 命中既有行、不新增副作用。
- `Task.dependencies` 与 `params._dagRunId` 读写路径逐字保留，未承载分支条件或 join 策略。

**未落地 / 保留口径**：

- 迁移 `up/down` 可重放未在本轮真进程回放；既有真 PG 用例覆盖约束、唯一索引与环检测分支。
- 边表与任务 DAG 双事实源并存的读面渲染成本按原方案承担，未收敛为单一事实源。
