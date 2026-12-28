# 认证与信任链全景

> 所属: docs/atlas/04-flows · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src/common/guards/jwt-auth.guard.ts、apps/admin-api/src/modules/auth、apps/admin-api/src/modules/api-keys、apps/admin-api/src/modules/user-credentials、apps/admin-api/src/modules/app-authorizations、apps/admin-api/src/modules/scim、apps/admin-api/src/modules/permission-rules、apps/admin-api/src/modules/sandbox-policy、apps/admin-api/src/modules/guardrails、apps/admin-api/src/modules/llm-gateway/masking、apps/admin-api/src/modules/a2a/a2a-auth.util.ts

## 凭据矩阵（谁在调谁，用什么凭证）

```text
 ┌───────────────┬───────────────────────────────┬──────────────────────────────────────────┐
 │ 调用方         │ 凭证                           │ 校验锚点                                  │
 ├───────────────┼───────────────────────────────┼──────────────────────────────────────────┤
 │ 用户/浏览器    │ JWT access token（15m）         │ jwt.strategy.ts（type==="access" 强制）    │
 │               │ + refresh token（30d，jti 落库） │ auth.service.generateTokens              │
 │ CI/脚本/外部   │ API Key "acf_..."              │ jwt-auth.guard.ts 前缀分派 +              │
 │ Agent（A2A）  │ （三档 scope + 扩展词 +         │ api-key-auth.helper.ts sha256 查表 +      │
 │               │  principalKind/agentRef）      │ a2a-auth.guard.ts（A2A 能力词）           │
 │ 第三方 OAuth   │ 不透明令牌 "aca_..."            │ app-authorizations（PKCE S256 授权码换取， │
 │ 授权应用       │ （非平台 JWT，仅存 sha256）     │ 形态闸优先于 DB 查询，撤销即刻失效）        │
 │ 企业 IdP 目录  │ SCIM 2.0 Bearer Token          │ scim-v2.controller.ts + scim-admin        │
 │ 执行器(机器)   │ 共享 token EXECUTOR_SECRET      │ verify-executor-token.util.ts            │
 │               │ per-executor token（bcrypt 持久）│ executor.service.ts validateTokenByAddress│
 │ 任务子进程     │ AUTOFLOW_CALLBACK_TOKEN         │ execution-callback-token.util.ts         │
 │               │ （v1.<id>.<exp>.<hmac>，一次性） │ （无 DB 往返的无状态验签）                 │
 │ 外部订阅/回调  │ HMAC-SHA256 签名头              │ event-subscription.util.ts /             │
 │               │ （事件订阅 / A2A / IM 卡片）    │ a2a-callback.service.ts / approval-im     │
 └───────────────┴───────────────────────────────┴──────────────────────────────────────────┘
```

## 用户 JWT 双 token（`auth` 模块）

- access：`{sub, username, type:"access", sid:<jti>, ver:<sessionVersion>}`，密钥 `JWT_SECRET`，`JWT_EXPIRES_IN` 默认 15m；refresh：`{..., type:"refresh", jti:<uuid>}`，独立密钥 `JWT_REFRESH_SECRET`，30d 且逐 jti 落 `refresh_tokens` 表。
- 轮换 fail-closed：先 `UPDATE refresh_tokens SET revoked=true`（0 行 = 已吊销 → 401）再签发新对（`auth.service.ts` `refreshToken`）。
- 会话版本撤销：`users.sessionVersion` 在 logout / 改密时原子 `+1`，在途 access token 的 `ver` 失配立即 401。
- `JwtStrategy.validate` 强制 `type==="access"`——refresh token 冒充不了 access；SSE 路由允许 `?access_token=` 查询参数兜底（EventSource 无法带 Header）。
- 防爆破与 SSO：锁定检查 → 未知用户比对 `DUMMY_BCRYPT_HASH`（F-4 防时序枚举）→ 5 次失败锁 15 分钟（R10 过期清零防永久再锁）；TOTP 2FA 走 `/api/auth/totp/*`；企业 OIDC SSO 绑定 `users.oidcSub`。

## API Key 三档 scope 与 A2A 主体治理（`api-keys` / `a2a`）

