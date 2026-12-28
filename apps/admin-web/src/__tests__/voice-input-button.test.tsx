/**
 * Web Voice Dictation & Read-Aloud Accessibility Control tests:
 * - `stripMarkdownForSpeech`: Markdown stripping & code-block handling
 * - `VoiceInputButton` / `useVoiceDictation`: feature detection, start/stop toggle,
 *   live interim transcript chip, finalized transcript callback, error mapping
 *   (`not-allowed`, `no-speech`, `network`), Esc stop, disabled auto-stop,
 *   unmount cleanup, bilingual ZH/EN copy, reduced-motion parity
 * - `ReadAloudButton` / `useReadAloud`: feature detection, markdown-stripped TTS,
 *   speed cycle (`1x / 1.25x / 1.5x`), cross-message exclusivity, unmount cancel
 * - Static CSS guardrail audit for `voice-input.css`: zero `transition: all`,
 *   explicit non-layout `transition-property`, GPU-only keyframes, Light/Dark
 *   `--acf-*` tokens, and `@media (prefers-reduced-motion: reduce)` fallback.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { parse, type Declaration } from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import {
  stripMarkdownForSpeech,
  type BrowserSpeechRecognition,
  type BrowserSpeechRecognitionErrorEvent,
  type BrowserSpeechRecognitionEvent,
} from '../components/workbench/useWebSpeech';
import {
  ReadAloudButton,
  VoiceInputButton,
} from '../components/workbench/VoiceInputButton';

/* ── Mock Helpers for Web Speech API ────────────────────────────────────── */

class MockSpeechRecognition implements BrowserSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];

  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null = null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null = null;

  start = vi.fn(() => {
    this.onstart?.();
  });

  stop = vi.fn(() => {
    this.onend?.();
  });

  abort = vi.fn(() => {
    this.onend?.();
  });

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }

  emitResult(transcript: string, isFinal: boolean): void {
    const result = {
      isFinal,
      length: 1,
      0: { transcript, confidence: 0.96 },
    };
    this.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: result,
      },
    });
  }

  emitError(error: string): void {
    this.onerror?.({ error });
  }
}

class MockUtterance {
  text: string;
  lang = '';
  rate = 1;
  pitch = 1;
  volume = 1;
  voice = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

interface MockSpeechSynthesis {
  speak: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  spoken: MockUtterance[];
}

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
const originalSpeechRecognition = Object.getOwnPropertyDescriptor(
  window,
  'SpeechRecognition',
);
const originalWebkitSpeechRecognition = Object.getOwnPropertyDescriptor(
  window,
  'webkitSpeechRecognition',
);
const originalSpeechSynthesis = Object.getOwnPropertyDescriptor(
  window,
  'speechSynthesis',
);
const originalUtterance = Object.getOwnPropertyDescriptor(
  window,
  'SpeechSynthesisUtterance',
);

function mockReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) =>
      ({
        matches: reduced && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  });
}

function installSpeechRecognition(
  variant: 'standard' | 'webkit' | 'none' = 'standard',
): void {
  MockSpeechRecognition.instances = [];
  Reflect.deleteProperty(window, 'SpeechRecognition');
  Reflect.deleteProperty(window, 'webkitSpeechRecognition');
  if (variant === 'standard') {
    Object.defineProperty(window, 'SpeechRecognition', {
      writable: true,
      configurable: true,
      value: MockSpeechRecognition,
    });
  } else if (variant === 'webkit') {
    Object.defineProperty(window, 'webkitSpeechRecognition', {
      writable: true,
      configurable: true,
      value: MockSpeechRecognition,
    });
  }
}

function installSpeechSynthesis(enabled = true): MockSpeechSynthesis | null {
  Reflect.deleteProperty(window, 'speechSynthesis');
  Reflect.deleteProperty(window, 'SpeechSynthesisUtterance');
  if (!enabled) return null;

  const spoken: MockUtterance[] = [];
  const synth: MockSpeechSynthesis = {
    spoken,
    speak: vi.fn((utterance: MockUtterance) => {
      spoken.push(utterance);
      utterance.onstart?.();
    }),
    cancel: vi.fn(),
  };

  Object.defineProperty(window, 'speechSynthesis', {
    writable: true,
    configurable: true,
    value: synth,
  });
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    writable: true,
    configurable: true,
    value: MockUtterance,
  });
  return synth;
}

function restoreDescriptor(
  key: string,
  desc: PropertyDescriptor | undefined,
): void {
  if (desc) {
    Object.defineProperty(window, key, desc);
  } else {
    Reflect.deleteProperty(window, key);
  }
}

