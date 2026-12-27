// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1616 > 900、PlanCrewChecklistDock@L398 函数体 1319 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 57 FE-4 — Plan-to-Crew Live Checklist Dock & Autonomous Goal Nudge Bar.
 *
 * Integrates three control-plane surfaces in one cohesive Workbench dock:
 *  1. Wave 55 StepDecisions (`GET /agent-plan/cards/:cardId/checklist`,
 *     `POST /agent-plan/cards/:cardId/step-decisions`): per-step Approve/Skip
 *     toggles, optional detail edit, and real-time `tightenedAllowedTools` diff preview.
 *  2. Wave 57 BE-12 Plan-to-Crew (`POST /agent/plan-crew/cards/:cardId/dispatch-crew`):
 *     optional per-step Assignee & Verifier employee IDs + `writeScopes`, dry-run
 *     validation, Dispatch Crew action, and structured write-scope collision alerts.
 *  3. Wave 57 BE-4 Autonomous Goal Controller (`GET/POST /agent/goal-controller/:sessionId/status|start|nudge|stop`):
 *     collapsible sticky bar with live budget, verdict badge, Start/Stop controls,
 *     and mid-flight operator nudge injection.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Input,
  InputNumber,
  Skeleton,
  Tooltip,
} from 'antd';
import {
  CheckCircleOutlined,
  DownOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SendOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  applyPlanStepDecisions,
  dispatchPlanCrew,
  extractCrewCollisionPayload,
  fetchGoalControllerStatus,
  fetchPlanChecklist,
  nudgeGoalController,
  startGoalController,
  stopGoalController,
} from '../../api/planCrewMindMap';
import {
  GOAL_NUDGE_MAX_LEN,
  GOAL_ROUNDS_DEFAULT,
  GOAL_ROUNDS_MAX,
  GOAL_ROUNDS_MIN,
  GOAL_WALL_CLOCK_DEFAULT,
  GOAL_WALL_CLOCK_MAX,
  GOAL_WALL_CLOCK_MIN,
  computeLiveTightenedToolsDiff,
  isPlanCrewUuid,
  isStartedStepStatus,
  parseWriteScopesInput,
  type CrewStepAssignmentInput,
  type CrewWriteScopeCollision,
  type DispatchCrewResponse,
  type GoalControllerStatusResponse,
  type GoalTurnVerdictKind,
  type PlanChecklistResponse,
  type PlanChecklistStep,
  type PlanChecklistStepStatus,
  type PlanCrewChecklistDockProps,
  type PlanStepDecisionAction,
  type PlanStepRiskTier,
  type SessionGoalPhase,
  type StepCrewDraft,
} from './planCrewMindMapTypes';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatRelativeTime, formatShortTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import './plan-crew-mindmap.css';

type LocaleKey = 'zh' | 'en';

interface DockCopy {
  dockTitle: string;
  refresh: string;
  noCard: string;
  checklistLoadError: string;
  retry: string;
  approvedSummary: (approved: number, skipped: number, total: number) => string;
  digestLabel: string;
  diffTitle: string;
  diffKept: (n: number) => string;
  diffRemoved: (n: number) => string;
  diffEmpty: string;
  zeroApprovedWarning: string;
  stepApprove: string;
  stepSkip: string;
  stepLockedHint: string;
  editDetail: string;
  editDetailPlaceholder: string;
  crewRoutingToggle: string;
  crewRoutingShowAll: string;
  crewRoutingHideAll: string;
  assigneeLabel: string;
  assigneePlaceholder: string;
  verifierLabel: string;
  verifierPlaceholder: string;
  writeScopesLabel: string;
  writeScopesPlaceholder: string;
  applyChecklist: string;
  dryRunCrew: string;
  dispatchCrew: string;
  applySuccess: string;
  dispatchSuccessTitle: string;
  dispatchSuccessDesc: (waves: number, tasks: number) => string;
  dryRunCleanTitle: string;
  dryRunCleanDesc: (waves: number, steps: number) => string;
  collisionAlertTitle: string;
  collisionAlertHint: string;
  collisionRow: (c: CrewWriteScopeCollision) => string;
  terminalCardHint: string;
  goalBarTitle: string;
  goalNoSession: string;
  goalStatusRunning: string;
  goalStatusPaused: string;
  goalStatusBlocked: string;
  goalStatusComplete: string;
  goalStatusStandby: string;
  goalRoundsBadge: (started: number, max: number) => string;
  goalMinutesBadge: (mins: number) => string;
  goalClockExceeded: string;
  goalObjectiveLabel: string;
  goalObjectivePlaceholder: string;
  goalMaxRoundsLabel: string;
  goalMaxMinutesLabel: string;
  goalConfirmStart: string;
  goalStartBtn: string;
  goalStopBtn: string;
  goalNudgePlaceholder: string;
  goalNudgeSendBtn: string;
  goalPendingNudgeLabel: string;
  goalLastVerdictLabel: string;
  goalStartedToast: string;
  goalNudgedToast: string;
  goalStoppedToast: string;
  goalExpandAria: string;
  goalCollapseAria: string;
  stepStatusLabel: Record<PlanChecklistStepStatus, string>;
  riskLabel: Record<PlanStepRiskTier, string>;
  verdictLabel: Record<GoalTurnVerdictKind, string>;
  phaseLabel: Record<SessionGoalPhase, string>;
}

