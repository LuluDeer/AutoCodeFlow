/**
 * 工作台单一流程：自然语言输入 → 会话时间线 → 审批/工具调用处置 → 完成。
 * 旧版草稿/预览确认双轨（LegacyFlow / planCard / draftCard / 下部折叠区）已下线；
 * 后端 convert/rewind 能力保留，但页面只提供一种 UI。
 * Console V5：样式由 console-v5.css（页面设计系统）+ workbench-v5.css（本页细节）
 * 承担；workbench-v2.css 只保留 wb2-primary / wb2-cta-token 与 v4-page 兼容钩子。
 * data-testid / wb-ux-* 钩子逐字保留。
 */
import '../styles/workbench-v2.css';
import '../styles/console-v5.css';
import '../styles/workbench-v5.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { PageCanvas } from '../components/ui/page-kit';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import WorkbenchSessionRail from '../components/workbench/WorkbenchSessionRail';
import DesktopAgentStrip from '../components/workbench/DesktopAgentStrip';
import { useIsMobile } from '../hooks/useIsMobile';
import { useWorkbenchForm } from '../hooks/workbench-form';
import {
  readWorkbenchAnchor,
  sessionAnchor,
  useWorkbenchSession,
  type WorkbenchAnchor,
} from '../hooks/useWorkbenchSession';
import WorkbenchCenter from './workbench/WorkbenchCenter';
import WorkbenchShell from './workbench/WorkbenchShell';
import type { ComposerDraft } from '../components/workbench/WorkbenchComposer';
import type { ComposerCadence } from './workbench/types-public';
import { isRecoverableStatus, isTerminalStatus } from './workbench/session-status';
import { classifyWorkbenchError, MODEL_SETTINGS_PATH } from './workbench/error-guidance';
import { LAYOUT_TOKENS } from '../theme/tokens';

type Starter = { prompt: string; kind: 'chat' | 'sop_authoring' | 'plan'; cadence: ComposerCadence; token: number };
const EMPTY_STARTER: Starter = { prompt: '', kind: 'chat', cadence: 'once', token: 0 };

/** USER 深链落回自己的工作台会话；后端地址函数保留，供深链构造与回归使用。 */
export function workbenchDraftPath(sessionId: string, sopId: string): string {
  const params = new URLSearchParams({ session: sessionId, draft: sopId });
  return `/workbench?${params.toString()}`;
}

const WORKBENCH_REPLAY_LIMIT = 5000;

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

/**
 * 会话列表首屏加载失败时的左栏：读不到 ≠ 0 条。
 * 标题仍叫「会话」，但计数显示「—」，并保留错误说明与重试入口。
 */
