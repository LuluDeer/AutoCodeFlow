# search 模块 — 全局搜索（Global Search）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/search

## 职责与权限边界

一个搜索框跨任务、SOP、员工、知识库、会话、技能、项目返回分组结果，全部只读。权限按实体收口：ADMIN 全量；普通用户任务只看本人、会话只看本人创建、知识文档只看公开或本人创建、技能只看启用且可见者。`q` 至少 2 字符且对 `%` 转义，禁止空查询全表扫。

## 端点（前缀 `/search`）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| GET | `/?q&types&limit` | 200 | 分组结果（`groups[]` + `truncated`），types 白名单 tasks / sops / employees / kbDocs / sessions / skills / projects |
| GET | `/suggest?q&limit` | 200 | 轻量标题建议（tasks / sops / employees / kbDocs） |

## 数据面与错误码

- **无迁移**：只读聚合，直接以 `TypeOrmModule.forFeature` 注册目标实体做 `ILIKE`/`QueryBuilder` 查询，不注入其他模块 service（避免模块环）。
- 错误码 3 个：`SEARCH_QUERY_TOO_SHORT`(400) / `SEARCH_INVALID_TYPE`(400) / `SEARCH_FORBIDDEN`(403)。
- 无审计写入（纯读面）。

## Web 入口与验收

- 页面 `/search?q=`（搜索框、类型筛选、分组结果、空态/错误态、Enter 触发），i18n 单元 `globalSearch`。
- `pages/search/GlobalSearchInput.tsx` 是可嵌入顶栏的受控输入，尚未接进 MainLayout；顶部入口接线留待后续轮次。
- 验收：service spec 覆盖 `%` 转义、权限过滤（内存替身）、分组截断、空 q 400。
