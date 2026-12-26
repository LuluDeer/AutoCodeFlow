import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Input,
  Modal,
  Popconfirm,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DisconnectOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  KeyOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  deriveMcpOAuthPosture,
  mcpOAuthApi,
  parseOAuthCodeInput,
  type McpOAuthConfigSummary,
  type McpOAuthPosture,
  type McpOAuthStartResponse,
  type McpOAuthStatus,
} from '../../api/mcpOAuth';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

export interface McpOAuthActionButtonProps {
  serverId: string;
  serverName: string;
  authRequired?: boolean;
  oauthConfigJson?: McpOAuthConfigSummary | null;
  /** 授权、刷新或撤销成功后的回调（通知父列表同步状态）。 */
  onChanged?: () => void;
}

const COPY = {
  zh: {
    authorized: '已授权',
    expiring: '即将过期',
    authRequired: '需授权',
    unconfigured: 'OAuth 未配齐',
    authorizeBtn: 'OAuth 2.1 授权',
    reauthorizeBtn: '重新授权',
    refreshBtn: '刷新令牌',
    revokeBtn: '撤销授权',
    unconfiguredTip: '请先在服务器配置中补齐 authorizationEndpoint / tokenEndpoint / clientId',
    noRefreshTip: '远端授权服务器未下发 refresh_token，如需续期请重新授权',
    startFail: '发起 OAuth 2.1 授权失败',
    startOpened: '已在新窗口打开 OAuth 2.1 授权页，完成后可自动回调或在此粘贴授权码',
    refreshSuccess: 'OAuth 令牌已刷新',
    refreshCoalesced: '已复用同辈实例刚完成的令牌刷新',
    refreshFail: '刷新 OAuth 令牌失败',
    revokeConfirmTitle: '撤销该 MCP 服务器的 OAuth 授权？',
    revokeConfirmDesc: '将立即清除本地加密令牌并标记为需重新鉴权。',
    revokeConfirmRemote: '同时尽力调用远端撤销端点吊销令牌。',
    revokeOk: '确认撤销',
    cancel: '取消',
    revokeSuccess: '已撤销本地 OAuth 授权',
    revokeSuccessRemote: '已撤销 OAuth 授权并通知远端吊销端点',
    revokeFail: '撤销 OAuth 授权失败',
    modalTitle: (name: string) => `OAuth 2.1 授权码兑换 · ${name}`,
    modalStep1: '1. 在弹出的授权页面完成登录与同意（如被浏览器拦截，请点击下方打开或复制链接）：',
    openAuthUrl: '打开授权页',
    copyAuthUrl: '复制授权链接',
    copied: '已复制到剪贴板',
    copyFail: '复制失败，请手动选中复制',
    redirectUriLabel: '回调地址',
    stateLabel: '单次防 CSRF state',
    expiresAtLabel: '有效期至',
    modalStep2:
      '2. 若授权页已自动回跳到平台回调端点，点击「检查授权状态」即可；若使用手工回调，请粘贴授权码或完整回调 URL：',
    codePlaceholder: '粘贴 authorization code 或完整回调 URL（...?code=...&state=...）',
    stateMismatchWarn: '粘贴 URL 中的 state 与本次发起不匹配，请核对后重试',
    codeRequired: '请先输入授权码或回调 URL',
    exchangeBtn: '完成授权码兑换',
    exchangeSuccess: 'OAuth 2.1 授权完成，加密令牌已安全落库',
    exchangeFail: '授权码兑换失败',
    checkStatusBtn: '刷新授权状态',
    statusStillPending: '尚未检测到有效授权，请确认授权页已完成或改用下方授权码兑换',
    tipExpires: '令牌过期',
    tipNoExpiry: '未返回过期时间',
    tipRefreshed: '最近刷新',
    tipScopes: '授权范围',
    tipFingerprintBad: '服务器配置指纹已变化，需要重新授权',
    tipRefreshAvail: '支持 refresh_token 自动续期',
    tipNoRefreshToken: '无 refresh_token',
  },
  en: {
    authorized: 'Authorized',
    expiring: 'Expiring',
    authRequired: 'Auth Required',
    unconfigured: 'OAuth Incomplete',
    authorizeBtn: 'Authorize',
    reauthorizeBtn: 'Re-authorize',
    refreshBtn: 'Refresh',
    revokeBtn: 'Revoke',
    unconfiguredTip: 'Configure authorizationEndpoint, tokenEndpoint, and clientId first',
    noRefreshTip: 'No refresh_token was issued; re-authorize to renew',
    startFail: 'Failed to start OAuth 2.1 flow',
    startOpened: 'Opened OAuth 2.1 authorization page in a new tab',
    refreshSuccess: 'OAuth token refreshed',
    refreshCoalesced: 'Reused concurrent token refresh completed by peer',
    refreshFail: 'Failed to refresh OAuth token',
    revokeConfirmTitle: 'Revoke OAuth authorization for this MCP server?',
    revokeConfirmDesc: 'Clears encrypted local tokens and marks the server as Auth Required.',
    revokeConfirmRemote: 'Also invokes the remote revocation endpoint on a best-effort basis.',
    revokeOk: 'Revoke',
    cancel: 'Cancel',
    revokeSuccess: 'Local OAuth authorization revoked',
    revokeSuccessRemote: 'OAuth authorization revoked locally and remotely',
    revokeFail: 'Failed to revoke OAuth authorization',
    modalTitle: (name: string) => `OAuth 2.1 Code Exchange · ${name}`,
    modalStep1: '1. Complete sign-in in the authorization tab (or open / copy the URL below):',
    openAuthUrl: 'Open Authorization Page',
    copyAuthUrl: 'Copy URL',
    copied: 'Copied to clipboard',
    copyFail: 'Copy failed — please copy manually',
    redirectUriLabel: 'Redirect URI',
    stateLabel: 'One-time state',
    expiresAtLabel: 'Expires at',
    modalStep2:
      '2. If the browser callback already completed automatically, click Refresh Status; otherwise paste the code or full callback URL:',
    codePlaceholder: 'Paste authorization code or callback URL (...?code=...&state=...)',
    stateMismatchWarn: 'The state parameter in the pasted URL does not match this session',
    codeRequired: 'Enter an authorization code or callback URL first',
    exchangeBtn: 'Exchange Code',
    exchangeSuccess: 'OAuth 2.1 authorization complete — encrypted tokens stored',
    exchangeFail: 'Failed to exchange authorization code',
    checkStatusBtn: 'Refresh Status',
    statusStillPending: 'Authorization not detected yet; finish in browser or paste the code below',
    tipExpires: 'Expires',
    tipNoExpiry: 'No expiry reported',
    tipRefreshed: 'Last refreshed',
    tipScopes: 'Scopes',
    tipFingerprintBad: 'Server configuration fingerprint changed — re-authorization required',
    tipRefreshAvail: 'Refresh token stored',
    tipNoRefreshToken: 'No refresh token',
  },
} as const;

