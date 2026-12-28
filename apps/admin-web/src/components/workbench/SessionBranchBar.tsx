// ALLOW: Wave 44–58 功能与测试集中本文件（SessionBranchBar@L262 函数体 656 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Divider,
  Dropdown,
  Input,
  InputNumber,
  Modal,
  Popover,
  Radio,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
  message,
  theme,
  type MenuProps,
} from 'antd';
import {
  BranchesOutlined,
  CheckOutlined,
  DownOutlined,
  FlagOutlined,
  ForkOutlined,
  HistoryOutlined,
  LeftOutlined,
  ReloadOutlined,
  RightOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  createCheckpoint,
  forkSession,
  listCheckpoints,
  listSessionBranches,
  rewindSession,
  type AgentCheckpointBranchResultDto,
  type AgentCheckpointDto,
} from '../../api/sessionCheckpoints';
import { showApiError } from '../../utils/error';
import { AGENT_SESSION_STATUS_COLOR } from '../../utils/status-color';
import { formatShortTime } from '../../utils/timeFormat';
import { sessionStatusLabel } from './statusLabel';
import type {
  SessionBranchesResponse,
  SessionBranchSummary,
} from './SessionBranchCompareModal';

// PERF-02 Slice 2A：双栏分支对比弹窗按需懒加载，仅打开对比时挂载。
const SessionBranchCompareModal = lazy(() => import('./SessionBranchCompareModal'));

const { Text } = Typography;

export interface SessionBranchStepOption {
  seq: number;
  role: string;
  preview?: string | null;
}

export interface SessionBranchBarProps {
  /** 当前会话 id（缺省时不渲染）。 */
  sessionId: string | null | undefined;
  /** 可选：当前会话最大 step seq，用于复刻表单步号上限提示。 */
  maxStepSeq?: number;
  /** 可选：当前会话步骤预览，用于复刻弹窗的步号下拉选择。 */
  stepOptions?: SessionBranchStepOption[];
  /** 切换或复刻/回退到新分支后，通知宿主工作台切换到目标会话（可附带预填续跑指令）。 */
  onSelectSession?: (
    sessionId: string,
    options?: { followUpPrompt?: string | null },
  ) => void;
  /** 创建检查点成功后的回调。 */
  onCheckpointCreated?: (checkpoint: AgentCheckpointDto) => void;
  /** 复刻或回退成功后的回调。 */
  onForked?: (result: AgentCheckpointBranchResultDto) => void;
  /** 紧凑模式（默认 true，适配会话顶栏）。 */
  compact?: boolean;
  /** 外部刷新信号（如步骤更新后递增）。 */
  refreshKey?: number | string;
}

interface BranchBarCopy {
  branchCounter: (current: number, total: number) => string;
  prevBranch: string;
  nextBranch: string;
  createCheckpoint: string;
  quickCheckpoint: string;
  forkBranch: string;
  compareFromHere: string;
  retryLoad: string;
  checkpointPopoverTitle: string;
  checkpointLabelPlaceholder: string;
  saveCheckpointBtn: string;
  savedCheckpointsTitle: (count: number) => string;
  noCheckpointsYet: string;
  checkpointCreatedMsg: (seq: number) => string;
  checkpointCreateFail: string;
  rewindBtn: string;
  forkFromCpBtn: string;
  rewindSuccessMsg: (seq: number) => string;
  rewindFailMsg: string;
  forkModalTitle: string;
  forkModalHint: string;
  forkSourceLabel: string;
  forkModeStep: string;
  forkModeCheckpoint: string;
  upToStepLabel: string;
  upToStepPlaceholder: string;
  upToStepHint: (maxSeq?: number) => string;
  fullPrefixOption: string;
  selectCheckpointLabel: string;
  selectCheckpointPlaceholder: string;
  branchLabelInput: string;
  branchLabelPlaceholder: string;
  followUpPromptLabel: string;
  followUpPromptPlaceholder: string;
  forkSubmitBtn: string;
  forkCancelBtn: string;
  forkSuccessMsg: (seq: number) => string;
  forkFailMsg: string;
  rootTag: string;
  forkTag: string;
  rewindTag: string;
  stepSeqTag: (seq: number) => string;
  stepCountTag: (n: number) => string;
  untitledBranch: (idx: number) => string;
}

