# 跨服务流程（04-flows）

> 所属: docs/atlas/04-flows · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src/modules/、apps/executor-node/src/、apps/executor-python/、apps/executor-desktop/src/

单个应用内部讲不清、必须跨组件才说得通的关键链路，均带时序图或控制面/执行面边界说明。

## 已有专题流程文档

| 文档 | 内容 |
|---|---|
| [task-lifecycle.md](task-lifecycle.md) | 脚本任务从创建到执行完成的全链路 |
| [sop-lifecycle.md](sop-lifecycle.md) | SOP 草稿 → 四眼发布 → 指派 → 执行器拉取 → 执行 → 澄清 → 机器验收 → 修订 |
| [executor-registration.md](executor-registration.md) | 执行器注册 / 心跳 / 身份 |
| [execution-callback.md](execution-callback.md) | 回调 / 日志 / 产物上报 |
| [approval-flow.md](approval-flow.md) | 审批治理全链：DEP-04 部署审批 + 统一审批中心、自动放行策略与熔断、SLA 升级、审批委托、IM 交互审批卡片 |
| [notification-flow.md](notification-flow.md) | 通知链路 |
| [security-model.md](security-model.md) | 认证与信任链全景（JWT / API Key / OAuth `aca_` / SCIM / 凭据库 / 权限规则 / 沙箱 / 护栏 / LLM 可逆脱敏） |

## 扩展端到端业务链索引（代码已落地）

以下跨组件链路已随 Wave 演进落地，详细控制器与数据面见各对应模块源码及 [01-apps/admin-api/README.md](../01-apps/admin-api/README.md)：

| 链路主题 | 核心组件与落点 | 关键边界与机制 |
|---|---|---|
| **数字员工端到端（含 `personal-node` 与圆桌协作）** | `apps/admin-api/src/modules/employee`、`apps/admin-api/src/modules/node`、`apps/executor-desktop/src/main/personal-node`、`apps/admin-api/src/modules/employee-roundtable` | 员工工位会话（`EmployeeDeskService.startSession`）基于发布版本 × 授权交集（`E ∩ G`）投影工具；桌面端个人节点通过设备指纹绑定与配对审批（`/api/nodes/pairing-requests`、`/api/nodes/:id/declare-surface`）安全接入执行面；多员工协作走圆桌房间（`/api/roundtables`），支持多轮发言、自动产出结构化会议纪要与归档，配合 24×7 排班与交接简报闭环值守。 |
| **IM 战情室与认证邮件入站触发** | `apps/admin-api/src/modules/im-warroom`、`apps/admin-api/src/modules/approval-im`、`apps/admin-api/src/modules/inbound-email` | IM 战情室对群消息做通道级防抖缓冲聚合，并支持交互式审批卡片（`allow_interactive_approvals` 默认关闭、单次 `action_nonce` 防重放，见 [approval-flow.md](approval-flow.md)）；认证邮件触发器通过 IMAP 单调 UID 高水位拉取，经 SPF/DKIM 与发件人白名单校验后，以不可信来源隔离围栏注入受限只读会话，硬拒绝高危写工具。 |
| **LLM 网关与双向内容护栏链** | `apps/admin-api/src/modules/llm-gateway`、`apps/admin-api/src/modules/llm-gateway/masking`、`apps/admin-api/src/modules/guardrails` | 统一代理上游 LLM 请求：支持多账号加密凭据池与 RPM/TPM/日预算配额路由、熔断冷却与影子流量对照；出站前执行可逆 PII/密钥脱敏（入站还原占位符），叠加双向内容护栏与出站 DLP/SSRF 防火墙（详见 [security-model.md](security-model.md)）。 |