type CopyPack = (typeof COPY)['zh'] | (typeof COPY)['en'];

const POSTURE_META: Record<
  McpOAuthPosture,
  { color: string; labelKey: 'authorized' | 'expiring' | 'authRequired' | 'unconfigured' }
> = {
  authorized: { color: 'success', labelKey: 'authorized' },
  expiring: { color: 'warning', labelKey: 'expiring' },
  auth_required: { color: 'error', labelKey: 'authRequired' },
  unconfigured: { color: 'default', labelKey: 'unconfigured' },
};

const INFO_BOX_STYLE: CSSProperties = {
  background: 'var(--acf-color-surface-raised)',
  border: '1px solid var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-sm)',
  padding: '10px 12px',
  fontSize: 'var(--acf-font-xs)',
};

const MONO_STYLE: CSSProperties = {
  fontFamily: 'var(--acf-font-family-mono)',
  wordBreak: 'break-all',
};

function renderPostureIcon(posture: McpOAuthPosture) {
  if (posture === 'authorized') return <CheckCircleOutlined />;
  if (posture === 'expiring') return <ClockCircleOutlined />;
  if (posture === 'auth_required') return <WarningOutlined />;
  return <ExclamationCircleOutlined />;
}

function buildStatusTooltip(status: McpOAuthStatus | null, copy: CopyPack): string {
  if (!status) return copy.unconfiguredTip;
  const lines: string[] = [];
  if (!status.fingerprintValid) {
    lines.push(copy.tipFingerprintBad);
  }
  lines.push(
    `${copy.tipExpires}: ${status.tokenExpiresAt ? formatDateTime(status.tokenExpiresAt) : copy.tipNoExpiry}`,
  );
  if (status.lastRefreshedAt) {
    lines.push(`${copy.tipRefreshed}: ${formatDateTime(status.lastRefreshedAt)}`);
  }
  if (status.scopes.length > 0) {
    lines.push(`${copy.tipScopes}: ${status.scopes.join(', ')}`);
  }
  lines.push(status.hasRefreshToken ? copy.tipRefreshAvail : copy.tipNoRefreshToken);
  return lines.join(' · ');
}

