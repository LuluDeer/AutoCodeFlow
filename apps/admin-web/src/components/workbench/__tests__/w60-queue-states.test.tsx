// @vitest-environment jsdom
/**
 * R16 · Wave 60 交互切片 4：队列条三态（locked / awaitingReceipt / sendNowSteers）
 * + 拖拽改序 + 显示文本与编辑原文分离 组件级单测。
 * 验收级别：单测 / 内存替身（jsdom + antd，不触网）。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import WorkbenchMessageQueue from '../WorkbenchMessageQueue';

const items = [
  { id: 'q1', text: 'first @user:123e4567-e89b-12d3-a456-426614174000', createdAt: 1 },
  { id: 'q2', text: 'second', createdAt: 2 },
];

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    items,
    sendMode: 'queue' as const,
    onSendModeChange: vi.fn(),
    onEdit: vi.fn(),
    onMove: vi.fn(),
    onMoveToTop: vi.fn(),
    onRemove: vi.fn(),
    onClear: vi.fn(),
    onSteerNow: vi.fn(),
    onSendHeadNow: vi.fn(),
    ...overrides,
  };
}

describe('Wave 60 · WorkbenchMessageQueue 三态与显示分离', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
  });

  beforeEach(async () => {
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('connected=false 时锁定：显示 locked 标记且发送/插队/编辑按钮禁用（不给假按钮）', () => {
    render(<WorkbenchMessageQueue {...makeProps({ connected: false })} />);
    expect(screen.getAllByTestId('workbench-queue-locked').length).toBeGreaterThan(0);
    const steer = screen.getAllByTestId('workbench-queue-steer-now')[0] as HTMLButtonElement;
    expect(steer.disabled).toBe(true);
    const edit = screen.getAllByTestId('workbench-queue-edit')[0] as HTMLButtonElement;
    expect(edit.disabled).toBe(true);
    const sendNow = screen.getByTestId('workbench-queue-send-now') as HTMLButtonElement;
    expect(sendNow.disabled).toBe(true);
  });

  it('awaitingReceiptId 命中项显示已送达待确认并禁用重复发送', () => {
    render(<WorkbenchMessageQueue {...makeProps({ awaitingReceiptId: 'q1' })} />);
    expect(screen.getByTestId('workbench-queue-awaiting-receipt')).toBeTruthy();
    const steer = screen.getAllByTestId('workbench-queue-steer-now')[0] as HTMLButtonElement;
    expect(steer.disabled).toBe(true);
    const other = screen.getAllByTestId('workbench-queue-steer-now')[1] as HTMLButtonElement;
    expect(other.disabled).toBe(false);
  });

  it('sendNowSteers=true 且运行中时，队首 Send now 走 Steer 回调', () => {
    const onSteerNow = vi.fn();
    const onSendHeadNow = vi.fn();
    render(
      <WorkbenchMessageQueue
        {...makeProps({ running: true, sendNowSteers: true, onSteerNow, onSendHeadNow })}
      />,
    );
    const sendNow = screen.getByTestId('workbench-queue-send-now');
    fireEvent.click(sendNow);
    expect(onSteerNow).toHaveBeenCalledTimes(1);
    expect(onSendHeadNow).not.toHaveBeenCalled();
  });

  it('拖拽改序调用 onReorder(sourceId, targetIndex)', () => {
    const onReorder = vi.fn();
    render(<WorkbenchMessageQueue {...makeProps({ onReorder })} />);
    const rows = screen.getAllByTestId('workbench-queue-item');
    fireEvent.dragStart(rows[0]);
    fireEvent.dragOver(rows[1]);
    fireEvent.drop(rows[1]);
    expect(onReorder).toHaveBeenCalledWith('q1', 1);
  });

  it('显示文本去 UUID 化，编辑仍回原文', () => {
    render(<WorkbenchMessageQueue {...makeProps()} />);
    const shown = screen.getAllByTestId('workbench-queue-item-text')[0];
    expect(shown.textContent).toContain('@User');
    expect(shown.textContent).not.toContain('123e4567');
    fireEvent.click(screen.getAllByTestId('workbench-queue-edit')[0]);
    const edit = screen.getByTestId('workbench-queue-edit-input') as HTMLTextAreaElement;
    expect(edit.value).toContain('123e4567-e89b-12d3-a456-426614174000');
  });

  it('既有键盘可达的上/下移按钮仍调用 onMove', () => {
    const onMove = vi.fn();
    render(<WorkbenchMessageQueue {...makeProps({ onMove })} />);
    fireEvent.click(screen.getAllByTestId('workbench-queue-move-down')[0]);
    expect(onMove).toHaveBeenCalledWith('q1', 1);
  });
});
