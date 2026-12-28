/**
 * Browser-native Web Speech API hooks for Workbench Voice Dictation (STT) and
 * Assistant Message Read-Aloud (TTS).
 *
 * Zero external dependencies; SSR and jsdom safe.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/* ── Minimal Browser Web Speech API Declarations ────────────────────────── */

export interface BrowserSpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence: number;
}

export interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionAlternative;
}

export interface BrowserSpeechRecognitionResultList {
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionResult;
}

export interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: BrowserSpeechRecognitionResultList;
}

export interface BrowserSpeechRecognitionErrorEvent {
  readonly error: string;
  readonly message?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

interface WindowWithSpeechRecognition extends Window {
  SpeechRecognition?: BrowserSpeechRecognitionConstructor;
  webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
}

/* ── Feature Detection ──────────────────────────────────────────────────── */

export function getSpeechRecognitionConstructor(): BrowserSpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as WindowWithSpeechRecognition;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return typeof ctor === 'function' ? ctor : null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const synth = window.speechSynthesis;
  return (
    synth != null &&
    typeof synth.speak === 'function' &&
    typeof synth.cancel === 'function'
  );
}

/* ── Locale & Error Normalization ───────────────────────────────────────── */

export type SpeechUiLocale = 'zh' | 'en';

export type SpeechDictationErrorCode =
  | 'not-allowed'
  | 'no-speech'
  | 'network'
  | 'audio-capture'
  | 'aborted'
  | 'unsupported'
  | 'unknown';

const SPEECH_ERROR_COPY: Record<SpeechUiLocale, Record<SpeechDictationErrorCode, string>> = {
  zh: {
    'not-allowed': '麦克风权限被拒绝，请在浏览器地址栏允许访问麦克风',
    'no-speech': '未检测到语音输入，请靠近麦克风重试',
    network: '语音识别网络异常，请检查网络连接后重试',
    'audio-capture': '未找到可用的麦克风设备',
    aborted: '语音听写已取消',
    unsupported: '当前浏览器不支持语音听写',
    unknown: '语音识别出现异常，请稍后重试',
  },
  en: {
    'not-allowed': 'Microphone permission denied. Please allow microphone access in your browser.',
    'no-speech': 'No speech detected. Please speak clearly and try again.',
    network: 'Speech recognition network error. Check your connection and try again.',
    'audio-capture': 'No available microphone device was found.',
    aborted: 'Voice dictation was cancelled.',
    unsupported: 'Voice dictation is not supported in this browser.',
    unknown: 'Speech recognition encountered an error. Please try again.',
  },
};

export function mapSpeechRecognitionError(rawError?: string | null): SpeechDictationErrorCode {
  const normalized = (rawError ?? '').trim().toLowerCase();
  if (normalized === 'not-allowed' || normalized === 'service-not-allowed') {
    return 'not-allowed';
  }
  if (normalized === 'no-speech') return 'no-speech';
  if (normalized === 'network') return 'network';
  if (normalized === 'audio-capture') return 'audio-capture';
  if (normalized === 'aborted') return 'aborted';
  if (normalized === 'unsupported') return 'unsupported';
  return 'unknown';
}

export function getSpeechErrorMessage(
  code: SpeechDictationErrorCode,
  locale: SpeechUiLocale = 'zh',
): string {
  return SPEECH_ERROR_COPY[locale][code];
}

export function resolveUiLocale(lang?: string): SpeechUiLocale {
  const candidate = (
    lang ||
    (typeof document !== 'undefined' ? document.documentElement?.lang : '') ||
    (typeof navigator !== 'undefined' ? navigator.language : '') ||
    'zh'
  )
    .trim()
    .toLowerCase();
  return candidate.startsWith('en') ? 'en' : 'zh';
}

export function resolveSpeechLang(lang?: string): string {
  const raw = (lang ?? '').trim();
  if (raw) {
    const lower = raw.toLowerCase();
    if (lower === 'zh' || lower === 'zh-hans') return 'zh-CN';
    if (lower === 'en') return 'en-US';
    return raw;
  }
  if (typeof document !== 'undefined' && document.documentElement?.lang) {
    const docLang = document.documentElement.lang.trim();
    if (docLang.toLowerCase() === 'zh') return 'zh-CN';
    if (docLang.toLowerCase() === 'en') return 'en-US';
    if (docLang) return docLang;
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language;
  }
  return 'zh-CN';
}

/* ── Markdown Stripping for Natural TTS ─────────────────────────────────── */

const CJK_RE = /[\u4e00-\u9fff]/;

