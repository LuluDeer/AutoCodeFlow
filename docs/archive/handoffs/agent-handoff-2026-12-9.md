# AutoCodeFlow Agent Handoff（历史归档：2026-12）

> **本文件是历史快照，不再更新。** 本文件收录 1 段交接（2026-12-26 ~ 2026-12-26），由
> [`docs/AGENT_HANDOFF.md`](../../AGENT_HANDOFF.md) 滚动切分而来，保留用于追溯当时的决策与验证证据。
> 当前活跃交接请回 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)。
>
> 归档理由：主文件长期 append-only 增长到读不动（2026-12 实测 1387KB / 7518 行），
> 而接手时真正需要的是近期上下文，更早的段落属于历史证据。

---

## 本次交接（2026-12-26 · R77 / Wave 40 工具时间线、配额层、停机四步、委派回流、网关预授权）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` 约 95 文件（4 个迁移 372–375、十余个新 spec / 协作者）+ `apps/admin-web` 5 文件（成本词表、员工自查费用页）+ 契约产物（`openapi.json` / `api-types.ts` / api-reference 附录 / `openapi-en-map.json` +88 条）+ 文档与三份基线。**零新错误码**、零浏览器强依赖。 |
| W40-1 工具调用时间线（X-22） | 唯一一条「会误导排障」的缺口。迁移 372 建 `agent_tool_call_events`（append-only，`tool_call_id + seq` 唯一，`occurred_at` 与 `created_at` **分列**：前者是状态真正发生的时刻，后者只是这行被写入的时刻，合成一列就会把「补记」当成「当时发生」）。三个状态写入点各记一次迁移，**写入失败只 warn**（台账是可观测旁路，不许把工具调用搅失败）。读面 `GET /agent/sessions/:id/tool-calls/:rowId/timeline`。 |
| W40-2 三层配额（X-16） | 配额表、页面、接口都在，执行面**零读者**。`employee-scope-evaluator` 第 9 步接 Q 层：就近覆盖 node > employee > user，超限 deny `QUOTA_LAYER_EXCEEDED`（带 `quotaScope/quotaScopeId/quotaRule/quotaUsed/quotaLimit/quotaResetsAt`）；**越权判定优先于配额**（先判「你能不能干」，再判「还有没有额度」）。一次 OR 查询取三层，不注 service（避免模块环）；读失败 fail-open + `details.quotaLookupFailed`。ADR-047 §3.4 已补该 reason 码与语义。 |
| W40-3 离职停机四步（X-2/X-3） | 停机从「三张表」扩到六步：`work_item` 迁 `blocked` + 事件、租约置过期、grant 撤销，返回三个计数；`checklist` 与四步一一对应。 |
| W40-4 委派结果回流（X-5） | 新增 `delegation-run-finished.listener`：订 `orchestration.run.finished`，回查 `context_snapshot.source === 'delegation'`，条件写 `accepted→completed`（系统身份）+ 双通知（from_user_id + grant 持有者）。**刻意不改 `delegation.service.ts`**（该文件顶基线 860 行），也不回写 `work_item`。 |
| W40-5 网关预授权闸（X-14） | 原闸只认「已记账 + 1 微美元」，挡不住**正在发生的那一笔**。`checkCap(apiKeyId, policy, request)` 双口径：账本到顶 / `spend + est > cap`（est 按 `max_tokens × 单价` 估上界）都直接拒；单价缺失不再静默放行，走 `x-llm-pricing-missing` 响应头 + warn。 |
| W40-6 步骤成本与提示版本（X-23） | 迁移 373 给 `agent_steps` 加 `costMicroUsd`（bigint 微美元，不用 float：钱不能有二进制误差）与 `promptVersion`；**无 DEFAULT、不回填**，存量 NULL 表示「未记录」，读面显示「未记录」而不是 0；down fail-closed 并登记不可逆。前端两列。 |
| W40-7 预算耗尽熔断（X-17） | 第一版把熔断接在两处 catch 上，但 `EmployeeRunService.execute` 全链路不调用预算/编排服务 ⇒ **抛不出 `EMPLOYEE_BUDGET_EXHAUSTED`，熔断生产恒不触发**（只读复核者发现，lead 判为必须修）。重修版：`guardBudget()` 在**发起值守之前**按员工层可用额度判定（`availableRu === null` ⇒ 放行，读失败 fail-open），拒绝时先把本次 run 记成带标记的 `failed`、再直接调熔断、最后抛 409；`classifyFailure()` 成为唯一失败分类口子（两个 catch 共用，标记不随调用方漂移）；人工 `enable` 写一条 `skipped` 记录断开连续段（`manual_reenable_budget_reset`）——不加列、不加迁移。QUOTA_LAYER_EXCEEDED 明确**不**计入预算熔断。 |
| W40-8 一次性改派（X-8） | 迁移 374 `task_executions.dispatch_override`（jsonb，**刻意不进实体**：它是旁路事实，进实体就会被 ORM 整行回写覆盖）。路由 `POST /tasks/:id/executions/:execId/retry`（`@WriteGuard("task",{scope:"ownership"})` + 中档限流），只改本次、`tasks.executorId` 一字不动。逻辑整体在 `retry-execution.collaborator.ts`（276 行），service 只留一行委托（该文件净减 123 行）。**授权必须两道都走**：`assertCanWriteProjectAware` 落 `("task","write")` 证据 + `assertCanOperate` 保留 viewer 拒绝——只走后者会在成功返回前被 `WriteGuardEnforcementInterceptor` 判 500（假失败 + 真副作用）。幂等靠单条条件 `UPDATE ... WHERE status IS NOT DISTINCT FROM $4`：重复提交 409，不是静默返回上次结果（两次提交可能是不同目标执行器）。 |
| W40-9 两处遗留 | `/executors/pull/ack` 进 `EXECUTOR_MACHINE_PATH_PATTERNS`（机器面不该被人档限流）；成本读面词表跟随迁移 371 的四值。**lead 收口时发现读面其实没跟随**：`EmployeeCostEventDto.scope` 的 `@ApiProperty` 手写了两值，于是 OpenAPI 与前端类型里根本没有 `node_run` / `assigned_employee` ⇒ 词表提到 `budget/cost-event-scope.ts` 单文件（两个 DTO 都要用，写在一处会成 dto 环），并补 `parseCostEventScope` 在运行时挡「表 CHECK 与代码漂移」。 |
| W40-10 调研 | r77 企业审批与运维缺口 512 行：18 条（P0 3 / P1 8 / P2 7）+ 减法清单 + 落地顺序 A-3 审批送达 → A-1 裁决角色门 → A-2 委托生效 → C-1/C-2 漏跑 → D-1/D-2 分摊 → E-1/E-3 审计链。 |
| W40-11 知识敏感级与复审生效（X-18/X-20） | 迁移 375 给 `kb_docs` 加 `sensitivity`（三档，CHECK）+ `reviewedAt`；confidential 不得分享、检索注入打 `[CONFIDENTIAL …]` 前缀、未审 30 天降权 ×0.5（降权而非排除：排除等于把没复审的文档变成不可见，比降权更伤可用性）。`markDocReviewed` 改**两条条件写**（`reviewedAt IS NULL` → `reviewedAt < at`）：单用 `IS NULL` 会让第二次周期复审永远 0 行，而 fail-open 会把它吞成静默错数据。 |
| W40-12 员工自查费用（X-13） | `GET /employees/:id/usage/self`（USER + 本人判定，ADMIN 任意）只读；前端 `EmployeeMyUsagePage`。 |
| lead 收口 | ① 体量基线重签四处（`agent-runtime` 1395→1409、`agent-session` 1348→1384、`task.processor` 465→471、`task.controller` 1442→1491、`task.service` 3189→3200），每条都写了回滚值与「为什么这段搬不走」；② 迁移登记四处文档（`PLAN-CLAIMS` + atlas 两处 + admin-api README）310→314；③ `migration-symmetry-baseline` 不可逆补 373 / 375，**375 的理由串改中文后必须同步基线**（`entryKey` 含 reason，改文案不改基线会同时报「新增不可逆」+「清单陈旧」）；④ 审计动作 216 / 41 域（`task.retryExecution`）；⑤ 契约产物重导：`openapi.json`（+1012 行，含此前数轮未导出的 P1-4 等待面）+ 88 条英文映射 + `api-types.ts` + api-reference 附录（982 行）+ 响应 schema 覆盖基线 825→831；⑥ 前端成本词表四值 + 四色 Tag（run 与 node_run 同色会让人把节点成本当运行成本加总）；⑦ 修了两处**存量红**：`employee-run.service.spec` 的受控写例外表漏登 `present`（HEAD 上就是红的）、migration 373/375 的 spec 断言还是英文原句（文案改中文后失配）。 |
| 契约漂移代价（本轮最贵的一课） | `openapi.json` 从 W35 起就没再导出过，本轮一导就带出 1012 行增量，前端 31 条类型错误全部来自**旧夹具 vs 新合同**（等待面 `waitingNodes` / `waitingOn` / `waitingOnKind` / `waitingNodeCount` 变必填）。结论：**每轮末必须 `openapi:export` + `gen:api-types` + `typecheck:web`**，把漂移摊平到当轮，别攒到「某次顺手重导」。 |
| 验证 | 受影响后端套件 **183 套 / 1619 例绿**（3 套 real-pg 因本机无冒烟库跳过）；W40-8 定向 32/32（含 `write-guard-coverage` 的 ownership 钉死）；迁移 12/12；`typecheck:api` + `tsconfig.spec` + `typecheck:web` 全 0；契约重导后 `api-i18n` / `api-reference` / `response-schema` 全绿；**守卫链 12/157，与基线名单逐段相同（零新增）**；泄漏检查 1 处历史真名（`PLAN-CLAIMS:357`，HEAD 既有）。**真 PG 补了两处**：`autoflow_w17_verify` 施到 375 后 kb-share 4/4 转绿；`autoflow_test` 施迁移时报 `RangeVarGetRelidExtended`（该库自身状态坏，与迁移无关），`employee-desk-quota-followup.real-pg` 因此仍是红的，**且 HEAD 上同样红**。 |
| 未验证（诚实） | ① `guardBudget` 只看**员工层**可用额度：若真实扣减行是 run/节点层且员工层恰好为 0，预闸会比账本更早拒（判据同源但层次不同），没在真流量里验证过；② 熔断的「连续 3 次」依赖 `employee_trigger_runs` 最近 3 行，**并发两拍同时写**时的顺序只靠 `createdAt DESC, id DESC`，没有行锁；③ 改派路由只过了单测与拦截器级证据，**没有真执行器换台重跑的端到端**；④ 知识敏感级只在单测与 SQL 谓词层，没跑过「机密文档被分享 → 403」的真库路径；⑤ 前端 `EmployeeMyUsagePage` 无浏览器验证；⑥ `check:enum-consumers` 与 `check:query-param-required` 的两处红是 HEAD 存量（`approval-im.dto.ts` 的 `AlertChannel`、SCIM/approval-policy 的必填 query），本轮没碰。 |
| 下一批 | ① r77 §8 顺序：A-3 审批送达 → A-1 裁决角色门 → A-2 委托生效；② `guardBudget` 与账本扣减行对齐（要么改成「判即将被扣的那一行」，要么把员工层 0 明确定义成硬拒）；③ 改派补真执行器端到端；④ 存量两处守卫红（`AlertChannel` 手抄、SCIM 必填 query）；⑤ 把「每轮末重导契约」写进任务书模板。 |
