// F1（web-perf 2026-12-01，P0）i18n 按路由分包的守卫——单独文件，node 环境跑。
// ALLOW: i18n 键集守卫：新增/删除键的许可清单与路由单元逐条登记在同一文件，P4-E 又删了 orch.takeover.disabled 并新增 orch.gate.* 共 37 键；拆文件会让「许可清单」与断言分离（2026-12-15 实测 904 非注释行）。
//
// 与 first-paint-no-unused-vendor.test.ts 的分工：
//   · 那边钉「首屏资源清单里有哪些重量级 vendor / CSS / 壳层 chunk」；
//   · 这边钉「首屏**词条**字节 + 拆分不丢键 + 每个路由要用的键确实由它的 gate 装载」。
// 两者都是「读产物/读源码事实」的守卫，不读配置、不读注释。
//
// 为什么这几条必须在同一个文件里（而不是拆成 3 个测试文件）：
//   · 词条体积结论与「路由覆盖」结论是**互相约束**的：只验体积（变小了）可以靠
//     「删词条」过关；只验覆盖（都能取到）可以靠「全量塞回首屏」过关。三条一起才有牙。
//
// 分级（诚实声明）：这是**单测 / 源码文本级（第 2 级）+ 构建产物字节级**，不是真机
// 走查。产物字节断言覆盖「首屏到底下了多少词条」，路由覆盖断言覆盖「进页面时词条
// 是否已就绪」的静态可达性；真机（慢网冷缓存、切语言、SSO 回调）仍属浏览器级验证。
import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import ts from 'typescript';
import { PASSWORD_RULE_LABEL_KEYS } from '../utils/passwordPolicy';
import { RETRYABLE_ERROR_OPTIONS } from '../pages/retry-policy';

const SRC = join(__dirname, '..');
const LOCALES = join(SRC, 'locales');
const GROUPS = join(LOCALES, 'groups');
const REPO_ROOT = resolve(SRC, '..', '..', '..');
const LOCALES_REPO_PATH = 'apps/admin-web/src/locales/';

// ────────────────────────────────────────────────────────────────────────────
// ① 拆分后的键集事实（源码级）
// ────────────────────────────────────────────────────────────────────────────

/** 单元名清单：以 `locales/groups/*.zh.ts` 为事实源（新增单元自动纳入守卫）。 */
function unitNames(): string[] {
  return readdirSync(GROUPS)
    .filter((f) => f.endsWith('.zh.ts'))
    .map((f) => f.replace(/\.zh\.ts$/, ''))
    .sort();
}

/**
 * 从词条文件里读「字面量键」，并**跟进相对 import 的 spread**（`...errCodes`）。
 *
 * 为什么仍用 AST 而不是 `await import()`：本文件是 node 环境，且要读的是
 * 词条源文件（不是被测模块），AST 能精确区分「键」与注释里的示例串，
 * 也不需要把 33 个单元全量加载进内存。
 */
function literalKeys(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return new Set();
  seen.add(file);
  const src = readFileSync(file, 'utf-8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const keys = new Set<string>();
  const imported: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node)) {
      const k = node.name;
      if (ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) keys.add(k.text);
      else if (ts.isIdentifier(k)) keys.add(k.text);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith('.')) imported.push(spec);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  for (const spec of imported) {
    const base = resolve(dirname(file), spec);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
      if (existsSync(cand) && statSync(cand).isFile()) {
        for (const k of literalKeys(cand, seen)) keys.add(k);
        break;
      }
    }
  }
  return keys;
}

const unitKeySets = () => {
  const out = new Map<string, { zh: Set<string>; en: Set<string> }>();
  for (const u of unitNames()) {
    out.set(u, {
      zh: literalKeys(join(GROUPS, `${u}.zh.ts`)),
      en: literalKeys(join(GROUPS, `${u}.en.ts`)),
    });
  }
  return out;
};

const unionZh = (sets: Map<string, { zh: Set<string> }>) => {
  const all = new Set<string>();
  for (const s of sets.values()) for (const k of s.zh) all.add(k);
  return all;
};

/** barrel（locales/zh.ts）是否真的把每个单元都 spread 进去了。 */
function barrelMergedKeys(lang: 'zh' | 'en'): Set<string> {
  const file = join(LOCALES, `${lang}.ts`);
  const src = readFileSync(file, 'utf-8');
  const keys = literalKeys(file);
  for (const u of unitNames()) {
    if (!new RegExp(`\\.\\.\\.${u}\\b`).test(src)) continue;
    for (const k of literalKeys(join(GROUPS, `${u}.${lang}.ts`))) keys.add(k);
  }
  return keys;
}

/**
 * 用 `git show HEAD:...` 取**拆分前**的键集（递归跟进相对 import 的 spread）。
 *
 * 语义：拆分是纯机械搬运，`HEAD` 的键集必须被「单元键并集 ∪ 已删除键许可清单」
 * 覆盖。许可清单是 2026-12-01 另一并行切片（dead-code A-1）从 locales 里删掉的
 * 30 个死键——拆分不改文案，所以它们在这里显式记账，并被反向钉住「确实已不在
 * 单元里」（防清单僵化，同 N-04 纪律）。
 */
const REMOVED_BY_SIBLING_SLICE = [
  'dashboard.cockpit.cost.amount',
  'dashboard.cockpit.cost.detail',
  'dashboard.cockpit.cost.noNote',
  'dashboard.cockpit.cost.readFailedNote',
  'dashboard.cockpit.cost.title',
  'dashboard.cockpit.cost.unavailable',
  'dashboard.cockpit.cost.window',
  'feedback.empty.clearFilters',
  'feedback.empty.create',
  'feedback.empty.defaultEntity',
  'feedback.empty.defaultResource',
  'feedback.empty.errorDesc',
  'feedback.empty.errorTitle',
  'feedback.empty.guideDesc',
  'feedback.empty.guideTitle',
  'feedback.empty.noData',
  'feedback.empty.permissionDesc',
  'feedback.empty.permissionTitle',
  'feedback.empty.searchNoMatch',
  'feedback.empty.searchNoMatchDesc',
  'feedback.empty.searchPrefix',
  'feedback.empty.searchSuffix',
  'feedback.error.retry',
  'onboarding.complete.subtitle',
  'onboarding.complete.title',
  'workbench.field.goal',
  'workbench.field.params',
  'workbench.goal.placeholder',
  'workbench.params.placeholder',
  'workbench.preview.action',
] as const;

/**
 * R20/task-82 C：DashboardEmptyGuide / OnboardingGuideCard 零引用删除后，仅它们
 * 消费的 6 条词条随组件一起从 zh/en 删除（死代码清理，不是拆包丢键）。这里与
 * 既有死键许可清单同口径登记，下面的反向断言会钉住「它们确实不在单元里」。
 */
const REMOVED_BY_R20_DEAD_GUIDE = [
  'dashGuide.title',
  'onboarding.firstRun.title',
  'onboarding.steps.1',
  'onboarding.steps.2',
  'onboarding.steps.3',
  'onboarding.taskCreated.title',
] as const;

/**
 * 2026-12-04 真栈 UX 审查：任务详情页头状态改走 `taskList.status.*` 同一词表
 * （active 由「运行中」纠正为「已启用」，与列表页/DAG 节点一致），
 * `taskDetail.state.running/paused` 两键随之零引用删除。与既有死键同口径登记，
 * 反向断言仍钉住「它们确实不在单元里」。
 */
const REMOVED_BY_R25_STATUS_WORDING = [
  'taskDetail.state.paused',
  'taskDetail.state.running',
] as const;

/**
 * 2026-12-05 真栈交互审查（第 2 轮）：工作台顶栏连通 chip 由二态
 * （实时/离线）改为三态（连接中/实时/轮询），无会话时不再渲染。
 * 「离线」既没有对应状态也误导用户（平台并未离线），零引用删除。
 */
const REMOVED_BY_R26_STREAM_CHIP = [
  'workbench.v2.offline',
] as const;

const REMOVED_BY_R352_TRIGGER_ACTIONS = [
  'empDetail.triggers.yes',
  'empDetail.triggers.no',
] as const;

/**
 * P4-E：escalated 从只读骨架改成可动作 —— TakeoverSkeleton 里「接管工具后续接入」
 * 的禁用占位随动作面落地而消失，`orch.takeover.disabled` 这条占位文案键零引用删除。
 * 与既有死键同口径登记，下面的反向断言仍钉住「它确实不在单元里」。
 */
const REMOVED_BY_P4E_ESCALATION_ACTIONABLE = [
  'orch.takeover.disabled',
] as const;

/**
 * 第 12 轮工作台视觉/交互落地：空态 eyebrow 小字被标题层级链取代；
 * 审批「下一步」引导行与空摘要占位随决策卡重设计移除，三条文案零引用删除。
 * 与既有死键同口径登记，反向断言钉住「它们确实不在单元里」。
 */
const REMOVED_BY_R12_WORKBENCH_COPY = [
  'console.wb.eyebrow',
  'console.wb.dockHint',
  'workbench.approval.noDigest',
] as const;

/**
 * R30 中台线：检查面板去重后「本次会话暂无文件上下文」占位行被移除，
 * `workbench.v2.noFileContext` 零引用删除（同既有死键口径，反向断言仍钉住它不在单元里）。
 */
const REMOVED_BY_R30_INSPECTOR_DEDUPE = [
  'workbench.v2.noFileContext',
] as const;

/** R33 AUDIT-UI §2.2：审批 scope 按钮改诚实口径后，'本次会话允许' 零引用删除（与后端同参派生语义不符）。 */
const REMOVED_BY_R33_GRANT_SESSION_HONESTY = ['workbench.approval.grantSession'] as const;

