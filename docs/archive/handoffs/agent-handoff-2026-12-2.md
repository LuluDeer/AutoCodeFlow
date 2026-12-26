# AutoCodeFlow Agent Handoff（历史归档：2026-12）

> **本文件是历史快照，不再更新。** 本文件收录 12 段交接（2026-12-24 ~ 2026-12-25），由
> [`docs/AGENT_HANDOFF.md`](../../AGENT_HANDOFF.md) 滚动切分而来，保留用于追溯当时的决策与验证证据。
> 当前活跃交接请回 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)。
>
> 归档理由：主文件长期 append-only 增长到读不动（2026-12 实测 1387KB / 7518 行），
> 而接手时真正需要的是近期上下文，更早的段落属于历史证据。

---

## 本次交接（2026-12-25 · R56 / Wave 19 Agent 运行时内核九切片）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 18（`c9e7f0f4d`）之上。8 新迁移 338–345（276 → **284**）；错误码 844 → **869**；新 Module 6 个 + 既有 3 个扩展。 |
| W19-1 上下文压缩 | `modules/agent/compaction/**`（迁移 338）：`agent_session_compactions` 账本 + `planCompaction`（阈值 0.8/retainTail 8/不拆 tool-call）+ `runCompaction` dryRun/fallback；`GET/POST /agent/sessions/:id/compactions{,/run}`。 |
| W19-2 检查点回退/分叉 | `modules/agent/checkpoints/**`（339）：`agent_session_checkpoints`（≤200 步/≤1MB 快照）、create/list/detail/rewind/fork（新会话承载前缀，原会话零改动）。 |
| W19-3 团队任务板 | `modules/agent/team-task/**`（340）：`agent_team_tasks` blockedBy DAG + revision CAS claim/complete/release/reopen + writeScopes 告警；`/agent/team-tasks`。 |
| W19-4 记忆整合 | `memory` 加 vitality/accessCount/lastAccessedAt（341）；`memory-governance/memory-consolidate` 衰减/低 vitality 归档/近重复合并/GC/dryRun；`/memory-governance/consolidate/{run,status}`。 |
| W19-5 评测自动评分 | `agent-evals`（342）4 表 + `EVAL_RUN_MODES` 加 auto；EvalJudgeService（caller 可注入、passed=null 降级）、eval-schedules（cron+leader gate）、alert rules/alerts。 |
| W19-6 全局停机闸 | `modules/agent/kill-switch/**`（343）：runtime_kill_switches global/project、isPaused、ADMIN 写 / 登录读、`/agent/kill-switch`。 |
| W19-7 Token 计量 | `modules/agent/token-meter/**`（无迁移）：measureSessionTokens（usage 锚定+逐节点）、`GET /agent/sessions/:id/context-pressure`。 |
| W19-8 自动恢复 | `modules/agent/auto-resume/**`（344）：agent_session_resume_markers、policy resume\|ask\|off、settleMs/concurrency/selectionLimit、`/agent/session-auto-resume/*`。 |
| W19-9 能力安全扫描 | `capability` 扩展（345）：capability_versions.scanState/scanFindings、scanSkillContent/dir、publish blocked 409、`GET/POST /capabilities/:id/versions/:versionId/security-scan`。 |
| 验收 | `make check` 9/9；新增单测 ~165 例 + 相邻回归通过；api-i18n 5433 节点 / api-reference 915 行 / response-schema 801-888（90.2%） / audit 210 action-39 域 / REST 148 controller-118 prefix 全绿；真 PG `autoflow_w19_verify` 实跑 338–345，297 迁移 + 9 新表存在。 |
| 未做 | 9 切片均第 2 级单测级；未做前端页面与浏览器；未做逐切片真 PG 业务断言；compaction→context 消费、token 阈值、kill-switch runtime 检查、auto-resume 自动调用等既有文件接线留待后续轮。全量守卫链仍有 12 段上一轮既有存量欠账。 |

## 本次交接（2026-12-25 · R55 / Wave 18 子代理并发、超时与等待聚合）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 17（`b28b8a2af`）之上叠加本轮。1 新迁移 `1790000000337-AddSubagentTimeoutAt`（275 → **276**），错误码 843 → **844**（`SUBAGENT_CODES`）。 |
| W18-1 子代理治理后端 | `modules/agent/autonomy/`：`subagent-policy.ts`（maxConcurrent 默认 5 / timeoutMs 默认 900000，env `AGENT_SUBAGENT_MAX_CONCURRENT`/`AGENT_SUBAGENT_TIMEOUT_MS`）+ `agent-subagent.service.ts` 并发闸门（同父会话非终态子代理 >= 上限 → `SUBAGENT_CONCURRENCY_LIMIT` 429）+ 超时字段 `agent_sessions.subagentTimeoutAt`（迁移 337）+ `agent-subagent-timeout.service.ts`（每分钟 @Cron + leader gate + guardedCron 扫过期 → aborted）+ wait 系列（`waitForResult`/`waitForAllChildren`，超时 30s/最大 120s）。 |
| W18-1 工具 / HTTP | `control_subagent` 新增 `wait`/`wait_all` + `timeoutMs`；新增 `POST /agent/subagents/:id/wait`、`POST /agent/sessions/:id/subagents/wait`、`GET /agent/subagent-policy`。 |
| W18-2 前端 | SubagentTab：并发用量「used / 上限 max · 默认超时 N 分钟」、时限列（formatDateTime + 过期 Tag）、活跃时 2s refetch、等待全部 Modal（done/total/pending/timedOut 计数 + 逐项状态）；11 个双语键；`agent-autonomy-panel.test.tsx` 6/6。 |
| 验收 | 第 2 级：autonomy 3 spec **32/32**、前端 6/6、`make check` 10/10、本轮相关跨面守卫全绿（全量 157 段守卫链仍有 12 段既有存量欠账）；第 3 级真 PG（w18 验证库，276 迁移）：`subagent-governance.real-pg.spec.ts` **3/3**（并发拒绝、超时终止、wait 聚合）。未做浏览器第 4 级；超时 cron 入口未在真实 Nest 进程 tick 实跑。 |
| R55 调研 | `/Users/zou/project/opensource/notes/企业功能缺口-r55.md` 新候选 12–15 条（只写 notes）。 |

## 本次交接（2026-12-25 · R54 / Wave 17 撤销非主线 OA 切片 + 治理候选收口）

