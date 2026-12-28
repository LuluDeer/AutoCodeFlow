/**
 * High-security one-time API key / token / credential reveal dialog with an
 * accidental-dismissal guard.
 *
 * Security & UX guarantees:
 * - Secret value is masked by default (shoulder-surfing protection) with an
 *   explicit Reveal / Hide toggle; raw secret text is omitted from DOM while
 *   masked.
 * - Accidental-Dismissal Guard blocks closing via `Escape`, backdrop click, or
 *   header close button until the user has explicitly copied the secret OR
 *   checked "I have stored this secret safely".
 * - Blocked dismissal attempts trigger a GPU-composited horizontal micro-shake
 *   (`transform: translateX(...)`, disabled when `prefers-reduced-motion` is
 *   enabled) and highlight an accessible `role="alert"` acknowledgement notice.
 * - Uses `utils/clipboard` for honest copy feedback and `utils/timeFormat` for
 *   timestamps.
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { Button, Checkbox, Modal } from 'antd';
import {
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  SafetyCertificateOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { formatDateTime } from '../../utils/timeFormat';
import '../workbench/workbench-delight-wave55.css';

export type SecretRevealDismissTrigger = 'escape' | 'backdrop' | 'close-button';

export interface OneTimeSecretRevealModalProps {
  open: boolean;
  /** The one-time credential / API key / token value. */
  secretValue: string;
  /** Optional descriptive credential label (e.g., `"ci-deploy-runner"`). */
  secretName?: string;
  /** Optional credential category badge (e.g., `"API Key"`, `"Executor Token"`). */
  secretType?: string;
  /** Optional non-sensitive prefix shown while masked (e.g., `"acf_live_"`). */
  keyPrefix?: string;
  /** Optional issuance timestamp (formatted via `utils/timeFormat`). */
  createdAt?: string | number | Date | null;
  /** Optional expiry timestamp (formatted via `utils/timeFormat`). */
  expiresAt?: string | number | Date | null;
  /** Custom dialog heading. */
  title?: string;
  /** Custom one-time warning description. */
  warningDescription?: string;
  /** Whether secret starts unmasked. Defaults to `false`. */
  defaultRevealed?: boolean;
  /** Auto-clear copied button feedback duration in ms. Defaults to `2400`. */
  copyFeedbackMs?: number;
  /** Invoked when user closes the modal after copying or checking acknowledgement. */
  onClose: () => void;
  /** Optional custom clipboard writer (defaults to `copyText`). */
  copyFn?: (secretValue: string) => Promise<boolean>;
  /** Optional extra metadata row rendered inside the reveal dialog body. */
  metadataExtra?: ReactNode;
  /** Optional callback fired when secret is copied to clipboard. */
  onCopy?: (secretValue: string) => void;
  /** Optional telemetry hook fired whenever accidental dismissal is prevented. */
  onDismissBlocked?: (trigger: SecretRevealDismissTrigger) => void;
  className?: string;
}

const SHAKE_DURATION_MS = 260;

interface SecretModalCopy {
  defaultTitle: string;
  defaultWarning: string;
  vaultLabel: string;
  revealBtn: string;
  maskBtn: string;
  copyBtn: string;
  copiedBtn: string;
  copiedHint: string;
  copyFailedHint: string;
  checkboxLabel: string;
  guardAlertTitle: string;
  doneCloseBtn: string;
  footerLockedHint: string;
  footerUnlockedHint: string;
  createdAtLabel: (formatted: string) => string;
  expiresAtLabel: (formatted: string) => string;
}

const EN_COPY: SecretModalCopy = {
  defaultTitle: 'Save your one-time secret',
  defaultWarning:
    'This credential is displayed only once and cannot be recovered after closing this dialog. Store it immediately in your enterprise secrets manager.',
  vaultLabel: 'One-time credential value',
  revealBtn: 'Reveal',
  maskBtn: 'Hide',
  copyBtn: 'Copy Secret',
  copiedBtn: 'Copied',
  copiedHint: 'Copied to clipboard. Safe to close when stored.',
  copyFailedHint: 'Clipboard write failed. Reveal and copy manually, then confirm below.',
  checkboxLabel: 'I have stored this secret safely',
  guardAlertTitle:
    'Copy the secret or check "I have stored this secret safely" before closing this dialog.',
  doneCloseBtn: 'Done & Close',
  footerLockedHint: 'Copy or confirm storage to unlock closing',
  footerUnlockedHint: 'Secret acknowledged — ready to close',
  createdAtLabel: (formatted) => `Created ${formatted}`,
  expiresAtLabel: (formatted) => `Expires ${formatted}`,
};

