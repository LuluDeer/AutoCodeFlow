/** 跨切片契约：取消会话二次确认由 WorkbenchComposer 内部承载，未传 prop 时保持直取消。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import WorkbenchComposer from '../components/workbench/WorkbenchComposer';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

beforeEach(() => cleanup());
afterEach(() => cleanup());

const confirmation = {
  description: '确认取消当前会话？',
  okText: '确认取消',
  cancelText: '继续运行',
};

describe('WorkbenchComposer 取消确认', () => {
  it('未传 cancelConfirmation：停止按钮直接调用 onCancel', () => {
    const onCancel = vi.fn();
    render(<WorkbenchComposer onSend={vi.fn()} onCancel={onCancel} running sending={false} />);
    fireEvent.click(screen.getByTestId('workbench-stop'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('workbench-cancel-popconfirm')).toBeNull();
  });

  it('传入 cancelConfirmation：仅确认调用 onCancel，取消不调用', async () => {
    const onCancel = vi.fn();
    render(
      <WorkbenchComposer
        onSend={vi.fn()} onCancel={onCancel} running sending={false}
        cancelConfirmation={confirmation}
      />,
    );
    expect(screen.getByTestId('workbench-cancel-popconfirm')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workbench-stop'));
    expect(await screen.findByText(confirmation.description)).toBeTruthy();
    const ok = screen.getByTestId('workbench-cancel-confirm-ok');
    const cancel = screen.getByTestId('workbench-cancel-confirm-cancel');
    expect(ok.textContent).toContain(confirmation.okText);
    expect(cancel.textContent).toContain(confirmation.cancelText);

    fireEvent.click(cancel);
    expect(onCancel).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.queryByText(confirmation.description)).toBeNull());
    fireEvent.click(screen.getByTestId('workbench-stop'));
    fireEvent.click(await screen.findByTestId('workbench-cancel-confirm-ok'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
