// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import ConnectionIndicator from '../ConnectionIndicator';

beforeEach(async () => { await setLanguage('zh'); });
afterEach(() => { cleanup(); });

describe('ConnectionIndicator', () => {
  it('online → 不渲染提示', () => {
    const { container } = render(<ConnectionIndicator state="online" reason={null} />);
    expect(container.firstChild).toBeNull();
  });
  it('online + 已重连原因 → 仅 1 条旧 chip', () => {
    render(<ConnectionIndicator state="online" recoveredReasonText="执行器退出" />);
    expect(screen.getByTestId('workbench-reconnect-reason')).toBeTruthy();
    expect(screen.queryByTestId('workbench-connection-status')).toBeNull();
  });
  it('offline → 渲染原因与重试按钮，点击调用 onRetry', () => {
    const onRetry = vi.fn();
    render(<ConnectionIndicator state="offline" reason="stream_lost" onRetry={onRetry} />);
    const chip = screen.getByTestId('workbench-connection-status');
    expect(chip.getAttribute('data-state')).toBe('offline');
    expect(chip.textContent).toContain('实时流已中断');
    const button = screen.getByTestId('workbench-connection-status-retry');
    expect(button.getAttribute('aria-label')).toBeTruthy();
    fireEvent.click(button);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
  it('degraded → 渲染原因与倒计时', () => {
    render(<ConnectionIndicator state="degraded" reason="stream_polling" countdownSeconds={5} />);
    const chip = screen.getByTestId('workbench-connection-status');
    expect(chip.getAttribute('data-state')).toBe('degraded');
    expect(chip.textContent).toContain('已降级为定时轮询');
    expect(screen.getByTestId('workbench-connection-status-hint').textContent).toContain('5');
  });
  it('manualOnly → 展示转人工提示', () => {
    render(<ConnectionIndicator state="offline" reason="browser_offline" manualOnly countdownSeconds={null} />);
    expect(screen.getByTestId('workbench-connection-status-hint').textContent).toContain('手动重试');
  });
});