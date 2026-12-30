import { useEffect, useRef, type RefObject } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Space,
  Table,
  Tabs,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlayCircleOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import StateError from '../../components/StateError';
import AgentSessionOutcome from '../../components/AgentSessionOutcome';
import { CancelAttribution } from '../../components/feedback/CancelAttribution';
import AgentStepProgress from '../../components/AgentStepProgress';
import SessionGrantsPanel from '../../components/agent/SessionGrantsPanel';
import SessionGrantRevocationsPanel from '../../components/agent/SessionGrantRevocationsPanel';
import { incidentTitleWithTaskName, isIncident } from '../../utils/incident';
import { isModelRouteBlockedError } from '../../utils/model-route-error';
import type {
  AgentApproval,
  AgentSession,
  AgentStep,
  AgentToolCall,
} from '../../api/agent';
import type {
  AgentLiveState,
  AgentSessionStreamStatus,
} from '../../hooks/useAgentSessionLiveSession';
import { useStallWatchdogTimer, type StallWatchdogClock } from '../../hooks/useStallWatchdogTimer';
import { agentKindLabel } from './sessionLabels';
import { SessionOverview } from './SessionOverview';
import SessionControlPanel from './SessionControlPanel';
import { detailTableProps } from './DetailColumns';
import { AgentSessionLiveBanner } from './liveBannerModel';
import TranscriptExportButton from './TranscriptExportButton';

const { Text, Paragraph } = Typography;

/** G4：把 createdBy 的机器形态翻成可读文本（用户 / 系统主体）。 */
function actorLabel(raw: string, t: TFunction): string {
  if (raw.startsWith('user:')) return raw.slice('user:'.length);
  if (raw.startsWith('system:')) {
    return t('agents.actorSystem', { name: raw.slice('system:'.length) });
  }
  return raw;
}

const ACTIVE_SESSION_STATUSES = new Set(['pending', 'running', 'waiting_input']);

export interface SessionStallWatchdogBannerProps {
  t: TFunction;
  sessionId: string | null;
  detail: AgentSession | null;
  detailState: 'loading' | 'ready' | 'error';
  live: AgentLiveState;
  stepsCount: number;
  toolCallsCount: number;
  approvals: AgentApproval[];
  onRefreshSession: (id: string) => void;
  clock?: StallWatchdogClock;
}

/** R111-Y3：真实定时器驱动 watchdog，区分「等待审批」与「真卡住」的可见反馈。 */
export function SessionStallWatchdogBanner({
  t, sessionId, detail, detailState, live, stepsCount, toolCallsCount, approvals, onRefreshSession, clock,
}: SessionStallWatchdogBannerProps) {
  const effectiveStatus = live.status ?? detail?.status ?? '';
  const active = Boolean(sessionId) && detailState === 'ready' && ACTIVE_SESSION_STATUSES.has(effectiveStatus);
  const { state, verdict, touch } = useStallWatchdogTimer({
    executionId: sessionId, enabled: active, clock,
  });
  const progressKey = `${live.lastSeq}|${stepsCount}|${toolCallsCount}|${detail?.updatedAt ?? ''}`;
  const pendingApprovalKey = approvals.filter((a) => a.status === 'pending').map((a) => a.id).join(',');
  // 初值留空：首拍 effect 必须把已有待审批与进展事件送进 watchdog，不能漏判。
  const prevRef = useRef({ progressKey: '', pendingApprovalKey: '' });

  useEffect(() => {
    if (!active || !sessionId) return;
    const prev = prevRef.current;
    const now = clock?.now() ?? Date.now();
    if (progressKey !== prev.progressKey) touch({ atMs: now, kind: 'progress' });
    if (pendingApprovalKey !== prev.pendingApprovalKey) {
      const ids = pendingApprovalKey ? pendingApprovalKey.split(',') : [];
      if (ids.length > 0) {
        for (const approvalId of ids) touch({ atMs: now, kind: 'approval-wait', approvalId });
      } else {
        touch({ atMs: now, kind: 'approval-resume' });
      }
    }
    prevRef.current = { progressKey, pendingApprovalKey };
  }, [active, sessionId, progressKey, pendingApprovalKey, touch, clock]);

  if (!active) return null;
  if (verdict.kind === 'waiting-approval') {
    return (
      <Alert
        type="warning"
        showIcon
        role="status"
        data-testid="session-stall-watchdog-banner"
        data-stall-verdict="waiting-approval"
        data-real-stall="false"
        data-pending-approval-count={state.pendingApprovalCount}
        title={`${t('agents.approvalBadge')} (${state.pendingApprovalCount})`}
      />
    );
  }
  if (verdict.kind === 'idle-warning' || verdict.kind === 'stalled') {
    return (
      <Alert
        type={verdict.kind === 'stalled' ? 'error' : 'warning'}
        showIcon
        role={verdict.kind === 'stalled' ? 'alert' : 'status'}
        data-testid="session-stall-watchdog-banner"
        data-stall-verdict={verdict.kind}
        data-real-stall={verdict.isRealStall ? 'true' : 'false'}
        title={`${t('agents.stalled.label')} · ${Math.floor(verdict.elapsedMs / 60_000)}m`}
        action={<Button size="small" onClick={() => { if (sessionId) onRefreshSession(sessionId); }}>{t('agents.approvalsRetry')}</Button>}
      />
    );
  }
  return null;
}

