/**
 * Console V5 —— 工作台主栏。
 *
 * 空态：目标输入 → 可编辑的起步示例。示例先填入，确认发送时才创建会话。
 * 会话态：一行会话头（标题 + meta chips + 工作态 + 检查入口）→ 时间线（独立滚动）
 * → 底部 Composer dock。所有 data-testid / i18n key / onSend 语义逐字保留。
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Spin } from 'antd';
import {
  BulbOutlined,
  EyeOutlined,
  FileSearchOutlined,
  FileTextOutlined,
  LoadingOutlined,
  MessageOutlined,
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
import WorkbenchSelectionQuoteBar from '../../components/workbench/WorkbenchSelectionQuoteBar';
import WorkbenchStructuredLaunchForm from '../../components/workbench/WorkbenchStructuredLaunchForm';
import type { BuiltinSlashCommandId } from '../../components/workbench/SlashCommandPopover';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import type { WorkbenchSessionDetail } from './types-public';
import { clip } from './format';
import { isTerminalStatus } from './session-status';
import type { EmployeeDeskItem } from '../../api/employee-desk';
import EmployeeLocalFileAccess from './EmployeeLocalFileAccess';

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
}: WorkbenchCenterProps) {
  const { t, i18n } = useTranslation();

  const insertExample = useRef<(example: string) => void>(null);
  const insertQuote = useRef<(text: string, options?: { replace?: boolean }) => void>(null);
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const suggestLabelId = useId();

  useEffect(() => {
    setCrystallizeOpen(false);
    setTraceOpen(false);
  }, [sessionId]);

  const handleTimelineQuote = useCallback((text: string) => {
    insertQuote.current?.(text);
  }, []);

  const handleSlashCommand = (commandId: BuiltinSlashCommandId) => {
    if (commandId === 'crystallize') {
      setCrystallizeOpen(true);
    } else if (commandId === 'trace') {
      setTraceOpen(true);
    } else if (commandId === 'fork') {
      document.querySelector<HTMLButtonElement>('[data-testid="session-branch-fork-btn"]')?.click();
    } else if (commandId === 'export') {
      document.querySelector<HTMLButtonElement>('[data-testid="session-report-export-button"]')?.click();
    }
  };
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

  const composer = (testId: string, hero: boolean) => (
    <div
      className={`cxwb-composer-dock wb-ux-composer-dock${hero ? ' cxwb-composer-dock--empty wb-ux-composer-dock--empty' : ''}`}
      data-testid={testId}
    >
      {!hero && messageQueueProps ? (
        <WorkbenchMessageQueue {...messageQueueProps} />
      ) : null}
      {!hero && activeSessionKey ? (
        <div style={{ marginBottom: 6 }}>
          <SessionAttachmentsBar
            sessionId={activeSessionKey}
            disabled={sessionTerminal}
            compact
            hideWhenNoSession
          />
        </div>
      ) : null}
      {!hero && activeSessionKey ? (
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
        sessionId={activeSessionKey || null}
        onSend={onSend}
        onDraftChange={onDraftChange}
        textOnly={Boolean(employeeDraft || employeeLinkStatus)}
        onCancel={onCancel}
        cancelConfirmation={cancelConfirmation}
        running={running}
        sending={sending}
        disabled={employeeLinkStatus !== undefined || employeeAccessBusy}
        initialPrompt={starterPrompt}
        initialCadence={starterCadence}
        seedToken={seedToken}
        hero={hero}
        insertExampleRef={hero ? insertExample : undefined}
        insertQuoteRef={insertQuote}
        employeeId={employeeDraft?.employeeId ?? null}
        hasSession={Boolean(activeSessionKey)}
        onSlashCommand={handleSlashCommand}
      />
    </div>
  );

  const starterTestId = (index: number, key: string) =>
    index === 0 ? 'workbench-empty-start' : `workbench-empty-quick-${key}`;

  if (!detail && !sessionId) {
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
              onFillPrompt={(generatedPrompt) => {
                insertQuote.current?.(generatedPrompt, { replace: true });
              }}
            />
          ) : null}

          {composer('workbench-empty-composer', true)}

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
          </div>
          ) : null}
        </div>
      </div>
    );
  }

  const sessionKey = detail?.sessionId ?? sessionId ?? '';
  // 请求失败不能伪装成「还没开始」：有错误且没有详情时用明确的不可用标题。
  const detailUnavailable = !detail && detailError != null;
  const title = detail?.title?.trim()
    || (detailUnavailable
      ? t('workbench.session.detailUnavailable')
      : `${t('workbench.session.status.pending')} · ${sessionKey.slice(0, 8)}`);
  const pending = detail ? detail.approvalItems.filter((item) => item.status === 'pending').length : 0;
  const initiator = initiatorOf(detail?.createdBy);
  const initiatorSep = (i18n.language || 'zh').startsWith('en') ? ': ' : '：';

  return (
    <div className="cxwb-center-body wb-ux-center-session">
      <div className="cxwb-center-head" title={title}>
        <div className="cxwb-center-head-main">
          <h2 className="cxwb-center-title">{title}</h2>
          <div className="cxwb-center-meta">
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
          </div>
        </div>
        <div className="cxwb-center-tools">
          {running ? (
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
      </div>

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
      />

      <div
        id="wb-ux-center-timeline"
        ref={timelineContainerRef}
        className="cxwb-center-scroll v4-col-scroll wb-ux-center-timeline"
        data-testid="workbench-center-timeline"
        tabIndex={-1}
      >
        {detail ? <EmployeeLocalFileAccess sessionId={sessionKey} kind={detail.kind} status={detail.status} /> : null}
        {detail ? (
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
          />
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
      </div>

      <WorkbenchSelectionQuoteBar
        containerRef={timelineContainerRef}
        disabled={!detail}
        onQuote={(quotedText) => {
          insertQuote.current?.(`${quotedText}\n\n`);
        }}
      />

      {composer('workbench-composer-dock', false)}
    </div>
  );
}
