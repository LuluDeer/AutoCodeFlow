import { useCallback, useEffect, useRef, useState } from 'react';
import type { FocusEvent as ReactFocusEvent } from 'react';
import { ClockCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

export const APPROVAL_WAIT_WARN_MS = 10 * 60_000;
export const APPROVAL_WAIT_DANGER_MS = 30 * 60_000;
export const APPROVAL_KBD_CONFIRM_MS = 260;
const WAIT_TICK_MS = 10_000;

export type ApprovalWaitUrgency = 'normal' | 'warning' | 'danger';
export type ApprovalKbdConfirmKind = 'grant' | 'deny';

function parseCreatedAtMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** 等待时长分级：>10m 琥珀警示，>30m 危险告警。 */
export function classifyApprovalWaitUrgency(elapsedMs: number): ApprovalWaitUrgency {
  if (elapsedMs > APPROVAL_WAIT_DANGER_MS) return 'danger';
  if (elapsedMs > APPROVAL_WAIT_WARN_MS) return 'warning';
  return 'normal';
}

export function formatApprovalWaitDuration(elapsedMs: number): string {
  const safe = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  if (safe < 60_000) return '<1m';
  const totalMinutes = Math.floor(safe / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

function syncCardFocusDom(card: HTMLDivElement | null, active: boolean, showKeycaps: boolean): void {
  if (!card) return;
  card.dataset.cardFocused = active ? 'true' : 'false';
  card.classList.toggle('wb-ux-approval-card--focused', active);
  const keycaps = card.querySelectorAll<HTMLElement>('[data-testid^="workbench-approval-kbd-"]');
  const visible = active && showKeycaps;
  for (const cap of keycaps) {
    cap.dataset.visible = visible ? 'true' : 'false';
    cap.classList.toggle('wb-ux-kbd-cap--visible', visible);
  }
}

/**
 * 审批卡焦点态 + 键盘裁决 260ms 缩放微反馈状态机。
 * 焦点态直接同步 DOM 属性/类名（零重渲染，配合 CSS :focus-within 渐显键帽），
 * 避免审批卡获得焦点时触发多余的按钮树重绘。
 */
export function useApprovalCardFeedback(pending: boolean, canShowKeycaps: boolean) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const focusedRef = useRef(false);
  const [kbdConfirm, setKbdConfirm] = useState<ApprovalKbdConfirmKind | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!pending) {
      focusedRef.current = false;
    }
    syncCardFocusDom(cardRef.current, focusedRef.current && pending, canShowKeycaps);
  }, [pending, canShowKeycaps, kbdConfirm]);

  useEffect(() => () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, []);

  const onFocus = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    if (!pending) return;
    focusedRef.current = true;
    syncCardFocusDom(event.currentTarget, true, canShowKeycaps);
  }, [pending, canShowKeycaps]);

  const onBlur = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && event.currentTarget.contains(nextTarget)) return;
    focusedRef.current = false;
    syncCardFocusDom(event.currentTarget, false, canShowKeycaps);
  }, [canShowKeycaps]);

  const triggerKbdConfirm = useCallback((decision: ApprovalKbdConfirmKind) => {
    setKbdConfirm(decision);
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
    }
    confirmTimerRef.current = window.setTimeout(() => {
      setKbdConfirm(null);
      confirmTimerRef.current = null;
    }, APPROVAL_KBD_CONFIRM_MS);
  }, []);

  return {
    cardRef,
    kbdConfirm,
    onFocus,
    onBlur,
    triggerKbdConfirm,
  };
}

export interface ApprovalKeycapProps {
  keyLabel: 'Y' | 'N';
  visible?: boolean;
  tone: ApprovalKbdConfirmKind;
}

/** 允许 / 拒绝按钮旁的 Y / N 键帽提示，聚焦待审批卡时渐显。 */
export function ApprovalKeycap({ keyLabel, visible = false, tone }: ApprovalKeycapProps) {
  const { t } = useTranslation();
  const className = [
    'wb-ux-kbd-cap',
    `wb-ux-kbd-cap--${tone}`,
    visible ? 'wb-ux-kbd-cap--visible' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <kbd
      className={className}
      data-testid={`workbench-approval-kbd-${tone}`}
      data-visible={visible ? 'true' : 'false'}
      title={t(tone === 'grant' ? 'workbench.approval.kbdHintGrant' : 'workbench.approval.kbdHintDeny')}
      aria-hidden="true"
    >
      {keyLabel}
    </kbd>
  );
}

export interface ApprovalCardFeedbackProps {
  createdAt?: string | null;
  pending: boolean;
}

/** 待审批等待时长感知胶囊（>10m 琥珀色，>30m 危险色）；缺少 createdAt 时不伪造时长。 */
export default function ApprovalCardFeedback({ createdAt, pending }: ApprovalCardFeedbackProps) {
  const { t } = useTranslation();
  const createdMs = parseCreatedAtMs(createdAt);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!pending || createdMs === null) return undefined;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, WAIT_TICK_MS);
    return () => window.clearInterval(timer);
  }, [pending, createdMs]);

  if (!pending || createdMs === null) return null;

  const elapsedMs = Math.max(0, nowMs - createdMs);
  const urgency = classifyApprovalWaitUrgency(elapsedMs);
  const duration = formatApprovalWaitDuration(elapsedMs);
  const className = [
    'wb-ux-approval-wait',
    urgency === 'warning' ? 'wb-ux-approval-wait--warning' : '',
    urgency === 'danger' ? 'wb-ux-approval-wait--danger' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      className={className}
      data-testid="workbench-approval-wait"
      data-wait-urgency={urgency}
    >
      <ClockCircleOutlined aria-hidden="true" />
      <span>{t('workbench.approval.waiting', { duration })}</span>
    </span>
  );
}
