# ADR-052: 跨 run trace 与触发谱系对齐

状态：Accepted（已实施：迁移 246 + trace-writer + trace 只读面；2026-12-16 核实）
- 日期：2026-12-14

## 动机（问题与反证）

组织模型 §9 写明「现有 traceparent 只在本进程日志」，需要跨 run trace id 才能做到「一个业务请求 → N 个员工 → 一条时间线」（[组织模型 v1](../plan/digital-employee-org-model-v1.md):566）；[P4 任务书 §1](../plan/employee-orchestration-p4-tasks.md) 的 ADR-052 行要求 trace 与 ADR-048 的谱系对齐。

反证：

1. **ADR-048 已有可继承的因果列**：`trigger_source` / `trigger_context` / `correlation_id` / `parent_execution_id` 是执行行事实源（`adr-048-trigger-provenance.md:25-35`），链深上限 5、同 `correlation_id + dedupe_key` 幂等合并（同文件 :55-60）。另造 trace 协议会让同一请求出现两条互不相认的因果链。
2. **审计四元组已落库**：`employee-decision.service.ts:793-848` 的 `writeAudit` 写 `employeeId / principalId / cloneId / brainVersion / managerEmployeeId` 与 `argsHash`；`employee-local-file-access.service.ts:161-167` 同样插 `AuditAction`。trace 只需引用，不能重写主体语义。
3. **事件重放已有脱敏纪律**：`agent-event-stream.service.ts:779-818` 只投影四列并原样透传「写入侧已 sanitize/redact」的 payload；trace 若记完整工具参数会把凭据与 `private` 记忆正文带出。

## 方案（决策）

1. **跨 run trace 与 ADR-048 `correlation_id`/`trigger_source` 对齐**：入口生成 `trace_id` 并透传到所有子 run / `agent_run` / `employee_decision`；`correlation_id` 继承 ADR-048 执行谱系列，无上游时由服务端生成；`trigger_source` 仍按 ADR-048 从认证凭证推导，不由客户端请求体决定。
2. `traceparent` 与 `AUTOFLOW_TRACE_ID` 与新增 `trace_id` 并存而非替换：前者服务进程内日志，后者服务跨 run 编排时间线；两者通过 span 的 `correlation_id` 可互相检索。
3. 落 `orchestration_trace_span`，词表固定为 `graph.start` / `fork` / `node.start` / `tool.call` / `checkpoint.write` / `decision` / `join` / `intervention` / `node.end` / `graph.end`；`span_id` 在 `trace_id` 内唯一，跨 run 用 `parent_span_id` 串联。
4. **trace span 不写敏感 payload**：只写脱敏结构化事实——状态、耗时、ID、版本号、错误码；`private` 记忆正文、凭据、完整工具参数禁止入表（`employee-decision.dto.ts:180-247` 的 fail-closed 归一与脱敏口径同理）。工具参数只记**键名**与 `argsHash`（SHA-256），不记值。
5. 审计四元组落在 span 列上：`employee_id` + `clone_id` + `principal_id` + `brain_version`，并带 `manager_employee_id` / `human_owner_user_id`；**不改 `principal_id` 语义**（组织模型 §8.1 / D-59）。
6. **一条业务请求一条可查时间线**：`GET /runs/:id/trace` 按 `trace_id` 查 span（`fromSeq` / `limit` / 脱敏读面），同一时间线覆盖 3 员工 + 1 审批 + 全部 checkpoint/decision/intervention。
7. 采样（P4-Q4）：`graph.start/graph.end/decision/join/intervention/checkpoint.write` 全量；`tool.call` 只记键名；错误 span 全量保留。保留期与 `orchestration_trace_span` 索引同生命周期，读面统一走 sanitize 视图。

## 影响面（后果与验收）

