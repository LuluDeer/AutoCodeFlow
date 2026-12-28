/**
 * UX-F8：Web 工作台个人节点在线状态与一键接力桌面端芯片。
 *
 * 能力边界：
 *  - 调用既有 `GET /api/nodes/mine`（经 `apps/admin-web/src/api/nodes.ts`）识别当前账号
 *    绑定的个人节点（`capabilityProfile === 'personal'`）是否在线；
 *  - 在线时绿点展示「我的设备在线」，离线/未绑定时灰点展示「未绑定或离线」；
 *  - 存在合法 `sessionId` 且个人节点在线时，提供一键「在桌面端打开继续」按钮，
 *    触发 `autocodeflow://employee-session/<sessionId>` 协议深链并展示温和提示。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Tooltip, theme } from 'antd';
import { DesktopOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { nodesApi, type NodeItem } from '../../api/nodes';

const POLL_INTERVAL_MS = 30_000;
const HINT_DURATION_MS = 6_000;
/** 与桌面端 `deeplink.ts` 保持同一白名单字符集：仅允许安全 UUID / 字母数字会话 ID。 */
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

type NodePresence = 'loading' | 'online' | 'offline';

interface HandoffCopy {
  online: string;
  offline: string;
  loading: string;
  openInDesktop: string;
  onlineTooltip: string;
  offlineTooltip: string;
  handoffHint: string;
  versionPrefix: string;
}

const COPY: Record<'zh' | 'en', HandoffCopy> = {
  zh: {
    online: '我的设备在线',
    offline: '未绑定或离线',
    loading: '检查设备状态…',
    openInDesktop: '在桌面端打开继续',
    onlineTooltip: '已检测到当前账号的个人桌面端在线，可一键接力当前会话到本地继续处理',
    offlineTooltip: '未检测到在线的个人桌面端；启动并登录 AutoCodeFlow 桌面客户端后可一键接力',
    handoffHint: '已尝试唤起桌面端继续当前会话；若未弹出，请确认 AutoCodeFlow 桌面端正在运行。',
    versionPrefix: '版本',
  },
  en: {
    online: 'My device online',
    offline: 'Unbound or offline',
    loading: 'Checking device…',
    openInDesktop: 'Continue in Desktop',
    onlineTooltip: 'Your personal AutoCodeFlow Desktop node is online and ready for session handoff',
    offlineTooltip: 'No online personal device detected. Launch and sign in to AutoCodeFlow Desktop to enable handoff.',
    handoffHint: 'Opening session in AutoCodeFlow Desktop. If nothing appeared, make sure the desktop app is installed and running.',
    versionPrefix: 'v',
  },
};

function sanitizeSessionId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return SAFE_SESSION_ID_RE.test(trimmed) ? trimmed : null;
}

function buildEmployeeSessionDeepLink(sessionId: string): string {
  return `autocodeflow://employee-session/${encodeURIComponent(sessionId)}`;
}

function findOnlinePersonalNode(nodes: readonly NodeItem[]): NodeItem | null {
  for (const node of nodes) {
    if (node.capabilityProfile === 'personal' && node.status === 'online') {
      return node;
    }
  }
  return null;
}

function triggerProtocolUrl(url: string): void {
  if (typeof document === 'undefined') return;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    document.body.removeChild(anchor);
  }
}

export interface PersonalNodeHandoffChipProps {
  /** 当前工作台会话 ID；缺失或非法时仅展示设备在线状态，不显示接力按钮。 */
  sessionId?: string | null;
  /** 可选：覆写深链触发方式（便于单测或嵌入宿主拦截）。 */
  onOpenDeepLink?: (url: string) => void;
  className?: string;
}

export default function PersonalNodeHandoffChip({
  sessionId,
  onOpenDeepLink,
  className,
}: PersonalNodeHandoffChipProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const copy = useMemo<HandoffCopy>(
    () => ((i18n.language || 'zh').toLowerCase().startsWith('en') ? COPY.en : COPY.zh),
    [i18n.language],
  );

  const [presence, setPresence] = useState<NodePresence>('loading');
  const [onlineNode, setOnlineNode] = useState<NodeItem | null>(null);
  const [handoffHintVisible, setHandoffHintVisible] = useState(false);

  const hintTimerRef = useRef<number | null>(null);
  const activeControllerRef = useRef<AbortController | null>(null);

  const fetchPresence = useCallback(() => {
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    void nodesApi
      .listMine(controller.signal, { skipGlobalToast: true })
      .then((nodes) => {
        if (controller.signal.aborted) return;
        const found = Array.isArray(nodes) ? findOnlinePersonalNode(nodes) : null;
        setOnlineNode(found);
        setPresence(found ? 'online' : 'offline');
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOnlineNode(null);
        setPresence('offline');
      });
  }, []);

  useEffect(() => {
    fetchPresence();
    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        fetchPresence();
      }
    }, POLL_INTERVAL_MS);
    const onFocus = () => fetchPresence();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      activeControllerRef.current?.abort();
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
    };
  }, [fetchPresence]);

  const validSessionId = useMemo(() => sanitizeSessionId(sessionId), [sessionId]);
  const isOnline = presence === 'online';
  const canHandoff = isOnline && validSessionId !== null;

  const handleOpenInDesktop = useCallback(() => {
    if (!validSessionId) return;
    const url = buildEmployeeSessionDeepLink(validSessionId);
    if (onOpenDeepLink) {
      onOpenDeepLink(url);
    } else {
      triggerProtocolUrl(url);
    }
    setHandoffHintVisible(true);
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    hintTimerRef.current = window.setTimeout(() => {
      setHandoffHintVisible(false);
      hintTimerRef.current = null;
    }, HINT_DURATION_MS);
  }, [onOpenDeepLink, validSessionId]);

  const dotColor = isOnline ? token.colorSuccess : token.colorTextQuaternary;
  const statusLabel = presence === 'loading'
    ? copy.loading
    : isOnline
      ? copy.online
      : copy.offline;
  const tooltipText = isOnline
    ? onlineNode?.clientVersion
      ? `${copy.onlineTooltip}（${copy.versionPrefix} ${onlineNode.clientVersion}）`
      : copy.onlineTooltip
    : copy.offlineTooltip;

  return (
    <span
      data-testid="personal-node-handoff-chip"
      className={className}
      style={{
        display: 'inline-flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <Tooltip title={tooltipText}>
        <span
          data-testid="personal-node-status-badge"
          data-status={presence}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 12,
            lineHeight: '18px',
            border: `1px solid ${isOnline ? token.colorSuccessBorder : token.colorBorderSecondary}`,
            background: isOnline ? token.colorSuccessBg : token.colorFillAlter,
            color: isOnline ? token.colorSuccessText : token.colorTextSecondary,
            whiteSpace: 'nowrap',
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              backgroundColor: dotColor,
              flexShrink: 0,
            }}
          />
          <span>{statusLabel}</span>
        </span>
      </Tooltip>

      {canHandoff ? (
        <Button
          size="small"
          type="default"
          icon={<DesktopOutlined aria-hidden />}
          data-testid="personal-node-handoff-open"
          onClick={handleOpenInDesktop}
        >
          {copy.openInDesktop}
        </Button>
      ) : null}

      {handoffHintVisible ? (
        <span
          role="status"
          aria-live="polite"
          data-testid="personal-node-handoff-hint"
          style={{
            fontSize: 12,
            color: token.colorTextSecondary,
          }}
        >
          {copy.handoffHint}
        </span>
      ) : null}
    </span>
  );
}