| 项 | 内容 |
|---|---|
| 撤销 | 用户指出会议室/设备预定不属项目定位后，复核并撤销 Wave 6–7 的 9 个通用 OA 模块（announcements、shift-swap、onboarding、user-feedback、kb-comments、service-requests、meeting-notes、shift-handoff、prompt-library）+ Wave 9 的 kb-comment-annotations、compliance-evidence 延伸。删 13 个迁移（286→273）、12 个错误码分片（907→843）、9 模块目录、前端页面/API/locale、路由、审计标签、REST/Atlas 文档与 3 个 wave real-pg spec。W17-2 交接班 AI 摘要随 shift-handoff 一并停止，W17-5~9 五个 OA 切片 0 文件落盘。 |
| W17 保留 | W17-1 SoD 自批拦截（`common/authz/sod.util.ts`，3 处审批接入 + SelfApprovalNotice）；W17-3 loop-guard（迁移 335、`/settings/loop-guard`、A2A+personal-automations 接线）；W17-4 model routing A/B（迁移 336、`/llm-gateway/routing-variants`）。 |
| 验收/缺陷 | W17-10 真 PG 5 suite：初 2 PASS/3 FAIL → 抓出 7 缺陷（data-retention 4、scim 2、cost-attribution 1）→ 已修 → **28/28 全通过**。W17-11 第 4 级浏览器：3 PASS/3 FAIL → 修 3 P1（kb-shares 410 文案、incident list @Type、exec net allowHosts）→ 未复跑（单位测试过）。 |
| 门禁 | `make check` 10/10；admin-web 全量 vitest **673 文件 / 5581 passed + 1 skipped**；跨面守卫全绿；迁移 275（含新 335/336），error 843 码。 |

## 本次交接（2026-12-25 · Wave 16 / R53 参考库缺口 12 切片并行落地）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 15 (`028399527`) 之上叠加本轮。13 新迁移 `1790000000322`–`0334`，总量 273 → **286**，全部登记 `docs/PLAN-CLAIMS.md`；下一可用时间戳 335。 |
| W16-1 数据保留 + 法律保留 | `modules/data-retention`、迁移 322/323：策略 CRUD、法律保留阻断清理、`POST /retention/sweep`（dryRun、每类每轮 500 行、按类/行跳过计数）、审计 4 动作；`/data-retention` 页面。 |
| W16-2 LLM 网关预算熔断 | `llm-gateway` 扩展、迁移 324：`model_prices` + Key 周期花费上限（day/month/total）+ 台账 `costMicroUsd`/`pricingVersion`；`BigInt` 估价、429 `LLM_BUDGET_EXCEEDED`；ADMIN 单价 / 花费端点；`SpendCapPanel`。 |
| W16-3 SCIM 2.0 | `modules/scim`、迁移 325/326：`/scim/v2` Users/Groups（`@Public` + `ScimTokenGuard`，只存 token SHA-256）、PATCH `active=false` 停用；`/scim/admin/tokens`；`/scim` 管理页。 |
| W16-4 审批会签 | `approval-center` 扩展、迁移 327：`agent_approval_decisions` + `requiredApprovers`/`cosignStatus`；首票 `pending_second`、第二人批准才放行、重复票 409、reject 即时 deny；`ApprovalCosignPanel` 挂审批中心 Tab。 |
| W16-5 事件订阅过滤 DSL | `event-subscriptions` 扩展、迁移 328：`filter` jsonb（clause AND / values OR，op eq/neq/in/nin/exists，白名单字段，≤8 clauses / ≤20 values）；未命中不投递、不进死信；`SubscriptionFilterEditor`。 |
| W16-6 执行器出网策略 | `modules/executors/network-policy`、迁移 329：全局基线 + 按执行器覆写（proxy/noProxy/CA/allowHosts/denyPrivateNetwork）；`buildExecutorProcessEnv` 白名单注入纯函数；`/executor-network-policies`。 |
| W16-7 知识库外部分享 | `modules/kb-shares`、迁移 330：不可变快照、token 只存 SHA-256、TTL 1–90 天、撤销/恢复/删除；公开读免 JWT，过期/撤销统一 410；`/kb-shares`。 |
| W16-8 知识库引用溯源 | `modules/kb-retrieval`、迁移 331：段落分块 + 精确偏移、ILIKE/关键词评分、只查可见文档；问答只拼命中片段并附 `[1]` 编号，无命中 `grounded=false`；`/kb-retrieval`。 |
| W16-9 服务台 SLA | `service-requests` 扩展、迁移 332：`dueAt`/`breachedAt`/`escalationNotifiedAt`；创建快照 SLA、每 5 分钟 `guardedCron` 扫描、条件写防重复、站内通知 fail-open、`POST /sla/sweep`；SLA 徽标。 |
| W16-10 成本分摊 | `modules/cost-attribution`（零迁移）：查询时归因 project/team/employee、`model_prices` 缺失降级、bigint 微美元、未计价覆盖率、CSV BOM + 公式注入转义；`/cost-attribution`。 |
| W16-11 事故复盘 | `modules/incident-postmortems`、迁移 333：结构化复盘 + 时间线/根因/护栏/关联任务 + 行动项状态流转；非 ADMIN 仅见已发布；`/incident-postmortems`。 |
| W16-12 评测候选池 | `agent-evals` 扩展、迁移 334：差评幂等生成候选（脱敏）、accept 入集、reject、来源分布；`/agent-evals/candidates`。 |
| 共享契约收口 | 12 个错误码分片并入（863 → **907** 码，78 分片）；`gen-error-i18n` 907 码 zh/en；`check-enum-drift` 12 条豁免；`JWT_ONLY_API_KEY_PATHS` +6；7 个新 Nest 模块 + 9 条前端路由 + 会签 Tab；i18n **104** 单元；`openapi.json` 重生成并注入 **5612** 处 `x-i18n-en`（新增 93 条映射）；响应 schema **866/937（92.4%）**；API 参考附录 964 行；`api-types.ts` 重生成；审计表 **343 action / 69 域** + 前端标签/resource 分组；REST 地图 **150 controller / 122 前缀** + Wave 16 新域；Atlas 模块索引 + 7 个模块页。 |
| 验收级别与实测 | **第 2 级（单测 + 静态守卫）**：`make check` **10/10**；admin-api spec typecheck / lint 0 错；新增与相邻 83 suites / 485 例通过；admin-web 全量 vitest **173 文件 / 1476 例**通过；30 项跨面守卫全绿；`check:size-caps` 仅既有历史文件红（本轮新增 0）。真 PG / 浏览器第 3/4 级未跑，不越级上报。 |
| 已知边界 | ① 各切片真 PG 迁移与业务断言、Nest 进程内装配未逐一切片跑；② 执行器出网策略仅控制面 + 环境注入纯函数，子进程代理/CA 生效待执行器侧接线；③ SCIM 未与真实 IdP 联调；④ 知识库检索为关键词/ILIKE 评分，非向量检索；⑤ 成本分摊为查询时估算，不与外部账单对账；⑥ 参考库仅借结构思路，不复制代码，新增内容一律代号制。 |