- 收益：一次业务请求的全链路可查，排障不再靠时间戳猜；敏感数据不进 trace 表。
- 代价：每个节点/工具多一次 span 写入；`trace_id` 需跨 HTTP/队列/工具边界透传。
- 验收（真 PG + 真 Nest HTTP + 假传输层）：
  1. 一条请求触发 3 员工 + 1 审批，`GET trace` 返回的 span 同 `trace_id`，含 `fork` / `checkpoint.write` / `decision` / `join` / `intervention` 各类。
  2. 子 run 的 `correlation_id` 与 ADR-048 执行行一致；非法/缺失 `correlation_id` 按 ADR-048 处理（400 或服务端生成）。
  3. 注入含凭据和 `private` 记忆正文的工具参数，trace 表 `payload` 中查不到原值，只有键名与 `argsHash`。
  4. span 四元组齐全，且与 `AuditAction` 行的 `principalId` / `cloneId` / `brainVersion` 一致。

## 回滚

- 代码回滚：停止写 span 即可，既有 `traceparent` 日志与 ADR-048 执行谱系不受影响。
- 迁移回滚：`down()` 只删 `orchestration_trace_span` 及索引。
- 数据回滚：span 可整批按 `trace_id` 删除，审计表保留（审计是事实源，trace 是读面）。

## 分步计划（实施前置与重开条件）

| 步 | 内容 | 前置 / 验收 |
|---|---|---|
| S1 | 冻结 span 词表与脱敏字段清单 | 本 ADR Accepted；ADR-048 已 Accepted |
| S2 | `trace_id` 入口生成 + 透传 + span 写入 | 真 PG 断言一条时间线 |
| S3 | 脱敏读面 + 与 `AuditAction` 对账 | 注入敏感值反证 |

重开条件：若 `correlation_id` 在 ADR-048 中被 Superseded，须另立 ADR 重定归因口径；本 ADR 不允许另起第二套 trace 协议。

## 明确不做（否决方案与理由）

- **否决：另造第二套 trace 协议与 `trace_id` 替代 `correlation_id`**。理由：ADR-048 的执行谱系已是事实源，双链会让「一条业务请求一条时间线」不可查。
- **否决：span payload 写完整工具参数 / `private` 记忆正文 / 凭据**。理由：宁可不记也不能泄漏；读面统一 sanitize。
- **否决：用 trace span 替代 `AuditAction`**。理由：trace 是可丢弃的读面，审计是 append-only 事实源，二者生命周期不同。
- **否决：翻转 `principal_id` 语义来表达分身**。理由：组织模型 D-59 要求只加列不改义。

## 关联

- 计划项：P4-D 真栈验收；组织模型 §8.1 / §9；P4-Q4
- 相关 ADR：[ADR-048 执行触发来源与执行谱系](adr-048-trigger-provenance.md)、[ADR-049 agent 节点检查点](adr-049-agent-checkpoint.md)、[ADR-053 暂停接管与改派](adr-053-takeover-reassignment.md)

## 实施核实注记（2026-12-16）

**已落地**（静态探查 + 真 PG spec，未在本轮回放真实进程）：

- 迁移 `1790000000246-CreateOrchestrationTraceSpan`：`orchestration_trace_span` 表，`span_id` 在 `trace_id` 内唯一，跨 run 以 `parent_span_id` 串联。
- `trace-writer.util.ts`：入口 `trace_id` 继承到 run / `agent_run` / `employee_decision`；span 词表固定（`graph.start` / `fork` / `node.start` / `tool.call` / `checkpoint.write` / `decision` / `join` / `intervention` / `node.end` / `graph.end`）。
- 脱敏投影：span 只记状态/耗时/ID/版本号/错误码；工具参数只记键名与 `argsHash`，不记值；`private` 记忆正文与凭据不入表。join/checkpoint 写 span 前对 rationale、分支结果正文置空。
- 只读面 `GET /api/orchestration-runs/:id/trace` 按 `trace_id` 查 span（脱敏读面）。
- 审计四元组落 span 列：`employee_id` / `clone_id` / `principal_id` / `brain_version`，附 `manager_employee_id` / `human_owner_user_id`；`principal_id` 语义未翻转。

**未落地 / 保留口径**：

- 采样口径（P4-Q4：关键 span 全量、`tool.call` 只记键名）未独立拍板，现状按词表全量写入。
- 与 `AuditAction` 四元组对账以 `trace-writer.real-pg.spec.ts` 为准；本轮未跑真实进程跨表核对。
