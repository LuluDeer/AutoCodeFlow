# meeting-notes 模块 — 会议纪要与行动项（Meeting Notes）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/meeting-notes

## 职责与权限边界

记录会议议程、决议与行动项，行动项可一键生成任务并回填 `taskId`。非 ADMIN 只能看到自己组织或参与的纪要，不可见一律 404。`final` 之后不可再改内容（409），只能继续为行动项创建任务。

## 端点（前缀 /meeting-notes）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| GET | `/?mine&from&to&status` | 200 | 分页列表，按组织者 / 创建人 / 参与人收口 |
| POST | `/` | 201 | 新建纪要 |
| GET | `/:id/export` | 200 | 导出 markdown（含议程、决议、行动项与任务链接） |
| GET | `/:id` | 200 | 详情 |
| PATCH | `/:id` | 200 | 编辑（组织者 / 创建人 / ADMIN），final 后 409 |
| DELETE | `/:id` | 204 | 删除并写审计 |
| POST | `/:id/finalize` | 200 | draft → final，重复调用 409 |
| POST | `/:id/action-items/:index/task` | 201 | 为行动项创建任务并回填 `taskId`，index 越界 400 |

## 数据表、错误码与审计

- 迁移 `1790000000303-CreateMeetingNotes`：表 `meeting_notes`（`title`、`meetingAt`、`organizerUserId`、`attendeeUserIds` jsonb、`agenda`、`content`、`decisions` jsonb、`actionItems` jsonb、`status`），索引 `(organizerUserId, meetingAt)` 与 `(meetingAt)`，CHECK `status IN ('draft','final')`；down 逆序拆索引与表。
- 错误码 5 个：`MEETING_NOTES_NOT_FOUND`(404) / `FORBIDDEN`(403) / `INVALID_STATE`(409) / `INDEX_OUT_OF_RANGE`(400) / `TASK_CREATE_FAILED`(500)。
- 审计：`meeting_note.create` / `.update` / `.delete` / `.finalize` / `.create_task`，fail-open。
- 任务创建复用 `TaskService.create`（manual + paused + owner 为当前用户），失败保留纪要原记录并回稳定错误码。

## Web 入口与验收

- 页面 `/meeting-notes`：列表 + 编辑器（议程、内容、决议与行动项动态行）+ 定稿 + 生成任务 + 导出，i18n 单元 `meetingNotes`。
- 验收：service spec 10/10（非参与者 404、final 后改内容 409、index 越界 400、任务创建失败不落脏数据、成功回填 taskId）；页面 vitest 2/2。

## 已知边界

- 行动项生成任务名带随机后缀（`tasks.name` 全局唯一），并发同秒仍有极小概率撞名，此时返回 `MEETING_NOTES_TASK_CREATE_FAILED`，不产生脏数据。
- 参与人过滤走 jsonb `@>` 顺序扫描（纪要为低量数据，未建 GIN 索引）。
- 任务创建成功后、回填 `taskId` 前若进程崩溃会留下无链接任务，纪要侧可再次生成（当前不做跨表事务，以复用 TaskService 的完整校验链）。