## 本次交接（2026-12-25 · Wave 15 / R52 数字员工授权复核、合规风险接受与通知脱敏）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 14 (`b134557c5`) 之上叠加本轮（本地提交）。2 新迁移 `1790000000320`/`0321`，总量 271 → **273**，已登记 `docs/PLAN-CLAIMS.md`。 |
| W15-1/2 授权复核 | 新模块 `modules/access-review` + `/access-reviews` 页面：活动 draft→active 快照 `employee_grant` 生效授权，逐项 keep/revoke（revoke 同事务撤销源授权），complete/cancel；6 个 `ACCESS_REVIEW_*` 码，审计 `access_review.*`；前端创建/详情抽屉与裁决按钮。 |
| W15-3 合规风险接受 | `modules/compliance-checks` waiver 子域：`/api/compliance-checks/waivers` 申请/列表/批准/驳回/取消，有效期与 `effectiveStatus`，同结果单 pending/未过期 approved 约束；`RequestWaiverModal` + `WaiversTab`；6 个 `COMPLIANCE_WAIVER_*` 码。 |
| W15-4 通知脱敏与差评机器码 | `personal-automation-notify-sanitize.util.ts` 递归脱敏 `notify` 事件与标题正文，命中写 `personal_automation.payload_redacted` 审计（fail-open、不记原文）；差评原因补 `security`/`stability`/`cost` 机器码与中英标签。 |
| 共享契约收口 | 错误码 850 → **863**（+12 W15 码 +1 `AUDIT_RESOURCE_FORBIDDEN` 修复审计单资源读面裸 `ForbiddenException`）；登记表/中英 i18n 重生；canonical `swagger:export` + 35 条新英文映射注入 **5349** 处 `x-i18n-en`；response-schema 棘轮 811→**823/883（93.2%）**；API 参考附录 909 行；W15-5 参考库 15 个新候选记于 `opensource/notes/企业功能缺口-r52.md`（P0 3 / P1 7 / P2 5）。 |
| 验收级别与实测 | **第 2 级（单测 + 静态守卫）**：`make check` 10/10、`apps/admin-api` 定向 5 suites / 119 例全绿、跨面守卫 21/21 全绿。真 PG / 浏览器第 3/4 级未跑，不越级上报。 |
| 已知边界 | 授权复核首版只覆盖 `employee_grant` 且仅 ADMIN；合规风险接受不复用审批工作流、过期按读时计算；通知脱敏仅 JSON 可序列化结构；参考库仅借结构思路不复制代码，新增内容一律代号制。 |

## 本次交接（2026-12-25 · Wave 14 / R51 真 Redis 多拓扑多副本与调度计划页面）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 13 (`e4befc0ee`) 之上叠加本轮（本地未提交）。0 新迁移，总量仍 **271**；真 PG `autoflow_r51_e2e` 与 `autoflow_r51_replica` 均实查 271 条已应用。 |
| W14-1 Redis Sentinel/Cluster 多容器验收 | `PersonalAutomationCooldownStore` 扩为三模式（cluster > sentinel > standalone，Cluster 强制 db=0），`configuration.ts` 新增 `REDIS_SENTINEL_HOSTS` / `REDIS_SENTINEL_NAME` / `REDIS_CLUSTER_NODES`（非法条目逐条丢弃）；新增 `scripts/verify-r51-redis-topologies.sh`：真 docker 起 Sentinel 1M+1R+3S 与 Cluster 3M+3R，4 个独立 `node:24-alpine` worker 进程跑编译后 store。最终 run 28s：Sentinel failover 前 **winners=1/losers=3**、PTTL 14482ms，stop master 后 **2977ms** 完成切主，换新 key 仍 **1/3**、PTTL 14457ms；Cluster 同 key **1/3**、PTTL 14495ms，3 个不同 key 并发 **3/0**（槽位 8082/2653/13612）。`hadFailOpen=false`，既有 `infra-redis-1` 前后 healthy、无 FLUSHALL、0 残留。 |
| W14-2 双 API 副本进程级去抖 | 新增 `scripts/verify-r51-multiprocess.sh`：DROP/CREATE `autoflow_r51_replica` + 271 迁移 + 构建，起两个独立 `node dist/main.js`（3186/3187）共享真 PG/Redis，**未关 cron**（LeaderGate 正常选主）。真 HTTP 并发同一 mention 事件：轮 1 两侧各 201、`personal_automation_runs` **恰 1 行** / `runCount=1`，Redis `SET NX` 竞争 **2 次（相隔 3ms）**、PTTL 1570ms；冷却过期后轮 2 **runs=2**；`SIGKILL` 副本 A 后向 B 单发 **runs=3**。整脚本 32.4s，无残留进程。 |
| W14-3 调度计划页面 + 即时物化 | 新增 `/personal-automation-schedules` 页面（`PersonalAutomationSchedulesPanel`：规则名关联、cron/下次/上次/状态、立即运行、分页、空/错态；30 个中英键，单测 5/5）与路由/侧栏/命令面板/i18n 单元接线。规则 create/update/toggle/remove 成功后 `syncByAutomationId` 即时 upsert/清理计划（best-effort，失败只 warn）。**实测抓修 `runNow` 真缺陷**：旧条件要求 `nextRunAt <= now()+1min`，`*/5` 计划 80% 时间手动运行 409；改为不要求到期 + PG `xmin` 行版本乐观锁（`updatedAt` 因微秒/毫秒精度不可作版本），并发双击只一方成功。schedule 单测 14/14、personal-automations **5 suites / 69 例**全绿。 |
| W14-4 浏览器真机（第 4 级） | 新增 `apps/admin-web/e2e/wave14-pages-real-stack.spec.ts` **2/2**（真 Chromium + Vite dev + 真 Nest + 真 PG/Redis，3.1s）：`/operation-quality` API 播种快照 → 汇总卡数值与 HTTP 一致 → 历史行 → 详情抽屉（`成功率/成功` 与详情 HTTP 一致）；`/personal-automation-schedules` 建 `*/5` 规则 → 10s 内物化 → 页面行含规则名/cron/下次时间 → 立即运行 HTTP 2xx 且 `lastStatus=ok`、DOM 刷新。证据 `artifacts/verification/wave14-browser/`（2 JSON + 4 PNG + 日志，gitignored）。 |
| 验收级别与实测 | **第 4 级**：W14-2 双真 API 进程 + 真 PG/Redis 32.4s、W14-4 真浏览器 2/2。**第 3 级**：W14-1 真 docker 多容器 + 4 进程 4 轮拓扑断言。**第 2 级**：personal-automations 69 例、cooldown store 14 例、schedule 14 例；`make check` **10/10**、web 全量 vitest **673/673 文件 / 5577 passed + 1 skipped**；跨面守卫全绿（`check:size-caps` 仅 5 个既有历史文件红，非本轮新增）；真名泄漏仅历史证据链（非新增）。 |
| 顺带修 | `check-user-facing-language` 自检 29/29：枚举字面量豁免改为大小写敏感，`Failed to 保存` 不再被 `failed` 误吞；事件目录 4 条不变量错误中文化；3 条 OpenAPI 描述中文化并重导 `openapi.json` + 英文映射（5313 节点全有英文）；Wave 7/11/14 三个真栈 spec 补 `CI-SKIP` 头注，`check:admin-web-e2e-wired` 75/75 有归属。 |
| 已知边界 | ① Sentinel/Cluster 支持仅覆盖个人自动化冷却窗，BullMQ 等其他 Redis 消费者仍单节点；② Sentinel 未测 TLS/`sentinelPassword`/多 replica，未测长连接客户端跨 failover 自动重连；③ Cluster 未测 slot 迁移与 master 故障；④ 多副本为同机多进程 + 独立容器端口，不覆盖跨主机网络分区；⑤ 浏览器用例为第 4 级本机真栈、CI 未跑（已按既有口径 CI-SKIP）；⑥ Redis 不可用期去抖仍 fail-open（有意取舍）。 |