function OAuthExchangeModal({
  serverName,
  session,
  copy,
  exchanging,
  checkingStatus,
  rawCodeInput,
  onRawCodeChange,
  onExchange,
  onCheckStatus,
  onClose,
}: {
  serverName: string;
  session: McpOAuthStartResponse | null;
  copy: CopyPack;
  exchanging: boolean;
  checkingStatus: boolean;
  rawCodeInput: string;
  onRawCodeChange: (val: string) => void;
  onExchange: () => void;
  onCheckStatus: () => void;
  onClose: () => void;
}) {
  const parsed = useMemo(() => parseOAuthCodeInput(rawCodeInput), [rawCodeInput]);
  const stateMismatch = Boolean(
    session && parsed.state && parsed.state !== session.state,
  );

  const handleCopyUrl = async () => {
    if (!session) return;
    const ok = await copyText(session.authorizationUrl);
    if (ok) {
      message.success(copy.copied);
    } else {
      message.error(copy.copyFail);
    }
  };

  return (
    <Modal
      title={copy.modalTitle(serverName)}
      open={session !== null}
      onCancel={onClose}
      destroyOnHidden
      width={600}
      footer={
        <Space wrap>
          <Button onClick={onClose}>{copy.cancel}</Button>
          <Button
            icon={<SyncOutlined />}
            loading={checkingStatus}
            onClick={onCheckStatus}
            data-testid="mcp-oauth-check-status-btn"
          >
            {copy.checkStatusBtn}
          </Button>
          <Button
            type="primary"
            icon={<SafetyCertificateOutlined />}
            loading={exchanging}
            disabled={!parsed.code || stateMismatch}
            onClick={onExchange}
            data-testid="mcp-oauth-exchange-submit-btn"
          >
            {copy.exchangeBtn}
          </Button>
        </Space>
      }
    >
      {session && (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Text>{copy.modalStep1}</Text>
          <div style={INFO_BOX_STYLE}>
            <Space orientation="vertical" size={6} style={{ width: '100%' }}>
              <Space size={8} wrap>
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<ExportOutlined />}
                  href={session.authorizationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {copy.openAuthUrl}
                </Button>
                <Button
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={() => void handleCopyUrl()}
                >
                  {copy.copyAuthUrl}
                </Button>
              </Space>
              <Text type="secondary" style={MONO_STYLE}>
                {copy.redirectUriLabel}: {session.redirectUri}
              </Text>
              <Text type="secondary" style={MONO_STYLE}>
                {copy.stateLabel}: {session.state.slice(0, 12)}… · {copy.expiresAtLabel}:{' '}
                {formatDateTime(session.expiresAt)}
              </Text>
            </Space>
          </div>

          <Text>{copy.modalStep2}</Text>
          <Input.TextArea
            rows={3}
            value={rawCodeInput}
            onChange={(e) => onRawCodeChange(e.target.value)}
            placeholder={copy.codePlaceholder}
            autoComplete="off"
            data-testid="mcp-oauth-code-input"
          />

          {stateMismatch && (
            <Alert type="warning" showIcon title={copy.stateMismatchWarn} />
          )}
        </Space>
      )}
    </Modal>
  );
}

