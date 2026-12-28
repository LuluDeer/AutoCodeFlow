# app-clients 模块 — 接入客户端注册表（第三方接入方）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/app-clients

## 职责

P0-1（`docs/plan/r38/gap-app-authorization.md` §4.1）：给「**第三方接入方**」这个主体建模。
注册一个接入客户端 = 发一份 `client_id` + `client_secret`，并登记它**允许把授权投递到哪些回调地址**。
管理面回答两个问题：「有哪些外部系统在代表我们做事」「怎么单独停掉其中一个」。

**本切片只做注册表 + 精确回调白名单 + 撤销终态**。授权码流程、同意页、scope 词表、用户级凭据库、
凭据代理都不在这里（P0-2 ~ P0-4，需另行裁决）。

## 命名口径（容易错，先说）

「应用」在本仓有两个完全不同的东西：

| 名字 | 含义 | 代码 |
|---|---|---|
| `application` / 应用 | **被部署的业务应用**（有版本、部署、回滚） | [application.md](application.md)、`modules/application/` |
| `app_client` / **接入客户端** | **第三方接入方**（拿 client_id/secret 代表平台做事） | 本页、`modules/app-clients/` |

全链路统一用 `app_client` / `app_clients` / `/api/app-clients` / `appclient.*` 审计动作；
用户界面一律写「接入客户端」，不写「应用」（§4.3 P2-3 术语收口）。

## 目录结构与关键文件

```text
modules/app-clients/
├── app-clients.module.ts          接线（不需要 @Global——不参与任何守卫分支）
├── app-clients.controller.ts      @Controller("app-clients")，五个端点全部 ADMIN + JWT
├── app-clients.service.ts         注册/列表/详情/改白名单/撤销 + verifySecret + checkRedirect
├── app-client-secret.util.ts      client_secret 生成与常数时间比对（复用 api-keys 的 sha256）
├── app-client-redirect.util.ts    回调白名单的**纯判定**（规范化 + 精确匹配 + 活性闸）
├── dto/app-client-request.dto.ts  请求 DTO（只挡形状，语义判据在 util）
├── dto/app-client-response.dto.ts 视图/创建/分页/撤销回执契约
└── entities/app-client.entity.ts  AppClient 实体（app_clients 表）+ isAppClientUsable
```

## 凭证与存储

- 明文 = `acfcs_` + 64 位 hex（32 随机字节），**只在创建响应里出现一次**。
- 库里只存 `secretHash`（sha256 hex，复用 `api-key.util.hashApiKey`）与 `secretPrefix`（前 8 字符）。
- `clientId` = `acfc_` + 32 hex，**公开标识**（不是密钥），登录方/日志里可以出现。
- 为什么不用 `generateApiKey()` 直接生成：`acf_` 是全局 guard 的**分流标记**
  （`looksLikeApiKey()` 命中即按 API Key 查表），client_secret 若同前缀，误塞进
  `Authorization: Bearer` 会被当成 API Key 去查另一个表。故三个前缀互不为前缀关系
  （`acf_` 第 4 字符是下划线，`acfc_`/`acfcs_` 是 `c`）。

## 回调白名单：精确匹配（本模块的安全核心）

判据全在 `app-client-redirect.util.ts`（纯函数、可单测）：

1. **规范化检查**：只接受 `new URL(raw).href === raw` 的字符串。这一条同时挡掉
   `https://a.com/cb/../evil`（规范化后变 `/evil`）、大写主机、默认端口 `:443`、空路径。
2. **只接受 https**；拒绝通配 `*`、fragment、userinfo、超长、非字符串。
3. **匹配 = 逐字节相等**（`matchesRedirectUri`）。不前缀、不通配、不折叠大小写、不归一化
   —— `https://a.com/cb` 不匹配 `https://a.com/cb/`、不匹配 `https://sub.a.com/cb`。
4. **空集不构成授权**：空白名单恒不匹配（对齐 `capability-scope.gate.ts` 的同一纪律）。