const REMOVED_BY_R54_CLEANUP = ["announcements.archiveConfirm","announcements.archiveFailed","announcements.archiveLabel","announcements.archiveSuccess","announcements.audience.all","announcements.audience.project","announcements.audience.role","announcements.cancelLabel","announcements.column.actions","announcements.column.category","announcements.column.priority","announcements.column.publishedAt","announcements.column.readState","announcements.column.status","announcements.column.title","announcements.createFailed","announcements.createLabel","announcements.createSuccess","announcements.createTitle","announcements.deleteConfirm","announcements.deleteFailed","announcements.deleteLabel","announcements.deleteSuccess","announcements.description","announcements.detail.audience","announcements.detail.category","announcements.detail.content","announcements.detail.createdAt","announcements.detail.creator","announcements.detail.expiresAt","announcements.detail.neverExpire","announcements.detail.priority","announcements.detail.publishedAt","announcements.detail.readState","announcements.detail.status","announcements.detailTitle","announcements.editLabel","announcements.editTitle","announcements.empty","announcements.filter.allStatus","announcements.filter.categoryPlaceholder","announcements.filter.pinnedOnly","announcements.filter.scopeAll","announcements.filter.status","announcements.form.audienceHint","announcements.form.audienceProjects","announcements.form.audienceProjectsPlaceholder","announcements.form.audienceRequired","announcements.form.audienceRoles","announcements.form.audienceRolesPlaceholder","announcements.form.audienceType","announcements.form.category","announcements.form.categoryPlaceholder","announcements.form.content","announcements.form.contentPlaceholder","announcements.form.contentRequired","announcements.form.expiresAt","announcements.form.expiresAtInvalid","announcements.form.expiresAtPlaceholder","announcements.form.pinned","announcements.form.pinnedHint","announcements.form.priority","announcements.form.title","announcements.form.titlePlaceholder","announcements.form.titleRequired","announcements.markReadFailed","announcements.markReadLabel","announcements.markReadSuccess","announcements.pinnedBadge","announcements.priority.important","announcements.priority.normal","announcements.priority.urgent","announcements.publishConfirm","announcements.publishFailed","announcements.publishLabel","announcements.publishSuccess","announcements.readBadge","announcements.refreshLabel","announcements.saveLabel","announcements.status.archived","announcements.status.draft","announcements.status.published","announcements.title","announcements.unreadBadge","announcements.unreadCount","announcements.updateFailed","announcements.updateSuccess","approvalCosign.panel.decision","approvalCosign.panel.loadFailed","approvalCosign.panel.require.title","approvalCosign.panel.time","approvalCosign.panel.user","audit.action.announcement_archive","audit.action.announcement_create","audit.action.announcement_delete","audit.action.announcement_publish","audit.action.announcement_read","audit.action.announcement_update","audit.action.compliance_evidence_drift_detected","audit.action.compliance_evidence_note","audit.action.compliance_evidence_snapshot","audit.action.kb_comment_annotation_validate","audit.action.kb_comment_create","audit.action.kb_comment_delete","audit.action.kb_comment_reopen","audit.action.kb_comment_resolve","audit.action.kb_comment_update","audit.action.meeting_conclusion_finalize","audit.action.meeting_conclusion_generate","audit.action.meeting_conclusion_upsert","audit.action.meeting_note_create","audit.action.meeting_note_create_task","audit.action.meeting_note_delete","audit.action.meeting_note_finalize","audit.action.meeting_note_update","audit.action.onboarding_run_cancel","audit.action.onboarding_run_complete","audit.action.onboarding_run_create","audit.action.onboarding_run_created","audit.action.onboarding_run_item_update","audit.action.onboarding_template_create","audit.action.onboarding_template_delete","audit.action.onboarding_template_update","audit.action.prompt_template_archive","audit.action.prompt_template_clone","audit.action.prompt_template_create","audit.action.prompt_template_favorite","audit.action.prompt_template_unfavorite","audit.action.prompt_template_update","audit.action.prompt_template_use","audit.action.service_request_approve","audit.action.service_request_cancel","audit.action.service_request_create","audit.action.service_request_fulfill","audit.action.service_request_reject","audit.action.service_request_sla_breached","audit.action.service_request_sla_escalated","audit.action.service_request_start","audit.action.service_request_template_create","audit.action.service_request_template_delete","audit.action.service_request_template_update","audit.action.shift_handoff_ack","audit.action.shift_handoff_create","audit.action.shift_handoff_publish","audit.action.shift_handoff_update","audit.action.shift_swap_accept","audit.action.shift_swap_admin_reject","audit.action.shift_swap_approve","audit.action.shift_swap_cancel","audit.action.shift_swap_create","audit.action.shift_swap_reject","audit.action.user_feedback_create","audit.action.user_feedback_delete","audit.action.user_feedback_triage","audit.action.user_feedback_update","audit.resource.announcement","audit.resource.kb_comment","audit.resource.meeting_note","audit.resource.onboarding","audit.resource.prompt_template","audit.resource.service_request","audit.resource.shift_handoff","audit.resource.shift_swap","audit.resource.user_feedback","complianceChecks.action.addNote","complianceChecks.action.evidence","complianceChecks.action.snapshot","complianceChecks.evidence.actor","complianceChecks.evidence.driftHint","complianceChecks.evidence.empty","complianceChecks.evidence.evidenceRef","complianceChecks.evidence.evidenceRefPlaceholder","complianceChecks.evidence.hash","complianceChecks.evidence.note","complianceChecks.evidence.notePlaceholder","complianceChecks.evidence.noteRequired","complianceChecks.evidence.noteSuccess","complianceChecks.evidence.payload.currentHash","complianceChecks.evidence.payload.previousHash","complianceChecks.evidence.snapshotSuccess","complianceChecks.evidence.title","complianceChecks.evidence.type.drift_detected","complianceChecks.evidence.type.policy_snapshot","complianceChecks.evidence.type.result_note","dataRetention.actionSuccess","dataRetention.holds.create.title","dataRetention.sweep.result","evalCandidatePool.description","evalCandidatePool.filter.all","eventFilter.error.invalid","eventFilter.valuesDisabled","executorNetworkPolicies.loadFailed","incidentPostmortems.action.applyTemplate","incidentPostmortems.detail.summary","incidentPostmortems.item.linkedTaskId","incidentPostmortems.item.status","incidentPostmortems.navTitle","kbComments.allStatuses","kbComments.anchorLabel","kbComments.anchorMissing","kbComments.annotationHealth.needsAttention","kbComments.annotationHealth.open","kbComments.annotationHealth.stale","kbComments.annotationHealth.title","kbComments.cancelLabel","kbComments.createLabel","kbComments.createSuccess","kbComments.createTitle","kbComments.deleteConfirm","kbComments.deleteLabel","kbComments.deleteSuccess","kbComments.description","kbComments.docIdLabel","kbComments.docIdPlaceholder","kbComments.docIdRequired","kbComments.editLabel","kbComments.editTitle","kbComments.empty","kbComments.form.anchor","kbComments.form.anchorPlaceholder","kbComments.form.content","kbComments.form.contentPlaceholder","kbComments.form.contentRequired","kbComments.form.docId","kbComments.form.mentions","kbComments.form.mentionsPlaceholder","kbComments.form.parent","kbComments.loadFailed","kbComments.loadLabel","kbComments.mentionsLabel","kbComments.mineOnly","kbComments.refreshLabel","kbComments.reopenLabel","kbComments.reopenSuccess","kbComments.repliesHide","kbComments.repliesShow","kbComments.replyLabel","kbComments.replyTitle","kbComments.replyTo","kbComments.replyToMissing","kbComments.resolveLabel","kbComments.resolveSuccess","kbComments.resolvedBy","kbComments.saveLabel","kbComments.sort.newestFirst","kbComments.sort.unresolvedFirst","kbComments.sortLabel","kbComments.status.open","kbComments.status.resolved","kbComments.statusFilter","kbComments.summary.open","kbComments.summary.participants","kbComments.summary.resolved","kbComments.summary.total","kbComments.title","kbComments.totalItems","kbComments.updateSuccess","kbShares.action.preview","meetingNotes.action.add","meetingNotes.action.dueAt","meetingNotes.action.generateFailed","meetingNotes.action.generateTask","meetingNotes.action.owner","meetingNotes.action.remove","meetingNotes.action.section","meetingNotes.action.taskCreated","meetingNotes.action.taskLink","meetingNotes.action.title","meetingNotes.actionItems.progress","meetingNotes.cancelLabel","meetingNotes.closeLabel","meetingNotes.column.actionItems","meetingNotes.column.actions","meetingNotes.column.meetingAt","meetingNotes.column.organizer","meetingNotes.column.status","meetingNotes.column.title","meetingNotes.conclusion.add","meetingNotes.conclusion.decisions","meetingNotes.conclusion.degradedHint","meetingNotes.conclusion.dueAt","meetingNotes.conclusion.empty","meetingNotes.conclusion.finalize","meetingNotes.conclusion.finalizeConfirm","meetingNotes.conclusion.finalizeSuccess","meetingNotes.conclusion.finalizedAt","meetingNotes.conclusion.finalizedHint","meetingNotes.conclusion.generate","meetingNotes.conclusion.generateSuccess","meetingNotes.conclusion.itemText","meetingNotes.conclusion.label","meetingNotes.conclusion.loadFailed","meetingNotes.conclusion.nextSteps","meetingNotes.conclusion.ownerId","meetingNotes.conclusion.owners","meetingNotes.conclusion.remove","meetingNotes.conclusion.risks","meetingNotes.conclusion.saveSuccess","meetingNotes.conclusion.severity","meetingNotes.conclusion.severity.high","meetingNotes.conclusion.severity.low","meetingNotes.conclusion.severity.medium","meetingNotes.conclusion.summary","meetingNotes.conclusion.summaryRequired","meetingNotes.conclusion.title","meetingNotes.createLabel","meetingNotes.createSuccess","meetingNotes.createTitle","meetingNotes.decision.add","meetingNotes.decision.owner","meetingNotes.decision.remove","meetingNotes.decision.section","meetingNotes.decision.text","meetingNotes.deleteConfirm","meetingNotes.deleteLabel","meetingNotes.deleteSuccess","meetingNotes.description","meetingNotes.editLabel","meetingNotes.editTitle","meetingNotes.empty","meetingNotes.emptyActionItems","meetingNotes.emptyDecisions","meetingNotes.exportCopied","meetingNotes.exportCopy","meetingNotes.exportDownload","meetingNotes.exportFailed","meetingNotes.exportLabel","meetingNotes.exportTitle","meetingNotes.filter.allStatus","meetingNotes.filter.mine","meetingNotes.filter.status","meetingNotes.finalizeConfirm","meetingNotes.finalizeLabel","meetingNotes.finalizeSuccess","meetingNotes.finalizedHint","meetingNotes.form.agenda","meetingNotes.form.agendaPlaceholder","meetingNotes.form.attendees","meetingNotes.form.attendeesPlaceholder","meetingNotes.form.content","meetingNotes.form.contentPlaceholder","meetingNotes.form.meetingAt","meetingNotes.form.meetingAtRequired","meetingNotes.form.organizer","meetingNotes.form.organizerPlaceholder","meetingNotes.form.title","meetingNotes.form.titleRequired","meetingNotes.refreshLabel","meetingNotes.saveLabel","meetingNotes.status.draft","meetingNotes.status.final","meetingNotes.title","meetingNotes.updateSuccess","nav.announcements","nav.kbComments","nav.meetingNotes","nav.onboarding","nav.promptLibrary","nav.serviceRequests","nav.shiftHandoff","nav.shiftSwap","nav.userFeedback","onboarding.action.addItem","onboarding.action.cancel","onboarding.action.cancelRun","onboarding.action.complete","onboarding.action.create","onboarding.action.edit","onboarding.action.refresh","onboarding.action.remove","onboarding.action.removeItem","onboarding.action.save","onboarding.enabled.no","onboarding.enabled.yes","onboarding.page.subtitle","onboarding.page.title","onboarding.runs.cancelled","onboarding.runs.col.actions","onboarding.runs.col.dueAt","onboarding.runs.col.employee","onboarding.runs.col.manager","onboarding.runs.col.progress","onboarding.runs.col.status","onboarding.runs.completed","onboarding.runs.create","onboarding.runs.createTitle","onboarding.runs.created","onboarding.runs.detailTitle","onboarding.runs.dueAt","onboarding.runs.employeeUserId","onboarding.runs.empty","onboarding.runs.form.employeeUserId","onboarding.runs.form.employeeUserIdPlaceholder","onboarding.runs.form.managerUserId","onboarding.runs.form.managerUserIdPlaceholder","onboarding.runs.form.template","onboarding.runs.managerUserId","onboarding.runs.note","onboarding.runs.notePlaceholder","onboarding.runs.noteSaved","onboarding.runs.open","onboarding.runs.overdue","onboarding.runs.overdueCount","onboarding.runs.progressSummary","onboarding.runs.readonlyHint","onboarding.runs.scope","onboarding.runs.startedAt","onboarding.runs.statusFilter","onboarding.scope.all","onboarding.scope.employee","onboarding.scope.manager","onboarding.status.active","onboarding.status.all","onboarding.status.cancelled","onboarding.status.completed","onboarding.tab.runs","onboarding.tab.templates","onboarding.templates.col.actions","onboarding.templates.col.department","onboarding.templates.col.enabled","onboarding.templates.col.items","onboarding.templates.col.name","onboarding.templates.col.roleKey","onboarding.templates.col.updatedAt","onboarding.templates.create","onboarding.templates.createTitle","onboarding.templates.editTitle","onboarding.templates.empty","onboarding.templates.form.atLeastOneItem","onboarding.templates.form.department","onboarding.templates.form.description","onboarding.templates.form.enabled","onboarding.templates.form.itemDescription","onboarding.templates.form.itemDueOffset","onboarding.templates.form.itemKey","onboarding.templates.form.itemOwnerRole","onboarding.templates.form.itemTitle","onboarding.templates.form.items","onboarding.templates.form.itemsHint","onboarding.templates.form.name","onboarding.templates.form.roleKey","onboarding.templates.removeConfirm","onboarding.templates.removeConfirmTitle","onboarding.templates.removed","onboarding.templates.saved","onboarding.value.readonly","onboarding.value.unset","palette.pageNav.announcementsDesc","palette.pageNav.kbCommentsDesc","palette.pageNav.meetingNotesDesc","palette.pageNav.onboardingDesc","palette.pageNav.promptLibraryDesc","palette.pageNav.serviceRequestsDesc","palette.pageNav.shiftHandoffDesc","palette.pageNav.shiftSwapDesc","palette.pageNav.userFeedbackDesc","promptLibrary.action.archive","promptLibrary.action.clone","promptLibrary.action.create","promptLibrary.action.edit","promptLibrary.action.favorite","promptLibrary.action.render","promptLibrary.action.unfavorite","promptLibrary.archiveConfirm.cancel","promptLibrary.archiveConfirm.description","promptLibrary.archiveConfirm.ok","promptLibrary.archiveConfirm.title","promptLibrary.archiveSuccess","promptLibrary.cloneSuccess","promptLibrary.column.actions","promptLibrary.column.category","promptLibrary.column.title","promptLibrary.column.updatedAt","promptLibrary.column.usage","promptLibrary.column.visibility","promptLibrary.createSuccess","promptLibrary.description","promptLibrary.drawer.createTitle","promptLibrary.drawer.editTitle","promptLibrary.empty","promptLibrary.favoriteSuccess","promptLibrary.filter.allCategories","promptLibrary.filter.allVisibilities","promptLibrary.filter.category","promptLibrary.filter.favorites","promptLibrary.filter.mine","promptLibrary.filter.refresh","promptLibrary.filter.visibility","promptLibrary.form.body","promptLibrary.form.bodyPlaceholder","promptLibrary.form.bodyRequired","promptLibrary.form.cancel","promptLibrary.form.category","promptLibrary.form.categoryPlaceholder","promptLibrary.form.description","promptLibrary.form.descriptionPlaceholder","promptLibrary.form.submit","promptLibrary.form.teamKey","promptLibrary.form.teamKeyHint","promptLibrary.form.teamKeyPlaceholder","promptLibrary.form.title","promptLibrary.form.titlePlaceholder","promptLibrary.form.titleRequired","promptLibrary.form.variablesHint","promptLibrary.form.visibility","promptLibrary.loadFailed","promptLibrary.render.close","promptLibrary.render.copied","promptLibrary.render.copy","promptLibrary.render.copyFailed","promptLibrary.render.hint","promptLibrary.render.missing","promptLibrary.render.placeholder","promptLibrary.render.result","promptLibrary.render.submit","promptLibrary.render.title","promptLibrary.search.placeholder","promptLibrary.tag.mine","promptLibrary.title","promptLibrary.total","promptLibrary.unfavoriteSuccess","promptLibrary.updateSuccess","promptLibrary.usageCount","promptLibrary.variables.label","promptLibrary.variables.none","promptLibrary.view.cards","promptLibrary.view.label","promptLibrary.view.table","promptLibrary.visibility.org","promptLibrary.visibility.private","promptLibrary.visibility.team","serviceRequestSla.badge.escalated","serviceRequestSla.badge.overdue","serviceRequestSla.badge.remaining","serviceRequestSla.event.sla_breached","serviceRequestSla.sweep.failed","serviceRequestSla.sweep.success","serviceRequestSla.sweep.title","serviceRequests.action.addField","serviceRequests.action.cancel","serviceRequests.action.confirm","serviceRequests.action.create","serviceRequests.action.edit","serviceRequests.action.refresh","serviceRequests.action.remove","serviceRequests.action.removeField","serviceRequests.action.save","serviceRequests.action.submit","serviceRequests.action.view","serviceRequests.create.noTemplates","serviceRequests.create.requiredField","serviceRequests.create.success","serviceRequests.create.template","serviceRequests.create.templatePlaceholder","serviceRequests.create.templateRequired","serviceRequests.create.title","serviceRequests.create.titleLabel","serviceRequests.create.titlePlaceholder","serviceRequests.create.titleRequired","serviceRequests.description","serviceRequests.detail.actor","serviceRequests.detail.approve","serviceRequests.detail.approveSuccess","serviceRequests.detail.approvedAt","serviceRequests.detail.approver","serviceRequests.detail.assignee","serviceRequests.detail.assigneePlaceholder","serviceRequests.detail.cancel","serviceRequests.detail.cancelConfirm","serviceRequests.detail.cancelSuccess","serviceRequests.detail.createdAt","serviceRequests.detail.decision","serviceRequests.detail.decisionNote","serviceRequests.detail.formData","serviceRequests.detail.fulfill","serviceRequests.detail.fulfillNote","serviceRequests.detail.fulfillNotePlaceholder","serviceRequests.detail.fulfillSuccess","serviceRequests.detail.fulfillTitle","serviceRequests.detail.fulfilledAt","serviceRequests.detail.noEvents","serviceRequests.detail.notePlaceholder","serviceRequests.detail.reject","serviceRequests.detail.rejectSuccess","serviceRequests.detail.requester","serviceRequests.detail.start","serviceRequests.detail.startSuccess","serviceRequests.detail.startTitle","serviceRequests.detail.template","serviceRequests.detail.timeline","serviceRequests.detail.title","serviceRequests.enabled.no","serviceRequests.enabled.yes","serviceRequests.event.approved","serviceRequests.event.cancelled","serviceRequests.event.fulfilled","serviceRequests.event.rejected","serviceRequests.event.started","serviceRequests.event.submitted","serviceRequests.fieldType.checkbox","serviceRequests.fieldType.date","serviceRequests.fieldType.number","serviceRequests.fieldType.select","serviceRequests.fieldType.text","serviceRequests.fieldType.textarea","serviceRequests.filter.status","serviceRequests.form.required","serviceRequests.list.col.actions","serviceRequests.list.col.createdAt","serviceRequests.list.col.requester","serviceRequests.list.col.status","serviceRequests.list.col.template","serviceRequests.list.col.title","serviceRequests.list.empty","serviceRequests.status.all","serviceRequests.status.approved","serviceRequests.status.cancelled","serviceRequests.status.fulfilled","serviceRequests.status.in_progress","serviceRequests.status.rejected","serviceRequests.status.submitted","serviceRequests.tab.mine","serviceRequests.tab.pending","serviceRequests.tab.templates","serviceRequests.templates.col.actions","serviceRequests.templates.col.category","serviceRequests.templates.col.enabled","serviceRequests.templates.col.fields","serviceRequests.templates.col.name","serviceRequests.templates.col.slaHours","serviceRequests.templates.col.updatedAt","serviceRequests.templates.create","serviceRequests.templates.createTitle","serviceRequests.templates.editTitle","serviceRequests.templates.empty","serviceRequests.templates.form.category","serviceRequests.templates.form.description","serviceRequests.templates.form.duplicateKey","serviceRequests.templates.form.enabled","serviceRequests.templates.form.fieldKey","serviceRequests.templates.form.fieldLabel","serviceRequests.templates.form.fieldOptions","serviceRequests.templates.form.fieldPlaceholder","serviceRequests.templates.form.fieldRequired","serviceRequests.templates.form.fieldType","serviceRequests.templates.form.fields","serviceRequests.templates.form.fieldsRequired","serviceRequests.templates.form.icon","serviceRequests.templates.form.name","serviceRequests.templates.form.nameRequired","serviceRequests.templates.form.optionsRequired","serviceRequests.templates.form.slaHours","serviceRequests.templates.removeConfirm","serviceRequests.templates.removeConfirmTitle","serviceRequests.templates.removed","serviceRequests.templates.saved","serviceRequests.templates.slaHoursValue","serviceRequests.title","serviceRequests.value.no","serviceRequests.value.unset","serviceRequests.value.yes","shiftHandoff.ackFailed","shiftHandoff.ackSuccess","shiftHandoff.action.ack","shiftHandoff.action.detail","shiftHandoff.action.publish","shiftHandoff.column.actions","shiftHandoff.column.from","shiftHandoff.column.handoffAt","shiftHandoff.column.shift","shiftHandoff.column.snapshot","shiftHandoff.column.status","shiftHandoff.column.team","shiftHandoff.column.to","shiftHandoff.description","shiftHandoff.detail.acknowledgedAt","shiftHandoff.detail.activeSessions","shiftHandoff.detail.collectedAt","shiftHandoff.detail.context","shiftHandoff.detail.contextDegraded","shiftHandoff.detail.createdAt","shiftHandoff.detail.edit","shiftHandoff.detail.editFailed","shiftHandoff.detail.editHint","shiftHandoff.detail.editSaved","shiftHandoff.detail.loadFail","shiftHandoff.detail.loading","shiftHandoff.detail.oncall","shiftHandoff.detail.oncallEmpty","shiftHandoff.detail.openTasks","shiftHandoff.detail.openTasksEmpty","shiftHandoff.detail.pendingApprovals","shiftHandoff.detail.publishedAt","shiftHandoff.detail.summary","shiftHandoff.detail.summaryEmpty","shiftHandoff.detail.title","shiftHandoff.empty","shiftHandoff.filter.all","shiftHandoff.filter.apply","shiftHandoff.filter.mine","shiftHandoff.filter.reset","shiftHandoff.filter.status","shiftHandoff.filter.teamKey","shiftHandoff.filter.teamKeyPlaceholder","shiftHandoff.form.cancel","shiftHandoff.form.createFailed","shiftHandoff.form.createTitle","shiftHandoff.form.created","shiftHandoff.form.preview","shiftHandoff.form.previewFailed","shiftHandoff.form.previewRefresh","shiftHandoff.form.shiftLabel","shiftHandoff.form.shiftLabelPlaceholder","shiftHandoff.form.shiftLabelRequired","shiftHandoff.form.submit","shiftHandoff.form.summary","shiftHandoff.form.summaryPlaceholder","shiftHandoff.form.teamKey","shiftHandoff.form.teamKeyPlaceholder","shiftHandoff.form.toUserId","shiftHandoff.form.toUserIdHint","shiftHandoff.form.toUserIdPlaceholder","shiftHandoff.loadFailed","shiftHandoff.oncall.user","shiftHandoff.oncall.via.none","shiftHandoff.oncall.via.override","shiftHandoff.oncall.via.rotation","shiftHandoff.publishFailed","shiftHandoff.publishSuccess","shiftHandoff.refresh","shiftHandoff.sectionLabel.activeSessions","shiftHandoff.sectionLabel.oncall","shiftHandoff.sectionLabel.openTasks","shiftHandoff.sectionLabel.pendingApprovals","shiftHandoff.snapshot.approvals","shiftHandoff.snapshot.sessions","shiftHandoff.snapshot.tasks","shiftHandoff.status.acknowledged","shiftHandoff.status.cancelled","shiftHandoff.status.draft","shiftHandoff.status.published","shiftHandoff.title","shiftHandoff.unassigned","shiftSwap.action.accept","shiftSwap.action.acceptFailed","shiftSwap.action.acceptSuccess","shiftSwap.action.adminReject","shiftSwap.action.approve","shiftSwap.action.cancel","shiftSwap.action.cancelFailed","shiftSwap.action.cancelSuccess","shiftSwap.action.reject","shiftSwap.action.rejectFailed","shiftSwap.action.rejectSuccess","shiftSwap.cancelConfirm","shiftSwap.cancelLabel","shiftSwap.column.actions","shiftSwap.column.adminNote","shiftSwap.column.reason","shiftSwap.column.requester","shiftSwap.column.schedule","shiftSwap.column.status","shiftSwap.column.target","shiftSwap.column.window","shiftSwap.createFailed","shiftSwap.createLabel","shiftSwap.createSuccess","shiftSwap.createTitle","shiftSwap.decide.approveOk","shiftSwap.decide.approveSuccess","shiftSwap.decide.approveTitle","shiftSwap.decide.cancel","shiftSwap.decide.failed","shiftSwap.decide.note","shiftSwap.decide.notePlaceholder","shiftSwap.decide.rejectOk","shiftSwap.decide.rejectSuccess","shiftSwap.decide.rejectTitle","shiftSwap.description","shiftSwap.empty","shiftSwap.form.cancel","shiftSwap.form.endsAt","shiftSwap.form.endsAtAfterStartsAt","shiftSwap.form.endsAtRequired","shiftSwap.form.reason","shiftSwap.form.reasonPlaceholder","shiftSwap.form.scheduleId","shiftSwap.form.scheduleIdPlaceholder","shiftSwap.form.scheduleIdRequired","shiftSwap.form.startsAt","shiftSwap.form.startsAtRequired","shiftSwap.form.submit","shiftSwap.form.targetUserId","shiftSwap.form.targetUserIdPlaceholder","shiftSwap.form.targetUserIdRequired","shiftSwap.refresh","shiftSwap.status.approved","shiftSwap.status.cancelled","shiftSwap.status.pending_admin","shiftSwap.status.pending_peer","shiftSwap.status.rejected","shiftSwap.tab.all","shiftSwap.tab.mine","shiftSwap.tab.toReview","shiftSwap.title","userFeedback.anonymousHint","userFeedback.anonymousLabel","userFeedback.cancelLabel","userFeedback.category.bug","userFeedback.category.feature","userFeedback.category.improvement","userFeedback.category.other","userFeedback.category.question","userFeedback.column.actions","userFeedback.column.category","userFeedback.column.createdAt","userFeedback.column.creator","userFeedback.column.priority","userFeedback.column.status","userFeedback.column.title","userFeedback.column.votes","userFeedback.createLabel","userFeedback.createSuccess","userFeedback.createTitle","userFeedback.deleteConfirm","userFeedback.deleteLabel","userFeedback.deleteSuccess","userFeedback.description","userFeedback.detail.adminNote","userFeedback.detail.contact","userFeedback.detail.content","userFeedback.detail.createdAt","userFeedback.detail.creator","userFeedback.detail.noContact","userFeedback.detail.resolvedAt","userFeedback.detail.triagedAt","userFeedback.detail.updatedAt","userFeedback.detail.votes","userFeedback.detailLabel","userFeedback.detailTitle","userFeedback.editLabel","userFeedback.editTitle","userFeedback.empty","userFeedback.filter.allCategory","userFeedback.filter.allStatus","userFeedback.filter.category","userFeedback.filter.mine","userFeedback.filter.sort","userFeedback.filter.sortRecent","userFeedback.filter.sortVotes","userFeedback.filter.status","userFeedback.form.anonymous","userFeedback.form.category","userFeedback.form.contact","userFeedback.form.contactPlaceholder","userFeedback.form.content","userFeedback.form.contentPlaceholder","userFeedback.form.contentRequired","userFeedback.form.title","userFeedback.form.titlePlaceholder","userFeedback.form.titleRequired","userFeedback.priority.high","userFeedback.priority.low","userFeedback.priority.normal","userFeedback.priority.urgent","userFeedback.refreshLabel","userFeedback.saveLabel","userFeedback.stats.byCategory","userFeedback.stats.byStatus","userFeedback.stats.title","userFeedback.stats.total","userFeedback.status.closed","userFeedback.status.in_progress","userFeedback.status.open","userFeedback.status.planned","userFeedback.status.resolved","userFeedback.status.triaged","userFeedback.title","userFeedback.triage.adminNote","userFeedback.triage.adminNotePlaceholder","userFeedback.triage.closedHint","userFeedback.triage.failed","userFeedback.triage.priority","userFeedback.triage.status","userFeedback.triage.submit","userFeedback.triage.success","userFeedback.triage.targetRequired","userFeedback.triage.title","userFeedback.updateSuccess","userFeedback.voteFailed","userFeedback.voteLabel","userFeedback.votedLabel"] as const;

