# llm-gateway 模块 — LLM 网关与模型别名（LLM Gateway）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/llm-gateway

## 职责与权限边界

提供 OpenAI 兼容模型调用面（稳定别名 `fast`/`balanced`/`reasoning` 链式解析，环检测与深度上限）与按 API Key 的模型白名单、每分钟配额策略。对外机器面用 `@Public()` + `LlmGatewayKeyGuard` 校验 `acf_` API Key 与策略停用位；配额用 PostgreSQL 原子条件 UPDATE 计数桶防多副本超卖；台账只记归因字段，不落提示词正文与密钥。管理面 `ai/llm-gateway` 限 JWT+ADMIN，且 `ai/llm-gateway` 已加入 `JWT_ONLY_API_KEY_PATHS`（`/v1` 不加 JWT-only 以保证 API Key 可达）。`/v1/chat/completions` 显式声明 `@WriteGuard("llm-gateway", { scope: "token" })` 并登记于 write-guard 钉死清单。

## 端点

- POST `/v1/chat/completions`（`acf_` API Key）— OpenAI 兼容聊天补全，支持非流式与 SSE 流式（`data: [DONE]`）
- GET `/v1/models`（`acf_` API Key）— 按 Key 白名单过滤后的可用模型列表
- GET/PUT `/ai/llm-gateway/aliases`（JWT+ADMIN）— 读取与整体保存稳定模型别名映射
- GET/PUT/DELETE `/ai/llm-gateway/policies`、`/ai/llm-gateway/policies/:apiKeyId`（JWT+ADMIN）— 查询、保存与删除 API Key 网关策略
- GET `/ai/llm-gateway/logs`（JWT+ADMIN）— 网关调用归因台账分页

## 数据表与一致性

- 迁移 `1790000000281-CreateLlmGatewayPoliciesAndLogs`：网关策略、速率计数桶与调用台账三张表（预留号 0282 未使用，up/down 对称）。
- 别名映射持久化于 `system_configs`；策略闸走 PG 条件 UPDATE 计数桶；白名单拒绝与超限额分别落 `denied`/`rate_limited` 台账。
- 真 PG 隔离库 `autoflow_w4_llm` 实测 8 场景通过（含 8 路并发抢限额 3 放行严格 ≤3 不超卖与流式 SSE）；错误码分片 `LLM_GATEWAY_CODES` 8 码已合并进全局目录。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/settings/llm-gateway/LlmGatewayPanel.tsx`（独立 ADMIN 路由 `/settings/llm-gateway`，i18n 单元 `llmGateway`）。
- 最高验收级别第 3 级（真实 PG 与并发计数断言）；外部真模型供应商未端到端联通（AiService 桩替换），未做浏览器验证。
