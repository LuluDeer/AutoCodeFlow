# mcp-client 模块 — 入站 MCP 客户端桥（MCP Client）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/mcp-client

## 职责与权限边界

把外部 MCP 服务器（Streamable HTTP JSON-RPC，纯 axios 实现，零新增 npm 依赖）注册为平台可管理的工具来源，并通过两个静态元工具桥接给 Agent。

全部管理端点 ADMIN + JWT（`mcp-servers` 已加入 `JWT_ONLY_API_KEY_PATHS`）。Agent 侧通过 `list_mcp_tools`（read）与 `call_mcp_tool`（write，默认逐次审批）调用外部工具。

## 端点

- GET /mcp-servers / GET /mcp-servers/:id — 分页列表 / 详情（只回 hasToken，不回 token 明文）
- POST /mcp-servers / PATCH /mcp-servers/:id / DELETE /mcp-servers/:id — 登记 / 更新 / 删除并清理 secret
- POST /mcp-servers/:id/connect — 握手测试并刷新 toolsCache（失败落 status=error 与脱敏 lastError）
- POST /mcp-servers/:id/invoke — 管理员手动试调工具（同走 SSRF/超时/字节上限）

## 数据表与一致性

- 主表：`mcp_client_servers`；关联表/存储：`system_configs（secret 键）`。迁移 DDL 与实体属性名按 camelCase 双引号列对齐（跨模块配置键除外）。
- Bearer Token 存 `SystemConfigService` secret（`mcp.client.<id>.token`），表内不存明文。SSRF 默认拒回环/私网；ADMIN 可开 `allowPrivateNetwork`，但 `169.254.0.0/16` 云元数据地址恒拒，`maxRedirects: 0`。Agent 侧 `ToolBinderService` 经 ModuleRef 惰性取本服务。

## Web 入口与验收说明

- Web 路由与 API 前缀见 `apps/admin-web/src/router.tsx`（本模块 API 路由主前缀 `mcp-servers`）。
- 模块含聚焦单测/纯函数测试；本批另做了真 PG 迁移与全 AppModule 真进程引导验证，本轮实测与交接验收口径见 `docs/AGENT_HANDOFF.md`「本次交接」段。