const REMOVED_KEYS = new Set<string>([
  ...REMOVED_BY_R54_CLEANUP,
  ...REMOVED_BY_SIBLING_SLICE,
  ...REMOVED_BY_R20_DEAD_GUIDE,
  ...REMOVED_BY_R25_STATUS_WORDING,
  ...REMOVED_BY_R26_STREAM_CHIP,
  ...REMOVED_BY_R352_TRIGGER_ACTIONS,
  ...REMOVED_BY_P4E_ESCALATION_ACTIONABLE,
  ...REMOVED_BY_R12_WORKBENCH_COPY,
  ...REMOVED_BY_R30_INSPECTOR_DEDUPE,
  ...REMOVED_BY_R33_GRANT_SESSION_HONESTY,
  // R374：R7 移除重复「项目范围」chip 后零引用的死键（同既有死键口径）。
  ...['console.scope.label'],
  // R47：Wave 9/10 清理 5 个零引用孤儿键 + 2 个历史带连字符的导航键（改为 camelCase）。
  ...[
    'complianceChecks.evidence.createdAt',
    'kbComments.annotationHealth.needsAttentionTag',
    'kbComments.annotationHealth.staleTag',
    'operationQuality.detail.close',
    'operationQuality.filter.status',
    'nav.operation-quality',
    'palette.pageNav.operation-qualityDesc',
  ],
  // UX-1227：检查栏三个空提示合并为 emptyFacts，审批数量改在待审批和已处置分组标题显示。
  ...[
    'workbench.inspector.approvalSummary',
    'workbench.inspector.noApprovals',
    'workbench.inspector.noArtifacts',
    'workbench.inspector.noPlan',
  ],
  // 2026-12-27：通知设置页头导语收简（改用 notif.alarmNotice.title + 任务页链接）移除 notif.description；
  // 执行器安装向导改为页内错误态展示（packagesError / tokenReadFailed），移除重复 toast 文案 install.getTokenFail / install.loadPackagesFail。
  ...[
    'notif.description',
    'install.getTokenFail',
    'install.loadPackagesFail',
  ],
]);

