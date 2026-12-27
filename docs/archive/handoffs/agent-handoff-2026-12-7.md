# AutoCodeFlow Agent Handoff（历史归档：2026-12）

> **本文件是历史快照，不再更新。** 本文件收录 2 段交接（2026-12-26 ~ 2026-12-26），由
> [`docs/AGENT_HANDOFF.md`](../../AGENT_HANDOFF.md) 滚动切分而来，保留用于追溯当时的决策与验证证据。
> 当前活跃交接请回 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)。
>
> 归档理由：主文件长期 append-only 增长到读不动（2026-12 实测 1387KB / 7518 行），
> 而接手时真正需要的是近期上下文，更早的段落属于历史证据。

---

## 本次交接（2026-12-26 · R74 / Wave 37 结构性防线、上限来源、执行器账本）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` 15 文件（5 新增）+ `apps/admin-web` 9 文件（3 新增）+ `apps/executor-node` 5 文件（3 新增）+ `apps/executor-python/maintenance.py` + 守卫/基线/文档。**零迁移**、无新错误码。 |
| W37-1 provider 图判据 | 新增 `src/common/__tests__/app-module-di-graph.{checker,spec}.ts`（静态解析 227 模块 / 498 类，复刻 Nest 两条注入规则）。**真启动这条路否掉了**：`Test.createTestingModule({imports:[AppModule]})` 即使换掉 DataSource/BullMQ 替身，230 模块只完成 33 个、loadInstance 在 1060 处持平 ≥300s 且零 socket ⇒ Nest 12 loader 死等。判据**能真失败**：摘掉 `@InjectDataSource()` 后两条用例转红并点名 `WorkItemReadPortAdapter 第 0 个构造参数 = Object`。口径修正：同一条 `import type` 参数 **tsc 发 `Function`、ts-jest 发 `Object`**。 |
| W37-2 run 上限 | 解析顺序：① `budget_allocation` 的 run 行 ② `SystemConfig` 键 `orchestration.run.budget_ru` ③ 缺失。**键不需迁移 seed**（`system_configs` 有管理端 CRUD、`validateConfig` 无 key 白名单、写面 pub/sub 逐出缓存）⇒ 运维 `PUT /api/config` 一行即生效。非法键值**不拦 run**（记 `limit_invalid_fail_open` + warn 点名键值）；**不用节点预算之和估上限**（`child.budgetRu` 来自 `input_snapshot.forkBudgetRu`）。`startRun` 那道闸仍不 deny（`requested=0`），只记账。 |
| W37-3 执行器账本 | 新增 `apps/executor-node/src/claim-ledger.ts`：`<WORK_DIR>/.claim-ledger/<executionId>.json`，状态 `claimed/finished/failed-recovered/superseded`。**不寄居 `meta/`**（受 TTL 清扫、只保护在跑 id，崩溃后恰恰不再在跑）；进 `PROTECTED_WORKDIR_NAMES`，python 侧 `_PROTECTED_WORKDIR_NAMES` 也补了同名项。原子写 tmp+rename，**失败 fail-open**（盘满不该让整机不接任务，代价用 `writeFailures` 可观测）。**恢复 = 补发一次 failed 回调，不重跑**（任意代码无法假设幂等）。`attemptSeq` 更高世代允许重领、同世代拒绝一次并收敛。**claim 放在 `createExecutionEntry` 之前**（否则 `release()` 会把在跑那条写成 finished）。 |
| W37-4 blocked 原因 | 前端确认 `nodeRuns[].result` 原样透出（`{...row}` 展开、不被 `ClassSerializerInterceptor` 裁）⇒ 无需后端补字段。新增 `BlockedReasonNote` 挂 `RunTracePanel` 与 `NodeDetailDrawer`，覆盖预算四终态 + 推进器收敛，倒计时复用 `slaRemainingInfo()`。**抓到假阳性**：resume/升级放回不清 `result.dispatch.budget`，照读会把已恢复/已成功的节点重标成卡住 ⇒ 加状态自洽闸门（终态原因只在 blocked/escalated 成立、暂时态只在 queued 成立）。 |
| W37-5 非根半状态 | 缺口成立且更不偶然：`claim` 不判根、`deriveDispatchWorkItemId` 只在无入边时回退 root ⇒ 缺 `workItemId` 的非根节点每拍 `work_item_missing` 零写入。放宽收敛判据去掉根过滤，只用事实不用时间启发式：**每个写 queued 的出口都是租约先行或同事务** ⇒「queued 且无活租约」的唯一出路已作废。误判代价 = 一条带 reason 的 blocked，resume 可救。 |
| W37-6 调研 | r74 数字员工产出与价值证明 550 行：P0 4 / P1 6 / P2 4。最硬四条：**交付物表全仓无生产者**（present 工具从未实现、唯一写口两个 HTTP 端点零 POST 调用者）、员工↔交付物无直连键、唯一四元组 agent_run 只在编排节点写、`work_item` 有 employeeId 却无 sessionId/runId。 |
| 验证 | 后端 135 套 / 1612 例绿（2 套 real-pg 存量无库红）；前端 `pages/orchestration` 22 套 / 262 例绿；`executor-node` 105 套 / 2670 例绿；`executor-python` `test_maintenance.py` 23 例绿（`--no-cov`）；守卫链 **12/157 零新增**（中途 `size-caps`/`enum-drift`/`desktop-bundle-drift` 真红，已按判据处理：`execute.ts` 重签 1080/24.9、`RUN_LIMIT_SOURCE_LABELS` 登记、`digest:regen`）。 |
| 未验证（诚实） | ① 判据只到元数据层：不证明 `onModuleInit` 不炸、scope 配错、外部资源可达；**「能编译出来」到「能跑起来」那条线仍未跨过**；② 无真 PG：join 上限判定、推进器收敛、预算门只到单测与内存替身；③ 执行器账本未做真进程集成（无 `kill -9` + 真 admin/Redis 的端到端），且**中台侧仍无「已领取」回执**（只有本地账本）；④ 中台重投是否真的抬高 `attemptSeq` 未实测（若不自增，第一轮重投会失败、第二轮成功，不会双跑）；⑤ `BlockedReasonNote` 只有组件测试、无浏览器；⑥ resume 不清命名空间仍是兜底而非根治。 |
| 下一批 | ① r74 P0-1「让交付物表有写者」（它是所有产出证明的根，且**先跑一条 count 证伪「零行」**）；② P0-2+P0-4 合并补两个归属键（`agent_turn_deliverables.employeeId`、`work_item.executedBySessionId/RunId`）；③ P1-1+P1-2 成本双写（token 账补 sessionId、RU 结算同事务追成本事件）；④ 中台侧「已领取」回执（`POST /api/executors/pull/ack` 或 pull 信封带 acked ids）；⑤ resume 清 `dispatch.budget`/`promoter` 命名空间。 |

