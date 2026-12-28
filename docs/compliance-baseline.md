# 合规基线

> **受众**：合规/安全评审、运维、开发 · **状态**：稳定 · **最后核对**：2026-12-28
> 一页说明 AutoCodeFlow 当前合规相关能力、代码证据与待补项；本页只描述代码现状，测评结论由正式报告给出。
> 安全策略见[安全策略](../SECURITY.md)，红线回归见[安全红线回归清单](SECURITY-REDLINE-CHECKLIST.md)。

## 一、等保二/三级映射

| 控制项 | 本仓映射 | 状态 | 代码证据 |
|---|---|---|---|
| 身份鉴别 | 本地账号密码经 bcrypt 校验；JWT access/refresh 双令牌；TOTP 二段验证；OIDC SSO 绑定/首登。 | 已有能力 | `apps/admin-api/src/modules/auth/auth.service.ts:69-153`、`auth.service.ts:162-243`、`auth.service.ts:618-662`、`apps/admin-api/src/modules/auth/oidc.service.ts:507-577`、`apps/admin-api/src/modules/auth/totp.util.ts:91` |
| 访问控制 | 全局 `RolesGuard` 校验 `UserRole`；项目成员角色 `viewer/editor/admin` 与写面档位判定。 | 已有能力 | `apps/admin-api/src/common/guards/roles.guard.ts:17-35`、`apps/admin-api/src/modules/project/entities/project-member.entity.ts:27-41`、`apps/admin-api/src/modules/project/project-access.service.ts:170-178` |
| 审计 | `audit_logs` append-only 触发器；Q7 180 天保留；列表/CSV/keyset 共用过滤与分页。 | 已有能力 | `apps/admin-api/src/modules/audit/audit.service.ts:120-142`、`audit.service.ts:165-173`、`audit.service.ts:410-483` |
| 数据完整性 | 执行产物清单带 `sha256`；提示指纹/工具指纹使用 canonical JSON + SHA-256。 | 已有能力（局部） | `apps/admin-api/src/modules/task/entities/task-execution.entity.ts:187-191`、`apps/admin-api/src/modules/task/dto/execution-callback.dto.ts:90-108`、`apps/admin-api/src/modules/agent/runtime/agent-runtime.service.ts:163-174`、`agent-runtime.service.ts:207-216` |
| 入侵防范 | HTTP(S) scheme、DNS、私网/环回/云元数据分层出站闸；任务沙箱默认 opt-in 并有 compose 守卫。 | 已有能力 | `apps/admin-api/src/common/utils/safe-http.util.ts:461-543`、`apps/executor-node/src/lib/ssrf-guard.ts:74-112`、`scripts/check-compose-sandbox.mjs:63-81`、`check-compose-sandbox.mjs:260-295` |

> 注：本表的“已有能力”指仓库实现存在；二/三级测评项是否达标仍由部署形态与测评材料决定。

## 二、日志留存

