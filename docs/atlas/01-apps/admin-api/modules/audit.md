# audit 模块 — 审计日志

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-27 · 对应代码: apps/admin-api/src/modules/audit

## 职责

平台级操作留痕：`AuditService.log()` 是全应用唯一的审计写入口；查询与 CSV 导出仅限 ADMIN。表级 append-only 保护（PG 触发器）保证审计行不可改删，仅保留一个受控的保留期清理通道。

## 目录结构与关键文件

```text
modules/audit/
├── audit.module.ts        装配；export AuditService（被 8+ 个模块 import）
├── audit.controller.ts    @Controller("audit") 查询/导出（ADMIN-only）
├── audit.service.ts       log() / findAll / exportCsv / retention 清理
├── entities/audit-log.entity.ts  AuditLog 实体（audit_logs 表）
└── dto/audit-query.dto.ts 分页 + 过滤 DTO
```

`AuditLog` 字段：`userId`、`username`、`action`（如 `auth.login`、`user.create`、`apikey.create`）、`resource`、`resourceId`、`detail`（jsonb，GIN 索引 `idx_audit_log_detail_gin`）、`ip`、`result`（默认 `success`）、`createdAt`（索引）。

## 路由（controller 前缀 `audit`，均 JWT + `@Roles(ADMIN)`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/audit` | 分页查询；过滤：`action` / `resource` / `resourceId` / `username` / `userId` / `startTime` / `endTime`（AUTH-05：`(resource, resourceId)` 对是收敛后的过滤维度） |
| GET | `/audit/export` | CSV 导出（同过滤条件，上限 10000 行，`Content-Disposition: attachment; filename="audit-logs.csv"`） |

## 关键机制

### 写入（log）

`log(payload: AuditLogPayload)` 只做一条 INSERT，`result` 缺省 `success`。payload 契约：

```ts
interface AuditLogPayload {
  userId?: number;        // 机器面（如 webhook）可省
  username?: string;
  action: string;         // 必填，<域>.<动作> 风格
  resource?: string;
  resourceId?: string;
  detail?: Record<string, any>;  // jsonb，GIN 索引支持 @> 包含查询（D-04）
  ip?: string;
  result?: "success" | "failure";
}
```

调用方普遍采用 **fail-open** 模式——审计写失败只 warn，不阻断主流程（auth/api-keys 的 `.catch` 与 `safeAudit` 包装都是此惯例）。

### append-only 保护（SEC-10，迁移 `1790000000006`）

```text
audit_logs 上有 BEFORE UPDATE OR DELETE 触发器 → RAISE EXCEPTION
唯一放行点：audit.service.retentionDelete()
  事务内 SET LOCAL app.bypass_audit_guard = 'on'   ← 会话 GUC，提交即失效
  → DELETE ... WHERE createdAt < now()-180d
```

绕过面收敛为"能直连 DB 且显式开该 GUC 的进程"；应用代码里**不要**对 audit_logs 做 UPDATE/DELETE，会被触发器拒绝。

### 保留期清理

每日 02:05 `@Cron("0 5 2 * * *")` 执行 `cleanupOldAuditLogs`：删除 180 天前的行（走上面的 bypass 事务），清理动作本身只写服务日志，避免审计递归。

## 谁在写审计（**由代码生成，勿手改**）

下表由 `scripts/check-audit-actions-doc.mjs` 从 `apps/admin-api/src/**/*.ts` 里抽**三种写入形态**的字面量校验：
`action: "<域>.<动作>"`（直接写 `log({ action, … })`）、`auditHighRisk("<域>.<动作>", …)` 的**调用点**，
以及**任何函数名含 audit 的调用**的首个字符串字面量实参（`writeTransitionAudit("deployment.rollback", …)` /
`writeApprovalAudit("deployment.reject", …)` 这类透传包装，**允许跨行**）。判据始终是"扫到的必须进表格"，
不是"认了函数名就放行"。**代码里新增一个 action 而文档没同步，守卫会红**（反向不校验——文档可以记录历史动作）。