beforeEach(async () => {
  mockReducedMotion(false);
  installSpeechRecognition('none');
  installSpeechSynthesis(false);
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreDescriptor('matchMedia', originalMatchMedia);
  restoreDescriptor('SpeechRecognition', originalSpeechRecognition);
  restoreDescriptor('webkitSpeechRecognition', originalWebkitSpeechRecognition);
  restoreDescriptor('speechSynthesis', originalSpeechSynthesis);
  restoreDescriptor('SpeechSynthesisUtterance', originalUtterance);
  await setLanguage('zh');
});

/* ── 1. Markdown Stripping for TTS ──────────────────────────────────────── */

describe('stripMarkdownForSpeech', () => {
  it('strips headings, emphasis, links, images, lists, tables, and fenced code blocks cleanly', () => {
    const md = [
      '## Deployment Summary',
      '',
      'Check **build_status** and _important_ notes in [Release Docs](https://example.com/docs).',
      '![Architecture Diagram](https://example.com/arch.png)',
      '',
      '- Use `pnpm test` for checks',
      '- Avoid ~~deprecated~~ flags',
      '',
      '```ts',
      'const secret = 42;',
      '```',
      '',
      '> Done cleanly.',
    ].join('\n');

    const clean = stripMarkdownForSpeech(md);
    expect(clean).toContain('Deployment Summary');
    expect(clean).toContain('build_status');
    expect(clean).toContain('important');
    expect(clean).toContain('Release Docs');
    expect(clean).toContain('Architecture Diagram');
    expect(clean).toContain('pnpm test');
    expect(clean).toContain('Done cleanly.');
    expect(clean).not.toContain('##');
    expect(clean).not.toContain('**');
    expect(clean).not.toContain('~~');
    expect(clean).not.toContain('https://example.com');
    expect(clean).not.toContain('const secret = 42');
    expect(clean).not.toContain('```');
  });

  it('falls back to stripping fence markers when a message contains only a code block', () => {
    const codeOnly = '```bash\necho "hello world"\n```';
    const clean = stripMarkdownForSpeech(codeOnly);
    expect(clean).toBe('echo "hello world"');
  });
});

/* ── 2. VoiceInputButton & useVoiceDictation ────────────────────────────── */