function getBarCopy(isEn: boolean): BranchBarCopy {
  if (isEn) {
    return {
      branchCounter: (cur, total) => `Branch ${cur} / ${total}`,
      prevBranch: 'Previous branch',
      nextBranch: 'Next branch',
      createCheckpoint: 'Checkpoint',
      quickCheckpoint: 'Checkpoint',
      forkBranch: 'Fork Branch',
      compareFromHere: 'Compare',
      retryLoad: 'Retry loading branches',
      checkpointPopoverTitle: 'Session Checkpoints',
      checkpointLabelPlaceholder: 'Optional label (e.g. before retry)',
      saveCheckpointBtn: 'Save',
      savedCheckpointsTitle: (n) => `Saved checkpoints (${n})`,
      noCheckpointsYet: 'No checkpoints saved yet.',
      checkpointCreatedMsg: (seq) => `Checkpoint saved at step #${seq}`,
      checkpointCreateFail: 'Failed to create checkpoint',
      rewindBtn: 'Rewind',
      forkFromCpBtn: 'Fork',
      rewindSuccessMsg: (seq) => `Rewound to step #${seq} in a new branch`,
      rewindFailMsg: 'Failed to rewind session',
      forkModalTitle: 'Fork Session Branch',
      forkModalHint: 'The original session stays read-only and untouched. A new sibling branch will copy steps up to the selected point.',
      forkSourceLabel: 'Fork source',
      forkModeStep: 'Slice by step seq (auto-checkpoint)',
      forkModeCheckpoint: 'From saved checkpoint',
      upToStepLabel: 'Fork up to step seq (optional)',
      upToStepPlaceholder: 'Leave empty to fork full current history',
      upToStepHint: (max) =>
        max !== undefined && max > 0
          ? `0 – ${max}. Empty = copy all steps up to #${max}.`
          : 'Enter a non-negative step seq, or leave empty to copy all current steps.',
      fullPrefixOption: 'Full current history (latest step)',
      selectCheckpointLabel: 'Saved checkpoint',
      selectCheckpointPlaceholder: 'Select a checkpoint',
      branchLabelInput: 'Branch label (optional)',
      branchLabelPlaceholder: 'e.g. Try conservative plan',
      followUpPromptLabel: 'Follow-up prompt for new branch (optional)',
      followUpPromptPlaceholder: 'New instruction saved to branch context for continuation…',
      forkSubmitBtn: 'Create Fork',
      forkCancelBtn: 'Cancel',
      forkSuccessMsg: (seq) => `Forked new branch at step #${seq}`,
      forkFailMsg: 'Failed to fork session',
      rootTag: 'Root',
      forkTag: 'Fork',
      rewindTag: 'Rewind',
      stepSeqTag: (seq) => `@step ${seq}`,
      stepCountTag: (n) => `${n} steps`,
      untitledBranch: (idx) => `Branch #${idx}`,
    };
  }
  return {
    branchCounter: (cur, total) => `分支 ${cur} / ${total}`,
    prevBranch: '上一分支',
    nextBranch: '下一分支',
    createCheckpoint: '创建检查点',
    quickCheckpoint: '打检查点',
    forkBranch: '复刻分支',
    compareFromHere: '从此分支对比',
    retryLoad: '重试加载分支',
    checkpointPopoverTitle: '会话检查点',
    checkpointLabelPlaceholder: '可选标签（如：调整思路前）',
    saveCheckpointBtn: '保存',
    savedCheckpointsTitle: (n) => `已有检查点（${n}）`,
    noCheckpointsYet: '尚未保存检查点',
    checkpointCreatedMsg: (seq) => `已创建检查点（第 ${seq} 步）`,
    checkpointCreateFail: '创建检查点失败',
    rewindBtn: '回退',
    forkFromCpBtn: '复刻',
    rewindSuccessMsg: (seq) => `已基于第 ${seq} 步回退到新分支`,
    rewindFailMsg: '回退检查点失败',
    forkModalTitle: '复刻新分支',
    forkModalHint: '原会话保持只读零改动；新分支将复制截止到所选步号/检查点的历史上下文。',
    forkSourceLabel: '复刻起点',
    forkModeStep: '按任意步号切片（自动隐式建检查点）',
    forkModeCheckpoint: '从已有检查点复刻',
    upToStepLabel: '截断步号（可选）',
    upToStepPlaceholder: '留空则复制当前全部步骤',
    upToStepHint: (max) =>
      max !== undefined && max > 0
        ? `范围 0 – ${max}；留空表示从当前最新第 ${max} 步全量复刻。`
        : '输入非负步号按该步切片，留空则复制当前全部步骤。',
    fullPrefixOption: '当前全量步骤（不截断）',
    selectCheckpointLabel: '选择检查点',
    selectCheckpointPlaceholder: '请选择一个既有检查点',
    branchLabelInput: '新分支标签（可选）',
    branchLabelPlaceholder: '例如：换方案排查 / 保守修复',
    followUpPromptLabel: '新分支续跑指令（可选）',
    followUpPromptPlaceholder: '输入换个方向重跑的指令（写入新分支 context.forkFollowUpPrompt）…',
    forkSubmitBtn: '确认复刻',
    forkCancelBtn: '取消',
    forkSuccessMsg: (seq) => `已从第 ${seq} 步复刻出新分支`,
    forkFailMsg: '复刻分支失败',
    rootTag: '源会话',
    forkTag: '复刻',
    rewindTag: '回退',
    stepSeqTag: (seq) => `@第 ${seq} 步`,
    stepCountTag: (n) => `${n} 步`,
    untitledBranch: (idx) => `分支 #${idx}`,
  };
}