共 **395** 个 action / **89** 个域（2026-12-30 Wave 64 补 1 个 action：交付回执重放 `employee_delivery.notice_replay`（detail 补 noticeStatus / noticeError，fail-open）；2026-12-29 Wave 63 补 2 个 action / 2 个新域：employee_delivery.reply / employee_onboarding.apply；Wave 62 补 4 个 action / 新域 chat_group：`chat_group.create` / `.member_update` / `.archive` / `.message_delegate`；Wave 61 补 2 个 action：群席位档位更新 `roundtable.seat_update` / 员工群消息 `roundtable.employee_message`；Wave 60 补 3 个 action：预装 App 绑定应用 `builtin_app.binding.apply`、受控销毁操作 `data_retention.closure_start` / `data_retention.closure_advance`；2026-12-29 Wave 59 补 4 个 action：圆桌决议行动项转待受理委派 `roundtable.delegate_action_item`、员工会话定时创建/取消 `personal_automation.employee_schedule.create` / `.cancel`；另补 1 个 action：部署审批超时释放 `deployment.approval_timeout`；2026-12-27 Wave 58 补 6 个域 21 个 action：IM 作战室通道绑定增删改与交互式审批卡片裁决、数字员工 24x7 排班增删改与交接简报生成、LLM 凭据池密钥增删改与熔断复位、SOP 配方模板增删改与草稿实例化、事件驱动自动化规则增删改、过期记忆批量结晶归档、知识检索引用事实核验；2026-12-27 Wave 57 补 9 个域 23 个 action：虚拟 MCP Hub 配置增删改与工具调用代理、多数字员工圆桌创建/结案/归档、外部问题源排查创建/漂移对账/恢复/受控回写、自主目标执行控制器启动/微调/停止、入站认证邮件触发器增删改、脱敏诊断包导出、知识库批量上传与陈旧重分块、Plan-to-Crew 协作派发与探索图人工注脚及行内编辑分支；2026-12-27 Wave 56 补 7 个域 17 个 action：上下文预算置顶更新、合规证据包哈希链导出、事件作战室创建/更新/复盘导出、知识库新鲜度策略/核验/重建索引、多作用域 AI 预算护栏增删改、自动化 Runbook 套件安装与自定义注册、出站 Webhook Outbox 入队/重放/熔断复位；2026-12-27 Wave 55 补 6 个域 18 个 action：LLM 网关目录同步与灰度影子规则、计划卡逐步骤决策与进度更新、条件审批自动放行与熔断、数字员工活动回放导出、保存视图与步骤标签、项目级 AI 默认配置；2026-12-26 Wave 53–54 补 5 个域 20 个 action：上下文压缩应用与回放夹具导出、知识检索分块检视、权限规则增删改与重排、主动运维简报排程与执行、编排共享黑板写入/删除、Agent 主题总线订阅管理、员工灰度影子演练与裁决；2026-12-26 Wave 45–52 补 10 个域 62 个 action：ask_user/会话蒸馏、AI 备选策略与路由、能力配置与安装回滚、预算预警、员工环境绑定与输入 Schema、值守章程加固、员工自进化、跨环境配置晋升、IM 配对与吊销、入站触发重放、MCP OAuth 与工具漂移、记忆资产桥与整合回滚、虚拟模型预设、个人节点配对与命令面、提示词片段版本、运行时运维公告与清理、订阅死信批量重放；2026-12-26 W43-A 补 1 个 action：员工复职（`employee.reactivate`）；2026-12-26 W41-B 补 1 个域 1 个 action：会话只读交接（`agent.session.assign`，写审计与站内通知均 fail-open，detail 记 sessionId / previousAssignedToUserId / assignedToUserId / assignedToUsername）；2026-12-26 R77 Wave 40 补 1 个 action：钉死任务一次性改派（`task.retryExecution`，覆写目标执行器重投）；2026-12-26 R71 Wave 34 补 1 个 action：超时请示升级（`decision.escalate`，主管接管或落人工；2026-12-26 R70 Wave 33 补 1 个域 2 个 action：员工写私有记忆、入站内容被护栏拦截；2026-12-25 R52 Wave 15 补 1 个域 10 个 action：授权复核活动、合规风险接受单、个人自动化通知载荷脱敏；2026-12-24 R48 Wave 11 补 2 个域 6 个 action：通知脱敏审计、审批策略指纹与会议结论；2026-12-24 R46 Wave 9 补 3 个域 6 个 action：运行质量汇总、文档批注锚点、合规证据链、护栏脱敏审计；2026-12-24 R44 Wave 7 补 10 个域 44 个 action：公司公告、采集定时同步、内容安全护栏、员工评测、换班申请、意见反馈箱、文档评论、服务台申请、合规巡检、个人自动化；2026-12-24 R43 Wave 6 补 9 个域 44 个 action：审批外出委托、班次交接、入职清单、回答反馈、提示词库、知识库网页导入、文档复审、隐私请求、会议纪要；同期 `kb-doc` 与 `workbench_pin` 先例已随表登记（2026-12-23 R39 补：应用授权 P0-2 新增 `authorization` 域
（`grant` / `deny` / `revoke` / `token.issue`）、用户凭据库 P0-3 新增 `credential` 域
（`create` / `rotate` / `revoke` / `grant` / `grant.revoke`）、技能市场 P0-2 / P1-1 给
`capability` 域补 `version.publish` / `version.yank` / `version.rollback` / `review.upsert`、
A2A P0-4 给 `apikey` 域补 `set_principal` ⇒ 144→158 action、26→28 域；两个新域的 detail
**都不落凭据明文、哈希或令牌值**（只记行 id、凭据类型、目标主机与原因类别），同 `apikey.*` 口径。
2026-12-23 补：P0-4 安装/卸载语义给 `capability` 域新增
`install` / `uninstall` ⇒ 142→144 action、域数不变；该域 detail 只记
`scopeType` / `scopeId` / `version` / 能力 key，不落清单原文。
2026-12-23 补：P0-1 接入客户端注册表新增 `appclient` 域
（`create` / `revoke` / `update_redirect_uris`）⇒ 139→142 action、25→26 域；
该域 detail **不落 secret 明文与哈希**，只记 `secretPrefix`，同 `apikey.*` 口径。
2026-10-29 补：此前扫描器只认 `action: "…"`，executor 那三个高危操作的
调用点——`auditHighRisk("executor.rotate_token" | "executor.delete" | "executor.install_cmd_viewed", …)`——
一条都扫不到，于是「代码 73 / 表格 74」长期差一条、守卫照样绿；现在认第二个入口，两边应当**相等**。
同轮还补了 camelCase：正则此前只认小写，5 个 camelCase action 一直是盲区）。
2026-11-04 补**第三条形态**：`writeTransitionAudit(…)` / `writeApprovalAudit(…)` 这两族透传包装此前一条都扫不到
（它们不含 `auditHighRisk` 字样），于是 deployment 的 `cancel`/`delete`/`reject`/`rollback` 四个动作长期
"代码在写、表格没记、守卫仍绿"（文档 77 / 后端 81）。现在按"名字含 audit + 首参是 `<域>.<动作>` 字面量"
的**形态**收集（不再维护函数名白名单），两侧相等为 81。

