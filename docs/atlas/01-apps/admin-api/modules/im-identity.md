# im-identity 模块 — IM 身份绑定与消息准入

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-04 · 对应代码: apps/admin-api/src/modules/im-identity

## 职责

把即时通讯平台（飞书 / 钉钉等）上的用户身份绑定到平台账号，并对经由 IM 进入的文本做注入扫描。绑定顺序固定：先验 Gateway sender 签名（含时间窗）→ 再验平台 user 真实存在 → 再验项目角色 → 落库 `verified=true` → 写审计。任何一步失败都不绑定。

## 目录结构与关键文件

```text
modules/im-identity/
├── im-identity.module.ts
├── im-identity.controller.ts        @Controller("im-identity")
├── im-identity.service.ts           绑定校验与落库（审计动作 im_identity.bind）
├── im-intake.service.ts             入站消息摄取
├── im-webhook.adapter.ts            各平台 webhook 适配
├── sender-validator.ts              Gateway sender 签名 + 时间窗校验
├── injection-guard.ts               提示注入扫描
├── dto/                             verify-bind / scan-text / scan-result / intake / im-webhook / view
└── entities/im-identity.entity.ts   im_identities 表
```

## HTTP 面

| 方法 | 路径 | 作用 |
|---|---|---|
| `POST` | `/im-identity/verify-bind` | 校验并建立绑定 |
| `POST` | `/im-identity/scan` | 文本注入扫描 |
| `POST` | `/im-identity/intake` | 消息摄取 |
| `POST` | `/im-identity/webhook/:platform` | 平台 webhook 入口 |

## 关键机制

- **准入不靠信任头**：`sender-validator.ts` 用签名与时间窗判定来源真实性，缺头或过期直接拒绝。
- **绑定即授权**：绑定时校验平台用户存在性与项目角色，两者都不通过则不写库；审计同时记录平台侧与平台内两个身份字段。
- **注入防线**：`injection-guard.ts` 对入站文本返回结构化扫描结果，供上层决定拦截或降级。
- 实体字段见 [im-identity](../../../03-data/entities/im-identity.md)。

## 相关文档

- 实体：[im-identity](../../../03-data/entities/im-identity.md)
- 相邻模块：[project](project.md)（角色来源）、[agent](agent.md)（会话承载方）
- 应用总览：[admin-api](../README.md)
