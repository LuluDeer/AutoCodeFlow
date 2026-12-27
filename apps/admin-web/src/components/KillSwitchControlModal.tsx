// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1313 > 900、KillSwitchControlModal@L363 函数体 1020 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  GlobalOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  PoweroffOutlined,
  ProjectOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  theme,
} from 'antd';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  KILL_SWITCH_REASON_MAX_LENGTH,
  KILL_SWITCH_SCOPE_ID_MAX_LENGTH,
  deriveActiveSnapshotFromState,
  dispatchKillSwitchRefresh,
  getKillSwitchState,
  resumeKillSwitch,
  setKillSwitch,
  type KillSwitchActiveSnapshotDto,
  type KillSwitchProjectState,
  type KillSwitchScope,
  type KillSwitchStateDto,
  type KillSwitchStateEntry,
} from '../api/killSwitch';
import { projectsApi, type ProjectViewRow } from '../api/projects';
import { useIsMobile } from '../hooks/useIsMobile';
import { getErrMsg, showApiError } from '../utils/error';
import { formatDateTime } from '../utils/timeFormat';
import { message } from '../utils/toast';

const { Text, Paragraph } = Typography;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const record = err as { name?: unknown; code?: unknown };
  return (
    record.name === 'AbortError' ||
    record.name === 'CanceledError' ||
    record.code === 'ERR_CANCELED'
  );
}

export interface KillSwitchControlModalProps {
  open: boolean;
  onClose: () => void;
  snapshot: KillSwitchActiveSnapshotDto | null;
  isAdmin: boolean;
  authToken: string | null;
  externalRefreshTick: number;
  onSnapshotSynced: (next: KillSwitchActiveSnapshotDto) => void;
  onProjectNamesLoaded: (nameMap: Record<string, string>) => void;
}

/* ── 内置双语词表（不改全局 locales，随 i18n.language 实时自适应） ────────── */

interface KillSwitchModalTexts {
  modalTitleAdmin: string;
  modalTitleUser: string;
  badgeActive: string;
  badgeNormal: string;
  lastChecked: (time: string) => string;
  refresh: string;
  retry: string;
  loadDetailFailedTitle: string;
  close: string;
  cancel: string;
  statusGlobalTitle: string;
  statusGlobalDesc: string;
  statusProjectsTitle: (count: number) => string;
  statusProjectsDesc: string;
  statusNormalTitle: string;
  statusNormalDesc: string;
  userReadOnlyNotice: string;
  activeListTitle: (count: number) => string;
  activeListEmpty: string;
  scopeGlobalTag: string;
  scopeProjectTag: string;
  scopeGlobalTarget: string;
  reasonLabel: string;
  operatorLabel: string;
  updatedAtLabel: string;
  noReasonFallback: string;
  unknownOperator: string;
  resumeButton: string;
  resumeConfirmTitleGlobal: string;
  resumeConfirmTitleProject: (target: string) => string;
  resumeReasonLabel: string;
  resumeReasonPlaceholder: string;
  resumeConfirmOk: string;
  defaultResumeReason: string;
  resumeSuccessGlobal: string;
  resumeSuccessProject: (target: string) => string;
  resumeFailed: string;
  triggerSectionTitle: string;
  modeGlobal: string;
  modeProject: string;
  globalImpactWarning: string;
  globalAlreadyPausedHint: string;
  projectSelectLabel: string;
  projectSelectPlaceholder: string;
  projectManualPlaceholder: string;
  projectSwitchToManual: string;
  projectSwitchToSelect: string;
  projectAlreadyPausedTag: string;
  projectLoadingPlaceholder: string;
  triggerReasonLabel: string;
  triggerReasonPlaceholderGlobal: string;
  triggerReasonPlaceholderProject: string;
  quickReasonsLabel: string;
  quickReasons: readonly string[];
  validationProjectRequired: string;
  validationProjectInvalid: string;
  validationReasonRequired: string;
  triggerButtonGlobal: string;
  triggerButtonProject: string;
  confirmModalTitleGlobal: string;
  confirmModalTitleProject: string;
  confirmModalWarningGlobal: string;
  confirmModalWarningProject: string;
  confirmModalTargetLabel: string;
  confirmModalReasonLabel: string;
  confirmModalOkGlobal: string;
  confirmModalOkProject: string;
  pauseSuccessGlobal: string;
  pauseSuccessProject: (target: string) => string;
  pauseFailed: string;
  resumedHistoryToggle: (count: number) => string;
  resumedHistoryBadge: string;
}

