# PLAN-CLAIMS 变更日志与分轮记录归档（2026-12 迁出）

> 原文逐字保留（2026-12-29 Wave 60 迁移登记后 PLAN-CLAIMS 触达 180KB 预算上限，按文件头归档注记迁出）。

## 变更日志

- 2026-12-27：2026-10 历史对照调研批次表迁出归档 → [archive/plans/plan-claims-oss-batch-2026-10.md](plan-claims-oss-batch-2026-10.md)（保持主文件 < 180KB 体积预算，保留全部迁移时间戳分配行）。
- 2026-12-24：认领状态总表与 2026-09~10 各批次任务池迁出 → [archive/plans/plan-claims-boards-2026-11.md](plan-claims-boards-2026-11.md)（主文件 604KB → 见 git 提交）。

> **2026-11-20 及更早的 322 条记录已归档**：
> [archive/plans/plan-claims-changelog-2026-11.md](plan-claims-changelog-2026-11.md)
> （历史快照，仅供追溯）。新轮次的收口记录写入 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)；
> 本段保留最近变更，不再无限增长。

## 分轮记录

2026-11-04 及更早的分轮详细记录已归档：
[archive/plans/plan-claims-changelog-2026-11.md](plan-claims-changelog-2026-11.md)。
新的收口记录写入 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)，本文件不再累积逐轮长文。

## 迁移登记原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

| 1790000000211 | AddDigitalEmployeePhase1Tables | R282-A 切片 A（数字员工 Phase 1 表结构，ADR-047 §2 / 分步计划第 1 步）：只建表/索引/约束/触发器，**不接代码路径、不建实体**。四表 `employee_grant`（员工 × 使用者授权：capability_subset/scope_json/quota/device_binding/parent_grant_id/expiry_at/status/revoked_at，FK employee CASCADE、users(int) CASCADE、自引用 parent RESTRICT，部分唯一索引 `uq_employee_grant_active (employee_id,user_id) WHERE status='active'`）、`node`（工位节点：device_fingerprint 唯一、machine_token_hash、owner_user_id→users SET NULL、executor_id→executors SET NULL、personal/shared + corporate/personal/shared_workstation + online/offline/orphaned/revoked 三组 CHECK、`chk_node_owner_profile` 要求 personal 必有归属人）、`agent_thread`（员工 × 用户 × 锁定版本锚点：employee/user CASCADE、employee_version RESTRICT、node/session SET NULL、active/idle/closed + closed_at 配对 CHECK）、`memory`（四域记忆：scope role/team/private/task + `chk_memory_owner_by_scope` 归属键封闭（private 必带 owner_user_id 且不挂 team/thread）+ `chk_memory_sensitive_not_team`，private 部分索引 `(employee_id,owner_user_id) WHERE scope='private'`）。D-42 收窄触发器 `trg_employee_grant_narrowing`（BEFORE INSERT OR UPDATE，函数 `employee_grant_narrowing_guard`，SQLSTATE ACF42）：元素必须为字符串、capability_subset 每个 key ∈ 员工当前发布版本 `employee.current_version_id → employee_version.capability_set`（无当前版本时非空子集 fail-closed）、parent_grant_id 非空时父行须同员工且 active、子集 ⊆ 父行子集（父行子集非空时子行不允许空数组，防「空数组=E」放大）、`parent.scope_json @> NEW.scope_json`。 | 本批落盘：`CREATE TABLE IF NOT EXISTS` ×4（新表无存量、零回填）+ `CREATE INDEX IF NOT EXISTS` ×10（含 2 条部分索引）+ `CREATE OR REPLACE FUNCTION` + `DROP TRIGGER IF EXISTS`/`CREATE TRIGGER`（PG 无 CREATE TRIGGER IF NOT EXISTS）。**两处 ADR 草案偏差已在迁移头注登记**：① CHECK 不允许子查询，`chk_employee_grant_subset_array`/`chk_employee_grant_device_binding_array` 只判 `jsonb_typeof='array'`，元素字符串校验移入触发器；② ADR 的 `chk_employee_grant_scope_array` 实际判 device_binding（笔误），按字段语义改名为 `chk_employee_grant_device_binding_array`。**`memory.embedding` 本轮不落**：运行库镜像 postgres:16-alpine 实测 `pg_available_extensions` 无 `vector`（仅 pg_trgm/uuid-ossp），按 ADR §2.4 pgvector 前置条款推迟 Phase 2，加列路径（CREATE EXTENSION → ADD COLUMN vector(1536) → HNSW/IVFFlat）写进迁移头注。已知未覆盖：发布新版本收窄 capability_set 时既有 active grant 可能越岗，复核属 Phase 1 接线切片，本触发器不覆盖（头注已登记）。down 逆序 DROP TRIGGER/FUNCTION → DROP INDEX → DROP TABLE（memory → agent_thread → node → employee_grant），可重复 revert。 |
| 1790000000447 | AddInboundEmailTriggers | InboundEmailModule | Wave 57 入站认证邮件（IMAP）触发器与受限读取投递流水：新建 `inbound_email_triggers` 与 `inbound_email_deliveries` 两表（缺省关闭、SSRF 内网开关、单调 `last_seen_uid` 高水位、`sender_allowlist`/SPF-DKIM 强制与 `(trigger_id, message_id)` 幂等去重）；up/down 全 IF [NOT] EXISTS 逆序对称 |
| 1790000000455 | AddRoundtableDelegationLinks | RoundtableModule | Wave 59 圆桌决议 actionItem → 待受理委派闭环：`employee_delegations` 增可空 `roundtable_project_id`/`roundtable_room_id`/`roundtable_turn_id`/`roundtable_action_item_id` 与部分唯一约束 `uq_employee_delegations_roundtable_action_item`（项目空值按 `NULLS NOT DISTINCT` 参与幂等）；up/down 逆序对称 |

