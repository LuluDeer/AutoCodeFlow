# AutoCodeFlow Agent Handoff

> **产物目录不入版本库**：`artifacts/verification/**` 是本机验证证据（截图 / JSON / 日志），
> `.gitignore:243` 的 `/artifacts/` 已覆盖，但 2026-11-27 的一个历史提交把它误加进索引；
> 本轮已 `git rm --cached` 从版本库移除、本地文件保留。下方历史段中引用这些路径仅为
> **当时的事实记录**，干净检出里不存在属预期，不代表验证缺失。
>
> **滚动归档规则**：本文件只保留「最近 30 天」且总量 **≤ 100KB**（先到为准，新的加在最上面）。
> 超出后运行 `node scripts/docs/rotate-handoff.mjs`：较早段落按月份滚入
> `docs/archive/handoffs/agent-handoff-<YYYY-MM>.md`，原文逐字保留、只重写相对链接。
> 上限由 `scripts/docs/check-docs.mjs` 的 `budget` 判据把守（>140KB / 1200 行即判红）。不要删除历史段——归档，不是丢弃。
>
> **方向来源（各段通用）**：用户要求以项目负责人身份持续编排「模块负责人 → worker agent」，
> 推进修复 / 优化 / 重构 / 治理 / 拓展 / 新增；总 agent 数不限，但必须考虑设备性能与并发冲突。
> 台账见 [ORCHESTRATION-LEDGER](archive/reports/orchestration-ledger.md)。

## 本次交接（2026-12-26 · develop CI 51943095764 本地复验）

- **入口**：Node 24、PG 16、Redis 7；每个 E2E 分片用独立新库及 Redis，先跑 `npm run migration:run`。`npm run swagger:export` 只加载目标套件，保留完整类型元数据和英文注入；生成契约和前端类型逐字节一致。
- **验收**：后端全量 17105 通过、9 跳过，分支 76.83%、函数 82.78%；三个真库 E2E 分片合计 754 通过、5 跳过，费用闭区间另验 UTC 与上海时区。执行器 2683 通过、14 跳过。前端四片 5744 通过、1 跳过，合并行 78.61%、分支 72.05%；真实 Chromium + 离线接口两组门禁 108/108、50/50，会话旅程 10/10。Quick Ask 的关闭、自恢复只验到主进程替身，不能代替 Windows 冒烟。
- **发布前**：本次未推送。提交时纳入新增测试和真库辅助文件；新版本工作流首次拉 ECR，重新运行时切换到相同摘要的 Docker Hub 官方镜像。仍需在新提交上观察 Actions，尤其是 Windows Electron 取消与冷恢复；重跑旧提交不含修复。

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

## 本次交接（2026-12-26 · R76 / Wave 39 记忆与知识收权、分块自愈、执行器回执落地）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` 约 30 文件（含迁移 371、8 个新 spec / 收口文件）+ `apps/executor-node` 3 文件（2 新增）+ 文档与体量基线。**零浏览器改动**、零新错误码。 |
| W39-1 记忆治理面收权 | r75 P0-1：`memory-governance` 两个控制器 **13 条路由**（治理 11 + 整合 2）一律类级 `@Roles(UserRole.ADMIN)`，读端点（stats / pending / conflicts / memories）也收；删掉原来的 `@WriteGuard("memory-governance",{scope:"authenticated"})`——同一路由上角色门控与写声明不共存（`route-authz-matrix` 判据 (2)），而 `@Roles(ADMIN)` 比 `authenticated` 更紧。spec 251 行钉住：真装饰器元数据 + 真 RolesGuard（ADMIN 过 / USER 403 / 无 user 拒）+ 路由清单固定 + `RolesGuard` 仍以 `APP_GUARD` 全局注册（否则 `@Roles` 只是注释）。**注意 `modules/memory/` 不动**：私人读面的 `PRIVATE_MEMORY_PREDICATE` 已含 `owner_user_id = $2`，给治理面加闸不等于给私人面加闸。 |
| W39-2 知识分块自愈 | r75 P0-2：`rebuildChunks` 此前只被它自己的 controller 调 ⇒ 新建/编辑/归档/摄入都不重建分块，`kb_search` 核心承诺不成立。新增 `knowledge-base/kb-chunks.autosync.ts`（DELETE/INSERT 与 `rebuildChunks` 同口径、同事务边界），接进 `kb-doc.service` 的 create / update / restore 与 `kb-ingest.service` 摄入后四路；**重建失败只 warn、不回滚主写入**（主写入是用户意图，分块是可重算派生）。 |
| W39-3 按源遗忘接线 | r75 P0-3：`isExcluded` 此前全仓无生产调用者。新增 `memory/provenance/memory-ingest-gate.ts` 收敛一份共享谓词（`isSessionIngestExcluded` / `writeMemoryOrigin` / 归一化），`remember-fact` 与 `episode.listener` **两个 origin 写者**都过闸门：已排除会话 ⇒ 0 条 memory + 0 条 origin + 一条 `skipped` 审计（不是静默成功）；`MemoryProvenanceService.isExcluded` 改为委派同一实现，管理面看到的排除状态与摄入面拦不拦不可能各说各话。**闸门 fail-open**（查库异常放行，只 warn），理由见 §5。另删掉无人调用的 `notFromExcludedSessionSql`：召回侧今天靠 `forgetBySession` 置 archived 排除，留一份没人拼的谓词只会养出第二个口径。 |
| W39-4 执行器回执 | W38 遗留 A：`apps/executor-node/src/pull-ack.ts`（接受后发一次 ack、同 claim 不重复发、失败只 warn 且**永不抛**），`pull.ts` 用 `ackAcceptedExecution` 一行接在「已领取成功」之后并补一层 `.catch`——ack 的任何结局都不改变这一轮的 `claimed` 语义。 |
| W39-5 工作区变更轮末 | W38 遗留 B：新增 `agent/deliverables/workspace-changes.turn-hook.ts`（`TurnWorkspaceChangesRecorder` + `recordTurnWorkspaceChanges`：台账 → 本轮步的调用 → 结构化事实），runtime 只加端口字段 + setter + 轮末一行 `await`（+6 非注释行）。**装配点是 lead 补的**：`deliverables.module.ts` 的 `onModuleInit` 里 `runtime.setWorkspaceChangesPort(new TurnWorkspaceChangesRecorder(...))`——没有这一步端口永远为 null，钩子等于没接。 |
| W39-6 成本归因到节点 | W38 遗留 D：迁移 `1790000000371` 把 `employee_cost_event.scope` 的 CHECK 由 `work_item \| run` 扩到四值（`node_run` / `assigned_employee`），列宽 16→32（`assigned_employee` 是 17 字符，只改 CHECK 会以 22001 失败）；down 刻意 fail-closed（先人工处置归因行，否则重建旧 CHECK 以 23514 失败）。`EmployeeBudgetService.settle` 新增第四参归因上下文，`node-budget-settlement.util` 传 `{scope:"node_run", nodeRunId}`；**归因不参与 dedupe**（否则换归因就能给同一笔钱记第二次账）。读面 `COST_EVENT_SCOPES` 刻意不动，查节点级事件用 `scopeId`。 |
| W39-7 调研 | r76 企业场景六轴 550 行：23 条（P0 6 / P1 10 / P2 7）+ §7 那 18 条「已覆盖但易误当缺口」减法清单 + §8 落地顺序 X-22 → X-16 → X-2+X-3 → X-5 → X-14。 |
| 验证 | admin-api 定向 **133 套 / 1354 例**绿（memory / memory-governance / knowledge-base / kb-retrieval / deliverables / budget / transport / sweep / migrations）；守卫面 10 套 / 107 例绿（含 `route-authz-matrix`、`write-guard-coverage`）；执行器 106 套 / 2683 例绿；`typecheck:all` 通过；`check:docs`（内含 doc-style 用例）通过；`check-atlas-counts` 迁移自述 **310 个 / 末个 371**；`check:enum-drift` 150 个枚举声明通过。**lead 收口修了三处**：① `agent-node-completion.service.spec` 的 `settle` 期望补上第四参（否则断言真实新增的归因）；② `deliverables.module` 的端口装配（见 W39-5）；③ `agent-runtime.service.ts` 体量条目按实测重签 1395 / 880（该条目上次签字在 R70，HEAD 上早已超旧基线）。 |
| 未验证（诚实） | ① **无真 PG**：闸门 SQL 只在内存替身里断言列名与谓词形状，没跑过「A 写、B 遗忘、A 再写被拒」；迁移 371 只跑单测，没跑空库全链与 revert drill；② **fail-open 的代价是真的**：排除表查询一失败，被遗忘会话可以再写一次记忆，且没有「跳过次数」计数器 ⇒ 监控上不可见；③ 治理面切 ADMIN 后没逐个前端页面核对普通用户入口（预期只在 ADMIN 菜单下）；④ **`pull/ack` 只过单测**，没做中台 + 执行器联调，「真实系统里已领取是否出现」仍未验证；⑤ 召回侧没有 SQL 级排除谓词（靠归档），若将来出现「忘了归档」的路径必须重新接。 |
| 下一批 | ① r76 §8 顺序；② `pull/ack` 联调；③ 治理面要不要从 ADMIN 演进到「我的记忆我管理」（员工级 grant 自助）；④ 成本读面 `scope` 词表是否跟随表上 CHECK 扩到四值；⑤ 下一轮任务书直接吸收 r76 §7 的 18 条排除项。 |

