# operation-quality 模块 — 客观运行质量汇总

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/operation-quality

## 职责与权限边界

从 `task_executions` / `agent_tool_calls` 真实记录聚合客观运行质量快照（成功率、平均耗时、Top5 失败原因与降级工具）。ADMIN 可生成全量/项目/用户快照，普通用户只读自身 user scope。

## 数据表、错误码与审计

- 迁移 `1790000000314-CreateOperationQualitySnapshots`：表 `operation_quality_snapshots`，唯一表达式索引 `(scope, COALESCE("scopeId",''), "periodStart")`。
- 错误码分片 `apps/admin-api/src/common/errors/catalog/operation-quality-codes.ts`。
- 审计 `operation_quality.snapshot_generate`，resource `operation_quality`，fail-open。

## Web 入口与验收

- 页面 `/operation-quality`，i18n 单元 `operationQuality`。
- 验收：service 单测 20/20（内存替身），未做真 PG 与浏览器路径。