> 这两个数字由 `check-audit-actions-doc.mjs --selftest` 的判据核对：**表格是事实源**，头部与表格
> 不符即红（含句子被改写/删除）。加 action 时先改表格，再让头部跟上——别手抄代码里的个数。

| 域 | action |
|---|---|
| `access_review` | `access_review.cancel` · `access_review.complete` · `access_review.create` · `access_review.item_decided` · `access_review.start` |
| `agent` | `agent.ask_user.answered` · `agent.compaction.apply` · `agent.replay_fixture.export` · `agent.session.assign` · `agent.session.crystallize_personal_automation` · `agent.session.crystallize_sop_draft` |
| `agent_context` | `agent_context.pins_update` |
| `agent_goal_controller` | `agent_goal_controller.nudge` · `agent_goal_controller.start` · `agent_goal_controller.stop` |
| `agent_mind_map` | `agent_mind_map.operator_ops` |
| `agent_plan` | `agent_plan.crew_dispatch` · `agent_plan.step_decisions.apply` · `agent_plan.step_progress.update` |
| `agent_session` | `agent_session.edit_fork` |
| `agent_step_tag` | `agent_step_tag.delete` · `agent_step_tag.upsert` |
| `agent_topic_bus` | `agent_topic_bus.create` · `agent_topic_bus.delete` · `agent_topic_bus.update` |
| `ai` | `ai.fallback.exhausted` · `ai.fallback.policy.saved` · `ai.fallback.routed` · `ai.fallback.saved` |
| `ai_defaults` | `ai_defaults.project.update` |
| `apikey` | `apikey.auth_failure` · `apikey.create` · `apikey.delete` · `apikey.revoke` · `apikey.rotate` · `apikey.set_principal` · `apikey.set_spend_limit` · `apikey.used` |
| `appclient` | `appclient.create` · `appclient.revoke` · `appclient.update_redirect_uris` |
| `application` | `application.create` · `application.delete` · `application.deploy` · `application.remove.fanout` · `application.update` |
| `approval_auto_policy` | `approval_auto_policy.breaker_tripped` · `approval_auto_policy.create` · `approval_auto_policy.delete` · `approval_auto_policy.reset_breaker` · `approval_auto_policy.update` |
| `approval_center` | `approval_center.batch_decision` · `approval_center.cosign_rejected` · `approval_center.cosign_required` |
| `artifact` | `artifact.download` |
| `asset_transfer` | `asset_transfer.confirm` · `asset_transfer.create` |
| `audit` | `audit.compliance_bundle.export` |
| `auth` | `auth.login` · `auth.logout` · `auth.session.revoke` · `auth.session.revoke_others` · `auth.totp.challenge` · `auth.totp.disable` · `auth.totp.enable` · `auth.totp.setup` |
| `authorization` | `authorization.deny` · `authorization.grant` · `authorization.refresh.replay` · `authorization.revoke` · `authorization.token.issue` |
| `builtin_app` | `builtin_app.binding.apply` |
| `automation_rule` | `automation_rule.create` · `automation_rule.delete` · `automation_rule.update` |
| `briefing_schedules` | `briefing_schedules.create` · `briefing_schedules.delete` · `briefing_schedules.run` · `briefing_schedules.update` |
| `bulk_ops` | `bulk_ops.delegations_cancel` · `bulk_ops.notifications` · `bulk_ops.work_items` |
| `capability` | `capability.config_update` · `capability.create` · `capability.degraded` · `capability.delete` · `capability.install` · `capability.installation.rollback` · `capability.provider_denied` · `capability.review.upsert` · `capability.sla_breach` · `capability.transfer` · `capability.uninstall` · `capability.update` · `capability.version.publish` · `capability.version.publish_blocked` · `capability.version.rollback` · `capability.version.security_scan` · `capability.version.yank` |
| `chat_group` | `chat_group.archive` · `chat_group.create` · `chat_group.member_update` · `chat_group.message_delegate` |
| `config` | `config.create` · `config.delete` · `config.update` |
| `cost_attribution` | `cost_attribution.budget_alert_triggered` |
| `credential` | `credential.create` · `credential.grant` · `credential.grant.revoke` · `credential.refresh.success` · `credential.revoke` · `credential.rotate` |
| `data_retention` | `data_retention.closure_advance` · `data_retention.closure_start` · `data_retention.hold_create` · `data_retention.hold_release` · `data_retention.policy_update` · `data_retention.sweep` |
| `decision` | `decision.escalate` · `decision.override` · `decision.raise` · `decision.resolve` |
| `deployment` | `deployment.approval_timeout` · `deployment.approve` · `deployment.cancel` · `deployment.delete` · `deployment.reject` · `deployment.rollback` · `deployment.stop` |
| `employee` | `employee.activity_replay.export` · `employee.archive` · `employee.create` · `employee.env_binding.remove` · `employee.env_binding.runtime_credential_skipped` · `employee.grant.batch_create` · `employee.grant.batch_revoke` · `employee.grant.create` · `employee.grant.expire` · `employee.grant.quota.updated` · `employee.grant.request.approve` · `employee.grant.request.cancel` · `employee.grant.request.create` · `employee.grant.request.reject` · `employee.grant.revoke` · `employee.input_schema.update` · `employee.memory.create` · `employee.memory.delete` · `employee.memory.episode` · `employee.memory.experience` · `employee.memory.promote` · `employee.memory.promote_reject` · `employee.memory.promote_request` · `employee.memory.remember` · `employee.memory.update` · `employee.reactivate` · `employee.run` · `employee.session.start` · `employee.task_board.create` · `employee.task_board.update` · `employee.version.publish` |
| `employee_delivery` | `employee_delivery.notice_replay` · `employee_delivery.reply` |
| `employee_onboarding` | `employee_onboarding.apply` |
| `employee_duty` | `employee_duty.charter.stepdown_flagged` · `employee_duty.charter.work_item_capped` |
| `employee_evolution` | `employee_evolution.proposal.approve` · `employee_evolution.proposal.create` · `employee_evolution.proposal.reject` · `employee_evolution.reflect` · `employee_evolution.salience.threshold_crossed` |
| `employee_goal` | `employee_goal.create` · `employee_goal.milestone.add` · `employee_goal.milestone.remove` · `employee_goal.milestone.toggle` · `employee_goal.milestone.update` · `employee_goal.update` |
| `employee_shadow` | `employee_shadow.campaign.create` · `employee_shadow.campaign.promote` · `employee_shadow.campaign.update` · `employee_shadow.comparison.verdict` |
| `env_promotion` | `env_promotion.bundle.apply` · `env_promotion.bundle.approve` · `env_promotion.bundle.create` · `env_promotion.bundle.import` · `env_promotion.bundle.reject` · `env_promotion.bundle.rollback` · `env_promotion.bundle.submit` |
| `executor` | `executor.cleanup_skipped` · `executor.delete` · `executor.install_cmd_viewed` · `executor.rotate_token` |
| `executor_network_policy` | `executor_network_policy.upsert` |
| `guardrails` | `guardrails.inbound_blocked` |
| `health` | `health.diagnostic_bundle.export` |
| `im_identity` | `im_identity.bind` · `im_identity.revoke` |
| `im_pairing` | `im_pairing.approve` · `im_pairing.deny` |
| `im_warroom` | `im_warroom.binding_create` · `im_warroom.binding_delete` · `im_warroom.binding_update` · `im_warroom.card_decision` |
| `inbound_email` | `inbound_email.create` · `inbound_email.delete` · `inbound_email.update` |
| `inbound_trigger` | `inbound_trigger.delivery.replay` |
| `incident_war_room` | `incident_war_room.create` · `incident_war_room.postmortem_export` · `incident_war_room.update` |
| `kb_batch` | `kb_batch.reindex_stale` · `kb_batch.upload` |
| `kb_retrieval` | `kb_retrieval.answer` · `kb_retrieval.chunks_rebuilt` · `kb_retrieval.grounding_verify` · `kb_retrieval.inspect` · `kb_retrieval.query` |
| `kb_watch` | `kb_watch.policy_upsert` · `kb_watch.request_reindex` · `kb_watch.verify_fresh` |
| `llm_credential_pool` | `llm_credential_pool.create` · `llm_credential_pool.delete` · `llm_credential_pool.reset_circuit` · `llm_credential_pool.update` |
| `llm_gateway` | `llm_gateway.catalog.sync` · `llm_gateway.shadow.create` · `llm_gateway.shadow.delete` · `llm_gateway.shadow.update` |
| `mcp_hub` | `mcp_hub.profile_create` · `mcp_hub.profile_delete` · `mcp_hub.profile_update` · `mcp_hub.tool_call` |
| `mcp_server` | `mcp_server.oauth_authorized` · `mcp_server.oauth_exchange_failed` · `mcp_server.oauth_fingerprint_mismatch` · `mcp_server.oauth_refresh_failed` · `mcp_server.oauth_refreshed` · `mcp_server.oauth_revoked` · `mcp_server.oauth_started` · `mcp_server.tools_drift_detected` |
| `member` | `member.grant` · `member.revoke` · `member.update` |
| `memory_crystallizer` | `memory_crystallizer.archive_stale` |
| `memory_governance` | `memory_governance.archive` · `memory_governance.auto_score` · `memory_governance.memory_consolidate` · `memory_governance.memory_consolidate_rollback` · `memory_governance.merge` · `memory_governance.promote_to_kb` · `memory_governance.propose_sop_amendment` · `memory_governance.restore` · `memory_governance.review_approve` · `memory_governance.review_reject` · `memory_governance.review_submit` · `memory_governance.session_feedback` |
| `memory_provenance` | `memory_provenance.forget_by_session` · `memory_provenance.origin_recorded` |
| `model_preset` | `model_preset.create` · `model_preset.delete` · `model_preset.restore` · `model_preset.update` |
| `node` | `node.dispatch.denied` · `node.executor.bind` · `node.executor.unbind` · `node.pairing.approve` · `node.pairing.reject` · `node.pairing.requested` · `node.pairing.superseded` · `node.surface.approve` · `node.surface.declare` |
| `notification` | `notification.channel.update` · `notification.payload_redacted` · `notification.silence.create` · `notification.silence.delete` · `notification.silenced` |
| `operation_quality` | `operation_quality.snapshot_generate` |
| `orchestration` | `orchestration.blackboard.delete` · `orchestration.blackboard.upsert` |
| `permission_rules` | `permission_rules.create` · `permission_rules.delete` · `permission_rules.reorder` · `permission_rules.update` |
| `personal_automation` | `personal_automation.employee_schedule.cancel` · `personal_automation.employee_schedule.create` · `personal_automation.payload_redacted` |
| `project` | `project.create` · `project.delete` · `project.update` |
| `prompt_snippet` | `prompt_snippet.create` · `prompt_snippet.delete` · `prompt_snippet.import_local` · `prompt_snippet.restore_version` · `prompt_snippet.update` |
| `quota_guardrail` | `quota_guardrail.create` · `quota_guardrail.delete` · `quota_guardrail.update` |
| `registry` | `registry.npm.list` · `registry.pypi.upload` |
| `roundtable` | `roundtable.archive` · `roundtable.conclude` · `roundtable.create` · `roundtable.delegate_action_item` · `roundtable.employee_message` · `roundtable.seat_update` |
| `run_preset` | `run_preset.create` · `run_preset.delete` · `run_preset.run` · `run_preset.run_adhoc` · `run_preset.schedule_create` · `run_preset.schedule_delete` · `run_preset.schedule_toggle` · `run_preset.schedule_update` · `run_preset.update` |
| `runbook_pack` | `runbook_pack.custom_create` · `runbook_pack.install` |
| `runtime_ops` | `runtime_ops.banner.create` · `runtime_ops.banner.delete` · `runtime_ops.banner.update` · `runtime_ops.storage.cleanup` |
| `saved_view` | `saved_view.create` · `saved_view.delete` · `saved_view.update` |
| `scim` | `scim.group_sync` · `scim.token_create` · `scim.token_revoke` · `scim.user_deactivated` · `scim.user_provisioned` |
| `shift_roster` | `shift_roster.create` · `shift_roster.delete` · `shift_roster.handoff_generate` · `shift_roster.update` |
| `sop` | `sop.assign` · `sop.assignment.cancel` · `sop.clarification.escalated` · `sop.clarify` · `sop.complete` · `sop.deprecate` · `sop.draft` · `sop.publish` · `sop.reply` · `sop.restore` · `sop.timeout.stalled` · `sop.timeout.unclaimed` · `sop.update` |
| `sop_recipe` | `sop_recipe.create` · `sop_recipe.delete` · `sop_recipe.instantiate` · `sop_recipe.update` |
| `source_investigation` | `source_investigation.create` · `source_investigation.reconcile` · `source_investigation.resume` · `source_investigation.writeback_execute` |
| `subscription` | `subscription.create` · `subscription.deadLetter.delete` · `subscription.deadLetter.replayAll` · `subscription.delete` · `subscription.update` |
| `task` | `task.analyzeExecution` · `task.batch_delete` · `task.batch_pause` · `task.batch_resume` · `task.batch_trigger` · `task.create` · `task.delete` · `task.fire_point_consumed` · `task.import` · `task.killExecution` · `task.pause` · `task.resume` · `task.retryExecution` · `task.rollback` · `task.rollbackToVersion` · `task.trigger` · `task.trigger_api` · `task.trigger_dependency` · `task.trigger_webhook` · `task.update` · `task.updateGlue` · `task.webhook_disable` |
| `task_template` | `task_template.delete` · `task_template.import` · `task_template.update` |
| `user` | `user.create` · `user.delete` · `user.import` · `user.offboard` · `user.update` |
| `webhook_outbox` | `webhook_outbox.bulk_replay` · `webhook_outbox.circuit_reset` · `webhook_outbox.enqueue` · `webhook_outbox.replay` |
| `workbench` | `workbench.approval_decided` · `workbench.convert_to_sop` · `workbench.rewind` |

