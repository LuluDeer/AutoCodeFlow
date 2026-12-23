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

- 与后端 `capability` 模块一一对应（见 [capability 模块](../admin-api/modules/capability.md)）：`source-policy` 决定某来源能否自动更新；启停走 `PATCH /capabilities/:id {enabled}`，对 builtin/folder 等所有合法来源有效（无 marketplace-only 资格 gate，R34 已删除未接线的旧资格判定死代码）。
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

## 归属澄清：AppDeploymentPage 不是孤立页（2026-12-04 纠错）

`pages/AppDeploymentPage.tsx`（1035 行）曾被本页记为「孤立页面、生产代码无 import」——**那是错的**，本轮按调用链核实并纠正：

- 生产 import：`pages/ApplicationDetailPage.tsx:48`（`import AppDeploymentPage from './AppDeploymentPage'`）；
- 渲染点：同文件 `:1679`，作为 Tabs 的 `deployments` 页签内容（`TAB_KEYS` 含 `deployments`，label 走 `appDetail.tab.deployments`）；
- 入口链：路由 `/applications/:id`（`router.tsx:150`）→ 应用详情 → 「部署实例」页签 → 本组件，**用户点得到**；
- 时间线：`git log -S "import AppDeploymentPage" -- apps/admin-web/src/pages/ApplicationDetailPage.tsx` 只有一条命中 `3bc57255`（2026-06-12），即它**从一开始**就是详情页的子组件，不存在「先挂空、后来才补入口」的空窗；
- 运行时证据：`application-detail-deploy-truncation.test.tsx` 的「点『查看部署实例』→ 切到部署实例页签」用例 9/9 通过（本轮实跑）。

**当初为什么会误判**：只在 `router.tsx` 里找 `/app-deployments` 路由、只在页面目录里找直接 import，漏掉了 `pages/ApplicationDetailPage.tsx` 这种**同目录相对 import**。教训：判「页面是否可达」要从入口路由正向走一遍，而不是从文件名反向 grep。

子组件三个都在用，不是残留：`app-deployments/DeploymentCountBadge.tsx`（:814 页签计数徽标）、`RejectDeploymentModal.tsx`（拒绝理由）、`RolloutModal.tsx`（全量/灰度 20% 升级策略 + 安装执行器入口）。

**若将来真要下线这块 UI**，影响面（实测统计，供评估而非建议）：

| 面 | 规模 | 说明 |
|---|---|---|
| 页面本体 + 子组件 | 1,317 行（1035 + 33 + 91 + 158） | 含停止/升级/全部升级/删除记录/审批通过拒绝撤回 |
| 测试 | 42 个测试文件引用，约 250 个 `it/test` | 含本次证明可达的 `application-detail-deploy-truncation.test.tsx` |
| i18n | `appDeploy.*` 151 条键 × zh/en | 固化在 `locales/groups/applicationDetail.{zh,en}.ts`，删页面会留僵尸键并触发 key baseline |
| API 封装 | `api/applications.ts` 的 `deploymentsApi`（14 个方法） | 另有 5 处消费方：应用列表页统计、inbox 写动作、`useDeployModalData`、`DeployToDevicesModal`、`RejectDeploymentModal` |
| 后端 | `app-deployments` controller 全组端点 | 前端下线不等于后端可删：执行器心跳走 `/app-deployments/heartbeat` |

结论：**这块不能按「孤立页」处理**；它的管理面（停止 / 升级 / 灰度 / 删除记录 / 审批处置）目前**只有这一个入口**，应用列表页只有「快速部署 + 统计徽标」。

## 相关文档

- 应用总览：[README.md](README.md)
- 相邻页面组：[pages-business.md](pages-business.md)、[pages-system.md](pages-system.md)（设置里含价目表与安全 Tab）
- 后端模块：[capability](../admin-api/modules/capability.md)、[capability-activation](../admin-api/modules/capability-activation.md)、[agent](../admin-api/modules/agent.md)
- 数据实体：[capability](../../03-data/entities/capability.md)、[capability-activation-log](../../03-data/entities/capability-activation-log.md)、[agent-session](../../03-data/entities/agent-session.md)
