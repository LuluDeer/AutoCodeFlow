// ALLOW: Wave 44–58 功能与测试集中本文件（EphemeralSessionBanner@L131 函数体 305 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Select, Tag, Tooltip } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  EyeInvisibleOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  createEphemeralSession,
  promoteEphemeralSession,
  wipeEphemeralSession,
} from '../../api/ephemeralAndPrefs';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  EPHEMERAL_SESSION_BOUNDS,
  EPHEMERAL_TTL_OPTIONS,
  formatCountdownMmSs,
  type EphemeralSessionBannerProps,
} from './ephemeralAndPrefsTypes';
import './workbench-persona-ephemeral.css';

interface WipedReceipt {
  token: string;
  wipedAtIso: string;
}

const COPY = {
  zh: {
    bannerAria: '零持久化无痕会话状态栏',
    activeTitle: '无痕隐私会话已启用',
    expiringTitle: '无痕隐私会话即将过期',
    expiredTitle: '无痕隐私会话已过期',
    privacyIndicator: '零落盘/知识库持久化 · 不参与模型训练与审计回放',
    ttlPrefix: '剩余',
    ttlExpired: '已过期',
    ttlTooltip: (formattedExpiry: string) =>
      `预计过期时间：${formattedExpiry}（内存滑动 TTL，硬上限 2 小时）`,
    turnsBadge: (n: number) => `${groupDigits(n)} 轮对话`,
    promoteBtn: '转为正式会话',
    promoteTooltip: '将当前内存对话经脱敏后事务性转正为持久化会话，并立即清除无痕令牌',
    wipeBtn: '立即擦除',
    wipeTooltip: '立即零化并从内存中销毁全部对话正文与无痕令牌',
    inactiveHint: '无痕模式：对话仅驻留内存，零落库、零记忆提取',
    startBtn: '开启无痕会话',
    ttlSelectAria: '选择无痕会话空闲过期时长',
    ttlOption: (mins: number) => `${mins} 分钟`,
    startSuccess: '已开启零持久化无痕会话',
    startFail: '开启无痕会话失败',
    wipeSuccess: '无痕会话已立即零化并从内存清除',
    wipeFail: '擦除无痕会话失败',
    promoteSuccess: (steps: number) =>
      `已转为正式持久化会话（写入 ${groupDigits(steps)} 条记录）`,
    promoteFail: '转正为持久化会话失败',
    wipedBannerTitle: '无痕会话已立即擦除',
    wipedBannerDetail: (timeText: string) =>
      `已于 ${timeText} 从进程内存零化清除 · 零落盘、零知识库写入`,
    startNewAfterWipe: '新建无痕会话',
    dismissWipedAria: '关闭擦除提示',
  },
  en: {
    bannerAria: 'Zero-persistence ephemeral session privacy banner',
    activeTitle: 'Incognito Session Active',
    expiringTitle: 'Incognito Session Expiring Soon',
    expiredTitle: 'Incognito Session Expired',
    privacyIndicator: 'Zero disk/KB persistence · Excluded from training & audit replay',
    ttlPrefix: 'TTL',
    ttlExpired: 'Expired',
    ttlTooltip: (formattedExpiry: string) =>
      `Expires at ${formattedExpiry} (sliding in-memory TTL, 2h hard ceiling)`,
    turnsBadge: (n: number) => `${groupDigits(n)} turns`,
    promoteBtn: 'Promote to Saved Session',
    promoteTooltip:
      'Redacts secrets and persists this transcript into a regular saved session, then zeroizes the ephemeral token',
    wipeBtn: 'Wipe Now',
    wipeTooltip: 'Immediately zeroize and purge all turns and token from process memory',
    inactiveHint: 'Incognito mode: memory-only transcript, zero DB/KB persistence',
    startBtn: 'Start Incognito Session',
    ttlSelectAria: 'Select incognito session idle TTL',
    ttlOption: (mins: number) => `${mins}m TTL`,
    startSuccess: 'Zero-persistence incognito session started',
    startFail: 'Failed to start incognito session',
    wipeSuccess: 'Incognito session wiped and zeroized from memory',
    wipeFail: 'Failed to wipe incognito session',
    promoteSuccess: (steps: number) =>
      `Promoted to saved session (${groupDigits(steps)} steps persisted)`,
    promoteFail: 'Failed to promote ephemeral session',
    wipedBannerTitle: 'Incognito Session Wiped',
    wipedBannerDetail: (timeText: string) =>
      `Zeroized from memory at ${timeText} · Zero disk or KB persistence`,
    startNewAfterWipe: 'Start New Incognito',
    dismissWipedAria: 'Dismiss wiped confirmation',
  },
} as const;