- 三档：`readonly`（全 GET）/ `trigger`（readonly + 任务触发 POST）/ `manage`（非排除写全量）——`api-key.entity.ts` `ApiKeyScope`。
- 判定纯函数：`api-key-scope.util.ts` `scopeAllows` + `isTaskTriggerPath`（`tasks/<id>/trigger` 正则；batch trigger 显式白名单）；扩展域词表 `api_keys.scopes`（如 `task:trigger`、`a2a:task:create`、`a2a:task:read`、`a2a:task:cancel`）叠加在 legacy 三档之上，按最小权限放行。
- **A2A `principalKind` 与 `agentRef`**：`api_keys` 已支持 `principalKind`（`user` / `system` / `agent`）与 `agentRef`（仅 `principalKind=agent` 非空），由 `a2a-auth.util.ts` 解析并挂入 `A2aPrincipal` 贯穿审计与任务归因；权限边界仍服从属主授权交集，不会借 `agent` 身份越权。
- JWT-only 硬排除：`jwt-auth.guard.ts` `JWT_ONLY_API_KEY_PATHS = ["api-keys","auth","users","config"]`——泄露的 Key 永远碰不到凭据管理面与系统配置面。
- Key 形态：`acf_` 前缀；`keyHash = sha256(明文)` 唯一索引；`keyPrefix` 前 8 字符仅展示；明文只在创建响应出现一次；吊销是软删（`revokedAt`），审计留痕。

## 用户级加密凭据库、OAuth 应用授权与 SCIM 2.0

| 子系统 | 路由与落点 | 安全机制 |
|---|---|---|
| **用户级加密凭据库**（`user-credentials`） | `/api/me/credentials`（CRUD / `rotate` / `revoke` / `refresh` / `grants`）、`/api/user-credentials/{ledger,expiring,:id/impact}` | 为用户、项目、数字员工与 MCP 客户端统一托管第三方 API Key/OAuth 凭据。**强 fail-closed**：依赖 `SEC_SECRETS_KEY` 做 AES-256-GCM 静态加密，密钥未配置时直接返回 503 拒绝以明文落库；唯一解密出口 `resolveForSubject()` 校验有效 grant 与吊销态，读面永远只返掩码视图并记审计。 |
| **OAuth 应用授权**（`app-authorizations`） | `/api/oauth/{authorize,token,revoke}`、`/api/me/authorizations` | 实现标准 OAuth 2.0 Authorization Code + PKCE S256 授权流与个人授权撤回。签发 `aca_` 前缀**不透明访问令牌**（32 随机字节 base64url，库内仅存 SHA-256 哈希，非平台 JWT；形态闸在 DB 查询之前隔离 `aca_` / `acf_` / JWT），撤销即刻失效；刷新令牌有效期由 `OAUTH_REFRESH_TTL_DAYS` 控制（1–30 天，家族绝对寿命 30 天），离职停权（`user-offboarding.service.ts`）自动联动吊销。 |
| **SCIM 2.0 目录同步**（`scim`） | `/api/scim/v2/{ServiceProviderConfig,Users,Groups}`、`/api/scim/admin/tokens` | 面向企业 IdP（Okta / Entra ID 等）提供标准 SCIM 2.0 用户与群组生命周期同步；管理面独立签发与吊销 SCIM Bearer Token，支持入职建号、群组同步与离职即时停权。 |

## 运行时策略治理：权限规则、沙箱矩阵、内容护栏与 LLM 脱敏