> 方向性理由：回调地址是将来发放授权码的唯一出口，**匹配规则放宽 = 开放重定向 = 令牌分发**。

## 状态机与撤销（终态）

`active` → `revoked`。撤销后**四个入口立刻拒绝**（拒绝点写死在 service 头注）：

| 入口 | 行为 |
|---|---|
| `PATCH /app-clients/:id/redirect-uris` | 409 `APP_CLIENT_REVOKED`（先判活性，条件 UPDATE 的谓词也含 `status='active'`） |
| `decideRedirect()` | `{allowed:false, reason:"client_revoked"}`——**与白名单内容无关** |
| `verifySecret()` | 恒 `false`（即使哈希仍匹配） |
| 将来的授权码/刷新令牌入口 | 必须以上两条判据为前提，不允许「令牌已签发就继续可用」的旁路 |

库级双闸：`chk_app_clients_status`（值域）与 `chk_app_clients_revoked_pair`
（`status='revoked'` 与 `revokedAt IS NOT NULL` 必须同时成立）。**不提供恢复**：要重新接入就再注册一个。

## 路由（controller 前缀 `app-clients`，全部 `@Roles(ADMIN)`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/app-clients` | 分页列表（`page`/`pageSize` + `status`/`name` 过滤）；信封同 `paginate()` |
| POST | `/api/app-clients` | 注册；响应 = 视图字段扁平展开 + 一次性 `secret` |
| GET | `/api/app-clients/:id` | 详情 |
| PATCH | `/api/app-clients/:id/redirect-uris` | **整份替换**白名单（不是增量追加） |
| POST | `/api/app-clients/:id/revoke` | 撤销（幂等，终态） |

**JWT-only**：`app-clients` 已登记进 `JWT_ONLY_API_KEY_PATHS`（`common/guards/jwt-auth.guard.ts`），
任何 `acf_` 凭据打到这里直接 401，不必依赖「ApiKeyUser 没有 role 字段」这个巧合。

## 审计

三个动作（`docs/atlas/01-apps/admin-api/modules/audit.md` 的表格由守卫核对）：

- `appclient.create` —— detail 含 name/clientId/secretPrefix/ownerUserId/redirectUris；
- `appclient.update_redirect_uris` —— detail 含 before/after 两份白名单；
- `appclient.revoke` —— detail 含 name/clientId/secretPrefix/revokedAt。

**detail 里绝无 secret 明文与哈希**（`secretPrefix` 是既有凭据审计口径，同 `apikey.create` 只记
`keyPrefix`）。审计写入 fail-open（与 `apikey.*` 一致）。

## 与其他模块的关系

- 依赖：[audit.md](audit.md)（落审计）、[users](../README.md)（`ownerUserId` 外键 CASCADE）。
- 被依赖（将来）：授权码流程（P0-2）用 `decideRedirect()` 判回调、用 `verifySecret()` 校 secret。
- 与 [api-keys.md](api-keys.md) 的区别：API Key 是**用户自己的**机器凭据（用户自助管理），
  接入客户端是**平台的对外身份**（管理员定义，整面 ADMIN）。

## 常见改动场景

1. **加轮换端点**：加迁移列 `rotatedAt` + `POST /:id/rotate-secret`（明文一次性回显），
   撤销仍保持终态；不要改成「可恢复」。
2. **加 scope 词表**：属 P0-2，新建列 + `capability-scope.gate` 同族的纯判定；
   空集必须仍然是「不构成授权」。
3. **放宽回调匹配**：不要。任何前缀/通配/子域放宽都会把「精确白名单」变成开放重定向；
   若确有需要，先在 `app-client-redirect.util.ts` 写反证用例再谈。
4. **排查「回调被拒」**：`decideRedirect()` 的 `reason` 有五种——
   `unknown_client` / `client_revoked` / `invalid_redirect_uri`（带 `detail`
   具体形态原因）/ `unregistered_redirect_uri`；最后一种多半是登记时存的是另一种
   写法（尾斜杠、大写主机、默认端口）。