## 本次交接（2026-12-25 · Wave 13 / R50 跨副本 Redis 去抖与执行器/LLM 真机链路）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 12 (`d4f3414f0`) 之上叠加本轮（本地未提交）。0 新迁移，总量仍 **271**；真 PG `autoflow_r50_pg` / `autoflow_r50_chain` 均实查 271 条已应用。 |
| W13-1 跨副本 Redis 规则级去抖 | 新增 `PersonalAutomationCooldownStore`：键 `acf:pa:cooldown:<sha256(ownerUserId + '\0' + ruleId)>`，单 Lua `SET key <deadline> PX <cooldownMs> NX` 原子抢占；`1`=获得执行权、`0`=冷却跳过；`cooldownMs<=0` 不打 Redis；Redis 不可用/EVAL 抛错 **fail-open 返回 true**（有界 warn），内存 Map 仅在 ConfigService 缺席或显式 null client 时 fallback；`dispatchEvent` 接 `@Optional() cooldownStore`，跨副本不再共享进程内状态。单测 9 例 store + 2 例接线，personal-automations 4 suites / 59 例全绿。 |
| W13-2 真 PG/Redis 双实例并发断言 | 新增 `personal-automation-cooldown-real-pg-redis.spec.ts` **3/3**：两个独立 Service + 独立 ioredis 连接共享真 PG/Redis，同 `(owner,rule,'mention')` 并发 `dispatchEvent` 后 `personal_automation_runs` **恰 1 行**、返回值 `runs` 合计 1 / `skippedByCooldown` 合计 1，Redis `PTTL ∈ (0,2000]`；窗口过期后再触发新增第 2 行且 `runCount=2`；显式 DEL 自有键恢复抢占仍只落 1 行；不同规则并行互不阻塞。**实测抓修 `enableOfflineQueue:false` 冷启动 EVAL 报 Stream isn't writeable 导致 fail-open 双执行的真实缺陷**。 |
| W13-3 通知审计可靠写 | `notification.service.ts` / `notification-config.service.ts` 的脱敏审计从 fire-and-forget 改为 `await auditService.log(...)`（try/catch 仍 fail-open，payload 不变），`sendToChannels`/`sendWebhook`/`testChannel`/`sendTest`/模板副本全部等待；单测 375 例 + 真 PG `notification-redaction-audit-real-pg.spec.ts` **4/4**：方法返回后立即查 `audit_logs` 已落 `notification.payload_redacted` 行且 detail 无原文，无需 sleep/poll。 |
| W13-4 执行器/LLM 真机链路（第 4 级） | 新增 `scripts/verify-r50-executor-llm.sh` + `.mjs`：独立库 `autoflow_r50_chain` DROP/CREATE + 271 迁移 → 真 Nest admin-api + 真 `executor-node`（RFC1918 注册 online）+ 可控 LLM HTTP stub（OpenAI 兼容，绑定宿主私网 IP 绕 SSRF 契约）→ 真实 API 建 active 任务并触发，执行行 `status=success`、`executorAddress` 匹配、日志含 `R50_EXECUTOR_CHAIN_SIDE_EFFECT_OK`；agent 会话经真实 API steer，LLM stub 收到 3 轮 `/chat/completions`（含 61 tools 与 `role=tool` 回灌），工具结果 canary `sk-r50canary…` 被护栏脱敏为 `[REDACTED]`、模型输入无原文、`audit_logs.guardrail.tool_result_redacted` 落库。**26/26 断言通过，32–36s**，`bash scripts/verify-r50-executor-llm.sh` EXIT=0，无残留进程/端口。实测抓出并修复两处生产缺陷：① `ai-key-pool.service.ts:ensureRow` 新建实体未初始化 bigint 计数器 ⇒ `totalCalls="NaN"` PG 22P02，已显式置 `"0"`；② `ai-fallback.service.ts:getFallbacks` 空库缺键抛 `CONFIG_ITEM_NOT_FOUND` ⇒ `PUT /ai/fallbacks` 404，已容错为空链。 |
| 验收级别与实测 | **第 4 级（真构建产物 + 真 Nest + 真 PG/Redis + 真执行器 + 可控 LLM stub）**：W13-4 26/26。**第 3 级（真 PG/Redis 进程内）**：W13-2 双实例并发 3/3、W13-3 通知审计 4/4。**第 2 级**：personal-automations 59 例、AI 363 例、通知 375 例全绿；`make check` 7/7、web 全量 vitest 672/672 文件 / 5572 passed + 1 skipped；跨面守卫全绿；真名泄漏仅历史证据链 1 行（非新增）。 |
| 已知边界 | ① 去抖 Redis 不可用期间 fail-open（会放过突发重复触发）为不阻断主链的有意取舍；② 未覆盖 Redis Cluster/哨兵切换与真实多容器进程部署；③ 可控 LLM stub 非真实外部模型，执行器链为真进程；④ 浏览器真机沿用 Wave 11/12 证据（9 条），本轮未新增浏览器用例；⑤ `ai.fallbacks.*` 空键容错已修，但 `POST /ai/test` 在未配置 provider 时仍需真实配置。 |

