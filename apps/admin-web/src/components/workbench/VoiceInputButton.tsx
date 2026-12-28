/**
 * Workbench Voice Dictation & Read-Aloud Accessibility Controls.
 *
 * - `VoiceInputButton`: compact composer mic toggle backed by Web Speech
 *   SpeechRecognition; renders `null` when unsupported (zero dead UI).
 * - `ReadAloudButton`: compact assistant-message speaker toggle with
 *   1x / 1.25x / 1.5x speed cycle backed by Web Speech speechSynthesis;
 *   renders `null` when unsupported.
 */
import { useEffect, type CSSProperties } from 'react';
import { AudioOutlined, CloseOutlined, SoundOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useReducedMotion } from '../feedback/useReducedMotion';
import {
  formatReadAloudRate,
  nextReadAloudRate,
  useReadAloud,
  useVoiceDictation,
  type SpeechUiLocale,
} from './useWebSpeech';
import './voice-input.css';

/* ── Bilingual Copy (Zero unregistered i18n keys, zero hardcoded fullwidth punct leaks) ── */

interface VoiceCopy {
  startDictation: string;
  stopDictation: string;
  startDictationTitle: string;
  stopDictationTitle: string;
  listeningPlaceholder: string;
  dismissError: string;
  startReadAloud: string;
  stopReadAloud: string;
  readingStatus: (rateLabel: string) => string;
  cycleRateTitle: (nextRateLabel: string) => string;
  cycleRateAria: (currentRateLabel: string, nextRateLabel: string) => string;
}

const COPY: Record<SpeechUiLocale, VoiceCopy> = {
  zh: {
    startDictation: '开始语音输入',
    stopDictation: '停止语音输入',
    startDictationTitle: '语音听写（点击开始说话）',
    stopDictationTitle: '正在聆听 · 点击或按 Esc 停止',
    listeningPlaceholder: '正在聆听…',
    dismissError: '关闭提示',
    startReadAloud: '朗读此消息',
    stopReadAloud: '停止朗读',
    readingStatus: (rateLabel) => `正在朗读 · 倍速 ${rateLabel}`,
    cycleRateTitle: (nextRateLabel) => `切换朗读倍速至 ${nextRateLabel}`,
    cycleRateAria: (currentRateLabel, nextRateLabel) =>
      `当前朗读倍速 ${currentRateLabel}，点击切换至 ${nextRateLabel}`,
  },
  en: {
    startDictation: 'Start voice dictation',
    stopDictation: 'Stop voice dictation',
    startDictationTitle: 'Voice dictation (click to speak)',
    stopDictationTitle: 'Listening · Click or press Esc to stop',
    listeningPlaceholder: 'Listening…',
    dismissError: 'Dismiss notice',
    startReadAloud: 'Read message aloud',
    stopReadAloud: 'Stop reading aloud',
    readingStatus: (rateLabel) => `Reading aloud at ${rateLabel} speed`,
    cycleRateTitle: (nextRateLabel) => `Switch read-aloud speed to ${nextRateLabel}`,
    cycleRateAria: (currentRateLabel, nextRateLabel) =>
      `Current read-aloud speed ${currentRateLabel}, click to switch to ${nextRateLabel}`,
  },
};

function useVoiceLocale(): SpeechUiLocale {
  const { i18n } = useTranslation();
  const raw = (i18n.resolvedLanguage || i18n.language || 'zh').toLowerCase();
  return raw.startsWith('en') ? 'en' : 'zh';
}

/* ── VoiceInputButton ───────────────────────────────────────────────────── */

export interface VoiceInputButtonProps {
  /** Called with finalized recognized speech text (e.g. composer insertTextAtCursor). */
  onTranscript: (text: string) => void;
  /** Optional callback for live interim transcript preview. */
  onInterim?: (interimText: string) => void;
  /** Optional BCP-47 speech recognition locale; defaults to active UI language. */
  lang?: string;
  /** Disables dictation (automatically stops active recording when toggled true). */
  disabled?: boolean;
  /** Sizing variant: 'compact' matches 24px composer footer; 'default' is 28px. */
  size?: 'compact' | 'default';
  className?: string;
  style?: CSSProperties;
  /** Test anchor, defaults to `workbench-voice-input`. */
  dataTestId?: string;
}

