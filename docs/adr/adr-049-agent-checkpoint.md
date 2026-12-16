# ADR-049: agent 节点检查点必须单列前置能力

状态：Accepted（已实施：迁移 245 + `checkpoint/` 服务；2026-12-16 核实）
- 日期：2026-12-14

## 动机（问题与反证）

组织模型 §7.1 / §11 P4 把「杀掉执行器后重启，图从最近检查点继续」列为 P4 的验收硬判据，并明确写下「agent 节点的检查点能力必须单列 ADR 与估算，不能按『已有能力』排进 P4」（[组织模型 v1](../plan/digital-employee-org-model-v1.md):467）。[P4 任务书 §1](../plan/employee-orchestration-p4-tasks.md) 把它列为第一号门禁：P4-B 派发前必须 Accepted（同文件 :39-49）。

反证：现有能力都不是图节点检查点。

1. **会话恢复是运行时重入，不是节点断点**。`POST /agent/sessions/:id/resume`（`agent.controller.ts:753-757`）走与首次运行同一条 `runtime.run()`，代码注释明写「可重入，因此恢复语义与中断前完全一致」；它不持有图节点输入游标、attempt 序号或跨节点重试去重键，终态会话还被刻意拒绝恢复。
2. **`agent_events.seq` 重放是只读投影**。`AgentEventStreamService.replay()`（`agent-event-stream.service.ts:779-818`）按 `seq > fromSeq` 只投影四列、payload 原样透传，注释明写「DB 重放是历史事实……不写 terminalKinds」——读历史不会推进任何节点状态，也不产生可恢复的提交边界。
3. **子会话不等于图分叉**。`findChildren()`（`agent-session.service.ts:996-1001`）只是按 `parentSessionId` 查子会话，没有 grant 子集、预算预留切片或 fencing token 的持久化。
4. **租约/预算原语在，但没有被检查点串成单一边界**。`renew()` 对 token 不匹配或过期返回 `RESOURCE_LEASE_FENCED`（`employee-lease.service.ts:221-251`），`release()` 只释放本层未用预留（`employee-budget.service.ts:493`）；缺少「写游标 + 校验 token + 核对预留」的同事务写入口。

因此 **agent 节点检查点必须单列前置能力**；现有 `agent_session/thread` 的 resume/replay 只是会话事件重放，不等于图节点检查点。**未交付前 P4-B 不得开工**，P4-B 只能做静态设计与接口草案。

## 方案（决策）

1. 检查点是一等持久化事实：新增 `agent_checkpoint`，列含 `run_id / node_run_id / seq / attempt / kind / cursor / event_seq / lease_fencing_token / budget_reserved_ru`，`(run_id, attempt, seq)` 唯一；不复用 `agent_events` 表。
2. **原子性**：检查点插入与 `orchestration_node_run.checkpoint_seq` 更新必须在同一数据库事务提交；恢复只读已提交的 `max(seq)`，禁止把写入中的游标当恢复点。
3. **时机（kind）**：`before_tool` / `after_tool` / `await_approval` / `node_done` / `node_failed` 五类。有副作用工具前写 `before_tool`、成功后写 `after_tool`；失败保留 `node_failed` 供去重判定，绝不回退已完成分支。
4. **恢复判据**：取已提交 `max(seq)` → 按 `lease_fencing_token` 重取租约（`holderRunId = node_run.id`）→ 按 `budget_reserved_ru` 核对预算 → 按 `cursor`（消息 ID 列表 + `agent_events.seq` + 工具幂等键）恢复会话。任一校验失败即 **fail-closed**：节点转 `blocked/escalated` 并写 `sla_at`、升级到人，不得自动放行。
5. **保留**：`node_done` / `node_failed` 检查点在 run 归档前不可删；其它检查点默认保留期由实施配置给定，且只回收「同 attempt 已被更高 seq 覆盖」的行。**保留期未拍板前不启用自动 GC**（对应 P4-Q1）。
6. 唯一写入口是 `orchestration.checkpoint`；入参带 `fencingToken`，不匹配返回 409 `FENCED` 且不写游标。写入同时落 `checkpoint.write` trace span（见 [ADR-052](adr-052-cross-run-trace.md)）。
7. 会话 `resume` 保留为运行时手段，只能作为「检查点恢复之后重新进入运行」的动作，不得冒充检查点本身。

