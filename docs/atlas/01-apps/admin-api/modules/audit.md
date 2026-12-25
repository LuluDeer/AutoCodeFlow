# audit 模块 — 审计日志

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-22 · 对应代码: apps/admin-api/src/modules/audit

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

共 **343** 个 action / **69** 个域（2026-12-25 R52 Wave 15 补 1 个域 10 个 action：授权复核活动、合规风险接受单、个人自动化通知载荷脱敏；2026-12-24 R48 Wave 11 补 2 个域 6 个 action：通知脱敏审计、审批策略指纹与会议结论；2026-12-24 R46 Wave 9 补 3 个域 6 个 action：运行质量汇总、文档批注锚点、合规证据链、护栏脱敏审计；2026-12-24 R44 Wave 7 补 10 个域 44 个 action：公司公告、采集定时同步、内容安全护栏、员工评测、换班申请、意见反馈箱、文档评论、服务台申请、合规巡检、个人自动化；2026-12-24 R43 Wave 6 补 9 个域 44 个 action：审批外出委托、班次交接、入职清单、回答反馈、提示词库、知识库网页导入、文档复审、隐私请求、会议纪要；同期 `kb-doc` 与 `workbench_pin` 先例已随表登记（2026-12-23 R39 补：应用授权 P0-2 新增 `authorization` 域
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
| `notification` | `notification.channel.update` · `notification.payload_redacted` · `notification.silence.create` · `notification.silence.delete` · `notification.silenced` |
| `approval_policy` | `approval_policy.drift_detected` · `approval_policy.snapshot` |
| `meeting_conclusion` | `meeting_conclusion.finalize` · `meeting_conclusion.generate` · `meeting_conclusion.upsert` |
| `guardrail` | `guardrail.tool_result_redacted` |
| `kb_comment_annotation` | `kb_comment_annotation.validate` |
| `compliance_evidence` | `compliance_evidence.drift_detected` · `compliance_evidence.note` · `compliance_evidence.snapshot` |
| `operation_quality` | `operation_quality.snapshot_generate` |
| `announcement` | `announcement.archive` · `announcement.create` · `announcement.delete` · `announcement.publish` · `announcement.read` · `announcement.update` |
| `kb_ingest_schedule` | `kb_ingest_schedule.create` · `kb_ingest_schedule.delete` · `kb_ingest_schedule.run` · `kb_ingest_schedule.update` |
| `guardrail_policy` | `guardrail_policy.create` · `guardrail_policy.delete` · `guardrail_policy.update` |
| `agent_eval` | `agent_eval.case_create` · `agent_eval.dataset_create` · `agent_eval.result_submit` · `agent_eval.run_complete` · `agent_eval.run_create` |
| `shift_swap` | `shift_swap.accept` · `shift_swap.admin_reject` · `shift_swap.approve` · `shift_swap.cancel` · `shift_swap.create` · `shift_swap.reject` |
| `user_feedback` | `user_feedback.create` · `user_feedback.delete` · `user_feedback.update` |
| `kb_comment` | `kb_comment.create` · `kb_comment.delete` · `kb_comment.reopen` · `kb_comment.resolve` · `kb_comment.update` |
| `service_request` | `service_request.approve` · `service_request.create` · `service_request.sla_breached` · `service_request.sla_escalated` · `service_request.template_create` · `service_request.template_delete` · `service_request.template_update` |
| `compliance_check` | `compliance_check.run_start` · `compliance_check.template_create` · `compliance_check.waiver_approved` · `compliance_check.waiver_cancelled` · `compliance_check.waiver_rejected` · `compliance_check.waiver_requested` |
| `personal_automation` | `personal_automation.create` · `personal_automation.delete` · `personal_automation.payload_redacted` · `personal_automation.run` · `personal_automation.toggle` · `personal_automation.update` |
| `access_review` | `access_review.cancel` · `access_review.complete` · `access_review.create` · `access_review.item_decided` · `access_review.start` |
| `apikey` | `apikey.auth_failure` · `apikey.create` · `apikey.delete` · `apikey.revoke` · `apikey.rotate` · `apikey.set_principal` · `apikey.set_spend_limit` · `apikey.used` |
| `appclient` | `appclient.create` · `appclient.revoke` · `appclient.update_redirect_uris` |
| `application` | `application.create` · `application.delete` · `application.deploy` · `application.remove.fanout` · `application.update` |
| `authorization` | `authorization.deny` · `authorization.grant` · `authorization.refresh.replay` · `authorization.revoke` · `authorization.token.issue` |
| `capability` | `capability.create` · `capability.degraded` · `capability.delete` · `capability.install` · `capability.provider_denied` · `capability.review.upsert` · `capability.sla_breach` · `capability.transfer` · `capability.uninstall` · `capability.update` · `capability.version.publish` · `capability.version.rollback` · `capability.version.yank` |
| `artifact` | `artifact.download` |
| `auth` | `auth.login` · `auth.logout` · `auth.session.revoke` · `auth.session.revoke_others` · `auth.totp.challenge` · `auth.totp.disable` · `auth.totp.enable` · `auth.totp.setup` |
| `config` | `config.create` · `config.delete` · `config.update` |
| `credential` | `credential.create` · `credential.grant` · `credential.grant.revoke` · `credential.refresh.success` · `credential.revoke` · `credential.rotate` |
| `decision` | `decision.override` · `decision.raise` · `decision.resolve` |
| `deployment` | `deployment.approve` · `deployment.cancel` · `deployment.delete` · `deployment.reject` · `deployment.rollback` · `deployment.stop` |
| `executor` | `executor.cleanup_skipped` · `executor.delete` · `executor.install_cmd_viewed` · `executor.rotate_token` |
| `employee` | `employee.archive` · `employee.create` · `employee.grant.batch_create` · `employee.grant.batch_revoke` · `employee.grant.create` · `employee.grant.expire` · `employee.grant.quota.updated` · `employee.grant.request.approve` · `employee.grant.request.cancel` · `employee.grant.request.create` · `employee.grant.request.reject` · `employee.grant.revoke` · `employee.memory.create` · `employee.memory.delete` · `employee.memory.episode` · `employee.memory.experience` · `employee.memory.promote` · `employee.memory.promote_reject` · `employee.memory.promote_request` · `employee.memory.update` · `employee.run` · `employee.session.start` · `employee.task_board.create` · `employee.task_board.update` · `employee.trigger.disable` · `employee.trigger.enable` · `employee.trigger.run` · `employee.usage.export` · `employee.version.publish` |
| `im_identity` | `im_identity.bind` |
| `member` | `member.grant` · `member.revoke` · `member.update` |
| `node` | `node.dispatch.denied` · `node.executor.bind` · `node.executor.unbind` |
| `orchestration` | `orchestration.escalation_disposition` · `orchestration.intervention` |
| `project` | `project.create` · `project.delete` · `project.update` |
| `registry` | `registry.npm.list` · `registry.pypi.upload` |
| `sop` | `sop.assign` · `sop.assignment.cancel` · `sop.clarification.escalated` · `sop.clarify` · `sop.complete` · `sop.deprecate` · `sop.draft` · `sop.publish` · `sop.reply` · `sop.restore` · `sop.timeout.stalled` · `sop.timeout.unclaimed` · `sop.update` |
| `subscription` | `subscription.create` · `subscription.deadLetter.delete` · `subscription.delete` · `subscription.update` |
| `task` | `task.analyzeExecution` · `task.batch_delete` · `task.batch_pause` · `task.batch_resume` · `task.batch_trigger` · `task.create` · `task.delete` · `task.fire_point_consumed` · `task.import` · `task.killExecution` · `task.pause` · `task.resume` · `task.rollback` · `task.rollbackToVersion` · `task.trigger` · `task.trigger_api` · `task.trigger_dependency` · `task.trigger_webhook` · `task.update` · `task.updateGlue` · `task.webhook_disable` · `task.webhook_enable` · `task.webhook_rotate` |
| `task_template` | `task_template.delete` · `task_template.import` · `task_template.update` |
| `user` | `user.create` · `user.delete` · `user.import` · `user.offboard` · `user.update` |
| `workbench` | `workbench.approval_decided` · `workbench.convert_to_sop` · `workbench.rewind` |
| `workbench_pin` | `workbench_pin.create` · `workbench_pin.delete` · `workbench_pin.reorder` |
| `ai` | `ai.fallback.saved` |
| `approval_center` | `approval_center.batch_decision` · `approval_center.cosign_rejected` · `approval_center.cosign_required` |
| `asset_transfer` | `asset_transfer.cancel` · `asset_transfer.confirm` · `asset_transfer.create` · `asset_transfer.reject` |
| `bulk_ops` | `bulk_ops.delegations_cancel` · `bulk_ops.notifications` · `bulk_ops.work_items` |
| `data_retention` | `data_retention.hold_create` · `data_retention.hold_release` · `data_retention.policy_update` · `data_retention.sweep` |
| `employee_goal` | `employee_goal.create` · `employee_goal.milestone.add` · `employee_goal.milestone.remove` · `employee_goal.milestone.toggle` · `employee_goal.milestone.update` · `employee_goal.update` |
| `executor_network_policy` | `executor_network_policy.upsert` |
| `kb_retrieval` | `kb_retrieval.answer` · `kb_retrieval.chunks_rebuilt` · `kb_retrieval.query` |
| `memory_governance` | `memory_governance.archive` · `memory_governance.auto_score` · `memory_governance.merge` · `memory_governance.restore` · `memory_governance.review_approve` · `memory_governance.review_reject` · `memory_governance.review_submit` |
| `run_preset` | `run_preset.create` · `run_preset.delete` · `run_preset.run` · `run_preset.run_adhoc` · `run_preset.schedule_create` · `run_preset.schedule_delete` · `run_preset.schedule_toggle` · `run_preset.schedule_update` · `run_preset.update` |
| `scim` | `scim.group_sync` · `scim.token_create` · `scim.token_revoke` · `scim.user_deactivated` · `scim.user_provisioned` |
| `kb-doc` | `kb-doc.archive` · `kb-doc.create` · `kb-doc.restore` · `kb-doc.update` |
| `agent-plan` | `agent-plan.approve` · `agent-plan.enter` · `agent-plan.exit` · `agent-plan.reject` |
| `employee_duty` | `employee_duty.charter.create` · `employee_duty.charter.delete` · `employee_duty.charter.run` · `employee_duty.charter.toggle` · `employee_duty.charter.update` |
| `change_ledger` | `change_ledger.rollback` |
| `employee-delegation` | `employee-delegation.accept` · `employee-delegation.cancel` · `employee-delegation.complete` · `employee-delegation.propose` · `employee-delegation.reject` |
| `approval_delegation` | `approval_delegation.create` · `approval_delegation.delete` · `approval_delegation.notify` · `approval_delegation.reminder` · `approval_delegation.update` |
| `shift_handoff` | `shift_handoff.ack` · `shift_handoff.create` · `shift_handoff.publish` · `shift_handoff.update` |
| `onboarding` | `onboarding.run_cancel` · `onboarding.run_complete` · `onboarding.run_create` · `onboarding.run_created` · `onboarding.run_item_update` · `onboarding.template_create` · `onboarding.template_delete` · `onboarding.template_update` |
| `agent_feedback` | `agent_feedback.create` · `agent_feedback.delete` · `agent_feedback.update` |
| `prompt_template` | `prompt_template.archive` · `prompt_template.clone` · `prompt_template.create` · `prompt_template.favorite` · `prompt_template.unfavorite` · `prompt_template.update` · `prompt_template.use` |
| `kb_ingest` | `kb_ingest.create` · `kb_ingest.delete` · `kb_ingest.purge` · `kb_ingest.resync` |
| `doc_review` | `doc_review.ensure` · `doc_review.review` · `doc_review.snooze` · `doc_review.update` |
| `privacy` | `privacy.request.approve` · `privacy.request.create` · `privacy.request.execute` · `privacy.request.reject` |
| `meeting_note` | `meeting_note.create` · `meeting_note.create_task` · `meeting_note.delete` · `meeting_note.finalize` · `meeting_note.update` |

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
