/**
 * 会话级单行紧凑动作条（38px，挂在对话头部下方）：
 * - 左侧主控区：检查点/分支 + 模型选择 + 上下文用量表；
 * - 右侧快捷区：书签快捷图标 + 报告导出 + 「工具箱」弹层（收纳 Trace/对比/剖析/锚点/预检/PTC/画布/沉淀/分享/跟进/侧问/桌面接力）；
 * 所有重型弹窗/抽屉按需懒加载挂载，并支持快捷键/斜杠指令/推荐卡片的事件直达。
 */
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Button, Popover, Tooltip } from 'antd';
import { useSessionPopover } from './useSessionPopover';
import {
  AppstoreOutlined,
  CodeOutlined,
  DownOutlined,
  ExperimentOutlined,
  FireOutlined,
  PushpinOutlined,
  RadarChartOutlined,
  SafetyCertificateOutlined,
  ScheduleOutlined,
  SearchOutlined,
  ShareAltOutlined,
  SplitCellsOutlined,
  SwapOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { sessionBookmarkStore } from '../../api/sessionBookmarks';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import SessionBranchBar, { type SessionBranchStepOption } from './SessionBranchBar';
import { SessionBookmarkQuickActions } from './SessionBookmarkControls';
import SessionModelSelector from './SessionModelSelector';
import SessionReportExportButton from './SessionReportExportButton';
import PersonalNodeHandoffChip from './PersonalNodeHandoffChip';
import ContextWindowMeter from './ContextWindowMeter';
import SideQuestionBtwPopover from './SideQuestionBtwPopover';

// PERF-02 Slice 2A：重型诊断抽屉、多模型对比与复盘分享弹窗按需懒加载，仅打开时挂载。
const CrystallizeAssetModal = lazy(() => import('./CrystallizeAssetModal'));
const SessionLlmTraceDrawer = lazy(() => import('./SessionLlmTraceDrawer'));
const SessionShareModal = lazy(() => import('./SessionShareModal'));
const MultiModelArenaModal = lazy(() => import('./MultiModelArenaModal'));
const SessionWorkspaceCanvasDrawer = lazy(() => import('./SessionWorkspaceCanvasDrawer'));
const FollowUpTodosDrawer = lazy(() => import('./FollowUpTodosDrawer'));
const CompactionPreviewModal = lazy(() => import('./CompactionPreviewModal'));
const ContextBudgetAndPinsDrawer = lazy(() => import('./ContextBudgetAndPinsDrawer'));
const ToolPreflightSandboxModal = lazy(() => import('./ToolPreflightSandboxModal'));
const PtcAndModalityLabDrawer = lazy(() => import('./PtcAndModalityLabDrawer'));
const SessionProfilerAndGroundingDrawer = lazy(
  () => import('./SessionProfilerAndGroundingDrawer'),
);

export type WorkbenchToolbarActionName =
  | 'trace'
  | 'arena'
  | 'canvas'
  | 'crystallize'
  | 'profiler';

const WORKBENCH_TOOLBAR_ACTION_EVENT = 'acf:wb-toolbar-action';

/**
 * 程序化触发会话工具箱中的分析/协作面板（供全局快捷键、斜杠指令、时间线推荐卡片调用），
 * 即使「工具箱」弹层当前未展开也可直达对应弹窗或抽屉。返回是否有活跃工具条接管。
 */
// eslint-disable-next-line react-refresh/only-export-components
export function dispatchWorkbenchToolbarAction(action: WorkbenchToolbarActionName): boolean {
  if (typeof window === 'undefined') return false;
  const event = new CustomEvent<{ action: WorkbenchToolbarActionName; handled: boolean }>(
    WORKBENCH_TOOLBAR_ACTION_EVENT,
    { detail: { action, handled: false } },
  );
  window.dispatchEvent(event);
  return event.detail.handled;
}

export interface WorkbenchSessionToolbarProps {
  sessionId: string | null | undefined;
  detail: WorkbenchSessionDetail | null;
  running: boolean;
  employeeId?: string | null;
  /** 切换或复刻到其他会话分支时通知宿主切换（可携带续跑提示词）。 */
  onSelectSession?: (
    targetSessionId: string,
    options?: { followUpPrompt?: string | null },
  ) => void;
  /** 分支或资产变更后刷新工作台会话列表。 */
  onSessionsChanged?: () => void;
  /** 外部受控打开「沉淀资产」弹窗（如 `/crystallize` 快捷指令）。 */
  crystallizeOpen?: boolean;
  onCrystallizeOpenChange?: (open: boolean) => void;
  /** 外部受控打开「LLM Trace」抽屉（如 `/trace` 快捷指令）。 */
  traceOpen?: boolean;
  onTraceOpenChange?: (open: boolean) => void;
  /** 外部受控打开「压缩预览」弹窗（如时间线推荐后续操作 `preview_compaction`）。 */
  compactionPreviewOpen?: boolean;
  onCompactionPreviewOpenChange?: (open: boolean) => void;
  /** 外部受控打开「执行火焰图剖析与 RAG 溯源核验」抽屉。 */
  profilerOpen?: boolean;
  onProfilerOpenChange?: (open: boolean) => void;
  /** Compact inline mode: render ONLY the 30px Tools popover trigger (inside single 48px session bar). */
  inlineTrigger?: boolean;
  /** Optional split-compare state & toggle surfaced inside the Tools popover when tab strip is hidden. */
  splitCompareActive?: boolean;
  onToggleSplitCompare?: () => void;
}

const TOOLBAR_COPY = {
  zh: {
    arenaLabel: '模型对比',
    arenaTip: '多模型并行竞技对比',
    profilerLabel: '性能剖析',
    profilerTip: '执行火焰图剖析与 RAG 溯源核验',
    contextPinsLabel: '上下文锚点',
    contextPinsTip: '上下文预算分布与置顶锚点',
    preflightLabel: '工具预检',
    preflightTip: '工具调用前置校验与沙箱预检',
    ptcLabLabel: 'PTC 实验室',
    ptcLabTip: '代码编排、多模态与记忆召回实验室',
    canvasLabel: '画布',
    canvasTip: '打开会话工作画布（产物、文档与对比）',
    shareLabel: '分享',
    shareTip: '创建只读脱敏复盘分享链接',
    followupsLabel: '跟进',
    followupsTip: '跨会话跟进待办与定时自唤醒',
  },
  en: {
    arenaLabel: 'Arena',
    arenaTip: 'Compare 2–3 models side-by-side in Arena',
    profilerLabel: 'Profiler',
    profilerTip: 'Execution Flamegraph Profiler & RAG Grounding Verifier',
    contextPinsLabel: 'Context Pins',
    contextPinsTip: 'Context Budget & Pinned Items',
    preflightLabel: 'Preflight',
    preflightTip: 'Dry-run Tool Call Preflight & Sandbox Check',
    ptcLabLabel: 'PTC Lab',
    ptcLabTip: 'Code-Mode PTC, Modality & Recall Lab',
    canvasLabel: 'Canvas',
    canvasTip: 'Open Session Workspace Canvas (Artifacts, Docs & Diffs)',
    shareLabel: 'Share',
    shareTip: 'Create read-only redacted review share link',
    followupsLabel: 'Follow-ups',
    followupsTip: 'Follow-up Todos & Scheduled Self-Wakes',
  },
} as const;

type ToolbarOverlayKind =
  | 'trace'
  | 'arena'
  | 'profiler'
  | 'contextPins'
  | 'preflight'
  | 'ptcLab'
  | 'canvas'
  | 'crystallize'
  | 'share'
  | 'followups';

interface ToolsPopoverBodyProps {
  panelProps: ReturnType<typeof useSessionPopover>['panelProps'];
  sessionId: string;
  sessionTitle: string | null;
  running: boolean;
  isEn: boolean;
  inlineTrigger: boolean;
  splitCompareActive?: boolean;
  onToggleSplitCompare?: () => void;
  onClosePopover: () => void;
  t: (key: string) => string;
  onAction: (kind: ToolbarOverlayKind) => void;
}

function ToolbarToolsPopoverBody({
  panelProps,
  sessionId,
  sessionTitle,
  running,
  isEn,
  inlineTrigger,
  splitCompareActive,
  onToggleSplitCompare,
  onClosePopover,
  t,
  onAction,
}: ToolsPopoverBodyProps) {
  const copy = isEn ? TOOLBAR_COPY.en : TOOLBAR_COPY.zh;
  const analysisItems = [
    {
      key: 'trace' as const,
      testId: 'session-llm-trace-button',
      icon: <RadarChartOutlined aria-hidden />,
      label: t('workbench.toolbar.trace'),
      tip: t('workbench.toolbar.traceTip'),
    },
    {
      key: 'arena' as const,
      testId: 'session-arena-button',
      icon: <SwapOutlined aria-hidden />,
      label: copy.arenaLabel,
      tip: copy.arenaTip,
    },
    {
      key: 'profiler' as const,
      testId: 'session-profiler-grounding-button',
      icon: <FireOutlined aria-hidden />,
      label: copy.profilerLabel,
      tip: copy.profilerTip,
    },
    {
      key: 'contextPins' as const,
      testId: 'session-context-pins-button',
      icon: <PushpinOutlined aria-hidden />,
      label: copy.contextPinsLabel,
      tip: copy.contextPinsTip,
    },
    {
      key: 'preflight' as const,
      testId: 'session-tool-preflight-button',
      icon: <SafetyCertificateOutlined aria-hidden />,
      label: copy.preflightLabel,
      tip: copy.preflightTip,
    },
    {
      key: 'ptcLab' as const,
      testId: 'session-ptc-modality-lab-button',
      icon: <CodeOutlined aria-hidden />,
      label: copy.ptcLabLabel,
      tip: copy.ptcLabTip,
    },
  ];

  const workspaceItems = [
    {
      key: 'canvas' as const,
      testId: 'session-workspace-canvas-button',
      icon: <AppstoreOutlined aria-hidden />,
      label: copy.canvasLabel,
      tip: copy.canvasTip,
    },
    {
      key: 'crystallize' as const,
      testId: 'crystallize-asset-button',
      icon: <ExperimentOutlined aria-hidden />,
      label: t('workbench.toolbar.crystallize'),
      tip: t('workbench.toolbar.crystallizeTip'),
    },
    {
      key: 'share' as const,
      testId: 'session-share-button',
      icon: <ShareAltOutlined aria-hidden />,
      label: copy.shareLabel,
      tip: copy.shareTip,
    },
    {
      key: 'followups' as const,
      testId: 'session-followup-todos-button',
      icon: <ScheduleOutlined aria-hidden />,
      label: copy.followupsLabel,
      tip: copy.followupsTip,
    },
  ];

  return (
    <div {...panelProps} className="cxwb-tools-popover" data-testid="workbench-toolbar-tools-popover">
      {inlineTrigger ? (
        <div className="cxwb-tools-popover-quick">
          <span
            data-testid="workbench-toolbar-bookmarks"
            className="cxwb-toolbar-bookmarks"
          >
            <SessionBookmarkQuickActions
              sessionId={sessionId}
              size="small"
              showInlineTags={false}
              placement="bottomRight"
            />
          </span>
          <SessionReportExportButton
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            size="small"
            type="text"
            className="cxwb-toolbar-export-btn"
          />
          <Button
            size="small"
            type="text"
            icon={<SearchOutlined aria-hidden />}
            data-testid="workbench-timeline-find-trigger"
            onClick={() => {
              onClosePopover();
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new Event('acf:wb-open-find'));
              }
            }}
          >
            {t('workbench.memory.search')}
          </Button>
          {onToggleSplitCompare ? (
            <Button
              size="small"
              type={splitCompareActive ? 'primary' : 'text'}
              icon={<SplitCellsOutlined aria-hidden />}
              data-testid="workbench-tools-split-compare"
              onClick={() => {
                onClosePopover();
                onToggleSplitCompare();
              }}
            >
              {t('workbench.tabs.splitCompare')}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="cxwb-tools-popover-section">
        <div className="cxwb-tools-popover-heading">
          {isEn ? 'Diagnostics & Analysis' : t('nav.group.quality')}
        </div>
        <div className="cxwb-tools-popover-grid">
          {analysisItems.map((item) => (
            <Tooltip key={item.key} title={item.tip} placement="left">
              <Button
                size="small"
                type="text"
                icon={item.icon}
                data-testid={item.testId}
                className="cxwb-tools-popover-item"
                onClick={() => onAction(item.key)}
              >
                {item.label}
              </Button>
            </Tooltip>
          ))}
        </div>
      </div>

      <div className="cxwb-tools-popover-section">
        <div className="cxwb-tools-popover-heading">
          {isEn ? 'Workspace & Sharing' : t('workbench.v2.moreOptions')}
        </div>
        <div className="cxwb-tools-popover-grid">
          {workspaceItems.map((item) => (
            <Tooltip key={item.key} title={item.tip} placement="left">
              <Button
                size="small"
                type="text"
                icon={item.icon}
                data-testid={item.testId}
                className="cxwb-tools-popover-item"
                onClick={() => onAction(item.key)}
              >
                {item.label}
              </Button>
            </Tooltip>
          ))}
        </div>
      </div>

      <div className="cxwb-tools-popover-footer">
        <SideQuestionBtwPopover
          sessionId={sessionId}
          running={running}
          size="small"
          placement="bottomRight"
        />
        <PersonalNodeHandoffChip sessionId={sessionId} />
      </div>
    </div>
  );
}

interface ToolbarOverlaysProps {
  sessionId: string;
  sessionTitle: string | null;
  running: boolean;
  employeeId: string | null;
  refreshKey: number;
  latestReplyText: string;
  onSessionsChanged?: () => void;
  openState: {
    crystallize: boolean;
    trace: boolean;
    share: boolean;
    arena: boolean;
    canvas: boolean;
    followups: boolean;
    compactionPreview: boolean;
    contextPins: boolean;
    preflight: boolean;
    ptcLab: boolean;
    profiler: boolean;
  };
  onClose: (kind: ToolbarOverlayKind | 'compactionPreview') => void;
}

function WorkbenchSessionToolbarOverlays({
  sessionId,
  sessionTitle,
  running,
  employeeId,
  refreshKey,
  latestReplyText,
  onSessionsChanged,
  openState,
  onClose,
}: ToolbarOverlaysProps) {
  return (
    <>
      {openState.crystallize ? (
        <Suspense fallback={null}>
          <CrystallizeAssetModal
            open
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            onClose={() => onClose('crystallize')}
          />
        </Suspense>
      ) : null}
      {openState.trace ? (
        <Suspense fallback={null}>
          <SessionLlmTraceDrawer
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            open
            onClose={() => onClose('trace')}
          />
        </Suspense>
      ) : null}
      {openState.share ? (
        <Suspense fallback={null}>
          <SessionShareModal
            open
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            onClose={() => onClose('share')}
          />
        </Suspense>
      ) : null}
      {openState.arena ? (
        <Suspense fallback={null}>
          <MultiModelArenaModal
            open
            sessionId={sessionId}
            employeeId={employeeId}
            onClose={() => onClose('arena')}
          />
        </Suspense>
      ) : null}
      {openState.canvas ? (
        <Suspense fallback={null}>
          <SessionWorkspaceCanvasDrawer
            open
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            refreshKey={refreshKey}
            onClose={() => onClose('canvas')}
          />
        </Suspense>
      ) : null}
      {openState.followups ? (
        <Suspense fallback={null}>
          <FollowUpTodosDrawer
            open
            sessionId={sessionId}
            employeeId={employeeId}
            onClose={() => onClose('followups')}
          />
        </Suspense>
      ) : null}
      {openState.compactionPreview ? (
        <Suspense fallback={null}>
          <CompactionPreviewModal
            key={sessionId}
            open
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            running={running}
            onClose={() => onClose('compactionPreview')}
            onCompacted={() => onSessionsChanged?.()}
          />
        </Suspense>
      ) : null}
      {openState.contextPins ? (
        <Suspense fallback={null}>
          <ContextBudgetAndPinsDrawer
            key={sessionId}
            open
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            onClose={() => onClose('contextPins')}
          />
        </Suspense>
      ) : null}
      {openState.preflight ? (
        <Suspense fallback={null}>
          <ToolPreflightSandboxModal
            open
            defaultEmployeeId={employeeId}
            onClose={() => onClose('preflight')}
          />
        </Suspense>
      ) : null}
      {openState.ptcLab ? (
        <Suspense fallback={null}>
          <PtcAndModalityLabDrawer
            open
            onClose={() => onClose('ptcLab')}
          />
        </Suspense>
      ) : null}
      {openState.profiler ? (
        <Suspense fallback={null}>
          <SessionProfilerAndGroundingDrawer
            key={sessionId}
            open
            sessionId={sessionId}
            latestReplyText={latestReplyText}
            onClose={() => onClose('profiler')}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export default function WorkbenchSessionToolbar({
  sessionId,
  detail,
  running,
  employeeId = null,
  onSelectSession,
  onSessionsChanged,
  crystallizeOpen: controlledCrystallizeOpen,
  onCrystallizeOpenChange,
  traceOpen: controlledTraceOpen,
  onTraceOpenChange,
  compactionPreviewOpen: controlledCompactionPreviewOpen,
  onCompactionPreviewOpenChange,
  profilerOpen: controlledProfilerOpen,
  onProfilerOpenChange,
  inlineTrigger = false,
  splitCompareActive = false,
  onToggleSplitCompare,
}: WorkbenchSessionToolbarProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const toolsTriggerLabel = isEn ? 'Tools' : t('workbench.role.tool');
  const tools = useSessionPopover(toolsTriggerLabel);
  const { open: toolsOpen, setOpen: setToolsOpen } = tools;
  const [innerCrystallizeOpen, setInnerCrystallizeOpen] = useState(false);
  const [innerTraceOpen, setInnerTraceOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [arenaOpen, setArenaOpen] = useState(false);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [followupsOpen, setFollowupsOpen] = useState(false);
  const [innerCompactionPreviewOpen, setInnerCompactionPreviewOpen] = useState(false);
  const [contextPinsOpen, setContextPinsOpen] = useState(false);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [ptcLabOpen, setPtcLabOpen] = useState(false);
  const [innerProfilerOpen, setInnerProfilerOpen] = useState(false);

  const crystallizeOpen = controlledCrystallizeOpen ?? innerCrystallizeOpen;
  const setCrystallizeOpen = (next: boolean) => {
    setInnerCrystallizeOpen(next);
    onCrystallizeOpenChange?.(next);
  };

  const traceOpen = controlledTraceOpen ?? innerTraceOpen;
  const setTraceOpen = (next: boolean) => {
    setInnerTraceOpen(next);
    onTraceOpenChange?.(next);
  };

  const compactionPreviewOpen =
    controlledCompactionPreviewOpen ?? innerCompactionPreviewOpen;
  const setCompactionPreviewOpen = (next: boolean) => {
    setInnerCompactionPreviewOpen(next);
    onCompactionPreviewOpenChange?.(next);
  };

  const profilerOpen = controlledProfilerOpen ?? innerProfilerOpen;
  const setProfilerOpen = (next: boolean) => {
    setInnerProfilerOpen(next);
    onProfilerOpenChange?.(next);
  };

  const stepOptions = useMemo<SessionBranchStepOption[]>(() => {
    const steps = detail?.steps ?? [];
    return steps.map((step) => ({
      seq: step.seq,
      role: step.role,
      preview: step.contentPreview ?? step.content ?? null,
    }));
  }, [detail?.steps]);

  const maxStepSeq = useMemo(() => {
    const steps = detail?.steps ?? [];
    if (steps.length === 0) return detail?.stepCount;
    return steps.reduce((max, step) => Math.max(max, step.seq), 0);
  }, [detail?.stepCount, detail?.steps]);

  const latestReplyText = useMemo(() => {
    const steps = detail?.steps ?? [];
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const step = steps[i];
      if (step.role === 'assistant') {
        const text = (step.content ?? step.contentPreview ?? '').trim();
        if (text) return text;
      }
    }
    return '';
  }, [detail?.steps]);

  const activeSessionId = sessionId?.trim() || null;

  useEffect(() => {
    setToolsOpen(false);
    setInnerCompactionPreviewOpen(false);
    setContextPinsOpen(false);
    setPreflightOpen(false);
    setPtcLabOpen(false);
    setInnerProfilerOpen(false);
  }, [activeSessionId, setToolsOpen]);

  useEffect(() => {
    if (!activeSessionId || sessionBookmarkStore.getSnapshot().loaded) return;
    void sessionBookmarkStore.ensureLoaded().catch(() => undefined);
  }, [activeSessionId]);

  useEffect(() => {
    if (!activeSessionId || typeof window === 'undefined') return undefined;
    const onToolbarAction = (event: Event) => {
      const custom = event as CustomEvent<{
        action: WorkbenchToolbarActionName;
        handled: boolean;
      }>;
      const action = custom.detail?.action;
      if (!action) return;
      custom.detail.handled = true;
      setToolsOpen(false);
      if (action === 'trace') {
        setInnerTraceOpen(true);
        onTraceOpenChange?.(true);
      } else if (action === 'arena') {
        setArenaOpen(true);
      } else if (action === 'canvas') {
        setCanvasOpen(true);
      } else if (action === 'crystallize') {
        setInnerCrystallizeOpen(true);
        onCrystallizeOpenChange?.(true);
      } else if (action === 'profiler') {
        setInnerProfilerOpen(true);
        onProfilerOpenChange?.(true);
      }
    };
    window.addEventListener(WORKBENCH_TOOLBAR_ACTION_EVENT, onToolbarAction);
    return () => {
      window.removeEventListener(WORKBENCH_TOOLBAR_ACTION_EVENT, onToolbarAction);
    };
  }, [activeSessionId, onCrystallizeOpenChange, onProfilerOpenChange, onTraceOpenChange, setToolsOpen]);

  if (!activeSessionId) return null;

  const sessionTitle = detail?.title?.trim() || null;

  const setOverlayOpen = (kind: ToolbarOverlayKind | 'compactionPreview', next: boolean) => {
    const map: Record<ToolbarOverlayKind | 'compactionPreview', (v: boolean) => void> = {
      trace: setTraceOpen,
      arena: setArenaOpen,
      profiler: setProfilerOpen,
      contextPins: setContextPinsOpen,
      preflight: setPreflightOpen,
      ptcLab: setPtcLabOpen,
      canvas: setCanvasOpen,
      crystallize: setCrystallizeOpen,
      share: setShareOpen,
      followups: setFollowupsOpen,
      compactionPreview: setCompactionPreviewOpen,
    };
    map[kind](next);
  };

  const handleToolsMenuAction = (kind: ToolbarOverlayKind) => {
    setToolsOpen(false);
    setOverlayOpen(kind, true);
  };

  const toolsPopoverTrigger = (
    <Popover
      open={toolsOpen}
      onOpenChange={setToolsOpen}
      afterOpenChange={tools.afterOpenChange}
      trigger="click"
      placement="bottom"
      content={
        <ToolbarToolsPopoverBody
          panelProps={tools.panelProps}
          sessionId={activeSessionId}
          sessionTitle={sessionTitle}
          running={running}
          isEn={isEn}
          inlineTrigger={inlineTrigger}
          splitCompareActive={splitCompareActive}
          onToggleSplitCompare={onToggleSplitCompare}
          onClosePopover={() => setToolsOpen(false)}
          t={t}
          onAction={handleToolsMenuAction}
        />
      }
    >
      <Button
        {...tools.triggerProps}
        size="small"
        type="text"
        icon={<ToolOutlined aria-hidden />}
        title={toolsTriggerLabel}
        aria-label={toolsTriggerLabel}
        data-testid="workbench-toolbar-tools-btn"
        className={inlineTrigger ? 'cxwb-header-icon-btn cxwb-toolbar-tools-btn' : 'cxwb-toolbar-tools-btn'}
        aria-expanded={toolsOpen}
        aria-haspopup="dialog"
      >
        {inlineTrigger ? null : (
          <>
            <span className="cxwb-toolbar-tools-label">{toolsTriggerLabel}</span>
            <DownOutlined className="cxwb-toolbar-tools-caret" aria-hidden />
          </>
        )}
      </Button>
    </Popover>
  );

  const overlays = (
    <WorkbenchSessionToolbarOverlays
      sessionId={activeSessionId}
      sessionTitle={sessionTitle}
      running={running}
      employeeId={employeeId}
      refreshKey={detail?.stepCount ?? detail?.steps.length ?? 0}
      latestReplyText={latestReplyText}
      onSessionsChanged={onSessionsChanged}
      openState={{
        crystallize: crystallizeOpen,
        trace: traceOpen,
        share: shareOpen,
        arena: arenaOpen,
        canvas: canvasOpen,
        followups: followupsOpen,
        compactionPreview: compactionPreviewOpen,
        contextPins: contextPinsOpen,
        preflight: preflightOpen,
        ptcLab: ptcLabOpen,
        profiler: profilerOpen,
      }}
      onClose={(kind) => setOverlayOpen(kind, false)}
    />
  );

  if (inlineTrigger) {
    return (
      <>
        {toolsPopoverTrigger}
        {overlays}
      </>
    );
  }

  return (
    <div
      className="cxwb-session-toolbar"
      data-testid="workbench-session-toolbar"
      role="toolbar"
      aria-label={t('workbench.toolbar.aria')}
    >
      <div className="cxwb-session-toolbar-left">
        <SessionBranchBar
          sessionId={activeSessionId}
          maxStepSeq={maxStepSeq}
          stepOptions={stepOptions}
          onSelectSession={onSelectSession}
          onForked={() => onSessionsChanged?.()}
          compact
          refreshKey={detail?.stepCount ?? detail?.steps.length ?? 0}
        />
        <span className="cxwb-toolbar-sep" aria-hidden="true" />
        <SessionModelSelector
          sessionId={activeSessionId}
          employeeId={employeeId}
          disabled={running}
          size="small"
          placement="bottomLeft"
        />
        <ContextWindowMeter
          sessionId={activeSessionId}
          detail={detail}
          running={running}
          compact
          onOpenTrace={() => setTraceOpen(true)}
          onOpenCompactionPreview={() => setCompactionPreviewOpen(true)}
        />
      </div>

      <div className="cxwb-session-toolbar-right">
        <span
          data-testid="workbench-toolbar-bookmarks"
          className="cxwb-toolbar-bookmarks"
        >
          <SessionBookmarkQuickActions
            sessionId={activeSessionId}
            size="small"
            showInlineTags={false}
            placement="bottomRight"
          />
        </span>
        <span className="cxwb-toolbar-sep" aria-hidden="true" />
        <SessionReportExportButton
          sessionId={activeSessionId}
          sessionTitle={sessionTitle}
          size="small"
          type="text"
          className="cxwb-toolbar-export-btn"
        />
        {toolsPopoverTrigger}
      </div>

      {overlays}
    </div>
  );
}
