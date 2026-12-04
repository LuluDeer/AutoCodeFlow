# 治理线页面（能力注册 / 用量 / Agent 会话）

> 所属: docs/atlas/01-apps/admin-web · 最后核对: 2026-12-04 · 对应代码: apps/admin-web/src/pages

能力与 Agent 的治理面：谁注册了什么能力、被激活了多少次、Agent 会话跑到了哪一步。三页都是 **ADMIN-only**（对应后端端点同为 ADMIN），因为里面的数据是全租户视角。

## 页面一览

| 路径 | 组件（行数） | 职责 | 主要 API 模块 |
|---|---|---|---|
| `/capabilities` | CapabilitiesPage（892） | 能力注册表 CRUD、resolve 预览、dump | `api/capabilities.ts` |
| `/activation-stats` | ActivationStatsPage（442） | 能力激活用量与配额状态 | `api/capability-activation.ts` |
| `/agent-sessions` | AgentSessionsPage（1319） | Agent 会话列表与工具调用时间线 | `api/agent.ts` + `api/backlog.ts` |

## CapabilitiesPage（`/capabilities`）

能力注册表的完整管理面：列表（`key` / `kind` / `source` / `visibility` / `scope` / `enabled`）、新建与编辑、`resolve` 预览（多层合并后的最终生效配置与裁决理由）、`dump` 导出。

- 与后端 `capability` 模块一一对应（见 [capability 模块](../admin-api/modules/capability.md)）：`source-policy` 决定某来源能否自动更新、能否上架，页面不能绕过。
- 「resolve 预览」是这一页的主要价值：改配置前先看合并结果与每层来源，避免在多层覆盖下调错层。

## ActivationStatsPage（`/activation-stats`）

能力被激活的用量视图：激活日志、统计、配额余量（`/capability-activation/stats`、`/quota-status`）。

- 与被管对象的关系是「计量」而非「配置」：价格与配额在 `/settings` 的价目表 Tab 改，这里只看消耗与余量。
- 后端实现在 [capability-activation 模块](../admin-api/modules/capability-activation.md)。

## AgentSessionsPage（`/agent-sessions`）

中心 Agent 会话的列表与详情：会话状态、步数、工具调用、审批记录，以及会话的 stall / 积压标记。

- 筛选与分页**同步 URL**（`URL-SYNC-01`，对齐 TaskListPage / ExecutionsPage 的先例）：刷新、后退、分享链接都不丢状态。
- 会话详情里的工具调用列用 `ToolColumns.tsx`，实时横幅用 `liveBannerModel.tsx`，都在 `pages/agent-sessions/` 下。
- 「stalled」判定看**最后一步的时间**而不是 `updatedAt`（与后端 `agent-session.service.ts` 一致），否则心跳会把卡死会话刷成健康。

## ⚠️ 孤立页面：AppDeploymentPage（1035 行，未挂路由）

`pages/AppDeploymentPage.tsx` 接收 `applicationId` prop，`pages/app-deployments/` 下还有 `DeploymentCountBadge` / `RejectDeploymentModal` / `RolloutModal` 三个子组件。**但在 `src/router.tsx` 里没有任何 `/app-deployments` 路由，生产代码也没有 import 它们**——只有 `__tests__/app-deployment-approval.test.tsx` 直接 import 组件在测。

这意味着：部署审批/灰度 UI 目前**不可达**（页面存在、断言在跑、用户点不到），相关接口仍在（`api/applications.ts` 的 `appDeployments.*`、`/app-deployments/applications/:id/events`）。在补齐入口或删除这段代码之前，读到这里的人应当知道它不是「活页面」。若要做入口，按 IA-v2 应挂在「资源」域的 `/applications/:id` 详情内，而不是新开一级菜单。

## 相关文档

- 应用总览：[README.md](README.md)
- 相邻页面组：[pages-business.md](pages-business.md)、[pages-system.md](pages-system.md)（设置里含价目表与安全 Tab）
- 后端模块：[capability](../admin-api/modules/capability.md)、[capability-activation](../admin-api/modules/capability-activation.md)、[agent](../admin-api/modules/agent.md)
- 数据实体：[capability](../../03-data/entities/capability.md)、[capability-activation-log](../../03-data/entities/capability-activation-log.md)、[agent-session](../../03-data/entities/agent-session.md)
