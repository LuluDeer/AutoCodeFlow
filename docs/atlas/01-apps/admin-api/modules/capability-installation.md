# capability-installation 模块 — 安装（订阅）语义

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/capability-installation

## 职责

把「市场」与「配置页」分开：用户/项目/数字员工各自把市场里的能力**装到自己这儿**，
卸载只影响自己。在此之前只有 ADMIN 建全局能力行 + `capabilities.enabled` 布尔，
「谁装了哪个能力」不是一等事实。

本模块只做三件事：写一行安装、写一个卸载时刻、按作用域读安装行。

## 目录结构与关键文件

```text
modules/capability-installation/
├── capability-installation.module.ts       模块装配（本表 repo + 能力表批量读 + 审计 + 作用域端口）
├── capability-install.controller.ts        @Controller("capabilities")  POST :key/install
├── capability-installation.controller.ts   @Controller("installations") GET / DELETE
│                                           @Controller("me")           GET installations
├── capability-installation.service.ts      安装/卸载/列表面向对象（幂等 + 作用域裁决）
├── install-scope.ts                        纯判定 + 端口 token（属主键 / 员工可见性 / viewer）
├── install-scope.adapter.ts                DataSource 装配（项目成员复用 ProjectAccessService）
├── dto/                                    install-capability / list-installations-query / installation-view
└── entities/capability-installation.entity.ts   capability_installations 表
```

## HTTP 面

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/capabilities/:key/install` | JWT | `{version?, scopeType, scopeId}`；同目标重复安装幂等，**版本落后时就地升级**（同一行） |
| GET | `/installations` | JWT | 按 `scopeType`/`scopeId` 列在装行；缺省为我自己的个人安装 |
| DELETE | `/installations/:id` | JWT | 卸载（软删：写 `uninstalledAt`） |
| GET | `/me/installations` | JWT | 我自己的安装（市场页签「已装」列表） |

## 关键机制

- **部分唯一索引 = 幂等 + 可重装**：`uq_capability_installations_active` 只约束
  `uninstalledAt IS NULL` 的段。写成普通唯一索引会让卸载行永久占槽，用户卸载一次
  就再也装不回来。并发同时装由 DB 仲裁，service 把 23505 归因回既有行。
- **安装 ≠ 授权**：本模块**不写** `capabilities`（无 `save`/`update` 调用），不产生任何
  "已授权"信号。命中 managed 名单的能力安装后仍不可由用户 disable——
  `inprocess-gate` 的 `hasManagedAuthorization` 依旧是唯一授权证据，安装行不是第二证据源。
  由 `__tests__/capability-installation.service.spec.ts` 的「managed 钉住」段守住。
- **三态由服务端算**：`updateAvailable` 复用 `source-policy.canAutoUpdate`（五源外部面 +
  版本不同），前端只呈现"未装 / 已装 / 有更新"，不自己重算。
- **越权一律 404**：目标不存在、无权访问、别人的安装行共用 `CAPABILITY_INSTALL_SCOPE_DENIED` /
  `CAPABILITY_INSTALLATION_NOT_FOUND`，不把"存在但你没权限"泄露成一次枚举。
- **user 作用域只装本人**：连 ADMIN 也不代装——"装到别人名下"不是本端点要表达的关系，
  代管走项目/员工作用域。

## 数据与边界

实体字段、索引与约束见 [capability-installation](../../../03-data/entities/capability-installation.md)。

明确不做（与 `docs/plan/r38/gap-skill-marketplace.md` §9 一致）：

1. 不新增"市场启停资格字段"（R33/R34 裁决）——安装只加行，不加资格列；
2. 不改 ADR-040 的合并规则与 `scope` 语义；
3. 版本历史（P0-2）未落地前只允许安装注册表当前版本，显式要别的号一律 409。
