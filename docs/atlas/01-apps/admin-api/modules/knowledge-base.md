# knowledge-base 模块 — 团队知识库 / 业务手册（KB Docs）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/knowledge-base

## 职责与权限边界

团队手册与经验文档的持久化、目录/标签检索、ACL 可见性、乐观锁编辑与历史版本快照/恢复。

可见性谓词全部下推 SQL WHERE：未归档且（`authenticated` 全员 OR owner OR `aclUserIds` 包含本人 OR `project` 且属于 `project_members`）；不可见与不存在统一 404。

## 端点

- GET /kb-docs / POST /kb-docs — 关键词/目录/标签/可见范围分页列表 / 新建
- GET /kb-docs/:id / PATCH /kb-docs/:id — 详情 / 编辑（body 必传 version 乐观锁）
- POST /kb-docs/:id/archive — 软归档（owner 或 ADMIN）
- GET /kb-docs/:id/versions、GET /kb-docs/:id/versions/:version — 历史快照列表/详情
- POST /kb-docs/:id/restore/:version — 恢复到历史版本（追加新快照）

## 数据表与一致性

- 主表：`kb_docs`；关联表/存储：`kb_doc_versions`。迁移 DDL 与实体属性名按 camelCase 双引号列对齐（跨模块配置键除外）。
- 更新与快照插入在同一 `dataSource.transaction` 内提交；版本号 `version` 条件 UPDATE 0 行命中返回 409。前端正文用纯文本 `<pre>` 预览，不走未消毒 HTML。审计 action `kb-doc.*`。

## Web 入口与验收说明

- Web 路由与 API 前缀见 `apps/admin-web/src/router.tsx`（本模块 API 路由主前缀 `kb-docs`）。
- 模块含聚焦单测/纯函数测试；本批另做了真 PG 迁移与全 AppModule 真进程引导验证，本轮实测与交接验收口径见 `docs/AGENT_HANDOFF.md`「本次交接」段。