function branchLabelOf(
  branch: SessionBranchSummary,
  idx: number,
  copy: BranchBarCopy,
): string {
  return branch.label?.trim() || branch.title?.trim() || copy.untitledBranch(idx + 1);
}

function branchKindPill(
  kind: SessionBranchSummary['branchKind'],
  copy: BranchBarCopy,
): { text: string; color: string } {
  if (kind === 'root') return { text: copy.rootTag, color: 'geekblue' };
  if (kind === 'rewind') return { text: copy.rewindTag, color: 'purple' };
  return { text: copy.forkTag, color: 'cyan' };
}

export default function SessionBranchBar(props: SessionBranchBarProps) {
  return <SessionBranchControls key={props.sessionId} {...props} />;
}

function SessionBranchControls({
  sessionId,
  maxStepSeq,
  stepOptions,
  onSelectSession,
  onCheckpointCreated,
  onForked,
  compact = true,
  refreshKey,
}: SessionBranchBarProps) {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = useMemo(() => getBarCopy(isEn), [isEn]);

  const [branchesData, setBranchesData] =
    useState<SessionBranchesResponse | null>(null);
  const [checkpoints, setCheckpoints] = useState<AgentCheckpointDto[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [checkpointError, setCheckpointError] = useState(false);
  const [branchReload, setBranchReload] = useState(0);
  const [checkpointReload, setCheckpointReload] = useState(0);
  const [loadingCheckpoints, setLoadingCheckpoints] = useState(true);

  // 检查点弹层状态
  const [cpPopoverOpen, setCpPopoverOpen] = useState(false);
  const [cpLabel, setCpLabel] = useState('');
  const [creatingCp, setCreatingCp] = useState(false);
  const [actingCpId, setActingCpId] = useState<string | null>(null);

  // 复刻弹窗状态
  const [forkModalOpen, setForkModalOpen] = useState(false);
  const [forkMode, setForkMode] = useState<'step' | 'checkpoint'>('step');
  const [forkUpToStepSeq, setForkUpToStepSeq] = useState<number | null>(null);
  const [forkCheckpointId, setForkCheckpointId] = useState<string | undefined>(
    undefined,
  );
  const [forkLabel, setForkLabel] = useState('');
  const [forkFollowUpPrompt, setForkFollowUpPrompt] = useState('');
  const [forking, setForking] = useState(false);

  // 双栏对比弹窗状态
  const [compareOpen, setCompareOpen] = useState(false);

  const reloadBranches = () => setBranchReload((value) => value + 1);

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoadError(false);
    void listSessionBranches(sessionId, signal, { skipGlobalToast: true }).then(
      (data) => { if (!signal.aborted) setBranchesData(data); },
      () => { if (!signal.aborted) setLoadError(true); },
    );
    return () => controller.abort();
  }, [sessionId, refreshKey, branchReload]);

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoadingCheckpoints(true);
    void listCheckpoints(sessionId, signal, { skipGlobalToast: true }).then(
      (items) => {
        if (signal.aborted) return;
        setCheckpoints(Array.isArray(items) ? items : []);
        setCheckpointError(!Array.isArray(items));
        setLoadingCheckpoints(false);
      },
      () => {
        if (signal.aborted) return;
        setCheckpointError(true);
        setLoadingCheckpoints(false);
      },
    );
    return () => controller.abort();
  }, [sessionId, refreshKey, checkpointReload]);

  const branches = useMemo(
    () => branchesData?.branches ?? [],
    [branchesData],
  );
  const totalBranches = branchesData?.total ?? branches.length;
  const currentIndex = branchesData?.currentIndex ?? 0;
  const hasSiblings = totalBranches > 1;

  const effectiveMaxSeq = useMemo(() => {
    if (typeof maxStepSeq === 'number' && Number.isFinite(maxStepSeq) && maxStepSeq >= 0) {
      return Math.floor(maxStepSeq);
    }
    if (stepOptions && stepOptions.length > 0) {
      return stepOptions.reduce((m, s) => Math.max(m, s.seq), 0);
    }
    const currentBranch = branches[currentIndex];
    if (currentBranch && currentBranch.stepCount > 0) {
      return currentBranch.stepCount;
    }
    return undefined;
  }, [maxStepSeq, stepOptions, branches, currentIndex]);

  const defaultRightCompareId = useMemo(() => {
    if (!sessionId || branches.length < 2) return null;
    const current = branches.find((b) => b.id === sessionId);
    if (
      current?.parentSessionId &&
      branches.some((b) => b.id === current.parentSessionId)
    ) {
      return current.parentSessionId;
    }
    return branches.find((b) => b.id !== sessionId)?.id ?? null;
  }, [branches, sessionId]);

  if (!sessionId) return null;

  const handleSelectBranch = (targetId: string) => {
    if (targetId === sessionId) return;
    onSelectSession?.(targetId);
  };

  const handlePrevBranch = () => {
    if (currentIndex <= 0) return;
    const target = branches[currentIndex - 1];
    if (target) handleSelectBranch(target.id);
  };

  const handleNextBranch = () => {
    if (currentIndex >= branches.length - 1) return;
    const target = branches[currentIndex + 1];
    if (target) handleSelectBranch(target.id);
  };

  const handleCreateCheckpoint = async () => {
    if (creatingCp) return;
    setCreatingCp(true);
    try {
      const trimmed = cpLabel.trim();
      const created = await createCheckpoint(
        sessionId,
        trimmed ? { label: trimmed } : {},
      );
      message.success(copy.checkpointCreatedMsg(created.seq));
      setCpLabel('');
      setCheckpoints((prev) => [created, ...prev]);
      onCheckpointCreated?.(created);
    } catch (err: unknown) {
      showApiError(err, copy.checkpointCreateFail);
    } finally {
      setCreatingCp(false);
    }
  };

  const handleRewindFromCheckpoint = async (cp: AgentCheckpointDto) => {
    if (actingCpId) return;
    setActingCpId(cp.id);
    try {
      const result = await rewindSession(sessionId, { checkpointId: cp.id });
      message.success(copy.rewindSuccessMsg(result.checkpointSeq));
      setCpPopoverOpen(false);
      reloadBranches();
      onForked?.(result);
      onSelectSession?.(result.newSessionId);
    } catch (err: unknown) {
      showApiError(err, copy.rewindFailMsg);
    } finally {
      setActingCpId(null);
    }
  };

  const handleQuickForkFromCheckpoint = async (cp: AgentCheckpointDto) => {
    if (actingCpId) return;
    setActingCpId(cp.id);
    try {
      const result = await forkSession(sessionId, { checkpointId: cp.id });
      message.success(copy.forkSuccessMsg(result.checkpointSeq));
      setCpPopoverOpen(false);
      reloadBranches();
      onForked?.(result);
      onSelectSession?.(result.newSessionId, {
        followUpPrompt: result.followUpPrompt ?? null,
      });
    } catch (err: unknown) {
      showApiError(err, copy.forkFailMsg);
    } finally {
      setActingCpId(null);
    }
  };

  const openForkModal = () => {
    setForkMode('step');
    setForkUpToStepSeq(null);
    setForkCheckpointId(checkpoints[0]?.id);
    setForkLabel('');
    setForkFollowUpPrompt('');
    setForkModalOpen(true);
  };

  const handleSubmitFork = async () => {
    if (forking) return;
    if (forkMode === 'checkpoint' && !forkCheckpointId) return;
    setForking(true);
    try {
      const result = await forkSession(sessionId, {
        ...(forkMode === 'checkpoint' && forkCheckpointId
          ? { checkpointId: forkCheckpointId }
          : forkUpToStepSeq !== null
            ? { upToStepSeq: forkUpToStepSeq }
            : {}),
        ...(forkLabel.trim() ? { label: forkLabel.trim() } : {}),
        ...(forkFollowUpPrompt.trim()
          ? { followUpPrompt: forkFollowUpPrompt.trim() }
          : {}),
      });
      message.success(copy.forkSuccessMsg(result.checkpointSeq));
      setForkModalOpen(false);
      reloadBranches();
      onForked?.(result);
      onSelectSession?.(result.newSessionId, {
        followUpPrompt: result.followUpPrompt ?? null,
      });
    } catch (err: unknown) {
      showApiError(err, copy.forkFailMsg);
    } finally {
      setForking(false);
    }
  };

  const branchMenuItems: MenuProps['items'] = branches.map((branch, idx) => {
    const pill = branchKindPill(branch.branchKind, copy);
    const title = branchLabelOf(branch, idx, copy);
    return {
      key: branch.id,
      onClick: () => handleSelectBranch(branch.id),
      label: (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            minWidth: 260,
            maxWidth: 340,
            paddingBlock: 2,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Space size={6} style={{ minWidth: 0 }}>
              <Text strong style={{ fontSize: 12 }}>
                #{idx + 1}
              </Text>
              <Text ellipsis style={{ maxWidth: 150, fontSize: 12 }}>
                {title}
              </Text>
              <Tag color={pill.color} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {pill.text}
              </Tag>
            </Space>
            {branch.isCurrent ? (
              <CheckOutlined style={{ color: 'var(--acf-color-link)', fontSize: 12 }} />
            ) : null}
          </div>
          <Space size={6} wrap style={{ fontSize: 11 }}>
            <Tag
              color={AGENT_SESSION_STATUS_COLOR[branch.status] ?? 'default'}
              style={{ marginInlineEnd: 0, fontSize: 11 }}
            >
              {sessionStatusLabel(t, branch.status)}
            </Tag>
            {branch.forkedAtStepSeq !== null ? (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {copy.stepSeqTag(branch.forkedAtStepSeq)}
              </Text>
            ) : null}
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.stepCountTag(branch.stepCount)}
            </Text>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {formatShortTime(branch.updatedAt)}
            </Text>
          </Space>
          {branch.summaryPreview ? (
            <Text
              type="secondary"
              ellipsis
              style={{ fontSize: 11, maxWidth: 320 }}
            >
              {branch.summaryPreview}
            </Text>
          ) : null}
        </div>
      ),
    };
  });

  const checkpointFailure = checkpointError ? (
    <Alert
      type="warning"
      showIcon
      data-testid="session-checkpoint-load-error"
      title={t('workbench.branch.checkpointsFailed')}
      action={
        <Button
          size="small"
          loading={loadingCheckpoints}
          onClick={() => setCheckpointReload((value) => value + 1)}
          data-testid="session-checkpoint-retry"
        >
          {t('common.retry')}
        </Button>
      }
    />
  ) : null;

  const checkpointPopoverContent = (
    <div style={{ width: 300, maxWidth: 'calc(100vw - 52px)' }} data-testid="session-checkpoint-popover">
      <Space.Compact style={{ width: '100%' }}>
        <Input
          size="small"
          maxLength={200}
          placeholder={copy.checkpointLabelPlaceholder}
          value={cpLabel}
          onChange={(e) => setCpLabel(e.target.value)}
          onPressEnter={() => void handleCreateCheckpoint()}
          data-testid="session-checkpoint-label-input"
        />
        <Button
          size="small"
          type="primary"
          loading={creatingCp}
          onClick={() => void handleCreateCheckpoint()}
          data-testid="session-checkpoint-save-btn"
        >
          {copy.saveCheckpointBtn}
        </Button>
      </Space.Compact>

      <Divider style={{ margin: '10px 0 8px' }} />

      {checkpointFailure}
      {(!checkpointError || checkpoints.length > 0) && !loadingCheckpoints ? (
        <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 6 }}>
          {copy.savedCheckpointsTitle(checkpoints.length)}
        </Text>
      ) : null}

      {checkpoints.length === 0 ? (
        checkpointError ? null : <Text type="secondary" style={{ fontSize: 12 }}>
          {loadingCheckpoints ? t('workbench.branch.loading') : copy.noCheckpointsYet}
        </Text>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            maxHeight: 200,
            overflowY: 'auto',
          }}
        >
          {checkpoints.map((cp) => (
            <div
              key={cp.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '4px 6px',
                borderRadius: 6,
                background: token.colorFillAlter,
                fontSize: 12,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <Text ellipsis style={{ fontSize: 12, display: 'block' }}>
                  {cp.label || copy.stepSeqTag(cp.seq)}
                </Text>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.stepSeqTag(cp.seq)} · {formatShortTime(cp.createdAt)}
                </Text>
              </div>
              <Space size={2} style={{ flexShrink: 0 }}>
                <Button
                  size="small"
                  type="text"
                  loading={actingCpId === cp.id}
                  onClick={() => void handleQuickForkFromCheckpoint(cp)}
                  style={{ fontSize: 11, paddingInline: 4 }}
                >
                  {copy.forkFromCpBtn}
                </Button>
                <Button
                  size="small"
                  type="text"
                  icon={<HistoryOutlined />}
                  loading={actingCpId === cp.id}
                  onClick={() => void handleRewindFromCheckpoint(cp)}
                  style={{ fontSize: 11, paddingInline: 4 }}
                >
                  {copy.rewindBtn}
                </Button>
              </Space>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div
      className="cxwb-branch-bar"
      data-testid="session-branch-bar"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        flexWrap: compact ? 'nowrap' : 'wrap',
        gap: compact ? 4 : 8,
        flexShrink: 0,
      }}
    >
      {hasSiblings ? (
        <>
          <Space.Compact size="small" data-testid="session-branch-switcher">
            <Tooltip title={copy.prevBranch}>
              <Button
                size="small"
                icon={<LeftOutlined />}
                disabled={currentIndex <= 0}
                onClick={handlePrevBranch}
                aria-label={copy.prevBranch}
                data-testid="session-branch-prev"
              />
            </Tooltip>
            <Dropdown
              menu={{ items: branchMenuItems }}
              trigger={['click']}
              placement="bottomLeft"
            >
              <Button
                size="small"
                icon={<BranchesOutlined />}
                data-testid="session-branch-dropdown-trigger"
              >
                <Space size={4}>
                  <span>{copy.branchCounter(currentIndex + 1, totalBranches)}</span>
                  <DownOutlined style={{ fontSize: 10 }} />
                </Space>
              </Button>
            </Dropdown>
            <Tooltip title={copy.nextBranch}>
              <Button
                size="small"
                icon={<RightOutlined />}
                disabled={currentIndex >= totalBranches - 1}
                onClick={handleNextBranch}
                aria-label={copy.nextBranch}
                data-testid="session-branch-next"
              />
            </Tooltip>
          </Space.Compact>

          <Popover
            open={cpPopoverOpen}
            onOpenChange={setCpPopoverOpen}
            trigger="click"
            title={copy.checkpointPopoverTitle}
            content={checkpointPopoverContent}
          >
            <Badge count={checkpoints.length} size="small" offset={[-2, 2]}>
              <Button
                size="small"
                icon={<FlagOutlined />}
                title={copy.createCheckpoint}
                aria-label={copy.createCheckpoint}
                data-testid="session-branch-create-checkpoint"
              >
                {copy.createCheckpoint}
              </Button>
            </Badge>
          </Popover>

          <Button
            size="small"
            icon={<ForkOutlined />}
            title={copy.forkBranch}
            aria-label={copy.forkBranch}
            onClick={openForkModal}
            data-testid="session-branch-fork-btn"
          >
            {copy.forkBranch}
          </Button>

          <Button
            size="small"
            type="primary"
            ghost
            icon={<SwapOutlined />}
            onClick={() => setCompareOpen(true)}
            data-testid="session-branch-compare-btn"
          >
            {copy.compareFromHere}
          </Button>
        </>
      ) : (
        <>
          <Popover
            open={cpPopoverOpen}
            onOpenChange={setCpPopoverOpen}
            trigger="click"
            title={copy.checkpointPopoverTitle}
            content={checkpointPopoverContent}
          >
            <Badge count={checkpoints.length} size="small" offset={[-2, 2]}>
              <Button
                size="small"
                type="text"
                icon={<FlagOutlined />}
                title={copy.quickCheckpoint}
                aria-label={copy.quickCheckpoint}
                data-testid="session-branch-create-checkpoint"
              >
                {copy.quickCheckpoint}
              </Button>
            </Badge>
          </Popover>

          <Button
            size="small"
            type="text"
            icon={<ForkOutlined />}
            title={copy.forkBranch}
            aria-label={copy.forkBranch}
            onClick={openForkModal}
            data-testid="session-branch-fork-btn"
          >
            {copy.forkBranch}
          </Button>

        </>
      )}
      {loadError ? (
        <Tooltip title={t('workbench.branch.branchesFailed')}>
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            onClick={reloadBranches}
            aria-label={copy.retryLoad}
            data-testid="session-branch-retry"
          />
        </Tooltip>
      ) : null}

      {/* 复刻分支弹窗（支持任意步切片 upToStepSeq + 可选 followUpPrompt 或从检查点复刻） */}
      <Modal
        open={forkModalOpen}
        onCancel={() => setForkModalOpen(false)}
        onOk={() => void handleSubmitFork()}
        okText={copy.forkSubmitBtn}
        cancelText={copy.forkCancelBtn}
        confirmLoading={forking}
        okButtonProps={{
          disabled: forkMode === 'checkpoint' && !forkCheckpointId,
        }}
        title={
          <Space size={8}>
            <ForkOutlined />
            <span>{copy.forkModalTitle}</span>
          </Space>
        }
        destroyOnHidden
        data-testid="session-branch-fork-modal"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Alert type="info" showIcon title={copy.forkModalHint} />

          <div>
            <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {copy.forkSourceLabel}
            </Text>
            <Radio.Group
              value={forkMode}
              onChange={(e) => setForkMode(e.target.value as 'step' | 'checkpoint')}
            >
              <Space orientation="vertical" size={6}>
                <Radio value="step">{copy.forkModeStep}</Radio>
                <Radio value="checkpoint" disabled={checkpoints.length === 0}>
                  {copy.forkModeCheckpoint} ({checkpointError || loadingCheckpoints ? '—' : checkpoints.length})
                </Radio>
              </Space>
            </Radio.Group>
            {checkpointFailure}
          </div>

          {forkMode === 'step' ? (
            <div>
              <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                {copy.upToStepLabel}
              </Text>
              {stepOptions && stepOptions.length > 0 ? (
                <Select
                  allowClear
                  style={{ width: '100%' }}
                  placeholder={copy.fullPrefixOption}
                  value={forkUpToStepSeq ?? undefined}
                  onChange={(val) =>
                    setForkUpToStepSeq(typeof val === 'number' ? val : null)
                  }
                  options={stepOptions.map((s) => ({
                    value: s.seq,
                    label: `#${s.seq} [${s.role}] ${s.preview ? s.preview.slice(0, 60) : ''}`,
                  }))}
                  data-testid="fork-modal-step-select"
                />
              ) : (
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  max={effectiveMaxSeq}
                  precision={0}
                  placeholder={copy.upToStepPlaceholder}
                  value={forkUpToStepSeq}
                  onChange={(val) =>
                    setForkUpToStepSeq(typeof val === 'number' ? val : null)
                  }
                  data-testid="fork-modal-step-input"
                />
              )}
              <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 4 }}>
                {copy.upToStepHint(effectiveMaxSeq)}
              </Text>
            </div>
          ) : (
            <div>
              <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                {copy.selectCheckpointLabel}
              </Text>
              <Select
                style={{ width: '100%' }}
                placeholder={copy.selectCheckpointPlaceholder}
                value={forkCheckpointId}
                onChange={setForkCheckpointId}
                options={checkpoints.map((cp) => ({
                  value: cp.id,
                  label: `${cp.label || copy.stepSeqTag(cp.seq)} · ${copy.stepSeqTag(cp.seq)} (${formatShortTime(cp.createdAt)})`,
                }))}
                data-testid="fork-modal-checkpoint-select"
              />
            </div>
          )}

          <div>
            <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {copy.branchLabelInput}
            </Text>
            <Input
              maxLength={200}
              placeholder={copy.branchLabelPlaceholder}
              value={forkLabel}
              onChange={(e) => setForkLabel(e.target.value)}
              data-testid="fork-modal-label-input"
            />
          </div>

          <div>
            <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {copy.followUpPromptLabel}
            </Text>
            <Input.TextArea
              rows={3}
              maxLength={4000}
              showCount
              placeholder={copy.followUpPromptPlaceholder}
              value={forkFollowUpPrompt}
              onChange={(e) => setForkFollowUpPrompt(e.target.value)}
              data-testid="fork-modal-followup-input"
            />
          </div>
        </div>
      </Modal>

      {/* 双栏并排对比弹窗 */}
      {compareOpen ? (
        <Suspense fallback={null}>
          <SessionBranchCompareModal
            open={compareOpen}
            onClose={() => setCompareOpen(false)}
            branches={branches}
            currentSessionId={sessionId}
            initialLeftSessionId={sessionId}
            initialRightSessionId={defaultRightCompareId}
            onSwitchToSession={handleSelectBranch}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