const COPY: Record<LocaleKey, DockCopy> = {
  zh: {
    dockTitle: '计划清单与协同派发',
    refresh: '刷新',
    noCard: '当前会话尚未生成可勾选的计划卡。',
    checklistLoadError: '加载计划检查清单失败',
    retry: '重试',
    approvedSummary: (a, s, t) => `已批准 ${a} / 跳过 ${s} / 共 ${t} 步`,
    digestLabel: '摘要',
    diffTitle: '收紧后的允许工具预览',
    diffKept: (n) => `保留 ${n}`,
    diffRemoved: (n) => `移除 ${n}`,
    diffEmpty: '当前步骤未声明显式工具依赖。',
    zeroApprovedWarning: '至少需要保留 1 个已批准步骤才能应用清单或派发协同任务。',
    stepApprove: '批准',
    stepSkip: '跳过',
    stepLockedHint: '该步骤已进入执行阶段，不可改为跳过。',
    editDetail: '修订说明',
    editDetailPlaceholder: '补充或收紧该步骤的执行说明（提交时自动脱敏）',
    crewRoutingToggle: '协同分工',
    crewRoutingShowAll: '展开分工配置',
    crewRoutingHideAll: '收起分工配置',
    assigneeLabel: '执行员工 ID',
    assigneePlaceholder: '可选，如 emp-backend',
    verifierLabel: '复核员工 ID',
    verifierPlaceholder: '可选，如 emp-qa',
    writeScopesLabel: '写入路径作用域（逗号分隔）',
    writeScopesPlaceholder: '例如 apps/admin-web/src, packages/shared',
    applyChecklist: '应用检查清单',
    dryRunCrew: '校验分工',
    dispatchCrew: '派发协同团队',
    applySuccess: '已保存逐步骤审批清单并收紧工具范围。',
    dispatchSuccessTitle: '协同团队任务已派发',
    dispatchSuccessDesc: (waves, tasks) =>
      `已按 ${waves} 个波次物化 ${tasks} 个协同任务。`,
    dryRunCleanTitle: '分工校验通过（预演）',
    dryRunCleanDesc: (waves, steps) =>
      `共规划 ${waves} 个波次、${steps} 个可执行步骤，未发现写入路径冲突。`,
    collisionAlertTitle: '检测到同波次写入作用域冲突，已阻止派发',
    collisionAlertHint: '请调整冲突步骤的写入路径作用域，或分批串行依赖后再派发：',
    collisionRow: (c) =>
      `波次 #${c.leftWaveIndex + 1}：${c.leftStepId} (${c.leftScope}) 与 ${c.rightStepId} (${c.rightScope}) 存在路径重叠${c.reason ? ` — ${c.reason}` : ''}`,
    terminalCardHint: '计划卡已处于终态，当前仅支持只读查看。',
    goalBarTitle: '自主目标推进控制器',
    goalNoSession: '未绑定有效会话，暂不可控制自主目标。',
    goalStatusRunning: '自主推进中',
    goalStatusPaused: '已暂停',
    goalStatusBlocked: '已阻塞',
    goalStatusComplete: '已达成',
    goalStatusStandby: '待启动',
    goalRoundsBadge: (s, m) => `轮次 ${s}/${m}`,
    goalMinutesBadge: (m) => `剩余 ${m} 分钟`,
    goalClockExceeded: '已超时限',
    goalObjectiveLabel: '自主推进目标',
    goalObjectivePlaceholder: '描述希望 Agent 持续推进达成的可验收目标...',
    goalMaxRoundsLabel: '最大轮次 (1-20)',
    goalMaxMinutesLabel: '最长时长 (5-240 分钟)',
    goalConfirmStart: '我确认启用自主多轮续跑，并在边界内自动评估推进',
    goalStartBtn: '启动自主推进',
    goalStopBtn: '停止自主推进',
    goalNudgePlaceholder: '输入中途纠偏或补充指令（不污染对话历史）...',
    goalNudgeSendBtn: '注入纠偏',
    goalPendingNudgeLabel: '待下一轮生效的纠偏指令',
    goalLastVerdictLabel: '最近评估结论',
    goalStartedToast: '自主目标控制器已启动。',
    goalNudgedToast: '已排队中途纠偏指令，将在下一轮生效。',
    goalStoppedToast: '已停止自主目标续跑。',
    goalExpandAria: '展开自主目标推进条',
    goalCollapseAria: '收起自主目标推进条',
    stepStatusLabel: {
      proposed: '待定',
      approved: '已批准',
      skipped: '已跳过',
      in_progress: '执行中',
      completed: '已完成',
      failed: '失败',
    },
    riskLabel: {
      read: '只读',
      write: '写入',
      high_risk: '高风险',
    },
    verdictLabel: {
      achieved: '已达成',
      continue: '继续推进',
      wait_user: '等待用户',
      blocked: '受阻',
    },
    phaseLabel: {
      active: '进行中',
      paused: '已暂停',
      blocked: '已阻塞',
      complete: '已完成',
    },
  },
  en: {
    dockTitle: 'Plan Checklist & Crew Dispatch',
    refresh: 'Refresh',
    noCard: 'No active plan card checklist is available for this session yet.',
    checklistLoadError: 'Failed to load plan checklist',
    retry: 'Retry',
    approvedSummary: (a, s, t) => `${a} approved / ${s} skipped / ${t} total`,
    digestLabel: 'Digest',
    diffTitle: 'Tightened Allowed Tools Preview',
    diffKept: (n) => `${n} kept`,
    diffRemoved: (n) => `${n} removed`,
    diffEmpty: 'No explicit tool requirements declared on these steps.',
    zeroApprovedWarning: 'Keep at least 1 approved step before applying checklist or dispatching crew.',
    stepApprove: 'Approve',
    stepSkip: 'Skip',
    stepLockedHint: 'This step has already started and cannot be skipped.',
    editDetail: 'Edit detail',
    editDetailPlaceholder: 'Refine or narrow instructions for this step (secret-scrubbed on save)',
    crewRoutingToggle: 'Crew',
    crewRoutingShowAll: 'Show Crew Fields',
    crewRoutingHideAll: 'Hide Crew Fields',
    assigneeLabel: 'Assignee Employee ID',
    assigneePlaceholder: 'Optional, e.g. emp-backend',
    verifierLabel: 'Verifier Employee ID',
    verifierPlaceholder: 'Optional, e.g. emp-qa',
    writeScopesLabel: 'Write Scopes (comma-separated)',
    writeScopesPlaceholder: 'e.g. apps/admin-web/src, packages/shared',
    applyChecklist: 'Apply Checklist',
    dryRunCrew: 'Dry Run',
    dispatchCrew: 'Dispatch Crew',
    applySuccess: 'Checklist decisions saved and allowed tools tightened.',
    dispatchSuccessTitle: 'Crew Tasks Dispatched',
    dispatchSuccessDesc: (waves, tasks) =>
      `Materialized ${tasks} crew tasks across ${waves} execution waves.`,
    dryRunCleanTitle: 'Crew Plan Validated (Dry Run)',
    dryRunCleanDesc: (waves, steps) =>
      `Planned ${waves} waves covering ${steps} steps with zero write-scope conflicts.`,
    collisionAlertTitle: 'Write-Scope Conflicts Detected - Dispatch Blocked',
    collisionAlertHint: 'Resolve overlapping write scopes across parallel steps before dispatching:',
    collisionRow: (c) =>
      `Wave #${c.leftWaveIndex + 1}: ${c.leftStepId} (${c.leftScope}) overlaps with ${c.rightStepId} (${c.rightScope})${c.reason ? ` - ${c.reason}` : ''}`,
    terminalCardHint: 'This plan card is in a terminal state and is read-only.',
    goalBarTitle: 'Autonomous Goal Controller',
    goalNoSession: 'No valid session selected for autonomous goal control.',
    goalStatusRunning: 'Autonomous Running',
    goalStatusPaused: 'Paused',
    goalStatusBlocked: 'Blocked',
    goalStatusComplete: 'Achieved',
    goalStatusStandby: 'Standby',
    goalRoundsBadge: (s, m) => `Rounds ${s}/${m}`,
    goalMinutesBadge: (m) => `${m}m left`,
    goalClockExceeded: 'Clock Exceeded',
    goalObjectiveLabel: 'Autonomous Objective',
    goalObjectivePlaceholder: 'Describe the verifiable objective for autonomous continuation...',
    goalMaxRoundsLabel: 'Max Rounds (1-20)',
    goalMaxMinutesLabel: 'Max Wall-Clock (5-240 min)',
    goalConfirmStart: 'I confirm autonomous multi-round continuation within these bounds',
    goalStartBtn: 'Start Autonomous Goal',
    goalStopBtn: 'Stop Goal',
    goalNudgePlaceholder: 'Queue a mid-flight steering nudge (does not pollute chat history)...',
    goalNudgeSendBtn: 'Send Nudge',
    goalPendingNudgeLabel: 'Queued Mid-Flight Nudge',
    goalLastVerdictLabel: 'Latest Verdict',
    goalStartedToast: 'Autonomous goal controller started.',
    goalNudgedToast: 'Mid-flight nudge queued for the next turn.',
    goalStoppedToast: 'Autonomous goal controller stopped.',
    goalExpandAria: 'Expand autonomous goal bar',
    goalCollapseAria: 'Collapse autonomous goal bar',
    stepStatusLabel: {
      proposed: 'Proposed',
      approved: 'Approved',
      skipped: 'Skipped',
      in_progress: 'In Progress',
      completed: 'Completed',
      failed: 'Failed',
    },
    riskLabel: {
      read: 'Read',
      write: 'Write',
      high_risk: 'High Risk',
    },
    verdictLabel: {
      achieved: 'Achieved',
      continue: 'Continue',
      wait_user: 'Wait User',
      blocked: 'Blocked',
    },
    phaseLabel: {
      active: 'Active',
      paused: 'Paused',
      blocked: 'Blocked',
      complete: 'Complete',
    },
  },
};