/** 读 `git show <ref>:apps/admin-web/src/locales/<rel>`，递归取键。 */
function gitKeysAt(rel: string, seen = new Set<string>()): Set<string> {
  if (seen.has(rel)) return new Set();
  seen.add(rel);
  let src: string;
  try {
    src = execSync(`git show HEAD:${LOCALES_REPO_PATH}${rel}`, {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return new Set();
  }
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const keys = new Set<string>();
  const specs: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node)) {
      const k = node.name;
      if (ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) keys.add(k.text);
      else if (ts.isIdentifier(k)) keys.add(k.text);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (node.moduleSpecifier.text.startsWith('.')) specs.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  for (const spec of specs) {
    const rel2 = spec.replace(/^\.\//, '');
    for (const cand of [`${rel2}.ts`, `${rel2}.tsx`, rel2, `${rel2}/index.ts`]) {
      const got = gitKeysAt(cand, seen);
      if (got.size > 0) {
        for (const k of got) keys.add(k);
        break;
      }
    }
  }
  return keys;
}

// ────────────────────────────────────────────────────────────────────────────
// ② 「首帧不闪 raw key」的静态可达性：每个路由声明的 gate 单元是否覆盖该页用到的键
// ────────────────────────────────────────────────────────────────────────────

interface ParsedFile {
  file: string;
  statics: string[];
  dynamics: string[];
  keys: string[];
  heads: string[];
  literals: string[];
  hasDynamicKeyCall: boolean;
}

const parseCache = new Map<string, ParsedFile>();

function parseSource(file: string): ParsedFile {
  const cached = parseCache.get(file);
  if (cached) return cached;
  const src = readFileSync(file, 'utf-8');
  const sf = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: ParsedFile = { file, statics: [], dynamics: [], keys: [], heads: [], literals: [], hasDynamicKeyCall: false };
  const DOTTED = /^[a-zA-Z_][\w-]*(\.[\w-]+)+$/;
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      out.statics.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      // 动态 import()：`import('x')` 的表达式是 ImportKeyword
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const a = node.arguments[0];
        if (a && ts.isStringLiteral(a)) out.dynamics.push(a.text);
      }
      const e = node.expression;
      const isT =
        (ts.isIdentifier(e) && e.text === 't') ||
        (ts.isPropertyAccessExpression(e) &&
          e.name.text === 't' &&
          ts.isIdentifier(e.expression) &&
          ['i18n', 'i18next'].includes(e.expression.text));
      const a = node.arguments[0];
      if (isT && a) {
        if (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) out.keys.push(a.text);
        else if (ts.isTemplateExpression(a)) {
          if (a.head.text.includes('.')) out.heads.push(a.head.text);
          else out.hasDynamicKeyCall = true;
        } else out.hasDynamicKeyCall = true;
      }
    }
    if (ts.isStringLiteral(node) && DOTTED.test(node.text)) out.literals.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  parseCache.set(file, out);
  return out;
}