## 本次交接（2026-12-26 · R73 / Wave 36 收口：把接缝变成能力，把越权面关上）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` 16 文件（4 新增）+ `apps/admin-web` 6 文件（2 新增）+ 文档 3。**零迁移**、无新错误码、无新审计动作。 |
| W36-1 DI 装配 | 根因不是 e2e：`work-item-read.port.ts` 用 **`import type`** 引 `DataSource`，`emitDecoratorMetadata` 于是发出 `design:paramtypes = [Function]`（切片在 ts-jest 与 nest build 两条路径实测），Nest 去找名为 `Function` 的 provider ⇒ **整个 EmployeeModule 装配失败**。修法是显式 `@InjectDataSource()`（`self:paramtypes` 优先），**不改测试**。它活过了一个轮次的原因：`make check` 从不启动真实 Nest 应用。 |
| W36-2 预算闸落点 | 核实到：**仓内没有任何代码创建 run/node 的 `budget_allocation` 行**（唯一 INSERT 在 `employee-budget.service.ts:92` 的管理端接口），编排侧只有 fork 时逐子预留（`join/orchestration-join.service.ts:309`）+ 20 多处 release/settle。闸改落在**预留之前**：`requested` = 这次真要扣的 `child.budgetRu`，deny ⇒ 写任何事实行之前抛出、事务整体回滚；degrade 记账进既有 fork span。同时修掉「所有 reserve 异常都被吞成 `ORCH_FORK_SNAPSHOT_INVALID(layer=budget)`」——那让「额度不够」在监控面上长得像「系统非法」。 |
| W36-3 推进器 | 补两个出口：**先判再 claim**（判据逐字复用 `orchestration-dispatch.util.ts` 的两个派生函数，不复制第二份）与**半状态收敛**（本 run 的根 + `queued` + 租约不存在/已过期 ⇒ 条件写成 `blocked` + `sla_at`）。用租约状态而非新列识别「本服务 claim 过」，因为 DDL 冻结在 246；这个上界安全，因为租约不存在时任何执行者都进不了 `start`。 |
| W36-4 名册收窄 | 三条读面此前任意登录用户可读全员名册。**不加 `@Roles`**：三个真实消费者（`/inbox`、`/employee-delegations`、`/bulk-ops`）都只取 `id`+`name`。改为对非 ADMIN 返回窄投影 `{id,name,status}`，岗位/项目/主管/职级/创建人/版本引用一律不外泄。**刻意不按 grant 收窄列表**——`propose` 只校验发起方，按 grant 收窄会把委派目标候选清空。 |
| W36-5 等待面板 | 新增 `WaitingOnPanel.tsx`：无等待整块不渲染（空占位会让「没人在等」与「读不到」长得一样）；倒计时**复用** `slaRemainingInfo()`（已有四处消费）；`overdue` = 后端判定 OR 本地时钟越过截止点（只信后端则永不红，只信本地则会与后端打架）。 |
| 验证 | 后端 133 套 / 1575 例绿（2 套 real-pg 为存量无库红）；前端 `pages/orchestration` 21 套 / 234 例绿；`tsc` 双端与 eslint 干净；i18n 三项全过；守卫链 **12/157 零新增**（过程中 enum-drift / pg-session-timezone-wiring / atlas-counts 真红，按判据登记后转绿）。 |
| 未验证（诚实） | ① **真 Nest 启动仍然没跑过**——3.1 修的是「已知的解析失败原因」，不等于「应用能起来」；② 没有真 PG：join 判定、推进器收敛、预算门的 SQL 只到单测与内存替身，26 套 real-pg skipped；③ 收敛 pass 只处理根节点，非根 `queued` 半状态仍是缺口；④ **run 上限的来源仍未落地**（`limit_missing` 现在是可观测事实，但没人给 run 设上限）；⑤ 名册窄投影解决的是「不泄露档案字段」，不是「按范围可见」；⑥ 前端只做了等待面板，`blocked` 的原因文案还没消费。 |
| 下一批 | ① **加一条「真 Nest 启动」判据**——`import type` + 装饰器元数据这类问题 tsc 与单测都看不见；② 决定 run 上限来源（管理面建行 or 配置键），否则预算闸一直是「有痕迹的空闸」；③ 前端消费 `result.dispatch.*.reason`；④ 非根 queued 半状态的出路；⑤ r73 调研（451 行，19 条：P0 3 / P1 9 / P2 7）的落地顺序：**先 P0-1+P0-3 合并做「执行端 in-flight 账本 + ack」**，它同时把 P0-2 的「静默消失」变成「可见的未确认」；协议兼容矩阵运行时零消费，不要先动。 |