function stripInlineMarkdown(source: string): string {
  return (
    source
      // Reference link definitions: [id]: https://...
      .replace(/^\s*\[[^\]]+\]:\s+\S+.*$/gm, '')
      // Markdown images: ![alt](url) -> alt
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      // Markdown links: [label](url) -> label
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // Reference links: [label][id] -> label
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
      // Inline code: `code` -> code
      .replace(/`([^`]+)`/g, '$1')
      // HTML tags
      .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
      // Table divider rows: | --- | :---: |
      .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, '')
      // Table pipes -> gentle pause
      .replace(/^\s*\|(.*)\|\s*$/gm, (_, row: string) =>
        row
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(', '),
      )
      // Horizontal rules
      .replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, '')
      // Headings
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      // Blockquotes
      .replace(/^\s*>\s?/gm, '')
      // Task list checkboxes
      .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
      // Unordered & ordered list bullets
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d+\.\s+/gm, '')
      // Bold / italic / strikethrough (preserve snake_case identifiers)
      .replace(/\*\*([\s\S]+?)\*\*/g, '$1')
      .replace(/__([\s\S]+?)__/g, '$1')
      .replace(/~~([\s\S]+?)~~/g, '$1')
      .replace(/(^|[^\w*])\*([^*\n]+)\*(?=$|[^\w*])/g, '$1$2')
      .replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, '$1$2')
      // Escaped markdown punctuation
      .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1')
      // Collapse newlines and excess whitespace
      .replace(/\r\n?/g, '\n')
      .replace(/\n{2,}/g, '. ')
      .replace(/\n+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\.\s*\./g, '.')
      .trim()
  );
}

/**
 * Strips Markdown formatting so Web Speech synthesis reads clean prose instead
 * of raw syntax characters or fenced code noise.
 */
export function stripMarkdownForSpeech(markdown: string): string {
  if (!markdown) return '';
  const withoutFences = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ');
  const cleanedProse = stripInlineMarkdown(withoutFences);
  if (cleanedProse) return cleanedProse;

  // Fallback when the entire message is a fenced code block: drop only fence markers.
  const fenceLinesRemoved = markdown
    .replace(/^\s*(?:```|~~~)[^\n]*$/gm, '')
    .trim();
  return stripInlineMarkdown(fenceLinesRemoved);
}

/* ── Voice Dictation Hook (STT) ─────────────────────────────────────────── */

export interface UseVoiceDictationOptions {
  /** BCP-47 language tag or short locale ('zh' | 'en' | 'zh-CN' | 'en-US'). */
  lang?: string;
  /** Invoked whenever the recognizer commits finalized speech text. */
  onTranscript: (text: string) => void;
  /** Optional callback for live in-progress (interim) transcript preview. */
  onInterim?: (interimText: string) => void;
  /** Keep recognizing across natural pauses until stopped. Default: true. */
  continuous?: boolean;
  /** Auto-clear error banner after N ms (0 disables auto-clear). Default: 4800. */
  errorAutoClearMs?: number;
}

export interface UseVoiceDictationResult {
  supported: boolean;
  listening: boolean;
  interimTranscript: string;
  errorCode: SpeechDictationErrorCode | null;
  error: string | null;
  start: () => void;
  stop: () => void;
  toggle: () => void;
  clearError: () => void;
}