## 本次交接（2026-12-24 · Wave 12 / R49 W11-2/3/4 真 PG 断言与生产构建浏览器验收）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 11 (`542bc159a`) 之上叠加本轮（本地未提交）。0 新迁移，总量仍 **271**；真 PG `autoflow_r49_pg` 与 `autoflow_r49_browser` 均实查 271 条已应用。 |
| W12-1 W11-2/3 真 PG 断言 | 新增 `wave11-real-pg.spec.ts` **3/3**（真 PG + 真 TypeORM Repository + 生产 Service 直装 + 真 `AuditService`）：① `ApprovalPolicySnapshotService` 真插 `agent_sessions`/`agent_approvals`，`record` 落 64 位 hex 指纹 `policy_snapshot`、同指纹幂等、漂移追加 `policy_snapshot` + `drift_detected`（`policyJson` 仅 `{previousHash,currentHash}`），`verify` `matched=false`、`list` 3 行时间正序、越权 404/403；② `MeetingConclusionsService` 真插 `meeting_notes`，`generate` 落结构化结论（summary/decisions/risks/owners/nextSteps 一致、`degraded=false`）、重复 409、条件 UPDATE `upsert`、CAS `finalize` + 定稿后 409、无关键词纪要降级 `degraded=true` 不编造、真 `audit_logs` 落 3 类 action 且 detail 无正文原文。 |
| W12-2 W11-4 审计单资源真 PG 断言 | 新增 `audit-resource-read-real-pg.spec.ts` **6/6**（真 `AuditService` / `AuditController` / `RolesGuard` 直装）：真插 `tasks` / `project_members` / `employee` / `employee_grant` / `audit_logs`，断言 task owner 仅读本任务 2 条且非 owner 403 不触审计表、project admin 可读 viewer 403、active grant 可读 revoked 403、未知 resource 仅 ADMIN、分页与 action 过滤精确、全局 `findAll` 仍 ADMIN-only（真 supertest HTTP 403/200）。未发现 W11-4 生产缺陷。 |
| W12-3 生产静态构建第 4 级浏览器验收 | 新增 `apps/admin-web/e2e/wave11-production-build.spec.ts` **3/3**：真 `npm run build` hash chunk + `vite preview --host 127.0.0.1 --port 5176` + 真 Nest admin-api + 真 PG/Redis。断言静态产物无 `/@vite/client`；结构化护栏预览（`evaluate-structured` DOM 与 HTTP 200 一致）、公告草稿→发布闭环、`/operation-quality` + `/meeting-notes` + 命令面板入口渲染，全程 `pageerror === []`。证据 `artifacts/verification/wave11-prod-browser/`（3 JSON + 6 PNG，gitignored）。发现的部署配置注意：跨源静态预览需 `CORS_ALLOWED_ORIGINS=http://127.0.0.1:5176,http://localhost:5176`，macOS `vite preview --host localhost` 仅监听 IPv6 ⇒ 固定 `--host 127.0.0.1`；均非产品代码缺陷。 |
| 验收级别与实测 | **第 4 级（生产静态构建 + 真 Chromium）已实测**：3/3；连同 Wave 9/11 的 Vite dev 真机 6/6，浏览器路径累计 9 条全绿。**第 3 级（真 PG 进程内）**：`wave11-real-pg.spec.ts` 3/3、`audit-resource-read-real-pg.spec.ts` 6/6，连同 Wave 8/9/10/11 真 PG 断言共 17 例全绿；271 迁移全应用。**第 2 级**：`make check` 9/9 全绿；跨面守卫全绿；真名泄漏仅历史证据链 1 行（非新增）。 |
| 已知边界 | ① 规则级去抖仍为进程内内存态、多副本不共享；② 生产静态构建浏览器验收使用全新迁移库无执行/快照/纪要种子，质量卡与纪要列表为 0 值渲染；③ 未证明执行器/LLM 链路、公告跨用户已读回执与审批闭环；④ 通知审计为 fire-and-forget；⑤ W11-2 漂移证据链实际为 3 行（首次 1 + 漂移 2），与单测口径一致。 |

