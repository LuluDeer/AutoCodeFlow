# capability_installations — 安装（订阅）

> 所属: docs/atlas/03-data/entities · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/capability-installation/entities/capability-installation.entity.ts

## 一行是什么

「某主体把某个能力装到自己这儿」。主体三选一：`user`（个人）/ `project`（项目）/
`employee`（数字员工）。它是市场语义的承载物——在此之前只有 ADMIN 建全局能力行 +
`capabilities.enabled` 布尔，"谁装了哪个能力"根本不存在。

## 字段

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | uuid PK | 安装行标识 |
| `capabilityId` | uuid NOT NULL | → `capabilities(id)` ON DELETE CASCADE |
| `version` | varchar(64) NOT NULL | 安装当时那一份声明的版本快照（不是当期值） |
| `contentHash` | varchar(64) NULL | 安装当时的内容指纹快照；NULL = 安装时该行没有指纹（历史行/种子行） |
| `scopeType` | varchar(16) NOT NULL | `user` / `project` / `employee`（CHECK 兜值域） |
| `scopeId` | varchar(128) NOT NULL | user ⇒ 用户标识；project ⇒ 项目标识；employee ⇒ 员工标识 |
| `installedBy` | varchar(64) NOT NULL | 安装人身份键 `user:<id>\|<username>` |
| `installedAt` | timestamptz NOT NULL | 安装时刻（默认 `now()`） |
| `enabled` | boolean NOT NULL DEFAULT true | 安装自身是否生效；**不是**注册表治理位 `capabilities.enabled` |
| `uninstalledAt` | timestamptz NULL | 卸载时刻；NULL = 在装 |

## 索引与约束

| 名称 | 形态 | 作用 |
|---|---|---|
| `uq_capability_installations_active` | **部分唯一** `(capabilityId, scopeType, scopeId) WHERE "uninstalledAt" IS NULL` | 重复安装幂等 + 并发仲裁；卸载行不占槽 ⇒ **卸载后可以再装** |
| `idx_capability_installations_scope` | `(scopeType, scopeId, uninstalledAt)` | 按作用域列在装行（列表/我的安装） |
| `idx_capability_installations_capability` | `(capabilityId)` | 按能力反查"谁装了它" |
| `chk_capability_installations_scope_type` | CHECK | 值域封闭在 `user\|project\|employee` |

索引只在迁移 DDL 声明（本仓 `synchronize=false`，实体挂 `@Index` 而没有同名 DDL 会被
`scripts/check-index-drift.mjs` 判红）。

## 生命周期

```text
install → 一行 active（uninstalledAt = NULL）
uninstall → 只写 uninstalledAt（软删，行保留在审计面）
再 install → 新起一行（旧行仍在，active 段依旧只有一行）
```

能力行被物理删除时安装行级联消失（`ON DELETE CASCADE`）：没有能力声明，安装就是一个悬空主张。

## 与 managed 策略的边界

本表**只授予使用权**，不放宽任何引擎级策略（ADR-040 §2）：没有任何参与授权判定的列
（无 grant/allow/override），`inprocess-gate.hasManagedAuthorization` 仍是唯一授权证据。