function buildInitialDecisions(
  steps: readonly PlanChecklistStep[],
): Record<string, PlanStepDecisionAction> {
  const next: Record<string, PlanStepDecisionAction> = {};
  for (const step of steps) {
    next[step.id] = step.status === 'skipped' ? 'skip' : 'approve';
  }
  return next;
}

function verdictPillClass(verdict: GoalTurnVerdictKind): string {
  switch (verdict) {
    case 'achieved':
      return 'acf-pcm-pill acf-pcm-pill--success';
    case 'continue':
      return 'acf-pcm-pill acf-pcm-pill--info';
    case 'wait_user':
      return 'acf-pcm-pill acf-pcm-pill--warning';
    case 'blocked':
      return 'acf-pcm-pill acf-pcm-pill--danger';
  }
}

function riskPillClass(risk: PlanStepRiskTier): string {
  switch (risk) {
    case 'high_risk':
      return 'acf-pcm-pill acf-pcm-pill--danger';
    case 'write':
      return 'acf-pcm-pill acf-pcm-pill--warning';
    case 'read':
      return 'acf-pcm-pill acf-pcm-pill--info';
  }
}

export function PlanCrewChecklistDock({
  sessionId,
  cardId,
  baseAllowedTools,
  defaultObjective,
  disabled = false,
  refreshKey,
  defaultGoalBarExpanded = false,
  onChecklistApplied,
  onCrewDispatched,
  onGoalStatusChange,
}: PlanCrewChecklistDockProps) {
  const { i18n } = useTranslation();
  const lang: LocaleKey = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];

  const validCardId = isPlanCrewUuid(cardId) ? cardId.trim() : null;
  const validSessionId = isPlanCrewUuid(sessionId) ? sessionId.trim() : null;

  const checklistRace = useRaceGuard();
  const goalRace = useRaceGuard();
  const prevCardRef = useRef<string | null>(validCardId);
  const prevSessionRef = useRef<string | null>(validSessionId);

  // ── Checklist & Crew State ───────────────────────────────────────────────
  const [checklist, setChecklist] = useState<PlanChecklistResponse | null>(null);
  const [checklistCardId, setChecklistCardId] = useState<string | null>(null);
  const [checklistLoading, setChecklistLoading] = useState(false);
  const [checklistError, setChecklistError] = useState<string | null>(null);
  const [checklistTick, setChecklistTick] = useState(0);

  const [draftDecisions, setDraftDecisions] = useState<
    Record<string, PlanStepDecisionAction>
  >({});
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [editingStepIds, setEditingStepIds] = useState<Record<string, boolean>>({});
  const [crewExpandedSteps, setCrewExpandedSteps] = useState<Record<string, boolean>>({});
  const [showAllCrewFields, setShowAllCrewFields] = useState(false);
  const [crewDrafts, setCrewDrafts] = useState<Record<string, StepCrewDraft>>({});

  const [busyAction, setBusyAction] = useState<
    'apply' | 'dryRun' | 'dispatch' | 'goalStart' | 'goalNudge' | 'goalStop' | null
  >(null);
  const [dispatchResult, setDispatchResult] = useState<DispatchCrewResponse | null>(null);
  const [collisions, setCollisions] = useState<CrewWriteScopeCollision[]>([]);
  const [collisionMessage, setCollisionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ── Autonomous Goal Controller State ─────────────────────────────────────
  const [goalStatus, setGoalStatus] = useState<GoalControllerStatusResponse | null>(null);
  const [goalSessionId, setGoalSessionId] = useState<string | null>(null);
  const [goalLoading, setGoalLoading] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [goalBarExpanded, setGoalBarExpanded] = useState(defaultGoalBarExpanded);
  const [goalObjective, setGoalObjective] = useState(defaultObjective ?? '');
  const goalObjectiveDirtyRef = useRef(false);
  const [goalMaxRounds, setGoalMaxRounds] = useState<number>(GOAL_ROUNDS_DEFAULT);
  const [goalMaxMinutes, setGoalMaxMinutes] = useState<number>(GOAL_WALL_CLOCK_DEFAULT);
  const [goalStartConfirmed, setGoalStartConfirmed] = useState(true);
  const [nudgeText, setNudgeText] = useState('');

  // Sync default objective when user has not manually edited the input.
  useEffect(() => {
    if (defaultObjective && !goalObjectiveDirtyRef.current) {
      setGoalObjective(defaultObjective);
    }
  }, [defaultObjective]);

  // ── Stale-Card Safe Checklist Fetch ──────────────────────────────────────
  useEffect(() => {
    if (prevCardRef.current !== validCardId) {
      prevCardRef.current = validCardId;
      setChecklist(null);
      setChecklistCardId(null);
      setChecklistError(null);
      setDraftDecisions({});
      setDraftEdits({});
      setEditingStepIds({});
      setCrewExpandedSteps({});
      setCrewDrafts({});
      setDispatchResult(null);
      setCollisions([]);
      setCollisionMessage(null);
      setActionError(null);
    }

    if (!validCardId) {
      checklistRace.next();
      setChecklistLoading(false);
      return;
    }

    const seq = checklistRace.next();
    const controller = new AbortController();
    setChecklistLoading(true);
    setChecklistError(null);

    fetchPlanChecklist(validCardId, {
      signal: controller.signal,
      skipGlobalToast: true,
    })
      .then((res) => {
        if (!checklistRace.isLatest(seq)) return;
        setChecklist(res);
        setChecklistCardId(validCardId);
        setDraftDecisions(buildInitialDecisions(res.steps));
      })
      .catch((err: unknown) => {
        if (!checklistRace.isLatest(seq) || controller.signal.aborted || isCancel(err)) {
          return;
        }
        setChecklistError(getErrMsg(err, copy.checklistLoadError));
      })
      .finally(() => {
        if (checklistRace.isLatest(seq)) {
          setChecklistLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [validCardId, checklistTick, refreshKey, checklistRace, copy.checklistLoadError]);

  // ── Stale-Session Safe Goal Controller Status Fetch ──────────────────────
  useEffect(() => {
    if (prevSessionRef.current !== validSessionId) {
      prevSessionRef.current = validSessionId;
      goalObjectiveDirtyRef.current = false;
      setGoalStatus(null);
      setGoalSessionId(null);
      setGoalError(null);
      setNudgeText('');
      setGoalObjective(defaultObjective ?? '');
    }

    if (!validSessionId) {
      goalRace.next();
      setGoalLoading(false);
      return;
    }

    const seq = goalRace.next();
    const controller = new AbortController();
    setGoalLoading(true);
    setGoalError(null);

    fetchGoalControllerStatus(validSessionId, {
      signal: controller.signal,
      skipGlobalToast: true,
    })
      .then((res) => {
        if (!goalRace.isLatest(seq)) return;
        setGoalStatus(res);
        setGoalSessionId(validSessionId);
        if (res.objective && !goalObjectiveDirtyRef.current) {
          setGoalObjective(res.objective);
        }
      })
      .catch((err: unknown) => {
        if (!goalRace.isLatest(seq) || controller.signal.aborted || isCancel(err)) {
          return;
        }
        setGoalError(getErrMsg(err, copy.goalBarTitle));
      })
      .finally(() => {
        if (goalRace.isLatest(seq)) {
          setGoalLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [validSessionId, refreshKey, goalRace, defaultObjective, copy.goalBarTitle]);

  const activeChecklist =
    checklist && checklistCardId === validCardId ? checklist : null;
  const activeGoal =
    goalStatus && goalSessionId === validSessionId ? goalStatus : null;

  const isTerminalCard =
    activeChecklist != null &&
    (activeChecklist.cardStatus === 'exited' ||
      activeChecklist.cardStatus === 'rejected');
  const canMutateChecklist = Boolean(
    validCardId && activeChecklist && !disabled && !isTerminalCard,
  );

  // Baseline tools for real-time tightenedAllowedTools preview.
  const effectiveBaselineTools = useMemo(() => {
    if (baseAllowedTools && baseAllowedTools.length > 0) {
      return baseAllowedTools;
    }
    if (!activeChecklist) return undefined;
    const fromSteps: string[] = [];
    for (const step of activeChecklist.steps) {
      for (const tool of step.requiredTools ?? []) {
        fromSteps.push(tool);
      }
    }
    if (fromSteps.length > 0) {
      // Combine server tightened tools + any step tools so un-skipping restores them cleanly.
      return [...activeChecklist.tightenedAllowedTools, ...fromSteps];
    }
    return activeChecklist.tightenedAllowedTools;
  }, [activeChecklist, baseAllowedTools]);

  const toolDiff = useMemo(
    () =>
      activeChecklist
        ? computeLiveTightenedToolsDiff(
            activeChecklist.steps,
            draftDecisions,
            effectiveBaselineTools,
          )
        : null,
    [activeChecklist, draftDecisions, effectiveBaselineTools],
  );

  const collidingStepIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of collisions) {
      if (c.leftStepId) ids.add(c.leftStepId);
      if (c.rightStepId) ids.add(c.rightStepId);
    }
    return ids;
  }, [collisions]);

  // ── Handlers: Step Decisions ─────────────────────────────────────────────
  const setStepDecision = useCallback(
    (stepId: string, decision: PlanStepDecisionAction) => {
      setDraftDecisions((prev) => ({ ...prev, [stepId]: decision }));
      setActionError(null);
    },
    [],
  );

  const updateCrewDraft = useCallback(
    (stepId: string, patch: Partial<StepCrewDraft>) => {
      setCrewDrafts((prev) => {
        const current: StepCrewDraft = prev[stepId] ?? {
          assigneeEmployeeId: '',
          verifierEmployeeId: '',
          writeScopesText: '',
        };
        return {
          ...prev,
          [stepId]: { ...current, ...patch },
        };
      });
    },
    [],
  );

  const handleApplyChecklist = useCallback(async () => {
    if (!validCardId || !activeChecklist || !canMutateChecklist || !toolDiff) return;
    if (toolDiff.approvedCount === 0 || busyAction !== null) return;

    const targetCardId = validCardId;
    setBusyAction('apply');
    setActionError(null);

    try {
      const stepDecisions = activeChecklist.steps.map((step) => {
        const locked = isStartedStepStatus(step.status);
        const decision: PlanStepDecisionAction = locked
          ? 'approve'
          : (draftDecisions[step.id] ?? (step.status === 'skipped' ? 'skip' : 'approve'));
        const edited = draftEdits[step.id];
        return {
          stepId: step.id,
          decision,
          ...(edited !== undefined && edited !== step.detail
            ? { editedDetail: edited }
            : {}),
        };
      });

      const res = await applyPlanStepDecisions(
        targetCardId,
        { stepDecisions },
        { skipGlobalToast: true },
      );

      if (prevCardRef.current !== targetCardId) return;
      setChecklist(res);
      setChecklistCardId(targetCardId);
      setDraftDecisions(buildInitialDecisions(res.steps));
      setDraftEdits({});
      setEditingStepIds({});
      message.success(copy.applySuccess);
      onChecklistApplied?.(res);
    } catch (err: unknown) {
      if (prevCardRef.current !== targetCardId) return;
      setActionError(getErrMsg(err, copy.checklistLoadError));
    } finally {
      setBusyAction(null);
    }
  }, [
    validCardId,
    activeChecklist,
    canMutateChecklist,
    toolDiff,
    busyAction,
    draftDecisions,
    draftEdits,
    copy.applySuccess,
    copy.checklistLoadError,
    onChecklistApplied,
  ]);

  const buildCrewAssignments = useCallback((): CrewStepAssignmentInput[] => {
    if (!activeChecklist) return [];
    const list: CrewStepAssignmentInput[] = [];
    for (const step of activeChecklist.steps) {
      const decision =
        draftDecisions[step.id] ?? (step.status === 'skipped' ? 'skip' : 'approve');
      if (!isStartedStepStatus(step.status) && decision === 'skip') {
        continue;
      }
      const draft = crewDrafts[step.id];
      if (!draft) continue;
      const assigneeEmployeeId = draft.assigneeEmployeeId.trim();
      const verifierEmployeeId = draft.verifierEmployeeId.trim();
      const writeScopes = parseWriteScopesInput(draft.writeScopesText);
      if (!assigneeEmployeeId && !verifierEmployeeId && writeScopes.length === 0) {
        continue;
      }
      list.push({
        stepId: step.id,
        ...(assigneeEmployeeId ? { assigneeEmployeeId } : {}),
        ...(verifierEmployeeId ? { verifierEmployeeId } : {}),
        ...(writeScopes.length > 0 ? { writeScopes } : {}),
      });
    }
    return list;
  }, [activeChecklist, crewDrafts, draftDecisions]);

  const handleDispatchCrew = useCallback(
    async (dryRun: boolean) => {
      if (!validCardId || !activeChecklist || !canMutateChecklist || !toolDiff) return;
      if (toolDiff.approvedCount === 0 || busyAction !== null) return;

      const targetCardId = validCardId;
      setBusyAction(dryRun ? 'dryRun' : 'dispatch');
      setActionError(null);
      setCollisions([]);
      setCollisionMessage(null);

      try {
        const assignments = buildCrewAssignments();
        const res = await dispatchPlanCrew(
          targetCardId,
          {
            confirmed: !dryRun,
            dryRun,
            ...(assignments.length > 0 ? { assignments } : {}),
          },
          { skipGlobalToast: true },
        );

        if (prevCardRef.current !== targetCardId) return;
        setDispatchResult(res);
        if (res.hasCollisions && res.collisions.length > 0) {
          setCollisions(res.collisions);
          setCollisionMessage(copy.collisionAlertTitle);
        } else {
          setCollisions([]);
          if (!dryRun) {
            message.success(copy.dispatchSuccessTitle);
          }
          onCrewDispatched?.(res);
        }
      } catch (err: unknown) {
        if (prevCardRef.current !== targetCardId) return;
        const collisionPayload = extractCrewCollisionPayload(err);
        if (collisionPayload && collisionPayload.collisions.length > 0) {
          setCollisions(collisionPayload.collisions);
          setCollisionMessage(collisionPayload.message || copy.collisionAlertTitle);
          setDispatchResult(null);
        } else {
          setActionError(getErrMsg(err, copy.dispatchCrew));
        }
      } finally {
        setBusyAction(null);
      }
    },
    [
      validCardId,
      activeChecklist,
      canMutateChecklist,
      toolDiff,
      busyAction,
      buildCrewAssignments,
      copy.collisionAlertTitle,
      copy.dispatchSuccessTitle,
      copy.dispatchCrew,
      onCrewDispatched,
    ],
  );

  // ── Handlers: Autonomous Goal Controller ─────────────────────────────────
  const handleGoalStart = useCallback(async () => {
    if (!validSessionId || disabled || busyAction !== null) return;
    const objective = goalObjective.trim();
    if (!objective || !goalStartConfirmed) return;

    const targetSessionId = validSessionId;
    setBusyAction('goalStart');
    setGoalError(null);
    try {
      const res = await startGoalController(
        targetSessionId,
        {
          confirmed: true,
          objective,
          maxGoalRounds: goalMaxRounds,
          maxWallClockMinutes: goalMaxMinutes,
          resetRounds: activeGoal?.phase === 'complete',
        },
        { skipGlobalToast: true },
      );
      if (prevSessionRef.current !== targetSessionId) return;
      setGoalStatus(res);
      setGoalSessionId(targetSessionId);
      message.success(copy.goalStartedToast);
      onGoalStatusChange?.(res);
    } catch (err: unknown) {
      if (prevSessionRef.current !== targetSessionId) return;
      setGoalError(getErrMsg(err, copy.goalStartBtn));
    } finally {
      setBusyAction(null);
    }
  }, [
    validSessionId,
    disabled,
    busyAction,
    goalObjective,
    goalStartConfirmed,
    goalMaxRounds,
    goalMaxMinutes,
    activeGoal?.phase,
    copy.goalStartedToast,
    copy.goalStartBtn,
    onGoalStatusChange,
  ]);

  const handleGoalNudge = useCallback(async () => {
    if (!validSessionId || disabled || busyAction !== null) return;
    const trimmed = nudgeText.trim();
    if (!trimmed) return;

    const targetSessionId = validSessionId;
    setBusyAction('goalNudge');
    setGoalError(null);
    try {
      const res = await nudgeGoalController(
        targetSessionId,
        { nudge: trimmed },
        { skipGlobalToast: true },
      );
      if (prevSessionRef.current !== targetSessionId) return;
      setGoalStatus(res);
      setGoalSessionId(targetSessionId);
      setNudgeText('');
      message.success(copy.goalNudgedToast);
      onGoalStatusChange?.(res);
    } catch (err: unknown) {
      if (prevSessionRef.current !== targetSessionId) return;
      setGoalError(getErrMsg(err, copy.goalNudgeSendBtn));
    } finally {
      setBusyAction(null);
    }
  }, [
    validSessionId,
    disabled,
    busyAction,
    nudgeText,
    copy.goalNudgedToast,
    copy.goalNudgeSendBtn,
    onGoalStatusChange,
  ]);

  const handleGoalStop = useCallback(async () => {
    if (!validSessionId || disabled || busyAction !== null) return;

    const targetSessionId = validSessionId;
    setBusyAction('goalStop');
    setGoalError(null);
    try {
      const res = await stopGoalController(
        targetSessionId,
        { clearPendingNudge: false },
        { skipGlobalToast: true },
      );
      if (prevSessionRef.current !== targetSessionId) return;
      setGoalStatus(res);
      setGoalSessionId(targetSessionId);
      message.success(copy.goalStoppedToast);
      onGoalStatusChange?.(res);
    } catch (err: unknown) {
      if (prevSessionRef.current !== targetSessionId) return;
      setGoalError(getErrMsg(err, copy.goalStopBtn));
    } finally {
      setBusyAction(null);
    }
  }, [
    validSessionId,
    disabled,
    busyAction,
    copy.goalStoppedToast,
    copy.goalStopBtn,
    onGoalStatusChange,
  ]);

  const goalStatusSummary = useMemo(() => {
    if (!activeGoal || !activeGoal.exists) {
      return {
        label: copy.goalStatusStandby,
        dotClass: 'acf-goal-nudge-bar__dot',
        pillClass: 'acf-pcm-pill',
      };
    }
    if (activeGoal.isAutonomousRunning) {
      return {
        label: copy.goalStatusRunning,
        dotClass: 'acf-goal-nudge-bar__dot acf-goal-nudge-bar__dot--running',
        pillClass: 'acf-pcm-pill acf-pcm-pill--info',
      };
    }
    if (activeGoal.phase === 'complete') {
      return {
        label: copy.goalStatusComplete,
        dotClass: 'acf-goal-nudge-bar__dot acf-goal-nudge-bar__dot--complete',
        pillClass: 'acf-pcm-pill acf-pcm-pill--success',
      };
    }
    if (activeGoal.phase === 'blocked') {
      return {
        label: copy.goalStatusBlocked,
        dotClass: 'acf-goal-nudge-bar__dot acf-goal-nudge-bar__dot--blocked',
        pillClass: 'acf-pcm-pill acf-pcm-pill--danger',
      };
    }
    return {
      label: copy.goalStatusPaused,
      dotClass: 'acf-goal-nudge-bar__dot',
      pillClass: 'acf-pcm-pill acf-pcm-pill--warning',
    };
  }, [activeGoal, copy]);

  return (
    <section
      className="acf-plan-crew-dock"
      data-testid="plan-crew-checklist-dock"
      aria-label={copy.dockTitle}
    >
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <div className="acf-plan-crew-dock__header">
        <div className="acf-plan-crew-dock__title-group">
          <TeamOutlined aria-hidden="true" />
          <h3 className="acf-plan-crew-dock__title">{copy.dockTitle}</h3>
          {activeChecklist && toolDiff ? (
            <span
              className="acf-pcm-pill acf-pcm-pill--info"
              data-testid="plan-crew-counts-pill"
            >
              {copy.approvedSummary(
                toolDiff.approvedCount,
                toolDiff.skippedCount,
                activeChecklist.steps.length,
              )}
            </span>
          ) : null}
          {activeChecklist?.approvedStepsDigest ? (
            <span
              className="acf-pcm-pill acf-pcm-mono"
              title={activeChecklist.approvedStepsDigest}
              data-testid="plan-crew-digest-pill"
            >
              {copy.digestLabel} #{activeChecklist.approvedStepsDigest.slice(0, 8)}
            </span>
          ) : null}
        </div>

        <div className="acf-plan-crew-dock__meta-strip">
          {activeChecklist && activeChecklist.steps.length > 0 ? (
            <Button
              size="small"
              type="text"
              data-testid="plan-crew-toggle-all-fields"
              onClick={() => setShowAllCrewFields((prev) => !prev)}
            >
              {showAllCrewFields ? copy.crewRoutingHideAll : copy.crewRoutingShowAll}
            </Button>
          ) : null}
          {validCardId ? (
            <Button
              size="small"
              type="text"
              icon={<ReloadOutlined spin={checklistLoading} />}
              disabled={checklistLoading}
              data-testid="plan-crew-refresh-btn"
              onClick={() => setChecklistTick((n) => n + 1)}
            >
              {copy.refresh}
            </Button>
          ) : null}
        </div>
      </div>

      {/* ── Checklist Body ──────────────────────────────────────────────── */}
      {!validCardId ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.noCard}
          data-testid="plan-crew-no-card"
        />
      ) : checklistLoading && !activeChecklist ? (
        <Skeleton active paragraph={{ rows: 3 }} />
      ) : checklistError && !activeChecklist ? (
        <Alert
          type="error"
          showIcon
          title={copy.checklistLoadError}
          description={checklistError}
          action={
            <Button
              size="small"
              onClick={() => setChecklistTick((n) => n + 1)}
            >
              {copy.retry}
            </Button>
          }
        />
      ) : activeChecklist ? (
        <>
          {isTerminalCard ? (
            <Alert type="info" showIcon title={copy.terminalCardHint} />
          ) : null}

          {actionError ? (
            <Alert
              type="error"
              showIcon
              closable
              onClose={() => setActionError(null)}
              title={actionError}
              data-testid="plan-crew-action-error"
            />
          ) : null}

          {/* ── Real-Time Tightened Allowed Tools Diff Preview ──────────── */}
          {toolDiff ? (
            <div
              className="acf-plan-crew-dock__diff"
              data-testid="plan-crew-tools-diff"
            >
              <div className="acf-plan-crew-dock__diff-header">
                <span>{copy.diffTitle}</span>
                <div className="acf-plan-crew-dock__meta-strip">
                  <span
                    className="acf-pcm-pill acf-pcm-pill--success"
                    data-testid="plan-crew-tools-kept-count"
                  >
                    {copy.diffKept(toolDiff.tightenedTools.length)}
                  </span>
                  {toolDiff.removedTools.length > 0 ? (
                    <span
                      className="acf-pcm-pill acf-pcm-pill--danger"
                      data-testid="plan-crew-tools-removed-count"
                    >
                      {copy.diffRemoved(toolDiff.removedTools.length)}
                    </span>
                  ) : null}
                </div>
              </div>
              {toolDiff.baselineTools.length === 0 ? (
                <span className="acf-plan-crew-step__detail">{copy.diffEmpty}</span>
              ) : (
                <div className="acf-plan-crew-dock__diff-chips">
                  {toolDiff.tightenedTools.map((tool) => (
                    <span
                      key={`kept-${tool}`}
                      className="acf-pcm-tool-chip acf-pcm-tool-chip--kept"
                      data-testid={`tool-diff-kept-${tool}`}
                    >
                      + {tool}
                    </span>
                  ))}
                  {toolDiff.removedTools.map((tool) => (
                    <span
                      key={`removed-${tool}`}
                      className="acf-pcm-tool-chip acf-pcm-tool-chip--removed"
                      data-testid={`tool-diff-removed-${tool}`}
                    >
                      - {tool}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {toolDiff && toolDiff.approvedCount === 0 ? (
            <Alert
              type="warning"
              showIcon
              title={copy.zeroApprovedWarning}
              data-testid="plan-crew-zero-approved-warning"
            />
          ) : null}

          {/* ── Write-Scope Collision Alert (409 or Dry-Run) ────────────── */}
          {collisions.length > 0 ? (
            <Alert
              type="error"
              showIcon
              icon={<ExclamationCircleOutlined />}
              data-testid="plan-crew-collision-alert"
              title={collisionMessage || copy.collisionAlertTitle}
              description={
                <div className="acf-plan-crew-conflicts">
                  <span>{copy.collisionAlertHint}</span>
                  <ul className="acf-plan-crew-conflicts__list">
                    {collisions.map((collision, idx) => (
                      <li
                        key={`${collision.leftStepId}-${collision.rightStepId}-${idx}`}
                        className="acf-pcm-mono"
                      >
                        {copy.collisionRow(collision)}
                      </li>
                    ))}
                  </ul>
                </div>
              }
            />
          ) : null}

          {/* ── Dispatch / Dry-Run Success Summary ─────────────────────── */}
          {dispatchResult && !dispatchResult.hasCollisions ? (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircleOutlined />}
              closable
              onClose={() => setDispatchResult(null)}
              data-testid="plan-crew-dispatch-success"
              title={
                dispatchResult.dryRun
                  ? copy.dryRunCleanTitle
                  : copy.dispatchSuccessTitle
              }
              description={
                dispatchResult.dryRun
                  ? copy.dryRunCleanDesc(
                      dispatchResult.waves.length,
                      dispatchResult.steps.length,
                    )
                  : copy.dispatchSuccessDesc(
                      dispatchResult.waves.length,
                      dispatchResult.materializedCount,
                    )
              }
            />
          ) : null}

          {/* ── Step Checklist Rows ─────────────────────────────────────── */}
          <ul className="acf-plan-crew-dock__steps">
            {activeChecklist.steps.map((step) => {
              const locked = isStartedStepStatus(step.status);
              const decision: PlanStepDecisionAction = locked
                ? 'approve'
                : (draftDecisions[step.id] ??
                    (step.status === 'skipped' ? 'skip' : 'approve'));
              const isSkipped = decision === 'skip';
              const isConflicting = collidingStepIds.has(step.id);
              const crewExpanded = showAllCrewFields || Boolean(crewExpandedSteps[step.id]);
              const isEditing = Boolean(editingStepIds[step.id]);
              const draft = crewDrafts[step.id] ?? {
                assigneeEmployeeId: '',
                verifierEmployeeId: '',
                writeScopesText: '',
              };

              return (
                <li
                  key={step.id}
                  data-testid={`plan-crew-step-${step.id}`}
                  className={[
                    'acf-plan-crew-step',
                    isSkipped ? 'acf-plan-crew-step--skipped' : '',
                    isConflicting ? 'acf-plan-crew-step--conflict' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <div className="acf-plan-crew-step__top">
                    <div className="acf-plan-crew-step__lead">
                      <div className="acf-plan-crew-step__title-wrap">
                        <div className="acf-plan-crew-step__title-row">
                          <span className="acf-pcm-pill acf-pcm-mono">
                            {step.id}
                          </span>
                          <span className="acf-plan-crew-step__title">
                            {step.title}
                          </span>
                          <span className="acf-pcm-pill">
                            {copy.stepStatusLabel[step.status]}
                          </span>
                          {step.riskTier ? (
                            <span className={riskPillClass(step.riskTier)}>
                              {copy.riskLabel[step.riskTier]}
                            </span>
                          ) : null}
                          {step.updatedAt ? (
                            <span className="acf-plan-crew-step__detail">
                              {formatShortTime(step.updatedAt)}
                            </span>
                          ) : null}
                        </div>

                        {step.detail ? (
                          <div className="acf-plan-crew-step__detail">
                            {draftEdits[step.id] ?? step.detail}
                          </div>
                        ) : null}

                        {step.requiredTools && step.requiredTools.length > 0 ? (
                          <div className="acf-plan-crew-dock__diff-chips">
                            {step.requiredTools.map((tool) => (
                              <span
                                key={`${step.id}-tool-${tool}`}
                                className={[
                                  'acf-pcm-tool-chip',
                                  isSkipped ? 'acf-pcm-tool-chip--removed' : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                              >
                                {tool}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="acf-plan-crew-step__controls">
                      <Tooltip title={locked ? copy.stepLockedHint : undefined}>
                        <Checkbox
                          checked={!isSkipped}
                          disabled={!canMutateChecklist || locked}
                          data-testid={`plan-step-approve-${step.id}`}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setStepDecision(step.id, 'approve');
                            } else if (!locked) {
                              setStepDecision(step.id, 'skip');
                            }
                          }}
                        >
                          {copy.stepApprove}
                        </Checkbox>
                      </Tooltip>

                      <Tooltip title={locked ? copy.stepLockedHint : undefined}>
                        <Checkbox
                          checked={isSkipped}
                          disabled={!canMutateChecklist || locked}
                          data-testid={`plan-step-skip-${step.id}`}
                          onChange={(e) => {
                            if (e.target.checked && !locked) {
                              setStepDecision(step.id, 'skip');
                            } else {
                              setStepDecision(step.id, 'approve');
                            }
                          }}
                        >
                          {copy.stepSkip}
                        </Checkbox>
                      </Tooltip>

                      {canMutateChecklist ? (
                        <Button
                          size="small"
                          type="text"
                          icon={<EditOutlined aria-hidden="true" />}
                          aria-label={copy.editDetail}
                          data-testid={`plan-step-edit-toggle-${step.id}`}
                          onClick={() => {
                            setEditingStepIds((prev) => ({
                              ...prev,
                              [step.id]: !prev[step.id],
                            }));
                            if (draftEdits[step.id] === undefined) {
                              setDraftEdits((prev) => ({
                                ...prev,
                                [step.id]: step.detail,
                              }));
                            }
                          }}
                        />
                      ) : null}

                      <Button
                        size="small"
                        type={crewExpanded ? 'default' : 'text'}
                        disabled={isSkipped}
                        data-testid={`plan-step-crew-toggle-${step.id}`}
                        onClick={() =>
                          setCrewExpandedSteps((prev) => ({
                            ...prev,
                            [step.id]: !prev[step.id],
                          }))
                        }
                      >
                        {copy.crewRoutingToggle}
                      </Button>
                    </div>
                  </div>

                  {isEditing ? (
                    <Input.TextArea
                      autoSize={{ minRows: 2, maxRows: 4 }}
                      maxLength={2000}
                      value={draftEdits[step.id] ?? step.detail}
                      placeholder={copy.editDetailPlaceholder}
                      data-testid={`plan-step-edit-input-${step.id}`}
                      onChange={(e) =>
                        setDraftEdits((prev) => ({
                          ...prev,
                          [step.id]: e.target.value,
                        }))
                      }
                    />
                  ) : null}

                  {crewExpanded && !isSkipped ? (
                    <div
                      className="acf-plan-crew-step__crew-grid"
                      data-testid={`plan-step-crew-fields-${step.id}`}
                    >
                      <label className="acf-plan-crew-step__field">
                        <span className="acf-plan-crew-step__field-label">
                          {copy.assigneeLabel}
                        </span>
                        <Input
                          size="small"
                          maxLength={128}
                          disabled={!canMutateChecklist}
                          value={draft.assigneeEmployeeId}
                          placeholder={copy.assigneePlaceholder}
                          data-testid={`plan-step-assignee-${step.id}`}
                          onChange={(e) =>
                            updateCrewDraft(step.id, {
                              assigneeEmployeeId: e.target.value,
                            })
                          }
                        />
                      </label>

                      <label className="acf-plan-crew-step__field">
                        <span className="acf-plan-crew-step__field-label">
                          {copy.verifierLabel}
                        </span>
                        <Input
                          size="small"
                          maxLength={128}
                          disabled={!canMutateChecklist}
                          value={draft.verifierEmployeeId}
                          placeholder={copy.verifierPlaceholder}
                          data-testid={`plan-step-verifier-${step.id}`}
                          onChange={(e) =>
                            updateCrewDraft(step.id, {
                              verifierEmployeeId: e.target.value,
                            })
                          }
                        />
                      </label>

                      <label className="acf-plan-crew-step__field">
                        <span className="acf-plan-crew-step__field-label">
                          {copy.writeScopesLabel}
                        </span>
                        <Input
                          size="small"
                          disabled={!canMutateChecklist}
                          value={draft.writeScopesText}
                          placeholder={copy.writeScopesPlaceholder}
                          data-testid={`plan-step-writescopes-${step.id}`}
                          onChange={(e) =>
                            updateCrewDraft(step.id, {
                              writeScopesText: e.target.value,
                            })
                          }
                        />
                      </label>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {/* ── Footer Primary Actions ──────────────────────────────────── */}
          <div className="acf-plan-crew-dock__footer">
            <span className="acf-plan-crew-step__detail">
              {toolDiff
                ? copy.approvedSummary(
                    toolDiff.approvedCount,
                    toolDiff.skippedCount,
                    activeChecklist.steps.length,
                  )
                : null}
            </span>
            <div className="acf-plan-crew-dock__footer-actions">
              <Button
                size="small"
                loading={busyAction === 'apply'}
                disabled={
                  !canMutateChecklist ||
                  !toolDiff ||
                  toolDiff.approvedCount === 0 ||
                  busyAction !== null
                }
                data-testid="plan-crew-apply-checklist-btn"
                onClick={() => void handleApplyChecklist()}
              >
                {copy.applyChecklist}
              </Button>
              <Button
                size="small"
                loading={busyAction === 'dryRun'}
                disabled={
                  !canMutateChecklist ||
                  !toolDiff ||
                  toolDiff.approvedCount === 0 ||
                  busyAction !== null
                }
                data-testid="plan-crew-dry-run-btn"
                onClick={() => void handleDispatchCrew(true)}
              >
                {copy.dryRunCrew}
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<ThunderboltOutlined aria-hidden="true" />}
                loading={busyAction === 'dispatch'}
                disabled={
                  !canMutateChecklist ||
                  !toolDiff ||
                  toolDiff.approvedCount === 0 ||
                  busyAction !== null
                }
                data-testid="plan-crew-dispatch-btn"
                onClick={() => void handleDispatchCrew(false)}
              >
                {copy.dispatchCrew}
              </Button>
            </div>
          </div>
        </>
      ) : null}

      {/* ── Collapsible Sticky Autonomous Goal Nudge Bar (BE-4) ─────────── */}
      <div
        className={[
          'acf-goal-nudge-bar',
          activeGoal?.isAutonomousRunning ? 'acf-goal-nudge-bar--running' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-testid="autonomous-goal-nudge-bar"
      >
        <div className="acf-goal-nudge-bar__header">
          <button
            type="button"
            className="acf-goal-nudge-bar__toggle"
            aria-expanded={goalBarExpanded}
            aria-label={
              goalBarExpanded ? copy.goalCollapseAria : copy.goalExpandAria
            }
            data-testid="goal-nudge-bar-toggle"
            onClick={() => setGoalBarExpanded((prev) => !prev)}
          >
            <span className={goalStatusSummary.dotClass} aria-hidden="true" />
            <span>{copy.goalBarTitle}</span>
            <span className={goalStatusSummary.pillClass} data-testid="goal-status-pill">
              {goalStatusSummary.label}
            </span>
            {goalBarExpanded ? (
              <UpOutlined aria-hidden="true" />
            ) : (
              <DownOutlined aria-hidden="true" />
            )}
          </button>

          <div className="acf-plan-crew-dock__meta-strip">
            {activeGoal?.exists ? (
              <>
                <span className="acf-pcm-pill" data-testid="goal-rounds-pill">
                  {copy.goalRoundsBadge(
                    activeGoal.roundsStarted,
                    activeGoal.maxGoalRounds,
                  )}
                </span>
                {activeGoal.wallClockExceeded ? (
                  <span className="acf-pcm-pill acf-pcm-pill--danger">
                    {copy.goalClockExceeded}
                  </span>
                ) : activeGoal.remainingMinutes != null ? (
                  <span className="acf-pcm-pill" data-testid="goal-minutes-pill">
                    {copy.goalMinutesBadge(activeGoal.remainingMinutes)}
                  </span>
                ) : null}
                {activeGoal.lastVerdict ? (
                  <span
                    className={verdictPillClass(activeGoal.lastVerdict.verdict)}
                    data-testid="goal-verdict-pill"
                  >
                    {copy.verdictLabel[activeGoal.lastVerdict.verdict]}
                  </span>
                ) : null}
              </>
            ) : null}
            {activeGoal?.isAutonomousRunning ? (
              <Button
                size="small"
                danger
                icon={<PauseCircleOutlined aria-hidden="true" />}
                loading={busyAction === 'goalStop'}
                disabled={disabled || busyAction !== null}
                data-testid="goal-quick-stop-btn"
                onClick={() => void handleGoalStop()}
              >
                {copy.goalStopBtn}
              </Button>
            ) : null}
          </div>
        </div>

        {goalBarExpanded ? (
          <div className="acf-goal-nudge-bar__body" data-testid="goal-nudge-bar-body">
            {!validSessionId ? (
              <span className="acf-plan-crew-step__detail">{copy.goalNoSession}</span>
            ) : goalLoading && !activeGoal ? (
              <Skeleton active paragraph={{ rows: 1 }} />
            ) : (
              <>
                {goalError ? (
                  <Alert
                    type="error"
                    showIcon
                    closable
                    onClose={() => setGoalError(null)}
                    title={goalError}
                    data-testid="goal-controller-error"
                  />
                ) : null}

                {activeGoal?.pendingNudge ? (
                  <div
                    className="acf-goal-nudge-bar__pending"
                    data-testid="goal-pending-nudge"
                  >
                    <strong>{copy.goalPendingNudgeLabel}: </strong>
                    {activeGoal.pendingNudge}
                  </div>
                ) : null}

                {activeGoal?.lastVerdict ? (
                  <div className="acf-plan-crew-step__detail" data-testid="goal-last-verdict">
                    <strong>{copy.goalLastVerdictLabel}: </strong>
                    {activeGoal.lastVerdict.summary ||
                      copy.verdictLabel[activeGoal.lastVerdict.verdict]}
                    {activeGoal.lastVerdict.evaluatedAt
                      ? ` (${formatRelativeTime(activeGoal.lastVerdict.evaluatedAt)})`
                      : ''}
                  </div>
                ) : null}

                {/* Mid-Flight Nudge Input (available whenever a goal row exists) */}
                {activeGoal?.exists ? (
                  <div className="acf-goal-nudge-bar__input-row">
                    <Input
                      size="small"
                      maxLength={GOAL_NUDGE_MAX_LEN}
                      disabled={disabled || busyAction !== null}
                      value={nudgeText}
                      placeholder={copy.goalNudgePlaceholder}
                      data-testid="goal-nudge-input"
                      onChange={(e) => setNudgeText(e.target.value)}
                      onPressEnter={() => {
                        if (nudgeText.trim()) {
                          void handleGoalNudge();
                        }
                      }}
                    />
                    <Button
                      size="small"
                      type="primary"
                      icon={<SendOutlined aria-hidden="true" />}
                      loading={busyAction === 'goalNudge'}
                      disabled={
                        disabled || !nudgeText.trim() || busyAction !== null
                      }
                      data-testid="goal-nudge-send-btn"
                      onClick={() => void handleGoalNudge()}
                    >
                      {copy.goalNudgeSendBtn}
                    </Button>
                  </div>
                ) : null}

                {/* Start / Arm Autonomous Goal Form when not currently running */}
                {!activeGoal?.isAutonomousRunning ? (
                  <>
                    <label className="acf-plan-crew-step__field">
                      <span className="acf-plan-crew-step__field-label">
                        {copy.goalObjectiveLabel}
                      </span>
                      <Input
                        size="small"
                        disabled={disabled || busyAction !== null}
                        value={goalObjective}
                        placeholder={copy.goalObjectivePlaceholder}
                        data-testid="goal-objective-input"
                        onChange={(e) => {
                          goalObjectiveDirtyRef.current = true;
                          setGoalObjective(e.target.value);
                        }}
                      />
                    </label>

                    <div className="acf-goal-nudge-bar__start-grid">
                      <label className="acf-plan-crew-step__field">
                        <span className="acf-plan-crew-step__field-label">
                          {copy.goalMaxRoundsLabel}
                        </span>
                        <InputNumber
                          size="small"
                          min={GOAL_ROUNDS_MIN}
                          max={GOAL_ROUNDS_MAX}
                          disabled={disabled || busyAction !== null}
                          value={goalMaxRounds}
                          data-testid="goal-max-rounds-input"
                          onChange={(val) => {
                            if (typeof val === 'number' && Number.isFinite(val)) {
                              setGoalMaxRounds(val);
                            }
                          }}
                        />
                      </label>
                      <label className="acf-plan-crew-step__field">
                        <span className="acf-plan-crew-step__field-label">
                          {copy.goalMaxMinutesLabel}
                        </span>
                        <InputNumber
                          size="small"
                          min={GOAL_WALL_CLOCK_MIN}
                          max={GOAL_WALL_CLOCK_MAX}
                          disabled={disabled || busyAction !== null}
                          value={goalMaxMinutes}
                          data-testid="goal-max-minutes-input"
                          onChange={(val) => {
                            if (typeof val === 'number' && Number.isFinite(val)) {
                              setGoalMaxMinutes(val);
                            }
                          }}
                        />
                      </label>
                    </div>

                    <div className="acf-goal-nudge-bar__row">
                      <Checkbox
                        checked={goalStartConfirmed}
                        disabled={disabled || busyAction !== null}
                        data-testid="goal-start-confirm-checkbox"
                        onChange={(e) => setGoalStartConfirmed(e.target.checked)}
                      >
                        {copy.goalConfirmStart}
                      </Checkbox>
                      <Button
                        size="small"
                        type="primary"
                        icon={<PlayCircleOutlined aria-hidden="true" />}
                        loading={busyAction === 'goalStart'}
                        disabled={
                          disabled ||
                          !goalObjective.trim() ||
                          !goalStartConfirmed ||
                          busyAction !== null
                        }
                        data-testid="goal-start-btn"
                        onClick={() => void handleGoalStart()}
                      >
                        {copy.goalStartBtn}
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="acf-goal-nudge-bar__row">
                    <Button
                      size="small"
                      danger
                      icon={<PauseCircleOutlined aria-hidden="true" />}
                      loading={busyAction === 'goalStop'}
                      disabled={disabled || busyAction !== null}
                      data-testid="goal-nudge-stop-btn"
                      onClick={() => void handleGoalStop()}
                    >
                      {copy.goalStopBtn}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export default PlanCrewChecklistDock;