export function McpOAuthActionButton({
  serverId,
  serverName,
  authRequired = false,
  oauthConfigJson,
  onChanged,
}: McpOAuthActionButtonProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const [status, setStatus] = useState<McpOAuthStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [starting, setStarting] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [revoking, setRevoking] = useState(false);

  const [startSession, setStartSession] = useState<McpOAuthStartResponse | null>(null);
  const [rawCodeInput, setRawCodeInput] = useState('');

  const fetchStatus = useCallback(
    async (signal?: AbortSignal): Promise<McpOAuthStatus | null> => {
      setLoadingStatus(true);
      try {
        const res = await mcpOAuthApi.getStatus(serverId, signal);
        if (!signal?.aborted) setStatus(res);
        return res;
      } catch {
        return null;
      } finally {
        if (!signal?.aborted) setLoadingStatus(false);
      }
    },
    [serverId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchStatus(controller.signal);
    return () => controller.abort();
  }, [fetchStatus, authRequired, oauthConfigJson]);

  const posture = useMemo(
    () => deriveMcpOAuthPosture(status, authRequired),
    [status, authRequired],
  );
  const postureMeta = POSTURE_META[posture];
  const configured = status?.configured ?? Boolean(oauthConfigJson?.authorizationEndpoint);
  const hasGrant = Boolean(status?.authorized || status?.hasRefreshToken);
  const canRefresh = Boolean(configured && status?.hasRefreshToken);

  const handleStart = async () => {
    setStarting(true);
    try {
      const res = await mcpOAuthApi.start(serverId);
      setStartSession(res);
      setRawCodeInput('');
      window.open(res.authorizationUrl, '_blank', 'noopener,noreferrer');
      message.success(copy.startOpened);
    } catch (err: unknown) {
      showApiError(err, copy.startFail);
    } finally {
      setStarting(false);
    }
  };

  const handleExchange = async () => {
    if (!startSession) return;
    const parsed = parseOAuthCodeInput(rawCodeInput);
    if (!parsed.code) {
      message.error(copy.codeRequired);
      return;
    }
    setExchanging(true);
    try {
      await mcpOAuthApi.exchange(serverId, {
        code: parsed.code,
        state: startSession.state,
        redirectUri: startSession.redirectUri,
      });
      setRawCodeInput('');
      setStartSession(null);
      message.success(copy.exchangeSuccess);
      await fetchStatus();
      onChanged?.();
    } catch (err: unknown) {
      showApiError(err, copy.exchangeFail);
    } finally {
      setExchanging(false);
    }
  };

  const handleCheckCallbackStatus = async () => {
    const latest = await fetchStatus();
    if (latest && latest.authorized && !latest.authRequired) {
      setRawCodeInput('');
      setStartSession(null);
      message.success(copy.exchangeSuccess);
      onChanged?.();
    } else {
      message.info(copy.statusStillPending);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const res = await mcpOAuthApi.refresh(serverId);
      message.success(res.coalesced ? copy.refreshCoalesced : copy.refreshSuccess);
      await fetchStatus();
      onChanged?.();
    } catch (err: unknown) {
      showApiError(err, copy.refreshFail);
    } finally {
      setRefreshing(false);
    }
  };

  const handleRevoke = async () => {
    setRevoking(true);
    try {
      const res = await mcpOAuthApi.revoke(serverId);
      message.success(res.remoteRevoked ? copy.revokeSuccessRemote : copy.revokeSuccess);
      await fetchStatus();
      onChanged?.();
    } catch (err: unknown) {
      showApiError(err, copy.revokeFail);
    } finally {
      setRevoking(false);
    }
  };

  const revokeDescription = status?.revocationSupported
    ? `${copy.revokeConfirmDesc} ${copy.revokeConfirmRemote}`
    : copy.revokeConfirmDesc;

  return (
    <>
      <Space size={4} wrap data-testid={`mcp-oauth-controls-${serverId}`}>
        <Tooltip title={buildStatusTooltip(status, copy)}>
          <Tag
            color={postureMeta.color}
            icon={renderPostureIcon(posture)}
            style={{ marginInlineEnd: 0 }}
            data-testid={`mcp-oauth-status-badge-${serverId}`}
          >
            {copy[postureMeta.labelKey]}
          </Tag>
        </Tooltip>

        <Tooltip title={!configured ? copy.unconfiguredTip : undefined}>
          <Button
            size="small"
            type={posture === 'auth_required' ? 'primary' : 'link'}
            icon={<KeyOutlined />}
            loading={starting}
            disabled={!configured}
            onClick={() => void handleStart()}
            data-testid={`mcp-oauth-authorize-btn-${serverId}`}
          >
            {posture === 'authorized' ? copy.reauthorizeBtn : copy.authorizeBtn}
          </Button>
        </Tooltip>

        {hasGrant && (
          <Tooltip title={!canRefresh ? copy.noRefreshTip : copy.refreshBtn}>
            <Button
              size="small"
              type="text"
              icon={<SyncOutlined />}
              loading={refreshing}
              disabled={!canRefresh}
              onClick={() => void handleRefresh()}
              data-testid={`mcp-oauth-refresh-btn-${serverId}`}
            >
              {copy.refreshBtn}
            </Button>
          </Tooltip>
        )}

        {hasGrant && (
          <Popconfirm
            title={copy.revokeConfirmTitle}
            description={revokeDescription}
            okText={copy.revokeOk}
            okButtonProps={{ danger: true }}
            cancelText={copy.cancel}
            onConfirm={() => void handleRevoke()}
          >
            <Button
              size="small"
              type="text"
              danger
              icon={<DisconnectOutlined />}
              loading={revoking}
              data-testid={`mcp-oauth-revoke-btn-${serverId}`}
            >
              {copy.revokeBtn}
            </Button>
          </Popconfirm>
        )}
      </Space>

      <OAuthExchangeModal
        serverName={serverName}
        session={startSession}
        copy={copy}
        exchanging={exchanging}
        checkingStatus={loadingStatus}
        rawCodeInput={rawCodeInput}
        onRawCodeChange={setRawCodeInput}
        onExchange={() => void handleExchange()}
        onCheckStatus={() => void handleCheckCallbackStatus()}
        onClose={() => {
          setRawCodeInput('');
          setStartSession(null);
        }}
      />
    </>
  );
}

export default McpOAuthActionButton;