const ZH_MODAL_TEXTS: KillSwitchModalTexts = {
  modalTitleAdmin: '紧急停机闸控制台',
  modalTitleUser: '紧急停机态势',
  badgeActive: '停机生效中',
  badgeNormal: '运行正常',
  lastChecked: (time) => `最近同步：${time}`,
  refresh: '刷新状态',
  retry: '重试',
  loadDetailFailedTitle: '拉取完整停机闸状态失败，当前展示最近一次已知快照',
  close: '关闭',
  cancel: '取消',
  statusGlobalTitle: '全局紧急停机已生效',
  statusGlobalDesc: '当前已阻断全部项目的 Agent 触发、执行与子代理派发，所有新请求均会立即熔断。',
  statusProjectsTitle: (count) => `当前有 ${count} 个项目处于紧急停机状态`,
  statusProjectsDesc: '全局通道保持运行，仅下方列出的受影响项目已熔断阻断 Agent 执行与触发。',
  statusNormalTitle: '系统运行正常',
  statusNormalDesc: '当前没有任何生效中的紧急停机闸，全局及各项目 Agent 通道均正常放行。',
  userReadOnlyNotice: '紧急停机闸仅系统管理员可拉闸或恢复。如需恢复业务运行，请联系值班管理员。',
  activeListTitle: (count) => `当前生效的停机闸（${count}）`,
  activeListEmpty: '当前无生效中的停机闸',
  scopeGlobalTag: '全局',
  scopeProjectTag: '项目',
  scopeGlobalTarget: '全局范围（所有项目）',
  reasonLabel: '停机原因',
  operatorLabel: '操作人',
  updatedAtLabel: '生效时间',
  noReasonFallback: '未填写原因',
  unknownOperator: '未知操作者',
  resumeButton: '恢复运行',
  resumeConfirmTitleGlobal: '确认恢复全局 Agent 运行？',
  resumeConfirmTitleProject: (target) => `确认恢复项目「${target}」运行？`,
  resumeReasonLabel: '恢复原因（写入审计日志）',
  resumeReasonPlaceholder: '填写恢复说明，例如：故障已定位并恢复',
  resumeConfirmOk: '确认恢复',
  defaultResumeReason: '手动恢复',
  resumeSuccessGlobal: '已解除全局紧急停机，系统恢复运行',
  resumeSuccessProject: (target) => `已解除项目「${target}」的紧急停机`,
  resumeFailed: '恢复运行失败',
  triggerSectionTitle: '紧急拉闸控制',
  modeGlobal: '全局急停',
  modeProject: '按项目急停',
  globalImpactWarning:
    '拉下全局急停闸后，将立即阻断全部项目的 Agent 触发、新会话执行与子代理派发，操作会强制写入审计日志。',
  globalAlreadyPausedHint: '全局急停闸当前已处于生效状态；再次提交将更新拉闸原因与操作记录。',
  projectSelectLabel: '目标项目',
  projectSelectPlaceholder: '搜索并选择需要紧急停机的项目',
  projectManualPlaceholder: '输入项目 ID（scopeId，最长 128 字符）',
  projectSwitchToManual: '手动输入项目 ID',
  projectSwitchToSelect: '从项目列表选择',
  projectAlreadyPausedTag: '已急停',
  projectLoadingPlaceholder: '正在加载项目列表…',
  triggerReasonLabel: '停机原因（必填）',
  triggerReasonPlaceholderGlobal: '请说明全局紧急停机的原因，例如：事故应急止血 / 费用异常（最多 500 字）',
  triggerReasonPlaceholderProject: '请说明暂停该项目的具体原因（最多 500 字）',
  quickReasonsLabel: '快捷原因：',
  quickReasons: ['事故应急止血', '模型调用或费用异常', '变更回滚维护窗口', '安全策略核查'],
  validationProjectRequired: '请选择或输入需要急停的目标项目',
  validationProjectInvalid: '项目标识格式无效（不能超过 128 字符或包含控制字符）',
  validationReasonRequired: '必须填写停机原因，以便团队知晓并留存审计记录',
  triggerButtonGlobal: '一键全局急停…',
  triggerButtonProject: '暂停所选项目…',
  confirmModalTitleGlobal: '二次确认：立即启用全局紧急停机？',
  confirmModalTitleProject: '确认暂停目标项目的 Agent 运行？',
  confirmModalWarningGlobal:
    '此操作将立即影响整个控制台下的全部项目，所有 Agent 触发器、运行时执行与子代理任务将被硬熔断，直到管理员手动恢复。',
  confirmModalWarningProject: '确认后将立即熔断该项目下的 Agent 运行与触发，其他项目不受影响。',
  confirmModalTargetLabel: '影响范围',
  confirmModalReasonLabel: '公示与审计原因',
  confirmModalOkGlobal: '确认立即全局急停',
  confirmModalOkProject: '确认立即暂停项目',
  pauseSuccessGlobal: '全局紧急停机闸已生效',
  pauseSuccessProject: (target) => `项目「${target}」紧急停机闸已生效`,
  pauseFailed: '触发紧急停机失败',
  resumedHistoryToggle: (count) => `最近已恢复记录（${count}）`,
  resumedHistoryBadge: '已恢复',
};