const ZH_COPY: SecretModalCopy = {
  defaultTitle: '请立即保存一次性凭据',
  defaultWarning:
    '该凭据仅在当前弹窗展示一次，关闭后将无法再次查看。请立即复制到企业密钥库中妥善保存。',
  vaultLabel: '一次性密钥内容',
  revealBtn: '显示明文',
  maskBtn: '隐藏明文',
  copyBtn: '复制密钥',
  copiedBtn: '已复制',
  copiedHint: '已复制到剪贴板，确认妥善保存后可关闭窗口。',
  copyFailedHint: '自动复制失败，请显示明文后手动复制，再勾选下方确认项。',
  checkboxLabel: '我已妥善保存此凭据',
  guardAlertTitle: '关闭前请先点击「复制密钥」或勾选「我已妥善保存此凭据」，避免凭据永久丢失。',
  doneCloseBtn: '完成并关闭',
  footerLockedHint: '复制或勾选确认后方可关闭',
  footerUnlockedHint: '已完成保存确认，可安全关闭',
  createdAtLabel: (formatted) => `签发于 ${formatted}`,
  expiresAtLabel: (formatted) => `到期于 ${formatted}`,
};

function buildMaskedPlaceholder(keyPrefix?: string): string {
  const dots = '••••••••••••••••••••••••';
  const cleanPrefix = (keyPrefix ?? '').trim();
  return cleanPrefix ? `${cleanPrefix}${dots}` : dots;
}

