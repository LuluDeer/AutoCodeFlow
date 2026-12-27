// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1440 > 900、WorkbenchPlanModeBar@L340 函数体 1219 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Plan Mode Switcher & Keyboard-Driven Plan Approval UX for the Web Workbench.
 *
 * Backed directly by `/api/agent-plan/*` (`apps/admin-web/src/api/agentPlan.ts`):
 *  - Status pill & sliding Execute / Plan toggle (`enterPlanMode` / `exitPlanMode`);
 *  - Concentric dashed Plan-mode framing with expandable plan card viewer:
 *    structured step checklist, derived scope/risk badge, copyable SHA-256 digest,
 *    optional scope tightening (strict subset of proposed tools/pathPrefixes);
 *  - Keyboard-driven approval bar with hints:
 *      `1` Approve Plan (`approvePlanCard` with TOCTOU digest)
 *      `2` Request Revision (inline IME-safe Enter note → `rejectPlanCard` + session feedback)
 *      `3` Reject (`rejectPlanCard`)
 *  - Bilingual zh/en copy resolved directly from `i18n.language` (zero unregistered `t()` keys).
 */
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Tooltip } from 'antd';
import {
  CheckOutlined,
  CloseOutlined,
  CopyOutlined,
  DownOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  LoadingOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  AGENT_PLAN_ERROR_CODES,
  approvePlanCard,
  buildPlanRevisionMessage,
  buildTightenedScope,
  classifyPlanRisk,
  enterPlanMode,
  exitPlanMode,
  extractAgentPlanErrorCode,
  extractAgentPlanErrorStatus,
  getActivePlan,
  isAgentPlanUuid,
  rejectPlanCard,
  shortPlanDigest,
  type AgentPlanCard,
  type PlanGrantSnapshot,
  type PlanRiskLevel,
} from '../../api/agentPlan';
import { postWorkbenchMessage } from '../../api/workbench';
import { getErrMsg } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { isImeComposingEvent } from './composer-triggers';
import { isActiveElementEditable } from './useWorkbenchPowerKeys';
import './plan-mode-bar.css';

const PlanCrewChecklistDock = lazy(() => import('./PlanCrewChecklistDock'));

type LocaleKey = 'zh' | 'en';
type BusyAction = 'enter' | 'exit' | 'approve' | 'revise' | 'reject' | null;
type KbdActionKey = '1' | '2' | '3';

export interface PlanStateChangeEvent {
  /** Effective session posture after this transition. */
  mode: 'execute' | 'plan';
  /** Current active plan card (`proposed` or `approved`), or null when none. */
  card: AgentPlanCard | null;
  /** Signed grant snapshot bound on session contextJson (when approved). */
  grant: PlanGrantSnapshot | null;
  /** Transition trigger for parent sync (e.g. refreshing session detail). */
  action:
    | 'loaded'
    | 'entered'
    | 'exited'
    | 'approved'
    | 'rejected'
    | 'revision_requested';
  /** Set when `action === 'revision_requested'`. */
  revisionNote?: string;
  /** Prior active card when rejected, revised, or exited. */
  previousCard?: AgentPlanCard | null;
}

export interface WorkbenchPlanModeBarProps {
  /** Active session UUID; null/empty/non-UUID renders a graceful disabled state. */
  sessionId?: string | null;
  /** Session kind from `detail?.kind` (e.g. `'plan'`, `'build'`, `'chat'`). */
  sessionKind?: string | null;
  /** Optional session title used as default plan goal when entering Plan Mode. */
  sessionTitle?: string | null;
  /** Disable mutations when the session is in a terminal status. */
  disabled?: boolean;
  /** Monotonic key (e.g. `detail?.stepCount`) to re-fetch active plan card on new steps. */
  refreshKey?: string | number | null;
  /**
   * Optional custom dispatcher for Action 2 (Request Revision).
   * Runs after `rejectPlanCard(card.id)` succeeds; defaults to `postWorkbenchMessage`.
   */
  onRequestRevision?: (
    note: string,
    rejectedCard: AgentPlanCard,
  ) => void | boolean | Promise<void | boolean>;
  /** Fires whenever Plan Mode or the active plan card state changes. */
  onPlanStateChange?: (event: PlanStateChangeEvent) => void;
  /** Compact inline Execute-mode segmented switch (expands full card once Plan Mode or a notice is active). */
  compactExecute?: boolean;
  /** Hide bar completely while in normal Execute mode with no active plan card or notice (mode switch lives inside Composer). */
  hideWhenExecute?: boolean;
  /** Optional root CSS className. */
  className?: string;
}

interface PlanModeCopy {
  regionAria: string;
  toggleGroupAria: string;
  modeExecute: string;
  modePlan: string;
  pillExecute: string;
  pillPlanReadOnly: string;
  pillPlanApproved: string;
  pillPlanAwaitingRevision: string;
  postureExecuteHint: string;
  posturePlanHint: string;
  postureApprovedHint: string;
  postureAwaitingRevisionHint: string;
  noSessionHint: string;
  terminalHint: string;
  roleRestrictedHint: string;
  refreshAria: string;
  expandCard: string;
  collapseCard: string;
  newPlanDraft: string;
  versionPrefix: string;
  baseModeLabel: string;
  digestLabel: string;
  digestCopied: string;
  stepsCount: (n: number) => string;
  riskLabel: Record<PlanRiskLevel, string>;
  scopeToolsLabel: string;
  scopePathsLabel: string;
  scopeResourcesLabel: string;
  scopeSideEffectsLabel: string;
  scopeMaxEffects: (n: number) => string;
  scopeReadOnlyOnly: string;
  scopeTightenedHint: string;
  scopeReset: string;
  scopeToggleTitle: string;
  actionApprove: string;
  actionRevise: string;
  actionReject: string;
  kbdHint: string;
  revisionLabel: string;
  revisionPlaceholder: string;
  revisionTip: string;
  revisionSubmit: string;
  revisionCancel: string;
  revisionEmptyWarning: string;
  revisionSentBanner: (note: string) => string;
  revisionRejectedOnlyNotice: string;
  approvedByPrefix: string;
  toastEntered: string;
  toastExited: string;
  toastApproved: string;
  toastRejected: string;
  toastRevisionSent: string;
  errDigestMismatch: string;
  errInvalidState: string;
  errForbidden: string;
  errSessionNotFound: string;
  errFallback: string;
}