interface SessionMetaTabProps {
  detail: AgentSession;
  t: TFunction;
}

function SessionMetaTab({ detail, t }: SessionMetaTabProps) {
  const { token } = theme.useToken();
  const preStyle = {
    overflow: 'auto' as const,
    fontSize: 12,
    padding: 8,
    borderRadius: 6,
    background: token.colorFillTertiary,
    border: `1px solid ${token.colorBorderSecondary}`,
    fontFamily: 'var(--font-mono)',
  };

  return (
    <>
      <Paragraph>
        <Text type="secondary">{t('agents.scopeLabel')}</Text>
      </Paragraph>
      <pre style={{ ...preStyle, maxHeight: 200 }}>
        {JSON.stringify(detail.scopeJson ?? {}, null, 2)}
      </pre>
      <Paragraph>
        <Text type="secondary">{t('agents.contextLabel')}</Text>
      </Paragraph>
      <pre style={{ ...preStyle, maxHeight: 240 }}>
        {JSON.stringify(detail.contextJson ?? {}, null, 2)}
      </pre>
      {detail.resultJson && (
        <>
          <Paragraph>
            <Text type="secondary">{t('agents.resultLabel')}</Text>
          </Paragraph>
          <pre style={{ ...preStyle, maxHeight: 240 }}>
            {JSON.stringify(detail.resultJson, null, 2)}
          </pre>
        </>
      )}
    </>
  );
}

export interface SessionDetailDrawerProps {
  t: TFunction;
  isMobile: boolean;
  sessionId: string | null;
  validId: string | null;
  detail: AgentSession | null;
  detailState: 'loading' | 'ready' | 'error';
  detailError: unknown;
  approvalsState: 'loading' | 'ready' | 'error';
  approvals: AgentApproval[];
  visibleApprovals: AgentApproval[];
  approvalKey: string | null;
  steps: AgentStep[];
  toolCalls: AgentToolCall[] | undefined;
  childrenSessions: AgentSession[];
  stalledOnly: boolean;
  tab: string;
  resumable: boolean;
  resuming: boolean;
  exporting: boolean;
  streamStatus: AgentSessionStreamStatus;
  live: AgentLiveState;
  revocationRefreshToken: number;
  stepColumns: ColumnsType<AgentStep>;
  toolColumns: ColumnsType<AgentToolCall>;
  approvalColumns: ColumnsType<AgentApproval>;
  childColumns: ColumnsType<AgentSession>;
  drawerContentRef: RefObject<HTMLDivElement | null>;
  onAfterOpenChange: (open: boolean) => void;
  onClose: () => void;
  onSelectTab: (key: string) => void;
  onConfirmResume: () => void;
  onRetryDetail: () => void;
  onRefreshSession: (id: string) => Promise<void>;
  onExportTranscript: () => void;
  onRevocationChanged: () => void;
}

