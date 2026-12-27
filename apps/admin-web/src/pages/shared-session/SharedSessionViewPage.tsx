// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1126 > 900、SharedSessionViewPage@L369 函数体 821 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Result,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  FileDoneOutlined,
  FileTextOutlined,
  GlobalOutlined,
  InfoCircleOutlined,
  LockOutlined,
  LoginOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  TeamOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import {
  classifySharedSessionError,
  exportSharedSessionMarkdown,
  extractDeliverableLabel,
  extractSnapshotEmployeeName,
  extractSnapshotTitle,
  extractSnapshotToolCalls,
  formatToolCallMarkdown,
  getSharedSession,
} from '../../api/sessionShares';
import type {
  SessionShareStatus,
  SessionShareVisibility,
} from '../../components/workbench/SessionShareModal';
import MarkdownView from '../../components/MarkdownView';
import { CARD_RADIUS, FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Title, Text } = Typography;

/** 快照中的脱敏工具调用摘要条目（兼容嵌套与扁平两种结构）。 */
export interface SharedSessionToolCall {
  id?: string;
  stepId?: string | null;
  toolCallId?: string | null;
  toolName?: string;
  tier?: string | null;
  status?: string;
  durationMs?: number;
  createdAt?: string;
  errorMessage?: string | null;
  outputIncluded?: boolean;
  argsText?: string | null;
  argsTruncated?: boolean;
  outputText?: string | null;
  outputTruncated?: boolean;
  summary?: string;
}

/** 快照中的单步对话记录（兼容 `FEAT-SESSION-SHARE` 冻结结构与简版结构）。 */
export interface SharedSessionStep {
  id?: string;
  seq?: number;
  role?: string;
  content?: string | null;
  contentTruncated?: boolean;
  reasoning?: string | null;
  summary?: string | null;
  toolOutputOmitted?: boolean;
  createdAt?: string;
  toolCalls?: SharedSessionToolCall[];
}

/** 快照中的交付物条目（兼容 `display`/`added`/`deleted` 与 `label`/`summary`）。 */
export interface SharedSessionDeliverable {
  turnSeq?: number;
  path?: string;
  display?: string | null;
  label?: string;
  source?: 'declared' | 'changed' | string;
  added?: number;
  deleted?: number;
  binary?: boolean;
  createdAt?: string | null;
  summary?: string;
}

/** 快照主体数据结构（兼容 `SessionShareSnapshotPayload` 与轻量结构）。 */
export interface SharedSessionSnapshot {
  schemaVersion?: number;
  capturedAt?: string;
  includeToolOutputs?: boolean;
  title?: string | null;
  employeeName?: string | null;
  session?: {
    id?: string;
    title?: string | null;
    kind?: string;
    status?: string;
    summary?: string | null;
    resultSummaryText?: string | null;
  } | null;
  employee?: {
    employeeId?: string | null;
    employeeName?: string | null;
    versionId?: string | null;
    versionLabel?: string | null;
  } | null;
  steps?: SharedSessionStep[];
  toolCalls?: SharedSessionToolCall[];
  orphanToolCalls?: SharedSessionToolCall[];
  deliverables?: SharedSessionDeliverable[];
}

/** `GET /api/agent/shared-sessions/:token` 响应契约。 */
export interface SharedSessionDetail {
  id: string;
  sessionId: string;
  tokenPrefix?: string | null;
  createdBy?: number;
  title?: string | null;
  note?: string | null;
  visibility?: SessionShareVisibility | string;
  status?: SessionShareStatus | string;
  snapshotSha256: string;
  integrityVerified: boolean;
  viewCount: number;
  lastViewedAt?: string | null;
  expiresAt?: string | null;
  createdAt: string;
  snapshot: SharedSessionSnapshot;
}

/** 共享快照访问失败分类。 */
export type SharedSessionErrorKind =
  | 'not_found'
  | 'expired'
  | 'revoked'
  | 'gone'
  | 'forbidden'
  | 'unauthorized'
  | 'generic';

export interface SharedSessionViewPageProps {
  /** 可选直接注入 token（缺省自动读取路由参数 `:token`）。 */
  token?: string;
}