const COPY: Record<LocaleKey, PlanModeCopy> = {
  zh: {
    regionAria: '规划模式切换与计划卡审批栏',
    toggleGroupAria: '会话运行模式切换',
    modeExecute: '执行模式',
    modePlan: '规划模式',
    pillExecute: '执行模式',
    pillPlanReadOnly: '只读规划模式',
    pillPlanApproved: '计划已批准 · 受控执行',
    pillPlanAwaitingRevision: '只读规划模式 · 待修订',
    postureExecuteHint: '可直接执行工具与变更；切入规划模式可先审后行',
    posturePlanHint: '写入与高危工具已锁定，批准计划后按授权范围放行',
    postureApprovedHint: '已按批准范围受控执行；切回执行模式将立即撤销本次授权',
    postureAwaitingRevisionHint: '当前提案已退回，等待新的计划方案或切回执行模式',
    noSessionHint: '发送首条消息创建会话后即可切换规划模式',
    terminalHint: '会话已结束，规划模式仅供只读查看',
    roleRestrictedHint: '当前角色无权切换该会话的规划模式',
    refreshAria: '刷新当前计划状态',
    expandCard: '展开计划',
    collapseCard: '收起计划',
    newPlanDraft: '生成新计划卡',
    versionPrefix: 'v',
    baseModeLabel: '原模式',
    digestLabel: '摘要',
    digestCopied: '已复制摘要',
    stepsCount: (n) => `${n} 个步骤`,
    riskLabel: {
      low: '低风险 · 只读范围',
      medium: '中风险 · 受限写入',
      high: '高风险 · 含副作用',
    },
    scopeToolsLabel: '允许工具',
    scopePathsLabel: '路径前缀',
    scopeResourcesLabel: '涉及资源',
    scopeSideEffectsLabel: '预期副作用',
    scopeMaxEffects: (n) => `副作用上限 ${n}`,
    scopeReadOnlyOnly: '未声明写工具（默认仅允许只读操作）',
    scopeTightenedHint: '已收紧提案范围，批准时将仅授予高亮项',
    scopeReset: '恢复全部提案项',
    scopeToggleTitle: '点击可收紧批准范围（仅可缩减，不可放宽）',
    actionApprove: '批准并执行',
    actionRevise: '带意见退回修订',
    actionReject: '拒绝',
    kbdHint: '快捷键 1 / 2 / 3（编辑框外生效）',
    revisionLabel: '退回修订意见',
    revisionPlaceholder: '写下希望调整的步骤、边界或风险要求…',
    revisionTip: 'Enter 提交 · Shift+Enter 换行 · Esc 取消（输入法组合态安全）',
    revisionSubmit: '退回并发送意见',
    revisionCancel: '取消',
    revisionEmptyWarning: '请先填写修订意见再提交',
    revisionSentBanner: (note) => `已退回提案并发送修订意见：「${note}」`,
    revisionRejectedOnlyNotice:
      '原计划卡已驳回，但向会话发送修订消息失败，请在下方输入框直接补充说明。',
    approvedByPrefix: '批准人',
    toastEntered: '已进入只读规划模式',
    toastExited: '已退出规划模式并恢复原会话模式',
    toastApproved: '计划已批准，会话进入受控执行',
    toastRejected: '已拒绝当前计划卡',
    toastRevisionSent: '已退回计划并发送修订意见',
    errDigestMismatch: '计划内容已变更，已自动刷新最新方案，请确认后再批准',
    errInvalidState: '计划卡状态已更新，已同步服务端最新状态',
    errForbidden: '当前账号无权操作该会话的规划模式',
    errSessionNotFound: '当前会话尚未就绪或无权访问',
    errFallback: '规划模式操作失败，请稍后重试',
  },
  en: {
    regionAria: 'Plan mode switcher and plan card approval bar',
    toggleGroupAria: 'Session mode toggle',
    modeExecute: 'Execute Mode',
    modePlan: 'Plan Mode',
    pillExecute: 'Execute Mode',
    pillPlanReadOnly: 'Plan Mode Active',
    pillPlanApproved: 'Plan Approved · Scoped',
    pillPlanAwaitingRevision: 'Plan Mode · Awaiting Revision',
    postureExecuteHint: 'Tools run directly; switch to Plan Mode to review before writing',
    posturePlanHint: 'Read-only posture: write & high-risk tools stay locked until approval',
    postureApprovedHint: 'Executing within approved scope; switching back revokes the grant',
    postureAwaitingRevisionHint: 'Proposal returned; awaiting revised plan or switch back to Execute',
    noSessionHint: 'Send a message to start a session before switching to Plan Mode',
    terminalHint: 'Session ended; Plan Mode is read-only',
    roleRestrictedHint: 'Your role cannot change Plan Mode on this session',
    refreshAria: 'Refresh active plan status',
    expandCard: 'Show plan',
    collapseCard: 'Collapse',
    newPlanDraft: 'New Plan Draft',
    versionPrefix: 'v',
    baseModeLabel: 'Base',
    digestLabel: 'Digest',
    digestCopied: 'Digest copied',
    stepsCount: (n) => `${n} ${n === 1 ? 'step' : 'steps'}`,
    riskLabel: {
      low: 'Low Risk · Read-only',
      medium: 'Medium Risk · Scoped Write',
      high: 'High Risk · Side Effects',
    },
    scopeToolsLabel: 'Tools',
    scopePathsLabel: 'Paths',
    scopeResourcesLabel: 'Resources',
    scopeSideEffectsLabel: 'Side Effects',
    scopeMaxEffects: (n) => `Max side effects: ${n}`,
    scopeReadOnlyOnly: 'No write tools proposed (read-only posture only)',
    scopeTightenedHint: 'Scope narrowed: only highlighted entries will be granted',
    scopeReset: 'Reset scope',
    scopeToggleTitle: 'Click to narrow approved scope (subset only, never widens)',
    actionApprove: 'Approve Plan',
    actionRevise: 'Request Revision',
    actionReject: 'Reject',
    kbdHint: 'Keys 1 / 2 / 3 (outside inputs)',
    revisionLabel: 'Revision feedback',
    revisionPlaceholder: 'Describe what should change in steps, scope, or constraints…',
    revisionTip: 'Enter to send · Shift+Enter newline · Esc cancel (IME-safe)',
    revisionSubmit: 'Send Revision',
    revisionCancel: 'Cancel',
    revisionEmptyWarning: 'Please enter revision notes before sending',
    revisionSentBanner: (note) => `Proposal returned with revision notes: "${note}"`,
    revisionRejectedOnlyNotice:
      'Plan card rejected, but posting the revision note failed — please reply in the composer below.',
    approvedByPrefix: 'Approved by',
    toastEntered: 'Entered read-only Plan Mode',
    toastExited: 'Exited Plan Mode and restored previous mode',
    toastApproved: 'Plan approved — scoped execution active',
    toastRejected: 'Plan card rejected',
    toastRevisionSent: 'Plan returned with revision feedback',
    errDigestMismatch: 'Plan changed on server; refreshed latest card — review before approving',
    errInvalidState: 'Plan card status changed; synced latest state',
    errForbidden: 'You do not have permission to change Plan Mode for this session',
    errSessionNotFound: 'Session is not ready yet or inaccessible',
    errFallback: 'Plan mode action failed, please try again',
  },
};