## 本次交接（2026-12-26 · R75 / Wave 38 员工产出账本：交付物有写者、归属键、成本双写）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` 约 50 文件（含 4 个迁移 367–370、多个新 spec）+ `scripts/`（sop 内部工具清单、enum allowlist、轻量豁免）+ 文档。**本轮首次有执行器/成本侧改动**：`ai.service` token 记账传 sessionId、`EmployeeBudgetService.settle` 同事务追成本事件。**零浏览器改动**。 |
| W38-1 present 工具 | r74 P0-1：`PRESENT_TOOL_SPEC` 写好了从未注册 ⇒ `agent_turn_deliverables` 全仓无生产者。本轮注册进 `tool-registry`（`AGENT_INTERNAL_TOOL_SPECS`）、`SESSION_TOOL_ALLOWLIST` **只放 `employee_run` 与 `employee_chat`**、`CAPABILITY_TO_TOOLS` 新能力键 `deliverable.declare`、`gate-inventory`（upstream-gated 19→20）；新建 `agent/deliverables/deliverables.tool-handler.ts`（225 行）经 `ModuleRef strict:false` 惰性解析 `AgentDeliverablesService.recordDeclared`（deliverables 模块反向 import agent 模块，直注会造环）。**turnSeq 从既有事实链推出**：`ctx.idempotencyKey`（`<sessionId>:<toolCallId>`）→ `agent_tool_calls(sessionId, toolCallId).stepId` → `agent_steps.seq`；取不到 ⇒ 抛可读错误、零写入（不硬编码 0、不自造计数器）。参数里任何非 `files` 键硬拒。 |
| W38-2 归属键 + 读面 | 迁移 368：`agent_turn_deliverables."employeeId"`（camelCase，沿用该表既有列口径）+ 索引；`work_item.executed_by_session_id` / `executed_by_run_id`（snake_case，沿用该表口径）+ 索引；无 FK。交付物按 `agent_sessions.contextJson.employeeId`（服务器主体前缀 + UUID 形状）只回填能确定的；work_item 不回填。读面 `GET /api/employees/:id/deliverables`（挂在 `AgentDeliverablesModule`，类级 `@Roles(ADMIN, USER)`，服务层再按「ADMIN 或有效 grant」收窄，其余与员工不存在同形 404）——**比名册更严是刻意的**：名册只回 `{id,name,status}`，这个面回具体路径与行数。`work_item` 的两列在终态迁移时由「最近一条 agent_run」补。 |
| W38-3 已领取回执 | 迁移 367：`task_executions."claimedAt"` + `"claimedAttemptSeq"`（**两列不是一列**：`attemptSeq` 在 `task.processor` claim 时自增，单存时间戳会把重投的新一代误判成已 ack）；sweep 用 `claimedAttemptSeq === attemptSeq` 自校验，无需改 claim 写路径。端点 `POST /api/executors/pull/ack` 放新 `ExecutorPullAckApiBase`（controller 已顶基线，照 `ExecutorBindingApiBase` 继承先例），鉴权同 pull（`@Public` + `@WriteGuard("executor", token)` + per-executor token）。两档语义（lead 裁决）：未 ack 过期 ⇒ 照旧重投；**已 ack 超 2× 宽限 ⇒ 只收敛 FAILED、不重投**，errorMessage 带 `claimed_but_never_completed`。 |
| W38-4 成本双写 | 迁移 369 `ai_usage_ledger."sessionId"`（可空、无 FK、零回填；`callerRef` 写的是 provider 名不能当归属键）；迁移 370 `employee_cost_event."dedupe_key"`（可空 + 部分唯一索引）。`ai.service` 的 chatMultimodal / stream 与 agent 运行时主 LLM 循环把 `sessionId` 送进记账；`EmployeeBudgetService.settle` 在**自开事务**时同事务插一条事件（`dedupe_key = budget_settle:<allocationId>:<结算前 settled>:<amount>`，`ON CONFLICT DO NOTHING`），**传 `manager` 的外部事务不追事件**（work-item 自动化仍写自己那条，防双写）。`employee_cost_event` 的 CHECK 只许 work_item 与 run 两种 scope ⇒ employee/clone 层 settle 不落事件（不报错）。 |
| W38-5 resume 清命名空间 | W37 的前端状态闸门是兜底；根治在写侧。新增 `intervention/stale-result.util.ts`（`CLEAR_STALE_RESULT_SQL` = `("result" - 'promoter') #- '{dispatch,budget}'`，非对象原样不动、路径不存在 no-op；`withStaleResultCleared()` 一处拼），接进 **7 个把节点放回 queued/created 的 SQL**：`RESUME_NODE_SQL` / `RESUME_ESCALATED_NODE_SQL` / `RESUME_BLOCKED_GATE_NODE_SQL` / `RESUME_ESCALATED_GATE_NODE_SQL` / `UPDATE_RETRY_SQL` / `UPDATE_REASSIGN_SQL` / `node-runtime.service.ts` 的 recover `RESUME_SQL`。 |
| W38-6 调研 | r75 知识与记忆产品化缺口 525 行：20 条（P0 5 / P1 9 / P2 6）。最硬：记忆治理面只验登录即可读全量 private 正文；**知识分块没有自动维护**（create/update/restore/ingest 都不重建 chunk ⇒ 新建文档搜不到、`kb_search` 核心承诺不成立）；按来源遗忘未接摄入侧；无人值守员工无主体 ⇒ 四段记忆零注入；离职/匿名化不清记忆与知识。 |
| 验证 | 受影响后端套件 **247 套 / 3381 例绿**（6 套 real-pg skipped）；`check:migrations` **309 个全部已注册**（367–370 四行已写进 `PLAN-CLAIMS` + atlas 两处 305→309 + deployment 305→309）；`check:migration-symmetry` 309/0 违规（367 down 拆成两条独立 DROP COLUMN）；`check:credential-columns` 给 `ai_usage_ledger.sessionId` 加豁免（非凭据）；`scripts/agent-sop-check.mjs` 内部工具清单补 `present`（20→21）；守卫链见提交信息。 |
| 未验证（诚实） | ① `present` 从未在真实 Nest 里跑过（替身）；② **`deliverable.declare` 是要先建的能力键**（与 `delegation.propose` 同口径）：管理员建出来并授进员工版本前，`present` 被投影裁掉 / `employee_run` 门禁 fail-closed——必须写进部署说明；③ `recordWorkspaceChanges` 仍未接（第二个写者）；④ 归属只到「最近一次执行」（`work_item` 两列单值，重试/换人会覆盖，无明细表），A2A 派发与 employee_chat 不覆盖；⑤ **执行器侧还没人调 `pull/ack`** ⇒ 今天真实系统里「已 ack」永不出现，sweep 两档判据只有单测 + 真 PG SQL 级证据；⑥ 成本事件只覆盖 work_item/run 两层、到不了 nodeRun/assigned_employee，`sessionId` 只有 agent 主 LLM 循环填（llm-gateway 等传 NULL）；⑦ w38-executor-ack 切片中途因提供方错误中断，spec 由 lead 补写（15 例）；⑧ `agent-runtime.service.ts` +1 落在早已超基线（1381）的存量红上，未重签。 |
| 下一批 | ① 执行器侧调 `pull/ack`（`acceptExecution` 成功后一行，让「已 ack」真的出现）；② `recordWorkspaceChanges` 的轮末挂点；③ `deliverable.declare` 部署说明；④ 成本事件精确到 nodeRun/assigned_employee（给 `settle` 加归因上下文，改 `node-budget-settlement.util` + reclaim sweep 两处）；⑤ A2A 路径补 `executedBySessionId`；⑥ r75 的 P0 三条：记忆治理面收权（极小改动）、知识分块自动维护、按源遗忘接线。 |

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

## 本次交接（2026-12-26 · R72 / Wave 35 编排运行期：把「一次 run 自己跑完」的断线接上）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` **40 个文件（22 新增 / 18 修改）** + 文档 3。**零迁移**、**不动客户端**、**不动 agent 工具面**；`waitingOn` 只给 DTO 加可选字段，无破坏性契约变更。 |
| W35-1 节点提示来源 | 新增 `transport/node-prompt.util.ts`（纯函数）。优先级 **nodeConfig > nodeInputSnapshot > run.contextSnapshot > 上游 `node_run.result` > 兜底**；第二层是刻意保留的（既有 e2e 夹具与 adapter 单测都通过 `node_run.input_snapshot.instruction` 传指令，删掉会把它们打回兜底）。截断按**整条**（单条上游 400 字 / 上游合计 2000 字 / 指令 4000 字），切在句读处——半句结论比没有结论更危险。**不做内容过滤**：护栏在入站侧，提示装配不是第二道护栏。事实：此前 `contextSnapshot` 只以**键名**进 `graph.start` span，`startRun` 给根节点写的 `inputSnapshot` 是 `{}`，所以「这次 run 该干什么」在提示层从来不存在；W34 委派写进去的 `handoffNote` 是死数据，本轮第一次被读到。 |
| W35-2 预算不可用 | 判据在 `NodeRuntimeService.start` 事务内（`BUDGET_RESERVATION_SQL` 要 `reserved > 0`），dispatch 侧原本把三种 409 压成一句 `skipped: budget_required` 丢掉。现在分两种：**还没预留**（暂时态）写 `result.dispatch.budget.deferCount` + 退避（退避谓词进候选 SQL，未到点不进候选集——这才是「退出队首」的本体）；**耗尽 / 分配行不存在**（终态）⇒ `blocked` + `sla_at` + 一条 `decision` span（`payload.event='node.budget_unavailable'`）。零迁移，reason 承载在既有 `result` jsonb 的命名空间。**实测抓到一个真 bug**：`jsonb_set('{}','{dispatch,budget}',…,true)` 在 PG 里不创建中间层，既不报错也不写——改成「先构建一层 patch 对象再与 result 做 jsonb 拼接」，逐层合并。 |
| W35-3 重跑 | 新增 `intervention/retry-attempt.util.ts` + `orchestration-retry-sweep.service.ts`。**不改 `attempt` 语义**（闸门单据身份 `<node_run_id>:a<attempt>`、`agent_run` 唯一键、检查点序号都挂在它上面，DDL 冻结在 246）：`humanRetries` = `orchestration_intervention` 里 `action='retry'` 的行数，`autoAttempts` = `attempt − humanRetries`，两边都取 `max_attempts` 作档位但判据互不影响。顺带把一个从建图起没人读过的东西接上：`orchestration_node.max_attempts` 全仓此前只在 DDL / 实体 / DTO 出现。退避不引延时队列、不加列：到期 = 既有 `finished_at` + 纯函数延迟，每拍重算；首档 45s 比 cron 一拍 60s 略短，避免锁相。自动重跑**不取租约、不预占预算**。 |
| W35-4 run 级预算闸 | 新增 `budget/run-budget-gate.util.ts`（allow/deny/degrade，金额全走 bigint 1e-4 RU，不过浮点），`startRun` 事务**之前**落闸，deny 用既有 `EMPLOYEE_BUDGET_EXHAUSTED` 不新增码表条目，degrade 写进 `contextSnapshot.runBudgetGate`。`requested` 传 0：startRun 阶段没有节点实例，拿图节点预算之和是估算，估高了会 deny 掉本来能跑的 run。**它今天不具备否决力**——见「未验证」。 |
| W35-5 等人可查询 | 新增 `waiting-on.util.ts` + `waiting-on-facts.util.ts`。字段名刻意叫 **`waitingOnKind`**（不叫 `waitingKind`）：会话读面已有 `waitingKind: approval \| auto_resume \| other`，两个同名不同值域就是下一轮读错的源头。编排侧 6 个值是会话侧的**精化**，`toSessionWaitingKind()` 把 `approval` 映射回 `approval`、其余回落 `other`（契约函数，当前无调用方）。controller 只读派生，仓储 `@Optional` 注入、缺席也能从 `node_run.state` + `sla_at` 判出 escalated/blocked 的等待。**没有**把 `escalated` 加进终态集合（会改 sweep 与预算回收语义）。 |
| W35-6 因果与观测 | 新增 `transport/span-parent.util.ts` + `sweep/skipped-observe.util.ts`。`node.start.parentSpanId` 挂**上游 `node.end`**，不是 `graph.start`——后者已用 `node_run_id` 锚定根节点，都挂它会令同 run 内节点成为并列兄弟、DAG 形状丢失。多前驱主因取 `(nodeId, nodeRunId, attempt)` 稳定序首条（`node_run` **没有 `created_at` 列**，时间戳排序在这里根本做不到），其余进 `payload.causal.upstreamSpanIds`；根节点回落 `graph.start`；皆无 ⇒ `null` + `causalSource="none"`，**不编造父节点**。skipped 归一成闭集 reason code 打一行 warn，`failed` 与 `skipped` 分开计数（「试了没成」与「压根没试」是两个动作）。不新增计数器名（`RUNTIME_COUNTERS` 是闭集）。 |
| W35-7 claim 推进器 | 新增 `dispatch/orchestration-run-promoter.service.ts`。**任务目标在实现中被纠正**：原计划把 run 从 `created` 推成 `queued`，但 `orchestration_run.state` 的 CHECK 里没有 `queued`，且 dispatch 候选集要求 `run.state IN ('created','running')`——改 run 状态会**永久断派发**。真缺口在节点：`node_run` 的 `created→queued` 唯一写者是 `claim`，唯一调用点只有 HTTP `POST /orchestration-node-runs/:id/claim`，所以 `startRun` 之后没人推进，`employee-delegation.dispatch()` 建出来的 run 根节点永远不执行。改为只把**根 node_run** 条件写成 `queued` 再调既有 `claim`（不复制租约逻辑）。不变量：`NODE_LEASE_TTL_SECONDS (300s) > dispatch cron (60s)`。kill-switch `orchestration.promoter.enabled` **默认关**。 |
| W35-9 接线（lead） | `orchestration.module.ts`：`import SystemConfigModule`（**不是 @Global**，不显式 import 则推进器开关永远打不开）+ providers 注册 `OrchestrationRunPromoterService` / `OrchestrationRetrySweepService`。`handleDispatchCron` 接住 `dispatchQueued()` 返回值并 `observeSkipped`+`formatSkipSummary` 落 warn。`node-runtime.service.ts` 的 `parentSpanId: null` 换 `resolveNodeStartParent(...)` + 新增 2 条只读 SQL + `payload.causal`，并补 3 例 spec（有入边 / 根节点回落 / 皆无）。`SKIP_REASON_CODES` 补 3 个 P0-2 终态码，否则它们落进 `unknownRawReasons`。`agent-node-completion.service.ts:805` **本轮不接**（非注释行 922 = 基线 ceiling 922）。 |
| 验证 | 编排模块 **50 套 / 675 例绿，14 套 `.real-pg` skipped**；`make check` **7/7**；守卫链见提交信息；`check-size-caps` 对本轮文件 **0 命中**（无基线重签）；审计词表 / 迁移 / 错误码表**零变动**。 |
| 未验证（诚实） | ① **没有真 PG**：14 套 real-pg 全 skipped；三个切片各用一次性脚本在临时 schema 跑过真 SQL（推进器 21 断言 / 预算 11 断言 / 提示来源 psql 对拍），脚本未进仓库、**不可复跑**。② **没有真 Nest**：`test/orchestration-transport.e2e-spec.ts` 8/8 红，报 `Nest can't resolve dependencies of the WorkItemReadPortAdapter (?)`；用本轮没碰过的同族 `orchestration-transport-script.e2e-spec.ts` 复跑同样 9/9 红、同一报错 ⇒ **分支级既有装配问题（W34 引入）**，但后果落在本轮：推进器、重跑 sweep、`waitingOn` 读面都没有一次真实 Nest 启动验证，DI / `@Cron` 真实触发 / 多副本 leader 竞选都只在 tsc 与单测里成立。③ **run 级预算闸今天没有否决力**：`runId` 在 `startRun` 内才生成，事先不可能存在 `scope='run'` 的分配行 ⇒ `runLimit` 恒缺失 ⇒ 恒 fail-open；且 `chk_budget_not_over` 使 `reserved+0>limit` 不可达。它是就位的接缝，不是生效的闸。④ 推进器默认关 ⇒「created 节点终于有人推」默认不发生；开启前提是图上节点能派生出 employee，否则租约过期后节点停在 `queued` 无法再 claim（恢复靠干预 retry），这个前提没有代码守着。⑤ 前端零改动：`waitingOn`/`waitingNodes` 只有 API 形状。 |
| 下一批 | ① 把 run 级闸挪到「节点预留创建」那一步（fork/start），那里才有真实 `requested` 与分配行；并给 `delegation.dispatch()` 一条额度耗尽的 `dispatch_failed` 路径。② 修 EmployeeModule 的 `WorkItemReadPortAdapter` 装配（它换掉了整条真 Nest 验收链）。③ 打开推进器并补前置校验（派不出去就别 claim，或把「claim 后起不来」收敛成 `blocked`）。④ 前端接 `waitingOn`。⑤ r72 调研（550 行，静态探查级）最硬结论：**tenant 维度零实现**、118/162 实体无归属列、`GET /employees`+`/org-tree`+`/:id/reports` 既无 `@Roles` 也无属主收窄 ⇒ 任意登录用户可读全员名册；先修这三个端点。 |