export function VoiceInputButton({
  onTranscript,
  onInterim,
  lang,
  disabled = false,
  size = 'compact',
  className,
  style,
  dataTestId = 'workbench-voice-input',
}: VoiceInputButtonProps) {
  const uiLocale = useVoiceLocale();
  const copy = COPY[uiLocale];
  const reducedMotion = useReducedMotion();

  const effectiveLang = lang ?? (uiLocale === 'en' ? 'en-US' : 'zh-CN');

  const {
    supported,
    listening,
    interimTranscript,
    error,
    stop,
    toggle,
    clearError,
  } = useVoiceDictation({
    lang: effectiveLang,
    onTranscript,
    onInterim,
  });

  // Automatically stop recording if host composer becomes disabled/sending.
  useEffect(() => {
    if (disabled && listening) {
      stop();
    }
  }, [disabled, listening, stop]);

  // Allow Escape to cleanly end active dictation without stealing idle Esc.
  useEffect(() => {
    if (!listening || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        stop();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [listening, stop]);

  if (!supported) {
    return null;
  }

  const handleToggle = () => {
    if (disabled) return;
    toggle();
  };

  const rootClassName = [
    'acf-voice-input',
    size === 'default' ? 'acf-voice-input--default' : 'acf-voice-input--compact',
    listening ? 'acf-voice-input--listening' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={rootClassName}
      style={style}
      data-testid={`${dataTestId}-root`}
      data-listening={listening ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
    >
      {listening ? (
        <>
          <span
            className="acf-voice-sonar-ring acf-voice-sonar-ring--primary"
            aria-hidden="true"
            data-testid={`${dataTestId}-sonar`}
          />
          <span
            className="acf-voice-sonar-ring acf-voice-sonar-ring--secondary"
            aria-hidden="true"
          />
        </>
      ) : null}

      <button
        type="button"
        className={`acf-voice-mic-btn${listening ? ' is-listening' : ''}`}
        disabled={disabled}
        aria-pressed={listening}
        aria-label={listening ? copy.stopDictation : copy.startDictation}
        title={listening ? copy.stopDictationTitle : copy.startDictationTitle}
        data-testid={dataTestId}
        data-listening={listening ? 'true' : 'false'}
        onClick={handleToggle}
      >
        <AudioOutlined aria-hidden="true" />
      </button>

      {listening ? (
        <div
          className="acf-voice-chip acf-voice-chip--listening"
          role="status"
          aria-live="polite"
          data-testid={`${dataTestId}-interim`}
        >
          <span className="acf-voice-chip-dot" aria-hidden="true" />
          {interimTranscript ? (
            <span className="acf-voice-chip-text">{interimTranscript}</span>
          ) : (
            <span className="acf-voice-chip-placeholder">
              {copy.listeningPlaceholder}
            </span>
          )}
        </div>
      ) : error ? (
        <div
          className="acf-voice-chip acf-voice-chip--error"
          role="alert"
          aria-live="polite"
          data-testid={`${dataTestId}-error`}
        >
          <span className="acf-voice-chip-text">{error}</span>
          <button
            type="button"
            className="acf-voice-chip-dismiss"
            aria-label={copy.dismissError}
            title={copy.dismissError}
            data-testid={`${dataTestId}-error-dismiss`}
            onClick={clearError}
          >
            <CloseOutlined aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ── ReadAloudButton ────────────────────────────────────────────────────── */

export interface ReadAloudButtonProps {
  /** Stable identifier for the message/step (e.g. `step-${step.seq}`). */
  messageId: string;
  /** Assistant message text (Markdown is stripped cleanly before speaking). */
  text: string;
  /** Optional explicit BCP-47 speech locale; otherwise inferred from content/UI. */
  lang?: string;
  /** Disables playback when message is empty or host forbids interaction. */
  disabled?: boolean;
  /** Compact size matches 22px timeline message actions; default is 26px. */
  size?: 'compact' | 'default';
  /** Keep the speed cycle chip visible even when idle. Default: false. */
  showRateWhenIdle?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Test anchor, defaults to `workbench-read-aloud`. */
  dataTestId?: string;
}

export function ReadAloudButton({
  messageId,
  text,
  lang,
  disabled = false,
  size = 'compact',
  showRateWhenIdle = false,
  className,
  style,
  dataTestId = 'workbench-read-aloud',
}: ReadAloudButtonProps) {
  const uiLocale = useVoiceLocale();
  const copy = COPY[uiLocale];
  const reducedMotion = useReducedMotion();

  const { supported, speakingId, rate, setRate, speak, stop } = useReadAloud({
    lang,
  });

  if (!supported) {
    return null;
  }

  const isSpeaking = speakingId === messageId;
  const hasSpeakableText = text.trim().length > 0;
  const isDisabled = disabled || !hasSpeakableText;

  const rateLabel = formatReadAloudRate(rate);
  const nextRate = nextReadAloudRate(rate);
  const nextRateLabel = formatReadAloudRate(nextRate);

  const handleToggle = () => {
    if (isSpeaking) {
      stop();
      return;
    }
    if (isDisabled) return;
    speak(messageId, text);
  };

  const handleCycleRate = () => {
    setRate(nextRate);
  };

  const rootClassName = [
    'acf-read-aloud',
    size === 'default' ? 'acf-read-aloud--default' : 'acf-read-aloud--compact',
    isSpeaking ? 'acf-read-aloud--speaking' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      className={rootClassName}
      style={style}
      data-testid={`${dataTestId}-root`}
      data-speaking={isSpeaking ? 'true' : 'false'}
      data-rate={rateLabel}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
    >
      <button
        type="button"
        className={`acf-read-aloud-btn${isSpeaking ? ' is-speaking' : ''}`}
        disabled={isDisabled && !isSpeaking}
        aria-pressed={isSpeaking}
        aria-label={isSpeaking ? copy.stopReadAloud : copy.startReadAloud}
        title={isSpeaking ? copy.stopReadAloud : copy.startReadAloud}
        data-testid={dataTestId}
        data-speaking={isSpeaking ? 'true' : 'false'}
        onClick={handleToggle}
      >
        {isSpeaking ? (
          <span className="acf-read-aloud-eq" aria-hidden="true">
            <span className="acf-read-aloud-eq-bar" />
            <span className="acf-read-aloud-eq-bar" />
            <span className="acf-read-aloud-eq-bar" />
          </span>
        ) : (
          <SoundOutlined aria-hidden="true" />
        )}
      </button>

      {isSpeaking || showRateWhenIdle ? (
        <button
          type="button"
          className="acf-read-aloud-rate-btn"
          disabled={isDisabled && !isSpeaking}
          aria-label={copy.cycleRateAria(rateLabel, nextRateLabel)}
          title={copy.cycleRateTitle(nextRateLabel)}
          data-testid={`${dataTestId}-rate`}
          onClick={handleCycleRate}
        >
          {rateLabel}
        </button>
      ) : null}

      <span
        className="acf-voice-sr-only"
        role="status"
        aria-live="polite"
        data-testid={`${dataTestId}-live`}
      >
        {isSpeaking ? copy.readingStatus(rateLabel) : ''}
      </span>
    </span>
  );
}

export default VoiceInputButton;