补充约定：

- `result: "failure"` 用于鉴权失败类事件（如 `apikey.auth_failure`）；其余缺省 `success`。
- 机器面（webhook / cron / 执行器）没有 `userId`，主体记在 `detail.actor`：执行器面是
  `executor:<id>`，系统扫描是 `system:sweep`。
- `detail` 只放 id、状态迁移两端、长度这类**事实**，**不放正文**（澄清问题/答复/交付结果/密钥）。
## 与其他模块的关系

- **被广泛依赖（被依赖方）**：auth、users、api-keys、application、executor、notification、task、config（`@Optional` fail-open）等 controller/service/processor 均注入 `AuditService`（`AuditModule` 仅依赖 TypeORM，无反向依赖，不会成环）。
- **依赖数据层**：`TypeOrmModule.forFeature([AuditLog])` + `DataSource`（bypass 事务用）；实体细节见 [../../03-data/README.md](../../../03-data/README.md)（规划中）。
- **与 [config.md](config.md) 的关系**：config 模块的 `config_history` 是**值级**变更史（新旧值 + valueType/isSecret + 操作人），**不是本表**；但配置写路径**同时**经 `safeAudit` 写本表（`config.create` / `config.update` / `config.delete`，回滚复用 update/delete 并以 `detail.viaRollback` / `historyId` 标记）。两套记录线并存、语义不同：`config_history` 回答「值从什么变成什么」，`audit_logs` 回答「谁在什么时候动了哪个键」（append-only、不可改删）。

## 常见改动场景

- **给新模块加审计**：import `AuditModule` → 注入 `AuditService` → 业务点调用 `log({...})`；遵循 fail-open（`.catch(warn)` 或自包 try/catch），`action` 命名沿既有 `<域>.<动作>` 风格（`auth.login`、`apikey.create`）。
- **加查询过滤条件**：改 `dto/audit-query.dto.ts` + `audit.service.findAll`；注意全局 ValidationPipe `forbidNonWhitelisted`——未声明的 query 参数会 400（R4 P1-2 的教训：过滤参数必须声明在同一个 DTO 上）。
- **调整保留期**：目前 180 天硬编码在 `cleanupOldAuditLogs`；改时同步确认触发器 bypass 通道仍覆盖新删除路径。
- **排查"审计没落库"**：先看调用方是否 fail-open 吞错，再确认表上触发器与 `app.bypass_audit_guard` 只影响清理任务。

## 相关文档

- 认证/用户/API Key 三个主要写入方：[auth.md](auth.md) / [users.md](users.md) / [api-keys.md](api-keys.md)
- 系统配置历史（config_history，与配置审计并存的另一条记录线）：[config.md](config.md)
- 安全模型：[../../04-flows/security-model.md](../../../04-flows/security-model.md)
