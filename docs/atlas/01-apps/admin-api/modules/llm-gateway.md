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


## Wave 5 增量（2026-12-24，R42）

- **能力前置筛选与粘性路由**：`system_configs` 键 `llmGateway.capabilities` 存模型上下文窗口/视觉能力（未登记保守放行；视觉请求剔除 `visionSupported=false`、超窗剔除 `contextWindow` 不足模型）；`x-llm-session` 头 → `user` 字段 → Key 主体构造粘性键，绑定存 `system_configs` 的 `llmGateway.routeBindings`（TTL 默认 1800s，目标禁用/出域重选覆写，无进程内缓存）。
- **Key 有效期与并发闸**：有效期复用 `api_keys.expiresAt`（过期 401）；`llm-gateway-key-policy` 新列 `maxConcurrentRequests`（迁移 `1790000000290`，`NULL` 不限）复用速率桶表 `windowKey='concurrency'` 做 PG 单行条件 UPDATE 原子认领、finally 释放（真 PG 实测 4 并发限 2 只放行 2，释放后计数归 0）。
- **新增管理端点**：`GET/PUT /ai/llm-gateway/capabilities`；策略视图带并发上限与有效期；前端面板新增「模型能力」Tab。`temperature` 边界：下游 `MultimodalRequest` 无 `temperature` 字段，当前只透传 `max_tokens`→`maxTokens`，其余采样参数不转发（如实记边界）。多副本下绑定表 JSONB 整体 upsert 有 last-write-wins 窗口。真 PG 验收 `verify-w5-llm.spec.ts` 7/7（含本地 HTTP stub 非流式/SSE/上游 502）。
