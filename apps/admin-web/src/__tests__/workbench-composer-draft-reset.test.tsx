import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchComposer from '../components/workbench/WorkbenchComposer';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('工作台 composer 草稿清理', () => {
  it('新建 token 变化无条件清空旧 draft', async () => {
    const { rerender } = render(
      <WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />,
    );
    const input = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '上一会话的旧草稿' } });
    expect(input.value).toBe('上一会话的旧草稿');

    rerender(
      <WorkbenchComposer
        onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false}
        seedToken={1}
      />,
    );
    expect(input.value).toBe('');
  });

  it('token 变化仍保留 initialPrompt 回填语义', async () => {
    const { rerender } = render(
      <WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />,
    );
    const input = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '旧草稿' } });

    rerender(
      <WorkbenchComposer
        onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false}
        initialPrompt="帮我起草巡检 SOP" initialCadence="daily" seedToken={2}
      />,
    );
    expect(input.value).toBe('帮我起草巡检 SOP');
  });
});