const EN_MODAL_TEXTS: KillSwitchModalTexts = {
  modalTitleAdmin: 'Emergency Kill-Switch Console',
  modalTitleUser: 'Emergency Kill-Switch Status',
  badgeActive: 'ACTIVE',
  badgeNormal: 'NORMAL',
  lastChecked: (time) => `Last synced: ${time}`,
  refresh: 'Refresh',
  retry: 'Retry',
  loadDetailFailedTitle: 'Failed to load full kill-switch state; showing last known snapshot',
  close: 'Close',
  cancel: 'Cancel',
  statusGlobalTitle: 'Global Emergency Kill-Switch Is Active',
  statusGlobalDesc:
    'All Agent triggers, executions, and sub-agent dispatches across every project are immediately circuit-broken.',
  statusProjectsTitle: (count) =>
    count === 1
      ? '1 Project Is Currently Halted'
      : `${count} Projects Are Currently Halted`,
  statusProjectsDesc:
    'Global execution remains enabled, while Agent execution and triggers for the affected projects below are halted.',
  statusNormalTitle: 'All Systems Operational',
  statusNormalDesc:
    'No emergency kill-switches are active. Global and project Agent runtimes are operating normally.',
  userReadOnlyNotice:
    'Only system administrators can activate or resume kill-switches. Contact an administrator if execution needs to resume.',
  activeListTitle: (count) => `Active Kill-Switches (${count})`,
  activeListEmpty: 'No active kill-switches',
  scopeGlobalTag: 'Global',
  scopeProjectTag: 'Project',
  scopeGlobalTarget: 'Global (All Projects)',
  reasonLabel: 'Reason',
  operatorLabel: 'By',
  updatedAtLabel: 'Updated',
  noReasonFallback: 'No reason provided',
  unknownOperator: 'Unknown',
  resumeButton: 'Resume',
  resumeConfirmTitleGlobal: 'Resume global Agent execution?',
  resumeConfirmTitleProject: (target) => `Resume project "${target}"?`,
  resumeReasonLabel: 'Resume reason (recorded in audit log)',
  resumeReasonPlaceholder: 'Explain why execution is resuming, e.g. Incident resolved',
  resumeConfirmOk: 'Confirm Resume',
  defaultResumeReason: 'Manual resume',
  resumeSuccessGlobal: 'Global kill-switch cleared; execution resumed',
  resumeSuccessProject: (target) => `Kill-switch cleared for project "${target}"`,
  resumeFailed: 'Failed to resume kill-switch',
  triggerSectionTitle: 'Activate Emergency Kill-Switch',
  modeGlobal: 'Global Stop',
  modeProject: 'Project Stop',
  globalImpactWarning:
    'Activating the global kill-switch immediately halts Agent triggers, runs, and sub-agent dispatches across all projects and logs an audit entry.',
  globalAlreadyPausedHint:
    'The global kill-switch is already active. Submitting again will update the recorded reason and timestamp.',
  projectSelectLabel: 'Target Project',
  projectSelectPlaceholder: 'Search and select a project to halt',
  projectManualPlaceholder: 'Enter project ID (scopeId, max 128 chars)',
  projectSwitchToManual: 'Enter project ID manually',
  projectSwitchToSelect: 'Choose from project list',
  projectAlreadyPausedTag: 'Halted',
  projectLoadingPlaceholder: 'Loading projects…',
  triggerReasonLabel: 'Reason (required)',
  triggerReasonPlaceholderGlobal:
    'Describe why the global kill-switch is being activated (max 500 chars)',
  triggerReasonPlaceholderProject:
    'Describe why this project is being halted (max 500 chars)',
  quickReasonsLabel: 'Quick presets:',
  quickReasons: [
    'Incident containment',
    'Abnormal model spend',
    'Rollback / maintenance window',
    'Security investigation',
  ],
  validationProjectRequired: 'Please select or enter a target project ID',
  validationProjectInvalid: 'Invalid project ID (max 128 chars, no control characters)',
  validationReasonRequired: 'A reason is required for visibility and audit logging',
  triggerButtonGlobal: 'Activate Global Kill-Switch…',
  triggerButtonProject: 'Halt Selected Project…',
  confirmModalTitleGlobal: 'Confirm Global Emergency Stop',
  confirmModalTitleProject: 'Confirm Project Emergency Stop',
  confirmModalWarningGlobal:
    'This immediately blocks all Agent triggers, executions, and sub-agent runs across every project until an administrator manually resumes.',
  confirmModalWarningProject:
    'This immediately blocks Agent triggers and executions for the selected project only. Other projects remain unaffected.',
  confirmModalTargetLabel: 'Impact Scope',
  confirmModalReasonLabel: 'Public & Audit Reason',
  confirmModalOkGlobal: 'Confirm Global Stop',
  confirmModalOkProject: 'Confirm Project Halt',
  pauseSuccessGlobal: 'Global emergency kill-switch activated',
  pauseSuccessProject: (target) => `Emergency kill-switch activated for "${target}"`,
  pauseFailed: 'Failed to activate kill-switch',
  resumedHistoryToggle: (count) => `Recently Resumed (${count})`,
  resumedHistoryBadge: 'Resumed',
};

function useKillSwitchModalTexts(): KillSwitchModalTexts {
  const { i18n } = useTranslation();
  const lang = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  return lang.startsWith('zh') ? ZH_MODAL_TEXTS : EN_MODAL_TEXTS;
}

interface ActiveSwitchRow {
  rowKey: string;
  scope: KillSwitchScope;
  scopeId?: string;
  entry: KillSwitchStateEntry;
}

interface PendingConfirmAction {
  scope: KillSwitchScope;
  scopeId?: string;
  targetLabel: string;
  reason: string;
}