## 本次交接（2026-12-26 · R71 / Wave 34 员工协作面：工作项通道、委派链、无人值守升级与归档停机）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` 28 个文件（15 新增 / 13 修改）+ 4 个迁移 + 文档 + admin-web 3 个 i18n/标签文件。**不动**客户端读面与 OpenAPI 链（新读面只走 agent 工具；离职清单是管理面只读端点，无 DTO 形状变化带来的英文补录）。 |
| W34-1 工作项通道 | 新增 `agent/tools/work-item-tools.ts`（`list_my_work_items` / `get_work_item`，tier=**read**）+ `employee/objects/work-item-read.port.ts`（唯一实现，**自注册**到端口 setter）。安全边界在端口不在白名单：每条查询都带 `employeeId`，跨员工与不存在的 id 一致地得 `null`（无可枚举差异），归档员工恒空。`agent-runtime.service.ts` 在入站护栏**之后**、循环之前注入待办摘要（≤5 条 / ≤800 字符 / **只放标题不注正文**——正文是别人写的自由文本，每轮无条件进上下文等于常驻注入面）。端口缺席 ⇒ 空串，messages 一个字节都不改。 |
| W34-2 委派链 | 新增 `employee-delegation/delegation-chain.util.ts`（纯函数 + 自带异常，形状照 `org-tree.util.ts`）：`MAX_DELEGATION_DEPTH=3`、父指针环检测、`delegationPairKey(rootId, from, to)`。两个刻意的「不算」：`status` **不参与**链位置计算（取消只终结那一单，不切断历史链；否则同一条链会分裂出多个 root、链内判重失效）；判重**排除** `rejected/cancelled`（「这段交接没发生」，不该永久占用位置）。`propose` 先在本进程生成 id（链根 `rootId` 必须等于自身 id，等 INSERT 返回再补 UPDATE 会留一段 `root_id IS NULL` 的可见窗口）。`dispatch` 把交接正文 2KB 截断写进 `contextSnapshot`；新增 `cancelForArchivedEmployee`（逐行 CAS 带 version，`pending/accepted` → `cancelled`，**保留交接正文**不抹）。 |
| W34-3 员工侧委派 | 新增 `agent/tools/delegate-tool.ts`（`delegate_to_employee`，tier=write，**参数里没有 `fromEmployeeId`**）+ `EmployeeDelegationService.proposeAsEmployee`（薄壳：从库里取发起人真身构造 `AuthUser`，原样调 `propose`，grant/链深/回环/归档四条判据一条不复制）。从库里取真身而不是造 `role:USER` 的壳：`assertCanPropose` 对 ADMIN 短路、`getDetail` 可见性也看 role，硬压成 USER 会让管理员在员工会话里「看不见自己刚派的单」。`effectBound: "persisted"`（`handoffNote` 会进 `contextSnapshot` 成为接收方无人值守执行的依据），`approvalRequired` **刻意不挂**（审批位置在接收方的 `accept`）。binder 的 `loadSessionSubject` **一次**会话读取同时给员工与真人，`createdBy` 只认 `user:`——`system:` 值守会话一律拒。 |
| W34-4 无人值守请示 | 新增 `agent/tools/raise-decision-async.ts`（`raise_decision_async`，tier=**read** ⇒ 由 `isGenericReadTool` 自动进 `employee_run`，那恰恰是最需要请示的一侧）。落库**逐字复用** `raiseFromSession`；返回体带 `blocking: true` + `blockingHint` + `awaiting{status,answeredBy,escalateAfter,onTimeout}`——无人值守会话不挂起，不说清模型会把「返回成功」读成「冲突已解决」。`employee-decision.service` 增 `escalateOverdue`（有主管 → 转主管 + 落「待裁决」工作项；无主管 → `needsHuman`）与 `escalateOnArchive`；**判据落库**（`escalated_at` 同时是幂等闸）而不是每轮 sweep 重新推导，否则同一条超时请示会重复升级、重复建单。proactive sweep 追加一轮升级（服务缺席只 warn 跳过）。 |
| W34-5 归档即停机 | 新增 `employee/offboarding/employee-offboarding.service.ts`（`onArchive` 三步：章程 `enabled=false`、`proposed` 请示置 `needsHuman`、`pending/accepted` 委派置 `cancelled` 且**保留交接正文**；三步全幂等）+ `checklist`（在办工作项 / 未收尾委派 / 未决请示 / 启用章程 / 有效租约）+ 只读 controller `GET /employees/:id/offboarding-checklist`（`@Roles(ADMIN)`，`RolesGuard` 是全局的）。`employee.service.archive` 在条件写之后调用，**失败只 warn 不抛**（`status='archived'` 已落库，抛 500 会让调用方误判成可重试）。兜底：`scanDueCharters` 加 `e.status='published'` 过滤——即使停机事务回滚也不会给归档员工跑值守（防御性双保险）。 |
| 接线 | `tool-registry.ts` 内部工具表 +4 条；`employee_chat` 白名单加 `delegate_to_employee`（**employee_run 刻意不给**：无人值守 + 横向派活 + 交接正文成为执行依据）。`CAPABILITY_TO_TOOLS` 加 `delegation.propose → [delegate_to_employee]`（写面工具无映射会被 employee_chat 门禁按 `UNMAPPED_TOOL` 一律拒）。binder 加 `bindWorkItemTools` / `bindDelegateTools` / `sessionEmployeeId` 与 `raise_decision_async` 绑定。`employee.module.ts` 装 offboarding service + controller + 读端口。 |
| 门禁同批 | `gate-inventory.ts` 登记 `delegate_to_employee`（`create-only`，现 16 条）；`tool-registry.session-tools.spec.ts` 五个 kind 基线与规模各 +3（35/42/46/37/43）；`agent-sop-check.mjs` 内部工具清单 16→20；`audit.md` 补 `decision.escalate` 且头部 214→215 action。 |
| 验证 | 本轮 13 个相关 spec **178 例全绿**（新增 8 套：work-item-tools / work-item-read 摘要 / delegate-tool / raise-decision-async / delegation-chain.util / escalation / proactive-sweep 升级 / offboarding）；agent+employee+delegation+loop-guard+approval-delegation 七个目录 **334 套 / 3875 例，除 3 个 `.real-pg.spec.ts`（需真 PG）外全绿**；`typecheck` 与 `typecheck:specs` exit 0；eslint 全绿；`make check` **9/9**；守卫链 **12/157**，与 R69/R70 逐条相同、**零新增**；`check-migrations` 305 个迁移全部唯一且已注册；`check-size-caps` 两处棘轮重签（`tool-registry` 1263→1274、`delegation.service` 650→848 非注释行 / functionLines 82→128 / exports 1→3，理由与回滚值写进 `why`），红行 112→106 **零新增**；`check-mutation-residue` 7 行带理由豁免。 |
| 未验证边界 | ① **无真 PG**：迁移 363–366 的 DDL 与回填一行都没在真库执行过，3 个 `.real-pg.spec.ts` 本机失败（与 R69/R70 同状态）；② **无真 Nest DI**：`EmployeeModule` 新 provider、读端口自注册时序、`EmployeeService` 第 5 个构造参数只经类型检查，没起过应用——自注册若晚于第一次 run，摘要会静默为空，这条只有跑起来才能证伪；③ **无真编排**：`dispatch` 在单测里必然「OrchestrationService 未装配」，交接正文进 `contextSnapshot` 之后**没有任何消费者断言**（r71 调研 P0-1 指出 `contextSnapshot` 今天根本没有读者）；④ 委派工具没有端到端链路（真实会话装配下「真人须对该员工持有效 grant」未跑过）；⑤ 升级链的定时侧只经单测桩；⑥ 前端只加了审计标签，没有页面展示「这条请示已升级给谁」；⑦ **`delegation.propose` 是需运维先建行的能力键**（仓内无 seed，与 R70 的 `memory.write` 同口径）：管理员建出该能力并授予员工版本之前，`delegate_to_employee` 恒被 fail-closed 拒且投影不可见——这是刻意的 default-deny，部署说明要写清。 |
| 下一批 | r71 编排调研（`/Users/zou/project/opensource/notes/digital-employee-orchestration-gaps-r71.md`，545 行，静态探查级）：3 条 P0（`contextSnapshot` 从未进节点提示；预算不可用 ⇒ 节点静默滞留 `queued`；`created→queued` 仓内无推进器）+ 5 条 P1 + 4 条 P2。建议顺序：P2-4 观测 → P0-1 提示来源（纯读路径） → P0-3 先裁决 A/B → P0-2+P1-1+P1-3 合成「预算与重试收敛语义」一批。 |

## 本次交接（2026-12-26 · R70 / Wave 33 员工能力面：工具投影、知识库工具、记忆回写、能力闸与入站护栏）

