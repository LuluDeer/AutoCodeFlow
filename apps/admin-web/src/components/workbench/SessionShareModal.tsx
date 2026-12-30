// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 954 > 900、SessionShareModal@L311 函数体 711 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Divider,
  Empty,
  Input,
  Modal,
  Segmented,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  ExportOutlined,
  EyeOutlined,
  GlobalOutlined,
  LinkOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ShareAltOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  SESSION_SHARE_EXPIRY_HOURS,
  buildSessionShareUrl,
  createSessionShare,
  listSessionShares,
  resolveSessionShareStatus,
  revokeSessionShare,
} from '../../api/sessionShares';
import { CARD_RADIUS, FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

/** 分享链接可见性范围（与后端契约严格对齐）。 */
export type SessionShareVisibility = 'authenticated_team' | 'private_link';

/** 分享记录当前生命周期状态。 */
export type SessionShareStatus = 'active' | 'expired' | 'revoked';

/** 前端快捷有效期分段选项。 */
export type SessionShareExpiryPreset = '1h' | '24h' | '7d' | '30d' | 'never';

/** 创建分享快照请求体。 */
export interface CreateSessionSharePayload {
  expiresInHours?: number;
  note?: string;
  title?: string;
  includeToolOutputs?: boolean;
  visibility?: SessionShareVisibility;
}

/** 创建分享快照响应（统一归一嵌套 `{ share, shareToken, sharePath }` 与平铺格式）。 */
export interface CreatedSessionShare {
  id: string;
  sessionId: string;
  shareToken: string;
  sharePath?: string | null;
  tokenPrefix: string;
  title?: string | null;
  note?: string | null;
  visibility?: SessionShareVisibility | string;
  status?: SessionShareStatus | string;
  snapshotSha256: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  viewCount?: number;
  lastViewedAt?: string | null;
  createdAt: string;
}

/** 历史分享记录摘要条目。 */
export interface SessionShareSummary {
  id: string;
  sessionId?: string;
  createdBy?: number;
  tokenPrefix: string;
  title?: string | null;
  note?: string | null;
  visibility?: SessionShareVisibility | string;
  snapshotSha256?: string | null;
  viewCount?: number;
  lastViewedAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  status?: SessionShareStatus | string;
  createdAt: string;
  includeToolOutputs?: boolean;
}

/** 历史分享列表归一化响应（兼容 `{ sessionId, items, total }` 与裸数组）。 */
export interface SessionShareListResponse {
  sessionId?: string;
  items: SessionShareSummary[];
  total?: number;
}

/** 吊销分享响应（兼容 `{ id, sessionId, status: 'revoked', revokedAt, alreadyRevoked }` 与 `{ revoked: true }`）。 */
export interface RevokeSessionShareResponse {
  revoked: boolean;
  id?: string;
  sessionId?: string;
  status?: SessionShareStatus | string;
  revokedAt?: string | null;
  alreadyRevoked?: boolean;
}

export interface SessionShareModalProps {
  /** 是否打开弹窗。 */
  open: boolean;
  /** 目标会话 UUID；为空时禁用创建与查询。 */
  sessionId: string | null | undefined;
  /** 可选会话标题，用于头部副标题提示。 */
  sessionTitle?: string | null;
  /** 关闭弹窗回调。 */
  onClose: () => void;
  /** 可选分享落地页前缀，默认 `/shared-sessions`。 */
  sharePathPrefix?: string;
  /** 创建或吊销成功后通知宿主（可选）。 */
  onChanged?: () => void;
}

interface ShareModalCopy {
  modalTitle: string;
  securityHint: string;
  expiryLabel: string;
  expiryOptions: Record<SessionShareExpiryPreset, string>;
  visibilityLabel: string;
  visibilityTeam: string;
  visibilityPrivate: string;
  noteLabel: string;
  notePlaceholder: string;
  includeToolsLabel: string;
  includeToolsHint: string;
  createBtn: string;
  creatingBtn: string;
  closeBtn: string;
  createdTitle: string;
  createdWarning: string;
  copyLinkBtn: string;
  copiedLinkBtn: string;
  copySuccessToast: string;
  copyFailedToast: string;
  openPreviewBtn: string;
  createdToast: string;
  createFailedFallback: string;
  historyTitle: string;
  historyCount: (n: number) => string;
  refreshTooltip: string;
  loadingList: string;
  loadListFailed: string;
  retryBtn: string;
  emptyHistory: string;
  statusActive: string;
  statusExpired: string;
  statusRevoked: string;
  viewsCount: (n: number) => string;
  createdAtLabel: (time: string) => string;
  expiresAtLabel: (time: string) => string;
  neverExpires: string;
  sha256Tooltip: (full: string) => string;
  revokeBtn: string;
  revokeConfirmTitle: string;
  revokeConfirmDesc: string;
  revokeConfirmOk: string;
  revokeConfirmCancel: string;
  revokedToast: string;
  revokeFailedFallback: string;
  noSessionWarning: string;
}

const ZH_COPY: ShareModalCopy = {
  modalTitle: '分享只读会话快照',
  securityHint: '快照在生成时自动脱敏并固化为不可变只读版本，附带 SHA-256 完整性指纹。',
  expiryLabel: '链接有效期',
  expiryOptions: {
    '1h': '1 小时',
    '24h': '24 小时',
    '7d': '7 天',
    '30d': '30 天',
    never: '永不过期',
  },
  visibilityLabel: '访问范围',
  visibilityTeam: '团队登录可见',
  visibilityPrivate: '持链接可见',
  noteLabel: '备注说明（可选）',
  notePlaceholder: '如：交付评审、跨团队复盘或合规留档说明',
  includeToolsLabel: '包含脱敏后的工具输出摘要',
  includeToolsHint: '开启后将在快照中附带脱敏后的工具调用状态与结果摘要',
  createBtn: '生成只读分享链接',
  creatingBtn: '正在生成快照…',
  closeBtn: '关闭',
  createdTitle: '仅此一次展示完整分享链接',
  createdWarning: '出于安全原因，服务端仅保存令牌摘要。关闭弹窗后将无法再次查看完整链接，请立即复制保存。',
  copyLinkBtn: '一键复制链接',
  copiedLinkBtn: '已复制链接',
  copySuccessToast: '分享链接已复制到剪贴板',
  copyFailedToast: '复制失败，请手动选中链接进行复制',
  openPreviewBtn: '新窗口打开预览',
  createdToast: '已生成只读分享快照',
  createFailedFallback: '创建分享链接失败',
  historyTitle: '历史分享记录',
  historyCount: (n) => `${n} 条`,
  refreshTooltip: '刷新分享列表',
  loadingList: '正在加载历史分享记录…',
  loadListFailed: '加载历史分享记录失败',
  retryBtn: '重试',
  emptyHistory: '该会话暂未创建过分享链接',
  statusActive: '生效中',
  statusExpired: '已过期',
  statusRevoked: '已吊销',
  viewsCount: (n) => `${n} 次浏览`,
  createdAtLabel: (time) => `创建于 ${time}`,
  expiresAtLabel: (time) => `过期于 ${time}`,
  neverExpires: '永不过期',
  sha256Tooltip: (full) => `完整 SHA-256 校验指纹：${full}`,
  revokeBtn: '吊销',
  revokeConfirmTitle: '确认吊销此分享链接？',
  revokeConfirmDesc: '吊销后链接将立即失效且不可恢复，但不会影响原会话数据。',
  revokeConfirmOk: '确认吊销',
  revokeConfirmCancel: '取消',
  revokedToast: '已吊销该分享链接',
  revokeFailedFallback: '吊销分享链接失败',
  noSessionWarning: '请先选择有效的会话后再创建分享快照。',
};

const EN_COPY: ShareModalCopy = {
  modalTitle: 'Share Read-Only Session Snapshot',
  securityHint:
    'Snapshots are auto-redacted and frozen as immutable read-only records with a SHA-256 integrity digest.',
  expiryLabel: 'Expiration',
  expiryOptions: {
    '1h': '1 hour',
    '24h': '24 hours',
    '7d': '7 days',
    '30d': '30 days',
    never: 'Never',
  },
  visibilityLabel: 'Access Scope',
  visibilityTeam: 'Authenticated Team',
  visibilityPrivate: 'Private Link',
  noteLabel: 'Note (optional)',
  notePlaceholder: 'e.g., Delivery review, incident postmortem, or compliance handoff',
  includeToolsLabel: 'Include redacted tool outputs',
  includeToolsHint: 'Attach sanitized tool execution status and summaries inside the snapshot',
  createBtn: 'Generate Share Link',
  creatingBtn: 'Creating snapshot…',
  closeBtn: 'Close',
  createdTitle: 'Full share link — shown only once',
  createdWarning:
    'For security, only the token digest is stored on the server. Copy this link now — it cannot be retrieved after closing.',
  copyLinkBtn: 'Copy Share Link',
  copiedLinkBtn: 'Copied',
  copySuccessToast: 'Share link copied to clipboard',
  copyFailedToast: 'Copy failed — please select and copy the link manually',
  openPreviewBtn: 'Open Preview',
  createdToast: 'Read-only share snapshot created',
  createFailedFallback: 'Failed to create share link',
  historyTitle: 'Share History',
  historyCount: (n) => `${n}`,
  refreshTooltip: 'Refresh share list',
  loadingList: 'Loading share history…',
  loadListFailed: 'Failed to load share history',
  retryBtn: 'Retry',
  emptyHistory: 'No share links have been created for this session yet',
  statusActive: 'Active',
  statusExpired: 'Expired',
  statusRevoked: 'Revoked',
  viewsCount: (n) => `${n} ${n === 1 ? 'view' : 'views'}`,
  createdAtLabel: (time) => `Created ${time}`,
  expiresAtLabel: (time) => `Expires ${time}`,
  neverExpires: 'Never expires',
  sha256Tooltip: (full) => `Full SHA-256 digest: ${full}`,
  revokeBtn: 'Revoke',
  revokeConfirmTitle: 'Revoke this share link?',
  revokeConfirmDesc:
    'Visitors will immediately lose access. This action cannot be undone, and the original session remains intact.',
  revokeConfirmOk: 'Revoke Link',
  revokeConfirmCancel: 'Cancel',
  revokedToast: 'Share link revoked',
  revokeFailedFallback: 'Failed to revoke share link',
  noSessionWarning: 'Select a valid session before creating a share snapshot.',
};

const COPY_RESET_MS = 2200;

export default function SessionShareModal({
  open,
  sessionId,
  sessionTitle,
  onClose,
  sharePathPrefix = '/shared-sessions',
  onChanged,
}: SessionShareModalProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const { token } = theme.useToken();

  const normalizedSessionId = sessionId?.trim() || '';

  // Form state
  const [expiryPreset, setExpiryPreset] = useState<SessionShareExpiryPreset>('7d');
  const [visibility, setVisibility] = useState<SessionShareVisibility>('authenticated_team');
  const [note, setNote] = useState('');
  const [includeToolOutputs, setIncludeToolOutputs] = useState(true);
  const [creating, setCreating] = useState(false);

  // One-time created link state
  const [createdShare, setCreatedShare] = useState<CreatedSessionShare | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // Historical list state
  const [shares, setShares] = useState<SessionShareSummary[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const listAbortRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const loadShares = useCallback(
    async (sid: string) => {
      if (!sid) {
        setShares([]);
        setListError(null);
        return;
      }
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;
      const seq = ++listSeqRef.current;

      setListLoading(true);
      setListError(null);
      try {
        const res = await listSessionShares(sid, controller.signal);
        if (controller.signal.aborted || seq !== listSeqRef.current) return;
        setShares(res.items);
      } catch (err) {
        if (controller.signal.aborted || seq !== listSeqRef.current) return;
        setListError(getErrMsg(err, copy.loadListFailed));
      } finally {
        if (!controller.signal.aborted && seq === listSeqRef.current) {
          setListLoading(false);
        }
      }
    },
    [copy.loadListFailed],
  );

  // Reset transient state & fetch history whenever modal opens or session changes
  useEffect(() => {
    if (!open) {
      listAbortRef.current?.abort();
      clearCopyTimer();
      setCreatedShare(null);
      setCopied(false);
      return;
    }
    setCreatedShare(null);
    setCopied(false);
    setNote('');
    if (normalizedSessionId) {
      void loadShares(normalizedSessionId);
    } else {
      setShares([]);
      setListError(null);
    }
    return () => {
      listAbortRef.current?.abort();
      clearCopyTimer();
    };
  }, [open, normalizedSessionId, loadShares, clearCopyTimer]);

  const createdShareUrl = useMemo(() => {
    if (!createdShare?.shareToken && !createdShare?.sharePath) return '';
    return buildSessionShareUrl(
      createdShare.shareToken,
      sharePathPrefix,
      undefined,
      createdShare.sharePath,
    );
  }, [createdShare?.sharePath, createdShare?.shareToken, sharePathPrefix]);

  const handleCreate = async () => {
    if (!normalizedSessionId || creating) return;
    setCreating(true);
    clearCopyTimer();
    setCopied(false);
    try {
      const expiresInHours = SESSION_SHARE_EXPIRY_HOURS[expiryPreset];
      const payload: CreateSessionSharePayload = {
        includeToolOutputs,
        visibility,
      };
      if (expiresInHours !== undefined) {
        payload.expiresInHours = expiresInHours;
      }
      const trimmedNote = note.trim();
      if (trimmedNote) {
        payload.note = trimmedNote;
      }

      const created = await createSessionShare(normalizedSessionId, payload);
      setCreatedShare(created);
      setNote('');
      message.success(copy.createdToast);
      onChanged?.();
      void loadShares(normalizedSessionId);
    } catch (err) {
      showApiError(err, copy.createFailedFallback);
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = async () => {
    if (!createdShareUrl) return;
    const ok = await copyText(createdShareUrl);
    if (!ok) {
      message.error(copy.copyFailedToast);
      return;
    }
    clearCopyTimer();
    setCopied(true);
    message.success(copy.copySuccessToast);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, COPY_RESET_MS);
  };

  const handleRevoke = async (shareId: string) => {
    if (!shareId || revokingId) return;
    setRevokingId(shareId);
    try {
      const revokedRes = await revokeSessionShare(shareId);
      message.success(copy.revokedToast);
      const effectiveRevokedAt = revokedRes.revokedAt ?? new Date().toISOString();
      setShares((prev) =>
        prev.map((item) =>
          item.id === shareId
            ? { ...item, status: 'revoked', revokedAt: effectiveRevokedAt }
            : item,
        ),
      );
      if (createdShare?.id === shareId) {
        setCreatedShare(null);
      }
      onChanged?.();
    } catch (err) {
      showApiError(err, copy.revokeFailedFallback);
    } finally {
      setRevokingId(null);
    }
  };

  const expiryOptions = useMemo(
    () =>
      (['1h', '24h', '7d', '30d', 'never'] as const).map((preset) => ({
        value: preset,
        label: copy.expiryOptions[preset],
      })),
    [copy.expiryOptions],
  );

  const visibilityOptions = useMemo(
    () => [
      {
        value: 'authenticated_team' as const,
        label: (
          <Space size={4}>
            <TeamOutlined aria-hidden />
            <span>{copy.visibilityTeam}</span>
          </Space>
        ),
      },
      {
        value: 'private_link' as const,
        label: (
          <Space size={4}>
            <GlobalOutlined aria-hidden />
            <span>{copy.visibilityPrivate}</span>
          </Space>
        ),
      },
    ],
    [copy.visibilityPrivate, copy.visibilityTeam],
  );

  const renderStatusBadge = (status: SessionShareStatus) => {
    if (status === 'active') {
      return (
        <Tag
          color="success"
          style={{ marginInlineEnd: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          <Badge status="success" />
          <span>{copy.statusActive}</span>
        </Tag>
      );
    }
    if (status === 'expired') {
      return (
        <Tag
          color="warning"
          style={{ marginInlineEnd: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          <Badge status="warning" />
          <span>{copy.statusExpired}</span>
        </Tag>
      );
    }
    return (
      <Tag
        color="default"
        style={{ marginInlineEnd: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        <Badge status="error" />
        <span>{copy.statusRevoked}</span>
      </Tag>
    );
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={680}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: token.colorPrimaryBg,
              color: token.colorPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <ShareAltOutlined aria-hidden />
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 15, lineHeight: 1.3 }}>
              {copy.modalTitle}
            </div>
            {sessionTitle?.trim() ? (
              <Text
                type="secondary"
                ellipsis={{ tooltip: sessionTitle.trim() }}
                style={{ fontSize: 12, display: 'block', maxWidth: 520 }}
              >
                {sessionTitle.trim()}
              </Text>
            ) : null}
          </div>
        </div>
      }
      footer={
        <Button onClick={onClose} data-testid="session-share-close-btn">
          {copy.closeBtn}
        </Button>
      }
      styles={{
        body: { paddingTop: 12, maxHeight: '72vh', overflowY: 'auto' },
      }}
    >
      {!normalizedSessionId ? (
        <Alert type="warning" showIcon title={copy.noSessionWarning} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 安全只读说明条 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 12px',
              borderRadius: 8,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
              fontSize: 12,
              color: token.colorTextSecondary,
            }}
          >
            <LockOutlined style={{ color: token.colorPrimary, flexShrink: 0 }} aria-hidden />
            <span>{copy.securityHint}</span>
          </div>

          {/* 上半区：创建分享快照表单 */}
          <div
            data-testid="session-share-create-form"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              padding: 16,
              borderRadius: CARD_RADIUS,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          >
            {/* 有效期快捷分段 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <Text strong style={{ fontSize: 13 }}>
                {copy.expiryLabel}
              </Text>
              <Segmented
                block
                value={expiryPreset}
                options={expiryOptions}
                onChange={(val) => setExpiryPreset(val as SessionShareExpiryPreset)}
                data-testid="session-share-expiry-segmented"
              />
            </div>

            {/* 访问范围 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <Text strong style={{ fontSize: 13 }}>
                {copy.visibilityLabel}
              </Text>
              <Segmented
                value={visibility}
                options={visibilityOptions}
                onChange={(val) => setVisibility(val as SessionShareVisibility)}
                data-testid="session-share-visibility-segmented"
              />
            </div>

            {/* 备注说明 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <Text strong style={{ fontSize: 13 }}>
                {copy.noteLabel}
              </Text>
              <Input.TextArea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={copy.notePlaceholder}
                autoSize={{ minRows: 2, maxRows: 3 }}
                maxLength={200}
                showCount
                allowClear
                data-testid="session-share-note-input"
              />
            </div>

            {/* 是否包含脱敏后工具输出 */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '10px 12px',
                borderRadius: 8,
                background: token.colorFillQuaternary,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: token.colorText }}>
                  {copy.includeToolsLabel}
                </div>
                <div style={{ fontSize: 12, color: token.colorTextSecondary }}>
                  {copy.includeToolsHint}
                </div>
              </div>
              <Switch
                checked={includeToolOutputs}
                onChange={setIncludeToolOutputs}
                aria-label={copy.includeToolsLabel}
                data-testid="session-share-include-tools-switch"
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                type="primary"
                icon={<LinkOutlined aria-hidden />}
                loading={creating}
                onClick={handleCreate}
                data-testid="session-share-submit-btn"
              >
                {creating ? copy.creatingBtn : copy.createBtn}
              </Button>
            </div>
          </div>

          {/* 仅此一次展示完整分享链接的绿色高亮卡片 */}
          {createdShare && createdShareUrl ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="session-share-created-card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: 16,
                borderRadius: CARD_RADIUS,
                background: token.colorSuccessBg,
                border: `1px solid ${token.colorSuccessBorder}`,
                transition: 'background-color 0.2s ease, border-color 0.2s ease, opacity 0.2s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <SafetyCertificateOutlined
                  style={{ fontSize: 18, color: token.colorSuccess }}
                  aria-hidden
                />
                <Text strong style={{ fontSize: 14, color: token.colorSuccessText }}>
                  {copy.createdTitle}
                </Text>
              </div>
              <Text style={{ fontSize: 12, color: token.colorTextSecondary }}>
                {copy.createdWarning}
              </Text>

              {/* 完整链接展示框 */}
              <div
                data-testid="session-share-created-url"
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorSuccessBorder}`,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  color: token.colorText,
                  wordBreak: 'break-all',
                  userSelect: 'all',
                }}
              >
                {createdShareUrl}
              </div>

              {/* 操作按钮：一键复制（带勾选微动效）+ 新窗口打开预览 */}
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
                  <Button
                    type="primary"
                    icon={
                      copied ? (
                        <CheckOutlined aria-hidden />
                      ) : (
                        <CopyOutlined aria-hidden />
                      )
                    }
                    onClick={handleCopyLink}
                    data-testid="session-share-copy-btn"
                    style={{
                      background: copied ? token.colorSuccess : undefined,
                      borderColor: copied ? token.colorSuccess : undefined,
                      transform: copied ? 'scale(1.02)' : 'scale(1)',
                      transition:
                        'background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, transform 0.15s ease',
                    }}
                  >
                    {copied ? copy.copiedLinkBtn : copy.copyLinkBtn}
                  </Button>
                  <Button
                    icon={<ExportOutlined aria-hidden />}
                    href={createdShareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="session-share-preview-btn"
                  >
                    {copy.openPreviewBtn}
                  </Button>
                </Space>

                <Space size={6} wrap>
                  <Tag
                    style={{
                      marginInlineEnd: 0,
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 11,
                    }}
                  >
                    {createdShare.tokenPrefix}
                  </Tag>
                  {createdShare.snapshotSha256 ? (
                    <Tooltip title={copy.sha256Tooltip(createdShare.snapshotSha256)}>
                      <Tag
                        color="success"
                        style={{
                          marginInlineEnd: 0,
                          fontFamily: FONT_STACKS.mono,
                          fontSize: 11,
                        }}
                      >
                        SHA-256 {createdShare.snapshotSha256.slice(0, 10)}…
                      </Tag>
                    </Tooltip>
                  ) : null}
                </Space>
              </div>
            </div>
          ) : null}

          <Divider style={{ margin: '2px 0' }} />

          {/* 下半区：历史分享列表 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <Space size={8}>
                <Text strong style={{ fontSize: 14 }}>
                  {copy.historyTitle}
                </Text>
                <Tag style={{ marginInlineEnd: 0 }}>{copy.historyCount(shares.length)}</Tag>
              </Space>
              <Tooltip title={copy.refreshTooltip}>
                <Button
                  size="small"
                  type="text"
                  icon={<ReloadOutlined aria-hidden />}
                  loading={listLoading}
                  onClick={() => void loadShares(normalizedSessionId)}
                  aria-label={copy.refreshTooltip}
                  data-testid="session-share-refresh-btn"
                />
              </Tooltip>
            </div>

            {listError ? (
              <Alert
                type="error"
                showIcon
                title={listError}
                action={
                  <Button
                    size="small"
                    onClick={() => void loadShares(normalizedSessionId)}
                    data-testid="session-share-retry-btn"
                  >
                    {copy.retryBtn}
                  </Button>
                }
              />
            ) : listLoading && shares.length === 0 ? (
              <div
                style={{
                  padding: '28px 0',
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <Spin size="small" />
                <Text type="secondary" style={{ fontSize: 13 }}>
                  {copy.loadingList}
                </Text>
              </div>
            ) : shares.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={copy.emptyHistory}
                style={{ margin: '16px 0' }}
              />
            ) : (
              <div
                data-testid="session-share-history-list"
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                {shares.map((item) => {
                  const status = resolveSessionShareStatus(item);
                  const canRevoke = status === 'active';
                  const views = typeof item.viewCount === 'number' ? item.viewCount : 0;
                  const visLabel =
                    item.visibility === 'private_link'
                      ? copy.visibilityPrivate
                      : copy.visibilityTeam;

                  return (
                    <div
                      key={item.id}
                      data-testid={`session-share-item-${item.id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 10,
                        border: `1px solid ${token.colorBorderSecondary}`,
                        background:
                          status === 'active' ? token.colorBgContainer : token.colorFillAlter,
                        opacity: status === 'revoked' ? 0.72 : 1,
                        transition:
                          'background-color 0.2s ease, border-color 0.2s ease, opacity 0.2s ease',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        <Space size={6} wrap>
                          <Tag
                            style={{
                              marginInlineEnd: 0,
                              fontFamily: FONT_STACKS.mono,
                              fontSize: 12,
                            }}
                          >
                            {item.tokenPrefix}
                          </Tag>
                          {renderStatusBadge(status)}
                          {item.visibility ? (
                            <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{visLabel}</Tag>
                          ) : null}
                        </Space>

                        {item.note?.trim() ? (
                          <Text style={{ fontSize: 13 }}>{item.note.trim()}</Text>
                        ) : null}

                        <Space
                          size={12}
                          wrap
                          style={{ fontSize: 12, color: token.colorTextSecondary }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <EyeOutlined aria-hidden />
                            <span>{copy.viewsCount(views)}</span>
                          </span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <ClockCircleOutlined aria-hidden />
                            <span>{copy.createdAtLabel(formatDateTime(item.createdAt))}</span>
                          </span>
                          <span>
                            {item.expiresAt
                              ? copy.expiresAtLabel(formatDateTime(item.expiresAt))
                              : copy.neverExpires}
                          </span>
                        </Space>
                      </div>

                      {canRevoke ? (
                        <div style={{ flexShrink: 0 }}>
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<DeleteOutlined aria-hidden />}
                            loading={revokingId === item.id}
                            data-testid={`session-share-revoke-btn-${item.id}`}
                            onClick={(event) => {
                              void dangerPopconfirm({
                                title: copy.revokeConfirmTitle,
                                description: copy.revokeConfirmDesc,
                                okText: copy.revokeConfirmOk,
                                cancelText: copy.revokeConfirmCancel,
                                event,
                              }).then((ok) => {
                                if (ok) handleRevoke(item.id);
                              });
                            }}
                          >
                            {copy.revokeBtn}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
