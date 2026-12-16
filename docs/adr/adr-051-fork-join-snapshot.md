# ADR-051: fork 快照继承与 join 三策略

状态：Accepted（已实施：fork 快照预留 + all/any/brain join；2026-12-16 核实）
- 日期：2026-12-14

## 动机（问题与反证）

组织模型 §7.3 只给了 fork/join 的名字，没给「竞速失败分支怎么取消」「脑裁超时谁接手」的可执行语义（[组织模型 v1](../plan/digital-employee-org-model-v1.md):480-496）；[P4 任务书 §6](../plan/employee-orchestration-p4-tasks.md) 的 P4-Q2/Q4 也把成本归属与 fan-out 上限留待拍板。不拍板就会退化为 last-write-wins 或无上界 fan-out。

反证：

1. **预算有层级但编排没有继承契约**。`BUDGET_SCOPES = employee, clone, work_item, run`（`budget.util.ts:12-22`），`reserve` 沿 parent 链、`settle` / `release` 只动本层（`employee-budget.service.ts:421-506`）；不冻结切片会导致并发分身一起超支。
2. **授权只能收窄**。`CreateEmployeeThreadForSessionInput` 明确「会话级授予 S 必须 ⊆ 锁定版本的 capabilitySet」（`employee-thread.service.ts:69-89`），fork 若传「当前状态」而非「快照」会让子分支拿到运行期新增能力。
3. **裁决只能引用既有引擎**。`employee_decision` 有 `rationale` / `policyVersion` / `decidedBy` / `needsHuman` / `slaAt`（`employee-decision.entity.ts:62-125`），红档由 `brain-decision.service.ts:87-170` 强制 `markNeedsHuman`，join 不能另写一套裁决。

## 方案（决策）

1. **fork 只继承快照，不继承当前状态**：
   - 上下文：消息 ID 列表 + 记忆版本 + `policy_version`，进 `node_run.input_snapshot`；
   - 授权：`employee_node.grant_snapshot` 必须是父 grant 的**子集**，五层求值 any-deny，跨级只收窄；
   - 预算：父 `budget_allocation` 的预留切片，先 `reserve` 再起分支；`budget_reserved_ru` 落检查点（见 [ADR-049](adr-049-agent-checkpoint.md)）。
2. 任何一项快照校验失败（grant 非子集 / 预留不足 / 版本缺失）整批 fork 回滚：不建子 `node_run`、不建子 `work_item`，返回 409 并带失败层；写 `fork` trace span。
3. **fan-out 上限**：图级配置约束单工作项分支数，超限拒绝启动并写 trace；分叉本身不需主脑逐次批准（组织模型 D-48）。
4. **join 三策略：`all` / `any` / `brain`（默认 `brain`）**，落 `orchestration_node.join_policy` 与 `merge_decision`：
   - `all`：全部分支 `succeeded` 才继续；任一失败且重试耗尽 → 节点失败，其余在途分支取消并释放租约/未用预留。
   - `any`：第一个 `succeeded` 即继续，其余分支显式 `cancelled`（可观测，不是查无此行），晚到成功忽略；全失败 → 节点失败。
   - `brain`：等全部分支终态，`branch_results` 汇总后走 `employee_decision`；brain / manager 可裁，红档 `needs_human=true` 必须 human/manager，SLA 超时升级到人（fail-closed），不得自动 applied。
5. 三策略都不做 last-write-wins：结果写入前必须完成 join 判定并落 `merge_decision`（`chosen` + `rationale` + `decided_by` + `policy_version` 必填）。
6. **不做 agent 自由聊天式编排**：没有 agent 互发消息自行决定下一步的通道；节点推进只由图边、审批结果与登记过的工具调用驱动（组织模型 §7.4：不可审计 / 不可复现 / 成本无上界 / 无法归因）。
7. 跨员工编排成本先记发起员工，不做受益方分摊（P4-Q2）；错误文案标明预算层级。

## 影响面（后果与验收）