| 项 | 内容 |
|---|---|
| 范围 | `apps/admin-api` 22 个文件（12 新增 / 10 修改）+ 文档。**不动**客户端与 OpenAPI 链（本轮无 DTO 形状变化，`kb_search` 的 `note` 只走 agent 侧）。 |
| C01+C16 工具面投影 | 新增 `agent/tools/tool-surface-projection.ts`：`CAPABILITY_TO_TOOLS` 是**唯一真值**（`tool-capability-map.ts` 的反向表由它派生，不再手写第二张），`CAPABILITY_FREE_TOOLS` 由 `tier==="read"` 派生。投影**只做减法**（`tools ⊆ kind 白名单`），`capabilitySet == null` ⇒ 与改造前逐字相同。上限 **80** 而非任务书的 60：HEAD 实测 chat 全量 61 条，60 会立刻裁掉一条既有工具。 |
| C02 MCP 内层授权 | 新增 `agent/tools/mcp-tool-grant.ts`。判据：server 精确匹配、`tools:"*"` 全放、数组白名单（大小写敏感）、**deny 优先**、多条 grant 放行面取并集、非法项进 `invalid` 且计数出现在拒绝理由与列表 note 里。关键：**`null` ≠ `[]`**——未配置=放行、显式 `[]`=全拒；端口读不到必须返回 `null`，抛错原样上抛不 catch 成放行。 |
| C03+C04 知识库 | 新增 `kb-retrieval/kb-retrieval-subject.ts`（`RetrievalSubject` = user / employee）与 `agent/tools/kb-search-tool.ts`。员工主体**恒非 ADMIN**、`ownerUserId` 只收正整数、无 owner ⇒ 不查库直接空结果 + note；`kb-retrieval.service.ts` 用重载保持 controller 与 openapi **零 churn**。 |
| C05+C06 记忆 | 新增 `memory/remember-fact.service.ts`（sha256 去重、`sourceSessionId` 必填、role 需 active grant、task 需会话线程 + 7d TTL、审计 fail-open）与 `agent/tools/remember-tool.ts`；`private-memory-context.ts` 增岗位/任务两段（四段累计预算 800/1400/2000/2600，单条 ≤200 字符，按整行停止）。 |
| C09 能力闸 | 新增 `capability/capability-call-gate.ts`。**放行优先**：只有 `judged === "deny"` 且能力行声明了合法 scope 才拦（「没配 scope」≠「显式拒绝」）；未装配 ⇒ 恒 allow。接在 executor 的 **boundary 闸门之前**——能力不允许不该产生审批单、更不该消费已批准的单。`failOpenOnError: true`：它读「有没有配置」，不是授权证据，与 boundary「策略不可读即 fail-closed」不同源。 |
| C10 入站护栏 | 新增 `guardrails/inbound-screen.ts`。未接线 ⇒ 放行；求值异常 ⇒ fail-open + `degraded` + warn；`redact` 不阻断；`flag` 只留痕；只有 `block` 阻断且**不回灌原文**。接在 runtime 的 pre-loop 之后、循环之前，判的是**最后一条 user 消息**；block 走既有 `convergePreLoopFailure` 落 failed（直接 return 会留僵尸 running）。审计 `guardrails.inbound_blocked` 抛错不改阻断结论。 |
| 接线 | `tool-registry.ts` 注册 `kb_search`（read）/ `remember`（write），employee_chat 放行 `remember`（**employee_run 刻意不给**：无人值守 + 写进未来提示面 = 持久化 prompt injection）；`CAPABILITY_TO_TOOLS` 增 `memory.write → [remember]`（写工具无映射会被 employee_chat 门禁按 `UNMAPPED_TOOL` 一律拒）；binder 加 `bindKbTools` / `bindMemoryTools` / `mcpToolGrantPort` 与 list+call 的 grant 执法；`agent.module.ts` 装 `setCapabilityCallGate` 与 `setInboundScreenDeps`。 |
| 门禁同批 | `gate-inventory.ts` 登记 `remember`（`upstream-gated`，判据①要求「write 且无 approvalRequired」全集双向一致，现 15 条）；`tool-registry.session-tools.spec.ts` 五个 kind 基线与规模各 +1（`kb_search`）；`gate-inventory.spec.ts` 注释 14→15。 |
| 验证 | admin-api 七个相关目录 **158 套 / 2376 例全过**；两组**接线反证**各 4 例（撤掉闸/护栏调用即红）；`typecheck` 与 `typecheck:specs` exit 0；eslint 全绿；`check-size-caps` 三处棘轮重签（`tool-executor` 961→1062/694→720、`agent-runtime` 1362→1381/821→851、`tool-registry` 1258→1263，理由与回滚值写进 `why`；`ctorParams 6→7` 为**存量漂移**，按 HEAD 实测对齐）；与 HEAD 对拍 106→103 行红，**零新增**；`check-mutation-residue` 14 行带理由豁免；`check-source-text-contracts` 161 个读源码 spec 全部已登记；`make check` **9/9**；admin-web `tsc -b` + `check:i18n:units` + `i18n-key-check` + eslint 全绿（其 `audit-action-labels.test.ts` 有 **2 例存量红**：8 个 `agent_eval.*` / `capability.version.*` 动作无标签、3 个 resource 无筛选项，写入点均不在本轮改动内）。 |
| 守卫链 | 全量 `npm run test:guards:chain` **12/157**，红名单与 R69 的 12 条**逐条相同**（零新增）。首跑 16 条，多出的 4 条是本轮改动引出的真红，全部按守卫写明的修法收口、**未改判据**：① `check:enum-drift` —— `CAPABILITY_TO_TOOLS` 登记进 `ALLOWLIST`（投影字典不落库，取值面由两个 spec 双向钉死）；② `check:audit-actions-doc` + `check:interface-maps` —— 两个新审计动作进「谁在写审计」表（212→214 action / 40→41 域）并补 `ACTION_LABEL_KEYS` 与 zh/en 词条（168 动作全覆盖、325 键双语）；③ `test:sop` —— `kb_search`/`remember` 在运行期内部工具组，清单 14→16、合流集 49+16=65。 |
| 边界 | 最高只到**单测 / 内存替身**：真 PG、真 Nest DI、真 MCP 远端未跑。MCP grants 的**真相源在库里不存在**（employee↔server 这条边没有表），端口未装配 ⇒ 行为不变；`remember` 需要能力注册表有 `memory.write` 且员工版本持有才可见可执行；C09 只接权限半程（预算/背压仍在 `invoke()` 内未接）；入站护栏只检纯文本，派单 task / SOP 正文 / KB 片段未接；每次工具调用多一次 `capabilities` 全表查询（未加缓存）。 |
| 下一轮 | r70 报的五条 P0 里，本轮只吃了「能力面」下游。建议先做**工作项读取通道**（员工拿不到被派的那张单子：`handoffNote`/`expectedOutcome` 与 `work_item.acceptanceCriteria` 都落了库但 58 个工具零读取通道），再做委派链治理（depth/root/链内回环，形状可照抄 `org-tree.util.ts` 的 `assertNoCycle` + `depthOf`）。 |
## 本次交接（2026-12-26 · R69 / Wave 32 会话事实与员工可见性）

| 项 | 内容 |
|---|---|
| 范围 | 73 个文件，+11,082 / -101：`apps/admin-api`（agent 读面 + spec）+ `apps/executor-desktop`（渲染层与主进程薄封装）+ `apps/admin-web`（手写类型与夹具）+ 生成物 + 文档。 |
| C1 契约补列 | `AgentSessionDto` 按实体补齐 8 列（titleSource/titleGeneratedAt/titleMessageSeqs/autoResumeCount/backlogReenqueueCount/contextFoldStreak/contextFoldLedger/subagentTimeoutAt），并加**契约对拍单测**（实体列 ⊆ DTO 声明列 ∪ {reviewKey}，未登记即红）。`reviewKey` 剥列逻辑保持（唯一防去重键出网闸）。 |
| C2 等待原因 | `classifyWaitingFor(raw)` 与 `WAITING_FOR_APPROVAL_PREFIX` 同源；服务端派生 `waitingKind`（approval/auto_resume/other）与 `resumeAt`（updatedAt+60s，不改表）；员工列表行加 `waitingFor`/`needsMe`；桌面按分类渲染（`auto_resume` 显示「N 秒后自动重试」，不再说「等待」），**客户端不准用正则猜前缀**。 |
| C3 折叠账本 | `GET agent/sessions/:id/context-folds` → `{streak, entries, truncated, converged}`，白名单投影 + 有界；`context_not_converging` 有可读归因。背景：快照行从不改写 ⇒ 客户端看到的上下文比模型多，「怎么忘了我刚说的」原本无解。 |
| C5 失败可读 | 失败步骤改受控前缀 `[模型调用失败·attempt=n/m·kind=…]`，自动续跑追加 `[自动续跑] 60s 后第 1 次重试（上次：kind）`；拼装与解析同源常量，客户端只解析这一个前缀。等价把「试了 3 次 502」与「401 密钥失效」分开。 |
| C10 队列成因 | 三个队列端点加方法级 `@Roles(ADMIN,USER)` 并**按 owner 收窄**（普通用户只拿到自己会话的交集，**不给全局 count**）；新增 `GET agent/sessions/:id/queue`（复用 `hasLiveJob` 判据 + `assertAgentSessionAccess`）；桌面 `session-queue-view` 显示四态成因，degraded ⇒ 「未知」不冒充 false/0。 |
| C16 交付物分组 | `GET agent/session-deliverables/:sessionId` → 按轮摘要（≤100 轮、`truncated`、空态空数组）+ 桌面 step 行徽标；`added`/`deleted` 在无 changed 记录时为 `null`（「没记录」≠「0 行」）。 |
| C8 审批时效 | pending 与历史投影下发**服务端算好的** `expiresAt`（`expired` 时加 `expiredAt`），管理面列仍不出域；桌面 `approval-expiry` 三态文案（还有 N 天/今天到期/系统已关闭），`approval-link` 把工具调用与审批单关联。 |
| 接线 | 新 `main/acf-console/employee-session-facts.ts`（三条只读通道：queue/contextFolds/deliverables + 7 组 selftest）→ `ipc.ts`、`preload/index.ts`、`electron-api.d.ts`；`package.json` 登记 1 main + 7 renderer selftest。 |
| 守卫链 | 全量 `npm run test:guards:chain` **12/157**，红名单与开工前存量**逐条相同**（零新增）；`check:source-text-contracts` 签约 3 条新条目（STC-156/157/158）后 **158 条已登记 / 扫描发现 161 个读源码 spec 全登记**；`check:size-caps` 按棘轮重签 `agent-runtime.service.ts`（1323→1362 / 最长函数 785→821，理由：失败步骤受控前缀与自动续跑说明的组装点，回滚值已写）。 |
| 验证 | `make check` **19/19**；admin-api `src/modules/agent` 全量 **125 套 / 1434 例**通过；桌面 7 套新渲染 selftest + 主进程 facts 7 组；admin-web `tsc -b` 0 错（补 10 列手写类型与夹具 `expiresAt`）；OpenAPI 链重跑（39 条英文 → x-i18n-en **5805**、response-schema **825/949**、API 参考 976 行）；接线守卫 137 main / 172 renderer；size 基线按棘轮重签两处并写理由；mutation 17 行豁免。 |
| 调研 | `notes/digital-employee-capability-gaps-r69.md`（457 行，16 候选 P0 6 / P1 7 / P2 3）——换轴到**员工能力面**：能力集→工具面投影、MCP 工具按 server/tool 粒度授权、知识库检索做成 agent 工具、检索主体抽象（员工无 AuthUser）、员工运行期写记忆、岗位/任务记忆进上下文、记忆召回打分与记账、能力调用闸接线、入站内容护栏、多知识库、委派链深度与回环。 |
| 边界 | **未做第 4 级**：真 502 续跑倒计时、真 Redis backlogged/stalled、分钟级 TTL 超时收敛、折叠账本与模型实际上下文对拍均未实测。C10 未做「部分可信」中间态；C5 历史旧格式失败步骤不回溯；admin-web 仅补类型未改页面。 |

## 本次交接（2026-12-26 · R68 / Wave 31 执行器健康与协议契约）

