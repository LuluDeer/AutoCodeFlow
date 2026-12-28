# loop-guard 模块 — A2A / 自动化回环防护

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/loop-guard

## 职责与权限边界

按 (pairKey, scope) 统计 A2A / 个人自动化互触发窗口计数；超过 maxTurns 或处于冷却期时拒绝并写审计 `loop_guard.suppressed`。配置与命中记录仅 ADMIN。

## 数据表、错误码与审计

- 迁移 `1790000000335-CreatePairLoopGuards`：`pair_loop_guards`。
- 错误码分片 `loop-guard-codes.ts`（`LOOP_GUARD_*`）。
- 审计 `loop_guard.suppressed`，resource 未单独设置（沿用 loop_guard）。

## Web 入口与验收

- 页面 `/settings/loop-guard`（仅 ADMIN），i18n 单元 `loopGuard`。
- 验收：单测 8/8 + 真 PG SQL 冒烟。