interface SharedViewCopy {
  readonlyBannerTitle: string;
  readonlyBannerSubtitle: string;
  integrityVerifiedBadge: string;
  integrityFailedBadge: string;
  integrityFailedWarning: string;
  sha256CopyTooltip: (full: string) => string;
  sha256CopiedToast: string;
  copyFailedToast: string;
  exportMarkdownBtn: string;
  exportedToast: (filename: string) => string;
  untitledSession: string;
  visibilityTeam: string;
  visibilityPrivate: string;
  viewsLabel: (count: number) => string;
  createdLabel: (time: string) => string;
  expiresLabel: (time: string) => string;
  neverExpiresLabel: string;
  lastViewedLabel: (time: string) => string;
  notePrefix: string;
  timelineSectionTitle: string;
  stepsCount: (count: number) => string;
  emptySteps: string;
  emptyStepContent: string;
  toolOutputOmittedHint: string;
  roleUser: string;
  roleAssistant: string;
  roleTool: string;
  roleSystem: string;
  roleFallback: string;
  toolCallsSectionTitle: string;
  toolCallsCount: (count: number) => string;
  expandAllBtn: string;
  collapseAllBtn: string;
  noToolSummary: string;
  deliverablesSectionTitle: string;
  deliverablesCount: (count: number) => string;
  copyPathTooltip: string;
  pathCopiedToast: string;
  errExpiredTitle: string;
  errExpiredSubTitle: string;
  errRevokedTitle: string;
  errRevokedSubTitle: string;
  errGoneTitle: string;
  errGoneSubTitle: string;
  errNotFoundTitle: string;
  errNotFoundSubTitle: string;
  errForbiddenTitle: string;
  errForbiddenSubTitle: string;
  errUnauthorizedTitle: string;
  errUnauthorizedSubTitle: string;
  errGenericTitle: string;
  errGenericFallback: string;
  retryBtn: string;
  signInBtn: string;
}

const ZH_COPY: SharedViewCopy = {
  readonlyBannerTitle: '已自动脱敏的不可变只读快照',
  readonlyBannerSubtitle: '本页面仅呈现创建分享时刻的静态归档视图，不含实时凭据且无法反向修改原会话。',
  integrityVerifiedBadge: 'SHA-256 完整性已校验',
  integrityFailedBadge: 'SHA-256 完整性校验未通过',
  integrityFailedWarning: '检测到快照内容摘要与记录的 SHA-256 指纹不一致，请谨慎核验来源后再采信内容。',
  sha256CopyTooltip: (full) => `点击复制完整 SHA-256 指纹：${full}`,
  sha256CopiedToast: '完整 SHA-256 指纹已复制',
  copyFailedToast: '复制失败，请手动复制',
  exportMarkdownBtn: '一键导出 Markdown',
  exportedToast: (filename) => `已导出 Markdown 文件：${filename}`,
  untitledSession: '会话只读快照',
  visibilityTeam: '团队登录可见',
  visibilityPrivate: '持链接可见',
  viewsLabel: (count) => `${count} 次浏览`,
  createdLabel: (time) => `快照创建于 ${time}`,
  expiresLabel: (time) => `有效期至 ${time}`,
  neverExpiresLabel: '长期有效（永不过期）',
  lastViewedLabel: (time) => `最近浏览于 ${time}`,
  notePrefix: '分享备注',
  timelineSectionTitle: '对话步骤时间线',
  stepsCount: (count) => `${count} 步`,
  emptySteps: '该快照未包含对话步骤记录',
  emptyStepContent: '（该步骤无文本内容）',
  toolOutputOmittedHint: '创建快照时未勾选包含工具输出正文，已自动省略详细输出。',
  roleUser: '用户',
  roleAssistant: '数字员工',
  roleTool: '工具',
  roleSystem: '系统',
  roleFallback: '步骤',
  toolCallsSectionTitle: '脱敏工具调用摘要',
  toolCallsCount: (count) => `${count} 次调用`,
  expandAllBtn: '全部展开',
  collapseAllBtn: '全部收起',
  noToolSummary: '暂无脱敏摘要信息。',
  deliverablesSectionTitle: '交付物清单',
  deliverablesCount: (count) => `${count} 项交付物`,
  copyPathTooltip: '复制交付物路径',
  pathCopiedToast: '交付物路径已复制',
  errExpiredTitle: '分享链接已过期',
  errExpiredSubTitle: '该只读快照已超过设定的有效期并自动停止访问。如需继续查阅，请联系创建者重新生成分享链接。',
  errRevokedTitle: '分享链接已被吊销',
  errRevokedSubTitle: '会话所有者已主动吊销此分享链接，快照内容已停止对外提供访问。',
  errGoneTitle: '分享链接已过期或已被吊销',
  errGoneSubTitle: '该只读快照已失效，无法继续访问。如需查阅内容，请联系会话所有者重新生成分享链接。',
  errNotFoundTitle: '未找到该分享快照',
  errNotFoundSubTitle: '分享链接无效、已失效或对应快照不存在，请核对完整链接地址是否正确。',
  errForbiddenTitle: '无权查看此分享快照',
  errForbiddenSubTitle: '该快照仅限所属团队已认证成员访问，请确认当前登录账号权限。',
  errUnauthorizedTitle: '需要登录后查看',
  errUnauthorizedSubTitle: '该只读快照要求团队成员登录认证后访问，请先登录平台账号。',
  errGenericTitle: '加载只读快照失败',
  errGenericFallback: '暂时无法读取该分享快照，请稍后重试。',
  retryBtn: '重新加载',
  signInBtn: '前往登录',
};