- 收益：并发分支可复现、可取消、可归因；预算不透支；红档不会被自动批准。
- 代价：fork 前多一次预留与快照校验；`any` 的晚到成功被显式丢弃；`brain` 需要等齐分支，延迟高于 `any`。
- 验收（真 PG + 假模型/执行器）：
  1. 子分支 grant 非子集或预留不足时，fork 返回 409 且子 `node_run` 行数为 0。
  2. fan-out 超限被拒且 trace 有对应 span。
  3. `all` / `any` / `brain` 各跑一次：取消分支状态为 `cancelled`，租约释放、预留 `release` 落库。
  4. 红档 `brain` join 生成 `needs_human=true` 的 `employee_decision`，`merge_decision.status` 不被自动置 `applied`。
  5. 不存在 agent 互发消息的工具或表；节点推进只有图边与工具调用来源。

## 回滚

- 代码回滚：停止读 `orchestration_edge` / `merge_decision` 即可退回单线执行，既有 `employee_decision` 零改动。
- 迁移回滚：`down()` 只删编排新表；`budget_allocation` / `employee_decision` 行保留（已 `settle` 的不回滚）。
- 数据回滚：在途 run 取消，未用预留 `release`，已完成分支结果保留。

## 分步计划（实施前置与重开条件）

| 步 | 内容 | 前置 / 验收 |
|---|---|---|
| S1 | 冻结快照结构与 join 判定表 | 本 ADR Accepted |
| S2 | fork 预留 + 快照校验 + 整批回滚 | 真 PG 断言 409 与零新增行 |
| S3 | 三策略 join + `employee_decision` 引用 | 红档 fail-closed 用例 |

重开条件：若五层求值或 `budget_allocation` 的公开语义需要变更才能支持编排，须由新 ADR 裁决，不得在 fork 内偷改。

## 明确不做（否决方案与理由）

- **否决：last-write-wins join**。理由：丢失裁决理由与政策版本，违反 I-4 裁决留痕。
- **否决：继承父「当前状态」而非快照**。理由：运行期新增 grant/记忆会跨分身泄漏，违反 I-1/I-2。
- **否决：agent 自由聊天式编排**。理由：组织模型 §7.4 明确不可审计、不可复现、成本无上界、无法归因。
- **否决：brain 直接批准红档**。理由：`brain-decision.service.ts:96-103` 已 `markNeedsHuman(...RED_TIER_HUMAN_ONLY)`，红档唯一最终批准人必须是人（D-05）。

## 关联

- 计划项：P4-B fork/join；组织模型 §7.3 / §7.4；P4-Q2 / P4-Q4
- 相关 ADR：[ADR-046 数字员工身份](adr-046-digital-employee-identity.md)、[ADR-049 agent 节点检查点](adr-049-agent-checkpoint.md)、[ADR-052 跨 run trace 与归因](adr-052-cross-run-trace.md)

## 实施核实注记（2026-12-16）

**已落地**（静态探查 + 真 PG spec，未在本轮回放真实进程）：

- fork 四层快照校验（消息 ID 列表 / 记忆版本 / `policy_version` / grant 子集）+ 预算逐层预留；任一校验失败整批回滚：不建子 `node_run`、不建子 `work_item`，返回 409 并带失败层；`fork` trace span 已落。
- join 三策略 `all` / `any` / `brain` 判定落 `orchestration_node.join_policy` 与 `merge_decision`（`chosen` + `rationale` + `decided_by` + `policy_version` 必填）；`any` 晚到成功显式丢弃，其余在途分支置 `cancelled` 并释放租约/未用预留。
- fan-out 上限：节点 `config.maxFanout` 未配时取 `DEFAULT_FANOUT`，超限拒绝启动。
- 红档 `brain` join 走 `employee_decision`，红档 `needs_human=true` 必须 human/manager，不被自动置 `applied`。

**未落地 / 保留口径**：

- 跨员工编排成本先记发起员工（P4-Q2 口径），不做受益方分摊。
- 端到端「杀分支 / 红档升级」场景未在本轮跑真实进程；既有真 PG 用例覆盖快照 409、零新增行与三策略取消释放分支。
