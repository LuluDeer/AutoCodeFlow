# ADR-053: 暂停、接管与改派的授权与 fencing 契约

状态：Accepted（已实施：intervention 记录 + 接管/改派 + fencing；2026-12-16 核实）
- 日期：2026-12-14

## 动机（问题与反证）

组织模型 §9 把人工接管列为 P1 必备项：「暂停/接管 run、释放租约、接管后审计；没有它，出问题只能杀进程」（[组织模型 v1](../plan/digital-employee-org-model-v1.md):572）。[P4 任务书 §1](../plan/employee-orchestration-p4-tasks.md) 的 ADR-053 行指出：现有人工接管只有 Task 级 `pause/resume` 与工具层租约，没有「接管一个跑了一半的 agent 节点」的权限与审计契约。

反证：

1. **会话级恢复没有授权主体**。`agent.controller.ts:753-757` 的 `resume` 只按 session id 操作，没有 owner / manager / ADMIN 区分，也不写 before/after 状态。
2. **租约已有 fencing，但写面可能绕过它**。`acquire` 对未过期且不同 holder 抛 `RESOURCE_LEASE_CONFLICT`，过期则取新 token 接管（`employee-lease.service.ts:158-219`）；`renew` 对 token 不匹配或过期返回 `RESOURCE_LEASE_FENCED`（同文件 :221-251）；`fencingTokensEqual` 用 BigInt 比较（`lease.util.ts:85-90`）。若接管路径直接覆盖 holder 而不换 token，旧持有者的在途写入仍会被接受。
3. **审计四元组已成型但缺干预记录**。`employee-decision.service.ts:793-848` 写 `employeeId / principalId / cloneId / brainVersion / managerEmployeeId` + `argsHash`；但没有 `pause/retry/reassign/takeover` 的 before/after 状态行，事后无法还原「谁在何时把节点从谁手里拿走」。

因此：**暂停/接管/改派必须有授权主体、fencing token 与审计四元组；禁止绕过 `resource_lease` 旧持有者写入；超时 fail-closed**。

## 方案（决策）

1. 授权主体三档：`owner`（工作项/节点 owner_user_id）、`manager`（沿 `manager_id` 管理链）、`ADMIN`。图定义 ADMIN；run 启停 owner / manager / ADMIN；接管与改派至少 manager 或 ADMIN；改派跨级只允许同或更低权限，任何提权在五层求值后返回 409（P4-Q3）。
2. 每次 `pause` / `resume` / `retry` / `reassign` / `takeover` / `cancel` 写一条 `orchestration_intervention`：`action / actor_user_id / actor_employee_id / from_employee_id / to_employee_id / reason / before_state / after_state / idempotency_key`；`reason` 必填，重复幂等键返回原行，**不产生第二行副作用**。
3. **fencing token 是唯一写入许可**：接管必须经 `resource_lease.acquire` 以新 `holderRunId`（= 目标 `node_run.id`）换发新 token；旧 token 的 `renew` / `release` / `orchestration.checkpoint` 一律 409 `RESOURCE_LEASE_FENCED`。禁止直接 UPDATE holder 字段或跳过 token 校验的覆盖写。
4. 审计四元组落在 intervention 与 trace span 上：`actor(employee)` + `clone_id` + `principal_id` + `brain_version`，附 `manager_employee_id` / `human_owner_user_id`；`principal_id` 语义不变（组织模型 D-59）。
5. **超时 fail-closed**：`blocked` / `escalated` 状态必须带 `sla_at`（DDL CHECK 保证）；SLA 到点升级到人或 owner，不自动放行、不自动切到新 holder。租约过期按 `isLeaseExpired()` 判定（`lease.util.ts:92-98`），非法时间按已过期处理。
6. 接管后复用原 `work_item`（P4-Q5），不新建工作项；`node_run.state = taken_over`，`attempt` 按重试规则递增（见 [ADR-049](adr-049-agent-checkpoint.md)），从已提交 `max(checkpoint_seq)` 恢复。
7. 所有写面带 `idempotencyKey`；错误码只追加到既有 catalog，不改既有码语义。

## 影响面（后果与验收）

