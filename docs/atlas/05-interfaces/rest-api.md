# REST 接口地图
> 所属: docs/atlas/05-interfaces · 最后核对: 2026-12-29 · 对应代码: apps/admin-api/src/modules/*（**302** 个 controller 文件，**252** 个路由前缀）
>
> 路由前缀由 `scripts/check-interface-maps.mjs` 守护：源码里每个 `@Controller("<前缀>")` 都必须在本页出现，缺一即红。
> 本页是**地图**不是全量清单（全量操作与路径见 [docs/api-reference.md](../../api-reference.md) 附录），但「整个域缺失」属于漂移。

## 怎么调

- Base URL：`http://localhost:3105/api`（容器内服务名 `http://admin-api:3105/api`）。
- 需要认证的端点：`Authorization: Bearer <access_token|acf_…|executor_token>`；个别机器端点支持 `?token=` 兜底（如 `/executors/install.sh`、`artifact` 下载）。
- 全量字段级契约看 `apps/admin-api/openapi.json`；语义与限流细节看 `docs/api-reference.md`；各模块 DTO 细节进 [admin-api/modules/](../01-apps/admin-api/README.md) 单篇。
- 表中「鉴权」列：`公开`=@Public（多数仍需 executor token，见备注）；`JWT`=登录用户；`JWT+ADMIN`=另过 RolesGuard。

## Health（公开）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 全量健康检查（DB/Redis/队列/执行器/调度器） |
| GET | `/health/live` `·ready` `·services` `·metrics` | liveness / readiness / 服务明细 / 关键指标 |

## Auth（[auth 模块](../01-apps/admin-api/modules/auth.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/auth/login` | 公开 | 登录；TOTP 启用者返回 `totpRequired:true` 走两步 |
| POST | `/auth/totp/verify` | 公开 | TOTP 第二步签发 token |
| POST | `/auth/refresh` | 公开 | 刷新 access token（原子轮换） |
| POST | `/auth/logout` | JWT | 吊销我的全部 refresh token |
| GET | `/auth/profile` | JWT | 当前用户信息 |
| POST | `/auth/totp/setup·enable·disable` | JWT | TOTP 绑定/激活/关闭 |
| GET/DELETE | `/auth/sessions(/:id)` | JWT | 会话列表/吊销；`POST sessions/revoke-others` 吊销其余 |

## Users / Projects / API Keys（RBAC 面）

- `/users`：`POST`(ADMIN)、`GET` 列表(ADMIN)、`GET/PATCH /users/:id`、`DELETE /users/:id`(ADMIN)、`POST /users/:id/offboard`(ADMIN，离职处理：停用账号 + 撤销员工授权 + personal 节点脱管 + 关闭在途线程，响应逐项计数)、`POST /users/import`(ADMIN，批量导入 ≤50 行 `username,email`；同批/库内重复 409 `USER_IMPORT_CONFLICT` 整批回滚；201 响应含一次性 16 位初始口令，`Cache-Control: no-store`)。
- `/projects`：CRUD + `GET/POST /:id/members`、`PATCH/DELETE /:id/members/:userId`（写面 ADMIN/Owner）、`GET /projects/me/roles`。
- `/api-keys`：`GET/POST`、`DELETE /:id`、`POST /:id/revoke`、`POST /:id/rotate`（轮换，ADMIN）、`PATCH /:id/limit`（spendLimit，ADMIN，仅 trigger scope）、`PATCH /:id/principal`（改写调用方主体 `principalKind`/`agentRef`，ADMIN，幂等赋值语义）（JWT；创建时可带 `principalKind`: user/system/agent + `agentRef`，见 [api-keys 模块](../01-apps/admin-api/modules/api-keys.md)）。

## Tasks（核心域，[task 模块](../01-apps/admin-api/modules/task.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/tasks` | JWT | 创建任务（内联 glue / gitRepo / 应用任务） |
| GET | `/tasks` | JWT | 分页列表（status/name 过滤） |
| POST | `/tasks/batch/trigger·pause·resume·delete` | JWT | 批量操作（另有前缀 `/tasks-batch/*` 同语义旧路由） |
| GET | `/tasks/executions/all` | JWT | 跨任务执行列表 |
| GET | `/tasks/executions/:execId(/logs)` | JWT | 全局定位执行详情/日志 |
| GET | `/tasks/scheduler/stats` | JWT | 调度器统计 |
| GET | `/tasks/:id` `·stats` `·versions` | JWT | 详情/执行统计/版本历史 |
| PATCH/DELETE | `/tasks/:id` | JWT | 更新（executorId 钉扎）/删除（强杀运行中执行） |
| PUT | `/tasks/:id/glue` | JWT | 更新内联 glue 脚本 |
| POST | `/tasks/:id/trigger` | JWT | 手动触发（限流 30/min 中档） |
| GET | `/tasks/:id/executions(/:execId)` | JWT | 任务作用域执行列表/详情 |
| GET | `/tasks/:id/executions/:execId/report·logs` | JWT | 报告/日志（行分页） |
| **GET** | **`/tasks/:id/executions/:execId/logs/stream`** | JWT | **日志 SSE 流（见下节）** |
| POST | `/tasks/:id/executions/:execId/analyze·kill` | JWT | AI 分析/强杀 |
| POST | `/tasks/:id/pause·resume·rollback` | JWT | 暂停/恢复/回滚配置 |
| POST | `/tasks/dag/trigger-roots` | JWT | 按 DAG 子图只触发根节点（注入 `_dagRunId`，下游由依赖扇出） |
| POST | `/tasks/:id/versions/:versionId/rollback` | JWT | 版本回滚 |
| GET | `/tasks/:id/versions/:v1/compare/:v2` | JWT | 版本 diff |
| POST | `/tasks/:id/suggest-schedule` | JWT | AI 建议 cron |

## 执行回调与产物（执行器面）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/executions/callback` | 公开+token | 执行结果/日志回调，批量 ≤100；接受共享 token 或 per-execution `v1.` token（[回调流程](../04-flows/execution-callback.md)） |
| PUT | `/executions/:execId/artifacts/:name` | 公开+token | 执行产物直传（MinIO/S3） |
| GET | `/tasks/executions/:execId/artifacts(/:name)` | JWT | 产物列表/下载 |

## Executors / Executor Packages

- `/executors`：`POST register`、`POST heartbeat`、`POST token`、`POST offline`（公开，token 鉴权，[注册流程](../04-flows/executor-registration.md)）；`GET install.sh`、`GET artifact/executor-node.tar.gz`（公开，共享 token，**仅** `Authorization: Bearer`——SEC-2 起 `?token=` 查询串默认拒绝，过渡需 `EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT=true`）；`GET install-cmd`（JWT，生成一键安装命令）；`GET` 列表/`groups`/`tags`（JWT）；`GET/PATCH/DELETE /:id`、`POST /:id/reload-config·rotate-token·set-offline`、`GET /:id/executions·metrics`（JWT，rotate 需 ADMIN）。
- `/executor-packages`：类级 `JwtAuthGuard+RolesGuard` 全 ADMIN；`POST`（上传 ≤500MB）、`GET` 列表/`latest`/`:id`、`PATCH :id`、`DELETE :id`、`PATCH :id/deprecate·activate`、`POST :id/push`；例外：`GET /:id/download` 与 `POST /push-result` 为 @Public（执行器/机器回调面，token）。

## Applications / Deployments（[application 模块](../01-apps/admin-api/modules/application.md)）

- `/applications`：CRUD、`GET :id/versions·releases`、`POST :id/upgrade-all·sync-tasks·analyze·rollback/:deploymentId`（JWT）；`POST upload`（应用包 ≤200MB）；`POST webhook`（@Public，CI 机器回调，`ALERT_WEBHOOK_SECRET` 同族语义）。
- `/app-deployments`：`GET` 列表/`:id`、`POST applications/:appId/deploy`、`POST :id/upgrade·stop`、`GET approvals/pending`、`POST :id/approval/approve·reject·cancel`（JWT；DEP-04 第二人审批，[审批流](../04-flows/approval-flow.md)）；`POST heartbeat`（@Public，部署实例心跳）。

## 接入客户端（app-clients，[app-clients 模块](../01-apps/admin-api/modules/app-clients.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/app-clients` | JWT+ADMIN | 分页列表（name/status 过滤） |
| POST | `/app-clients` | JWT+ADMIN | 注册接入客户端；明文 `client_secret` **只在这一次响应里出现** |
| GET | `/app-clients/:id` | JWT+ADMIN | 详情（不含 secretHash 与明文） |
| PATCH | `/app-clients/:id/redirect-uris` | JWT+ADMIN | 整份替换回调白名单（规范化 + 精确匹配，拒通配/非 https/重复） |
| POST | `/app-clients/:id/revoke` | JWT+ADMIN | 撤销（终态）；之后改白名单 409、校验恒 false |

## OAuth 2.0 应用授权（app-authorizations，[app-authorizations 模块](../01-apps/admin-api/modules/app-authorizations.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/oauth/authorize` | JWT | 同意页读面（应用名 + 中文可解释范围 + 风险提示）；未注册词 / 空 scope 整请求 400 `OAUTH_SCOPE_DENIED` |
| POST | `/oauth/authorize` | JWT | 用户允许 / 拒绝 → 一次性授权码（只存 sha256；`redirect_uri` 逐字节比对） |
| POST | `/oauth/token` | 公开（client 凭据 + PKCE S256） | 码换令牌：不透明 `aca_` 串、900 秒、**不发 refresh**；码不存在 / 已用 / 过期 / 校验不匹配共用 `OAUTH_INVALID_GRANT` |
| POST | `/oauth/revoke` | 公开（client 凭据） | 撤销发往该客户端的授权（幂等） |
| GET | `/me/authorizations` | JWT | 「我在授权谁」（API Key 面不可达：`API_KEY_JWT_ONLY_SURFACE`） |
| DELETE | `/me/authorizations/:id` | JWT | 撤销一条授权（终态）；之后换令牌即 `OAUTH_AUTHORIZATION_REVOKED` |

校验失败一律只回 JSON 错误体，**不 302 回 `redirect_uri`**：OAuth 面上「失败就回跳」是开放重定向的经典入口。

## 用户级凭据库（user-credentials，[user-credentials 模块](../01-apps/admin-api/modules/user-credentials.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/me/credentials` | JWT | 新建：写入即加密（`enc:v1:` 信封），响应只回掩码；同 provider 下 `label` 唯一 |
| GET | `/me/credentials` | JWT | 列出我的凭据（掩码 + 版本 / 刷新状态 / 到期 / 最近使用） |
| POST | `/me/credentials/:id/rotate` | JWT | 轮换（`version+1`、`refreshState` 回 `none`，派生票据随之失效） |
| POST | `/me/credentials/:id/revoke` | JWT | 撤销（终态，重复撤销幂等 204） |
| POST | `/me/credentials/:id/grants` | JWT | 授给某个主体（逐主体主机白名单 `host[:port]` / `http(s)://host[:port]`，任一项不合格整请求拒） |
| DELETE | `/me/credentials/:id/grants/:grantId` | JWT | 收回一条授权 |

越权口径：不存在 / 非本人 / 已撤销**同形**（`RELATED_RESOURCE_NOT_FOUND`），不把「存在但你没权限」泄露成一次枚举。

## A2A 对外协作面（[a2a 模块](../01-apps/admin-api/modules/a2a.md)｜[协议页](a2a-protocol.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/.well-known/agent-card.json`（别名 `/a2a/agent-card.json`） | 公开 | Agent Card 发现（协议版本 / 操作 / 鉴权方式 / 八态词表 / 错误语义） |
| GET | `/a2a/agents/:employeeId/card` | token | 单个员工的能力卡（只列 E∩G 的 `Capability.key + label`） |
| POST | `/a2a/tasks` | token（`a2a:task:create`） | 受理委派，202 + 任务句柄；同键同体重放、同键异体 409 |
| GET | `/a2a/tasks/:taskId` | token（`a2a:task:read`） | 查句柄状态（八态由 work_item/会话派生） |
| POST | `/a2a/tasks/:taskId/cancel` | token（`a2a:task:cancel`） | 取消（复用 `requestAbort`） |

## Employees（数字员工，[employee 模块](../01-apps/admin-api/modules/employee.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET/POST | `/employees` | JWT / JWT+ADMIN | 列表（projectId/status 过滤 + 分页）/ 创建员工 |
| GET/PATCH | `/employees/:id` | JWT / JWT+ADMIN | 详情（含当前版本快照）/ 更新（改名、岗位、头像） |
| POST | `/employees/:id/archive` | JWT+ADMIN | 归档员工（归档后不可再创建/发布版本） |
| GET/POST | `/employees/:id/versions` | JWT / JWT+ADMIN | 版本列表（版本号倒序）/ 创建草稿版本（version 自增 +1） |
| GET/PATCH | `/employees/:id/versions/:vid` | JWT / JWT+ADMIN | 版本详情 / 更新草稿（仅 draft 可改） |
| POST | `/employees/:id/versions/:vid/publish` | JWT+ADMIN | 发布版本（旧 published 置 deprecated；active grant 能力未被新版本覆盖时 409 `EMPLOYEE_GRANT_PUBLISH_BLOCKED`） |
| GET/POST | `/employees/:id/grants` | JWT+ADMIN | 员工授权列表 / 创建授权（DB 触发器校验收窄子集，越岗 400 `EMPLOYEE_GRANT_INVALID`） |
| POST | `/employees/:id/grants/:grantId/revoke` | JWT+ADMIN | 撤销授权（条件写，仅 active 可撤销；重复撤销 409） |
| POST | `/employees/:id/grants/batch-revoke` | JWT+ADMIN | 批量撤销授权（≤200 用户；事务内先懒失效到期行、缺失 user 400 `VALIDATION_FAILED` 零写入；同批重提幂等跳过，响应 `{revoked,skipped,revokedGrantIds,skippedUserIds}`） |
| GET | `/employees/:id/usage` | JWT+ADMIN | 员工使用情况（会话数 / 使用人数 / allow·ask·deny 决策分布 / 最近会话；`from`/`to` 窗口默认近 30 天、上限 366 天，越界 400 `VALIDATION_FAILED`；`limit` 默认 20 上限 50） |
| GET | `/employees/:id/usage/export` | JWT+ADMIN | 使用情况 CSV 导出（窗口同上，`limit` 上限 10 000；截断走 `X-Result-Truncated`/`X-Result-Limit`；写审计 `employee.usage.export`） |
| GET | `/employees/:id/triggers` | JWT+ADMIN | 员工定时计划（默认仅 `enabled=true`；`?includeDisabled=true` 返回全部含已停用行，按 `enabled DESC, nextRunAt ASC NULLS LAST, createdAt ASC`；字段 `id/kind/cronExpression/timezone/enabled/nextRunAt/lastRunAt`；无触发器 `[]`；员工不存在 404 `EMPLOYEE_NOT_FOUND`） |
| POST | `/employees/:id/triggers/:triggerId/disable` | JWT+ADMIN | 停用定时计划（200；幂等，重复停用不写审计；不改 `lastRunAt`/`nextRunAt`；trigger 不属于该员工 404 `EMPLOYEE_TRIGGER_NOT_FOUND`；审计 `employee.trigger.disable`） |
| POST | `/employees/:id/triggers/:triggerId/enable` | JWT+ADMIN | 启用定时计划（200；已启用幂等；从停用恢复时重算 `nextRunAt`，非法 cron 409 `EMPLOYEE_TRIGGER_INVALID_CRON` 零副作用；审计 `employee.trigger.enable`） |
| POST | `/employees/:id/triggers/:triggerId/run-now` | JWT+ADMIN | 立即运行一次（201；返回 `{status:"ran"\|"skipped",sessionId?}`；不推进调度拍、不改 `nextRunAt`/`lastRunAt`；skipped 也写审计 `employee.trigger.run`） |
| GET | `/employees/:id/runs` | JWT+ADMIN | 员工最近运行（只查 `agent_thread.employee_id=:id` 且 `agent_sessions.kind='employee_run'`，不串员工/`employee_chat`；`createdAt DESC`；默认 20 上限 100；行 `sessionId/threadId/status/title/triggerSource/createdAt/lastActiveAt`，信封 `{data,total,page,pageSize}`） |

## 员工工位（employee-desk，[employee-desk 契约](../../plan/employee-desk-v3.md)｜[v2 演示旅程](../../plan/employee-desk-v2.md)）

业务用户以员工身份开会话的入口（与 ADMIN 面 `/employees` 分开前缀，避免 `:id` 吞路径）。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/employee-desk` | JWT | 我的可用员工（published 员工 + published 版本 + active 授权 + `E∩G` 非空；行含 `favorite`；排序 `favorite DESC, lastActiveAt DESC NULLS LAST, name ASC`；默认 50 上限 100） |
| GET | `/employee-desk/directory` | JWT | 已发布员工目录（published 员工 + current version published；`q` 按员工名/岗位大小写不敏感子串过滤（trim 后空串=不过滤，分页/总数为过滤后）；每行 `grantState=granted\|pending\|none` + `pendingRequestId` + `favorite`；排序 `favorite DESC, name ASC`；默认 20 上限 100；只读本人 grant/申请） |
| PUT | `/employee-desk/:employeeId/favorite` | JWT | 收藏员工（幂等 `INSERT ... ON CONFLICT DO NOTHING`；员工不存在 404 `EMPLOYEE_NOT_FOUND` / 未发布 409 `EMPLOYEE_NOT_PUBLISHED`；200 `{employeeId,favorite:true}`） |
| DELETE | `/employee-desk/:employeeId/favorite` | JWT | 取消收藏（幂等；员工不存在 404 `EMPLOYEE_NOT_FOUND` / 未发布 409 `EMPLOYEE_NOT_PUBLISHED`；200 `{employeeId,favorite:false}`） |
| POST | `/employee-desk/:employeeId/access-requests` | JWT | 申请开通员工授权（`{reason? ≤500}`；未发布 409 `EMPLOYEE_NOT_PUBLISHED` / 已有 active grant 409 `EMPLOYEE_GRANT_ALREADY_ACTIVE` / 已有 pending 409 `EMPLOYEE_GRANT_REQUEST_PENDING`；成功 201 `{id,status:'pending',requestedAt}` + 审计 `employee.grant.request.create`） |
| GET | `/employee-desk/access-requests` | JWT | 我的员工授权申请列表（含 `employeeName/status/reason/requestedAt/decidedAt/decisionNote`；status 为 `pending\|approved\|rejected\|cancelled`；默认 20 上限 100） |
| POST | `/employee-desk/access-requests/:requestId/cancel` | JWT | 本人撤销待审批申请（body `{reason? ≤200}`；仅 `id+user_id+status=pending` 条件写；不存在/他人 404 `EMPLOYEE_GRANT_REQUEST_NOT_FOUND`，本人但非 pending 409 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING`；200 `{id,status:'cancelled',decidedAt}`，写 decidedBy/decisionNote、不建 grant、释放 pending 槽位；审计 `employee.grant.request.cancel`，detail 含 requestId/employeeId/userId/reason） |
| POST | `/employee-desk/:employeeId/sessions` | JWT | 以员工身份开会话（11 步闸门：发布/版本/授权/能力交集；失败按 `EMPLOYEE_NOT_PUBLISHED` 409、`EMPLOYEE_GRANT_MISSING` 403、`EMPLOYEE_NO_EFFECTIVE_CAPABILITY` 403 等码返回） |
| GET | `/employee-desk/:employeeId/sessions` | JWT | 我的该员工历史会话（不要求当前仍有 grant；默认 20 上限 100） |
| POST | `/employee-desk/local-file-access/sessions/:sessionId` | JWT | 从本人有授权的员工会话申请本地文件访问，返回五分钟有效的票据 |
| POST | `/employee-desk/local-file-access/:requestId/bind` | JWT + 设备令牌 | 同账号下的在线个人节点领取票据，返回员工名和会话 ID |
| POST | `/employee-desk/local-file-access/:requestId/decision` | JWT + 设备令牌 | 当前绑定工位批准或拒绝，事务写入员工能力审计 |
| POST | `/employee-desk/local-file-access/:requestId/answer` | JWT + 设备令牌 | 消耗已批准票据，由配置的模型回答所选文件的问题。正文和结果只在本次请求处理中使用 |
| GET | `/employee-desk/:employeeId/task-board` | JWT | 员工工作事实列表（active grant 或 ADMIN；`{data,total,page,pageSize}`，默认 20 上限 100，`updated_at DESC, id DESC`；无 grant 403 `EMPLOYEE_GRANT_MISSING`） |
| GET | `/employee-desk/:employeeId/task-board/:entityType/:entityId` | JWT | 单条工作事实（active grant 或 ADMIN；不存在 404 `TASK_BOARD_NOT_FOUND`） |
| PUT | `/employee-desk/:employeeId/task-board/:entityType/:entityId` | JWT | 新建/更新工作事实（body `{state: object ≤64KiB, expectedVersion?: int ≥0}`；不存在且 expectedVersion 省略/0 ⇒ 201 version=1，已存在则 409 `TASK_BOARD_ALREADY_EXISTS`；已存在必须 expectedVersion，条件写 0 行 ⇒ 409 `TASK_BOARD_VERSION_CONFLICT`（params `currentVersion`/`currentState`），成功 version+1/200；state 非 object/超限 400 `TASK_BOARD_INVALID_STATE`；审计 `employee.task_board.create`/`employee.task_board.update`，detail 不含 state 明文） |

## 员工主动汇报（employee-proactive，[employee 模块](../01-apps/admin-api/modules/employee.md)｜[汇报记录实体](../03-data/entities/employee-proactive-report.md)）

Phase 3「主动性与协作」的最小主动闭环：事件触发员工主动汇报，同一用户同一员工 24 小时内默认最多 1 条，用户可静音。三个端点都是**当前登录用户视角**（`@Roles(ADMIN, USER)`），不提供他人视图。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/employee-proactive/:employeeId/mute` | JWT | 我的静音开关（员工 × 用户一格；没有表态过返回 `muted=false`；员工不存在 404 `EMPLOYEE_NOT_FOUND`） |
| PUT | `/employee-proactive/:employeeId/mute` | JWT | 设置静音开关（body `{muted}`，幂等 upsert；静音后**只落记录不推送**；员工不存在 404 `EMPLOYEE_NOT_FOUND`） |
| GET | `/employee-proactive/:employeeId/reports` | JWT | 我的该员工汇报记录，**含被抑制的行**（`status` 可过滤；默认 20 / 上限 100；行含 `signal` / `reportClass` / `subjectId` / `title` / `body` / `status` / `suppressReason` / `createdAt`） |

## 员工 P2（业务对象 / 工作项 / 资源租约，[P2 任务书](../../plan/employee-business-object-lease-p2-tasks.md)）

P2 的 ADMIN-only 后端面：`business_object` 只承载对象身份、归属与 ACL；事实快照仍归 `employee_task_board`。`work_item` 状态机与 `dedupe_key` 幂等；`resource_lease` 用单调 `fencing_token` 串行化同一资源的副作用写。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST/GET | `/business-objects` | JWT+ADMIN | 创建 / 列表（objectType + externalRef 唯一；乐观锁 `version`） |
| GET/PATCH | `/business-objects/:id` | JWT+ADMIN | 详情 / 乐观锁更新（`expectedVersion` 必填，0 行 409 `BUSINESS_OBJECT_VERSION_CONFLICT`） |
| POST/GET | `/employee-work-items` | JWT+ADMIN | 创建工作项（`dedupeKey` 命中返回 200 `deduped=true`）/ 列表 |
| GET | `/employee-work-items/:id` | JWT+ADMIN | 详情 |
| POST | `/employee-work-items/:id/transition` | JWT+ADMIN | 状态迁移（非法 409 `WORK_ITEM_STATE_INVALID`；`blocked/escalated` 缺 `slaAt` 400 `WORK_ITEM_SLA_REQUIRED`） |
| POST | `/employee-resource-leases` | JWT+ADMIN | 申请租约（他人持有 409 `RESOURCE_LEASE_CONFLICT`；同 holder 续租同 token） |
| POST | `/employee-resource-leases/:id/renew` | JWT+ADMIN | 续租（token 不匹配/过期 409 `RESOURCE_LEASE_FENCED`） |
| DELETE | `/employee-resource-leases/:id` | JWT+ADMIN | 释放（header `x-fencing-token`；重复释放 204 幂等） |

## 员工 P3-C 预算（budget_allocation，[P3-C 任务书](../../plan/employee-budget-allocation-p3c-tasks.md)）

`budget_allocation` 四层预算树（employee → clone → work_item → run）：逐层预留，任一层余额不足 409 `EMPLOYEE_BUDGET_EXHAUSTED`（params.layer）。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST/GET | `/employee-budget-allocations` | JWT+ADMIN | 创建分配 / 列表（scope / scopeId / active / 分页） |
| GET | `/employee-budget-allocations/:id` | JWT+ADMIN | 预算分配详情 |
| POST | `/employee-budget-allocations/:id/reserve` | JWT+ADMIN | 逐层预留（沿 parent 链每层 reserved += amountRu） |
| POST | `/employee-budget-allocations/:id/settle` | JWT+ADMIN | 结算（本层 reserved → settled） |
| POST | `/employee-budget-allocations/:id/release` | JWT+ADMIN | 释放本层未用 reserved |

## 员工三层配额（employee-quota-layers，[Phase 2 任务书](../../plan/employee-quota-layers-p2-tasks.md)）

`employee_quota_layer` 提供 user / employee / node 三层配额配置；`startSession`
四层取最小、独立计量。本组端点 ADMIN-only。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET/PUT/DELETE | `/employee-quota-layers` | JWT+ADMIN | 列表 / upsert（省略保持、null 清除）/ 删除（scope=user/employee/node） |

## 员工会话归档（employee-session-archives）

一个 `agent_thread` 只归档一次；普通用户只能看自己的归档，ADMIN 可跨员工。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/employee-session-archives` | JWT | 归档线程（body `{threadId, summary?}`；缺省摘要确定性生成；重复 409 `EMPLOYEE_SESSION_ALREADY_ARCHIVED`） |
| GET | `/employee-session-archives` | JWT | 列表（仅本人；ADMIN 可按 `employeeId` 过滤全量，分页） |
| GET | `/employee-session-archives/:id` | JWT | 详情（owner/ADMIN；其他 404 `EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND`） |
| POST | `/employee-work-items/:id/budget-reserve` | JWT+ADMIN | 绑定预算真扣 reserved 并写成本事件 |
| POST | `/employee-work-items/:id/budget-settle` | JWT+ADMIN | 结算预算 reserved→settled 并写成本事件 |

## 成本可见（employee-cost-events，决策 D-39 读面）

`employee_cost_event` 是 reserve / settle 的只追加事实日志（迁移 242：`scope ∈ work_item|run`，
`amount_ru numeric(18,4) > 0`）。本组只有读面、无写路由：分页列表与聚合汇总各一条 GET，
全部 ADMIN-only，时间窗口径与 `/employees/:id/usage` 一致（ISO 8601 或 `YYYY-MM-DD`，
缺省 `to`=现在、`from`=to−30d，跨度上限 366 天；非法值 400 `VALIDATION_FAILED`）。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/employee-cost-events` | JWT+ADMIN | 分页列表（`scope` / `scopeId` / `workItemId` / `from` / `to` / `page` / `pageSize`≤100；新的在前） |
| GET | `/employee-cost-events/summary` | JWT+ADMIN | 同一过滤条件下的聚合（`totalRu` / `count` / `byScope` / `byDay`，SQL 一次扫表；回显实际生效窗口，不接受分页参数） |

## P4 编排图（orchestration，P4-A 图模型）

P4-A 只落图定义与 run 实例，不执行节点（节点运行时属 P4-B）。写面 ADMIN，读面 JWT。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/orchestration-graphs` | JWT+ADMIN | 创建图（dedupeKey 命中原样返回既有图） |
| POST | `/orchestration-graphs/:id/nodes` | JWT+ADMIN | 追加节点（七类闭集） |
| POST | `/orchestration-graphs/:id/edges` | JWT+ADMIN | 追加显式边（成环 409 `ORCH_GRAPH_CYCLE`） |
| GET | `/orchestration-graphs/:id` | JWT | 图定义 + 节点/边读模型 |
| POST | `/orchestration-graphs/:id/runs` | JWT+ADMIN | 启动 run（幂等；仅落 root `node_run`） |
| POST | `/orchestration-runs/:id/node-runs` | JWT+ADMIN | 为非根节点建实例（幂等；只落 `state=created`，不派生 agent_run/租约/预算） |
| POST | `/orchestration-runs` | JWT+ADMIN | 兼容别名（graphId 在 body） |
| GET | `/orchestration-runs/:id` | JWT | run 状态 + 全部 node_run |
| GET | `/orchestration-runs/:id/trace` | JWT | 按 traceId 查跨 run span（P4-A 只读不写） |

## P4-B fork/join 与人工干预（orchestration）

写面 ADMIN/USER，细粒度权限在 service；不做 last-write-wins。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/orchestration/nodes/:nodeRunId/fork` | JWT | 四层快照 + 预算逐层预留 + 子分支整批创建 |
| POST | `/orchestration/nodes/:nodeRunId/report-result` | JWT | 分支结果上报：幂等 join 判定 + `merge_decision` |
| POST | `/orchestration/runs/:runId/pause` | JWT | 暂停运行：停派发，保留已提交结果与检查点 |
| POST | `/orchestration/nodes/:nodeRunId/retry` | JWT | 只重跑失败节点：新 attempt + 新 fencing token |
| POST | `/orchestration/nodes/:nodeRunId/reassign` | JWT | 改派：同/更低权限，跨级提权 409 |
| POST | `/orchestration/nodes/:nodeRunId/takeover` | JWT | 人工接管：旧 holder 被 fencing，`state=taken_over` |
| POST | `/orchestration/runs/:runId/resume` | JWT | 批量恢复：仅 paused 可恢复，全部 blocked 节点重取租约/预算后回 queued（返回 `resumedNodeRunIds`） |
| POST | `/orchestration/nodes/:nodeRunId/resume` | JWT | 恢复单个节点：路径 nodeRunId 覆盖 body，只动该节点 |
| POST | `/orchestration/nodes/:nodeRunId/cancel` | JWT | 取消节点与 fork 子树：旧 holder fencing + 释放预留 |
| POST | `/orchestration/nodes/:nodeRunId/pause` | JWT | 节点级暂停：仅该节点置 blocked（run 置 paused）+ 释放租约 |
| POST | `/orchestration/runs/:runId/cancel` | JWT | 整 run 回收：全部在途节点 cancelled + 释放租约与预算切片 |
| GET | `/orchestration/escalations/pending` | JWT | 升级待处置视图：escalated 节点列表 + 总数（含 `sla_at`、已升级时长），可按 `runId` 过滤 |
| POST | `/orchestration/nodes/:nodeRunId/escalation-disposition` | JWT | 升级处置：`takeover`（人接手）/ `cancel`（强制收口）/ `resume`（判定安全后恢复）；红档只有 ADMIN |


## P4 预算回收维护面（orchestration-sweeps）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/orchestration-sweeps/budget-reclaim` | JWT+ADMIN | 手动扫一轮孤儿预算预留/租约回收（与 cron 同一实现，参数不可覆盖） |
| POST | `/orchestration-sweeps/dispatch` | JWT+ADMIN | 手动扫一轮 queued 节点派发（与 cron 同一实现，参数不可覆盖） |

## P4-B 节点运行与检查点（orchestration-node-runs）

P4-B 只做节点状态机与检查点原子性，不接真实 LLM/执行器传输层（P4-D）。写面 ADMIN，读面 JWT。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/orchestration-node-runs/:id/claim` | JWT+ADMIN | `created→queued` 条件抢占，返回 fencing 句柄 |
| POST | `/orchestration-node-runs/:id/start` | JWT+ADMIN | 校验租约/预算后落 `employee_node`/`agent_run` + span |
| POST | `/orchestration-node-runs/:id/recover` | JWT+ADMIN | 从已提交检查点恢复；失败 fail-closed 409 |
| POST | `/orchestration-node-runs/:id/complete` | JWT+ADMIN | 终态写入 + `node.end` span（幂等） |
| POST | `/orchestration-node-runs/:id/checkpoints` | JWT+ADMIN | 提交检查点（与 node_run.checkpoint_seq 同事务） |
| GET | `/orchestration-node-runs/:id/checkpoints/latest` | JWT | 已提交最大 seq 检查点 |

## P4-D/E 闸门节点与人工/机器上报（orchestration-node-gates）

三条「等外部事实」的节点（`human_approval` / `wait_event` / `merge_decision`）不执行代码，
终态只由**处置动作**产生：审批单落 `employee_decision`，等待事实落 `agent_checkpoint`（`kind='await_approval'`），
节点在等到事实前保持 `running`（SLA 到期由 sweep 转 `escalated`）。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/orchestration-node-gates/:nodeRunId/approval` | JWT | 人工处置 `human_approval`：`allow` ⇒ succeeded / `deny` ⇒ failed；重复同向处置幂等；红档（`needs_human=true`）只有 ADMIN 能批，越权 403 零写入 |
| POST | `/orchestration-node-gates/:nodeRunId/event` | JWT+ADMIN | 上报 `wait_event` 事件：命中登记键 ⇒ succeeded 并落载荷；重复同键幂等，键不符 / 已终态 409 |
| POST | `/orchestration-node-gates/machine/:nodeRunId/event` | API Key（`acf_…`，manage 档） | 机器面（CI / 外部系统）上报同一事件；租户判定 = key 属主 == 节点属主，跨租户 403，已终态 409 |

## 员工授权申请（employee-grant-requests，[employee-grant-request 契约](../../plan/employee-grant-request-v1.md)）

ADMIN 审批面；业务用户只走 `/employee-desk/*`。申请是独立生命周期实体（`employee_grant_request`），批准后桥接并复用/创建 `employee_grant`。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/employee-grant-requests` | JWT+ADMIN | 申请队列（`status=pending\|approved\|rejected\|cancelled` 可选；join employee.name + users.username/email；`requestedAt DESC, id DESC`；默认 20 上限 100；cancelled 仍可查，但不计入 summary 的 pending） |
| GET | `/employee-grant-requests/summary` | JWT+ADMIN | 待审批数 `{pending:number}`（员工列表页角标） |
| POST | `/employee-grant-requests/:id/approve` | JWT+ADMIN | 批准（事务锁申请行；404 `EMPLOYEE_GRANT_REQUEST_NOT_FOUND` / 非 pending 409 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING` / 未发布 409 `EMPLOYEE_NOT_PUBLISHED`；复用或创建默认 active grant（subset=[]/quota={}/expiry=null），200 `{id,status:'approved',grantId,decidedAt}`） |
| POST | `/employee-grant-requests/:id/reject` | JWT+ADMIN | 拒绝（仅 pending；写 `decisionNote`，200 `{id,status:'rejected',decidedAt}`；不建 grant） |
| POST | `/employee-grant-requests/batch-approve` | JWT+ADMIN | 批量批准（body `{ids: uuid[1..50] 去重, note?: string≤500}`；按 ids 顺序逐条调用单条 approve（每条独立事务/锁/审计），可部分成功；200 `{requested,succeeded:[{id,status:'approved',grantId}],failed:[{id,errorCode}]}`，失败项原状态不变、不建 grant/审计） |
| POST | `/employee-grant-requests/batch-reject` | JWT+ADMIN | 批量拒绝（同形 body；成功项 `{id,status:'rejected'}` 无 grantId；失败项同上；不建 grant，逐条写 `employee.grant.request.reject` 审计） |

> 审批成功后（事务提交 + 审计之后）**best-effort** 写一条站内通知：approve 的 kind=`employee.grant.request.approved`、reject 的 kind=`employee.grant.request.rejected`，payload `{requestId,employeeId,grantId?,note?,decidedBy}`（grantId 仅 approve 有，note 仅提供时写入）。通知失败只 warn，不改变审批响应、grant 或审计；详见下方「站内通知收件箱」。

## 交付回流（employee-deliveries，[Wave 63 契约](../../plan/digital-employee-closeloop-v1.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/employee-deliveries` | JWT | 交付回推记录（`delegationId?` `sourceKind?` `sourceRef?` `limit?≤50`；ADMIN 全量，普通用户按委派可见性过滤） |
| POST | `/employee-deliveries` | JWT | 为已完成委派生成交付回推：`{delegationId, sourceKind, sourceRef, sourceMemberKey?, summary?, deliverableIds?}`；chat_group 来源向群内插 system/notice 消息（不唤醒）；重复请求 `duplicated=true`；审计 `employee_delivery.reply` |
| POST | `/employee-deliveries/:id/notice/replay` | JWT | 人工重放群回执（幂等）：仅 chat_group 来源且 noticeStatus ∈ {pending, failed} 可重放；已 sent 返回 `duplicated=true` 不再发第二条；并发重放由条件 UPDATE 抢占（进行中 409）；非属主 404；结果落库 sent/failed + noticeError；审计 `employee_delivery.notice_replay` |

## 一句话雇员工（employee-onboarding，[Wave 63 契约](../../plan/digital-employee-closeloop-v1.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/employee-onboarding/draft` | JWT | 自然语言岗位描述 `{description ≤2000, projectId?}` → 员工草稿卡（能力 key 来自 Capability 表；AI 不可用走确定性启发式 `source=heuristic`）；`draftId` 为 HMAC 无状态令牌（≤30 分钟） |
| POST | `/employee-onboarding/draft/:draftId/apply` | JWT | 确认草稿：`{confirmName?, acceptCapabilityKeys?}` → 创建 draft 员工 + draft 版本（不发布、不写授权申请）；返回 `{employeeId, versionId, pendingGrants}`；未知能力 key 400 零写入；审计 `employee_onboarding.apply` |

## 站内通知收件箱（user-notifications，[通知中心 v1 契约](../../plan/notification-inbox-v1.md)）

JWT 当前用户专属收件箱；归属过滤由服务端每条 WHERE 的 `user_id` 承担，URL 不接受 userId。通知是审批结果的送达副本，不是授权/审计事实源。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/user-notifications?page&pageSize` | JWT | 本人通知 `{data:[{id,kind,payload,readAt,createdAt}],total,page,pageSize}`；createdAt DESC；page 从 1 起、pageSize 默认 20 上限 100（钳制不抛 400） |
| GET | `/user-notifications/unread-count` | JWT | `{count}`（仅本人 `read_at IS NULL`） |
| POST | `/user-notifications/:id/read` | JWT | 单条标记已读（200，返回完整行含 `readAt`）；他人/不存在 id 一律 404 `NOTIFICATION_NOT_FOUND`；已读重放直接返回原 readAt，幂等零写入；非法 uuid 400 `INVALID_VALUE_FORMAT` |
| POST | `/user-notifications/read-all` | JWT | 全部标记已读（200 `{updated:number}`，只更新本人未读行，重复调用 `updated=0`） |

## Nodes（设备 / 工位节点，[node 模块](../01-apps/admin-api/modules/node.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/nodes/register` | JWT | 注册 personal 节点（设备指纹幂等；同 owner 复用并轮换设备令牌；跨 owner 409） |
| POST | `/nodes/:id/heartbeat` | JWT | 心跳（仅 owner；online/offline 可续命；非本人/非法态统一 422） |
| POST | `/nodes/:id/offline` | JWT | 主动下线（仅 owner；online→offline，offline 幂等直返；不改归属/凭据/心跳时间；非本人 422、orphaned/revoked 400；桌面端锁屏/退出调用） |
| GET | `/nodes/mine` | JWT | 当前用户的节点列表（含历史状态） |
| GET | `/nodes` | JWT+ADMIN | 全部节点列表 |
| POST | `/nodes/:id/orphaned` | JWT+ADMIN | 标记 orphaned（停止派发新任务） |
| POST | `/nodes/:id/revoke` | JWT+ADMIN | 吊销节点（revoked 不可恢复） |
| POST | `/nodes/:id/executor` | JWT+ADMIN | 把 personal 节点绑定到一台执行器（P2/C4：同一执行器只能绑一个节点；审计 `node.executor.bind`） |
| DELETE | `/nodes/:id/executor` | JWT+ADMIN | 解绑执行器（幂等；审计 `node.executor.unbind`） |

## Memories（私人记忆 / 团队记忆升格，[memory 模块](../01-apps/admin-api/modules/memory.md)）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/employees/:id/memories` | JWT | 当前用户在某员工下的私人记忆（可选 `q` 搜索、`page/pageSize`） |
| POST | `/employees/:id/memories` | JWT | 写一条仅当前用户可见的私人记忆（owner 由 JWT 注入，DTO 不接受） |
| DELETE | `/memories/:id` | JWT | 删除自己的私人记忆（非本人统一 404，不泄露存在性） |
| GET | `/employees/:id/memories/team` | JWT + 该员工 active grant 或 ADMIN | 团队记忆（`scope=team`）分页列表；无授权 403 `EMPLOYEE_GRANT_MISSING` |
| POST | `/employees/:id/memories/:memoryId/promote` | JWT | 本人 private 记忆申请升格（body `reason?` ≤500）；sensitive/重复 pending 409 |
| GET | `/employees/:id/memory-promotions` | JWT+ADMIN | 升格申请队列（`status=pending\|approved\|rejected` 过滤、分页 20/100） |
| POST | `/employees/:id/memory-promotions/:requestId/approve` | JWT+ADMIN | 批准：锁申请行、生成团队记忆行、回填批准人（body `decisionNote?`） |
| POST | `/employees/:id/memory-promotions/:requestId/reject` | JWT+ADMIN | 拒绝：只写决定列，不生成团队记忆（body `decisionNote?`） |

## Metrics / Notification / AI / Audit / Config / Registry / Events

- `/metrics`：`GET` `·summary` `·trend` `·executors` `·failures` `·scheduler`（JWT）。
- `/notification`：`GET channels`、`PATCH channels/:key`、`POST channels/:key/test`、`POST test·send`、`GET/POST silences`、`DELETE silences/:id`（JWT）。
- `/alerts`：`POST webhook`（@Public，告警平台回调入口）。
- `/ai`：`GET/POST config`、`POST test`、`GET/PUT providers`、`DELETE providers/:id`、`PUT routes`（JWT；provider 注册表 + 按用途路由，`AI_PROVIDER` 旧键继续回落）。
- `/ai/media`：`POST` 上传录屏（JWT+ADMIN，mp4/webm/mov/m4v ≤100MB）、`GET :mediaId/:fileName` 签名直链下载（@Public，HMAC 短时签名，支持 HEAD/Range 206）。
- `/ai/sop-draft`：`POST from-video`（JWT+ADMIN，只出草稿不落库）。
- `/ai/sop-sessions`：`POST` 开会话、`GET` 本人会话列表、`GET :id`、`POST :id/turns`、`POST :id/turns/stream`（SSE）、`POST :id/saved`（JWT+ADMIN；每轮全量重发视频，回合锁防并发）。
- `/audit`：`GET`（filters 白名单）、`GET export`（JWT）。
- `/audit-actions`：`GET` 分页查询员工能力求值审计 `audit_action`（JWT+ADMIN；按 employeeId / principalId / capabilityId / decision / reasonCode / 时间闭区间过滤；只返回 argsHash 摘要，不含参数原值）。
- `/config`：`GET`、`GET :key`、`PUT`、`POST batch`、`DELETE :key`、`GET history(/:key)`、`POST history/:id/rollback`、`GET/POST executor-shared-token(/generate)`（读 JWT，写面 ADMIN，[config 模块](../01-apps/admin-api/modules/config.md)）。
- `/registry`：`GET pypi/packages`、`GET npm/packages`、`POST pypi/upload`（JWT，私服代理面）。
- `/event-subscriptions`：CRUD、`GET :id/dead-letters`、`POST :id/dead-letters/:dlId/replay`（JWT）。

## SSE 三条流（均为 `text/event-stream`，@Res() 直写、无 envelope、豁免限流）

| 流 | 路径 | 鉴权 | 语义要点 |
|---|---|---|---|
| 执行日志流 | `GET /api/tasks/:id/executions/:execId/logs/stream` | JWT | 逐行 `data:` 帧；空闲 `: ping` 保活（15s 档）；终态发 `event: done` + `data: [DONE]`；每执行有并发槽位，超限 503 |
| Dashboard 指标流 | `GET /api/metrics/stream` | JWT（或 `?access_token=`） | ~3s 推 `{summary, executors, scheduler}` 快照；空闲 ping 默认 15s（`METRICS_STREAM_*`）；全局槽位默认 32，超限 503 |
| 执行终态事件流 | `GET /api/executions/stream` | JWT（或 `?access_token=`） | 转发领域事件 `execution.completed/failed/killed`（FEAT-16）；空闲 ping 默认 30s（`EXECUTIONS_STREAM_IDLE_PING_MS`）；复用 metrics 槽位 |

三条流在反代层的存活语义（不缓冲/保活/读超时）见 [nginx-and-reverse-proxy](../06-infra/nginx-and-reverse-proxy.md)。

## 常见坑

1. `@Get(":id")` 与固定子路径的声明顺序敏感（executors 的 `install-cmd`/`install.sh` 必须在 `:id` 前），新增路由注意。
2. 上传体积：执行器包 500MB / 应用包 200MB，直连 admin-api 无 nginx 时也受框架/代理限制约束；经反代必须保留 `client_max_body_size 510m`。
3. 回调批量上限 100 条，`errorMessage` ≤4KB、`logs` ≤512KB（`CallbackItemDto`）。
4. `/uploads/packages/*` 静态下载已收口鉴权（JWT 或共享 token），旧版执行器会 401。

## Agent 会话（ADR-019 中心 agent）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/agent/sessions` | 会话列表（分页） |
| GET | `/agent/sessions/:id` | 单会话详情（含轮次） |
| POST | `/agent/sessions` | 新建会话 |
| POST | `/agent/sessions/:id/resume` | 恢复暂停的会话 |
| GET | `/agent/budget` | 当前租户的 agent 预算读数 |

## Agent 协作（执行器侧 agent-collab）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/agent-collab/poll` | 拉取指派（长轮询） |
| POST | `/agent-collab/capability` | 上报能力（模型/工具可用性） |
| POST | `/agent-collab/clarifications` | 提交澄清问题 |
| POST | `/agent-collab/assignments/:id/progress` | 汇报中间进度 |
| POST | `/agent-collab/assignments/:id/complete` | 提交完成结果 |
| POST | `/agent-collab/assignments/:id/clarifications/ack` | 确认已读澄清答复 |
| POST | `/agent-collab/llm` | 代理 LLM 调用（执行器无外部网络时） |
| GET | `/agent-collab/media/:mediaId` | 取协作文档/截图 |
| POST | `/agent-collab/assignments/:id/media` | 上传协作产物 |
| POST | `/agent-collab/assignments/:id/candidate-package` | 提交候选应用包 |

## SOP

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/sop` | SOP 列表（分页/状态过滤） |
| GET | `/sop/:id` | 详情（含版本与指派） |
| POST | `/sop` | 新建 |
| PATCH | `/sop/:id` | 更新（内容变更生成新版本） |
| POST | `/sop/:id/publish` | 发布版本 |
| POST | `/sop/:id/assign` | 指派给执行器/用户 |
| GET | `/sop/:id/versions` | 版本历史 |
| GET | `/sop/:id/assignments` | 该 SOP 的指派 |
| GET | `/sop/assignments/:assignmentId` | 单指派详情 |
| GET | `/sop/assignments/:assignmentId/media` | 指派产物列表 |
| GET | `/sop/media/:mediaId` | 取产物文件 |
| GET | `/sop/assignable-executors` | 可指派的执行器 |
| POST | `/sop/assignments/:assignmentId/clarifications/:clarificationId/reply` | 回复澄清（审计 `sop.reply`） |

## Mutex 组

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/mutex-groups` | 列表 |
| POST | `/mutex-groups` | 新建 |
| PUT | `/mutex-groups/:id` | 更新（列级补丁，ADR-026） |
| DELETE | `/mutex-groups/:id` | 删除 |

## 任务模板

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/task-templates` | 模板列表 |
| GET | `/task-templates/:id` | 模板详情 |
| POST | `/task-templates` | 新建模板 |
| POST | `/task-templates/:id/instantiate` | 按模板建任务 |
| DELETE | `/task-templates/:id` | 删除模板 |

## OIDC（SSO，ADR-014）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/auth/oidc/status` | 是否启用 + 提供商元信息 |
| GET | `/auth/oidc/login` | 跳转 IdP |
| GET | `/auth/oidc/callback` | IdP 回调（换发本平台 token） |

## 任务事件回调（webhook 面）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/webhooks/tasks/:taskId` | 外部系统回调触发任务（独立鉴权面） |

## Capabilities（能力注册表）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/capabilities` | JWT | 列出**当前主体可见**的能力（可见性收窄 + kind/visibility/sourceType/q + 分页）；ADMIN 不收窄 |
| GET | `/capabilities/:key` | JWT | 按 key 查详情（同一可见性约束；不可见与不存在同为 404） |
| POST | `/capabilities/resolve` | JWT | 解析合并后配置（语义只读） |
| GET | `/capabilities/:key/dump` | JWT | 三栏 dump（分层来源/生效值/凭据占位符） |
| POST | `/capabilities/:key/install` | JWT | 安装能力到我/我的项目/我的数字员工（同目标重复安装幂等；详见 [安装语义](#安装卸载订阅语义capability-installations)） |
| POST/GET | `/capabilities/:key/reviews` | JWT | 市场评价（同人同能力唯一，重复提交**覆盖**；GET 带全量平均分 `summary`） |
| DELETE | `/capabilities/:key/reviews/:id` | JWT | 删除评价（本人或 ADMIN；他人行按不存在处理） |
| POST/DELETE | `/capabilities/:key/favorite` | JWT | 收藏 / 取消收藏（两个方向都幂等） |
| GET | `/me/favorite-capabilities` | JWT | 我收藏的能力（数量口径只计**当前可见**） |
| POST | `/capabilities` | JWT+ADMIN | 新建能力 |
| PATCH | `/capabilities/:id` | JWT+ADMIN | 更新能力 |
| POST | `/capabilities/:id/transfer` | JWT+ADMIN | 所有权移交（新 owner + backer 双签） |
| DELETE | `/capabilities/:id` | JWT+ADMIN | 删除能力 |

## 安装/卸载（订阅）语义（capability-installations，[capability-installation 模块](../01-apps/admin-api/modules/capability-installation.md)）

「市场」与「配置页」的分界线：安装只授**使用权**，不放宽 managed 策略（ADR-040 §2）。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/capabilities/:key/install` | JWT | 入参 `{version?, scopeType, scopeId}`；`version` 省略即当前版本，给了别的号 409；同目标重复安装幂等，版本落后就地升级（同一行） |
| GET | `/installations` | JWT | 按 `scopeType`/`scopeId` 列在装行（缺省为我自己的个人安装；ADMIN 不传作用域时可见全部） |
| DELETE | `/installations/:id` | JWT | 卸载（软删：写 `uninstalledAt`，卸载后可重装） |
| GET | `/me/installations` | JWT | 我自己的安装（市场页签「已装」列表，带版本与是否有更新的服务端判定） |

越权口径：不属于我的安装行、目标不可达、目标不存在**共用同一个 404**（`CAPABILITY_INSTALLATION_NOT_FOUND` / `CAPABILITY_INSTALL_SCOPE_DENIED`），不把「存在但你没权限」泄露成一次枚举。

## Workbench（业务工作台）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/workbench/preview` | 方案卡预览 |
| POST | `/workbench/commit` | 方案卡提交 |

## IM Identity（IM 身份映射前置）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/im-identity` | 列出 IM sender→平台 user 绑定 |
| POST | `/im-identity/verify-bind` | Gateway sender 验签后绑定平台用户与项目角色（审计双字段） |
| POST | `/im-identity/scan` | 群聊消息 prompt injection 确定性扫描 |
| POST | `/im-identity/intake` | IM 意图采集编排（注入扫描→身份解析→角色校验→方案卡预览） |

## Capability Activation（运行时能力审计）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/capability-activation` | 记录一次能力激活（摘要参数、不落明文；append-only） |
| GET | `/capability-activation` | 按能力/会话/用户/项目/时间过滤查询 |
| GET | `/capability-activation/stats` | 按能力与项目聚合的用量统计（showback 基础） |
| PUT | `/capability-activation/quota` | 配置按项目/能力的调用次数软/硬阈值（showback 配额） |
| GET | `/capability-activation/quota` | 列出所有配额配置 |
| GET | `/capability-activation/quota-status` | 用量 vs 配额状态（ok/warn/exceeded）+ 软阈值告警 |

## Wave 3 新域：AI 运行治理、值班告警、IM 审批与个人触达偏好（2026-12-23 补登）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET/POST | `/ai/ops/quota-rules` | JWT+ADMIN | AI 配额规则列表与新建（token/次数预算与周期） |
| PUT/DELETE | `/ai/ops/quota-rules/:id` | JWT+ADMIN | 配额规则修改/删除 |
| GET | `/ai/ops/quota-ledger` | JWT+ADMIN | AI 用量消耗台账聚合查询 |
| GET | `/ai/ops/health-dashboard`、POST `/ai/ops/health-probe` | JWT+ADMIN | Provider 健康看板与主动探测（`/ai/ops` 在 API Key 禁入表） |
| GET/PUT | `/ai/ops/providers/:id/keys` | JWT+ADMIN | Provider 多 Key 池查询/替换（只回显指纹与掩码） |
| DELETE | `/ai/ops/providers/:id/keys/:fingerprint`、POST `/ai/ops/providers/:id/keys/reset` | JWT+ADMIN | 移除指定指纹 Key 或重置 Key 池冷却 |
| GET/POST | `/oncall/schedules` | JWT+ADMIN | 值班表列表/创建（`/oncall` 域其余见值班表与告警规则 CRUD） |
| POST | `/oncall/overrides`、GET `/oncall/current` | JWT+ADMIN | 新增值班覆盖窗口 / 查询当前值班人 |
| GET/POST | `/oncall/alert-rules` | JWT+ADMIN | 告警路由规则 CRUD（另有 `PATCH/DELETE /oncall/alert-rules/:id`） |
| POST | `/oncall/alerts`、POST `/oncall/alerts/:id/ack` | JWT+ADMIN | 触发告警路由与确认告警阻断升级 |
| GET/POST | `/approval-im/cards` | JWT+ADMIN | IM 审批卡片记录查询与发送（`/approval-im` 在 API Key 禁入表） |
| POST | `/approval-im/callback` | 公开（HMAC+时间窗+nonce） | IM 卡片交互回调；未配密钥恒 503 fail-closed |
| GET/PUT/PATCH | `/notification-prefs/me` | JWT | 查询/更新本人通知免打扰与摘要偏好（`/notification-prefs` 在 API Key 禁入表） |
| POST | `/notification-prefs/me/clear-manual-dnd` | JWT | 清除手动免打扰截止时刻 |
| GET | `/skill-recommend/recommendations`、`/skill-recommend/upgrades` | JWT | 团队技能推荐与已装可升级技能查询（`/skill-recommend`） |
| POST | `/skill-recommend/upgrades/check` | JWT | 触发已装技能升级提醒去重投递 |

## Wave 4 新域（第一批：我的待办 / 运行预设 / 资产移交 / 计划卡，2026-12-24 补登）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/me/todo` | JWT | 聚合当前登录用户的审批/委派/工作项/临期凭据/死信等待办（`/me/todo` 在 API Key 禁入表） |
| POST | `/me/todo/credential-reminders/run` | JWT+ADMIN | 手动触发凭据临期提醒扫描（支持 `dryRun` 预览） |
| GET | `/run-presets`、`/run-presets/schema-template` | JWT | 运行预设分页查询与参数模式模板（`/run-presets` 在 API Key 禁入表） |
| POST/PATCH/DELETE | `/run-presets`、`/run-presets/:id` | JWT | 运行预设新建/更新/删除（更新与删除限属主或 ADMIN） |
| POST | `/run-presets/run`、`/run-presets/:id/run` | JWT | 临时参数或已保存预设触发真实派发 |
| GET/POST | `/run-presets/schedules` | JWT（属主/ADMIN 写） | 运行预设定时计划查询与新建（cron 校验、属主/ADMIN 写权限） |
| PATCH/DELETE | `/run-presets/schedules/:id` | JWT（属主/ADMIN） | 定时计划改 cron/启停与删除（204 无体） |
| POST | `/run-presets/schedules/:id/toggle` | JWT（属主/ADMIN） | 定时计划启停切换（200）；到期由 leader 副本原子条件认领触发，失败如实记 `lastStatus` |
| GET/POST | `/workbench-pins` | JWT（本人隔离） | 个人跨对象置顶快捷入口列表（200，`items`）与新增（201，任务/任务模板/站内页面白名单，上限 30，重复幂等） |
| PUT | `/workbench-pins/order` | JWT（本人隔离） | 批量重排本人置顶顺序（200，`sortOrder` 条件 UPDATE） |
| DELETE | `/workbench-pins/:id` | JWT（本人隔离） | 删除本人置顶（204，非本人 404，错误码 `WORKBENCH_PIN_*`） |
| POST | `/asset-transfers/preview`、`/asset-transfers` | JWT（本人或 ADMIN） | 资产盘点预览与发起移交（`/asset-transfers` 在 API Key 禁入表） |
| POST | `/asset-transfers/:id/confirm`、`/asset-transfers/:id/reject`、`/asset-transfers/:id/cancel` | JWT（接收人/相关人/ADMIN） | 确认过户、拒绝或取消移交（事务 CAS） |
| GET | `/asset-transfers`、`/asset-transfers/:id` | JWT（相关人/ADMIN） | 移交报告分页与详情 |
| POST | `/agent-plan/sessions/:sessionId/enter`、`/agent-plan/sessions/:sessionId/exit` | JWT | 进入/退出会话 Plan 模式并恢复原模式（`/agent-plan` 在 API Key 禁入表） |
| GET | `/agent-plan/sessions/:sessionId/active`、`/agent-plan/cards/:id` | JWT | 查询活跃计划卡与计划卡详情（非属主同形 404） |
| POST | `/agent-plan/cards/:id/approve`、`/agent-plan/cards/:id/reject` | JWT | 批准（携 digest 与可收紧范围）或驳回计划卡 |


### Wave 4 新域（第二批：LLM 网关 / 批量操作 / 变更账本 / 值守职责 / 记忆治理，2026-12-24 补登）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/v1/chat/completions` | `acf_` API Key（`LlmGatewayKeyGuard`，免 JWT） | OpenAI 兼容聊天补全（非流式 / SSE 流式，模型别名解析、白名单与 PG 原子配额计数桶） |
| GET | `/v1/models` | `acf_` API Key | 网关可用模型目录（按 Key 白名单过滤） |
| GET/PUT | `/ai/llm-gateway/aliases` | JWT+ADMIN | 读取 / 整体保存稳定模型别名（链式解引用与环检测，`ai/llm-gateway` 在 API Key 禁入表） |
| GET/PUT | `/ai/llm-gateway/capabilities` | JWT+ADMIN | 模型能力元数据表（`contextWindow`/`visionSupported`）读写，用于视觉与超窗前置筛选 |
| GET/PUT/DELETE | `/ai/llm-gateway/policies`、`/ai/llm-gateway/policies/:apiKeyId` | JWT+ADMIN | API Key 模型白名单与速率策略查询、保存与删除 |
| GET | `/ai/llm-gateway/logs` | JWT+ADMIN | 网关调用归因台账分页（只存归因字段，不落正文与密钥） |
| POST | `/bulk-ops/work-items`、`/bulk-ops/notifications`、`/bulk-ops/delegations` | JWT（service 逐项 ACL） | 工作项、本人通知、本人发起的待接收委派批量处理（支持 `dryRun` 预览，权限外条目进失败明细，不跨权查询） |
| GET | `/change-ledger`、`/change-ledger/:id`、`/change-ledger/asset/:assetType/:assetId` | JWT | 资产变更时间线分页、详情与单资产历史查询 |
| POST | `/change-ledger/:id/rollback` | JWT | 按变更快照回滚白名单资产（KB 公开方法与 `system_configs` 非 secret 键，`rollbackOfId` 防二次回滚） |
| GET/POST/PATCH/DELETE | `/employee-duty`、`/employee-duty/:id` | JWT（属主/ADMIN） | 值守职责 charter CRUD（结构化触发、范围与工具约束） |
| POST | `/employee-duty/:id/toggle`、`/employee-duty/:id/run` | JWT（属主/ADMIN） | 职责启停与手动触发值守运行 |
| GET | `/employee-duty/:id/runs` | JWT（属主/ADMIN） | 职责运行记录查询 |
| GET | `/memory-governance/stats`、`/memory-governance/conflicts`、`/memory-governance/memories` | JWT | 记忆治理统计、冲突候选与治理视图记忆分页 |
| POST | `/memory-governance/auto-score`、`/memory-governance/merge`、`/memory-governance/:id/archive`、`/memory-governance/:id/restore` | JWT | 记忆重要度自动评分、冲突合并归档与恢复（召回仅取 `status='active'`） |
| GET | `/memory-governance/pending` | JWT | 待审记忆列表（`status='pending_review'`，普通召回不命中） |
| POST | `/memory-governance/:id/submit-review`、`/memory-governance/:id/approve-review`、`/memory-governance/:id/reject-review` | JWT | 提交审阅 / 审阅通过转 active / 驳回转 archived（均 200） |

## 相关文档

- [README.md](README.md)（鉴权速查、OpenAPI 链）· [mcp-tools.md](mcp-tools.md) · [cli.md](cli.md) · [sdks.md](sdks.md)
- 手册全文：`docs/api-reference.md`；模块细节：[../01-apps/admin-api/modules/](../01-apps/admin-api/README.md)

## R48 Wave 11 企业场景补登（2026-12-24）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/approval-policy-snapshots` | JWT（ADMIN 或审批 session 创建者；verify ADMIN） | 审批策略指纹快照、漂移检测与证据链复查 |
| `/audit/resource/:resource/:resourceId` | JWT（按单资源归属校验） | 审计单资源受控读面，全局列表仍 ADMIN-only |

## R47 Wave 10 企业场景补登（2026-12-24）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/personal-automation-schedules` | JWT（本人隔离） | 个人自动化 schedule 定时计划查看与立即运行（5 字段 cron + LeaderGate 原子认领） |

## R52 Wave 15 企业治理补登（2026-12-25）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/access-reviews` | JWT+ADMIN | 数字员工授权定期复核：活动创建/启动快照/逐项保留或撤销/完成与取消 |
| `/compliance-checks/waivers` | JWT（申请 starter/ADMIN；批准 ADMIN） | 合规巡检风险接受单：申请、批准/驳回、有效期与过期状态 |

## R46 Wave 9 企业场景新域（2026-12-24 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/operation-quality` | JWT（生成 ADMIN；普通用户仅自身 user scope） | 客观运行质量汇总快照与 30 天摘要（成功率/平均时长/Top5 失败与降级工具） |
| `/compliance-evidence` | JWT（verify ADMIN；其余 starter/ADMIN） | 合规巡检模板策略指纹快照、漂移检测与证据链备注 |

## R44 Wave 7 企业场景新域（2026-12-24 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/kb-ingest-schedules` | JWT（创建人本人或 ADMIN） | 知识库采集源定时同步计划、cron 原子认领、立即运行与运行记录 |
| `/guardrails` | JWT（策略 ADMIN；evaluate 登录用户） | 内容安全护栏策略 CRUD、输入/输出测试预览与脱敏命中记录 |
| `/agent-evals` | JWT（team 全可见；写限创建者/ADMIN） | 数字员工评测集与用例、手动运行与结果提交回归、通过率趋势 |
| `/compliance-checks` | JWT（模板 ADMIN；运行 starter/ADMIN） | 合规巡检模板、发起运行快照、逐项结果与聚合统计 |
| `/personal-automations` | JWT（本人隔离） | 个人「当…则…」自动化规则、启停、手动运行与运行日志 |

## R43 Wave 6 企业场景新域（2026-12-24 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/approval-delegations` | JWT（委托人本人或 ADMIN） | 审批外出委托 CRUD、effective 命中查询与手动提醒（时间窗重叠 409） |
| `/agent-feedback` | JWT（本人隔离；统计与最近反馈 ADMIN） | AI 回答点赞点踩 upsert、我的反馈、质量趋势与差评原因分布 |
| `/search` | JWT | 跨任务/SOP/员工/知识库/会话/技能/项目的只读分组搜索与轻量建议 |
| `/kb-docs/ingest`、`/kb-docs/sources` | JWT（创建人本人或 ADMIN） | 网页导入知识库、来源列表、重同步与来源删除（SSRF 闸 + 内容 hash 去重） |
| `/kb-doc-reviews` | JWT（负责人或 ADMIN） | 文档复审记录列表、批量补建、改期、复审推进与延后、统计 |
| `/privacy-requests` | JWT（本人或 ADMIN；审批 ADMIN） | 数据导出与匿名化删除申请、双人审批、执行与附件下载 |

## R40 企业协同与平台治理新域（2026-12-23 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/employee-goals` | JWT（后端按员工 grant/创建者收窄） | 员工目标与里程碑 CRUD、状态流转 CAS、进度重算（详见 `employee-goal.md`） |
| `/employee-delegations` | JWT（两端员工 grant 收窄） | 跨员工内部委派发起、接受/拒绝/完成/撤回与事件时间线 |
| `/kb-docs` | JWT（ACL SQL 收窄） | 团队知识库文档 CRUD、乐观锁、版本快照与恢复 |
| `/mcp-servers` | JWT+ADMIN | 外部 MCP 服务器登记、握手刷工具缓存、试调工具 |
| `/ai/fallbacks` | JWT+ADMIN | 各用途 LLM Provider 有序备选链保存/查询与 provider 冷却状态 |
| `/employee-digests` | JWT（grant 与订阅创建者收窄） | 员工日报/周报生成、查询与订阅计划 CRUD |
| `/approval-center` | JWT+ADMIN | 跨源统一待办 UNION ALL 分页、批量决策、SLA 催办规则 CRUD |
| `/a2a-callbacks` | JWT+ADMIN | A2A 出站回调配置管理、投递账本查询/手动重投/test.ping |


## R53 Wave 16 企业治理与员工场景新域（2026-12-25 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/retention` | JWT（ADMIN） | 数据保留策略、法律保留主体与到期清理扫描（支持 dryRun） |
| `/cost-attribution` | JWT（ADMIN） | LLM 消耗按项目 / 团队 / 员工查询时归因、未计价覆盖率与 CSV 导出 |
| `/kb-shares`、`/kb-shares/public` | JWT（管理面）；公开读凭 URL token | 知识库不可变快照分享链接、TTL / 撤销 / 恢复，过期或撤销统一 410 |
| `/incident-postmortems` | JWT（写 ADMIN 或当前值班） | 事故复盘 CRUD、发布与行动项状态流转，非 ADMIN 仅见已发布 |
| `/scim/v2`、`/scim/admin/tokens` | SCIM Bearer；令牌管理 JWT+ADMIN | SCIM 2.0 用户 / 组同步机器面与 SCIM 令牌创建、吊销 |
| `/executor-network-policies` | JWT（ADMIN） | 执行器出网代理、CA 证书与白名单主机的全局基线 / 按执行器覆写 |
| `/kb-retrieval` | JWT | 知识库分块重建、检索与带 `[1]` 编号引用的溯源问答 |
| `/agent-evals/candidates` | JWT（ADMIN） | 线上差评生成评测候选、接受入集与驳回 |

## R54 Wave 17 治理候选新域（2026-12-25 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/loop-guard` | JWT（ADMIN） | A2A 与个人自动化回环防护：窗口上限 / 冷却配置与命中记录 |

## R56 Wave 19 Agent 运行内核新域（2026-12-25 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/agent/sessions/:id/compactions` | JWT（会话归属） | 模型摘要式上下文压缩账本：列表与手动触发判定 |
| `/agent/sessions/:id/checkpoints` | JWT（会话归属） | 步级会话检查点：创建/列表/详情/回退(rewind)/分叉(fork) |
| `/agent/team-tasks` | JWT（根会话归属） | 多 Agent 共享任务板：DAG 依赖、revision CAS 认领/完成/释放/重开 |
| `/agent/kill-switch` | JWT 读 / ADMIN 写 | Agent 全局与项目级紧急停机闸（全停/恢复、原因与操作者） |
| `/agent/session-auto-resume` | JWT | 崩溃后会话自动恢复：策略、候选、扫描、不再继续、继续全部 |
| `/memory-governance/consolidate` | JWT | 记忆衰减、自动整合、低 vitality 归档与 GC（支持 dryRun） |

## R57 Wave 20 会话体验新域（2026-12-25 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/agent/session-query` | JWT（会话归属） | 跨会话消息全文检索：查询 / 同步索引 / 游标分页 |
| `/agent/session-title` | JWT（会话归属） | 会话自动标题：读取 / 修改（用户钉住）/ 重新生成 |
| `/agent/session-telemetry` | JWT（本人或 ADMIN） | 会话遥测采集：record / settings / sharing / preview |
| `/agent/session-worktrees` | JWT（会话归属） | 会话隔离工作树：创建 / 列表 / 移除（git worktree 封装） |
| `/agent/session-references` | JWT（双方会话归属） | 跨会话引用快照：创建 / 列表 / 详情 / 删除 |
| `/agent/session-mind-map` | JWT（会话归属） | 任务探索图 / 思维导图：读图 / 批量 ops 应用 |

## R58 Wave 21 Agent 治理与指令新域（2026-12-25 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/agent/workspace-instructions` | JWT（写 ADMIN） | 项目/用户工作区指令文件：级联、预算、hash |
| `/agent/tool-permissions` | JWT（写 ADMIN） | 统一工具权限规则：allow/ask/deny、scope、dry-run |
| `/agent/session-deliverables` | JWT（会话归属） | 每轮交付物与工作区变更摘要 |
| `/agent/session-goal` | JWT（会话归属） | 会话级目标：状态机、revision CAS、轮次 |
| `/agent/spill` | JWT（会话归属） | 大工具结果溢写存储：locator 分页与 grep |
| `/agent/session-shares`、`/agent/session-share` | 管理面 JWT；公开读凭 URL token | 会话只读分享：创建/列表/撤销、公开只读 |
| `/employees/:id/work-schedule` | JWT（写 ADMIN） | 数字员工工作时段窗 |
| `/agent/hooks` | JWT（ADMIN） | Agent 生命周期钩子：CRUD、试跑、账本 |
| `/memory-provenance` | JWT（写 ADMIN） | 记忆来源血缘、按源遗忘与排除 |

## Wave 41–43 补登（2026-12-26）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/runs` | JWT | 一次 run 一张图读面：`GET /runs/:runId/overview` 六段信封（run/session/toolCalls/workItems/artifacts/cost，降级段 data=null） |
| `/personal-automations/webhooks` | 公开（令牌） | 入站 Webhook 触发：`POST /personal-automations/webhooks/:automationId` 校验令牌哈希、规则级回环/冷却门禁 |

## Wave 44–58 新域补登（2026-12-27）

### LLM 网关与 AI 默认值

| 域前缀 | 说明 |
|---|---|
| `/admin/llm-gateway/catalog` | LLM 模型目录同步 |
| `/admin/llm-gateway/credential-pool` | LLM 凭据池管理 |
| `/admin/llm-gateway/fallback-simulator` | 降级链路模拟器 |
| `/admin/llm-gateway/prompt-cache-advisor` | Prompt 缓存建议 |
| `/admin/llm-gateway/shadow` | LLM 影子流量对比 |
| `/ai/llm-gateway/masking-policy` | LLM 脱敏策略 |
| `/v1/messages` | Anthropic Messages 兼容入口 |
| `/ai-defaults` | AI 默认值级联 |
| `/ai/cognitive-profiles` | 认知档位 |
| `/ai/modality-sanitizer` | 多模态净化 |
| `/ai/provider-health` | 供应商健康检查 |
| `/model-presets` | 模型预设 |
| `/prompt-snippets` | Prompt 片段 |

### Agent 运行内核与诊断

| 域前缀 | 说明 |
|---|---|
| `/agent-followups` | Agent 跟进队列 |
| `/agent-plan/cards/:cardId` | 计划步骤卡决策 |
| `/agent-topic-bus` | 会话主题总线 |
| `/agent/arena` | Agent 竞技场 |
| `/agent/context-pins` | 上下文固定项 |
| `/agent/context-tools` | 工具检索与微压缩 |
| `/agent/durable-approvals` | 持久化审批 |
| `/agent/ephemeral` | 临时会话 |
| `/agent/goal-controller` | 目标控制器 |
| `/agent/plan-crew` | 规划协作思维图 |
| `/agent/ptc` | 程序化工具调用（PTC） |
| `/agent/replay-fixtures` | 回放夹具 |
| `/agent/safety` | 安全分类器 |
| `/agent/session-folders` | 会话文件夹 |
| `/agent/session-profiler` | 会话画像与性能分析 |
| `/agent/sessions/:id/branches` | 会话分支 |
| `/agent/sessions/:sessionId` | 会话诊断链路瀑布 |
| `/agent/sessions/:sessionId/ask-user` | 向用户提问与回答 |
| `/agent/sessions/:sessionId/attachments` | 会话附件 |
| `/agent/sessions/:sessionId/compaction` | 上下文压缩预览 |
| `/agent/sessions/:sessionId/manifest` | 会话清单 |
| `/agent/sessions/:sessionId/rewind` | 会话回退 |
| `/agent/sessions/:sessionId/workspace-items` | 会话工作区条目 |
| `/agent/tool-sandbox` | 工具回放沙箱 |
| `/agent/web-search` | Agent 联网搜索 |
| `/workbench/mentions` | 工作台 @ 提及 |
| `/saved-views` | 保存的视图 |

### 审批、权限与护栏

| 域前缀 | 说明 |
|---|---|
| `/approval-auto-policy` | 审批自动策略 |
| `/approval-escalation` | 审批升级链 |
| `/permission-rules` | 权限规则 |
| `/sandbox-policies` | 沙箱策略 |
| `/guardrails/egress-firewall` | 出网防火墙 |
| `/guardrails/redteam` | 护栏红队测试 |
| `/quota-guardrails` | 配额护栏 |

### 数字员工与组织协作

| 域前缀 | 说明 |
|---|---|
| `/employees/:employeeId/activity-replay` | 员工活动回放 |
| `/employees/:employeeId/env-bindings` | 员工环境绑定 |
| `/employees/:employeeId/evolution-proposals` | 员工进化提案 |
| `/employees/:employeeId/input-schema` | 员工输入模式 |
| `/employees/:employeeId/preflight` | 员工启动前检查 |
| `/employees/:employeeId/shadow-campaigns` | 员工影子对比活动 |
| `/employees/analytics` | 员工 ROI 分析 |
| `/employees/skill-matrix` | 员工技能矩阵 |
| `/roundtables` | 员工圆桌 |
| `/shift-handover` | 交接班 |
| `/shift-roster` | 排班表 |
| `/presence` | 在线状态 |

### 知识库与记忆

| 域前缀 | 说明 |
|---|---|
| `/kb-batch` | 知识库批量上传 |
| `/kb-retrieval/grounding` | 检索溯源校验 |
| `/kb-watch` | 知识监听 |
| `/memory-governance/crystallizer` | 记忆结晶器 |
| `/memory-governance/session-feedback` | 会话记忆反馈 |
| `/memory/active-recall` | 主动记忆召回 |

### 编排、SOP 与手册

| 域前缀 | 说明 |
|---|---|
| `/orchestration-blueprints` | 编排蓝图 |
| `/orchestrations/runs/:runId` | 编排泳道图 |
| `/orchestrations/runs/:runId/blackboard` | 编排黑板 |
| `/sop-recipes` | SOP 配方模板 |
| `/sop-step-debug` | SOP 步骤调试 |
| `/sops` | SOP 差异对比 |
| `/runbook-packs` | 运行手册包 |
| `/evidence-packs` | 证据包 |
| `/evidence-packs/compliance-posture` | 合规态势 |

### 调度、任务与能力

| 域前缀 | 说明 |
|---|---|
| `/scheduler/cron-governance` | Cron 治理 |
| `/scheduler/dependency-dag` | 调度依赖 DAG |
| `/automation-rules` | 自动化规则 |
| `/briefing-schedules` | 简报计划 |
| `/ops-briefing` | 运维简报 |
| `/tasks/reliability` | 任务可靠性 |
| `/tasks/schedule-advisor` | 排程建议 |
| `/capabilities/surface` | 能力面差异 |
| `/capability-gap-radar` | 能力缺口雷达 |
| `/capability-installations` | 能力安装 |
| `/executors/capacity` | 执行器容量 |
| `/artifacts/hub` | 产物枢纽 |

### 运行运维、治理与审计

| 域前缀 | 说明 |
|---|---|
| `/maintenance-windows` | 维护窗口 |
| `/runtime-ops` | 运行运维 |
| `/runtime-ops/traffic-lanes` | 运行流量车道 |
| `/health/config-drift` | 配置漂移检测 |
| `/health/diagnostic-bundle` | 健康诊断包导出 |
| `/delivery-diagnostics` | 投递诊断 |
| `/incident-war-room` | 事故作战室 |
| `/im-warroom` | IM 作战室 |
| `/metrics/genai-traces` | GenAI OTel Traces |
| `/audit/compliance-export` | 审计合规导出 |
| `/governance/change-impact` | 变更影响分析 |
| `/governance/policy-explain` | 策略解释 |
| `/env-promotion` | 环境晋升 |
| `/cost-attribution/optimizer` | 成本优化器 |
| `/source-investigations` | 来源调查 |

### IM、入站集成与通知

| 域前缀 | 说明 |
|---|---|
| `/im-identity/pairings` | IM 身份配对 |
| `/im-identity/routes` | IM 通道路由 |
| `/inbound-email-triggers` | 入站邮件触发 |
| `/inbound-triggers` | 入站触发模拟器 |
| `/notification-templates` | 通知模板 |
| `/webhook-outbox` | Webhook 发件箱 |
| `/mcp-clients` | MCP 客户端 OAuth 授权 |
| `/mcp-hub` | MCP Hub |
| `/user-credentials` | 用户级凭据库 |


## Wave 60 新域（2026-12-29 补登）

| 域前缀 | 鉴权 | 说明 |
|---|---|---|
| `/builtin-apps` | JWT + WriteGuard | 预装内置 App 清单（GET manifest）与绑定控制（GET/POST bindings，operationId 幂等 + revision 乐观并发，四态回执 applied/conflict/missing/invalid） |
| `/retention/closures` | JWT（ADMIN） | 受控数据导出/销毁检查点操作：POST 启动、GET :id、POST :id/advance（幂等推进、首份备份不覆盖、原子 done、保留项固定项名） |
| `/v1/responses` | LLM Gateway key（@Public + key guard） | Responses 协议桥接（纯文本请求翻译、有界 SSE 事件序列，预算/台账/限流/脱敏复用） |


## Wave 62 群聊 MVP（2026-12-29 补登）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET/POST | `/chat-groups` | JWT | 群列表（含未读/最后消息摘要）与创建群（人 + 数字员工成员） |
| GET/PATCH | `/chat-groups/:id` | JWT | 群详情（成员/席位档位）与改名改描述 |
| POST | `/chat-groups/:id/archive` | JWT | 归档群 |
| POST/DELETE | `/chat-groups/:id/members(/:memberKey)` | JWT | 加成员、改 listenMode/notificationLevel/active、软移除 |
| GET/POST | `/chat-groups/:id/messages` | JWT | 消息列表（游标/搜索）与发送（@/回复/私语/important/mode；员工被唤醒回帖） |
| POST | `/chat-groups/:id/recipients/preview` | JWT | 发送前受众预览（与唤醒同源） |
| GET/POST | `/chat-groups/:id/read-cursor` | JWT | 群级已读游标与未读数 |
| POST | `/chat-groups/:id/messages/:messageId/delegate` | JWT | 群消息转待受理委派（pending） |