function WorkbenchSessionRailError({ error, onReload }: { error: string | null; onReload: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="cxwb-rail-body wb-ux-rail" data-testid="workbench-rail">
      <div className="cxwb-rail-head">
        <div className="cxwb-rail-title-row">
          <span className="cxwb-rail-title">{t('console.wb.sessions')}</span>
          <div className="cxwb-rail-tools">
            <span className="cxwb-rail-count" data-testid="workbench-rail-count">
              {t('workbench.session.countUnknown')}
            </span>
            <Button
              type="text"
              icon={<ReloadOutlined aria-hidden />}
              aria-label={t('workbench.session.reload')}
              onClick={onReload}
            />
          </div>
        </div>
      </div>
      <div className="cxwb-rail-scroll" data-testid="workbench-session-list">
        <div className="cxwb-rail-error">
          <span>{error}</span>
          <Button size="small" data-testid="workbench-rail-retry" onClick={onReload}>
            {t('workbench.session.reload')}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function WorkbenchPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [railOpen, setRailOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [actingKey, setActingKey] = useState<string | null>(null);
  // 窄屏下中栏的「检查面板」入口要打开的是抽屉（壳层自己持有抽屉状态），
  // 所以用序号把「用户点了」这个事件传下去，而不是只翻 inspectorOpen。
  const [inspectorRequest, setInspectorRequest] = useState(0);
  const [terminalNotice, setTerminalNotice] = useState<string | null>(null);
  const [starter, setStarter] = useState<Starter>(EMPTY_STARTER);
  const [restoredAnchor, setRestoredAnchor] = useState<WorkbenchAnchor | null>(() => readWorkbenchAnchor());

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

  const { detail, streamStatus, sessionId } = sessionCtl;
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

  const handleNew = () => {
    sessionCtl.reset();
    setRestoredAnchor(null);
    setTerminalNotice(null);
    setStarter((prev) => ({ ...EMPTY_STARTER, token: prev.token + 1 }));
    if (isMobile) setRailOpen(false);
  };

  const handleStarter = (value: Omit<Starter, 'token'>) => {
    setTerminalNotice(null);
    setStarter((prev) => ({ ...value, token: prev.token + 1 }));
    if (isMobile) setRailOpen(false);
  };

  const handleSend = (draft: ComposerDraft) => {
    if (rejectIfTerminal()) return;
    const context: Record<string, unknown> = {};
    if (draft.cadence !== 'once') context.cadence = draft.cadence;
    if (Object.keys(draft.params).length > 0) context.params = draft.params;
    if (draft.attachmentNames.length > 0) context.attachments = draft.attachmentNames;
    // 提问即出规则草案：同一句话并行走 previewPlan；不接 AI 开关，不声称 LLM 已理解。
    const cardParams: Record<string, string> = {};
    for (const [key, value] of Object.entries(draft.params)) {
      if (key.trim() && value.trim()) cardParams[key.trim()] = value.trim();
    }
    void form.previewFromDraft({
      goal: draft.prompt.trim(),
      cadence: draft.cadence,
      ...(Object.keys(cardParams).length > 0 ? { params: cardParams } : {}),
    });
    if (!sessionId || terminal) {
      void sessionCtl.startChat({
        prompt: draft.prompt,
        ...(Object.keys(context).length > 0 ? { context } : {}),
      });
    } else {
      void sessionCtl.sendMessage(draft.prompt, 'followup');
    }
  };

  // 会话级自动允许：仅前端策略，后端仍逐单收到 grant；策略随会话切换而重置。
  const [sessionAutoGrant, setSessionAutoGrant] = useState(false);
  const [autoGrantFailedKeys, setAutoGrantFailedKeys] = useState<string[]>([]);
  const autoGrantKeysRef = useRef<Set<string>>(new Set());
  const autoGrantAttemptRef = useRef<Set<string>>(new Set());
  const lastActionErrorRef = useRef<string | null>(null);
  useEffect(() => {
    autoGrantKeysRef.current = new Set();
    autoGrantAttemptRef.current = new Set();
    setAutoGrantFailedKeys([]);
    setSessionAutoGrant(false);
  }, [sessionId]);

  const handleDecide = (key: string, decision: 'grant' | 'deny' | 'withdraw' | 'grant-session') => {
    if (decision === 'grant-session') {
      setSessionAutoGrant(true);
      autoGrantAttemptRef.current.add(key);
    }
    setActingKey(key);
    void sessionCtl.decideApproval(key, decision === 'grant-session' ? 'grant' : decision).finally(() => setActingKey(null));
  };

  // 自动允许只处理「新出现且还没处置过」的待审批单；已处置的 key 永不重试，
  // 避免后端 409 循环。用户可随时点 Timeline 上的停止按钮关闭策略。
  useEffect(() => {
    if (!sessionAutoGrant || !detail) return;
    const pending = detail.approvalItems.filter(
      (item) => item.status === 'pending' && item.canDecide && !autoGrantKeysRef.current.has(item.approvalKey),
    );
    if (pending.length === 0) return;
    for (const item of pending) {
      autoGrantKeysRef.current.add(item.approvalKey);
      autoGrantAttemptRef.current.add(item.approvalKey);
    }
    pending.forEach((item) => handleDecide(item.approvalKey, 'grant'));
    // handleDecide 每次渲染重建但闭包语义稳定；列进依赖会让每个 SSE 帧重跑 effect。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionAutoGrant, detail]);

  // 自动允许失败不能永久停在「自动允许中」：把本轮已尝试的 key 从去重集合中摘掉，
  // 关掉策略并给出重试出口；重试时这些 key 会被重新处理。
  useEffect(() => {
    const previous = lastActionErrorRef.current;
    lastActionErrorRef.current = sessionCtl.actionError;
    if (!sessionCtl.actionError || previous === sessionCtl.actionError) return;
    if (autoGrantAttemptRef.current.size === 0) return;
    const failed = [...autoGrantAttemptRef.current];
    autoGrantAttemptRef.current.clear();
    for (const key of failed) autoGrantKeysRef.current.delete(key);
    setAutoGrantFailedKeys(failed);
    setSessionAutoGrant(false);
  }, [sessionCtl.actionError]);

  const retryAutoGrant = () => {
    setAutoGrantFailedKeys([]);
    setSessionAutoGrant(true);
  };

  const handleRetry = (text: string) => {
    if (rejectIfTerminal()) return;
    if (sessionId) void sessionCtl.sendMessage(text, 'followup');
  };

  const lastUserPrompt = [...(detail?.steps ?? [])].reverse().find((step) => step.role === 'user')?.content;
  const aggregatedError = autoGrantFailedKeys.length > 0
    ? t('workbench.approval.autoGrantPartialFailed')
    : terminalNotice ?? sessionCtl.error ?? sessionCtl.actionError ?? detail?.errorMessage ?? null;
  const aggregatedRetry = autoGrantFailedKeys.length > 0
    ? retryAutoGrant
    : detail?.errorMessage && lastUserPrompt
      ? () => handleRetry(lastUserPrompt)
      : undefined;

  // 技术错误串对普通用户不可执行：模型路由缺失时给出去配置的路径，
  // 原串降为次要信息（仍保留给排障，后端文案不动）。
  const errorKind = classifyWorkbenchError(aggregatedError);
  const errorTitle = errorKind === 'no_model_route' ? t('workbench.error.noModelTitle') : undefined;
  const errorDescription = errorKind === 'no_model_route' && aggregatedError ? (
    <div className="cxwb-error-guide">
      <span>{t('workbench.error.noModelDesc')}</span>
      <Link className="cxwb-error-guide-link" to={MODEL_SETTINGS_PATH}>
        {t('workbench.error.noModelConfigure')}
      </Link>
      <span className="cxwb-error-guide-raw">
        {t('workbench.error.rawDetail', { message: aggregatedError })}
      </span>
    </div>
  ) : undefined;

  // 顶栏口径：会话总数优先用分页 total，进行中按与左栏一致的活跃状态集统计。
  // 会话列表首屏失败时 sessions 恒为空、total 恒为 0——那是「读不到」不是「没有」，
  // 计数必须显示「—」而不是 0（与错误文案「这不代表没有历史会话」自洽）。
  const sessionsUnknown = sessionCtl.sessionsState === 'error';
  // 错误态用本地化「—」穿过 i18n 插值，渲染成「— 个会话 · — 个进行中」；
  // WorkbenchShell 的计数 props 已放宽为 number | string，无需类型逃逸。
  const unknownCount = t('workbench.session.countUnknown');
  const sessionCount = sessionCtl.sessionsTotal > 0 ? sessionCtl.sessionsTotal : sessionCtl.sessions.length;
  const activeCount = sessionCtl.sessions.filter(
    (item) => item.status === 'running' || item.status === 'waiting_input' || item.status === 'waiting_approval',
  ).length;

  const rail = sessionsUnknown ? (
    <WorkbenchSessionRailError error={sessionCtl.sessionsError} onReload={sessionCtl.reloadSessions} />
  ) : (
    <WorkbenchSessionRail
      sessions={sessionCtl.sessions}
      state={sessionCtl.sessionsState}
      error={sessionCtl.sessionsError}
      activeId={sessionId}
      onNew={handleNew}
      onStarter={handleStarter}
      onRestore={(id) => { sessionCtl.restore(id); if (isMobile) setRailOpen(false); }}
      onReload={sessionCtl.reloadSessions}
      total={sessionCtl.sessionsTotal}
      hasMore={sessionCtl.hasMoreSessions}
      loadingMore={sessionCtl.loadingMoreSessions}
      onLoadMore={sessionCtl.loadMoreSessions}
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
      sessionId={sessionId}
      live={isLive}
      running={running}
      sending={sessionCtl.startingChat}
      actingKey={actingKey}
      sessionAutoGrant={sessionAutoGrant}
      onDisableAutoGrant={() => setSessionAutoGrant(false)}
      hideError={Boolean(aggregatedError)}
      starterPrompt={starter.prompt}
      starterCadence={starter.cadence}
      seedToken={starter.token}
      onSend={handleSend}
      onCancel={() => void sessionCtl.cancel()}
      cancelConfirmation={cancelConfirmationText(t)}
      onDecide={handleDecide}
      onRetry={handleRetry}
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
      style={{ height: `calc(100vh - ${LAYOUT_TOKENS.headerHeight + 40}px)`, minHeight: 520 }}
    >
      <PageCanvas testId="workbench-page">
        {sessionCtl.historyTruncated ? historyTruncatedNotice(t) : null}
        <div className="wb-ux-page-strip"><DesktopAgentStrip /></div>
        <WorkbenchShell
          isMobile={isMobile}
          railOpen={railOpen}
          inspectorOpen={inspectorOpen}
          rail={rail}
          center={center}
          inspector={inspector}
          error={aggregatedError}
          errorTitle={errorTitle}
          errorDescription={errorDescription}
          onRetry={aggregatedRetry}
          fallback={!terminal && streamStatus === 'polling'}
          working={running}
          streamStatus={sessionId && !terminal ? streamStatus : null}
          sessionCount={sessionsUnknown ? unknownCount : sessionCount}
          activeCount={sessionsUnknown ? unknownCount : activeCount}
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
    </div>
  );
}
