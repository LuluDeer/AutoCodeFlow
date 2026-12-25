# cost-attribution 模块 — 成本按项目 / 团队 / 员工分摊

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/cost-attribution

## 职责与权限边界

查询时归因，不写回账本：从 `llm_gateway_call_logs` 聚合 token 用量，经 `api_keys` → 用户 / 项目成员映射到 project / team / employee；无归属统一归入「无项目 / 未分组」。单价优先读 `model_prices`，缺失时降级系统配置，未定价调用计 0 并统计未计价覆盖率。仅 ADMIN。

## 错误码与审计

- 错误码分片 `cost-attribution-codes.ts`（`COST_ATTRIBUTION_*`）。
- 审计 `cost_attribution.view` / `export`，fail-open，detail 只记筛选范围。

## Web 入口与验收

- 页面 `/cost-attribution`（仅 ADMIN），i18n 单元 `costAttribution`；CSV 导出带 UTF-8 BOM 与公式注入转义。
- 验收：service 单测（归因链 / bigint 计价 / 缺失表降级 / CSV 转义）；不宣称与外部账单对账。
