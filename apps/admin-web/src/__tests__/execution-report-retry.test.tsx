/**
 * ExecutionReportPanel 加载失败态：必须在错误 Alert 内提供用户触发的重试按钮。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ExecutionReportPanel from '../components/ExecutionReportPanel';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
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

afterEach(() => {
  cleanup();
});

describe('ExecutionReportPanel loadError retry', () => {
  it('renders an in-place retry button and calls onRetry once when clicked', () => {
    const onRetry = vi.fn();
    render(<ExecutionReportPanel loadError="report HTTP 500" onRetry={onRetry} />);

    const alert = screen.getByTestId('execution-report-panel').querySelector('.ant-alert');
    expect(alert).toBeTruthy();
    const retry = alert!.querySelector('[data-testid="report-load-retry"]');
    expect(retry).toBeTruthy();
    fireEvent.click(retry!);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