const EN_COPY: SharedViewCopy = {
  readonlyBannerTitle: 'Auto-Redacted Immutable Read-Only Snapshot',
  readonlyBannerSubtitle:
    'This page displays a frozen archive captured at share creation time — sensitive secrets are stripped and edits are disabled.',
  integrityVerifiedBadge: 'SHA-256 Integrity Verified',
  integrityFailedBadge: 'SHA-256 Integrity Check Failed',
  integrityFailedWarning:
    'Snapshot content digest does not match the recorded SHA-256 fingerprint. Verify provenance before trusting this record.',
  sha256CopyTooltip: (full) => `Click to copy full SHA-256 digest: ${full}`,
  sha256CopiedToast: 'Full SHA-256 digest copied',
  copyFailedToast: 'Copy failed — please copy manually',
  exportMarkdownBtn: 'Export Markdown',
  exportedToast: (filename) => `Exported Markdown: ${filename}`,
  untitledSession: 'Shared Session Snapshot',
  visibilityTeam: 'Authenticated Team',
  visibilityPrivate: 'Private Link',
  viewsLabel: (count) => `${count} ${count === 1 ? 'view' : 'views'}`,
  createdLabel: (time) => `Captured ${time}`,
  expiresLabel: (time) => `Expires ${time}`,
  neverExpiresLabel: 'Never expires',
  lastViewedLabel: (time) => `Last viewed ${time}`,
  notePrefix: 'Note',
  timelineSectionTitle: 'Conversation Timeline',
  stepsCount: (count) => `${count} ${count === 1 ? 'step' : 'steps'}`,
  emptySteps: 'No conversation steps are included in this snapshot',
  emptyStepContent: '(No text content recorded for this step)',
  toolOutputOmittedHint: 'Tool output body was omitted according to snapshot redaction settings.',
  roleUser: 'User',
  roleAssistant: 'Digital Employee',
  roleTool: 'Tool',
  roleSystem: 'System',
  roleFallback: 'Step',
  toolCallsSectionTitle: 'Redacted Tool Call Summary',
  toolCallsCount: (count) => `${count} ${count === 1 ? 'call' : 'calls'}`,
  expandAllBtn: 'Expand All',
  collapseAllBtn: 'Collapse All',
  noToolSummary: 'No redacted summary available.',
  deliverablesSectionTitle: 'Deliverables',
  deliverablesCount: (count) => `${count} ${count === 1 ? 'item' : 'items'}`,
  copyPathTooltip: 'Copy deliverable path',
  pathCopiedToast: 'Deliverable path copied',
  errExpiredTitle: 'Share Link Expired',
  errExpiredSubTitle:
    'This read-only snapshot has passed its expiration window. Ask the session owner to generate a new share link.',
  errRevokedTitle: 'Share Link Revoked',
  errRevokedSubTitle:
    'The session owner has revoked access to this snapshot link. It is no longer available.',
  errGoneTitle: 'Share Link Expired or Revoked',
  errGoneSubTitle:
    'This read-only snapshot is no longer accessible because it has expired or been revoked by its owner.',
  errNotFoundTitle: 'Shared Snapshot Not Found',
  errNotFoundSubTitle:
    'The link may be invalid, incomplete, or the snapshot no longer exists.',
  errForbiddenTitle: 'Access Denied',
  errForbiddenSubTitle:
    'This snapshot is restricted to authorized team members. Please check your account permissions.',
  errUnauthorizedTitle: 'Sign In Required',
  errUnauthorizedSubTitle:
    'This snapshot requires an authenticated team account. Please sign in to continue.',
  errGenericTitle: 'Failed to Load Shared Snapshot',
  errGenericFallback: 'Unable to load this snapshot right now. Please try again.',
  retryBtn: 'Retry',
  signInBtn: 'Sign In',
};

const COPY_FEEDBACK_MS = 2000;