## Wave 65 变更日志原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

- 2026-12-30：Wave 65 极端链路批 2（四片）+ W-9 探针——G 桌面队列接线 + needsYou 陈旧标识（MessageQueuePanel connected/awaitingConfirmIds 生产接线；聚合返 {items,stale,lastError,lastFetchedAt,refresh}）、H 会话流鉴权流内复核（agent-stream-authz-recheck.ts，挂 15s 心跳，撤销/删除 → error 帧 AGENT_SESSION_NOT_FOUND，终态静默收尾，复核失败连续 5 次 DEPENDENCY_UNAVAILABLE）、I 群聊轮询退避 5→10→15s + seq 缺口检测与回捞（chatGroupResilience.ts）、J 草稿过期复用 VALIDATION_FAILED+params.reason=DRAFT_EXPIRED/DRAFT_INVALID + 前端「重新生成草稿」、W-9 ui-audit fixtures 22→25 页（204 例 0 err）；无新迁移；验收与未覆盖见 AGENT_HANDOFF Wave 65。

## Wave 66–67 变更日志原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

- 2026-12-30：Wave 66 可恢复性一公里（Round 80 四片）——U1 分面搜索降级结构化 degradations{kind,reason,severity,repair}（degradedKinds 保留）+ 搜索降级条可重试；U2 中台统一连接三态指示器（去抖 / 自动恢复封顶转人工 / 手动重试）；U3 桌面会话不可访问终态页 + 审批裁决失败分流自愈（失效→重拉真值，网络→可重试）；U4 员工详情页「员工的一天」入口；无新迁移；验收与未覆盖见 AGENT_HANDOFF Wave 66。
- 2026-12-30：Wave 67 跨端一致与基线归零（Round 81 五片）——V1 桌面读游标（synced.readCursor、单调 ack、未读徽标）；V2 凭据保险库只读诊断面（uncertain/blocked 可见）；V3 清 5 条基线红（listChatGroups skipGlobalToast + WorkbenchSessionRail 稳定 key）；V4 ui-audit 新页 interactions（新建群/成员抽屉/回执重放）；V5 连接指示器窄容器适配（全量 204 例 0 err / warn 18，baseline 重签）；无新迁移；验收与未覆盖见 AGENT_HANDOFF Wave 67。


## 迁移 1790000000202 登记原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

