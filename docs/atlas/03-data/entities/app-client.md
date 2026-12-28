# AppClient 实体（app_clients 表）— 接入客户端（第三方接入方，P0-1）

> 所属: docs/atlas/03-data/entities · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/app-clients/entities/app-client.entity.ts

## 所属模块与源文件

- 模块：[app-clients 模块](../../01-apps/admin-api/modules/app-clients.md)（`apps/admin-api/src/modules/app-clients/`）
- 源文件：`apps/admin-api/src/modules/app-clients/entities/app-client.entity.ts`
- 同文件导出：`APP_CLIENT_STATUSES`（`["active","revoked"]`）、`AppClientStatus`、
  `isAppClientUsable()`（活性单一判据：`status==='active' && revokedAt===null`）

## 表名

`app_clients`（`@Entity("app_clients")`，迁移 `1790000000250-CreateAppClients` 建表）

> 名字刻意不是 `applications`：后者是**被部署的业务应用**。术语收口见
> `docs/plan/r38/gap-app-authorization.md` §4.3 P2-3。

## 字段表

主键 `id: uuid`（`DEFAULT gen_random_uuid()`）。

| 列名 | 类型 | 说明 |
|---|---|---|
| `name` | varchar(100) NOT NULL | 人类可读名，**全局限唯一**（`uq_app_clients_name`） |
| `clientId` | varchar(64) NOT NULL | 对外 client_id（`acfc_` + 32 hex），**公开标识**，唯一（`uq_app_clients_clientId`） |
| `secretHash` | varchar(64) NOT NULL | client_secret 的 **sha256 hex**（复用 `api-key.util.hashApiKey`）；明文只在创建响应出现一次 |
| `secretPrefix` | varchar(16) NOT NULL | 明文前 8 字符（`acfcs_` + 3 hex），仅展示/对账 |
| `redirectUris` | text[] NOT NULL default `'{}'` | **精确回调白名单**（规范化 https 绝对地址，逐字节匹配）。用数组不用逗号串：URL 可合法含逗号 |
| `ownerUserId` | integer NOT NULL | 归属人（→ [user](user.md)，FK CASCADE） |
| `status` | varchar(16) NOT NULL default `'active'` | `active` \| `revoked`（`chk_app_clients_status`）；`revoked` 是**终态** |
| `createdBy` | integer NULL | 创建者（管理员代注册时与 owner 不同；只留痕，无外键） |
| `createdAt` | timestamptz NOT NULL default now() | `@CreateDateColumn` |
| `revokedAt` | timestamptz NULL | 撤销时刻；与 `status='revoked'` **成对**（`chk_app_clients_revoked_pair`） |
| `updatedAt` | timestamptz NOT NULL default now() | `@UpdateDateColumn` |

## 索引与约束

| 索引/约束 | 定义 | 说明 |
|---|---|---|
| `uq_app_clients_name` | `UNIQUE ("name")` | 唯一性交给 DB，不靠 service 的先查后写 |
| `uq_app_clients_clientId` | `UNIQUE ("clientId")` | 查表键 |
| `chk_app_clients_status` | `CHECK ("status" IN ('active','revoked'))` | 值域封闭（varchar + CHECK，不用 PG enum） |
| `chk_app_clients_revoked_pair` | `CHECK (("status"='revoked') = ("revokedAt" IS NOT NULL))` | 撤销必须**状态与时刻同时**落；挡住半吊子写 |
| `idx_app_clients_status` | `("status")` | 列表按状态过滤 |
| `idx_app_clients_owner` | `("ownerUserId")` | 按归属人查（将来「这个人的接入方」聚合） |
| FK | `ownerUserId` → `users(id)` **ON DELETE CASCADE** | 没有归属人的对外身份应随属主消失；`createdBy` 无外键（纯留痕） |

## 明确**没有**的列（不是遗漏）

| 缺的列 | 为什么 |
|---|---|
| `scopes` | scope 词表属 P0-2；本切片不加（加了就是死列） |
| `rotatedAt` | 本切片没有轮换端点 |
| `lastUsedAt` | 没有令牌端点，无从更新 |
| `secret`（明文） | 纪律：库里只存哈希，明文只在创建响应出现一次 |

## 生命周期与写入方

- **创建**：`AppClientsService.create`（`repo.insert` + 回读；**不用整行 `save`**，见 ADR-026 条件写守卫）。
- **改白名单**：`updateRedirectUris`（列级 UPDATE，WHERE 含 `status='active'`）。
- **撤销**：`revoke`（条件 UPDATE `WHERE id AND status='active'`；`affected=0` 即已被他人撤销）。
- **判定读面**：`decideRedirect()`（回调）、`verifySecret()`（secret）——两者都以 `isAppClientUsable` 为前提。
- **只读消费方**：管理面列表/详情；将来的「我在授权谁」聚合页。

## 常见改动场景

1. **加列**：实体 + 迁移（幂等模板参考 `1790000000250-CreateAppClients`），并从
   `AppClientView` / `toView` / 响应 DTO 三处同时补——漏一处就会出现「实体有、契约没有」。
2. **加状态**：改 `APP_CLIENT_STATUSES` + DDL CHECK + `isAppClientUsable` 一处判据；
   不要让各入口各写一份 `status === 'active'`。
3. **相关流程**：[安全模型](../../04-flows/security-model.md)、[api-keys 模块](../../01-apps/admin-api/modules/api-keys.md)（同类凭据哈希口径）。