function resolveToolStatusColor(status: string | undefined): string {
  const normalized = (status ?? '').trim().toLowerCase();
  if (normalized === 'ok' || normalized === 'success' || normalized === 'succeeded' || normalized === 'completed') {
    return 'success';
  }
  if (normalized === 'error' || normalized === 'failed' || normalized === 'timeout' || normalized === 'denied') {
    return 'error';
  }
  if (normalized === 'running' || normalized === 'pending' || normalized === 'queued') {
    return 'processing';
  }
  if (normalized === 'skipped' || normalized === 'cancelled' || normalized === 'canceled') {
    return 'warning';
  }
  return 'default';
}

export default function SharedSessionViewPage({ token: propToken }: SharedSessionViewPageProps = {}) {
  const params = useParams<{ token?: string }>();
  const resolvedToken = (propToken ?? params.token ?? '').trim();

  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const { token: antToken } = theme.useToken();

  const [detail, setDetail] = useState<SharedSessionDetail | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(resolvedToken));
  const [errorKind, setErrorKind] = useState<SharedSessionErrorKind | null>(
    resolvedToken ? null : 'not_found',
  );
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [activeToolKeys, setActiveToolKeys] = useState<string[]>([]);
  const [shaCopied, setShaCopied] = useState(false);
  const [copiedPathKey, setCopiedPathKey] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const shaTimerRef = useRef<number | null>(null);
  const pathTimerRef = useRef<number | null>(null);

  const fetchSnapshot = useCallback(async (shareToken: string) => {
    abortRef.current?.abort();
    if (!shareToken) {
      setDetail(null);
      setLoading(false);
      setErrorKind('not_found');
      setErrorMessage('');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setErrorKind(null);
    setErrorMessage('');
    try {
      const res = await getSharedSession(shareToken, controller.signal);
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setDetail(res);
      setActiveToolKeys([]);
    } catch (err) {
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setDetail(null);
      const kind = classifySharedSessionError(err);
      setErrorKind(kind);
      setErrorMessage(getErrMsg(err, copy.errGenericFallback));
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [copy.errGenericFallback]);

  useEffect(() => {
    void fetchSnapshot(resolvedToken);
    return () => {
      abortRef.current?.abort();
      if (shaTimerRef.current !== null) window.clearTimeout(shaTimerRef.current);
      if (pathTimerRef.current !== null) window.clearTimeout(pathTimerRef.current);
    };
  }, [resolvedToken, fetchSnapshot]);

  const sortedSteps = useMemo<SharedSessionStep[]>(() => {
    const raw = Array.isArray(detail?.snapshot?.steps) ? detail.snapshot.steps : [];
    return raw
      .map((step, index) => ({ step, index }))
      .sort((a, b) => {
        const sa = typeof a.step.seq === 'number' ? a.step.seq : a.index;
        const sb = typeof b.step.seq === 'number' ? b.step.seq : b.index;
        return sa - sb || a.index - b.index;
      })
      .map((entry) => entry.step);
  }, [detail?.snapshot?.steps]);

  const toolCalls = useMemo<SharedSessionToolCall[]>(() => {
    return extractSnapshotToolCalls(detail?.snapshot);
  }, [detail?.snapshot]);

  const deliverables = useMemo<SharedSessionDeliverable[]>(() => {
    return Array.isArray(detail?.snapshot?.deliverables) ? detail.snapshot.deliverables : [];
  }, [detail?.snapshot?.deliverables]);

  const allToolKeys = useMemo(
    () => toolCalls.map((_, idx) => `tool-${idx}`),
    [toolCalls],
  );

  const handleCopySha256 = async () => {
    const hash = detail?.snapshotSha256?.trim();
    if (!hash) return;
    const ok = await copyText(hash);
    if (!ok) {
      message.error(copy.copyFailedToast);
      return;
    }
    if (shaTimerRef.current !== null) window.clearTimeout(shaTimerRef.current);
    setShaCopied(true);
    message.success(copy.sha256CopiedToast);
    shaTimerRef.current = window.setTimeout(() => {
      setShaCopied(false);
      shaTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  };

  const handleCopyDeliverablePath = async (path: string, key: string) => {
    const ok = await copyText(path);
    if (!ok) {
      message.error(copy.copyFailedToast);
      return;
    }
    if (pathTimerRef.current !== null) window.clearTimeout(pathTimerRef.current);
    setCopiedPathKey(key);
    message.success(copy.pathCopiedToast);
    pathTimerRef.current = window.setTimeout(() => {
      setCopiedPathKey(null);
      pathTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  };

  const handleExportMarkdown = () => {
    if (!detail) return;
    const savedName = exportSharedSessionMarkdown(detail, isEn ? 'en' : 'zh');
    message.success(copy.exportedToast(savedName));
  };

  const renderRoleMeta = (role: string | undefined) => {
    const normalized = (role ?? '').trim().toLowerCase();
    if (normalized === 'user') {
      return {
        label: copy.roleUser,
        icon: <UserOutlined aria-hidden />,
        bg: antToken.colorPrimaryBg,
        color: antToken.colorPrimary,
        tagColor: 'blue' as const,
      };
    }
    if (normalized === 'assistant') {
      return {
        label: copy.roleAssistant,
        icon: <RobotOutlined aria-hidden />,
        bg: antToken.colorSuccessBg,
        color: antToken.colorSuccess,
        tagColor: 'green' as const,
      };
    }
    if (normalized === 'tool') {
      return {
        label: copy.roleTool,
        icon: <ToolOutlined aria-hidden />,
        bg: antToken.colorInfoBg,
        color: antToken.colorInfo,
        tagColor: 'geekblue' as const,
      };
    }
    if (normalized === 'system') {
      return {
        label: copy.roleSystem,
        icon: <InfoCircleOutlined aria-hidden />,
        bg: antToken.colorFillAlter,
        color: antToken.colorTextSecondary,
        tagColor: 'default' as const,
      };
    }
    return {
      label: role?.trim() || copy.roleFallback,
      icon: <InfoCircleOutlined aria-hidden />,
      bg: antToken.colorFillAlter,
      color: antToken.colorTextSecondary,
      tagColor: 'default' as const,
    };
  };

  const pageShellStyle: React.CSSProperties = {
    minHeight: '100vh',
    background: antToken.colorBgLayout,
    color: antToken.colorText,
    padding: '24px 16px 56px',
  };

  const innerContainerStyle: React.CSSProperties = {
    maxWidth: 1024,
    margin: '0 auto',
    display: 'flex',
    flexDirection: 'column',
    gap: 20,
  };

  if (loading) {
    return (
      <div style={pageShellStyle} data-testid="shared-session-loading">
        <div style={innerContainerStyle}>
          <Card style={{ borderRadius: CARD_RADIUS }}>
            <Skeleton active paragraph={{ rows: 3 }} />
          </Card>
          <Card style={{ borderRadius: CARD_RADIUS }}>
            <Skeleton active paragraph={{ rows: 6 }} />
          </Card>
        </div>
      </div>
    );
  }

  if (errorKind || !detail) {
    const kind = errorKind ?? 'not_found';
    const currentPath =
      typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}`
        : '/';
    const loginHref = `/login?redirect=${encodeURIComponent(currentPath)}`;

    const renderResult = () => {
      if (kind === 'expired') {
        return (
          <Result
            status="warning"
            icon={<ClockCircleOutlined style={{ color: antToken.colorWarning }} />}
            title={copy.errExpiredTitle}
            subTitle={copy.errExpiredSubTitle}
          />
        );
      }
      if (kind === 'revoked') {
        return (
          <Result
            status="error"
            icon={<StopOutlined style={{ color: antToken.colorError }} />}
            title={copy.errRevokedTitle}
            subTitle={copy.errRevokedSubTitle}
          />
        );
      }
      if (kind === 'gone') {
        return (
          <Result
            status="warning"
            icon={<ClockCircleOutlined style={{ color: antToken.colorWarning }} />}
            title={copy.errGoneTitle}
            subTitle={copy.errGoneSubTitle}
          />
        );
      }
      if (kind === 'not_found') {
        return (
          <Result
            status="404"
            title={copy.errNotFoundTitle}
            subTitle={copy.errNotFoundSubTitle}
          />
        );
      }
      if (kind === 'forbidden' || kind === 'unauthorized') {
        return (
          <Result
            status="403"
            title={kind === 'unauthorized' ? copy.errUnauthorizedTitle : copy.errForbiddenTitle}
            subTitle={
              kind === 'unauthorized' ? copy.errUnauthorizedSubTitle : copy.errForbiddenSubTitle
            }
            extra={
              <Button type="primary" icon={<LoginOutlined aria-hidden />} href={loginHref}>
                {copy.signInBtn}
              </Button>
            }
          />
        );
      }
      return (
        <Result
          status="error"
          title={copy.errGenericTitle}
          subTitle={errorMessage || copy.errGenericFallback}
          extra={
            <Button
              type="primary"
              icon={<ReloadOutlined aria-hidden />}
              onClick={() => void fetchSnapshot(resolvedToken)}
              data-testid="shared-session-retry-btn"
            >
              {copy.retryBtn}
            </Button>
          }
        />
      );
    };

    return (
      <div style={pageShellStyle} data-testid={`shared-session-error-${kind}`}>
        <div style={{ ...innerContainerStyle, maxWidth: 680, paddingTop: 32 }}>
          <Card
            style={{
              borderRadius: CARD_RADIUS,
              borderColor: antToken.colorBorderSecondary,
            }}
          >
            {renderResult()}
          </Card>
        </div>
      </div>
    );
  }

  const displayTitle = extractSnapshotTitle(detail) || copy.untitledSession;
  const employeeName = extractSnapshotEmployeeName(detail.snapshot);
  const visibilityLabel =
    detail.visibility === 'private_link' ? copy.visibilityPrivate : copy.visibilityTeam;

  const toolCollapseItems = toolCalls.map((tc, idx) => {
    const key = `tool-${idx}`;
    const toolName = tc.toolName?.trim() || `tool-${idx + 1}`;
    const statusText = tc.status?.trim();
    const durationText =
      typeof tc.durationMs === 'number' && Number.isFinite(tc.durationMs) && tc.durationMs >= 0
        ? `${tc.durationMs}ms`
        : null;
    const toolBodyMarkdown = formatToolCallMarkdown(tc, isEn ? 'en' : 'zh') || copy.noToolSummary;
    return {
      key,
      label: (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={8} wrap>
            <ToolOutlined style={{ color: antToken.colorPrimary }} aria-hidden />
            <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
              {toolName}
            </Text>
            {durationText ? (
              <Text type="secondary" style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}>
                {durationText}
              </Text>
            ) : null}
          </Space>
          {statusText ? (
            <Tag color={resolveToolStatusColor(statusText)} style={{ marginInlineEnd: 0 }}>
              {statusText}
            </Tag>
          ) : null}
        </div>
      ),
      children: <MarkdownView source={toolBodyMarkdown} disableCollapse />,
    };
  });

  const allToolsExpanded =
    allToolKeys.length > 0 && activeToolKeys.length === allToolKeys.length;

  return (
    <div style={pageShellStyle} data-testid="shared-session-view-page">
      <div style={innerContainerStyle}>
        {/* 顶部安全只读横幅与元数据卡片 */}
        <Card
          data-testid="shared-session-readonly-banner"
          style={{
            borderRadius: CARD_RADIUS,
            borderColor: detail.integrityVerified
              ? antToken.colorSuccessBorder
              : antToken.colorErrorBorder,
            overflow: 'hidden',
          }}
          styles={{ body: { padding: 0 } }}
        >
          {/* 安全声明顶条 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              padding: '12px 20px',
              background: detail.integrityVerified
                ? antToken.colorSuccessBg
                : antToken.colorErrorBg,
              borderBottom: `1px solid ${
                detail.integrityVerified
                  ? antToken.colorSuccessBorder
                  : antToken.colorErrorBorder
              }`,
            }}
          >
            <Space size={8} wrap>
              <LockOutlined
                style={{
                  color: detail.integrityVerified
                    ? antToken.colorSuccess
                    : antToken.colorError,
                }}
                aria-hidden
              />
              <Text
                strong
                style={{
                  fontSize: 13,
                  color: detail.integrityVerified
                    ? antToken.colorSuccessText
                    : antToken.colorErrorText,
                }}
              >
                {copy.readonlyBannerTitle}
              </Text>
              <Tag
                data-testid="shared-session-integrity-badge"
                color={detail.integrityVerified ? 'success' : 'error'}
                icon={
                  detail.integrityVerified ? (
                    <SafetyCertificateOutlined aria-hidden />
                  ) : (
                    <ExclamationCircleOutlined aria-hidden />
                  )
                }
                style={{ marginInlineEnd: 0, fontWeight: 500 }}
              >
                {detail.integrityVerified
                  ? copy.integrityVerifiedBadge
                  : copy.integrityFailedBadge}
              </Tag>
            </Space>

            {detail.snapshotSha256 ? (
              <Tooltip title={copy.sha256CopyTooltip(detail.snapshotSha256)}>
                <Button
                  size="small"
                  type="text"
                  icon={
                    shaCopied ? (
                      <CheckOutlined style={{ color: antToken.colorSuccess }} aria-hidden />
                    ) : (
                      <CopyOutlined aria-hidden />
                    )
                  }
                  onClick={handleCopySha256}
                  data-testid="shared-session-copy-sha-btn"
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 11,
                    color: antToken.colorTextSecondary,
                    transition: 'background-color 0.2s ease, color 0.2s ease',
                  }}
                >
                  SHA-256: {detail.snapshotSha256.slice(0, 12)}…
                </Button>
              </Tooltip>
            ) : null}
          </div>

          {/* 标题 + 元信息 + 一键导出 Markdown */}
          <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <Title level={3} style={{ margin: 0, lineHeight: 1.35 }}>
                  {displayTitle}
                </Title>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
                  {copy.readonlyBannerSubtitle}
                </Text>
              </div>

              <Button
                type="primary"
                icon={<DownloadOutlined aria-hidden />}
                onClick={handleExportMarkdown}
                data-testid="shared-export-markdown-btn"
              >
                {copy.exportMarkdownBtn}
              </Button>
            </div>

            {!detail.integrityVerified ? (
              <Alert type="error" showIcon title={copy.integrityFailedWarning} />
            ) : null}

            {detail.note?.trim() ? (
              <div
                data-testid="shared-session-note"
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: antToken.colorFillAlter,
                  border: `1px solid ${antToken.colorBorderSecondary}`,
                  fontSize: 13,
                }}
              >
                <Text type="secondary" strong style={{ marginInlineEnd: 8 }}>
                  {copy.notePrefix}
                </Text>
                <Text>{detail.note.trim()}</Text>
              </div>
            ) : null}

            {/* 元信息徽标行：数字员工 / 可见性 / 浏览次数 / 过期时间 / 创建时间 */}
            <Space size={[8, 8]} wrap>
              {employeeName ? (
                <Tag icon={<RobotOutlined aria-hidden />} color="blue" style={{ marginInlineEnd: 0 }}>
                  {employeeName}
                </Tag>
              ) : null}
              <Tag
                icon={
                  detail.visibility === 'private_link' ? (
                    <GlobalOutlined aria-hidden />
                  ) : (
                    <TeamOutlined aria-hidden />
                  )
                }
                style={{ marginInlineEnd: 0 }}
              >
                {visibilityLabel}
              </Tag>
              <Tag
                icon={<EyeOutlined aria-hidden />}
                data-testid="shared-session-view-count"
                style={{ marginInlineEnd: 0 }}
              >
                {copy.viewsLabel(detail.viewCount ?? 0)}
              </Tag>
              <Tag icon={<ClockCircleOutlined aria-hidden />} style={{ marginInlineEnd: 0 }}>
                {copy.createdLabel(formatDateTime(detail.createdAt))}
              </Tag>
              <Tag
                color={detail.expiresAt ? 'gold' : 'green'}
                data-testid="shared-session-expires-tag"
                style={{ marginInlineEnd: 0 }}
              >
                {detail.expiresAt
                  ? copy.expiresLabel(formatDateTime(detail.expiresAt))
                  : copy.neverExpiresLabel}
              </Tag>
              {detail.lastViewedAt ? (
                <Tag style={{ marginInlineEnd: 0 }}>
                  {copy.lastViewedLabel(formatDateTime(detail.lastViewedAt))}
                </Tag>
              ) : null}
            </Space>
          </div>
        </Card>

        {/* 主体 1：对话步骤时间线（使用 MarkdownView 渲染） */}
        <Card
          data-testid="shared-session-timeline-card"
          style={{
            borderRadius: CARD_RADIUS,
            borderColor: antToken.colorBorderSecondary,
          }}
          title={
            <Space size={8}>
              <CheckCircleOutlined style={{ color: antToken.colorPrimary }} aria-hidden />
              <span>{copy.timelineSectionTitle}</span>
              <Tag style={{ marginInlineEnd: 0 }}>{copy.stepsCount(sortedSteps.length)}</Tag>
            </Space>
          }
        >
          {sortedSteps.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptySteps} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {sortedSteps.map((step, idx) => {
                const seq = typeof step.seq === 'number' ? step.seq : idx + 1;
                const roleMeta = renderRoleMeta(step.role);
                const content = step.content?.trim() || step.summary?.trim() || '';

                return (
                  <div
                    key={step.id || `step-${seq}-${idx}`}
                    data-testid={`shared-session-step-${seq}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      padding: '14px 16px',
                      borderRadius: 10,
                      border: `1px solid ${antToken.colorBorderSecondary}`,
                      background:
                        (step.role ?? '').toLowerCase() === 'user'
                          ? antToken.colorFillQuaternary
                          : antToken.colorBgContainer,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <Space size={8}>
                        <span
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: 7,
                            background: roleMeta.bg,
                            color: roleMeta.color,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 13,
                          }}
                        >
                          {roleMeta.icon}
                        </span>
                        <Tag color={roleMeta.tagColor} style={{ marginInlineEnd: 0 }}>
                          {roleMeta.label}
                        </Tag>
                        <Text
                          type="secondary"
                          style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}
                        >
                          #{seq}
                        </Text>
                      </Space>
                      {step.createdAt ? (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {formatDateTime(step.createdAt)}
                        </Text>
                      ) : null}
                    </div>

                    <div style={{ paddingInlineStart: 2 }}>
                      {content ? (
                        <MarkdownView source={content} disableCollapse />
                      ) : step.toolOutputOmitted ? (
                        <Text type="secondary" italic>
                          {copy.toolOutputOmittedHint}
                        </Text>
                      ) : (
                        <Text type="secondary" italic>
                          {copy.emptyStepContent}
                        </Text>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* 主体 2：可折叠工具调用摘要 */}
        {toolCalls.length > 0 ? (
          <Card
            data-testid="shared-session-tools-card"
            style={{
              borderRadius: CARD_RADIUS,
              borderColor: antToken.colorBorderSecondary,
            }}
            title={
              <Space size={8}>
                <ToolOutlined style={{ color: antToken.colorPrimary }} aria-hidden />
                <span>{copy.toolCallsSectionTitle}</span>
                <Tag style={{ marginInlineEnd: 0 }}>{copy.toolCallsCount(toolCalls.length)}</Tag>
              </Space>
            }
            extra={
              <Button
                size="small"
                type="text"
                onClick={() => setActiveToolKeys(allToolsExpanded ? [] : allToolKeys)}
                data-testid="shared-session-toggle-tools-btn"
              >
                {allToolsExpanded ? copy.collapseAllBtn : copy.expandAllBtn}
              </Button>
            }
          >
            <Collapse
              items={toolCollapseItems}
              activeKey={activeToolKeys}
              onChange={(keys) =>
                setActiveToolKeys(Array.isArray(keys) ? keys.map(String) : [String(keys)])
              }
            />
          </Card>
        ) : null}

        {/* 主体 3：交付物清单卡片 */}
        {deliverables.length > 0 ? (
          <Card
            data-testid="shared-session-deliverables-card"
            style={{
              borderRadius: CARD_RADIUS,
              borderColor: antToken.colorBorderSecondary,
            }}
            title={
              <Space size={8}>
                <FileDoneOutlined style={{ color: antToken.colorSuccess }} aria-hidden />
                <span>{copy.deliverablesSectionTitle}</span>
                <Tag style={{ marginInlineEnd: 0 }}>
                  {copy.deliverablesCount(deliverables.length)}
                </Tag>
              </Space>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {deliverables.map((item, idx) => {
                const key = `deliv-${idx}`;
                const pathText = item.path?.trim() || '';
                const labelText = extractDeliverableLabel(item, idx);
                const isCopied = copiedPathKey === key;
                const hasDiffStats =
                  typeof item.added === 'number' || typeof item.deleted === 'number';

                return (
                  <div
                    key={key}
                    data-testid={`shared-session-deliverable-${idx}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '12px 14px',
                      borderRadius: 10,
                      border: `1px solid ${antToken.colorBorderSecondary}`,
                      background: antToken.colorFillAlter,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <Space size={8} wrap>
                        <FileTextOutlined
                          style={{ color: antToken.colorPrimary }}
                          aria-hidden
                        />
                        <Text strong style={{ fontSize: 13 }}>
                          {labelText}
                        </Text>
                        {hasDiffStats && !item.binary ? (
                          <Space size={4}>
                            {typeof item.added === 'number' && item.added > 0 ? (
                              <Tag color="success" style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono, fontSize: 11 }}>
                                +{item.added}
                              </Tag>
                            ) : null}
                            {typeof item.deleted === 'number' && item.deleted > 0 ? (
                              <Tag color="error" style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono, fontSize: 11 }}>
                                -{item.deleted}
                              </Tag>
                            ) : null}
                          </Space>
                        ) : null}
                      </Space>

                      {pathText ? (
                        <Space size={4}>
                          <Text
                            code
                            style={{
                              fontFamily: FONT_STACKS.mono,
                              fontSize: 12,
                              wordBreak: 'break-all',
                            }}
                          >
                            {pathText}
                          </Text>
                          <Tooltip title={copy.copyPathTooltip}>
                            <Button
                              size="small"
                              type="text"
                              aria-label={copy.copyPathTooltip}
                              icon={
                                isCopied ? (
                                  <CheckOutlined
                                    style={{ color: antToken.colorSuccess }}
                                    aria-hidden
                                  />
                                ) : (
                                  <CopyOutlined aria-hidden />
                                )
                              }
                              onClick={() => void handleCopyDeliverablePath(pathText, key)}
                              style={{
                                transition: 'background-color 0.2s ease, color 0.2s ease',
                              }}
                            />
                          </Tooltip>
                        </Space>
                      ) : null}
                    </div>

                    {item.summary?.trim() ? (
                      <Text type="secondary" style={{ fontSize: 13 }}>
                        {item.summary.trim()}
                      </Text>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
