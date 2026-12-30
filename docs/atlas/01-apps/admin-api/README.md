# admin-api 应用总览

> 所属: docs/atlas/01-apps/admin-api · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src

## 一句话定位

admin-api 是 AutoCodeFlow 的 **NestJS 后端单体服务**：承载管理台全部 REST 接口（认证、任务、执行器、应用部署、审计、指标等），同时是执行器的回调入口（执行结果/日志/心跳上报）与 BullMQ 调度的大脑（Cron 入队 + 任务分发）。

## 技术栈与版本（摘自 apps/admin-api/package.json）

| 类别 | 依赖 | 版本 |
|---|---|---|
| 框架 | @nestjs/common、core、platform-express | ^12.7.3 |
| ORM / 数据库 | @nestjs/typeorm、typeorm、pg（PostgreSQL） | ^12.0.3 / ^1.1.4 / ^8.23.1 |
| 队列 | @nestjs/bullmq、bullmq（Redis） | ^12.0.2 / ^6.9.0 |
| Redis 客户端 | ioredis、redis | ^6.2.0 / ^6.4.0 |
| 认证 | @nestjs/jwt、@nestjs/passport、passport、passport-jwt、bcrypt | ^12.0.5 / ^12.0.2 / ^0.7.0 / ^4.0.1 / ^6.0.0 |
| 限流 | @nestjs/throttler | ^6.8.0 |
| 配置校验 | @nestjs/config、joi | ^12.1.1 / ^18.3.2 |
| 文档 | @nestjs/swagger、swagger-ui-express | ^12.1.3 / ^5.0.1 |
| 指标 | prom-client | ^15.1.3 |
| 定时任务 | @nestjs/schedule、node-cron | ^12.0.4 / ^4.6.0 |
| 安全 | helmet、compression | ^9.0.0 / ^1.8.2 |
| 其他 | minio（S3 日志对象存储，task 模块 log-storage）、nodemailer（邮件）、axios、class-validator、class-transformer | ^8.0.7 / ^10.6.8 / ^1.22.0 / ^0.15.1 / ^0.5.1 |
| 语言 | typescript | ^6.0.3 |

常用命令（apps/admin-api 下）：`npm run start:dev`（watch 启动）、`npm run build`、`npm run start:prod`（`node dist/main`）、`npm run migration:run|revert|generate`（走 `src/data-source.ts`）、`npm run typecheck`、`npm run test`、`npm run test:e2e`。

## 启动引导链

```text
main.ts
 ├─ 1. loadEnvFile(.env)          预载 .env（先于 app.module 进入 import graph，
 │                                   @Throttle 等装饰器求值期读 env 的 W-22 修复）
 ├─ 2. NestFactory.create(AppModule)
 │      app.module.ts:
 │        ConfigModule.forRoot       .env + configuration() + Joi 校验（isGlobal）
 │        ThrottlerModule            全局限流（THROTTLE_ENABLED=false 全域旁路）
 │        TypeOrmModule.forRootAsync buildTypeOrmDataSourceOptions()（含读写分离）
 │        BullModule.forRootAsync    Redis/BullMQ 连接 + job 保留策略
 │        113 个业务模块 + DomainEventModule/TracingModule（@Global）
 │        APP_GUARD 注册顺序: ThrottlerGuard → JwtAuthGuard → RolesGuard
 │        configure(): TraceIdMiddleware 挂到所有路由
 ├─ 3. 中间件/管道装配
 │      /api/executions/callback 专用 55mb json 解析；全局 1mb
 │      helmet（生产收紧 CSP）；trust proxy 仅 TRUST_PROXY=true 时开启
 │      enableCors（CORS_ALLOWED_ORIGINS 白名单，dev 默认仅 localhost）
 │      /uploads 静态目录 → createUploadAuthMiddleware（JWT 或执行器 token）
 ├─ 4. setGlobalPrefix("api")
 │      ValidationPipe(whitelist+transform+forbidNonWhitelisted)
 │      HttpExceptionFilter；Timeout → ClassSerializer → Response 拦截器
 ├─ 5. Swagger（仅非 production，挂 /api/docs）
 └─ 6. enableShutdownHooks + installShutdownForceExitGuard + listen(app.port)
```

## 全局目录结构（apps/admin-api/src）

