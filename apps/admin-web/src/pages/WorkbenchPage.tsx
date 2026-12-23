/**
 * 工作台单一流程：自然语言输入 → 会话时间线 → 审批/工具调用处置 → 完成。
 * 旧版草稿/预览确认双轨（LegacyFlow / planCard / draftCard / 下部折叠区）已下线；
 * 后端 convert/rewind 能力保留，但页面只提供一种 UI。
 * Console V5：样式由 console-v5.css（页面设计系统）+ workbench-v5.css（本页细节）
 * 承担；workbench-v2.css 只保留 wb2-primary / wb2-cta-token 与 v4-page 兼容钩子。
 * data-testid / wb-ux-* 钩子逐字保留。
 */
import '@autocodeflow/workbench-ui/styles/tokens.css';
import '../styles/workbench-v2.css';
import '../styles/console-v5.css';
import '../styles/workbench-v5.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { PageCanvas } from '../components/ui/page-kit';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import WorkbenchSessionRail from '../components/workbench/WorkbenchSessionRail';
import EmployeeMemoryDrawer from '../components/workbench/EmployeeMemoryDrawer';
import EmployeeDirectoryDrawer from '../components/workbench/EmployeeDirectoryDrawer';
import DesktopAgentStrip from '../components/workbench/DesktopAgentStrip';
import type { EmployeeDeskItem } from '../api/employee-desk';
import { useIsMobile } from '../hooks/useIsMobile';
import { useWorkbenchForm } from '../hooks/workbench-form';
import {
  readWorkbenchAnchor,
  sessionAnchor,
  useWorkbenchSession,
  type WorkbenchAnchor,
} from '../hooks/useWorkbenchSession';
import WorkbenchCenter from './workbench/WorkbenchCenter';
import EmployeeDraftGuard from './workbench/EmployeeDraftGuard';
import WorkbenchShell from './workbench/WorkbenchShell';
import type { ComposerDraft } from '../components/workbench/WorkbenchComposer';
import type { ComposerCadence } from './workbench/types-public';
import { isRecoverableStatus, isTerminalStatus } from './workbench/session-status';
import { classifyWorkbenchError } from './workbench/error-guidance';
import { LAYOUT_TOKENS } from '../theme/tokens';
import { selectResolvedTheme, useThemeStore } from '../theme/store';
import { useWorkbenchEmployee } from './workbench/useWorkbenchEmployee';
import { useAutoGrant } from './workbench/useAutoGrant';
import CockpitPage from './workbench/cockpit/CockpitPage';
import { workbenchNoModelErrorDescription } from './workbench-page-parts';

type Starter = { prompt: string; kind: 'chat' | 'sop_authoring' | 'plan'; cadence: ComposerCadence; token: number };
const EMPTY_STARTER: Starter = { prompt: '', kind: 'chat', cadence: 'once', token: 0 };

/** USER 深链落回自己的工作台会话；后端地址函数保留，供深链构造与回归使用。 */
export function workbenchDraftPath(sessionId: string, sopId: string): string {
  const params = new URLSearchParams({ session: sessionId, draft: sopId });
  return `/workbench?${params.toString()}`;
}

const WORKBENCH_REPLAY_LIMIT = 5000;
/** previewPlan 的 goal 后端 @MaxLength(500)；超长只跳过自动预览，不截断用户原文。 */
const WORKBENCH_PREVIEW_GOAL_MAX_CHARS = 500;

function historyTruncatedNotice(t: import('i18next').TFunction) {
  return (
    <Alert
      type="warning"
      showIcon
      data-testid="workbench-history-truncated"
      title={t('workbench.history.truncated', { count: WORKBENCH_REPLAY_LIMIT })}
      style={{ marginBottom: 'var(--space-sm)' }}
    />
  );
}

function cancelConfirmationText(t: import('i18next').TFunction) {
  return {
    description: t('workbench.cancel.confirmDescription'),
    okText: t('workbench.cancel.confirmOk'),
    cancelText: t('workbench.cancel.confirmCancel'),
  };
}

function workbenchSessionCounts(
  { sessions, sessionsState, sessionsTotal }: ReturnType<typeof useWorkbenchSession>, unknownCount: string,
) {
  // R10-10：加载中（含首帧 idle）同样不能宣称「0 个会话」，用未知占位；
  // 只有列表真正 ready 后才显示真实计数（错误态原本就是「—」）。
  const sessionsUnknown = sessionsState !== 'ready';
  const sessionCount = sessionsUnknown ? unknownCount : sessionsTotal || sessions.length;
  const activeCount = sessionsUnknown ? unknownCount : sessions.filter(
    ({ status }) => status === 'running' || status === 'waiting_input' || status === 'waiting_approval',
  ).length;
  return { sessionsUnknown, sessionCount, activeCount };
}

function WorkbenchChatPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const [railOpen, setRailOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  // 窄屏下中栏的「检查面板」入口要打开的是抽屉（壳层自己持有抽屉状态），
  // 所以用序号把「用户点了」这个事件传下去，而不是只翻 inspectorOpen。
  const [inspectorRequest, setInspectorRequest] = useState(0);
  const [terminalNotice, setTerminalNotice] = useState<string | null>(null);
  const [starter, setStarter] = useState<Starter>(EMPTY_STARTER);
  const [restoredAnchor, setRestoredAnchor] = useState<WorkbenchAnchor | null>(() => readWorkbenchAnchor());
  // 员工记忆中心 v1：null = 抽屉关闭；打开时持有目标员工（不参与员工会话主路径）。
  const [memoryEmployee, setMemoryEmployee] = useState<EmployeeDeskItem | null>(null);
  // 员工授权申请 v1：工作台根级「发现员工」抽屉开关（员工会话主路径不变）。
  const [directoryOpen, setDirectoryOpen] = useState(false);

  // Lazy forward of session.reset: the form hook must run first (it computes
  // the commit anchor needed by the session hook).
  const sessionResetRef = useRef<() => void>(() => {});
  const form = useWorkbenchForm({
    onPreviewStart: () => sessionResetRef.current(),
    onAnchorCleared: () => setRestoredAnchor(null),
  });
  const activeAnchor = sessionAnchor(
    form.commitResult,
    form.result?.cardHash,
    form.submittedInput?.goal,
  ) ?? restoredAnchor;
  const sessionCtl = useWorkbenchSession(useCallback(() => activeAnchor, [activeAnchor]));
  sessionResetRef.current = sessionCtl.reset;

  const resetComposer = useCallback(() => {
    setStarter((prev) => ({ ...EMPTY_STARTER, token: prev.token + 1 }));
  }, []);
  const closeRail = () => setRailOpen(false);
  const desk = useWorkbenchEmployee({
    restoreSession: sessionCtl.restore,
    reloadSessions: sessionCtl.reloadSessions,
    resetComposer,
    closeRail,
  });

  const { streamStatus } = sessionCtl;
  const detail = desk.active ? null : sessionCtl.detail;
  const sessionId = desk.active ? null : sessionCtl.sessionId;
  // 页级终态提示属于触发它的那个会话：切换/恢复到另一个会话时必须清掉，
  // 否则新会话会挂着上一个会话的「会话已结束」错误横幅（restore 不清 page state）。
  useEffect(() => {
    setTerminalNotice(null);
  }, [sessionId]);
  const running = Boolean(detail && isRecoverableStatus(detail.status));
  const isLive = streamStatus === 'live' && running;
  const terminal = Boolean(detail && isTerminalStatus(detail.status));
  // 检查面板的显隐按会话记忆；宽屏常驻三栏，中窄屏只记忆「启用」而不自动弹抽屉。
  const inspectorStorageKey = sessionId ? `workbench.inspector.${sessionId}` : 'workbench.inspector.default';
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(inspectorStorageKey);
      if (saved !== null) setInspectorOpen(saved === '1');
    } catch {
      /* 存储不可用时保留默认态 */
    }
  }, [inspectorStorageKey]);
  useEffect(() => {
    try {
      window.localStorage.setItem(inspectorStorageKey, inspectorOpen ? '1' : '0');
    } catch {
      /* 存储不可用时不影响本次会话 */
    }
  }, [inspectorStorageKey, inspectorOpen]);
  /** 终态会话不允许追加：后端会回 rejected_terminal，前端先本地挡住并给明确出口。 */
  const rejectIfTerminal = () => {
    if (!terminal) return false;
    setTerminalNotice(t('workbench.session.terminalReject'));
    return true;
  };

  const handleNew = () => desk.changeConversation(() => {
    sessionCtl.reset();
    setRestoredAnchor(null);
    setTerminalNotice(null);
    desk.clearEmployeeLink();
    resetComposer();
    closeRail();
  });

  const handleRestore = (id: string) => desk.changeConversation(() => {
    sessionCtl.restore(id);
    desk.clearEmployeeLink();
    closeRail();
  });

  const handleStarter = (value: Omit<Starter, 'token'>) => {
    if (desk.active) return;
    setTerminalNotice(null);
    setStarter((prev) => ({ ...value, token: prev.token + 1 }));
    closeRail();
  };

  const handleSend = (draft: ComposerDraft) => {
    if (desk.active) return desk.draft ? desk.startEmployee(desk.draft, draft) : false;
    if (rejectIfTerminal()) return false;
    const context: Record<string, unknown> = {};
    if (draft.cadence !== 'once') context.cadence = draft.cadence;
    if (Object.keys(draft.params).length > 0) context.params = draft.params;
    if (draft.attachmentNames.length > 0) context.attachments = draft.attachmentNames;
    // 提问即出规则草案：同一句话并行走 previewPlan；不接 AI 开关，不声称 LLM 已理解。
    const cardParams: Record<string, string> = {};
    for (const [key, value] of Object.entries(draft.params)) {
      if (key.trim() && value.trim()) cardParams[key.trim()] = value.trim();
    }
    if (draft.prompt.trim().length <= WORKBENCH_PREVIEW_GOAL_MAX_CHARS) {
      void form.previewFromDraft({
        goal: draft.prompt.trim(),
        cadence: draft.cadence,
        ...(Object.keys(cardParams).length > 0 ? { params: cardParams } : {}),
      });
    }
    if (!sessionId || terminal) {
      // 透传 hook 的成功/失败布尔：失败时 Composer 保留原文不清空（对齐员工路径）。
      return sessionCtl.startChat({
        prompt: draft.prompt,
        ...(Object.keys(context).length > 0 ? { context } : {}),
      });
    }
    return sessionCtl.sendMessage(draft.prompt, 'followup');
  };

  // 会话级自动允许策略：状态、去重集合、重试出口与处置回调收在独立 hook。
  const autoGrant = useAutoGrant({
    detail,
    sessionId,
    decideApproval: sessionCtl.decideApproval,
  });

  const handleRetry = (text: string) => {
    if (rejectIfTerminal()) return;
    if (sessionId) void sessionCtl.sendMessage(text, 'followup');
  };

  const lastUserPrompt = [...(detail?.steps ?? [])].reverse().find((step) => step.role === 'user')?.content;
  const aggregatedError = desk.active ? (desk.linkStatus ? null : desk.error) : (autoGrant.autoGrantFailedKeys.length > 0
      ? t('workbench.approval.autoGrantPartialFailed')
      : terminalNotice ?? sessionCtl.error ?? sessionCtl.actionError ?? detail?.errorMessage ?? null);
  const aggregatedRetry = autoGrant.autoGrantFailedKeys.length > 0
    ? autoGrant.retryAutoGrant
    : detail?.errorMessage && lastUserPrompt
      ? () => handleRetry(lastUserPrompt)
      : undefined;

  // 技术错误串对普通用户不可执行：模型路由缺失时给出去配置的路径，
  // 原串降为次要信息（仍保留给排障，后端文案不动）。
  const errorKind = classifyWorkbenchError(aggregatedError);
  const errorTitle = errorKind === 'no_model_route' ? t('workbench.error.noModelTitle') : undefined;
  const errorDescription = errorKind === 'no_model_route' && aggregatedError
    ? workbenchNoModelErrorDescription(t, aggregatedError)
    : undefined;

  const { sessionsUnknown, sessionCount, activeCount } = workbenchSessionCounts(sessionCtl, t('workbench.session.countUnknown'));
  const rail = (
    <WorkbenchSessionRail
      sessions={sessionCtl.sessions}
      state={sessionCtl.sessionsState}
      error={sessionCtl.sessionsError}
      initialError={sessionsUnknown}
      activeId={sessionId}
      onNew={handleNew}
      onStarter={handleStarter}
      onRestore={handleRestore}
      onReload={sessionCtl.reloadSessions}
      total={sessionCtl.sessionsTotal}
      hasMore={sessionCtl.hasMoreSessions}
      loadingMore={sessionCtl.loadingMoreSessions}
      onLoadMore={sessionCtl.loadMoreSessions}
      employees={desk.employees}
      employeeDeskStatus={desk.showListStatus ? desk.deskStatus : undefined}
      hasMoreEmployees={desk.showListStatus && desk.hasMoreEmployees}
      onLoadMoreEmployees={desk.loadMoreEmployees}
      onRetryEmployees={desk.refreshDesk}
      activeEmployeeId={desk.draft?.employeeId ?? null}
      onSelectEmployee={desk.selectEmployee}
      historySessions={desk.historySessions}
      historyState={desk.historyState}
      onRetryHistory={desk.retryHistory}
      onRestoreSession={(id) => desk.changeConversation(() => {
        desk.restoreEmployeeSession(id);
        closeRail();
      })}
      onOpenMemory={setMemoryEmployee}
      onOpenDiscover={() => setDirectoryOpen(true)}
      onToggleFavorite={() => {
        // 收藏是个人偏好：只重拉 desk 让「收藏优先」排序生效，不动选择/会话/历史。
        void desk.refreshDesk();
      }}
    />
  );

  const inspector = (
    <WorkbenchInspector
      detail={detail}
      verification={{ cardHash: form.result?.cardHash, policyGeneration: form.result?.policyGeneration }}
    />
  );

  const center = (
    <WorkbenchCenter
      detail={detail}
      detailError={desk.active ? null : sessionCtl.detailError}
      detailRetrying={sessionCtl.detailRetrying}
      onRetryDetail={sessionCtl.retryDetail}
      sessionId={sessionId}
      live={isLive}
      running={running}
      sending={desk.active ? desk.starting : sessionCtl.startingChat}
      actingKey={autoGrant.actingKey}
      sessionAutoGrant={autoGrant.sessionAutoGrant}
      onDisableAutoGrant={autoGrant.disableAutoGrant}
      hideError={Boolean(aggregatedError)}
      starterPrompt={starter.prompt}
      starterCadence={starter.cadence}
      seedToken={starter.token}
      onSend={handleSend}
      onDraftChange={desk.onDraftChange}
      onCancel={() => void sessionCtl.cancel()}
      cancelConfirmation={cancelConfirmationText(t)}
      onDecide={autoGrant.handleDecide}
      onRetry={handleRetry}
      employeeDraft={desk.draft}
      employeeLinkStatus={desk.linkStatus}
      employeeAccessBusy={desk.active && desk.busy}
      employeeLinkMessage={desk.linkStatus ? desk.error : null}
      onRetryEmployeeLink={desk.refreshDesk}
      onExitEmployee={() => desk.changeConversation(desk.clearEmployeeLink)}
      onOpenInspector={() => {
        setInspectorOpen(true);
        setInspectorRequest((n) => n + 1);
      }}
    />
  );

  // 主内容区扣掉全局顶栏 + MainLayout 的上下 20px 内边距；时间线在 shell 内滚动，
  // Composer 固定底部。宽度由 WB UX 样式表按断点铺满。
  return (
    <div
      className="wb-ux-page wb2-page v4-page"
      data-theme={resolvedTheme}
      style={{ height: `calc(100vh - ${LAYOUT_TOKENS.headerHeight + 40}px)`, minHeight: 520 }}
    >
      <PageCanvas testId="workbench-page">
        {!desk.active && sessionCtl.historyTruncated ? historyTruncatedNotice(t) : null}
        <div className="wb-ux-page-strip"><DesktopAgentStrip /></div>
        <WorkbenchShell
          isMobile={isMobile}
          newConversation={!desk.active && !sessionId && !detail}
          railOpen={railOpen}
          inspectorOpen={inspectorOpen}
          rail={rail}
          center={center}
          inspector={inspector}
          error={aggregatedError}
          errorTitle={errorTitle}
          errorDescription={errorDescription}
          onRetry={aggregatedRetry}
          fallback={!desk.active && !terminal && !(sessionCtl.detailError && !detail) && streamStatus === 'polling'}
          working={running}
          streamStatus={sessionId && !terminal && !(sessionCtl.detailError && !detail) ? streamStatus : null}
          sessionCount={sessionCount}
          activeCount={activeCount}
          contextTitle={detail?.title?.trim() || null}
          inspectorRequest={inspectorRequest}
          pendingApprovals={detail?.approvalItems.filter((item) => item.status === 'pending').length ?? 0}
          onNewTask={handleNew}
          onOpenRail={() => setRailOpen(true)}
          onCloseRail={() => setRailOpen(false)}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onCloseInspector={() => setInspectorOpen(false)}
        />
      </PageCanvas>
      <EmployeeDraftGuard {...desk.guardProps} />
      <EmployeeMemoryDrawer
        employee={memoryEmployee}
        open={memoryEmployee !== null}
        onClose={() => setMemoryEmployee(null)}
      />
      <EmployeeDirectoryDrawer
        open={directoryOpen}
        onClose={() => setDirectoryOpen(false)}
        onChanged={() => {
          // 目录里星标/申请后刷新「我的员工」，关闭抽屉即可看到收藏置顶。
          void desk.refreshDesk();
        }}
      />
    </div>
  );
}

/**
 * 驾驶舱是 /workbench 的视图状态（P1.5 不新增一级路由）。拆成独立壳层后，
 * 聊天主组件的所有 Hook 仍无条件执行，避免条件 Hook 与函数体超长。
 */
export default function WorkbenchPage() {
  const [searchParams] = useSearchParams();
  return searchParams.get('view') === 'cockpit' ? <CockpitPage /> : <WorkbenchChatPage />;
}
