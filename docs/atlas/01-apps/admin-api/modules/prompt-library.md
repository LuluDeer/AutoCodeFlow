# prompt-library 模块 — 团队提示词库（Prompt Library）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/prompt-library

## 职责与权限边界

团队共享可复用指令模板，支持 `{{变量}}` 渲染、分类、私有/团队/组织三级可见性、使用计数、克隆与收藏。`private` 仅本人可读；`team` 按 `teamKey` 收口（当前无团队体系时，`teamKey` 为空的团队模板视为全员可见，已在源码注释写明）；`org` 全员可读。改/归档限 owner 或 ADMIN，越权 404。

## 端点（前缀 `/prompt-templates`）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| GET | `/?q&category&visibility&mine&favorites` | 200 | 列表与分页，按可见性收口 |
| GET | `/:id` | 200 | 详情（不可见 404） |
| POST | `/` | 201 | 新建 |
| PATCH | `/:id` | 200 | 编辑（owner / ADMIN） |
| DELETE | `/:id` | 204 | 软归档（owner / ADMIN） |
| POST | `/:id/render` | 200 | 用 variables 替换 `{{var}}`；缺变量 400 并列出 missing；不做表达式求值 |
| POST | `/:id/use` | 200 | 使用计数原子 +1 |
| POST | `/:id/clone` | 201 | 复制为本人 private（标题加「副本」） |
| POST | `/:id/favorite` | 200 | 收藏（幂等） |
| DELETE | `/:id/favorite` | 204 | 取消收藏（幂等） |

## 数据表、错误码与审计

- 迁移 `1790000000299-CreatePromptLibrary`：`prompt_templates`（`title`、`description`、`body`、`category`、`variables` jsonb、`visibility`、`teamKey`、`ownerUserId`、`usageCount`、`version`、`archivedAt`）与 `prompt_template_favorites`（唯一 `(templateId, userId)`），索引 `(visibility, category)`、`(ownerUserId)`、`(teamKey)`；down 逆序拆表。
- 错误码 5 个：`PROMPT_LIBRARY_NOT_FOUND`(404) / `FORBIDDEN`(403) / `MISSING_VARIABLES`(400) / `INVALID_VISIBILITY`(400) / `ARCHIVED`(409)。
- 审计：`prompt_template.create` / `.update` / `.archive` / `.clone` / `.use` / `.favorite` / `.unfavorite`，fail-open。

## Web 入口与验收

- 页面 `/prompt-library`：列表/卡片切换、分类筛选、搜索、创建/编辑抽屉（自动从正文提取变量）、渲染预览与复制、收藏，i18n 单元 `promptLibrary`。
- 验收：service spec 覆盖变量提取与渲染（转义、重复变量）、缺变量 400、越权改 404、use 原子自增（内存替身级）。