| 项 | 内容 |
|---|---|
| 范围 | 39 个文件，+5,566 / -166：`apps/executor-desktop` 26 + `apps/executor-node` 8 + `apps/executor-python` 3 + `packages/executor-protocol` 2 + scripts（size 基线、文本契约）。 |
| C1 冲突可见 | 执行器 `/health` 早就报 `registrationConflict`，但桌面 `applyAdminStatus` 只认 `heartbeatStatus==='ok'`，而 409 冲突恰恰是「心跳成功、令牌取不到」⇒ 托盘永远在线、任务永远不派。现在三态读取（true/false/键缺席=未上报，**缺席不得当 false**），健康面板加固定行，托盘 tooltip 冲突态追加一句；活性判定不动。 |
| C2 资源面 | 新只读 IPC `diagnostics:executor-health`（无入参，避免成为 SSRF 面）→ 白名单投影 cpu/mem/disk/running/max/workerStats/status/registrationConflict；面板加 CPU/内存/磁盘/worker 池四行，`null` 与 `degraded` 各有显式文案，**null 不渲染成 0%**；渲染层不自己发 HTTP。 |
| C3 权威口径 | 并发表与 StatusBelt 的 running/max 优先读 `/health`（`runningTasks`/`maxConcurrentTasks`），取不到才回落既有算法并标「近似」；over 判定保留，`history:get` 分页语义未改。 |
| C7 包推送相位 | `executor-node` 的 `GET /api/update-package/status` 扩成 `{inProgress,phase,packageId,version,error,startedAt}`（相位全来自既有分支，**没有新增 apply 实现**；保留 `inProgress` 兼容）；桌面 `executor-update-status.ts` 投影，坏形状/超时/非 200 ⇒ `unknown`（不冒充 idle），文案只写「已下载待重启/校验失败」，不写「已更新」。 |
| C11+C13 设备事实 | 「我的设备」行内加解释器池与死信：缺键/null = 未上报（不显示「空池」）、空数组 = 明确空池、有值 = 清单并显式标 `available:false`；`deadLetterCount` 同理。数据取自已在调的 `/executors/mine`，无新端点。 |
| C4+C5+C8 协议 | `protocol.json` 补 `/health`、`/health/admin-status` 形状与 `executorNodeOnly` 5 条端点（app-status/app-start/app-stop/app-uninstall/shutdown，含 503+retryable 只允许 true 或缺席）；executor-node 补 `/health/readiness`、executor-python 补 `/health/live`；新增对拍 spec：代码里 `/api/xxx` 字面量集合 ↔ 登记集合，删一条登记或多打一条即红。 |
| 接线 | `ipc-handlers.ts` 注册 health 通道；`preload/index.ts` 加 `getExecutorHealth`；`electron-api.d.ts` 同名声明；`package.json` 登记 2 条 main selftest。 |
| 验证 | `make check` exit 0（11 步）；三套 tsc 0 错；`test:main` / `test:renderer` exit 0；接线守卫 136 main / 165 renderer；executor-node 4 suites / 207 例；`check:i18n` 53 表 1751 键成对；`check:desktop-bundle-drift` 用 `npm run digest:regen` 回填 executor-node 源码摘要（82 输入文件）后通过（产物字节哈希仍由 CI 回填）；`check:size-caps` ipc-handlers 重签 1315→1320（唯一注册入口理由）；mutation/user-facing-language 通过。 全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**（bundle drift 已回填转绿）。 |
| 调研 | `notes/agent-runtime-client-gaps-r68.md`（316 行，16 候选 P1 6 / P2 10）——换轴到 admin-api agent 运行时对客户端可见面：会话读面漏登记 8 列、`waitingFor` 机器码直出且 60s 自动续跑被渲染成「卡住」、上下文折叠账本无读面、LLM 分类重试过程不可读、桌面丢 `approvalId` 导致审批单与工具调用无法关联、工具调用枚举直出、审批 TTL 无倒计时、预算命中原因只进指标、员工对「为什么还没开始跑」零读面、溢写零接线、hooks 从未接入运行路径、取证事件流无 REST、子代理树降级成一个数字、无费用读面、交付物只能单点读。 |
| 边界 | **未做第 4 级**：真 409、真负载资源数字、真热更收敛、真推包相位推进均未实测。C7 无真正 apply；C3 执行器没起时仍回落；协议以现状为准未强行统一历史漂移；python 未跑全量测试。 |

## 本次交接（2026-12-26 · R67 / Wave 30 会话面可用性与无障碍）

| 项 | 内容 |
|---|---|
| 范围 | 41 个文件，+6,838 / -102，全部 `apps/executor-desktop`（含 1 处 size 基线重签）；无中台改动、无迁移、无 OpenAPI 变化。 |
| C3 草稿持久化 | `employee-draft.ts`（按员工+会话分键、4000 字上限、7 天 TTL、坏 JSON/storage 不可用降级不抛）+ SessionPane 恢复/防抖落盘/**发送成功或显式清空后删键**/空串不写/恢复一次可关提示；steerDraft 同样分键。12 例。 |
| C4 会话内查找 | `session-find.ts`（命中模型/环绕/大小写与全角空格归一）+ `SessionFindBar.tsx`；`Ctrl/Cmd+F` 会话内触发、Enter/Shift+Enter 上下条、Esc 关闭、命中行高亮并滚到可视；界面明确「仅搜索已加载内容」。11 例。 |
| C5 SSE 降级可见 | `employee-stream-connection-view.ts` + `SessionStreamStatus.tsx`：重连中「第 N 次重连，约 X 秒」、3 次失败「实时更新已暂停，正在定时刷新」、恢复后消失；SessionPane 存下此前被丢的 `delayMs`。**退避算法未重写**。10 例。 |
| C2 通知定位会话 | `notifier` 回调 `((payload?: {sessionId}) => void)`（无参老回调兼容），合并桶保留最新会话；`employee-focus-target.ts` 归一；`openEmployeeTab(sessionId?)` 在 switch-tab 后透传定位；`index.ts` 注入带参版本。断言并入 `main-index.selftest`（三处注入同一次装配自洽）。 |
| C6 覆盖层无障碍 | `overlays.tsx` Drawer：`role=dialog`/`aria-modal`/`aria-labelledby`（调用方传，缺省不编造）/打开聚焦首个可聚焦元素/Tab 循环/关闭归还焦点/统一 Esc；Popover/Menu 只补 role 与键盘、**不套陷阱**；三处消费者的 Esc 实现收拢到基元。10 组。 |
| C8 已读跨窗口 | 水位从各窗口 localStorage 收敛到主进程单一存储（`employee-notification-seen.ts`，坏文件/超限/写失败降级）+ get/set/changed 三通道（写入后广播全部窗口）+ 渲染层优先走桥、桥缺失回退本地并标注「本机」。主进程 19 例 + 渲染 16 例。 |
| 接线 | `ipc.ts` 注册 seen 三通道；`preload/index.ts` + `electron-api.d.ts` 加 `employeeNotificationSeenGet/Set` 与 `onEmployeeNotificationSeenChanged`；`package.json` 登记 1 条 main + 5 条 renderer selftest；`tsconfig.selftest.json` 新增 include。 |
| 验证 | `make check` exit 0（改动文件推断受影响包，6 步全过）；三套 tsc 0 错；`test:main` / `test:renderer` exit 0；接线守卫 134 main / 165 renderer；`check:size-caps` 新增清零（main-index.selftest 重签 521→560 并写理由；notifier-rules.selftest 加 ALLOW）；`check:mutation-residue`、`check:user-facing-language`、ui-design-system 均通过。 全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。 |
| 调研 | `notes/客户端与执行器缺口-r67.md`（204 行，14 候选 P1 4 / P2 10）——**换轴到执行器健康与协议契约**：执行器 409 慢性冲突在三端各断一段、本地 `/health` 富状态零消费、『运行中』两套口径与权威 `runningCount` 无人读、`/health` 与 admin-status 未进协议且字段已漂移、探针路径两端不对称、停机排水窗口不可见、包推送在途/失败无归因、5 条 node-only 端点未进协议、热更字段一律 stop+start、产物保留期不可见、解释器池清单零展示、沙箱三态被压成二态、死信计数零展示、执行器列表截断信号无人消费。 |
| 边界 | **未做第 4 级验收**：真 Electron 的草稿重启恢复、`Cmd+F` 长会话定位、断网重连与降级提示、真通知点击、真双窗口已读同步、真读屏/纯键盘走查，均只到第 2 级。C3 无跨窗口冲突合并、TTL 用本机时钟；C4 只搜已加载窗口；C2 合并桶点旧通知落最新会话；C8 仍不做跨设备（属服务端已读 ADR）。 |

## 本次交接（2026-12-26 · R66 / Wave 29 幂等发送、@引用与多窗口）

| 项 | 内容 |
|---|---|
| 范围 | 59 个文件，+5,632 / -65：`apps/executor-desktop` 36 + `apps/admin-api`（幂等键 + 迁移 362 + spec）+ OpenAPI 生成物 + 文档（handoff 轮转、迁移登记表、infra 计数、size 基线重签）。 |
| C6 幂等发送 | `agent_steps.clientMessageId varchar(64) NULL` + **部分**唯一索引 `uq_agent_steps_client_message(sessionId, clientMessageId) WHERE clientMessageId IS NOT NULL`（迁移 `1790000000362`）。为什么用 DB 唯一：重试与首次可能落在两副本，读-写有窗口，唯一索引把「判定+写入」压成原子；撞 23505 且属于本索引 ⇒ 回读首次行按幂等成功返回 `deduplicated: true`，**别的冲突原样外抛**。幂等早退放在**终态判定之前**（首次可能已把会话跑到终态，按 `rejected_terminal` 回会让客户端永久重试）。客户端 `OutboxItem.id` 入队即生成、重试原样复用，直发也生成一个；字符集 `[A-Za-z0-9_-]{1,64}`。后端 3 suites / 35 tests。 |
| C8 @ 引用 | `employee-mention.ts` 纯函数（触发判据/过滤/分组/token/插入位置/IME）+ `EmployeeMentionPopover.tsx` + SessionComposer 接线；候选只由 props 派生（产物来自会话、步骤来自 `detail.steps`），插入纯文本 `@artifact:<name>` / `@step:<seq>`，**不新增后端、不改发送协议**；无候选不开空浮层。34 例。 |
| C11 托盘入口 | `main/tray-employee.ts` 把 attention 视图映射成「数字员工：待审批 N · 待生效 M」+「打开数字员工」；`degraded`/未知显示「—」**不显示 0**；只在数值变化时 rebuild。selftest 覆盖计数归一/信息行/菜单片段/重建判据/接线锚点。 |
| C12 独立窗口 | `main/employee-window.ts` 单例窗（复用 sharedWebPreferences + hardenWindow + 导航守卫，加载同一 renderer + `#employee`，did-finish-load 投白名单 `{sessionId, employeeId?}`）；窗口层经 `acf-console/deps.ts` 的注入缝交给 IPC（直接 import 会成环），未注入回 `rejected/create-failed`；channel `acfConsole:employeeSessionPopout`。主进程 13+4 例、渲染 14 例。 |
| C15 会话置顶 | `acf.employee.pinned.<employeeId>`（去重、上限 50、FIFO 淘汰）+ 星标切换 + 置顶排最前且保持组内原序 + 清空二次确认 + 损坏回退；不改后端。16 例。 |
| 接线 | `ipc.ts` 注册 popout（其余三个模块自注册或在既有处）；`preload/index.ts` + `electron-api.d.ts` 加 `employeeSessionPopout`；`package.json` 登记 3 条 main + 3 条 renderer selftest；`tsconfig.selftest.json` 加 4 个 include。 |
| 验证 | `make check` **18/18**；三套 tsc 0 错；`test:renderer` / `test:main` exit 0；接线守卫 133 main / 160 renderer；OpenAPI 链重跑（补 2 条英文 → x-i18n-en 5745、API 参考 973 行）；`check:migrations` 通过（301 个迁移全注册，下一可用 `1790000000363`）；`check:infra-doc-counts` 同步 301；`check:mutation-residue` 通过（12 行豁免）；`check:size-caps` 本轮新增清零（agent-session.service 按口径重签 1341→1348 并写明理由；SessionPaneParts/useEmployeeOutbox 加 ALLOW）。 全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**（首跑多出的 `check:atlas-counts` 已随迁移自述同步修绿）。 |
| 调研 | `notes/客户端与执行器缺口-r66.md`（200 行，14 候选 P1 7 / P2 7）：macOS 自更新签名判据死通道、原生通知点击不定位会话、员工会话草稿不持久化、会话内查找缺失、SSE 降级无可见状态、覆盖层缺 dialog 语义、运行时下载无操作面、通知已读多窗口不一致、产物不能批量保存、诊断包三件套、执行器能力键无漂移守卫、已下载包清单不可见、常用语不能改、长列表虚拟化剩余热点。 |
| 边界 | **未做第 4 级验收**：真 PG 并发压测（单测覆盖唯一冲突分支）、真托盘与 Linux 菜单分支、真多窗口/多显示器、@ 浮层真输入法、置顶重启持久化，均只到第 2 级。迁移未做 revert drill。`deduplicated` 为新增可选字段（旧客户端忽略）。C12 窗口尺寸不持久化、`setWindowOpenHandler` 仍一律 deny。C15 多窗口不同步（r66 C8）。本机真实 PG 的 2 套 employee quota spec 仍因 `column Capability.publishedVersionId does not exist` 红，与本轮无关。 |

## 本次交接（2026-12-25 · R65 / Wave 28 通知归属、会话标题与运行时清单）