| 1790000000202 | AddBroadcastTargetIds | 审计 `optimization-2026-12-01/correctness-security.md` #3 **根治**（上一轮只做了止血）：广播执行行此前 `executorId` / `executorAddress` **双空**（一个执行行的身份列只能落一个地址，扇出目标没有落点）⇒ ① `collectRunningLiveness` 直接 `continue`，机队仍在上报 `runningExecutionIds` 也判不出活着 ⇒ 超 stale 阈值被置 `TIMEOUT`/`FAILED(stale_recovered)`，② `notifyExecutorKill(…, null, null)` 恒 no-op ⇒ **零 kill**，③ 再广播一次 ⇒ **真双跑**（首副本回调进 duplicate 分支被丢弃）；同根因第二后果：产物上传鉴权因地址空恒 403 ⇒ 广播任务永远传不了产物。本列把扇出目标落到行上：`task_executions."broadcastTargetIds" jsonb NULL` = 本次广播实际接单的 `executors.id` 数组（**稳定主键**；地址不入选——ADR-017 阶段 3 起 pull 允许同址多行，去重键恒为 id）。三处消费：sweep 活性探测按「任一目标 ONLINE 且上报含该 executionId」defer；恢复路径逐目标释放广播占坑 + `notifyExecutorKill` 扇出，retry 前要求目标已 kill/已回调/已离线；产物上传鉴权按「令牌所属执行器 ∈ 本集合」放行。 | 本批落盘：`ALTER TABLE "task_executions" ADD COLUMN IF NOT EXISTS "broadcastTargetIds" JSONB NULL`（**单条 ALTER TABLE 单列**——对称性守卫按一条语句一列抽取，逗号续写会漏判）；可空 + **零回填**（存量广播行的扇出目标派发当时就没落库，事后无从可靠还原；NULL = 未知/非广播目标，消费侧按「没有目标集合」处理，行为与本迁移前逐字节一致）。**不需要 CONCURRENTLY**（PG 11+ 的 `ADD COLUMN` 可空无默认表达式即 catalog-only、不重写表，`transaction = false` 只对 `CREATE INDEX CONCURRENTLY` 一类语句必需），按仓内普通迁移写法（先例 1790000000108）。**不建索引**：访问形态只有按主键读单行，加 GIN/BTREE 只会给每次派发一次的写面增加维护成本。down = `DROP COLUMN IF EXISTS`，回滚无需数据修补（丢的是「目标集合」这一事实，最坏退回止血语义：该行不参与 stale 自动恢复）。实体 `TaskExecution.broadcastTargetIds` 同步声明 jsonb nullable（`check-index-drift` 不适用：本列无索引）。 |

## 迁移 1790000000095 登记原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

| 1790000000095 | AddRolloutBatchClaim | R1 阶段 1 · 1-B（**重做版**，取代已作废的 1790000000094；同一缺陷 P-7 / S-7）。**为什么 094 的方案被否**：`UNIQUE ("applicationId") WHERE "rolloutState" IN ('pending','probing')` 与「一批多行」**结构性冲突**——`canaryBatchSize(N,pct)=ceil(N×pct/100)`、默认 pct=50 ⇒ N=10 时 **5 行同时 pending**，唯一索引在第 2 行就报 23505 ⇒ 多机灰度全线失效；且第 1 行已落 pending 无人回滚 ⇒ `findInFlightRolloutRows` 恒命中 ⇒ 该应用**后续所有灰度永久阻塞**。`UNIQUE (applicationId, batchId)` 同样不可行：一批 5 行**共享同一 batchId** ⇒ 第 2 行照样撞；且 batchId 是 `rollout-${Date.now()}-${rand}` 随机，两实例各建批次得到**不同**值 ⇒ 该键既不误伤又完全不生效。**本方案**：新增可空列 `rolloutBatchClaimId`（值=batchId），**只写在 owner 行**（`canaryRows[0]`），其余 canary 行保持 NULL；部分唯一索引 `UNIQUE ("applicationId") WHERE "rolloutBatchClaimId" IS NOT NULL` ⇒ 每应用至多**一个携带 claim 的行**（产品约束的真正载体），而多行 canary 完全不参与唯一性判定。⚠️ 关键机制：唯一索引在 **UPDATE 时同样做冲突检查** ⇒ 两实例抢**不同** owner 行时，第二个 UPDATE 使表出现两行 `(applicationId, claim NOT NULL)` ⇒ **必然 23505**（这是结构底线，不是应用层加锁）；抢**同一** owner 行时由 service 的 CAS（`WHERE claim IS NULL`，`affected=0` 干净落败）作快路径。**存量**：列可空、无 DEFAULT ⇒ metadata-only、**零回填**；存量全 NULL 即「无批次在推进」，语义天然正确，建索引无需去重。若曾被人工写入双 claim（本方案上线前不可能）则建索引失败、需人工介入（有意 fail-closed） | 本批落盘：ALTER TABLE ADD COLUMN（VARCHAR NULL、无 DEFAULT、metadata-only、零回填）+ CREATE UNIQUE INDEX IF NOT EXISTS（部分索引，谓词 `rolloutBatchClaimId IS NOT NULL`）/ down DROP INDEX IF EXISTS + ALTER TABLE DROP COLUMN |


