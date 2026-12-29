// @vitest-environment jsdom
/**
 * R16 · Wave 61 · Composer 工具栏 7 档几何收敛 — hook 行为测试。
 * 验收级别：jsdom 单测（mock ResizeObserver 与 getBoundingClientRect，不触网）。
 */
import { useRef } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToolbarDisclosure } from '../composer/toolbar-disclosure';

let roCallback: (() => void) | null = null;
let hostWidth = 150;

class MockResizeObserver {
  constructor(cb: ResizeObserverCallback) {
    roCallback = () => cb([], this as unknown as ResizeObserver);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

function rect(width: number): DOMRect {
  return {
    width,
    height: 24,
    top: 0,
    left: 0,
    right: width,
    bottom: 24,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

function Harness(): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const tier = useToolbarDisclosure(ref, 'k');
  return (
    <div ref={ref} data-testid="host" data-toolbar-tier={tier} className="cxwb-composer-foot">
      <div className="cxwb-composer-left">
        <button type="button" data-testid="item-a">a</button>
      </div>
      <div className="cxwb-composer-right">
        <span data-testid="item-b">b</span>
      </div>
    </div>
  );
}

const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

beforeEach(() => {
  hostWidth = 150;
  roCallback = null;
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const id = this.getAttribute('data-testid') || '';
    if (id === 'item-a' || id === 'item-b') {
      const host = this.closest('[data-testid="host"]');
      const tier = Number(host?.getAttribute('data-toolbar-tier') ?? '0');
      // 每收紧一档，两个工具项各让出 10px（模拟标签 → 图标的宽度变化）。
      return rect(100 - tier * 10);
    }
    return rect(0);
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute?.('data-testid') === 'host' ? hostWidth : 0;
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
  else delete (HTMLElement.prototype as unknown as { clientWidth?: number }).clientWidth;
});

async function flushResize(): Promise<void> {
  await act(async () => {
    roCallback?.();
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

describe('useToolbarDisclosure', () => {
  it('窄宽度逐档收紧到能容纳的档位，变宽后回收，再变窄回到原档（不震荡）', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('host').getAttribute('data-toolbar-tier')).toBe('3'));

    hostWidth = 400;
    await flushResize();
    await waitFor(() => expect(screen.getByTestId('host').getAttribute('data-toolbar-tier')).toBe('0'));

    hostWidth = 150;
    await flushResize();
    await waitFor(() => expect(screen.getByTestId('host').getAttribute('data-toolbar-tier')).toBe('3'));

    // 同一宽度再触发一次 resize 不得来回抖动。
    await flushResize();
    expect(screen.getByTestId('host').getAttribute('data-toolbar-tier')).toBe('3');
  });

  it('初始宽度充足时保持 0 档', async () => {
    hostWidth = 400;
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('host').getAttribute('data-toolbar-tier')).toBe('0'));
  });
});
