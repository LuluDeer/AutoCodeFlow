# app-authorizations 模块 — 应用授权（授权码 + PKCE + 同意面 + 不透明令牌）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/app-authorizations

## 职责

R39 / AUTHZ-P0-2（`docs/plan/r38/gap-app-authorization.md`）：让**用户本人**决定「这个接入客户端
可以以我的名义做哪几件具体的事」，并把这句话变成可撤销的长期事实。

P0-1 的 `app-clients` 只回答「有哪些外部系统注册过」；本模块回答另外两个问题：**用户同意了什么**、
**怎么单独撤掉其中一条同意**。

## 三组端点、两种鉴权面

| 端点 | 鉴权 | 谁调用 |
|---|---|---|
| `GET /api/oauth/authorize` | JWT | 同意页读面（应用名 + 中文可解释范围 + 风险提示） |
| `POST /api/oauth/authorize` | JWT | 用户点「允许 / 拒绝」 |
| `POST /api/oauth/token` | `@Public()` + service 内校验 client_id/secret | 第三方服务端换令牌 |
| `POST /api/oauth/revoke` | `@Public()` + 同上 | 第三方服务端撤销 |
| `GET /api/me/authorizations` | JWT | 「我在授权谁」 |
| `DELETE /api/me/authorizations/:id` | JWT | 撤销我对某个应用的授权 |

`/api/me/authorizations` 同时登记在 `common/guards/jwt-auth.guard.ts` 的 `JWT_ONLY_API_KEY_PATHS`：
授权关系与凭据一样属于**账号本体**，`acf_` 凭据不该具备（控制器另有逐请求显式拒，属于纵深防御）。

## scope 词表是封闭的

6 个词（`app-scope.util.ts` 的 `APP_SCOPE_LABELS`）都是「这个应用能对我做的一件具体事」：

`task:read` · `task:trigger` · `execution:read` · `capability:read` · `a2a:task:create` · `a2a:task:read`

未注册词、空集、非数组 ⇒ **整请求拒**（`OAUTH_SCOPE_DENIED`）。不做「认识的收下、不认识的忽略」：
那会让用户点的范围与服务端实际授予的范围**静默不一致**，而两者以同一份 scope 字面量为凭据，事后无法复盘。
库层还有 `cardinality(scopes) > 0` 的 CHECK —— 零范围的同意行在审计上等于一张空白授权书。

## 令牌为什么不是 JWT

访问令牌是**不透明串**（`aca_` 前缀），服务端只存 `sha256`：

- 撤销即时生效（JWT 在 TTL 内撤不掉，只能靠黑名单）；
- 有效 900 秒、**不发 refresh token** —— 需要更久就让用户重新同意，避免把「同意的有效期」悄悄延长；
- 令牌里不带任何用户属性，泄漏一个令牌不泄漏身份画像。

## 存储

| 表 | 内容 |
|---|---|
| `app_authorizations` | 一行 = 「用户 U 同意客户端 C 以 U 的名义做 scopes 里的事」，含 `fingerprint`（排序后 scopes 的 sha256）与 `revokedAt` 终态 |
| `app_authorization_codes` | 一次性授权码，只存 sha256；`consumedAt` 做条件消费（命中 0 行即 `invalid_grant`） |

迁移：`1790000000254-CreateAppAuthorizations`。

## 校验顺序（`/oauth/token`）

client 凭据 → 码存在且属于该客户端 → 条件消费（`consumedAt IS NULL`）→ 未过期 → `redirect_uri`
逐字节相等 → PKCE S256 → 同意行未撤销。

四类失败（不存在 / 已用 / 过期 / 校验不匹配）**共用** `OAUTH_INVALID_GRANT`：区分它们等于告诉攻击者
「你的码是真的、只是过期了」，那正是重放窗口的探测手段。

## 不回跳原则

任何校验失败只回 JSON 错误体，**不 302 回 redirect_uri**。OAuth 面上「校验失败就回跳」是开放重定向的
经典入口——地址一旦没通过逐字节比对，回跳就是把错误细节送到攻击者控制的地址。

## 错误码

`OAUTH_SCOPE_DENIED`（400）· `OAUTH_PKCE_REQUIRED`（400）· `OAUTH_REDIRECT_URI_MISMATCH`（400）·
`OAUTH_UNSUPPORTED_RESPONSE_TYPE`（400）· `OAUTH_CLIENT_UNAUTHORIZED`（401）· `OAUTH_INVALID_GRANT`（400）·
`OAUTH_AUTHORIZATION_REVOKED`（409）· `OAUTH_AUTHORIZATION_NOT_FOUND`（404）

## 审计

`authorization.grant` · `authorization.deny` · `authorization.revoke` · `authorization.token.issue`
（resource `app_authorization`；detail 只记 id、scope 词与原因类别，**不落令牌值**）。

## 前端

`apps/admin-web/src/pages/app-authorizations/`：`/oauth/authorize` 同意页 + `/me/authorizations` 我的授权。