export function SessionDetailDrawer({
  t,
  isMobile,
  sessionId,
  validId,
  detail,
  detailState,
  detailError,
  approvalsState,
  approvals,
  visibleApprovals,
  approvalKey,
  steps,
  toolCalls,
  childrenSessions,
  stalledOnly,
  tab,
  resumable,
  resuming,
  exporting,
  streamStatus,
  live,
  revocationRefreshToken,
  stepColumns,
  toolColumns,
  approvalColumns,
  childColumns,
  drawerContentRef,
  onAfterOpenChange,
  onClose,
  onSelectTab,
  onConfirmResume,
  onRetryDetail,
  onRefreshSession,
  onExportTranscript,
  onRevocationChanged,
}: SessionDetailDrawerProps) {
  // R171（P2-1）：三页签共用兜底——读取中「读取中…」，失败「读取失败 + 重试」。
  const detailTabFallback = detailState === 'loading' ? (
    <Text type="secondary">{t('agents.detailLoading')}</Text>
  ) : (
    <Space size={8} wrap>
      <Text type="danger">{t('agents.detailReadFailed')}</Text>
      <Button size="small" onClick={onRetryDetail}>
        {t('agents.detailRetry')}
      </Button>
    </Space>
  );

  const detailTitle = detail?.title
    ? incidentTitleWithTaskName(detail, detail.title)
    : null;
  const maxTitleLen = isMobile ? 20 : 72;
  const longTitle = Boolean(detailTitle && detailTitle.length > maxTitleLen);
  const drawerTitle =
    detail && !longTitle
      ? (detailTitle ?? `${agentKindLabel(detail.kind, t)} · ${detail.id.slice(0, 8)}`)
      : t('agents.detailHeading');

  const pendingCount = approvals.filter((a) => a.status === 'pending').length;

  const renderMissingDetail = () => {
    if (validId === null) {
      return (
        <Text type="danger" role="alert">
          {t('agents.invalidSessionLink')}
        </Text>
      );
    }
    if (detailState === 'error') {
      return (
        <StateError
          error={detailError}
          title={t('agents.detailFailed')}
          onRetry={onRetryDetail}
        />
      );
    }
    return (
      <Text type="secondary" role="status">
        {t('agents.detailLoading')}
      </Text>
    );
  };

  const renderApprovalsBody = () => {
    if (approvalsState === 'error') {
      // W1：失败态给明确出口（重试复用 openDetail——同一 seq 机制
      // 保证连点/切会话时只有最新一发落地）。
      return (
        <Space size={8} wrap>
          <Text type="danger">{t('agents.approvalsLoadFailed')}</Text>
          <Button size="small" onClick={onRetryDetail}>
            {t('agents.approvalsRetry')}
          </Button>
        </Space>
      );
    }
    if (approvalsState === 'loading') {
      return <Text type="secondary">{t('agents.approvalsLoading')}</Text>;
    }
    return (
      <>
        {approvalKey !== null && (
          <Paragraph>
            <Text>
              {visibleApprovals.length
                ? t('agents.approval.linked')
                : t('agents.approval.notFound')}
            </Text>{' '}
            <Button
              type="link"
              size="small"
              onClick={() => onSelectTab('approvals')}
            >
              {t('agents.approval.showAll')}
            </Button>
          </Paragraph>
        )}
        {visibleApprovals.length > 0 ? (
          <Table<AgentApproval>
            rowKey="id"
            {...detailTableProps(approvalColumns, isMobile, 1400)}
            dataSource={visibleApprovals}
            pagination={false}
            size="small"
          />
        ) : (
          approvalKey === null && (
            <Text type="secondary">{t('agents.approvalsEmpty')}</Text>
          )
        )}
        {/* R306：授权治理是次级信息，下沉到审批单**下方**——390px 首屏先给待办
            审批表，避免授权面板占满视口把审批行挤出（窄屏回归见 R305 交接）。
            R301：refreshToken 取 pending 计数而非 approvals.length（后者处置后长度不变）。
            R308：撤销（单行成功/409、批量成功）后由授权面板回调 bump 历史面板信号——
            历史不再只在挂载时取数，切 tab 回来即是最新事实，不依赖整页重载。 */}
        {detail && (
          <>
            <SessionGrantsPanel
              sessionId={detail.id}
              refreshToken={pendingCount}
              onRevocationChanged={onRevocationChanged}
            />
            <SessionGrantRevocationsPanel
              sessionId={detail.id}
              refreshToken={revocationRefreshToken}
            />
          </>
        )}
      </>
    );
  };

  return (
    <Drawer
      rootClassName="as-drawer"
      title={drawerTitle}
      // antd 6：width 已并入 size（number|string|'large'|'default'）——
      // 窄屏 '100%' 满宽，桌面 920px 固定宽
      size={isMobile ? '100%' : 920}
      open={sessionId !== null}
      onClose={onClose}
      afterOpenChange={onAfterOpenChange}
      destroyOnHidden
      extra={
        resumable ? (
          <Button
            type="primary"
            size="small"
            icon={<PlayCircleOutlined aria-hidden />}
            loading={resuming}
            onClick={onConfirmResume}
          >
            {t('agents.resume')}
          </Button>
        ) : null
      }
    >
      {/* A11Y-DRAWER-01：内容包一层 ref 定位容器——焦点首站查询收窄到本抽屉 */}
      <div ref={drawerContentRef}>
        {sessionId !== null && !detail && renderMissingDetail()}
        {detail && (
          <>
            <SessionOverview
              session={detail}
              title={longTitle ? detailTitle : null}
              t={t}
              actor={detail.createdBy ? actorLabel(detail.createdBy, t) : null}
            >
              <TranscriptExportButton
                loading={exporting}
                onExport={onExportTranscript}
              />
            </SessionOverview>
            <AgentSessionLiveBanner status={streamStatus} live={live} t={t} />
            <SessionStallWatchdogBanner t={t} sessionId={validId} detail={detail} detailState={detailState} live={live} stepsCount={steps.length} toolCallsCount={toolCalls?.length ?? 0} approvals={approvals} onRefreshSession={onRefreshSession} />
            <SessionControlPanel
              session={detail}
              ready={detailState === 'ready'}
              onRefresh={onRefreshSession}
            />
            {detail.waitingFor && (
              <Paragraph>
                <Text type="warning">⏳ {detail.waitingFor}</Text>
              </Paragraph>
            )}
            {/* incident 会话的 errorMessage 是「AI 复盘为什么没跑」，不是事件原因；
                原因由 AgentSessionOutcome 从 context.samples 呈现，避免误导。 */}
            {detail.errorMessage &&
              !(isIncident(detail) && isModelRouteBlockedError(detail.errorMessage)) && (
                <Paragraph>
                  <Text type="danger">{detail.errorMessage}</Text>
                </Paragraph>
              )}
            <CancelAttribution fields={detail} t={t} />
            <AgentSessionOutcome session={detail} />
            {stalledOnly && detailState === 'ready' && (
              <AgentStepProgress steps={steps} status={detail.status} executionId={validId ?? undefined} />
            )}
            <Tabs
              activeKey={tab}
              onChange={onSelectTab}
              items={[
                {
                  key: 'steps',
                  // R171（P2-1）：非 ready 时计数显示「—」（未知），**不能**写 0。
                  label: t('agents.tab.steps', {
                    count: detailState === 'ready' ? steps.length : '—',
                  }),
                  children:
                    detailState !== 'ready' ? (
                      detailTabFallback
                    ) : (
                      <Table<AgentStep>
                        rowKey="id"
                        {...detailTableProps(stepColumns, isMobile, 960)}
                        dataSource={steps}
                        pagination={false}
                        size="small"
                      />
                    ),
                },
                {
                  key: 'tools',
                  label: t('agents.tab.tools', {
                    count:
                      detailState === 'ready' ? (toolCalls?.length ?? 0) : '—',
                  }),
                  children:
                    detailState !== 'ready' ? (
                      detailTabFallback
                    ) : (
                      <Table<AgentToolCall>
                        rowKey="id"
                        {...detailTableProps(toolColumns, isMobile, 1020)}
                        dataSource={toolCalls}
                        pagination={false}
                        size="small"
                      />
                    ),
                },
                {
                  // A1 审批闭环：pending 单给批准/拒绝操作；处置后详情与列表
                  // 自动刷新（见 decideApproval）。空态与其他页签一致。
                  // W1：读取失败时计数显示「—」（未知），不能显示 0——0 会被读成
                  // 「没有待审批单」，而会话可能正卡在等审批。
                  key: 'approvals',
                  label: t('agents.tab.approvals', {
                    count:
                      approvalsState === 'ready' ? visibleApprovals.length : '—',
                  }),
                  children: renderApprovalsBody(),
                },
                {
                  key: 'children',
                  label: t('agents.tab.children', {
                    count:
                      detailState === 'ready' ? childrenSessions.length : '—',
                  }),
                  children:
                    detailState !== 'ready' ? (
                      detailTabFallback
                    ) : childrenSessions.length > 0 ? (
                      <Table<AgentSession>
                        rowKey="id"
                        {...detailTableProps(childColumns, isMobile, 640)}
                        dataSource={childrenSessions}
                        pagination={false}
                        size="small"
                      />
                    ) : (
                      <Text type="secondary">{t('agents.childrenEmpty')}</Text>
                    ),
                },
                {
                  key: 'meta',
                  label: t('agents.tab.meta'),
                  children: <SessionMetaTab detail={detail} t={t} />,
                },
              ]}
            />
          </>
        )}
      </div>
    </Drawer>
  );
}