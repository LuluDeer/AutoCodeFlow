/**
 * 审计列表 · 元数据/纯函数（从 auditColumns.tsx 再外提，避免 react-refresh
 * 对「.tsx 里导出非组件」的告警）。
 */
import type { AuditLog } from '../../api/audit';

export const RESULT_COLOR: Record<string, string> = {
  success: 'green',
  failure: 'red',
};

export const RESULT_LABELS = (
  t: (k: string) => string,
): Record<string, string> => ({
  success: t('audit.result.success'),
  failure: t('audit.result.failure'),
});

/** 表格与移动卡片共用同一份「用户名 → #userId」回退，避免两处分支漂移。 */
export const operatorText = (r: AuditLog): string =>
  r.username || (r.userId != null ? `#${r.userId}` : '');

/**
 * AUDIT-01：action 代码 → 本地化标签。键与 admin-api 全量审计写入点对齐；
 * 未知值回退原始代码——宁可露出 `some_new_action` 也不把可检索的审计信息
 * 抹成"未知操作"。
 */
export const ACTION_LABEL_KEYS: Record<string, string> = {
  // R40 企业功能批：目标/知识库/记忆/凭据令牌/备选链/审批中心。
  'employee-delegation.propose': 'audit.action.employee_delegation_propose',
  'employee-delegation.accept': 'audit.action.employee_delegation_accept',
  'employee-delegation.reject': 'audit.action.employee_delegation_reject',
  'employee-delegation.complete': 'audit.action.employee_delegation_complete',
  'employee-delegation.cancel': 'audit.action.employee_delegation_cancel',
  'ai.fallback.saved': 'audit.action.ai_fallback_saved',
  'approval_center.batch_decision':
    'audit.action.approval_center_batch_decision',
  'authorization.refresh.replay': 'audit.action.authorization_refresh_replay',
  'employee.memory.episode': 'audit.action.employee_memory_episode',
  'employee.memory.experience': 'audit.action.employee_memory_experience',
  'employee.memory.update': 'audit.action.employee_memory_update',
  'employee_goal.create': 'audit.action.employee_goal_create',
  'employee_goal.milestone.add': 'audit.action.employee_goal_milestone_add',
  'employee_goal.milestone.remove':
    'audit.action.employee_goal_milestone_remove',
  'employee_goal.milestone.toggle':
    'audit.action.employee_goal_milestone_toggle',
  'employee_goal.milestone.update':
    'audit.action.employee_goal_milestone_update',
  'employee_goal.update': 'audit.action.employee_goal_update',
  'kb-doc.create': 'audit.action.kb_doc_create',
  'kb-doc.update': 'audit.action.kb_doc_update',
  'kb-doc.archive': 'audit.action.kb_doc_archive',
  'kb-doc.restore': 'audit.action.kb_doc_restore',
  'auth.login': 'audit.action.auth_login',
  'agent.session_grant.revoke': 'audit.action.agent_session_grant_revoke',
  'auth.logout': 'audit.action.auth_logout',
  'agent.session_grant.export': 'audit.action.agent_session_grant_export',
  'auth.session.revoke': 'audit.action.auth_session_revoke',
  'auth.session.revoke_others': 'audit.action.auth_session_revoke_others',
  'auth.totp.challenge': 'audit.action.auth_totp_challenge',
  'auth.totp.disable': 'audit.action.auth_totp_disable',
  'auth.totp.enable': 'audit.action.auth_totp_enable',
  'auth.totp.setup': 'audit.action.auth_totp_setup',
  'apikey.create': 'audit.action.apikey_create',
  'apikey.revoke': 'audit.action.apikey_revoke',
  'apikey.delete': 'audit.action.apikey_delete',
  'apikey.used': 'audit.action.apikey_used',
  'apikey.rotate': 'audit.action.apikey_rotate',
  'apikey.set_spend_limit': 'audit.action.apikey_set_spend_limit',
  'apikey.set_principal': 'audit.action.apikey_set_principal',
  'appclient.create': 'audit.action.appclient_create',
  'appclient.revoke': 'audit.action.appclient_revoke',
  'appclient.update_redirect_uris':
    'audit.action.appclient_update_redirect_uris',
  'apikey.auth_failure': 'audit.action.apikey_auth_failure',
  // R39 AUTHZ / P0-3：应用授权（同意、拒绝、撤销、令牌签发）与用户级凭据库。
  // 这九个动作都是「账号本体」语义，读审计的人要能一眼分清是用户同意、平台撤销，
  // 还是凭据轮换，故不合并成 authorization.* 两条泛化标签。
  'authorization.grant': 'audit.action.authorization_grant',
  'authorization.deny': 'audit.action.authorization_deny',
  'authorization.revoke': 'audit.action.authorization_revoke',
  'authorization.token.issue': 'audit.action.authorization_token_issue',
  'credential.create': 'audit.action.credential_create',
  'credential.rotate': 'audit.action.credential_rotate',
  'credential.refresh.success': 'audit.action.credential_refresh_success',
  'credential.revoke': 'audit.action.credential_revoke',
  'credential.grant': 'audit.action.credential_grant',
  'credential.grant.revoke': 'audit.action.credential_grant_revoke',
  'application.create': 'audit.action.application_create',
  'application.update': 'audit.action.application_update',
  'application.delete': 'audit.action.application_delete',
  'application.deploy': 'audit.action.application_deploy',
  'deployment.approve': 'audit.action.deployment_approve',
  'deployment.cancel': 'audit.action.deployment_cancel',
  'deployment.reject': 'audit.action.deployment_reject',
  'deployment.rollback': 'audit.action.deployment_rollback',
  'deployment.stop': 'audit.action.deployment_stop',
  'deployment.delete': 'audit.action.deployment_delete',
  'executor.rotate_token': 'audit.action.executor_rotate_token',
  'executor.delete': 'audit.action.executor_delete',
  'executor.install_cmd_viewed': 'audit.action.executor_install_cmd_viewed',
  'decision.raise': 'audit.action.decision_raise',
  'decision.resolve': 'audit.action.decision_resolve',
  'decision.override': 'audit.action.decision_override',
  'employee.archive': 'audit.action.employee_archive',
  'employee.create': 'audit.action.employee_create',
  'employee.grant.create': 'audit.action.employee_grant_create',
  'employee.grant.revoke': 'audit.action.employee_grant_revoke',
  'employee.grant.quota.updated': 'audit.action.employee_grant_quota_updated',
  'employee.grant.batch_create': 'audit.action.employee_grant_batch_create',
  'employee.grant.batch_revoke': 'audit.action.employee_grant_batch_revoke',
  'employee.grant.expire': 'audit.action.employee_grant_expire',
  'employee.grant.request.create': 'audit.action.employee_grant_request_create',
  'employee.grant.request.approve':
    'audit.action.employee_grant_request_approve',
  'employee.grant.request.reject': 'audit.action.employee_grant_request_reject',
  'employee.grant.request.cancel': 'audit.action.employee_grant_request_cancel',
  'employee.memory.create': 'audit.action.employee_memory_create',
  'employee.memory.delete': 'audit.action.employee_memory_delete',
  'employee.memory.promote': 'audit.action.employee_memory_promote',
  'employee.memory.promote_reject':
    'audit.action.employee_memory_promote_reject',
  'employee.memory.promote_request':
    'audit.action.employee_memory_promote_request',
  'employee.run': 'audit.action.employee_run',
  'employee.trigger.enable': 'audit.action.employee_trigger_enable',
  'employee.session.start': 'audit.action.employee_session_start',
  'employee.trigger.disable': 'audit.action.employee_trigger_disable',
  'employee.trigger.run': 'audit.action.employee_trigger_run',
  'employee.task_board.create': 'audit.action.employee_task_board_create',
  'employee.task_board.update': 'audit.action.employee_task_board_update',
  'employee.usage.export': 'audit.action.employee_usage_export',
  'node.executor.bind': 'audit.action.node_executor_bind',
  'node.executor.unbind': 'audit.action.node_executor_unbind',
  'node.dispatch.denied': 'audit.action.node_dispatch_denied',
  'employee.version.publish': 'audit.action.employee_version_publish',
  'task.create': 'audit.action.task_create',
  'task.update': 'audit.action.task_update',
  'task.delete': 'audit.action.task_delete',
  'task.trigger': 'audit.action.task_trigger',
  'task.trigger_api': 'audit.action.task_trigger_api',
  'task.trigger_dependency': 'audit.action.task_trigger_dependency',
  'task.batch_trigger': 'audit.action.task_batch_trigger',
  'task.batch_pause': 'audit.action.task_batch_pause',
  'task.batch_resume': 'audit.action.task_batch_resume',
  'task.batch_delete': 'audit.action.task_batch_delete',
  'task.pause': 'audit.action.task_pause',
  'task.resume': 'audit.action.task_resume',
  'task.killExecution': 'audit.action.task_killExecution',
  'task.updateGlue': 'audit.action.task_updateGlue',
  'task.analyzeExecution': 'audit.action.task_analyzeExecution',
  'task.rollback': 'audit.action.task_rollback',
  'task.rollbackToVersion': 'audit.action.task_rollbackToVersion',
  'task_template.delete': 'audit.action.task_template_delete',
  'task_template.import': 'audit.action.task_template_import',
  'task_template.update': 'audit.action.task_template_update',
  'user.create': 'audit.action.user_create',
  'user.update': 'audit.action.user_update',
  'user.delete': 'audit.action.user_delete',
  'user.offboard': 'audit.action.user_offboard',
  'user.import': 'audit.action.user_import',
  'project.create': 'audit.action.project_create',
  'project.update': 'audit.action.project_update',
  'project.delete': 'audit.action.project_delete',
  'member.grant': 'audit.action.member_grant',
  'member.update': 'audit.action.member_update',
  'member.revoke': 'audit.action.member_revoke',
  'notification.channel.update': 'audit.action.notification_channel_update',
  'notification.channel.disable_offline_target':
    'audit.action.notification_channel_disable_offline_target',
  'notification.silence.create': 'audit.action.notification_silence_create',
  'notification.silence.delete': 'audit.action.notification_silence_delete',
  'notification.silenced': 'audit.action.notification_silenced',
  'registry.pypi.upload': 'audit.action.registry_pypi_upload',
  'registry.npm.list': 'audit.action.registry_npm_list',
  'subscription.create': 'audit.action.subscription_create',
  'subscription.update': 'audit.action.subscription_update',
  'subscription.delete': 'audit.action.subscription_delete',
  'subscription.deadLetter.delete':
    'audit.action.subscription_deadLetter_delete',
  'application.remove.fanout': 'audit.action.application_remove_fanout',
  'artifact.download': 'audit.action.artifact_download',
  'config.create': 'audit.action.config_create',
  'config.update': 'audit.action.config_update',
  'config.delete': 'audit.action.config_delete',
  'executor.cleanup_skipped': 'audit.action.executor_cleanup_skipped',
  'sop.assign': 'audit.action.sop_assign',
  'sop.clarification.escalated': 'audit.action.sop_clarification_escalated',
  'sop.clarify': 'audit.action.sop_clarify',
  'sop.complete': 'audit.action.sop_complete',
  'sop.draft': 'audit.action.sop_draft',
  'sop.publish': 'audit.action.sop_publish',
  'sop_publish.release_failed': 'audit.action.sop_publish_release_failed',
  'sop_publish.release_succeeded': 'audit.action.sop_publish_release_succeeded',
  'sop_publish.approval_request_failed':
    'audit.action.sop_publish_approval_request_failed',
  'sop_publish.approval_request_retried':
    'audit.action.sop_publish_approval_request_retried',
  'sop.deprecate': 'audit.action.sop_deprecate',
  'sop.assignment.cancel': 'audit.action.sop_assignment_cancel',
  'sop.restore': 'audit.action.sop_restore',
  'sop.reply': 'audit.action.sop_reply',
  'sop.timeout.stalled': 'audit.action.sop_timeout_stalled',
  'sop.timeout.unclaimed': 'audit.action.sop_timeout_unclaimed',
  'sop.update': 'audit.action.sop_update',
  'task.import': 'audit.action.task_import',
  'task.trigger_webhook': 'audit.action.task_trigger_webhook',
  'task.fire_point_consumed': 'audit.action.task_fire_point_consumed',
  'task.webhook_enable': 'audit.action.task_webhook_enable',
  'task.webhook_rotate': 'audit.action.task_webhook_rotate',
  'task.webhook_disable': 'audit.action.task_webhook_disable',
  'capability.create': 'audit.action.capability_create',
  'capability.degraded': 'audit.action.capability_degraded',
  'capability.marketplace.toggle_failed':
    'audit.action.capability_marketplace_toggle_failed',
  'capability.install': 'audit.action.capability_install',
  'capability.uninstall': 'audit.action.capability_uninstall',
  'capability.sla_breach': 'audit.action.capability_sla_breach',
  'capability.provider_denied': 'audit.action.capability_provider_denied',
  'capability.transfer': 'audit.action.capability_transfer',
  'capability.update': 'audit.action.capability_update',
  'capability.delete': 'audit.action.capability_delete',
  // R39 MARKET：版本发布/撤下/回滚与市场评价。
  'capability.review.upsert': 'audit.action.capability_review_upsert',
  'capability.version.publish': 'audit.action.capability_version_publish',
  'capability.version.yank': 'audit.action.capability_version_yank',
  'capability.version.rollback': 'audit.action.capability_version_rollback',
  'workbench.rewind': 'audit.action.workbench_rewind',
  'workbench.convert_to_sop': 'audit.action.workbench_convert_to_sop',
  'workbench.approval_decided': 'audit.action.workbench_approval_decided',
  'orchestration.intervention': 'audit.action.orchestration_intervention',
  'orchestration.escalation_disposition':
    'audit.action.orchestration_escalation_disposition',
  'im_identity.bind': 'audit.action.im_identity_bind',
  'agent-plan.enter': 'audit.action.agent_plan_enter',
  'agent-plan.approve': 'audit.action.agent_plan_approve',
  'agent-plan.reject': 'audit.action.agent_plan_reject',
  'agent-plan.exit': 'audit.action.agent_plan_exit',
  'asset_transfer.create': 'audit.action.asset_transfer_create',
  'asset_transfer.confirm': 'audit.action.asset_transfer_confirm',
  'asset_transfer.reject': 'audit.action.asset_transfer_reject',
  'asset_transfer.cancel': 'audit.action.asset_transfer_cancel',
  'run_preset.create': 'audit.action.run_preset_create',
  'run_preset.update': 'audit.action.run_preset_update',
  'run_preset.delete': 'audit.action.run_preset_delete',
  'run_preset.run': 'audit.action.run_preset_run',
  'run_preset.run_adhoc': 'audit.action.run_preset_run_adhoc',
  'memory_governance.archive': 'audit.action.memory_governance_archive',
  'memory_governance.auto_score': 'audit.action.memory_governance_auto_score',
  'memory_governance.merge': 'audit.action.memory_governance_merge',
  'memory_governance.restore': 'audit.action.memory_governance_restore',
  'memory_governance.review_submit': 'audit.action.memory_governance_review_submit',
  'memory_governance.review_approve': 'audit.action.memory_governance_review_approve',
  'memory_governance.review_reject': 'audit.action.memory_governance_review_reject',
  'run_preset.schedule_create': 'audit.action.run_preset_schedule_create',
  'run_preset.schedule_update': 'audit.action.run_preset_schedule_update',
  'run_preset.schedule_toggle': 'audit.action.run_preset_schedule_toggle',
  'run_preset.schedule_delete': 'audit.action.run_preset_schedule_delete',
  'workbench_pin.create': 'audit.action.workbench_pin_create',
  'workbench_pin.delete': 'audit.action.workbench_pin_delete',
  'workbench_pin.reorder': 'audit.action.workbench_pin_reorder',
  'bulk_ops.delegations_cancel': 'audit.action.bulk_ops_delegations_cancel',
  'bulk_ops.notifications': 'audit.action.bulk_ops_notifications',
  'bulk_ops.work_items': 'audit.action.bulk_ops_work_items',
  'employee_duty.charter.create': 'audit.action.employee_duty_charter_create',
  'employee_duty.charter.update': 'audit.action.employee_duty_charter_update',
  'employee_duty.charter.toggle': 'audit.action.employee_duty_charter_toggle',
  'employee_duty.charter.delete': 'audit.action.employee_duty_charter_delete',
  'employee_duty.charter.run': 'audit.action.employee_duty_charter_run',
  'change_ledger.rollback': 'audit.action.change_ledger_rollback',
  // W6（R43）企业能力批：审批委托 / 交接班 / 入职 / 智能体反馈 / 提示词库 /
  // 知识库采集 / 文档复审 / 隐私合规 / 会议纪要。
  'approval_delegation.create': 'audit.action.approval_delegation_create',
  'approval_delegation.update': 'audit.action.approval_delegation_update',
  'approval_delegation.delete': 'audit.action.approval_delegation_delete',
  'approval_delegation.notify': 'audit.action.approval_delegation_notify',
  'approval_delegation.reminder': 'audit.action.approval_delegation_reminder',
  'shift_handoff.create': 'audit.action.shift_handoff_create',
  'shift_handoff.update': 'audit.action.shift_handoff_update',
  'shift_handoff.publish': 'audit.action.shift_handoff_publish',
  'shift_handoff.ack': 'audit.action.shift_handoff_ack',
  'onboarding.template_create': 'audit.action.onboarding_template_create',
  'onboarding.template_update': 'audit.action.onboarding_template_update',
  'onboarding.template_delete': 'audit.action.onboarding_template_delete',
  'onboarding.run_create': 'audit.action.onboarding_run_create',
  'onboarding.run_created': 'audit.action.onboarding_run_created',
  'onboarding.run_item_update': 'audit.action.onboarding_run_item_update',
  'onboarding.run_complete': 'audit.action.onboarding_run_complete',
  'onboarding.run_cancel': 'audit.action.onboarding_run_cancel',
  'agent_feedback.create': 'audit.action.agent_feedback_create',
  'agent_feedback.update': 'audit.action.agent_feedback_update',
  'agent_feedback.delete': 'audit.action.agent_feedback_delete',
  'prompt_template.create': 'audit.action.prompt_template_create',
  'prompt_template.update': 'audit.action.prompt_template_update',
  'prompt_template.archive': 'audit.action.prompt_template_archive',
  'prompt_template.clone': 'audit.action.prompt_template_clone',
  'prompt_template.favorite': 'audit.action.prompt_template_favorite',
  'prompt_template.unfavorite': 'audit.action.prompt_template_unfavorite',
  'prompt_template.use': 'audit.action.prompt_template_use',
  'kb_ingest.create': 'audit.action.kb_ingest_create',
  'kb_ingest.resync': 'audit.action.kb_ingest_resync',
  'kb_ingest.purge': 'audit.action.kb_ingest_purge',
  'kb_ingest.delete': 'audit.action.kb_ingest_delete',
  'doc_review.ensure': 'audit.action.doc_review_ensure',
  'doc_review.review': 'audit.action.doc_review_review',
  'doc_review.snooze': 'audit.action.doc_review_snooze',
  'doc_review.update': 'audit.action.doc_review_update',
  'privacy.request.create': 'audit.action.privacy_request_create',
  'privacy.request.approve': 'audit.action.privacy_request_approve',
  'privacy.request.reject': 'audit.action.privacy_request_reject',
  'privacy.request.execute': 'audit.action.privacy_request_execute',
  'meeting_note.create': 'audit.action.meeting_note_create',
  'meeting_note.update': 'audit.action.meeting_note_update',
  'meeting_note.delete': 'audit.action.meeting_note_delete',
  'meeting_note.finalize': 'audit.action.meeting_note_finalize',
  'meeting_note.create_task': 'audit.action.meeting_note_create_task',
};