| 治理层 | 模块与端点 | 核心安全不变量 |
|---|---|---|
| **声明式权限规则引擎**（`permission-rules`） | `apps/admin-api/src/modules/permission-rules`（`/api/permission-rules`，含 `/reorder`、`/test` 模拟器） | 支持按 `scope`、优先级、工具模式（`toolPattern`）、命令模式（`commandPattern`）、路径前缀（`pathPrefix`）与主机模式（`hostPattern`）配置 `allow / ask / deny` 规则；自动检测高优先级遮蔽冲突（`PermissionRuleConflictDto`），对试图 `allow` 不可覆盖高危命令的规则发出 `securityWarning` 并在运行时与模拟器**强制 DENY**。 |
| **沙箱策略矩阵**（`sandbox-policy`） | `apps/admin-api/src/modules/sandbox-policy`（`/api/sandbox-policies`） | 按作用域定义执行隔离档位（默认 `workspace_only` 等）与读写/网络边界；与执行器侧 `TASK_SANDBOX`（`docker-compose.secure.yml` 显式 opt-in `bwrap`）、`EXECUTOR_EGRESS_ALLOW_HOSTS` 出站白名单及 `check-sandbox-limit-order` 任务内存上限严格小于容器 `mem_limit` 守卫共同构成纵深隔离。 |
| **双向内容护栏与出站 DLP/SSRF 防火墙**（`guardrails`） | `apps/admin-api/src/modules/guardrails`（含 `egress-firewall`：`/presets`、`/inspect`、`/test-policy`） | 对 Agent 输入/输出执行规则级拦截、脱敏或告警并落命中账本；出站防火墙执行**拒绝优先**（deny-overrides-allow）域名策略，无条件拦截云元数据与私网 SSRF，并对请求头、查询串与正文（≤256 KiB）做线性 DLP 扫描，输出风险分、四档决策与脱敏预览，绝不回显明文密钥。 |
| **LLM 网关可逆脱敏**（`llm-gateway/masking`） | `apps/admin-api/src/modules/llm-gateway/masking`（`/api/ai/llm-gateway/masking-policy` 及 `/preview`） | 发往上游 LLM 前按分类规则、自定义词表与白名单将 PII/密钥替换为可逆占位符，收到上游响应后在网关内透明还原；支持 `/preview` 实时演练沙箱（零上游请求、零落库、零明文日志），策略变更计算 SHA-256 指纹并写审计。 |

## 机器间信任边界（执行器三段链）

```text
 引导(安装/注册)            常驻(心跳/领取)                 每执行(回调/产物)
 EXECUTOR_SECRET 共享token  per-executor token             v1 HMAC per-execution token
 ─────────────────▶ 注册 ─────────────────▶ 心跳/执行 ─────────────────▶ 任务子进程回调
 verifyExecutorToken       rotateToken → bcrypt tokenHash  AUTOFLOW_CALLBACK_TOKEN
 (timingSafeEqual)         validateTokenByAddress          HMAC(secret, "v1.<id>.<exp>")
                           60s 正缓存 F-5                   secret 候选三层（见回调篇）
```

- 共享 token 来源顺序：DB 轮转值（`system_configs` key `executor.sharedToken`）→ env `EXECUTOR_SECRET`（`verify-executor-token.util.ts` `getExecutorSharedToken`）——DB 轮换无需重启。
- 隔离原则：任务子进程只见一次性 `v1.` token，永不接触共享/per-executor token（SEC-01 env 白名单 `SECRET_ENV_DENYLIST` 恒剥离 `EXECUTOR_SHARED_TOKEN`/`EXECUTOR_SECRET`/`EXECUTION_CALLBACK_SECRET`）。
- 回调面纵深：per-address 校验 + 地址与执行行比对（`task.service.ts` `handleCallback`）+ 批内多执行器禁用共享 token 兜底（TASK-001）+ v1 token 绑定单一 executionId。
- 双向出站防伪：admin → 执行器走共享 token Bearer + `assertSafeExecutorUrl` SSRF 守卫（F-3）；admin → 事件订阅方 / A2A 回调方均走 HMAC-SHA256 签名与防 SSRF 校验（A2A 回调头 `X-ACF-Task-Id`/`X-ACF-Event`/`X-ACF-Timestamp`/`X-ACF-Signature`，私网默认拒绝，由 `A2A_CALLBACK_ALLOW_PRIVATE` 控制）。

## 敏感数据处理

