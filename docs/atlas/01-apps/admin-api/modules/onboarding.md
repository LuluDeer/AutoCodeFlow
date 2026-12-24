# onboarding 模块 — 入职清单（Onboarding）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/onboarding

## 职责与权限边界

维护入职清单模板（账号、设备、培训、导师、试用期目标等条目）并为新员工实例化执行清单，跟踪逐项完成与逾期。模板写端点限 ADMIN；执行清单只有员工本人、其主管或 ADMIN 可查看与勾选，越权 404/403。

## 端点（前缀 `/onboarding`）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| GET | `/templates` | 200 | 模板列表；普通用户只读启用中的模板 |
| POST | `/templates` | 201 | 新建模板（ADMIN），条目 key 必须唯一 |
| PATCH | `/templates/:id` | 200 | 编辑模板（ADMIN） |
| DELETE | `/templates/:id` | 204 | 删除模板（ADMIN，使用中的模板拒绝） |
| GET | `/runs` | 200 | 执行清单列表（mine / status 过滤） |
| POST | `/runs` | 201 | 由模板实例化，事务内复制条目并按 `dueOffsetDays` 计算 dueAt |
| GET | `/runs/:id` | 200 | 详情 |
| GET | `/runs/:id/progress` | 200 | 进度（total / done / overdue） |
| PATCH | `/runs/:id/items/:key` | 200 | 勾选完成或写备注（员工 / 主管 / ADMIN） |
| POST | `/runs/:id/complete` | 200 | 完成清单，重复调用幂等 |
| POST | `/runs/:id/cancel` | 200 | 取消清单 |

## 数据表、错误码与审计

- 迁移 `1790000000297-CreateOnboardingTables`：`onboarding_templates`（`name`、`description`、`department`、`roleKey`、`items` jsonb、`enabled`）与 `onboarding_runs`（`templateId`、`employeeUserId`、`managerUserId`、`status`、`startedAt`、`dueAt`、`items` jsonb 含 done/doneAt/note/dueAt、`completedAt`），索引 `(enabled, department)`、`(employeeUserId, status)`、`(managerUserId, status)`；down 逆序拆表。
- 错误码 10 个（`ONBOARDING_TEMPLATE_NOT_FOUND` / `RUN_NOT_FOUND` / `ITEM_NOT_FOUND` / `INVALID_STATE` / `FORBIDDEN` / `DUPLICATE_ITEM_KEY` / `ITEMS_INVALID` / `USER_INVALID` / `TEMPLATE_DISABLED` / `TEMPLATE_IN_USE`）。
- 审计：`onboarding.template_create` / `.template_update` / `.template_delete` / `.run_create` / `.run_item_update` / `.run_complete` / `.run_cancel`（另 `.run_created` 为实例化回执标签），fail-open。
- 建单后经 `NotificationService` 给员工与主管各发一条通知；通知失败只 warn。

## Web 入口与验收

- 页面 `/onboarding`：模板 Tab（表格 + 动态条目编辑）与执行 Tab（我的 / 我管理的、进度条、勾选、备注），i18n 单元 `onboarding`。
- 验收：service spec 覆盖条目 key 去重、dueAt 计算、越权 403、重复 complete 幂等（内存替身级）。
