// @vitest-environment jsdom
/**
 * R80-U1：分面搜索降级条 —— 原因文案 + 可重试（结构化 degradations），
 * 缺省（旧后端）时回退到 degradedKinds 文案且不显示重试按钮。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPaletteFacetBar, {
  normalizeFacetedDegradations,
} from '../components/CommandPaletteFacetBar';
import { setLanguage } from '../i18n';

describe('CommandPaletteFacetBar — 结构化降级与重试 (R80-U1)', () => {
  beforeEach(async () => {
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function renderBar(props: Record<string, unknown> = {}) {
    return render(
      <CommandPaletteFacetBar
        query="kind:kb 巡检"
        onQueryChange={() => {}}
        isFacetedActive
        {...props}
      />,
    );
  }

  it('在有 degradations 时展示原因文案，并提供可点击的重试按钮', () => {
    const onRetryDegraded = vi.fn();
    renderBar({
      degradedKinds: ['kb'],
      degradations: [{ kind: 'kb', reason: 'timeout', severity: 'warning', repair: 'retry' }],
      onRetryDegraded,
    });

    expect(screen.getByTestId('palette-facet-degraded')).toBeTruthy();
    expect(screen.getByTestId('palette-facet-degradation-reasons').textContent).toContain('Query timed out');
    const retry = screen.getByTestId('palette-facet-degraded-retry');
    fireEvent.click(retry);
    expect(onRetryDegraded).toHaveBeenCalledTimes(1);
  });

  it('只有 degradedKinds（旧后端）时回退旧文案，不显示重试按钮', () => {
    renderBar({ degradedKinds: ['kb'], onRetryDegraded: vi.fn() });
    expect(screen.getByTestId('palette-facet-degraded').textContent).toContain('Partial results');
    expect(screen.queryByTestId('palette-facet-degraded-retry')).toBeNull();
  });

  it('无降级时不显示降级条', () => {
    renderBar({ degradedKinds: [], degradations: [] });
    expect(screen.queryByTestId('palette-facet-degraded')).toBeNull();
  });

  it('normalizeFacetedDegradations 丢弃非法项并归一缺省字段', () => {
    expect(normalizeFacetedDegradations(undefined)).toEqual([]);
    expect(normalizeFacetedDegradations([{ kind: 'kb' }, null, { reason: 'x' }, { kind: 'task', reason: 'source_query_failed', severity: 'degraded', repair: 'retry' }])).toEqual([
      { kind: 'kb', reason: '', severity: '', repair: '' },
      { kind: 'task', reason: 'source_query_failed', severity: 'degraded', repair: 'retry' },
    ]);
  });
});
