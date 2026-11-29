/** ALLOW: 业务主路径改造：提问即出卡 + 方案卡渲染 + 草稿发布进度卡集中在同页，WorkbenchPage 函数体 401 行；拆分属独立重构任务。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Alert, Button, Card, Collapse, message, Space, Tag, Timeline, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/auth';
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
import LegacyFlow from './workbench/LegacyFlow';
import WorkbenchCenter from './workbench/WorkbenchCenter';
import WorkbenchShell from './workbench/WorkbenchShell';
import type { ComposerDraft } from '../components/workbench/WorkbenchComposer';
import type { ComposerCadence } from './workbench/types-public';
import { isRecoverableStatus, isTerminalStatus } from './workbench/session-status';
import { sopsApi } from '../api/sops';
import { formatDateTime } from '../utils/timeFormat';

type Starter = { prompt: string; kind: 'chat' | 'sop_authoring' | 'plan'; cadence: ComposerCadence; token: number };
const EMPTY_STARTER: Starter = { prompt: '', kind: 'chat', cadence: 'once', token: 0 };

/** USER 不进 ADMIN-only 的 /sops：深链落到自己的工作台会话 + 草稿标识。 */
export function workbenchDraftPath(sessionId: string, sopId: string): string {
  const params = new URLSearchParams({ session: sessionId, draft: sopId });
  return `/workbench?${params.toString()}`;
}

/** 草稿状态文案只从真实读面派生；URL 上的 ?draft= 不参与判定。 */
function draftStateText(
  status: string,
  published: boolean,
  t: import('i18next').TFunction,
): string {
  if (published || status === 'published') return t('workbench.bizcard.draftStatusPublished');
  if (status === 'draft') return t('workbench.bizcard.draftWaitingApproval');
  return t('workbench.bizcard.draftStatusOther', { status });
}