## 迁移 1790000000444 / 0445 登记原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

| 1790000000444 | AddEmployeeRoundtables | EmployeeRoundtableModule | Wave 57 多数字员工结构化圆桌会议室与协作决策纪要：新建 `roundtable_rooms`、`roundtable_participants`、`roundtable_turns` 三表（支持 mention/round_robin/debate 主持模式、有界轮次、按房隔离公共讨论记录与 SHA-256 决议纪要）；up/down 全 IF [NOT] EXISTS 逆序对称 |
| 1790000000445 | AddSourceInvestigations | SourceInvestigationsModule | Wave 57 外部问题/告警源自动排查、运行中漂移对账与受控回写：新建 `source_investigation_runs` 与 `source_writeback_logs` 两表（支持 github/gitlab/jira/sentry/generic_rest 来源快照对比、漂移暂停/恢复与脱敏回写审计流水）；up/down 全 IF [NOT] EXISTS 逆序对称 |

## 迁移 1790000000201 登记原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

| 1790000000201 | AddExecutionListIndexes | 审计 `optimization-2026-12-01/api-perf.md` C7 + C2（执行域两条缺索引的读路径）：① **C7** 漏跑补偿 `hasExecutionInWindow` 的计数是 `WHERE "taskId" = $1 AND "startTime" > $2`，而此前**没有任何索引以 `(taskId, startTime)` 开头**——计划器只能走 `("taskId")` 前缀把该任务**全部历史**执行行扫一遍再回表过滤 startTime；触发画像恰是最坏一类（候选=「很久没跑的周期任务」，5 分钟 cron 跑两年 ≈ 20 万行/候选）。② **C2** 执行列表带 `taskName` 时下发 `(e.taskName ILIKE '%kw%' OR t.name ILIKE '%kw%')`，`ILIKE '%kw%'` 的前导通配让 btree 全部失效，且**全库没有 `pg_trgm`** ⇒ `CommandPalette` 每个防抖窗口一次全表（或 join 后 Hash Join + Seq Scan）。 | 本批落盘：`CREATE EXTENSION IF NOT EXISTS pg_trgm`（trusted extension，PG ≥13 库属主即可；老集群仍需超级用户）+ `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_task_executions_task_start" ON "task_executions" ("taskId", "startTime")`（列序=等值在前、范围在后；**不收窄** `WHERE "startTime" IS NOT NULL`——第二支 `startTime IS NULL AND createdAt >` 计数已由 `(taskId, createdAt DESC, id DESC)` 覆盖）+ `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_tasks_name_trgm" ON "tasks" USING gin ("name" gin_trgm_ops)`。`transaction = false` + 会话级 `SET statement_timeout = 0` / `finally RESET`（CONCURRENTLY 是单条语句，口径同 1790000000049）。down 逆序 `DROP INDEX CONCURRENTLY IF EXISTS` 两条索引，**刻意不 DROP EXTENSION pg_trgm**（可能被其它 trigram 索引 / `similarity()` 依赖）。实体 `TaskExecution` 同步声明 `@Index("idx_task_executions_task_start", ["taskId","startTime"])`（`check-index-drift` 比对）；`tasks.name` 的 trgm 索引**不在实体声明**（TypeORM 表达不了 `gin_trgm_ops`，声明成 btree 即假声明）。`task_executions.taskName` 侧 trigram 索引**本切片不建**（大表 GIN 写放大需单独评估，不把两类风险耦合进一条迁移）。 |


## 迁移 1790000000205 登记原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

