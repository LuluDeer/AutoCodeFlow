import { useMemo, useState } from 'react';
import { Table, Select, Input, Button, Space, Tag, Typography, Tooltip, Modal, DatePicker, Empty, Card } from 'antd';
import type { TablePaginationConfig } from 'antd';
import { SearchOutlined, ReloadOutlined, EyeOutlined, DownloadOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
// resource 过滤器的完整选项集（外提：本页双顶格 + 守卫可单独 AST 扫描）
import { buildResourceOptions, formatAuditIp, formatAuditResource } from './resourceOptions';
// A-12: 审计 CSV 导出（GET /audit/export，携带当前筛选，axios blob 下载）
// AUDIT-KEYSET: 列表请求也挪进 api 层——游标三态（undefined / '' / 非空）由
// buildAuditListQuery 一处把关，页面不再手拼 URLSearchParams。
import { exportAuditCsv, listAuditActions, listAuditLogs } from '../../api/audit';
import type { AuditLog } from '../../api/audit';
// TOAST-01：走 utils/toast 出口（App 实例优先，暗色主题下 toast 样式正确）
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';

/**
 * R6：把「动作过滤器」拆成两种语义。
 *
 * 审计页的下拉是 tags 模式（可选枚举值、也可敲任意片段），而后端 R6 起
 * `action` 是**等值**（索引快路径）、子串只能走 `actionLike`。判定依据是
 * `ACTION_LABEL_KEYS`——这份表就是后端写入点的枚举全集，选中的值必在其中。
 */
function splitActionFilter(filters: { action?: string }): {
  action?: string;
  actionLike?: string;
} {
  const action = filters.action;
  if (!action) return {};
  return Object.prototype.hasOwnProperty.call(ACTION_LABEL_KEYS, action)
    ? { action }
    : { actionLike: action };
}

// 时间展示统一走共享 formatDateTime（locale 跟随 i18n 而非浏览器，见 utils/timeFormat）
import { formatDateTime } from '../../utils/timeFormat';
// 时间范围换算的唯一事实源（与 ApplicationDetailPage events 筛选同口径，
// 2026-10-24 统一：此前本页直接 toISOString，见 RangePicker onChange 注释）。
import { eventsRangeToSinceUntil } from '../../utils/timeRange';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader'; import PageSkeleton from '../../components/PageSkeleton';
// UI-16：toast-only 页补齐页内错误态标准块（错误块 + 重试，对齐 UI-08 形态）
import StateError from '../../components/StateError';
import AuditDetailFooter from '../../components/audit/AuditDetailFooter';
import { StablePagingSwitch } from '../../components/StablePagingSwitch';
// MOBILE-CARD-01：≤768px 表格 → 卡片列表（结构级降级，CSS 做不到）
import { useIsMobile } from '../../hooks/useIsMobile';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../../i18n';
import '../../styles/console-lists-v5.css';
import '../../styles/system-pages-v5.css';

const { Option } = Select;

/**
 * AUDIT-KEYSET：审计日志页的服务端分页大小。
 *
 * 提到模块级常量是因为它现在有**两个**消费方（请求参数 + antd 页码器配置），
 * 且 keyset 分支下「页大小变了游标就作废」这条纪律需要一个稳定的名义值——
 * 两处各写一个字面量 20，改一处忘另一处就是静默的切片错位。
 */
const AUDIT_PAGE_SIZE = 20;

/**
 * R67-A1：action 下拉的选项形状。
 *
 * `keywords` 不是 antd 的字段，只喂给 `filterOption`——让「中文名」「code」「大小写」
 * 都能搜到同一个动作（只按 value 搜的话，想按界面上的中文去筛的人会搜不到）。
 */
type ActionOption = { value: string; label: string; keywords: string };

/**
 * §2.1 keyset 分页的前端状态：游标**栈** + 当前索引（照 ExecutionsPage 范式）。
 *
 * 为什么是栈而不是单个游标：游标分页没有「跳到第 N 页」——后端只给了
 * 「下一页」令牌（`nextCursor`），**没有**「上一页」令牌。要支持「上一页」，
 * 客户端必须自己记住走过的路径。
 *
 * 约定：`stack[0]` 恒为第 1 页的起点（关闭开关时 `null` = 不带 cursor 参数；
 * 打开时 `''` = keyset 起点），`stack[i]` 是「要显示第 i+1 页时需要发给后端的
 * cursor」。故：
 *   · 第 i 页（0-based）请求 `stack[i]`；`stack[0] === null` → 不带 cursor 参数；
 *   · `index === 0` 时「上一页」禁用；
 *   · 翻到某页拿到 `nextCursor === null` 时「下一页」禁用。
 *
 * 栈里存的是**不透明**令牌，前端一律原样回传，绝不解析、绝不拼接。
 */
type CursorStack = {
  stack: (string | null)[];
  index: number;
};

/**
 * 栈的初始形态（与 ExecutionsPage 逐字同款）。
 *
 * `firstPageCursor === undefined` → `stack = [null]`：第 1 页**不带** cursor 参数，
 * 后端走原 OFFSET 路径（关闭开关时的现有行为，逐字节不变）。
 * `firstPageCursor === ''` → `stack = ['']`：第 1 页带 `cursor=`（空串），
 * 后端走 keyset 分支的起点。
 *
 * 这两种形态必须在**状态层**就分开，而不是在渲染期用 `??` 归一——一旦糊成
 * 「空串也当没传」，keyset 起点就永远进不去。
 */
const initialCursorStack = (firstPageCursor: string | undefined): CursorStack => ({ stack: [firstPageCursor ?? null], index: 0 });

const RESULT_COLOR: Record<string, string> = { success: 'green', failure: 'red' };

const RESULT_LABELS = (t: (k: string) => string): Record<string, string> => ({ success: t('audit.result.success'), failure: t('audit.result.failure') });
/** 表格与移动卡片共用同一份「用户名 → #userId」回退，避免两处分支漂移。 */
const operatorText = (r: AuditLog): string => r.username || (r.userId != null ? `#${r.userId}` : '');
/**
 * AUDIT-01：action 代码 → 本地化标签。键与 admin-api 全量审计写入点对齐；
 * 未知值回退原始代码——宁可露出 `some_new_action` 也不把可检索的审计信息
 * 抹成"未知操作"。
 */
const ACTION_LABEL_KEYS: Record<string, string> = {
  'auth.login': 'audit.action.auth_login', 'agent.session_grant.revoke': 'audit.action.agent_session_grant_revoke',
  'auth.logout': 'audit.action.auth_logout', 'agent.session_grant.export': 'audit.action.agent_session_grant_export',
  'auth.session.revoke': 'audit.action.auth_session_revoke',
  'auth.session.revoke_others': 'audit.action.auth_session_revoke_others',
  'apikey.create': 'audit.action.apikey_create',
  'apikey.revoke': 'audit.action.apikey_revoke', 'apikey.delete': 'audit.action.apikey_delete',
  'apikey.used': 'audit.action.apikey_used',
  'apikey.rotate': 'audit.action.apikey_rotate',
  'apikey.set_spend_limit': 'audit.action.apikey_set_spend_limit',
  'apikey.auth_failure': 'audit.action.apikey_auth_failure',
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
  'decision.raise': 'audit.action.decision_raise', 'decision.resolve': 'audit.action.decision_resolve', 'decision.override': 'audit.action.decision_override',
  'employee.archive': 'audit.action.employee_archive', 'employee.create': 'audit.action.employee_create',
  'employee.grant.create': 'audit.action.employee_grant_create',
  'employee.grant.revoke': 'audit.action.employee_grant_revoke',
  'employee.grant.quota.updated': 'audit.action.employee_grant_quota_updated',
  'employee.grant.batch_create': 'audit.action.employee_grant_batch_create',
  'employee.grant.batch_revoke': 'audit.action.employee_grant_batch_revoke',
  'employee.grant.expire': 'audit.action.employee_grant_expire',
  'employee.grant.request.create': 'audit.action.employee_grant_request_create',
  'employee.grant.request.approve': 'audit.action.employee_grant_request_approve',
  'employee.grant.request.reject': 'audit.action.employee_grant_request_reject', 'employee.grant.request.cancel': 'audit.action.employee_grant_request_cancel',
  'employee.memory.create': 'audit.action.employee_memory_create',
  'employee.memory.delete': 'audit.action.employee_memory_delete', 'employee.memory.promote': 'audit.action.employee_memory_promote', 'employee.memory.promote_reject': 'audit.action.employee_memory_promote_reject', 'employee.memory.promote_request': 'audit.action.employee_memory_promote_request',
  'employee.run': 'audit.action.employee_run', 'employee.trigger.enable': 'audit.action.employee_trigger_enable',
  'employee.session.start': 'audit.action.employee_session_start', 'employee.trigger.disable': 'audit.action.employee_trigger_disable', 'employee.trigger.run': 'audit.action.employee_trigger_run', 'employee.task_board.create': 'audit.action.employee_task_board_create', 'employee.task_board.update': 'audit.action.employee_task_board_update',
  'employee.usage.export': 'audit.action.employee_usage_export',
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
  'user.delete': 'audit.action.user_delete', 'user.offboard': 'audit.action.user_offboard', 'user.import': 'audit.action.user_import',
  'project.create': 'audit.action.project_create',
  'project.update': 'audit.action.project_update',
  'project.delete': 'audit.action.project_delete',
  'member.grant': 'audit.action.member_grant',
  'member.update': 'audit.action.member_update',
  'member.revoke': 'audit.action.member_revoke',
  'notification.channel.update': 'audit.action.notification_channel_update',
  'notification.channel.disable_offline_target': 'audit.action.notification_channel_disable_offline_target',
  'notification.silence.create': 'audit.action.notification_silence_create',
  'notification.silence.delete': 'audit.action.notification_silence_delete', 'notification.silenced': 'audit.action.notification_silenced',
  'registry.pypi.upload': 'audit.action.registry_pypi_upload',
  'registry.npm.list': 'audit.action.registry_npm_list',
  'subscription.create': 'audit.action.subscription_create',
  'subscription.update': 'audit.action.subscription_update',
  'subscription.delete': 'audit.action.subscription_delete',
  'subscription.deadLetter.delete': 'audit.action.subscription_deadLetter_delete',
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
  'sop.publish': 'audit.action.sop_publish', 'sop_publish.release_failed': 'audit.action.sop_publish_release_failed', 'sop_publish.release_succeeded': 'audit.action.sop_publish_release_succeeded', 'sop_publish.approval_request_failed': 'audit.action.sop_publish_approval_request_failed', 'sop_publish.approval_request_retried': 'audit.action.sop_publish_approval_request_retried',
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
  // R3（孤儿棘轮发现的真缺陷）：后端 `task-webhook.service.ts` 在 enable/rotate 时
  // 写入 `task.webhook_enable` / `task.webhook_rotate` 两个 action，字典两侧也早有
  // 词条，但本映射只登记了 disable ⇒ 审计列表里这两行动作渲染原始代码
  // （`task.webhook_enable`），而不是「启用任务 Webhook」。
  'task.webhook_enable': 'audit.action.task_webhook_enable',
  'task.webhook_rotate': 'audit.action.task_webhook_rotate',
  'task.webhook_disable': 'audit.action.task_webhook_disable',
  'capability.create': 'audit.action.capability_create',
  'capability.degraded': 'audit.action.capability_degraded',
  'capability.marketplace.toggle_failed': 'audit.action.capability_marketplace_toggle_failed',
  'capability.sla_breach': 'audit.action.capability_sla_breach',
  'capability.provider_denied': 'audit.action.capability_provider_denied',
  'capability.transfer': 'audit.action.capability_transfer',
  'capability.update': 'audit.action.capability_update',
  'capability.delete': 'audit.action.capability_delete',
  'workbench.rewind': 'audit.action.workbench_rewind',
  'workbench.convert_to_sop': 'audit.action.workbench_convert_to_sop',
  'im_identity.bind': 'audit.action.im_identity_bind',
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
function resourceIdHref(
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

/**
 * R5：审计主查询失败时，空态与分页必须由同一个 `error` 门控关掉。
 *
 * 修复前移动端 `rows.length === 0` 分支与桌面 `locale.emptyText` 都没有
 * `error` 门控，`tablePagination` / 自绘 pager 也未关闭——错误块下面会同时
 * 出现「暂无审计记录」或「共 0 条 / 上一页 / 下一页」，把请求失败误报成
 * 「确实没有审计记录」。以下两个模块级纯函数是仅有的三态分流点：
 * 错误 → 空态 null / 分页 `active:false`。
 */
const auditPagerState = (error: unknown, stablePaging: boolean, cursorIndex: number, nextCursor: string | null, isMobile: boolean, page: number, total: number) => error ? { active: false, prevDisabled: true, nextDisabled: true } : stablePaging ? { active: true, prevDisabled: cursorIndex === 0, nextDisabled: nextCursor === null } : { active: isMobile, prevDisabled: page <= 1, nextDisabled: page * AUDIT_PAGE_SIZE >= total };

/** R5：错误态返回 null（antd 显式 null 才能屏掉默认「暂无数据」），移动端与桌面共用。 */
const auditEmptyNode = (error: unknown, isLoading: boolean, emptyText: string) => error ? null : isLoading ? <PageSkeleton variant="table" rows={3} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />;

export default function AuditLogPage() {
  const { t } = useTranslation();
  // MOBILE-CARD-01：≤768px 表格 → 卡片列表
  const isMobile = useIsMobile();
  const resultLabels = RESULT_LABELS(t);
  const [page, setPage] = useState(1);
  // ?resource=<token> 深链：从告警/文档点进来时首屏即按该 resource 过滤（filters 与草稿同源，
  // 首屏请求就带上；点「重置」仍清空，深链只在进入时生效）。
  const [searchParams] = useSearchParams();
  const initialResource = searchParams.get('resource') ?? '';
  // AUTH-05: 新增 resourceId 精确筛选（与 resource 组成组合筛选）
  const [filters, setFilters] = useState({ action: '', resource: initialResource, resourceId: '', username: '', result: '' as '' | 'success' | 'failure', startTime: undefined as string | undefined, endTime: undefined as string | undefined });
  const [pending, setPending] = useState({ action: '', resource: initialResource, resourceId: '', username: '', result: '' as '' | 'success' | 'failure', startTime: undefined as string | undefined, endTime: undefined as string | undefined });
  const [detailModal, setDetailModal] = useState<{ open: boolean; data?: Record<string, unknown>; action?: string }>({ open: false });
  /**
   * §2.1「稳定翻页」开关——默认**关闭**（照 ExecutionsPage 范式）。
   *
   * 关闭 = 完全走既有的 OFFSET 分页：请求里**不带** `cursor` 参数，后端走原
   * 路径、响应逐字节不变（连 `nextCursor` 这个键都不出现），页面行为与本次
   * 改动之前完全一致。keyset 是加性能力，不是默认切换。
   *
   * 打开 = 走 keyset 分页：表格底部换自绘的「上一页 / 下一页」+ 游标栈，
   * **不再提供页码跳转**（游标分页没有"第 N 页"这个概念，见 `CursorStack`）。
   */
  const [stablePaging, setStablePaging] = useState(false);
  /**
   * 游标栈（仅 keyset 模式有意义）。
   *
   * `stack[0]` 在关闭开关时是 `null`（第 1 页**不带** cursor 参数）；开关打开时
   * 由 `toggleStablePaging` 重置成 `''`（空串 = keyset 起点）。两种形态在状态里
   * 就是不同的值，不在渲染期用 `??` 归一——那样 keyset 起点永远进不去。
   */
  const [cursorState, setCursorState] = useState<CursorStack>(() => initialCursorStack(undefined));

  /**
   * 重置游标栈（回到第 1 页）。
   *
   * **所有会改变结果集的入口都必须调用它**：带着旧筛选的游标继续翻，游标里的
   * (createdAt, id) 与新的过滤条件毫无关系，后端的游标条件与过滤器取交集后会
   * 返回"从某条不相干的行往后"的错乱结果——不报错、不空白，只是内容错了。
   *
   * `keysetStart` 决定重置到哪条路径的首页：
   *   · `false` → `stack = [null]`（第 1 页不带 cursor 参数，OFFSET 路径）；
   *   · `true`  → `stack = ['']`（第 1 页带 `cursor=`，keyset 起点）。
   */
  const resetCursorStack = (keysetStart: boolean) => {
    setCursorState(initialCursorStack(keysetStart ? '' : undefined));
  };

  /**
   * 当前请求应携带的游标——**三态在此分开**。
   *
   * `undefined` = 不带该参数（键整个不出现）→ 后端 OFFSET 分支；
   * `''`        = `?cursor=` → 后端 keyset 起点；
   * 非空串      = keyset 中途页。
   *
   * 关闭开关时恒为 `undefined`（外加把栈重置回 `[null]` 双保险）：默认路径的
   * 请求参数里**不可能**出现 cursor，这是"旧路径零风险"的代码保证。
   */
  const activeCursor = stablePaging ? cursorState.stack[cursorState.index] ?? '' : undefined;

  /**
   * R67-A1：动作清单——**首屏一次**，只服务 action 下拉。
   *
   * 三条纪律：
   *  1. 失败**不阻断页面**：不弹 toast、不落 StateError、不重试（`retry: false`）。
   *     下拉是锦上添花，列表才是页面本体；选项拉不到时 tags 模式自动退化成
   *     自由输入（见下方 Select 注释），用户仍筛得到——"降级"而不是"坏掉"。
   *  2. 独立的 queryKey（['audit','actions']）：它不随页码/筛选变化，不该被翻页
   *     和每次筛选重取一遍。
   *  3. `staleTime` 5 分钟：动作集合变化极慢（只有新增审计写入点才会变），没必要
   *     每次进页面都跑后端那趟 DISTINCT（它是一次全索引扫描，见 audit.service）。
   */
  const { data: actionList } = useQuery({
    queryKey: ['audit', 'actions'],
    queryFn: ({ signal }) => listAuditActions(signal),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  /**
   * 下拉选项：动作 code → 「本地化名 (code)」。
   *
   * 两处防御是刻意的：
   *  · `Array.isArray(...)`——老后端、或测试里被整体 mock 的 client 可能给不出
   *    `actions` 键（甚至回 `{data,total}`）。这里一旦抛，整个审计页白屏，而它
   *    只是过滤器的装饰品。
   *  · 客户端再 dedup + sort 一次——后端已 DISTINCT + ORDER BY，但"后端有序"是
   *    最容易被后来者改坏的前提（换个实现就乱序），而这里只有几十个字符串的成本。
   *
   * label 里带 code：管理员是从文档/CSV/日志里认 code 的（task.updateGlue 这种
   * 驼峰 code 与中文本地化名对不上），只显示中文会让"知道我该筛哪个 code"的人
   * 反而找不到；`keywords` 让中文、code、大小写都能搜（见 filterOption）。
   */
  const actionOptions = useMemo<ActionOption[]>(() => {
    const raw = Array.isArray(actionList?.actions) ? actionList.actions : [];
    return [...new Set(raw)]
      .sort()
      .map((code) => {
        const labelKey = ACTION_LABEL_KEYS[code];
        const localized = labelKey ? t(labelKey) : '';
        const label = localized ? `${localized} (${code})` : code;
        return { value: code, label, keywords: `${localized} ${code}`.trim().toLowerCase() };
      });
  }, [actionList, t]);

  const { data, isLoading, error, refetch } = useQuery({
    // AUDIT-KEYSET：`activeCursor` 必须进 queryKey——游标不同 = 不同的结果页，
    // 排除在外会让第 1/2/3 页共用同一个缓存条目（翻回上一页拿到的是别的页的
    // 数据，且不会有任何报错）。`undefined`（OFFSET）与 `''`（keyset 起点）在
    // queryKey 序列化里也是不同的值，不会互相命中。
    queryKey: ['audit', page, filters, activeCursor],
    // NETOPT-C P3: 长挂载页面的 useQuery 也接 AbortSignal——翻页/离开页面后
    // in-flight 请求被取消，失败 toast 不再打在已离开的页面。
    queryFn: ({ signal }) =>
      listAuditLogs(
        {
          page,
          pageSize: AUDIT_PAGE_SIZE,
          // R6：动作过滤器拆语义（枚举值走等值、自由输入走 actionLike）。
          ...(() => {
            const rest = Object.fromEntries(
              Object.entries(filters).filter(([key]) => key !== 'action'),
            ) as typeof filters;
            return { ...rest, ...splitActionFilter(filters) };
          })(),
          cursor: activeCursor,
        },
        signal,
      ),
  });

  /**
   * keyset 模式下本页是否还有下一页。
   *
   * 严谨区分三种来源（**不能**用 `!!nextCursor` 一句糊过去）：
   *   · 关闭开关 → 根本不是 keyset 模式，`nextCursor` 键不存在（undefined），
   *     这里恒为 `null`（不渲染自绘分页器）；
   *   · keyset 且 `nextCursor === null` → 后端明确说「已到末页」→ 禁用下一页；
   *   · keyset 且拿到了字符串 → 还有下一页。
   *
   * 取 `undefined` 视为"无法判断"→ 保守地按"没有下一页"处理（禁用一个凭空
   * 猜测的"下一页"比让用户点进一个必然报 400 的请求安全）。
   */
  const rows = data?.data ?? [];
  const total = data?.total ?? 0;
  const nextCursor: string | null = stablePaging ? (data?.nextCursor ?? null) : null;
  // R5：错误态不渲染自绘分页器（左侧「共 N 条」随底栏一起消失，0 不是真实计数）。
  const pager = auditPagerState(error, stablePaging, cursorState.index, nextCursor, isMobile, page, total);

  /**
   * 下一页：把刚拿到的游标压栈并前进一格（无游标或到末页时不动）。
   *
   * 连点安全：第二次点击时 `data` 仍是上一页的（TanStack 在新请求返回前保留旧
   * 数据），`nextCursor` 因此还是同一个令牌——下面「同一游标不重复压栈」的判据
   * 会把第二下变成空操作，不会在栈里堆出重复条目、也不会跳过一页。
   */
  const goNext = () => {
    if (pager.nextDisabled) return;
    if (!stablePaging) { setPage((p) => p + 1); return; }
    setCursorState((s) => {
      const stack = s.stack.slice(0, s.index + 1);
      if (stack[stack.length - 1] === nextCursor) return s;
      stack.push(nextCursor);
      return { stack, index: stack.length - 1 };
    });
  };

  /** 上一页：keyset 在栈内回退，移动端 OFFSET 走页码回退（桌面表格用 antd 页码器）。 */
  const goPrev = () => {
    if (pager.prevDisabled) return;
    if (stablePaging) setCursorState((s) => ({ ...s, index: s.index - 1 }));
    else setPage((p) => Math.max(1, p - 1));
  };

  /** 开关切换：两条路径的首页语义不同，必须重置栈，否则会带着上一模式的游标越界。 */
  const toggleStablePaging = (next: boolean) => {
    setStablePaging(next);
    resetCursorStack(next);
    // keyset 没有"第 N 页"的坐标系，切模式后页码回 1（关闭时也回 1，避免
    // 「页码 5 + 无游标」的自相矛盾组合）。
    setPage(1);
  };

  // 审计页的筛选是「草稿（pending）+ 点搜索才应用（filters）」两段式，故重置点
  // 落在**应用**的瞬间：handleSearch / handleReset（见下）。四处输入框的
  // onChange 只改草稿，不触发结果集变化，在那里重置游标是空操作、且会让
  // "翻了页但没点搜索"时意外丢栈。
  const handleSearch = () => {
    setPage(1);
    setFilters(pending);
    resetCursorStack(stablePaging);
  };
  const handleReset = () => {
    const e = { action: '', resource: '', resourceId: '', username: '', result: '' as '' | 'success' | 'failure', startTime: undefined as string | undefined, endTime: undefined as string | undefined };
    setPending(e); setFilters(e); setPage(1);
    // §2.1：清除筛选 = 全新的结果集，游标必须一起归零（否则会带着旧筛选的
    // 游标去翻新结果集，得到错乱内容）。按当前模式重置到对应首页。
    resetCursorStack(stablePaging);
  };

  // A-12: 导出 CSV（携带当前已应用的 filters）。blob 4xx 在 client 拦截器里只把
  // 错误文案挂到 reject 值、刻意不弹（MEDIA-TOAST-01），本层必须 showApiError 兜底。
  const [exporting, setExporting] = useState(false);
  const handleExport = async () => {
    setExporting(true);
    try {
      const exportRest = Object.fromEntries(
        Object.entries(filters).filter(([key]) => key !== 'action'),
      ) as typeof filters;
      await exportAuditCsv({ ...exportRest, ...splitActionFilter(filters) } as typeof filters);
      message.success(t('audit.export.ok'));
    } catch (err: unknown) {
      showApiError(err, t('stateError.requestFailed'));
    } finally {
      setExporting(false);
    }
  };

  const rangePresets = [
    { label: t('audit.range.1d'), value: [dayjs().subtract(1, 'day'), dayjs()] as [Dayjs, Dayjs] },
    { label: t('audit.range.7d'), value: [dayjs().subtract(7, 'day'), dayjs()] as [Dayjs, Dayjs] },
    { label: t('audit.range.30d'), value: [dayjs().subtract(30, 'day'), dayjs()] as [Dayjs, Dayjs] },
  ];

  // AUDIT-HASFILTERS（审计 P2，2026-10-17）：判据必须读**已应用**的 filters，
  // 不能读 pending（表单里还没点「查询」的草稿值）。
  //
  // 缺陷现场：hasFilters 读 pending，而列表查询与 CSV 导出都用 filters。于是
  // 用户在输入框里敲了个用户名但没点查询时，「重置」按钮就出现了（列表其实
  // 没筛选），点重置只是清空草稿；更糟的是此时点导出，导出的仍是**无筛选**
  // 的全量数据，而按钮存在本身在暗示「当前有筛选」。反过来，应用筛选后若
  // 再改草稿回空，按钮消失但列表仍是筛选态。
  const hasFilters = !!(filters.action || filters.resource || filters.resourceId || filters.username || filters.result || filters.startTime || filters.endTime);

  /**
   * 表格分页配置：keyset 模式 = `false`（页码器整体消失，改由下方自绘
   * 「上一页 / 下一页」承担），OFFSET 模式 = 原有配置（逐字节不变）。
   *
   * 为什么 keyset 下必须**删掉**而不是保留页码：游标分页没有"第 N 页"这个
   * 坐标系。保留页码会让用户点「第 5 页」时得到"还在第 1 页"（`total` 是真实
   * 总数，antd 会照着算出总页数并渲染出来），这是"页码还在但点第 5 页其实是
   * 第 2 页"式静默错乱。
   *
   * 本页 pageSize 恒为 `AUDIT_PAGE_SIZE`（无 size changer 入口），故不存在
   * "换页大小 + 旧游标"的切片错位；即便如此仍显式重置栈，避免将来加了
   * size changer 时漏掉这条纪律。
   */
  const tablePagination: false | TablePaginationConfig = stablePaging || error
    ? false
    : {
        current: page,
        pageSize: AUDIT_PAGE_SIZE,
        total,
        onChange: (p, ps) => {
          setPage(p);
          if (ps !== undefined && ps !== AUDIT_PAGE_SIZE) resetCursorStack(stablePaging);
        },
        showTotal: (totalCount: number) => t('audit.total', { count: totalCount }),
      };

  const columns = [
    { title: 'ID', dataIndex: 'id', width: 70 },
    {
      title: t('audit.col.operator'),
      dataIndex: 'username',
      width: 120,
      // AUDIT-02：调度器/API 等系统行为无登录用户——空白单元格改为显式
      // 「系统」Tag，此前看起来像数据缺失
      // P2 溯源修复（2026-10-26）：存量行 username 为空但 userId 非空时，
      // 显示「#<userId>」可追溯形态而非误标「系统」——application 域旧审计行
      // 只落了 userId。「系统」Tag 仅留给真正无操作人（userId 也为空）的行。
      render: (_v: string, r: AuditLog) => {
        const operator = operatorText(r);
        return (
          <Space orientation="vertical" size={0}>
            {operator ? <Typography.Text strong>{operator}</Typography.Text> : <Tag>{t('audit.operator.system')}</Tag>}
            {r.ip && <Tooltip title={r.ip}><Typography.Text type="secondary" style={{ fontSize: 12 }}>{formatAuditIp(r.ip)}</Typography.Text></Tooltip>}
          </Space>
        );
      },
    },
    {
      title: t('audit.col.action'),
      dataIndex: 'action',
      width: 180,
      ellipsis: true,
      // AUDIT-01：已知 action 显示本地化标签，未知值回退原始代码（等宽字体
      // 保留可检索性）
      render: (v: string) => {
        const labelKey = ACTION_LABEL_KEYS[v];
        return labelKey ? (
          <Typography.Text>{t(labelKey)}</Typography.Text>
        ) : (
          <Typography.Text code style={{ fontSize: 12 }}>{v}</Typography.Text>
        );
      },
    },
    { title: t('audit.col.resource'), dataIndex: 'resource', width: 120, ellipsis: true, render: (v: string) => formatAuditResource(v, t) },
    {
      title: t('audit.col.resourceId'),
      dataIndex: 'resourceId',
      width: 120,
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      // AUDIT-03：task/application/executor 资源直接链接到详情页，审计 → 溯源
      // 一步到位（其余类型无详情路由，维持纯文本）
      render: (v: string, r: AuditLog) => {
        if (!v) return '—';
        const href = resourceIdHref(r.resource, v, r.detail);
        const content = (
          <Typography.Text style={{ fontFamily: 'monospace', fontSize: 12 }}>
            {v.length > 8 ? v.slice(0, 8) + '…' : v}
          </Typography.Text>
        );
        return (
          <Tooltip title={href ? t('audit.resourceId.openHint', { id: v }) : v}>
            {href ? <Link to={href}>{content}</Link> : content}
          </Tooltip>
        );
      },
    },
    {
      title: t('audit.col.result'),
      dataIndex: 'result',
      width: 96,
      render: (v: string) => (
        <Tag color={RESULT_COLOR[v] ?? 'default'}>{resultLabels[v] ?? v}</Tag>
      ),
    },
    {
      title: t('audit.col.detail'),
      dataIndex: 'detail',
      width: 80,
      render: (v: Record<string, unknown>, r: AuditLog) => v && Object.keys(v).length > 0 ? (
        <Button
          type="link"
          size="small"
          icon={<EyeOutlined />}
          onClick={() => setDetailModal({ open: true, data: v, action: r.action })}
        >
          {t('audit.action.view')}
        </Button>
      ) : '—',
    },
    {
      title: t('audit.col.time'),
      dataIndex: 'createdAt',
      width: 180,
      render: (v: string) => formatDateTime(v),
    },
  ];

  return (
    <div className="cx-page cx-list-page sys-page">
      {/* UI-03/UI-08：页头标准化（原 Typography.Title 区块迁入 PageHeader） */}
      <PageHeader
        title={t('audit.title')}
        description={t('audit.description')}
        extra={<Button icon={<DownloadOutlined />} loading={exporting} onClick={handleExport}>{t('audit.action.export')}</Button>}
      />

      {error && (
        <StateError
          error={error}
          onRetry={() => refetch()}
          title={t('audit.error.title')}
        />
      )}

      <section className="cx-card">
        {/* 筛选：与表格同卡，按 8px 折行（此前是一条裸控件带，控件间距与页面
            栅格无关，窄屏直接挤出视口）。 */}
        <div className="cx-toolbar">
          <div className="cx-toolbar-row">
        {/* R67-A1：action 过滤器 = **可发现**下拉（首屏拉一次 /audit/actions）。
            此前是纯自由文本输入框：动作已有 61 个（19 个域），用户必须先把动作名
            背下来才筛得到——"能筛、筛不到"。

            为什么选 tags 模式而不是「单选 + 允许自由输入」：
              · antd 的**单选** Select 无法把输入框里的自由文本变成值——用户只能从
                列表里点，于是"自由输入"要么没有，要么得额外塞一个"使用 xxx"的合成
                选项（多一次点击、且是自造控件语义）；
              · 而后端的 action 过滤是 ILIKE 子串匹配（见 audit.service 的
                applyAuditFilters），"输入任意片段"本来就是既有能力：敲 task 能命中
                全部 task.*。换成下拉不该把这条能力弄丢；
              · mode="tags" 同时给到二者：选得到（选项来自真实数据）+ 敲得进
                （回车即成一个 tag）。
            代价/取舍：tags 的值是 string[]，而过滤器只接受**单个**字符串，故用受控
            截断（onChange 只保留最后一个）表达单选语义——视觉上永远只有一个标签，
            改选 = 替换，不会出现"界面 2 个标签、实际只过滤 1 个"的撒谎 UI。 */}
        <Select
          mode="tags"
          value={pending.action ? [pending.action] : []}
          onChange={(vals) => {
            // 取最后一个：既覆盖"从列表里选一个"，也覆盖"已有值时再选一个"
            // （= 替换，而不是静默叠加成 2 个 tag 却只用第 1 个过滤）
            const next = (vals as string[]).slice(-1)[0] ?? '';
            setPending((prev) => ({ ...prev, action: next }));
          }}
          options={actionOptions}
          filterOption={(input, option) => {
            const kw =
              (option as unknown as ActionOption | undefined)?.keywords ?? '';
            return kw.includes(input.trim().toLowerCase());
          }}
          placeholder={t('audit.filter.keyword')}
          aria-label={t('audit.filter.keyword')}
          style={{ width: 260 }}
          allowClear
          notFoundContent={null}
          // 选项可能为空（后端失败 / 空库 / 无历史动作）：不渲染"无数据"浮层。
          // 空列表 = 纯自由输入，与改造前的输入框行为等价（失败兜底就在这里）。
          //
          // 这个 null 不只是"别显示空文案"的装饰：rc-select 在 notFoundContent=null 且
          // 无匹配项时会**收起**浮层，回车因此走"提交输入框文本"的路径（浮层展开时回车是
          // "选中高亮项"、无项时什么都不做）。
          //
          // ⚠️ **校准过的说法（R73 实测）**：上面这段在 **jsdom 下分辨不出来** —— 我把这一行
          // 删掉重跑 audit-page 的 19 条用例，**全绿**（jsdom 里 rc-select 的浮层不会真的展开，
          // Enter 无论如何都会提交）。所以：
          //   · 保留它是**基于 rc-select 源码的防御性推断**，不是被测试证明的事实；
          //   · 谁要删它，**别信单测** —— 去真实浏览器试一次「选项为空时打字 + 回车能否提交」
          //     （本仓 apps/admin-web 有 playwright 配置，但本机未装浏览器）。
        />
        <Input
          placeholder={t('audit.filter.operator')}
          value={pending.username}
          onChange={(e) => setPending((p) => ({ ...p, username: e.target.value }))}
          onPressEnter={handleSearch}
          style={{ width: 140 }}
          allowClear
        />
        {/* 与 action 同构：mode="tags" 同时给「从完整清单点选」+「直接输入任意 token」
            （后端 resource 精确匹配且 DTO 收任意字符串，不该被前端清单绑死）。
            onChange 只留最后一个 ⇒ 视觉恒为一个 tag，杜绝「界面 2 标签、实际只筛 1 个」。
            virtual=false：25 项不值得虚拟滚动，关掉让完整清单一次性可见。 */}
        <Select
          mode="tags"
          value={pending.resource ? [pending.resource] : []}
          onChange={(vals) => setPending((p) => ({ ...p, resource: (vals as string[]).slice(-1)[0] ?? '' }))}
          options={buildResourceOptions(t)}
          virtual={false}
          placeholder={t('audit.filter.resourceType')}
          style={{ width: 160 }}
          allowClear
          notFoundContent={null}
        />
        {/* AUTH-05: resourceId 精确筛选（与资源类型组合） */}
        <Input
          placeholder={t('audit.filter.resourceId')}
          value={pending.resourceId}
          onChange={(e) => setPending((p) => ({ ...p, resourceId: e.target.value }))}
          onPressEnter={handleSearch}
          style={{ width: 160 }}
          allowClear
        />
        {/* result 筛选（成功/失败），列表与 CSV 导出同滤 */}
        <Select
          placeholder={t('audit.filter.result')}
          value={pending.result || undefined}
          onChange={(v) => setPending((p) => ({ ...p, result: v ?? '' }))}
          allowClear
          style={{ width: 120 }}
        >
          <Option value="success">{resultLabels.success}</Option>
          <Option value="failure">{resultLabels.failure}</Option>
        </Select>
        {/* 时间范围（2026-10-24 与 events 统一口径）：换算走共享
            eventsRangeToSinceUntil——since=开始日本地 00:00（整天计入）、
            until=结束日本地 00:00（结束日当天不计入，半开区间等价于「到前一
            日 23:59:59.999 止」）。此前这里直接 dates?.[n]?.toISOString()：
            手选日期恰好等价（日期粒度 picker 给的就是当日 00:00），但预设
            区间（dayjs() 带当前时分秒）会漏掉「今天」整天的记录——同页的
            「最近 1 天」在 events 页给 24h 整天窗、这里却几乎空窗。
            注：events 页另有口径披露 Tooltip（timeHint），本页如需同款需
            动 locales（zh/en）两个文件，超出本轮 3 文件预算，未加。 */}
        {/* 口径披露（与 events 页同款，统一轮遗留收口）：「结束日当天
            不计入」是反直觉口径，Tooltip 明示不靠用户猜。 */}
        <Tooltip title={t('audit.range.timeHint')}>
          <DatePicker.RangePicker
            presets={rangePresets}
            allowClear
            onChange={(dates) => {
              // range 两端齐全才算时间筛选生效；clear 后 dates=null → 两个
              // undefined（buildAuditListQuery 不装该键，请求形状与未筛一致）。
              const hasTime = !!(dates && dates[0] && dates[1]);
              const { since, until } = hasTime
                ? eventsRangeToSinceUntil(dates as [Dayjs, Dayjs])
                : { since: undefined, until: undefined };
              setPending((p) => ({
                ...p,
                startTime: since,
                endTime: until,
              }));
            }}
          />
        </Tooltip>
        <Button type="primary" icon={<SearchOutlined />} onClick={handleSearch}>{t('audit.action.search')}</Button>
        {hasFilters && <Button icon={<ReloadOutlined />} onClick={handleReset}>{t('audit.action.reset')}</Button>}
        <div className="cx-toolbar-spacer" />
        <StablePagingSwitch checked={stablePaging} onChange={toggleStablePaging} label={t('audit.stablePaging')} hint={t('audit.stablePaging.hint')} ariaLabel={t('audit.stablePaging.aria')} />
          </div>
        </div>
        <div className="cx-card-body cx-card-body--table">
      {isMobile ? (
        /* MOBILE-CARD-01：≤768px 卡片列表——8 列定宽表格在 375px 需横向滚动，
           操作码/UUID 列完全不可读。卡片按首查信息组织：操作+结果 / 操作人·IP /
           资源+资源ID / 时间 / 详情。分页沿用表格的服务端分页（page/pageSize）。 */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.length === 0 ? auditEmptyNode(error, isLoading, t('audit.empty')) : (
            rows.map((r: AuditLog) => {
              const labelKey = ACTION_LABEL_KEYS[r.action];
              const href = resourceIdHref(r.resource, r.resourceId, r.detail);
              return (
                <Card key={r.id} size="small">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    {labelKey ? (
                      <Typography.Text strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t(labelKey)}</Typography.Text>
                    ) : (
                      <Typography.Text code style={{ fontSize: 12, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.action}</Typography.Text>
                    )}
                    <Tag color={RESULT_COLOR[r.result] ?? 'default'} style={{ marginInlineEnd: 0 }}>{resultLabels[r.result] ?? r.result}</Tag>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--chart-axis-text)' }}>
                    {/* P2 溯源修复：username 为空但 userId 非空 → 「#<userId>」回退（同表格列）。 */}
                    {operatorText(r) || t('audit.operator.system')}
                    {r.ip ? <Tooltip title={r.ip}><span>{` · ${formatAuditIp(r.ip)}`}</span></Tooltip> : ''}
                  </div>
                  <div style={{ marginTop: 4, fontSize: 12, color: 'var(--chart-axis-text)' }}>
                    {formatAuditResource(r.resource, t)}
                    {r.resourceId ? (
                      <>
                        {' · '}
                        {href ? <Link to={href}>{r.resourceId.slice(0, 8)}…</Link> : r.resourceId.slice(0, 8) + '…'}
                      </>
                    ) : null}
                  </div>
                  <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {formatDateTime(r.createdAt)}
                    </Typography.Text>
                    {r.detail && Object.keys(r.detail).length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        icon={<EyeOutlined />}
                        onClick={() => setDetailModal({ open: true, data: r.detail, action: r.action })}
                      >
                        {t('audit.action.view')}
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })
          )}
        </div>
      ) : (
      <Table
        rowKey="id"
        // UI 打磨（原 loading={isLoading ? false : undefined}）：首屏骨架由
        // locale.emptyText 的 PageSkeleton 承担（UI-08 契约不变），Table loading
        // 改回真实 isLoading——翻页/筛选重查时可见加载反馈，不再静默显示旧数据。
        loading={isLoading}
        columns={columns}
        // UI 打磨：定宽列合计 930（70+120+180+120+100+80+80+180）→ scroll.x 同值，
        // 窄屏横向滚动兜底（审查建议 1040，按「列宽合计与 scroll.x 必须一致」取 930）
        scroll={{ x: 966 }}
        dataSource={rows}
        locale={{
          emptyText: auditEmptyNode(error, isLoading, t('audit.empty')),
        }}
        // §2.1：两种分页形态**互斥**——这是本页最关键的一处语义切换。
        //
        // keyset 模式（开关打开）下 `pagination={false}`：游标分页没有"第 N 页"
        // 这个概念，页码器必须**整体消失**而不是留在原地。若只禁用它、或保留
        // 页码却把 current 硬钉在 1，用户点「第 5 页」会被告知"在第 1 页"，
        // 或更糟——页码变了但列表没变（静默错乱）。宁可没有页码，也不能给一个
        // 骗人的页码。翻页改由表格下方自绘的「上一页 / 下一页」承担。
        //
        // OFFSET 模式（开关关闭）保持原样，逐字节不变。
        pagination={tablePagination}
      />
      )}
        </div>
        {/* 自绘分页器：keyset 模式必用；移动端 OFFSET 没有 antd 页码器，也复用它。
            游标分页只有「下一页」令牌，没有「上一页」令牌——上一页靠游标栈回退；
            移动端 OFFSET 则按 page±1 请求同一页大小。 */}
        {pager.active ? (
          <div className="cx-panel-foot">
            <span className="cx-panel-foot-info">
              {t('audit.total', { count: total })}
            </span>
            <Space size={8}>
              <Button
                size="small"
                icon={<LeftOutlined />}
                // keyset 栈首禁用；移动端 OFFSET 第 1 页禁用
                disabled={pager.prevDisabled}
                onClick={goPrev}
              >
                {t('audit.pager.prev')}
              </Button>
              <Button
                size="small"
                // 后端说没有下一页（nextCursor === null，含"游标行被删"的提前结束）
                disabled={pager.nextDisabled}
                onClick={goNext}
              >
                {t('audit.pager.next')}
                <RightOutlined />
              </Button>
            </Space>
          </div>
        ) : null}
      </section>

      <Modal
        title={t('audit.modal.detail')}
        open={detailModal.open}
        onCancel={() => setDetailModal({ open: false })}
        footer={null}
        width={600}
        destroyOnHidden
      >
        <AuditDetailFooter
          action={detailModal.action}
          detail={detailModal.data}
          onRetryDone={() => { void refetch(); setDetailModal({ open: false }); }}
        />
      </Modal>
    </div>
  );
}