export function useVoiceDictation(
  options: UseVoiceDictationOptions,
): UseVoiceDictationResult {
  const {
    lang,
    onTranscript,
    onInterim,
    continuous = true,
    errorAutoClearMs = 4800,
  } = options;

  const supported = isSpeechRecognitionSupported();
  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [errorCode, setErrorCode] = useState<SpeechDictationErrorCode | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const stoppingManuallyRef = useRef(false);
  const mountedRef = useRef(true);
  const errorTimerRef = useRef<number | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  const onInterimRef = useRef(onInterim);
  const langRef = useRef(lang);

  onTranscriptRef.current = onTranscript;
  onInterimRef.current = onInterim;
  langRef.current = lang;

  const clearErrorTimer = useCallback(() => {
    if (errorTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  }, []);

  const clearError = useCallback(() => {
    clearErrorTimer();
    setErrorCode(null);
    setError(null);
  }, [clearErrorTimer]);

  const setMappedError = useCallback(
    (code: SpeechDictationErrorCode) => {
      clearErrorTimer();
      const uiLocale = resolveUiLocale(langRef.current);
      setErrorCode(code);
      setError(getSpeechErrorMessage(code, uiLocale));
      if (errorAutoClearMs > 0 && typeof window !== 'undefined') {
        errorTimerRef.current = window.setTimeout(() => {
          if (!mountedRef.current) return;
          setErrorCode(null);
          setError(null);
          errorTimerRef.current = null;
        }, errorAutoClearMs);
      }
    },
    [clearErrorTimer, errorAutoClearMs],
  );

  const detachRecognition = useCallback((instance: BrowserSpeechRecognition | null) => {
    if (!instance) return;
    instance.onstart = null;
    instance.onend = null;
    instance.onresult = null;
    instance.onerror = null;
  }, []);

  const stop = useCallback(() => {
    const active = recognitionRef.current;
    stoppingManuallyRef.current = true;
    setListening(false);
    setInterimTranscript('');
    onInterimRef.current?.('');
    if (!active) return;
    try {
      active.stop();
    } catch {
      try {
        active.abort();
      } catch {
        // Ignore teardown errors from already-ended recognizers.
      }
    }
  }, []);

  const start = useCallback(() => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      setMappedError('unsupported');
      return;
    }
    if (recognitionRef.current) {
      return;
    }

    clearError();
    stoppingManuallyRef.current = false;

    let recognition: BrowserSpeechRecognition;
    try {
      recognition = new Ctor();
    } catch {
      setMappedError('unknown');
      return;
    }

    recognition.lang = resolveSpeechLang(langRef.current);
    recognition.continuous = continuous;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      if (!mountedRef.current || recognitionRef.current !== recognition) return;
      setListening(true);
    };

    recognition.onresult = (event) => {
      if (!mountedRef.current || recognitionRef.current !== recognition) return;
      let finalChunk = '';
      let interimChunk = '';
      const startIndex = typeof event.resultIndex === 'number' ? event.resultIndex : 0;

      for (let i = startIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript ?? '';
        if (!transcript) continue;
        if (result.isFinal) {
          finalChunk += transcript;
        } else {
          interimChunk += transcript;
        }
      }

      const trimmedInterim = interimChunk.trim();
      setInterimTranscript(trimmedInterim);
      onInterimRef.current?.(trimmedInterim);

      const trimmedFinal = finalChunk.trim();
      if (trimmedFinal) {
        onTranscriptRef.current(trimmedFinal);
      }
    };

    recognition.onerror = (event) => {
      if (!mountedRef.current || recognitionRef.current !== recognition) return;
      const code = mapSpeechRecognitionError(event?.error);
      if (stoppingManuallyRef.current && code === 'aborted') {
        return;
      }
      setListening(false);
      setInterimTranscript('');
      onInterimRef.current?.('');
      setMappedError(code);
    };

    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        detachRecognition(recognition);
        recognitionRef.current = null;
      }
      if (!mountedRef.current) return;
      stoppingManuallyRef.current = false;
      setListening(false);
      setInterimTranscript('');
      onInterimRef.current?.('');
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch (err) {
      detachRecognition(recognition);
      recognitionRef.current = null;
      setListening(false);
      const errName = err instanceof Error ? err.name.toLowerCase() : '';
      if (errName.includes('notallowed') || errName.includes('security')) {
        setMappedError('not-allowed');
      } else {
        setMappedError('unknown');
      }
    }
  }, [clearError, continuous, detachRecognition, setMappedError]);

  const toggle = useCallback(() => {
    if (listening || recognitionRef.current) {
      stop();
    } else {
      start();
    }
  }, [listening, start, stop]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearErrorTimer();
      const active = recognitionRef.current;
      recognitionRef.current = null;
      if (active) {
        stoppingManuallyRef.current = true;
        detachRecognition(active);
        try {
          if (typeof active.abort === 'function') {
            active.abort();
          } else {
            active.stop();
          }
        } catch {
          // Ignore browser cleanup exceptions during unmount.
        }
      }
    };
  }, [clearErrorTimer, detachRecognition]);

  return {
    supported,
    listening,
    interimTranscript,
    errorCode,
    error,
    start,
    stop,
    toggle,
    clearError,
  };
}

/* ── Read-Aloud Hook (TTS) with Shared Active-Message Coordination ──────── */

export const READ_ALOUD_RATES = [1, 1.25, 1.5] as const;
export type ReadAloudRate = (typeof READ_ALOUD_RATES)[number];

export function nextReadAloudRate(current: number): ReadAloudRate {
  const idx = READ_ALOUD_RATES.findIndex((r) => Math.abs(r - current) < 0.01);
  if (idx === -1) return READ_ALOUD_RATES[0];
  return READ_ALOUD_RATES[(idx + 1) % READ_ALOUD_RATES.length];
}

export function formatReadAloudRate(rate: number): string {
  if (Number.isInteger(rate)) return `${rate}x`;
  return `${Number(rate.toFixed(2))}x`;
}

type SpeakingListener = (speakingId: string | null) => void;

let activeSpeakingId: string | null = null;
let utteranceEpoch = 0;
const speakingListeners = new Set<SpeakingListener>();