| 目录/文件 | 职责 |
|---|---|
| `main.ts` | 引导：预载 .env、中间件装配、全局前缀/管道/过滤器/拦截器、Swagger、优雅停机 |
| `app.module.ts` | 模块装配中心：全部 env 的 Joi schema、DB/Redis/限流注册、全局 guard 注册 |
| `common/` | 跨模块横切件：decorators（`@Public()`/`@Roles()`/`@CurrentUser()`）、guards（jwt-auth、roles）、interceptors（response/timeout）、filters、middleware（trace-id、upload-auth）、services（domain-event-bus、redis-lock）、tracing（W3C `traceparent` 透传、进程内 span 与可选 OTLP/HTTP 导出）、utils |
| `config/` | `configuration.ts`（配置树唯一来源 + `buildTypeOrmDataSourceOptions`）、`env.ts`（`getEnvVar`，供装饰器求值期/迁移 CLI 读取）、`throttle-profiles.ts`（AUTH_THROTTLE/OPS_THROTTLE 限流档） |
| `migrations/` | **404 个 TypeORM 迁移（`1717473142678-InitialSchema` 起，`1790000000465-AddStructuredCancellationFields` 止；453–465 为 Wave 59–107 批（应用分享、审批中心改参、圆桌委派链接、个人自动化员工会话、会话读游标、内置应用操作、关闭操作、圆桌席位监听、群聊、员工交付回帖、群消息幂等、交付通知状态、结构化取消归因等 13 个迁移）；385–452 为 Wave 44–58 批（会话附件/文件夹、提示片段、证据包、入站触发、耐久审批、沙箱策略、预算预测、维护窗口、渠道入站路由、IM 战情室、邮件入站、自动化规则、LLM 凭据池、SOP 配方、MCP Hub、员工演进与圆桌、事故战情室、知识库观察源等 68 个迁移）；376–384 为 Wave 41–43 批（CLI 监视、桌面 IPC、审批中心路由、个人自动化、员工任免与复职、委派扇出读面、执行器灰度与 ownerNote、应用灰度批次持久化等）；372–375 为 R77 Wave 40 批：工具调用状态迁移台账 `agent_tool_call_events`、`agent_steps` 步骤成本与提示版本两列、`task_executions.dispatch_override` 一次性改派覆写（刻意不进实体）、`kb_docs` 敏感级与复审生效两列（后两者 down 为刻意 fail-closed）；371 为 R76 Wave 39 成本归因下沉：`employee_cost_event.scope` 值域扩到 `work_item \| run \| node_run \| assigned_employee`，列宽 16→32（`assigned_employee` 17 字符），down 是刻意 fail-closed；367–370 为 R75 Wave 38 员工产出账本批（367 领取回执两列；368 交付物 `employeeId` + work_item 执行归属两列；369 `ai_usage_ledger.sessionId`；370 `employee_cost_event.dedupe_key`）；363–366 为 R71 Wave 34 员工协作面批（委派链 root/depth/parent 三列、回环防护第三作用域 delegation、请示升级两列、主管代办来源 employee_decision）；362 为 R66 Wave 29 C6 发送幂等键（`agent_steps.clientMessageId` + 部分唯一索引）；361 为 Wave 24 C6 目录级本地授权（`employee_local_file_access.scope`）；352–360 为 R58 Wave 21 Agent 治理与指令批（工作区指令、工具权限规则、交付物、会话目标、溢写、只读分享、工作时段、生命周期钩子、记忆血缘）；346–351 为 R57 Wave 20 会话体验批（跨会话检索、会话自动标题、会话遥测、隔离工作树、跨会话引用、思维导图）；338–345 为 R56 Wave 19 Agent 运行内核批（上下文压缩、会话检查点、团队任务板、记忆整合、评测自动评分、全局停机闸、Token 计量、自动恢复、能力安全扫描）；337 为 R55 Wave 18 子代理并发/超时/等待聚合；322–334 为 R53 Wave 16 企业治理与员工场景批：数据保留与法律保留、LLM 网关预算上限、SCIM 目录同步、审批会签、事件订阅过滤 DSL、执行器出网策略、知识库外部分享与引用检索、服务台 SLA、事故复盘、评测候选池；320–321 为 R52 Wave 15 数字员工授权复核活动与合规巡检风险接受；318–319 为 R48 Wave 11 审批策略指纹与会议结论；317 为 R47 Wave 10 个人自动化定时计划；314–316 为 R46 Wave 9 企业场景补强：运行质量汇总快照、文档批注锚点、合规巡检策略指纹证据链；304–313 为 R44 Wave 7 企业场景第二辑：公司公告与已读回执、采集定时同步、内容安全护栏、员工评测集、换班申请、意见反馈箱、文档评论、服务台申请单、合规巡检、个人自动化；295–303 为 R43 Wave 6 企业场景批（292 已退还，不复用）：审批外出委托、班次交接、入职模板与实例、AI 回答反馈、团队提示词库、知识库网页导入来源、文档复审、隐私请求、会议纪要；281–289 为 Wave 4 企业功能批（282 预留未建文件：281 LLM 网关策略与台账、283 我的待办凭据提醒、284 运行预设、285 资产移交报告、286 会话计划卡授权、287 值守职责 charter 与运行、288 记忆重要度与状态列、289 变更账本条目）：269–280 为 Wave 3 企业功能批（273/278 预留未建文件）：凭据刷新租约与 MCP 凭据绑定、AI 配额与用量台账及 Key 池状态、Agent 定时投递、委派派发状态、值班与告警路由、IM 审批卡片、技能推荐投递与通知偏好缓冲；258–268 为 R40 企业功能批：目标/里程碑、值守运行留痕与熔断、记忆 episode/经验列、内部委派、知识库、OAuth refresh token、离职交接报告、MCP 客户端配置、A2A 回调与投递账本、员工周期汇总、审批 SLA 规则与去重账本；257 为 R39 A2A P0-4 给 `api_keys` 补调用方主体（`principalKind` varchar(16) NOT NULL DEFAULT 'user' + `agentRef` 可空 + 双值 CHECK + 部分索引，存量默认 user 零回填）；256 为 R39 技能市场 P1-1 新增 `capability_reviews` / `capability_favorites`（每人每能力唯一评价 + 个人收藏幂等键）；255 为 R39 AUTHZ P0-3 新增用户级凭据库 `user_credentials` / `credential_grants`（明文只在库内加密、逐主体主机白名单、终态撤销）；254 为 R39 AUTHZ P0-2 新增应用授权 `app_authorizations` / `app_authorization_codes`（scope 非空 CHECK + 码一次性消费）；253 为 R39 技能市场 P0-2 新增 `capability_versions`（同能力版本号唯一、发布物不可变）并给 `capabilities` 补 `publishedVersionId`；252 新增员工主动报告表；251 新增能力安装（订阅）表 `capability_installations`（部分唯一索引 `(capabilityId, scopeType, scopeId) WHERE uninstalledAt IS NULL`：重复安装幂等 + 卸载后可重装；scopeType user/project/employee；零回填）；250 新增接入客户端注册表 `app_clients`（P0-1：secret 只存 sha256 + 精确回调白名单 + `revoked` 终态）；249 新增 a2a 任务表；248 为 `capabilities` 补内容哈希列；247 补 `orchestration_node_run (state, sla_at)` 复合索引；246 新增跨 run trace 表；245 新增检查点/汇合/接管表；244 新增 run/node_run 表；243 新增图/节点/边；242 新增成本事件表；241 新增会话归档表；240 新增 P2 收尾 `work_item.budget_reservation_id` 与索引；239 新增 Phase 2 三层配额表 `employee_quota_layer`（scope user/employee/node、scope_id varchar(128)、rules jsonb object、唯一 `(scope,scope_id)`、零回填）；238 新增 P3-C `budget_allocation` 预算分配表（scope/scope_id/parent_id/period tstzrange/amount_ru/reserved/settled）；237 新增 P3-B 主管裁决 `decided_by=manager` 约束扩展；236 新增 P2-C 租约冲突 proposed 唯一索引；235 新增 P3-A 员工主管 `manager_id`/级别 `grade` 两列与两索引；234 新增 P2 资源租约 `resource_lease`（resource_key 唯一、单调 fencing_token、TTL）与 `resource_lease_counter`（跨删除单调计数）；233 新增 P2 业务对象 `business_object`（对象身份/归属/ACL/乐观锁）与工作项 `work_item`（状态机 CHECK、blocked/escalated 必须有 sla_at、dedupe_key 部分唯一索引）；232 新增员工裁决 `employee_decision` 表（会话/员工/裁决类型/原因/证据与决定人，`(session_id, created_at DESC)` 查询索引，新表零回填）；231 新增员工分身 `employee_clone` 表（人格/职责/权限画像与生命周期），并给 `agent_thread` 补 `clone_id`、给 `audit_action` 补 clone/brain/manager/owner 四列（均可空零回填，down 逆序 DROP）；230 为 `task_executions` 补触发链路 provenance 列（记录上游触发来源，可空、无回填、纯观测）；229 新增员工本地文件一次性许可及过期索引；228 将 `node.asset_ownership` 扩到 32 字符以保存 `shared_workstation`，保留已有行和 CHECK；227 为 R359 站内通知中心 v1 的 `user_notification` 表（`id/user_id→users CASCADE/kind/payload jsonb CHECK object/read_at/created_at` + `(user_id,read_at,created_at DESC)` 索引，新表零回填、down 逆序），226 为 R358 工作事实看板 v1（员工×实体（entityType+entityId）结构化事实快照 + `UNIQUE(employee_id,entity_type,entity_id)` 业务键 + `state` JSON object/64 KiB 双 CHECK + `version` 乐观锁 + `(employee_id,updated_at DESC,id DESC)` 列表索引；新表零回填，down 逆序 DROP INDEX → DROP TABLE），225 为 R355 团队记忆升格 v1 的 `memory_promotion_request` 申请表（三态决定 CHECK + pending 部分唯一索引 + 两条查询索引，新表零回填；down 逆序 DROP INDEX ×3 → DROP TABLE），224 为 R354 员工授权申请撤销 v1 的 `employee_grant_request.status` 值域扩 `cancelled`，决定 CHECK 让 cancelled 与 rejected 同形（decided_at/decided_by 非空、grant_id NULL），up 幂等、down 先把 cancelled 转 rejected 以保历史再恢复旧 CHECK，纯约束零回填；223 为 R353 员工收藏与置顶 v1 的 `employee_favorite` 表（用户×员工个人收藏 + `UNIQUE(user_id,employee_id)` 幂等键 + `(user_id,created_at DESC)` 查询索引；新表零回填），222 为 R347 员工授权申请 v1 的 `employee_grant_request` 表（员工×用户申请状态机 + 部分唯一索引 + grant 桥接；无回填），221 为 R344 员工授权生命周期 v1 的 `employee_grant.status` 值域扩展（新增 `expired` 终态 + `chk_employee_grant_revoked_ts` 允许 expired 且 `revoked_at` 非空；up 幂等、down 先把 expired 转 revoked 再恢复旧约束，纯约束零回填）；220 为 R312 全局授权盘点读面（`GET /agent/grants`）的部分 btree 索引 `(expiresAt, approvalKey)`，谓词与 active 收口逐字对齐、覆盖 `ORDER BY expiresAt ASC, approvalKey ASC`，219 为 R302 会话内「撤销会话级免审授权」历史读面的 `audit_logs` 部分表达式索引（`action=agent.session_grant.revoke` + `detail->>'sessionId'`），218 为 R298-A 会话级免授**撤销**闭环（`agent_approvals` 复用 `status='revoked'` 终态 + 补 `revokedAt`/`revokedBy` 两列，不拆撤销列族），217 为 R287-C 系统主体线程锚点（`principal_kind user\|system` + `user_id` 可空 + `chk_thread_user_by_principal` 双向约束，`employee_run` 真实路径落行、closed 会话 sweep 关闭；up 幂等、down 先清 system 行再恢复 NOT NULL），216 为 R287-B system:schedule 授权行回填（data-only、ON CONFLICT DO NOTHING），215 为 R287-B employee_grant 系统主体维度（`principal_kind`/`principal_ref` + 主体一致性 CHECK + 部分唯一索引重建），214 为节点个人归属约束修正（R286-C）：放宽 `chk_node_owner_profile`，允许 personal 节点在 orphaned/revoked 状态且 owner 为空（用户删除 FK SET NULL 的前置），**保留 personal 语义、不伪装成 shared**；down 前把 personal+NULL owner 行转为 shared 再恢复严格约束，可重复 up/down；213 为数字员工 Phase 1 会话锚点增量（R285-A 切片 3b-1）：`agent_thread` 增加 `session_capabilities jsonb NOT NULL DEFAULT '[]'::jsonb`（会话级授予 S，元素 `Capability.key`；空数组 = 无授予，求值 fail-closed → `NOT_IN_SESSION`）与 `session_resource_scope varchar(256) NULL`（global/project:<id>/resource:<type>:<id>），存量默认 []/NULL 零回填、PG 11+ 快默认不重写表；down 逆序 DROP COLUMN ×2 可重复 revert，不新增索引；212 为数字员工 Phase 1 求值审计表（ADR-047 §3.5 / plan §3.2）`audit_action`：一行 = 一次「员工能力 × 使用者」求值决策，`employee_id` → employee CASCADE、`principal_id` 主体快照原样存（`user:<id>` / `system:schedule`）、`args_hash` 只存 sha256 摘要不存参数原值、`decision` CHECK allow/ask/deny、`result_status` CHECK success/failure/rejected、`node_id`/`thread_id` 桥接列 SET NULL、`approval_id` 预留（不设 FK），三条 `(employee_id/principal_id/capability_id, created_at DESC)` 索引；211 为数字员工 Phase 1 表结构（ADR-047）：`employee_grant` / `node` / `agent_thread` / `memory` 四表 + D-42 收窄触发器（越岗 capability 写库被拒、父授权子集/资源边界只能收窄）+ D-41 隔离 CHECK（private 无主记忆写不进去）；`memory.embedding` 因运行库 `postgres:16-alpine` 无 pgvector 按 ADR §2.4 推迟 Phase 2；209 为 Phase 0 的 `employee` / `employee_version` 表、210 为 `employee_trigger` 表；205 为 data-only 修复——官方模板 `log_cleanup` 在 macOS 上因 `/var` ↔ `/private/var` 是同一目录而恒不删（`realpath(demoRoot)` 与词法 `path.resolve` 前缀永不相等），且「拒绝在 cwd/home// 上清理」的闸门可被 realpath 等价形态绕过；现两侧统一 realpath 归一，删除前对候选文件再 realpath 一次，按 key+isOfficial 幂等覆盖 config、无 DDL、down 逐字恢复 0060 快照；204 为审计 `optimization-2026-12-01/api-perf.md` R1 的 DB 侧——`app_deployments` 补 `("executorId", "applicationId")` 复合 btree（第二臂 `d."executorId" IN (…)` 无索引时两臂 hashed subplan 各整表扫一次、16000 行实测累计 21600 读行；新索引让第二臂走 `Bitmap Index Scan` + `Index Cond: executorId`；`CONCURRENTLY` + `transaction = false` + 会话级 `statement_timeout=0`，expand-only 零回填，down 只删索引；`executorId` 可空 ⇒ NULL 行占索引体积、写放大为显式取舍）；203 为审计 `optimization-2026-12-01/api-perf.md` R6 的 DB 侧——给 `audit_logs.username` 建 `gin ("username" gin_trgm_ops)`（`audit_logs` append-only 高频写；`ILIKE '%x%'` 前导通配让 btree 全失效，pg_trgm 使 **≥3 字符**的模糊串走 Bitmap Index Scan、<3 字符仍全表属预期；`CREATE EXTENSION IF NOT EXISTS pg_trgm` 幂等 + `CONCURRENTLY` + `transaction = false` + 会话级 `statement_timeout=0`，down 只删索引不删扩展；GIN 写放大是显式取舍）；202 为审计 `optimization-2026-12-01/correctness-security.md` #3 根治的执行行**广播扇出目标集合**列（`task_executions."broadcastTargetIds" jsonb NULL` = 本次广播实际接单的 `executors.id` 数组，稳定主键做去重键、地址不入选——ADR-017 阶段 3 起 pull 允许同址多行；可空 + 零回填（存量广播行的扇出目标派发当时未落库，事后无从还原，NULL = 未知/非广播目标）；`ADD COLUMN` 可空无默认表达式即 catalog-only、**不需要 CONCURRENTLY**，不建索引（只按主键读单行）；三处消费：sweep 活性探测按目标 defer、恢复路径逐目标释放广播占坑 + kill 扇出、产物上传鉴权按目标集合放行）；201 为审计 `optimization-2026-12-01/api-perf.md` 的 C7+C2 索引（`task_executions (taskId, startTime)` 供漏跑补偿计数 + `tasks.name gin_trgm_ops` 供 `ILIKE '%kw%'`；`pg_trgm` 扩展幂等创建、down 只删索引不删扩展）；111 为切片 D1 的机器验收落账列（`sop_assignments` 加 `verification_status`/`verification_session_id`/`verification_checked_at` 三列可空零回填：unverified=进流程未出结论、passed/failed/unclear=复核会话 VERDICT 落账）；110 将任务默认状态默认值改为 paused；107 为工作台 N16 的 capabilities 背书列（owner/backer/versionPin/attestation，责任分层与所有权继承）；106 为工作台 N5 的 capability_activation_log 归因列（baselineMetric/improvement/confirmed，业务结果证据）；105 为工作台 N15 的 capability_activation_log（运行时能力审计，parametersDigest 不落明文、append-only）；104 为工作台 N6 前置的 im_identities 表（IM sender→平台 user+项目角色绑定，platform+sender 唯一，verified 默认 false，配 sender 验签 + 群聊注入防护）；103 为工作台 P1 的 capabilities 表（key 唯一 + kind/visibility 索引，scope 默认 supervised+L2，ADR-040/041）；102 为 TTFV opt-in 授权闸门（新建 `telemetry_optin`：`install_id` 唯一收敛当前状态，撤销保留 `opt_in=false` 行留痕，缺授权即不采集）；101 为 TTFV 阶段2 append-only 漏斗事件表（`dedupe_key` 唯一 + `install_id + event_name` 复合索引，只存哈希与事件名）；100 将工具调用审批关联列改为可空 `varchar(128)`；98 为 ADR-038 方案 B 的广播占坑独立计数列（`integer NULL DEFAULT 0`、catalog-only 零回填、不建索引、**不进心跳白名单**——服务端事实而非执行器自述）；97 为ADR-030 ②′ 的 `executors.tokenRotationEpoch`（per-executor 令牌的**轮换纪元**：确定性派生的输入 + 条件更新 CAS 的谓词，`integer NOT NULL DEFAULT 0` metadata-only 零回填、不建索引，只在 `EXECUTOR_TOKEN_EPOCH_MODE=on` 时读写）；以下为 96 及更早：62-66 为部署模型评审 R3/R4/§4.6 与 R3 时间戳缺口收口，67 为 A1 审批闭环落库，68 为审批单补执行时刻，69 为工具调用台账补 toolCallId，70-72 为视频转 SOP 的媒体表 / 会话表 / 回合锁，73 为 `agent_tool_calls` 的 `(session_id, tool_call_id)` 部分唯一索引（GAP-5 DB 级幂等），74 为 `agent_sessions.autoResumeCount`（GAP-3 LLM 瞬态耗尽的自动续跑计数），75 为 `tasks (createdAt DESC, id DESC)`（db-2 稳定排序索引），76 为 `event_outbox` 未派发部分索引（db-3 claim 查询对齐），77 为 `agent_tool_calls (session_id, tool_call_id)` 唯一索引的 CONCURRENTLY 重建（db-5 热表 DDL 并发化），78 为 `agent_sessions.createdBy`（G4 会话发起人列，审批四眼原则的前置），79 为 `tasks.runOnUpstreamFailure`（G6 依赖失败边），80 为 `sop_clarifications` 待处理部分索引（澄清兜底扫描），81 为 `webhook_deliveries` 应用发布 webhook 投递幂等账本（SEC-3），82 为 `audit_logs (createdAt DESC, id DESC)` 的 keyset 翻页索引（db-2 残差补齐），83 为 `agent_tool_calls.stateChangedAt`（OSS 对照调研 S3-C2：状态迁移时刻可判定 + `appendStep` 终态拒绝），84 为 `execution_finalizations` 表（OSS 对照调研 S3-C5：僵尸清扫「不得覆盖更新工作」的持久化收尾证据，独立表以避开「实体列 ⊆ 执行读 DTO 声明」这条不变量），85 为 `agent_approvals` 的 `argsDigest`+`preview`（OSS 对照调研 S1-C3：审批单携带被批对象摘要，治「盲批」），86 为 `agent_sessions` 的 `contextFoldStreak`+`contextFoldLedger`（OSS 对照调研 S2-A2：折叠派生账本 + 连续不收敛熔断；挂会话行而不建新表，因为独立表不接进 `agent-session-retention` 就是永不清理的新表），87 为 `agent_approvals` 的授权范围与策略指纹列（OSS 对照调研 N3 + S1-C2：`consume()` 比对申请时的策略指纹，策略收紧后旧单 fail-closed），**88 为 `executors.taskSandbox`（OSS 对照调研 S4-C4：沙箱姿态在控制面可见）**——心跳 v9 新增可选键 `taskSandbox: '' \| 'bwrap'`，把「某台执行器到底在不在 fail-closed 沙箱里」从「只能 SSH 上机看环境变量」变成可查询事实；列可空且**不回填**，三态 `NULL = 未上报` ≠ `'' = 已上报且直跑` ≠ `'bwrap' = 已上报且沙箱`（把 NULL 读成 `''` 就退回原状——这正是本条唯一的失败模式），纯观测列、不参与派发/准入判定，也不自动开启沙箱），89 为 `agent_events`（OSS 对照调研 S7-G1：**取证型**事件日志第一阶段，只写不读；`(sessionId, seq)` 唯一 + 同批 seq 连续 + 超限整批拒；**不做** Temporal 式「重算型 replay」——其服务端根本不检测非确定性，而我们的 LLM 步骤不是确定性的），90 为 `task_executions` 的 `retryKind`+`retryUserCount`（OSS 对照调研 S7：重试预算按「用户失败 / 引擎内部抖动」分离，`maxRetry` 一个预算装两件事会让一次网络抖动烧掉用户的重试额度；两列均可空，存量 NULL = 不知道，且 NULL 时判据退化为改动前的同一表达式），91 为 `task_executions.synthetic`（OSS 对照调研 S7-G2「风险 1」：G2 为可见性合成的 CANCELLED 行**不得顶替「最新执行」**，否则会静默抑制孙节点；`areDependenciesSatisfied` 跳过 synthetic 行，但列表仍显示），93 为 `agent_events.causedBySeq`（A2 / Temporal 对照调研的「最高优先级但一直没落地」项：事件流从**扁平日志**变**因果图**——Temporal 用 `ScheduledEventId` 精确配对起因，我们此前只能靠 payload 的 `toolCallId`/`approvalKey` **猜**，那是推断不是事实；**可空 + 零回填**：存量不假装知道；**刻意不加 FK/唯一约束**（与单语句批量插入的原子性纠缠 / 保留期删除会拖死清理 cron / 一因多果不是 1:1）⇒ 改用「投影运行期断言 + 静态守卫」代替）+ `migrations.spec.ts` 守护测试（数量与首尾由 `scripts/check-atlas-counts.mjs` 守护） |
| `data-source.ts` | 仅供 migration CLI 使用的独立 DataSource（不经 NestDI，经 `getEnvVar` 读 env） |
| `modules/` | 业务模块，见下表 |
| `__tests__/`、`@types/` | 进程级 spec（如 main-env-preload.spec.ts）与类型声明 |