## 影响面（后果与验收）

- 收益：执行器被杀后可从已提交事实恢复，重复工具调用被幂等键吸收；失败范围缩到单个节点。
- 代价：新增一张表与一个写工具；每次副作用工具多一次事务写入；保留期未定期间磁盘占用缓慢增长。
- 验收（真 PG + 真 Nest HTTP + 假传输层）：
  1. 五类 `kind` 各写一行，`checkpoint_seq` 与 `max(seq)` 同事务可见；注入写入中断后恢复点仍是旧 `max(seq)`。
  2. 旧 `fencingToken` 写检查点返回 409 `FENCED`，`cursor` 不变。
  3. 杀执行器重启后，从最近检查点续跑，已完成分支的 `agent_run` 行数不增加。
  4. 预算预留不足或租约已过期时，节点转 `blocked/escalated` 且 `sla_at` 非空，无自动写入。

## 回滚

- 代码回滚：编排模块不读 `agent_checkpoint` 即可退化为「不续跑」，图定义与 `task_executions` 不受影响。
- 迁移回滚：`down()` 只删本表与索引，不触碰 `agent_events` / `agent_sessions` / `task_executions`。
- 数据回滚：检查点行可整表丢弃；恢复失败按 fail-closed 升级，不产生半状态。

## 分步计划（实施前置与重开条件）

| 步 | 内容 | 前置 / 验收 |
|---|---|---|
| S0 | 本 ADR Accepted，冻结 `kind` 词表与游标结构 | 无；门禁：P4-B 派发前 |
| S1 | 迁移 + 实体 + `orchestration.checkpoint` 写口 | 真 PG：原子性与 409 FENCED |
| S2 | 恢复路径与 fail-closed 升级 | 真 PG 重启验证 |
| S3 | 保留策略与 GC 开关 | 需先拍板保留天数；未拍板保持关闭 |

重开条件：若实证表明会话事件重放已能提供节点级提交边界（例如 `agent_events` 增加 attempt/lease/budget 同事务语义），可另立 ADR 将本决策标为 Superseded；在此之前不得以「已有 resume」为由跳过。

## 明确不做（否决方案与理由）

- **否决：用 `agent_session/thread` 的 resume/replay 顶替图节点检查点**。理由见动机 1–3：没有 attempt、租约 token、预算切片与原子提交边界，恢复后无法判定「哪些副作用已发生」。
- **否决：只写 `node_run.checkpoint_seq` 不写明细表**。理由：丢失 kind/cursor/token/预算上下文，无法审计也无法 fail-closed。
- **否决：先上 P4-B 实现再补检查点 ADR**。理由：组织模型 §7.1 已把「断点续跑不是免费的」写成硬约束，P4 任务书 §1 把它设为派发门禁。

## 关联

- 计划项：P4-B 节点运行时；组织模型 §7.1 / §11 P4
- 相关 ADR：[ADR-048 执行触发来源与执行谱系](adr-048-trigger-provenance.md)、[ADR-050 显式图与任务 DAG 的边界](adr-050-graph-vs-task-dag.md)、[ADR-052 跨 run trace 与归因](adr-052-cross-run-trace.md)

## 实施核实注记（2026-12-16）

**已落地**（静态探查 + 真 PG spec，未在本轮回放真实进程重启）：

- 迁移 `1790000000245-CreateAgentCheckpoint`：`agent_checkpoint` 表与 `(run_id, attempt, seq)` 唯一约束落地。
- `modules/orchestration/checkpoint/`：`commit`（写入口，同事务更新 `checkpoint_seq`、fencingToken 校验不匹配即 409 `FENCED`）、`findLatest`（只读已提交 `max(seq)`）、恢复校验（租约 token → 预算预留 → cursor 顺序校验，任一失败 fail-closed）；五类 `kind` 词表已冻结。
- 检查点写入同时落 `checkpoint.write` trace span（见 [ADR-052](adr-052-cross-run-trace.md)）。

**未落地 / 保留口径**：

- 保留期与自动 GC（P4-Q1）未拍板：现状不回收历史检查点行，保留期策略另立决定后再开 GC。
- 「杀执行器重启后从最近检查点续跑」的端到端验收在本轮未跑真实进程；已有真 PG 用例覆盖写入原子性、fencing 409 与恢复校验分支。
