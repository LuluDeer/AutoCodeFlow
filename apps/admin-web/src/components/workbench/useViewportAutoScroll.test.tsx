// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SESSION_SCROLL_MEMORY_KEY,
  clearSessionScrollMemory,
  pruneSessionScrollEntries,
  readSessionScrollSnapshot,
  useViewportAutoScroll,
  writeSessionScrollSnapshot,
  type SessionScrollSnapshot,
} from './useViewportAutoScroll';

function setScrollMetrics(
  el: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, 'scrollHeight', { value: metrics.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: metrics.clientHeight, configurable: true });
  el.scrollTop = metrics.scrollTop;
}

function ScrollHarness({
  contentKey,
  resetKey,
  memorySurface = true,
}: {
  contentKey: number;
  resetKey: string;
  memorySurface?: boolean;
}) {
  const { isPinned, unreadCount, scrollToBottom, containerProps } = useViewportAutoScroll({
    contentKey,
    resetKey,
    bottomThresholdPx: 48,
  });
  const box = (
    <div data-testid="scroll-box" {...containerProps}>
      <div>content-{contentKey}</div>
    </div>
  );
  return (
    <div>
      {memorySurface ? <div data-workbench-scroll-memory="true">{box}</div> : box}
      <span data-testid="pinned-state">{String(isPinned)}</span>
      <span data-testid="unread-count">{unreadCount}</span>
      <button
        type="button"
        data-testid="jump-btn"
        onClick={() => scrollToBottom({ behavior: 'auto' })}
      >
        Bottom
      </button>
    </div>
  );
}

const pinned = () => screen.getByTestId('pinned-state').textContent;
const unread = () => screen.getByTestId('unread-count').textContent;
const box = () => screen.getByTestId('scroll-box');

beforeEach(() => {
  clearSessionScrollMemory();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  clearSessionScrollMemory();
});

describe('useViewportAutoScroll — top-anchor while reading history', () => {
  it('keeps the reader top-anchor when streaming pulls toward the tail and counts unread updates', () => {
    const { rerender } = render(<ScrollHarness contentKey={1} resetKey="anchor-a" memorySurface={false} />);
    setScrollMetrics(box(), { scrollHeight: 1200, clientHeight: 400, scrollTop: 800 });
    expect(pinned()).toBe('true');

    fireEvent.wheel(box(), { deltaY: -24 });
    expect(pinned()).toBe('false');

    box().scrollTop = 240;
    fireEvent.scroll(box());

    // Streaming appends tokens at the bottom (height grows); the viewport stays at 240.
    setScrollMetrics(box(), { scrollHeight: 1600, clientHeight: 400, scrollTop: 240 });
    rerender(<ScrollHarness contentKey={2} resetKey="anchor-a" memorySurface={false} />);
    expect(box().scrollTop).toBe(240);
    expect(unread()).toBe('1');

    // Even if something dragged the viewport toward the tail before the next token, top-anchor re-asserts 240.
    box().scrollTop = 1200;
    rerender(<ScrollHarness contentKey={3} resetKey="anchor-a" memorySurface={false} />);
    expect(box().scrollTop).toBe(240);
    expect(unread()).toBe('2');
  });

  it('re-engages auto-follow when the user scrolls back near the bottom and clears unread', () => {
    render(<ScrollHarness contentKey={1} resetKey="anchor-b" memorySurface={false} />);
    setScrollMetrics(box(), { scrollHeight: 1600, clientHeight: 400, scrollTop: 1200 });
    fireEvent.wheel(box(), { deltaY: -10 });
    box().scrollTop = 300;
    fireEvent.scroll(box());
    expect(pinned()).toBe('false');

    // Move downward to within the 48px threshold (1600 - 400 - 1160 = 40).
    box().scrollTop = 1160;
    fireEvent.scroll(box());
    expect(pinned()).toBe('true');
    expect(unread()).toBe('0');
  });

  it('scrollToBottom re-pins and clears unread even after reading history', () => {
    const { rerender } = render(<ScrollHarness contentKey={1} resetKey="anchor-c" memorySurface={false} />);
    setScrollMetrics(box(), { scrollHeight: 1600, clientHeight: 400, scrollTop: 1200 });
    fireEvent.wheel(box(), { deltaY: -20 });
    box().scrollTop = 300;
    fireEvent.scroll(box());
    rerender(<ScrollHarness contentKey={2} resetKey="anchor-c" memorySurface={false} />);
    expect(unread()).toBe('1');

    fireEvent.click(screen.getByTestId('jump-btn'));
    expect(pinned()).toBe('true');
    expect(unread()).toBe('0');
    expect(box().scrollTop).toBe(1600);
  });
});