| 项 | 内容 |
|---|---|
| 范围 | 52 个文件（16 新 / 36 改），+8,184 / -201：`apps/executor-desktop` 41 + `apps/admin-api`（审批投影 + titleSource 投影 + spec）+ 发布链（release-desktop.yml / electron-builder.yml / .gitignore）+ OpenAPI 生成物 + docs。 |
| C1+C2 通知中心 | 新增 `source:'stalled'`（key 用 `stalled:<approvalKey>`，与 `approval:<key>` 不撞；`decidedAt` 作时间、`consumeFailure` 出人话原因、有会话可跳）；`stalledTotal` 缺失/null/坏值 ⇒ null 未知**不冒充 0**。给 `employeeId` 时多取一次 `GET /api/employee-desk/:employeeId/sessions`（≤5 页/500 条）按 `sessionId` 过滤审批与卡点行；集合读取失败/形状不可信/超上限 ⇒ `degraded` 并隐藏这两类行；`counts` 与 `stalledTotal` 仍全平台口径，`scope`（global/employee）如实回传由渲染层标注。主进程 29 + 渲染 25 例。 |
| C3 会话标题 | 新 channel `acfConsole:employeeSessionTitleSet`（PATCH `/api/agent/session-title/:sessionId`）与 `...Regenerate`（POST `.../regenerate`）；客户端先 trim + 1..255 + UUID 校验，非法入参零请求；`EmployeeCenter` 行内编辑、`titleSource === 'user'` 显示「已手动命名」并隐藏「重新生成」。中台 `EmployeeDeskSessionItemDto` 补 `titleSource`（`employee-thread.service` 的会话历史 SQL 多选一列）。主进程 17 + 渲染 37 例。 |
| C9+C14 审批历史 | `listApprovals` 加方法级 `@Roles(ADMIN,USER)` + `assertAgentSessionAccess`（非本人与不存在**同形** 404）+ **白名单投影**（`policyFingerprint`/`expiresAt`/`revokedAt`/`revokedBy`/`requiredApprovers`/`cosignStatus` 出域；`preview`/`argsDigest` 保留，理由：admin-web 审批「入参」列依赖且 pending 面已对 USER 透出同一份脱敏截断）；投影抽到 `approval-history-projection.util.ts` 让控制器回 size-caps 基线。桌面新 channel `acfConsole:employeeSessionApprovals` + `SessionApprovalHistory` 小节；导出补产物清单与已决审批（`expired` 与 `pending` 刻意分开、带处置人）。后端 3 suites/38 tests、主进程 14 + 渲染 15 例。 |
| C5 崩溃闸门 | `main/renderer-crash-recovery.ts`：30s 内最多自动恢复 2 次，第 3 次改载**静态 fallback 页**（原因 + 手动「重新载入」）并 warn 一次；`did-finish-load` 后 30s 无崩溃才清计数；`dispose()` 清定时器空转。`retryUrl` 经属性转义落进 `data-retry`，内联脚本只读数据集，**不拼未转义文本**（有反证）；fallback 页无远程资源。`window-manager` 两处注册（向导窗/主窗）都生效。19 组断言。 |
| C4 运行时清单 | `apps/executor-desktop/scripts/gen-runtime-manifest.cjs`（staged `resources/playwright` → store-only zip → `sha256`/`sizeBytes`/`contents`；`--require-revision-match` 校对 `playwright-core/browsers.json`；`--optional` 只在未配置 CDN 时跳过）+ 16 项 selftest；`apps/executor-desktop/electron-builder.yml` extraResources 带上它；发布链改「build → 生成清单 → electron-builder」三步并在安装包里断言存在，**只在 `ACF_RUNTIME_CDN_BASE` 配置时生效**（未配置则删掉陈旧文件，删仓库 variable 即回退）；清单是构建期产物，`.gitignore` 不入库。 |
| 接线 | `ipc.ts` 注册三个新模块；`preload/index.ts` + `electron-api.d.ts` 加 `employeeSessionApprovals` / `employeeSessionTitleSet` / `employeeSessionTitleRegenerate`；`package.json` 登记 5 条 selftest 与 `gen:runtime-manifest`/`test:runtime-manifest`；`tsconfig.selftest.json` 加 4 个 include。 |
| 验证 | `make check` **18/18**；三套 tsc 0 错；`test:renderer` / `test:main` exit 0；接线守卫 130 main / 157 renderer；OpenAPI 链重跑（补 3 条英文映射 → x-i18n-en 5743、response-schema 822/946、API 参考 973 行）；跨面守卫 sweep 全过；`check:mutation-residue` 通过（14 行豁免）；`check:size-caps` 本轮新增清零（控制器投影抽 util；EmployeeCenter/SessionPane/notification-center.selftest 三处既有文件加 ALLOW）。handoff 已轮转（24 段留存 / 10 段归档，135.4KB → 96.2KB）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。 |
| 边界 | **未做第 4 级验收**：真 `render-process-gone`、fallback 页真渲染、真 PATCH 重命名、真审批历史/导出、清单在真 electron-builder 与安装包断言里，均只到第 2 级（纯函数 + 内存替身 + 源码静态守卫）。C4 仍无生产 CDN 基址与远端 zip（未配置 ⇒ `reason=config` 与今日一致，发布者须自行上传同一份 zip）。C1/C2 归属上限 500 条、超限显示「归属不可知」。本机真实 PG 下 `src/modules/employee` 2 套 spec 因 `column Capability.publishedVersionId does not exist`（本地库未迁移）红，与本轮改动无关。 |

## 本次交接（2026-12-25 · R64 / Wave 27 附件摘录与归档撤销）

| 项 | 内容 |
|---|---|
| 范围 | 38 个文件（7 新 / 31 改），+4,126 / -94；`apps/executor-desktop` 29 + `apps/admin-api`（归档 DELETE）+ OpenAPI 生成物（openapi/api-types/api-reference/baseline）+ docs。 |
| C5-A 附件文本摘录 | 新 channel `acfConsole:employeeLocalFileExcerpt`（`{sessionId}`）：建票 → bind → 原生选文件/确认（「将把该文件前 2000 字符附入发给员工的消息」）→ decision → 仅 approved 后读文本 → 返回 `{status:'excerpt',name,text,truncated}`；**不调 `/answer`（无模型调用）**，票据留 approved 至过期；2000 字符码点安全截断；`employee-local-attachment.ts` 引用块 `【附件：…】…【附件结束】` 拼进 draft（≤4000 预算、剩余 <40 拒绝、不自动发送）；SessionComposer 加 Paperclip 按钮；`employee-local-file-access.ts` 最小导出 helper。主进程 19 + 渲染 18。 |
| C2 归档撤销 | `DELETE /api/employee-session-archives/:id` → 200 被删归档行；404 同形（不存在/他人/重复删除）；`remove(id,user)` 同 findOne 归属口径（ADMIN 可越过属主；条件删除 affected=0 → 404）；删除后可重新归档。后端 2 suites / 28 tests（含真 PG 9）。桌面 channel `acfConsole:employeeSessionArchiveDelete`；`useEmployeeDesk.unarchiveSession` 本地移除 + 清理 archivedThreadIds/archivedSessionIds + 刷新；`EmployeeArchiveDrawer` 行内二次确认「取消归档」、失败可重试；旧桥缺方法禁用并提示。主进程 9 + 渲染 11。 |
| C11 能力 join | `my-devices-view.ts` 接受 `executors`（listMyExecutors 的 data），按 node.executorId 大小写不敏感 join capabilities（node 自带优先；空数组=empty、未匹配=missing 未回传）；`MyDevicesCard` 并行拉 listMyNodes + listMyExecutors，后者失败不升级整卡错误。54 例 selftest（+12）。未改中台 DTO。 |
| C14 预览定位 | `artifact-preview.tsx` 保存成功（tone=success 且属当前产物）显示「在本机定位」→ `revealSavedArtifact`；取消/失败不显示、busy 禁用、关闭/换产物清提示。`artifact-reveal.selftest` 18→22。 |
| 调研 r63 | `/Users/zou/project/opensource/notes/客户端与执行器缺口-r63.md`（216 行，15 候选 P0 3 / P1 6 / P2 6）。P0：C1 通知中心补 stalled 源、C3 员工会话重命名/重新生成标题（后端 session-title 已就绪）、C4 runtime-manifest.json 无生成方/未进 extraResources。推荐下一批：①C4 runtime-manifest → ②C3 重命名 → ③C1+C2 通知中心 → ④C5 渲染进程崩溃恢复次数闸门 → ⑤C9 会话审批历史只读 → ⑥C8 @引用 → ⑦C6 发送幂等键 clientMessageId → ⑧C7 二进制附件 ADR。 |
| 接线/生成物 | ipc.ts 注册 excerpt handler；preload 加 `employeeLocalFileExcerpt`、`employeeSessionArchiveDelete`；electron-api.d.ts 同步；package.json 登记 attachment/excerpt selftest；OpenAPI 导出后补 1 条英文映射 → x-i18n-en 5741；response-schema 822/946；API 参考 973 行；api-types 重生；跨面守卫全通过；`check-desktop-selftests-wired` 127/155。 |
| 验证（最高第 2 级 + 后端真 PG） | `make check` **18/18**；desktop typecheck renderer/main/selftest 0 错；`test:renderer`、`test:main` exit 0；新 selftest 19/9/18/22/54/11；后端 session-archive 2 suites 28 tests（含真 PG 9）；`check:user-facing-language`、`check:mutation-residue` 通过（14 行同行豁免）；`check:size-caps` 本轮新增清零（excerpt selftest 压回 300、my-devices selftest 与 EmployeeArchiveDrawer 头部 ALLOW）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron 第 4 级验收。 |
| 边界 | C5-A 未真机（原生对话框/bind/decision），postTicket 镜像实现，票据留 approved 至过期，摘录含「【附件结束】」边界歧义（观感）；C2 客户端未真机、并发删除未真 PG 压测；C11 能力真值未实测、悬空 executorId 落 missing；C14 仅内存替身。 |

## 本次交接（2026-12-25 · R63 / Wave 26 会话性能与客户端体验）

| 项 | 内容 |
|---|---|
| 范围 | 51 个文件（27 新 / 24 改），+10,052 / -110，全部 `apps/executor-desktop`；无中台改动、无迁移、无错误码、无 OpenAPI 变化。 |
| C7 长会话窗口化 | `session-windowing.ts`（窗口边界/实测行距/上下 spacer 守恒/贴底/锚点）+ `session-windowing-view.ts` hook；`SessionMessageList` 改真窗口化（≤60 行仍全量）；`focusSeq` 3s pin 不跟随底部；「显示更早的消息」每次 +40 行。**边界**：Cmd+F/全选只覆盖已渲染步骤（全文走导出）；打开长会话默认落最新。21 例 selftest。 |
| C14 产物定位 | `acfConsole:employeeArtifactReveal`（只传 `{sessionId?,executionId,name}`，无 path）；内存白名单仅登记本进程 rename 成功后的绝对路径（200 FIFO）→ `shell.showItemInFolder`；未命中 `not_saved`。产物提示条加「在本机定位」。18 例 selftest（含真 fs）。 |
| C6 通知中心 | `acfConsole:employeeNotificationFeed` 三源聚合（approvals/pending、inbox/counts、主动汇报）；每源独立 degraded、失败不当 0；本地已读水位 `acf.employee.notifications.seen.<employeeId>`；`EmployeeNotificationCenter` 挂 `EmployeeDrawer`；审批行可 `onOpenSession`（已接 `desk.openSession`），汇报行只展示。主进程 16 + 渲染 21。 |
| C9 任务板就地更新 | `acfConsole:employeeTaskBoardUpsert`（PUT + `expectedVersion` 必填 ≥1；patch 仅 state/expectedVersion；state ≤64KiB）；行内「完成/打回/备注」、乐观更新、失败回滚、409 冲突提示「任务已被更新，请刷新后重试」；`state.status` completed/pending；一次一行在飞。主进程 15 + 渲染 13 + 既有 7。 |
| C11 我的设备 | `my-devices-view.ts` + `MyDevicesCard.tsx` 挂 ConsoleReadyPanel；`node/mine` 多设备只读（在线/离线/孤立/吊销/未知明确区分；本机前 8 位唯一前缀；能力 missing≠empty；无写按钮）。42 例 selftest。**缺口**：node/mine DTO 不回传 capabilities → 远端设备显示「中台未回传能力清单」。 |
| C10 快捷键 + 系统热键 | `SHORTCUT_ACTIONS` 13→16：`employee-inbox=i`/`employee-last=l`/`employee-new-session=o`（与既有默认无冲突；输入框保护）；App 分发 `acf:employee-shortcut` DOM 事件 → EmployeeModule `resolveEmployeeShortcutEffect`；上次目标本地键 `acf:employee:last-target`。系统热键默认关闭、`CommandOrControl+Shift+E` 只唤起主窗、失败 reason invalid/unsupported/conflict 如实回滚；`config-store` 新增 GlobalShortcutConfig；设置页 `GlobalShortcutToggle`。122 assertions + 主进程 selftest。 |
| 接线 | ipc.ts 注册 notification-feed/taskboard-write/global-shortcut 三组；preload 加 6 个方法（artifactReveal/taskBoardUpsert/notificationFeed/globalShortcutStatus/globalShortcutSet + 既有 status 透传）；electron-api.d.ts 同步；EmployeeModule `onOpenSession`；ConsoleReadyPanel `MyDevicesCard`；package.json 登记 9 个新 selftest；`check-desktop-selftests-wired` 126/154 通过。 |
| 验证（最高第 2 级） | `make check` **6/6**；typecheck renderer/main/selftest 0 错；`test:renderer`、`test:main` exit 0；新增 selftest 主进程 3 套（16/15/global-shortcut）+ 渲染 6 套（21/18/21/13/42/122 assertions）；`check:user-facing-language`、`check:mutation-residue` 通过；`check:size-caps` 本轮新增清零（EmployeeCenter/SessionPane 压回 300、taskboard-progress selftest 头部 ALLOW）；`employee-artifact.selftest` 期望 channel 2→3 已同步；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 边界 | 窗口化未真机测滚动/测量（±1 行抖动）；C14 预览对话框无定位按钮、白名单重启清空；C6 汇报行无 sessionId 不跳、stalled 不在本切片；C9 未真栈验证 version/409；C11 远端能力列缺口；C10 globalShortcut 跨平台/输入法未测、冷启动竞态只切页签。 |