const KBD_PULSE_MS = 220;
const DIGEST_COPY_RESET_MS = 1600;

function stripUserPrefix(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  if (!text) return '';
  return text.startsWith('user:') ? text.slice('user:'.length) : text;
}

function hasVisibleModalOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  const wraps = document.querySelectorAll<HTMLElement>('.ant-modal-wrap, .ant-drawer-open');
  for (const el of wraps) {
    if (el.style.display !== 'none' && el.getAttribute('aria-hidden') !== 'true') {
      return true;
    }
  }
  return false;
}

export default function WorkbenchPlanModeBar({
  sessionId,
  sessionKind = null,
  sessionTitle = null,
  disabled = false,
  refreshKey = null,
  onRequestRevision,
  onPlanStateChange,
  compactExecute = false,
  hideWhenExecute = false,
  className,
}: WorkbenchPlanModeBarProps) {
  const { i18n } = useTranslation();
  const locale: LocaleKey = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[locale];

  const validSessionId = isAgentPlanUuid(sessionId) ? sessionId.trim() : null;

  const [card, setCard] = useState<AgentPlanCard | null>(null);
  const [grant, setGrant] = useState<PlanGrantSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [roleRestricted, setRoleRestricted] = useState(false);
  const [notice, setNotice] = useState<{
    tone: 'error' | 'warning' | 'info';
    text: string;
  } | null>(null);
  const [planModeHint, setPlanModeHint] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [revisionNote, setRevisionNote] = useState('');
  const [recentRevisionNote, setRecentRevisionNote] = useState<string | null>(null);
  const [excludedTools, setExcludedTools] = useState<Set<string>>(() => new Set());
  const [excludedPrefixes, setExcludedPrefixes] = useState<Set<string>>(() => new Set());
  const [digestCopied, setDigestCopied] = useState(false);
  const [kbdPulse, setKbdPulse] = useState<KbdActionKey | null>(null);

  const requestSeqRef = useRef(0);
  const revisionInputRef = useRef<HTMLTextAreaElement | null>(null);
  const revisionComposingRef = useRef(false);
  const kbdPulseTimerRef = useRef<number | null>(null);
  const digestCopyTimerRef = useRef<number | null>(null);
  const onPlanStateChangeRef = useRef(onPlanStateChange);
  onPlanStateChangeRef.current = onPlanStateChange;

  const isProposed = card?.status === 'proposed';
  const isApproved = card?.status === 'approved';
  const isPlanMode = Boolean(
    isProposed || isApproved || sessionKind === 'plan' || planModeHint,
  );
  const canMutate = Boolean(validSessionId) && !disabled && !roleRestricted;
  const isBusy = busyAction !== null;

  // Reset session-scoped transient UI state whenever sessionId changes.
  useEffect(() => {
    setCard(null);
    setGrant(null);
    setRoleRestricted(false);
    setNotice(null);
    setPlanModeHint(false);
    setRevisionOpen(false);
    setRevisionNote('');
    setRecentRevisionNote(null);
    setExcludedTools(new Set());
    setExcludedPrefixes(new Set());
    setDigestCopied(false);
    setBusyAction(null);
  }, [validSessionId]);

  // Reset scope exclusions when the active plan card identity or digest changes.
  const cardIdentityKey = card ? `${card.id}:${card.version}:${card.planDigest}` : '';
  useEffect(() => {
    setExcludedTools(new Set());
    setExcludedPrefixes(new Set());
    if (card?.status === 'proposed') {
      setExpanded(true);
    } else if (card?.status === 'approved') {
      setExpanded(false);
    }
  }, [cardIdentityKey, card?.status]);

  useEffect(
    () => () => {
      if (kbdPulseTimerRef.current !== null) {
        window.clearTimeout(kbdPulseTimerRef.current);
      }
      if (digestCopyTimerRef.current !== null) {
        window.clearTimeout(digestCopyTimerRef.current);
      }
    },
    [],
  );

  const triggerKbdPulse = useCallback((key: KbdActionKey) => {
    setKbdPulse(key);
    if (kbdPulseTimerRef.current !== null) {
      window.clearTimeout(kbdPulseTimerRef.current);
    }
    kbdPulseTimerRef.current = window.setTimeout(() => {
      setKbdPulse(null);
      kbdPulseTimerRef.current = null;
    }, KBD_PULSE_MS);
  }, []);

  const resolveErrorText = useCallback(
    (err: unknown): { text: string; tone: 'error' | 'warning'; shouldRefresh: boolean } => {
      const code = extractAgentPlanErrorCode(err);
      const status = extractAgentPlanErrorStatus(err);

      if (code === AGENT_PLAN_ERROR_CODES.DIGEST_MISMATCH) { // constant-time-exempt: 与错误码枚举常量比较，非凭据
        return { text: copy.errDigestMismatch, tone: 'warning', shouldRefresh: true };
      }
      if (code === AGENT_PLAN_ERROR_CODES.INVALID_STATE || status === 409) {
        return { text: copy.errInvalidState, tone: 'warning', shouldRefresh: true };
      }
      if (code === AGENT_PLAN_ERROR_CODES.FORBIDDEN || status === 403) {
        return { text: copy.errForbidden, tone: 'error', shouldRefresh: false };
      }
      if (code === AGENT_PLAN_ERROR_CODES.SESSION_NOT_FOUND || status === 404) {
        return { text: copy.errSessionNotFound, tone: 'warning', shouldRefresh: false };
      }
      return {
        text: getErrMsg(err, copy.errFallback),
        tone: 'error',
        shouldRefresh: false,
      };
    },
    [copy],
  );

  const fetchActivePlan = useCallback(
    async (
      targetSessionId: string,
      options?: { signal?: AbortSignal; notifyLoaded?: boolean; silent404?: boolean },
    ): Promise<{ card: AgentPlanCard | null; grant: PlanGrantSnapshot | null } | null> => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const res = await getActivePlan(targetSessionId, {
          signal: options?.signal,
          skipGlobalToast: true,
          skipRetry: true,
        });
        if (seq !== requestSeqRef.current) return null;
        const nextCard = res?.card ?? null;
        const nextGrant = res?.grant ?? null;
        setCard(nextCard);
        setGrant(nextGrant);
        setRoleRestricted(false);
        if (nextCard) {
          setPlanModeHint(true);
          setRecentRevisionNote(null);
        }
        if (options?.notifyLoaded) {
          onPlanStateChangeRef.current?.({
            mode: nextCard || sessionKind === 'plan' ? 'plan' : 'execute',
            card: nextCard,
            grant: nextGrant,
            action: 'loaded',
          });
        }
        return { card: nextCard, grant: nextGrant };
      } catch (err) {
        if (isCancel(err) || seq !== requestSeqRef.current) return null;
        const code = extractAgentPlanErrorCode(err);
        const status = extractAgentPlanErrorStatus(err);
        if (code === AGENT_PLAN_ERROR_CODES.FORBIDDEN || status === 403) {
          setRoleRestricted(true);
          setNotice({ tone: 'warning', text: copy.roleRestrictedHint });
          return null;
        }
        if (
          options?.silent404 &&
          (code === AGENT_PLAN_ERROR_CODES.SESSION_NOT_FOUND || status === 404)
        ) {
          setCard(null);
          setGrant(null);
          return null;
        }
        setNotice({ tone: 'warning', text: getErrMsg(err, copy.errFallback) });
        return null;
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [copy.errFallback, copy.roleRestrictedHint, sessionKind],
  );

  useEffect(() => {
    if (!validSessionId) return undefined;
    const controller = new AbortController();
    void fetchActivePlan(validSessionId, {
      signal: controller.signal,
      silent404: true,
    });
    return () => {
      controller.abort();
    };
  }, [validSessionId, refreshKey, fetchActivePlan]);

  // ── Mode Switching Actions ──────────────────────────────────────────────

  const handleEnterPlanMode = useCallback(async () => {
    if (!validSessionId || !canMutate || isBusy) return;
    setBusyAction('enter');
    setNotice(null);
    try {
      const created = await enterPlanMode(
        validSessionId,
        { goal: sessionTitle?.trim() || undefined },
        { skipGlobalToast: true },
      );
      setCard(created);
      setGrant(null);
      setPlanModeHint(true);
      setExpanded(true);
      setRevisionOpen(false);
      setRecentRevisionNote(null);
      message.success(copy.toastEntered);
      onPlanStateChangeRef.current?.({
        mode: 'plan',
        card: created,
        grant: null,
        action: 'entered',
      });
    } catch (err) {
      const resolved = resolveErrorText(err);
      if (extractAgentPlanErrorStatus(err) === 403) {
        setRoleRestricted(true);
      }
      setNotice({ tone: resolved.tone, text: resolved.text });
      if (resolved.shouldRefresh) {
        void fetchActivePlan(validSessionId, { silent404: true });
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canMutate,
    copy.toastEntered,
    fetchActivePlan,
    isBusy,
    resolveErrorText,
    sessionTitle,
    validSessionId,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onEnterPlan = () => {
      void handleEnterPlanMode();
    };
    window.addEventListener('acf:wb-enter-plan-mode', onEnterPlan);
    return () => {
      window.removeEventListener('acf:wb-enter-plan-mode', onEnterPlan);
    };
  }, [handleEnterPlanMode]);

  const handleExitPlanMode = useCallback(async () => {
    if (!validSessionId || !canMutate || isBusy) return;
    const prevCard = card;
    setBusyAction('exit');
    setNotice(null);
    try {
      await exitPlanMode(validSessionId, { skipGlobalToast: true });
      setCard(null);
      setGrant(null);
      setPlanModeHint(false);
      setRevisionOpen(false);
      setRevisionNote('');
      setRecentRevisionNote(null);
      message.success(copy.toastExited);
      onPlanStateChangeRef.current?.({
        mode: 'execute',
        card: null,
        grant: null,
        action: 'exited',
        previousCard: prevCard,
      });
    } catch (err) {
      const resolved = resolveErrorText(err);
      if (extractAgentPlanErrorStatus(err) === 403) {
        setRoleRestricted(true);
      }
      setNotice({ tone: resolved.tone, text: resolved.text });
      if (resolved.shouldRefresh) {
        void fetchActivePlan(validSessionId, { silent404: true });
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canMutate,
    card,
    copy.toastExited,
    fetchActivePlan,
    isBusy,
    resolveErrorText,
    validSessionId,
  ]);

  // ── Plan Card Approval / Revision / Rejection Actions ───────────────────

  const tightenedScope = useMemo(
    () => buildTightenedScope(card?.allowedScope, excludedTools, excludedPrefixes),
    [card?.allowedScope, excludedTools, excludedPrefixes],
  );

  const handleApprove = useCallback(async () => {
    if (!validSessionId || !card || card.status !== 'proposed' || !canMutate || isBusy) {
      return;
    }
    setBusyAction('approve');
    setNotice(null);
    try {
      const approved = await approvePlanCard(
        card.id,
        {
          digest: card.planDigest,
          ...(tightenedScope ? { allowedScope: tightenedScope } : {}),
        },
        { skipGlobalToast: true },
      );
      setCard(approved);
      setRevisionOpen(false);
      setRevisionNote('');
      setExpanded(false);
      // Sync bound grant snapshot written to session contextJson.
      const synced = await fetchActivePlan(validSessionId, { silent404: true });
      const finalCard = synced?.card ?? approved;
      const finalGrant = synced?.grant ?? null;
      message.success(copy.toastApproved);
      onPlanStateChangeRef.current?.({
        mode: 'plan',
        card: finalCard,
        grant: finalGrant,
        action: 'approved',
      });
    } catch (err) {
      const resolved = resolveErrorText(err);
      setNotice({ tone: resolved.tone, text: resolved.text });
      if (resolved.shouldRefresh) {
        void fetchActivePlan(validSessionId, { silent404: true });
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canMutate,
    card,
    copy.toastApproved,
    fetchActivePlan,
    isBusy,
    resolveErrorText,
    tightenedScope,
    validSessionId,
  ]);

  const handleOpenRevision = useCallback(() => {
    if (!card || card.status !== 'proposed' || !canMutate || isBusy) return;
    setExpanded(true);
    setNotice(null);
    setRevisionOpen((open) => {
      const next = !open;
      if (next) {
        window.requestAnimationFrame(() => {
          revisionInputRef.current?.focus();
        });
      }
      return next;
    });
  }, [canMutate, card, isBusy]);

  const handleSubmitRevision = useCallback(async () => {
    if (!validSessionId || !card || card.status !== 'proposed' || !canMutate || isBusy) {
      return;
    }
    const trimmed = revisionNote.trim();
    if (!trimmed) {
      setNotice({ tone: 'warning', text: copy.revisionEmptyWarning });
      revisionInputRef.current?.focus();
      return;
    }

    setBusyAction('revise');
    setNotice(null);
    try {
      const rejected = await rejectPlanCard(card.id, { skipGlobalToast: true });
      setCard(null);
      setGrant(null);
      setPlanModeHint(true);
      setRevisionOpen(false);
      setRevisionNote('');

      let delivered = true;
      try {
        if (onRequestRevision) {
          const result = await onRequestRevision(trimmed, rejected);
          if (result === false) delivered = false;
        } else {
          await postWorkbenchMessage(validSessionId, {
            content: buildPlanRevisionMessage(trimmed, rejected, locale),
            mode: 'followup',
          });
        }
      } catch {
        delivered = false;
      }

      if (delivered) {
        setRecentRevisionNote(trimmed);
        message.success(copy.toastRevisionSent);
      } else {
        setRecentRevisionNote(null);
        setNotice({ tone: 'warning', text: copy.revisionRejectedOnlyNotice });
      }

      onPlanStateChangeRef.current?.({
        mode: 'plan',
        card: null,
        grant: null,
        action: 'revision_requested',
        revisionNote: trimmed,
        previousCard: rejected,
      });
    } catch (err) {
      const resolved = resolveErrorText(err);
      setNotice({ tone: resolved.tone, text: resolved.text });
      if (resolved.shouldRefresh) {
        void fetchActivePlan(validSessionId, { silent404: true });
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canMutate,
    card,
    copy.revisionEmptyWarning,
    copy.revisionRejectedOnlyNotice,
    copy.toastRevisionSent,
    fetchActivePlan,
    isBusy,
    locale,
    onRequestRevision,
    resolveErrorText,
    revisionNote,
    validSessionId,
  ]);

  const handleReject = useCallback(async () => {
    if (!validSessionId || !card || card.status !== 'proposed' || !canMutate || isBusy) {
      return;
    }
    setBusyAction('reject');
    setNotice(null);
    try {
      const rejected = await rejectPlanCard(card.id, { skipGlobalToast: true });
      setCard(null);
      setGrant(null);
      setPlanModeHint(true);
      setRevisionOpen(false);
      setRevisionNote('');
      setRecentRevisionNote(null);
      message.info(copy.toastRejected);
      onPlanStateChangeRef.current?.({
        mode: 'plan',
        card: null,
        grant: null,
        action: 'rejected',
        previousCard: rejected,
      });
    } catch (err) {
      const resolved = resolveErrorText(err);
      setNotice({ tone: resolved.tone, text: resolved.text });
      if (resolved.shouldRefresh) {
        void fetchActivePlan(validSessionId, { silent404: true });
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canMutate,
    card,
    copy.toastRejected,
    fetchActivePlan,
    isBusy,
    resolveErrorText,
    validSessionId,
  ]);

  // ── Keyboard Shortcuts (1 = Approve, 2 = Request Revision, 3 = Reject) ──

  useEffect(() => {
    if (!isProposed || !canMutate || isBusy) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isImeComposingEvent(event)) return;
      if (isActiveElementEditable(event.target)) return;
      if (hasVisibleModalOverlay()) return;

      const key = event.key;
      const code = event.code;

      if (key === '1' || code === 'Digit1') {
        event.preventDefault();
        triggerKbdPulse('1');
        void handleApprove();
      } else if (key === '2' || code === 'Digit2') {
        event.preventDefault();
        triggerKbdPulse('2');
        setExpanded(true);
        setRevisionOpen(true);
        window.requestAnimationFrame(() => {
          revisionInputRef.current?.focus();
        });
      } else if (key === '3' || code === 'Digit3') {
        event.preventDefault();
        triggerKbdPulse('3');
        void handleReject();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [canMutate, handleApprove, handleReject, isBusy, isProposed, triggerKbdPulse]);

  const handleRevisionKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const composing = revisionComposingRef.current || isImeComposingEvent(event);
    if (composing) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      setRevisionOpen(false);
      return;
    }

    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault();
      void handleSubmitRevision();
    }
  };

  const handleCopyDigest = async () => {
    if (!card?.planDigest) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(card.planDigest);
      }
      setDigestCopied(true);
      if (digestCopyTimerRef.current !== null) {
        window.clearTimeout(digestCopyTimerRef.current);
      }
      digestCopyTimerRef.current = window.setTimeout(() => {
        setDigestCopied(false);
        digestCopyTimerRef.current = null;
      }, DIGEST_COPY_RESET_MS);
    } catch {
      /* clipboard API unavailable in restricted context */
    }
  };

  const toggleExcludedTool = (toolName: string) => {
    if (!isProposed || !canMutate || isBusy) return;
    setExcludedTools((prev) => {
      const next = new Set(prev);
      if (next.has(toolName)) next.delete(toolName);
      else next.add(toolName);
      return next;
    });
  };

  const toggleExcludedPrefix = (prefix: string) => {
    if (!isProposed || !canMutate || isBusy) return;
    setExcludedPrefixes((prev) => {
      const next = new Set(prev);
      if (next.has(prefix)) next.delete(prefix);
      else next.add(prefix);
      return next;
    });
  };

  // ── Derived Display State ───────────────────────────────────────────────

  const isCompactInline = Boolean(
    compactExecute && !isPlanMode && !card && !notice && !recentRevisionNote,
  );

  if (hideWhenExecute && !isPlanMode && !card && !notice && !recentRevisionNote) {
    return null;
  }

  const barVariantClass = isApproved
    ? 'acf-plan-bar--approved'
    : isPlanMode
      ? 'acf-plan-bar--plan'
      : isCompactInline
        ? 'acf-plan-bar--execute acf-plan-bar--compact-inline'
        : 'acf-plan-bar--execute';

  const statusPillClass = isApproved
    ? 'acf-plan-status-pill--approved'
    : isPlanMode
      ? 'acf-plan-status-pill--plan'
      : '';

  const statusPillLabel = isApproved
    ? copy.pillPlanApproved
    : isProposed
      ? copy.pillPlanReadOnly
      : isPlanMode
        ? copy.pillPlanAwaitingRevision
        : copy.pillExecute;

  const postureHint = !validSessionId
    ? copy.noSessionHint
    : roleRestricted
      ? copy.roleRestrictedHint
      : disabled
        ? copy.terminalHint
        : isApproved
          ? copy.postureApprovedHint
          : isProposed
            ? copy.posturePlanHint
            : isPlanMode
              ? copy.postureAwaitingRevisionHint
              : copy.postureExecuteHint;

  const riskLevel: PlanRiskLevel | null = card ? classifyPlanRisk(card) : null;
  const scopeTools = card?.allowedScope?.tools ?? [];
  const scopePrefixes = card?.allowedScope?.pathPrefixes ?? [];
  const scopeResources = card?.resources ?? [];
  const scopeSideEffects = card?.sideEffects ?? [];
  const maxSideEffects = card?.allowedScope?.maxSideEffects;
  const hasAnyScopeDetails =
    scopeTools.length > 0 ||
    scopePrefixes.length > 0 ||
    scopeResources.length > 0 ||
    scopeSideEffects.length > 0 ||
    typeof maxSideEffects === 'number';

  const approvedByLabel = stripUserPrefix(card?.approvedBy ?? grant?.approvedBy);
  const approvedAtLabel =
    card?.approvedAt || grant?.approvedAt
      ? formatDateTime(card?.approvedAt ?? grant?.approvedAt ?? '')
      : '';

  const toggleTooltip = !validSessionId
    ? copy.noSessionHint
    : roleRestricted
      ? copy.roleRestrictedHint
      : disabled
        ? copy.terminalHint
        : undefined;

  return (
    <section
      className={['acf-plan-bar', barVariantClass, className].filter(Boolean).join(' ')}
      aria-label={copy.regionAria}
      data-testid="workbench-plan-mode-bar"
      data-plan-mode={isPlanMode ? 'plan' : 'execute'}
      data-plan-status={card?.status ?? (isPlanMode ? 'awaiting_revision' : 'none')}
    >
      <div className="acf-plan-bar__shell">
        {/* ── Header Strip: Status Pill + Sliding Mode Toggle ── */}
        <div className="acf-plan-bar__header">
          {!isCompactInline ? (
            <div className="acf-plan-bar__status-group">
              <span
                className={['acf-plan-status-pill', statusPillClass].filter(Boolean).join(' ')}
                data-testid="workbench-plan-status-pill"
                role="status"
                aria-live="polite"
              >
                <span className="acf-plan-status-dot" aria-hidden="true" />
                {isApproved ? (
                  <SafetyCertificateOutlined aria-hidden="true" />
                ) : isPlanMode ? (
                  <LockOutlined aria-hidden="true" />
                ) : (
                  <ThunderboltOutlined aria-hidden="true" />
                )}
                <span>{statusPillLabel}</span>
              </span>

              <span className="acf-plan-posture-hint" data-testid="workbench-plan-posture-hint">
                {postureHint}
              </span>
            </div>
          ) : null}

          <div className="acf-plan-bar__controls">
            {/* Re-create draft CTA when in Plan Mode without an active card */}
            {isPlanMode && !card && canMutate ? (
              <button
                type="button"
                className="acf-plan-icon-btn"
                data-testid="workbench-plan-new-draft-btn"
                disabled={isBusy}
                onClick={() => {
                  void handleEnterPlanMode();
                }}
              >
                {busyAction === 'enter' ? (
                  <LoadingOutlined aria-hidden="true" />
                ) : (
                  <EditOutlined aria-hidden="true" />
                )}
                <span>{copy.newPlanDraft}</span>
              </button>
            ) : null}

            {/* Expand/Collapse active plan card */}
            {card ? (
              <button
                type="button"
                className="acf-plan-icon-btn"
                data-testid="workbench-plan-card-toggle"
                aria-expanded={expanded}
                onClick={() => setExpanded((prev) => !prev)}
              >
                {expanded ? (
                  <UpOutlined aria-hidden="true" />
                ) : (
                  <DownOutlined aria-hidden="true" />
                )}
                <span>{expanded ? copy.collapseCard : copy.expandCard}</span>
              </button>
            ) : null}

            {/* Manual sync button */}
            {validSessionId ? (
              <Tooltip title={copy.refreshAria}>
                <button
                  type="button"
                  className="acf-plan-icon-btn"
                  data-testid="workbench-plan-refresh-btn"
                  aria-label={copy.refreshAria}
                  disabled={loading || isBusy}
                  onClick={() => {
                    setNotice(null);
                    void fetchActivePlan(validSessionId, { silent404: false });
                  }}
                >
                  {loading ? (
                    <LoadingOutlined aria-hidden="true" />
                  ) : (
                    <ReloadOutlined aria-hidden="true" />
                  )}
                </button>
              </Tooltip>
            ) : null}

            {/* Sliding Execute <-> Plan Mode Toggle */}
            <Tooltip title={toggleTooltip ?? (isCompactInline ? postureHint : undefined)}>
              <div
                className={[
                  'acf-plan-toggle',
                  !canMutate ? 'acf-plan-toggle--disabled' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                role="radiogroup"
                aria-label={copy.toggleGroupAria}
                data-testid="workbench-plan-mode-toggle"
                data-mode={isPlanMode ? 'plan' : 'execute'}
              >
                <span className="acf-plan-toggle__thumb" aria-hidden="true" />
                <button
                  type="button"
                  role="radio"
                  aria-checked={!isPlanMode}
                  data-target="execute"
                  data-testid="workbench-plan-toggle-execute"
                  className="acf-plan-toggle__btn"
                  disabled={!canMutate || isBusy || !isPlanMode}
                  onClick={() => {
                    void handleExitPlanMode();
                  }}
                >
                  {busyAction === 'exit' ? (
                    <LoadingOutlined aria-hidden="true" />
                  ) : (
                    <ThunderboltOutlined aria-hidden="true" />
                  )}
                  <span>{copy.modeExecute}</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={isPlanMode}
                  data-target="plan"
                  data-testid="workbench-plan-toggle-plan"
                  className="acf-plan-toggle__btn"
                  disabled={!canMutate || isBusy || (isPlanMode && Boolean(card))}
                  onClick={() => {
                    void handleEnterPlanMode();
                  }}
                >
                  {busyAction === 'enter' ? (
                    <LoadingOutlined aria-hidden="true" />
                  ) : (
                    <LockOutlined aria-hidden="true" />
                  )}
                  <span>{copy.modePlan}</span>
                </button>
              </div>
            </Tooltip>
          </div>
        </div>

        {/* ── Inline Notice / Error Banner ── */}
        {notice ? (
          <div
            className={`acf-plan-notice acf-plan-notice--${notice.tone}`}
            role={notice.tone === 'error' ? 'alert' : 'status'}
            data-testid="workbench-plan-notice"
          >
            <div className="acf-plan-notice__body">
              <ExclamationCircleOutlined aria-hidden="true" />
              <span>{notice.text}</span>
            </div>
            <button
              type="button"
              className="acf-plan-icon-btn"
              aria-label={copy.revisionCancel}
              onClick={() => setNotice(null)}
            >
              <CloseOutlined aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* ── Recent Revision Confirmation Banner ── */}
        {recentRevisionNote && !card ? (
          <div
            className="acf-plan-notice acf-plan-notice--info"
            role="status"
            data-testid="workbench-plan-revision-sent-banner"
          >
            <div className="acf-plan-notice__body">
              <EditOutlined aria-hidden="true" />
              <span>{copy.revisionSentBanner(recentRevisionNote)}</span>
            </div>
            <button
              type="button"
              className="acf-plan-icon-btn"
              aria-label={copy.revisionCancel}
              onClick={() => setRecentRevisionNote(null)}
            >
              <CloseOutlined aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* ── Expandable Active Plan Card Viewer ── */}
        {card && expanded ? (
          <div className="acf-plan-card" data-testid="workbench-plan-card">
            {/* Meta Row: Version, Risk Badge, Step Count, Copyable Digest */}
            <div className="acf-plan-card__meta">
              <div className="acf-plan-card__badges">
                <span className="acf-plan-badge" data-testid="workbench-plan-version">
                  {copy.versionPrefix}
                  {card.version}
                </span>
                {riskLevel ? (
                  <span
                    className={`acf-plan-badge acf-plan-badge--risk-${riskLevel}`}
                    data-testid="workbench-plan-risk-badge"
                    data-risk-level={riskLevel}
                  >
                    {copy.riskLabel[riskLevel]}
                  </span>
                ) : null}
                <span className="acf-plan-badge" data-testid="workbench-plan-step-count">
                  {copy.stepsCount(card.steps.length)}
                </span>
                {card.baseMode ? (
                  <span className="acf-plan-badge">
                    {copy.baseModeLabel}: {card.baseMode}
                  </span>
                ) : null}
              </div>

              <Tooltip title={digestCopied ? copy.digestCopied : card.planDigest}>
                <button
                  type="button"
                  className="acf-plan-digest-btn"
                  data-testid="workbench-plan-digest"
                  onClick={() => {
                    void handleCopyDigest();
                  }}
                >
                  <CopyOutlined aria-hidden="true" />
                  <span>
                    {digestCopied
                      ? copy.digestCopied
                      : `${copy.digestLabel} #${shortPlanDigest(card.planDigest)}`}
                  </span>
                </button>
              </Tooltip>
            </div>

            {/* Structured Step Checklist */}
            <ol className="acf-plan-steps" data-testid="workbench-plan-steps">
              {card.steps.map((step, index) => (
                <li
                  key={`${index}-${step.title}`}
                  className="acf-plan-step"
                  data-testid="workbench-plan-step-item"
                >
                  <span className="acf-plan-step__index" aria-hidden="true">
                    {isApproved ? <CheckOutlined /> : index + 1}
                  </span>
                  <div className="acf-plan-step__body">
                    <span className="acf-plan-step__title">{step.title}</span>
                    {step.detail ? (
                      <span className="acf-plan-step__detail">{step.detail}</span>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>

            {/* Scope, Resources & Expected Side Effects */}
            <div className="acf-plan-details" data-testid="workbench-plan-scope">
              {!hasAnyScopeDetails ? (
                <div className="acf-plan-detail-row">
                  <span className="acf-plan-detail-row__label">{copy.scopeToolsLabel}</span>
                  <span className="acf-plan-posture-hint">{copy.scopeReadOnlyOnly}</span>
                </div>
              ) : null}

              {scopeTools.length > 0 ? (
                <div className="acf-plan-detail-row">
                  <span className="acf-plan-detail-row__label">{copy.scopeToolsLabel}</span>
                  <div className="acf-plan-detail-row__chips">
                    {scopeTools.map((tool) => {
                      const excluded = excludedTools.has(tool);
                      return (
                        <button
                          key={tool}
                          type="button"
                          title={isProposed ? copy.scopeToggleTitle : tool}
                          aria-pressed={!excluded}
                          disabled={!isProposed || !canMutate || isBusy}
                          className={[
                            'acf-plan-scope-chip',
                            excluded ? 'acf-plan-scope-chip--excluded' : '',
                            !isProposed ? 'acf-plan-scope-chip--readonly' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-testid={`workbench-plan-scope-tool-${tool}`}
                          onClick={() => toggleExcludedTool(tool)}
                        >
                          <span>{tool}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {scopePrefixes.length > 0 ? (
                <div className="acf-plan-detail-row">
                  <span className="acf-plan-detail-row__label">{copy.scopePathsLabel}</span>
                  <div className="acf-plan-detail-row__chips">
                    {scopePrefixes.map((prefix) => {
                      const excluded = excludedPrefixes.has(prefix);
                      return (
                        <button
                          key={prefix}
                          type="button"
                          title={isProposed ? copy.scopeToggleTitle : prefix}
                          aria-pressed={!excluded}
                          disabled={!isProposed || !canMutate || isBusy}
                          className={[
                            'acf-plan-scope-chip',
                            excluded ? 'acf-plan-scope-chip--excluded' : '',
                            !isProposed ? 'acf-plan-scope-chip--readonly' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={() => toggleExcludedPrefix(prefix)}
                        >
                          <span>{prefix}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {scopeResources.length > 0 ? (
                <div className="acf-plan-detail-row">
                  <span className="acf-plan-detail-row__label">
                    {copy.scopeResourcesLabel}
                  </span>
                  <div className="acf-plan-detail-row__chips">
                    {scopeResources.map((resource) => (
                      <span key={resource} className="acf-plan-resource-chip">
                        {resource}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              {scopeSideEffects.length > 0 || typeof maxSideEffects === 'number' ? (
                <div className="acf-plan-detail-row">
                  <span className="acf-plan-detail-row__label">
                    {copy.scopeSideEffectsLabel}
                  </span>
                  <div className="acf-plan-detail-row__chips">
                    {scopeSideEffects.map((effect) => (
                      <span key={effect} className="acf-plan-effect-chip">
                        {effect}
                      </span>
                    ))}
                    {typeof maxSideEffects === 'number' ? (
                      <span className="acf-plan-effect-chip">
                        {copy.scopeMaxEffects(maxSideEffects)}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {isProposed && tightenedScope ? (
                <div className="acf-plan-detail-row">
                  <span className="acf-plan-tighten-hint">{copy.scopeTightenedHint}</span>
                  <button
                    type="button"
                    className="acf-plan-icon-btn"
                    onClick={() => {
                      setExcludedTools(new Set());
                      setExcludedPrefixes(new Set());
                    }}
                  >
                    {copy.scopeReset}
                  </button>
                </div>
              ) : null}
            </div>

            {/* Approved Audit Summary */}
            {isApproved ? (
              <div className="acf-plan-approved-meta" data-testid="workbench-plan-approved-meta">
                <span>
                  {approvedByLabel ? `${copy.approvedByPrefix}: ${approvedByLabel}` : copy.pillPlanApproved}
                  {approvedAtLabel ? ` · ${approvedAtLabel}` : ''}
                </span>
                {grant?.grantHash ? (
                  <span title={grant.grantHash}>
                    grant #{shortPlanDigest(grant.grantHash)}
                  </span>
                ) : null}
              </div>
            ) : null}

            {/* Keyboard-Driven Approval Bar (Proposed Cards Only) */}
            {isProposed ? (
              <>
                <div className="acf-plan-actions" data-testid="workbench-plan-approval-bar">
                  <div className="acf-plan-actions__buttons">
                    <button
                      type="button"
                      className={[
                        'acf-plan-action-btn',
                        'acf-plan-action-btn--approve',
                        kbdPulse === '1' ? 'acf-plan-action-btn--kbd-pulse' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-testid="workbench-plan-approve-btn"
                      disabled={!canMutate || isBusy}
                      onClick={() => {
                        void handleApprove();
                      }}
                    >
                      <kbd className="acf-plan-kbd" aria-hidden="true">
                        1
                      </kbd>
                      {busyAction === 'approve' ? (
                        <LoadingOutlined aria-hidden="true" />
                      ) : (
                        <CheckOutlined aria-hidden="true" />
                      )}
                      <span>{copy.actionApprove}</span>
                    </button>

                    <button
                      type="button"
                      className={[
                        'acf-plan-action-btn',
                        'acf-plan-action-btn--revise',
                        kbdPulse === '2' ? 'acf-plan-action-btn--kbd-pulse' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-testid="workbench-plan-revise-btn"
                      aria-expanded={revisionOpen}
                      disabled={!canMutate || isBusy}
                      onClick={handleOpenRevision}
                    >
                      <kbd className="acf-plan-kbd" aria-hidden="true">
                        2
                      </kbd>
                      {busyAction === 'revise' ? (
                        <LoadingOutlined aria-hidden="true" />
                      ) : (
                        <EditOutlined aria-hidden="true" />
                      )}
                      <span>{copy.actionRevise}</span>
                    </button>

                    <button
                      type="button"
                      className={[
                        'acf-plan-action-btn',
                        'acf-plan-action-btn--reject',
                        kbdPulse === '3' ? 'acf-plan-action-btn--kbd-pulse' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-testid="workbench-plan-reject-btn"
                      disabled={!canMutate || isBusy}
                      onClick={() => {
                        void handleReject();
                      }}
                    >
                      <kbd className="acf-plan-kbd" aria-hidden="true">
                        3
                      </kbd>
                      {busyAction === 'reject' ? (
                        <LoadingOutlined aria-hidden="true" />
                      ) : (
                        <CloseOutlined aria-hidden="true" />
                      )}
                      <span>{copy.actionReject}</span>
                    </button>
                  </div>

                  <span className="acf-plan-actions__hint">{copy.kbdHint}</span>
                </div>

                {/* Inline Revision Note Input (Action 2) */}
                {revisionOpen ? (
                  <div
                    className="acf-plan-revision"
                    data-testid="workbench-plan-revision-panel"
                  >
                    <label
                      className="acf-plan-revision__label"
                      htmlFor={`acf-plan-revision-input-${card.id}`}
                    >
                      <span>{copy.revisionLabel}</span>
                    </label>
                    <textarea
                      id={`acf-plan-revision-input-${card.id}`}
                      ref={revisionInputRef}
                      className="acf-plan-revision__textarea"
                      data-testid="workbench-plan-revision-input"
                      rows={2}
                      value={revisionNote}
                      disabled={isBusy}
                      placeholder={copy.revisionPlaceholder}
                      onChange={(event) => setRevisionNote(event.target.value)}
                      onCompositionStart={() => {
                        revisionComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        revisionComposingRef.current = false;
                      }}
                      onKeyDown={handleRevisionKeyDown}
                    />
                    <div className="acf-plan-revision__footer">
                      <span className="acf-plan-revision__tip">{copy.revisionTip}</span>
                      <div className="acf-plan-revision__actions">
                        <button
                          type="button"
                          className="acf-plan-icon-btn"
                          data-testid="workbench-plan-revision-cancel"
                          disabled={isBusy}
                          onClick={() => {
                            setRevisionOpen(false);
                          }}
                        >
                          {copy.revisionCancel}
                        </button>
                        <button
                          type="button"
                          className="acf-plan-action-btn acf-plan-action-btn--approve"
                          data-testid="workbench-plan-revision-submit"
                          disabled={isBusy || !revisionNote.trim()}
                          onClick={() => {
                            void handleSubmitRevision();
                          }}
                        >
                          {busyAction === 'revise' ? (
                            <LoadingOutlined aria-hidden="true" />
                          ) : (
                            <CheckOutlined aria-hidden="true" />
                          )}
                          <span>{copy.revisionSubmit}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}

            {validSessionId && card?.id ? (
              <Suspense fallback={null}>
                <PlanCrewChecklistDock
                  sessionId={validSessionId}
                  cardId={card.id}
                  baseAllowedTools={scopeTools}
                  defaultObjective={sessionTitle || card.steps[0]?.title || null}
                  disabled={!canMutate || isBusy}
                  refreshKey={`${card.version}:${card.planDigest}:${refreshKey ?? ''}`}
                  onChecklistApplied={() => {
                    void fetchActivePlan(validSessionId, { notifyLoaded: true });
                  }}
                  onCrewDispatched={() => {
                    void fetchActivePlan(validSessionId, { notifyLoaded: true });
                  }}
                />
              </Suspense>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
