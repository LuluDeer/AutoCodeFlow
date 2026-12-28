# approval-im 模块 — IM 审批交互卡片与签名回调（Approval IM Cards）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/approval-im

## 职责与权限边界

管理端点 `/approval-im/cards` 为 ADMIN + JWT（`/approval-im` 在 `JWT_ONLY_API_KEY_PATHS` 内）。回调端点 `POST /approval-im/callback` 为 `@Public()`，安全完全依赖 HMAC-SHA256 签名 + ±5 分钟时间窗 + nonce 账本防重放：密钥 `APPROVAL_IM_CALLBACK_SECRET` 未配置时恒返回 503 fail-closed；操作人外部 IM id 必须经 `im_identities` 绑定内部用户后，以该内部用户 `AuthUser` 调 `ApprovalCenterService.batchDecide`。

## 端点

- GET /approval-im/cards、POST /approval-im/cards — 卡片投递记录查询与手动发送审批卡片（携带不透明 actionNonce）
- POST /approval-im/callback — IM 交互卡片回调（签名校验 → 防重放账本落库 → 身份绑定校验 → 统一审批中心决策 → 卡片状态回写）

## 数据表与一致性

- 迁移 `1790000000277-CreateApprovalImCards`：`approval_im_cards` 与回调防重放账本表（down 对称逆序 DROP）。nonce 唯一约束保证同一请求重放幂等返回而不重复触发决策。
- 卡片 TTL 默认 `APPROVAL_IM_CARD_TTL_MINUTES=1440` 分钟，过期卡片拒绝决策；四眼自批拒绝、已处理冲突、未绑定身份拒绝均如实回传原因，不假报成功。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/approval-im/ApprovalImCardsPanel.tsx` 与 `SendApprovalImCardButton.tsx`（供审批中心入口挂载）。
- 最高验收级别第 3 级（真 PG + 真 Nest DI 落库断言）；决策边界由 `ApprovalCenterService` 自身权限/四眼测试覆盖。