- 收益：接管对象、授权人、时间、前后状态与归因齐全；旧 holder 无法再写，避免并发覆盖。
- 代价：接管多一次租约换发与干预写入；owner/manager 链路需可解析，缺失主体时按未授权拒绝。
- 验收（真 PG + 浏览器/真机）：
  1. owner / manager / ADMIN 三档各能执行被授权动作；无权主体返回 403 且无 intervention 行。
  2. 接管后旧 token 写 checkpoint / renew / release 均 409 FENCED，新 token 可写。
  3. 重复同 `idempotencyKey` 的 takeover 返回原 intervention 行，行数不增加。
  4. `blocked/escalated` 无 `sla_at` 的写入被 DB 拒绝；超时只产生升级事件与人工通知，无自动状态放行。
  5. 越权改派（提权、跨级）返回 409；DOM 状态与后端 intervention / span 行一致。

## 回滚

- 代码回滚：停止写 intervention 与 span 即可；租约与 `resource_lease` 表零改动。
- 迁移回滚：`down()` 只删 `orchestration_intervention`，既有 `resource_lease` / `employee_decision` 保留。
- 数据回滚：干预行可审计保留；已接管节点按 fail-closed 停在 `taken_over`，由人工决定重试或取消。

## 分步计划（实施前置与重开条件）

| 步 | 内容 | 前置 / 验收 |
|---|---|---|
| S1 | 冻结授权矩阵与 intervention 词表 | 本 ADR Accepted；P4-C 派发门禁 |
| S2 | 租约换发 + 旧 token 拒绝接线 | 真 PG 断言 409 FENCED |
| S3 | intervention + trace 四元组 + SLA | 浏览器真机负向用例 |

重开条件：若 `employee.manager_id` 管理链语义变更或引入新的授权主体类型，须另立 ADR 重拍授权矩阵；不得在接管端点内临时扩权。

## 明确不做（否决方案与理由）

- **否决：直接 UPDATE `resource_lease.holder_run_id` 完成接管**。理由：旧 token 仍有效，构成绕过旧持有者的写入；必须走 `acquire` 换发新 token。
- **否决：无授权主体的 `resume/takeover`**。理由：会话级 `agent.controller.ts:753` 只认 session id，无法回答「谁拿走了节点」。
- **否决：超时自动放行或自动切 holder**。理由：F-01 分身互等与 F-12 无法接管的对策都是升级到人，自动放行会制造责任真空。
- **否决：接管时新建 `work_item`**。理由：P4-Q5 建议复用原工作项，保持因果与预算链连续。

## 关联

- 计划项：P4-C 可视化与接管；组织模型 §8.1 / §9；P4-Q3 / P4-Q5
- 相关 ADR：[ADR-046 数字员工身份](adr-046-digital-employee-identity.md)、[ADR-049 agent 节点检查点](adr-049-agent-checkpoint.md)、[ADR-052 跨 run trace 与归因](adr-052-cross-run-trace.md)

## 实施核实注记（2026-12-16）

**已落地**（静态探查 + 单测/真 PG spec，未跑浏览器真机）：

- `orchestration_intervention` 干预记录：`pause` / `resume` / `retry` / `reassign` / `takeover` / `cancel` 每次写一条，含 `action` / `actor_user_id` / `actor_employee_id` / `from_employee_id` / `to_employee_id` / `reason` / `before_state` / `after_state` / `idempotency_key`；`reason` 必填，重复幂等键返回原行、不产生第二行副作用。
- 授权三档 `owner` / `manager` / `ADMIN`；接管与改派至少 manager 或 ADMIN；改派跨级只允许同或更低权限，提权在五层求值后 409。
- fencing：接管经 `resource_lease.acquire` 以新 `holderRunId` 换发新 token；旧 token 的 `renew` / `release` / 检查点写入一律 409 `RESOURCE_LEASE_FENCED`；不直接 UPDATE holder 字段。
- 审计四元组落 intervention 与 trace span；`blocked` / `escalated` 必须带 `sla_at`，超时 fail-closed，不自动放行、不自动切 holder。
- 接管复用原 `work_item`，`node_run.state = taken_over`，`attempt` 按重试规则递增，从已提交 `max(checkpoint_seq)` 恢复。

**未落地 / 保留口径**：

- 浏览器/真机负向用例（三档授权 403、旧 token 写 checkpoint 409、越权改派 409、DOM 与 intervention/span 行一致）本轮未跑；既有服务级 spec 覆盖授权与 fencing 分支。
- 干预动作是否同步写 `audit_logs` 属另一台账项（OBS-03，P1 未闭环）；本 ADR 的四元组落点是 intervention 行与 span 列，不代替 append-only 审计表。