## 本次交接（2026-12-24 · Wave 11 / R48 通知脱敏审计与参考库候选 #4/#7/#8/#9 落地）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 10 (`bc887f2da`) 之上叠加本轮（本地未提交）。迁移 `1790000000318`–`0319` 共 2 个新建，总量 269 → **271**；真 PG `autoflow_r48_pg` 实查 271 条已应用、最新 `CreateMeetingConclusions1790000000319`。 |
| W11-1 通知侧脱敏命中入审计（候选 #4 剩余部分） | `sanitize-notification-text.util.ts` 新增 `sanitizeNotificationPayloadWithSignals` / `detectNotificationRedaction`（规则本体仍唯一在 `sanitize-secrets.util.ts`，`check-sanitize-parity.mjs` 全绿）；`NotificationService.sanitizeOutbound` / `applyChannelTemplates` 与 `NotificationConfigService.sendTest` 在发生实际脱敏时写 `notification.payload_redacted`（resource `notification_channel`），detail 严格白名单 `channel`/`redactedFields`/`matchCount`/`payloadKind`，绝不含原文与正文，fail-open。通知单测 371 例 + 真 PG `notification-redaction-audit-real-pg.spec.ts` 3/3。 |
| W11-2 审批策略指纹与漂移复查（候选 #8） | 迁移 318 `approval_policy_snapshots`；canonical sha256 指纹（身份四元组不含 args 原文）；`POST /approval-policy-snapshots/:approvalKey/record`（同 hash 幂等、异 hash 追加 `drift_detected`）、`GET /:approvalKey`、`GET /verify`（ADMIN）；审批中心页「策略指纹」抽屉；`decideOne` 可选调用、fail-open。**OpenAPI 导出抓出并修复 DI 装配缺陷**：`ApprovalCenterModule` 补注册 `AgentApproval` / `AgentSession` 仓储（仍不 imports AgentModule，无新环）；22 例单测全绿。 |
| W11-3 会议结论结构化（候选 #9） | 迁移 319 `meeting_conclusions`；`POST /meeting-conclusions/notes/:noteId/generate`（纯规则提取，识别「决议/风险/待办/下一步」→ 回退 decisions+actionItems → 降级不编造）、`PUT`、`GET`、`POST /finalize`（`finalized=false` CAS）；`ConclusionPanel` 编辑/定稿与降级提示；12 例单测全绿；upsert 已改为带 `finalized=false` 谓词的条件 UPDATE（无整行回写）。 |
| W11-4 审计单资源受控读（候选 #7） | `GET /audit/resource/:resource/:resourceId`：按 `tasks.ownerUserId` / `project_members.role` / `employee_grant.status='active'` 归属放行，其它 resource fail-closed 仅 ADMIN；无权与不存在同形 403 固定文案、不触审计表；全局列表与导出仍 ADMIN-only；13 例单测、审计域 190 例全绿。 |
| W11-5 第 4 级浏览器真机复验 | `wave7-pages-real-stack.spec.ts` 扩至 **6/6 通过**：追加 `POST /guardrails/evaluate-structured` 前端结构化预览（真实 DOM 脱敏 JSON + `redactedKeys` + HTTP 200 一致）与全新库内置策略种子（2 条 `builtin=true`）两条用例，证据 `artifacts/verification/wave7-browser/chromium-05-*` 与 `chromium-06-*`。 |
| 共享契约收口 | `ERROR_CATALOG` 841 → **850**（+9：`APPROVAL_POLICY_SNAPSHOT_CODES` 4 + `MEETING_CONCLUSION_CODES` 5），登记表 850/850、zh/en 各 850 码；审计 310 → **316 action / 67 域**（+6 action、+3 域）；`check-enum-drift` ALLOWLIST +2；`JWT_ONLY_API_KEY_PATHS` +2；REST 地图 139 controller / 111 前缀；Atlas 271 迁移自述；OpenAPI 英文映射 +32 条、注入 **5313** 处 `x-i18n-en`，响应 schema 覆盖 **811/871（93.1%）**，`api-types.ts` 与 `docs/api-reference.md` 附录（723 路径）重生成；ADR-026 基线 49→51（2 处纯 INSERT）。 |
| 验收级别与实测 | **第 4 级浏览器真机**：6/6。**第 3 级真 PG**：271 迁移全应用；`notification-redaction-audit-real-pg.spec.ts` 3/3 真落 `audit_logs` 且 detail 无原文。**第 2 级单测**：通知 371、审批 22、会议结论 22、审计 190 例全绿；`make check` 10/10、web 全量 vitest 672/672 文件 / 5572 passed + 1 skipped；跨面守卫（审计/接口图/Atlas/条件写/enum drift/错误格式与 i18n/cron/模块环/事件目录/OpenAPI 英文注入/API 参考/sanitize parity）全绿。 |
| 已知边界 | ① 通知脱敏审计为 fire-and-forget（进程异常退出可能丢最后一条）；② W11-2/3 业务未做逐切片真 PG 进程内断言（仅迁移应用）；③ 审计单资源读面 `employee*` 走「存在任一 active grant」而非精确 resourceId 核对，detail 未逐字段脱敏；④ 浏览器为 Vite dev 产物而非生产静态构建，未覆盖执行器/LLM 链路；⑤ 规则级去抖仍为进程内内存态，多副本不共享。 |

