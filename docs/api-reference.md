# API 参考

> **受众**：要直接调用 HTTP 接口做集成的开发者与 CI/CD 维护者 · **状态**：稳定 · **最后核对**：2026-12-28

所有接口基础路径：`http://localhost:3105/api`

交互式文档：`http://localhost:3105/api/docs`（Swagger UI，仅非生产环境开放）

## 目录

- [认证说明](#认证说明)
- [静态资源鉴权（/uploads）⚠️ 破坏性变更](#静态资源鉴权uploads️-破坏性变更)
- [Health — 健康检查](#health--健康检查)
- [Auth — 认证](#auth--认证)
  - [OIDC SSO（AUTH-04，可选，默认关闭）](#oidc-ssoauth-04可选默认关闭)
- [API Keys — 限权 API Key（AUTH-03）](#api-keys--限权-api-keyauth-03)
- [Applications — 应用管理](#applications--应用管理)
- [Mutex Groups — 应用互斥组（MUTEX-01）](#mutex-groups--应用互斥组mutex-01)
- [App Deployments — 应用部署](#app-deployments--应用部署)
- [Releases — 统一发布追溯（DEP-01 新增）](#releases--统一发布追溯dep-01-新增)
- [应用版本动作：设为当前版本 / 下发到设备（R1，2026-10-24 部署模型评审 §4.2）](#应用版本动作设为当前版本--下发到设备r12026-10-24-部署模型评审-42)
- [Rollout 灰度发布与健康检查（DEP-02/03）](#rollout-灰度发布与健康检查dep-0203)
- [Tasks — 任务管理](#tasks--任务管理)
  - [任务/应用属主写面守卫（NF-03 预研）](#任务应用属主写面守卫nf-03-预研)
  - [依赖扇出与上游数据契约（G6）](#依赖扇出与上游数据契约g6)
- [Executors — 执行器管理](#executors--执行器管理)
  - [设备级版本事实（R3-A，心跳/注册可选键 deployedApps，2026-10-24 部署模型评审 §4.3）](#设备级版本事实r3-a心跳注册可选键-deployedapps2026-10-24-部署模型评审-43)
- [Executions — 执行记录](#executions--执行记录)
- [Distributed Tracing — 分布式追踪契约（OBS-01）](#distributed-tracing--分布式追踪契约obs-01)
- [Artifacts — 执行产物（FEAT-05）](#artifacts--执行产物feat-05)
- [Task Templates — 任务模板（CORE-03）](#task-templates--任务模板core-03)
- [Notifications — 通知渠道配置](#notifications--通知渠道配置)
  - [FEAT-10 — 渠道级通知模板](#feat-10--渠道级通知模板)
  - [Alerts — 告警入站路由（OBS-02，第十六轮新增）](#alerts--告警入站路由obs-02第十六轮新增)
- [Event Subscriptions — Webhook 出站事件（FEAT-07，第十六轮新增）](#event-subscriptions--webhook-出站事件feat-07第十六轮新增)
- [Metrics — 监控指标](#metrics--监控指标)
- [Audit — 审计日志](#audit--审计日志)
  - [高危操作审计与 reason（AUTH-05）](#高危操作审计与-reasonauth-05)
- [Users — 用户管理](#users--用户管理)
- [Config — 系统配置](#config--系统配置)
- [AI — AI 配置与测试](#ai--ai-配置与测试)
- [ExecutorPackages — 执行器包管理](#executorpackages--执行器包管理)
- [Registry — 包注册中心（私有 PyPI / npm 制品仓库代理）](#registry--包注册中心私有-pypi--npm-制品仓库代理)
- [Projects — 多租户项目（AUTH-01 第一批）](#projects--多租户项目auth-01-第一批)
  - [项目成员与角色（AUTH-02）](#项目成员与角色auth-02)
- [BusinessObject / WorkItem — 业务对象与工作项（P2-A，ADMIN-only）](#businessobject--workitem--业务对象与工作项p2-aadmin-only)
- [Employee Resource Leases — 资源租约与 fencing（P2-B）](#employee-resource-leases--资源租约与-fencingp2-b)
- [Employee Grade & Org — 级别与组织基础（P3-A）](#employee-grade--org--级别与组织基础p3-a)
  - [主管裁决工具（P3-B，无新增 REST 端点）](#主管裁决工具p3-b无新增-rest-端点)
- [Employee Budget Allocations — 预算分配与逐层预留（P3-C）](#employee-budget-allocations--预算分配与逐层预留p3-c)
- [Employee Quota Layers — 三层配额（Phase 2，ADMIN-only）](#employee-quota-layers--三层配额phase-2admin-only)
- [Employee Memory — 四域记忆](#employee-memory--四域记忆)
- [静态资源 — /uploads（应用包下载）](#静态资源--uploads应用包下载)
- [环境变量（第三/四轮审查新增/收紧项）](#环境变量第三四轮审查新增收紧项)
- [统一响应格式](#统一响应格式)
- [常见错误码](#常见错误码)
  - [「暂时没有可用执行器」= 503（R178 口径统一）](#暂时没有可用执行器-503r178-口径统一)
- [LLM 网关与凭据池（/v1/*、/ai/llm-gateway/*、/admin/llm-gateway/*）](#llm-网关与凭据池v1aillm-gatewayadminllm-gateway)
- [SCIM 2.0 目录同步（/scim/v2/*、/scim/admin/*）](#scim-20-目录同步scimv2scimadmin)
- [合规导出、证据包与数据治理](#合规导出证据包与数据治理)
- [权限规则、策略溯源与审批治理](#权限规则策略溯源与审批治理)
- [维护窗口与跨环境配置晋升](#维护窗口与跨环境配置晋升)
- [事故作战室、运行手册包与可靠发件箱](#事故作战室运行手册包与可靠发件箱)
- [配额护栏、双向安全护栏、出站防火墙与沙箱策略](#配额护栏双向安全护栏出站防火墙与沙箱策略)
- [补充端点（由 openapi.json 生成，勿手改）](#补充端点由-openapijson-生成勿手改)

---

## 认证说明

- 需要认证的接口须在请求头携带：`Authorization: Bearer <access_token>`（用户 JWT）或 `Authorization: Bearer acf_<64 hex>`（AUTH-03 限权 API Key，CI/CD 机器场景，scope 矩阵与限制见下文「API Keys」节）
- Access Token 通过登录接口获取，有效期默认 15 分钟（`JWT_EXPIRES_IN`）
- Token 过期后使用 Refresh Token 接口刷新，无需重新登录
- 全局限流默认 60 次/分钟（`THROTTLE_LIMIT` / `THROTTLE_TTL`），超限返回 429；登录、刷新接口有更严格的独立限流；executor callback 端点限流 60 次/分钟（第四轮起不再豁免）；**`POST /executors/pull` 走机器面独立档 600 次/分钟**（`EXECUTOR_PULL_THROTTLE_LIMIT` / `EXECUTOR_PULL_THROTTLE_TTL`，按 `x-executor-address` 分桶，默认值 = `max_concurrent_tasks(10) × 60 / 最短任务秒数(1)`；NAT 多执行器调参见「Executors」节该端点条目）
- 每个响应都携带 `X-Trace-Id` 响应头，排查问题时提供给运维
- **RBAC（第四轮起全局生效）**：标注「Admin」的端点要求 JWT `role=ADMIN`，普通用户返回 403。收紧范围：`/config` 全部写端点与共享 token 读写/回滚、`/executor-packages` 全部端点（`push-result` 机器回调仍走 executor token）。executor 的 heartbeat/register 等机器端点仍走 per-address token，不受用户角色影响

## 静态资源鉴权（/uploads）⚠️ 破坏性变更

应用包静态文件 `GET /uploads/packages/*`（不在 `/api` 前缀下）**不再公开下载**，每个请求必须携带以下任一凭证，否则返回 401：

1. 管理台用户 JWT：`Authorization: Bearer <access_token>`（与登录接口同源的 access token）
2. executor 共享 token：`Authorization: Bearer <EXECUTOR_SECRET 或系统配置中的 executor.sharedToken>`

> 该中间件不做数据库查询（不校验用户是否仍存在/启用），吊销依赖 access token 的短过期时间。
> `/uploads` 下当前没有任何匿名可访问的子路径（公开前缀白名单为空，fail closed）。
>
> **部署注意：** executor-node 下载应用包时会自动携带共享 token；**旧版本 executor-node 不携带凭证，会收到 401**，升级 admin-api 后必须同步升级 executor-node。

---

## Health — 健康检查

以下端点全部**无需认证**（`@Public`）：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/health` | 否 | 完整健康检查：数据库 / Redis / 队列 / 执行器 / 调度器状态与汇总指标 |
| GET | `/health/live` | 否 | Liveness 探针（K8s liveness），进程存活即返回 200 |
| GET | `/health/ready` | 否 | Readiness 探针（K8s readiness），校验 DB 与 Redis 连接 |
| GET | `/health/services` | 否 | 各核心服务健康明细（database / redis / queue / executors / scheduler） |
| GET | `/health/metrics` | 否 | 关键系统指标：任务总数、活跃任务、运行中执行、执行器在线数、队列长度 |

---

## Auth — 认证

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| POST | `/auth/login` | 否 | 用户名密码登录，返回 `accessToken` 与 `refreshToken`（camelCase；独立限流，默认 20 次/分钟）。**TOTP 已启用用户**返回 `200 + {"totpRequired": true}`（不发 token，见下） |

### OIDC SSO（AUTH-04，可选，默认关闭）

授权码模式（confidential client，server-side code exchange）。配置与开启条件见 `deployment.md` 与 ADR-014；`OIDC_ENABLED=false` 时以下端点除 status 外返回 404/错误落地。

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/auth/oidc/status` | 否 | 返回 `{enabled}`——登录页据此显示 SSO 入口 |
| GET | `/auth/oidc/login` | 否 | 生成 state/nonce（HMAC 签名放 HttpOnly cookie，10 分钟时效）→ 302 到 IdP authorize。disabled 404 |
| GET | `/auth/oidc/callback` | 否 | 校验 cookie 签名与 query state 双向一致 → code 换 token → ID Token RS256 验签（JWKS）+ iss/aud/exp/nonce 校验 → 身份定位（`oidcSub` 精确 → username 首登绑定 → JIT 建号开关）→ 302 回前端落地页，**token 在 URL `#fragment`**（不进服务器/代理日志）；任何失败 302 带 `#error=<code>`（稳定码：`state_invalid`/`nonce_invalid`/`signature_invalid`/`account_not_linked`/`account_disabled`/`sso_failed` 等） |

**身份绑定与建号**：`users.oidcSub`（迁移 1790000000016，可空 + 唯一部分索引）存 IdP `sub` 稳定标识；`OIDC_AUTO_PROVISION=false`（默认）时未知身份拒绝（管理员预建同名账号后首登绑定），`=true` 时 JIT 建号（USER 角色、随机占位密码——SSO 账号不走密码登录）。 组→角色映射（R20）：`OIDC_ADMIN_GROUPS` 命中即在建号时授 ADMIN（默认空=恒 USER），仅作用于 JIT 建号，已绑定账号角色由平台管理员管理（ADR-014 修订）。
| POST | `/auth/totp/verify` | 否 | SEC-03 TOTP 登录第二步：username+password+code 复验后签发 `accessToken`/`refreshToken`（限流 10 次/分钟；错码计入登录失败锁定计数） |
| POST | `/auth/refresh` | 否 | 使用 refresh_token 刷新 access_token（限流 10 次/分钟） |
| POST | `/auth/logout` | 是 | 登出，吊销当前用户全部 refresh_token |
| GET | `/auth/profile` | 是 | 获取当前登录用户信息 |
| POST | `/auth/totp/setup` | 是 | SEC-03 暂存新 TOTP 密钥（Base32）+ `otpauth://` URL（限流 10 次/分钟；已启用时 400） |
| POST | `/auth/totp/enable` | 是 | SEC-03 校验一次动态码后激活 TOTP（`{code}`；无暂存密钥或错码 400） |
| POST | `/auth/totp/disable` | 是 | SEC-03 关闭 TOTP，需 `{password}` 或 `{code}` 之一确认（否则 401；未启用时幂等返回 `{disabled:false}`） |
| GET | `/auth/sessions` | 是 | SEC-03 列出我的活跃会话（refresh token 行），`current:true` 标记当前会话 |
| DELETE | `/auth/sessions/:id` | 是 | SEC-03 吊销我的单个会话（非本人或不存在的 id 返回 401） |
| POST | `/auth/sessions/revoke-others` | 是 | SEC-03 吊销除当前会话外的全部会话；access token 无 `sid` 声明时退化为吊销全部（fail-safe） |

**TOTP 两步验证（SEC-03）语义约定：**

- **登录契约写死为 200 + 字段**：`POST /auth/login` 对已启用 TOTP 的用户返回
  `{"code":200,"data":{"totpRequired":true}}`——不返回 401，避免前端把「需要第二步验证」
  与「密码错误」混淆。前端收到 `totpRequired:true` 后收集 6 位动态码调用
  `POST /auth/totp/verify` 完成登录。
- **未启用用户登录路径零变化**：`totpEnabled=false` 时 login 直接签发双 token，行为与
  SEC-03 之前完全一致。
- **绑定流程**：`setup`（暂存密钥，此时 `totpEnabled` 仍为 false）→ 用户在验证器
  （Google/Microsoft Authenticator 等任意 TOTP 应用，SHA-1/6 位/30s，RFC 6238）中添加
  → `enable`（验证一次码后激活）。重复 `setup` 会以新密钥覆盖暂存。
- **TOTP 参数**：HMAC-SHA1、6 位数字、步长 30s、允许 ±1 步（±30s）时钟漂移。
  `otpauth://totp/AutoCodeFlow:<username>?secret=<base32>&issuer=AutoCodeFlow&algorithm=SHA1&digits=6&period=30`
- **关闭确认**：`disable` 需账号密码或有效动态码之一——被窃的 access token 单独不足以
  关闭 2FA。`users.totpSecret` 列永不出现在任何 API 响应中（entity `@Exclude`）。
- **access token 新增 `sid` 声明**：等于本次签发的 refresh token 的 `jti`，用于
  `GET /auth/sessions` 标记当前会话与 `revoke-others` 排除自身。旧 token 无 `sid`
  时会话列表正常（无 current 标记），revoke-others 退化为吊销全部。
- **会话 = refresh_tokens 表一行**：吊销即 `revoked=true`（DR-04 撤销语义，立即生效，
  被吊销设备下次 refresh 即 401）。签发时记录 `userAgent`（截断 256 字符）与 `ip`
  供会话列表展示。迁移 `1789800000001`（幂等）新增
  `users.totpSecret`/`users.totpEnabled`/`refresh_tokens.userAgent`/`refresh_tokens.ip`。

**登录请求示例：**

```json
POST /api/auth/login
{
  "username": "admin",
  "password": "<your_password>"
}
```

**登录响应示例：**

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

**TOTP 启用用户的登录响应（200，非 401）：**

```json
{
  "code": 200,
  "message": "success",
  "data": { "totpRequired": true }
}
```

**会话列表响应示例：**

```json
{
  "code": 200,
  "message": "success",
  "data": [
    {
      "id": 42,
      "createdAt": "2026-09-07T08:00:00.000Z",
      "expiresAt": "2026-10-07T08:00:00.000Z",
      "userAgent": "Mozilla/5.0 (Windows NT 10.0) Chrome/126.0",
      "ip": "192.168.1.8",
      "current": true
    }
  ]
}
```

---

## API Keys — 限权 API Key（AUTH-03）

面向 CI/CD 等机器场景的限权凭证：`Authorization: Bearer acf_<64 hex>`（`acf_` 前缀 + 32 字节随机数的 hex）。服务端只保存 SHA-256 哈希，**明文仅在创建响应回显一次**，此后无法查看。

**与 JWT 并列的认证方式**：全局认证 guard 按凭证形态分流——`acf_` 前缀走 API Key 校验链（哈希查找 → 未吊销 → 未过期 → scope 判定），其余 Bearer 凭证维持 JWT 校验（含 SSE 流的 `?ticket=` 短效票据回退，不受影响）。`@Public` 机器端点（executor callback/心跳/发版 webhook 等）不走本认证，维持既有鉴权。

**scope 三级矩阵**（403 文案带 scope 提示）：

| scope | 读（GET/HEAD/OPTIONS）† | POST /tasks/:id/trigger 与 /tasks/batch/trigger | 其他写（POST/PUT/PATCH/DELETE） |
|-------|:---:|:---:|:---:|
| `readonly` | ✅ | ❌ 403（**例外**：持有 `scopes` 词表 `task:trigger` 的 Key 可触发 `POST /tasks/:id/trigger`，NF-01） | ❌ 403 |
| `trigger` | ✅ | ✅ | ❌ 403 |
| `manage` | ✅ | ✅ | ✅ |

† **E-01（D-35）执行日志读面例外**：`GET /tasks/:id/executions/:execId/logs`、兼容别名 `GET /tasks/executions/:execId/logs` 及 SSE `.../logs/stream` 在 API-Key 主体下还要求 `scopes` 词表含 `task:logs`；`readonly`/`trigger` 未持有该词返回 403 `API_KEY_SCOPE_DENIED`（文案说明需要 `task:logs` 或 manage Key），`manage` 级 Key 保留放行（宽 credential，无需冗余词）。这是认证层 scope 闸，与 E-02 的 `TASK_LOG_READ_SCOPE` 主体归属判定（任务属主/项目 editor/ADMIN）叠加生效；JWT 路径行为不变。

**NF-01 任务级触发 token（`scopes` 词表，迁移 1790000000005）**：`api_keys` 表可空列 `scopes`（varchar(128)，空格分隔词表，存量行 null 零影响）。扩展词 `task:trigger`——持有该词的 readonly Key 可调 `POST /tasks/:id/trigger`（**仅单任务触发**；batch/其他写面/管理面照旧拒绝），guard 分流在既有 ApiKeyAuth 链上叠加窄域豁免（仅 POST + 触发路径 + 词表命中），触发响应契约与 JWT 面完全一致，审计落 `task.trigger_api`（username=`api-key:<keyPrefix>`，detail 含 apiKeyId/taskId）。

**E-01 执行日志读取 token（`scopes` 词表，无迁移）**：扩展词 `task:logs`。创建 Key 时 body 增可选 `scopes`（空格分隔词表，白名单校验：仅允许 `task:trigger` / `task:logs`，不得为空或含未知词）。`task:logs` 只授予执行日志的只读访问（REST 分页 / 别名 / SSE 流），不扩写面、不扩其它 GET；`manage` 级 Key 无需该词。401=无效 Key、403=`API_KEY_SCOPE_DENIED`（认证层 scope 拒绝）。存量 readonly/trigger Key 若需读日志，必须重建/换发带 `task:logs` 的 Key（见 [UPGRADING.md](UPGRADING.md)）；`manage` Key 不受影响。适用场景：CI/脚本免登录读取执行日志，同时不放开任务触发或写面。

**敏感面例外（任何 scope 均拒绝，401）**：`/api-keys`、`/auth/*`、`/users`、`/config` 仅接受用户 JWT——API Key 不能管理 API Key（防自我复制/提权），也不能改写系统配置。角色语义不适用：API Key principal 为 `{type:"apiKey", userId, scope}`，`@Roles(ADMIN)` 端点对 API Key 一律 403。

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/api-keys` | JWT | 列出我的 API Key（脱敏视图：id/name/keyPrefix/scope/expiresAt/revokedAt/lastUsedAt/createdAt，永不含哈希） |
| POST | `/api-keys` | JWT | 创建 `{name, scope, scopes?, expiresInDays?}`（`scopes` 为空格分隔扩展域词表，仅允许 `task:trigger`/`task:logs`；有效期 1~3650 天，缺省永不过期）；响应一次性回显 `plaintext`；审计 `apikey.create` |
| DELETE | `/api-keys/:id` | JWT | 吊销（软删，`revokedAt` 置位，不可恢复）；仅本人 Key（否则 404）；审计 `apikey.revoke` |
| POST | `/api-keys/:id/revoke` | JWT | 吊销别名端点（幂等） |
| DELETE | `/api-keys/:id/permanent` | JWT | **永久删除**（硬删，列表里彻底消失）；只允许删**已失效**的行——已吊销或已过期，活跃 Key 返回 409 `API_KEY_DELETE_ACTIVE_FORBIDDEN`（先吊销再删，保住 `apikey.revoke` 审计链）；仅本人 Key（否则 404）；审计 `apikey.delete`（detail 保留 name/keyPrefix 与删除时的失效依据） |

**吊销/过期即时性**：每次请求实时校验 `revokedAt`/`expiresAt`，吊销或过期后**同 Key 下一次请求立即 401**（统一文案 `Invalid or expired API key`，不区分未知/吊销/过期防枚举；精确原因写入审计 `apikey.auth_failure`）。`lastUsedAt` 节流更新（每 Key 每分钟至多一次，防写放大），首次使用写审计 `apikey.used`。

**curl 示例（CI/CD 触发任务）**：

```bash
# 创建（管理台 JWT 调用，一次性取得明文 Key）
curl -X POST http://localhost:3105/api/api-keys \
  -H "Authorization: Bearer <access_token>" -H "Content-Type: application/json" \
  -d '{"name":"ci-deploy","scope":"trigger"}'
# → {"id":1,"name":"ci-deploy","keyPrefix":"acf_ab12","scope":"trigger",
#    "expiresAt":null,"revokedAt":null,"lastUsedAt":null,...,"plaintext":"acf_<64 hex>"}

# 使用 API Key 触发任务（trigger scope）
curl -X POST http://localhost:3105/api/tasks/<taskId>/trigger \
  -H "Authorization: Bearer acf_<64 hex>" -H "Content-Type: application/json" -d '{}'

# 只读查询
curl http://localhost:3105/api/tasks -H "Authorization: Bearer acf_<64 hex>"

# 读取执行日志（readonly/trigger Key 需创建时携带 scopes="task:logs"）
curl http://localhost:3105/api/tasks/<taskId>/executions/<execId>/logs \
  -H "Authorization: Bearer acf_<64 hex>"

# 吊销后立即 401
curl -i http://localhost:3105/api/tasks -H "Authorization: Bearer acf_<64 hex>"
# → HTTP/1.1 401 Invalid or expired API key
```

---

## Applications — 应用管理

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/applications` | 是 | 查询全部应用列表（返回数组，无分页） |
| POST | `/applications` | 是 | 创建新应用（name/version/runtime 必填） |
| GET | `/applications/:id` | 是 | 获取应用详情 |
| PUT | `/applications/:id` | 是 | 更新应用信息（含 `webhookSecret` 配置） |
| DELETE | `/applications/:id` | 是 | 删除应用 |
| POST | `/applications/upload` | 是 | 上传应用包（multipart/form-data，按名称 upsert） |
| GET | `/applications/:id/versions` | 是 | 版本历史快照（无快照的历史数据回退展示部署记录）——DEP-01 后作为过渡期 alias 保留，统一追溯请用 `/applications/:id/releases` |
| GET | `/applications/:id/releases` | 是 | **统一发布追溯视图（DEP-01 新增）**：按版本聚合包地址与最近一次部署的状态/时间/触发方式，见下节 |
| POST | `/applications/:id/upgrade-all` | 是 | 对该应用**全部 RUNNING 部署行**（含 scheduled「仅部署」行——实证稳态即 RUNNING）触发滚动升级；**R2（部署模型评审 §4.4）** 新增 `includeStopped`（stopped 显式 opt-in，仅 all 策略）与按状态分组的 `coverage`/`skipped` 响应（在途行跳过明细）；`rollout` 灰度策略（DEP-02，缺省=all）不变，契约见「Rollout 灰度发布与健康检查（DEP-02/03）」节 |
| POST | `/applications/:id/sync-tasks` | 是 | 解析应用 manifest.json 自动注册任务 |
| POST | `/applications/:id/analyze` | 是 | AI 应用健康分析（聚合全部任务执行统计） |
| POST | `/applications/:id/set-current-version` | 是 | **R1（部署模型评审 §4.2）**：只按版本快照恢复应用当前字段，**不动部署行/设备**（响应 `dispatched:false`），契约见「应用版本动作（R1 §4.2）」节 |
| POST | `/applications/:id/deploy-version` | 是 | **R1（部署模型评审 §4.2）**：先做与 set-current-version 相同的字段恢复，再对部署行下发升级（缺省=全部 RUNNING 行；可按 `executorIds` 点名），契约见「应用版本动作（R1 §4.2）」节 |
| POST | `/applications/:id/rollback/:deploymentId` | 是 | **【deprecated alias】**下一版本删除；等价于 set-current-version + deploy-version（executorIds 缺省）的组合，行为与历史版本逐字节一致。新调用方请改用上面两个端点 |
| POST | `/applications/webhook` | 否（HMAC 签名） | CI/CD 触发发版部署；目标应用必须配置 `webhookSecret` 并使用 HMAC 签名 |

**上传应用包（POST /applications/upload）：**

multipart/form-data 字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `file` | file | 是 | 应用包，仅接受 `.zip`（扩展名 + ZIP 魔数双重校验），上限 200 MB |
| `name` | string | 是 | 应用名称，最长 100 字符（超限/缺失返回 400；非法字符写入磁盘时替换为 `_`） |
| `runtime` | string | 否 | 运行时类型，最长 50 字符；新建应用时缺省为 `python` |

- 请求经全局 ValidationPipe 校验（whitelist + forbidNonWhitelisted），携带未声明字段会返回 400
- 按名称 upsert：应用已存在则只更新 `packageUrl`（可选更新 runtime），不存在则创建（初始版本 `1.0.0`）
- **R5a 内容寻址存储（2026-10-24 起）**：`packageUrl` 由 `API_BASE_URL` 拼接生成，形如 `{API_BASE_URL}/uploads/packages/{appId}/{sha256}/{origName}.zip`——sha256 对上传字节流式计算，落盘路径即 `uploads/packages/<appId>/<sha256>/<origName>.zip`
  - **同字节天然去重**：同一字节重复上传解析到同一路径与同一 URL——已存在时直接复用既有文件（不重写，mtime 稳定），执行器侧按 URL 键控的 zip 字节缓存（executor-node `.pkg-cache`）跨版本重复执行全部命中缓存，不再重复下载
  - **首传原子落盘**：暂存文件经 tmp+rename 原子发布；原始文件名收敛为单段安全文件名（剥目录分量、非 `[A-Za-z0-9._-]` 字符替换为 `_`、上限 120 字符），表单 `name` 不再进入文件名
  - **清理语义**：版本快照仍按 URL 钉住包；内容寻址后同字节不同版本号共享同一路径，同版本重传/删除应用的清理按引用计数判定（无其他快照/应用行引用才删），并 best-effort 回收空 `<sha256>/`、`<appId>/` 目录
  - **旧数据兼容**：升级前上传的扁平文件 `uploads/packages/<name>_<ts>.zip` 原地保留，其旧 `packageUrl` 继续可访问/可清理，读路径不受影响
- **`API_BASE_URL` 未配置时直接返回 500（fail-fast）**，不再静默回退 `http://localhost:PORT` 生成不可达 URL
- **SEC-05 zip bomb 防护（400 拒绝）**：包落库前过中央目录结构守卫——解压比 / 条目数 / 单文件与总量声明上限（env `ZIP_MAX_*` 可调，默认 100 / 10000 / 512 MiB / 1 GiB / 嵌套成员 64 MiB）+ 嵌套 zip 探测 1 层；结构损坏（截断 / CD 尺寸篡改 / zip64 哨兵）同样 400（`Package rejected by zip-bomb guard (<violation>)`）
- **SEC-05 可选 clamd 扫描（`CLAMD_ENABLED=true` 时）**：上传包流式 INSTREAM 送 ClamAV；**fail-closed**——检出 400，扫描不可达/超时/异常 503（`antivirus scan is unavailable (fail-closed)`）；默认关闭零影响。行为细节见 docs/deployment.md「上传面 zip bomb 防护与病毒扫描」

**Webhook 发版请求体：**

> 该接口对 CI/CD 调用方公开（`@Public`），不需要用户 Bearer JWT。目标应用必须配置 `webhookSecret`，请求必须携带：
>
> - `X-AutoCodeFlow-Timestamp`: 当前 Unix 毫秒时间戳，允许 5 分钟窗口。
> - `X-Hub-Signature-256`: `sha256=<hex>`，其中 `<hex>` 为 `HMAC_SHA256(webhookSecret, "${timestamp}.${rawBody}")`。
>
> ⚠️ 所有鉴权失败路径（应用不存在 / 未配置 `webhookSecret` / 缺失签名或时间戳 / 签名错误 / raw body 缺失）**统一返回相同的 401**（`"Webhook authentication failed"`），不区分具体原因——防止应用名枚举。具体失败原因只写入服务端日志。

```http
POST /api/applications/webhook
X-AutoCodeFlow-Timestamp: 1700000000000
X-Hub-Signature-256: sha256=<hex>
Content-Type: application/json

{
  "appName": "my-app",
  "version": "1.2.0",
  "gitCommit": "abc1234",
  "triggerDeploy": true
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `appName` | string | 是 | 应用名称（需与已创建的应用名称完全匹配） |
| `version` | string | 是 | 版本号（语义化版本，如 `1.2.0`） |
| `gitCommit` | string | 否 | Git commit SHA，随版本一起记录 |
| `gitBranch` | string | 否 | Git 分支名 |
| `triggerDeploy` | boolean | 否 | `true` 时对所有 RUNNING 部署触发滚动升级，默认 `false` |

**成功响应：** `{ ok: true, updatedApp, triggeredDeployments }`

---

## Mutex Groups — 应用互斥组（MUTEX-01）

**问题背景**：一类自动化应用（如多个紫鸟浏览器操作应用）对同一外部资源做自动化——它们**互相之间**在同一台设备上必须串行，但与其它无冲突应用（接口类）照常并发，设备自身的 `maxConcurrentTasks` 槽位照常生效。

**调度语义（单一事实源）**：同一台设备上，同一互斥组的执行同时最多 `maxConcurrentPerDevice` 个（默认 1 = 组内串行）；**跨组互不影响、跨设备互不影响**。未挂组的应用行为与引入前逐字节一致。

**范围取舍**：只约束单播派发（`executeMode` 默认值）；broadcast 的语义就是刻意全机队同时跑，不参与互斥。互斥与任务既有路由（pinned / group / tags）叠加：先筛选候选设备，再在候选内做互斥占坑。

**排队语义**：所有候选设备的同组占用已满时，执行进入显式 `waiting` 排队态（不消耗 BullMQ 重试预算、不计入任务超时），由中台每 10 秒的唤醒扫描重新尝试派发；等待中的执行可被人工 kill / 取消，`blockStrategy=DISCARD/COVER_EARLY` 也将排队中的执行视作"上一轮还没跑完"。

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/mutex-groups` | 是 | 列出互斥组（应用表单下拉与组管理消费）。含 `applicationCount`（每组当前挂载的应用数，未挂为 0）——删组前据此判断影响面 |
| POST | `/mutex-groups` | 是* | 创建组：`{ name ≤64 唯一, maxConcurrentPerDevice 1..100 默认 1, scope device\|global 默认 device, description? ≤500 }`；重名 409 |
| PUT | `/mutex-groups/:id` | 是* | 更新 `name` / `maxConcurrentPerDevice` / `scope` / `description`（热生效——下次派发即按新值判定；改 `scope` 即时收紧或释放跨设备约束，在途 WAITING 由 sweep 重派自愈） |
| DELETE | `/mutex-groups/:id` | 是* | 删除组。组上仍挂应用时需 `?force=true`（否则 409 并告知挂载数量；删除后应用经 FK SET NULL 回到「不参与互斥」；在途执行按创建时的组快照走完） |

> *写面仅 ADMIN（`@Roles(ADMIN)`）；`GET` 任意登录用户可读。应用挂组走既有应用写面：`POST/PUT /applications` 的 `mutexGroupId` 字段（uuid，可空；组不存在 404）。执行行携带创建时的组快照（`task_executions.mutexGroupId`），组删除不影响在途执行。

> **CLI 面**（2026-10 补齐）：`acf mutex list | create | update | delete`（`delete` 支持 `-f/--force`），
> 挂应用仍走 `acf app update <appId> --body '{"mutexGroupId":"<id>"}'`。详见
> `packages/acf-cli/README.md`「应用互斥组」。

---

## App Deployments — 应用部署

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/app-deployments` | 是 | 分页查询部署列表，支持 `applicationId` 与 `approvalStatus`（DEP-04：pending_approval/approved/rejected/cancelled）过滤（`page` 默认 1，`pageSize` 默认 20、最大 100）——DEP-01 后作为过渡期 alias 保留，「按版本聚合部署信息」的统一视图用 `/applications/:id/releases` |
| GET | `/app-deployments/:id` | 是 | 获取部署详情 |
| GET | `/app-deployments/applications/:appId/events` | 是 | R4（部署模型评审 §4.1A）：应用的不可变部署事件流（append-only）。每个部署域写动作（deploy 新建/复用、审批三动作、upgrade、stop、remove、卡死扫死——2min cron：PENDING 5min、DEPLOYING/UPGRADING 30min 无更新）一行短事实快照；分页 `page` 默认 1，`pageSize` 默认 50、上限 200，按 `createdAt` 倒序。事件无外键、比部署行活得久（删除部署行后事件保留）。读面登录即可（与部署列表一致） |
| POST | `/app-deployments/applications/:appId/deploy` | 是 | 将应用分配到执行器部署；`executorId` 留空时自动选择在线且负载最低的执行器。**DEP-04：应用开启 `approvalRequired` 时本端点不派发**——冻结为 `approvalStatus=pending_approval` 的行（响应即带该状态），待审批通过后才推送执行器；待审批行占用 in-flight 名额（同应用至多一个待审批/在途部署，冲突 409） |
| POST | `/app-deployments/:id/upgrade` | 是 | 触发部署升级（overlay upgrade）。DEP-04：待审批行返回 409（未派发，出口仅审批三动作） |
| POST | `/app-deployments/:id/stop` | 是 | 停止运行中的部署。DEP-04：待审批行返回 409；P2-1（2026-10-25）：在途行（pending/deploying/upgrading）同样 409 `APP_DEPLOYMENT_STOP_IN_FLIGHT`——推送在途时被 stop 会落成「行永久 STOPPED 而设备进程在跑」，在途行的出口只有它自身的完成/失败链 |
| GET | `/app-deployments/approvals/pending` | 是* | DEP-04：待审批待办列表（ADMIN）——等价 `GET /app-deployments?approvalStatus=pending_approval` |
| POST | `/app-deployments/:id/approval/approve` | 是* | DEP-04：批准待审批部署（ADMIN）。第二人规则：审批者 ≠ 提交者（`approvalMeta.requestedBy`），违反 403；通过后走与 deploy 相同的推送链。body 可选 `{ reason ≤200 }` 进审批留痕与审计（`deployment.approve`） |
| POST | `/app-deployments/:id/approval/reject` | 是* | DEP-04：拒绝待审批部署（ADMIN）。第二人规则同上；行落 FAILED 终态（离开 in-flight），reason 进 `approvalMeta`/`statusMessage` 与审计（`deployment.reject`）。body 可选 `{ reason ≤200 }` |
| POST | `/app-deployments/:id/approval/cancel` | 是* | DEP-04：提交者撤回自己的待审批请求（ADMIN；非提交者 403——其他管理员想否决走 reject）。行落 FAILED 终态，审计 `deployment.cancel` |
| POST | `/app-deployments/heartbeat` | 否* | 执行器上报应用运行状态（`deploymentId` + `status`: running/stopped/failed） |

**deploy 请求体（均可选）：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `executorId` | UUID | 目标执行器；留空自动选择 |
| `runMode` | enum | `once` / `daemon` / `scheduled`；**缺省 `once`**（DEEP-AUDIT B·4.2 服务层归一，列缺省 daemon 只是直插兜底）。`once`=单次执行不重启；`daemon`=常驻、异常退出自动重启；`scheduled`=只下发代码不启动进程（由任务调度触发，即"仅部署"）。CLI `acf app deploy` 缺省显式传 `scheduled`（中台触发场景），见 [atlas cli.md](atlas/05-interfaces/cli.md) |
| `env` | object | 环境变量覆盖 |
| `startCommand` | string | 启动命令覆盖（留空使用 manifest entrypoint） |

**DEP-04 审批流语义：**

- 应用级开关 `approvalRequired`（`POST/PUT /applications` 传入布尔，默认 false）——开启后该应用的所有新 deploy 走审批；开关在 deploy 时快照生效，部署请求冻结后不受后续开关变化影响。
- 审批状态机：`pending_approval → approved`（推送链启动）/ `rejected`（FAILED 终态）/ `cancelled`（FAILED 终态）；`NULL = 非审批路径`（关闭审批应用的部署/升级行为与历史数据零变化）。
- 第二人规则在服务端强制：`approvalMeta.requestedBy`（提交者 userId）与审批动作主体比较；单管理员团队请勿开启审批（开启后将无人能批准自己的请求，可走 cancel 撤回）。
- 待审批行复用 `status=pending`，天然被部分唯一索引 `uq_app_deployments_application_in_flight` 约束——同一应用同时至多一个待审批/在途部署。
- 审批三动作均为原子认领（`UPDATE … WHERE approvalStatus='pending_approval'`）：并发双审批仅首者生效，后者 409。
- 迁移 `1790000000002`：`app_deployments.approvalStatus`/`approvalMeta` 可空列 + `applications.approvalRequired` 默认 false + 审批待办部分索引（幂等）。

> *heartbeat 使用 `X-Executor-Token` 请求头认证（按部署关联的执行器逐个校验 per-executor token，兼容旧共享 token），非用户 JWT。标注 * 的四个审批端点为 ADMIN-only（`@Roles(ADMIN)`）。
>
> **并发部署冲突（409）**：同一应用已存在 `pending` / `deploying` / `upgrading` 状态的部署行时，再次 `POST /app-deployments/applications/:appId/deploy` 返回 **409**（`already has an in-progress deployment... Wait for it to finish or cancel it first`）。应用层 findOne 预检与数据库部分唯一索引 `uq_app_deployments_application_in_flight`（并发插入竞态兜底，23505 → 409）双层拦截，两条路径返回同一冲突语义。等待在途部署完成（或升级结束）后重试即可。

---

## Releases — 统一发布追溯（DEP-01 新增）

`GET /api/applications/:id/releases?page=1&pageSize=50`（任意认证用户，默认 JWT）

**目标**：合并 `application_versions`（版本号/包地址/快照）与 `app_deployments`（部署时间/状态/执行器）两个语义面，**一行 = 一次版本发布**，「这次部署用了哪个包」一屏完成。纯只读聚合视图，**零 schema 变更**（不占迁移时间戳）。

**响应** `{ data: AppReleaseRow[], total, page, pageSize, truncated }`——`total` 为版本快照表行数（synthetic 部署聚合行不并入，属过渡期语义），`pageSize` 默认 50、**上限 200**（超出部分截断，防全表）。排序键 = 该版本最近一次部署完成时刻（无部署则为版本行创建时刻），降序。

- `truncated`（R4，部署模型评审 §4.7，2026-10-24）：**只增不改**的新字段。第 1 页 synthetic 聚合扫描到达 5000 行上限（`RELEASES_SYNTHETIC_SCAN_MAX_ROWS`）时 `true`——聚合以已扫描部分为准，可能不完整（此前静默截断，§P8）；未到上限或第 2 页起恒 `false`（synthetic 扫描只在第 1 页运行）。

| 字段 | 来源 | 说明 |
|------|------|------|
| `version` / `id` / `gitCommit` / `status` / `createdAt` / `sourceDeploymentId` | `application_versions` | `id` 为快照行 id；合成部署行时 `id=null` |
| `packageUrl` | 快照行 `snapshot.packageUrl` | 部署当时的包地址（历史语义，不回退应用当前值——当前值在 `GET /applications/:id`）；无快照行为 null |
| `deployedAt` / `latestDeploymentId` / `deploymentStatus` / `executorAddress` / `runMode` | 该版本 `deployedVersion` 匹配的**最近一次** `app_deployments` 行（`deployedAt ?? createdAt` 最大） | 同版本多实例/多次部署各计入 `deploymentCount`；无部署的版本行这些字段为 null（行仍出现） |
| `triggerType` | `app_deployments.triggerType` 列（FEAT-20，迁移 1790000000004）：`manual` / `upgrade` / `rollback` / `approval`（approve 动作产生的部署行）；存量行回退推导（升级指纹→`upgrade`、`deployedAt` 已置位→`manual`、否则 `unknown`、无部署 null） | 列值优先，推导仅兜底 |
| `operator` / `operatorSource` / `operatorMissingReason` | 部署行 `operator` 列（FEAT-20，写入=JWT 用户名；deploy/upgrade/rollback/approve 各写面均落）优先；存量行回退 `application_versions.createdBy` | `operatorSource` 标注命中面：`deployments.operator` / `application_versions.createdBy`；两处皆 null 时 `operatorMissingReason` 说明 |
| `synthetic` | — | 有部署记录但从未保存版本快照的历史数据（心跳竞态等）合成行，`deployedVersion=null` 的部署归一为一条 `version=null` 行；对齐 `/versions` 的 legacy fallback 语义，仅第 1 页参与 |
| `devices` | `executor_app_versions`（设备心跳上报的**设备级版本事实**，R3-A/迁移 1790000000063）× `executors`（名称/在线状态） | **R3-A（部署模型评审 §4.3，2026-10-24）新增，只增不改**：正在运行（`currentVersion === 行版本`）或本地保留（`行版本 ∈ retainedVersions`）该版本的设备清单，每项 `{executorId, executorName, currentVersion, retained, online, lastHeartbeat}`。无任何设备上报（旧执行器混合窗口期）恒为 `[]`。**注意**：`deploymentStatus`/`executorAddress`/`deploymentCount` 仍是**部署行推断**（渐进迁移保留），设备真实状态以 `devices` 为准；`lastHeartbeat` 即设备最后上报时刻，`online=false` 的事实可能已过期 |

> **旧端点过渡期保留（不删除、不重定向）**：`GET /applications/:id/versions`（版本快照/回滚消费面，携带 snapshot 与 deployCount）与 `GET /app-deployments`（逐部署行列表）与本端点数据同源；新前端一律消费 `/releases`，旧端点收口另立任务。admin-web `ApplicationDetailPage` 接入为后续轮工作（本任务只落 API 契约）。

---

## 应用版本动作：设为当前版本 / 下发到设备（R1，2026-10-24 部署模型评审 §4.2）

旧 `POST /applications/:id/rollback/:id` 把「按版本快照恢复应用当前字段」与「对全部 RUNNING 部署行下发升级」**捆绑为一个动作**——用户只想改回记录面时也被迫重启全部实例（评审 P6）。R1 将其拆为两个显式动作；旧端点保留一版作为 deprecated alias（内部仍是原 `rollbackApplication` 路径，行为逐字节不变），下一版本删除。语义对照另见 `docs/rollback-semantics.md`。

**`POST /api/applications/:id/set-current-version`**（ADMIN）——安全半边：

```json
{ "versionId": "<application_versions.id（uuid，非 version 号字符串）>" }
```

- 只按版本快照恢复应用当前字段（`version/gitCommit/gitBranch/packageUrl/env/entrypoint/manifest/runtime`，与 rollback 快照路径**同一映射与校验**）；**绝不读写部署行、绝不下发任何设备**，响应 `dispatched:false`。
- 校验与错误码与 rollback 快照路径一致：版本不存在 404（`APP_VERSION_NOT_FOUND`，不走 legacy 部署行回退）；属他应用 400（`APP_ROLLBACK_VERSION_OTHER_APP`）、无版本号 400、非 `released` 400。
- legacy 部署行（无版本快照的合成行）不支持本端点——只收版本快照主键。

**`POST /api/applications/:id/deploy-version`**（ADMIN）——下发半边：

```json
{ "versionId": "<uuid>", "executorIds": ["<uuid>", "..."] }
```

| 字段 | 必填 | 说明 |
|------|:----:|------|
| `versionId` | 是 | `application_versions.id`（uuid），须为 `released`——下发前先做与 set-current-version **完全相同**的字段恢复 |
| `executorIds` | 否 | 缺省 = 该应用**全部 RUNNING 部署行**（与旧 rollback 行为一致）；显式点名 = 仅对这些执行器对应的 RUNNING 部署行逐台下发（重复 id 幂等去重，上限 100） |

- 响应 `{ok, dispatched:true, version, versionId, upgraded:[{deploymentId, executorId, executorAddress}], skipped:[{executorId, deploymentId, reason, detail?}], updatedApp}`。
- 点名的执行器**无部署行**（`no_deployment`）、**行状态不可下发**（`not_running`，detail 带 `status=<行状态>`）或 **upgrade 链被拒**（`upgrade_rejected`，detail 带原因）时不抛错，进 `skipped` 明细；只有「版本快照校验失败」（不存在/他应用/未发布）才整单 4xx。
- 下发逐行走既有 `upgrade` 链（`Promise.allSettled` 容错），部署行触发痕迹落 `triggerType=rollback` + 操作人（JWT 用户名；缺省 `operator=null`，与旧 rollback 相同）。
- **既有 upgrade 语义披露（A-4）**：upgrade 会把部署行的 `startCommand` **覆写为恢复后的 `app.entrypoint`**——部署时自定义过的启动命令在升级后丢失，行上记录的是本次实际推送值。本端点不改此语义，只做披露。
- CLI：`acf app set-current-version <appId> <versionId>` / `acf app deploy-version <appId> <versionId> [--executors <id1,id2>] [-y]`。

---

## Rollout 灰度发布与健康检查（DEP-02/03）

**`POST /api/applications/:id/upgrade-all`**（ADMIN）：请求体全可选，**缺省（不传 body 或不传 `rollout`）= `all` 全量升级，既有语义逐字节保持**。批次本体是 admin-api 进程内状态（最低正确形态）：**服务重启即暂停灰度**——启动 sweep 把遗留 `pending/probing` 行标记 `failed`（`rolloutMeta.failureReason = "admin-api restarted — rollout batch not resumed"`），需人工重发；批次硬超时 15 分钟兜底收尾，canary 首批心跳确认宽限窗 120 秒。

```json
{ "rollout": { "strategy": "canary", "percentage": 34 }, "includeStopped": false }
```

| 字段 | 类型 | 缺省 | 说明 |
|------|------|------|------|
| `rollout.strategy` | `"canary" \| "all"` | `all` | canary=分批灰度；all=既有全量（同一 Promise.allSettled 路径） |
| `rollout.percentage` | int 1-100 | 50 | canary 首批台数 = `ceil(N × percentage%)`，**至少 1 台**、至多 N |
| `version` | string ≤64 | — | 版本定向（渐进回滚）。**等价于 `set-current-version` + `deploy-version` 的组合**（先按快照恢复应用当前字段再下发，会改写中台当前版本）——R1（§4.2）拆分出的两个端点是更明确的表达，建议改用新端点 |
| `includeStopped` | boolean | `false` | **R2（§4.4）**：all 策略下把 `stopped` 部署行一并纳入升级（stopped 可能是人为停用，故显式 opt-in）。canary 策略忽略该参数 |

**覆盖面（R2 §4.4，实证口径）**：默认升级目标 = 该应用**全部 RUNNING 部署行**。`scheduled`（仅部署待触发）行在执行器侧部署完成时即上报 `running`（`deploy.ts` scheduled 分支），行稳态就是 `RUNNING`，且卡死扫描（`detectStuckDeployments`）只扫 `pending/deploying/upgrading`、永不触碰 RUNNING 行（2min cron 一轮：PENDING 超 5min、DEPLOYING/UPGRADING 超 30min 无更新即判 FAILED；待审批行与 pull 未决命令行豁免）——因此 scheduled 设备**默认就在覆盖内**（升级 = 拉新包切 current，不启动进程）。真正掉出默认覆盖的：`stopped`（opt-in 后纳入）、`failed`（恒排除——失败多与环境相关，应走显式重新部署）、在途行 `pending/deploying/upgrading`（不可重入，**跳过并进 `skipped` 明细，不抛错**）。

**响应**：`all` 模式返回既有 `{ok, total, succeeded, failed}` **只增不改**——R2 起恒新增两个键：

```json
{
  "ok": true, "total": 3, "succeeded": 2, "failed": 1,
  "coverage": { "running": 1, "scheduled": 1, "stopped": 2, "failed": 0, "inFlight": 1 },
  "skipped": [
    { "deploymentId": "…", "executorId": "…", "status": "upgrading", "reason": "in_flight" }
  ]
}
```

- `coverage`：该应用部署行按状态分组计数（`running`=RUNNING 且非常驻定时模式；`scheduled`=RUNNING 且 runMode=scheduled；计数恒回显，与是否纳入升级无关）；
- `skipped`：在途行明细，`reason`：`in_flight`（在途部署/升级不可重入）/ `awaiting_approval`（待审批行，DEP-04 复用 pending 占坑）；
- canary 模式额外携带 `rollout: {batchId, strategy, canaryIds, promotedIds}`（首批失败时 `ok=false, failed=1`）；灰度集合维持「全部 RUNNING 行」口径，`includeStopped` 不扩（健康探测需要活进程）。

**canary 状态机（`app_deployments.rolloutState`，迁移 1790000000001，NULL=非批次路径）**：

```text
pending（升级指令已受理，等待心跳确认 RUNNING）
  → probing（心跳 RUNNING 确认；有 healthCheck 时逐台主动探测）
  → promoted（批次提升轮完成，心跳确认后终态）
pending/probing 任意环节失败 → failed（未回滚，含重启 sweep）
probing 探测通过前的已升级台，批次失败时 → rolled_back（自动回滚完成）
```

**批次失败判定与自动回滚（DEP-03）**——任一命中即暂停批次（无暂停队列，直接终态）：
1. 首批/提升轮 `upgrade` 触发抛错；
2. canary 台心跳上报 `failed/stopped`；
3. 心跳确认窗（120s）超时仍未 RUNNING；
4. 健康探测窗耗尽（`failThreshold` 次 × `interval` 间隔全失败）；
5. 批次硬超时（15min）。

失败时对**已触发升级且未失败**的部署行自动执行「重新部署上一版本」：取 `application_versions` 中该应用最近一个 `released` 且版本号 ≠ 该行当前 `deployedVersion` 的快照，恢复 snapshot 内 `version/gitCommit/packageUrl/gitBranch/env/entrypoint` 后走既有 `pushDeployToExecutor(upgrade)` 链；行落 `rolled_back`（`rolloutMeta.failureReason` 记录原因）。**无上一版本可回退时 fail-safe**：保持新版本运行并仅标记 `failed`（不人为打红可用部署）。注意：自动回滚只恢复单台 push 载荷，**不回写 applications 表当前版本**——全量回退请走 `POST /applications/:id/deploy-version`（先 set-current-version 恢复全局字段，再下发；R1 §4.2 拆分后的新口径）。

**健康检查声明（应用 `manifest.healthCheck`，落 applications.manifest jsonb，零新列）**：

```json
{ "healthCheck": { "path": "/health", "port": 8080, "interval": 5000, "failThreshold": 3, "timeoutMs": 3000 } }
```

| 字段 | 缺省 | 说明 |
|------|------|------|
| `path` | 必填 | 探活路径，必须以 `/` 开头；非法/缺失声明视为无健康检查 |
| `port` | 回退执行器地址端口 | 应用监听端口。**端口约定（侦察决策）**：平台对部署应用无标准探活端点，path/port 由应用用户提供；探针从 admin-api 侧主动发 `GET http://<executor-host>:<port><path>`（执行器零改动、零 bundle 重打） |
| `interval` | 5000ms（250-120000） | 重试间隔 |
| `failThreshold` | 3（1-60） | 连续失败次数判定不健康 |
| `timeoutMs` | 3000ms（100-30000） | 单次探测超时 |

- 探活成功判定：**HTTP 2xx-4xx 视为通过**（端口有活体即认为应用可路由）；5xx/超时/连接拒绝计失败；`maxRedirects=0`（302 不跟随）；探针不携带任何凭据。
- **manifest 无 healthCheck 或声明非法 → 跳过探测直接提升**（零破坏：无验收依据时阻塞灰度无意义，仅 warn 日志）。
- 多台 canary 时逐台探测（首批内每台心跳确认后各自起探测窗），任一台通过即提升其余台；解析（`parseManifestHealthCheck`）与分台（`canaryBatchSize`）为纯函数，宽松 fail-safe 语义（越界数值回退缺省，不 throw 中断升级链）。

---

## Tasks — 任务管理

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/tasks` | 是 | 分页查询任务列表，支持 status/name/runtime/`q` 过滤。`q` = 关键字检索（**任务名 OR 描述**，控制台搜索框用），`name` = 仅按任务名（向后兼容通道，CLI/MCP 用）；两者同时给出取交集，LIKE 元字符按字面量匹配 |
| POST | `/tasks` | 是 | 创建任务 |
| POST | `/tasks/import` | 是 | 导入任务定义（E-1，复用创建校验链；重名自动加后缀不覆盖；见下） |
| GET | `/tasks/:id` | 是 | 获取任务详情 |
| GET | `/tasks/:id/export` | 是 | 导出任务定义为可下载 JSON（E-1，attachment；见下） |
| PATCH | `/tasks/:id` | 是 | 更新任务配置 |
| DELETE | `/tasks/:id` | 是 | 删除任务（运行中执行将被强制终止） |

### 任务/应用属主写面守卫（NF-03 预研）

`tasks` / `applications` 两表带 `ownerUserId`（创建者用户 id，响应面透出）：

- **创建**：落当前用户 id（含 ADMIN 创建，可追溯）。
- **写面（PATCH/DELETE 及应用 PUT/DELETE）三态守卫**：ADMIN 全量放行；
  属主本人放行；其余（含 `ownerUserId=NULL` 的存量无主行、悬垂 id）→ `403`。
- **NULL 语义**：存量行不回填，`ownerUserId=null` = 无主，仅 ADMIN 可改。
- **范围**：配置写面 + 执行记录写面（`kill` / `analyze`）+ AI 排期建议；
  项目 editor/admin 亦可写本项目内的行（AUTH-02 叠加，只增放行）。
  `trigger` / `pause` / `resume`（含批量）**不走属主守卫**——只拒绝项目
  viewer（`assertCanOperate`），属主收紧待 ADR-013 产品拍板；读面过滤见
  AUTH-02 全量隔离。
- **机器面豁免**：发版 webhook（HMAC 鉴权）更新应用版本号不走属主守卫。
- **A2-B 起为运行时强制**：声明了「属主校验」的写端点若实际未执行校验，
  端点直接 `500`（缺省拒绝），而不是静默放行——详见
  `apps/admin-api/src/common/guards/write-guard-enforcement.interceptor.ts`。
| POST | `/tasks/:id/trigger` | 是 | 手动触发任务立即执行（可带自定义参数）。语义注记（F-10）：**PAUSED 任务照常成功**——暂停只停调度（移除定时器），手动/API/依赖触发不受影响，trigger 仅排除 DELETED |
| GET | `/tasks/:id/webhook` | 是 | 查询任务 webhook 状态（`{ enabled, url }`；secret 永不回传，FEAT-21） |
| POST | `/tasks/:id/webhook/enable` | 是 | 启用任务 webhook——生成密钥一次性回显 `{ url, secret }`（对已启用任务等价轮换） |
| POST | `/tasks/:id/webhook/rotate` | 是 | 轮换任务 webhook 密钥（旧密钥立即失效，新密钥一次性回显） |
| POST | `/tasks/:id/webhook/disable` | 是 | 停用任务 webhook（清空密钥，签名请求即刻 401） |
| POST | `/tasks/:id/pause` | 是 | 暂停任务（停止调度，不影响进行中的执行）。语义注记（F-10）：暂停后手动/API/依赖触发**照常成功**——暂停只停调度，不拦显式触发 |

**任务 webhook 入站触发（FEAT-21）：**

> 公开端点 `POST /api/webhooks/tasks/:taskId`（`@Public`，免 JWT），凭**任务级** webhook secret 做 HMAC 校验，签名纪律与发版 webhook 完全一致：
>
> - `X-AutoCodeFlow-Timestamp`: 当前 Unix 毫秒时间戳，允许 5 分钟窗口。
> - `X-Hub-Signature-256`: `sha256=<hex>`，其中 `<hex>` 为 `HMAC_SHA256(taskWebhookSecret, "${timestamp}.${rawBody}")`。
>
> 请求体与手动触发同形（`{ "params": { ... } }`，缺省用任务默认参数），params 覆盖任务默认参数落到本次执行。响应 200 = 已入队（返回 execution 行）；追加查询串 `?wait=1&timeout=N`（N ≤ 300，缺省 60）切**同步等待**——HTTP 挂起到执行终态，响应 `{ completed, execution }`（白名单视图：id/status/result/errorMessage/failureReason/startTime/endTime/duration/executorAddress/exitCode，无日志大对象）；超时 `completed:false` + 最新快照，不视为错误。限流独立档 60/min/IP（`THROTTLE_WEBHOOK_TTL/LIMIT` 可调）。
>
> ⚠️ 任务不存在 / webhook 未启用 / 签名失败**统一返回相同的 401**（`"Task webhook authentication failed"`）——taskId 枚举不可探测。密钥经 `POST /tasks/:id/webhook/enable` 生成（明文仅回显一次，服务端存 SEC-02 加密信封）。长任务的结果回传建议改用出站事件订阅（`execution.completed` / `execution.failed`，见事件订阅节）而非同步等待。
>
> **依赖链结果透传**：下游任务的 params 里声明 `$upstream`（整个上游执行上下文）、`$upstream.<dot-path>`（如 `$upstream.result.screenshot`），或**按依赖别名取数的 `$upstream("别名")` / `$upstream("别名").<dot-path>`**（G6，多上游 DAG 的唯一数据契约），依赖触发时自动替换为上游执行上下文的 {executionId, status, result, errorMessage, failureReason, startTime, endTime, duration, executorAddress, exitCode}——"跑应用 → 依赖任务回写结果"的链在平台内闭环；未声明哨兵的下游行为不变。失败边（`runOnUpstreamFailure`）、别名从哪来、未知别名如何解析、扇出的全部跳过条件 → 见本节末「依赖扇出与上游数据契约（G6）」。
| POST | `/tasks/:id/resume` | 是 | 恢复任务调度 |
| POST | `/tasks/batch/trigger` | 是 | 批量触发（部分失败不影响其他任务；兼容别名 `POST /tasks-batch/trigger`） |
| POST | `/tasks/batch/pause` | 是 | 批量暂停（兼容别名 `POST /tasks-batch/pause`） |
| POST | `/tasks/batch/resume` | 是 | 批量恢复（兼容别名 `POST /tasks-batch/resume`） |
| POST | `/tasks/batch/delete` | 是 | 批量删除（兼容别名 `POST /tasks-batch/delete`） |
| PUT | `/tasks/:id/glue` | 是 | 在线更新 GLUE 脚本（`{ source, language? }`） |
| GET | `/tasks/:id/stats` | 是 | 单任务执行统计（成功率、平均耗时、最近 20 次） |
| POST | `/tasks/:id/suggest-schedule` | 是 | AI 调度建议（响应含 `fallback` 标记，见下；**A2-B 起走属主守卫**：非属主非 ADMIN/项目 editor → `403`） |
| GET | `/tasks/:id/executions` | 是 | 分页查询该任务的执行记录 |
| GET | `/tasks/:id/executions/:execId` | 是 | 执行详情 |
| GET | `/tasks/:id/executions/:execId/report` | 是 | 执行报告+时间线一次拉取（OBS-04，见下） |
| GET | `/tasks/:id/executions/:execId/logs` | 是 | 按行分页获取执行日志（`fromLine` 默认 0，`limit` 默认 500、最大 2000；可选 `level` 过滤，见下） |
| GET | `/tasks/:id/executions/:execId/logs/stream` | 是 | SSE 实时日志流（并发上限，见下） |
| POST | `/tasks/:id/executions/:execId/kill` | 是 | 强制取消 running/pending 执行（**A2-B 起走属主守卫**：校验 execution 所属 task 的属主，非属主非 ADMIN/项目 editor → `403`） |
| POST | `/tasks/:id/executions/:execId/analyze` | 是 | 按需触发 AI 执行分析，结果落库并返回（**A2-B 起走属主守卫**，同上） |
| GET | `/tasks/executions/all` | 是 | 全局执行记录分页（status/taskId/taskName/executorAddress/时间范围） |
| GET | `/tasks/executions/:execId` | 是 | 按执行 ID 查详情（兼容别名，acf-cli / mcp-server 使用） |
| GET | `/tasks/executions/:execId/logs` | 是 | 按执行 ID 取日志（兼容别名；参数同上，含 `level`） |
| GET | `/tasks/scheduler/stats` | 是 | 调度器状态 |
| GET | `/tasks/:id/versions` | 是 | 任务版本列表 |
| GET | `/tasks/:id/versions/:v1/compare/:v2` | 是 | 两个版本的 diff |
| POST | `/tasks/:id/versions/:versionId/rollback` | 是 | 回滚任务配置到指定历史版本 |
| POST | `/tasks/:id/rollback` | 是 | Git 类型任务回滚到指定 commit |

**任务定义导入/导出（E-1）：**

任务定义的跨环境迁移通道。导出物即导入请求体，两端口径完全对称。

**GET `/tasks/:id/export`** —— 导出任务定义为可下载 JSON：

- 响应为 `application/json` **attachment**（`Content-Disposition: attachment; filename="task-<slug>.json"`），不经统一响应 envelope 包裹。
- 权限沿用 `GET /tasks/:id` 读面（JWT；AUTH-02 项目隔离同语义）。任务不存在 → `404`。
- 响应体形状（`schemaVersion` 钉 `"1"`，`exportedAt` 为 ISO-8601）：

```json
{
  "schemaVersion": "1",
  "exportedAt": "2026-10-05T00:00:00.000Z",
  "task": {
    "name": "Nightly sync",
    "triggerType": "cron",
    "cronExpression": "0 2 * * *",
    "runtime": "python",
    "runtimeVersion": "3.12",
    "params": { "db": "primary" },
    "dependencies": { "上游任务名": "task-uuid" },
    "maintenanceWindows": [{ "start": "30 2 * * *", "end": "0 4 * * *" }],
    "...": "全部用户可编辑定义键（= 版本快照键集合 − id）"
  }
}
```

- ⚠️ **secrets 红线（SEC-02）：secrets 绝不出现在导出物中——键与值 alike 整键剔除**。`secrets` / `webhookSecret` 键名（含嵌套形态）均不在导出物任何位置；实现为三层防线：① 显式白名单装配（secret 类键根本不在集合内）；② 运行时不变量 `assertNoSecretMaterial`（导出前递归扫描，任何 `/secret/i` 键名命中即 fail-closed `409`，宁可炸导出也不泄密）；③ 取数走 `GET /tasks/:id` 同一脱敏读路径（值先被掩码）。同理不含 `id` / `status` / `ownerUserId` / 时间戳等身份、运行态与审计列。

**POST `/tasks/import`** —— 从导出物创建任务：

- 请求体 = 导出物原样回放（`{ schemaVersion: "1", task: {...} }`，`exportedAt` 可选且须为 ISO-8601）。`task` 复用 **POST /tasks 的全量创建校验链**（`CreateTaskDto` 嵌套校验：cron/时区/枚举/params 体积/secrets 键名等与创建完全同源；全局 ValidationPipe whitelist + forbidNonWhitelisted 把未知键打成 `400`）。`schemaVersion` 只接受 `"1"`（`400`）。
- **重名策略：绝不覆盖同名任务**。名称冲突自动加后缀重试：`原名 (imported)` → `原名 (imported) 2` → `原名 (imported) 3` → …（上限 20 个候选，全部冲突 → `409`），不存在同名覆盖/更新语义。
- ⚠️ **secrets 红线对称语义**：导入物携带的 `secrets` 键被**整体忽略（绝不落库）**；导入任务 secrets 为空，响应 `warnings` **常驻**「需重新配置 secrets」提示；若导入物显式携带了 `secrets` 键，追加一条「该键已忽略」提示。
- 权限沿用 POST /tasks 创建面（登录 + 既有写守卫与归属校验）；`projectId` 指向无权写的项目 → `403`，项目不存在 → `400`（与创建同语义）。
- 成功 `201`（任务创建后为 **paused** 态，与 POST /tasks 一致）：

```json
{
  "code": 201,
  "message": "success",
  "data": {
    "taskId": "新任务 uuid",
    "name": "Nightly sync (imported)",
    "warnings": [
      "Task secrets are never part of the export/import payload (SEC-02 red line) — the imported task has NO secrets configured; reconfigure them via PATCH /tasks/:id before running it."
    ]
  }
}
```

- 错误码：`400` 非法载荷（缺 `task.name` / 超长 params / 未知键 / 非法 cron·时区·枚举 / `schemaVersion` 非 `"1"` 等）；`403` 无权写指定项目；`409` 全部候选名冲突。

**创建/更新任务策略字段：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `triggerType` | string | 是 | `cron` / `fixed_rate` / `api` / `manual` |
| `cronExpression` | string | 条件 | `triggerType=cron` 时使用的 5 字段 Cron 表达式 |
| `timezone` | string | 否 | Cron 调度使用的 IANA 时区，例如 `Asia/Shanghai`；留空使用服务端默认时区 |
| `fixedRate` | number | 条件 | `triggerType=fixed_rate` 时的执行间隔，单位秒；**上限 2147483 秒**（DTO `@Max` 强制：`tasks.fixedRate` 为 int4 列，且调度侧周期 ×1000 喂给 `setInterval`/Redis PEXPIRE 受 int32/int4 毫秒封顶） |
| `maintenanceWindows` | MaintenanceWindow[] | 否 | 任务级维护窗口（FEAT-06）：数组形态 `[{ start, end, description? }]`，`start`/`end` 均为 5 字段 Cron——`start` 最近触达时刻开窗、`end` 最近触达时刻关窗（半开区间 `[start, end)`）。命中窗口的**计划触发**（cron/fixed_rate/错失补偿等调度入队路径）被跳过并计入 `/metrics/scheduler` 的 `triggersSkippedMaintenance`，不建执行记录；手动/API 触发不受窗口约束。上限 10 条；窗口 Cron 按服务端本地时间评估。`PATCH /tasks/:id` 缺省 = 保留旧值，显式 `null` / `[]` = 清空 |
| `timeoutSeconds` | number | 否 | 任务执行超时，单位秒；推荐使用该字段 |
| `timeout` | number | 否 | 兼容旧字段，语义同 `timeoutSeconds` |
| `timeoutAction` | string | 否 | 超时后动作（CORE-04）：`kill`（缺省）/ `kill_retry` / `notify_only`。`kill` = 既有树杀语义，执行器到时强杀进程树并回调 `timeout` 终态；`kill_retry` = 同样树杀，但 admin 在超时终态落定后按任务既有重试预算（`maxRetry`/`retryDelay`，与 executor-restart / stale sweep 共用同一 re-enqueue 模式，触发类型 `timeout_retry`）追加一次新执行——预算耗尽退化为普通 `kill`，终态保持 `TIMEOUT`；`notify_only` = admin 不额外下发终止指令、只保证超时告警（告警由既有失败通知路径发出一次）。**边界**：`notify_only` ≠ 不超时——执行器自身的硬超时仍然生效，进程树仍会被执行器杀掉并回调，本策略只改变 admin 侧行为。`PATCH /tasks/:id` 缺省 = 保留旧值，显式 `null` = 回缺省 `kill` |
| `timeoutWarnRatio` | number | 否 | 超时预警阈值（CORE-04）：占 `timeout` 的百分数，整数 0–90。执行运行时长达到 `timeout × ratio / 100` 时发送一次 WARNING 级预警通知（复用 `notifyTimeout` 通道，受任务级静默窗口约束），每个执行**至多一次**；例如 `timeout=600`、`ratio=80` → 运行到 480 秒时预警。缺省/`null` = 未启用（存量任务零新通知）；运行态归一化时非 0–90 整数一律视为未启用 |
| `estimatedDurationSec` | number | 否 | 预估执行时长秒数（CORE-05）：整数 0–604800（7 天上限），`0`/缺省 = 未知。**任务侧属性**，仅参与调度侧执行器负载评分（长任务预估对繁忙执行器惩罚更高，长短混布时倾向把长任务派给更空闲的执行器，权重公式见 executor-score.util.ts）；执行链路（心跳/超时/统计）不消费该字段。`PATCH /tasks/:id` 缺省 = 保留旧值，显式 `null` = 重置为未知；版本快照随存（回滚不静默重置） |
| `maxRetry` | number | 否 | 最大尝试次数（BullMQ attempts），0–10；服务端会保证至少为 `1` |
| `retryDelay` | number | 否 | 重试退避起始延迟，取值 **0–86400 秒**（F-3：对齐 timeout 窗口防指数退避顶穿定时器 int32 毫秒线）；`0` 表示不配置队列 backoff。**CORE-02 抖动语义**：实际重试延迟 = `retryDelay × 1000 × 2^(attempt-1)` 的指数基座上加 **±20% 抖动**（admin-api `retry-backoff.util.ts` 纯函数，在四处 enqueue 边界算好整数毫秒传入 BullMQ），摊开同周期失败任务的的重试时刻（thundering herd）；`retryDelay<=0` 仍保持不延迟 |
| `retryableErrors` | string[] | 否 | 可重试错误类型白名单（CORE-02 已 UI 化，admin-web 表单暴露九类中文选项）。**消费语义**（task.processor RETRY-01）：非空白名单 = 仅白名单内的失败会被 BullMQ 重试——匹配规则为错误消息子串或 `failureReason` 分类值（大小写不敏感），未命中转 `UnrecoverableError` 烧尽预算；`null`/`[]` = 全部可重试（既有行为）。`PATCH /tasks/:id` 缺省 = 保留旧值，显式 `null` = 回到全量可重试。**边界**：`timeout` 类失败另有防双派发守卫，无论白名单如何配置都不会自动重试 |

**重试链路与 attempt 可视化（CORE-02）：**

- **attempt 语义**：`task_executions.retryCount`（0 起）标识该执行行是任务的第几次重试载体；详情页"重试预算"展示 `Attempt #N of M`（N = retryCount+1，M = maxRetry）与剩余预算。BullMQ 同执行行内的 job 级自动重试不产生新行。
- **重试链拼装**：重试链 = 同任务下 `retryCount` 递增的兄弟执行行（executor_restart / stale_recovery / timeout_retry 等 re-enqueue 路径创建）。前端复用既有 `GET /tasks/:id/executions`（按 `taskId` 查询）拉取兄弟行后按连续档拼装，中间档缺失在间断处截断；各次尝试展示状态/耗时/与上次尝试的间隔（下行 `startTime` − 上行 `endTime`）。
- **下次重试时间**：链上存在 PENDING 行时展示近似开跑时刻（行 `createdAt` + `retryDelay × 2^(attempt-1)` 指数基座，注明 ±20% 抖动）——BullMQ delayed job 的精确到期时刻不落库，此为近似值。
- **手动提前重试**：无专用端点；使用既有 `POST /tasks/:id/trigger` 手动触发（admin-web 执行详情页「重新触发」按钮）。
- **退避抖动纯函数**：`apps/admin-api/src/modules/task/retry-backoff.util.ts` `jitteredRetryDelayMs(retryDelaySec, attempt, random?, ratio?)`，输出 `[base×0.8, base×1.2]` 内整数毫秒，`retryDelay<=0` 返回 `0`（调用方省略 backoff）。
| `secrets` | object | 否 | 任务级凭据键值对（SEC-02，独立于 `params` 的普通运行参数）。**存储加密**：配置 `SEC_SECRETS_KEY` 后所有叶子值以 AES-256-GCM `enc:v1:<iv>:<tag>:<ciphertext>` 信封落库；未配置时降级明文并启动 warn 一次（零破坏升级路径）。**读取永久脱敏**：`GET /tasks`、`GET /tasks/:id` 响应中叶子值一律回 `******`（密文也不外泄），因此已保存的 secrets 不可经 API 回读。**派发语义（SEC-02 续）**：执行时解密后走**两条**通道——① 与 params 合并注入 `AUTOFLOW_<KEY>`（旧执行器只认这条，兼容红线）；② 作为载荷的独立 `secrets` 字段下发，由执行器按**原名**注入子进程 env（脚本写 `os.environ["FEISHU_APP_ID"]`、boto3 认 `AWS_ACCESS_KEY_ID` 等第三方 SDK 规范名即可直接读到）。凭据名称须匹配 `[A-Za-z_][A-Za-z0-9_]*` 且不得占用保留名（`PATH` / `PYTHON*` / `AUTOFLOW_*` 等），否则保存即 400。明文仅存在于派发 HTTPS 载荷与执行器内存，不落 `task_executions.params`。**PATCH 语义（逐键合并，非整体替换）**：字段缺省 = 全部保留；显式 `null` = 清空全部；对象内某键缺省 = 该键保留；叶子值 = `******` = 该键保留（读路径回传的掩码即"不改"）；叶子值 = `null` = 删除该键；其它值 = 加密覆盖。之所以必须逐键合并：读路径永久脱敏，控制台要显示既有键就必然持有掩码值，整体替换会把掩码当真实凭据落库（真实值不可逆损毁，而任务仍报"缺少凭据"）。存量行不做迁移加密——配置 key 后首次 update 自然转为密文 |
| `executorId` | string (UUID) | 否 | 任务级 executor pinning（第六轮）：设置后调度**仅**派给该执行器，绕过 group/tags/runtime 过滤，但仍受其并发槽位上限约束；该执行器离线/不存在时执行直接置 FAILED（failureReason 分别为 `executor_offline` / `unknown`）。与 `executeMode=broadcast` 互斥，同时提供返回 400。`PATCH /tasks/:id` 按**合并后的任务态**校验该互斥（第七轮 N17）：为 broadcast 任务补 `executorId`、或将已 pin 任务改为 `broadcast` 同样返回 400；显式传 `executorId: null` 可清除 pinning |
| `executorAffinityTags` | string[] | 否 | 执行器标签亲和（NF-04，第三态调度约束）：**OR 语义**——执行器持有**任一**亲和标签即成为派发候选，随后在命中集合内按 CORE-05 负载评分（loadScore）择优。与 `executorTags`（硬性能力要求，AND 子集语义）正交、可同配：先按 executorTags 剔除能力不达的执行器，再按亲和筛出意向集合。**调度顺序**：group/tags/亲和/反亲和过滤全部先于 loadScore 排序（先筛再按负载选）。**broadcast 组合**：broadcast 本为全体在线执行器，配亲和后广播**收窄为命中亲和标签的执行器子集**（pinning=唯一目标 / 纯 broadcast=全体 / broadcast+亲和=命中子集，此即第三态的价值）。候选过滤后为空时走既有「无可用执行器」失败路径（failureReason 归 `executor_offline`），不引入新失败状态。两列均设时为交集语义（亲和命中集再剔除反亲和命中）。`PATCH /tasks/:id` 缺省 = 保留旧值，显式 `null` / `[]` = 清除约束。默认 null = 无约束，存量任务行为零变化 |
| `executorAntiAffinityTags` | string[] | 否 | 执行器标签反亲和（NF-04）：**排除语义**——执行器持有**任一**反亲和标签即被剔除出候选。单发与 broadcast 均生效（broadcast 配反亲和 = 全体在线执行器减去命中标签者）。与亲和组合时先取亲和命中集再剔除反亲和命中（交集）；无亲和时独立生效。**调度顺序**与候选为空语义同 `executorAffinityTags`（过滤先于 loadScore；候选空走既有失败路径）。`PATCH /tasks/:id` 缺省 = 保留旧值，显式 `null` / `[]` = 清除约束。默认 null = 无约束，存量任务行为零变化。**边界**：`executorId`（pinning）绕过包括亲和/反亲和在内的一切过滤（pinning 语义本就是"仅此一个"）；`executorAppName` 精确指定路径与 group/tags 同面，同样不做亲和过滤 |

> 兼容说明：API 入参优先读取 `timeoutSeconds` 并落库到现有 `timeout` 字段；响应中可能同时包含历史字段 `timeout`。Python SDK 同时支持 snake_case（如 `timeout_seconds`、`retry_delay`、`max_retry`），Node/API wire format 推荐 camelCase。

**AI 调度建议响应（POST /tasks/:id/suggest-schedule）：**

```json
{
  "taskId": "uuid",
  "currentCron": "0 8 * * 1-5",
  "suggestedCron": "30 7 * * 1-5",
  "reasoning": "基于最近 50 次执行的成功率与耗时分布……",
  "fallback": false
}
```

- `fallback: true` 表示 AI 不可用或响应解析失败，`suggestedCron` 回退为当前 cron 值（服务端记录 warn 日志）；调用方可据此区分「AI 建议」与「回退值」。

**执行日志按级别过滤（GET /tasks/:id/executions/:execId/logs 及其兼容别名，OBS-03）：**

- 查询参数 `level`：可选，枚举 `ERROR` / `WARN` / `INFO` / `DEBUG`（严格大写）。日志行写入时从行文本推断级别（行首或时间戳后的 `[ERROR]`/`ERROR:` 等标注，大小写不敏感，`WARNING` 归一化为 `WARN`）并落库；过滤在 SQL 层等值下推
- **未知级别行（`level=null`：存量历史行或文本推断不到的行）在 `level` 过滤时一律不返回**；不传 `level` 时行为与引入前完全一致（含 null 行）
- 带 `level` 过滤时，`fromLine` 的语义从"物理行号游标"变为"**过滤后序列的偏移量**"（被过滤掉的行不占用分页窗口），响应中的 `totalLines` 与 `hasMore` 均按**过滤后行集**计算；不传 `level` 时保持既有"物理行号游标 + 全量 `totalLines`"语义
- 分页参数不变：`fromLine` 默认 0，`limit` 默认 500、最大 2000

**执行报告 + 时间线（GET /tasks/:id/executions/:execId/report，OBS-04）：**

执行详情「分析报告/时间线」面板的一次性载荷，单请求合并三类数据：

```json
{
  "execution": { "id": "uuid", "status": "failed", "createdAt": "...", "startTime": "...", "endTime": "...", "duration": 295000, "aiAnalysis": "...", "...": "task_executions 行原样" },
  "timeline": [
    { "phase": "created",  "at": "2026-09-07T01:00:00.000Z", "detail": "trigger=cron" },
    { "phase": "started",  "at": "2026-09-07T01:00:05.000Z", "detail": "executor=http://..." },
    { "phase": "finished", "at": "2026-09-07T01:05:00.000Z", "detail": "status=failed" }
  ],
  "report": { "id": 7, "triggerDay": "2026-09-07", "successCount": 10, "failCount": 3, "avgDurationMs": 42000, "...": "..." }
}
```

- `timeline` 三段（created→started→finished）由 `task_executions` 行的 DB 时间戳列（`createdAt`/`startTime`/`endTime`）直接映射，与 admin-api `execution-timeline.util.ts`、mcp-server `buildExecutionTimeline`（ECO-03）三端同语义；未到达的阶段 `at=null`（前端渲染「—」），不抛错、不二次推算
- `report` 为 `execution_reports` 表中该执行所在**日**的聚合行（按 `triggerDay` DATE 等值匹配执行 `createdAt` 的本地零点）；该表由 MetricsService 按日聚合懒写入，与单次执行无外键关系——**无行时 `report: null` 属正常态**，前端降级渲染提示而非报错
- 未知执行（或执行不属于该任务）返回 404，与 `GET /tasks/:id/executions/:execId` 一致

**SSE 日志流（GET /tasks/:id/executions/:execId/logs/stream）：**

- 响应为 `text/event-stream`，日志行以 `data:` 事件下发，结束时发送 `event: done` + `[DONE]`
- 两级并发上限：**单 execution 最多 4 个并发连接，全局最多 64 个**；超限在写出任何 SSE 响应头之前直接返回 **503**（不会产生半开的流）
- 客户端断开（连接 close）即释放槽位
- EventSource 无法携带请求头：**仅本日志流路径**支持 query 参数 `?ticket=<票据>` 认证（A5 起：票据由 `POST /auth/sse-ticket` 签发，30s TTL、type=sse_ticket；其它路径与其它 type 一律拒绝。更早的 `?access_token=<JWT>` 通道已撤销——它等价于把 15 分钟的全权令牌写进 nginx 日志）

### 依赖扇出与上游数据契约（G6）

任务依赖（`tasks.dependencies`）不是"画在图上的箭头"，它决定**下游何时被自动触发**和**下游拿到什么数据**。两件事都在这里定死；实现在 `apps/admin-api/src/modules/task/task.service.ts` 的 `triggerDependentTasks`（:4587）与 `injectUpstreamContext`（:430）。

**① 扇出入口与「失败边」开关**

- 入口：`handleCallback` 的 winner 分支（`task.service.ts` :6171-6182）在终态落定后调 `triggerDependentTasks(上游任务 id, 上游执行行 id, 上游终态)`。进这个入口的终态是 **5 个**：`success` 与 4 个失败终态 `failed` / `timeout` / `killed` / `cancelled`。
- **默认行为（`runOnUpstreamFailure` 缺省 `false`）**：只有上游执行 **SUCCESS** 才扇出下游——既有语义，逐字节未变。
- **`runOnUpstreamFailure: true`**：上游进入**失败终态**时本任务**也被扇出**（补偿 / 清理 / 回滚链）。字段定义：

| 落点 | 事实 |
|---|---|
| 列 | `tasks.runOnUpstreamFailure boolean NOT NULL DEFAULT false`（迁移 `1790000000079-AddTaskRunOnUpstreamFailure`；实体 `task.entity.ts:163`） |
| 写入 | `POST /tasks` / `PATCH /tasks/:id` 的请求体字段 `runOnUpstreamFailure`（`create-task.dto.ts:217`；`UpdateTaskDto extends PartialType(CreateTaskDto)`，故 PATCH 可改）；无独立端点 |
| 读出 | 任务响应 DTO `task-response.dto.ts:103`（布尔，恒有值） |

- **失败边 ≠ 忽略依赖**：扇出前每个下游仍过依赖闸门（`task.service.ts` `checkDependencies` → `dependency-gate.util.ts:57` `areDependenciesSatisfied`）——**全部**依赖的最新一次执行必须 `SUCCESS`；只有当该下游 `runOnUpstreamFailure=true` 时，`FAILED`/`TIMEOUT`/`KILLED`/`CANCELLED` 也算满足（`acceptFailure`，`dependency-gate.util.ts:36-54`），SUCCESS 与失败终态**混合**同样算满足。调度 misfire 补偿闸同口径（`scheduler.service.ts:985`），两条判定共用一个纯函数，不会各写一套。

**② 扇出的全部跳过条件（按代码顺序）**

1. 上游是失败终态、且该下游 `runOnUpstreamFailure !== true` → 根本不进候选集（`t.runOnUpstreamFailure === true` 内存过滤，`task.service.ts:4635-4640`）。
2. 依赖闸门未满足（某依赖最新执行既非 SUCCESS 也不被 `acceptFailure` 接受）→ `continue`。
3. 扇出去重 claim 被并发赢家抢走（短窗 CAS `claimDependencyTrigger`，两个上游几乎同时终态时只有一个赢家真触发）→ `continue`。
4. 下游 `blockStrategy=discard` 且同参执行在跑 → `409` → 回滚 claim + warn，**不计**扇出失败（该下游留待下一次终态重放）。
5. 注入后 params 总体积 > `TASK_PARAMS_MAX_BYTES`（65536，`params-size.util.ts:15`）→ **放弃注入**，按任务默认 params 触发（warn）——上游 result 过大不该阻断扇出。
6. 上游执行行读不到（历史/防御分支）→ 该上游的 `ctx = null`：`$upstream` / `$upstream.<dot-path>` **保留原字符串**（判定未命中，不注入）；别名哨兵里指向**这一个**上游的解析为 `null`，指向其它依赖的仍按「最新执行」解析。

扇出全部成功后才在上游执行行落 `depsFiredAt` 标记（`markDependencyFanoutComplete`）；失败/部分失败刻意不落，留给重复回调重放。失败边与成功边共用这一套标记。

**③ `$upstream("别名")`：多上游 DAG 的取数语法**

三种形态，可深嵌套在 params 的任意字符串位置（数组、嵌套对象内都会替换）：

| 形态 | 含义 |
|---|---|
| `$upstream` | 整个上游执行上下文（**"本次触发我的那一个"**上游） |
| `$upstream.<dot-path>` | 该上下文里的路径（`$upstream.result.screenshot`；落空取 `null`） |
| `$upstream("别名")` / `$upstream("别名").<dot-path>` | 按**依赖别名**取某个上游的上下文 / 其中路径 |

- **别名从哪来**：别名就是本任务 `dependencies` 映射的**键**——契约是 `Record<显示名快照, 上游任务id>`（`dependency-map.constraint.ts` 头注：**value 才是依赖任务 id**，key 是展示别名）。DTO 字段名就是 `dependencies?: Record<string, string>`，**没有**单独的 `alias` 字段。前端建链时 key 取上游任务名快照，同名冲突或快照缺失时降级为 key = 任务 id（`apps/admin-web/src/pages/task-dependencies.ts` `buildDependenciesPayload`）——所以**别猜名字，读该任务的 `dependencies` 键**。
- 语法约束（`task.service.ts:370` `UPSTREAM_ALIAS_SENTINEL_RE`）：必须双引号；别名 1–64 字符、不含 `"` 与 `\`；路径段限 `[A-Za-z0-9_.-]`；**大小写敏感**（`$Upstream` 不是哨兵，按普通字符串原样下发）。
- **未知别名 → `null`**（显式缺失，脚本侧可判空）：**不**保留哨兵字符串、也**不**报错——把哨兵当普通参数塞给执行器是更坏的失败模式。
- **多上游解析顺序**：不存在"同名字段合并"——命名空间就是别名本身，每个 key 独立解析。取哪一次执行分两种：
  - 本次触发链上**刚终态的那一个上游** → 直接用该执行行（与触发事件严格一致，失败边时就是那条失败行）；
  - **其它依赖** → 各自"最新一次执行"（`createdAt DESC` 批量 IN 查询，单次上限 `MAX_DEPENDENCY_EXECUTION_SCAN = 500` 行）。
  - 残余（如实记录）：别名取"最新执行"走的是批量扫描，**没有**依赖闸门那样的按依赖定向兜底查询——某个高频依赖把别的依赖最新行挤出 500 行窗口时，该别名解析为 `null`（闸门判定本身仍由定向兜底保证正确）。
- **legacy 与别名混用**：`$upstream` / `$upstream.<dot-path>` 永远指"本次触发我的那一个上游"，`$upstream("x")` 指别名为 x 的上游，两者可同时出现在同一 params 里（`__tests__/task.service.upstream-context.spec.ts`「别名与 legacy 混用」）。
- **手工/API/webhook 触发时**（无上游执行行）：别名哨兵 → `null`；legacy `$upstream` → **保留原字符串**（注入器判定"未命中"，params 原样下发）。要区分"未注入"与"注入了 null"，看触发方式，不要只看值。
- **未声明任何哨兵** → params 原引用返回，零拷贝、零新增查询（存量扇出逐字节不变）。

---

## Executors — 执行器管理

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| POST | `/executors/register` | 否* | 执行器注册（返回/绑定执行器专属 Token）。可选字段：`protocolVersion`（整数，协议版本）/ `dispatchMode`（`push`/`pull`）/ `interpreters`（解释器缓存池清单）/ `deviceFingerprint`（**协议 v3 起**，见心跳行说明）/ `deployedApps` 与 `installedPackages`（**R3-A，协议 v7 起**，设备级版本事实，语义与心跳完全一致——执行器重启后随注册先报一份，见下节「设备级版本事实」） |
| POST | `/executors/heartbeat` | 否* | 执行器心跳上报（携带 `restartedAt`/`startupId` 用于重启收敛）。可选指标字段：`cpuUsage` / `memUsage` / `diskUsage` / `networkLatency` / `runningTaskCount`（**已占槽位**，含 E-01 取件预留）/ `totalTaskCount` / `failedTaskCount` / `runningExecutionIds`（≤10000，`null`=旧版未上报；**在跑执行**的 id 清单，与 `runningTaskCount` 是两个账本）/ `reservedSlots`（**E-01-RPT，协议 v4 起**：pull 长轮询「已预留但尚未认领」的槽位数，非负整数且必须 `≤ runningTaskCount`（预留是已占槽位的子集，越界即拒绝采纳、库内原值不动）；**始终发送含 `0`**，`null`=旧版执行器未上报。**只用于展示与告警换算**：详情页据此显示「实际运行 = runningTaskCount − reservedSlots」并与 `runningExecutionIds.length` 比对，派发闸门仍只读 `runningTaskCount`——否则会重开 E-01 要关闭的超卖竞态）/ `deadLetterCount`（回调死信积压数，**0..100000** 非负整数，`null`=旧版执行器未上报该字段（区别于 `0`：已上报且无积压），`>0` 表示回调持续失败、载荷已落盘执行器本地 dead-letter）/ `maxConcurrentTasks`（1..10000 容量热更新）/ `deviceFingerprint`（**ARCH-36 / ADR-017 阶段 2/3，协议 v3 起**：稳定安装身份 `sha256(deviceId + ":" + installSalt)` 的 **64 位小写十六进制**。**阶段 3 起是 register/heartbeat 的行定位键**——命中即复用原行并更新 `address`（换 IP 不再产生幽灵行），`address` 降级为可达性元数据；未上报指纹的存量执行器由中台落 `legacy:{address}` 兜底键、仍按地址定位。缺省或形态非法一律**保留库内原值**——旧执行器或采集失败的执行器绝不会把已存指纹擦成 `null`）/ `deployedApps`（**R3-A，部署模型评审 §4.3 / 协议 v7 起**：设备级应用版本事实，见下节「设备级版本事实」）/ `installedPackages`（**R3-A/P10**：设备已安装的执行器包清单 `[{name,type,version}]`，≤100 项；三态语义与 `interpreters` 同款——缺省 → 保留 DB 旧值，`[]` → 已上报且无安装包，结构非法 → 整字段拒绝采纳；落 `executors.installedPackages` jsonb 列）。服务端对白名单外字段静默丢弃（防 mass-assignment），非法取值不落库 |
| POST | `/executors/token` | 否* | 执行器以注册凭证换取专属 Token。**副作用（register-on-token）**：若该 `address` 尚无执行器行（典型场景：compose 启动竞态下 register 失败——register 不会自动重试，heartbeat 对未知地址返回 404 也不建行），本端点会补建仅含 `address`/`appName` 的瘦行：`type`/`capabilities`/`maxConcurrentTasks`/`executorVersion` 等富元数据缺失（runtime 过滤对空 capabilities 全放行，故竞态窗口内该执行器可能被选中执行任意 runtime 任务），直到执行器进程重启重新 register 才补齐 |
| POST | `/executors/offline` | 否* | 执行器主动下线 |
| POST | `/executors/pull` | 否* | **PULL-THROTTLE（2026-12-01）**：pull 模式执行器的长轮询取件端点，走**机器面独立限流档** 600 次/分钟（按 `x-executor-address` 分桶，每台执行器独立计；`EXECUTOR_PULL_THROTTLE_LIMIT` / `EXECUTOR_PULL_THROTTLE_TTL` 可调）。旧行为是落全局默认 60/min——executor-python 的 pull 循环删掉顶部固定 `sleep(1)` 后，请求速率正比于任务完成速率（`max_concurrent_tasks(10) × 60 / 最短任务秒数(1) = 600`），60 会把高峰期打成 429 并使吞吐回落。**NAT 部署**：不带该头的旧执行器会退回出口 IP 桶并叠加，按「执行器数 × 600」上调 |
| GET | `/executors/:address/terminal-states` | 否* | **A6 死信对账（只读）**：返回该执行器上**已终态**的执行清单（`items[].{executionId,status,endedAt}` + `hasMore` + `serverTime`），按终态时间升序，供执行器核对本地回调死信目录。query：`since`（ISO-8601 水印，只回终态时间 `COALESCE(endTime, createdAt) >= since` 的行；缺省/非法回退 24h，最老钳到 30 天）、`limit`（1..2000，默认 500）。执行器据此分三层处置：命中清单→删死信；未命中且死信原因是重发预算耗尽→重新入队重发；未命中且是毒丸（超大/坏 JSON）或救回次数用尽→保留待人工。**严格只读**：不改执行行、不释放槽位、不写审计 |
| GET | `/executors` | 是 | 查询执行器列表（含在线状态） |
| GET | `/executors/picker` | 是 | **执行器选择器（轻量读面）**：部署模态/快速部署两个执行器下拉的专用数据源。只回下拉实际消费的 6 列（`items[].{id,appName,address,status,runningTaskCount,maxConcurrentTasks}`）+ `total`（全量行数，独立 COUNT）+ `truncated` + `limit`（`EXECUTOR_PICKER_LIMIT`=2000）。与 `GET /executors` 的区别：后者回全列实体投影（含 `runningExecutionIds`/`interpreters` 等重列）且 `take=500`（`EXECUTOR_LIST_LIMIT`）**静默截断**；picker 按 `createdAt DESC` 取前 2000 行，`total > items.length` 时 `truncated=true`——前端必须渲染「共 total 台，仅显示前 limit 台」显式告警（`execList.truncated`），**绝不静默截断**。RBAC 与 `GET /executors` 对齐（登录即可，无 `@Roles` 收紧；读面是 list 的严格子集） |
| GET | `/executors/groups` | 是 | 执行器分组列表 |
| GET | `/executors/tags` | 是 | 执行器标签列表 |
| GET | `/executors/install-cmd` | 是 | 生成执行器一键安装命令（返回 `{ cmd, token, adminApiUrl }`；第六轮起 `cmd` 为 `curl -fsSL <API_BASE_URL>/api/executors/install.sh \| bash -s -- --api-url ... --secret ...` 形式，脚本由后端承载；第七轮起服务端 `ADMIN_API_URL` 未配置时返回 **503**，不再生成裸机不可用的相对路径命令） |
| GET | `/executors/install.sh` | 否 | 一键安装脚本本体（`text/plain; charset=utf-8`，`@Public`：脚本不含密钥，secret 由用户 `bash -s --` 参数传入；与仓库根 `scripts/install.sh` 互为同步拷贝。第八轮 N24 根治：脚本恢复远程下载分支，从下方 artifact 端点拉取 `executor-node.tar.gz` 解压安装，下载失败回退项目 checkout 本地复制；支持 `--install-dir` 覆盖安装目录） |
| GET | `/executors/artifact/executor-node.tar.gz` | 否* | 执行器安装 artifact（`application/gzip`；`@Public` + 执行器共享 token 鉴权，**默认仅接受 `Authorization: Bearer <token>`**，缺失/无效或未配置 token 时 fail-closed 401）。产物由仓库根 `scripts/bundle-executor-artifact.sh` 生成（dist + package.json + 生产 node_modules），放置于 `EXECUTOR_ARTIFACT_DIR`（默认 admin-api 进程 `<cwd>/artifacts`）；未生成时返回 404。**SEC-2 起 `?token=<token>` 查询串形态默认拒绝**（查询串会进入 nginx/ALB access log、shell history、`ps` 与 Referer，而这是机队共享令牌）；仅当过渡开关 `EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT=true` 时该形态才可用，且每次命中打一条 warn 日志 |
| GET | `/executors/:id` | 是 | 获取执行器详情 |
| PATCH | `/executors/:id` | 是 | 更新执行器配置 |
| POST | `/executors/:id/reload-config` | 是 | 手动下发配置重载（manifest 同步）。使用幂等签发缓存中的当前 Token（不轮换）；**admin-api 重启后（签发缓存冷）对任一执行器的首次推送会失败一次**（`Failed to reach executor`——rotate-on-push 固有语义，执行器在一个心跳间隔内经出站 401 自愈对齐，稍后重试即可成功） |
| POST | `/executors/:id/rotate-token` | 是 | 轮换执行器专属 Token（新 Token 仅在本响应展示一次）。**R10 起 executor-node 在线自动对齐，无需重启/重新注册**：手动轮换后，node 执行器下一次出站请求（心跳/回调，默认 ≤30s）收到 401 时立即以注册凭证重取 `POST /executors/token`，在同一往返内采纳新 Token 与匹配的 tokenHash（N26 回调 HMAC 密钥）并重试原请求一次。**executor-python 自 R11 起同样具备 401 即时自愈**（`request_with_self_heal`：出站心跳收到 401 时立即重取 `POST /executors/token`，在同一往返内采纳新 Token 与匹配的 tokenHash（N26 回调 HMAC 密钥）并重试原心跳恰一次）——两端收敛均 ≤ 一个心跳间隔（默认 30s）。`rotateToken` 同步播种幂等签发缓存，故执行器采纳的正是本响应展示的 Token（不产生二次轮换）。窗口内以旧 tokenHash 签发的 `v1.` 回调 token 仍验签失败（401，`v1_bad_signature`）；两端配置相同 `EXECUTION_CALLBACK_SECRET` 的部署不受轮换影响 |
| POST | `/executors/:id/set-offline` | 是 | 管理端强制将执行器置为离线 |
| DELETE | `/executors/:id` | 是 | 删除执行器（返回 204） |
| GET | `/executors/:id/executions` | 是 | 查询该执行器上的执行记录 |
| GET | `/executors/:id/metrics` | 是 | 执行器运行指标 |

> *执行器接口使用执行器专属 Token / 安装凭证认证，非用户 JWT。

### 设备级版本事实（R3-A，心跳/注册可选键 `deployedApps`，2026-10-24 部署模型评审 §4.3）

上表 register/heartbeat 行 `deployedApps` / `installedPackages` 键的载荷与落库语义展开：

```jsonc
{
  "deployedApps": [
    {
      "appId": "5f8a3c2e-9b41-4d6a-a1b2-c3d4e5f6a7b8",   // 部署时的 applicationId
      "currentVersion": "1.2.0",        // 设备 current 软链指向的版本；无 current → null
      "currentReleaseKey": "1.2.0-3f9d2b7a-deploy-8t4",  // current 指向的 release 目录名
      "retainedVersions": ["1.2.0", "1.1.0"],  // releases/ 下仍保留的版本集合（prune 后）
      "runMode": "daemon",              // once | daemon | scheduled | null
      "lastDeployedAt": "2026-10-24T08:00:00.000Z"      // ISO；无记录 → null
    }
  ]
}
```

**落库与语义**（全部可选键，旧执行器不带则行为逐字节不变）：

- 落新表 `executor_app_versions`（迁移 1790000000063；`(executorId, applicationId)` 唯一，行 = 一份最新设备事实，非历史流水）；执行器行删除/应用删除时 FK 级联清理。
- **整替**：心跳带 `deployedApps` → 该执行器全部事实行按数组整体替换（**不在数组中的应用行删除 = 设备已卸载**）；`[]` = 设备上无任何已部署应用（清空）。
- **键缺失 → 完全不动**（fail-honest「无数据」而非清空——旧执行器与新执行器共存窗口期的兼容性红线）。
- **校验闸**（结构非法 → **整字段拒绝采纳** + warn，既有行保留）：≤50 项；`retainedVersions` 每项 ≤20；字符串长度上限（版本 ≤128 / releaseKey ≤255 / appId ≤64）；同一 appId 重复上报拒绝（全量快照无法裁决先后）；`lastDeployedAt` 非 ISO 可解析拒绝。超限**拒绝而非截断**——`deployedApps` 是全量快照，截断会让整替语义删错行。
- 幂等：同一载荷重复心跳不重写未变化的行（`lastReportedAt` 只在行内容变化时刷新；设备活性看 `executors.lastHeartbeat`）。
- **消费面**：`GET /applications/:id/releases` 的 `devices` 字段（设备徽标）；派发面版本跟随 `resolveVersionFollowPackage` 切换为「设备上报 `currentVersion` 优先、无上报行/null 回退部署行推断」（评审 §九 9.3-1——两套设备当前版本并存会打架，事实源永远比部署行新鲜）。

---

## Executions — 执行记录

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/tasks/executions/all` | 是 | 全局分页查询执行记录（见 Tasks 章节） |
| GET | `/tasks/executions/:execId` | 是 | 按执行 ID 查询执行详情 |
| GET | `/tasks/executions/:execId/logs` | 是 | 按执行 ID 分页获取日志 |
| POST | `/executions/callback` | 否* | 执行器批量上报执行最终状态（成功/失败） |

> *回调接口使用执行器 Token 认证，请携带 `Authorization: Bearer <executor_token>`（该路由豁免全局限流）。请求体为数组（**最多 100 条**，超出返回 400），每条必须携带 `executorAddress`；服务端按地址逐个校验执行器 Token——**多执行器批次不允许使用共享 token 兜底**。
>
> **行身份（协议 v6 起，ADR-017 阶段 3 方案 C）**：每条可选携带 `deviceFingerprint`（稳定安装身份，与 register/heartbeat 同值）。服务端按**三级阶梯**判定回调归属：① `deviceFingerprint` 解析出的行 → ② 所持凭据所属行（仅 per-executor 令牌）→ ③ `executorAddress` 相等；拿到行身份后要求 `row === task_executions.executorId`，不一致即拒（`executor_identity_mismatch`）。字段**可选**，缺省时逐级回落、**绝不拒绝合法回调**。
>
> **N23：per-execution 回调 token（任务代码安全回调）**。除执行器 Token 外，本端点还接受执行器为单次执行签发的一次性 HMAC token：`Authorization: Bearer v1.<executionId>.<expiresAtUnixSec>.<hmacHex>`，由 executor-node 以 `AUTOFLOW_CALLBACK_TOKEN` 注入任务子进程（签名密钥优先级 = `EXECUTION_CALLBACK_SECRET` → 注册/取 token/心跳响应采纳的 per-executor tokenHash（N26/R9；R10 起手动轮换后 ≤ 一次心跳内自动对齐）→ 执行器共享 token；`key = HMAC-SHA256(secret, "autocodeflow:execution-callback:v1")`，`hmacHex = HMAC-SHA256(key, "v1.<executionId>.<expiresAtUnixSec>")`）。校验规则（全部 fail-closed）：签名与 TTL 有效、**批次内每条 item 的 `executionId` 必须与 token 绑定的一致**、每条仍须携带 `executorAddress`（服务层再与执行记录的执行器地址比对）。token 过期即失效，不能伪造为共享 token，也不授权其他执行。共享 token / per-address token 路径完全保留（向后兼容旧执行器）。
>
> 取消/终止执行请使用 `POST /tasks/:id/executions/:execId/kill`（见 Tasks 章节）。
>
> **执行失败原因（failureReason）枚举**（`ExecutionFailureReason`，执行详情/全局执行列表响应字段）：
> `package_fetch_failed`（应用包拉取失败）/ `script_error`（脚本异常，任务回调默认值）/ `timeout`（超时）/ `executor_offline`（pinning 执行器离线）/ `executor_restart`（执行器重启中断）/ `stale_recovered`（失联回收——stale sweep 赢得 RUNNING→FAILED 条件更新、兑现重试预算时标记，区别于执行器回调上报的 `unknown`，便于排查"worker 崩溃型故障 + sweep 兑现重试预算"链路）/ `killed`（被 kill 接口强制取消）/ `unknown`（执行器回调未给出原因）。

---

## Distributed Tracing — 分布式追踪契约（OBS-01）

平台在 `OTEL_ENABLED=true` 时启用跨三端（admin-api → 执行器 → 回调）的 W3C Trace Context 贯穿。**默认 `false`——零开销零行为变化**（不生成 traceId、不带头、不落库，执行行 `traceId` 保持 null）。范围上**只用 `@opentelemetry/api`**（轻量 API 包，不引 `sdk-*`/exporter——无稳定 collector 部署）；注意该包**当前零 import**，它是刻意的 SDK 挂载锚点（且 `prom-client` 已传递依赖它）。span 树在 admin-api 进程内管理并输出结构化日志（`[trace] start/end` 行）；接 Jaeger/Tempo 的升级路径见 deployment.md「OTEL / Jaeger」段。

**traceparent 头契约（W3C Trace Context，版本 00）：**

| 链路段 | 方向 | 头 | 说明 |
|---|---|---|---|
| dispatch | admin-api → 执行器 | `traceparent: 00-<traceId32>-<spanId16>-01` | executor.service 派发 `POST /api/execute` 时注入；执行器读取并注入任务 env `AUTOFLOW_TRACE_ID`（任务代码可读做下游关联；用户 params 不可覆盖） |
| callback | 执行器 → admin-api | `traceparent` 同上 | 执行器终态回调 `POST /executions/callback` 回传（批次内第一个携带 traceparent 的执行决定头值）；admin 解析 trace-id 与执行行落库值同源关联 |

**落库与展示：** trace-id（32 hex）在触发/入队侧生成并落 `task_executions.traceId`（可空列，迁移 `1789900000003`，附索引）；执行详情 API 响应携带该字段，管理台执行详情页「执行信息」卡在其有值时展示追踪标识与「复制 traceId」按钮（复制的值可直接粘贴到 Jaeger/Tempo 检索框）。畸形/非法 traceparent 头一律 **fail-open** 丢弃（不阻断派发与回调主链）。

**span 埋点（进程内，日志形态）：** `task.trigger` / `task.enqueue`（手动触发入队）、`scheduler.enqueue`（调度入队）、`dispatch.http`（派发出站 HTTP 前后）、`callback.receive`（回调受理）。未来挂载 SDK TracerProvider 后这些点位即升级为真实出站 span。

**executor 侧行为（两执行器一致）：** 读取头 → 记录日志（trace-id 段）→ 注入 env → 回调回传。执行器侧**不做完整 span 树**（缩水声明：span 记录仅 admin-api 侧，执行器只做 traceId 关联与回传）。

---

## Artifacts — 执行产物（FEAT-05）

执行器任务可在其工作目录约定的 `artifacts/` 子目录写入交付物（截图 / 报表 / CSV 等）。任务结束时双执行器（executor-node、executor-python）会：

1. 扫描 `<workDir>/artifacts/`（仅顶层普通文件），构造清单 `[{ name, size, sha256 }]`——**上限 20 个、单文件 ≤ 100 MB**，超限 / 非法名 / 子目录一律跳过并记日志；
2. 逐文件 multipart PUT 上传到下方"上传"端点（复用执行器回调的同一 token 做机器鉴权）；
3. 把**实际上传成功**的清单随终态回调 `POST /executions/callback` 的 `artifacts` 字段上报，服务端落库到 `task_executions.artifacts`（jsonb 可空列，缺省不覆盖为 null）。

> ⚠️ **best-effort 铁律**：产物收集 / 上传的任何失败都只记日志，**绝不阻塞、绝不改变任务终态**。artifacts 永远不是任务成败的一部分。管理台任务文件可通过环境变量 `AUTOFLOW_ARTIFACTS_DIR`（执行器注入）定位写入目录。

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| PUT | `/executions/:execId/artifacts/:name` | 否* | 执行器上传单个产物（multipart `file` 字段，复用包上传通道形态；body 上限 100 MB）。可选 `?sha256=` 与实际字节交叉核对，不符返回 400 |
| GET | `/tasks/executions/:execId/artifacts` | 是 | 读取执行记录的产物清单（来自终态回调落库的 `artifacts`） |
| GET | `/tasks/executions/:execId/artifacts/:name` | 是 | 流式下载单个产物（JWT）；`name` 必须是裸安全文件名，服务端二次校验防路径穿越，文件缺失返回 404 |

> *上传端点豁免全局 JWT（`@Public`），v2.0.0（SEC-1）起默认**仅接受与该执行行 `executorAddress` 绑定的 per-executor 动态令牌**（`validateTokenByAddress`）；直接携带共享令牌（`EXECUTOR_SECRET`）默认返回 **403 `ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN`**（`reason: shared_token`）。仅当显式开启过渡兼容开关 `EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN=true` 时才临时放行共享令牌并打印 `SEC-1 兼容模式` 告警（升级过渡完毕后应关闭，见 [UPGRADING.md §6.4/§7.2](UPGRADING.md)）；执行行不存在返回 404，凭据均不匹配返回 401。
>
> **存储与生命周期**：产物字节落在 admin 的 `uploads/artifacts/<execId>/<name>`（与执行器安装包同 `uploads` 卷；根目录可用 `LOG_ARTIFACT_DIR` 环境变量覆盖，缺省回退该 uploads 路径）。每日 03:45 的 TTL 清理服务复用 `LOG_RETENTION_DAYS`（默认 30 天），按子目录最旧文件 mtime 超期即整目录回收——与日志保留策略搭车，无需单独配置。

---

## Task Templates — 任务模板（CORE-03）

常用任务形态（定时备份 / 健康巡检 / 数据同步 / 日志清理 / Webhook 探活）固化为模板。迁移 `1789800000000` 建表并幂等 seed 5 个官方模板（`INSERT ... ON CONFLICT (key) DO NOTHING`），五个 key（`scheduled_backup` / `health_check` / `data_sync` / `log_cleanup` / `webhook_ping`）与 mcp-server `TASK_TEMPLATES`（ECO-03）**同一口径**，避免 admin 与 MCP 两套模板语义漂移。

- `config` 是**合法 CreateTaskDto 子集**（省略 `name`）：落库与实例化前都走 `plainToInstance + validate`（whitelist + forbidNonWhitelisted，与全局 ValidationPipe 同口径）复检，多余键 / 非法值直接 400，防脏模板。
- `POST /task-templates` 创建**自定义模板**；官方模板不可删（403）。
- 「从模板创建任务」语义（模板 config 作默认、请求体显式字段覆盖）由独占端点 `instantiate` 承担（复用 `TaskService.create`；`POST /tasks` 本体不带 `templateId`）。

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/task-templates` | 是 | 模板列表（官方在前、自定义在后），返回 `TaskTemplate[]` |
| GET | `/task-templates/:id` | 是 | 单个模板（创建表单预填取 `config`）；不存在 404 |
| POST | `/task-templates` | 是 | 新建自定义模板（body：`name` 必填 ≤128 / `description?` ≤500 / `category?` ≤32 / `key?`（缺省由 name 规整，1-64 位 `[A-Za-z0-9_-]`）/ `config` 必填对象）。config 非法 400、key 重复 409 |
| POST | `/task-templates/:id/instantiate` | 是 | 一键建任务：模板 config 展开为默认值、body 显式字段覆盖（至少提供 `name`；body 内 `templateId` 键被剥离防越权）。合并载荷经 CreateTaskDto 语义校验后走标准任务创建路径，返回创建的任务；缺 name / 非法载荷 400，模板不存在 404 |
| POST | `/task-templates/import` | 是 | 导入一份模板清单（`manifest.json`，或 `registry.json` 里的一条）并落成一行**自定义**模板。清单键集合封闭：未知键（含 `hook` / `command` / `glueSource` 这类可执行片段）400；`config` 走 CreateTaskDto 语义校验；key（= 清单 `name`）已存在 **409**（幂等语义的创建，**不是** upsert，不覆盖既有行）；非官方 key 且未提供 `config` 400。⚠️ 官方五 key 已被 seed 常驻 ⇒ 导入官方清单必然 409；且 Web / CLI / MCP 当前均无入口，只能直接调 HTTP |
| DELETE | `/task-templates/:id` | 是 | 删除自定义模板（官方模板 403，不存在 404），返回 `{ ok: true }` |

**TaskTemplate 响应结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | uuid | 模板 ID |
| `key` | string | 稳定标识（唯一；官方五模板固定 key） |
| `name` | string | 展示名（中文，如「定时备份」） |
| `description` | string? | 模板说明 |
| `category` | string? | 粗分类（备份/巡检/同步/清理/通知…），前端渲染 Tag |
| `config` | object | 合法 CreateTaskDto 子集（省略 name），实例化时作默认值 |
| `isOfficial` | boolean | 官方预置模板标记（官方不可删） |
| `createdAt` / `updatedAt` | timestamp | 时间戳 |

---

## Notifications — 通知渠道配置

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/notification/channels` | 是 | 查询所有通知渠道配置（内置渠道：email / slack / dingtalk / wecom / feishu / webhook）。读面对 password/secret/token 类字段脱敏为 `***`（N11）；URL 值内 query 参数名命中同类规则的（如 `?access_token=...`）其值也脱敏（N32，第九轮） |
| PATCH | `/notification/channels/:key` | 是 | 更新指定渠道配置（body: `enabled?`、`config?`）。合法 key：email / slack / dingtalk / wecom / feishu / webhook（N32 起 webhook 可配置，config 形状 `{ url: string }`；未知 key 返回 400）。发送时 webhook 渠道 URL 优先级（N37，第十轮修正）：显式 `webhookUrl` 请求参数 > 已保存**且渠道 enabled** 的 `url` > env 回退（webhook 渠道无 env 项）——渠道 disabled 时已保存 url 不生效，不再静默改道显式参数；掩码回显（`***` / `?…=***`）不会覆盖存储中的真实值 |
| POST | `/notification/channels/:key/test` | 是 | 向指定渠道发送测试消息（测试发送不套用渠道模板——payload 无 `vars`，与正式通知路径区分） |
| POST | `/notification/test` | 是 | 向多个渠道发送测试通知（body: `{ channels: string[], title, content }`）；全部请求渠道均 disabled → `success:false`（N29 空 results 报错，不再假 OK）。测试发送不套用渠道模板（FEAT-10） |

### FEAT-10 — 渠道级通知模板

渠道 config 新增两个**可选**键（随既有 `PATCH /notification/channels/:key` 保存，走内存注册表 + ChannelConfigStore 写穿，**零迁移**）：

| config 键 | 说明 |
|------|------|
| `titleTemplate` | 标题模板（可选，空串=未配置） |
| `contentTemplate` | 内容模板（可选，空串=未配置） |

**渲染规则**（`renderTemplate`，apps/admin-api/src/common/utils/render-template.util.ts）：

- 占位符语法 `{{variable}}`（两侧空白容忍，如 `{{ taskName }}`）；
- **变量集**：`{{task}}` / `{{taskName}}`（任务名）、`{{executionId}}`（执行 ID）、`{{failedReason}}`（失败原因/错误摘要）、`{{logs}}`（日志摘要，失败路径）、`{{duration}}`（执行时长 ms，成功路径）、`{{runbook}}`（运行手册链接，若任务已配置）、`{{level}}`（通知级别）、`{{taskId}}`、`{{aiAnalysis}}`、`{{content}}`；
- **单 pass 替换**：变量值中的 `{{...}}` 不再展开（阻断 `{{a}}→{{b}}` 递归注入——变量值来自不可信的任务日志/错误信息）；
- **未知变量保留原文**：`{{nope}}` 原样留在输出（配置拼写错误可见）；
- **8KB 输出上限**：超限截断并追加 `\n…[已截断: 超过 8KB 模板输出上限]`；
- 变量值 null/undefined 渲染为空串；数字 String() 化。

**生效语义（零破坏）**：

- 渠道未配置模板（或值为空串）→ 该渠道走既有固定拼串，行为不变；
- 发送方未携带模板变量表（如 admin 测试发送）→ 模板整体旁路；
- **fail-open**：渲染失败回退默认文案 + warn 日志，绝不阻断通知发送；
- 每渠道渲染独立副本（webhook 渠道与钉钉渠道可用不同模板），渲染副本不再携带变量表（不做二次渲染）。
| POST | `/notification/send` | 是 | 任务代码主动上报通知（autocodeflow-notify SDK 唯一入口，N22；第七轮落地，本行第十轮 N38 补文档）。body: `{ content（必填）, title?, taskName?, level?(info|warning|error|critical，默认 info), channels?(email|slack|dingtalk|wecom|webhook 子集), webhookUrl?, taskId? }`；`title` 缺省为 `[LEVEL] taskName`；传 `webhookUrl` 而未列 `channels` 时自动追加 webhook 渠道；`channels` 为空则按 `sendAll` 全渠道扇出。webhook 目标解析遵循上行的 N37 优先级链（显式 `webhookUrl` 优先，已保存 url 仅在渠道 enabled 时生效）。响应恒为 2xx + `{ success: true, results: { <channel>: sent|blocked|failed|skipped } }`——单渠道失败或 SSRF 拦截绝不 5xx 任务回调，逐渠道真实结果以 `results` 为准（`blocked`=SSRF 拒绝；`skipped`=无可用 URL/凭证） |

---

### Alerts — 告警入站路由（OBS-02，第十六轮新增）

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| POST | `/alerts/webhook` | 否（HMAC 签名） | Alertmanager v2 webhook 接收入口：把 Prometheus/Alertmanager 告警映射为平台通知并走**既有通知渠道**（email / slack / dingtalk / wecom / webhook）全渠道扇出（`sendAll`），不新建渠道类型 |

> 鉴权约定与 `POST /applications/webhook` 一致（`@Public` + HMAC）：
> - header `X-AutoCodeFlow-Timestamp`（毫秒时间戳，±5 分钟窗）+ `X-Hub-Signature-256: sha256=<hex>`，`<hex> = HMAC_SHA256(secret, "${timestamp}.${rawBody}")`；
> - secret 为环境变量 `ALERT_WEBHOOK_SECRET`；**未配置时端点 503 拒绝（安全缺省）**；所有鉴权失败统一 401（`"Alert webhook authentication failed"`），原因只写服务端日志。

请求体为 Alertmanager v2 JSON（`alerts[]` 带 `status` / `labels` / `annotations` / `startsAt`）。映射语义：

- `title = [Alert] <alertname> <firing|resolved>`（alertname 缺省 `unknown`）；多条告警合并为一条通知。
- `content` = 逐条告警的 labels / annotations 键值摘要 + `startsAt` + Alertmanager `externalURL`（如有）。
- **level**：任一 `firing` → `error`；全部 `resolved` → `info`（resolved 恢复通知也发）。
- **runbook 链接**（FEAT-11）：`annotations.runbook_url` 命中时追加 `Runbook: <url>` 段；`labels.taskId` 命中时查 `tasks.runbook` 拼接 `Runbook:` 段（查询失败降级，不阻断外发）。

响应：`{ ok: true, delivered: <n>, results: { <channel>: sent|blocked|failed|skipped } }`；全部渠道无人可投递（全 `skipped`）时返回 **502** + results 明细（让 Alertmanager 重试）。`alerts` 缺失/为空 → 400。

```json
POST /api/alerts/webhook
{
  "version": "4",
  "status": "firing",
  "alerts": [
    {
      "status": "firing",
      "labels": { "alertname": "PG_DOWN", "severity": "critical", "taskId": "task-abc" },
      "annotations": { "summary": "PostgreSQL 不可达", "runbook_url": "https://wiki.example.com/rb/pg" },
      "startsAt": "2026-09-07T05:00:00Z"
    }
  ]
}
```

Alertmanager 侧 route/receiver 配置样例与加签提示见 `docs/observability/README.md` §3.5。

---

## Event Subscriptions — Webhook 出站事件（FEAT-07，第十六轮新增）

平台事件可订阅后以签名 webhook 推送到外部端点（如 CI 在任务失败时触发流程）。事件沿 ARCH-21 领域事件总线派发，主链零改动。

**可订阅事件目录**（稳定契约，只增不改）：

| 事件名 | 载荷 `data` 主要字段 | 发布时机 |
|--------|---------------------|----------|
| `execution.completed` | `executionId` `taskId` `taskName` `status` `failureReason(null)` `durationMs` `finishedAt` | 执行以 SUCCESS 终态落库后（恰好一次） |
| `execution.failed` | `executionId` `taskId` `taskName` `status`(failed/timeout) `failureReason` `errorMessage?` `durationMs` `finishedAt` | 执行以失败类终态落库后（恰好一次） |
| `execution.killed` | 同 `execution.failed` 形状（`status="killed"`，`errorMessage="Manually terminated by administrator"`） | 管理员手动 kill 落库后（FEAT-18；通知面对齐 failed 语义） |
| `executor.offline` | `executorId` `appName` `address` | 执行器翻转 OFFLINE 落库后（心跳超时 sweep / 优雅停机 / 管理台置离线，三路） |
| `deployment.completed` | `deploymentId` `applicationId` `executorAddress` `status` `deployedVersion` `deployedCommit` | 部署心跳确认进入 RUNNING 终态落库后 |

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/event-subscriptions` | 是 | 列出订阅：ADMIN 看全部；普通用户看自己的 + 系统级（`userId=null`）。`secret` 恒脱敏为 `******` |
| POST | `/event-subscriptions` | 是（**仅 ADMIN**） | 新建订阅（SUB-SCOPE-01：出站 webhook 属管理面能力，已由「任何已登录」收紧为 `@Roles(ADMIN)`）。body: `{ url（必填，公网 http(s)）, eventTypes（1-10 个，取值=上表事件名）, secret?（≥16 字符；省略则服务端生成 64 字符 hex 并在**本次响应** `generatedSecret` 字段一次性回显） }`。url 经 SSRF 深校验（DNS 解析逐地址拒绝内网/环回/链路本地/云元数据）→ 400。R66/ADR-033 契约口径：`EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK=true` 时**仅放行 RFC1918 `privateIPv4`（`10/8`、`172.16/12`、`192.168/16`）**；`loopback`（`127.0.0.1`/`[::1]`/`localhost`）、`cgnat`（`100.64/10`）、`restricted` 与云元数据地址（`networkPolicy.metadataAddresses`，ADR-029）在**任何开关状态下恒拒**，默认 `false` 姿态不变 |
| PATCH | `/event-subscriptions/:id` | 是 | 更新（属主/ADMIN）。body: `{ enabled?, url?, eventTypes?, secret? }`（url 变更时再次 SSRF 校验） |
| DELETE | `/event-subscriptions/:id` | 是 | 删除订阅（属主/ADMIN），死信级联删除（FK ON DELETE CASCADE） |
| GET | `/event-subscriptions/:id/dead-letters` | 是 | 死信分页列表（属主/ADMIN）。`page` 默认 1，`limit` 默认 20、最大 100。行含 `eventType` / `payload`（发送时完整载荷）/ `error`（末次失败摘要）/ `attempts` / `createdAt` |
| POST | `/event-subscriptions/:id/dead-letters/:dlId/replay` | 是 | 手动重放：以订阅**当前** url/secret 重新签名派发**一次**（不自动重试）。成功 `{ ok: true }` 且死信删除；失败 `{ ok: false, error }` 且死信保留（可再次重放） |

**派发语义**：

- 事件到达 → 快照 `enabled=true` 的订阅 → 按 `eventTypes` 过滤 → 每订阅独立投递（单订阅失败不影响其他订阅，更不影响事件源）。
- **失败重试**：最多 3 次尝试（首次 + 2 重试），指数退避 1s / 2s / 4s（进程内 setTimeout 队列）；3 次全败 → 整包落 `event_subscription_dead_letters` 死信表 + 订阅行累加 `consecutiveFailures` / `lastFailureAt` / `lastFailureError`（成功派发即清零）。
- **投递请求**：`POST <url>`，`Content-Type: application/json`，超时 10s，**禁跟随 3xx 重定向**（SSRF 纪律——只访问经校验的首跳地址）。载荷信封：`{ "event": "<事件名>", "occurredAt": "<ISO 时刻>", "data": { ...载荷 } }`。
- 订阅 url 出站前二次 SSRF 复核（订阅可能被并发 PATCH）；被拒按确定性失败处理。

**签名校验（订阅方接入指南）** —— 与 `POST /applications/webhook` 发版 webhook 的约定**完全一致**：

- 头 `X-AutoCodeFlow-Event`：事件名（冗余于载荷 `event` 字段，便于路由）。
- 头 `X-AutoCodeFlow-Timestamp`：毫秒时间戳；订阅方应拒绝 `|now - timestamp| > 5 分钟` 的请求（防重放）。
- 头 `X-Hub-Signature-256`：`sha256=<hex>`，`<hex> = HMAC_SHA256(secret, "${timestamp}.${rawBody}")`——注意签名输入是 `${timestamp}.` 前缀拼接**原始请求体字节**（先 `Buffer.from(`${timestamp}.`)` 再拼 body，不是字符串层面分开哈希）。

Node.js 订阅方校验示例：

```js
const crypto = require("node:crypto");

function verifyWebhook(req, secret) {
  const timestamp = req.headers["x-autocodeflow-timestamp"];
  const signature = req.headers["x-hub-signature-256"];
  if (!timestamp || !signature) return false;
  // ±5 分钟窗口
  if (Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) return false;
  const expected =
    "sha256=" +
    crypto
      .createHmac("sha256", secret)
      .update(Buffer.concat([Buffer.from(`${timestamp}.`), req.rawBody]))
      .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  // 常数时间比较
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

Python 订阅方校验示例：

```python
import hmac, hashlib, time

def verify_webhook(raw_body: bytes, timestamp: str, signature: str, secret: str) -> bool:
    if abs(time.time() * 1000 - int(timestamp)) > 5 * 60 * 1000:
        return False
    expected = "sha256=" + hmac.new(
        secret.encode(), timestamp.encode() + b"." + raw_body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, signature)
```

> 快速上手：`POST /event-subscriptions` 传 `{ "url": "https://ci.example.com/hooks", "eventTypes": ["execution.failed"] }` → 从响应 `generatedSecret` 取出签名密钥（仅此一次可见）→ 用上面的校验方法在订阅方验证签名。验收路径：任务失败 → 订阅方收到带正确签名的失败事件（CI 触发部署场景）。

> **at-least-once 语义 + outbox（FEAT-19，第十七轮升级）**：事件到达即同步落 `event_outbox` 表（写成功即"已接收"），随后走进程内快速路径（首投 + 3 次退避）。`OutboxDispatcher` 启动时 + 每 5 秒（`EVENT_OUTBOX_ENABLED`，默认 `true`）扫描未派发行补投，复用同款签名/重试/死信语义；失败退避 5s 起指数封顶 5min，超过 20 次落 `event_subscription_dead_letters` 并标记行终态。**进程重启不再丢待投事件**。含义：①同一事件可能被投递多次（**快速路径部分失败**、补投窗口重叠、终态回写失败重投等），**订阅方必须幂等消费**；②冷订阅集期间到达的事件在订阅创建后不再补投（落库时刻的订阅集即投递对象），如需补投历史事件走 replay 端点人工触发。`EVENT_OUTBOX_ENABLED=false` 回退纯进程内派发（重启丢在途，不推荐）。
>
> **快速路径收口（本轮补强）**：快速路径对**全部匹配订阅都投递成功**时，会把该 outbox 行直接标记为已投递（条件 UPDATE，带"无活跃租约"谓词，避免与补投扫描抢同一行）——否则兜底行会必然被扫描再投一遍，订阅方平白承担双倍流量。因此重复投递收敛为「部分订阅失败/死信、或与扫描的租约竞态」两种情形。部分失败时**刻意不收口**（那一行必须留给扫描重试），此时已成功的订阅会再收一次，仍按 at-least-once 要求订阅方幂等。

---

## Metrics — 监控指标

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/metrics` | 是 | **Prometheus 抓取端点**（第七轮新增，prom-client）：text exposition format（Content-Type 由 registry 提供）。series：`autoflow_scheduler_ticks_total`、`autoflow_scheduler_tick_duration_ms_total`、`autoflow_scheduler_last_tick_duration_ms`、`autoflow_scheduler_triggers_total{result=claimed\|failed}`、`autoflow_scheduler_triggers_skipped_total{reason=lock_held\|db_claim\|inactive\|block_strategy}`、`autoflow_scheduler_dependency_triggers_total{result=claimed\|skipped}`、`autoflow_queue_depth{state=waiting\|active\|delayed\|failed\|completed}`、`autoflow_queue_up`（Redis 不可读时置 0、队列深度全部置 0）、`autoflow_execution_callback_auth_total{result=ok\|v1_expired\|v1_binding_mismatch\|v1_bad_signature\|legacy_shared_invalid\|missing_token\|bad_address}`（第九轮 N32 新增：`POST /executions/callback` 认证结果分类计数，per-execution `v1.` token 落地后的 401 排障观测；七个 result series 恒在、未计数时为 0）、`autoflow_scheduler_trigger_latency_ms_bucket{le=10\|50\|100\|250\|500\|1000\|2500\|5000\|+Inf}`、`autoflow_scheduler_trigger_latency_ms_sum`、`autoflow_scheduler_trigger_latency_ms_count`（CORE-06：定时触发 fixed_rate/cron 的 fire→入队延迟直方图；P99 查询 = `histogram_quantile(0.99, sum by (le, instance) (rate(bucket[5m])))`，avg = rate(sum)/rate(count)；Grafana row 5 面板已消费），以及进程默认指标（CPU/内存/GC，`METRICS_PROMETHEUS_DEFAULT_METRICS_ENABLED=false` 可关）。env 开关 `METRICS_PROMETHEUS_ENABLED`（默认 `true`；`false` 时本端点返回 404，用于多实例下避免重复抓取或安全收紧场景）。计数为进程内快照映射，多实例部署按 target 各自抓取 |
| GET | `/metrics/summary` | 是 | 系统概览统计 |
| GET | `/metrics/trend?days=` | 是 | 每日执行趋势（`days` 默认 7，上限 90） |
| GET | `/metrics/executors` | 是 | 执行器负载和状态统计 |
| GET | `/metrics/failures` | 是 | 最近失败执行列表 |
| GET | `/metrics/scheduler` | 是 | 调度器可观测性（第五轮新增）：tick 计数/耗时、trigger claimed/skipped/failed、依赖扇出 claim、BullMQ 队列深度、isLeader 与 pid/hostname（多实例区分）；进程内计数，重启归零。CORE-06 追加：`triggerLatencyCount/SumMs/Buckets`（与 TRIGGER_LATENCY_BUCKETS_MS 对齐的累计桶）与派生 `derived.avgTriggerLatencyMs`/`derived.p99TriggerLatencyMs`（直方图插值） |
| GET | `/metrics/stream` | 是 | **Dashboard 汇总 SSE 流（UI-14 第一阶段）**：`text/event-stream` 常驻推送，每 `METRICS_STREAM_INTERVAL_MS`（默认 3000）一拍快照。见下节 |
| GET | `/metrics/genai-traces` | 是 | 查询 GenAI OpenTelemetry 追踪摘要列表（支持 `/metrics/genai-traces/config`、`/metrics/genai-traces/:traceId`、`POST /metrics/genai-traces/export-otlp` 导出脱敏 OTLP/JSON 与 SHA-256 摘要） |

**SSE 汇总流（GET /metrics/stream，UI-14 第一阶段）：**

- **快照载荷**：每拍一帧 `data:` 事件，JSON 结构 `{ summary, executors, scheduler, errors }`——`summary` = `GET /metrics/summary` 同构载荷；`executors` = `GET /metrics/executors` 数组；`scheduler` = `GET /metrics/scheduler` 同构载荷（含队列深度）；`errors` 为本拍查询失败降级段名（如 `["summary"]`，对应段为 `null`，流不终止——观测链 fail-open）。任一段查询失败时额外发一帧 `event: error`（`{failed, at}`）
- **终止**：客户端断开或服务端关停时发送 `event: done` 后结束；空闲超过 `METRICS_STREAM_IDLE_PING_MS`（默认 15000）发送 `: ping` 注释帧保活反向代理（SSE 规范要求客户端忽略注释行）
- **认证**：JWT bearer 头，或 **`?ticket=<票据>` 查询串回退**（EventSource 无法自定义请求头；与 `/logs/stream` 共享白名单机制。票据由 `POST /auth/sse-ticket` 签发，30s TTL、`type=sse_ticket`；其它路径与其它 type 一律拒绝）
- **容量**：独立于日志流的并发槽位，**全局默认 32**（`METRICS_STREAM_MAX_GLOBAL` 可覆盖）；超限在写出任何 SSE 头之前直接返回 **503**。Prometheus series `autoflow_metrics_streams_active` / `autoflow_metrics_streams_limit`（BUG-05 同款 runtime gauge，进程内瞬时值，多实例按 instance 聚合）
- **节奏**：`METRICS_STREAM_INTERVAL_MS`（默认 3000，快照间隔）/ `METRICS_STREAM_IDLE_PING_MS`（默认 15000）。快照为直读查询（非事件驱动），interval 越小 DB 压力越大——该流定位为 Dashboard 级客户端数（浏览器 Tab），不宜做大规模 fan-out
- **消费方**：admin-web DashboardPage（`useMetricsStream`，断线按 3s×2^n 封顶 30s 退避重连，快照写 TanStack Query 缓存）

> 注意：未设置 `METRICS_SCRAPER_TOKEN` 时，`/metrics` 与 `/metrics/*` 均需用户 JWT；配置环境变量 `METRICS_SCRAPER_TOKEN` 后，Prometheus 抓取器可使用 `Authorization: Bearer <METRICS_SCRAPER_TOKEN>`（服务端经 `MetricsScraperAuthGuard` 恒时比对）仅访问 `GET /metrics` 文本抓取端点本身，而 `/metrics/summary`、`/metrics/trend`、`/metrics/executors`、`/metrics/failures`、`/metrics/scheduler`、`/metrics/stream` 及 `/metrics/genai-traces*` 等业务读面仍强制回落用户 JWT 校验（最小权限抓取凭据）。免认证的系统指标请使用 `GET /health/metrics`（见 Health 章节）。

---

## Audit — 审计日志

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/audit` | 是（Admin） | 分页查询审计日志（支持 action/resource/resourceId/userId/username/startTime/endTime 筛选；AUTH-05 起 resourceId 精确匹配） |
| GET | `/audit/export` | 是（Admin） | 导出审计日志为 CSV（最多 10000 行，支持相同过滤条件；`@Roles(ADMIN)` 收敛为管理员专属——AUTH-05 复核确认在位） |

**审计日志查询参数：**

| 参数 | 类型 | 说明 |
|------|------|------|
| `page` / `pageSize` | number | 分页参数 |
| `userId` | number | 按操作用户过滤 |
| `action` | string | 操作类型（task.create / task.update / task.delete / `auth.login` 等——登录**成功与失败均落审计行**，失败行 `result=failure` 并在 `detail` 携带 `errorCode`/`userAgent`） |
| `resource` | string | 资源类型（task / executor / application 等） |
| `resourceId` | string | 资源 ID **精确匹配**（AUTH-05 新增；与 `resource` 组合成 (resource, resourceId) 对筛选——Project 实体维度筛选按计划预案缩为此形态，AUTH-01 未启动）。查询串值超 100 字符截断到 100 |

### 高危操作审计与 reason（AUTH-05）

- `POST /executors/:id/rotate-token` 与 `DELETE /executors/:id` 新增**可选** body 字段 `reason`（字符串，≤200 字符，超长截断）——端点本身保持非破坏（无 body 照常工作，前端执行器页二次确认 Modal 属 UI-07 足迹留后续）。
- 上述两操作现写入审计日志：action=`executor.rotate_token` / `executor.delete`，resource=`executor`，resourceId=执行器 ID，`detail` 携带 `{ address, appName, reason? }`（未提供 reason 则无该键）。审计写入 best-effort——审计失败仅 warn，不影响操作结果。
- 审计行为变更说明：此前 rotate-token/删除执行器无审计留痕，AUTH-05 起留痕（ADMIN-only 端点，行为变更仅增不减）。

---

## Users — 用户管理

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/users` | 是（Admin） | 分页查询用户列表 |
| POST | `/users` | 是（Admin） | 创建新用户 |
| GET | `/users/:id` | 是 | 获取用户详情（非 Admin 仅可查看本人） |
| PATCH | `/users/:id` | 是 | 更新用户信息（Admin 可改任意用户；非 Admin 仅本人且不可改角色；修改密码需验证当前密码）。**isActive 启停语义**：置 `false` 禁用即 `sessionVersion+1`——在途 access token 的 ver 快照失配即 401（与改密同款会话失效）；API-Key 面由 per-request 属主闸 `owner_inactive` 即时判死 |
| DELETE | `/users/:id` | 是（Admin） | 删除用户 |

---

## Config — 系统配置

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/config` | 是 | 查询所有系统配置项 |
| GET | `/config/history` | 是 | 查询配置修改历史 |
| GET | `/config/history/:key` | 是 | 查询指定 key 的修改历史 |
| POST | `/config/history/:id/rollback` | 是（Admin） | 回滚到指定历史版本 |
| POST | `/config/executor-shared-token/generate` | 是（Admin） | 生成新的执行器共享 Token |
| GET | `/config/executor-shared-token` | 是（Admin） | 查看当前执行器共享 Token（明文）——第四轮起普通用户 403。**读端点与执行器校验同序**：DB 配置 `executor.sharedToken` 优先，缺省回落 `EXECUTOR_SECRET` env（P1-1：env 配置形态下向导卡片不再误报「尚未配置」） |
| GET | `/config/:key` | 是 | 查询单个配置项（secret 类字段打码） |
| PUT | `/config` | 是（Admin） | 创建/更新单个配置项（upsert） |
| POST | `/config/batch` | 是（Admin） | 批量创建/更新配置项 |
| DELETE | `/config/:key` | 是 | 删除指定配置项 |

---

## AI — AI 配置与测试

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/ai/config` | 是（Admin） | 获取当前 AI 生效配置（`provider` / `openaiModel` / `openaiBaseUrl` / `ollamaHost` / `ollamaModel`）。API key 永不回传明文——仅返回 `hasApiKey: boolean` 表示系统配置库中是否已存有 `ai.openaiApiKey` |
| POST | `/ai/config` | 是（Admin） | 保存 AI 配置到系统配置存储（upsert，逐项写入）。body：`provider` 必填（`disabled` \| `openai` \| `ollama`）；`openaiApiKey` 可选，**非空时才更新**已存 key（留空/缺省不覆盖）；`openaiModel`（默认 `gpt-4o-mini`）、`openaiBaseUrl`（默认 `https://api.openai.com/v1`）、`ollamaHost`（默认 `http://localhost:11434`）、`ollamaModel`（默认 `llama3`）可选，缺省落默认值。响应 `{ ok: true }` |
| POST | `/ai/test` | 是（Admin） | 用已保存配置发送一次真实样例 AI 调用（失败分析样例），验证连通性与凭证。响应 `{ ok, message }`；AI 未启用（provider=disabled）或返回空响应时 `ok: false`（不打失败码）。`message` 为模型返回的分析文本或失败说明 |

> 三个端点均为 ADMIN-only（全局 RolesGuard 读取 `@Roles(ADMIN)` 元数据）：读配置暴露内部 baseUrl/host 拓扑，写配置可把出站调用重定向到任意外部主机，`/ai/test` 会真实消耗已配置 provider 的 API 配额。

---

## ExecutorPackages — 执行器包管理

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/executor-packages` | 是（Admin） | 查询执行器包列表 |
| POST | `/executor-packages` | 是（Admin） | 上传执行器包（multipart/form-data，返回 201） |
| GET | `/executor-packages/latest` | 是（Admin） | 获取最新执行器包（须带 `type` 查询参数，返回单对象或 null） |
| GET | `/executor-packages/:id` | 是（Admin） | 获取包详情 |
| GET | `/executor-packages/:id/download` | 是（Admin） | 下载包文件（仅支持 Authorization 头，浏览器直链会 401） |
| POST | `/executor-packages/:id/push` | 是（Admin） | 将包推送到执行器安装 |
| POST | `/executor-packages/push-result` | 否* | 执行器回推安装结果 |
| DELETE | `/executor-packages/:id` | 是（Admin） | 删除包 |

**上传字段（multipart/form-data）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `file` | file | 是 | 包文件，上限 500 MB |
| `name` | string | 是 | 包名称（最长 255） |
| `version` | string | 是 | 版本号（最长 64） |
| `type` | string | 是 | 包类型（`python` / `node`） |
| `platform` | string | 否 | 目标平台（如 `linux`，最长 128） |
| `description` | string | 否 | 描述 |

---

## Registry — 包注册中心（私有 PyPI / npm 制品仓库代理）

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/registry/npm/packages` | 是 | npm 私有仓库包列表 |
| GET | `/registry/pypi/packages` | 是 | PyPI 私有仓库包列表 |
| POST | `/registry/pypi/upload` | 是 | 上传 PyPI 包（`.whl`/`.tar.gz`/`.zip`，上限 50 MB） |

---

## Projects — 多租户项目（AUTH-01 第一批）

单默认项目起步：迁移自动种子一行 `name="Default"`（固定 uuid `00000000-0000-0000-0000-000000000001`）；存量 tasks 已回填到默认项目，applications/executors/executor_packages 保持可空（未分配行在 `projectId=default` 视图下与默认项目一并返回）。默认项目**不可删除、不可改名**（返回 404）。

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/projects` | 是 | 项目列表（按 createdAt ASC；**AUTH-02 后续读面过滤**：ADMIN 全量，普通用户仅「默认项目 ∪ 自己是成员的项目」；每行附 `myRole`——当前主体在该项目的角色，非成员 null） |
| GET | `/projects/:id` | 是 | 项目详情（**读面过滤与列表同口径**：ADMIN 全量、默认项目恒可读（「未分配资源」的归属视图），其余非成员 404 `PROJECT_NOT_FOUND`——此前「详情不过滤」已收紧） |
| GET | `/projects/:id/removal-impact` | 是（ADMIN） | 删除影响面预览（PROJECT-IMPACT-01，见下） |
| POST | `/projects` | 是（ADMIN） | 创建项目 |
| PATCH | `/projects/:id` | 是（ADMIN） | 更新项目（默认项目仅允许改 description） |
| DELETE | `/projects/:id` | 是（ADMIN） | 删除项目（默认项目被拦截，404） |

**删除影响面预览（PROJECT-IMPACT-01）**

`GET /projects/:id/removal-impact` 返回 `{projectName, taskCount, activeTaskCount, memberCount, deletable}`，供删除确认框如实告知后果。ADMIN-only，与 `DELETE /projects/:id` 同权限面。

- `taskCount` 只数**未软删除**（`status != deleted`）的任务——软删行对用户不可见，计入会报出界面上数不出来的数字；
- `activeTaskCount` 是其中**仍会被 cron 触发**的部分；
- `deletable` 对默认项目恒为 `false`（真正的拦截仍在 `remove`，此处仅供前端据实渲染）。

为什么要这个端点：项目删除走 FK `ON DELETE SET NULL`，任务**不会消失**、cron **照旧触发**，但 `projectId` 置空后会被权限层按默认项目判定（`ProjectAccessService.resolveRole` 的 `projectId ?? DEFAULT_PROJECT_ID`），原本靠「项目 editor」身份才能改的任务对非 ADMIN 变成「看得见但改不动」。这是界面上完全看不出来的权限静默收缩，只能在删除前告知。

注意**没有** `applicationCount`：applications / executors / executor_packages 三表虽有 `projectId` 列与外键，但对应 DTO 均无该字段，运行期无任何写入口能赋值（列恒 `NULL`），删除项目不影响任何应用。

**POST/PATCH 请求体**

| 字段 | 类型 | 必填 | 说明 |
|------|------|:----:|------|
| `name` | string | POST 是 / PATCH 否 | 项目名（1-100 字符，全局唯一，重名 409） |
| `description` | string | 否 | 描述（最长 500） |

**列表过滤参数（projectId）**：`GET /tasks` 与 `GET /applications` 均支持可选 `projectId` 查询参数——传字面量 `default` 表示默认项目视图（`projectId IS NULL OR projectId = 默认 uuid` 一起命中，用 Or 处理）；传具体项目 uuid 则精确过滤；不传时行为与既往一致（全量列表）。

### 项目成员与角色（AUTH-02）

角色模型见 `docs/adr/adr-013-project-roles.md`：三档 `viewer`（只读，执行类写面拒绝）/ `editor`（项目内任务与应用读写 + trigger/pause/resume）/ `admin`（项目内全权）。全局 ADMIN 恒全量放行，不查成员表。

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/projects/me/roles` | 是 | 当前用户在各项目中的角色（`{userId, isAdmin, memberships[]}`，admin-web 据此渲染可用项目） |
| GET | `/projects/:id/members` | 是 | 成员列表；ADMIN 任意项目可读，普通用户限**自己所属项目**，默认项目恒可读。每行含身份补全三态：`username`/`email`/`userActive` 有值 = 该用户；`null` = 用户已被删除（成员行无 FK 残留）；**键缺席** = 补全不可用（用户服务未接线或查询失败）——客户端应分别显示用户名 / 「用户 #N（已删除）」/ `#N`，不得编造名字 |
| POST | `/projects/:id/members` | 是（ADMIN） | 新增或改角色（`{userId, role}`，(projectId,userId) 唯一，重复即改角色） |
| PATCH | `/projects/:id/members/:userId` | 是（ADMIN） | 改角色（成员不存在 → 404） |
| DELETE | `/projects/:id/members/:userId` | 是（ADMIN） | 移除成员（返回 `{deleted}`） |

**角色对写面的影响**

| 场景 | 判定 |
|---|---|
| 任务/应用的 PATCH·DELETE | ADMIN ✅ / 属主 ✅ / **项目角色 ≥ editor ✅** / 其余 403（无主存量行同样可由项目 editor 接管） |
| 任务的 trigger / pause / resume（含批量） | ADMIN ✅ / 属主 ✅ / editor ✅ / **viewer 403** / 非成员维持既有宽松语义 |
| 未分配 projectId 的资源 | 按默认项目判定 |
| ProjectAccessService 未接线 / 无用户主体（API-Key） | 整体旁路（等价于 AUTH-02 之前） |
| 角色查询 DB 抖动 | fail-open 视为非成员 + `warn`（不 500、不误放行） |

> 已知缺口（需产品拍板后方可收紧）：**非成员用户仍可 trigger/pause/resume 任意任务**——这是 AUTH-02 之前就存在的宽松语义，单方面收紧属破坏性变更，详见 ADR-013。

**项目域错误码**（LANG-ERR-01，前端按 `errorCode` 渲染本地化文案）

| 码 | HTTP | 场景 |
|---|:---:|---|
| `PROJECT_NOT_FOUND` | 404 | 项目 id 不存在 |
| `PROJECT_DEFAULT_IMMUTABLE` | 404 | 试图改名/删除默认项目 |
| `PROJECT_NAME_EXISTS` | 409 | 新建/改名撞 `UQ_projects_name` 唯一索引（**PROJECT-DUPNAME-01**，此前落到笼统的 `RESOURCE_EXISTS`） |
| `PROJECT_NOT_MEMBER` | 404 | 改角色/移除成员时该成员行不存在（`removeMember` 与 `updateMember` 同口径，不再"删 0 行 + 200"） |
| `PROJECT_INVALID_ROLE` | 400 | 角色不在 viewer/editor/admin 内 |
| `PROJECT_ACCESS_DENIED` | 403 | 非成员读取某项目成员列表 |

---

## 静态资源 — /uploads（应用包下载）

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/uploads/packages/:filename` | 双凭证二选一 | 下载 `POST /api/applications/upload` 上传的应用包；`/uploads` 不在 `/api` 前缀下 |

凭证要求见顶部「静态资源鉴权（/uploads）」章节。旧版 executor-node 无凭证下载会得到 401。

---

## 环境变量（第三/四轮审查新增/收紧项）

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `CORS_ALLOWED_ORIGINS` | 空 | 逗号分隔的显式 CORS 白名单；兼容旧变量 `CORS_ORIGINS` 作为回退。未配置时仅开发环境放行 `http://localhost:*` / `http://127.0.0.1:*`；**生产必填**（fail-fast 校验，且不得包含 localhost/127.0.0.1）。私有/LAN 网段不再自动放行 |
| `THROTTLE_TTL` | `60000` | 全局限流窗口（毫秒） |
| `THROTTLE_LIMIT` | `60` | 全局限流次数/窗口（由 100 收紧为 60） |
| `REDIS_TLS` | `false` | `true` 时 ioredis/BullMQ 连接启用 TLS 传输加密 |
| `REDIS_TLS_REJECT_UNAUTHORIZED` | `true` | 仅自签证书调试时设为 `false` |
| `DB_SYNCHRONIZE` | `false` | 显式 schema 同步开关（不再依赖 NODE_ENV 推断）；**生产环境设为 `true` 直接启动失败**，schema 变更一律走 migrations |
| `LOG_RETENTION_DAYS` | `30` | `execution_log_lines` 日志行保留天数。分区库（迁移 1789900000002 后）每日 03:30 cron 对超期分区整体 DETACH+DROP；legacy 普通表/回退开关下分批（≤5000 行/批）DELETE |
| `LOG_PARTITION_ENABLED` | `true` | ARCH-22 分区清理路径开关：`false` 时即使库已分区化也回退 legacy 分批 DELETE（不改 schema，重新开启无需迁移）。运维细节见 operations.md「执行日志分区表运维」 |
| `API_BASE_URL` | 无 | 对外可达的 API 基地址；**上传应用包时必需**——`POST /applications/upload` 用它生成 executor 可下载的 `packageUrl`，缺失时返回 500 |
| `SSE_MAX_STREAMS_PER_EXECUTION` | `4` | 单 execution SSE 并发上限（进程内计数，多实例部署实际上限=实例数×该值） |
| `SSE_MAX_STREAMS_GLOBAL` | `64` | 全局 SSE 并发上限（同上，进程内） |
| `TRUST_PROXY` | `false` | **第四轮起默认关闭**。Express `trust proxy` 仅在 `true` 时启用——nginx/负载均衡后的部署**必须设为 `true`**，否则限流键与审计 IP 全部记为代理地址 |
| `EXECUTOR_ALLOW_PRIVATE_NETWORK` | `false` | executor 出站 SSRF 校验（dispatch/broadcast/reload-config/package push/gitRepo）。**R2-1/P1b·A7 收紧（行为变更）**：开关的**唯一**效果是放行 `privateIPv4`（10/8、172.16/12、192.168/16）；`loopback`（127.x、`[::1]`、localhost）、`linkLocal`（**169.254.169.254 云元数据**、**fd00:ec2::254 AWS IPv6 元数据**、fe80::/10）、`cgnat`（100.64/10）、`unspecified`（0.0.0.0）、`multicast`、`reserved` **在任何开关取值下都拒绝**（升级前开关开启时会全部放行）。判定为 **DNS 级**（主机名真实解析、逐地址校验、解析失败 fail-closed），层级为 **accept 期同步 400**。语义事实源：`protocol.json` 的 `networkPolicy` 段；升级影响与自查命令见 `docs/UPGRADING.md` §10 |
| `NPM_REGISTRY_TOKEN` | 空 | 私有 npm registry 代理的预签发 access token（凭据回落链最高优先，存在时直接以 `Bearer` 拉取包列表） |
| `NPM_REGISTRY_USER` | 空 | registry 代理 Basic Auth 用户名（与 `NPM_REGISTRY_PASS` 配套，直接以 `Authorization: Basic` 拉取包列表——2026-10-23 起不再走 `PUT /-/user/login` 换 token：该端点在 Verdaccio 5 是「注册或登录」语义，账号已存在时 409。未配置时回落 `REGISTRY_USER/PASS`） |
| `NPM_REGISTRY_PASS` | 空 | registry 代理 Basic Auth 密码（回落链：`NPM_REGISTRY_TOKEN` > `NPM_REGISTRY_USER/PASS` > `REGISTRY_USER/PASS`） |
| `ALERT_WEBHOOK_SECRET` | 空 | Alertmanager webhook 入站 HMAC secret（OBS-02，`POST /api/alerts/webhook`）。留空 = 端点 503 禁用（安全缺省，绝不无鉴权接收）；配置后签名约定同发版 webhook。建议 `openssl rand -hex 32`。Alertmanager 配置样例见 `docs/observability/README.md` §3.5 |
| `SEC_SECRETS_KEY` | 空 | **任务级 secrets 落库加密密钥**（SEC-02）：32 字节 hex（`openssl rand -hex 32`）或 base64，其他口令按 sha-256 拉伸。留空 = tasks.secrets 明文存储（启动 warn 一次）；配置后写路径全加密（AES-256-GCM `enc:v1:` 信封），派发时解密注入执行器 env。**密钥丢失 = 密文 secrets 不可解密**（派发报错、不静默裸跑）——请纳入密钥管理系统备份；轮换 = 换 key 后对任务做一次任意 update |
| `EXECUTOR_HEARTBEAT_INTERVAL` | `30000` | executor 心跳间隔毫秒（FEAT-07 注记：心跳超时 sweep 触发的 OFFLINE 翻转现在会发布 `executor.offline` 出站事件，见「Event Subscriptions」段） |

> 凭据按三级回落（`NPM_REGISTRY_TOKEN` > `NPM_REGISTRY_USER/PASS` > `REGISTRY_USER/PASS`），三级全缺时 registry 代理保持匿名行为：authenticated-only registry（如 Verdaccio `access: $authenticated`）对包列表返回 401 → 按 502 `REGISTRY_UPSTREAM_FAILED` 透出（B-3 起不再静默伪装成空列表；凭据未配置仅 debug 日志提示）。

> 其余环境变量（`JWT_*`、`DB_*`、`EXECUTOR_SECRET`、`AI_*`、`LOG_STORAGE_*` 等）见 `apps/admin-api/src/app.module.ts` 的 Joi 校验 schema 与 `src/config/configuration.ts`。

---

## 统一响应格式

所有接口遵循以下响应结构（`code` 即 HTTP 状态码）：

```json
{
  "code": 200,
  "message": "success",
  "data": {}
}
```

| 字段 | 说明 |
|------|------|
| `code` | HTTP 状态码，200 表示成功 |
| `message` | 状态描述 |
| `data` | 响应数据 |

**分页响应格式：**

```json
{
  "code": 200,
  "data": {
    "items": [],
    "total": 100,
    "page": 1,
    "pageSize": 20,
    "totalPages": 5
  }
}
```

**错误响应格式：**

```json
{
  "code": 400,
  "errorCode": "VALIDATION_FAILED",
  "message": "参数校验未通过",
  "params": null,
  "data": ["name should not be empty"],
  "timestamp": "2026-09-02T12:00:00.000Z",
  "path": "/api/tasks"
}
```

> **2026-11-08 修正**：此前的示例**漏了 `errorCode` 与 `params` 两个字段**
> （`code` 本来就是对的，**未改动**）。
> 这不是笔误级别的偏差：**客户端按旧示例实现，等于整套错误本地化不存在** —— 见下。

**字段说明**

| 字段 | 类型 | 说明 |
|------|------|------|
| `code` | number | HTTP 状态码（与响应行一致）。字段名就是 `code`，**不是** `statusCode`。 |
| `errorCode` | string \| null | **稳定的业务码**，如 `EXECUTOR_NOT_FOUND`、`TASK_UPDATE_STALE`。**客户端应当只按它分支**，不要解析 `message` 文本。未归属到具体业务码的失败落兜底码 **`INTERNAL_ERROR`**；少数情况下为 `null`（如未经业务层包装的 4xx），客户端需回落到 `code`。 |
| `message` | string | **中文兜底文案**，服务于不翻译的消费者（裸 API / CLI / MCP / 日志 / 落库字段）。**它不是给界面显示的**——见下「本地化」。 |
| `params` | object \| null | 插值参数（如 `{ "taskId": "t-1" }`）。`null` 表示无参数（与「传了空对象」区分开），便于客户端判断是否可自行插值。 |
| `data` | any | 结构化细节（校验错误列表等），随 `errorCode` 而变。 |

**本地化（重要）**

`message` 是**中文兜底**，不是给用户界面显示的。正确做法是**用 `errorCode` 查客户端自己的
文案表**，并用 `params` 做插值；只有查不到该 `errorCode` 时才回落到 `message`。
本仓的 `admin-web` 就是这么做的（`apps/admin-web/src/utils/error.ts` 的
`translateByErrorCode`），错误码与中英文案由生成物统一提供（当前 **953 个码，zh + en 齐备**）。

> ⚠️ 若客户端**只显示 `message`**，那么英文界面会**显示中文** —— 因为 `message` 恒为中文。
> 这是「按旧文档实现」最容易踩到的坑。

**全链路追踪：** 每个响应携带 `X-Trace-Id` 响应头（请求可传入 `X-Trace-Id` 复用），排查问题时提供给运维。

## 常见错误码

| HTTP 状态 | 说明 |
|-----------|------|
| `400` | 参数校验失败（含 DTO 白名单外字段、非法 .zip 等） |
| `401` | 未登录 / Token 无效或过期 / webhook 签名校验失败（统一消息防枚举）/ `/uploads` 缺少有效凭证 |
| `403` | 无权限执行该操作（如非 Admin 调用管理接口） |
| `404` | 资源不存在 |
| `409` | 资源冲突（名称重复、唯一约束） |
| `429` | 请求频率超限（全局限流 60 次/分钟；登录/刷新有独立更严格限流） |
| `500` | 服务器内部错误（含上传时 `API_BASE_URL` 未配置的 fail-fast） |
| `503` | **服务暂时不可用、稍后重试**：① SSE 日志流并发超限（单 execution 4 / 全局 64）；② **暂时没有可用执行器**（机队容量暂时耗尽 / 候选机暂时全离线 / 目标机暂时满载）——见下节 |

**配置类错误 = 500（不是 503：配置错误不可通过重试自愈）**

| `errorCode` | HTTP 状态 | 说明 |
|-------------|-----------|------|
| `APP_UPLOAD_BASE_URL_NOT_CONFIGURED` | 500 | 上传目标 `API_BASE_URL` 未配置（fail-fast） |
| `EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED` | 500 | 执行器包推送 URL 未配置 |
| `EXECUTOR_PACKAGE_PUSH_URL_INVALID` | 500 | 执行器包推送 URL 非法 |

### 「暂时没有可用执行器」= 503（R178 口径统一）

**行为变更**（2026-11-08）：这一族失败的 HTTP 状态此前**不统一**——选机路径是 503，
派发/广播路径却是 **500**。现已统一为 **503 Service Unavailable**。

| `errorCode` | 语义 | 产生点 |
|-------------|------|--------|
| `NO_DISPATCHABLE_EXECUTOR` | 所有候选执行器都离线或达到容量上限 | `executor.service.ts` · `dispatch()` |
| `NO_BROADCAST_EXECUTOR` | 没有可用于广播派发的执行器 | `executor.service.ts` · `dispatchBroadcast()` |
| `EXECUTOR_APP_NAME_NOT_FOUND` | 按 appName 点名的执行器此刻不可用 | `executor.service.ts` · `dispatch()` |
| `PINNED_EXECUTOR_AT_CAPACITY` | 指定的固定执行器达到并发上限 | `executor.service.ts` · `dispatch()` |
| `PINNED_EXECUTOR_OFFLINE` | 指定的固定执行器当前离线 | `executor.service.ts` · `dispatch()` |
| `EXECUTOR_PACKAGE_PUSH_NO_TARGETS` | 没有找到可推送的目标执行器 | `executor-package.service.ts` · `pushToExecutors()` |
| `NO_AVAILABLE_EXECUTOR_FOR_SELECTION` | 没有可用的在线执行器 | `executor.service.ts` · `selectLeastLoaded()` |
| `NO_EXECUTOR_MATCHING_FILTERS` | 没有在线执行器匹配所请求的 group/tags/runtime | `executor.service.ts` |
| `NO_EXECUTOR_CAPACITY_AVAILABLE` | 所有在线执行器都已达到最大并发容量 | `executor.service.ts` · `selectLeastLoaded()` |
| `NO_EXECUTOR_INTERPRETER_MISMATCH` | 没有执行器缓存了所请求的解释器版本 | `executor.service.ts` |
| `NO_AVAILABLE_EXECUTOR` / `EXECUTOR_OFFLINE` | 码表中的「名字担当」（当前无生产抛点，口径保持一致） | — |

**为什么客户端应当按 503 处置**：这一族是**暂时性容量问题**（等一会儿就有空位），
不是「服务端有 bug」。`503` 让客户端可以**退避重试**，而 `500` 会被当成确定性故障
（不重试、报障）。本仓的 `admin-web` 即按此分派：瞬时重试集为 `502/503/504`
（`apps/admin-web/src/api/client.ts`），提示文案分别为
`http.error.503`「服务暂时不可用，请稍后重试」与 `http.error.500`「服务器内部错误」。

**唯一的例外**：`PINNED_EXECUTOR_NOT_FOUND`（**500**）——「pinned 目标行根本不存在」
是**永久性**的（调用方给错了 `executorId`），重试永远不会成功，故**刻意不**归 503
（报成 503 会让调用方无限重试）。

## Employee Resource Leases — 资源租约与 fencing（P2-B）

同一 `resourceKey` 同时最多一个持有者。租约用于把「同一业务对象的并发写」串行化；
`fencingToken` 单调递增（跨 release/过期删除也保持单调），**写入侧必须把 token
带进条件更新**（`WHERE fencing_token = :token`），旧 token 命中 0 行即拒绝。

全部端点 **ADMIN-only**（类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`）。

| 方法   | 路径                                   | 语义                                                                                                                                                                                                                                                               |
| ------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| POST   | `/employee-resource-leases`            | `{resourceKey, holderRunId, ttlSeconds?, mode?}` → 201 `{id, resourceKey, holderRunId, mode, fencingToken, expiresAt}`；无行/已过期取新 token，同 holder 未过期则续租同 token，他人持有 409 `RESOURCE_LEASE_CONFLICT`（`params.holderRunId` / `params.expiresAt`） |
| POST   | `/employee-resource-leases/{id}/renew` | `{fencingToken, ttlSeconds?}` → 200；token 不匹配或已过期 409 `RESOURCE_LEASE_FENCED`，行不存在 404 `RESOURCE_LEASE_NOT_FOUND`                                                                                                                                     |
| DELETE | `/employee-resource-leases/{id}`       | header `x-fencing-token` → 204；token 不匹配 409 `RESOURCE_LEASE_FENCED`；重复释放 204 幂等                                                                                                                                                                        |

`ttlSeconds` 缺省 120，范围 1–86400。`mode` 仅落库（`shared` 在 P2 也按独占行
处理，P3 再扩展共享计数）。工具层对声明了 `resourceKeys` 的副作用工具自动
acquire（holder = `session.id`，TTL 120s）/release；冲突时工具不执行、返回结构化
`RESOURCE_LEASE_CONFLICT`（含当前 holder），会话不崩溃；`employee_chat` 会话内
另生成一条 `subjectType=resource_lease` 的 strategy ask 请示（幂等），
`employee_run` 等其它会话保持原失败语义。

## BusinessObject / WorkItem — 业务对象与工作项（P2-A，ADMIN-only）

数字员工 P2-A 后端基础切片：`business_object` 只承载对象身份、归属与 ACL；
事实快照仍由工作事实看板（`employee_task_board`）按员工存储，不在本表重复。
两组端点都只对 `role=ADMIN` 开放（P2 不开放业务用户写面）。

| 方法  | 路径                                  | 说明                                                                                                                                                        |
| ----- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST  | `/business-objects`                   | 创建业务对象；`objectType + externalRef` 已存在 → 409 `BUSINESS_OBJECT_ALREADY_EXISTS`                                                                      |
| GET   | `/business-objects`                   | 列表：`objectType` / `externalRef` / `ownerUserId` / `page` / `pageSize`（≤100），按 `updatedAt DESC, id DESC`                                              |
| GET   | `/business-objects/:id`               | 详情；不存在 → 404 `BUSINESS_OBJECT_NOT_FOUND`                                                                                                              |
| PATCH | `/business-objects/:id`               | 乐观锁更新：body 必带 `expectedVersion`；0 行 → 409 `BUSINESS_OBJECT_VERSION_CONFLICT`（`params.currentVersion`）；成功 `version + 1`                       |
| POST  | `/employee-work-items`                | 创建工作项；`dedupeKey` 命中同员工已有行 → 200 + `deduped: true`（不新建），否则 201                                                                        |
| GET   | `/employee-work-items`                | 列表：`employeeId` / `cloneId` / `state` / `businessObjectId` / `page` / `pageSize`                                                                         |
| GET   | `/employee-work-items/:id`            | 详情；不存在 → 404 `WORK_ITEM_NOT_FOUND`                                                                                                                    |
| POST  | `/employee-work-items/:id/transition` | body `{to, slaAt?, reason?}`；非法迁移 → 409 `WORK_ITEM_STATE_INVALID`；`blocked/escalated` 缺 `slaAt` → 400 `WORK_ITEM_SLA_REQUIRED`；`to===from` 幂等返回 |
| POST  | `/employee-work-items/:id/budget-reservation` | body `{allocationId: uuid \| null}`；绑定或清空工作项预算预留（`null` 清空）；allocation 必须存在且 `scope='work_item'`、`scope_id=work_item.id`，否则 400 `WORK_ITEM_BUDGET_RESERVATION_INVALID`；工作项不存在 → 404 `WORK_ITEM_NOT_FOUND`；成功返回 `WorkItemResponseDto` |

**工作项状态机**：`created → assigned | cancelled`；`assigned → running | cancelled`；
`running → blocked | escalated | done | failed`；`blocked/escalated → running | cancelled`；
`failed → assigned | cancelled`；`done / cancelled` 终态。`blocked` / `escalated` 的
`slaAt` 允许过去时间（不阻止入库），响应带 `slaExpired: true`。

创建请求体：`{employeeId, cloneId?, businessObjectId?, objectType?, externalRef?,
parentWorkItemId?, employeeVersionId?, policyVersion?, source?, acceptanceCriteria?,
priority?, dedupeKey?, dueAt?, slaAt?}`。`businessObjectId` 缺省时按
`objectType/externalRef` 取或建对象；两者都缺 → 400 `VALIDATION_FAILED`。

工作项响应（列表 / 详情 / 创建，含 `CreateWorkItemResponseDto`）额外带三个
只读名称字段，均为 `string | null`，关联行缺失时为 `null`（不返回 UUID 冒充名称）：

| 字段 | 来源 |
| --- | --- |
| `businessObjectName` | `business_object.name`，按 `work_item.business_object_id` |
| `employeeName` | `employee.name`，按 `work_item.employee_id` |
| `cloneOwnerName` | `employee_clone.owner_user_id → users.username`，按 `work_item.clone_id`；`cloneId` 为空时为 `null` |

三个字段由服务端按返回行的 id 集合批量回填（业务对象、员工、分身属主各一次
`IN` 查询），查询次数不随返回行数增长；不新增过滤参数，也不改变写面语义。

## Employee Grade & Org — 级别与组织基础（P3-A）

`employee.manager_id`（直接主管，自关联 `employee.id`、`ON DELETE SET NULL`）与
`employee.grade`（`L1` 执行 / `L2` 主管，缺省 `L1`）是组织事实源；组织树与直接
下级都是只读视图。两个端点与员工列表同口径：任意已登录 JWT 可读，不做权限裁剪
（P3-B 再按主管视角收窄）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/employees/org-tree` | 全量组织树：`{ nodes: [{ id, name, title, grade, status, managerId, directReportCount }], roots: string[] }`；`nodes` 按 `grade DESC, name ASC` 稳定排序，`roots` 为无主管员工 id（同序） |
| GET | `/employees/:id/reports` | 某员工的直接下级列表（`managerId = :id`，`grade DESC, name ASC`）；员工不存在 → 404 `EMPLOYEE_NOT_FOUND`（主管不存在为 `EMPLOYEE_MANAGER_NOT_FOUND`） |

员工创建/更新请求体新增 `managerId?: uuid \| null`（`null` = 清空主管）与
`grade?: 'L1' \| 'L2'`（缺省 `L1`）；员工响应（创建/更新/详情/列表）同步返回
`managerId`、`grade`。管理链在服务层 fail-closed：

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `EMPLOYEE_MANAGER_SELF` | 409 | `managerId === id`（把自己设为主管） |
| `EMPLOYEE_MANAGER_ARCHIVED` | 409 | 主管已归档 |
| `EMPLOYEE_MANAGER_NOT_SUPERVISOR` | 409 | 主管不是 `L2` |
| `EMPLOYEE_MANAGER_CYCLE` | 409 | 设置后会形成管理环 |
| `EMPLOYEE_ORG_DEPTH_EXCEEDED` | 409 | 管理链深度超过 3 层（含自己） |
| `EMPLOYEE_GRADE_HAS_REPORTS` | 409 | `L2 → L1` 时仍有直接下级 |
| `EMPLOYEE_GRADE_INVALID` | 400 | 级别不是 `L1`/`L2` |

`managerId` 指向不存在的员工 → 404 `EMPLOYEE_MANAGER_NOT_FOUND`（`params.managerId`）。
并发修改主管/级别由事务级 advisory lock + 员工行 `FOR UPDATE` 串行化，避免并发
校验各自通过后形成环或超深。

### 主管裁决工具（P3-B，无新增 REST 端点）

内部工具 `resolve_subordinate_decision` 仅对 `employee_run` / `employee_chat`
工具面开放：L2 主管员工可替**直接下属**的 proposed decision 落
`decided_by='manager'`，审计写 `audit_action.manager_employee_id`；manager
身份只从服务端会话上下文读取，模型参数不能指定。L2 主管员工的发布版本
`capability_set` 必须包含 `decision.resolve` 才能调用该工具（生产由管理员注册
能力）。

## Employee Budget Allocations — 预算分配与逐层预留（P3-C）

`budget_allocation` 是四层预算分配账本：`scope` 封闭为
`employee` → `clone` → `work_item` → `run`（level 0→3），`parentId` 为空只允许
`employee`，非空必须恰好高一级。`period` 是 `[periodStart, periodEnd)` 的
`tstzrange`；`amountRu` 最多 4 位小数（0～1e12），`reserved` / `settled` 是累计数，
恒有 `reserved + settled <= amount_ru`。全部端点 **ADMIN-only**（类级
`JwtAuthGuard` + `@Roles(UserRole.ADMIN)`）。

| 方法 | 路径 | 语义 |
| --- | --- | --- |
| POST | `/employee-budget-allocations` | body `{scope, scopeId, parentId?, amountRu, periodStart, periodEnd}` → 201 `EmployeeBudgetAllocationDto`；父子层级/金额/周期非法 → 400 `EMPLOYEE_BUDGET_INVALID`；同父所有子女 `amount_ru` 之和（含本次）+ 父自身 `reserved+settled` 超 `parent.amount_ru` → 409 `EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED`（`params.parentId` / `requestedRu` / `availableRu`）；同 `(scope, scopeId, period)` 重复 → 409 `EMPLOYEE_BUDGET_ALREADY_ALLOCATED` |
| GET | `/employee-budget-allocations` | 列表：`scope?` / `scopeId?` / `active?`（`period @> now()`）/ `page` / `pageSize`（≤100）→ `{data: EmployeeBudgetAllocationDto[], total, page, pageSize}` |
| GET | `/employee-budget-allocations/:id` | 详情；不存在 → 404 `EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND` |
| POST | `/employee-budget-allocations/:id/reserve` | body `{amountRu}` → 200 更新后 DTO；沿 `parent_id` 链**每一层** `reserved += amountRu`（先 root→leaf `SELECT ... FOR UPDATE` 锁链）；任一层余额不足 → 409 `EMPLOYEE_BUDGET_EXHAUSTED`（`params.layer` = 该层 scope、`scopeId`、`availableRu`、`requestedRu`），**整个事务回滚** |
| POST | `/employee-budget-allocations/:id/settle` | body `{amountRu}` → 200；本层 `reserved -= amountRu, settled += amountRu`（`amountRu <= reserved`，否则 409 `EMPLOYEE_BUDGET_INVALID`，`detail: 'settle exceeds reserved'`） |
| POST | `/employee-budget-allocations/:id/release` | body `{amountRu}` → 200；本层 `reserved -= amountRu`（`amountRu <= reserved`，否则 409 `EMPLOYEE_BUDGET_INVALID`） |

`EmployeeBudgetAllocationDto`：`{id, scope, scopeId, parentId, periodStart,
periodEnd, amountRu, reserved, settled, availableRu, createdAt, updatedAt}`。
`reserve` 是逐层扣减：任一层的 `amount_ru - reserved - settled - COALESCE(SUM(children.amount_ru),0) >= amountRu`
不成立即该层耗尽，错误 `params.layer` 给出最早耗尽层；`settle` / `release`
只作用本层，**不沿父链返还**（父层在 `reserve` 时已一并扣住，结算的额度仍占
父层预算）。同 `(scope, scopeId, period)` 唯一与并发创建由事务内
`pg_advisory_xact_lock(hashtext('budget:' || parentId))`（员工级用
`budget:employee:` 键）串行化预检。

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND` | 404 | 分配（或 parentId）不存在 |
| `EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED` | 409 | 子树不超父校验失败（同父子女之和 + 父自身 reserved/settled 超 `parent.amount_ru`） |
| `EMPLOYEE_BUDGET_ALREADY_ALLOCATED` | 409 | 同 `(scope, scopeId, period)` 已有分配 |
| `EMPLOYEE_BUDGET_EXHAUSTED` | 409 | 逐层 reserve 某层余额不足，`params.layer` 指明层 |
| `EMPLOYEE_BUDGET_INVALID` | 400 | scope/层级/金额/周期非法，或 settle/release 超出 reserved |

## Employee Quota Layers — 三层配额（Phase 2，ADMIN-only）

`employee_quota_layer` 是 user / employee / node 三层配额的配置事实源：
`scope` 封闭为 `user` / `employee` / `node`，`scope_id` 分别存 `users.id`
的十进制字符串、`employee.id` uuid、`node.id` uuid。规则复用 v1 三键
`{dailyRuns?, monthlyRuns?, maxActive?}`（1–10000 / 1–100000 / 1–1000，
`dailyRuns <= monthlyRuns`）。全部端点 **ADMIN-only**（类级
`JwtAuthGuard` + `@Roles(UserRole.ADMIN)`，不挂 `@WriteGuard`）。

| 方法 | 路径 | 语义 |
| --- | --- | --- |
| GET | `/employee-quota-layers` | 列表：`scope?` / `scopeId?` / `page` / `pageSize`（≤100）→ `{data:[{id,scope,scopeId,rules,createdAt,updatedAt}],total,page,pageSize}`；`rules` 统一返回三键，`null` = 不限 |
| PUT | `/employee-quota-layers/:scope/:scopeId` | Upsert：body `{dailyRuns?,monthlyRuns?,maxActive?}`；省略 = 保持、`null` = 清除、正整数 = 覆盖，至少一个键；合并后 `dailyRuns<=monthlyRuns`；返回 DTO |
| DELETE | `/employee-quota-layers/:scope/:scopeId` | 删除该层；不存在 → 404 `EMPLOYEE_QUOTA_LAYER_NOT_FOUND`；成功 204 |

`scopeId` 形状按 scope 校验：user 为十进制正整数，employee/node 为 uuid。
写入前校验目标对象存在（`users.id` / `employee.id` / `node.id`），不存在
404 `EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND`；scope、scopeId 或规则值非法
400 `EMPLOYEE_QUOTA_LAYER_INVALID`。

**startSession 四层叠加**：`POST /employee-desk/:employeeId/sessions` 同时
读取 user（当前用户）、employee（当前员工）、node（仅携带 `nodeId` 时）与
grant（`employee_grant.quota`）四层规则；同一条规则取四层中的最小 limit，
各层独立计量，任一层耗尽即 429 `EMPLOYEE_QUOTA_EXCEEDED`，`params` 含
`layer`（user/employee/node/grant）、`rule`、`used`、`limit`、`resetsAt`、
`employeeId`。`dailyRuns` 的 `resetsAt` 为下一个 UTC 00:00，其余为 null。
可选 `nodeId` 必须是当前用户拥有的 `personal` 节点，否则 403
`EMPLOYEE_QUOTA_NODE_DENIED`（不存在 / 他人 / shared 同码，不泄露差异）。
未配置任何配额层时行为与 v1 完全一致（旧 `grant.quota` 仍生效）。

| 错误码 | HTTP | 触发 |
| --- | --- | --- |
| `EMPLOYEE_QUOTA_LAYER_NOT_FOUND` | 404 | 配额层行不存在（DELETE） |
| `EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND` | 404 | scopeId 指向的 user/employee/node 不存在 |
| `EMPLOYEE_QUOTA_LAYER_INVALID` | 400 | scope/scopeId 形状、规则范围或 `dailyRuns<=monthlyRuns` 非法 |
| `EMPLOYEE_QUOTA_NODE_DENIED` | 403 | startSession 的 nodeId 不存在 / 非 personal / 不属于当前用户 |

## Employee Memory — 四域记忆

`private` / `team` 两域见下方生成附录对应端点（私人记忆读写、升格审批、团队只读）。
Phase 2 补齐 `role`（岗位共享只读）与 `task`（线程级 TTL）两域，**零新表**：四域共用
`memory` 表，隔离谓词全部下推到 SQL WHERE（D-22 读过滤在检索层，不靠模型自觉）。

| 方法 | 路径 | 鉴权 | 语义 |
| --- | --- | --- | --- |
| GET | `/employees/{id}/memories/role` | JWT + active grant 或 ADMIN | 岗位共享记忆列表；`q?` + `page/pageSize`；createdAt DESC, id DESC |
| POST | `/employees/{id}/memories/role` | JWT + ADMIN（`@Roles(ADMIN)`，不挂 `@WriteGuard`） | body `{content:string≤4000, sensitivity:'public'\|'internal'}` → 201；sensitive 400 |
| GET | `/employees/{id}/memories/task` | JWT（只返回本人线程的 task 记忆） | `threadId?` / `q?` / 分页；`ttl_at` 过期行 SQL 层剔除 |
| POST | `/employees/{id}/memories/task` | JWT + active grant | body `{threadId:uuid, content≤4000, sensitivity?, ttlSeconds?}` → 201；`ttlSeconds` 1..2592000（默认 604800） |

- `role` 写只允许 `public` / `internal`；`sensitive` 400 `VALIDATION_FAILED`。
- `task` 写校验 thread 属于该员工且 `user_id` = 当前 JWT 用户、`principal_kind='user'`；
  失败统一 404 `MEMORY_NOT_FOUND`（不泄露线程归属差异），零落库。
- 两域复用审计动作 `employee.memory.create`，以 `detail.scope='role'|'task'` 区分，不新增审计动作。
- 复用错误码：`EMPLOYEE_GRANT_MISSING`（403）/ `MEMORY_NOT_FOUND`（404）/ `VALIDATION_FAILED`（400），无新增码。
- 响应复用 `MemoryResponseDto` / `MemoryPageDto`；`task` 行可带可空 `ttlAt`。

## LLM 网关与凭据池（`/v1/*`、`/ai/llm-gateway/*`、`/admin/llm-gateway/*`）

多协议模型网关提供 OpenAI 兼容与 Anthropic 兼容两条机器数据面，以及管理面的模型路由、可逆脱敏、加密凭据池与故障演练能力（完整路径清单见下方生成附录）：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| POST | `/v1/chat/completions` | 网关 API Key | OpenAI 兼容聊天补全（支持非流式 / SSE 流式、工具调用与结构化输出）；`@Public()` + `LlmGatewayKeyGuard` 校验 `Authorization: Bearer acf_...`，执行模型白名单、速率/并发、预算与可逆脱敏 |
| POST | `/v1/embeddings` | 网关 API Key | OpenAI 兼容文本向量透传，复用同套 API Key 鉴权、预算与调用台账 |
| GET | `/v1/models` | 网关 API Key | 按当前 API Key 白名单列出网关允许的模型与稳定别名 |
| POST | `/v1/messages` | 网关 API Key | Anthropic `/v1/messages` 多协议桥接端点（非流式 / SSE 流式）；`LlmGatewayKeyGuard` 同时接受 `x-api-key: acf_...` 或 `Authorization: Bearer acf_...` |
| GET | `/ai/llm-gateway/masking-policy` | JWT（写面 ADMIN） | 读写可逆 PII / 密钥脱敏策略（`PUT /ai/llm-gateway/masking-policy`），并通过 `POST /ai/llm-gateway/masking-policy/preview` 零落库演练脱敏 |
| GET | `/ai/llm-gateway/aliases` | JWT（写面 ADMIN） | 管理稳定模型别名（`PUT`）、能力元数据（`/ai/llm-gateway/capabilities`）、智能选路策略与变体（`/ai/llm-gateway/routing-strategies`、`/routing-variants/:alias`）、API Key 策略（`/policies/:apiKeyId`）、单价与消费台账，以及零消耗模拟 `POST /ai/llm-gateway/dry-run` |
| GET | `/admin/llm-gateway/credential-pool/keys` | JWT（ADMIN） | 加密凭据池管理（`POST` / `PATCH` / `DELETE`、AES-256-GCM 落库仅回显掩码与指纹）、人工闭合熔断 `POST .../keys/:id/reset-circuit` 及路由干跑 `POST /admin/llm-gateway/credential-pool/simulate-route` |
| POST | `/admin/llm-gateway/fallback-simulator/run` | JWT（ADMIN） | 只读多 Provider 故障演练；配套帕累托前沿 `GET .../pareto`、KV-Cache 前缀分析 `/admin/llm-gateway/prompt-cache-advisor/*`、影子流量对照 `/admin/llm-gateway/shadow/*` 与离线目录 `/admin/llm-gateway/catalog/*` |

## SCIM 2.0 目录同步（`/scim/v2/*`、`/scim/admin/*`）

面向企业 IdP（如 Okta / Entra ID）的 SCIM 2.0 自动化身份同步接口，以及管理员令牌签发面：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/scim/v2/ServiceProviderConfig` | SCIM 令牌 | 返回 SCIM 2.0 服务提供方能力元数据；整组 `/scim/v2/*` 以 `@Public()` + `ScimTokenGuard` 校验 `Authorization: Bearer scim_...`（SHA-256 + 恒时比对） |
| GET | `/scim/v2/Users` | SCIM 令牌 | 按 filter 分页查询 SCIM 用户；配套 `POST /scim/v2/Users` 预置与 `GET` / `PATCH /scim/v2/Users/:id` 启停与属性更新 |
| GET | `/scim/v2/Groups` | SCIM 令牌 | 按 filter 分页查询 SCIM 组；配套 `POST /scim/v2/Groups`、`GET` / `PATCH` / `DELETE /scim/v2/Groups/:id` 同步组成员 |
| GET | `/scim/admin/tokens` | JWT（ADMIN） | 列出 SCIM 令牌（脱敏，不含摘要与明文）；配套 `POST /scim/admin/tokens`（明文仅创建响应一次性返回）、`GET /scim/admin/tokens/status` 同步概览与 `POST /scim/admin/tokens/:id/revoke` 吊销 |

## 合规导出、证据包与数据治理

涵盖审计哈希链取证、合规态势体检、合规巡检与豁免、数据保留/法律保留以及数据主体隐私请求（DSAR）：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| POST | `/audit/compliance-export/generate` | JWT（ADMIN） | 按 SOC2 / ISO-27001 / 通用治理框架导出防篡改合规证据包与 SHA-256 哈希链（全程脱敏）；配套 `POST /audit/compliance-export/verify` 离/在线链校验与 `GET /audit/verify-chain` 审计链校验 |
| POST | `/evidence-packs` | JWT（ADMIN） | 按员工/项目/用户与时间窗生成脱敏证据包；配套 `GET /evidence-packs`、`:id`、`GET .../:id/download`、`POST .../:id/seal` 封存、`GET .../:id/verify` SHA-256 完整性校验，以及 `GET /evidence-packs/compliance-posture`（与 `/export`）一键合规就绪体检 |
| GET | `/compliance-checks/templates` | JWT（写面 ADMIN） | 合规巡检模板、运行实例（`/compliance-checks/runs*`）与风险豁免审批单（`/compliance-checks/waivers*`） |
| GET | `/retention/policies` | JWT（ADMIN） | 读写分数据类保留策略（`PUT /retention/policies/:dataClass`）、管理法律保留单（`GET` / `POST /retention/holds`、`POST /retention/holds/:id/release`）及手动分批清理 `POST /retention/sweep` |
| POST | `/privacy-requests` | JWT（见说明） | 发起 DSAR 隐私请求：`export` 本人可申请，`erasure` 仅 ADMIN 且 `POST /privacy-requests/:id/approve` 强制双人四眼审批；配套 `GET /privacy-requests`、`:id`、`reject`、`execute`（生成快照或匿名化）与 `GET /privacy-requests/:id/download` |

## 权限规则、策略溯源与审批治理

提供声明式 Agent 工具权限裁决、跨层治理策略解释以及统一审批中心、自动审批策略与 SLA 分级升级：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/permission-rules` | JWT（写面 ADMIN） | 列出声明式 Agent 权限规则与同作用域遮蔽诊断；支持 `POST` / `PATCH` / `DELETE /permission-rules/:id`、`POST /permission-rules/reorder` 优先级重排及只读模拟 `POST /permission-rules/test` |
| POST | `/governance/policy-explain` | JWT（ADMIN） | 统一多层策略溯源诊断（只读零副作用），逐层解释权限、护栏、预算与沙箱裁决依据；配套 `GET /governance/policy-explain/layers` 优先级目录 |
| GET | `/approval-center/items` | JWT（配置 ADMIN） | 跨源审批待办统一列表（普通用户限本人待办与生效委托）；配套批量裁决 `POST /approval-center/batch-decision`、会签 `/approval-center/cosign/:approvalKey*`、SLA 催办规则、外出委托 `/approval-delegations/*`、IM 交互卡片 `/approval-im/*`（`POST /approval-im/callback` 走 HMAC + 防重放校验）与策略指纹快照 `/approval-policy-snapshots/*` |
| GET | `/approval-auto-policy/rules` | JWT（写面 ADMIN） | 条件式审批自动策略（安全缺省 `enabled=false`），配套规范化预设 `GET /approval-auto-policy/presets`、历史回放模拟 `POST .../rules/:id/simulate` 与熔断重置 `POST .../rules/:id/reset-breaker` |
| GET | `/approval-escalation/pending-sla` | JWT（写面 ADMIN） | 待审批单实时 SLA 态势（ok / warning / breached）；配套分级升级规则 `/approval-escalation/rules*` 与静默时段干跑模拟 `POST /approval-escalation/simulate` |

## 维护窗口与跨环境配置晋升

控制面变更窗口冻结、定时任务冲突预览，以及面向多环境的受控配置晋升流水线：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/maintenance-windows` | JWT（写面 ADMIN） | 管理企业维护窗口与发布冻结规则（`POST` / `PATCH` / `DELETE`）；支持实时生效评估 `GET /maintenance-windows/active`、最长 31 天时间轴 `GET /maintenance-windows/calendar`、只读冲突预演 `POST /maintenance-windows/conflict-preview` 与单窗 7/30 天影响预估 `POST /maintenance-windows/:id/impact` |
| POST | `/env-promotion/bundles` | JWT（ADMIN） | 跨环境配置晋升包生命周期：`GET` 列表/详情（含实时 SHA-256 完整性校验）→ `preflight` 干跑 Diff → `submit` 提交待审 → `approve`（强制四眼防自批）/ `reject` → `apply` 原子应用并保存回滚快照 → 按需 `rollback`；另支持 `export` 可验签清单与目标环境 `POST /env-promotion/import/preview` / `import` |

## 事故作战室、运行手册包与可靠发件箱

覆盖线上事故协同与自动复盘、受控 Runbook Pack 安全安装，以及出站 Webhook 可靠投递与熔断诊断：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/incident-war-room` | JWT（按归属过滤） | 创建、查询与更新事故作战室（`POST` / `GET` / `PATCH /:id`，仅创建者、负责人、项目成员或 ADMIN 可见/可写）；支持追加时间线事件 `POST /incident-war-room/:id/events` 与确定性自动复盘导出 `POST /incident-war-room/:id/postmortem` |
| GET | `/runbook-packs` | JWT（安装 ADMIN） | 列出内置与组织自定义 Runbook Pack；支持注册带 SHA-256 签名的自定义包 `POST /runbook-packs/custom`、零写库预检 `POST /runbook-packs/:slug/preflight`、安全一键安装 `POST /runbook-packs/:slug/install`（所有 SOP 强制 `draft`、触发器保持禁用）及安装历史 `GET /runbook-packs/installs` |
| GET | `/webhook-outbox/deliveries` | JWT（ADMIN） | Webhook 可靠发件箱与 DLQ 查询（载荷预览已脱敏）；配套 `POST /webhook-outbox/enqueue`（SSRF 校验入队）、单条与批量重放 `POST .../deliveries/:id/replay` / `bulk-replay`、端点熔断重置 `POST /webhook-outbox/circuits/:endpointKey/reset` 及 24h/7d SLO 指标 `GET /webhook-outbox/slo` |
| GET | `/delivery-diagnostics/summary` | JWT（ADMIN） | 跨子系统出站投递健康总览；配套按目标端点评分卡 `GET /delivery-diagnostics/endpoints`、近期脱敏失败样本 `GET /delivery-diagnostics/failures` 与受控批量重放 `POST /delivery-diagnostics/replay` |

## 配额护栏、双向安全护栏、出站防火墙与沙箱策略

聚合 AI 成本预算护栏、双向内容安全与红队探针、出站 DLP 防火墙、沙箱合成策略及控制面运行态流量隔离运维：

| 方法 | 路径 | 需要认证 | 说明 |
|------|------|:--------:|------|
| GET | `/quota-guardrails/budgets` | JWT（写面 ADMIN） | 多作用域 AI 预算护栏配置（附加实时消耗与周期末燃烧率预测）；支持 `POST` / `PATCH` / `DELETE` 及实时多作用域预检 `POST /quota-guardrails/evaluate`（按最严优先序返回放行/告警/降级/审批/阻断） |
| GET | `/guardrails/policies` | JWT（管理 ADMIN） | 内容安全双向护栏策略、命中审计 `GET /guardrails/hits`、入站/出站/结构化预览评估 `POST /guardrails/evaluate*`，以及内置 12 组提示词注入红队探针 `GET /guardrails/redteam/probes` 与 `POST /guardrails/redteam/run` |
| GET | `/guardrails/egress-firewall/presets` | JWT | 获取内置企业出站白名单与 DLP 外泄防火墙基线；支持零副作用单次检验 `POST /guardrails/egress-firewall/inspect` 与最多 25 条 URL 批量策略模拟 `POST /guardrails/egress-firewall/test-policy` |
| GET | `/sandbox-policies` | JWT（ADMIN） | 沙箱姿态策略 CRUD（`POST` / `GET` / `PATCH` / `DELETE`）、项目+员工+能力组合合成预览 `POST /sandbox-policies/resolve`，以及沙箱拦截/生效审计流水 `GET` / `POST /sandbox-policies/audit-events`（上报端点接受执行器令牌或管理员 JWT） |
| GET | `/runtime-ops/traffic-lanes/status` | JWT（ADMIN） | 控制面三泳道流量隔离并发与削峰统计、在途请求与挂起快照（`/runtime-ops/traffic-lanes/inflight` / `snapshot*`）、事件循环卡顿遥测（`/runtime-ops/event-loop*`）、受控目录存储占用与清理（`/runtime-ops/storage-*`）及工作区广播公告（`/runtime-ops/banners*`，其中 `GET /runtime-ops/banners/active` 面向所有已登录用户） |

<!-- API-APPENDIX:START -->

## 补充端点（由 `openapi.json` 生成，勿手改）

> 本节由 `scripts/gen-api-reference-appendix.mjs` 从 `apps/admin-api/openapi.json` 生成，`scripts/gen-api-reference-appendix.mjs --check` 守卫：**少一个端点或多一个端点都会红**。
> 上面各节按模块手写（职责 / 约定 / 鉴权），本节只保证**端点集合完整**。

共 1562 个操作，覆盖 1285 个路径。

| 方法 | 路径 | 摘要 |
|---|---|---|
| GET | `/.well-known/agent-card.json` | A2A 协作卡（标准发现端点，无鉴权） |
| GET | `/a2a-callbacks` | 分页查询 A2A 回调配置（脱敏，不下发 secret） |
| POST | `/a2a-callbacks` | 为指定任务创建/绑定回调配置（secret 明文一次性返回） |
| GET | `/a2a-callbacks/deliveries` | 分页查询回调投递账本（可按 taskId / status 过滤） |
| POST | `/a2a-callbacks/deliveries/{id}/redeliver` | 手动重投一条账本记录（重置 pending 并立即异步投递） |
| POST | `/a2a-callbacks/test` | 向指定 URL 发一条 test.ping 连通性测试（不落账本） |
| GET | `/a2a/agent-card.json` | A2A 协作卡（别名路径，无鉴权） |
| GET | `/a2a/agents/{employeeId}/card` | 员工能力卡（只列已发布 ∧ 我有授权的员工，能力为 E ∩ G） |
| POST | `/a2a/tasks` | 受理一次委派（202 + 任务句柄；同幂等键重放不新建行） |
| GET | `/a2a/tasks/{taskId}` | 按句柄查状态（O(1) 读；state 为 work_item 八态，escalated 不是错误） |
| POST | `/a2a/tasks/{taskId}/cancel` | 取消（复用既有会话中止；已终态则幂等返回 cancelled=false） |
| GET | `/access-reviews` | 分页列出授权复核活动（仅 ADMIN） |
| POST | `/access-reviews` | 创建授权复核活动（draft；仅 ADMIN） |
| GET | `/access-reviews/{id}` | 授权复核活动详情（活动 + 快照项 + 全量计数；仅 ADMIN） |
| POST | `/access-reviews/{id}/cancel` | 取消复核：draft\|active→cancelled（仅 ADMIN） |
| POST | `/access-reviews/{id}/complete` | 完成复核：active→completed（仅 ADMIN） |
| POST | `/access-reviews/{id}/items/{itemId}/decision` | 单项裁决 keep / revoke（仅 ADMIN） |
| POST | `/access-reviews/{id}/start` | 启动复核：draft→active 并快照全部生效授权（仅 ADMIN） |
| GET | `/admin/llm-gateway/catalog/bundled` | 读取离线内置模型能力目录、分时费率模板与当前生效时段 |
| GET | `/admin/llm-gateway/catalog/my-limits` | 自助查询当前登录用户本人 API Key 的网关速率、并发与预算限额 |
| POST | `/admin/llm-gateway/catalog/sync` | 比对已配置模型与内置能力目录并执行预览或落库同步（严格保护 lockedByAdmin 条目） |
| POST | `/admin/llm-gateway/catalog/tariff-preview` | 计算指定模型与用量在基准与分时错峰窗口下的精确微美元费用预览 |
| GET | `/admin/llm-gateway/credential-pool/keys` | 列出所有 LLM 凭据池条目（仅掩码/指纹）、实时 RPM/TPM 利用率、熔断状态与 Provider 汇总 |
| POST | `/admin/llm-gateway/credential-pool/keys` | 新增 LLM Provider 池化凭据（AES-256-GCM 加密落库，仅返回掩码与指纹） |
| DELETE | `/admin/llm-gateway/credential-pool/keys/{id}` | 删除池化凭据并清理其内存配额滑窗（写审计日志） |
| PATCH | `/admin/llm-gateway/credential-pool/keys/{id}` | 更新池化凭据配额/权重/优先级/启停状态或在线轮换 API Key（写审计日志） |
| POST | `/admin/llm-gateway/credential-pool/keys/{id}/reset-circuit` | 人工闭合熔断器、清除冷却时间与连续失败计数（写审计日志） |
| POST | `/admin/llm-gateway/credential-pool/simulate-route` | 干跑路由模拟器：预览选定 Key、KV-Cache 亲和命中、备选切换链及跳过原因（不产生副作用） |
| GET | `/admin/llm-gateway/fallback-simulator/pareto` | 计算活跃配置与内置目录模型的 2D/3D 成本-延迟-能力帕累托最优前沿 |
| POST | `/admin/llm-gateway/fallback-simulator/run` | 执行只读多 Provider 故障演练（不修改配置、不影响流量、不触发外部 LLM 调用） |
| POST | `/admin/llm-gateway/prompt-cache-advisor/analyze-prefix` | 检测系统提示词、工具声明与轮次间隔中的 6 类 KV-Cache 破坏反模式并输出重排方案与月度省费估算 |
| GET | `/admin/llm-gateway/prompt-cache-advisor/report` | 聚合 ai_usage_ledger 的 KV-Cache 命中率、实际节省与错失节省（按 Provider 与模型拆分，fail-open） |
| GET | `/admin/llm-gateway/shadow/reports` | 查询 LLM 网关影子流量并排对照报告（P50/P95 延迟、节省率、一致性与错误率） |
| GET | `/admin/llm-gateway/shadow/rules` | 列出 LLM 网关影子镜像规则（支持按别名与启停状态筛选） |
| POST | `/admin/llm-gateway/shadow/rules` | 创建 LLM 网关影子镜像规则（仅 ADMIN，写审计日志） |
| DELETE | `/admin/llm-gateway/shadow/rules/{id}` | 删除 LLM 网关影子镜像规则及关联样本（仅 ADMIN，写审计日志） |
| PATCH | `/admin/llm-gateway/shadow/rules/{id}` | 更新或启停 LLM 网关影子镜像规则（仅 ADMIN，写审计日志） |
| POST | `/admin/llm-gateway/shadow/rules/{id}/record-sample` | 写入单次主/影子并排对照样本（强制脱敏差异预览、校验每日预算上限与过期并按需自动暂停，仅 ADMIN） |
| POST | `/agent-collab/assignments/{id}/candidate-package` | - |
| POST | `/agent-collab/assignments/{id}/clarifications/ack` | - |
| POST | `/agent-collab/assignments/{id}/complete` | - |
| POST | `/agent-collab/assignments/{id}/media` | - |
| POST | `/agent-collab/assignments/{id}/progress` | - |
| POST | `/agent-collab/capability` | - |
| POST | `/agent-collab/clarifications` | - |
| POST | `/agent-collab/llm` | - |
| GET | `/agent-collab/models` | - |
| POST | `/agent-collab/poll` | - |
| GET | `/agent-evals/alert-rules` | 列出可见评测集的阈值告警规则 |
| POST | `/agent-evals/alert-rules` | 新建阈值告警规则（评测集创建者或管理员） |
| PATCH | `/agent-evals/alert-rules/{id}` | 更新阈值告警规则（评测集创建者或管理员） |
| GET | `/agent-evals/alerts` | 分页列出可见评测集的阈值告警 |
| GET | `/agent-evals/candidates` | 分页查询评测候选池与来源分布统计 |
| POST | `/agent-evals/candidates/{id}/accept` | 接受候选并转为一条评测用例 |
| POST | `/agent-evals/candidates/{id}/reject` | 驳回评测候选 |
| POST | `/agent-evals/candidates/from-feedback` | 从差评反馈幂等生成评测候选 |
| DELETE | `/agent-evals/cases/{id}` | 删除评测用例（所属评测集创建者或管理员；历史运行快照不受影响） |
| PATCH | `/agent-evals/cases/{id}` | 更新评测用例（所属评测集创建者或管理员） |
| GET | `/agent-evals/datasets` | 分页列出可见评测集（team 全员可见 + private 仅创建者/管理员） |
| POST | `/agent-evals/datasets` | 新建评测集（登录用户；名称全局唯一） |
| POST | `/agent-evals/datasets/{datasetId}/import-from-session` | 从脱敏生产会话收获回归评测用例（支持 dryRun 预览） |
| DELETE | `/agent-evals/datasets/{id}` | 删除评测集（创建者或管理员；事务级联删用例/运行/结果） |
| GET | `/agent-evals/datasets/{id}` | 读取评测集详情（含用例数与最近运行摘要） |
| PATCH | `/agent-evals/datasets/{id}` | 更新评测集（创建者或管理员） |
| GET | `/agent-evals/datasets/{id}/cases` | 列出评测集下的全部用例（按 orderIndex 升序） |
| POST | `/agent-evals/datasets/{id}/cases` | 新建评测用例（评测集创建者或管理员） |
| POST | `/agent-evals/datasets/{id}/runs` | 发起评测运行（评测集创建者或管理员） |
| GET | `/agent-evals/datasets/{id}/stats` | 评测集最近 N 次已完成运行的通过率趋势（时间升序） |
| POST | `/agent-evals/judge/run/{runId}` | 对一次评测运行执行自动评审评分（评测集创建者或管理员） |
| GET | `/agent-evals/runs` | 分页列出运行（按评测集可见性过滤；可按 datasetId / status 收窄） |
| GET | `/agent-evals/runs/{id}` | 读取运行详情（含逐条结果快照与提交状态） |
| POST | `/agent-evals/runs/{id}/cancel` | 取消运行（运行创建者或管理员；running → cancelled） |
| GET | `/agent-evals/runs/{runId}/failure-taxonomy` | 获取单次评测运行的失败根因 Pareto 分析报告（纯确定性、零 LLM 成本） |
| PATCH | `/agent-evals/runs/{runId}/results/{resultId}` | 提交单条评测结果（运行创建者或管理员） |
| GET | `/agent-evals/schedules` | 列出可见评测集的评测定时计划 |
| POST | `/agent-evals/schedules` | 新建评测定时计划（评测集创建者或管理员） |
| DELETE | `/agent-evals/schedules/{id}` | 删除评测定时计划（评测集创建者或管理员） |
| PATCH | `/agent-evals/schedules/{id}` | 更新评测定时计划（评测集创建者或管理员） |
| GET | `/agent-evals/taxonomy/categories` | 获取评测失败根因分类目录与对应修复模式（8 类标准桶 + other） |
| POST | `/agent-feedback` | 提交 / 更新自己对某条 AI 回答的反馈 |
| DELETE | `/agent-feedback/{id}` | 删除自己的反馈 |
| GET | `/agent-feedback/mine` | 查询自己的反馈（可按会话过滤，按时间倒序） |
| GET | `/agent-feedback/recent` | 管理面：最近反馈（含评论，已脱敏并按 500 字截断） |
| GET | `/agent-feedback/stats` | 管理面：AI 回答质量统计（总量 / 好评率 / 按天 / 按员工 / 按模型 / 差评原因） |
| GET | `/agent-followups/todos` | 列出当前用户的跨会话跟进待办（支持扁平或按组折叠，按状态/员工/负责方过滤） |
| POST | `/agent-followups/todos` | 创建跟进待办（携带 dedupeKey 时自动执行打开态去重与 14d 交接 / 30d 忽略抑制） |
| DELETE | `/agent-followups/todos/{id}` | 软忽略跟进待办（置为 dismissed 并写入 30 天去重抑制窗口） |
| POST | `/agent-followups/todos/{id}/handover` | 一键交接给数字员工（写 14 天去重窗口并返回工作台预填载荷，绝不自动发送） |
| PATCH | `/agent-followups/todos/{id}/status` | 更新跟进待办状态（open / done / handed_over / dismissed），并按需写入抑制窗口 |
| GET | `/agent-followups/wakes` | 列出会话自唤醒计划（支持按 sessionId / status 过滤） |
| POST | `/agent-followups/wakes` | 调度有界会话自唤醒（强制 1 分钟..30 天、单会话最多 5 条、连续接力上限 24 次） |
| DELETE | `/agent-followups/wakes/{id}` | 取消尚处于 scheduled 状态的会话自唤醒计划 |
| POST | `/agent-followups/wakes/reset-relay/{sessionId}` | 在人工发送消息后复位指定会话的连续自唤醒接力计数 |
| GET | `/agent-plan/cards/{cardId}/checklist` | 查看计划卡逐步骤检查清单与收紧后的允许工具列表 |
| POST | `/agent-plan/cards/{cardId}/step-decisions` | 提交计划卡逐步骤勾选审批、跳过与说明修订决定 |
| PATCH | `/agent-plan/cards/{cardId}/steps/{stepId}/progress` | 更新单个已批准计划步骤的实时执行进度 |
| GET | `/agent-plan/cards/{id}` | 查看计划卡详情 |
| POST | `/agent-plan/cards/{id}/approve` | 批准计划卡并绑定授权范围 |
| POST | `/agent-plan/cards/{id}/reject` | 驳回计划卡（proposed → rejected） |
| GET | `/agent-plan/sessions/{sessionId}/active` | 查询会话当前活跃计划卡与授权快照摘要 |
| POST | `/agent-plan/sessions/{sessionId}/enter` | 进入计划模式并创建计划卡 |
| POST | `/agent-plan/sessions/{sessionId}/exit` | 退出计划模式并恢复原会话模式 |
| POST | `/agent-topic-bus/publish` | 向内部 Agent 主题总线发布事件（支持 dryRun 试运行） |
| GET | `/agent-topic-bus/subscriptions` | 列出声明式内部 Agent 主题订阅列表 |
| POST | `/agent-topic-bus/subscriptions` | 创建声明式内部 Agent 主题订阅并记录审计日志（仅 ADMIN） |
| DELETE | `/agent-topic-bus/subscriptions/{id}` | 删除声明式内部 Agent 主题订阅并记录审计日志（仅 ADMIN） |
| PATCH | `/agent-topic-bus/subscriptions/{id}` | 更新声明式内部 Agent 主题订阅并记录审计日志（仅 ADMIN） |
| POST | `/agent-topic-bus/subscriptions/{id}/simulate` | 无副作用干跑模拟单条主题订阅的命中判定与提示词渲染 |
| GET | `/agent/approvals/pending` | 列出待我审批单（含总数、截断与降级标记） |
| POST | `/agent/arena/compare` | 多模型并行对比竞技场（支持盲测洗牌与 2..4 路零副作用并排推理） |
| GET | `/agent/arena/leaderboard` | 获取企业多模型确定性 Elo 排行榜与紧凑两两交锋胜负矩阵 |
| POST | `/agent/arena/runs/{runId}/reveal` | 不投票直接揭晓盲测对比的真实模型身份 |
| POST | `/agent/arena/runs/{runId}/vote` | 为单次竞技场对比提交成对投票，自动揭晓模型身份并返回即时 Elo 变化 |
| GET | `/agent/budget` | 获取生效的 Agent 预算设置 |
| POST | `/agent/context-pins/pack-preview` | 多窗口上下文智能装箱模拟（32k / 64k / 128k / 200k） |
| GET | `/agent/context-pins/sessions/{sessionId}/breakdown` | 查看会话 8 层上下文 token 拆解、置顶项与多窗口存活汇总 |
| PUT | `/agent/context-pins/sessions/{sessionId}/pins` | 原子更新会话置顶上下文列表（零迁移，上限 20 项，自动脱敏） |
| POST | `/agent/context-tools/search-bm25` | 零依赖 Okapi BM25 延迟 MCP 工具检索（含嵌套 Schema 索引与拼写建议） |
| POST | `/agent/context-tools/sessions/{sessionId}/microcompact-preview` | Stage-1 无损微压缩干跑预览（零 LLM、只读、严格保留错误与置顶步骤） |
| GET | `/agent/deliveries` | 列出本人名下的定时投递任务 |
| DELETE | `/agent/deliveries/{id}` | 删除定时投递任务 |
| GET | `/agent/deliveries/{id}` | 读取定时投递任务详情 |
| PATCH | `/agent/deliveries/{id}` | 更新定时投递任务计划 / 正文 |
| POST | `/agent/deliveries/{id}/pause` | 暂停定时投递任务 |
| POST | `/agent/deliveries/{id}/resume` | 恢复定时投递任务 |
| POST | `/agent/deliveries/{id}/run-now` | 手动立即触发一次定时投递 |
| GET | `/agent/durable-approvals` | 分页查询持久化审批票据（ADMIN 全量，普通用户仅限本人签发或有管理权的作用域） |
| POST | `/agent/durable-approvals` | 签发有界持久化审批票据（最长 24 小时、最多 100 次；禁止 dangerous 跨会话与危险 shell 参数） |
| POST | `/agent/durable-approvals/{id}/revoke` | 撤销指定持久化审批票据（签发人、作用域属主或 ADMIN 可操作，幂等） |
| POST | `/agent/ephemeral/sessions` | 创建临时无痕（Incognito / Ephemeral）零落库会话 |
| DELETE | `/agent/ephemeral/sessions/{token}` | 立即零化并擦除无痕会话 |
| GET | `/agent/ephemeral/sessions/{token}` | 读取无痕会话内存快照（属主或 ADMIN 可见） |
| POST | `/agent/ephemeral/sessions/{token}/messages` | 向无痕会话发送消息（零落库、禁用工具与记忆提取） |
| POST | `/agent/ephemeral/sessions/{token}/promote` | 将无痕会话显式转正为持久化 AgentSession + AgentStep |
| POST | `/agent/executions/{execId}/confirm` | 显式确认执行已被业务确认（北极星 business_confirmed 事件源） |
| POST | `/agent/goal-controller/{sessionId}/evaluate-turn` | 评估最新一轮回复并决定是否入队下一自主轮次 |
| POST | `/agent/goal-controller/{sessionId}/nudge` | 写入运行中人工微调指令（不污染原始对话历史） |
| POST | `/agent/goal-controller/{sessionId}/start` | 显式确认并启动自主目标多轮执行 |
| GET | `/agent/goal-controller/{sessionId}/status` | 读取会话自主目标执行状态、轮次/墙钟余量与最近判定 |
| POST | `/agent/goal-controller/{sessionId}/stop` | 安全停用自主目标续航（auto_continue = false） |
| GET | `/agent/grants` | 列出活跃的会话级审批授权（全局，只读） |
| GET | `/agent/grants/export` | 导出活跃的会话级审批授权为 CSV（全局，只读） |
| GET | `/agent/hooks` | 列出 Agent 生命周期钩子 配置 |
| POST | `/agent/hooks` | 新建 Agent 生命周期钩子（ADMIN） |
| DELETE | `/agent/hooks/{id}` | 删除 Agent 生命周期钩子（ADMIN） |
| PATCH | `/agent/hooks/{id}` | 更新 Agent 生命周期钩子（ADMIN） |
| GET | `/agent/hooks/runs` | 查询 Agent 钩子执行账本（ADMIN） |
| POST | `/agent/hooks/test` | 试跑匹配的钩子 并返回聚合裁决（不写账本） |
| GET | `/agent/inbox/counts` | 收件箱各项计数（读不到时为 null，绝不伪装成 0） |
| GET | `/agent/kill-switch` | 读取 Agent 全局紧急停机闸状态（任何登录用户） |
| POST | `/agent/kill-switch` | 设置 Agent 全局紧急停机闸（仅 ADMIN） |
| GET | `/agent/kill-switch/active` | 读取当前生效的停机闸摘要（管理台顶部红条实时展示） |
| POST | `/agent/kill-switch/resume` | 恢复 Agent 全局紧急停机闸（仅 ADMIN） |
| GET | `/agent/models/available` | 查询当前可用的 AI 模型与标准档位（fast / balanced / reasoning）清单，用于工作台受控模型选择器 |
| GET | `/agent/north-star/metrics` | 北极星双口径周报（严格 business_confirmed + 代理值，绝不混用） |
| POST | `/agent/plan-crew/cards/{cardId}/dispatch-crew` | 受控将已批准计划卡步骤按依赖波次派发为协作任务板条目 |
| POST | `/agent/plan-crew/sessions/{sessionId}/edit-fork` | 行内编辑历史用户消息并创建分支会话（原会话零修改） |
| GET | `/agent/plan-crew/sessions/{sessionId}/mind-map-footer` | 读取会话探索图与有界实时调查注脚（默认 ≤300 tokens） |
| POST | `/agent/plan-crew/sessions/{sessionId}/mind-map/ops` | 工作台操作员直接变更会话探索图（新增假设分支或更新节点状态） |
| GET | `/agent/policy/snapshot` | 读取当前审批策略快照（布尔开关 + 同源策略指纹） |
| POST | `/agent/ptc/dry-run` | 只读代码模式批量工具编排干跑沙箱（零副作用、零写库） |
| GET | `/agent/replay-fixtures/export/{sessionId}` | 导出确定性脱敏会话回放夹具（acf-replay-fixture/v1） |
| POST | `/agent/replay-fixtures/verify` | 无密钥 CI 离线回放夹具回归校验（零 LLM 调用、零副作用） |
| POST | `/agent/safety/classify-shell` | 深度 Argv/Flag 零 I/O 只读 Shell 命令分类（含不可覆盖黑名单预检） |
| POST | `/agent/safety/validate-output` | 严格 JSON Schema（Draft 2020-12 子集）结构化输出校验与修复提示构造 |
| GET | `/agent/session-auto-resume/candidates` | 按当前 policy 列出可恢复的会话候选（只读） |
| POST | `/agent/session-auto-resume/continue-all` | 继续全部：对给定（缺省当前全部）候选执行自动续跑 |
| POST | `/agent/session-auto-resume/continue-batch` | 批量继续：按会话 ID 或候选列表一键批量续跑（供恢复提示条调用） |
| POST | `/agent/session-auto-resume/dismiss` | 不再继续：把该会话的未结算恢复标记置为已结算 |
| POST | `/agent/session-auto-resume/dismiss-batch` | 批量放弃：按会话 ID 列表（省略则放弃全部候选）一键批量结算恢复标记 |
| GET | `/agent/session-auto-resume/policy` | 读取会话自动恢复策略（policy/unsettledPolicy/settleMs/settleWindowMs/concurrency） |
| POST | `/agent/session-auto-resume/scan` | 手动触发一轮会话自动恢复扫描 |
| GET | `/agent/session-bookmarks` | 列出当前用户的会话置顶 / 星标 / 自定义标签记录及聚合标签计数 |
| POST | `/agent/session-bookmarks/batch-tag` | 批量为最多 50 个会话追加或移除自定义标签 |
| GET | `/agent/session-deliverables/{sessionId}` | 列出本会话全部轮次的交付物摘要（按轮聚合，不回文件清单） |
| GET | `/agent/session-deliverables/{sessionId}/turns/{turnSeq}` | 读取某轮交付物与工作区变更摘要 |
| POST | `/agent/session-deliverables/{sessionId}/turns/{turnSeq}/changes` | 记录本轮工作区变更摘要 |
| POST | `/agent/session-deliverables/{sessionId}/turns/{turnSeq}/declared` | 记录 present 工具声明的本轮交付文件 |
| GET | `/agent/session-folders` | 列出当前用户可见的全部会话文件夹（附 sessionCount 与 sessionIds 映射） |
| POST | `/agent/session-folders` | 创建会话文件夹（私有或团队共享，支持工作区上下文配置） |
| DELETE | `/agent/session-folders/{id}` | 删除会话文件夹（仅解除关联，绝不删除会话本身） |
| PATCH | `/agent/session-folders/{id}` | 更新会话文件夹（重命名 / 改色 / 换图标 / 改排序 / 改绑定项目 / 上下文配置） |
| PATCH | `/agent/session-folders/{id}/context` | 更新会话文件夹的可继承工作区上下文配置 |
| GET | `/agent/session-folders/{id}/effective-context` | 获取文件夹解析后的可继承上下文快照 |
| POST | `/agent/session-folders/{id}/sessions` | 批量放入会话到文件夹（可选 moveFromFolderId 支持拖拽移动） |
| DELETE | `/agent/session-folders/{id}/sessions/{sessionId}` | 从文件夹移出单条会话（仅解除关联，绝不删除会话本身） |
| DELETE | `/agent/session-goal/{sessionId}` | 清除会话级目标（revision CAS 删除） |
| GET | `/agent/session-goal/{sessionId}` | 读取会话级目标（无目标返回 null） |
| PATCH | `/agent/session-goal/{sessionId}` | 更新会话级目标的 objective / maxGoalRounds（CAS） |
| POST | `/agent/session-goal/{sessionId}` | 为会话创建会话级目标（首建，已存在 409） |
| PUT | `/agent/session-goal/{sessionId}` | 创建或替换会话级目标（已有目标走 revision CAS） |
| POST | `/agent/session-goal/{sessionId}/admit-round` | 轮次准入：仅 active 且未达 maxGoalRounds 时 admitted |
| POST | `/agent/session-goal/{sessionId}/block` | 阻塞会话级目标：active → blocked（带 blockedReason） |
| POST | `/agent/session-goal/{sessionId}/complete` | 完成会话级目标：active → complete |
| POST | `/agent/session-goal/{sessionId}/pause` | 暂停会话级目标：active → paused |
| POST | `/agent/session-goal/{sessionId}/resume` | 恢复会话级目标：paused \| blocked → active |
| GET | `/agent/session-mind-map/{sessionId}` | 读取会话的探索图（目标、节点与连线） |
| POST | `/agent/session-mind-map/{sessionId}/ops` | 按顺序应用一批探索图操作并返回最新图 |
| GET | `/agent/session-profiler/{sessionId}` | 获取会话执行火焰图、工具瓶颈榜、Token/缓存曲线与优化建议（只读、零迁移） |
| GET | `/agent/session-profiler/{sessionId}/export` | 导出会话执行火焰图与工具瓶颈剖析报告（脱敏 Markdown + JSON 摘要 + SHA-256） |
| GET | `/agent/session-query/search` | 跨会话消息全文检索 |
| POST | `/agent/session-query/sessions/{id}/sync` | 重建单个会话的检索文档 |
| GET | `/agent/session-references` | 列出目标会话的跨会话引用（createdAt 倒序） |
| POST | `/agent/session-references` | 创建跨会话引用（把源会话的若干步冻结成只读快照注入目标会话） |
| DELETE | `/agent/session-references/{id}` | 删除一条跨会话引用 |
| GET | `/agent/session-references/{id}` | 查看单条跨会话引用（含只读快照与引用块） |
| GET | `/agent/session-share/{token}` | 按分享码读取会话的只读步骤投影（免 JWT） |
| GET | `/agent/session-shares` | 列出某会话的只读分享（不含分享摘要） |
| POST | `/agent/session-shares` | 创建会话只读分享链接（明文分享码仅返回一次） |
| POST | `/agent/session-shares/{id}/revoke` | 撤销会话只读分享链接 |
| GET | `/agent/session-telemetry/preview/{sessionId}` | 预览某会话的脱敏遥测事件 |
| POST | `/agent/session-telemetry/record` | 记录一条会话遥测事件（服务端脱敏后写入） |
| GET | `/agent/session-telemetry/settings` | 读取会话遥测的共享级别与字节上限 |
| PUT | `/agent/session-telemetry/sharing` | 设置会话遥测共享级别（仅管理员） |
| GET | `/agent/session-title/{sessionId}` | 读取会话标题、标题来源与生成时间 |
| PATCH | `/agent/session-title/{sessionId}` | 用户手工设置会话标题并钉住，不再自动覆盖 |
| POST | `/agent/session-title/{sessionId}/regenerate` | 重新生成会话标题（不覆盖用户手工设置的标题） |
| GET | `/agent/session-worktrees` | 列出会话的工作树（含已移除的软删记录） |
| POST | `/agent/session-worktrees` | 为会话创建隔离工作树（已有 active 时幂等返回） |
| DELETE | `/agent/session-worktrees/{id}` | 移除工作树并把记录软删为 removed |
| GET | `/agent/sessions` | 列出 Agent 会话（最新在前） |
| POST | `/agent/sessions` | 创建一个 Agent 会话并入队执行 |
| GET | `/agent/sessions/{id}` | 获取某个 Agent 会话及其步骤 |
| GET | `/agent/sessions/{id}/approvals` | 列出会话的全部审批单（普通用户仅本人会话） |
| POST | `/agent/sessions/{id}/approvals/{approvalKey}/deny` | 拒绝 Agent 审批单 |
| POST | `/agent/sessions/{id}/approvals/{approvalKey}/grant` | 批准 Agent 审批单并恢复会话 |
| POST | `/agent/sessions/{id}/approvals/{approvalKey}/phrase` | 用审批短语处置 Agent 审批单（一次性授权） |
| POST | `/agent/sessions/{id}/assign` | 交接 Agent 会话只读归属（或清空交接人） |
| GET | `/agent/sessions/{id}/branches` | 列出会话及其父会话 / 所有可见同源兄弟分支摘要 |
| POST | `/agent/sessions/{id}/cancel` | 取消（中止）Agent 会话 |
| GET | `/agent/sessions/{id}/checkpoints` | 列出会话的检查点（createdAt 倒序） |
| POST | `/agent/sessions/{id}/checkpoints` | 为会话创建一个步级检查点（快照当前 steps） |
| GET | `/agent/sessions/{id}/checkpoints/{checkpointId}` | 查看单个检查点（含 snapshotJson） |
| POST | `/agent/sessions/{id}/checkpoints/fork` | 从当前状态、任意步切片（upToStepSeq）或某个检查点 fork 前缀到新会话（原会话零改动） |
| POST | `/agent/sessions/{id}/checkpoints/rewind` | 从检查点 rewind：新会话承载该时点的快照前缀，原会话零改动 |
| GET | `/agent/sessions/{id}/compactions` | 列出某会话的上下文压缩账本 |
| POST | `/agent/sessions/{id}/compactions/run` | 触发一次上下文压缩判定（达到阈值才写账本） |
| GET | `/agent/sessions/{id}/context-folds` | 读取某会话的运行中上下文折叠账本（只读，最近 N 条） |
| GET | `/agent/sessions/{id}/context-pressure` | 获取 Agent 会话的上下文压力投影 |
| POST | `/agent/sessions/{id}/crystallize` | 将任意数字员工 / Agent 对话一键蒸馏为参数化 SOP 草稿或默认禁用态的个人自动化规则 |
| POST | `/agent/sessions/{id}/deliveries` | 为会话创建定时投递任务 |
| GET | `/agent/sessions/{id}/export` | 导出 Agent 会话完整转录（JSON） |
| GET | `/agent/sessions/{id}/export/html` | 导出 Agent 会话可读报告（自包含可打印 HTML） |
| GET | `/agent/sessions/{id}/export/markdown` | 导出 Agent 会话可读报告（Markdown） |
| GET | `/agent/sessions/{id}/grant-revocations` | 列出会话内撤销会话级免审授权的审计历史（只读） |
| GET | `/agent/sessions/{id}/grants` | 列出会话内生效的免审授权（只读） |
| POST | `/agent/sessions/{id}/grants/{approvalKey}/revoke` | 撤销会话内生效的免审授权（收回同参免审通行证） |
| POST | `/agent/sessions/{id}/grants/revoke-stale` | 批量撤销会话内策略已失效的免审授权 |
| POST | `/agent/sessions/{id}/messages` | 追加用户消息并续跑 Agent 会话 |
| GET | `/agent/sessions/{id}/queue` | 某个会话的队列事实（还有没有 job / 是否积压 / 停摆成因） |
| GET | `/agent/sessions/{id}/read-cursor` | 读取 Agent 会话的已读位点 |
| POST | `/agent/sessions/{id}/read-cursor` | 上报 Agent 会话的已读位点 |
| POST | `/agent/sessions/{id}/resume` | 恢复挂起/失败的 Agent 会话 |
| POST | `/agent/sessions/{id}/steer` | 向 waiting_input 会话追加 steer 意图（下一轮步边界注入） |
| GET | `/agent/sessions/{id}/stream` | Agent 会话事件 SSE 流 |
| GET | `/agent/sessions/{id}/subagents` | 列出指定会话的直接子代理 |
| POST | `/agent/sessions/{id}/subagents` | 在指定会话下派生子代理 |
| GET | `/agent/sessions/{id}/subagents/tree` | 查询指定会话的子代理父子拓扑树（状态、回报态与耗时） |
| POST | `/agent/sessions/{id}/subagents/wait` | 等待指定会话的全部直接子代理（聚合） |
| GET | `/agent/sessions/{id}/tool-calls/{rowId}/timeline` | 工具调用的状态迁移时间线 |
| GET | `/agent/sessions/{sessionId}/ask-user` | 列举指定会话的结构化提问卡片（待回答与已回答，含计数） |
| POST | `/agent/sessions/{sessionId}/ask-user/{promptId}/answer` | 提交结构化提问卡片的回答（原子冻结防双答，并自动唤醒等待中会话） |
| GET | `/agent/sessions/{sessionId}/attachments` | 列出当前会话附件（仅元信息与预览标记，不含大正文） |
| POST | `/agent/sessions/{sessionId}/attachments` | 上传/保存会话附件（支持 JSON content/base64/dataUrl 或 multipart file） |
| DELETE | `/agent/sessions/{sessionId}/attachments/{attachmentId}` | 删除指定会话附件 |
| GET | `/agent/sessions/{sessionId}/attachments/{attachmentId}` | 获取单附件详情与预览内容（脱敏文本或图片 dataUrl） |
| GET | `/agent/sessions/{sessionId}/attachments/{attachmentId}/download` | 下载单附件原始字节流（文本类附件返回脱敏后的内容） |
| PUT | `/agent/sessions/{sessionId}/bookmark` | 幂等更新当前用户对指定会话的置顶 / 星标 / 标签 / 色标 / 短备注 |
| POST | `/agent/sessions/{sessionId}/compaction/apply` | 应用会话上下文压缩（默认 dryRun=true；dryRun=false 时落检查点并记审计） |
| PUT | `/agent/sessions/{sessionId}/compaction/pins` | 更新会话上下文压缩的置顶保留步骤列表（零迁移，上限 50 个） |
| GET | `/agent/sessions/{sessionId}/compaction/preview` | 上下文压缩干跑预览（逐步骤处置计划与 token 节省估算） |
| GET | `/agent/sessions/{sessionId}/llm-trace` | 查看会话级底层 LLM 调用 Trace（TTFT / 输出 TPS / 缓存命中 / 重试跳数 / 估算费用） |
| GET | `/agent/sessions/{sessionId}/manifest` | 查询会话有效能力、沙箱隔离诚实度与 Hook 聚合清单（严格只读、零密钥） |
| GET | `/agent/sessions/{sessionId}/manifest/hook-traces` | 查询会话生命周期 Hook 执行追踪明细（非 ADMIN 自动脱敏剥离处理器） |
| DELETE | `/agent/sessions/{sessionId}/model-preference` | 清除会话级模型偏好，恢复系统默认模型配置（幂等） |
| GET | `/agent/sessions/{sessionId}/model-preference` | 读取指定会话当前的模型 / Provider 偏好（无设置时返回默认态） |
| PUT | `/agent/sessions/{sessionId}/model-preference` | 设置或更新会话级模型 / Provider 偏好（支持标准档位 alias 或显式 provider + model） |
| POST | `/agent/sessions/{sessionId}/replay-dry-run` | 无副作用 What-If 对比回放（切换模型/温度/提示词，禁用全部工具执行） |
| GET | `/agent/sessions/{sessionId}/rewind/checkpoints` | 列出会话的回溯检查点（含摘要、受影响产物与元数据） |
| POST | `/agent/sessions/{sessionId}/rewind/checkpoints` | 在指定 stepSeq 创建具名回溯检查点（捕获截至该步的摘要与产物） |
| POST | `/agent/sessions/{sessionId}/rewind/execute` | 执行会话回溯（默认 fork_clean 非破坏性克隆新会话；mark_rewind 追加标记步并更新游标） |
| POST | `/agent/sessions/{sessionId}/rewind/preview` | 非破坏性计算回溯至目标 stepSeq 的影响预览（副作用工具与后续产物） |
| GET | `/agent/sessions/{sessionId}/shares` | 列出指定会话的全部快照分享链接元数据 |
| POST | `/agent/sessions/{sessionId}/shares` | 创建会话只读脱敏快照分享链接（明文 shareToken 仅此一次返回） |
| POST | `/agent/sessions/{sessionId}/side-question` | 对指定会话发起临时旁路只读追问（/btw） |
| GET | `/agent/sessions/{sessionId}/trace-waterfall` | 获取端到端会话执行瀑布图与瓶颈剖析（LLM TTFT/生成、工具/MCP、审批等待、子代理委派） |
| GET | `/agent/sessions/{sessionId}/workspace-items` | 列出会话画布产物列表（置顶优先，支持按类型/置顶/标签/关键词过滤） |
| POST | `/agent/sessions/{sessionId}/workspace-items` | 在会话画布中创建新产物（初始 v1，并落首条不可变版本快照） |
| DELETE | `/agent/sessions/{sessionId}/workspace-items/{itemId}` | 删除单个会话画布产物 |
| GET | `/agent/sessions/{sessionId}/workspace-items/{itemId}` | 获取单个会话画布产物详情（包含不可变修订历史与沉淀血缘） |
| PATCH | `/agent/sessions/{sessionId}/workspace-items/{itemId}` | 更新会话画布产物（版本号递增并追加不可变快照，历史窗口上限 20 版） |
| GET | `/agent/sessions/{sessionId}/workspace-items/{itemId}/diff` | 计算画布产物任意两个历史修订版本之间的行级 Unified Diff 统计与 Hunk |
| PATCH | `/agent/sessions/{sessionId}/workspace-items/{itemId}/pin` | 置顶 / 取消置顶或调整单个画布产物的排序权重（不递增正文版本） |
| POST | `/agent/sessions/{sessionId}/workspace-items/{itemId}/promote` | 将画布产物一键沉淀为企业资产（直接落库知识库文档，或生成含血缘的 SOP / 任务草稿预填载荷） |
| POST | `/agent/sessions/{sessionId}/workspace-items/{itemId}/restore/{version}` | 恢复画布产物至指定历史版本（生成新版本快照，不覆写既有历史） |
| PATCH | `/agent/sessions/{sessionId}/workspace-items/reorder` | 按拖拽后的 UUID 列表批量重排会话画布产物顺序（不递增正文版本） |
| GET | `/agent/sessions/backlogged` | 列出「调度积压」的会话（pending 但队列里没有对应 job）；普通用户按归属收窄 |
| GET | `/agent/sessions/queue-idle` | 队列是否空转（worker 在册却不再消费新 job） |
| GET | `/agent/sessions/queue-stall` | 队列是否停摆（有活排队但结构上没人能消费） |
| DELETE | `/agent/sessions/shares/{shareId}` | 立即吊销会话快照分享链接 |
| GET | `/agent/shared-sessions/{token}` | 按分享访问码读取只读脱敏会话快照（需登录态） |
| POST | `/agent/spill` | 保存一段大工具结果（未超阈值返回 spilled=false） |
| DELETE | `/agent/spill/{id}` | 删除一条溢写记录及其文件 |
| GET | `/agent/spill/{id}` | 按溢写记录编号分页读取全文（支持 grep 子串筛行） |
| GET | `/agent/subagent-policy` | 读取子代理并发/超时策略 |
| GET | `/agent/subagents/{id}` | 读取子代理状态摘要 |
| POST | `/agent/subagents/{id}/messages` | 向在管子代理追加指令 |
| GET | `/agent/subagents/{id}/result` | 读取子代理最后结论 |
| POST | `/agent/subagents/{id}/stop` | 终止子代理（走既有取消路径） |
| POST | `/agent/subagents/{id}/wait` | 等待子代理到达终态（或超时） |
| GET | `/agent/team-tasks` | 列出根会话的团队任务（默认排除已删除） |
| POST | `/agent/team-tasks` | 创建团队任务（初始待认领，版本号 1） |
| GET | `/agent/team-tasks/{id}` | 读取单个团队任务（含可认领状态与写作用域告警） |
| POST | `/agent/team-tasks/{id}/claim` | 按版本号条件认领团队任务 |
| POST | `/agent/team-tasks/{id}/complete` | 完成任务（仅 in_progress 的 owner session） |
| POST | `/agent/team-tasks/{id}/release` | 释放任务：in_progress → pending，清 ownerSessionId |
| POST | `/agent/team-tasks/{id}/reopen` | 重开任务：completed → pending |
| POST | `/agent/telemetry/consent` | 设置 TTFV 授权状态与系统总闸 |
| GET | `/agent/telemetry/status` | 读取 TTFV 授权状态供管理端展示 |
| GET | `/agent/tool-permissions` | 列出工具权限规则（可按作用域筛选） |
| POST | `/agent/tool-permissions` | 新建工具权限规则（管理员） |
| DELETE | `/agent/tool-permissions/{id}` | 删除工具权限规则（管理员） |
| PATCH | `/agent/tool-permissions/{id}` | 更新工具权限规则（管理员） |
| POST | `/agent/tool-permissions/evaluate` | 预览工具权限裁决（只做内存计算，不落库） |
| POST | `/agent/tool-permissions/evaluate-effective` | 综合预览工具权限最终裁决（工具权限规则表 + 员工版本 approvalPolicy + 边界硬约束） |
| POST | `/agent/tool-sandbox/preflight` | 单条工具调用四层干跑沙箱预检（零执行、零写库） |
| POST | `/agent/tool-sandbox/preflight-batch` | 批量工具调用四层干跑沙箱预检（最多 20 条，适合 SOP/计划预审） |
| GET | `/agent/trigger-config` | 读取定时环境巡检开关（中台优先 / env 兜底） |
| PUT | `/agent/trigger-config` | 设置定时环境巡检开关（写入中台系统配置） |
| GET | `/agent/web-search/config` | 读取企业受控 Web 检索配置（API Key 掩码脱敏） |
| PUT | `/agent/web-search/config` | 更新企业受控 Web 检索配置（支持内网 SearXNG / Tavily / Brave / Bing / Custom JSON 与域名白黑名单） |
| POST | `/agent/web-search/test` | 实时试跑企业受控 Web 检索并返回结果与耗时（验证检索源连通性） |
| GET | `/agent/workspace-instructions` | 查询工作区指令列表 |
| PUT | `/agent/workspace-instructions` | 新增或更新一条工作区指令 |
| DELETE | `/agent/workspace-instructions/{id}` | 删除一条工作区指令 |
| GET | `/ai-defaults/me/workbench-prefs` | 获取当前用户工作台 AI 偏好（置顶预设最多 8 个、默认无痕与采样参数） |
| PUT | `/ai-defaults/me/workbench-prefs` | 更新当前用户工作台 AI 偏好（严格限定当前登录用户） |
| GET | `/ai-defaults/projects/{projectId}` | 查询指定项目的 AI 默认配置与锁定字段（未配置时返回干净默认对象） |
| PUT | `/ai-defaults/projects/{projectId}` | 创建或更新指定项目的 AI 默认配置与锁定字段并写入审计日志（仅 ADMIN） |
| POST | `/ai-defaults/resolve` | 实时执行项目 -> 文件夹 -> 会话 AI 默认参数级联解析 |
| GET | `/ai/cognitive-profiles` | 读取认知角色与辅助任务模型配置、槽位说明及安全默认基线 |
| PUT | `/ai/cognitive-profiles` | 校验并保存认知角色与辅助任务模型配置（落 system_configs 并写审计日志） |
| POST | `/ai/cognitive-profiles/resolve` | Dry-run 演练解析指定槽位的生效路由目标（支持员工覆盖与安全底线验证，不落库） |
| GET | `/ai/config` | 获取当前 AI 配置 |
| POST | `/ai/config` | 将 AI 配置保存到系统配置存储 |
| GET | `/ai/fallbacks` | 获取各用途备选链 + 各 provider 当前冷却状态 |
| PUT | `/ai/fallbacks` | 保存某用途的有序备选 provider 链（支持档位/成本/能力元数据；空数组 = 清空） |
| GET | `/ai/fallbacks/policy` | 读取用途级模型降级编排策略（按 purpose 或全用途） |
| PUT | `/ai/fallbacks/policy` | 保存某用途的模型降级编排策略（档位 / 成本 / 能力与预算终态） |
| POST | `/ai/fallbacks/simulate` | Dry-run 模拟某用途的模型降级编排顺序、被剔除原因与预算终态预测（不落库、不调用上游） |
| GET | `/ai/llm-gateway/aliases` | 读取稳定模型别名映射 |
| PUT | `/ai/llm-gateway/aliases` | 整体保存稳定模型别名映射（含环检测与目标校验） |
| GET | `/ai/llm-gateway/capabilities` | 读取模型能力元数据（上下文窗口 / 视觉支持） |
| PUT | `/ai/llm-gateway/capabilities` | 整体保存模型能力元数据表 |
| POST | `/ai/llm-gateway/dry-run` | 零消耗 Dry-Run 模拟路由策略、能力筛选、白名单与预算预检（不发上游、不落库、不扣限流） |
| GET | `/ai/llm-gateway/logs` | 分页查询网关调用台账（可按状态过滤） |
| GET | `/ai/llm-gateway/masking-policy` | 读取 LLM 网关可逆 PII / 密钥脱敏策略 |
| PUT | `/ai/llm-gateway/masking-policy` | 校验并更新 LLM 网关可逆脱敏策略（写入 system_configs 与审计日志） |
| POST | `/ai/llm-gateway/masking-policy/preview` | 实时 Try Masking 演练沙箱（不发上游、不落库、不记录样本文本明文） |
| GET | `/ai/llm-gateway/policies` | 列出各 API Key 的网关策略 |
| DELETE | `/ai/llm-gateway/policies/{apiKeyId}` | 删除指定 API Key 的网关策略（回落默认放行） |
| PUT | `/ai/llm-gateway/policies/{apiKeyId}` | 保存指定 API Key 的模型白名单 / 速率策略 |
| GET | `/ai/llm-gateway/prices` | 列出模型单价表（微美元 / 1k token） |
| POST | `/ai/llm-gateway/prices` | 新增或更新指定提供方的模型单价并留审计 |
| GET | `/ai/llm-gateway/routing-stats` | 按变体聚合路由调用数与错误率 |
| GET | `/ai/llm-gateway/routing-strategies` | 读取各别名的智能选路策略（weighted / cheapest / fastest / context_fit） |
| PUT | `/ai/llm-gateway/routing-strategies` | 保存各别名的智能选路策略（weighted / cheapest / fastest / context_fit） |
| GET | `/ai/llm-gateway/routing-variants/{alias}` | 读取指定别名的路由变体组（权重 / 启用位） |
| PUT | `/ai/llm-gateway/routing-variants/{alias}` | 整组替换指定别名的路由变体（权重和 ≤ 100，非法 400） |
| GET | `/ai/llm-gateway/spend` | 按 API Key 汇总窗口花费与调用次数 |
| POST | `/ai/media` | 上传视频（视频转 SOP 的输入；ADMIN） |
| GET | `/ai/media/{mediaId}/{fileName}` | 按签名直链取视频字节（模型侧；无需 JWT） |
| POST | `/ai/modality-sanitizer/preview` | 跨模型模态降级消毒 + Stage-1 历史图片卸载 + length 截断自动续写干跑预览（零副作用） |
| GET | `/ai/ops/health-dashboard` | Provider 健康 + Key 池 + 近窗口用量聚合看板 |
| POST | `/ai/ops/health-probe` | 对启用的 provider 做有界并发连通性探测并回写健康状态 |
| PATCH | `/ai/ops/keys/{providerId}/{fingerprint}` | 更新单把 Key 权重、备注、启用状态或手动重置耗尽/冷却态 |
| DELETE | `/ai/ops/model-cooldowns` | 一键解除指定（或全部）模型级隔离冷却 |
| GET | `/ai/ops/model-cooldowns` | 查看当前生效的模型级隔离冷却列表 |
| GET | `/ai/ops/provider-budgets` | 查看 Provider 级日/月预算上限与当前消耗状态 |
| PUT | `/ai/ops/provider-budgets` | 更新 Provider 级日/月预算上限配置 |
| GET | `/ai/ops/providers/{id}/keys` | 查看 provider Key 池（指纹 / 掩码 / 冷却状态，不含明文） |
| PUT | `/ai/ops/providers/{id}/keys` | 整体替换 provider 多 Key 池（加密落库） |
| DELETE | `/ai/ops/providers/{id}/keys/{fingerprint}` | 删除指定指纹的 Key |
| POST | `/ai/ops/providers/{id}/keys/reset` | 重置 Key 冷却（缺省 provider 全部 Key） |
| GET | `/ai/ops/quota-ledger` | 最近消耗台账记录（可按 provider 过滤） |
| GET | `/ai/ops/quota-rules` | 配额规则 + 当前周期已用量 / 剩余量 |
| POST | `/ai/ops/quota-rules` | 新建配额规则 |
| DELETE | `/ai/ops/quota-rules/{id}` | 删除配额规则 |
| PUT | `/ai/ops/quota-rules/{id}` | 更新配额规则 |
| POST | `/ai/provider-health/{providerId}/circuit` | Manually trip, reset, or half-open a provider circuit breaker with bounded TTL and audit trail |
| GET | `/ai/provider-health/board` | Real-time operational health board across all configured AI providers and key pools |
| GET | `/ai/provider-health/quota-burn` | Rolling hourly burn rate (micro-USD/hr & tokens/hr), budget exhaustion ETA, and burn-spike alerts per provider |
| GET | `/ai/providers` | 模型接入注册表 + 各用途当前指向 |
| PUT | `/ai/providers` | 新增/更新一个模型接入（密钥 `***` = 不改） |
| DELETE | `/ai/providers/{id}` | 删除一个模型接入（连同其密钥） |
| PUT | `/ai/routes` | 设置某个用途使用的模型（空 = 跟随全局） |
| POST | `/ai/sop-draft/from-video` | 把一段操作录屏转成 SOP 草稿（返回可编辑内容，不落库） |
| GET | `/ai/sop-sessions` | 列出本人的编写会话（最近更新在前） |
| POST | `/ai/sop-sessions` | 用一段录屏开启 SOP 编写会话（模型可能追问或直接出稿） |
| GET | `/ai/sop-sessions/{id}` | 读取会话（messages/media/draft/剩余追问次数） |
| POST | `/ai/sop-sessions/{id}/saved` | 标记会话已保存为 SOP 草稿（前端在 POST /sop 成功后调用） |
| POST | `/ai/sop-sessions/{id}/turns` | 补充一句话或一段录屏，继续下一轮 |
| POST | `/ai/sop-sessions/{id}/turns/stream` | 流式继续一轮（SSE 事件流：三种帧类型） |
| POST | `/ai/test` | 连通性自检：按指定模型接入/用途真实请求一次并返回结构化诊断 |
| POST | `/alerts/webhook` | Alertmanager v2 Webhook 接收端 |
| GET | `/api-keys` | 列出我的 API Key（脱敏） |
| POST | `/api-keys` | 创建 API Key |
| DELETE | `/api-keys/{id}` | 撤销（软删除）我的 API Key |
| PATCH | `/api-keys/{id}/limit` | 设置 API Key 的 spendLimit（ADMIN，仅 trigger scope） |
| DELETE | `/api-keys/{id}/permanent` | 永久删除我的 API Key（仅限已吊销/已过期） |
| PATCH | `/api-keys/{id}/principal` | 改写 API Key 的调用方主体（ADMIN，幂等赋值语义） |
| POST | `/api-keys/{id}/revoke` | 撤销我的 API Key（显式别名，幂等） |
| POST | `/api-keys/{id}/rotate` | 轮换 API Key（ADMIN，旧值立即失效） |
| GET | `/app-clients` | 列出接入客户端（分页，按状态/名称过滤） |
| POST | `/app-clients` | 注册接入客户端 |
| GET | `/app-clients/{id}` | 接入客户端详情 |
| PATCH | `/app-clients/{id}/redirect-uris` | 整份替换回调地址白名单 |
| POST | `/app-clients/{id}/revoke` | 撤销接入客户端（终态，不提供恢复） |
| GET | `/app-deployments` | 列出部署 |
| DELETE | `/app-deployments/{id}` | 删除已结束的部署记录（failed/stopped） |
| GET | `/app-deployments/{id}` | 获取部署详情 |
| POST | `/app-deployments/{id}/approval/approve` | 审批通过待处理的部署（第二人审批 / 设备属主） |
| POST | `/app-deployments/{id}/approval/cancel` | 撤销自己发起的待审批部署请求（仅发起人） |
| POST | `/app-deployments/{id}/approval/reject` | 驳回待处理的部署（第二人审批 / 设备属主） |
| POST | `/app-deployments/{id}/stop` | 停止运行中的部署 |
| POST | `/app-deployments/{id}/upgrade` | 触发叠加升级 |
| POST | `/app-deployments/applications/{appId}/deploy` | 将应用分配到执行器 |
| POST | `/app-deployments/applications/{appId}/deploy-request` | 申请部署到他人设备（待设备属主授权） |
| GET | `/app-deployments/applications/{appId}/events` | 列出应用的部署事件流（不可变动作追溯） |
| GET | `/app-deployments/approvals/pending` | 列出待审批的部署（非 ADMIN 仅自己设备） |
| POST | `/app-deployments/heartbeat` | 执行器上报应用运行状态（需要 X-Executor-Token） |
| GET | `/app-deployments/stats` | 各应用的部署统计（聚合） |
| GET | `/applications` | 获取应用列表 |
| POST | `/applications` | 创建应用 |
| DELETE | `/applications/{id}` | 删除应用 |
| GET | `/applications/{id}` | 获取应用详情 |
| PUT | `/applications/{id}` | 更新应用 |
| POST | `/applications/{id}/analyze` | 应用健康度 AI 分析 |
| POST | `/applications/{id}/deploy-version` | 按版本快照恢复应用字段后下发到设备（可按执行器点名） |
| GET | `/applications/{id}/releases` | 列出应用的统一发布记录（版本 × 最新部署） |
| GET | `/applications/{id}/removal-impact` | 预览删除该应用会破坏什么 |
| POST | `/applications/{id}/rollback/{deploymentId}` | 将应用回滚到历史版本（deprecated alias） |
| POST | `/applications/{id}/set-current-version` | 将应用当前字段设为指定版本快照（不动部署/设备） |
| GET | `/applications/{id}/shares` | 列出应用分享成员（仅 ADMIN 或属主） |
| POST | `/applications/{id}/shares` | 新增/更新应用分享成员（upsert，仅 ADMIN 或属主） |
| DELETE | `/applications/{id}/shares/{userId}` | 撤销应用分享成员（幂等，仅 ADMIN 或属主） |
| POST | `/applications/{id}/sync-tasks` | 从 manifest.json 同步任务注册 |
| POST | `/applications/{id}/upgrade-all` | 触发该应用全部已部署设备升级到最新版本 |
| GET | `/applications/{id}/versions` | 获取应用版本历史 |
| POST | `/applications/from-candidate-package` | 把 agent 候选包（executor_packages）转成可部署应用 |
| POST | `/applications/upload` | 上传应用包（zip） |
| POST | `/applications/webhook` | 版本发布 Webhook |
| GET | `/approval-auto-policy/presets` | 获取 3 个规范化原子权限预设（read-only / workspace-standard / elevated-change） |
| GET | `/approval-auto-policy/rules` | 查询条件式审批自动策略规则列表（按 priority ASC 排序） |
| POST | `/approval-auto-policy/rules` | 创建条件式审批自动策略规则并写审计日志（仅 ADMIN，安全缺省 enabled=false） |
| DELETE | `/approval-auto-policy/rules/{id}` | 删除条件式审批自动策略规则并写审计日志（仅 ADMIN） |
| PATCH | `/approval-auto-policy/rules/{id}` | 更新条件式审批自动策略规则并写审计日志（仅 ADMIN） |
| POST | `/approval-auto-policy/rules/{id}/reset-breaker` | 手动重置已熔断的自动审批策略规则并写审计日志（仅 ADMIN） |
| POST | `/approval-auto-policy/rules/{id}/simulate` | 历史审批回放模拟（无副作用预览规则影响半径，仅 ADMIN） |
| POST | `/approval-center/batch-decision` | 批量批准 / 拒绝（逐条服务层鉴权 + 底层 service 处置，可部分成功） |
| GET | `/approval-center/cosign/{approvalKey}` | 查询会签决策轨迹与进度（ADMIN 或审批相关人） |
| POST | `/approval-center/cosign/{approvalKey}/require` | 设置会签所需审批人数（2..5，ADMIN；仅 pending 且未裁决） |
| GET | `/approval-center/items` | 跨源待办统一列表（ADMIN 全量；普通用户限本人待办与生效委托） |
| GET | `/approval-center/sla-rules` | SLA 催办规则列表 |
| POST | `/approval-center/sla-rules` | 新建 SLA 催办规则 |
| DELETE | `/approval-center/sla-rules/{id}` | 删除 SLA 催办规则 |
| PATCH | `/approval-center/sla-rules/{id}` | 更新 SLA 催办规则 |
| POST | `/approval-delegations` | 创建外出委托 |
| DELETE | `/approval-delegations/{id}` | 删除委托（仅委托人本人或 ADMIN） |
| PATCH | `/approval-delegations/{id}` | 局部更新委托（仅委托人本人或 ADMIN） |
| POST | `/approval-delegations/{id}/notify` | 手动把委托摘要发给受托人（仅委托人本人或 ADMIN） |
| GET | `/approval-delegations/effective` | 查询某受托人在指定时刻命中的有效委托（仅本人或 ADMIN） |
| GET | `/approval-delegations/mine` | 当前用户给出与收到的委托（分两组，各按开始时间倒序） |
| GET | `/approval-escalation/pending-sla` | 查询当前待审批单的实时 SLA 态势（ok / warning / breached） |
| GET | `/approval-escalation/rules` | 查询审批 SLA 分级升级规则列表（按 priority ASC 排序） |
| POST | `/approval-escalation/rules` | 创建审批 SLA 分级升级规则并写审计日志（仅 ADMIN） |
| DELETE | `/approval-escalation/rules/{id}` | 删除审批 SLA 分级升级规则并写审计日志（仅 ADMIN） |
| PATCH | `/approval-escalation/rules/{id}` | 更新审批 SLA 分级升级规则并写审计日志（仅 ADMIN） |
| POST | `/approval-escalation/simulate` | 干跑模拟审批升级路由与静默时段延后时间线 |
| POST | `/approval-im/callback` | IM 卡片按钮回调（HMAC 验签 + 防重放 + 身份绑定校验） |
| GET | `/approval-im/cards` | 列出 IM 审批卡片投递记录 |
| POST | `/approval-im/cards` | 为指定审批单推送 IM 交互卡片 |
| GET | `/approval-policy-snapshots/{approvalKey}` | 分页读取审批策略指纹证据链（时间正序；ADMIN 或 session 创建者可见） |
| POST | `/approval-policy-snapshots/{approvalKey}/record` | 记录审批策略指纹（幂等；指纹变化追加漂移证据） |
| GET | `/approval-policy-snapshots/verify` | 校验审批单当前落库策略指纹与 expectedFingerprint 是否一致（ADMIN） |
| GET | `/artifacts` | 分页查询执行产物索引（按归属收窄） |
| GET | `/artifacts/hub` | 分页查询统一交付物中心（跨任务执行/数字员工交付物/会话附件） |
| GET | `/artifacts/hub/preview` | 按来源安全预览单条交付物（直通 ArtifactRichViewer 信封） |
| GET | `/artifacts/hub/stats` | 获取统一交付物中心实时汇总统计（按来源与格式） |
| GET | `/asset-transfers` | 移交记录分页（非管理员仅看与自己相关的报告） |
| POST | `/asset-transfers` | 发起资产移交（待接收人确认，确认前资产归属不变） |
| GET | `/asset-transfers/{id}` | 移交报告详情（越权枚举拦截） |
| POST | `/asset-transfers/{id}/cancel` | 发起人 / 原持有人 / 管理员取消移交 |
| POST | `/asset-transfers/{id}/confirm` | 接收人确认接收：事务内按快照逐项过户 |
| POST | `/asset-transfers/{id}/reject` | 接收人拒绝接收：报告终态取消，资产零过户 |
| POST | `/asset-transfers/preview` | 盘点预览原持有人名下可移交业务资产（不落库） |
| GET | `/audit` | 分页查询审计日志（仅管理员） |
| GET | `/audit-actions` | 分页查询求值审计（仅管理员） |
| GET | `/audit/actions` | 审计动作清单（去重，仅管理员） |
| POST | `/audit/compliance-export/generate` | 生成防篡改合规证据包与 SHA-256 哈希链（SOC2 / ISO-27001 / 通用治理，仅管理员） |
| POST | `/audit/compliance-export/verify` | 校验已导出合规证据包的 SHA-256 哈希链完整性（仅管理员） |
| GET | `/audit/export` | 导出审计日志为 CSV（最多 10 000 行，仅管理员） |
| GET | `/audit/resource/{resource}/{resourceId}` | 按单资源句柄查询审计轨迹（逐资源归属校验） |
| GET | `/audit/verify-chain` | 校验审计日志哈希链完整性（仅管理员） |
| POST | `/auth/login` | 用户登录 |
| POST | `/auth/logout` | 登出（撤销全部 Refresh Token） |
| GET | `/auth/oidc/callback` | - |
| GET | `/auth/oidc/login` | - |
| GET | `/auth/oidc/status` | - |
| GET | `/auth/profile` | 获取当前用户信息 |
| POST | `/auth/refresh` | 刷新令牌 |
| GET | `/auth/sessions` | 列出我的活跃登录会话 |
| DELETE | `/auth/sessions/{id}` | 撤销我的一个会话 |
| POST | `/auth/sessions/revoke-others` | 撤销除当前会话外我的全部会话 |
| POST | `/auth/sse-ticket` | 签发短效 SSE 票据 |
| POST | `/auth/totp/disable` | 停用 TOTP |
| POST | `/auth/totp/enable` | 启用 TOTP（可选启用 2FA，第 2 步） |
| POST | `/auth/totp/setup` | 预登记 TOTP 密钥（可选启用 2FA，第 1 步） |
| POST | `/auth/totp/verify` | 完成 TOTP 登录（第二因子） |
| GET | `/automation-rules` | 列出声明式自动化事件规则列表 |
| POST | `/automation-rules` | 创建声明式自动化事件规则（ADMIN） |
| DELETE | `/automation-rules/{id}` | 删除自动化事件规则并级联清理评估历史（ADMIN） |
| GET | `/automation-rules/{id}` | 获取单条自动化规则详情及近期评估流水 |
| PATCH | `/automation-rules/{id}` | 更新或启停自动化事件规则（ADMIN） |
| POST | `/automation-rules/simulate` | 零写入模拟测试事件规则与告警风暴抑制轨迹 |
| GET | `/briefing-schedules` | 列出定时主动运维简报订阅计划 |
| POST | `/briefing-schedules` | 创建定时主动运维简报订阅计划（ADMIN） |
| DELETE | `/briefing-schedules/{id}` | 删除定时主动运维简报订阅计划（ADMIN） |
| PATCH | `/briefing-schedules/{id}` | 更新定时主动运维简报订阅计划（ADMIN） |
| POST | `/briefing-schedules/{id}/preview` | 试渲染简报预览（零副作用） |
| POST | `/briefing-schedules/{id}/run-now` | 一键立即执行并投递简报（ADMIN） |
| GET | `/builtin-apps/bindings` | 列出当前用户的内置 App 绑定（每个 appId 取最新 applied revision） |
| POST | `/builtin-apps/bindings` | 绑定内置 App 到自己的员工会话（operationId 幂等 + revision 乐观并发） |
| GET | `/builtin-apps/manifest` | 内置 App 清单（宿主可信、id 不可变、不可卸载） |
| POST | `/bulk-ops/delegations` | 委派批量取消 |
| POST | `/bulk-ops/notifications` | 通知批量标已读 |
| POST | `/bulk-ops/work-items` | 工作项批量操作（改派 / 改状态 / 改优先级 / 关闭） |
| GET | `/business-objects` | 业务对象列表（objectType / externalRef / ownerUserId，分页） |
| POST | `/business-objects` | 创建业务对象（objectType + externalRef 唯一） |
| GET | `/business-objects/{id}` | 业务对象详情 |
| PATCH | `/business-objects/{id}` | 乐观锁更新业务对象（expectedVersion 必填，成功 version+1） |
| GET | `/capabilities` | 列出当前主体可见的 capability（可见性收窄 + 过滤 + 分页） |
| POST | `/capabilities` | 新建 capability（ADMIN） |
| DELETE | `/capabilities/{id}` | 删除 capability（ADMIN） |
| PATCH | `/capabilities/{id}` | 局部更新 capability（ADMIN） |
| POST | `/capabilities/{id}/publish` | 发布当前声明为不可变版本（ADMIN） |
| POST | `/capabilities/{id}/rollback` | 回滚到某个历史版本（ADMIN；原子单条 UPDATE） |
| POST | `/capabilities/{id}/transfer` | 移交 capability 所有权（ADMIN；新 owner + backer 双签） |
| GET | `/capabilities/{id}/versions` | 列出某能力的版本历史（缺省只看在架版本；includeYanked=true 含已撤） |
| POST | `/capabilities/{id}/versions/{version}/yank` | 撤下某个已发布版本（ADMIN；已撤再撤幂等返回） |
| GET | `/capabilities/{id}/versions/{versionId}/security-scan` | 读取能力版本的内容安全扫描结论 |
| POST | `/capabilities/{id}/versions/{versionId}/security-scan` | 对能力版本做内容安全扫描并保存 scanState/scanFindings（ADMIN） |
| GET | `/capabilities/{key}` | 按 key 查 capability 详情（受可见性约束） |
| GET | `/capabilities/{key}/dump` | 导出 capability 三栏配置审计（JWT 只读，凭据脱敏） |
| DELETE | `/capabilities/{key}/favorite` | 取消收藏（幂等：本来没收藏也返回 200） |
| POST | `/capabilities/{key}/favorite` | 收藏能力（幂等：已收藏同形返回 200） |
| POST | `/capabilities/{key}/install` | 安装能力到我 / 我的项目 / 我的数字员工（同目标重复安装幂等） |
| GET | `/capabilities/{key}/reviews` | 评价列表（含全量平均分） |
| POST | `/capabilities/{key}/reviews` | 提交评价（同一用户同一能力唯一，重复提交覆盖） |
| DELETE | `/capabilities/{key}/reviews/{id}` | 删除评价（本人或 ADMIN；他人行按不存在处理） |
| POST | `/capabilities/resolve` | 解析 capability 的最终生效配置（JWT 只读） |
| GET | `/capabilities/surface/{key}/inspect` | 读取已注册能力的规范声明权限面及其确定性 SHA-256 指纹 |
| POST | `/capabilities/surface/diff` | 计算能力升级前后的声明权限面扩权差异，并返回 409 契约就绪的同意闸载荷 |
| POST | `/capabilities/surface/scan` | 对能力源码文件执行线性时间静态代码安全扫描（ADMIN；上限 50 文件 / 512 KiB） |
| GET | `/capability-activation` | 过滤 + 分页查询能力激活日志（ADMIN） |
| POST | `/capability-activation` | 记录一次能力激活（JWT；供 capability/workbench 调用方写入） |
| GET | `/capability-activation/price` | 列出 managed 价目表（ADMIN） |
| PUT | `/capability-activation/price` | 设置模型 token 价目（ADMIN；managed 配置） |
| GET | `/capability-activation/quota` | 列出全部配额配置（ADMIN；无配置返回空数组） |
| PUT | `/capability-activation/quota` | 创建或更新按项目/能力的配额配置（ADMIN；落 system_configs） |
| GET | `/capability-activation/quota-status` | 按调用次数计算配额状态（ok/warn/exceeded）并触发软阈值告警（ADMIN） |
| GET | `/capability-activation/stats` | 按 capabilityKey / 项目聚合激活次数（ADMIN） |
| GET | `/capability-activation/token-sample` | 按 sessionId 采样真实 token（ADMIN；无关联/零样本诚实标缺） |
| GET | `/capability-gap-radar/employees/{employeeId}` | 获取数字员工能力缺口雷达报告（4 信号确定性聚合） |
| POST | `/capability-gap-radar/employees/{employeeId}/promote-memory` | 将已验证的员工高复用经验记忆升格为声明式 SOP 草稿 |
| GET | `/capability-installations/{id}/revisions` | 列出指定安装实例的版本修订历史（按 revisionNo 倒序，敏感配置已脱敏） |
| GET | `/capability-installations/{id}/revisions/diff` | 对比同一安装实例两个修订的版本与配置字段差异（敏感值脱敏） |
| POST | `/capability-installations/{id}/rollback` | 将安装实例一键回滚到指定历史修订（恢复版本与配置快照并记录审计） |
| GET | `/change-ledger` | 变更账本分页列表（按资产类型 / 资产标识 / 动作过滤） |
| GET | `/change-ledger/{id}` | 变更账本条目详情（非管理员不可见系统配置类条目） |
| POST | `/change-ledger/{id}/rollback` | 回滚一条普通变更（漂移保护、敏感键白名单、并发防二次回滚） |
| GET | `/change-ledger/asset/{assetType}/{assetId}` | 单个资产的变更时间线（按时间升序，含字段级 diff） |
| GET | `/chat-groups` | List visible chat groups with unread counts |
| POST | `/chat-groups` | Create a chat group with human and digital-employee members |
| GET | `/chat-groups/{id}` | Get chat group detail with members and unread count |
| PATCH | `/chat-groups/{id}` | Update chat group name or description |
| POST | `/chat-groups/{id}/archive` | Archive a chat group (read-only) |
| POST | `/chat-groups/{id}/members` | Add (or reactivate) a human or digital-employee member |
| DELETE | `/chat-groups/{id}/members/{memberKey}` | Remove a member (soft: active=false) |
| PATCH | `/chat-groups/{id}/members/{memberKey}` | Update a member's listen mode, notification level, or active flag |
| GET | `/chat-groups/{id}/messages` | List visible group messages with cursor pagination |
| POST | `/chat-groups/{id}/messages` | Post a human message; wakes mentioned/active digital employees and returns their replies |
| POST | `/chat-groups/{id}/messages/{messageId}/delegate` | Convert a group message into a pending delegation between two group employees |
| GET | `/chat-groups/{id}/read-cursor` | Read the caller's group read cursor and unread count |
| POST | `/chat-groups/{id}/read-cursor` | Acknowledge the read cursor (GREATEST, monotonic, idempotent) |
| POST | `/chat-groups/{id}/recipients/preview` | Preview which members would be woken by a draft message |
| GET | `/compliance-checks/runs` | 巡检运行列表（分页；ADMIN 看全部，普通用户只看自己发起的） |
| POST | `/compliance-checks/runs` | 按模板发起一次合规巡检 |
| GET | `/compliance-checks/runs/{id}` | 巡检运行详情（含结果项列表；仅发起人或 ADMIN 可见） |
| POST | `/compliance-checks/runs/{id}/complete` | 手动完成巡检（要求所有结果项均已填写；重复完成 409） |
| PATCH | `/compliance-checks/runs/{runId}/results/{resultId}` | 提交单项巡检结果（通过 / 不通过 + 备注 / 证据） |
| GET | `/compliance-checks/templates` | 合规巡检模板列表（非管理员只看启用模板；ADMIN 可含停用） |
| POST | `/compliance-checks/templates` | 新建合规巡检模板（ADMIN） |
| DELETE | `/compliance-checks/templates/{id}` | 删除合规巡检模板（ADMIN；历史运行保留模板名称快照） |
| GET | `/compliance-checks/templates/{id}` | 读取合规巡检模板详情 |
| PATCH | `/compliance-checks/templates/{id}` | 更新合规巡检模板（ADMIN；传 items 即整组替换） |
| GET | `/compliance-checks/templates/{id}/stats` | 模板巡检统计（最近 20 次已完成运行通过率 + 累计运行数） |
| GET | `/compliance-checks/waivers` | 风险接受单列表（分页；ADMIN 看全部，普通用户按可见性过滤） |
| POST | `/compliance-checks/waivers` | 对未通过的巡检结果申请风险接受（结果所属运行发起人或 ADMIN） |
| POST | `/compliance-checks/waivers/{id}/approve` | 批准风险接受单（ADMIN；pending→approved） |
| POST | `/compliance-checks/waivers/{id}/cancel` | 取消风险接受申请（申请人或 ADMIN；pending→cancelled） |
| POST | `/compliance-checks/waivers/{id}/reject` | 驳回风险接受单（ADMIN；pending→rejected） |
| GET | `/config` | 列出所有配置项 |
| PUT | `/config` | 创建或更新配置项 |
| DELETE | `/config/{key}` | 删除配置项 |
| GET | `/config/{key}` | 获取单个配置项 |
| POST | `/config/batch` | 批量创建或更新配置项 |
| GET | `/config/executor-shared-token` | 获取当前执行器共享令牌（明文，仅管理员） |
| POST | `/config/executor-shared-token/generate` | 生成或轮换执行器共享令牌 |
| GET | `/config/history` | 获取配置变更历史 |
| POST | `/config/history/{id}/rollback` | 将配置回滚到历史版本 |
| GET | `/config/history/{key}` | 获取指定配置 key 的历史 |
| GET | `/config/runtime-version` | 获取权威的 Python 运行时版本契约 |
| GET | `/cost-attribution` | 按项目 / 团队（部门） / 员工分摊 LLM 调用成本（ADMIN） |
| GET | `/cost-attribution/alert-rules` | 列出预算预警规则（ADMIN） |
| POST | `/cost-attribution/alert-rules` | 新增或更新预算预警规则（ADMIN） |
| DELETE | `/cost-attribution/alert-rules/{id}` | 删除指定预算预警规则（ADMIN） |
| POST | `/cost-attribution/alert-rules/evaluate` | 手工一键巡检预算软阈值与突增异常预警（ADMIN） |
| GET | `/cost-attribution/export` | 导出成本分摊 CSV（UTF-8 BOM、字段转义，与列表同筛选） |
| GET | `/cost-attribution/forecast` | 获取活跃预算池燃尽率预测、风险汇总与日消费预测序列（ADMIN） |
| GET | `/cost-attribution/optimizer/recommendations` | 获取 AI 成本智能优化与省钱建议（ADMIN） |
| GET | `/cost-attribution/snapshots` | 列出已冻结的月度成本分摊快照（ADMIN） |
| POST | `/cost-attribution/snapshots/generate` | 手工生成或刷新指定月份的成本分摊冻结快照（ADMIN） |
| GET | `/delivery-diagnostics/endpoints` | Get per-destination outbound delivery health scorecards |
| GET | `/delivery-diagnostics/failures` | List recent failed outbound deliveries with sanitized payload previews |
| POST | `/delivery-diagnostics/replay` | Controlled batch replay of selected failed event-subscription deliveries |
| GET | `/delivery-diagnostics/summary` | Aggregate outbound delivery health summary across subsystems |
| GET | `/employee-budget-allocations` | 预算分配列表（scope / scopeId / active / 分页） |
| POST | `/employee-budget-allocations` | 创建预算分配（父子层级 / 子树不超父 / 同周期唯一） |
| GET | `/employee-budget-allocations/{id}` | 预算分配详情 |
| POST | `/employee-budget-allocations/{id}/release` | 释放：本层未用 reserved 回收 |
| POST | `/employee-budget-allocations/{id}/reserve` | 逐层预留：沿 parent 链每层 reserved += amountRu |
| POST | `/employee-budget-allocations/{id}/settle` | 结算：本层 reserved → settled（不超 reserved） |
| PATCH | `/employee-clones/{id}/autonomy` | 调整分身自主权（只能更紧） |
| POST | `/employee-clones/{id}/pause` | 暂停分身（停止接新工作） |
| POST | `/employee-clones/{id}/resume` | 恢复分身 |
| GET | `/employee-cost-events` | 成本事件列表（scope / scopeId / workItemId / 时间窗 / 分页，只读） |
| GET | `/employee-cost-events/export` | 导出成本事件 CSV（与列表同一过滤条件，默认上限 10000 行，有痕截断） |
| GET | `/employee-cost-events/summary` | 成本事件汇总（总额 / 条数 / 按 scope / 按天，同一过滤条件下 SQL 聚合） |
| GET | `/employee-decisions` | 待裁决列表（可按员工/分身/状态过滤，分页） |
| GET | `/employee-decisions/{id}` | 裁决详情（含 options / evidence / SLA） |
| POST | `/employee-decisions/{id}/override` | 人工覆盖：旧裁决 superseded + 新行 decided_by=human |
| POST | `/employee-decisions/{id}/resolve` | 裁决：主脑建议优先，fail-closed 时按请求体人工收敛 |
| GET | `/employee-delegations` | 委派列表（sent/received/all 视角 + 状态/员工/父单筛选，分页；带子单与顶层汇总） |
| POST | `/employee-delegations` | 发起内部委派（选择源员工与目标员工，附交接说明） |
| GET | `/employee-delegations/{id}` | 委派详情 + 最近 50 条事件时间线 |
| POST | `/employee-delegations/{id}/accept` | 接收委派（pending → accepted；接受后创建工作项） |
| POST | `/employee-delegations/{id}/cancel` | 撤回委派（仅 pending；发起人或 ADMIN） |
| POST | `/employee-delegations/{id}/complete` | 标记委派完成（accepted → completed；不回写工作项状态） |
| POST | `/employee-delegations/{id}/dispatch` | 显式派发 / 重试派发（accepted 委派单 → 编排 run + 根 node_run；幂等，失败可重试） |
| PATCH | `/employee-delegations/{id}/handoff` | 挂载/更新委派单的交付物引用、结构化 JSON 交接上下文与源会话 id |
| POST | `/employee-delegations/{id}/reject` | 拒绝委派（pending → rejected，必填原因） |
| GET | `/employee-delegations/{rootId}/graph-preview` | 预览委派链映射为多员工编排图的结构（只读，不落库） |
| POST | `/employee-delegations/{rootId}/save-as-graph` | 将委派链一键固化为可复用的多员工编排图模板（事务落库，重复调用幂等返回既有图） |
| GET | `/employee-deliveries` | List delivery replies visible to the caller |
| POST | `/employee-deliveries` | Push a completed delegation's delivery card back to its source conversation |
| POST | `/employee-deliveries/{id}/notice/replay` | Replay a failed delivery group notice idempotently |
| GET | `/employee-desk` | 我的可用员工列表 |
| POST | `/employee-desk/{employeeId}/access-requests` | 申请开通员工授权 |
| GET | `/employee-desk/{employeeId}/day` | 员工的一天：在岗 / 工作项 / 待审批 / 交付 / 能力健康 / 成本聚合 |
| DELETE | `/employee-desk/{employeeId}/favorite` | 取消收藏员工（幂等） |
| PUT | `/employee-desk/{employeeId}/favorite` | 收藏员工（幂等） |
| GET | `/employee-desk/{employeeId}/memories` | 本人可见的员工记忆（四域聚合只读面，可按 scope 收窄） |
| GET | `/employee-desk/{employeeId}/sessions` | 我的该员工会话历史 |
| POST | `/employee-desk/{employeeId}/sessions` | 以员工身份发起会话 |
| GET | `/employee-desk/{employeeId}/task-board` | 员工工作事实列表 |
| GET | `/employee-desk/{employeeId}/task-board/{entityType}/{entityId}` | 读取单条员工工作事实 |
| PUT | `/employee-desk/{employeeId}/task-board/{entityType}/{entityId}` | 新建或更新员工工作事实（乐观锁） |
| GET | `/employee-desk/access-requests` | 我的员工授权申请列表 |
| POST | `/employee-desk/access-requests/{requestId}/cancel` | 撤销本人待审批的授权申请（仅 pending） |
| GET | `/employee-desk/directory` | 已发布员工目录（含我的申请/授权状态） |
| POST | `/employee-desk/local-file-access/{requestId}/answer` | 根据一次性许可使用已确认的本地文本回答问题 |
| POST | `/employee-desk/local-file-access/{requestId}/bind` | 将本地文件访问申请绑定到个人桌面节点 |
| POST | `/employee-desk/local-file-access/{requestId}/decision` | 记录个人桌面节点上的本地文件访问决定 |
| POST | `/employee-desk/local-file-access/sessions/{sessionId}` | 为本人的员工会话申请单次本地文件访问 |
| GET | `/employee-desk/sessions/{sessionId}/artifacts` | 本人员工会话的产物列表（只读） |
| GET | `/employee-digests` | 周期汇总分页列表（按员工 / 周期类型过滤） |
| GET | `/employee-digests/{id}` | 汇总详情（不可见 / 不存在统一 404） |
| GET | `/employee-digests/accessible-employees` | 当前用户可访问的员工（汇总 / 订阅选择器用） |
| POST | `/employee-digests/generate` | 手动立即生成一条日报 / 周报（同周期幂等更新） |
| POST | `/employee-digests/subscriptions` | 新建汇总订阅计划 |
| DELETE | `/employee-digests/subscriptions/{id}` | 删除订阅计划（创建者本人或 ADMIN） |
| PATCH | `/employee-digests/subscriptions/{id}` | 更新订阅计划（启停 / 推送时间 / 周几 / 通知开关） |
| GET | `/employee-digests/subscriptions/list` | 订阅计划列表（USER 仅自己创建的） |
| GET | `/employee-duty` | 分页列出值守职责配置 |
| POST | `/employee-duty` | 创建值守职责配置 |
| DELETE | `/employee-duty/{id}` | 删除值守职责配置 |
| GET | `/employee-duty/{id}` | 查看值守职责配置详情 |
| PATCH | `/employee-duty/{id}` | 更新值守职责配置 |
| POST | `/employee-duty/{id}/run` | 手动触发一次巡检 |
| GET | `/employee-duty/{id}/runs` | 分页查看巡检执行账本 |
| POST | `/employee-duty/{id}/toggle` | 切换值守职责启停 |
| POST | `/employee-duty/check-overlap` | 检测值守职责重叠预警 |
| GET | `/employee-duty/effectiveness` | 获取值守职责巡检效能与重复风险汇总 |
| GET | `/employee-goals` | 目标分页列表（按员工 / 状态过滤，SQL 分页） |
| POST | `/employee-goals` | 为指定员工创建目标 |
| GET | `/employee-goals/{id}` | 目标详情（含里程碑 + 收口建议提示） |
| PATCH | `/employee-goals/{id}` | 更新目标基本信息（标题 / 说明 / 优先级 / 截止 / 小结） |
| POST | `/employee-goals/{id}/milestones` | 为目标新增里程碑 |
| POST | `/employee-goals/{id}/transition` | 状态流转（pause / resume / markWaitingUser / complete / cancel，CAS） |
| GET | `/employee-goals/accessible-employees` | 当前用户可访问的员工（目标选择器用） |
| DELETE | `/employee-goals/milestones/{milestoneId}` | 删除里程碑 |
| PATCH | `/employee-goals/milestones/{milestoneId}` | 更新里程碑（标题 / 状态 / 备注 / 截止 / 顺序） |
| POST | `/employee-goals/milestones/{milestoneId}/toggle` | 勾选 / 取消勾选里程碑（自动重算目标进度） |
| GET | `/employee-grant-requests` | 员工授权申请队列（status 过滤，requestedAt 倒序） |
| POST | `/employee-grant-requests/{id}/approve` | 批准授权申请（幂等复用既有 active grant） |
| POST | `/employee-grant-requests/{id}/reject` | 拒绝授权申请（仅 pending 可拒） |
| POST | `/employee-grant-requests/batch-approve` | 批量批准授权申请（逐条独立事务，可部分成功） |
| POST | `/employee-grant-requests/batch-reject` | 批量拒绝授权申请（逐条独立事务，可部分成功） |
| GET | `/employee-grant-requests/summary` | 待审批申请数（员工列表页角标） |
| POST | `/employee-onboarding/draft` | 根据一句话岗位描述生成数字员工草稿卡（AI + 规则兜底） |
| POST | `/employee-onboarding/draft/{draftId}/apply` | 确认草稿：创建 draft 员工 + draft 版本（不发布、不授权） |
| GET | `/employee-proactive/{employeeId}/mute` | 查询我对该员工的主动汇报静音开关 |
| PUT | `/employee-proactive/{employeeId}/mute` | 设置我对该员工的主动汇报静音开关（幂等） |
| GET | `/employee-proactive/{employeeId}/reports` | 我的该员工主动汇报记录（含被抑制的记录） |
| GET | `/employee-quota-layers` | 配额层列表（scope / scopeId / 分页） |
| DELETE | `/employee-quota-layers/{scope}/{scopeId}` | 删除配额层（不存在 404） |
| PUT | `/employee-quota-layers/{scope}/{scopeId}` | 新建或更新配额层（省略保持 / 空值清除 / 正整数覆盖） |
| POST | `/employee-resource-leases` | 获取资源租约（同 holder 续租；他人持有 409 RESOURCE_LEASE_CONFLICT） |
| DELETE | `/employee-resource-leases/{id}` | 释放租约（header x-fencing-token；重复释放 204 幂等） |
| POST | `/employee-resource-leases/{id}/renew` | 续租（token 不匹配或已过期 409 RESOURCE_LEASE_FENCED） |
| GET | `/employee-session-archives` | 归档列表（仅本人；ADMIN 可全量，按 employeeId 过滤） |
| POST | `/employee-session-archives` | 归档一个数字员工会话线程（一个线程只归档一次） |
| DELETE | `/employee-session-archives/{id}` | 取消归档（删除归档记录，线程恢复为未归档） |
| GET | `/employee-session-archives/{id}` | 归档详情（仅 owner / ADMIN，其他 404） |
| GET | `/employee-trigger-runs/{id}` | 触发运行记录单条详情 |
| GET | `/employee-work-items` | 工作项列表（employeeId / cloneId / state / businessObjectId） |
| POST | `/employee-work-items` | 创建工作项（dedupeKey 命中返回既有行：200 + deduped=true；否则 201） |
| GET | `/employee-work-items/{id}` | 工作项详情 |
| POST | `/employee-work-items/{id}/budget-reservation` | 设置工作项预算预留（allocationId=null 清空） |
| POST | `/employee-work-items/{id}/budget-reserve` | 按工作项绑定预留预算：真扣 reserved 并追加一条成本事件 |
| POST | `/employee-work-items/{id}/budget-settle` | 按工作项绑定结算预算：reserved → settled 并追加一条成本事件 |
| POST | `/employee-work-items/{id}/transition` | 状态迁移（非法迁移 409；阻塞/升级状态缺 SLA 时间 400；同状态幂等） |
| GET | `/employees` | 获取员工列表（projectId / status / page / pageSize） |
| POST | `/employees` | 创建员工 |
| GET | `/employees/{employeeId}/activity-replay` | 获取数字员工跨实体活动审计回放时间线（6 泳道脱敏胶片流） |
| POST | `/employees/{employeeId}/activity-replay/export` | 导出脱敏取证回放切片档案（SHA-256 校验 + 仅元数据审计留痕） |
| GET | `/employees/{employeeId}/clones` | 某员工的分身列表（owner / 状态 / 最近活跃） |
| POST | `/employees/{employeeId}/clones` | 为业务人员创建分身（幂等，已存在返回现有行） |
| GET | `/employees/{employeeId}/env-bindings` | 列出数字员工的受控环境变量与凭据引用绑定（安全读面，绝不返回明文凭据） |
| DELETE | `/employees/{employeeId}/env-bindings/{envKey}` | 删除数字员工的受控环境变量 / 凭据引用绑定 |
| PUT | `/employees/{employeeId}/env-bindings/{envKey}` | 新增或更新数字员工的受控环境变量 / 凭据引用绑定 |
| GET | `/employees/{employeeId}/evolution-proposals` | 列出数字员工的自进化提案与当前反思显著性状态 |
| POST | `/employees/{employeeId}/evolution-proposals` | 人工创建一条数字员工自进化提案草稿 |
| GET | `/employees/{employeeId}/evolution-proposals/{proposalId}` | 获取单条数字员工自进化提案详情 |
| POST | `/employees/{employeeId}/evolution-proposals/{proposalId}/approve` | 批准提案并一键暂存草稿 EmployeeVersion 或草稿 SOP（永不静默发布） |
| POST | `/employees/{employeeId}/evolution-proposals/{proposalId}/reject` | 拒绝自进化提案草稿并留存审计理由 |
| POST | `/employees/{employeeId}/evolution-proposals/reflect` | 触发基于真实证据的确定性反思聚类并生成进化提案草稿 |
| POST | `/employees/{employeeId}/evolution-proposals/salience` | 记录一次异常显著性信号并判断是否跨越反思阈值 |
| GET | `/employees/{employeeId}/input-schema` | 读取数字员工最新/指定版本的结构化启动参数 Schema（前端工作台据此渲染启动表单） |
| PUT | `/employees/{employeeId}/input-schema` | 保存或清空数字员工最新/指定版本的结构化启动参数 Schema（仅管理员） |
| POST | `/employees/{employeeId}/preflight` | 执行数字员工发布前体检与策略预演（严格只读、零副作用） |
| GET | `/employees/{employeeId}/shadow-campaigns` | 列出指定数字员工的灰度影子演练活动 |
| POST | `/employees/{employeeId}/shadow-campaigns` | 创建灰度影子演练活动（仅 ADMIN） |
| PATCH | `/employees/{employeeId}/shadow-campaigns/{campaignId}` | 更新灰度影子演练活动状态或采样配置（仅 ADMIN） |
| GET | `/employees/{employeeId}/shadow-campaigns/{campaignId}/comparisons` | 查询影子演练活动的比对样本明细与差异汇总 |
| POST | `/employees/{employeeId}/shadow-campaigns/{campaignId}/comparisons` | 写入一条影子演练对照样本并自动计算差异分值（仅 ADMIN） |
| POST | `/employees/{employeeId}/shadow-campaigns/{campaignId}/comparisons/{comparisonId}/verdict` | 为单条影子比对样本写入人工复核裁决（仅 ADMIN） |
| POST | `/employees/{employeeId}/shadow-campaigns/{campaignId}/promote-check` | 校验影子演练晋升就绪门禁，并在确认后标记活动为 promoted（仅 ADMIN） |
| GET | `/employees/{employeeId}/triggers/{triggerId}/runs` | 触发器值守运行记录列表（分页 + 状态筛选，按开始时间倒序） |
| GET | `/employees/{id}` | 获取员工详情（含当前版本快照） |
| PATCH | `/employees/{id}` | 改名 / 改岗位 / 换头像 |
| GET | `/employees/{id}/appointments` | 员工任免/异动时间线（按生效时刻倒序） |
| POST | `/employees/{id}/archive` | 归档员工 |
| GET | `/employees/{id}/deliverables` | 某员工过去 N 天交付了什么（按时间倒序；ADMIN 或有效授权持有者） |
| GET | `/employees/{id}/grants` | 某员工的授权列表（新建在前） |
| POST | `/employees/{id}/grants` | 创建员工授权（收窄校验由 DB 触发器执行） |
| PATCH | `/employees/{id}/grants/{grantId}/quota` | 调整已发授权配额（省略不变 / null 清规则） |
| POST | `/employees/{id}/grants/{grantId}/revoke` | 撤销员工授权（条件写，仅 active 可撤销） |
| POST | `/employees/{id}/grants/batch` | 批量发放员工授权（幂等跳过已有 active 授权） |
| POST | `/employees/{id}/grants/batch-revoke` | 批量撤销员工授权（幂等跳过无 active 授权的用户） |
| GET | `/employees/{id}/memories` | 当前用户在某员工下的私人记忆（可选 q 搜索、page/pageSize） |
| POST | `/employees/{id}/memories` | 写一条仅当前用户可见的私人记忆 |
| POST | `/employees/{id}/memories/{memoryId}/promote` | 申请把自己的私人记忆升格为团队记忆 |
| GET | `/employees/{id}/memories/role` | 岗位共享记忆列表（ADMIN 或 active grant；可选 q 搜索、page/pageSize） |
| POST | `/employees/{id}/memories/role` | ADMIN 写一条岗位共享记忆（仅 public/internal） |
| GET | `/employees/{id}/memories/task` | 当前用户本人线程的任务记忆（threadId?/q?，TTL 过期不可见） |
| POST | `/employees/{id}/memories/task` | 写一条线程级 TTL 任务记忆（仅本人线程） |
| GET | `/employees/{id}/memories/team` | 团队记忆列表（ADMIN 或该员工 active grant 持有者） |
| GET | `/employees/{id}/memory-promotions` | ADMIN 查看某员工的升格申请队列 |
| POST | `/employees/{id}/memory-promotions/{requestId}/approve` | ADMIN 批准升格并生成团队记忆 |
| POST | `/employees/{id}/memory-promotions/{requestId}/reject` | ADMIN 拒绝升格申请（不生成团队记忆） |
| GET | `/employees/{id}/offboarding-checklist` | 员工归档停机盘点（只读：在办工作项 / 未收尾委派 / 未决请示 / 启用章程 / 有效租约） |
| POST | `/employees/{id}/reactivate` | 复职：archived 员工条件复活为 draft（不自动恢复触发器/章程/授权/旧委派） |
| GET | `/employees/{id}/reports` | 获取员工的直接下级列表（grade DESC / name ASC） |
| GET | `/employees/{id}/runs` | 会话列表 |
| GET | `/employees/{id}/triggers` | 触发器配置列表（默认仅 enabled=true；includeDisabled=true 含停用行） |
| POST | `/employees/{id}/triggers/{triggerId}/disable` | 停用定时计划（幂等；不修改 nextRunAt/lastRunAt） |
| POST | `/employees/{id}/triggers/{triggerId}/enable` | 启用定时计划（幂等；重算 nextRunAt；非法 cron 409） |
| POST | `/employees/{id}/triggers/{triggerId}/run-now` | 立即运行一次定时计划（不推进调度拍，不改 nextRunAt/lastRunAt） |
| GET | `/employees/{id}/usage` | 获取员工使用情况（会话数 / 使用人数 / 决策分布 / 最近会话） |
| GET | `/employees/{id}/usage/export` | 导出员工使用情况 CSV（时间窗过滤，上限 10000 行，有痕截断） |
| GET | `/employees/{id}/usage/self` | 我的用量（今日已用 / 本月已用 / 剩余额度，单位 RU）：本人被授权的员工可读，ADMIN 可读任意 |
| GET | `/employees/{id}/versions` | 版本列表（版本号倒序） |
| POST | `/employees/{id}/versions` | 创建草稿版本（version 自动 +1） |
| GET | `/employees/{id}/versions/{vid}` | 版本详情 |
| PATCH | `/employees/{id}/versions/{vid}` | 更新草稿版本（仅 draft 可改） |
| POST | `/employees/{id}/versions/{vid}/publish` | 发布版本 |
| GET | `/employees/{id}/work-schedule` | 读取员工工作时段窗（未配置 = 默认全时允许） |
| PUT | `/employees/{id}/work-schedule` | 保存员工工作时段窗（仅 ADMIN） |
| GET | `/employees/analytics/roi-scorecard` | 获取企业数字员工效能与 ROI 记分卡（ADMIN） |
| GET | `/employees/org-tree` | 获取全量组织树（只读；扁平节点 + 根节点，grade DESC / name ASC） |
| GET | `/employees/skill-matrix` | 获取数字员工能力矩阵、单点故障（SPOF）、角色重叠与能力缺口分析 |
| POST | `/employees/skill-matrix/{employeeId}/handover-plan` | 生成数字员工安全停用/归档交接干跑清单与接替候选评分（ADMIN，零副作用） |
| GET | `/env-promotion/bundles` | 分页查询跨环境配置晋升包列表（仅 ADMIN） |
| POST | `/env-promotion/bundles` | 创建跨环境配置晋升包（仅 ADMIN） |
| GET | `/env-promotion/bundles/{id}` | 获取单份晋升包完整详情（含实时 SHA-256 完整性状态，仅 ADMIN） |
| POST | `/env-promotion/bundles/{id}/apply` | 原子应用已审批晋升包并保存回滚快照（仅 ADMIN） |
| POST | `/env-promotion/bundles/{id}/approve` | 审批通过晋升包（含职责分离自批防护，仅 ADMIN） |
| GET | `/env-promotion/bundles/{id}/export` | 导出可移植可验签 JSON 晋升清单（仅 ADMIN） |
| POST | `/env-promotion/bundles/{id}/preflight` | 干跑预检与结构化 Diff（仅 ADMIN） |
| POST | `/env-promotion/bundles/{id}/reject` | 拒绝晋升包（仅 ADMIN） |
| POST | `/env-promotion/bundles/{id}/rollback` | 回滚已应用的晋升包（仅 ADMIN） |
| POST | `/env-promotion/bundles/{id}/submit` | 提交晋升包进入待审批状态：draft → pending_approval（仅 ADMIN） |
| POST | `/env-promotion/import` | 导入已验签的可移植晋升清单到目标环境（仅 ADMIN） |
| POST | `/env-promotion/import/preview` | 外部晋升清单导入干跑预检（不落库，仅 ADMIN） |
| GET | `/event-subscriptions` | 列出出站事件订阅 |
| POST | `/event-subscriptions` | 创建出站事件订阅（仅 ADMIN） |
| DELETE | `/event-subscriptions/{id}` | 删除订阅（死信级联删除） |
| PATCH | `/event-subscriptions/{id}` | 更新订阅（启用/停用、url、eventTypes、secret 轮换） |
| GET | `/event-subscriptions/{id}/dead-letters` | 列出死信（所有重试均失败的投递） |
| POST | `/event-subscriptions/{id}/dead-letters/{dlId}/replay` | 用订阅当前的 url/secret 重放一次死信 |
| POST | `/event-subscriptions/{id}/dead-letters/replay-all` | 一键批量重放该订阅最近最多 50 条死信 |
| GET | `/event-subscriptions/{id}/health` | 获取单条事件订阅投递健康详情与最近 10 条投递/死信样本 |
| GET | `/event-subscriptions/health` | 获取事件订阅投递健康总览（含全局汇总与逐订阅快照） |
| GET | `/evidence-packs` | 分页查询合规证据包列表（仅 ADMIN） |
| POST | `/evidence-packs` | 按员工 / 项目 / 用户与时间周期生成脱敏证据包（仅 ADMIN） |
| GET | `/evidence-packs/{id}` | 获取单份证据包完整详情（仅 ADMIN） |
| GET | `/evidence-packs/{id}/download` | 下载证据包附件（JSON 或 Markdown，仅 ADMIN） |
| POST | `/evidence-packs/{id}/seal` | 封存证据包：ready → sealed（仅 ADMIN） |
| GET | `/evidence-packs/{id}/verify` | 校验单份证据包 SHA-256 完整性指纹（仅 ADMIN） |
| GET | `/evidence-packs/compliance-posture` | 企业治理合规态势一键体检与审计就绪评估（仅 ADMIN） |
| GET | `/evidence-packs/compliance-posture/export` | 一键下载企业治理合规就绪报告 Markdown 附件（仅 ADMIN） |
| PUT | `/executions/{execId}/artifacts/{name}` | 上传单个执行产物（执行器 → 中台，尽力而为） |
| POST | `/executions/{id}/logs` | 实时执行日志流式上报 |
| POST | `/executions/callback` | 执行结果回调 |
| GET | `/executions/stream` | 执行终态 SSE 流（按任务归属过滤，FEAT-16） |
| GET | `/executor-network-policies` | 列出执行器出网策略（全局基线与按执行器覆写） |
| GET | `/executor-network-policies/effective` | 预览执行器生效出网策略与进程环境变量白名单 |
| DELETE | `/executor-network-policies/executor/{executorId}` | 删除按执行器覆写的出网策略（仅 ADMIN） |
| PUT | `/executor-network-policies/executor/{executorId}` | 写入按执行器覆写的出网策略（仅 ADMIN，幂等 upsert） |
| PUT | `/executor-network-policies/global` | 写入全局执行器出网策略（仅 ADMIN，幂等 upsert） |
| GET | `/executor-packages` | 获取执行器包列表 |
| POST | `/executor-packages` | 上传执行器包 |
| DELETE | `/executor-packages/{id}` | 删除执行器包 |
| GET | `/executor-packages/{id}` | 获取执行器包详情 |
| PATCH | `/executor-packages/{id}` | 更新执行器包信息 |
| PATCH | `/executor-packages/{id}/activate` | 激活执行器包 |
| PATCH | `/executor-packages/{id}/deprecate` | 弃用执行器包 |
| GET | `/executor-packages/{id}/download` | 下载执行器包文件 |
| POST | `/executor-packages/{id}/push` | 将执行器包推送到调度节点 |
| GET | `/executor-packages/latest` | 按类型获取最新的 ACTIVE 执行器包 |
| POST | `/executor-packages/push-result` | 执行器包推送结果回调（由 executor-node 调用） |
| GET | `/executors` | 列出执行器（截断上限见描述；不支持分页） |
| GET | `/executors/{address}/terminal-states` | 对账终态执行记录（只读） |
| DELETE | `/executors/{id}` | 删除执行器记录 |
| GET | `/executors/{id}` | 获取单个执行器详情 |
| PATCH | `/executors/{id}` | 更新执行器元数据 |
| POST | `/executors/{id}/binding-request` | 申请关联执行器 |
| GET | `/executors/{id}/executions` | 获取执行器的任务执行历史 |
| GET | `/executors/{id}/metrics` | 获取执行器性能指标 |
| GET | `/executors/{id}/oplog` | 获取执行器实时运维日志 |
| POST | `/executors/{id}/reload-config` | 向执行器推送配置热更新 |
| GET | `/executors/{id}/removal-impact` | 预览删除该执行器会破坏什么 |
| POST | `/executors/{id}/rotate-token` | 轮换执行器令牌 |
| POST | `/executors/{id}/set-offline` | 将执行器标记为离线 |
| GET | `/executors/artifact/executor-node.tar.gz` | 下载 executor-node 安装产物（tar.gz） |
| GET | `/executors/bindable` | 列出可申请绑定的无主执行器 |
| POST | `/executors/binding-requests/{key}/decide` | 处置设备关联申请 |
| GET | `/executors/capacity/health` | 诊断执行器集群容量水位、心跳老化与 SPOF 高危任务并推荐再均衡节点 |
| POST | `/executors/command-result` | 上报 pull 控制命令的执行结果 |
| GET | `/executors/config` | 获取面向执行器的配置（pull 模式热更新） |
| GET | `/executors/groups` | 获取全部执行器分组 |
| POST | `/executors/heartbeat` | 心跳上报 |
| GET | `/executors/install-cmd` | 获取执行器安装命令 |
| GET | `/executors/install.sh` | 下载执行器安装脚本 |
| GET | `/executors/mine` | - |
| POST | `/executors/offline` | 执行器下线通知 |
| GET | `/executors/picker` | 列出执行器选择器选项（轻量） |
| GET | `/executors/picker/mine` | 列出当前用户可部署的执行器选择器选项 |
| POST | `/executors/pull` | 拉取派发载荷（长轮询） |
| POST | `/executors/pull/ack` | 上报 pull 领取回执（已领取） |
| POST | `/executors/register` | 注册执行器 |
| POST | `/executors/register-for-user` | 一键注册并绑定为我的设备 |
| GET | `/executors/runtime-config` | 获取生效的执行器运行配置 |
| GET | `/executors/tags` | 获取全部执行器标签 |
| POST | `/executors/token` | 获取动态令牌 |
| POST | `/governance/change-impact/simulate` | 执行资产变更爆炸半径模拟评估（仅 ADMIN，严格只读） |
| GET | `/governance/change-impact/targets` | 获取变更爆炸半径模拟器支持的目标类型与变更动作目录（仅 ADMIN） |
| POST | `/governance/policy-explain` | 统一多层策略溯源诊断（只读零副作用，管理员） |
| GET | `/governance/policy-explain/layers` | 查询多层治理策略优先级目录与当前服务装配状态（管理员） |
| POST | `/guardrails/egress-firewall/inspect` | 零副作用检查出站请求目标域与载荷外泄风险（SSRF + DLP） |
| GET | `/guardrails/egress-firewall/presets` | 获取内置企业出站白名单与 DLP 外泄防火墙策略基线及规则说明 |
| POST | `/guardrails/egress-firewall/test-policy` | 批量模拟评估最多 25 条候选出站 URL 对自定义/预设策略的命中结果 |
| POST | `/guardrails/evaluate` | 测试预览：评估文本是否触发护栏策略 |
| POST | `/guardrails/evaluate-outbound` | 测试预览：评估模型终稿或外发通知在出站护栏下的拦截/脱敏效果 |
| POST | `/guardrails/evaluate-structured` | 测试预览：结构化容器 fail-closed 脱敏 |
| GET | `/guardrails/hits` | 分页列出护栏命中记录（管理员） |
| GET | `/guardrails/policies` | 列出内容安全护栏策略（priority DESC, createdAt ASC） |
| POST | `/guardrails/policies` | 新建护栏策略（管理员） |
| DELETE | `/guardrails/policies/{id}` | 删除护栏策略（管理员） |
| GET | `/guardrails/policies/{id}` | 读取护栏策略详情 |
| PATCH | `/guardrails/policies/{id}` | 更新护栏策略（管理员） |
| GET | `/guardrails/redteam/probes` | 列出内置 12 组企业红队安全探针（管理员） |
| POST | `/guardrails/redteam/run` | 运行提示词注入红队自测与防线评估（零副作用，管理员） |
| GET | `/health` | 基础健康检查 |
| POST | `/health/config-drift/compare` | 对比两份配置漂移快照（或将基线快照与线上实时状态对比，仅管理员） |
| GET | `/health/config-drift/report` | 获取控制面配置漂移与多副本/执行器偏移实时审计报告（仅管理员） |
| GET | `/health/detailed` | 详细健康检查（需认证） |
| POST | `/health/diagnostic-bundle/export` | 导出跨文件一致别名脱敏诊断归档（仅管理员） |
| POST | `/health/diagnostic-bundle/validate-proxy` | 部署前企业出站代理、自定义 CA PEM 与放行/拦截规则干跑校验（仅管理员） |
| GET | `/health/doctor` | 控制面零消耗自检 Doctor（仅管理员） |
| POST | `/health/doctor/fix` | 执行控制面自愈自动修复（仅管理员，默认干跑） |
| GET | `/health/doctor/fix-catalog` | 列出控制面自愈自动修复动作目录（仅管理员） |
| GET | `/health/live` | 存活检查 |
| GET | `/health/metrics` | 系统指标（需认证） |
| GET | `/health/ready` | 就绪检查 |
| GET | `/health/services` | 服务状态（需认证） |
| GET | `/im-identity` | 列出 IM 身份绑定（ADMIN） |
| DELETE | `/im-identity/bindings/{id}` | 即时撤销已绑定的 IM 身份映射（ADMIN） |
| POST | `/im-identity/intake` | IM 消息入站编排：入站管道→注入扫描→身份校验→ProjectRole→方案卡预览（ADMIN，只预览不落库） |
| GET | `/im-identity/pairings` | 列出 IM 身份配对请求（ADMIN，自动标记已过期记录） |
| POST | `/im-identity/pairings/{code}/approve` | 审批通过 IM 配对码并原子绑定平台用户（ADMIN） |
| POST | `/im-identity/pairings/{code}/deny` | 拒绝 IM 配对码请求（ADMIN） |
| POST | `/im-identity/pairings/issue` | 签发或幂等复用 10 分钟 IM 身份配对码（已认证） |
| POST | `/im-identity/pipeline/dry-run` | IM 入站管道全阶段只读预演（ADMIN，零副作用：不消耗限流桶、不签发配对码、不派发会话） |
| GET | `/im-identity/routes` | 列出 IM 入站员工路由规则（ADMIN） |
| POST | `/im-identity/routes` | 创建 IM 入站员工路由规则（ADMIN） |
| DELETE | `/im-identity/routes/{id}` | 删除 IM 入站员工路由规则（ADMIN） |
| PATCH | `/im-identity/routes/{id}` | 更新 IM 入站员工路由规则（ADMIN） |
| GET | `/im-identity/routes/bindings` | 查看近期 IM 线程 ↔ 员工会话绑定及终态回执投递状态（ADMIN） |
| POST | `/im-identity/routes/test-match` | 模拟入站 platform + externalChatId 预演命中的路由规则（ADMIN） |
| POST | `/im-identity/scan` | 群聊 @bot 消息 prompt-injection 自检（ADMIN，纯校验） |
| POST | `/im-identity/verify-bind` | 校验网关发送方签名并绑定平台用户（ADMIN） |
| POST | `/im-identity/webhook/{platform}` | IM 平台 webhook 入站：验签→challenge 回显→管道与方案卡编排（机器入站，验签即身份） |
| GET | `/im-warroom/bindings` | 列出 IM War-Room 通道缓冲绑定（非管理员按创建人/项目成员隔离） |
| POST | `/im-warroom/bindings` | 创建 IM War-Room 通道缓冲绑定（仅 ADMIN，缺省安全关闭并写审计） |
| DELETE | `/im-warroom/bindings/{id}` | 删除 IM War-Room 通道缓冲绑定（保留审批卡片历史账本，写审计） |
| PATCH | `/im-warroom/bindings/{id}` | 更新或启停 IM War-Room 通道缓冲绑定（仅 ADMIN，写审计） |
| POST | `/im-warroom/bindings/{id}/simulate-buffer` | 零写入模拟突发消息防抖汇聚、线程关联、密钥脱敏与 <untrusted-source> 围栏预览 |
| GET | `/im-warroom/card-actions` | 查看近期交互式审批卡片动作审计与防重放账本（仅 ADMIN） |
| POST | `/im-warroom/card-actions/{nonce}/verify-decision` | 常数时间 HMAC-SHA256 验签 + TTL 过期 + 单次防重放校验交互式审批卡片裁决（写审计） |
| POST | `/im-warroom/cards/preview` | 零写入生成多平台交互式审批卡片 JSON、HMAC-SHA256 签名与确定性 payloadSha256 |
| GET | `/inbound-email-triggers` | 列出入站邮件触发器及近期投递统计（绝不回传凭据明文） |
| POST | `/inbound-email-triggers` | 创建入站认证邮件（IMAP）触发器（强制 SSRF 主机校验，默认 enabled=false，写审计日志） |
| DELETE | `/inbound-email-triggers/{id}` | 删除入站邮件触发器（级联清理投递流水，写审计日志） |
| GET | `/inbound-email-triggers/{id}` | 查看单个入站邮件触发器详情与近期投递统计 |
| PATCH | `/inbound-email-triggers/{id}` | 更新或启停入站邮件触发器（自动重检 IMAP 主机 SSRF 规则，写审计日志） |
| GET | `/inbound-email-triggers/{id}/deliveries` | 查看触发器近期幂等去重投递流水（仅脱敏摘要，仅 ADMIN） |
| POST | `/inbound-email-triggers/{id}/simulate-intake` | 零写入干跑模拟入站邮件评估（校验白名单/SPF/DKIM/主题/提示词注入，返回 <untrusted-source> 围栏提示词与受限读取策略） |
| GET | `/inbound-triggers` | 分页查询入站事件路由触发器列表（ADMIN） |
| POST | `/inbound-triggers` | 创建入站事件路由触发器（ADMIN） |
| DELETE | `/inbound-triggers/{id}` | 删除入站事件触发器及其投递流水（ADMIN） |
| GET | `/inbound-triggers/{id}` | 获取单个入站事件触发器详情（ADMIN） |
| PATCH | `/inbound-triggers/{id}` | 更新入站事件触发器配置（ADMIN） |
| GET | `/inbound-triggers/{id}/deliveries` | 分页查询入站触发器投递 / 去重 / 合并 / 过滤流水（ADMIN） |
| POST | `/inbound-triggers/{id}/deliveries/{deliveryId}/replay` | 重放历史入站触发器投递（ADMIN） |
| POST | `/inbound-triggers/{id}/ingest` | 公开入站事件接收端点（恒时验签 → 幂等去重 → 规则过滤 → 风暴合并 → 202 派发） |
| POST | `/inbound-triggers/{id}/rotate-secret` | 轮换入站触发器签名密钥（ADMIN） |
| POST | `/inbound-triggers/{id}/simulate` | 入站 Webhook 触发器五阶段离线签名模拟演练（ADMIN，只读零落库） |
| POST | `/inbound-triggers/{id}/test` | 模拟载荷试跑匹配规则与提示词模板渲染（ADMIN，不落库也不实际触发） |
| GET | `/inbound-triggers/live-stream` | 订阅入站触发器脱敏实时投递与重放事件流（SSE，ADMIN） |
| GET | `/inbound-triggers/sample-payloads` | 获取入站 Webhook 触发器标准模拟样例（ADMIN） |
| GET | `/incident-postmortems` | 分页列出事故复盘（非 ADMIN 仅看 published） |
| POST | `/incident-postmortems` | 新建事故复盘（ADMIN 或当前值班人员） |
| GET | `/incident-postmortems/{id}` | 事故复盘详情（非 ADMIN 仅看 published） |
| PATCH | `/incident-postmortems/{id}` | 更新事故复盘正文（ADMIN 或当前值班人员） |
| POST | `/incident-postmortems/{id}/action-items` | 追加行动项（生成 itemId，不新建任务） |
| PATCH | `/incident-postmortems/{id}/action-items/{itemId}` | 条件更新行动项状态（open\|in_progress\|done\|cancelled） |
| POST | `/incident-postmortems/{id}/publish` | 发布事故复盘（draft\|review → published） |
| GET | `/incident-postmortems/templates` | 获取内置事故复盘模板（机制/安全网为何失效/新增护栏/时间线/行动项字段名） |
| GET | `/incident-war-room` | List visible incident war rooms |
| POST | `/incident-war-room` | Open a new incident war room |
| GET | `/incident-war-room/{id}` | Get incident war-room detail and chronological timeline events |
| PATCH | `/incident-war-room/{id}` | Update an incident war room (ADMIN, creator, or lead) |
| POST | `/incident-war-room/{id}/events` | Append a chronological timeline event to an incident war room |
| POST | `/incident-war-room/{id}/postmortem` | Generate deterministic Auto-Postmortem Markdown & JSON export |
| GET | `/installations` | 列出安装行（缺省为我自己的个人安装；ADMIN 不传作用域时可见全部） |
| DELETE | `/installations/{id}` | 卸载安装（软删：写卸载时刻，重装可成功） |
| GET | `/kb-batch/folders/tree` | 获取当前主体可见的知识库嵌套目录树与各层级文档计数 |
| GET | `/kb-batch/index-health` | 获取知识库分块索引健康度与过期统计 |
| POST | `/kb-batch/reindex-stale` | 批量重建未分块或过期分块文档（ADMIN，单次上限 50 篇，支持 dryRun） |
| POST | `/kb-batch/upload` | 多文件批量导入知识库文档并自动分块（1..10 个文件，单文件 fail-open） |
| GET | `/kb-doc-reviews` | 分页查询复审记录（状态 / 本人 / 逾期过滤） |
| PATCH | `/kb-doc-reviews/{id}` | 调整复审到期时间 / 负责人 / 备注（负责人或管理员） |
| POST | `/kb-doc-reviews/{id}/review` | 标记已复审（负责人或管理员） |
| POST | `/kb-doc-reviews/{id}/snooze` | 延后复审 1~90 天（负责人或管理员） |
| POST | `/kb-doc-reviews/ensure` | 为缺失复审记录的文档批量补建（管理员） |
| GET | `/kb-doc-reviews/stats` | 复审统计：待复审 / 逾期 / 已复审计数（管理员） |
| GET | `/kb-docs` | 知识文档分页列表（关键词 / 目录 / 标签 / 可见范围过滤） |
| POST | `/kb-docs` | 新建知识文档（project 可见需为该项目成员或 ADMIN） |
| GET | `/kb-docs/{id}` | 知识文档详情（不可见与不存在统一 404） |
| PATCH | `/kb-docs/{id}` | 编辑知识文档（乐观锁 version 冲突返回 409） |
| POST | `/kb-docs/{id}/archive` | 软归档知识文档（owner 或 ADMIN） |
| POST | `/kb-docs/{id}/restore/{version}` | 恢复到指定历史版本（生成新快照，不改写历史） |
| GET | `/kb-docs/{id}/versions` | 历史版本快照列表（版本号倒序） |
| GET | `/kb-docs/{id}/versions/{version}` | 历史版本快照详情 |
| GET | `/kb-docs/export` | 导出知识库文档（md / json 流式下载，沿用可见性过滤） |
| POST | `/kb-docs/ingest` | 粘贴 URL 导入网页为知识文档（创建或复用来源并立即同步抓取） |
| GET | `/kb-docs/sources` | 当前用户导入的网页来源列表（可按状态筛选） |
| DELETE | `/kb-docs/sources/{id}` | 删除网页来源（默认只删来源行，文档保留） |
| POST | `/kb-docs/sources/{id}/resync` | 重同步一个网页来源 |
| GET | `/kb-ingest-schedules` | 分页列出采集定时同步计划 |
| POST | `/kb-ingest-schedules` | 为网页来源创建定时同步计划 |
| DELETE | `/kb-ingest-schedules/{id}` | 删除计划及其运行记录（事务） |
| PATCH | `/kb-ingest-schedules/{id}` | 更新计划的同步间隔 / 启停 / 下次运行时间 |
| POST | `/kb-ingest-schedules/{id}/run` | 立即运行一次同步 |
| GET | `/kb-ingest-schedules/{id}/runs` | 分页列出某计划的运行记录（时间倒序） |
| POST | `/kb-retrieval/answer` | 生成带引用溯源的知识问答（无命中不编造） |
| POST | `/kb-retrieval/docs/{docId}/chunks` | 重建知识文档段落分块（文档 owner 或 ADMIN） |
| POST | `/kb-retrieval/grounding/verify` | 核验 RAG 回复引文忠实度、数值一致性与机密外泄风险 |
| POST | `/kb-retrieval/inspect` | 交互式检视知识库分块检索与重排得分明细 |
| POST | `/kb-retrieval/query` | 检索知识库并返回带编号引用卡片 |
| GET | `/kb-shares` | 分页列出分享链接（仅本人或管理员） |
| POST | `/kb-shares` | 创建知识库分享链接（文档属主或管理员） |
| DELETE | `/kb-shares/{id}` | 删除分享链接记录（文档属主或管理员） |
| POST | `/kb-shares/{id}/restore` | 恢复已撤销的分享链接（文档属主或管理员） |
| POST | `/kb-shares/{id}/revoke` | 撤销分享链接（文档属主或管理员） |
| PATCH | `/kb-shares/{id}/ttl` | 调整分享有效期（文档属主或管理员） |
| GET | `/kb-shares/public/{token}` | 按分享 token 读取快照（免 JWT） |
| POST | `/kb-watch/docs/{docId}/request-reindex` | 标记文档请求重建分块索引并发布事件（仅 ADMIN） |
| POST | `/kb-watch/docs/{docId}/verify-fresh` | 人工核验文档仍保持新鲜（戳记 lastVerifiedAt 与 lastVerifiedBy，仅 ADMIN） |
| PUT | `/kb-watch/policies/{docId}` | 创建或更新文档新鲜度策略（maxAgeDays / sourceUri / ownerUserId，仅 ADMIN） |
| GET | `/kb-watch/radar` | 获取知识库新鲜度雷达总览与近似重复分块对 |
| GET | `/loop-guard/config` | 读取回环防护配置（ADMIN） |
| PUT | `/loop-guard/config` | 更新回环防护配置（ADMIN） |
| GET | `/loop-guard/violations` | 列出回环防护命中记录（ADMIN） |
| GET | `/maintenance-windows` | 分页列出企业维护窗口与发布冻结规则 |
| POST | `/maintenance-windows` | 创建维护窗口（仅 ADMIN） |
| DELETE | `/maintenance-windows/{id}` | 删除维护窗口（仅 ADMIN） |
| GET | `/maintenance-windows/{id}` | 获取单条维护窗口详情 |
| PATCH | `/maintenance-windows/{id}` | 更新维护窗口（仅 ADMIN） |
| POST | `/maintenance-windows/{id}/impact` | 干跑预估指定维护窗口在未来 7 / 30 天内受影响的定时任务运行次数 |
| GET | `/maintenance-windows/active` | 评估当前（或指定时刻）激活的维护窗口与生效策略 |
| GET | `/maintenance-windows/calendar` | 获取维护窗口日历时间轴与定时任务碰撞总览（最长 31 天） |
| POST | `/maintenance-windows/conflict-preview` | 预演维护窗口与定时任务排程冲突（只读，不落库） |
| POST | `/mcp-clients/{id}/oauth/exchange` | 提交 OAuth 授权码与 state 完成 PKCE 令牌兑换并加密落库 |
| POST | `/mcp-clients/{id}/oauth/refresh` | 经进程内+Redis 互斥租约刷新 MCP OAuth 令牌（校验 serverFingerprint） |
| POST | `/mcp-clients/{id}/oauth/revoke` | 撤销 MCP OAuth 授权（尽力调用远端撤销端点，清理本地加密令牌并置 authRequired=true） |
| POST | `/mcp-clients/{id}/oauth/start` | 发起 MCP 服务器 OAuth 2.1 + PKCE (S256) 授权流程 |
| GET | `/mcp-clients/{id}/oauth/status` | 查看 MCP 服务器非密 OAuth 2.1 授权姿态（不含任何令牌明文） |
| GET | `/mcp-clients/oauth/callback` | OAuth 2.1 授权码回调（单次 state 原子消费并完成 PKCE 令牌兑换） |
| GET | `/mcp-hub/profiles` | 列出虚拟 MCP Hub Profiles 及其实时投影工具数与渐进发现状态 |
| POST | `/mcp-hub/profiles` | 创建受控虚拟 MCP Hub Profile（仅 ADMIN，写审计日志） |
| DELETE | `/mcp-hub/profiles/{id}` | 删除虚拟 MCP Hub Profile（仅 ADMIN，写审计日志） |
| PATCH | `/mcp-hub/profiles/{id}` | 更新或启停虚拟 MCP Hub Profile（仅 ADMIN，写审计日志） |
| GET | `/mcp-hub/profiles/{slug}/tools-preview` | 干跑预览指定 Profile 的命名空间投影工具、过滤漏斗、渐进模式与客户端配置片段 |
| POST | `/mcp-hub/rpc/{profileSlug}` | Streamable-HTTP JSON-RPC 2.0 代理端点（initialize / ping / tools/list / tools/call，严格隔离下游凭据） |
| GET | `/mcp-servers` | 列出 MCP 服务器（分页，按状态/名称过滤） |
| POST | `/mcp-servers` | 登记 MCP 服务器 |
| DELETE | `/mcp-servers/{id}` | 删除 MCP 服务器并清理对应 secret |
| GET | `/mcp-servers/{id}` | MCP 服务器详情（脱敏读面） |
| PATCH | `/mcp-servers/{id}` | 更新 MCP 服务器（URL / 名称 / 开关 / Token / 静态头） |
| POST | `/mcp-servers/{id}/connect` | 测试连接并刷新工具清单缓存 |
| GET | `/mcp-servers/{id}/drift` | 查看 MCP 服务器最近一次探活的工具漂移报告 |
| POST | `/mcp-servers/{id}/invoke` | 管理员手动试调工具 |
| POST | `/mcp-servers/{id}/probe` | 一键探活并检测工具清单漂移 |
| POST | `/mcp-servers/probe-all` | 全局健康巡检（批量探活全部已启用 MCP 服务器并检测工具漂移） |
| GET | `/mcp-servers/tools/search` | 渐进式检索已缓存的 MCP 工具（紧凑单行摘要，不含完整 schema） |
| GET | `/me/authorizations` | 我在授权谁：应用名 + 范围 + 同意/最近使用/撤销时刻（分页） |
| DELETE | `/me/authorizations/{id}` | 撤销我对某个应用的授权（终态；只能撤自己的，别人的与不存在的都 404） |
| GET | `/me/credentials` | 列出我的凭据（掩码 + 版本 / 刷新状态 / 到期 / 最近使用） |
| POST | `/me/credentials` | 新建我的凭据（写入即加密，回显只有掩码） |
| GET | `/me/credentials/{id}/grants` | 列出某份我的凭据的授权记录（含已撤销历史，SQL 分页） |
| POST | `/me/credentials/{id}/grants` | 把凭据授给某个主体（allow 主机白名单逐项校验，任一项不合格整请求拒） |
| DELETE | `/me/credentials/{id}/grants/{grantId}` | 撤销一条授权（终态 revokedAt；重复撤销幂等） |
| POST | `/me/credentials/{id}/refresh` | 手动刷新凭据（使用刷新令牌换取新访问令牌） |
| POST | `/me/credentials/{id}/revoke` | 撤销凭据（终态；审计写失败则请求失败） |
| POST | `/me/credentials/{id}/rotate` | 轮换凭据（version+1、refreshState 回 none；已撤销的行同形报错） |
| GET | `/me/favorite-capabilities` | 列出我收藏的能力（市场页签的「收藏」列表） |
| GET | `/me/installations` | 列出我自己的安装（市场页签的「已装」列表） |
| GET | `/me/skill-hub/review-summary` | 批量评价摘要（技能大厅卡片按 key 合并评分均值/人数） |
| GET | `/me/todo` | 聚合当前用户各类待办（审批 / 委派 / 任务 / 临期凭据 / 订阅死信 / 移交确认） |
| POST | `/me/todo/credential-reminders/run` | 手动触发凭据临期提醒扫描（仅 ADMIN，供排障 / 验收） |
| DELETE | `/memories/{id}` | 删除自己的私人记忆（非本人统一 404） |
| PATCH | `/memories/{id}` | 修改本人私人记忆（非本人 / 非 private 统一 404） |
| POST | `/memory-governance/{id}/approve-review` | 审阅通过记忆 |
| POST | `/memory-governance/{id}/archive` | 归档一条记忆 |
| POST | `/memory-governance/{id}/promote-to-kb` | 将已审核经验记忆升格为正式知识库文档 |
| POST | `/memory-governance/{id}/propose-sop-amendment` | 基于已审核经验生成 SOP 修订建议预览 |
| POST | `/memory-governance/{id}/reject-review` | 审阅驳回记忆 |
| POST | `/memory-governance/{id}/restore` | 恢复一条归档记忆 |
| POST | `/memory-governance/{id}/submit-review` | 提交记忆审阅 |
| POST | `/memory-governance/auto-score` | 一键智能打分 |
| GET | `/memory-governance/conflicts` | 潜在重复 / 冲突记忆对 |
| GET | `/memory-governance/consolidate/revisions` | 分页查询记忆整合修订历史 |
| GET | `/memory-governance/consolidate/revisions/{id}/diff` | 查看单次整合修订的变更前/后 Diff |
| POST | `/memory-governance/consolidate/revisions/{id}/rollback` | 事务内原子回滚单次整合修订 |
| POST | `/memory-governance/consolidate/run` | 运行记忆衰减、自动整合与归档 |
| GET | `/memory-governance/consolidate/status` | 记忆整合配置与上次结果 |
| POST | `/memory-governance/crystallizer/archive-stale` | 批量归档陈旧候选记忆（仅管理员，默认 dryRun=true，单次上限 50 条） |
| POST | `/memory-governance/crystallizer/preview-sop` | 情景记忆结晶 SOP 草案干跑预览（零写库、自动脱敏） |
| GET | `/memory-governance/crystallizer/radar` | 记忆衰减雷达、矛盾自动分诊与情景结晶候选总览 |
| GET | `/memory-governance/memories` | 治理视角记忆列表 |
| POST | `/memory-governance/merge` | 合并两条记忆 |
| GET | `/memory-governance/pending` | 待审记忆列表 |
| GET | `/memory-governance/session-feedback` | 查询会话纠偏反馈列表 |
| POST | `/memory-governance/session-feedback` | 提交会话纠偏反馈并自动提炼待审经验候选 |
| GET | `/memory-governance/stats` | 记忆治理概览统计 |
| GET | `/memory-provenance/{memoryId}/origins` | 一条记忆的来源血缘（全部 origin 行） |
| GET | `/memory-provenance/exclusions` | 已被记忆摄入排除的会话清单 |
| POST | `/memory-provenance/forget` | 按来源会话预览（dryRun）或执行遗忘 |
| POST | `/memory/active-recall/preview` | 条件深度记忆召回干跑预览（零副作用；仅交互回合低重叠度触发，严格 RBAC 与机密脱敏） |
| GET | `/memory/experiences` | 经验条目分页检索（ADMIN 或 active grant；q/outcome/tags 可选收窄） |
| POST | `/memory/experiences` | 手动沉淀一条经验条目（ADMIN 或 active grant） |
| GET | `/metrics` | Prometheus 指标端点 |
| GET | `/metrics/executors` | - |
| GET | `/metrics/failures` | - |
| GET | `/metrics/genai-traces` | 查询 GenAI OpenTelemetry 追踪摘要列表（按开始时间倒序） |
| GET | `/metrics/genai-traces/{traceId}` | 查询单条 GenAI 追踪的完整瀑布流树与 span 明细 |
| GET | `/metrics/genai-traces/config` | 查询 OpenTelemetry GenAI 追踪配置、环形缓冲利用率与脱敏策略 |
| POST | `/metrics/genai-traces/export-otlp` | 导出脱敏后的 OTLP/JSON 追踪负载与确定性 SHA-256 摘要 |
| POST | `/metrics/genai-traces/record-sample` | 写入一条合成诊断 GenAI 追踪（chat -> execute_tool -> chat） |
| GET | `/metrics/scheduler` | - |
| GET | `/metrics/stream` | 仪表盘汇总 SSE 流（UI-14 第一阶段） |
| GET | `/metrics/summary` | - |
| GET | `/metrics/trend` | - |
| GET | `/model-presets` | 管理端分页查询全部虚拟模型预设（仅 ADMIN） |
| POST | `/model-presets` | 创建虚拟模型预设并生成 v1 不可变版本快照（仅 ADMIN） |
| DELETE | `/model-presets/{id}` | 删除虚拟模型预设及其版本历史（仅 ADMIN） |
| GET | `/model-presets/{id}` | 查询虚拟模型预设详情（仅 ADMIN） |
| PATCH | `/model-presets/{id}` | 更新虚拟模型预设、递增版本号并落库不可变快照（仅 ADMIN） |
| POST | `/model-presets/{id}/check-access` | 干跑评估指定用户/角色/项目/SCIM 组对该预设的访问权限（仅 ADMIN） |
| GET | `/model-presets/{id}/versions` | 查询虚拟模型预设的不可变版本历史（仅 ADMIN） |
| POST | `/model-presets/{id}/versions/{version}/restore` | 将历史版本快照恢复为新版本（仅 ADMIN） |
| GET | `/model-presets/available` | 查询当前用户有权使用的已启用虚拟模型预设清单 |
| GET | `/mutex-groups` | 列出互斥组（供应用表单下拉与后台管理使用） |
| POST | `/mutex-groups` | 创建互斥组 |
| DELETE | `/mutex-groups/{id}` | 删除互斥组（已关联的应用会变为未分组） |
| PUT | `/mutex-groups/{id}` | 更新互斥组（名称 / maxConcurrentPerDevice） |
| GET | `/nodes` | 全部节点列表（ADMIN） |
| POST | `/nodes/{id}/approve-surface` | 审批/拒绝待决命令子集或回收已批命令，并返回严格三方交集 effectiveCommands（属主本人或 ADMIN） |
| POST | `/nodes/{id}/declare-surface` | 上报桌面升级后的完整命令面（仅新增命令进入 pending，已批命令不中断） |
| DELETE | `/nodes/{id}/executor` | 解绑 personal 节点的执行器（ADMIN；幂等） |
| POST | `/nodes/{id}/executor` | 把 personal 节点绑定到执行器（ADMIN；同一执行器只允许一个节点） |
| POST | `/nodes/{id}/heartbeat` | 节点心跳（仅 owner；online/offline 可续命） |
| POST | `/nodes/{id}/offline` | 节点主动下线（仅 owner；online→offline 幂等，不改归属与心跳时间） |
| POST | `/nodes/{id}/orphaned` | 标记节点 orphaned（ADMIN；停止派发新任务） |
| POST | `/nodes/{id}/revoke` | 吊销节点（ADMIN；revoked 不可恢复） |
| GET | `/nodes/{id}/surface` | 查看节点命令面与三方交集生效命令（属主本人或 ADMIN） |
| GET | `/nodes/mine` | 当前用户的节点列表（含历史状态） |
| GET | `/nodes/pairing-requests` | 查询节点设备配对请求（普通用户仅本人，ADMIN 查看全部） |
| POST | `/nodes/pairing-requests` | 提交或滑动续期设备配对请求（5 分钟滑动 TTL；公钥摘要变化自动取代前序 pending） |
| POST | `/nodes/pairing-requests/{id}/approve` | 审批通过设备配对申请并固化初始放行命令子集（属主本人或 ADMIN） |
| POST | `/nodes/pairing-requests/{id}/reject` | 拒绝设备配对申请（属主本人或 ADMIN） |
| POST | `/nodes/register` | 注册 personal 节点（设备指纹幂等；同 owner 复用并轮换设备令牌） |
| GET | `/notification-prefs/me` | 我的通知偏好（无记录返回默认值） |
| PATCH | `/notification-prefs/me` | 局部更新我的通知偏好 |
| PUT | `/notification-prefs/me` | 新建 / 全量更新我的通知偏好 |
| POST | `/notification-prefs/me/clear-manual-dnd` | 清除手动临时免打扰（dndUntil 置 NULL，窗口规则不变） |
| GET | `/notification-templates` | 获取通知模板列表与事件变量目录（合并已定制与内置默认模板） |
| DELETE | `/notification-templates/{eventType}/{channel}` | 删除定制模板并恢复为默认模板（幂等） |
| PUT | `/notification-templates/{eventType}/{channel}` | 保存或更新指定事件与渠道的通知模板（幂等 Upsert） |
| POST | `/notification-templates/preview` | 实时预览通知模板渲染结果（不落库） |
| GET | `/notification/channels` | 获取所有通知渠道配置 |
| PATCH | `/notification/channels/{key}` | 更新通知渠道配置 |
| POST | `/notification/channels/{key}/test` | 测试通知渠道 |
| POST | `/notification/send` | 从任务代码发送通知（SDK，仅管理员） |
| GET | `/notification/silences` | 列出通知静默（已持久化） |
| POST | `/notification/silences` | 创建通知静默 |
| DELETE | `/notification/silences/{id}` | 移除通知静默 |
| POST | `/notification/test` | 向渠道发送测试通知 |
| GET | `/oauth/authorize` | 同意页数据：应用名 + 中文可解释范围 + 风险提示（只读，不落行） |
| POST | `/oauth/authorize` | 同意或拒绝：allow 签发一次性授权码并返回回跳地址，deny 只带回 error |
| POST | `/oauth/revoke` | 撤销一条授权（终态：清空令牌并写 revokedAt；幂等 204） |
| POST | `/oauth/token` | 令牌端点：授权码换不透明访问令牌（PKCE S256；码一次性），或刷新令牌轮换（一次一换 + 重放族吊销） |
| GET | `/oncall/alert-rules` | 列出告警路由规则（优先级降序） |
| POST | `/oncall/alert-rules` | 新建告警路由规则 |
| DELETE | `/oncall/alert-rules/{id}` | 删除告警路由规则 |
| PATCH | `/oncall/alert-rules/{id}` | 更新告警路由规则 |
| GET | `/oncall/alerts` | 列出告警路由日志（支持按 status 过滤） |
| POST | `/oncall/alerts` | 上报告警：规则匹配 → 冷却去重 → 路由投递 |
| POST | `/oncall/alerts/{id}/ack` | 确认告警（条件 UPDATE，阻断后续升级） |
| GET | `/oncall/current` | 当前值班人（按 scheduleId 查单表，或缺省全部启用表） |
| POST | `/oncall/overrides` | 新增值班覆盖窗口 |
| GET | `/oncall/schedules` | 列出值班表（含成员顺序） |
| POST | `/oncall/schedules` | 新建值班表（成员按数组顺序落位） |
| DELETE | `/oncall/schedules/{id}` | 删除值班表（级联清理成员与覆盖窗口） |
| GET | `/oncall/schedules/{id}` | 值班表详情（成员 + 覆盖窗口） |
| PATCH | `/oncall/schedules/{id}` | 更新值班表 |
| GET | `/oncall/schedules/{id}/overrides` | 列出值班表覆盖窗口 |
| GET | `/operation-quality/snapshots` | 分页列出可见质量快照（ADMIN 全量；普通用户仅本人） |
| GET | `/operation-quality/snapshots/{id}` | 读取质量快照详情（权限同列表） |
| POST | `/operation-quality/snapshots/generate` | 生成周期质量快照（管理员） |
| GET | `/operation-quality/summary` | 最近 30 天客观运行质量汇总（空数据返回 0 / 空结构） |
| GET | `/ops-briefing/markdown` | 导出企业自动化运维运行简报 Markdown 文本 |
| GET | `/ops-briefing/summary` | 获取企业自动化运维运行简报结构化汇总 |
| GET | `/orchestration-blueprints` | 列出内置多员工编排蓝图目录（支持按 category 分类过滤） |
| GET | `/orchestration-blueprints/{slug}` | 获取单个多员工编排蓝图详情（含角色槽位、节点与边拓扑模板） |
| POST | `/orchestration-blueprints/{slug}/instantiate` | 绑定角色员工并原子实例化为可运行的 OrchestrationGraph（含全部节点与边） |
| GET | `/orchestration-graphs` | 图定义列表（稳定分页 created_at DESC,id DESC） |
| POST | `/orchestration-graphs` | 创建编排图（dedupeKey 命中则原样返回既有图） |
| GET | `/orchestration-graphs/{id}` | 图定义 + 节点/边（可视化读模型） |
| POST | `/orchestration-graphs/{id}/edges` | 向编排图追加一条边（同事务 advisory lock + 环检测） |
| GET | `/orchestration-graphs/{id}/export` | 导出声明式编排图 JSON（供 GitOps 备份 / 版本管理） |
| POST | `/orchestration-graphs/{id}/nodes` | 向编排图追加一个节点 |
| GET | `/orchestration-graphs/{id}/revisions` | 按 version DESC 返回编排图修订历史列表 |
| POST | `/orchestration-graphs/{id}/revisions/{version}/rollback` | 事务内将图单调升级至新版本（version + 1）并按目标快照安全恢复节点与边 |
| GET | `/orchestration-graphs/{id}/revisions/diff` | 对比两个修订版本的节点/边/SLA/inputMapping 语义差异与安全风险提示 |
| POST | `/orchestration-graphs/{id}/revisions/snapshot` | 为当前编排图落盘不可变版本快照（自动读取当前节点与边） |
| POST | `/orchestration-graphs/{id}/runs` | 按图启动一次 run（幂等键命中原样返回） |
| POST | `/orchestration-graphs/validate` | 干跑校验编排图草稿（只读：节点类型、引用完整性、无环检测与映射表达式合法性） |
| POST | `/orchestration-node-gates/{nodeRunId}/approval` | 人工处置 human_approval 节点（allow ⇒ succeeded / deny ⇒ failed；重复同向处置幂等） |
| POST | `/orchestration-node-gates/{nodeRunId}/event` | 上报 wait_event 事件（命中登记键 ⇒ succeeded 并落载荷；重复同键事件幂等） |
| POST | `/orchestration-node-gates/machine/{nodeRunId}/event` | 机器面上报 wait_event 事件（API Key）：命中登记键 ⇒ succeeded 并落载荷；重复同键幂等，跨租户 403，已终态 409 |
| POST | `/orchestration-node-runs/{id}/checkpoints` | 提交 agent 节点检查点（ADR-049 唯一写入口） |
| GET | `/orchestration-node-runs/{id}/checkpoints/latest` | 读节点已提交的最大 seq 检查点 |
| POST | `/orchestration-node-runs/{id}/claim` | 抢占节点（仅 created→queued，冲突 409 ORCH_NODE_NOT_RUNNABLE） |
| POST | `/orchestration-node-runs/{id}/complete` | 节点终态写入 + node.end span（重复完成幂等） |
| POST | `/orchestration-node-runs/{id}/recover` | 从检查点恢复（失败 fail-closed 409 ORCH_RECOVERY_FAILED） |
| POST | `/orchestration-node-runs/{id}/start` | 启动节点（校验租约/预算，落 employee_node+agent_run+node.start span） |
| GET | `/orchestration-runs` | run 列表（可选 graphId 过滤，稳定分页 created_at DESC,id DESC） |
| POST | `/orchestration-runs` | 启动 run（兼容别名；graphId 在 body 中） |
| GET | `/orchestration-runs/{id}` | run 状态 + 全部 node_run（P1-4 追加只读 waitingOn/waitingNodes） |
| POST | `/orchestration-runs/{id}/node-runs` | 为 run 内的非根节点建实例（幂等，不派生 agent_run/租约/预算） |
| GET | `/orchestration-runs/{id}/trace` | 按 traceId 查跨 run 的 span（P4-A 只读不写） |
| POST | `/orchestration-sweeps/budget-reclaim` | 手动扫一轮孤儿预算预留/租约回收（与 cron 同一实现，参数不可覆盖） |
| POST | `/orchestration-sweeps/dispatch` | 手动扫一轮 queued 节点派发（与 cron 同一实现，参数不可覆盖） |
| GET | `/orchestration/escalations/pending` | 升级待处置视图：escalated 节点列表与计数（含 sla_at、已升级时长） |
| POST | `/orchestration/nodes/{nodeRunId}/cancel` | 取消节点与 fork 子树：旧 holder 被 fencing，释放预留 |
| POST | `/orchestration/nodes/{nodeRunId}/escalation-disposition` | 升级处置：takeover（人接手）/ cancel（强制收口）/ resume（判定安全后恢复） |
| POST | `/orchestration/nodes/{nodeRunId}/fork` | 四层快照校验 + 预算逐层预留 + 子分支整批创建 |
| POST | `/orchestration/nodes/{nodeRunId}/pause` | 暂停单个节点：仅该节点置 blocked（run 置 paused），并释放其租约 |
| POST | `/orchestration/nodes/{nodeRunId}/reassign` | 改派：重算授权收窄；同/更低权限，跨级提权 409 |
| POST | `/orchestration/nodes/{nodeRunId}/report-result` | 分支结果上报：幂等 join 判定 + merge_decision |
| POST | `/orchestration/nodes/{nodeRunId}/resume` | 恢复节点：路径 nodeRunId 覆盖 body，仅恢复该节点 |
| POST | `/orchestration/nodes/{nodeRunId}/retry` | 只重跑失败节点：新 attempt + 新 fencing token |
| POST | `/orchestration/nodes/{nodeRunId}/takeover` | 人工接管：旧 holder 被 fencing，state=taken_over |
| POST | `/orchestration/runs/{runId}/cancel` | 取消整个 run：全部在途节点置 cancelled、释放租约与预算切片 |
| POST | `/orchestration/runs/{runId}/pause` | 暂停运行：该 run 下全部在途节点置 blocked，停派发并释放租约 |
| POST | `/orchestration/runs/{runId}/resume` | 恢复运行：仅 paused 可恢复，全部 blocked 节点重取租约与预算后回 queued |
| GET | `/orchestrations/runs/{runId}/blackboard` | 列出编排运行的共享黑板条目（支持按类型、评审裁决与产出节点过滤） |
| DELETE | `/orchestrations/runs/{runId}/blackboard/{key}` | 删除黑板条目（仅 ADMIN） |
| PUT | `/orchestrations/runs/{runId}/blackboard/{key}` | 写入或更新黑板条目（支持 expectedVersion 乐观并发校验、32 KiB 上限与自动脱敏） |
| GET | `/orchestrations/runs/{runId}/blackboard/summary` | 聚合黑板条目分布、评审裁决计数、阻塞项与共识合入就绪度 |
| GET | `/orchestrations/runs/{runId}/replay` | 导出脱敏的 Markdown 回放复盘档案（包含运行 KPI、关键路径、按泳道执行时序及错误/干预记录） |
| GET | `/orchestrations/runs/{runId}/swimlane` | 获取多智能体编排运行的泳道时序图读模型（含关键路径高亮、交接箭头与里程碑） |
| POST | `/orchestrations/runs/{runId}/validate-handoff` | 干跑校验多智能体交接载荷（多阶段安全 JSON 提取、防原型污染并按安全 JSON Schema 子集校验） |
| GET | `/permission-rules` | 列出声明式 Agent 权限规则及同作用域冲突/遮蔽诊断 |
| POST | `/permission-rules` | 新建声明式 Agent 权限规则（仅 ADMIN） |
| DELETE | `/permission-rules/{id}` | 删除声明式 Agent 权限规则（仅 ADMIN） |
| PATCH | `/permission-rules/{id}` | 局部更新声明式 Agent 权限规则（仅 ADMIN） |
| POST | `/permission-rules/reorder` | 批量重排权限规则优先级（仅 ADMIN） |
| POST | `/permission-rules/test` | 只读模拟工具调用权限裁决与逐条规则命中追踪（仅 ADMIN） |
| GET | `/personal-automation-schedules` | 列出当前用户的个人自动化 cron 调度计划（分页，创建时间倒序） |
| POST | `/personal-automation-schedules/{id}/run` | 立即运行一次个人自动化调度计划（仅本人） |
| GET | `/personal-automation-schedules/session` | 列出当前用户在本员工会话内创建的定时（只认调用者自己的会话） |
| POST | `/personal-automation-schedules/session` | 在员工会话内创建回流定时（到期送回原会话，不新建会话） |
| DELETE | `/personal-automation-schedules/session/{sessionId}/{id}` | 取消本员工会话内的一条定时（跨会话 / 非本人 / 不存在同形 404） |
| GET | `/personal-automations` | 列出当前用户的个人自动化规则（创建时间倒序） |
| POST | `/personal-automations` | 创建个人自动化规则 |
| DELETE | `/personal-automations/{id}` | 删除个人自动化规则及其运行记录（仅本人） |
| GET | `/personal-automations/{id}` | 读取个人自动化规则详情（仅本人） |
| PATCH | `/personal-automations/{id}` | 更新个人自动化规则（仅本人） |
| POST | `/personal-automations/{id}/run` | 手动执行一次个人自动化规则（仅本人） |
| GET | `/personal-automations/{id}/runs` | 某条本人规则的运行记录（分页，时间倒序） |
| POST | `/personal-automations/{id}/toggle` | 启用 / 停用个人自动化规则（仅本人） |
| POST | `/personal-automations/{id}/webhook-token/rotate` | 生成 / 轮换入站 Webhook 令牌（仅本人） |
| GET | `/personal-automations/recipes` | 内置精选个人自动化模板（6 条） |
| GET | `/personal-automations/runs` | 当前用户全部规则的运行记录（分页，时间倒序） |
| POST | `/personal-automations/webhooks/{automationId}` | 入站 Webhook 触发个人自动化规则 |
| GET | `/presence/employees/{id}` | 获取单个数字员工实时在场与繁忙度详情 |
| GET | `/presence/overview` | 获取统一工作台在场与运行状态概览 |
| GET | `/privacy-requests` | 查询隐私请求（本人看与自己相关的；ADMIN 看全部） |
| POST | `/privacy-requests` | 发起隐私请求（export 本人可申请；erasure 仅 ADMIN） |
| GET | `/privacy-requests/{id}` | 隐私请求详情（含导出快照 / 删除摘要） |
| POST | `/privacy-requests/{id}/approve` | 审批通过（ADMIN；erasure 必须另一名管理员审批） |
| GET | `/privacy-requests/{id}/download` | 下载导出快照（export 且 completed；本人 / 数据主体 / ADMIN） |
| POST | `/privacy-requests/{id}/execute` | 执行已审批的请求（export 生成 JSON 快照；erasure 匿名化） |
| POST | `/privacy-requests/{id}/reject` | 驳回隐私请求（ADMIN；仅 pending 可驳） |
| GET | `/projects` | 列出调用者可访问的项目（q 按名称/描述关键字过滤） |
| POST | `/projects` | 创建项目（ADMIN） |
| DELETE | `/projects/{id}` | - |
| GET | `/projects/{id}` | 按 id 获取项目 |
| PATCH | `/projects/{id}` | 更新项目（ADMIN） |
| GET | `/projects/{id}/members` | 列出项目成员 |
| POST | `/projects/{id}/members` | 新增或更新项目成员（ADMIN） |
| DELETE | `/projects/{id}/members/{userId}` | - |
| PATCH | `/projects/{id}/members/{userId}` | 变更成员角色（ADMIN） |
| GET | `/projects/{id}/removal-impact` | 预览删除该项目的后果 |
| GET | `/projects/{id}/summary` | 项目详情统计（任务/应用/近 7 天执行/失败率/成员） |
| GET | `/projects/me/roles` | 调用者在各项目中的角色 |
| GET | `/prompt-snippets` | 列出当前用户可见的指令片段（本人私有 + 团队共享） |
| POST | `/prompt-snippets` | 创建指令片段（自动提取 {{var}} / 类型简写占位符并写入 v1 版本快照） |
| DELETE | `/prompt-snippets/{id}` | 删除指令片段（仅属主或管理员） |
| GET | `/prompt-snippets/{id}` | 读取单条指令片段详情 |
| PATCH | `/prompt-snippets/{id}` | 更新指令片段（仅属主或管理员，并写入新的不可变版本快照） |
| POST | `/prompt-snippets/{id}/render` | 按变量值与动态上下文宏渲染最终提示词（校验必填与类型约束并在就绪时自增使用次数） |
| GET | `/prompt-snippets/{id}/versions` | 列出指令片段的不可变历史版本（按版本号倒序） |
| GET | `/prompt-snippets/{id}/versions/{version}/diff` | 计算指定历史版本与上一版本 / 当前内容 / 目标版本的行级 Diff |
| POST | `/prompt-snippets/{id}/versions/{version}/restore` | 将指令片段回滚到指定历史版本（仅属主或管理员，并写入新版本快照与审计日志） |
| POST | `/prompt-snippets/import-local` | 批量导入旧浏览器 localStorage 私有常用语（按标题幂等去重） |
| GET | `/prompt-snippets/macros` | 获取支持的内置动态上下文宏目录与类型化变量简写语法示例 |
| GET | `/quota-guardrails/budgets` | 列出预算护栏配置并附加实时 ai_usage_ledger 消耗、使用率与周期末燃烧率预测 |
| POST | `/quota-guardrails/budgets` | 创建多作用域 AI 预算护栏规则（仅 ADMIN，写审计日志） |
| DELETE | `/quota-guardrails/budgets/{id}` | 删除 AI 预算护栏规则（仅 ADMIN，写审计日志） |
| PATCH | `/quota-guardrails/budgets/{id}` | 更新或启停 AI 预算护栏规则（仅 ADMIN，写审计日志） |
| POST | `/quota-guardrails/evaluate` | 对拟发起请求执行跨作用域实时预算护栏预检，按最严优先序返回放行/告警/降级/审批/阻断决策 |
| GET | `/registry/npm/packages` | - |
| GET | `/registry/pypi/packages` | - |
| POST | `/registry/pypi/upload` | - |
| POST | `/retention/closures` | 启动一次受控数据导出/销毁操作（仅 ADMIN，按 idempotencyKey 幂等） |
| GET | `/retention/closures/{id}` | 读取受控数据导出/销毁操作状态（仅 ADMIN） |
| POST | `/retention/closures/{id}/advance` | 幂等推进一步受控导出/销毁检查点（仅 ADMIN） |
| GET | `/retention/holds` | 列出全部法律保留单（仅 ADMIN） |
| POST | `/retention/holds` | 新建法律保留单（仅 ADMIN） |
| POST | `/retention/holds/{id}/release` | 解除法律保留单：active → released（仅 ADMIN） |
| GET | `/retention/policies` | 列出全部数据保留策略（仅 ADMIN） |
| PUT | `/retention/policies/{dataClass}` | 新建或更新指定数据类的保留策略（仅 ADMIN） |
| POST | `/retention/sweep` | 立即按保留策略分批扫描并清理过期数据（仅 ADMIN） |
| GET | `/roundtables` | List visible technical roundtable decision rooms |
| POST | `/roundtables` | Create a new multi-digital-employee roundtable room |
| GET | `/roundtables/{id}` | Get roundtable detail with participants, dispatch telemetry, turns, and minutes |
| POST | `/roundtables/{id}/archive` | Archive a roundtable room (ADMIN or creator) |
| POST | `/roundtables/{id}/conclude` | Conclude roundtable and persist deterministic Decision Minutes |
| POST | `/roundtables/{id}/conclusions/{conclusionId}/action-items/{itemId}/delegate` | Convert a concluded roundtable action item into a pending delegation (idempotent) |
| POST | `/roundtables/{id}/employee-messages` | Post a digital employee group message (recipients-required) |
| POST | `/roundtables/{id}/messages` | Post a human prompt and dispatch targeted digital employee turns |
| GET | `/roundtables/{id}/minutes` | Read persisted Decision Minutes or synthesize a live scrubbed preview |
| PATCH | `/roundtables/{id}/participants/{employeeId}` | Update a roundtable seat's listening / notification level |
| POST | `/roundtables/{id}/recipients/preview` | Read-only recipient preview for a prospective roundtable message |
| GET | `/run-presets` | 列出当前用户可见的运行预设（团队共享 + 本人私有） |
| POST | `/run-presets` | 保存运行预设（私有或团队共享） |
| DELETE | `/run-presets/{id}` | 删除预设（仅属主或管理员） |
| GET | `/run-presets/{id}` | 读取预设详情 |
| PATCH | `/run-presets/{id}` | 更新预设（仅属主或管理员） |
| POST | `/run-presets/{id}/run` | 用已保存预设触发一次真实工单 / 任务 |
| POST | `/run-presets/run` | 用临时参数模式一次性触发（不落库预设） |
| GET | `/run-presets/schedules` | 列出当前用户可见预设下的定时计划 |
| POST | `/run-presets/schedules` | 为某条预设新建定时计划 |
| DELETE | `/run-presets/schedules/{id}` | 删除定时计划（仅属主或管理员） |
| PATCH | `/run-presets/schedules/{id}` | 更新定时计划的 cron 或启停状态（仅属主或管理员） |
| POST | `/run-presets/schedules/{id}/toggle` | 翻转定时计划启停状态（仅属主或管理员） |
| GET | `/run-presets/schema-template` | 按目标扫描占位符生成初始参数模式（一键带出表单） |
| GET | `/runbook-packs` | 查询内置企业级与组织自定义 Runbook Pack 列表（含安装统计） |
| POST | `/runbook-packs/{slug}/install` | 安全一键安装指定 Runbook Pack（所有 SOP 强制 draft、触发器保持 disabled、持久化安装记录并写审计，仅 ADMIN） |
| POST | `/runbook-packs/{slug}/preflight` | 对指定 Runbook Pack 执行零写库预检（兼容性、能力与权限面风险、环境变量清单与 SOP slug 冲突预览） |
| POST | `/runbook-packs/custom` | 注册组织自定义签名 Runbook Pack（acf-runbook-pack/1，校验 SHA-256 与原型污染防护，仅 ADMIN） |
| GET | `/runbook-packs/installs` | 查询 Runbook Pack 安装历史与已创建资源快照 |
| GET | `/runs/{runId}/overview` | 聚合一次 agent_run 的会话 / 工具调用计数 / 工作项 / 产物 / 成本，各分段独立降级 |
| GET | `/runtime-ops/banners` | 列出全部工作区广播公告（仅管理员） |
| POST | `/runtime-ops/banners` | 创建工作区定时广播公告（仅管理员） |
| DELETE | `/runtime-ops/banners/{id}` | 删除工作区广播公告（仅管理员） |
| PATCH | `/runtime-ops/banners/{id}` | 更新工作区广播公告（仅管理员） |
| GET | `/runtime-ops/banners/active` | 获取当前角色生效的工作区广播公告 |
| GET | `/runtime-ops/event-loop` | 获取实时事件循环卡顿监控与运行时遥测（仅管理员） |
| POST | `/runtime-ops/event-loop/reset` | 重置事件循环延迟直方图与卡顿计数窗口（仅管理员） |
| POST | `/runtime-ops/storage-cleanup` | 对受控临时与缓存目录执行选择性清理（仅管理员） |
| GET | `/runtime-ops/storage-footprint` | 扫描受控临时与缓存目录存储占用（仅管理员） |
| GET | `/runtime-ops/traffic-lanes/inflight` | 获取当前在途请求清单（最慢/最早优先，仅管理员） |
| POST | `/runtime-ops/traffic-lanes/snapshot` | 立即抓取一份脱敏在途挂起诊断快照并写入环形缓冲区（仅管理员） |
| GET | `/runtime-ops/traffic-lanes/snapshots` | 查看环形缓冲区中已抓取的挂起诊断快照列表（仅管理员） |
| GET | `/runtime-ops/traffic-lanes/status` | 获取流量隔离通道实时并发、利用率与削峰统计（仅管理员） |
| GET | `/sandbox-policies` | 分页查询沙箱姿态策略列表（ADMIN） |
| POST | `/sandbox-policies` | 创建沙箱姿态策略（ADMIN） |
| DELETE | `/sandbox-policies/{id}` | 删除沙箱姿态策略（ADMIN） |
| GET | `/sandbox-policies/{id}` | 读取单条沙箱姿态策略详情（ADMIN） |
| PATCH | `/sandbox-policies/{id}` | 更新沙箱姿态策略（ADMIN） |
| GET | `/sandbox-policies/audit-events` | 分页查询沙箱拦截与生效审计流水（含汇总计数，ADMIN） |
| POST | `/sandbox-policies/audit-events` | 上报执行器沙箱拦截/越界/生效审计事件（执行器令牌或管理员 JWT） |
| POST | `/sandbox-policies/resolve` | 预览项目 + 员工 + 能力组合下的最终合成沙箱策略（ADMIN） |
| GET | `/saved-views` | List caller's private saved views and visible team saved views |
| POST | `/saved-views` | Create a private or team saved filter view |
| DELETE | `/saved-views/{id}` | Delete a saved filter view (owner or ADMIN only) |
| PATCH | `/saved-views/{id}` | Update a saved filter view (owner or ADMIN only) |
| GET | `/saved-views/step-tags/search` | Search caller's tagged evidence steps across readable sessions |
| GET | `/saved-views/step-tags/sessions/{sessionId}` | List caller's evidence tags for a specific Agent session |
| PUT | `/saved-views/step-tags/sessions/{sessionId}/steps/{stepSeq}` | Upsert a step-level evidence tag on an Agent session step |
| DELETE | `/saved-views/step-tags/sessions/{sessionId}/steps/{stepSeq}/{tag}` | Delete caller's evidence tag from an Agent session step |
| GET | `/scheduler/cron-governance/fleet-clashes` | 扫描全集群启用态 Cron 的整点/半点惊群峰值与错峰削峰建议 |
| POST | `/scheduler/cron-governance/simulate` | 推演 Cron 确定性错峰与 activeHours 活跃窗口下的未来触发时刻 |
| POST | `/scheduler/dependency-dag/blast-radius` | 模拟指定节点变更或失效后的级联爆炸半径与有序缓解清单 |
| GET | `/scheduler/dependency-dag/graph` | 构建全自动化依赖与触发拓扑图，并检测环路（Tarjan SCC）、孤立/死触发器与单点故障（SPOF） |
| GET | `/scim/admin/tokens` | 列出 SCIM 令牌（仅 ADMIN，不返回摘要与明文） |
| POST | `/scim/admin/tokens` | 生成新 SCIM 令牌（明文仅创建响应返回一次） |
| POST | `/scim/admin/tokens/{id}/revoke` | 吊销 SCIM 令牌（软禁用 enabled=false） |
| GET | `/scim/admin/tokens/status` | 查询 SCIM 同步状态概览（仅 ADMIN） |
| GET | `/scim/v2/Groups` | 按 filter 分页查询 SCIM 组 |
| POST | `/scim/v2/Groups` | 创建或同步 SCIM 组 |
| DELETE | `/scim/v2/Groups/{id}` | 删除 SCIM 组 |
| GET | `/scim/v2/Groups/{id}` | 按 ID 获取 SCIM 组 |
| PATCH | `/scim/v2/Groups/{id}` | PATCH 更新 SCIM 组名称与成员 |
| GET | `/scim/v2/ServiceProviderConfig` | 获取 SCIM 2.0 服务提供方配置 |
| GET | `/scim/v2/Users` | 按 filter 分页查询 SCIM 用户 |
| POST | `/scim/v2/Users` | 预置 SCIM 用户并写入外部身份 |
| GET | `/scim/v2/Users/{id}` | 按内部 ID 获取 SCIM 用户 |
| PATCH | `/scim/v2/Users/{id}` | PATCH 更新 SCIM 用户（支持 replace active / displayName / externalId） |
| GET | `/search` | 全局搜索（任务 / SOP / 员工 / 知识库 / 会话 / 技能 / 项目） |
| GET | `/search/faceted` | 企业级统一分面搜索（会话 / 知识库 / SOP / 任务 / 数字员工 / 产物） |
| GET | `/search/facets` | 获取分面搜索语法目录（自动补全提示） |
| GET | `/search/suggest` | 轻量标题建议（只查任务 / SOP / 员工 / 知识库） |
| POST | `/shift-handover/generate` | 一键生成企业自动化运维值班交接单 |
| GET | `/shift-roster/coverage` | Evaluate 7x24 shift coverage matrix, gap radar & duty load |
| GET | `/shift-roster/handoff-briefs` | List recent shift handoff briefings |
| POST | `/shift-roster/handoff-briefs/generate` | Generate a digital employee shift handoff briefing |
| GET | `/shift-roster/shifts` | List digital employee 24x7 shift schedules |
| POST | `/shift-roster/shifts` | Create a digital employee shift schedule (ADMIN) |
| DELETE | `/shift-roster/shifts/{id}` | Delete a digital employee shift schedule (ADMIN) |
| PATCH | `/shift-roster/shifts/{id}` | Update a digital employee shift schedule (ADMIN) |
| GET | `/skill-recommend/recommendations` | 团队技能推荐（同项目成员的高评分 / 高收藏 / 在装技能） |
| GET | `/skill-recommend/upgrades` | 我已安装但有新版本的技能列表 |
| POST | `/skill-recommend/upgrades/check` | 立即检查并向有新版本的订阅者投递升级提醒（去重） |
| GET | `/sop` | SOP 列表（可按 status 过滤） |
| POST | `/sop` | 起草 SOP（draft 态；slug 重复则覆盖草稿） |
| GET | `/sop-recipes` | List built-in and visible custom operational pipeline recipes |
| POST | `/sop-recipes` | Create a custom operational pipeline recipe template |
| DELETE | `/sop-recipes/{id}` | Delete a custom recipe template |
| PATCH | `/sop-recipes/{id}` | Update a custom recipe template (increments version) |
| GET | `/sop-recipes/{idOrSlug}` | Get a single operational pipeline recipe by UUID or slug |
| POST | `/sop-recipes/{idOrSlug}/dry-run` | Zero-write parameter validation, rendered step graph & risk gate preview |
| POST | `/sop-recipes/{idOrSlug}/instantiate-draft` | Materialize a ready-to-save SOP draft payload from a recipe |
| POST | `/sop-step-debug/{sopId}/debug-step` | 隔离单步干跑调试（强制 dryRunTools=true，零生产变更） |
| GET | `/sop-step-debug/{sopId}/schema` | 提取已保存 SOP 的类型化启动表单参数 Schema、步骤与审批闸门 |
| POST | `/sop-step-debug/validate-markdown` | SOP 参数化发布前静态校验与 Schema 自动提取（零写库） |
| GET | `/sop/{id}` | SOP 详情 |
| PATCH | `/sop/{id}` | 编辑工作副本（published 态也可编辑——真身在不可变版本快照） |
| POST | `/sop/{id}/assign` | 指派给执行器（executorId 或 executorAddress 二选一） |
| GET | `/sop/{id}/assignments` | 指派记录（兼容旧裸数组；可选分页 + 响应头） |
| POST | `/sop/{id}/assignments/cancel` | 取消该 SOP 下所有未结束的指派（归档前置动作） |
| GET | `/sop/{id}/assignments/page` | 指派记录分页（带 hasMore/total 的信封） |
| POST | `/sop/{id}/deprecate` | 归档 SOP（停止派新单，保留全部历史） |
| POST | `/sop/{id}/publish` | 发布（严格校验 + 不可变版本快照 + contentHash） |
| POST | `/sop/{id}/restore` | 恢复已归档的 SOP |
| GET | `/sop/{id}/versions` | 版本历史（不可变快照列表） |
| GET | `/sop/assignable-executors` | 当前租约内可接 SOP 指派的执行器（agent:sop） |
| GET | `/sop/assignments/{assignmentId}` | 指派详情（含澄清对话全量） |
| POST | `/sop/assignments/{assignmentId}/cancel` | 取消单条未结束的指派（支持 assigned/in_progress/blocked/stalled） |
| POST | `/sop/assignments/{assignmentId}/clarifications/{clarificationId}/reply` | 人工回复一条澄清（升级转人工后的答复入口） |
| GET | `/sop/assignments/{assignmentId}/media` | 指派的媒体清单 |
| GET | `/sop/assignments/lagging` | 列出超过 N 小时未推进的 blocked 指派（含总数、截断与降级标记；不改状态机） |
| GET | `/sop/by-slug/{slug}` | SOP 详情（按 slug） |
| GET | `/sop/clarifications/pending` | 列出跨 SOP、待人工答复的升级澄清（含总数、截断与降级标记） |
| GET | `/sop/media/{mediaId}` | 下载执行器回传的媒体（截图/录屏） |
| POST | `/sop/validate` | 声明式 SOP 干跑静态校验（零写库） |
| GET | `/sops/{sopId}/diff` | 对比指定 SOP 的任意两个版本并输出安全变更审计报告 |
| POST | `/sops/diff-preview` | SOP 草稿实时结构化对比与安全变更审计（零落库） |
| GET | `/source-investigations` | List external issue/alert investigation runs (project/creator scoped for non-ADMIN) |
| POST | `/source-investigations` | Create and bind an external issue/alert investigation run with initial startFacts |
| GET | `/source-investigations/{id}` | Get investigation run detail including append-only governed writeback logs |
| POST | `/source-investigations/{id}/reconcile` | Reconcile current external ticket/alert facts against startFacts and pause on mid-run drift |
| POST | `/source-investigations/{id}/resume` | Resume a drift-paused investigation by refreshing startFacts from latestFacts |
| POST | `/source-investigations/{id}/writeback/execute` | SSRF-validate targetUrl, execute governed writeback, append writeback log, and transition status (ADMIN only) |
| POST | `/source-investigations/{id}/writeback/preview` | Generate a zero-external-call secret-redacted writeback preview with SHA-256 digest and secret warnings |
| GET | `/task-templates` | 列出任务模板（官方 + 自定义） |
| POST | `/task-templates` | 创建自定义任务模板 |
| DELETE | `/task-templates/{id}` | 删除自定义任务模板 |
| GET | `/task-templates/{id}` | 获取单个任务模板 |
| PATCH | `/task-templates/{id}` | 编辑自定义任务模板 |
| POST | `/task-templates/{id}/instantiate` | 从模板创建可运行任务（一键克隆） |
| POST | `/task-templates/import` | 导入任务模板清单（manifest.json / registry 条目） |
| GET | `/tasks` | 列出任务 |
| POST | `/tasks` | 创建任务 |
| POST | `/tasks-batch/delete` | 批量删除任务（已废弃） |
| POST | `/tasks-batch/pause` | 批量暂停任务（已废弃） |
| POST | `/tasks-batch/resume` | 批量恢复任务（已废弃） |
| POST | `/tasks-batch/trigger` | 批量触发任务（已废弃） |
| DELETE | `/tasks/{id}` | 删除任务 |
| GET | `/tasks/{id}` | 任务详情 |
| PATCH | `/tasks/{id}` | 更新任务 |
| GET | `/tasks/{id}/executions` | 执行记录 |
| GET | `/tasks/{id}/executions/{execId}` | 执行详情 |
| POST | `/tasks/{id}/executions/{execId}/analyze` | AI 分析执行 |
| POST | `/tasks/{id}/executions/{execId}/kill` | 取消执行 |
| GET | `/tasks/{id}/executions/{execId}/logs` | 执行日志 |
| GET | `/tasks/{id}/executions/{execId}/logs/stream` | 执行日志 SSE 流 |
| GET | `/tasks/{id}/executions/{execId}/report` | 执行报告 + 时间线 |
| POST | `/tasks/{id}/executions/{execId}/retry` | 改派重试（仅本次执行） |
| GET | `/tasks/{id}/export` | 将任务定义导出为可下载的 JSON 文件 |
| PUT | `/tasks/{id}/glue` | 更新 GLUE 脚本 |
| POST | `/tasks/{id}/pause` | 暂停任务 |
| POST | `/tasks/{id}/resume` | 恢复任务 |
| POST | `/tasks/{id}/rollback` | Git 回滚（按 commit SHA） |
| GET | `/tasks/{id}/stats` | 任务执行统计 |
| POST | `/tasks/{id}/suggest-schedule` | AI 调度建议 |
| POST | `/tasks/{id}/trigger` | 手动触发 |
| GET | `/tasks/{id}/versions` | 版本列表 |
| POST | `/tasks/{id}/versions/{versionId}/rollback` | 版本回滚（按任务配置快照） |
| GET | `/tasks/{id}/versions/{versionId1}/compare/{versionId2}` | 版本差异 |
| GET | `/tasks/{id}/webhook` | 获取任务 Webhook 状态 |
| POST | `/tasks/{id}/webhook/disable` | 停用任务 Webhook |
| POST | `/tasks/{id}/webhook/enable` | 启用任务 Webhook |
| POST | `/tasks/{id}/webhook/rotate` | 轮换任务 Webhook 密钥 |
| GET | `/tasks/{taskId}/executions/{execId}/triage` | 获取执行异常智能归因与修复建议 |
| POST | `/tasks/{taskId}/executions/{execId}/triage/launch-employee` | 一键联动数字员工发起排障会话 |
| GET | `/tasks/{taskId}/executions/{executionId}/compare-last-success` | 一键对比同任务最近一次成功执行基线 |
| POST | `/tasks/batch/delete` | 批量删除任务 |
| POST | `/tasks/batch/pause` | 批量暂停任务 |
| POST | `/tasks/batch/resume` | 批量恢复任务 |
| POST | `/tasks/batch/trigger` | 批量触发任务 |
| POST | `/tasks/dag/trigger-roots` | 按 DAG 只触发根节点 |
| GET | `/tasks/executions/{execId}` | 执行详情（按执行 ID） |
| GET | `/tasks/executions/{execId}/artifacts` | 列出执行产物（manifest，按归属收窄） |
| GET | `/tasks/executions/{execId}/artifacts/{name}` | 下载单个执行产物（流式，按归属收窄） |
| GET | `/tasks/executions/{execId}/artifacts/{name}/preview` | 有界预览单个执行产物（文本 UTF-8 / 图片与二进制仅元数据） |
| GET | `/tasks/executions/{execId}/logs` | 执行日志（按执行 ID） |
| GET | `/tasks/executions/all` | 全局执行记录 |
| GET | `/tasks/executions/compare` | 对比两次任务执行（参数、元信息、归一化日志 Diff 与根因线索） |
| GET | `/tasks/executions/export` | 导出执行记录为 CSV（流式，仅管理员） |
| POST | `/tasks/import` | 导入任务定义（JSON 导出载荷） |
| GET | `/tasks/reliability/flakiness` | 获取定时任务抖动/脆弱度评分与执行器偏斜诊断报告 |
| GET | `/tasks/schedule-advisor/heatmap` | 获取定时任务未来并发热力图与智能错峰建议 |
| GET | `/tasks/scheduler/stats` | 调度器状态 |
| GET | `/user-credentials/{id}/impact` | 凭据轮换/撤销影响面预检（数字员工环境变量绑定、生效授权、外部 MCP 服务器） |
| GET | `/user-credentials/expiring` | 临期凭据与授权预警清单（支持 withinDays，默认 14 天） |
| POST | `/user-credentials/grants/{grantId}/revoke-by-id` | 按 grantId 快捷撤销凭据授权（校验凭据属主或 ADMIN，写审计，幂等） |
| GET | `/user-credentials/ledger` | 凭据授权台账（按员工/状态/临期/关键字筛选 + 全局摘要指标） |
| GET | `/user-notifications` | 我的站内通知收件箱（createdAt 倒序分页） |
| POST | `/user-notifications/{id}/read` | 单条标记已读（仅本人，幂等） |
| POST | `/user-notifications/read-all` | 我的通知全部标记已读（仅本人，幂等） |
| GET | `/user-notifications/unread-count` | 我的未读通知数 |
| GET | `/users` | 获取用户列表 |
| POST | `/users` | 创建用户 |
| DELETE | `/users/{id}` | 删除用户 |
| GET | `/users/{id}` | 获取用户详情 |
| PATCH | `/users/{id}` | 更新用户 |
| GET | `/users/{id}/local-file-access` | 查看用户的本地文件访问授权（设备凭据指纹前缀、过期时间、关联员工/会话） |
| POST | `/users/{id}/offboard` | 离职处理（停用账号、撤销员工授权、个人节点脱管、关闭线程） |
| GET | `/users/{id}/offboarding-reports` | 查询某用户最近的离职资产回收交接报告（最近 20 条，倒序） |
| POST | `/users/import` | 批量导入用户 |
| POST | `/v1/chat/completions` | OpenAI 兼容聊天补全（非流式 / SSE 流式） |
| POST | `/v1/embeddings` | OpenAI 兼容文本向量（/v1/embeddings 透传） |
| POST | `/v1/messages` | Anthropic /v1/messages compatible multi-protocol gateway endpoint |
| GET | `/v1/models` | 列出网关允许的模型与稳定别名（按 Key 白名单过滤） |
| POST | `/v1/responses` | OpenAI /v1/responses compatible gateway endpoint (non-stream / SSE) |
| POST | `/webhook-outbox/circuits/{endpointKey}/reset` | Manually close a tripped webhook endpoint circuit breaker (ADMIN only) |
| GET | `/webhook-outbox/deliveries` | List outbound webhook outbox deliveries / DLQ with sanitized previews (ADMIN only) |
| POST | `/webhook-outbox/deliveries/{id}/replay` | Re-arm a dead_letter or circuit_open webhook delivery back to pending (ADMIN only) |
| POST | `/webhook-outbox/deliveries/bulk-replay` | Bulk-replay up to 50 dead_letter deliveries matching optional endpointKey / eventType (ADMIN only) |
| POST | `/webhook-outbox/enqueue` | SSRF-validate and enqueue an outbound webhook delivery into the reliability outbox (ADMIN only) |
| GET | `/webhook-outbox/slo` | Query outbound webhook delivery SLO KPIs (24h/7d) and per-endpoint circuit breaker health (ADMIN only) |
| POST | `/webhooks/tasks/{taskId}` | 通过入站 Webhook 触发任务 |
| GET | `/workbench-pins` | 查询当前用户的置顶快捷入口（按排序序号升序） |
| POST | `/workbench-pins` | 新增置顶快捷入口（任务 / 任务模板 / 站内页面） |
| DELETE | `/workbench-pins/{id}` | 取消置顶快捷入口 |
| PUT | `/workbench-pins/order` | 批量重排置顶快捷入口 |
| POST | `/workbench/chat-sessions` | 发起工作台对话会话（prompt-first，无需先提交 SOP） |
| POST | `/workbench/commit` | 确认方案卡并落成 SOP 草稿（N7 留痕 hash 校验；只 draft，不自动发布） |
| POST | `/workbench/mentions/resolve` | 将最多 5 条业务实体引用解析为脱敏、有界的 `<referenced_context>` 摘要块 |
| GET | `/workbench/mentions/search` | 检索工作台可 `@` 引用的业务实体（任务/执行/知识库/预设/数字员工） |
| POST | `/workbench/part/project` | N10：按服务端 Part 与会话归属投影可见面（大字段仅在可见时从 blob 读回） |
| POST | `/workbench/preview` | 最小方案卡预览 + 确定性校验（N7 反幻觉闸门；不调用 LLM、不落 SOP） |
| POST | `/workbench/release-approvals/{approvalKey}/retry` | ADR-045：主管批准后发布失败的一键重试（仅 consume 前失败） |
| POST | `/workbench/release-approvals/request` | R92：审批发起失败后由 ADMIN 重新发起审批单（不发布） |
| POST | `/workbench/rewind` | N18：作废旧代在途异步写入与通知并留审计（代际只读服务端注册表，不信任客户端） |
| GET | `/workbench/sessions` | 列出当前用户创建的工作台会话 |
| POST | `/workbench/sessions` | 运行我的 SOP 草稿：创建限权 Agent 会话并入 agent-jobs 队列 |
| GET | `/workbench/sessions/{id}` | 读取工作台会话进度（仅创建者或管理员） |
| POST | `/workbench/sessions/{id}/approvals/{approvalKey}/decide` | 处置工作台会话的审批单 |
| POST | `/workbench/sessions/{id}/cancel` | 请求中止工作台会话 |
| POST | `/workbench/sessions/{id}/convert-to-sop` | 把工作台会话转写为 SOP 草稿（不发布） |
| POST | `/workbench/sessions/{id}/messages` | 向工作台会话追加用户消息并恢复执行 |
| GET | `/workbench/sessions/{id}/stream` | 工作台会话事件时间线 SSE 流 |

<!-- API-APPENDIX:END -->