| 主题 | 机制 | 锚点 |
|---|---|---|
| 任务 secrets / 凭据库静态加密 | `SEC_SECRETS_KEY`（32 字节 hex/base64）→ AES-256-GCM，密文 `enc:v1:` 前缀；任务 secrets 未配置时降级明文并 warn，**`user-credentials` 凭据库与 LLM 凭据池强 fail-closed 拒写** | `apps/admin-api/src/common/utils/secret-crypto.util.service.ts`（SEC-02） |
| 日志脱敏 | `buildContentDigest` 只留长度+前 80 字符并剥离 token/密钥样式串 | `apps/admin-api/src/modules/notification/notification.service.ts`（NOTIF-002） |
| 审计 append-only | DB 触发器（迁移 `1790000000006`）拒绝 UPDATE/DELETE；唯一放行点 = 180 天保留清理的事务内 GUC `app.bypass_audit_guard='on'` | `apps/admin-api/src/modules/audit/audit.service.ts`（SEC-10） |
| 凭据哈希存储 | 执行器 `tokenHash` bcrypt cost 12；API Key / `aca_` OAuth 令牌 / SCIM 令牌存 SHA-256；refresh token 存 jti 不存原文 | 各 entity/service |
| 注入防御 | register/heartbeat 均字段白名单（F-7/F-2），caller 永远写不了 `tokenHash/status/runningTaskCount` 等服务方列 | `apps/admin-api/src/modules/executor/executor.service.ts` 字段白名单段 |
| 限流分域 | 登录 20/min（`LOGIN_THROTTLE_LIMIT`）、auth 严格档 10/min（`AUTH_THROTTLE`）、回调 60/min（`THROTTLE_CALLBACK_LIMIT`）——分域矩阵 `apps/admin-api/src/config/throttle-profiles.ts` | `throttle-profiles.ts` |

## 失败分支与自愈

- **token 泄露**：共享 token 走 DB 轮转（system-config API，热生效）；单执行器走 `POST /api/executors/:id/rotate-token`（ADMIN）；执行器 401 后 30s 退避经 `/api/executors/token` 重签自愈——见 [executor-registration](executor-registration.md)。
- **JWT / OAuth 泄露**：`/api/auth/logout` 吊销该用户全部 refresh token 并递增 `sessionVersion` 使在途 access token 立即失效；`/api/me/authorizations/:id` 或 `/api/oauth/revoke` 即刻吊销 `aca_` 令牌；离职停权链路自动批量吊销 JWT、API Key、OAuth 授权与凭据 grant。
- **secrets key 轮换**：换 `SEC_SECRETS_KEY` 后旧密文按惰性策略在下一次更新时重加密；两把 key 期间读取需旧 key——操作前先备份数据。
- **审计绕过审计面**：任何路径的 UPDATE/DELETE 会被触发器拒绝（防篡改）；清理只能走 `cleanupOldAuditLogs` 的 bypass 事务（SEC-10）。

## 常见改动场景

- **新增公开路由**：`@Public()` 只跳过 `JwtAuthGuard`——机器面（register/heartbeat/callback/artifact/OAuth token/SCIM/IM 回调）必须保留各自的凭据或 HMAC 验签，勿裸奔。
- **新增 scope**：`ApiKeyScope`/`API_KEY_EXTRA_SCOPES` + `scopeAllows` 矩阵 + 迁移 + 前端展示；先读 `api-key.entity.ts` 头注的判定顺序。
- **新增外发 HTTP 调用**：必须复用 SSRF 守卫（私网默认拒绝、云元数据恒拒）与出站防火墙策略检查。
- **加新机器端点**：选凭证档位（共享引导 / per-executor / per-execution HMAC / 独立 scraper token 如 `METRICS_SCRAPER_TOKEN`、`EXECUTOR_METRICS_TOKEN`），对齐 `throttle-profiles.ts` 限流档位。

## 相关文档

- [auth 模块](../01-apps/admin-api/modules/auth.md) · [api-keys 模块](../01-apps/admin-api/modules/api-keys.md) · [executor 模块](../01-apps/admin-api/modules/executor.md) · [audit 模块](../01-apps/admin-api/modules/audit.md)
- [执行回调](execution-callback.md) · [执行器注册](executor-registration.md) · [审批流](approval-flow.md) · [A2A 协议](../05-interfaces/a2a-protocol.md)
- [audit-log 实体](../03-data/entities/audit-log.md) · [api-key 实体](../03-data/entities/api-key.md) · [refresh-token 实体](../03-data/entities/refresh-token.md)