describe('VoiceInputButton', () => {
  it('gracefully renders null when SpeechRecognition is unsupported (zero dead UI)', () => {
    installSpeechRecognition('none');
    const { container } = render(<VoiceInputButton onTranscript={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('supports webkitSpeechRecognition fallback and toggles dictation with sonar + interim preview', () => {
    installSpeechRecognition('webkit');
    const onTranscript = vi.fn();
    const onInterim = vi.fn();

    render(
      <VoiceInputButton
        onTranscript={onTranscript}
        onInterim={onInterim}
      />,
    );

    const btn = screen.getByTestId('workbench-voice-input');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.getAttribute('aria-label')).toBe('开始语音输入');

    // Start recording
    fireEvent.click(btn);
    expect(MockSpeechRecognition.instances).toHaveLength(1);
    const rec = MockSpeechRecognition.instances[0];
    expect(rec.start).toHaveBeenCalledTimes(1);
    expect(rec.lang).toBe('zh-CN');
    expect(rec.interimResults).toBe(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('workbench-voice-input-sonar')).toBeTruthy();

    const interimChip = screen.getByTestId('workbench-voice-input-interim');
    expect(interimChip.getAttribute('aria-live')).toBe('polite');
    expect(interimChip.textContent).toContain('正在聆听…');

    // Interim transcript updates live chip
    act(() => {
      rec.emitResult('请帮我排查', false);
    });
    expect(interimChip.textContent).toContain('请帮我排查');
    expect(onInterim).toHaveBeenCalledWith('请帮我排查');
    expect(onTranscript).not.toHaveBeenCalled();

    // Final transcript fires callback and clears interim text
    act(() => {
      rec.emitResult('请帮我排查构建失败原因', true);
    });
    expect(onTranscript).toHaveBeenCalledWith('请帮我排查构建失败原因');

    // Clicking again stops dictation
    fireEvent.click(btn);
    expect(rec.stop).toHaveBeenCalledTimes(1);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('workbench-voice-input-interim')).toBeNull();
  });

  it('maps not-allowed, no-speech, and network errors to human-readable ZH/EN copy', async () => {
    installSpeechRecognition('standard');
    const { rerender } = render(<VoiceInputButton onTranscript={vi.fn()} />);

    const triggerError = (code: string) => {
      fireEvent.click(screen.getByTestId('workbench-voice-input'));
      const rec =
        MockSpeechRecognition.instances[
          MockSpeechRecognition.instances.length - 1
        ];
      act(() => {
        rec.emitError(code);
        rec.onend?.();
      });
    };

    // ZH: not-allowed
    triggerError('not-allowed');
    expect(screen.getByTestId('workbench-voice-input-error').textContent).toContain(
      '麦克风权限被拒绝',
    );
    fireEvent.click(screen.getByTestId('workbench-voice-input-error-dismiss'));
    expect(screen.queryByTestId('workbench-voice-input-error')).toBeNull();

    // ZH: no-speech
    triggerError('no-speech');
    expect(screen.getByTestId('workbench-voice-input-error').textContent).toContain(
      '未检测到语音输入',
    );

    // EN: network
    await act(async () => {
      await setLanguage('en');
    });
    rerender(<VoiceInputButton onTranscript={vi.fn()} />);
    triggerError('network');
    const errEl = screen.getByTestId('workbench-voice-input-error');
    expect(errEl.getAttribute('role')).toBe('alert');
    expect(errEl.textContent).toContain('network error');
  });

  it('stops dictation on Escape, on disabled transition, and cleans up on unmount', () => {
    installSpeechRecognition('standard');
    const { rerender, unmount } = render(
      <VoiceInputButton onTranscript={vi.fn()} />,
    );

    // Start & stop via Escape
    fireEvent.click(screen.getByTestId('workbench-voice-input'));
    const rec1 = MockSpeechRecognition.instances[0];
    expect(screen.getByTestId('workbench-voice-input').getAttribute('aria-pressed')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(rec1.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('workbench-voice-input').getAttribute('aria-pressed')).toBe('false');

    // Start & stop when disabled becomes true
    fireEvent.click(screen.getByTestId('workbench-voice-input'));
    const rec2 = MockSpeechRecognition.instances[1];
    rerender(<VoiceInputButton onTranscript={vi.fn()} disabled />);
    expect(rec2.stop).toHaveBeenCalledTimes(1);

    // Re-enable, start, then unmount while active -> abort called
    rerender(<VoiceInputButton onTranscript={vi.fn()} disabled={false} />);
    fireEvent.click(screen.getByTestId('workbench-voice-input'));
    const rec3 = MockSpeechRecognition.instances[2];
    unmount();
    expect(rec3.abort).toHaveBeenCalledTimes(1);
  });

  it('propagates prefers-reduced-motion to data-reduced-motion attribute', () => {
    mockReducedMotion(true);
    installSpeechRecognition('standard');
    render(<VoiceInputButton onTranscript={vi.fn()} />);
    expect(
      screen.getByTestId('workbench-voice-input-root').getAttribute('data-reduced-motion'),
    ).toBe('true');
  });
});

/* ── 3. ReadAloudButton & useReadAloud ──────────────────────────────────── */

describe('ReadAloudButton', () => {
  it('gracefully renders null when window.speechSynthesis is unsupported', () => {
    installSpeechSynthesis(false);
    const { container } = render(
      <ReadAloudButton messageId="step-1" text="Hello world" />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('speaks markdown-stripped text, toggles playback, and cycles 1x / 1.25x / 1.5x speeds', async () => {
    const synth = installSpeechSynthesis(true)!;
    render(
      <ReadAloudButton
        messageId="step-42"
        text={'### Hello\n\nThis is **bold** with [a link](https://example.com).'}
      />,
    );

    const btn = screen.getByTestId('workbench-read-aloud');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('workbench-read-aloud-rate')).toBeNull();

    // Start speaking
    fireEvent.click(btn);
    expect(synth.speak).toHaveBeenCalledTimes(1);
    expect(synth.spoken[0].text).toBe('Hello. This is bold with a link.');
    expect(synth.spoken[0].rate).toBe(1);
    expect(btn.getAttribute('aria-pressed')).toBe('true');

    const rateBtn = screen.getByTestId('workbench-read-aloud-rate');
    expect(rateBtn.textContent).toBe('1x');
    expect(screen.getByTestId('workbench-read-aloud-live').textContent).toContain('1x');

    // Cycle 1x -> 1.25x
    fireEvent.click(rateBtn);
    expect(rateBtn.textContent).toBe('1.25x');
    expect(synth.spoken[synth.spoken.length - 1].rate).toBe(1.25);

    // Cycle 1.25x -> 1.5x
    fireEvent.click(rateBtn);
    expect(rateBtn.textContent).toBe('1.5x');
    expect(synth.spoken[synth.spoken.length - 1].rate).toBe(1.5);

    // Cycle 1.5x -> 1x
    fireEvent.click(rateBtn);
    expect(rateBtn.textContent).toBe('1x');
    expect(synth.spoken[synth.spoken.length - 1].rate).toBe(1);

    // Stop speaking via toggle button
    fireEvent.click(btn);
    expect(synth.cancel).toHaveBeenCalled();
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('workbench-read-aloud-rate')).toBeNull();

    // EN copy check
    await act(async () => {
      await setLanguage('en');
    });
    expect(btn.getAttribute('aria-label')).toBe('Read message aloud');
  });

  it('coordinates exclusivity across multiple messages and cancels active speech on unmount', () => {
    const synth = installSpeechSynthesis(true)!;
    const { unmount } = render(
      <div>
        <ReadAloudButton
          messageId="msg-1"
          text="First assistant answer"
          dataTestId="ra-1"
        />
        <ReadAloudButton
          messageId="msg-2"
          text="Second assistant answer"
          dataTestId="ra-2"
        />
      </div>,
    );

    const btn1 = screen.getByTestId('ra-1');
    const btn2 = screen.getByTestId('ra-2');

    fireEvent.click(btn1);
    expect(btn1.getAttribute('aria-pressed')).toBe('true');
    expect(btn2.getAttribute('aria-pressed')).toBe('false');

    // Switching to msg-2 stops msg-1 cleanly
    fireEvent.click(btn2);
    expect(btn1.getAttribute('aria-pressed')).toBe('false');
    expect(btn2.getAttribute('aria-pressed')).toBe('true');

    // Unmount cancels active speech
    const cancelCountBefore = synth.cancel.mock.calls.length;
    unmount();
    expect(synth.cancel.mock.calls.length).toBeGreaterThan(cancelCountBefore);
  });

  it('resets speaking state when utterance completes naturally', () => {
    const synth = installSpeechSynthesis(true)!;
    render(<ReadAloudButton messageId="msg-end" text="Short reply" />);

    const btn = screen.getByTestId('workbench-read-aloud');
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-pressed')).toBe('true');

    act(() => {
      synth.spoken[0].onend?.();
    });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });
});

/* ── 4. Static CSS & Design-Guardrail Self-Audit ────────────────────────── */

describe('voice-input.css design & performance guardrails', () => {
  const cssPath = join(
    __dirname,
    '..',
    'components',
    'workbench',
    'voice-input.css',
  );
  const cssSource = readFileSync(cssPath, 'utf-8');

  it('contains zero transition: all and explicit non-layout transition-property on every animated rule', () => {
    const root = parse(cssSource, { from: cssPath });
    const TIMING_PROPS = new Set([
      'transition-duration',
      'transition-timing-function',
      'transition-delay',
    ]);
    const LAYOUT_PROP_RE =
      /^(all|left$|right$|top$|bottom$|inset($|-)|width$|height$|inline-size$|block-size$|min-|max-|margin|padding|flex|grid)/;

    expect(cssSource).not.toMatch(/transition\s*:\s*all\b/i);

    root.walkRules((rule) => {
      const decls = rule.nodes.filter(
        (node): node is Declaration => node.type === 'decl',
      );
      const timingDecls = decls.filter((decl) =>
        TIMING_PROPS.has(decl.prop.toLowerCase()),
      );
      if (timingDecls.length === 0) return;

      const isMotionKill = timingDecls.every((decl) =>
        /^(0|0s|0ms|0\.001ms|0\.01ms)$/i.test(decl.value.trim()),
      );
      if (isMotionKill) return;

      const propDecl = decls.find(
        (decl) => decl.prop.toLowerCase() === 'transition-property',
      );
      expect(
        propDecl,
        `Rule "${rule.selector}" sets transition timing without explicit transition-property`,
      ).toBeDefined();

      const props = (propDecl?.value ?? '')
        .split(',')
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean);
      for (const prop of props) {
        expect(
          LAYOUT_PROP_RE.test(prop),
          `Rule "${rule.selector}" must not transition layout/all property "${prop}"`,
        ).toBe(false);
      }
    });
  });

  it('uses only GPU-composited transform/opacity properties in keyframes, supports dark mode & reduced-motion', () => {
    const root = parse(cssSource, { from: cssPath });
    const ALLOWED_KEYFRAME_PROPS = new Set(['transform', 'opacity']);
    let keyframeCount = 0;

    root.walkAtRules('keyframes', (atRule) => {
      keyframeCount += 1;
      atRule.walkDecls((decl) => {
        expect(
          ALLOWED_KEYFRAME_PROPS.has(decl.prop.toLowerCase()),
          `Keyframe "@keyframes ${atRule.params}" must only animate transform/opacity, got "${decl.prop}"`,
        ).toBe(true);
      });
    });

    expect(keyframeCount).toBeGreaterThanOrEqual(4);
    expect(cssSource).toContain("html[data-theme='dark']");
    expect(cssSource).toContain('var(--acf-');
    expect(cssSource).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