export function KillSwitchControlModal({
  open,
  onClose,
  snapshot,
  isAdmin,
  authToken,
  externalRefreshTick,
  onSnapshotSynced,
  onProjectNamesLoaded,
}: KillSwitchControlModalProps) {
  const { token } = theme.useToken();
  const texts = useKillSwitchModalTexts();
  const isMobile = useIsMobile();

  const [fullState, setFullState] = useState<KillSwitchStateDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectViewRow[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsLoaded, setProjectsLoaded] = useState(false);

  // 拉闸表单状态（仅管理员可见）
  const [triggerScope, setTriggerScope] = useState<KillSwitchScope>('global');
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [manualProjectMode, setManualProjectMode] = useState(false);
  const [manualProjectId, setManualProjectId] = useState('');
  const [triggerReason, setTriggerReason] = useState('');
  const [formValidationError, setFormValidationError] = useState<string | null>(null);

  // 拉闸二次确认弹窗
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmAction | null>(null);
  const [submittingPause, setSubmittingPause] = useState(false);

  // 一键恢复 Popconfirm 状态
  const [openResumeKey, setOpenResumeKey] = useState<string | null>(null);
  const [resumeReasonDraft, setResumeReasonDraft] = useState('');
  const [resumingKey, setResumingKey] = useState<string | null>(null);

  // 已恢复记录折叠
  const [showResumedHistory, setShowResumedHistory] = useState(false);

  const aliveRef = useRef(true);
  const detailAbortRef = useRef<AbortController | null>(null);
  const lastExternalRefreshTickRef = useRef(externalRefreshTick);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      detailAbortRef.current?.abort();
    };
  }, []);

  const fetchFullState = useCallback(async () => {
    if (!authToken) return;
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const state = await getKillSwitchState({
        signal: controller.signal,
        skipGlobalToast: true,
      });
      if (!aliveRef.current || controller.signal.aborted) return;
      setFullState(state);
      onSnapshotSynced(deriveActiveSnapshotFromState(state));
    } catch (err) {
      if (isAbortLikeError(err) || !aliveRef.current) return;
      setDetailError(getErrMsg(err, texts.loadDetailFailedTitle));
    } finally {
      if (aliveRef.current && !controller.signal.aborted) {
        setDetailLoading(false);
      }
    }
  }, [authToken, onSnapshotSynced, texts.loadDetailFailedTitle]);

  const loadProjects = useCallback(
    async (signal?: AbortSignal) => {
      if (!authToken) return;
      setProjectsLoading(true);
      try {
        const list = await projectsApi.list(signal);
        if (!aliveRef.current || signal?.aborted) return;
        const safeList = Array.isArray(list) ? list : [];
        setProjects(safeList);
        setProjectsLoaded(true);
        const nameMap: Record<string, string> = {};
        for (const item of safeList) {
          const trimmedName = item.name.trim();
          if (trimmedName) {
            nameMap[item.id] = trimmedName;
          }
        }
        onProjectNamesLoaded(nameMap);
      } catch (err) {
        if (isAbortLikeError(err) || !aliveRef.current) return;
        setProjects([]);
        setProjectsLoaded(true);
      } finally {
        if (aliveRef.current && !signal?.aborted) {
          setProjectsLoading(false);
        }
      }
    },
    [authToken, onProjectNamesLoaded],
  );

  // 弹窗打开时拉取全量状态与项目列表（便于解析项目名称与按项目拉闸）
  useEffect(() => {
    if (!open || !authToken) return;
    const projectAbort = new AbortController();
    void fetchFullState();
    void loadProjects(projectAbort.signal);
    return () => {
      projectAbort.abort();
      detailAbortRef.current?.abort();
    };
  }, [open, authToken, fetchFullState, loadProjects]);

  // 响应弹窗打开期间收到的外部刷新广播
  useEffect(() => {
    if (externalRefreshTick === lastExternalRefreshTickRef.current) return;
    lastExternalRefreshTickRef.current = externalRefreshTick;
    if (open && authToken) {
      void fetchFullState();
    }
  }, [externalRefreshTick, open, authToken, fetchFullState]);

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectViewRow>();
    for (const item of projects) {
      map.set(item.id, item);
    }
    return map;
  }, [projects]);

  const resolveProjectDisplay = useCallback(
    (scopeId: string): { name: string | null; label: string } => {
      const found = projectMap.get(scopeId);
      if (found && found.name.trim()) {
        return { name: found.name.trim(), label: found.name.trim() };
      }
      return { name: null, label: scopeId };
    },
    [projectMap],
  );

  // 合并全量态与快照态：全量态已返回时优先用全量态，否则平滑回退到快照态
  const activeRows = useMemo<ActiveSwitchRow[]>(() => {
    const rows: ActiveSwitchRow[] = [];
    const globalEntry = fullState ? fullState.global : snapshot?.global ?? null;
    if (globalEntry?.paused) {
      rows.push({
        rowKey: 'global',
        scope: 'global',
        entry: globalEntry,
      });
    }
    const projectEntries: KillSwitchProjectState[] = fullState
      ? fullState.projects.filter((p) => p.paused)
      : snapshot?.activeProjects ?? [];
    for (const item of projectEntries) {
      rows.push({
        rowKey: `project:${item.scopeId}`,
        scope: 'project',
        scopeId: item.scopeId,
        entry: item,
      });
    }
    return rows;
  }, [fullState, snapshot]);

  const activeProjectIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const row of activeRows) {
      if (row.scope === 'project' && row.scopeId) {
        set.add(row.scopeId);
      }
    }
    return set;
  }, [activeRows]);

  const resumedRows = useMemo<ActiveSwitchRow[]>(() => {
    if (!fullState) return [];
    const rows: ActiveSwitchRow[] = [];
    if (fullState.global && !fullState.global.paused) {
      rows.push({
        rowKey: 'resumed:global',
        scope: 'global',
        entry: fullState.global,
      });
    }
    for (const item of fullState.projects) {
      if (!item.paused) {
        rows.push({
          rowKey: `resumed:project:${item.scopeId}`,
          scope: 'project',
          scopeId: item.scopeId,
          entry: item,
        });
      }
    }
    return rows;
  }, [fullState]);

  const isGlobalPaused =
    fullState !== null
      ? fullState.global?.paused === true
      : snapshot?.globalPaused === true;
  const activeProjectCount = activeRows.filter((r) => r.scope === 'project').length;
  const anyActive = isGlobalPaused || activeProjectCount > 0;

  const useManualProjectInput =
    manualProjectMode || (projectsLoaded && !projectsLoading && projects.length === 0);

  const handleCloseModal = useCallback(() => {
    if (submittingPause || resumingKey !== null) return;
    setPendingConfirm(null);
    setOpenResumeKey(null);
    onClose();
  }, [submittingPause, resumingKey, onClose]);

  const handleRefreshAll = useCallback(() => {
    void fetchFullState();
    void loadProjects();
  }, [fetchFullState, loadProjects]);

  const handlePreparePause = useCallback(() => {
    setFormValidationError(null);
    const trimmedReason = triggerReason.trim();
    if (!trimmedReason) {
      setFormValidationError(texts.validationReasonRequired);
      return;
    }

    if (triggerScope === 'global') {
      setPendingConfirm({
        scope: 'global',
        targetLabel: texts.scopeGlobalTarget,
        reason: trimmedReason,
      });
      return;
    }

    const rawId = useManualProjectInput ? manualProjectId : selectedProjectId;
    const trimmedId = rawId.trim();
    if (!trimmedId) {
      setFormValidationError(texts.validationProjectRequired);
      return;
    }
    if (
      trimmedId.length > KILL_SWITCH_SCOPE_ID_MAX_LENGTH ||
      hasControlChars(trimmedId)
    ) {
      setFormValidationError(texts.validationProjectInvalid);
      return;
    }
    const { name } = resolveProjectDisplay(trimmedId);
    setPendingConfirm({
      scope: 'project',
      scopeId: trimmedId,
      targetLabel: name ? `${name} (${trimmedId})` : trimmedId,
      reason: trimmedReason,
    });
  }, [
    triggerReason,
    triggerScope,
    useManualProjectInput,
    manualProjectId,
    selectedProjectId,
    resolveProjectDisplay,
    texts,
  ]);

  const handleConfirmPause = useCallback(async () => {
    if (!pendingConfirm || submittingPause) return;
    setSubmittingPause(true);
    try {
      const nextState = await setKillSwitch(
        pendingConfirm.scope === 'global'
          ? {
              scope: 'global',
              paused: true,
              reason: pendingConfirm.reason,
            }
          : {
              scope: 'project',
              scopeId: pendingConfirm.scopeId,
              paused: true,
              reason: pendingConfirm.reason,
            },
      );
      if (!aliveRef.current) return;
      setFullState(nextState);
      onSnapshotSynced(deriveActiveSnapshotFromState(nextState));
      setDetailError(null);
      setTriggerReason('');
      setFormValidationError(null);
      setPendingConfirm(null);
      message.success(
        pendingConfirm.scope === 'global'
          ? texts.pauseSuccessGlobal
          : texts.pauseSuccessProject(pendingConfirm.targetLabel),
      );
      dispatchKillSwitchRefresh();
    } catch (err) {
      showApiError(err, texts.pauseFailed);
    } finally {
      if (aliveRef.current) {
        setSubmittingPause(false);
      }
    }
  }, [pendingConfirm, submittingPause, onSnapshotSynced, texts]);

  const handleResumeOpenChange = useCallback(
    (rowKey: string, nextOpen: boolean) => {
      if (resumingKey !== null) return;
      if (nextOpen) {
        setOpenResumeKey(rowKey);
        setResumeReasonDraft(texts.defaultResumeReason);
      } else if (openResumeKey === rowKey) {
        setOpenResumeKey(null);
      }
    },
    [resumingKey, openResumeKey, texts.defaultResumeReason],
  );

  const handleConfirmResume = useCallback(
    async (row: ActiveSwitchRow) => {
      if (resumingKey !== null) return;
      const trimmedReason = resumeReasonDraft.trim() || texts.defaultResumeReason;
      setResumingKey(row.rowKey);
      try {
        const nextState = await resumeKillSwitch(
          row.scope === 'global'
            ? {
                scope: 'global',
                reason: trimmedReason,
              }
            : {
                scope: 'project',
                scopeId: row.scopeId,
                reason: trimmedReason,
              },
        );
        if (!aliveRef.current) return;
        setFullState(nextState);
        onSnapshotSynced(deriveActiveSnapshotFromState(nextState));
        setDetailError(null);
        setOpenResumeKey(null);
        const targetLabel =
          row.scope === 'project' && row.scopeId
            ? resolveProjectDisplay(row.scopeId).label
            : texts.scopeGlobalTarget;
        message.success(
          row.scope === 'global'
            ? texts.resumeSuccessGlobal
            : texts.resumeSuccessProject(targetLabel),
        );
        dispatchKillSwitchRefresh();
      } catch (err) {
        showApiError(err, texts.resumeFailed);
      } finally {
        if (aliveRef.current) {
          setResumingKey(null);
        }
      }
    },
    [resumingKey, resumeReasonDraft, onSnapshotSynced, resolveProjectDisplay, texts],
  );

  const renderSwitchCard = (row: ActiveSwitchRow, isResumed: boolean) => {
    const isProject = row.scope === 'project' && Boolean(row.scopeId);
    const projectInfo = isProject && row.scopeId ? resolveProjectDisplay(row.scopeId) : null;
    const targetDisplay = isProject
      ? projectInfo?.label ?? row.scopeId ?? ''
      : texts.scopeGlobalTarget;
    const showScopeIdCode = Boolean(isProject && projectInfo?.name && row.scopeId);

    const cardBorderColor = isResumed
      ? token.colorBorderSecondary
      : row.scope === 'global'
        ? token.colorErrorBorder
        : token.colorWarningBorder;
    const cardBg = isResumed
      ? token.colorFillQuaternary
      : row.scope === 'global'
        ? token.colorErrorBg
        : token.colorWarningBg;

    return (
      <div
        key={row.rowKey}
        data-testid={`kill-switch-entry-${row.rowKey}`}
        style={{
          border: `1px solid ${cardBorderColor}`,
          background: cardBg,
          borderRadius: token.borderRadiusLG,
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
            <Tag
              color={isResumed ? 'default' : row.scope === 'global' ? 'error' : 'warning'}
              icon={row.scope === 'global' ? <GlobalOutlined /> : <ProjectOutlined />}
              style={{ marginInlineEnd: 0 }}
            >
              {row.scope === 'global' ? texts.scopeGlobalTag : texts.scopeProjectTag}
            </Tag>
            <Text strong style={{ fontSize: 13 }}>
              {targetDisplay}
            </Text>
            {showScopeIdCode && row.scopeId && (
              <Text
                code
                style={{ fontSize: 11, color: token.colorTextSecondary, wordBreak: 'break-all' }}
              >
                {row.scopeId}
              </Text>
            )}
            {isResumed && (
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                {texts.resumedHistoryBadge}
              </Tag>
            )}
          </div>

          {!isResumed && isAdmin && (
            <Popconfirm
              open={openResumeKey === row.rowKey}
              onOpenChange={(nextOpen) => handleResumeOpenChange(row.rowKey, nextOpen)}
              title={
                row.scope === 'global'
                  ? texts.resumeConfirmTitleGlobal
                  : texts.resumeConfirmTitleProject(targetDisplay)
              }
              description={
                <div style={{ width: 260, marginTop: 6 }}>
                  <div
                    style={{
                      fontSize: 12,
                      color: token.colorTextSecondary,
                      marginBottom: 4,
                    }}
                  >
                    {texts.resumeReasonLabel}
                  </div>
                  <Input
                    size="small"
                    maxLength={KILL_SWITCH_REASON_MAX_LENGTH}
                    value={resumeReasonDraft}
                    placeholder={texts.resumeReasonPlaceholder}
                    onChange={(e) => setResumeReasonDraft(e.target.value)}
                    onPressEnter={(e) => {
                      e.preventDefault();
                      if (resumeReasonDraft.trim()) {
                        void handleConfirmResume(row);
                      }
                    }}
                    data-testid={`kill-switch-resume-reason-${row.rowKey}`}
                  />
                </div>
              }
              okText={texts.resumeConfirmOk}
              cancelText={texts.cancel}
              okButtonProps={{
                loading: resumingKey === row.rowKey,
                disabled: !resumeReasonDraft.trim(),
              }}
              onConfirm={() => handleConfirmResume(row)}
              placement="leftTop"
            >
              <Button
                type="primary"
                size="small"
                icon={<PlayCircleOutlined />}
                loading={resumingKey === row.rowKey}
                data-testid={`kill-switch-resume-btn-${row.rowKey}`}
              >
                {texts.resumeButton}
              </Button>
            </Popconfirm>
          )}
        </div>

        <div
          style={{
            fontSize: 13,
            color: token.colorText,
            lineHeight: 1.5,
            wordBreak: 'break-word',
          }}
        >
          <Text type="secondary" style={{ fontSize: 12, marginRight: 6 }}>
            {texts.reasonLabel}:
          </Text>
          <span>{row.entry.reason || texts.noReasonFallback}</span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap',
            fontSize: 12,
            color: token.colorTextSecondary,
          }}
        >
          <span>
            <UserOutlined style={{ marginRight: 4 }} />
            {texts.operatorLabel}: {row.entry.by || texts.unknownOperator}
          </span>
          <span>
            <ClockCircleOutlined style={{ marginRight: 4 }} />
            {texts.updatedAtLabel}: {formatDateTime(row.entry.at)}
          </span>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* 主控制台 / 态势详情弹窗 */}
      <Modal
        open={open}
        onCancel={handleCloseModal}
        destroyOnHidden
        width={isMobile ? 'calc(100vw - 24px)' : 640}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingRight: 24 }}>
            {anyActive ? (
              <PoweroffOutlined style={{ color: token.colorError, fontSize: 17 }} />
            ) : (
              <SafetyCertificateOutlined style={{ color: token.colorPrimary, fontSize: 17 }} />
            )}
            <span>{isAdmin ? texts.modalTitleAdmin : texts.modalTitleUser}</span>
            <Tag
              color={anyActive ? 'error' : 'success'}
              style={{ marginInlineStart: 4, marginInlineEnd: 0 }}
            >
              {anyActive ? texts.badgeActive : texts.badgeNormal}
            </Tag>
          </div>
        }
        footer={
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              {snapshot?.checkedAt ? texts.lastChecked(formatDateTime(snapshot.checkedAt)) : ''}
            </Text>
            <Space size={8}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={detailLoading}
                onClick={handleRefreshAll}
                data-testid="kill-switch-modal-refresh"
              >
                {texts.refresh}
              </Button>
              <Button type="default" onClick={handleCloseModal}>
                {texts.close}
              </Button>
            </Space>
          </div>
        }
      >
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          {detailError && (
            <Alert
              type="error"
              showIcon
              title={texts.loadDetailFailedTitle}
              description={detailError}
              action={
                <Button size="small" onClick={handleRefreshAll}>
                  {texts.retry}
                </Button>
              }
            />
          )}

          {/* 实时态势总览横幅 */}
          {isGlobalPaused ? (
            <Alert
              type="error"
              showIcon
              icon={<StopOutlined />}
              title={texts.statusGlobalTitle}
              description={texts.statusGlobalDesc}
            />
          ) : activeProjectCount > 0 ? (
            <Alert
              type="warning"
              showIcon
              icon={<WarningOutlined />}
              title={texts.statusProjectsTitle(activeProjectCount)}
              description={texts.statusProjectsDesc}
            />
          ) : (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircleOutlined />}
              title={texts.statusNormalTitle}
              description={texts.statusNormalDesc}
            />
          )}

          {/* 当前生效拉闸条目区 */}
          <Spin spinning={detailLoading && fullState === null}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <Text strong style={{ fontSize: 13 }}>
                  {texts.activeListTitle(activeRows.length)}
                </Text>
              </div>

              {activeRows.length === 0 ? (
                <div
                  style={{
                    border: `1px dashed ${token.colorBorderSecondary}`,
                    borderRadius: token.borderRadiusLG,
                    padding: '16px 12px',
                    textAlign: 'center',
                  }}
                >
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={texts.activeListEmpty}
                    style={{ margin: 0 }}
                  />
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {activeRows.map((row) => renderSwitchCard(row, false))}
                </div>
              )}
            </div>
          </Spin>

          {/* 普通用户只读说明 */}
          {!isAdmin && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              <ExclamationCircleOutlined style={{ marginRight: 6 }} />
              {texts.userReadOnlyNotice}
            </Text>
          )}

          {/* 管理员专属：一键拉闸操作区 */}
          {isAdmin && (
            <div
              data-testid="kill-switch-trigger-panel"
              style={{
                border: `1px solid ${
                  triggerScope === 'global'
                    ? token.colorErrorBorder
                    : token.colorBorderSecondary
                }`,
                borderRadius: token.borderRadiusLG,
                padding: 14,
                background: token.colorBgLayout,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <Text strong style={{ fontSize: 13 }}>
                  <PoweroffOutlined style={{ color: token.colorError, marginRight: 6 }} />
                  {texts.triggerSectionTitle}
                </Text>
                <Segmented<KillSwitchScope>
                  size="small"
                  value={triggerScope}
                  onChange={(val) => {
                    setTriggerScope(val);
                    setFormValidationError(null);
                  }}
                  options={[
                    {
                      value: 'global',
                      label: texts.modeGlobal,
                      icon: <GlobalOutlined />,
                    },
                    {
                      value: 'project',
                      label: texts.modeProject,
                      icon: <ProjectOutlined />,
                    },
                  ]}
                  data-testid="kill-switch-scope-segmented"
                />
              </div>

              {triggerScope === 'global' ? (
                <div
                  style={{
                    fontSize: 12,
                    color: token.colorTextSecondary,
                    lineHeight: 1.55,
                  }}
                >
                  <div>{texts.globalImpactWarning}</div>
                  {isGlobalPaused && (
                    <div style={{ color: token.colorWarningText, marginTop: 4 }}>
                      {texts.globalAlreadyPausedHint}
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: 500 }}>
                      {texts.projectSelectLabel}
                    </Text>
                    {projects.length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto', fontSize: 12 }}
                        onClick={() => {
                          setManualProjectMode((prev) => !prev);
                          setFormValidationError(null);
                        }}
                      >
                        {useManualProjectInput
                          ? texts.projectSwitchToSelect
                          : texts.projectSwitchToManual}
                      </Button>
                    )}
                  </div>

                  {useManualProjectInput ? (
                    <Input
                      value={manualProjectId}
                      maxLength={KILL_SWITCH_SCOPE_ID_MAX_LENGTH}
                      placeholder={texts.projectManualPlaceholder}
                      onChange={(e) => {
                        setManualProjectId(e.target.value);
                        if (formValidationError) setFormValidationError(null);
                      }}
                      data-testid="kill-switch-project-manual-input"
                    />
                  ) : (
                    <Select
                      showSearch
                      allowClear
                      loading={projectsLoading}
                      optionFilterProp="label"
                      value={selectedProjectId || undefined}
                      placeholder={
                        projectsLoading
                          ? texts.projectLoadingPlaceholder
                          : texts.projectSelectPlaceholder
                      }
                      onChange={(val) => {
                        setSelectedProjectId(typeof val === 'string' ? val : '');
                        if (formValidationError) setFormValidationError(null);
                      }}
                      options={projects.map((project) => ({
                        value: project.id,
                        label: `${project.name} (${project.id})`,
                        projectName: project.name,
                        projectId: project.id,
                        paused: activeProjectIdSet.has(project.id),
                      }))}
                      optionRender={(option) => {
                        const data = option.data as {
                          projectName: string;
                          projectId: string;
                          paused: boolean;
                        };
                        return (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              <span>{data.projectName}</span>
                              <Text
                                type="secondary"
                                style={{ fontSize: 11, marginLeft: 6 }}
                              >
                                {data.projectId}
                              </Text>
                            </div>
                            {data.paused && (
                              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                                {texts.projectAlreadyPausedTag}
                              </Tag>
                            )}
                          </div>
                        );
                      }}
                      data-testid="kill-switch-project-select"
                    />
                  )}
                </div>
              )}

              {/* 必填停机原因 + 快捷标签 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: 500 }}>
                  {texts.triggerReasonLabel}
                </Text>
                <Input.TextArea
                  rows={2}
                  maxLength={KILL_SWITCH_REASON_MAX_LENGTH}
                  showCount
                  value={triggerReason}
                  placeholder={
                    triggerScope === 'global'
                      ? texts.triggerReasonPlaceholderGlobal
                      : texts.triggerReasonPlaceholderProject
                  }
                  onChange={(e) => {
                    setTriggerReason(e.target.value);
                    if (formValidationError) setFormValidationError(null);
                  }}
                  status={formValidationError && !triggerReason.trim() ? 'error' : undefined}
                  data-testid="kill-switch-reason-input"
                />
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap',
                    marginTop: 2,
                  }}
                >
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {texts.quickReasonsLabel}
                  </Text>
                  {texts.quickReasons.map((preset) => (
                    <Button
                      key={preset}
                      size="small"
                      type="dashed"
                      style={{ fontSize: 11, height: 22, padding: '0 8px' }}
                      onClick={() => {
                        setTriggerReason(preset);
                        if (formValidationError) setFormValidationError(null);
                      }}
                    >
                      {preset}
                    </Button>
                  ))}
                </div>
              </div>

              {formValidationError && (
                <Text type="danger" style={{ fontSize: 12 }} role="alert">
                  {formValidationError}
                </Text>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button
                  type="primary"
                  danger
                  icon={<StopOutlined />}
                  onClick={handlePreparePause}
                  data-testid="kill-switch-trigger-submit"
                >
                  {triggerScope === 'global'
                    ? texts.triggerButtonGlobal
                    : texts.triggerButtonProject}
                </Button>
              </div>
            </div>
          )}

          {/* 最近已恢复记录（折叠次要信息，供审计对照） */}
          {isAdmin && resumedRows.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Button
                type="text"
                size="small"
                icon={<HistoryOutlined />}
                onClick={() => setShowResumedHistory((prev) => !prev)}
                style={{
                  alignSelf: 'flex-start',
                  padding: '0 4px',
                  color: token.colorTextSecondary,
                  fontSize: 12,
                }}
                data-testid="kill-switch-resumed-history-toggle"
              >
                {texts.resumedHistoryToggle(resumedRows.length)}
              </Button>
              {showResumedHistory && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {resumedRows.map((row) => renderSwitchCard(row, true))}
                </div>
              )}
            </div>
          )}
        </Space>
      </Modal>

      {/* 拉闸二次确认弹窗（主题自适应、防误触） */}
      <Modal
        open={pendingConfirm !== null}
        onCancel={() => {
          if (!submittingPause) setPendingConfirm(null);
        }}
        destroyOnHidden
        width={480}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ExclamationCircleOutlined style={{ color: token.colorError, fontSize: 18 }} />
            <span>
              {pendingConfirm?.scope === 'global'
                ? texts.confirmModalTitleGlobal
                : texts.confirmModalTitleProject}
            </span>
          </div>
        }
        okText={
          pendingConfirm?.scope === 'global'
            ? texts.confirmModalOkGlobal
            : texts.confirmModalOkProject
        }
        cancelText={texts.cancel}
        okButtonProps={{
          danger: true,
          loading: submittingPause,
        }}
        cancelButtonProps={{
          disabled: submittingPause,
        }}
        onOk={() => void handleConfirmPause()}
      >
        {pendingConfirm && (
          <Space orientation="vertical" size={12} style={{ width: '100%', marginTop: 4 }}>
            <Alert
              type="error"
              showIcon
              title={
                pendingConfirm.scope === 'global'
                  ? texts.confirmModalWarningGlobal
                  : texts.confirmModalWarningProject
              }
            />
            <div
              style={{
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadiusLG,
                padding: '10px 12px',
                background: token.colorFillQuaternary,
              }}
            >
              <div style={{ marginBottom: 6 }}>
                <Text type="secondary" style={{ fontSize: 12, marginRight: 6 }}>
                  {texts.confirmModalTargetLabel}:
                </Text>
                <Tag
                  color={pendingConfirm.scope === 'global' ? 'error' : 'warning'}
                  style={{ marginInlineEnd: 6 }}
                >
                  {pendingConfirm.scope === 'global'
                    ? texts.scopeGlobalTag
                    : texts.scopeProjectTag}
                </Tag>
                <Text strong>{pendingConfirm.targetLabel}</Text>
              </div>
              <Paragraph style={{ marginBottom: 0, fontSize: 13, wordBreak: 'break-word' }}>
                <Text type="secondary" style={{ fontSize: 12, marginRight: 6 }}>
                  {texts.confirmModalReasonLabel}:
                </Text>
                {pendingConfirm.reason}
              </Paragraph>
            </div>
          </Space>
        )}
      </Modal>
    </>
  );
}

export default KillSwitchControlModal;
