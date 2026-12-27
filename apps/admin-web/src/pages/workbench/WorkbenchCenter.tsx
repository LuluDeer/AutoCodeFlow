// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 901 > 900、WorkbenchCenter@L193 函数体 783 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Console V5 —— 工作台主栏。
 *
 * 空态：目标输入 → 可编辑的起步示例。示例先填入，确认发送时才创建会话。
 * 会话态：一行会话头（标题 + meta chips + 工作态 + 检查入口）→ 时间线（独立滚动）
 * → 底部 Composer dock。所有 data-testid / i18n key / onSend 语义逐字保留。
 */
import { Component, Suspense, lazy, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Spin } from 'antd';
import {
  BulbOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FileSearchOutlined,
  FileTextOutlined,
  LoadingOutlined,
  MessageOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import WorkbenchComposer, { type ComposerDraft } from '../../components/workbench/WorkbenchComposer';
import WorkbenchTimeline, { type WorkbenchApprovalDecide } from '../../components/workbench/WorkbenchTimeline';
import WorkbenchSessionToolbar from '../../components/workbench/WorkbenchSessionToolbar';
import SessionAttachmentsBar from '../../components/workbench/SessionAttachmentsBar';
import WorkbenchPlanModeBar from '../../components/workbench/WorkbenchPlanModeBar';
import {
  WorkbenchMessageQueue,
  type WorkbenchMessageQueueProps,
} from '../../components/workbench/WorkbenchMessageQueue';
import WorkbenchStructuredLaunchForm from '../../components/workbench/WorkbenchStructuredLaunchForm';
import type { BuiltinSlashCommandId } from '../../components/workbench/SlashCommandPopover';
import MarkdownView from '../../components/MarkdownView';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import type { WorkbenchSessionDetail } from './types-public';
import { clip, formatTime } from './format';
import { isTerminalStatus } from './session-status';
import type { EmployeeDeskItem } from '../../api/employee-desk';
import EmployeeLocalFileAccess from './EmployeeLocalFileAccess';
import { DEFAULT_PROJECT_ID } from '../../constants/project';
import {
  createEphemeralSession,
  fetchUserWorkbenchPrefs,
  sendEphemeralMessage,
} from '../../api/ephemeralAndPrefs';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';
import type {
  ActiveEphemeralSessionState,
  EphemeralTurnView,
  WorkbenchPersonaEffectiveChange,
} from '../../components/workbench/ephemeralAndPrefsTypes';

const WorkbenchPersonaAndKnobsBar = lazy(
  () => import('../../components/workbench/WorkbenchPersonaAndKnobsBar'),
);
const EphemeralSessionBanner = lazy(
  () => import('../../components/workbench/EphemeralSessionBanner'),
);
const WorkbenchStarterGallery = lazy(
  () => import('../../components/workbench/WorkbenchStarterGallery'),
);
const WorkbenchConnectionBanner = lazy(
  () => import('../../components/workbench/WorkbenchConnectionBanner'),
);
const WorkbenchQuickMetricsStrip = lazy(
  () => import('../../components/workbench/WorkbenchQuickMetricsStrip'),
);
const SelectionQuotePopover = lazy(
  () => import('../../components/workbench/SelectionQuotePopover'),
);

class CenterOptionalWidgetBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * R31 · 会话发起人（`createdBy`）：后端存 `user:<username>` / `system:<...>` / null。
 * 展示剥内部 `user:` 前缀（与 AgentGrants 同口径）；缺失（旧单/未知）不渲染 chip，
 * 不伪造发起人。长度由调用处用 clip 截断，防撑爆会话头。
 */
function initiatorOf(createdBy: string | null | undefined): string | null {
  const raw = createdBy?.trim();
  if (!raw) return null;
  const cleaned = raw.startsWith('user:') ? raw.slice('user:'.length) : raw;
  const value = cleaned.trim();
  return value || null;
}

export interface WorkbenchCenterProps {
  detail: WorkbenchSessionDetail | null;
  /** 首屏详情请求失败（R10-02）：与列表失败态同范式，给出重试出口。 */
  detailError?: unknown | null;
  detailRetrying?: boolean;
  onRetryDetail?: () => void;
  /**
   * 已有会话（含刚提交、详情还在路上）的判据：只看 detail 会让「首发提交 →
   * 详情到达」之间闪回空态 hero，时间线容器与 composer 形态也跟着抖一帧。
   */
  sessionId?: string | null;
  live: boolean;
  running: boolean;
  sending: boolean;
  actingKey: string | null;
  sessionAutoGrant?: boolean;
  onDisableAutoGrant?: () => void;
  hideError?: boolean;
  starterPrompt: string;
  starterCadence: 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly';
  seedToken: number;
  onSend: (draft: ComposerDraft) => void | false | Promise<boolean>;
  onDraftChange?: (dirty: boolean) => void;
  onCancel: () => void;
  cancelConfirmation?: { description: string; okText: string; cancelText: string };
  onDecide: WorkbenchApprovalDecide;
  onRetry: (text: string) => void;
  onOpenInspector?: () => void;
  /** 员工会话草稿态（员工工位 v1）：null 表示通用态。 */
  employeeDraft?: EmployeeDeskItem | null;
  /** 退出员工草稿态，回到通用会话路径。 */
  onExitEmployee?: () => void;
  employeeLinkStatus?: 'loading' | 'error' | 'invalid';
  employeeAccessBusy?: boolean;
  employeeLinkMessage?: string | null;
  onRetryEmployeeLink?: () => void;
  /** 分支切换或复刻新会话时通知宿主切换（可携带续跑提示词）。 */
  onSelectSession?: (
    targetSessionId: string,
    options?: { followUpPrompt?: string | null },
  ) => void;
  /** 分支或资产变更后刷新会话列表。 */
  onSessionsChanged?: () => void;
  /** `ask_user` 卡片作答后刷新会话详情。 */
  onAskUserAnswered?: () => void;
  /** 运行中发送排队与 Steer 插队面板属性（无会话或终态传 null）。 */
  messageQueueProps?: WorkbenchMessageQueueProps | null;
  /** 可选项目作用域 UUID（用于 AI 参数策略级联与锁定态展示）。 */
  projectId?: string | null;
  /** 可选目录作用域 UUID（用于目录级默认参数继承）。 */
  folderId?: string | null;
  /** 跨会话检索跳转目标步骤序号。 */
  pendingJumpStepSeq?: number | null;
  /** 目标步骤定位完成后清理待跳转序号。 */
  onJumpStepConsumed?: () => void;
  /** 用户消息行内编辑并分叉成功后的回调。 */
  onUserMessageForked?: (forkedSessionId: string) => void;
  /** 实时流传输状态（供非侵入式连接健康条消费；缺省或终态时不显示）。 */
  streamStatus?: 'connecting' | 'live' | 'reconnecting' | 'polling' | null;
  /** 连接降级或重连态下点击「立即重连」的回调。 */
  onReconnectStream?: () => void;
}

function EmployeeLinkNotice({
  status, message, onRetry, onExit,
}: {
  status: NonNullable<WorkbenchCenterProps['employeeLinkStatus']>;
  message?: string | null;
  onRetry?: () => void;
  onExit?: () => void;
}) {
  const { t } = useTranslation();
  if (status === 'loading') return <div role="status">{t('workbench.employees.link.loading')}</div>;
  return (
    <>
      <p role="alert" data-testid="workbench-employee-link-error">
        {status === 'error' ? t('workbench.employees.link.loadFailed') : t('workbench.employees.link.invalid')}
        {message ? <span>{` · ${message}`}</span> : null}
      </p>
      {status === 'error' ? <Button autoInsertSpace={false} onClick={onRetry}>{t('workbench.action.retry')}</Button> : null}
      <Button onClick={onExit}>{t('workbench.employees.link.useAssistant')}</Button>
    </>
  );
}

export default function WorkbenchCenter({
  detail, detailError = null, detailRetrying = false, onRetryDetail,
  sessionId, live, running, sending, actingKey,
  sessionAutoGrant = false, onDisableAutoGrant, hideError = false,
  starterPrompt, starterCadence, seedToken,
  onSend, onDraftChange, onCancel, cancelConfirmation, onDecide, onRetry, onOpenInspector,
  employeeDraft = null, onExitEmployee, employeeLinkStatus, employeeAccessBusy, employeeLinkMessage, onRetryEmployeeLink,
  onSelectSession, onSessionsChanged, onAskUserAnswered, messageQueueProps = null,
  projectId = DEFAULT_PROJECT_ID, folderId = null,
  pendingJumpStepSeq = null, onJumpStepConsumed, onUserMessageForked,
  streamStatus = null, onReconnectStream,
}: WorkbenchCenterProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');

  const insertExample = useRef<(example: string) => void>(null);
  const insertQuote = useRef<(text: string, options?: { replace?: boolean }) => void>(null);
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [compactionPreviewOpen, setCompactionPreviewOpen] = useState(false);
  const [profilerOpen, setProfilerOpen] = useState(false);
  const [ephemeralSession, setEphemeralSession] =
    useState<ActiveEphemeralSessionState | null>(null);
  const [ephemeralTurns, setEphemeralTurns] = useState<EphemeralTurnView[]>([]);
  const [ephemeralSending, setEphemeralSending] = useState(false);
  const ephemeralTokenRef = useRef<string | null>(null);
  const ephemeralReqSeqRef = useRef(0);
  const ephemeralSendingRef = useRef(false);
  const ephemeralPrefTouchedRef = useRef(false);
  const [effectivePersona, setEffectivePersona] =
    useState<WorkbenchPersonaEffectiveChange | null>(null);
  const [ephemeralByDefault, setEphemeralByDefault] = useState(false);
  const suggestLabelId = useId();

  const resolvedProjectId =
    projectId === 'default' ? DEFAULT_PROJECT_ID : (projectId ?? DEFAULT_PROJECT_ID);

  const clearEphemeralState = useCallback(() => {
    ephemeralReqSeqRef.current += 1;
    ephemeralTokenRef.current = null;
    ephemeralSendingRef.current = false;
    setEphemeralSession(null);
    setEphemeralTurns([]);
    setEphemeralSending(false);
  }, []);

  useEffect(() => {
    setCrystallizeOpen(false);
    setTraceOpen(false);
    setCompactionPreviewOpen(false);
    setProfilerOpen(false);
    clearEphemeralState();
  }, [sessionId, clearEphemeralState]);

  const handleOpenCompactionPreview = useCallback(() => {
    setCompactionPreviewOpen(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    fetchUserWorkbenchPrefs(controller.signal)
      .then((prefs) => {
        if (
          !cancelled &&
          !ephemeralPrefTouchedRef.current &&
          typeof prefs?.ephemeralByDefault === 'boolean'
        ) {
          setEphemeralByDefault(prefs.ephemeralByDefault);
        }
      })
      .catch(() => {
        // Non-blocking preference hydration; keep default false when unavailable.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      ephemeralReqSeqRef.current += 1;
      ephemeralTokenRef.current = null;
      ephemeralSendingRef.current = false;
    };
  }, []);

  const handleEphemeralByDefaultChange = useCallback((enabled: boolean) => {
    ephemeralPrefTouchedRef.current = true;
    setEphemeralByDefault(enabled);
  }, []);

  const handleEffectivePersonaChange = useCallback(
    (change: WorkbenchPersonaEffectiveChange) => {
      setEffectivePersona(change);
    },
    [],
  );

  const handleComposerSend = useCallback(
    async (draft: ComposerDraft): Promise<boolean> => {
      const shouldAutoEphemeral =
        !ephemeralSession && !sessionId && !detail && ephemeralByDefault;
      if (!ephemeralSession && !shouldAutoEphemeral) {
        const res = await onSend(draft);
        return res !== false;
      }
      const content = draft.prompt.trim();
      if (!content || ephemeralSending || ephemeralSendingRef.current) return false;
      const reqSeq = ephemeralReqSeqRef.current + 1;
      ephemeralReqSeqRef.current = reqSeq;
      ephemeralSendingRef.current = true;
      setEphemeralSending(true);
      let activeToken: string | null = ephemeralSession?.token ?? null;
      const isCurrentRequest = () =>
        reqSeq === ephemeralReqSeqRef.current &&
        (activeToken === null || ephemeralTokenRef.current === activeToken); // constant-time-exempt: 页面内临时会话 token 引用一致性比较，非校验凭据
      try {
        if (!activeToken) {
          const created = await createEphemeralSession({
            title: clip(content, 48),
            ...(employeeDraft?.employeeId?.trim()
              ? { employeeId: employeeDraft.employeeId.trim() }
              : {}),
            ...(effectivePersona?.effective.modelRef?.trim()
              ? { modelRef: effectivePersona.effective.modelRef.trim() }
              : {}),
          });
          if (reqSeq !== ephemeralReqSeqRef.current) {
            return false;
          }
          const createdToken = created.token?.trim();
          if (!createdToken) {
            throw new Error(
              isEn ? 'Failed to start incognito session' : '启动无痕会话失败',
            );
          }
          activeToken = createdToken;
          ephemeralTokenRef.current = activeToken;
          setEphemeralTurns([]);
          setEphemeralSession({
            token: createdToken,
            title: created.title,
            expiresAt: created.expiresAt,
            ttlMinutes: created.ttlMinutes,
            turnCount: created.turnCount ?? 0,
            zeroPersistence: true,
            memoryExtractionDisabled: true,
          });
        }
        const resp = await sendEphemeralMessage(activeToken, { content });
        if (
          ephemeralTokenRef.current !== activeToken ||
          reqSeq !== ephemeralReqSeqRef.current
        ) {
          return false;
        }
        setEphemeralTurns((prev) => [...prev, resp.userTurn, resp.assistantTurn]);
        setEphemeralSession((prev) =>
          prev && prev.token === activeToken // constant-time-exempt: 页面内临时会话 token 引用一致性比较，非校验凭据
            ? {
                ...prev,
                expiresAt: resp.expiresAt || prev.expiresAt,
                turnCount: (prev.turnCount ?? 0) + 1,
              }
            : prev,
        );
        return true;
      } catch (err) {
        if (isCurrentRequest()) {
          message.error(
            getErrMsg(
              err,
              isEn ? 'Failed to send incognito message' : '发送无痕消息失败',
            ),
          );
        }
        return false;
      } finally {
        if (isCurrentRequest()) {
          ephemeralSendingRef.current = false;
          setEphemeralSending(false);
        }
      }
    },
    [
      detail,
      effectivePersona?.effective.modelRef,
      employeeDraft?.employeeId,
      ephemeralByDefault,
      ephemeralSending,
      ephemeralSession,
      isEn,
      onSend,
      sessionId,
    ],
  );

  const handleTimelineQuote = useCallback((text: string) => {
    insertQuote.current?.(text);
  }, []);

  const handleSelectionQuote = useCallback((quotedMarkdown: string) => {
    insertQuote.current?.(quotedMarkdown);
  }, []);

  const handleSelectionAskBtw = useCallback((rawText: string) => {
    insertQuote.current?.(`/btw ${rawText}`);
  }, []);

  const handleStructuredLaunchFill = useCallback((generatedPrompt: string) => {
    insertQuote.current?.(generatedPrompt, { replace: true });
  }, []);

  const handleUserMessageForked = useCallback(
    (forkedSessionId: string) => {
      if (onUserMessageForked) {
        onUserMessageForked(forkedSessionId);
        return;
      }
      onSessionsChanged?.();
      onSelectSession?.(forkedSessionId);
    },
    [onSelectSession, onSessionsChanged, onUserMessageForked],
  );

  const handleSlashCommand = useCallback((commandId: BuiltinSlashCommandId) => {
    if (commandId === 'crystallize') {
      setCrystallizeOpen(true);
    } else if (commandId === 'trace') {
      setTraceOpen(true);
    } else if (commandId === 'fork') {
      document.querySelector<HTMLButtonElement>('[data-testid="session-branch-fork-btn"]')?.click();
    } else if (commandId === 'export') {
      document.querySelector<HTMLButtonElement>('[data-testid="session-report-export-button"]')?.click();
    }
  }, []);
  const quickStarts = [
    {
      key: 'summarize',
      label: t('workbench.starter.summarize.label'),
      benefit: t('console.wb.starter.summarize.benefit'),
      prompt: t('workbench.starter.summarize.prompt'),
      icon: <MessageOutlined aria-hidden />,
    },
    {
      key: 'sop',
      label: t('workbench.starter.sop.label'),
      benefit: t('console.wb.starter.sop.benefit'),
      prompt: t('workbench.starter.sop.prompt'),
      icon: <FileTextOutlined aria-hidden />,
    },
    {
      key: 'plan',
      label: t('workbench.starter.plan.label'),
      benefit: t('console.wb.starter.plan.benefit'),
      prompt: t('workbench.starter.plan.prompt'),
      icon: <BulbOutlined aria-hidden />,
    },
    {
      key: 'review',
      label: t('workbench.v2.starterReview'),
      benefit: t('console.wb.starter.review.benefit'),
      prompt: t('workbench.v2.starterReviewPrompt'),
      icon: <FileSearchOutlined aria-hidden />,
    },
  ];


  const activeSessionKey = detail?.sessionId ?? sessionId ?? '';
  const sessionTerminal = Boolean(detail && isTerminalStatus(detail.status));
  const isEphemeralActive = ephemeralSession !== null;

  const composer = (testId: string, hero: boolean) => (
    <div
      className={`cxwb-composer-dock wb-ux-composer-dock${hero ? ' cxwb-composer-dock--empty wb-ux-composer-dock--empty' : ''}`}
      data-testid={testId}
    >
      {!hero && !isEphemeralActive && messageQueueProps ? (
        <WorkbenchMessageQueue {...messageQueueProps} />
      ) : null}
      {!hero && !isEphemeralActive && activeSessionKey ? (
        <div style={{ marginBottom: 6 }}>
          <SessionAttachmentsBar
            sessionId={activeSessionKey}
            disabled={sessionTerminal}
            compact
            hideWhenNoSession
          />
        </div>
      ) : null}
      {!hero && !isEphemeralActive && activeSessionKey ? (
        <div style={{ marginBottom: 6 }}>
          <WorkbenchPlanModeBar
            sessionId={activeSessionKey}
            sessionKind={detail?.kind ?? null}
            sessionTitle={detail?.title ?? null}
            disabled={sessionTerminal}
            refreshKey={detail?.stepCount ?? detail?.steps.length ?? 0}
          />
        </div>
      ) : null}
      <WorkbenchComposer
        sessionId={isEphemeralActive ? null : (activeSessionKey || null)}
        onSend={handleComposerSend}
        onDraftChange={onDraftChange}
        textOnly={Boolean(employeeDraft || employeeLinkStatus || isEphemeralActive)}
        onCancel={onCancel}
        cancelConfirmation={cancelConfirmation}
        running={isEphemeralActive ? false : running}
        sending={isEphemeralActive ? ephemeralSending : (sending || ephemeralSending)}
        disabled={employeeLinkStatus !== undefined || employeeAccessBusy}
        initialPrompt={starterPrompt}
        initialCadence={starterCadence}
        seedToken={seedToken}
        hero={hero}
        insertExampleRef={hero ? insertExample : undefined}
        insertQuoteRef={insertQuote}
        employeeId={employeeDraft?.employeeId ?? null}
        hasSession={!isEphemeralActive && Boolean(activeSessionKey)}
        onSlashCommand={handleSlashCommand}
      />
    </div>
  );

  const ephemeralBanner = (
    <EphemeralSessionBanner
      session={ephemeralSession}
      employeeId={employeeDraft?.employeeId ?? null}
      modelRef={effectivePersona?.effective.modelRef ?? null}
      busy={isEphemeralActive ? ephemeralSending : (running || sending || ephemeralSending)}
      onStarted={(created) => {
        ephemeralReqSeqRef.current += 1;
        ephemeralTokenRef.current = created.token;
        ephemeralSendingRef.current = false;
        setEphemeralSending(false);
        setEphemeralTurns([]);
        setEphemeralSession({
          token: created.token,
          title: created.title,
          expiresAt: created.expiresAt,
          ttlMinutes: created.ttlMinutes,
          turnCount: created.turnCount ?? 0,
          zeroPersistence: true,
          memoryExtractionDisabled: true,
        });
      }}
      onWiped={() => clearEphemeralState()}
      onExpired={() => clearEphemeralState()}
      onPromoted={(newSessionId) => {
        clearEphemeralState();
        onSessionsChanged?.();
        onSelectSession?.(newSessionId);
      }}
    />
  );

  const starterTestId = (index: number, key: string) =>
    index === 0 ? 'workbench-empty-start' : `workbench-empty-quick-${key}`;

  if (!detail && !sessionId && !isEphemeralActive) {
    return (
      <div className="cxwb-center-body cxwb-center-empty wb-ux-center-empty">
        <div className="cxwb-hero">
          {employeeDraft ? (
            <div className="cxwb-employee-chip" data-testid="workbench-employee-chip">
              <span className="cxwb-employee-chip-name">
                {t('workbench.employees.chatWith', {
                  name: employeeDraft.name,
                  title: employeeDraft.title ?? '',
                })}
              </span>
              <button
                type="button"
                className="cxwb-employee-chip-exit"
                data-testid="workbench-employee-exit"
                aria-label={t('workbench.employees.exit')}
                onClick={onExitEmployee}
              >
                ×
              </button>
            </div>
          ) : null}
          {employeeLinkStatus ? <EmployeeLinkNotice status={employeeLinkStatus} message={employeeLinkMessage} onRetry={onRetryEmployeeLink} onExit={onExitEmployee} /> : (
          <div className="cxwb-hero-head">
            <h2 className="cxwb-hero-title">{t('workbench.empty.title')}</h2>
            <p className="cxwb-hero-desc">{t('workbench.empty.desc')}</p>
          </div>)}

          {employeeDraft && !employeeLinkStatus ? (
            <WorkbenchStructuredLaunchForm
              employeeId={employeeDraft.employeeId}
              versionId={employeeDraft.currentVersion?.id ?? null}
              disabled={sending || running || employeeAccessBusy}
              onFillPrompt={handleStructuredLaunchFill}
            />
          ) : null}

          {composer('workbench-empty-composer', true)}

          {!employeeLinkStatus ? (
            <CenterOptionalWidgetBoundary>
              <Suspense fallback={null}>
                <div
                  data-testid="workbench-empty-ephemeral-strip"
                  data-ephemeral-default={ephemeralByDefault ? 'true' : 'false'}
                  style={{ marginTop: 10 }}
                >
                  {ephemeralBanner}
                </div>
              </Suspense>
            </CenterOptionalWidgetBoundary>
          ) : null}

          {!employeeDraft && !employeeLinkStatus ? (
          <div className="cxwb-suggest-block">
            <div className="cxwb-suggest-label" id={suggestLabelId}>{t('console.wb.suggestTitle')}</div>
            <div
              className="cxwb-suggest acf-motion-stagger"
              role="group"
              aria-label={t('workbench.starter.title')}
              data-testid="workbench-center-empty"
            >
              {quickStarts.map((item, index) => (
                <button
                  key={item.key}
                  type="button"
                  className="cxwb-suggest-item"
                  data-testid={starterTestId(index, item.key)}
                  aria-describedby={suggestLabelId}
                  title={item.prompt}
                  disabled={sending || running || employeeAccessBusy}
                  onClick={() => insertExample.current?.(item.prompt)}
                >
                  <span className="cxwb-suggest-icon" aria-hidden="true">{item.icon}</span>
                  <span className="cxwb-suggest-body">
                    <span className="cxwb-suggest-title">{item.label}</span>
                    <span className="cxwb-suggest-desc">{item.benefit}</span>
                  </span>
                </button>
              ))}
            </div>
            <CenterOptionalWidgetBoundary>
              <Suspense fallback={null}>
                <div style={{ marginTop: 12 }}>
                  <WorkbenchStarterGallery
                    compact
                    disabled={sending || running || employeeAccessBusy}
                    onSelectStarter={(promptText) => insertExample.current?.(promptText)}
                  />
                </div>
              </Suspense>
            </CenterOptionalWidgetBoundary>
          </div>
          ) : null}
        </div>
      </div>
    );
  }

  const sessionKey = detail?.sessionId ?? sessionId ?? '';
  // 请求失败不能伪装成「还没开始」：有错误且没有详情时用明确的不可用标题。
  const detailUnavailable = !detail && detailError != null;
  const title = isEphemeralActive
    ? (ephemeralSession.title?.trim() || (isEn ? 'Incognito Session' : '无痕隐私会话'))
    : (detail?.title?.trim()
      || (detailUnavailable
        ? t('workbench.session.detailUnavailable')
        : `${t('workbench.session.status.pending')} · ${sessionKey.slice(0, 8)}`));
  const pending = detail ? detail.approvalItems.filter((item) => item.status === 'pending').length : 0;
  const initiator = initiatorOf(detail?.createdBy);
  const initiatorSep = isEn ? ': ' : '：';

  return (
    <div className="cxwb-center-body wb-ux-center-session">
      <div className="cxwb-center-head" title={title} style={{ position: 'relative' }}>
        <div className="cxwb-center-head-main">
          <h2 className="cxwb-center-title">{title}</h2>
          <div className="cxwb-center-meta">
            {isEphemeralActive ? (
              <span
                className="cx-chip cxwb-meta-chip cxwb-meta-chip--incognito"
                data-testid="workbench-center-ephemeral-chip"
              >
                <EyeInvisibleOutlined aria-hidden="true" style={{ marginInlineEnd: 4 }} />
                {isEn ? 'Incognito · Zero persistence' : '无痕模式 · 零持久化'}
              </span>
            ) : (
              <>
                <span className="cx-chip cxwb-meta-chip cxwb-meta-chip--id">
                  {t('workbench.session.id', { id: sessionKey.slice(0, 8) })}
                </span>
                {detail?.phase ? (
                  <span className="cx-chip cxwb-meta-chip cxwb-meta-chip--phase" title={`${t('workbench.inspector.phase')}: ${detail.phase}`}>
                    <span className="cxwb-meta-chip-key">{t('workbench.inspector.phase')}</span>
                    <span className="cxwb-meta-chip-val">{detail.phase}</span>
                  </span>
                ) : null}
                {initiator ? (
                  /* 次要 chip：容器查询只隐藏 --id / --phase 两档；本切片无 CSS 写域，
                     故复用 --phase 让它在窄栏一并让位（保留 --initiator 语义类）。 */
                  <span
                    className="cx-chip cxwb-meta-chip cxwb-meta-chip--initiator cxwb-meta-chip--phase"
                    data-testid="workbench-center-initiator"
                    title={`${t('workbench.session.initiator')}${initiatorSep}${initiator}`}
                  >
                    <span className="cxwb-meta-chip-key">{t('workbench.session.initiator')}{initiatorSep}</span>
                    <span className="cxwb-meta-chip-val">{clip(initiator, 40)}</span>
                  </span>
                ) : null}
                {pending > 0 ? (
                  <span className="cx-chip cxwb-meta-chip cxwb-meta-chip--warn">
                    {t('workbench.approval.pendingCount', { count: pending })}
                  </span>
                ) : null}
              </>
            )}
          </div>
        </div>
        <div className="cxwb-center-tools">
          {!isEphemeralActive && running ? (
            <span className="cxwb-working" data-testid="workbench-working-indicator" aria-live="polite">
              <LoadingOutlined aria-hidden />
              {t('workbench.session.status.running')}
            </span>
          ) : null}
          {onOpenInspector ? (
            <Button
              size="small"
              className="cxwb-toggle"
              data-testid="workbench-center-inspector-toggle"
              aria-label={t('workbench.layout.inspector')}
              title={t('workbench.layout.inspector')}
              icon={<EyeOutlined aria-hidden />}
              onClick={onOpenInspector}
            >
              <span className="cxwb-toggle-label">{t('workbench.layout.inspector')}</span>
            </Button>
          ) : null}
        </div>
        {!isEphemeralActive && running && live ? (
          <span
            className="acf-shimmer-bar acf-shimmer-bar--sm acf-shimmer-bar--info"
            data-testid="workbench-live-shimmer"
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              borderRadius: 0,
              pointerEvents: 'none',
            }}
          />
        ) : null}
      </div>

      {!isEphemeralActive ? (
        <WorkbenchSessionToolbar
          sessionId={sessionKey || null}
          detail={detail}
          running={running}
          employeeId={employeeDraft?.employeeId ?? null}
          onSelectSession={onSelectSession}
          onSessionsChanged={onSessionsChanged}
          crystallizeOpen={crystallizeOpen}
          onCrystallizeOpenChange={setCrystallizeOpen}
          traceOpen={traceOpen}
          onTraceOpenChange={setTraceOpen}
          compactionPreviewOpen={compactionPreviewOpen}
          onCompactionPreviewOpenChange={setCompactionPreviewOpen}
          profilerOpen={profilerOpen}
          onProfilerOpenChange={setProfilerOpen}
        />
      ) : null}

      {!isEphemeralActive && detail ? (
        <CenterOptionalWidgetBoundary>
          <Suspense fallback={null}>
            <WorkbenchQuickMetricsStrip
              detail={detail}
              running={running}
              onOpenProfiler={() => setProfilerOpen(true)}
            />
          </Suspense>
        </CenterOptionalWidgetBoundary>
      ) : null}

      <CenterOptionalWidgetBoundary>
        <Suspense fallback={null}>
          <div
            data-testid="workbench-persona-ephemeral-strip"
            data-active-preset={effectivePersona?.activePreset?.id ?? undefined}
            data-ephemeral-default={ephemeralByDefault ? 'true' : 'false'}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 6,
              padding: '4px 16px',
              flexShrink: 0,
            }}
          >
            <WorkbenchPersonaAndKnobsBar
              projectId={resolvedProjectId}
              folderId={folderId}
              sessionId={sessionKey || null}
              disabled={running || ephemeralSending}
              onEffectiveChange={handleEffectivePersonaChange}
              onEphemeralByDefaultChange={handleEphemeralByDefaultChange}
            />
            {ephemeralBanner}
          </div>
        </Suspense>
      </CenterOptionalWidgetBoundary>

      <div
        id="wb-ux-center-timeline"
        ref={timelineContainerRef}
        className="cxwb-center-scroll v4-col-scroll wb-ux-center-timeline"
        data-testid="workbench-center-timeline"
        tabIndex={-1}
      >
        {isEphemeralActive ? (
          <div
            className="cxwb-timeline wb-ux-timeline"
            data-testid="workbench-ephemeral-timeline"
            style={{ padding: '16px 20px' }}
          >
            {ephemeralTurns.length === 0 ? (
              <div
                data-testid="workbench-ephemeral-empty"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  padding: '40px 16px',
                  color: 'var(--acf-color-text-secondary)',
                  textAlign: 'center',
                }}
              >
                <EyeInvisibleOutlined style={{ fontSize: 22 }} aria-hidden="true" />
                <div style={{ fontWeight: 600, color: 'var(--acf-color-text)' }}>
                  {isEn ? 'Zero-Persistence Incognito Mode' : '零持久化无痕会话'}
                </div>
                <div style={{ maxWidth: 440, fontSize: 13 }}>
                  {isEn
                    ? 'Messages stay strictly in ephemeral memory and are never written to PostgreSQL or knowledge memory. Promote or wipe at any time.'
                    : '对话正文仅驻留服务端内存，绝不写入数据库或知识记忆；可随时转正为正式会话或立即零化擦除。'}
                </div>
              </div>
            ) : (
              <div className="cxwb-timeline-flow">
                {ephemeralTurns.map((turn) => {
                  const isUser = turn.role === 'user';
                  return (
                    <div
                      key={`ephemeral-${turn.seq}-${turn.role}`}
                      data-testid="workbench-ephemeral-turn"
                      data-role={turn.role}
                      className={`cxwb-msg ${isUser ? 'cxwb-msg--user' : 'cxwb-msg--assistant'}`}
                    >
                      <span className="cxwb-msg-avatar" aria-hidden="true">
                        {isUser ? <UserOutlined /> : <ThunderboltOutlined />}
                      </span>
                      <div className="cxwb-msg-main">
                        <div className="cxwb-msg-head">
                          <span className="cxwb-msg-role">
                            {isUser ? t('workbench.role.user') : t('workbench.role.assistant')}
                          </span>
                          <span className="cxwb-msg-time">{formatTime(turn.createdAt)}</span>
                        </div>
                        <div className="cxwb-msg-body">
                          <MarkdownView source={turn.content} />
                        </div>
                      </div>
                    </div>
                  );
                })}
                {ephemeralSending ? (
                  <div className="cxwb-msg cxwb-msg--assistant" role="status" aria-live="polite">
                    <span className="cxwb-msg-avatar" aria-hidden="true">
                      <LoadingOutlined />
                    </span>
                    <div className="cxwb-msg-main">
                      <span className="cxwb-msg-time">
                        {isEn ? 'Generating incognito reply…' : '正在生成无痕回复…'}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : (
          <>
            {detail ? <EmployeeLocalFileAccess sessionId={sessionKey} kind={detail.kind} status={detail.status} /> : null}
            {detail ? (
              <>
                <CenterOptionalWidgetBoundary>
                  <Suspense fallback={null}>
                    <WorkbenchConnectionBanner
                      state={
                        running &&
                        !sessionTerminal &&
                        streamStatus &&
                        streamStatus !== 'live'
                          ? streamStatus
                          : 'live'
                      }
                      reconnecting={detailRetrying}
                      onReconnect={onReconnectStream ?? onRetryDetail}
                    />
                  </Suspense>
                </CenterOptionalWidgetBoundary>
                <WorkbenchTimeline
                  detail={detail}
                  live={live}
                  running={running}
                  actingKey={actingKey}
                  sessionAutoGrant={sessionAutoGrant}
                  onDisableAutoGrant={onDisableAutoGrant}
                  hideError={hideError}
                  onDecide={onDecide}
                  onRetry={onRetry}
                  onQuote={handleTimelineQuote}
                  onAskUserAnswered={onAskUserAnswered}
                  onSelectSession={
                    onSelectSession ? (sid) => onSelectSession(sid) : undefined
                  }
                  pendingJumpStepSeq={pendingJumpStepSeq}
                  onJumpStepConsumed={onJumpStepConsumed}
                  onUserMessageForked={handleUserMessageForked}
                  onOpenCompactionPreview={handleOpenCompactionPreview}
                />
              </>
            ) : detailError != null ? (
              <div
                className="cxwb-center-error"
                data-testid="workbench-detail-error"
                aria-busy={detailRetrying || undefined}
                style={{ paddingTop: 8 }}
              >
                <StateError
                  error={detailError}
                  title={t('workbench.session.detailLoadFail')}
                  onRetry={onRetryDetail}
                />
                {detailRetrying ? (
                  <div
                    className="cxwb-center-loading cxwb-center-retrying"
                    role="status"
                    aria-live="polite"
                    data-testid="workbench-detail-retrying"
                  >
                    <Spin size="small" />
                    <span>{t('workbench.session.detailRetrying')}</span>
                  </div>
                ) : null}
              </div>
            ) : (
              <div
                className="cxwb-center-loading cxwb-center-loading--skeleton"
                role="status"
                aria-live="polite"
                data-testid="workbench-detail-loading"
              >
                <PageSkeleton variant="timeline" />
              </div>
            )}
          </>
        )}
      </div>

      <CenterOptionalWidgetBoundary>
        <Suspense fallback={null}>
          <SelectionQuotePopover
            containerRef={timelineContainerRef}
            disabled={isEphemeralActive || !detail}
            onQuoteToComposer={handleSelectionQuote}
            onAskBtw={handleSelectionAskBtw}
          />
        </Suspense>
      </CenterOptionalWidgetBoundary>

      {composer('workbench-composer-dock', false)}
    </div>
  );
}
