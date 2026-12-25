# kb-shares 模块 — 知识库外部分享

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-25 · 对应代码: apps/admin-api/src/modules/kb-shares

## 职责与权限边界

把 `kb_docs` 标题与正文复制为不可变快照后生成分享链接：库内只存 token 的 SHA-256 摘要，明文 URL 只在创建响应一次性返回；支持 TTL（1–90 天）、撤销、恢复与删除。公开读 `/kb-shares/public/:token` 免 JWT，凭 URL token 鉴权，过期 / 撤销统一 410。

## 数据表、错误码与审计

- 迁移 `1790000000330-CreateKbShareLinks`：`kb_share_links`（`tokenHash` 列 `select:false`）。
- 错误码分片 `kb-share-codes.ts`（`KB_SHARE_*`）。
- 审计 `kb_share.create` / `ttl_update` / `revoke` / `restore` / `delete` / `public_read`，resource `kb_share_link`；public_read 只记 linkId。

## Web 入口与验收

- 页面 `/kb-shares`，i18n 单元 `kbShares`。
- 验收：单测 + 静态守卫；浏览器过期 / 撤销提示按后续轮次补强。