## 本次交接（2026-12-24 · Wave 10 / R47 最小可验收闭环）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 9 (`f3c041256`) 之上叠加本轮（本地未提交）。迁移 `1790000000317` 共 1 个新建，总量 268 → **269**；真 PG `autoflow_r47_pg` 实查 269 条已应用、最新 `CreatePersonalAutomationSchedules1790000000317`。 |
| W10-1 结构化护栏 HTTP 闭环 | `POST /guardrails/evaluate-structured`（`@WriteGuard("guardrails", { scope: "authenticated" })`、`@HttpCode(200)`、`EvaluateStructuredGuardrailDto` 完整校验 + `GuardrailStructuredEvaluateResultDto` 响应 schema）委托 `GuardrailsService.evaluateStructured`；前端 `GuardrailPreview` 新增「文本 / 结构化容器」Segmented 切换（kind/方向/JSON 示例、非法 JSON 提示、`redactedKeys` 与脱敏 JSON 展示），zh/en 词条同步；真 PG `guardrails-structured-real-pg.spec.ts` 2/2 断言 env/headers/DSN 真实脱敏落库且预览不写 `guardrail_hits`。 |
| W10-2 个人自动化 `schedule` 真调度 | 迁移 317 `personal_automation_schedules`（FK CASCADE + `(enabled,nextRunAt)` 索引）；严格 5 字段 cron 解析器 + `computeNextCronRun`（自写逐字段校验 + `node-cron.validate` 兜底不可能日期，拒绝昵称/6 段/倒序越界）；每分钟 `@Cron` → `@Optional()` LeaderGate → `guardedCron` → `syncAll` 收敛计划 → `runDue` 单条 `UPDATE ... FOR UPDATE SKIP LOCKED RETURNING s.*` 原子认领（取 `result[0]` 兼容 `[rows, rowCount]` 元组），逐条 `dispatchEvent(ownerUserId, "schedule", ...)` 并写 `lastRunAt/lastStatus/lastError`；`GET /personal-automation-schedules` 与 `POST /:id/run` 本人隔离 404；48/48 单测全绿（新增 schedule 12 例）。 |
| W10-3 W9-6/7/8 真 PG 断言 | 新增 `wave9-real-pg.spec.ts` 3/3（88 处 expect）：W9-6 真插 7 条 `task_executions` 聚合落快照（successRate 42.86 / avg 400 / Top3 原因）与重复 409；W9-7 锚点复核条件写、未解决优先与健康度统计；W9-8 策略指纹幂等、漂移追加、备注与 4 条证据链。**抓出并修复 W9-6 真实生产缺陷**：`scope='all'` 时 `scopeId=null` 进 `findOne({where})` 触发 TypeORM 1.1.4 默认 `null: "throw"` 恒失败，已改为原生 `IS NOT DISTINCT FROM` 查重并升级真 PG 断言为生产 DataSource 直跑。 |
| 共享契约收口 | `ERROR_CATALOG` 837 → **841**（+4，`PERSONAL_AUTOMATION_SCHEDULE_CODES`），登记表 841/841、zh/en 各 841 码；`check-enum-drift` ALLOWLIST +1；`JWT_ONLY_API_KEY_PATHS` +1；REST 地图 +`/personal-automation-schedules`（136 controller / 108 前缀）；Atlas 269 迁移自述同步；OpenAPI 英文映射 +12 条、注入 **5268** 处 `x-i18n-en`，响应 schema 覆盖 **803/863（93.0%）**，`api-types.ts` 与 `docs/api-reference.md` 附录（716 路径）重生成；ADR-026 5 处按 `adr-026-exempt` 逐条说明理由。 |
| 验收级别与实测 | **第 3 级（真 PG 进程内）**：`guardrails-structured-real-pg.spec.ts` 2/2、`wave9-real-pg.spec.ts` 3/3，均在生产 DataSource + 真 Service 下断言实际落库副作用；269 迁移全应用。**第 2 级（单测/内存替身）**：护栏 55 例、个人自动化 48 例、质量 20 例全绿；`make check` 全绿、web 全量 vitest **672/672 文件 / 5572 passed + 1 skipped（5573）**；跨面守卫（审计/接口图/Atlas/条件写/enum drift/错误格式与 i18n/cron/模块环/事件目录/OpenAPI 英文注入/API 参考）全绿。 |
| 已知边界 | ① 定时调度多副本由 Redis `cron:leader` 门禁 + DB `SKIP LOCKED` 双保险（Redis 全不可用时多 Leader 并存但认领仍不重复）；② 规则级去抖为进程内内存态，多副本不共享；③ 认领占位与精确 `nextRunAt` 写回为两条语句，崩溃时下一拍最多补跑一次（受冷却合并）；④ 本轮第 3 级为进程内真 PG + 真 Service，未起 Nest HTTP 管道或真浏览器复验 `evaluate-structured`；⑤ 浏览器真机仍为 Vite dev 产物，未覆盖执行器/LLM 链路。 |

## 本次交接（2026-12-24 · Wave 9 / R46 P0/P1 补强、新切片与浏览器真机验收）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 8 (`6b4a0bf60`) 之上叠加本轮（本地未提交）。迁移 `1790000000314`–`0316` 共 3 个新建，总量 265 → **268**；真 PG `autoflow_r46` 实查 268 条已应用、最新 `CreateComplianceEvidence1790000000316`。 |
| P0/P1 补强（借鉴记录落地） | **W9-1 事件目录契约与启动自检**：`personal-automation-event-catalog.ts` 显式映射 `DOMAIN_EVENTS` 全部 22 个事件（4 绑定 + 18 显式 `null` 写明理由），`assertAutomationEventCatalog()` 启动 fail-closed 校验双向一致/无重复/triggerType 合法，listener 按表订阅成为唯一事实源（13 例通过）；**W9-2 护栏结构化容器 fail-closed 脱敏**：`GuardrailsService.evaluateStructured(kind, record, direction?)` + `structured-redaction.util.ts`，对 env/headers/args/DSN 敏感键全量 `[REDACTED]`、DSN 只替换密码段、复用既有 `BUILTIN_SECRET_RULES`/`BUILTIN_PII_RULES` 标签体系，有界深度/键数/字节上限（+8 例，共 35）；**W9-3 规则级去抖/冷却**：按 `(ownerUserId, rule.id)` 有界 Map（上限 10000），默认 `mention`=1000ms、`task_failed`/`approval_pending`=0ms，`triggerConfig.cooldownMs` 可覆盖 0–300000ms，不依赖 Redis、同进程生效（+9 例，service 29 + listener 13）；**W9-4 护栏脱敏信号入审计**：`AgentRuntimeService.setAuditPort` 由 `AgentModule.onModuleInit` 接线，`guardrail.tool_result_redacted` 只记 `toolName`/`action`/`policyLabels`/`hitCount`/`sessionId` 白名单，绝不记原文/excerpt（+5 例，共 10）。 |
| 3 个新企业场景切片 | **W9-6 客观运行质量汇总**（`operation-quality`，迁移 314，`/operation-quality` 4 端点 + 页面）：从 `task_executions` / `agent_tool_calls` 真表聚合快照与 30 天摘要（成功率/平均时长/Top5 失败/降级工具），空数据返 0/空结构，20/20 单测；**W9-7 文档批注锚点与未解决优先排序**（`kb-comments` 扩展，迁移 315，`/kb-comment-annotations` 3 端点 + 面板健康度条）：锚点 sha256 有效性校验、未解决优先排序与 `needsAttention`，10/10 单测；**W9-8 合规巡检策略指纹与证据链**（`compliance-checks` 扩展，迁移 316，`/compliance-evidence` 4 端点 + 证据抽屉）：canonical sha256 指纹快照、漂移检测与证据链备注，11/11 单测。 |
| 第 4 级浏览器真机验收 | **W9-5 已实际跑通**：`apps/admin-web/e2e/wave7-pages-real-stack.spec.ts` 在真 Chromium + 真 Vite dev + 真 Nest admin-api + 真 PG/Redis 下 **4/4 通过**（15.8s），真实用户路径：公告草稿→发布、护栏策略列表+密钥脱敏预览、评测集与用例创建、服务台/个人自动化页面与命令面板入口；全部断言真实 DOM + 真实 HTTP + `pageerror === []`；证据 `artifacts/verification/wave7-browser/`（10 张 PNG + 4 份 JSON，gitignored）。**真机抓出真实产品缺口并已修**：全新库 `guardrail_policies` 0 条 builtin ⇒ 补 `GuardrailsService.onModuleInit` 幂等内置策略种子（密钥脱敏 + PII 脱敏）。 |
| 共享契约收口 | `ERROR_CATALOG` 825 → **837**（+12，3 新分片），登记表 837/837、zh/en 各 837 码；审计 304 → **310 action / 64 域**（+6 action、+4 域），`audit.md` / `auditMeta` / `audit.zh` / `audit.en` / `resourceOptions` 同步；`check-enum-drift` ALLOWLIST +3；`JWT_ONLY_API_KEY_PATHS` +4；前端新路由 `/operation-quality` 与 i18n 单元 `operationQuality`（共 **90** 单元），动态键基线 +2；OpenAPI 英文映射 +55 条、注入 **5255** 处 `x-i18n-en`，响应 schema 覆盖 **800/860（93.0%）**，`api-types.ts` 与 `docs/api-reference.md` 附录（713 路径）重生成。 |
| 验收级别与实测 | **第 4 级（浏览器真机）已实测**：见 W9-5 4/4。**第 3 级（真 PG）**：268 迁移全应用。**第 2 级（单测/内存替身）**：本轮新增 76 例全绿（事件目录 13 / 护栏 8 / 冷却 9 / 脱敏审计 5 / 质量 20 / 批注 10 / 证据链 11）。`make check` **10/10**；跨面守卫（审计/接口图/Atlas/条件写/enum drift/错误格式与 i18n/cron/模块环/事件目录/OpenAPI 英文注入/API 参考）全绿。 |
| 已知边界 | ① 规则级去抖为单进程内存态，多副本不共享；② `evaluateStructured` 仅服务层入口，未接 HTTP 端点；③ 个人自动化 `schedule` 仍只存 cron 不调度；④ W9-6/7/8 业务未做逐切片真 PG 进程内断言（仅迁移应用）；⑤ 浏览器验收为 Vite dev 产物而非生产静态构建，未覆盖执行器/LLM 链路与跨用户已读回执；⑥ 内置策略种子用 `ON CONFLICT DO NOTHING`，已存在的同名管理员策略不被覆盖。 |