function publishSpeakingId(nextId: string | null): void {
  if (activeSpeakingId === nextId) return;
  activeSpeakingId = nextId;
  for (const listener of speakingListeners) {
    listener(nextId);
  }
}

function createUtterance(text: string): SpeechSynthesisUtterance {
  if (typeof window !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function') {
    return new window.SpeechSynthesisUtterance(text);
  }
  return {
    text,
    lang: '',
    rate: 1,
    pitch: 1,
    volume: 1,
    voice: null,
    onboundary: null,
    onend: null,
    onerror: null,
    onmark: null,
    onpause: null,
    onresume: null,
    onstart: null,
  } as unknown as SpeechSynthesisUtterance;
}

export interface UseReadAloudOptions {
  /** Optional explicit BCP-47 speech locale; otherwise inferred from text/UI. */
  lang?: string;
  /** Initial speech rate. Default: 1. */
  initialRate?: ReadAloudRate;
}

export interface UseReadAloudResult {
  supported: boolean;
  speakingId: string | null;
  rate: number;
  setRate: (nextRate: number) => void;
  speak: (id: string, text: string) => void;
  stop: () => void;
}

export function useReadAloud(options: UseReadAloudOptions = {}): UseReadAloudResult {
  const { lang, initialRate = 1 } = options;

  const supported = isSpeechSynthesisSupported();
  const [speakingId, setSpeakingId] = useState<string | null>(activeSpeakingId);
  const [rate, setRateState] = useState<number>(initialRate);

  const rateRef = useRef<number>(initialRate);
  const langRef = useRef<string | undefined>(lang);
  const ownedSpeakingRef = useRef<{ id: string; text: string } | null>(null);

  langRef.current = lang;

  useEffect(() => {
    const listener: SpeakingListener = (nextId) => {
      if (ownedSpeakingRef.current && ownedSpeakingRef.current.id !== nextId) {
        ownedSpeakingRef.current = null;
      }
      setSpeakingId(nextId);
    };
    speakingListeners.add(listener);
    setSpeakingId(activeSpeakingId);
    return () => {
      speakingListeners.delete(listener);
    };
  }, []);

  const stop = useCallback(() => {
    utteranceEpoch += 1;
    ownedSpeakingRef.current = null;
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speechSynthesis cancel exceptions.
      }
    }
    publishSpeakingId(null);
  }, []);

  const speakWithRate = useCallback((id: string, rawText: string, speechRate: number) => {
    if (!isSpeechSynthesisSupported()) return;
    const cleaned = stripMarkdownForSpeech(rawText);
    if (!cleaned) return;

    utteranceEpoch += 1;
    const myEpoch = utteranceEpoch;

    try {
      window.speechSynthesis.cancel();
    } catch {
      // Proceed even if cancel throws in constrained webviews.
    }

    const utterance = createUtterance(cleaned);
    utterance.rate = speechRate;
    if (langRef.current) {
      utterance.lang = resolveSpeechLang(langRef.current);
    } else {
      utterance.lang = CJK_RE.test(cleaned) ? 'zh-CN' : resolveSpeechLang();
    }

    const finalize = () => {
      if (utteranceEpoch !== myEpoch) return;
      ownedSpeakingRef.current = null;
      publishSpeakingId(null);
    };

    utterance.onend = finalize;
    utterance.onerror = finalize;

    ownedSpeakingRef.current = { id, text: rawText };
    publishSpeakingId(id);

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      finalize();
    }
  }, []);

  const speak = useCallback(
    (id: string, text: string) => {
      speakWithRate(id, text, rateRef.current);
    },
    [speakWithRate],
  );

  const setRate = useCallback(
    (nextRate: number) => {
      const clamped = Number.isFinite(nextRate)
        ? Math.min(2, Math.max(0.5, nextRate))
        : 1;
      rateRef.current = clamped;
      setRateState(clamped);

      const owned = ownedSpeakingRef.current;
      if (owned && activeSpeakingId === owned.id) {
        speakWithRate(owned.id, owned.text, clamped);
      }
    },
    [speakWithRate],
  );

  // Cancel speech if this hook instance owns the active utterance on unmount.
  useEffect(() => {
    return () => {
      const owned = ownedSpeakingRef.current;
      if (owned && activeSpeakingId === owned.id) {
        utteranceEpoch += 1;
        ownedSpeakingRef.current = null;
        if (isSpeechSynthesisSupported()) {
          try {
            window.speechSynthesis.cancel();
          } catch {
            // Ignore cleanup errors during unmount.
          }
        }
        publishSpeakingId(null);
      }
    };
  }, []);

  return {
    supported,
    speakingId,
    rate,
    setRate,
    speak,
    stop,
  };
}