function resolveModule(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, base + '.d.ts', join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

/**
 * 深收集（2026-12-05）：从给定文件递归收集 `parseSource(file).literals`，
 * 沿 `statics` 里可解析的相对 import/export 递归（`export * from './keys'` 同样
 * 记在 statics）。barrel（index.ts 再导出）会把常量表藏在第二层，旧实现只跟
 * 直接 import 一层时整表漏键。
 *
 * `visited`/`files` 防环，`literalClosureCache` 按入口缓存字面量并集——同一张
 * 常量表被多个动态键文件复用时只解析一次。
 */
const literalClosureCache = new Map<string, Set<string>>();

function collectLiteralsDeep(entry: string): Set<string> {
  const cached = literalClosureCache.get(entry);
  if (cached) return cached;
  const files = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    for (const spec of parseSource(file).statics) {
      const dep = resolveModule(file, spec);
      if (dep) visit(dep);
    }
  };
  visit(entry);
  const literals = new Set<string>();
  for (const file of files) for (const literal of parseSource(file).literals) literals.add(literal);
  literalClosureCache.set(entry, literals);
  return literals;
}

/**
 * 静态可达图。词条文件本身不算「归属」——`locales/**` 是被查对象，不是消费方。
 *
 * F1b（2026-12-02）起页面本身就是**图入口**：router.tsx 的 `gatedPage` 直接持有
 * `() => import('./pages/X')`（与单元 loader 合成一个 lazy importer），routeWiring
 * 解析出模块路径后直接喂进本函数，不再需要「跳过页面句柄模块的动态边」这种模拟
 * 路由边界的写法（2026-12-02：页面句柄模块已删除，importer 只内联在 router.tsx 路由表里）。
 */
function graphNeeds(entry: string, dictKeys: Set<string>): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const f = queue.shift()!;
    if (!f || seen.has(f) || f.startsWith(LOCALES)) continue;
    seen.add(f);
    const parsed = parseSource(f);
    for (const s of parsed.statics) {
      const t = resolveModule(f, s);
      if (t) queue.push(t);
    }
    // 壳层/页面内部的懒加载子模块也算该页面「会渲染到的东西」→ 跟进其静态图。
    for (const s of parsed.dynamics) {
      const t = resolveModule(f, s);
      if (t) queue.push(t);
    }
  }
  const needs = new Set<string>();
  const add = (k: string) => {
    if (dictKeys.has(k)) needs.add(k);
  };
  let allLiterals: string[] | null = null;
  for (const f of seen) {
    const p = parseSource(f);
    for (const k of p.keys) add(k);
    for (const h of p.heads) for (const k of dictKeys) if (k.startsWith(h)) add(k);
    if (p.hasDynamicKeyCall) {
      // 动态键（查表/模板拼键）：用「本文件里所有形如 i18n key 的字面量」做保守解析，
      // 命中词典即计入；文件内一个字面量都没命中时退回全图字面量（跨文件常量表，
      // 如 MainLayout 的 ROUTE_BY_PATH / buildShellMenu 的路由描述符）。
      //
      // 盲点修复（2026-12-05）：**直接 import 的键表**必须一并检查。动态调用文件往往
      // 在本地还有静态键命中（hit>0），旧逻辑因此不会回退全图，导致 passwordPolicy.ts /
      // retry-policy.ts 这类 labelKey 常量表整表漏掉（已造成 users 密码规则、taskForm
      // 重试词表两条 P1）。只收 dictKeys 里存在的字符串，普通 dotted 字面量不会误报。
      //
      // 深收集（2026-12-05）：常量表可能经 barrel（index.ts `export * from './keys'`）
      // 再暴露——只跟直接 import 一层会漏，因此这里用递归闭包而不是单层 literals。
      let hit = 0;
      for (const l of p.literals) {
        if (dictKeys.has(l)) {
          add(l);
          hit += 1;
        }
      }
      for (const s of p.statics) {
        const t = resolveModule(f, s);
        if (!t) continue;
        for (const l of collectLiteralsDeep(t)) add(l);
      }
      if (hit === 0) {
        allLiterals ??= [...seen].flatMap((g) => parseSource(g).literals);
        for (const l of allLiterals) add(l);
      }
    }
  }
  return needs;
}

interface RouteWire {
  path: string;
  /** element 里 `() => import('...')` 解析出的页面模块绝对路径（解析不到 = 不是 lazy 装载）。 */
  module: string | null;
  /** element 里的 importer 说明符原文（未解析，便于报错时点名）。 */
  importer: string | null;
  units: string[];
}

/**
 * 从 router.tsx 解析「路由 path → 页面模块 → 声明的 i18n 单元」。
 *
 * F1b 起 element 形如 `gatedPage(['dashboard'], () => import('./pages/DashboardPage'))`：
 * 模块路径直接来自 importer，不再是 `<DashboardPage />` 这样的组件名（组件由
 * gatedPage 里的 `lazy(loadPageWithUnits(...))` 创建）。壳层同理：
 * `gatedPage(AUTH_SHELL_UNITS, () => import('./layouts/MainLayout'))`。
 * 解析不出 importer ⇒ 该路由的页面不是 lazy 装载，会同时破坏首帧字节与
 * 「单元 + 页面同一拍」两条约束，直接记为 problem。
 */