/**
 * 可跳转的资源类型 → 前端详情路由（其余类型无独立详情页，返回 null）。
 *
 * R65：补上 SOP 三类。审计行此前对新加的 `sop.*` 动作只显示一个孤零零的 id —— **能查到、
 * 点不进去**，等于把「可追溯」做成了「可搜索」。SOP 没有独立详情路由（只有 /sops 一页 +
 * 详情抽屉），故统一用深链参数 `?sop=<sopId>`，由 SopsPage 读参数自动打开对应抽屉。
 *
 * 三类里 `sop` 的 resourceId 就是 sopId；`sop_assignment` / `sop_clarification` 的 resourceId
 * 分别是指派行 / 澄清行，需要从 detail 里取 sopId（三类审计的 detail 都记了它）。拿不到时
 * 返回 null —— **宁可不可点，也不要跳到一个查不到东西的页面**。
 */
export function resourceIdHref(
  resource: string | undefined,
  id: string | undefined,
  detail?: Record<string, unknown> | null,
): string | null {
  if (!resource || !id) return null;
  if (resource === 'task') return `/tasks/${id}`;
  if (resource === 'application') return `/applications/${id}`;
  if (resource === 'executor') return `/executors/${id}`;
  if (resource === 'sop') return `/sops?sop=${encodeURIComponent(id)}`;
  if (resource === 'sop_assignment' || resource === 'sop_clarification') {
    const sopId = detail?.sopId;
    if (typeof sopId !== 'string' || !sopId) return null;
    return `/sops?sop=${encodeURIComponent(sopId)}`;
  }
  return null;
}
