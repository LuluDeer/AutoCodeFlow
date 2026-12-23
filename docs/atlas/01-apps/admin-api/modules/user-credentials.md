# user-credentials 模块 — 用户级凭据库

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/user-credentials

## 职责

R39 / AUTHZ-P0-3：让用户把自己在**第三方服务**（jira / smtp / openai …）的凭据存进平台，
以便「以我的名义」的自动化在需要时取用。它解决的是最朴素也最危险的一件事：
**明文凭据不进配置文件、不进 prompt、不进日志**。

## 端点（全部 `@Controller("me")`，前缀 `/api/me/credentials`）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/me/credentials` | 新建（写入即加密，回显只有掩码） |
| GET | `/me/credentials` | 列出我的凭据（掩码 + 版本 / 刷新状态 / 到期 / 最近使用） |
| POST | `/me/credentials/:id/rotate` | 轮换（`version+1`、`refreshState` 回 `none`） |
| POST | `/me/credentials/:id/revoke` | 撤销（终态；审计写失败则请求失败） |
| POST | `/me/credentials/:id/grants` | 把凭据授给某个主体（逐项校验主机白名单） |
| DELETE | `/me/credentials/:id/grants/:grantId` | 收回一条授权 |

`me/credentials` 已登记进 `JWT_ONLY_API_KEY_PATHS`：控制器逐请求返回
`API_KEY_JWT_ONLY_SURFACE`，守卫层再拒一次。

## 加密与掩码

- 明文只在**写入**的那一次存在；落库前每个叶子变成 `enc:v1:` 信封（`SecretsCryptoModule`）；
- 读面**逐叶子**返回掩码串，永不回传明文或密文；键名保留（用户要能认出自己填了哪几项）；
- 同一 provider 下 `label` 唯一（重复 = 409），给人用的区分维度是「工作号 / 个人号」。

## 主机白名单

`grants.hostAllowlist` 是**逐主体**的（不是凭据级）：把凭据授给某员工/会话时，同时限定它只能用在哪些
主机（`host[:port]` 或 `http(s)://host[:port]`）。任一项不合格 ⇒ 整请求拒，不做「忽略坏项继续授」。

## 版本与终态

`version` 在轮换与撤销时各自 `+1`，派生票据据此失效；`revokedAt` 非空即终态，重复撤销幂等 204。
`refreshState` 为 `failed` 时**拒绝解密**，不降级用旧令牌——静默降级等于让一次刷新失败变成长期错误授权。

## 存储

| 表 | 内容 |
|---|---|
| `user_credentials` | 凭据行：provider / label / kind / payload（`enc:v1:` 信封）/ scopes / expiresAt / refreshState / version / revokedAt |
| `credential_grants` | 授权行：主体（user / employee / agent_session）+ 主机白名单 + 自身过期 + 撤销时刻 |

迁移：`1790000000255-CreateUserCredentials`。

## 服务导出给谁

`resolveForSubject` 是**唯一的解密入口**，模块 `exports: [UserCredentialsService]`。P0-4（凭据代理 /
派发注入）从这里取，不另 new 一个 service（那会绕过加密服务单例与 DI）。

## 错误码

`API_KEY_JWT_ONLY_SURFACE`（403：API Key 主体不得代持）· `RELATED_RESOURCE_NOT_FOUND`（404：不存在 /
非本人 / 已撤销**三者同形**，不暴露存在性）

## 审计

`credential.create` · `credential.rotate` · `credential.revoke` · `credential.grant` ·
`credential.grant.revoke`（resource `credential` / `user_credential`）。
撤销原因经 `sanitizeSecrets` 脱敏后才入库与写审计。