export const OneTimeSecretRevealModal = memo(function OneTimeSecretRevealModal({
  open,
  secretValue,
  secretName,
  secretType,
  keyPrefix,
  createdAt,
  expiresAt,
  title,
  warningDescription,
  defaultRevealed = false,
  copyFeedbackMs = 2400,
  onClose,
  copyFn,
  metadataExtra,
  onCopy,
  onDismissBlocked,
  className,
}: OneTimeSecretRevealModalProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.language?.toLowerCase().startsWith('zh') ?? false;
  const copy = isZh ? ZH_COPY : EN_COPY;

  const alertId = useId();
  const [revealed, setRevealed] = useState<boolean>(defaultRevealed);
  const [hasCopied, setHasCopied] = useState<boolean>(false);
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [confirmedSafe, setConfirmedSafe] = useState<boolean>(false);
  const [guardTriggered, setGuardTriggered] = useState<boolean>(false);
  const [shaking, setShaking] = useState<boolean>(false);

  const copyTimerRef = useRef<number | null>(null);
  const shakeTimerRef = useRef<number | null>(null);
  const rafTimerRef = useRef<number | null>(null);

  const canDismiss = hasCopied || confirmedSafe;

  const clearAllTimers = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = null;
    }
    if (rafTimerRef.current !== null) {
      window.cancelAnimationFrame(rafTimerRef.current);
      rafTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearAllTimers, [clearAllTimers]);

  // Reset ephemeral reveal/acknowledge state cleanly whenever a new secret session opens.
  useEffect(() => {
    if (!open) return;
    clearAllTimers();
    setRevealed(defaultRevealed);
    setHasCopied(false);
    setCopyFeedback('idle');
    setConfirmedSafe(false);
    setGuardTriggered(false);
    setShaking(false);
  }, [clearAllTimers, defaultRevealed, open, secretValue]);

  const triggerGuardFeedback = useCallback(
    (trigger: SecretRevealDismissTrigger) => {
      setGuardTriggered(true);
      onDismissBlocked?.(trigger);

      if (prefersReducedMotion()) {
        setShaking(false);
        return;
      }

      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = null;
      }
      if (rafTimerRef.current !== null) {
        window.cancelAnimationFrame(rafTimerRef.current);
        rafTimerRef.current = null;
      }

      // Pulse shaking state cleanly so consecutive Escape/backdrop presses re-trigger feedback.
      setShaking(true);
      shakeTimerRef.current = window.setTimeout(() => {
        setShaking(false);
        shakeTimerRef.current = null;
      }, SHAKE_DURATION_MS);
    },
    [onDismissBlocked],
  );

  // Intercept Escape key in capture phase to enforce the accidental-dismissal guard.
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (canDismiss) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      triggerGuardFeedback('escape');
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [canDismiss, onClose, open, triggerGuardFeedback]);

  const handleModalCancel = useCallback(
    (event?: ReactMouseEvent<HTMLButtonElement> | React.SyntheticEvent) => {
      if (canDismiss) {
        onClose();
        return;
      }
      const target = event?.target as HTMLElement | null | undefined;
      const isCloseBtn = Boolean(target?.closest?.('.ant-modal-close'));
      triggerGuardFeedback(isCloseBtn ? 'close-button' : 'backdrop');
    },
    [canDismiss, onClose, triggerGuardFeedback],
  );

  const handleCopySecret = useCallback(async () => {
    const ok = await (copyFn ? copyFn(secretValue) : copyText(secretValue));
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (ok) {
      setHasCopied(true);
      setCopyFeedback('copied');
      setGuardTriggered(false);
      setShaking(false);
      onCopy?.(secretValue);
      copyTimerRef.current = window.setTimeout(() => {
        setCopyFeedback('idle');
        copyTimerRef.current = null;
      }, Math.max(400, copyFeedbackMs));
    } else {
      setCopyFeedback('failed');
    }
  }, [copyFeedbackMs, copyFn, onCopy, secretValue]);

  const handleDoneClick = useCallback(() => {
    if (!canDismiss) {
      triggerGuardFeedback('close-button');
      return;
    }
    onClose();
  }, [canDismiss, onClose, triggerGuardFeedback]);

  const displayedSecret = revealed
    ? secretValue
    : buildMaskedPlaceholder(keyPrefix);

  const formattedCreatedAt = createdAt ? formatDateTime(createdAt) : null;
  const formattedExpiresAt = expiresAt ? formatDateTime(expiresAt) : null;

  const modalClassName = [
    'acf-w55-secret-modal',
    shaking ? 'acf-w55-secret-modal--shaking' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <Modal
      open={open}
      onCancel={handleModalCancel}
      keyboard={false}
      mask={{ closable: true }}
      destroyOnHidden
      width={560}
      wrapClassName="acf-w55-secret-modal-wrap"
      className={modalClassName}
      title={
        <div className="acf-w55-secret-header">
          <span className="acf-w55-secret-shield" aria-hidden="true">
            <SafetyCertificateOutlined />
          </span>
          <div className="acf-w55-secret-title-group">
            <span className="acf-w55-secret-title">{title ?? copy.defaultTitle}</span>
            {secretName || secretType ? (
              <div className="acf-w55-secret-meta-row">
                {secretType ? (
                  <span className="acf-w55-secret-type-badge">{secretType}</span>
                ) : null}
                {secretName ? <span>{secretName}</span> : null}
              </div>
            ) : null}
          </div>
        </div>
      }
      footer={
        <div className="acf-w55-secret-footer">
          <span className="acf-w55-secret-footer-hint" data-testid="secret-reveal-footer-hint">
            {canDismiss ? copy.footerUnlockedHint : copy.footerLockedHint}
          </span>
          <Button
            type="primary"
            disabled={!canDismiss}
            aria-describedby={!canDismiss && guardTriggered ? alertId : undefined}
            data-testid="secret-reveal-done-btn"
            onClick={handleDoneClick}
          >
            {copy.doneCloseBtn}
          </Button>
        </div>
      }
    >
      <div
        className="acf-w55-secret-body"
        data-testid="secret-reveal-modal-body"
        data-can-dismiss={canDismiss ? 'true' : 'false'}
        data-shaking={shaking ? 'true' : 'false'}
      >
        <div className="acf-w55-secret-notice">
          <WarningOutlined aria-hidden="true" style={{ marginTop: 2, flexShrink: 0 }} />
          <span>{warningDescription ?? copy.defaultWarning}</span>
        </div>

        <div className="acf-w55-secret-vault">
          <div className="acf-w55-secret-vault-top">
            <span className="acf-w55-secret-vault-label">{copy.vaultLabel}</span>
            <Button
              size="small"
              type="text"
              aria-pressed={revealed}
              icon={
                revealed ? (
                  <EyeInvisibleOutlined aria-hidden="true" />
                ) : (
                  <EyeOutlined aria-hidden="true" />
                )
              }
              data-testid="secret-reveal-toggle-btn"
              onClick={() => setRevealed((prev) => !prev)}
            >
              {revealed ? copy.maskBtn : copy.revealBtn}
            </Button>
          </div>

          <div className="acf-w55-secret-code-row">
            <code
              className={`acf-w55-secret-code${
                revealed ? '' : ' acf-w55-secret-code--masked'
              }`}
              data-testid="secret-reveal-value"
              data-revealed={revealed ? 'true' : 'false'}
            >
              {displayedSecret}
            </code>
          </div>

          <div className="acf-w55-secret-actions-row">
            <Button
              type={hasCopied ? 'default' : 'primary'}
              icon={
                copyFeedback === 'copied' ? (
                  <CheckOutlined aria-hidden="true" />
                ) : (
                  <CopyOutlined aria-hidden="true" />
                )
              }
              data-testid="secret-reveal-copy-btn"
              onClick={() => void handleCopySecret()}
            >
              {copyFeedback === 'copied' ? copy.copiedBtn : copy.copyBtn}
            </Button>

            {copyFeedback === 'copied' || hasCopied ? (
              <span
                className="acf-w55-secret-copy-status"
                data-testid="secret-reveal-copy-feedback"
              >
                <CheckCircleOutlined aria-hidden="true" />
                <span>{copy.copiedHint}</span>
              </span>
            ) : null}

            {copyFeedback === 'failed' ? (
              <span
                className="acf-w55-secret-copy-status acf-w55-secret-copy-status--error"
                role="status"
                data-testid="secret-reveal-copy-error"
              >
                <ExclamationCircleOutlined aria-hidden="true" />
                <span>{copy.copyFailedHint}</span>
              </span>
            ) : null}
          </div>
        </div>

        {formattedCreatedAt || formattedExpiresAt ? (
          <div className="acf-w55-secret-timestamps" data-testid="secret-reveal-timestamps">
            {formattedCreatedAt ? (
              <span>
                <ClockCircleOutlined aria-hidden="true" /> {copy.createdAtLabel(formattedCreatedAt)}
              </span>
            ) : null}
            {formattedExpiresAt ? (
              <span>
                <ClockCircleOutlined aria-hidden="true" /> {copy.expiresAtLabel(formattedExpiresAt)}
              </span>
            ) : null}
          </div>
        ) : null}

        {metadataExtra ? (
          <div className="acf-w55-secret-extra-meta">{metadataExtra}</div>
        ) : null}

        <div
          className={`acf-w55-secret-ack-box${
            guardTriggered && !canDismiss
              ? ' acf-w55-secret-ack-box--guarded'
              : canDismiss
                ? ' acf-w55-secret-ack-box--ready'
                : ''
          }`}
          data-testid="secret-reveal-ack-box"
        >
          <Checkbox
            checked={confirmedSafe}
            data-testid="secret-reveal-confirm-checkbox"
            onChange={(event) => {
              const checked = event.target.checked;
              setConfirmedSafe(checked);
              if (checked) {
                setGuardTriggered(false);
                setShaking(false);
              }
            }}
          >
            {copy.checkboxLabel}
          </Checkbox>

          {guardTriggered && !canDismiss ? (
            <div
              id={alertId}
              role="alert"
              aria-live="assertive"
              className="acf-w55-secret-guard-alert"
              data-testid="secret-reveal-guard-alert"
            >
              <ExclamationCircleOutlined
                aria-hidden="true"
                style={{ marginTop: 2, flexShrink: 0 }}
              />
              <span>{copy.guardAlertTitle}</span>
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
});

export default OneTimeSecretRevealModal;
