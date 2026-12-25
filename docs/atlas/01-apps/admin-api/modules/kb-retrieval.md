# kb-retrieval 模块 — 知识库检索与引用溯源

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/kb-retrieval

## 职责与权限边界

按段落切分知识文档并保留精确字符偏移（`kb_doc_chunks`）；检索用 ILIKE + 关键词命中评分（中文 2-gram / 英文分词），只查调用者可见文档；问答只拼接命中片段并附 `[1]` `[2]` 编号，无命中明确返回 `grounded=false`，不编造。

## 数据表、错误码与审计

- 迁移 `1790000000331-CreateKbDocChunks`：`kb_doc_chunks`（唯一 `(docId, ordinal)`）。
- 错误码分片 `kb-retrieval-codes.ts`（`KB_RETRIEVAL_*`）。
- 审计 `kb_retrieval.chunks_rebuilt` / `query` / `answer`，resource `kb-retrieval`，detail 不记正文。

## Web 入口与验收

- 页面 `/kb-retrieval`，i18n 单元 `kbRetrieval`；引用卡片支持展开原文与高亮。
- 验收：分块偏移与评分纯函数单测、前端 2/2；真 PG 检索按后续轮次补强。