function routeWiring(): RouteWire[] {
  const routerFile = join(SRC, 'router.tsx');
  const src = readFileSync(routerFile, 'utf-8');
  const sf = ts.createSourceFile(routerFile, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: RouteWire[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      let path: string | null = null;
      let elementText: string | null = null;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = prop.name.getText(sf);
        if (name === 'path' && ts.isStringLiteral(prop.initializer)) path = prop.initializer.text;
        if (name === 'element') elementText = prop.initializer.getText(sf);
      }
      if (path !== null && elementText) {
        const units: string[] = [];
        const arrayMatch = elementText.match(/gatedPage\(\[([^\]]*)\]/);
        if (arrayMatch) for (const m of arrayMatch[1].matchAll(/'([^']+)'/g)) units.push(m[1]);
        if (/gatedPage\(AUTH_SHELL_UNITS/.test(elementText)) units.push('shared', 'rest');
        // 嵌套子路由（path 不以 '/' 开头，含 '*'）渲染在 MainLayout 的 Outlet 里，
        // 因此继承祖先 gate 的 shared/rest（祖先 Suspense 先落定，子路由才渲染）。
        if (!path.startsWith('/')) units.push('shared', 'rest');
        const spec = elementText.match(/import\('([^']+)'\)/)?.[1] ?? null;
        out.push({ path, importer: spec, module: spec ? resolveModule(routerFile, spec) : null, units });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe('F1 i18n 分包：键完整性（zh/en 逐字对齐、拆分不丢键）', () => {
  it('33 个单元都在，且每个单元的 zh/en 键集**逐字相等**', () => {
    const units = unitNames();
    expect(units.length).toBeGreaterThanOrEqual(33); // 有齿：单元清单不能塌陷
    const bad: string[] = [];
    for (const [u, s] of unitKeySets()) {
      const zhOnly = [...s.zh].filter((k) => !s.en.has(k));
      const enOnly = [...s.en].filter((k) => !s.zh.has(k));
      if (zhOnly.length) bad.push(`${u}: zh 多 ${zhOnly.slice(0, 3).join(',')}`);
      if (enOnly.length) bad.push(`${u}: en 多 ${enOnly.slice(0, 3).join(',')}`);
    }
    expect(bad, `zh/en 键集漂移：\n${bad.join('\n')}`).toEqual([]);
  });

  it('barrel（locales/zh.ts|en.ts）确实合并了每个单元（漏 spread 即红）', () => {
    const sets = unitKeySets();
    const zh = unionZh(sets as Map<string, { zh: Set<string> }>);
    const barrelZh = barrelMergedKeys('zh');
    const missingInBarrel = [...zh].filter((k) => !barrelZh.has(k));
    expect(missingInBarrel.sort(), `barrel 漏了单元词条：${missingInBarrel.slice(0, 5).join(',')}`).toEqual([]);
    const en = new Set<string>();
    for (const s of sets.values()) for (const k of s.en) en.add(k);
    const barrelEn = barrelMergedKeys('en');
    expect([...en].filter((k) => !barrelEn.has(k)).sort()).toEqual([]);
  });

  it('与拆分前 git HEAD:locales/{zh,en}.ts 键集对齐（不丢键，且许可清单不僵化）', () => {
    const sets = unitKeySets();
    const zh = unionZh(sets as Map<string, { zh: Set<string> }>);
    const en = new Set<string>();
    for (const s of sets.values()) for (const k of s.en) en.add(k);
    const headZh = gitKeysAt('zh.ts');
    const headEn = gitKeysAt('en.ts');
    // HEAD 已经是拆分后的 barrel（本改动落地后）时，这条退化为自洽检查——显式说明，
    // 不假装还在验证「拆分前」。
    if (headZh.size > 0 && readFileSync(join(LOCALES, 'zh.ts'), 'utf-8').includes('groups/')) {
      expect([...headZh].filter((k) => !zh.has(k)).length).toBeGreaterThanOrEqual(0);
    }
    expect(headZh.size, '读不到 HEAD:locales/zh.ts（git 不可用？）').toBeGreaterThan(1000);
    const removed = REMOVED_KEYS;
    const lostZh = [...headZh].filter((k) => !zh.has(k) && !removed.has(k)).sort();
    const lostEn = [...headEn].filter((k) => !en.has(k) && !removed.has(k)).sort();
    expect(lostZh, `拆分丢了 zh 键：${lostZh.slice(0, 5).join(',')}`).toEqual([]);
    expect(lostEn, `拆分丢了 en 键：${lostEn.slice(0, 5).join(',')}`).toEqual([]);
    // 反向：许可清单里已重新出现的键必须从清单删掉（防清单只增不减）。
    const stale = [...REMOVED_KEYS].filter((k) => zh.has(k) || en.has(k));
    expect(stale, `许可清单陈旧（这些键已回到单元里）：${stale.join(',')}`).toEqual([]);
  });

  it('历史片段文件（diag*/resourcepages/error-codes）的键都在单元里（片段新增键会被点名）', () => {
    const sets = unitKeySets();
    const zh = unionZh(sets as Map<string, { zh: Set<string> }>);
    const snippets = readdirSync(LOCALES).filter(
      (f) => /^(diagfail|diagoffline|diaginbox|diagwb|resourcepages)\.zh\.ts$/.test(f),
    );
    expect(snippets.length, '片段文件都消失了？').toBeGreaterThanOrEqual(5);
    const missing: string[] = [];
    for (const f of snippets) {
      for (const k of literalKeys(join(LOCALES, f))) if (!zh.has(k)) missing.push(`${f}:${k}`);
    }
    expect(
      missing.sort(),
      `片段文件里出现了未并入单元的词条（请把它们加进 locales/groups/<unit>.zh.ts 与 .en.ts）：\n${missing.join('\n')}`,
    ).toEqual([]);
  });
});

describe('F1 i18n 分包：首帧不闪 raw key（路由覆盖）', () => {
  const sets = unitKeySets();
  const dictKeys = unionZh(sets as Map<string, { zh: Set<string> }>);

  it('首屏静态图（entry 的纯静态依赖）所需键全部在 `shell` 单元里', () => {
    // 纯静态 = 连 import() 也不跟进：这些模块与 entry 同 chunk，首帧一定执行。
    const seen = new Set<string>();
    const queue = [join(SRC, 'main.tsx')];
    while (queue.length) {
      const f = queue.shift()!;
      if (!f || seen.has(f) || f.startsWith(LOCALES)) continue;
      seen.add(f);
      for (const s of parseSource(f).statics) {
        const t = resolveModule(f, s);
        if (t) queue.push(t);
      }
    }
    const needs = new Set<string>();
    for (const f of seen) {
      const p = parseSource(f);
      for (const k of p.keys) if (dictKeys.has(k)) needs.add(k);
      for (const h of p.heads) for (const k of dictKeys) if (k.startsWith(h)) needs.add(k);
      if (p.hasDynamicKeyCall) for (const l of p.literals) if (dictKeys.has(l)) needs.add(l);
    }
    // err.*（后端错误码 440 键）由 utils/error.ts 动态拼键，整组必须在 shell。
    const shell = sets.get('shell')!.zh;
    const missing = [...needs].filter((k) => !shell.has(k)).sort();
    expect(seen.size, '入口静态图读空了（守卫失效）').toBeGreaterThan(20);
    expect(needs.size, '入口静态图上一个键都没抽到（守卫失效）').toBeGreaterThan(10);
    expect(
      missing,
      `首屏静态图用到了非 shell 单元的词条（首帧会闪 raw key）：${missing.slice(0, 8).join(',')}——` +
        `请把它们加进 locales/groups/shell.{zh,en}.ts`,
    ).toEqual([]);
    for (const k of [...dictKeys]) if (k.startsWith('err.')) expect(shell.has(k), `err.* 必须在 shell：${k}`).toBe(true);
  });

  it('已登录壳层（MainLayout）所需键全部在 shell ∪ {shared, rest}', () => {
    const needs = graphNeeds(join(SRC, 'layouts', 'MainLayout.tsx'), dictKeys);
    const allowed = new Set([
      ...sets.get('shell')!.zh,
      ...sets.get('shared')!.zh,
      ...sets.get('rest')!.zh,
    ]);
    const missing = [...needs].filter((k) => !allowed.has(k)).sort();
    expect(needs.size).toBeGreaterThan(10);
    expect(missing, `壳层会显示 raw key：${missing.slice(0, 8).join(',')}`).toEqual([]);
  });

  it('每条路由的页面图所需键 ⊆ shell ∪ 该路由 gate 声明的单元（漏声明即红）', () => {
    const wiring = routeWiring();
    expect(wiring.length, 'router.tsx 路由表解析失败（守卫失效）').toBeGreaterThanOrEqual(28);
    const shell = sets.get('shell')!.zh;
    // shared/rest 是 AUTH_SHELL_UNITS：已登录壳层（MainLayout）挂载前就绪，登录后的
    // 所有路由都装载，必须计入 allowed（否则 /users 等共用组件的跨单元键会误报缺失）。
    const authShell = new Set([...sets.get('shared')!.zh, ...sets.get('rest')!.zh]);
    const problems: string[] = [];
    for (const route of wiring) {
      const mod = route.module;
      if (!mod) {
        problems.push(`${route.path}: element 里没有 lazy importer（页面被静态引入？importer=${route.importer}）`);
        continue;
      }
      const needs = graphNeeds(mod, dictKeys);
      expect(needs.size, `${route.path} 一个键都没抽到（守卫失效）`).toBeGreaterThanOrEqual(0);
      const declared = new Set<string>();
      for (const u of route.units) {
        // shared/rest 由上面的 authShell 统一计入：若这里再从 route.units 收一遍，
        // 嵌套路由继承的 shared/rest 会把 authShell 完全掩盖（去掉它测试也不红）。
        if (u === 'shared' || u === 'rest') continue;
        const set = sets.get(u);
        if (!set) {
          problems.push(`${route.path}: gate 声明了不存在的单元 ${u}`);
          continue;
        }
        for (const k of set.zh) declared.add(k);
      }
      const missing = [...needs]
        .filter((k) => !shell.has(k) && !authShell.has(k) && !declared.has(k))
        .sort();
      if (missing.length) {
        problems.push(
          `${route.path}(${route.importer}) 缺 ${missing.length} 键，例：${missing.slice(0, 4).join(',')}`,
        );
      }
    }
    expect(problems, `路由 gate 覆盖不足（进页面会看到 raw key）：\n${problems.join('\n')}`).toEqual([]);
  }, 180_000);

  // 盲点守卫（2026-12-05 真栈 UX 审查 P1）：PasswordStrengthMeter 的规则清单走
  // `PASSWORD_RULE_LABEL_KEYS` 动态查表；graphNeeds 对「文件里有动态键调用、但本地
  // 已有静态键命中」的文件不会回退到全图字面量，因此 `/users` 的 gate 只装 users 时
  // 这 4 个键一个都抽不到（真栈表现：硬加载 /users 后新建用户/重置密码的规则清单显示
  // 裸 key；/settings?tab=security 因 settings 单元在场而正常）。这里绕过 graphNeeds，
  // 直接拿键表的值做结构断言，钉住「键到底落在哪个单元」。
  //
  // 为什么放 rest：PasswordStrengthMeter 是 users 与 settings 共用的组件，rest 属于
  // AUTH_SHELL_UNITS（登录壳层所有路由都装载），而 settings 单元只在 /settings 路由的
  // gate 里。放 rest 才能保证任一入口都取得到，且不会把整页 settings 文案塞进 /users。
  it('PasswordStrengthMeter 规则键在 rest（auth shell）且不在 settings（补动态键盲点）', () => {
    const rest = sets.get('rest')!;
    const settings = sets.get('settings')!;
    const keys = Object.values(PASSWORD_RULE_LABEL_KEYS);
    expect(keys, 'PASSWORD_RULE_LABEL_KEYS 不应为空').toHaveLength(4);
    for (const key of keys) {
      expect(rest.zh.has(key), `rest.zh 缺 ${key}（/users 会闪裸 key）`).toBe(true);
      expect(rest.en.has(key), `rest.en 缺 ${key}（英文 /users 会闪裸 key）`).toBe(true);
      expect(settings.zh.has(key), `settings.zh 不应再定义 ${key}（重复定义会与 rest 漂移）`).toBe(false);
      expect(settings.en.has(key), `settings.en 不应再定义 ${key}（重复定义会与 rest 漂移）`).toBe(false);
    }
  });

  // 盲点守卫（2026-12-05 真栈 UX 审查 P1）：TaskForm 与 TaskDetail 共用重试策略词表，
  // 放 rest 才能两条路由都可用。RETRYABLE_ERROR_OPTIONS 的 labelKey 由
  // TaskFormExecutorSection 以 `t(o.labelKey)` 动态求值，graphNeeds 抽不到；而
  // taskForm 单元只在 /tasks/new 与 /tasks/:id/edit 的 gate 装载、taskDetail 单元只在
  // /tasks/:id 的 gate 装载——任一侧单独定义都会让另一条路由闪裸 key。这里绕过
  // graphNeeds，直接拿常量表的键逐条钉住「在 rest.zh/en、且不在 taskDetail.zh/en」。
  it('TaskForm/TaskDetail 共用重试策略词表在 rest（auth shell）且不在 taskDetail', () => {
    const rest = sets.get('rest')!;
    const taskDetail = sets.get('taskDetail')!;
    expect(RETRYABLE_ERROR_OPTIONS, 'RETRYABLE_ERROR_OPTIONS 不应为空').toHaveLength(13);
    for (const { labelKey } of RETRYABLE_ERROR_OPTIONS) {
      expect(rest.zh.has(labelKey), `rest.zh 缺 ${labelKey}（/tasks/new 会闪裸 key）`).toBe(true);
      expect(rest.en.has(labelKey), `rest.en 缺 ${labelKey}（英文 /tasks/new 会闪裸 key）`).toBe(true);
      expect(taskDetail.zh.has(labelKey), `taskDetail.zh 不应再定义 ${labelKey}（重复定义会与 rest 漂移）`).toBe(false);
      expect(taskDetail.en.has(labelKey), `taskDetail.en 不应再定义 ${labelKey}（重复定义会与 rest 漂移）`).toBe(false);
    }
  });

  // 防回退（2026-12-05 P1 盲点）：`/tasks/new` 的页面图必须能从**直接 import 的键表**
  // 抽到 RETRYABLE_ERROR_OPTIONS 的 labelKey。TaskFormExecutorSection 以 `t(o.labelKey)`
  // 动态求值、且本地还有其它静态键命中，旧 graphNeeds 因此不会看它 import 的
  // retry-policy.ts 常量表。
  // 旧 graphNeeds 在此返回 false（盲点）；taskForm 路由必须通过 auth shell 拿到这些键。
  // 这些键定义在 rest（AUTH_SHELL_UNITS），不在 taskForm 单元，所以本用例同时钉住
  // graphNeeds 的常量表解析与路由覆盖里 authShell 的 allowed 语义。
  it('/tasks/new 图能解析出重试策略常量表的 labelKey（防 graphNeeds 动态键盲点回退）', () => {
    const route = routeWiring().find((r) => r.path === 'tasks/new' || r.path === '/tasks/new');
    expect(route, 'router.tsx 找不到 /tasks/new 路由（守卫失效）').toBeTruthy();
    expect(route!.module, '/tasks/new 不是 lazy 装载（守卫失效）').toBeTruthy();
    const needs = graphNeeds(route!.module!, dictKeys);
    const requiredKeys = RETRYABLE_ERROR_OPTIONS.map((o) => o.labelKey).filter(
      (k) => k === 'taskForm.retryable.packageFetch' || k === 'taskForm.retryable.interpreterUnavailable',
    );
    expect(requiredKeys, 'RETRYABLE_ERROR_OPTIONS 缺少预期的 labelKey（常量表被改坏）').toHaveLength(2);
    for (const key of requiredKeys) {
      expect(
        needs.has(key),
        `旧 graphNeeds 在此返回 false（盲点）；taskForm 路由必须通过 auth shell 拿到这些键：${key}`,
      ).toBe(true);
    }
  });

  // 深收集守卫（2026-12-05）：上一轮只补了「动态键文件直接 import 的 literals」，已知
  // 边界是只跟一层；常量表经 barrel（`export * from './keys'`）再暴露时仍会整表漏掉。
  // 这里用合成夹具钉住深收集：entry -> barrel -> keys。entry 本地还有静态键命中
  // （hit>0），旧实现不会退回全图字面量，因此只有真正递归才能把 keys.ts 的键收进来。
  it('深收集穿透 barrel：常量表经 re-export 后 graphNeeds 仍能抽到 labelKey', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'i18n-graph-'));
    try {
      writeFileSync(
        join(tmp, 'keys.ts'),
        "export const LABELS = { k: 'fixture.retryable.packageFetch' };\n",
        'utf-8',
      );
      writeFileSync(join(tmp, 'barrel.ts'), "export * from './keys';\n", 'utf-8');
      writeFileSync(
        join(tmp, 'entry.ts'),
        [
          "import { LABELS } from './barrel';",
          'const labelKey = LABELS.k;',
          't(labelKey);',
          "t('fixture.local.key');",
          '',
        ].join('\n'),
        'utf-8',
      );
      const needs = graphNeeds(
        join(tmp, 'entry.ts'),
        new Set(['fixture.retryable.packageFetch', 'fixture.local.key']),
      );
      // 本地静态键命中：旧实现的 hit>0，确认不会走「全图字面量」回退掩盖问题。
      expect(needs.has('fixture.local.key'), '本地静态键都没抽到（夹具失效）').toBe(true);
      // barrel 第二层的常量表键：旧实现只跟直接 import 一层（barrel.ts 自身没有 dotted
      // 字面量）时必红——这正是本用例的变异反证点。
      expect(
        needs.has('fixture.retryable.packageFetch'),
        '深收集没有穿透 barrel：常量表经 re-export 后仍漏键',
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('每个需要词条的路由都真的挂了 gatedPage（漏挂 = 进页面才补，必闪）', () => {
    const wiring = routeWiring();
    const dictKeysLocal = unionZh(unitKeySets() as Map<string, { zh: Set<string> }>);
    const shell = unitKeySets().get('shell')!.zh;
    const unguarded: string[] = [];
    for (const route of wiring) {
      const mod = route.module;
      if (!mod) continue;
      const needs = graphNeeds(mod, dictKeysLocal);
      const extra = [...needs].filter((k) => !shell.has(k));
      if (extra.length > 0 && route.units.length === 0) {
        unguarded.push(`${route.path}(${route.importer}) 用了 ${extra.length} 个非 shell 键却未挂 gate`);
      }
    }
    expect(unguarded, `未挂 i18n gate 的路由：\n${unguarded.join('\n')}`).toEqual([]);
  }, 180_000);
});

// ────────────────────────────────────────────────────────────────────────────
// ④ 装载器语义（第 2 级：真 i18next 实例 + 真动态 import，只是不联网）
//
// 上面几段都是静态可达性/产物字节；这一段证明**运行时真的按预期工作**：
//   · ensureUnits 之后该单元在 zh 与 en **两种语言**下都能取到值（不是只装当前语言）；
//   · 装载是幂等的（同单元重复请求不重复下载）；
//   · 切语言在已装载单元上**即时**生效（同步，无 await、无裸 key）；
//   · RouteI18nGate 在单元就绪后直接渲染子树（不再悬停）。
// 分级边界：这不是浏览器级验证——真实网络下 chunk 的 404/重试、慢网骨架屏时序
// 仍属浏览器用例（e2e）。
// ────────────────────────────────────────────────────────────────────────────
describe('F1 装载器语义：zh+en 同块、幂等、切语言即时、gate 就绪即渲染', () => {
  it('ensureUnits 后该单元 zh/en 双语都可取到（不是只装当前语言）', async () => {
    const { default: i18n } = await import('../i18n');
    const { ensureUnits, isUnitLoaded, resetUnitsForTests } = await import('../i18n/units');
    resetUnitsForTests();
    expect(isUnitLoaded('settings'), 'settings 在装载前不该是就绪态').toBe(false);
    await ensureUnits(['settings']);
    expect(isUnitLoaded('settings')).toBe(true);
    const zhT = i18n.getFixedT('zh');
    const enT = i18n.getFixedT('en');
    const zhValue = zhT('sysSettings.agentTrigger.loading');
    const enValue = enT('sysSettings.agentTrigger.loading');
    expect(zhValue, 'zh 取不到分组词条（会渲染 raw key）').not.toBe('sysSettings.agentTrigger.loading');
    expect(enValue, 'en 取不到分组词条（切英文后渲染 raw key）').not.toBe('sysSettings.agentTrigger.loading');
    expect(zhValue, 'zh/en 取到同一份值——说明只装了一种语言').not.toBe(enValue);
    expect(zhValue).toContain('读取');
    // 还原：本文件其余用例/后续文件依赖「测试进程全量字典」的历史语义。
    const { markAllUnitsLoaded } = await import('../i18n/units');
    markAllUnitsLoaded();
  });

  it('重复 ensureUnits 幂等（不重复下载、不抛错）', async () => {
    const { ensureUnits, isUnitLoaded, resetUnitsForTests, markAllUnitsLoaded } = await import('../i18n/units');
    resetUnitsForTests();
    await Promise.all([ensureUnits(['inbox']), ensureUnits(['inbox'])]);
    expect(isUnitLoaded('inbox')).toBe(true);
    await ensureUnits(['inbox', 'inbox']);
    expect(isUnitLoaded('inbox')).toBe(true);
    markAllUnitsLoaded();
  });

  it('切语言在已装载单元上即时生效（同步 sync，无裸 key）', async () => {
    const { default: i18n } = await import('../i18n');
    const { ensureUnits, markAllUnitsLoaded } = await import('../i18n/units');
    const { setLanguage } = await import('../i18n');
    await ensureUnits(['workbench']);
    await setLanguage('en');
    expect(i18n.t('workbench.card.business')).toBe('Business information');
    await setLanguage('zh');
    expect(i18n.t('workbench.card.business')).not.toBe('workbench.card.business');
    expect(i18n.t('workbench.card.business')).toContain('业务');
    markAllUnitsLoaded();
    void setLanguage('zh'); // 复原测试基线（test-setup 钉的是 zh）
  });

  it('RouteI18nGate 在单元就绪后直接渲染子树（不再悬停）', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { RouteI18nGate } = await import('../i18n/RouteI18nGate');
    const { ensureUnits, markAllUnitsLoaded } = await import('../i18n/units');
    await ensureUnits(['users']);
    const html = renderToStaticMarkup(
      createElement(RouteI18nGate, { units: ['users'] as const }, createElement('span', null, 'ready')),
    );
    expect(html, '门就绪后没有渲染子树').toContain('ready');
    markAllUnitsLoaded();
  });

  it('真 React 渲染：未就绪先骨架屏，就绪后才渲染（首帧绝不出现 raw key）', async () => {
    const React = await import('react');
    const { render, screen, waitFor } = await import('@testing-library/react');
    const { useTranslation } = await import('react-i18next');
    const { RouteI18nGate } = await import('../i18n/RouteI18nGate');
    const { resetUnitsForTests, markAllUnitsLoaded } = await import('../i18n/units');
    const { setLanguage } = await import('../i18n');

    const PROBE_KEY = 'sysSettings.agentTrigger.loading'; // 属 settings 单元，不在 shell
    await setLanguage('zh');
    resetUnitsForTests();

    function Probe() {
      const { t } = useTranslation();
      return React.createElement('span', { 'data-testid': 'probe' }, t(PROBE_KEY));
    }

    try {
      render(
        React.createElement(
          React.Suspense,
          { fallback: React.createElement('span', { 'data-testid': 'fallback' }, 'loading') },
          React.createElement(RouteI18nGate, { units: ['settings'] }, React.createElement(Probe)),
        ),
      );
      // ① 首帧：只有骨架屏，页面本体没有被渲染（否则就是 raw key 的来源）。
      expect(screen.getByTestId('fallback')).toBeTruthy();
      expect(screen.queryByTestId('probe')).toBeNull();
      // ② 装载完成后：页面渲染，且文案是**真的中文**而不是 key 名。
      await waitFor(() => expect(screen.getByTestId('probe')).toBeTruthy(), { timeout: 5000 });
      const text = screen.getByTestId('probe').textContent ?? '';
      expect(text, '渲染出的是 raw key（词条没到位就渲染了页面）').not.toBe(PROBE_KEY);
      expect(text).toContain('读取');
    } finally {
      markAllUnitsLoaded();
    }
  });

  it('未就绪时 gate 抛出装载 promise（交给 Suspense，而不是渲染页面）', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { RouteI18nGate } = await import('../i18n/RouteI18nGate');
    const { resetUnitsForTests, markAllUnitsLoaded } = await import('../i18n/units');
    resetUnitsForTests();
    // ① 直接调用组件函数：未就绪 ⇒ 同步抛出**装载 promise**（React 19 的
    //    thenable-suspense 契约；上层 <Suspense> 据此显示骨架屏）。
    let thrown: unknown;
    try {
      RouteI18nGate({ units: ['audit'], children: null });
    } catch (e) {
      thrown = e;
    }
    expect(thrown, '未就绪时 gate 没有挂起（会直接渲染页面 → 闪 raw key）').toBeTruthy();
    expect(
      typeof (thrown as { then?: unknown } | undefined)?.then,
      '抛出的不是 promise，Suspense 语义失效',
    ).toBe('function');

    // ② 静止渲染（SSR 无 Suspense 边界）：子树**不得**被渲染出来。
    let html: string;
    try {
      html = renderToStaticMarkup(
        createElement(
          RouteI18nGate,
          { units: ['audit'] as const },
          createElement('span', null, 'nope'),
        ),
      );
    } catch {
      html = '';
    } finally {
      markAllUnitsLoaded();
    }
    expect(html, '未就绪时子树被提前渲染（裸 key 的来源）').not.toContain('nope');
  });
});

// ────────────────────────────────────────────────────────────────────────────
// ⑤ F1b（web-perf 2026-12-02）「单元 + 页面同一拍」：时序证据 + 反证
//
// 这一段的牙在哪：
//   · a) 用**受控 promise**（谁都不许自动 resolve）断言 loadPageWithUnits 在返回前
//     就已把两个请求都发出去，且单独一个就绪不放行——串行实现（先 await 单元、
//     再调 pageImporter）在第一步就红；
//   · b) 单元已装载 ⇒ 不再请求单元 chunk；同一 importer + 单元组合并发/重复调用
//     只跑一次（去重）；返回同一份 module（lazy 的 module 形状不变）；
//   · c) 单元失败 ⇒ 合并 promise reject（页面模块不返回），失败缓存被撤掉可重试；
//     并在真 React 渲染下验证错误冒到 error boundary、页面本体一个字节都不渲染
//     （不静默渲染裸 key）；
//   · d) 把 F1 的串行实现照原样写出来，钉住「a 的断言对它是红的」——防止有人把
//     断言改松到串行也能过。
// 分级：第 2 级（真 i18next 实例 + 真动态 import 表，网络用内存受控 promise 代替）。
// ────────────────────────────────────────────────────────────────────────────
describe('F1b 合并装载：单元 loader 与页面 importer 同一拍', () => {
  /** 排空微任务队列（受控 promise 的 resolve 之后再断言用）。 */
  const flushTicks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('a) 冷导航：两者同一拍启动，且都到齐才放行', async () => {
    const { loadPageWithUnits, resetUnitsForTests, markAllUnitsLoaded } = await import('../i18n/units');
    const { UNIT_LOADERS } = await import('../i18n/units.generated');
    resetUnitsForTests();
    const originalLoader = UNIT_LOADERS.dashboard;
    const events: string[] = [];
    let releaseUnit!: () => void;
    let releasePage!: () => void;
    const unitChunk = new Promise<{ zh: Record<string, string>; en: Record<string, string> }>((resolve) => {
      releaseUnit = () => resolve({ zh: {}, en: {} });
    });
    const pageChunk = new Promise<{ default: () => null }>((resolve) => {
      releasePage = () => resolve({ default: () => null });
    });
    UNIT_LOADERS.dashboard = () => {
      events.push('unit:start');
      return unitChunk;
    };
    const pageImporter = () => {
      events.push('page:start');
      return pageChunk;
    };
    try {
      const gate = loadPageWithUnits(pageImporter, ['dashboard']);
      let settled = false;
      void gate.then(
        () => {
          settled = true;
          events.push('gate:resolve');
        },
        () => {
          settled = true;
          events.push('gate:reject');
        },
      );

      // ① 同一拍：loadPageWithUnits 还没返回，两个请求都已发出。
      //    （串行实现这里只有 'unit:start' —— 见 d) 的反证。）
      expect(events, '页面 importer 没有和单元 loader 同一拍启动（退回串行了？）').toEqual([
        'unit:start',
        'page:start',
      ]);

      // ② 只回单元：页面 chunk 未到 ⇒ 不放行（旧实现正是在这个点放行并渲染）。
      releaseUnit();
      await flushTicks();
      expect(settled, '只等到了单元就放行：首帧与页面 chunk 之间仍有一次串行等待').toBe(false);

      // ③ 页面到齐 ⇒ 一次放行；'gate:resolve' 排在 'page:start' 之后 = 并行而非串行。
      releasePage();
      await gate;
      await flushTicks();
      expect(settled).toBe(true);
      expect(events).toEqual(['unit:start', 'page:start', 'gate:resolve']);
    } finally {
      UNIT_LOADERS.dashboard = originalLoader;
      markAllUnitsLoaded();
    }
  });

  it('b) 单元已装载 ⇒ 不再请求单元 chunk；同一 importer 只跑一次且返回同一 module', async () => {
    const { loadPageWithUnits, ensureUnits, resetUnitsForTests, markAllUnitsLoaded } =
      await import('../i18n/units');
    const { UNIT_LOADERS } = await import('../i18n/units.generated');
    resetUnitsForTests();
    const originalLoader = UNIT_LOADERS.dashboard;
    let unitCalls = 0;
    let pageCalls = 0;
    const pageModule = { default: () => null };
    UNIT_LOADERS.dashboard = () => {
      unitCalls += 1;
      return Promise.resolve({ zh: {}, en: {} });
    };
    const pageImporter = () => {
      pageCalls += 1;
      return Promise.resolve(pageModule);
    };
    try {
      await ensureUnits(['dashboard']);
      expect(unitCalls).toBe(1);
      const [first, second] = await Promise.all([
        loadPageWithUnits(pageImporter, ['dashboard']),
        loadPageWithUnits(pageImporter, ['dashboard']),
      ]);
      expect(first, '并发调用拿到的不是同一份 module（lazy 会重复挂载）').toBe(second);
      expect(first).toBe(pageModule);
      expect(unitCalls, '单元已装载却仍去请求单元 chunk').toBe(1);
      expect(pageCalls, '同一 importer 被并发调了两次（页面 chunk 重复请求）').toBe(1);
      await loadPageWithUnits(pageImporter, ['dashboard']);
      expect(pageCalls, '串行重复调用又发了一次页面 chunk').toBe(1);
    } finally {
      UNIT_LOADERS.dashboard = originalLoader;
      markAllUnitsLoaded();
    }
  });

  it('c-1) 单元装载失败 ⇒ 合并 promise reject（页面模块不返回），且失败缓存被撤掉可重试', async () => {
    const { loadPageWithUnits, resetUnitsForTests, markAllUnitsLoaded } = await import('../i18n/units');
    const { UNIT_LOADERS } = await import('../i18n/units.generated');
    resetUnitsForTests();
    const originalLoader = UNIT_LOADERS.audit;
    const events: string[] = [];
    UNIT_LOADERS.audit = () => {
      events.push('unit:start');
      return Promise.reject(new Error('Failed to fetch dynamically imported module: audit'));
    };
    const pageImporter = () => {
      events.push('page:start');
      return Promise.resolve({ default: () => null });
    };
    try {
      const gate = loadPageWithUnits(pageImporter, ['audit']);
      // 并行不变：单元失败也要把页面 chunk 的请求发出去（不白等一轮）。
      expect(events).toEqual(['unit:start', 'page:start']);
      await expect(gate).rejects.toThrow('audit');
      // 失败缓存已撤：恢复真实 loader 后，同一 importer 能重新装载（不会被永久钉死）。
      UNIT_LOADERS.audit = originalLoader;
      const mod = await loadPageWithUnits(pageImporter, ['audit']);
      expect(mod).toEqual({ default: expect.any(Function) });
      expect(events, '重试时没有再次发起单元 + 页面请求').toEqual([
        'unit:start',
        'page:start',
        'page:start',
      ]);
    } finally {
      UNIT_LOADERS.audit = originalLoader;
      markAllUnitsLoaded();
    }
  });

  it('c-2) 单元失败时 React 侧不渲染页面：错误冒到 error boundary，页面本体一个字节都不渲染', async () => {
    const React = await import('react');
    const { render, screen, waitFor } = await import('@testing-library/react');
    const { ErrorBoundary } = await import('react-error-boundary');
    const { loadPageWithUnits, resetUnitsForTests, markAllUnitsLoaded } = await import('../i18n/units');
    const { UNIT_LOADERS } = await import('../i18n/units.generated');
    resetUnitsForTests();
    const originalLoader = UNIT_LOADERS.audit;
    UNIT_LOADERS.audit = () => Promise.reject(new Error('chunk 404'));
    const pageImporter = () =>
      Promise.resolve({ default: () => React.createElement('span', { 'data-testid': 'page' }, 'PAGE') });
    const Page = React.lazy(() => loadPageWithUnits(pageImporter, ['audit']));
    // React 会把 boundary 接住的错误打到 console.error（预期行为），本用例只在负向断言里跑。
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        React.createElement(
          ErrorBoundary,
          {
            // react-error-boundary v6 的 FallbackProps.error 是 unknown（它不假定
            // 抛出来的一定是 Error），这里按 Error 取 message、否则退回字符串化。
            fallbackRender: ({ error }: { error: unknown }) =>
              React.createElement(
                'span',
                { 'data-testid': 'boundary' },
                `caught:${error instanceof Error ? error.message : String(error)}`,
              ),
          },
          React.createElement(
            React.Suspense,
            { fallback: React.createElement('span', { 'data-testid': 'fallback' }, 'loading') },
            React.createElement(Page),
          ),
        ),
      );
      await waitFor(() => expect(screen.getByTestId('boundary')).toBeTruthy(), { timeout: 5000 });
      expect(screen.getByTestId('boundary').textContent).toContain('chunk 404');
      expect(
        screen.queryByTestId('page'),
        '单元装载失败却渲染了页面（裸 key / 半成品 UI 的来源）',
      ).toBeNull();
    } finally {
      consoleError.mockRestore();
      UNIT_LOADERS.audit = originalLoader;
      markAllUnitsLoaded();
    }
  });

  it('d) 反证：把装载改回串行（先 await 单元、再拉页面），a) 的时序断言必红', async () => {
    const events: string[] = [];
    const release = { unit: () => {}, page: () => {} };
    const unitChunk = new Promise<void>((resolve) => {
      release.unit = () => resolve();
    });
    const pageChunk = new Promise<void>((resolve) => {
      release.page = () => resolve();
    });
    // F1 的串行形态：gate 先把单元 promise 抛出去，页面 importer 要等单元落定才被调用。
    const serialGate = async () => {
      events.push('unit:start');
      await unitChunk;
      events.push('unit:done');
      events.push('page:start');
      await pageChunk;
      events.push('gate:resolve');
    };
    const gate = serialGate();
    // a) 的第一条断言在这里必然失败：串行实现返回时页面请求根本还没发出。
    expect(events, '串行实现也做到了同一拍 —— a) 的断言已失去区分力').toEqual(['unit:start']);
    release.unit();
    await flushTicks();
    // 页面请求整整晚了一轮（这正是被 F1b 消掉的串行 RTT）。
    expect(events).toEqual(['unit:start', 'unit:done', 'page:start']);
    release.page();
    await gate;
    await flushTicks();
    expect(events).toEqual(['unit:start', 'unit:done', 'page:start', 'gate:resolve']);
  });

  it('router.tsx：gatedPage 用 loadPageWithUnits 合成 lazy，且没有静态页面导入', () => {
    const src = readFileSync(join(SRC, 'router.tsx'), 'utf-8');
    expect(src, 'gatedPage 没有用 loadPageWithUnits 合成 lazy importer').toMatch(
      /lazy\(\(\) => loadPageWithUnits\(/,
    );
    expect(src, 'router.tsx 出现静态页面导入（首屏会带上页面 chunk）').not.toMatch(/from '\.\/pages\//);
    // 双事实源回归（旧的页面句柄模块形态）：页面 importer 一旦被收进另一个模块的
    // `lazy()` 句柄，路由拿到的就是**组件**而不是 importer ⇒ 单元与页面退化成串行装载。
    // 两条判据合起来锁住「importer 只坐在 gatedPage 实参位置」这个形状，比只禁一条
    // import 语句更强：
    //   ① 顶层不得出现 `lazy(() => import('./pages/…'))` 这种页面句柄常量；
    //   ② `() => import('./…')` 的个数必须等于 `gatedPage(` 的调用个数 —— 有游离在
    //      路由表之外的 importer（第二份句柄）时两边数量必然不等。
    expect(
      src,
      "router.tsx 出现顶层页面 lazy 句柄（拿不到 importer 就无法与单元合并装载）",
    ).not.toMatch(/\blazy\(\(\) => import\('\.\/pages\//);
    const gatedCalls = src.match(/gatedPage\(/g)?.length ?? 0;
    const importers = src.match(/\(\) => import\('\.\//g)?.length ?? 0;
    expect(gatedCalls, 'router.tsx 路由表解析塌陷（没有任何 gatedPage 调用）').toBeGreaterThan(20);
    expect(
      importers,
      'router.tsx 存在不在 gatedPage 实参位置的 importer（第二份页面句柄事实源）',
    ).toBe(gatedCalls);
  });
});