## 模块索引（src/modules 下全部真实模块）

| 模块 | 一句话职责 | 文档 |
|---|---|---|
| a2a | 对外 Agent 协作面：Agent Card 发现 + 入站委派任务句柄（复用既有派发，不新建引擎） | [modules/a2a.md](modules/a2a.md) |
| employee-goal | 员工长期目标与里程碑（grant 收窄、CAS 流转、进度重算；`/employee-goals`） | [modules/employee-goal.md](modules/employee-goal.md) |
| employee-delegation | 跨员工内部委派与上下文交接（五态 CAS、accept 建工作项、事件时间线；`/employee-delegations`） | [modules/employee-delegation.md](modules/employee-delegation.md) |
| employee-delivery | 员工交付物回帖与通知状态（交付物协作回复、群聊联动与通知去重；`/employee-deliveries`） | 源码 `src/modules/employee-delivery/` |
| employee-onboarding | 数字员工入职草稿助手（AI 启发式草稿、预览与应用为员工版本；`/employee-onboarding`） | 源码 `src/modules/employee-onboarding/` |
| group-chat | 员工协作群聊（群/成员/消息、唤醒回帖、读游标与转委派；`/chat-groups`） | 源码 `src/modules/group-chat/` |
| knowledge-base | 团队知识库/业务手册（SQL ACL 可见性、乐观锁、版本快照与恢复；`/kb-docs`） | [modules/knowledge-base.md](modules/knowledge-base.md) |
| mcp-client | 入站 MCP 客户端桥（Streamable HTTP、SSRF 闸、token 密文入配置、Agent 元工具桥；`/mcp-servers`） | [modules/mcp-client.md](modules/mcp-client.md) |
| employee-digest | 员工日报/周报周期汇总与订阅推送（模板化 Markdown、周期唯一幂等；`/employee-digests`） | [modules/employee-digest.md](modules/employee-digest.md) |
| approval-center | 跨源统一审批待办与批量决策（≤50 条走底层 service）+ SLA 催办规则与去重账本（`/approval-center`） | [modules/approval-center.md](modules/approval-center.md) |
| oncall | 值班表轮换/覆盖与告警分级路由、冷却去重、确认阻断与超时升级（`/oncall`） | [modules/oncall.md](modules/oncall.md) |
| approval-im | IM 审批交互卡片与 HMAC 签名防重放回调，复用统一审批中心权限与四眼（`/approval-im`） | [modules/approval-im.md](modules/approval-im.md) |
| notification-prefs | 个人通知免打扰窗口/手动免打扰与每日合并摘要缓冲（`/notification-prefs`） | [modules/notification-prefs.md](modules/notification-prefs.md) |
| skill-recommend | 团队技能推荐理由与已装技能版本升级去重提醒（`/skill-recommend`） | [modules/skill-recommend.md](modules/skill-recommend.md) |
| my-todo | 多源个人待办聚合（审批/委派/工作项/临期凭据/死信）与凭据到期每日账本去重提醒（`/me/todo`） | [modules/my-todo.md](modules/my-todo.md) |
| workbench-pins | 个人跨对象置顶快捷入口（任务/任务模板/站内页面，本人隔离、30 条上限；`/workbench-pins`） | [modules/workbench-pins.md](modules/workbench-pins.md) |
| loop-guard | A2A / 自动化回环防护：窗口计数与冷却、命中审计（`/loop-guard`） | [modules/loop-guard.md](modules/loop-guard.md) |
| data-retention | 数据保留策略与法律保留（策略 CRUD、保全阻断清理、dry-run 扫描；`/data-retention`） | [modules/data-retention.md](modules/data-retention.md) |
| cost-attribution | LLM 消耗按项目 / 团队 / 员工查询时归因、未计价覆盖率与 CSV 导出（`/cost-attribution`） | [modules/cost-attribution.md](modules/cost-attribution.md) |
| scim | SCIM 2.0 用户 / 组目录同步与令牌管理（`/scim/v2`、`/scim/admin/tokens`、`/scim`） | [modules/scim.md](modules/scim.md) |
| kb-shares | 知识库文档不可变快照外部分享（TTL / 撤销 / 恢复，公开读凭 URL token；`/kb-shares`） | [modules/kb-shares.md](modules/kb-shares.md) |
| kb-retrieval | 知识库分块、检索与带编号引用的溯源问答（`/kb-retrieval`） | [modules/kb-retrieval.md](modules/kb-retrieval.md) |
| incident-postmortems | 事故复盘、时间线 / 根因 / 护栏与行动项状态流转（`/incident-postmortems`） | [modules/incident-postmortems.md](modules/incident-postmortems.md) |
| executors | 执行器出网策略：代理、CA 与白名单主机的全局基线 / 按执行器覆写（`/executor-network-policies`） | [modules/executors.md](modules/executors.md) |
| llm-gateway | LLM 网关与模型别名（OpenAI 兼容 `/v1` 机器面、Key 白名单与配额） | [modules/llm-gateway.md](modules/llm-gateway.md) |
| memory-governance | 记忆治理（重要度评分、冲突合并、归档与恢复） | [modules/memory-governance.md](modules/memory-governance.md) |
| change-ledger | 资产变更时间线与白名单回滚（KB/配置 diff 与并发防重） | [modules/change-ledger.md](modules/change-ledger.md) |
| employee-duty | 值守职责 charter 与执行账本（周期巡检/触发、预算配额、冷却去重与 CAS；`/employee-duty`） | [modules/employee-duty.md](modules/employee-duty.md) |
| bulk-ops | 批量操作（工作项/通知/委派批量与 dryRun 预览） | [modules/bulk-ops.md](modules/bulk-ops.md) |
| run-presets | SOP 与任务模板参数化预设（schema 校验、team/private 可见性、真实派发实例化；`/run-presets`） | [modules/run-presets.md](modules/run-presets.md) |
| asset-transfer | 转岗/离职白名单资产盘点移交与接收确认原子过户（并发 CAS 防重复过户；`/asset-transfers`） | [modules/asset-transfer.md](modules/asset-transfer.md) |
| agent-plan | 会话 Plan 模式切换与计划卡授权范围 HMAC 绑定（digest TOCTOU 防护与工具执行闸门；`/agent-plan`） | [modules/agent-plan.md](modules/agent-plan.md) |
| approval-delegation | 审批人外出期间把待办委托给同事并按周期提醒受托人（时间窗重叠 409、越权 404；`/approval-delegations`） | [modules/approval-delegation.md](modules/approval-delegation.md) |
| agent-feedback | AI 回答点赞点踩与质量聚合（消息级 upsert 单行、管理面趋势与原因分布；`/agent-quality`） | [modules/agent-feedback.md](modules/agent-feedback.md) |
| search | 跨任务/SOP/员工/知识库/会话/技能/项目的全局只读搜索（权限收口与 `%` 转义；`/search`） | [modules/search.md](modules/search.md) |
| doc-review | 知识库文档负责人与复审到期看板（唯一 docId、到期提醒 cron、延后与推进；`/doc-review`） | [modules/doc-review.md](modules/doc-review.md) |
| privacy | 员工数据导出与匿名化删除（双人审批、confirm 串、5MB 上限、审计不改写；`/privacy`） | [modules/privacy.md](modules/privacy.md) |
| agent-evals | 数字员工评测集与用例、手动回归运行与加权通过率趋势（`/agent-evals`） | [modules/agent-evals.md](modules/agent-evals.md) |
| guardrails | 内容安全护栏策略（关键词/正则/PII/密钥）、测试预览、脱敏与命中记录（`/guardrails`） | [modules/guardrails.md](modules/guardrails.md) |
| compliance-checks | 合规巡检模板、运行快照、逐项结果与聚合统计（`/compliance-checks`） | [modules/compliance-checks.md](modules/compliance-checks.md) |
| personal-automations | 个人「当…则…」自动化规则、启停、手动执行与运行日志（`/personal-automations`） | [modules/personal-automations.md](modules/personal-automations.md) |
| operation-quality | 客观运行质量汇总快照与 30 天摘要（成功率 / Top5 失败与降级工具；`/operation-quality`） | [modules/operation-quality.md](modules/operation-quality.md) |
| access-review | 数字员工授权定期复核：活动快照、逐项保留/撤销与证据留痕（`/access-reviews`，仅 ADMIN） | [modules/access-review.md](modules/access-review.md) |
| auth | 登录/JWT 签发/refresh token 轮换/TOTP 2FA/会话管理 | [modules/auth.md](modules/auth.md) |
| users | 用户 CRUD、管理员种子、账号锁定计数 | [modules/users.md](modules/users.md) |
| api-keys | `acf_` 前缀限权 API Key（CI/CD 机器凭证 + 全局 guard 分支） | [modules/api-keys.md](modules/api-keys.md) |
| app-clients | 接入客户端注册表（第三方接入方：client_id + secret 哈希 + **精确**回调白名单 + `revoked` 终态；P0-1） | [modules/app-clients.md](modules/app-clients.md) |
| app-authorizations | 应用授权（OAuth 授权码 + PKCE S256 + 同意面 + 不透明令牌 `aca_` + 终态撤销；`/oauth`、`/me/authorizations`；R39 P0-2） | [modules/app-authorizations.md](modules/app-authorizations.md) |
| application | 应用（Application）、版本快照、部署（AppDeployment）与审批/灰度 | [modules/application.md](modules/application.md) |
| project | 多租户项目与项目成员角色（viewer/editor/admin） | [modules/project.md](modules/project.md) |
| audit | 审计日志（append-only 触发器 + 180 天保留） | [modules/audit.md](modules/audit.md) |
| health | 健康/就绪/存活检查（DB/Redis/队列/执行器/调度器） | [modules/health.md](modules/health.md) |
| config | 系统配置键值（system_configs）+ 配置历史与回滚 | [modules/config.md](modules/config.md) |
| metrics | Dashboard 指标查询 + Prometheus 抓取端点 + SSE 流 + execution_reports 日聚合 | [modules/metrics.md](modules/metrics.md) |
| task | 任务 CRUD/触发/执行回调（`/tasks`、`/tasks-batch`、`/executions`） | [任务模块](modules/task.md) |
| scheduler | Cron 调度器（BullMQ 入队、调度指标） | [调度模块](modules/scheduler.md) |
| executor | 执行器注册/心跳/管理（`/executors`） | [执行器模块](modules/executor.md) |
| executor-package | 执行器安装包分发（`/executor-packages`） | [executor-package.md](modules/executor-package.md) |
| artifacts | 执行产物存储/下载 + ARTIFACTS-INDEX-46 索引查询面（本地盘 `uploads/artifacts`；MinIO/S3 对象存储只用于 task 模块日志通道，见 [task 模块](modules/task.md)） | [产物模块](modules/artifacts.md) |
| notification | 通知渠道配置 + 告警入口（`/notification`、`/alerts`） | [通知模块](modules/notification.md) |
| user-notification | 站内通知收件箱（`/user-notifications`）：仅本人列表/未读数/单条与全部已读；审批结果 best-effort 送达 | [通知中心 v1 契约](../../../plan/notification-inbox-v1.md) |
| ai | AI 辅助（失败根因分析 / 排程建议 / 应用健康分析 / 视频转 SOP 草稿，OpenAI / Ollama / Qwen） | [AI 模块](modules/ai.md) |
| task-template | 任务模板（`/task-templates`） | [任务模板模块](modules/task-template.md) |
| registry | 私有 npm/PyPI 仓库代理（Verdaccio/自建 PyPI 转发） | [registry 模块](modules/registry.md) |
| event-subscriptions | 出站事件订阅（DomainEventBus → webhook） | [出站订阅模块](modules/event-subscriptions.md) |
| runtime | 任务 runtime 注册表（@Global，python/node/shell 描述层） | [runtime 模块](modules/runtime.md) |
| sop | SOP 声明式契约、版本快照、发布/指派/复核 | [SOP 模块](modules/sop.md) |
| agent | 中心 agent 会话与预算（ADR-019；`/agent`）+ 执行器侧协作入口（`/agent-collab`，独立 controller 文件挂在同目录） | [agent 模块](modules/agent.md) |
| employee | 数字员工（无人值守 Agent）：员工/版本 CRUD、发布（触发器重建）与归档、`employee_trigger` 定时触发器 | [employee 模块](modules/employee.md) |
| node | 设备/工位节点：指纹幂等注册、心跳、online/offline/orphaned/revoked 状态机（`/nodes`） | [node 模块](modules/node.md) |
| memory | 私人记忆（private 域）与团队记忆升格审批：private 读写（`/employees/:id/memories`、`/memories/:id`）；升格申请/团队读面/ADMIN 审批（`/employees/:id/memories/team`、`/employees/:id/memories/:memoryId/promote`、`/employees/:id/memory-promotions`） | [memory 模块](modules/memory.md) |
| orchestration | P4 编排图模型：图/节点/显式边 CRUD、run 与 node_run 实例、跨 run trace 只读（`/orchestration-graphs`、`/orchestration-runs`）；P4-A 只落图与实例，不执行节点 | [orchestration 模块](modules/orchestration.md) |
| capability | 能力注册表 CRUD/解析/dump（`/capabilities`） | [capability 模块](modules/capability.md) |
| workbench | 业务工作台方案卡预览/提交（`/workbench`） | [workbench 模块](modules/workbench.md) |
| im-identity | IM sender→平台 user+ProjectRole 绑定、Gateway sender 验签、群聊注入防护（`/im-identity`） | [im-identity 模块](modules/im-identity.md) |
| capability-activation | 运行时能力审计日志（append-only、参数摘要、用量统计，`/capability-activation`） | [capability-activation 模块](modules/capability-activation.md) |
| capability-installation | 安装（订阅）语义：把市场能力装到我/我的项目/我的数字员工，卸载只影响自己（`/capabilities/:key/install`、`/installations`、`/me/installations`） | [capability-installation 模块](modules/capability-installation.md) |
| capability-social | 市场评价与收藏：每人每能力一条评价（重复提交覆盖）+ 个人收藏（幂等），含全量平均分（`/capabilities/:key/reviews`、`/capabilities/:key/favorite`、`/me/favorite-capabilities`；R39 P1-1） | [modules/capability-social.md](modules/capability-social.md) |
| user-credentials | 用户级凭据库：写入即加密、读面只回掩码、逐主体主机白名单、轮换/撤销各自 version+1（`/me/credentials`；R39 P0-3） | [modules/user-credentials.md](modules/user-credentials.md) |
| agent-followups | 跨会话可操作跟进待办与有界会话自唤醒调度（`/agent-followups`） | 源码 `src/modules/agent-followups/` |
| agent-topic-bus | 内部 Agent 事件主题总线与声明式 Pub/Sub 触发器（`/agent-topic-bus`） | 源码 `src/modules/agent-topic-bus/` |
| ai-defaults-cascade | 项目→文件夹→会话级联 AI 默认参数解析与用户工作台偏好（`/ai-defaults`） | 源码 `src/modules/ai-defaults-cascade/` |
| approval-auto-policy | 条件式审批自动放行策略引擎（`/approval-auto-policy`） | 源码 `src/modules/approval-auto-policy/` |
| approval-escalation | 审批 SLA 分级升级与自动催办引擎（`/approval-escalation`） | 源码 `src/modules/approval-escalation/` |
| automation-rules | 声明式事件规则自动化与告警风暴抑制引擎（`/automation-rules`） | 源码 `src/modules/automation-rules/` |
| briefing-schedules | 定时主动运维简报与订阅投递引擎（`/briefing-schedules`） | 源码 `src/modules/briefing-schedules/` |
| capability-gap-radar | 员工能力/技能缺口雷达与能力转技能晋升（`/capability-gap-radar`） | 源码 `src/modules/capability-gap-radar/` |
| change-impact | 统一变更爆炸半径模拟器（`/governance/change-impact`，仅 ADMIN） | 源码 `src/modules/change-impact/` |
| delivery-diagnostics | 统一出站投递诊断与重放 API（`/delivery-diagnostics`） | 源码 `src/modules/delivery-diagnostics/` |
| employee-evolution | 数字员工受控自进化提案与反思显著性（`/employees/:employeeId/evolution-proposals`） | 源码 `src/modules/employee-evolution/` |
| employee-roundtable | 多员工结构化圆桌与协同决策室（`/roundtables`） | 源码 `src/modules/employee-roundtable/` |
| employee-shadow | 数字员工入职灰度影子演练与差异比对（`/employees/:employeeId/shadow-campaigns`） | 源码 `src/modules/employee-shadow/` |
| env-promotion | 可审计跨环境配置晋升（`/env-promotion`，仅 ADMIN） | 源码 `src/modules/env-promotion/` |
| evidence-packs | 企业合规与离职交接证据包归档导出（`/evidence-packs`，仅 ADMIN） | 源码 `src/modules/evidence-packs/` |
| im-warroom | IM War-Room 通道防抖缓冲、线程关联与交互式审批卡片（`/im-warroom`） | 源码 `src/modules/im-warroom/` |
| inbound-email | 入站认证邮件（IMAP）触发器与受限读取接入（`/inbound-email-triggers`） | 源码 `src/modules/inbound-email/` |
| inbound-triggers | 入站触发规则、源适配与投递重放（`/inbound-triggers`） | 源码 `src/modules/inbound-triggers/` |
| incident-war-room | Incident War-Room 与自动复盘（`/incident-war-room`） | 源码 `src/modules/incident-war-room/` |
| kb-watch | 知识库新鲜度雷达与近似重复分块检测（`/kb-watch`） | 源码 `src/modules/kb-watch/` |
| maintenance-windows | 企业维护窗口与发布冻结日历（`/maintenance-windows`） | 源码 `src/modules/maintenance-windows/` |
| mcp-hub | 受控虚拟 MCP Hub 网关（`/mcp-hub`） | 源码 `src/modules/mcp-hub/` |
| model-presets | 受治理虚拟模型预设与角色/项目/SCIM 组模型访问控制（`/model-presets`） | 源码 `src/modules/model-presets/` |
| ops-briefing | 企业自动化运维运行简报只读接口（`/ops-briefing`） | 源码 `src/modules/ops-briefing/` |
| permission-rules | 声明式 Agent 权限规则可视化引擎与只读模拟器（`/permission-rules`） | 源码 `src/modules/permission-rules/` |
| policy-explain | 统一多层策略溯源诊断（`/governance/policy-explain`） | 源码 `src/modules/policy-explain/` |
| presence | 员工/会话/节点在场与运行状态只读接口（`/presence`） | 源码 `src/modules/presence/` |
| prompt-snippets | 服务端持久化企业指令片段与参数化 Playbook 库（`/prompt-snippets`） | 源码 `src/modules/prompt-snippets/` |
| quota-guardrails | 实时多作用域 AI 预算护栏与自动限流（`/quota-guardrails`） | 源码 `src/modules/quota-guardrails/` |
| runbook-packs | 企业级自动化 Runbook Pack 注册表与安全一键安装器（`/runbook-packs`） | 源码 `src/modules/runbook-packs/` |
| runtime-ops | 运行时运维诊断面（事件循环看门狗、运行时指标等）（`/runtime-ops`） | 源码 `src/modules/runtime-ops/` |
| sandbox-policy | 沙箱姿态策略化与执行器沙箱审计回传面（`/sandbox-policies`） | 源码 `src/modules/sandbox-policy/` |
| saved-views | 服务端持久化筛选视图与步骤级证据标签（`/saved-views`） | 源码 `src/modules/saved-views/` |
| session-workspace | 工作台实时会话画布与置顶产物（`/agent/sessions/:sessionId/workspace-items`） | 源码 `src/modules/session-workspace/` |
| shift-handover | 一键值班交接单（Shift Handover Dossier）（`/shift-handover`） | 源码 `src/modules/shift-handover/` |
| source-investigations | 外部工单/告警源自动排查与运行中漂移对账（`/source-investigations`） | 源码 `src/modules/source-investigations/` |
| webhook-outbox | 出站 Webhook 可靠性 Outbox、熔断与投递 SLO（`/webhook-outbox`） | 源码 `src/modules/webhook-outbox/` |

