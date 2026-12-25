# executors 模块 — 执行器出网策略

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/executors

## 职责与权限边界

维护执行器出网代理、`noProxy`、CA 证书与白名单主机：一条全局基线 + 按 `executorId` 覆写，`effective` 返回合并后策略；`buildExecutorProcessEnv` 只输出代理 / CA 路径等白名单环境变量，不转发本机其它 env；CA 证书读面脱敏。仅 ADMIN。

## 数据表、错误码与审计

- 迁移 `1790000000329-CreateExecutorNetworkPolicies`：`executor_network_policies`（global 单行 + executor 唯一）。
- 错误码分片 `executor-network-policy-codes.ts`（`EXECUTOR_NETWORK_POLICY_*`）。
- 审计 `executor_network_policy.upsert` / `delete`，resource `executor_network_policy`。

## Web 入口与验收

- 页面 `/executor-network-policies`（仅 ADMIN），i18n 单元 `executorNetworkPolicies`。
- 验收：纯函数注入 / 继承固化单测 + 前端 3/3；执行器子进程实际代理与 CA 生效按后续真机接线补强。
