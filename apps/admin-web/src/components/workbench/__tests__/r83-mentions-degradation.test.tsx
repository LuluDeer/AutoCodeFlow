// @vitest-environment jsdom
/**
 * R83-Y2 · 工作台 @ 提及降级：结构化 degradations 的原因 + 重试；旧后端回退旧文案。
 * 验收级别：单测 / 内存替身（jsdom + antd，不触网）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import * as workbenchMentionsApi from '../../../api/workbenchMentions';
import EntityMentionPopover from '../EntityMentionPopover';

describe('R83-Y2 · @ 提及降级原因与重试', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    if (!window.matchMedia) {
      window.matchMedia = ((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
  });

  it('有 degradations 时显示原因与重试按钮，点击重试重新检索', async () => {
    const spy = vi
      .spyOn(workbenchMentionsApi, 'searchWorkbenchMentions')
      .mockResolvedValue({
        items: [],
        degradedKinds: ['kb'],
        degradations: [
          { kind: 'kb', reason: 'timeout', severity: 'warning', repair: 'retry' },
        ],
      });

    render(
      <EntityMentionPopover
        open
        query=""
        debounceMs={0}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId('mention-degraded-reason')).toBeTruthy(),
    );
    expect(screen.getByTestId('mention-degraded-reason').textContent).toContain(
      'Query timed out',
    );

    const retry = screen.getByTestId('mention-degraded-retry');
    const before = spy.mock.calls.length;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(spy.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it('旧响应（无 degradations）回退旧文案且没有重试按钮', async () => {
    vi.spyOn(workbenchMentionsApi, 'searchWorkbenchMentions').mockResolvedValue({
      items: [],
      degradedKinds: ['kb'],
    });

    render(
      <EntityMentionPopover
        open
        query=""
        debounceMs={0}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId('mention-degraded-notice')).toBeTruthy(),
    );
    expect(screen.queryByTestId('mention-degraded-retry')).toBeNull();
    expect(
      screen.getByTestId('mention-degraded-notice').textContent,
    ).toContain('temporarily degraded');
  });
});