function clampTtl(raw: number | undefined): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : EPHEMERAL_SESSION_BOUNDS.defaultTtlMinutes;
  return Math.min(
    EPHEMERAL_SESSION_BOUNDS.maxTtlMinutes,
    Math.max(EPHEMERAL_SESSION_BOUNDS.minTtlMinutes, n),
  );
}

function parseExpiryMs(expiresAt: string | undefined): number {
  if (!expiresAt) return 0;
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function EphemeralSessionBanner({
  session,
  employeeId = null,
  modelRef = null,
  defaultTtlMinutes = EPHEMERAL_SESSION_BOUNDS.defaultTtlMinutes,
  busy = false,
  onStarted,
  onWiped,
  onPromoted,
  onExpired,
  nowMs,
  compact = false,
  className,
}: EphemeralSessionBannerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const getNow = useCallback(() => (nowMs ? nowMs() : Date.now()), [nowMs]);

  const [selectedTtl, setSelectedTtl] = useState<number>(() => clampTtl(defaultTtlMinutes));
  const [starting, setStarting] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [wipedReceipt, setWipedReceipt] = useState<WipedReceipt | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => getNow());

  const expiredNotifiedTokenRef = useRef<string | null>(null);
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;

  // Clear wiped receipt if a brand-new active session token arrives.
  useEffect(() => {
    if (session?.token && wipedReceipt && wipedReceipt.token !== session.token) {
      setWipedReceipt(null);
    }
  }, [session?.token, wipedReceipt]);

  // Live 1-second TTL countdown tick while an active session is mounted.
  useEffect(() => {
    if (!session?.token || (wipedReceipt && wipedReceipt.token === session.token)) { // constant-time-exempt: 本地短时会话擦除回执标识比对，非网络传输凭据
      return;
    }
    setNowTick(getNow());
    const timer = window.setInterval(() => {
      setNowTick(getNow());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [session?.token, session?.expiresAt, wipedReceipt, getNow]);

  const expiryMs = useMemo(() => parseExpiryMs(session?.expiresAt), [session?.expiresAt]);
  const remainingMs = session ? Math.max(0, expiryMs - nowTick) : 0;
  const isExpired = Boolean(session) && expiryMs > 0 && remainingMs <= 0;
  const isExpiringSoon =
    Boolean(session) &&
    !isExpired &&
    remainingMs > 0 &&
    remainingMs <= EPHEMERAL_SESSION_BOUNDS.expiringThresholdMs;

  useEffect(() => {
    if (
      session?.token &&
      isExpired &&
      expiredNotifiedTokenRef.current !== session.token
    ) {
      expiredNotifiedTokenRef.current = session.token;
      onExpiredRef.current?.(session.token);
    }
  }, [session?.token, isExpired]);

  const handleStart = useCallback(async () => {
    if (starting || busy) return;
    setStarting(true);
    try {
      const payload = {
        ttlMinutes: selectedTtl,
        ...(employeeId?.trim() ? { employeeId: employeeId.trim() } : {}),
        ...(modelRef?.trim() ? { modelRef: modelRef.trim() } : {}),
      };
      const created = await createEphemeralSession(payload);
      setWipedReceipt(null);
      expiredNotifiedTokenRef.current = null;
      message.success(copy.startSuccess);
      onStarted?.(created);
    } catch (err) {
      message.error(getErrMsg(err, copy.startFail));
    } finally {
      setStarting(false);
    }
  }, [starting, busy, selectedTtl, employeeId, modelRef, copy.startSuccess, copy.startFail, onStarted]);

  const handleWipe = useCallback(async () => {
    if (!session?.token || wiping || promoting || busy) return;
    setWiping(true);
    try {
      const result = await wipeEphemeralSession(session.token);
      setWipedReceipt({
        token: result.token || session.token,
        wipedAtIso: new Date(getNow()).toISOString(),
      });
      message.success(copy.wipeSuccess);
      onWiped?.(result);
    } catch (err) {
      message.error(getErrMsg(err, copy.wipeFail));
    } finally {
      setWiping(false);
    }
  }, [session?.token, wiping, promoting, busy, getNow, copy.wipeSuccess, copy.wipeFail, onWiped]);

  const handlePromote = useCallback(async () => {
    if (!session?.token || promoting || wiping || busy || isExpired) return;
    setPromoting(true);
    try {
      const result = await promoteEphemeralSession(session.token);
      setWipedReceipt(null);
      message.success(copy.promoteSuccess(result.promotedStepCount));
      onPromoted?.(result.sessionId, result.promotedStepCount);
    } catch (err) {
      message.error(getErrMsg(err, copy.promoteFail));
    } finally {
      setPromoting(false);
    }
  }, [session?.token, promoting, wiping, busy, isExpired, copy, onPromoted]);

  const ttlSelectOptions = useMemo(
    () =>
      EPHEMERAL_TTL_OPTIONS.map((mins) => ({
        value: mins,
        label: copy.ttlOption(mins),
      })),
    [copy],
  );

  // Show wiped confirmation feedback banner immediately after purge.
  const showWipedConfirmation =
    wipedReceipt !== null && (!session || session.token === wipedReceipt.token); // constant-time-exempt: 本地短时会话擦除回执标识比对，非网络传输凭据

  if (showWipedConfirmation && wipedReceipt) {
    return (
      <div
        className={`wb-ephemeral-banner wb-ephemeral-banner--wiped${className ? ` ${className}` : ''}`}
        role="status"
        aria-live="polite"
        data-testid="ephemeral-wiped-banner"
      >
        <div className="wb-ephemeral-banner__lead">
          <span className="wb-ephemeral-banner__icon" aria-hidden="true">
            <CheckCircleOutlined />
          </span>
          <div className="wb-ephemeral-banner__copy">
            <span className="wb-ephemeral-banner__title">{copy.wipedBannerTitle}</span>
            <span className="wb-ephemeral-banner__policy">
              {copy.wipedBannerDetail(formatDateTime(wipedReceipt.wipedAtIso))}
            </span>
          </div>
        </div>
        <div className="wb-ephemeral-banner__actions">
          <Button
            size="small"
            icon={<PlusOutlined />}
            loading={starting}
            disabled={busy}
            data-testid="ephemeral-restart-btn"
            onClick={() => void handleStart()}
          >
            {copy.startNewAfterWipe}
          </Button>
          <Button
            size="small"
            type="text"
            icon={<CloseOutlined />}
            aria-label={copy.dismissWipedAria}
            data-testid="ephemeral-dismiss-wiped-btn"
            onClick={() => setWipedReceipt(null)}
          />
        </div>
      </div>
    );
  }

  // Inactive compact toggle strip.
  if (!session) {
    const startButton = (
      <Button
        size="small"
        icon={<EyeInvisibleOutlined />}
        loading={starting}
        disabled={busy}
        aria-label={copy.startBtn}
        data-testid="ephemeral-start-btn"
        onClick={() => void handleStart()}
      >
        {compact ? (isEn ? 'Incognito' : copy.inactiveHint.slice(0, 4)) : copy.startBtn}
      </Button>
    );
    return (
      <div
        className={`wb-ephemeral-inactive${compact ? ' wb-ephemeral-inactive--compact' : ''}${className ? ` ${className}` : ''}`}
        data-testid="ephemeral-inactive-bar"
      >
        {!compact ? (
          <span className="wb-ephemeral-inactive__hint">
            <EyeInvisibleOutlined aria-hidden="true" />
            <span>{copy.inactiveHint}</span>
          </span>
        ) : null}
        <div className="wb-ephemeral-inactive__controls">
          <Select
            size="small"
            value={selectedTtl}
            options={ttlSelectOptions}
            onChange={(val) => setSelectedTtl(clampTtl(val))}
            disabled={starting || busy}
            aria-label={copy.ttlSelectAria}
            style={{ width: compact ? 82 : 96 }}
            data-testid="ephemeral-ttl-select"
          />
          {compact ? (
            <Tooltip title={copy.inactiveHint}>
              {startButton}
            </Tooltip>
          ) : (
            startButton
          )}
        </div>
      </div>
    );
  }

  // Active high-contrast zero-persistence privacy banner.
  const bannerModifier = isExpired
    ? ' wb-ephemeral-banner--expired'
    : isExpiringSoon
      ? ' wb-ephemeral-banner--expiring'
      : '';
  const ttlBadgeModifier = isExpired
    ? ' wb-ephemeral-ttl-badge--expired'
    : isExpiringSoon
      ? ' wb-ephemeral-ttl-badge--expiring'
      : '';

  const titleText = isExpired
    ? copy.expiredTitle
    : isExpiringSoon
      ? copy.expiringTitle
      : copy.activeTitle;

  const formattedExpiry = formatDateTime(session.expiresAt);
  const countdownText = isExpired
    ? copy.ttlExpired
    : `${copy.ttlPrefix} ${formatCountdownMmSs(remainingMs)}`;

  return (
    <section
      className={`wb-ephemeral-banner${bannerModifier}${className ? ` ${className}` : ''}`}
      role="region"
      aria-label={copy.bannerAria}
      data-testid="ephemeral-session-banner"
      data-ephemeral-state={isExpired ? 'expired' : isExpiringSoon ? 'expiring' : 'active'}
    >
      <div className="wb-ephemeral-banner__lead">
        <span className="wb-ephemeral-banner__icon" aria-hidden="true">
          {isExpired || isExpiringSoon ? <WarningOutlined /> : <SafetyCertificateOutlined />}
        </span>
        <div className="wb-ephemeral-banner__copy">
          <div className="wb-ephemeral-banner__title-row">
            <span className="wb-ephemeral-banner__title" data-testid="ephemeral-banner-title">
              {titleText}
            </span>
            {session.title?.trim() ? (
              <Tag style={{ marginInlineEnd: 0 }}>{session.title.trim()}</Tag>
            ) : null}
            <Tooltip title={copy.ttlTooltip(formattedExpiry)}>
              <span
                className={`wb-ephemeral-ttl-badge${ttlBadgeModifier}`}
                data-testid="ephemeral-ttl-badge"
              >
                <ClockCircleOutlined aria-hidden="true" />
                <span>{countdownText}</span>
              </span>
            </Tooltip>
            {typeof session.turnCount === 'number' && session.turnCount > 0 ? (
              <Tag style={{ marginInlineEnd: 0 }} data-testid="ephemeral-turn-count">
                {copy.turnsBadge(session.turnCount)}
              </Tag>
            ) : null}
          </div>
          <span
            className="wb-ephemeral-banner__policy"
            data-testid="ephemeral-privacy-indicator"
          >
            {copy.privacyIndicator}
          </span>
        </div>
      </div>

      <div className="wb-ephemeral-banner__actions">
        <Tooltip title={copy.promoteTooltip}>
          <Button
            size="small"
            type="primary"
            icon={<SaveOutlined />}
            loading={promoting}
            disabled={busy || wiping || isExpired}
            data-testid="ephemeral-promote-btn"
            onClick={() => void handlePromote()}
          >
            {copy.promoteBtn}
          </Button>
        </Tooltip>

        <Tooltip title={copy.wipeTooltip}>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            loading={wiping}
            disabled={busy || promoting}
            data-testid="ephemeral-wipe-btn"
            onClick={() => void handleWipe()}
          >
            {copy.wipeBtn}
          </Button>
        </Tooltip>
      </div>
    </section>
  );
}

export default EphemeralSessionBanner;