- **6 月口径**：Q7 以 `180 * 24 * 60 * 60 * 1000` 计算截止点，每日 02:05 执行；`retentionDelete` 是唯一审计删除实现，分批 5000 行，在事务内 `SET LOCAL app.bypass_audit_guard = 'on'` 后按 `createdAt < cutoff` 删除。证据：`apps/admin-api/src/modules/audit/audit.service.ts:120-142`、`apps/admin-api/src/modules/audit/audit.service.ts:165-173`。
- **查询与导出**：`findAllByKeyset` 使用 `(createdAt, id)` 行值比较，`total` 在游标谓词前取；审计列表、CSV、keyset 共用同一过滤装配。证据：`apps/admin-api/src/modules/audit/audit.service.ts:410-483`、`audit.service.ts:75-91`。
- **append-only 边界**：`trg_audit_logs_append_only` 拒绝 `UPDATE/DELETE`，只为 retention GUC 放行 `DELETE`；`trg_audit_logs_no_truncate` 语句级拒绝 `TRUNCATE`，无逃生门。证据：`apps/admin-api/src/migrations/1790000000006-AuditLogsAppendOnlyGuard.ts:38-60`、`apps/admin-api/src/migrations/1790000000057-AuditLogsNoTruncateGuard.ts:45-65`。
- **诚实边界**：DBA/表属主可 `ALTER TABLE ... DISABLE TRIGGER` 后改删，超级用户可 `SET session_replication_role=replica` 后改删；触发器层不覆盖这两类。部署侧需收敛应用账号权限，详见[运维手册·审计防篡改（SEC-10）](operations.md#审计防篡改sec-10)。证据：`apps/admin-api/src/migrations/1790000000057-AuditLogsNoTruncateGuard.ts:33-36`、`docs/operations.md:1351-1365`。
- **策略化留存**：除审计日志外，`/api/retention/*` 支持按数据类别配置保留策略、Legal Hold 冻结与 dry-run 清理扫描，详见第六节。

## 三、数据分类分级

| 类别 | 本仓现状 | 状态与建议 | 代码证据 |
|---|---|---|---|
| 业务数据（任务/执行/产物） | 任务、执行记录与执行参数入库；产物清单含裸文件名、字节数与 `sha256`。 | 已有能力：基础字段与摘要；建议补正式分级标签、归档与销毁口径。 | `apps/admin-api/src/modules/task/entities/task-execution.entity.ts:409-413`、`task-execution.entity.ts:187-191`、`apps/admin-api/src/modules/task/dto/execution-callback.dto.ts:90-108` |
| 凭据（SEC-02） | `enc:v1:<iv>:<tag>:<ciphertext>` 信封 + AES-256-GCM；生产环境启动期强制要求非空 `SEC_SECRETS_KEY`（缺则拒绝启动），非生产缺 key 时明文降级并告警；读面仅返回掩码。 | 已有能力：生产强制密钥与读面掩码；建议补正式密钥轮换流程与 KMS 托管。 | `apps/admin-api/src/common/utils/secret-crypto.util.ts:35-40`、`secret-crypto.util.ts:95-110`、`secret-crypto.util.ts:129-179`、`apps/admin-api/src/common/secrets/secrets-crypto.service.ts:30-74`、`apps/admin-api/src/config/configuration.ts` |
| 遥测（匿名 HMAC） | 系统总闸 + 实例 opt-in 双闸；`install_id/user_id` 由 HMAC-SHA256 派生，原始 64-hex 指纹在 DTO 被拒。 | 已有能力：匿名派生与默认关；建议明确遥测留存期与数据出境边界。 | `apps/admin-api/src/modules/agent/runtime/telemetry-optin.service.ts:8-13`、`telemetry-optin.service.ts:43-62`、`apps/admin-api/src/common/secrets/secrets-crypto.service.ts:157-163`、`apps/admin-api/src/modules/agent/dto/agent-telemetry.dto.ts:25-39`、`agent-telemetry.dto.ts:119-124` |

## 四、模型出域管控

| 项 | 当前姿态 | 状态与建议 | 代码证据 |
|---|---|---|---|
| provider 注册与路由校验 | 注册条目定义为“一个 OpenAI 兼容端点定义”（id、baseUrl、key、model、参数与能力位）；路由检查 `http(s)` 前缀、`enabled`、API Key、模型名及可选 `allowedModels/deniedModels/modelEnabled`；视频用途要求显式 `supportsVideo`。 | 已有能力：形态与模型准入；自定义 baseUrl 仍受通用出站闸、沙箱策略与 DLP 约束。 | `apps/admin-api/src/modules/ai/ai-providers.ts:10-15`、`ai-providers.ts:42-60`、`ai-providers.ts:188-192`、`apps/admin-api/src/modules/ai/ai-route.ts:140-175`、`ai-providers.ts:373-384`、`apps/admin-api/src/modules/ai/ai.service.ts:924-929` |
| 多协议 LLM 网关 | OpenAI 兼容面 `POST /api/v1/chat/completions`、`POST /api/v1/embeddings`、`GET /api/v1/models`，Anthropic 兼容面 `POST /api/v1/messages`；统一经 `LlmGatewayKeyGuard` 校验 `acf_…` API Key，执行键策略（启用态、模型白名单）、路由能力/会话粘性、预算上限、速率与并发限制，并写用量/成本台账。 | 已有能力：统一模型出域入口与配额/审计；网关写面由 `@WriteGuard("llm-gateway", { scope: "token" })` 声明。 | `apps/admin-api/src/modules/llm-gateway/llm-gateway.controller.ts`、`apps/admin-api/src/modules/llm-gateway/anthropic/anthropic-messages.controller.ts`、`apps/admin-api/src/modules/llm-gateway/llm-gateway-key.guard.ts` |
| 可逆脱敏掩码 | 管理面 `/api/ai/llm-gateway/masking-policy`（`GET` 读取、`PUT` 更新、`POST preview` 预览）为 ADMIN-only；对发往公有模型的敏感实体出域前掩码、回包流式还原（含 `tool_calls`），支持类别策略、白名单正则与术语表并记录策略指纹与变更审计。 | 已有能力：可逆脱敏与策略审计；策略热更新后新请求按新指纹生效。 | `apps/admin-api/src/modules/llm-gateway/masking/llm-masking.controller.ts`、`apps/admin-api/src/modules/llm-gateway/masking/llm-masking.service.ts`、`apps/admin-api/src/modules/llm-gateway/masking/reversible-masker.util.ts` |
| 出站防火墙与 DLP | `/api/guardrails/egress-firewall/presets`、`POST inspect`（≤256 KiB 线性 DLP 扫描 + 协议/内嵌凭据/SSRF 检查）、`POST test-policy`（≤25 条 URL 批量模拟，拒绝优先、云元数据无条件拦截）；全部为零副作用 dry-run，绝不回显明文密钥。 | 已有能力：出站检查、预设基线与批量策略模拟。 | `apps/admin-api/src/modules/guardrails/egress-firewall/egress-firewall.controller.ts`、`apps/admin-api/src/modules/guardrails/egress-firewall/egress-firewall.service.ts` |
| 沙箱策略矩阵 | `/api/sandbox-policies*` 支持 `global` / `project` / `employee` / `capability` 四级策略与 `POST resolve` 合成预览，按最严格优先求交；提供审计事件查询与执行器审计回传面（`POST /api/sandbox-policies/audit-events`，fail-closed 鉴权）。 | 已有能力：四级策略矩阵、策略合成与沙箱姿态审计；`..` 穿越与 `*`/协议前缀主机白名单被拒。 | `apps/admin-api/src/modules/sandbox-policy/sandbox-policy.controller.ts`、`apps/admin-api/src/modules/sandbox-policy/sandbox-policy.service.ts`、`apps/admin-api/src/modules/sandbox-policy/sandbox-policy.types.ts` |
| 多 Key 加密凭据池 | `/api/admin/llm-gateway/credential-pool/*`（`keys` 列表/创建/更新/删除、`simulate-route` 干跑路由模拟、`reset-circuit` 熔断重置）为 ADMIN-only；密钥经 `SecretsCryptoService` 信封加密落库，响应仅返回掩码与指纹，支持 RPM/TPM 限流、熔断与多 Key 轮转。 | 已有能力：加密存储、配额路由与熔断；可结合 `/api/quota-guardrails/*` 做跨作用域预算护栏。 | `apps/admin-api/src/modules/llm-gateway/credential-pool/credential-pool.controller.ts`、`apps/admin-api/src/modules/llm-gateway/credential-pool/credential-pool.service.ts`、`apps/admin-api/src/common/secrets/secrets-crypto.service.ts` |

## 五、SCIM 2.0 用户生命周期与待补清单

| 项 | 状态 | 说明 | 证据 |
|---|---|---|---|
| SCIM 2.0 用户/组同步 | 已实现（本仓能力） | 完整 SCIM 2.0 模块（已取代早期“不做 SCIM”的过渡表态）：管理面 `/api/scim/admin/tokens*`（仅 ADMIN：列表、状态、创建一次性明文令牌、吊销）；机器面 `/api/scim/v2/{ServiceProviderConfig,Users,Groups}` 支持用户查询/创建/更新与组同步；令牌仅接受 `scim_` 前缀，库内只存 SHA-256 摘要并通过 `timingSafeEqual` 恒时校验，5 个写端点带 `@WriteGuard(scope: "token")`，`active=false` 触发用户停用与审计，管理员账号受保护。 | `apps/admin-api/src/modules/scim/`、`apps/admin-api/src/modules/scim/scim-admin.controller.ts`、`apps/admin-api/src/modules/scim/scim-v2.controller.ts`、`apps/admin-api/src/modules/scim/guards/scim-token.guard.ts`、`apps/admin-api/src/modules/scim/scim-token.util.ts`、`docs/atlas/01-apps/admin-api/modules/scim.md` |
| 等保测评报告 | 待补，非本仓能力 | 本仓提供控制实现与代码证据；正式测评/备案材料由测评机构与部署方产出。 | 代码证据：本页第一、二节逐项锚点 |
| 数据出境评估 | 待补，非本仓能力 | AI provider baseUrl 可由企业自定义；供应商地域、跨境传输与评估结论由部署方按实际接入完成。 | 代码证据：`apps/admin-api/src/modules/ai/ai-providers.ts:10-15`、`ai-providers.ts:188-192` |

## 六、合规取证、巡检与证据归档

| 能力 | 接口与行为 | 代码证据 |
|---|---|---|
| 合规证据导出与哈希链校验 | `POST /api/audit/compliance-export/generate`（ADMIN）：按 `soc2` / `iso27001` / `general` 框架导出 `json` 或 `markdown` 合规取证档案，跨 `audit_logs` / `agent_approvals` / `approval_auto_policy_rules` 按 `(timestamp ASC, id ASC)` 排序、`sanitizeSecrets` 深度脱敏并链接 SHA-256 哈希链，时间窗口上限 90 天、最多 2000 条，写元数据审计 `audit.compliance_bundle.export`。`POST /api/audit/compliance-export/verify`（ADMIN）：逐条重算链式 SHA-256 并校验规范序与链头根哈希，精确报告首次失配位置。 | `apps/admin-api/src/modules/audit/compliance-export/compliance-export.controller.ts`、`apps/admin-api/src/modules/audit/compliance-export/compliance-export.service.ts` |
| 证据包归档 | `/api/evidence-packs`（仅 ADMIN）：创建/列表/详情/下载/封存/校验；证据包正文脱敏并以 canonical JSON 计算 `sha256`，封存默认赋予 180 天合规保护期；下载响应以 `X-Evidence-Sha256`、`X-Evidence-Status` 头返回校验摘要，`GET /api/evidence-packs/:id/verify` 以恒时比较核验完整性与大小。 | `apps/admin-api/src/modules/evidence-packs/evidence-packs.controller.ts`、`apps/admin-api/src/modules/evidence-packs/evidence-packs.service.ts` |
| 合规态势体检 | `GET /api/evidence-packs/compliance-posture` 与 `GET /api/evidence-packs/compliance-posture/export`（ADMIN）：按 10 项治理控制点计算加权得分、等级（A/B/C）与修复建议，并导出 Markdown 就绪报告。10 项控制点：沙箱隔离策略覆盖（12）、出站护栏与内容安全启用（12）、临期/失效凭据清零（12）、MCP 外部服务探活健康（10）、预算帽与燃尽告警配置（10）、审批策略与 SLA 催办覆盖（10）、Kill-Switch 紧急停机闸就绪（8）、高危工具边界守卫（12）、数据保留策略与法律保全（7）、防篡改审计链与证据归档就绪（7）。 | `apps/admin-api/src/modules/evidence-packs/compliance-posture/compliance-posture.controller.ts`、`apps/admin-api/src/modules/evidence-packs/compliance-posture/compliance-posture.service.ts` |
| 合规巡检与豁免 | `/api/compliance-checks/*`：模板（1~100 项检查、`low/medium/high` 严重级）、运行快照、逐项结果与模板统计（最近 20 次已完成运行通过率）；`/api/compliance-checks/waivers` 支持对未通过结果申请风险接受（仅运行发起人或 ADMIN 申请、结果须 `passed=false`、到期时间须在未来、同结果重复申请 409），批准/驳回仅 ADMIN，可取消，过期自动收敛为 `expired` 并全程写审计。 | `apps/admin-api/src/modules/compliance-checks/compliance-checks.controller.ts`、`apps/admin-api/src/modules/compliance-checks/compliance-waiver.controller.ts`、`apps/admin-api/src/modules/compliance-checks/compliance-waiver.service.ts` |

## 七、数据留存、法律保留、隐私请求与权限复核

| 能力 | 接口与行为 | 代码证据 |
|---|---|---|
| 数据保留策略与 Legal Hold | `/api/retention/*`（仅 ADMIN）：`GET/PUT /policies(/:dataClass)` 管理 `audit_logs` / `execution_log_lines` / `llm_gateway_call_logs` / `task_executions` 的保留天数与启停；`GET/POST /holds` 与 `POST /holds/:id/release` 维护法律保留（可按数据类/用户/任务/员工冻结清理）；`POST /sweep` 支持 dry-run 预览删除，按类别分批扫描并跳过受活跃 Legal Hold 保护的行（返回 `skippedByHold`）；审计 `data_retention.*`。 | `apps/admin-api/src/modules/data-retention/data-retention.controller.ts`、`apps/admin-api/src/modules/data-retention/data-retention.service.ts` |
| 隐私主体导出/擦除（DSAR） | `/api/privacy-requests*`：本人可申请 `export`，`erasure` 仅 ADMIN 可发起且必须携带确认串 `ERASE <subjectUserId>`；同一主体同时仅允许一条 `pending/approved/processing` 请求（重复 409）；审批须另一名管理员（自批 403 `SELF_APPROVAL`）；执行时 export 生成白名单字段 JSON 快照（总量上限 5MB），erasure 在单事务内匿名化目标用户（email 重写为匿名地址、可选资料字段置空，审计历史保留），完成后可下载导出快照。 | `apps/admin-api/src/modules/privacy/privacy.controller.ts`、`docs/atlas/01-apps/admin-api/modules/privacy.md` |
| 权限复核与职责分离 | `/api/access-reviews*`（仅 ADMIN）：创建复核活动（`draft`）→ 启动时快照全部生效 `employee_grant` 授权 → 逐项决策 `keep`/`revoke`（`revoke` 同步撤销底层授权）→ 完成/取消，全程写审计 `access_review.*`。`SOD_SELF_APPROVAL` 取值 `enforce`（默认）/ `warn`，在高风险审批中阻断申请人对本人提交单据的自批，并记录相应审计事件。 | `apps/admin-api/src/modules/access-review/access-review.controller.ts`、`apps/admin-api/src/common/authz/sod.util.ts`、`apps/admin-api/src/config/configuration.ts` |