## 本次交接（2026-12-25 · R62 / Wave 25 会话检索归档与离线发送）

| 项 | 内容 |
|---|---|
| 范围 | 49 个文件（32 新 / 17 改），+11,068 / -59；`apps/executor-desktop`（46）+ `apps/executor-python`（3）；无中台改动、无迁移、无错误码、无 OpenAPI 变化。 |
| C1 会话全文检索 | 新 channel `acfConsole:employeeSessionSearch` → `GET /api/agent/session-query/search`（q 1..100、limit 1..50、cursor 原样）；`EmployeeSearchDrawer`（片段仅文本渲染、分页、ESC、错误态）；命中解析 `session.contextJson.employeeId` 后打开会话并 `focusSeq` 滚动高亮（`SessionPaneParts` 加 `data-step-seq`）；`EmployeeSessionItemView` 保留可选 `threadId`。主进程 10 + 渲染 10 例。 |
| C2 会话归档 | 新 channels `employeeSessionArchiveCreate/List/Get`；历史行归档（二次确认、已归档徽标按 threadId）+ `EmployeeArchiveDrawer` 归档视图；**无撤销端点，不做撤销**；404 同形不区分。主进程 7 + 渲染 7 例。 |
| C3 审计时间线 | 新 channel `acfConsole:employeeAuditResource`（resource 白名单 employee/employee_grant/employee_grant_request）→ `GET /api/audit/resource/:resource/:resourceId`；403 独立态（`AcfConsoleResult` 加可选 `status`，preload 透传）；`EmployeeAuditSection` 分页 20 + 加载更多，文案「员工与授权的活动记录（不含会话审计）」。主进程 11 + 渲染 17 例。 |
| C8 在岗时段 | 新 channel `acfConsole:employeeWorkScheduleGet` → `GET /api/employees/:id/work-schedule`；`work-schedule-view.ts` 纯函数（时区/跨日/周末/边界秒/非法时区），`WorkScheduleLine` 一行只读（null/disabled 按全时；注明时区与「在岗≠算力」）。主进程 4 + 渲染 20 例。 |
| C4 离线发送队列 | `employee-outbox.ts`（每会话 20、TTL 24h、4000 字、四字段落盘、steer 拒绝、FIFO）+ `useEmployeeOutbox.ts`（FIFO 补发、busy 锁、online/15s 重试、切会话 generation）+ `OutboxPanel.tsx`；lead 接入 `SessionPane`（`useEmployeeSendDirect` 不经 busy 闭包闸）与 `SessionComposer`（`trySendNow` → 失败 `enqueue`，入队成功才清草稿）。28 例 selftest。**无 exactly-once**（响应丢失可能重发一次）。 |
| C12 诊断包 | 新 channel `acfConsole:diagnosticsExportBundle`：固定 3 个 zip 条目 `health.json`/`logs.txt`/`config.json`（store-only zip + `extractZipArchive` roundtrip 自测）；逐值脱敏反证；日志尾 500 行/512KB；`config.json` 投影 + 逐值脱敏；零网络请求（探针行 unknown，`networkProbes:'skipped'`）；HealthPanelCard 加「导出诊断包」按钮（桥缺失隐藏）。 |
| C13 python 状态面 | `apps/executor-python/routers/health.py` 新增 `GET /health/admin-status`，10 字段与 node 同形；未注册 `unknown` 不当 offline；`record_registration`/`record_heartbeat` 接入 `main.py`；`registrationConflict` 同源；pytest 12 passed（既有 47+35 回归通过）。 |
| 接线 | ipc.ts 注册 5 组新 handler；preload 加 7 个方法 + `AcfConsoleResult.status` 透传；electron-api.d.ts 同步；package.json test:main/test:renderer 登记 10 个新 selftest；`check-desktop-selftests-wired` 通过（123/148）。 |
| 验证（最高第 2 级） | `make check` **6/6**；typecheck renderer/main/selftest 0 错；`test:renderer`、`test:main` exit 0；新增主进程 5 套 + 渲染层 5 套 selftest（10/7/11/4/diag + 10/7/17/20/28）；pytest 12 passed；`check:user-facing-language`、`check:mutation-residue` 通过；`check:size-caps` 本轮新增清零（`sendDirect` 抽 hook、SessionPane 压回 300 行、outbox selftest 头部 ALLOW）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 边界 | 搜索/归档/审计/在岗时段/滚动高亮未真栈验证；C4 无 exactly-once、无跨标签页锁；审计仅 3 种资源（不含 agent session）；归档只取前 100 条做徽标；诊断包零网络探测、仅当天主日志；python `adminApiReachable` 首个心跳前为 null。 |

## 本次交接（2026-12-25 · R61 / Wave 24 客户端目录级本地授权）

| 项 | 内容 |
|---|---|
| 范围 | 29 个文件（12 新 / 17 改），+3,139 / -9；`apps/executor-desktop` + `apps/admin-api`（1 迁移 361、4 源文件、4 spec）+ `apps/admin-web`（api-types 生成物）+ docs。 |
| ADR-056 | `docs/adr/adr-056-client-employee-directory-access.md`（107 行，Accepted）：复用 `local.file.read` 与既有票据状态机，不新增 capability key / 审计 action；`scope` 非权限位；会话内一次性、原生目录选择 + 原生确认；顶层普通文件、扩展名白名单、20 文件 / 64 KiB 单文件 / 聚合 UTF-8 ≤15360 字节；超限单标记；审计不记文件名；`docs/adr/README.md` 已加行。 |
| C6 中台 | 迁移 `1790000000361-AddEmployeeLocalFileAccessScope.ts`：`scope varchar(16) NOT NULL DEFAULT 'file'`（无 CHECK，DTO `@IsIn` + 服务层校验，非法 400 既有码）；`POST .../sessions/:sessionId` 可选 body `{scope}`，缺省 file（旧无 body 兼容）；Bind/decision/answer 形状不变、不回显 scope。local-file-access 5 suites / 19 tests（新增 13）；`check:migrations` 15/15、`check:migration-symmetry` 21/21。 |
| C6 桌面主进程 | `employee-local-directory-access{,-pure}.ts`：channel `acfConsole:employeeLocalDirectoryAsk`（入参 `{sessionId, question}`，结果同单文件形状）；建票 `{scope:'directory'}` → bind → `showOpenDialog(openDirectory+noResolveAliases)` → 原生确认（员工名 + `<目录名>（N 个文本文件，约 M KiB）`）→ decision → 仅批准后读取 → answer；复用 `createEmployeeFileAccessHandler().run` 独立实例 + 既有 isCurrent facts；聚合 **UTF-8 字节 ≤15360**（按码点安全切，6000 汉字反证）、单文件 64 KiB 前缀、20 文件上限、符号链接/二进制跳过、批准后整单复核 dev/ino/size/mtime/ctime 任一变动 fail-closed 零上传。12 组 selftest。 |
| C6 UI | `employee-local-directory-ask.tsx` + `local-directory-ask-view.ts`（12 tests），SessionPane 在「询问本地文件」旁挂「询问本地目录」；状态中文文案、切会话清空、在途序号失效、缺桥不崩、不展示路径/文件名、不落盘。 |
| 接线 | `ipc.ts` 注册目录 handler；preload 加 `employeeLocalDirectoryAsk`；`electron-api.d.ts` 加声明；`package.json` test:main/test:renderer 登记新 selftest。 |
| OpenAPI/文档 | 导出后补 1 条英文映射（`本地访问范围：file=单个文件（缺省），directory=整个目录`）→ x-i18n-en 5740；response-schema 821/945；API 参考 972 行；api-types 重生；`PLAN-CLAIMS` 361；atlas admin-api README 迁移 299→300 + 末迁移名；infra `deployment-and-ci.md` 迁移数 299→300。 |
| 调研 | `/Users/zou/project/opensource/notes/客户端与执行器缺口-r60.md`（243 行，15 候选 P0 3 / P1 5 / P2 7）：P0 C1 员工会话全文检索、C2 会话归档、C3 审计时间线（后端已就绪、客户端零接线）；推荐下一批 C1→C2→C3→C4 离线发送队列→C5-A 附件文本摘录→C7 长会话窗口化→C12 诊断包导出（另 C13 executor-python 缺 `/health/admin-status`）。全部静态探查级。 |
| 验证（最高第 2 级） | `make check` **18/18**；desktop `typecheck:renderer`/`tsc tsconfig.json`/`tsc tsconfig.selftest.json` exit 0；`test:renderer`、`test:main` exit 0；新增主进程 12 组 + 渲染层 12 例；admin-api local-file-access 5 suites/19 tests；跨面守卫全通过；`check:mutation-residue` 通过；`check:size-caps` 本轮无新增红；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 边界 | 仅员工模块通道接 scope（工作台仍单文件；目录链路为镜像实现，已登记已知债）；超预算单一总截断标记不逐文件列名；`scope` 不进审计（票据行过期 1 小时内清理）；Windows 无 O_NOFOLLOW 返回 unsupported 未实测；原生目录选择/确认与端到端未真机验证。 |

## 本次交接（2026-12-25 · R60 / Wave 23 客户端数字员工二期）

