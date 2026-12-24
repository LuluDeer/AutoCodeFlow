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


## Wave 5 增量（2026-12-24，R42）：预设定时触发计划

- **新表与新子控制器**：迁移 `1790000000294-CreateRunPresetSchedules` 建表 `run_preset_schedules`（`presetId`、`cronExpression`、`enabled`、`nextRunAt`、`lastRunAt`、`lastStatus`、`lastError`、`createdBy` 等，索引 `(enabled, nextRunAt)` 与 `presetId`）；独立子控制器 `@Controller("run-presets/schedules")`（CRUD + `POST :id/toggle`，不与 `:id` 路由互抢），仅预设属主或 ADMIN 可写，错误码复用 `RUN_PRESET_INVALID_PARAMS/FORBIDDEN/NOT_FOUND`（0 新码）。
- **定时认领与失败推进**：`@Cron("* * * * *")` 带 LeaderGate + `guardedCron` 顶层异常闸；认领用 SQL 区间谓词原子 UPDATE（`WHERE "id"=$1 AND "enabled"=true AND "nextRunAt" <= now()` 同事务推进 `nextRunAt`），避免 JS Date 对 `timestamptz` 等值比较失效——真 PG 实测 5 路并发 tick 仅认领 1 次、只落 1 行任务。认领先于执行，成败均推进 `nextRunAt` 不死循环；执行成功复用 `runById` 落真实任务记 `triggered`，失败记 `failed` + 截断 `lastError`（孤儿预设目标失效时不假成功）。审计 `run_preset.schedule_create/update/toggle/delete`（`resource="run_preset"`，fail-open 旁路）。
- 前端 `ScheduleManager.tsx` 嵌入 `RunPresetsPanel`（复用 `runPresets` 词条 +22 键）。边界：按服务器默认时区计算，停机错过窗口只补当前一轮不回放历史。真 PG `verify-w5-preset.spec.ts` 5/5 通过。
