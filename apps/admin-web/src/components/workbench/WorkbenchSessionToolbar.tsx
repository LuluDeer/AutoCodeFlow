// ALLOW: Wave 44–58 功能与测试集中本文件（WorkbenchSessionToolbar@L87 函数体 409 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 会话级紧凑动作条（挂在对话头部下方）：
 * 收拢检查点分支、模型偏好切换、报告导出、资产沉淀、LLM Trace 与桌面端接力，
 * 保持主对话区零噪音；所有弹窗/抽屉按需挂载，不阻塞主路径。
 */
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Button, Divider, Tooltip, theme } from 'antd';
import {
  AppstoreOutlined,
  CodeOutlined,
  ExperimentOutlined,
  FireOutlined,
  PushpinOutlined,
  RadarChartOutlined,
  SafetyCertificateOutlined,
  ScheduleOutlined,
  ShareAltOutlined,
  SwapOutlined,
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
}: WorkbenchSessionToolbarProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const { token } = theme.useToken();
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
    setInnerCompactionPreviewOpen(false);
    setContextPinsOpen(false);
    setPreflightOpen(false);
    setPtcLabOpen(false);
    setInnerProfilerOpen(false);
  }, [activeSessionId]);

  useEffect(() => {
    if (!activeSessionId || sessionBookmarkStore.getSnapshot().loaded) return;
    void sessionBookmarkStore.ensureLoaded().catch(() => undefined);
  }, [activeSessionId]);

  if (!activeSessionId) return null;

  const sessionTitle = detail?.title?.trim() || null;

  return (
    <div
      className="cxwb-session-toolbar"
      data-testid="workbench-session-toolbar"
      role="toolbar"
      aria-label={t('workbench.toolbar.aria')}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 6,
        padding: '4px 16px',
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
        background: token.colorFillAlter,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 4,
          minWidth: 0,
        }}
      >
        <SessionBranchBar
          sessionId={activeSessionId}
          maxStepSeq={maxStepSeq}
          stepOptions={stepOptions}
          onSelectSession={onSelectSession}
          onForked={() => onSessionsChanged?.()}
          compact
          refreshKey={detail?.stepCount ?? detail?.steps.length ?? 0}
        />
        <Divider orientation="vertical" style={{ marginInline: 2 }} />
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
          onOpenTrace={() => setTraceOpen(true)}
          onOpenCompactionPreview={() => setCompactionPreviewOpen(true)}
        />
      </div>

      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 4,
          minWidth: 0,
        }}
      >
        <span
          data-testid="workbench-toolbar-bookmarks"
          style={{ display: 'inline-flex', alignItems: 'center' }}
        >
          <SessionBookmarkQuickActions
            sessionId={activeSessionId}
            size="small"
            showInlineTags
            placement="bottomRight"
          />
        </span>
        <Divider orientation="vertical" style={{ marginInline: 2 }} />
        <SessionReportExportButton
          sessionId={activeSessionId}
          sessionTitle={sessionTitle}
          size="small"
          type="text"
        />
        <Tooltip title={t('workbench.toolbar.crystallizeTip')}>
          <Button
            size="small"
            type="text"
            icon={<ExperimentOutlined aria-hidden />}
            data-testid="crystallize-asset-button"
            onClick={() => setCrystallizeOpen(true)}
          >
            {t('workbench.toolbar.crystallize')}
          </Button>
        </Tooltip>
        <Tooltip title={t('workbench.toolbar.traceTip')}>
          <Button
            size="small"
            type="text"
            icon={<RadarChartOutlined aria-hidden />}
            data-testid="session-llm-trace-button"
            onClick={() => setTraceOpen(true)}
          >
            {t('workbench.toolbar.trace')}
          </Button>
        </Tooltip>
        <Tooltip title={isEn ? 'Compare 2–3 models side-by-side in Arena' : '多模型并行竞技对比'}>
          <Button
            size="small"
            type="text"
            icon={<SwapOutlined aria-hidden />}
            data-testid="session-arena-button"
            onClick={() => setArenaOpen(true)}
          >
            {isEn ? 'Arena' : '模型对比'}
          </Button>
        </Tooltip>
        <Tooltip title={isEn ? 'Create read-only redacted review share link' : '创建只读脱敏复盘分享链接'}>
          <Button
            size="small"
            type="text"
            icon={<ShareAltOutlined aria-hidden />}
            data-testid="session-share-button"
            onClick={() => setShareOpen(true)}
          >
            {isEn ? 'Share' : '分享'}
          </Button>
        </Tooltip>
        <Tooltip title={isEn ? 'Open Session Workspace Canvas (Artifacts, Docs & Diffs)' : '打开会话工作画布（产物、文档与对比）'}>
          <Button
            size="small"
            type="text"
            icon={<AppstoreOutlined aria-hidden />}
            data-testid="session-workspace-canvas-button"
            onClick={() => setCanvasOpen(true)}
          >
            {isEn ? 'Canvas' : '画布'}
          </Button>
        </Tooltip>
        <Tooltip title={isEn ? 'Follow-up Todos & Scheduled Self-Wakes' : '跨会话跟进待办与定时自唤醒'}>
          <Button
            size="small"
            type="text"
            icon={<ScheduleOutlined aria-hidden />}
            data-testid="session-followup-todos-button"
            onClick={() => setFollowupsOpen(true)}
          >
            {isEn ? 'Follow-ups' : '跟进'}
          </Button>
        </Tooltip>
        <Tooltip title={isEn ? 'Context Budget & Pinned Items' : '上下文预算分布与置顶锚点'}>
          <Button
            size="small"
            type="text"
            icon={<PushpinOutlined aria-hidden />}
            data-testid="session-context-pins-button"
            onClick={() => setContextPinsOpen(true)}
          >
            {isEn ? 'Context Pins' : '上下文锚点'}
          </Button>
        </Tooltip>
        <Tooltip title={isEn ? 'Dry-run Tool Call Preflight & Sandbox Check' : '工具调用前置校验与沙箱预检'}>
          <Button
            size="small"
            type="text"
            icon={<SafetyCertificateOutlined aria-hidden />}
            data-testid="session-tool-preflight-button"
            onClick={() => setPreflightOpen(true)}
          >
            {isEn ? 'Preflight' : '工具预检'}
          </Button>
        </Tooltip>
        <Tooltip title={isEn ? 'Code-Mode PTC, Modality & Recall Lab' : '代码编排、多模态与记忆召回实验室'}>
          <Button
            size="small"
            type="text"
            icon={<CodeOutlined aria-hidden />}
            data-testid="session-ptc-modality-lab-button"
            onClick={() => setPtcLabOpen(true)}
          >
            {isEn ? 'PTC Lab' : 'PTC 实验室'}
          </Button>
        </Tooltip>
        <Tooltip
          title={
            isEn
              ? 'Execution Flamegraph Profiler & RAG Grounding Verifier'
              : '执行火焰图剖析与 RAG 溯源核验'
          }
        >
          <Button
            size="small"
            type="text"
            icon={<FireOutlined aria-hidden />}
            data-testid="session-profiler-grounding-button"
            onClick={() => setProfilerOpen(true)}
          >
            {isEn ? 'Profiler' : '性能剖析'}
          </Button>
        </Tooltip>
        <SideQuestionBtwPopover
          sessionId={activeSessionId}
          running={running}
          size="small"
          placement="bottomRight"
        />
        <Divider orientation="vertical" style={{ marginInline: 2 }} />
        <PersonalNodeHandoffChip sessionId={activeSessionId} />
      </div>

      {crystallizeOpen ? (
        <Suspense fallback={null}>
          <CrystallizeAssetModal
            open
            sessionId={activeSessionId}
            sessionTitle={sessionTitle}
            onClose={() => setCrystallizeOpen(false)}
          />
        </Suspense>
      ) : null}
      {traceOpen ? (
        <Suspense fallback={null}>
          <SessionLlmTraceDrawer
            sessionId={activeSessionId}
            sessionTitle={sessionTitle}
            open
            onClose={() => setTraceOpen(false)}
          />
        </Suspense>
      ) : null}
      {shareOpen ? (
        <Suspense fallback={null}>
          <SessionShareModal
            open
            sessionId={activeSessionId}
            sessionTitle={sessionTitle}
            onClose={() => setShareOpen(false)}
          />
        </Suspense>
      ) : null}
      {arenaOpen ? (
        <Suspense fallback={null}>
          <MultiModelArenaModal
            open
            sessionId={activeSessionId}
            employeeId={employeeId}
            onClose={() => setArenaOpen(false)}
          />
        </Suspense>
      ) : null}
      {canvasOpen ? (
        <Suspense fallback={null}>
          <SessionWorkspaceCanvasDrawer
            open
            sessionId={activeSessionId}
            sessionTitle={sessionTitle}
            refreshKey={detail?.stepCount ?? detail?.steps.length ?? 0}
            onClose={() => setCanvasOpen(false)}
          />
        </Suspense>
      ) : null}
      {followupsOpen ? (
        <Suspense fallback={null}>
          <FollowUpTodosDrawer
            open
            sessionId={activeSessionId}
            employeeId={employeeId}
            onClose={() => setFollowupsOpen(false)}
          />
        </Suspense>
      ) : null}
      {compactionPreviewOpen ? (
        <Suspense fallback={null}>
          <CompactionPreviewModal
            key={activeSessionId}
            open
            sessionId={activeSessionId}
            sessionTitle={sessionTitle}
            running={running}
            onClose={() => setCompactionPreviewOpen(false)}
            onCompacted={() => onSessionsChanged?.()}
          />
        </Suspense>
      ) : null}
      {contextPinsOpen ? (
        <Suspense fallback={null}>
          <ContextBudgetAndPinsDrawer
            key={activeSessionId}
            open
            sessionId={activeSessionId}
            sessionTitle={sessionTitle}
            onClose={() => setContextPinsOpen(false)}
          />
        </Suspense>
      ) : null}
      {preflightOpen ? (
        <Suspense fallback={null}>
          <ToolPreflightSandboxModal
            open
            defaultEmployeeId={employeeId}
            onClose={() => setPreflightOpen(false)}
          />
        </Suspense>
      ) : null}
      {ptcLabOpen ? (
        <Suspense fallback={null}>
          <PtcAndModalityLabDrawer
            open
            onClose={() => setPtcLabOpen(false)}
          />
        </Suspense>
      ) : null}
      {profilerOpen ? (
        <Suspense fallback={null}>
          <SessionProfilerAndGroundingDrawer
            key={activeSessionId}
            open
            sessionId={activeSessionId}
            latestReplyText={latestReplyText}
            onClose={() => setProfilerOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
