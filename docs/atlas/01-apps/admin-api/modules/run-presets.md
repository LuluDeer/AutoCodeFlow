# run-presets 模块 — SOP 与任务模板参数化运行预设（Run Presets）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/run-presets

## 职责与权限边界

把 SOP / 任务模板的参数模式（必填、类型、枚举、正则）与参数值保存为可复用运行预设（`team` 团队共享或 `private` 私有），执行时做服务端强校验、未知键剔除与占位符替换，经既有公开服务真实派发。团队预设他人可读可跑不可改删；私有预设对他人不可见且越权读取/修改返回同形 404。属主或管理员可改删并落属主断言证据。`/run-presets` 已纳入 `JWT_ONLY_API_KEY_PATHS`。

## 端点

- GET `/run-presets/schema-template` — 获取初始参数模式模板
- GET `/run-presets`、GET `/run-presets/:id` — 预设分页列表与详情（按可见性隔离）
- POST `/run-presets`、PATCH `/run-presets/:id`、DELETE `/run-presets/:id` — 预设 CRUD（更新/删除仅属主或 ADMIN）
- POST `/run-presets/run`、POST `/run-presets/:id/run` — 用临时参数或已保存预设触发运行

## 数据表与一致性

- 迁移 `1790000000284-CreateRunPresets`：表 `run_presets`（参数模式与参数值 JSONB、属主与可见性索引），up/down 对称。
- 参数校验失败返回字段级错误且不回显被拒原值；落库前剔除 schema 外未知参数键；模板派发时真实替换占位符后落 `tasks` 行。
- 真 PG 隔离库 `autoflow_w4_preset` 实测可见性隔离、参数边界拒绝与任务模板真实实例化落库 4 场景通过；SOP 指派经 `SopService.assign` 接线但未在无执行器隔离库端到端跑通。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/run-presets/RunPresetsPanel.tsx`（独立路由 `/run-presets`，也可嵌入 SOP/模板详情带 `targetKind`/`targetId`；i18n 单元 `runPresets`）。
- 最高验收级别第 3 级（真实 PG 与任务表写入断言），未做浏览器点击路径验证。