## 运行要素

- **端口**：`PORT`（Joi 校验，默认 `3105`），configuration.ts `app.port`。
- **全局前缀**：`api`（`app.setGlobalPrefix("api")`），所有 controller 路由实际路径为 `/api/<prefix>`。
- **Swagger**：仅非 production 暴露在 `/api/docs`。
- **响应包装**：全局 `ResponseInterceptor` 输出 `{code, message, data}`；异常由 `HttpExceptionFilter` 统一格式（见 main.ts Swagger 描述块）。
- **鉴权**：全局 `JwtAuthGuard`（`@Public()` 豁免）+ `RolesGuard`（`@Roles(...)` 按需启用）；Bearer `acf_` 前缀走 API Key 分支，见 [modules/api-keys.md](modules/api-keys.md)。
- **限流**：全局 60/min（`THROTTLE_LIMIT`），auth 严格档 10/min、干预写面中档 30/min（`src/config/throttle-profiles.ts`）。
- **追踪**：`TraceIdMiddleware` 负责请求标识，span 追踪默认关闭。仅设置 `OTEL_ENABLED=true` 时，`admin-api` 将 span 写入进程内 `[trace]` 日志；再配置 `OTEL_EXPORTER_OTLP_ENDPOINT`，才会通过 OTLP/HTTP 批量导出采样的 span。执行器透传 `traceparent` 不代表它也在导出 span。配置与采样见[可观测性指南 §6.2](../../../observability/README.md)。

## 相关文档

- 产品全景：[../../00-overview/01-product-overview.md](../../00-overview/01-product-overview.md)
- 总体架构：[../../00-overview/02-system-architecture.md](../../00-overview/02-system-architecture.md)
- 认证与信任链：[../../04-flows/security-model.md](../../04-flows/security-model.md)
- 任务全链路：[../../04-flows/task-lifecycle.md](../../04-flows/task-lifecycle.md)
- 执行器回调：[../../04-flows/execution-callback.md](../../04-flows/execution-callback.md)
- 新增后端模块流程：[../../08-workflows/add-new-api-module.md](../../08-workflows/add-new-api-module.md)
- 数据层实体拆解：[../../03-data/README.md](../../03-data/README.md)