## 本次交接（2026-12-24 · Wave 8 / R45 接线闭环与真 PG 业务断言）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 7 (`47afb2ea3`) 之上叠加本轮接线闭环（本地未提交）。0 新迁移，迁移总量仍 **265**。 |
| 接线闭环 | ① **护栏接入 Agent Runtime**：`AgentRuntimeService.setGuardrails(port)` 在工具结果回灌前调用 `GuardrailsService.evaluateText("output", content)`；`redact` 走脱敏后文本再过既有不可信定界，`block` 以说明性文本替代原文（工具已真实执行，不伪装未执行），端口缺席/异常 fail-open；`AgentModule.onModuleInit` 经 `ModuleRef` 惰性解析，无新模块环。② **个人自动化接入领域事件**：`DOMAIN_EVENTS` 新增 `approval.decided` / `agent.approval.requested` / `kb.comment.mentioned`（连同现有 `execution.failed` 共 4 条事件触发源）；`PersonalAutomationEventsListener` 经 `DomainEventBus` 订阅，按 `tasks.ownerUserId` / `session.createdBy` / `mentionUserIds` 归属收口后调 `dispatchEvent`，`dispatchEvent` 新增 `matchesTriggerConfig` 收窄过滤，`viaRelay` 跳过、双重 fail-open。事件载荷只带标识与状态，不带评论正文/审批理由/参数预览；内部触发事件不进外部 webhook 可订阅目录。 |
| 真 PG 缺陷修复（第 3 级实测抓出） | 真 PG 断言暴露 W7-2 生产缺陷：`KbIngestScheduleService.claimDueSchedules` 把 TypeORM `Repository.query` 对 `UPDATE ... RETURNING` 返回的 `[rows, rowCount]` 元组当 `KbSourceSchedule[]` 用，导致 cron 认领推进 `nextRunAt` 却写不出运行记录；已修为取首元素并在真 PG 断言 `runDueSchedules` 真实落 `kb_source_schedule_runs` 行。另修复 `PersonalAutomationEventsListener` 的 `void dispatchEvent` 未捕获 Promise rejection（补 `safeDispatch`，避免 unhandledRejection），并把 `owner` 补进 `ApprovalDecidedEventPayload` 类型、DataSource 注入标 `@Optional()`。 |
| 验收级别与实测 | **第 3 级（真实进程内集成，真 PG + 真 TypeORM Repository + 真生产 Service）**：`wave7-real-pg（已随撤销清理删除）` 在专属库 `autoflow_r45_pg` **3/3 通过**，覆盖 Wave 7 全部 10 个切片的真实落库副作用（条件写、事务、唯一约束、聚合计数、时间线与运行记录）；不带 `DB_HOST` 时整组 skip，不污染常规单测。**第 2 级（单测/内存替身）**：新增 `personal-automation-events.listener.spec.ts` 8 例、`agent-runtime-guardrail.spec.ts` 5 例、追加 `matchesTriggerConfig` 3 例，合计 16 例全绿；受影响既有 116 例回归全绿。 |
| 参考库调研 | 在 `/Users/zou/project/opensource/notes/` 新增 4 篇借鉴记录（`内容护栏与凭据脱敏-r45.md`、`事件驱动个人自动化-r45.md`、`企业治理审计与质量度量-r45.md`、`文档协作与多端通知-r45.md`），覆盖 13 个查询角度、R2/R4/R6/R8/R9/R11/R12/R13/R14 的 18 处源码/文档定位，收敛出 9 条下一轮候选（P0 三条：审批裁决 owner 补齐[本轮已完成]、事件目录与启动自检、护栏结构化容器 fail-closed 脱敏）。主仓库新增内容 0 真名泄漏。 |
| 已知边界 | ① 个人自动化 `schedule` 仍只存 cron 不调度；② 事件触发无规则级去抖/冷却（突发失败可能产生重复 run，见借鉴记录）；③ 护栏未对结构化容器（env/headers/args/DSN）做 fail-closed 脱敏，仅串级文本；④ 真 PG 断言为第 3 级专属库，未达第 4 级浏览器真机；⑤ 新增 4 个内部领域事件未进 `SUBSCRIBABLE_EVENTS` 外部 webhook 目录（刻意隔离）。 |