| 1790000000205 | FixOfficialLogCleanupRealpath | task-10（迁移治理三连 · owner-control）：`log_cleanup` 官方模板的 `glueSource` 在 macOS 上删不掉文件。根因=路径归一不一致：0060 的内联脚本用 `fs.realpathSync(demoRoot)` 得到 `/private/var/...` 作为删除根 `deleteRoot`，而删除判定比较的 `path.resolve(targetDir, name)` 仍是词法 `/var/...`，`isInside(deleteRoot, abs)` 在 macOS 上恒 false ⇒ `params.dryRun=false` 也一个文件都不删（只打印 `refused to delete`）；同一处「拒绝对 cwd / home / / 做清理」的闸门只比词法路径，传 cwd 的 realpath 等价形态即可绕过。 | 本批落盘（**data-only，无 DDL**）：只 `UPDATE "task_templates"` 中 `key = 'log_cleanup'` 且 `"isOfficial" = true` 一行的 `config`，把 `LOG_CLEANUP_GLUE` 换成 realpath 归一版——① 新增 `realpathOr()`，`protectedDirs` / `targetDir` 两侧都按 realpath 归一后再比，堵住 cwd 等价路径绕过；② 删除分支改用 `fs.realpathSync(abs)` 做前缀判定（`realpath` 失败=列目录后被移走/替换 ⇒ 跳过不删），修复 macOS 恒拒删；③ 目录级软链越界拒绝语义**不变**（`deleteTarget` 落在 demo 目录外 ⇒ 整体 `delete skipped`），文件级软链仍被 `lstat` 跳过不跟随。不动 description / key / name / category / `updatedAt`（数据校准非用户编辑，同 0060 取舍）。幂等：SET 为固定字面量、WHERE 由 key + isOfficial 命中，重放逐字节相同，空表 0 行受影响。down = 逐字回写 0060 的旧快照（含词法 abs 的缺陷版脚本），同样按 key + isOfficial 幂等。config 字面量是 `task-template.constants.ts` 中 `LOG_CLEANUP_GLUE` 的逐字快照（不 import 应用常量，保持不可变），由 `task-template.migration.spec.ts` 的 parity 断言钉住。 |


## 迁移 1790000000096 登记原文（2026-12-30 为守 PLAN-CLAIMS 180KB 预算压缩，逐字迁出）

| 1790000000096 | AddTaskConsumedFirePointAt | A6b：显式「提前触发并消耗下一个计划点」入口的**登记载体**（产品 2026-11-03 拍板：「手动执行不算覆盖计划落点；除非给一个入口提前触发，去消耗最近 1 次 cron」）。**为什么是新列而不是复用 `lastTriggerTime`（丙方案已证伪，非倾向性否）**：该列有 **3 个写点**——`scheduler.claimTaskTrigger`（条件 UPDATE 推进触发时刻）、`task.claimDependencyTrigger`（**依赖扇出复用同列**，A1 文档点名的那条路径）、`task.rollbackDependencyClaim`（②的 CAS 回滚）；**读点 4 处**——`checkMisfiresBody` 的 gap 推导、闸 1 复核、闸 2 落点比较、`auditMissedFirePointsBody`。把**未来落点**写进去会让 `now - lastTriggerTime` 变**负** ⇒ ①`gap > threshold` 恒不成立 ⇒ **misfire 永久失明**；②`claimTaskTrigger` 的谓词 `"lastTriggerTime" IS NULL OR < :windowStart` 永不命中 ⇒ 该任务**再也无法被任何路径触发**（永久死任务）；③CAS 回滚会把它回滚到未来值 ⇒ **破坏性**，否。**为什么不是新表（乙方案）**：登记**恒为「每任务至多一条」**（重复勾选按 409 拒绝）⇒ 无历史流水/无 join/无清理策略 ⇒ 单列 + 条件 UPDATE 天然满足「至多一条 + 原子」⇒ 新表属**过度建模**。**形状**：可空、**无 DEFAULT** ⇒ metadata-only、**零回填**（存量全 NULL = 「没有未消耗登记」，语义天然正确）；`ADD COLUMN IF NOT EXISTS` 幂等；不用 CONCURRENTLY（`tasks` 非百万级表，且 CONCURRENTLY 不能在迁移事务里跑） | 本批落盘：ALTER TABLE ADD COLUMN（TIMESTAMP NULL、无 DEFAULT、metadata-only、零回填）/ down DROP COLUMN IF EXISTS |