describe('useViewportAutoScroll — per-session scroll memory', () => {
  it('restores a session position when returning and does not inherit it for a fresh session', () => {
    const { rerender } = render(<ScrollHarness contentKey={1} resetKey="sess-a" />);
    setScrollMetrics(box(), { scrollHeight: 1200, clientHeight: 400, scrollTop: 800 });
    fireEvent.wheel(box(), { deltaY: -20 });
    box().scrollTop = 240;
    fireEvent.scroll(box());
    expect(pinned()).toBe('false');
    expect(readSessionScrollSnapshot('sess-a')?.top).toBe(240);

    // Switch to a brand-new session: starts pinned at its own bottom, never inherits sess-a.
    rerender(<ScrollHarness contentKey={2} resetKey="sess-b" />);
    expect(pinned()).toBe('true');
    expect(unread()).toBe('0');
    expect(box().scrollTop).toBe(1200);
    expect(readSessionScrollSnapshot('sess-b')).toBeNull();

    // Return to sess-a: remembered top is restored and auto-follow stays disengaged.
    rerender(<ScrollHarness contentKey={3} resetKey="sess-a" />);
    expect(pinned()).toBe('false');
    expect(box().scrollTop).toBe(240);
    expect(unread()).toBe('0');
  });

  it('does not read or write memory when the scroll memory surface is absent', () => {
    writeSessionScrollSnapshot('sess-plain', { top: 300, atBottom: false, updatedAt: 1 });
    render(<ScrollHarness contentKey={1} resetKey="sess-plain" memorySurface={false} />);
    setScrollMetrics(box(), { scrollHeight: 1200, clientHeight: 400, scrollTop: 1200 });
    expect(pinned()).toBe('true');
    expect(box().scrollTop).toBe(1200);

    fireEvent.wheel(box(), { deltaY: -20 });
    box().scrollTop = 100;
    fireEvent.scroll(box());
    expect(readSessionScrollSnapshot('sess-plain')?.top).toBe(300);
  });

  it('cancels a deferred restore when the session switches again (archive/switch race)', async () => {
    writeSessionScrollSnapshot('sess-race-a', { top: 300, atBottom: false, updatedAt: 10 });
    const { rerender } = render(<ScrollHarness contentKey={1} resetKey="sess-race-a" />);
    // scrollHeight is 0 on this first commit -> restoration is deferred on a retry timer.
    rerender(<ScrollHarness contentKey={2} resetKey="sess-race-b" />);
    setScrollMetrics(box(), { scrollHeight: 1000, clientHeight: 400, scrollTop: 1000 });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(pinned()).toBe('true');
    expect(box().scrollTop).toBe(1000);

    // Returning to the remembered session still restores its own 300.
    rerender(<ScrollHarness contentKey={3} resetKey="sess-race-a" />);
    expect(pinned()).toBe('false');
    expect(box().scrollTop).toBe(300);
  });
});

describe('session scroll storage — bounded and exception-safe', () => {
  it('prunes to the most recent entries and bounds writes', () => {
    const map: Record<string, SessionScrollSnapshot> = {};
    for (let i = 0; i < 70; i += 1) {
      map[`s-${i}`] = { top: i * 10, atBottom: false, updatedAt: i };
    }
    const pruned = pruneSessionScrollEntries(map);
    expect(Object.keys(pruned)).toHaveLength(64);
    expect(pruned['s-0']).toBeUndefined();
    expect(pruned['s-69']).toBeDefined();

    for (let i = 0; i < 70; i += 1) {
      writeSessionScrollSnapshot(`w-${i}`, { top: i, atBottom: false, updatedAt: 1000 + i });
    }
    const raw = window.sessionStorage.getItem(SESSION_SCROLL_MEMORY_KEY) ?? '{}';
    expect(Object.keys(JSON.parse(raw) as Record<string, unknown>)).toHaveLength(64);
    expect(readSessionScrollSnapshot('w-0')).toBeNull();
    expect(readSessionScrollSnapshot('w-69')?.top).toBe(69);
  });

  it('ignores malformed storage payloads and invalid snapshots', () => {
    window.sessionStorage.setItem(SESSION_SCROLL_MEMORY_KEY, '{not-json');
    expect(readSessionScrollSnapshot('sess-x')).toBeNull();

    window.sessionStorage.setItem(
      SESSION_SCROLL_MEMORY_KEY,
      JSON.stringify({
        'sess-x': { top: -10, atBottom: false, updatedAt: 1 },
        'sess-y': { top: 'abc', atBottom: false, updatedAt: 1 },
        'sess-z': { top: 120, atBottom: false, updatedAt: 2 },
      }),
    );
    expect(readSessionScrollSnapshot('sess-x')).toBeNull();
    expect(readSessionScrollSnapshot('sess-y')).toBeNull();
    expect(readSessionScrollSnapshot('sess-z')?.top).toBe(120);
  });

  it('never throws when sessionStorage access is blocked', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new Error('storage blocked');
      },
    });
    try {
      expect(readSessionScrollSnapshot('sess-blocked')).toBeNull();
      expect(() =>
        writeSessionScrollSnapshot('sess-blocked', { top: 10, atBottom: false, updatedAt: 1 }),
      ).not.toThrow();
      expect(() => clearSessionScrollMemory()).not.toThrow();
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'sessionStorage', descriptor);
      } else {
        Reflect.deleteProperty(window, 'sessionStorage');
      }
    }
  });
});