export default function WorkbenchPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const isAdmin = useAuthStore((s) => s.user?.role) === 'admin';
  const [railOpen, setRailOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(!isMobile);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [actingKey, setActingKey] = useState<string | null>(null);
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

  const { detail, streamStatus, sessionId, session } = sessionCtl;
  const location = useLocation();
  const draftParam = new URLSearchParams(location.search).get('draft');
  const running = Boolean(detail && isRecoverableStatus(detail.status));
  const isLive = streamStatus === 'live' && running;
  const terminal = Boolean(detail && isTerminalStatus(detail.status));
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
    // 提问即出卡：chat 会话照常创建；同一句话并行走 previewPlan 在主区出规则草案卡。
    // 不接 AI 开关（前端无此开关），绝不声称 LLM 已理解需求。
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

  const handleDecide = (key: string, decision: 'grant' | 'deny' | 'withdraw') => {
    setActingKey(key);
    void sessionCtl.decideApproval(key, decision).finally(() => setActingKey(null));
  };

  const handleRetry = (text: string) => {
    if (rejectIfTerminal()) return;
    if (sessionId) void sessionCtl.sendMessage(text, 'followup');
  };

  // 切片 E1（workbench→SOP 直连）：commit submitted + 已有工作台会话 + 本轮
  // 存在 preview 锚点 ⇒ 展示次要 CTA。审批未 consumed 由后端 409 稳定码如实
  // 拒绝（err.WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED 词条生成链已覆盖）。
  // 成功：message 提示；ADMIN 直接 navigate 到 SOP 页深链；USER 落到自己的
  // 工作台会话深链（/workbench?session=&draft=），不放宽 /sops 的 ADMIN 权限。
  const convertReady = Boolean(
    form.commitResult &&
      form.approvalStatus === 'submitted' &&
      sessionId &&
      form.submittedInput &&
      form.result?.cardHash,
  );
  const handleConvert = async () => {
    if (!sessionId) return;
    const saved = await form.handleConvertToSop(sessionId);
    if (!saved) return;
    message.success(t('workbench.convert.ok', { slug: saved.slug }));
    if (isAdmin) navigate(saved.deeplink);
  };
  const convertAction = convertReady ? (
    <Space orientation="vertical" size="small" style={{ marginTop: 12, width: '100%' }}>
      <Button
        size="small"
        data-testid="workbench-convert-cta"
        loading={form.converting}
        onClick={() => void handleConvert()}
      >
        {t('workbench.convert.cta')}
      </Button>
      {form.convertError ? (
        <Alert type="error" showIcon title={form.convertError} data-testid="workbench-convert-error" />
      ) : null}
      {!isAdmin && form.convertResult && sessionId ? (
        <Space size={4} wrap>
          <Typography.Link
            href={workbenchDraftPath(sessionId, form.convertResult.sopId)}
            data-testid="workbench-convert-user-link"
            copyable
          >
            {t('diagwb.convert.openMine')}
          </Typography.Link>
          <Typography.Text
            copyable={{ text: form.convertResult.deeplink }}
            data-testid="workbench-convert-result"
          >
            {t('workbench.convert.ok', { slug: form.convertResult.slug })}
          </Typography.Text>
        </Space>
      ) : null}
    </Space>
  ) : null;

  const rail = (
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
      actingKey={actingKey}
      onDecide={handleDecide}
      verification={{ cardHash: form.result?.cardHash, policyGeneration: form.result?.policyGeneration }}
    />
  );

  const center = (
    <WorkbenchCenter
      detail={detail}
      live={isLive}
      running={running}
      sending={sessionCtl.startingChat}
      actingKey={actingKey}
      starterPrompt={starter.prompt}
      starterCadence={starter.cadence}
      seedToken={starter.token}
      onSend={handleSend}
      onCancel={() => void sessionCtl.cancel()}
      onDecide={handleDecide}
      onRetry={handleRetry}
    />
  );

  // 提问即出卡：规则草案卡常驻主区，不再要求用户去折叠的高级模式重打一遍。
  // 旧版高级模式自己渲染 WorkbenchPlanSection：展开时隐藏主区卡，避免同标题重复。
  const planCard = form.result && !legacyOpen ? (
    <Card
      size="small"
      data-testid="bizcard-plan-card"
      title={<span>{t('workbench.bizcard.title')}</span>}
      style={{ marginTop: 16 }}
    >
      <Space orientation="vertical" size={6} style={{ width: '100%' }}>
        <Typography.Text strong data-testid="bizcard-title">
          {form.result.card.title}
        </Typography.Text>
        <Typography.Text type="secondary" data-testid="bizcard-rule-notice">
          {t('workbench.bizcard.ruleDraftNotice')}
        </Typography.Text>
        <Space size={8} wrap>
          <Tag
            color={form.result.eligible ? 'green' : 'orange'}
            data-testid="bizcard-eligible"
          >
            {t(form.result.eligible ? 'workbench.bizcard.eligibleYes' : 'workbench.bizcard.eligibleNo')}
          </Tag>
          <Typography.Text code copyable={{ text: form.result.cardHash }} data-testid="bizcard-hash">
            {t('workbench.bizcard.cardHash', { hash: form.result.cardHash })}
          </Typography.Text>
        </Space>
        {form.result.checks.filter((c) => c.status === 'fail').map((c) => (
          <Typography.Text key={c.field} type="danger" data-testid="bizcard-failed-check">
            {c.field}: {c.message}
          </Typography.Text>
        ))}
        {form.error ? (
          <Alert type="error" showIcon title={form.error} data-testid="bizcard-preview-error" />
        ) : null}
      </Space>
    </Card>
  ) : null;

  // 草稿卡只认真实读面：本轮 convert 回执（status/published）或按 sopId 读回的
  // SOP 状态。URL 上的 ?draft= 只是寻址参数，**不是**成功证据。
  const draftSopId = form.convertResult?.sopId ?? draftParam;
  const [fetchedDraft, setFetchedDraft] = useState<{
    sopId: string;
    status: string | null;
    published: boolean;
    updatedAt: string | null;
    error: unknown;
  }>({ sopId: '', status: null, published: false, updatedAt: null, error: null });
  const [draftRetryToken, setDraftRetryToken] = useState(0);

  useEffect(() => {
    if (!draftSopId || form.convertResult) return;
    const getSop = sopsApi.get;
    if (typeof getSop !== 'function') {
      setFetchedDraft({ sopId: draftSopId, status: null, published: false, updatedAt: null, error: new Error('sop.get unavailable') });
      return;
    }
    let alive = true;
    setFetchedDraft({ sopId: draftSopId, status: null, published: false, updatedAt: null, error: null });
    void getSop(draftSopId)
      .then((sop) => {
        if (!alive) return;
        const status = typeof sop?.status === 'string' && sop.status.trim() ? sop.status : null;
        const updatedAt =
          typeof sop?.updatedAt === 'string' ? sop.updatedAt
          : typeof sop?.createdAt === 'string' ? sop.createdAt
          : null;
        setFetchedDraft({
          sopId: draftSopId,
          status,
          published: status === 'published' || Boolean(sop?.currentVersion),
          updatedAt,
          error: status ? null : new Error('sop.status unavailable'),
        });
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setFetchedDraft({ sopId: draftSopId, status: null, published: false, updatedAt: null, error: err });
      });
    return () => { alive = false; };
  }, [draftSopId, draftRetryToken, form.convertResult]);

  const convertTruth = form.convertResult;
  const draftTruth = convertTruth
    ? {
        sopId: convertTruth.sopId,
        status: convertTruth.status,
        published: convertTruth.published === true,
        updatedAt: detail?.updatedAt ? String(detail.updatedAt) : null,
      }
    : fetchedDraft.sopId === draftSopId ? fetchedDraft : null;
  const draftStatusKnown = Boolean(draftTruth?.status);
  const draftTimeText = draftTruth?.updatedAt
    ? t('workbench.bizcard.draftUpdatedAt', { at: formatDateTime(draftTruth.updatedAt) })
    : null;

  const publishApproval = detail?.approvalItems?.find((item) => /publish/i.test(item.toolName));
  const releaseStatus = publishApproval?.status ?? form.approvalStatus;
  let approvalStep = t('workbench.bizcard.stepApprovalPending');
  if (releaseStatus === 'granted' || releaseStatus === 'consumed' || releaseStatus === 'approved') {
    approvalStep = t('workbench.bizcard.stepApprovalGranted');
  } else if (releaseStatus === 'denied' || releaseStatus === 'rejected') {
    approvalStep = t('workbench.bizcard.stepApprovalDenied');
  } else if (releaseStatus === 'failed') {
    approvalStep = t('workbench.bizcard.stepApprovalFailed');
  } else if (releaseStatus === 'not_requested') {
    approvalStep = t('workbench.bizcard.stepApprovalNotRequested');
  }
  // 只有真实审批读面（审批单 key 或会话 approvalItems）存在才可谈"进度可见"。
  const hasProgressDetail = Boolean(publishApproval || form.commitResult?.approvalKey);
  if (!hasProgressDetail) approvalStep = t('workbench.bizcard.stepApprovalUnknown');
  const draftCard = draftSopId ? (
    <Card
      size="small"
      data-testid="bizcard-draft-status"
      title={<span>{t('workbench.bizcard.draftTitle')}</span>}
      style={{ marginTop: 16 }}
    >
      <Space orientation="vertical" size={6} style={{ width: '100%' }}>
        <Typography.Text strong data-testid="bizcard-draft-state">
          {draftStatusKnown
            ? draftStateText(draftTruth!.status as string, draftTruth!.published, t)
            : t('workbench.bizcard.draftStatusUnknown')}
        </Typography.Text>
        {draftTimeText ? (
          <Typography.Text type="secondary" data-testid="bizcard-draft-timestamp">
            {draftTimeText}
          </Typography.Text>
        ) : null}
        {form.convertResult?.slug ? (
          <Typography.Text type="secondary">
            {t('workbench.bizcard.draftSlug', { slug: form.convertResult.slug })}
          </Typography.Text>
        ) : null}
        {draftStatusKnown ? (
          <Timeline
            items={[
              { color: form.commitResult ? 'green' : 'gray', content: t('workbench.bizcard.stepCommitted') },
              {
                color: draftTruth!.status === 'draft' || draftTruth!.published ? 'green' : 'gray',
                content: t('workbench.bizcard.stepDrafted'),
              },
              {
                color: !hasProgressDetail ? 'gray'
                  : releaseStatus === 'denied' || releaseStatus === 'rejected' || releaseStatus === 'failed' ? 'red' : 'blue',
                content: approvalStep,
              },
            ]}
          />
        ) : (
          <Button
            size="small"
            data-testid="bizcard-draft-retry"
            onClick={() => setDraftRetryToken((n) => n + 1)}
          >
            {t('workbench.bizcard.draftRetry')}
          </Button>
        )}
        {!hasProgressDetail ? (
          <Typography.Text type="secondary" data-testid="bizcard-progress-unavailable">
            {t('workbench.bizcard.progressUnavailable')}
          </Typography.Text>
        ) : null}
        {sessionId ? (
          <Typography.Link href={workbenchDraftPath(sessionId, draftSopId)} data-testid="bizcard-draft-link">
            {t('diagwb.convert.openMine')}
          </Typography.Link>
        ) : null}
      </Space>
    </Card>
  ) : null;

  const legacyBody = legacyOpen ? (
    <LegacyFlow
      goal={form.goal}
      setGoal={form.setGoal}
      cadence={form.cadence}
      setCadence={form.setCadence}
      paramText={form.paramText}
      setParamText={form.setParamText}
      result={form.result}
      canConfirm={form.canConfirm}
      committing={form.committing}
      commitError={form.commitError}
      handleConfirm={() => void form.handleConfirm()}
      commitResult={form.commitResult}
      approvalStatus={form.approvalStatus}
      approvalKey={form.approvalKey}
      isAdmin={form.isAdmin}
      convertAction={convertAction}
      error={form.error}
      previewing={form.previewing}
      handlePreview={() => void form.handlePreview()}
      records={form.records}
      sessionError={sessionCtl.error}
      startingSession={sessionCtl.starting}
      sessionId={sessionId}
      session={session}
      activeAnchor={activeAnchor}
      startSession={() => void sessionCtl.start()}
      sessions={sessionCtl.sessions}
      sessionsState={sessionCtl.sessionsState}
      sessionsError={sessionCtl.sessionsError}
      restoreSession={sessionCtl.restore}
      reloadSessions={sessionCtl.reloadSessions}
    />
  ) : (
    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
      {t('workbench.legacy.collapsedHint')}
    </Typography.Text>
  );

  const legacyExplanation = (
    <Typography.Text
      type="secondary"
      style={{ fontSize: 11 }}
      data-testid="workbench-legacy-explanation"
    >
      {t('diagwb.legacy.explanation')}
    </Typography.Text>
  );

  return (
    <div data-testid="workbench-page" style={{ padding: 16, minHeight: 0 }}>
      <DesktopAgentStrip />
      <WorkbenchShell
        isMobile={isMobile}
        railOpen={railOpen}
        inspectorOpen={inspectorOpen}
        rail={rail}
        center={center}
        inspector={inspector}
        error={terminalNotice ?? sessionCtl.error ?? sessionCtl.actionError}
        fallback={streamStatus === 'polling'}
        onOpenRail={() => setRailOpen(true)}
        onCloseRail={() => setRailOpen(false)}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onCloseInspector={() => setInspectorOpen(false)}
      />

      {planCard}
      {draftCard}

      {/* DIAGWB：LegacyFlow 默认不挂载；只有显式展开「高级模式」才进入旧表单，
          避免用户在新版三栏会话与旧版预览/确认两套表单间摇摆。 */}
      {isAdmin ? (
        <Card
          size="small"
          title={
            <Button
              type="link"
              size="small"
              onClick={() => setLegacyOpen((v) => !v)}
              data-testid="workbench-legacy-toggle"
            >
              <Space size={4} wrap>
                <span>{t('workbench.legacy.advanced')}</span>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {t('workbench.legacy.title')}
                </Typography.Text>
                <span>{legacyOpen ? '▲' : '▼'}</span>
              </Space>
            </Button>
          }
          style={{ marginTop: 16 }}
        >
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            {legacyExplanation}
            {legacyBody}
          </Space>
        </Card>
      ) : (
        <Collapse
          ghost
          style={{ marginTop: 16 }}
          items={[{
            key: 'legacy',
            label: (
              <Space size={4} wrap data-testid="workbench-legacy-toggle">
                <span style={{ fontSize: 12 }}>{t('workbench.legacy.advanced')}</span>
                {legacyExplanation}
              </Space>
            ),
            children: legacyBody,
          }]}
          onChange={(keys) => setLegacyOpen(Array.isArray(keys) ? keys.includes('legacy') : keys === 'legacy')}
        />
      )}
    </div>
  );
}