| 项 | 内容 |
|---|---|
| 范围 | 48 个文件（46 个 `apps/executor-desktop` + 2 个 `apps/admin-api` 为 C9 分页正确性的极小修复）；+10,555 / -71；无新错误码、无新迁移、无 OpenAPI 变化。 |
| W23-1 C5 本地文件问答 | `employee-local-file-access*.ts`（channel `acfConsole:employeeLocalFileAsk`：建票 → bind → 原生选文件/确认 → decision → 读文件 → answer，fail-closed）+ `employee-local-file-ask.tsx`/`local-file-ask-view.ts`，已挂 `SessionPane`（`SessionArtifactsSection` 之后）。7+11 selftest。**未跑真 Electron/真中台**。 |
| W23-2 C9 历史分页 | `api.listSessions` 透传 page/pageSize；`useEmployeeDesk` 加载更多（并发锁、切员工重置、seq 作废）；`EmployeeCenter` 加载更多 + 已加载摘要 + 仅已加载项过滤；`session-paging.ts` 纯函数。20 selftest。`admin-api employee-thread.service.ts`：`ORDER BY last_active_at DESC, id DESC` + total 计数同 `INNER JOIN agent_sessions`；既有 spec 18/18。 |
| W23-3 C11 常用语库 | `prompt-library.ts`（50 条上限、清洗、淘汰最旧、每员工 localStorage key、异常退化内存）+ `PromptLibraryMenu.tsx`（搜索/插入/保存当前输入/删除二次确认）+ `prompt-library-texts.ts`，挂 `SessionComposer`。22 selftest。 |
| W23-4 C13 离线缓存 | `employee-session-cache*.ts`（userData JSON、0600、原子 rename、条数/大小上限、清洗）；channel `employeeSessionCacheGet/Put/Clear`；`SessionPane` 首屏缓存、失败托底 + 「本机缓存」提示、成功回写（签名去重）。主进程 16 selftest。 |
| W23-5 C14 本机日志跳转 | `employee-local-execution.ts`（channel `employeeLocalExecutionLookup`：读本机 meta 历史查 executionId，命中返回原样 id/taskId；读不了返回 error 不冒充 not found）+ `LocalExecutionLink.tsx`/`local-execution-link.ts`，已挂产物行（found → `requestTabSwitch('history',{historyExecutionId})`；not found 明说）。16+15 selftest。 |
| W23-6 C15 macOS gui | `gui-capability.ts` 平台判据 + `gui-capability-driver.ts` 工厂（darwin 用 `UnsupportedGuiDriver`，不 probe）；`agent-host.ts` 两处入口接线；`agent-matrix.ts`/`agent-section-parts.tsx`/settings texts 显示「不可用（macOS）」与替代能力。本机 macOS 真进程内取证；`gui.selftest` 扩展反证。 |
| W23-7 C7 运行时归档 | `runtime-archive.ts`（纯 Node zip 解压：stored/deflate、路径逃逸/重复/符号链接/加密/ZIP64/方法/限额闸门、CRC32、权限位、逐文件 sha256 校验、暂存换入）；`runtime-downloader.ts` manifest `type:'archive'` 校验；`runtime-provisioner.ts` archive 分支（复用命中零网络 → 下载 → 解压 → 校验 → 换入 → 清 staging；归档违规归 integrity）。18 段 selftest；既有 provisioner 7 段 / downloader 43 条不回归。 |
| 验证（最高第 2 级） | `typecheck:renderer` / `tsc -p tsconfig.json --noEmit` / `tsc -p tsconfig.selftest.json --noEmit` exit 0；`npm run test:renderer` exit 0；`npm run test:main` exit 0；`check-desktop-selftests-wired` 通过（117/142）；新增 selftest **8 套 125 例**；`make check` **6/6**；`check:user-facing-language`、`check:mutation-residue` 通过；`check:size-caps` 本轮新增清零（缓存 selftest 拆三段、SessionPane 缓存提示条抽组件、useEmployeeDesk 头部 ALLOW）；admin-api `employee-thread.service.spec.ts` 18/18；`check:desktop-bundle-drift` 因 C15 改了 worker bundle 输入曾报源码摘要漂移 → 已 `build:agent-worker` 重打并回填 `agent-worker-bundle.sha256`（source-digest + 字节哈希，28 输入）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG / 真 CDN 第 4 级验收。 |
| 边界 | C5 未真机验证（静态认为 console 会话可建票，线上拒则 unavailable）；C13 无渲染层独立 selftest；C14 每次点击全量读 meta；C15 只做诚实边界（macOS 驱动未实现，未在打包后看设置页）；C7 未改 electron-builder.yml/release、未产 runtime-manifest.json、CDN archive 粒度未核实、ZIP64 明确拒绝、整包入内存；C9 未真 PG 验证两页不重不漏。 |
| 补位/异常 | `w23-offline` 收尾消息内容跑题，lead 已人工核验其落盘文件（缓存纯逻辑/IPC/桥/SessionPane 接线）并通过 typecheck + selftest 后才采信；其余切片回报正常。 |

## 本次交接（2026-12-25 · R59 / Wave 22 客户端个人节点优先）

| 项 | 内容 |
|---|---|
| 方向 | 用户指出前几轮全在中台（`apps/admin-api` / `admin-web`，`executor*` 0 文件）。本轮转向**客户端个人节点优先**：61 个文件全部在 `apps/executor-desktop`（34 新 / 27 改，+12,272 / -64），中台零改动；无新错误码、无新迁移、无 OpenAPI 变化。 |
| W22-1 C3 主动汇报 | `main/acf-console/employee-desk.ts` 新增 `getEmployeeProactiveReports` / `getEmployeeProactiveMute` / `setEmployeeProactiveMute`；`employee-ipc.ts` 新增 3 channel（`employeeProactiveReports` / `employeeProactiveMuteGet` / `employeeProactiveMuteSet`）；`EmployeeProactiveSection.tsx` + `proactive-view.ts` + `proactive-api.ts` + `proactive-texts.ts`，挂在 `EmployeeDrawer`；未读锚点按员工分键。 |
| W22-2 C1 角标+通知 | `employee-attention.ts`（纯函数 + service + IPC）、`employee-attention-wiring.ts`、`notifier.ts` 的 `notifyEmployeeAttention` / `onOpenEmployeeCallback`；`ModeSwitch.employeeBadge` 救活（`Sidebar` / `SessionRail` 读共享 store）；主进程 30s 轮询 inbox/counts + approvals/pending；`total=null` 未知隐藏不显示 0；通知只带员工名 + 通用动作；点击 `windowManager.openEmployeeTab()`（`switch-tab` 白名单含 `employee`）；`useEmployeeDesk` 水合目录。 |
| W22-3 C2 产物 | `employee-artifact-pure.ts` / `employee-artifact-ipc.ts`：`employeeArtifactPreview`（text/*，262144 字节上限）+ `employeeArtifactSave`（流式 → 临时文件 → 原生保存对话框 → 单次 rename，50MB 上限，取消不落盘）；`SessionPaneParts` 加「预览」「保存到本机」+ 预览对话框。 |
| W22-4 C4 SSE | `employee-stream.ts`（SseFrameParser / `subscribeEmployeeSession` / 注册表）+ `employee-stream-ipc.ts`（`employeeStreamStart` / `Stop` / `employeeStreamFrame` push）；`employee-stream-merge.ts` + `employee-stream-client.ts`；`SessionPane` 首帧 synced 停 3s 轮询，连续 3 次失败回退轮询，`fromSeq` 续传、45s 心跳超时、500ms→5s 退避、resync；logout 调 `stopAllEmployeeStreamSubscriptions()`。 |
| W22-5 C8 导出 | `employee-session-export.ts`（Markdown / JSON、默认脱敏路径/凭据/人设行、`employee-session-<id8>.md\|.json`）+ 按钮组件挂 `SessionPane` 头部；`texts.ts` 增 `employee.export.markdown` / `employee.export.json` 中英成对。 |
| W22-6 C10 任务板 | `taskboard-progress.ts` + `EmployeeTaskBoardProgress.tsx`，挂 `EmployeeCenter`（未打开会话时）；active 且存在非终态行才 5s 轮询。**边界**：`dispatch_to_my_node` 不写 `employee_task_board` 行，派活进度自动上板仍需后续切片。 |
| W22-7 C12 能力面板 | `node-capability-view.ts` + `NodeCapabilityCard.tsx` + `NodeCapabilitySection.tsx`，挂 `ConsoleReadyPanel`；`operations.ts` 新增 `listMyNodes`（`acfConsole:listMyNodes` 只读桥）；nodeId 前 8 位唯一前缀还原；`local.file.read` 无证据显示未知；`localCapabilities` / 授权证据暂传 null。 |
| 验证（最高第 2 级） | `typecheck:renderer`、`tsc -p tsconfig.json --noEmit`、`tsc -p tsconfig.selftest.json --noEmit` 均 exit 0；`npm run test:renderer` exit 0；`npm run test:main` exit 0；新增 selftest **11 套 149 例**；`make check` **6/6**；`check:user-facing-language` 通过；`check:mutation-residue` 通过（60 行同行 `mutation-residue-ok` 理由）；`check:size-caps` 本轮新增清零（余既有存量）；全量 `test:guards:chain` 12/157 段失败全部为既有存量（与 Wave 21 收尾同一名单），本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 补位记录 | 原 `w22-proactive`、`w22-export` 首派 PI_AI_ERROR 中途失败，分别由 `w22-proactive-b`、`w22-export-b` 补位收口；无其它 slice 越界。 |
| 边界 | 导出只传 `detail` + 待决审批（已决审批历史与产物列表未提升到 SessionPane，产物区可能为空）；C10 依赖既有 task-board 行字段；C12 本机能力/授权证据未接；全部行为未在真机点验。 |

## 本次交接（2026-12-25 · R58 / Wave 21 Agent 治理与指令九切片）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 20（`8c2e316b1`）之上。9 新迁移 352–360（290 → **299**）；错误码 887 → **927**；9 新 Module。 |
| W21-1 工作区指令 | `modules/agent/workspace-instructions/**`（352）：workspace_instruction_docs、user→project 级联 64KB 预算、hash、loadForSession。 |
| W21-2 工具权限规则 | `modules/agent/tool-permission/**`（353）：agent_tool_permission_rules、scope 优先、deny>ask>allow、preview dry-run。 |
| W21-3 交付物摘要 | `modules/agent/deliverables/**`（354）：agent_turn_deliverables、present 声明、diff summary。 |
| W21-4 会话级目标 | `modules/agent/session-goal/**`（355）：agent_session_goals、revision CAS、状态机、admitRound。 |
| W21-5 溢写存储 | `modules/agent/spill/**`（356）：agent_spill_artifacts、0600 落盘、[SPILL:id]、分页/grep。 |
| W21-6 只读分享 | `modules/agent/liveshare/**`（357）：agent_session_shares、shareHash、@Public 只读、410。 |
| W21-7 工作时段窗 | `modules/employee/work-schedule/**`（358）：employee_work_schedules、withinWorkWindow、时区跨零点。 |
| W21-8 生命周期 Hooks | `modules/agent/hooks/**`（359）：agent_lifecycle_hooks + runs、7 事件、聚合裁决。 |
| W21-9 记忆血缘 | `modules/memory/provenance/**`（360）：memory_origins、forgetBySession、exclusions。 |
| 验收与接线 | `make check` 9/9；新增单测 **267 例**；api-i18n 5739、API 参考 972 行、response 821/945、REST 164 controller/134 prefix、audit 212 action/40 域；真 PG `autoflow_w21_verify` 9 迁移 + 11 新表。 |
| 方向校正 | 用户指出最近三轮全在中台、客户端 0 文件 → 下一轮起转客户端个人节点优先，中台只留支撑闭环的接线。 |

## 本次交接（2026-12-25 · R57 / Wave 20 会话体验六切片）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 19（`fa88ed65c`）之上。6 新迁移 346–351（284 → **290**）；错误码 869 → **887**；6 新 Module。 |
| W20-1 跨会话检索 | `modules/agent/session-query/**`（346）：`agent_session_search_docs` + `GET /agent/session-query/search` + sync；LIKE 转义/snippet/cursor 分页。 |
| W20-2 会话自动标题 | `modules/agent/session-title/**`（347）：titleSource/titleGeneratedAt/titleMessageSeqs；auto/fallback/user pin；regenerate。 |
| W20-3 会话遥测 | `modules/agent/session-telemetry/**`（348）：session_telemetry_events；sharing 三态；sanitizeSecrets 深脱敏 fail-closed；4MB 预算；record/settings/preview。 |
| W20-4 隔离工作树 | `modules/agent/session-worktree/**`（349）：agent_session_worktrees；git worktree add/remove 可注入 runner；路径逃逸拒绝；软删。 |
| W20-5 跨会话引用 | `modules/agent/session-reference/**`（350）：agent_session_references；≤4000 快照/capturedThroughSeq/引用块/越权404。 |
| W20-6 思维导图 | `modules/agent/mind-map/**`（351）：agent_mind_map_nodes/edges；ops、环检测、200/400 上限；MIND_MAP_TOOL_SPECS 待接。 |
| 接线与验收 | `make check` 9/9；新增单测 **183 例**；api-i18n 5549 节点；API 参考 933 行；response 813/906；REST 154 controller/124 prefix；真 PG `autoflow_w20_verify` 303 迁移 + 6 新表。 |
| 未做 | 前端/浏览器未做；第3级仅迁移层；字段接线与 tool registry 留待后续。新调研 `企业功能缺口-r56.md`（15 候选）。 |


## 历史交接归档

按月份滚动归档（原文逐字保留、只重写相对链接；归档区不再更新）：

- [agent-handoff-2026-11.md](archive/handoffs/agent-handoff-2026-11.md)（2026-09-19 ~ 2026-11-30）
- [agent-handoff-2026-12-2.md](archive/handoffs/agent-handoff-2026-12-2.md)（2026-12-24 ~ 2026-12-25）
- [agent-handoff-2026-12.md](archive/handoffs/agent-handoff-2026-12.md)（2026-12-03 ~ 2026-12-24）

（历史快照，仅供追溯；当前事实以本文件上半部分为准。）
