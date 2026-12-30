/**
 * R108-V1：永久删除防误触（noDefaultButton）——Enter 不确认，须显式点击。
 * 覆盖两个统一确认入口（confirmDanger / dangerPopconfirm）的默认语义不变、
 * opt-in 后 Enter 守卫与显式点击/取消，以及 3 处最高风险永久删除调用点源码守卫。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import i18n from '../i18n';
import { Modal as confirmModal } from '../utils/modal';
import { confirmDanger } from '../utils/confirmDanger';
import { dangerPopconfirm, destroyActiveDangerPopconfirm } from '../utils/dangerPopconfirm';

interface CapturedConfirmProps {
  title?: unknown;
  okButtonProps?: { danger?: boolean };
  focusable?: { autoFocusButton?: null | 'ok' | 'cancel' };
  onOk?: () => unknown;
  onCancel?: () => void;
}

function captureConfirm(): CapturedConfirmProps[] {
  const calls: CapturedConfirmProps[] = [];
  vi.spyOn(confirmModal, 'confirm').mockImplementation(((props: CapturedConfirmProps) => {
    const captured: CapturedConfirmProps = {
      ...props,
      onOk: vi.fn(() => props.onOk?.()),
      onCancel: vi.fn(() => props.onCancel?.()),
    };
    calls.push(captured);
    return { destroy() {}, update() {} };
  }) as never);
  return calls;
}

function dispatchEnter(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('zh');
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }
});

afterEach(() => {
  destroyActiveDangerPopconfirm();
  cleanup();
  document.body.querySelectorAll('[data-danger-popconfirm]').forEach((el) => el.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('confirmDanger — opt-in noDefaultButton', () => {
  it('keeps default focus semantics unchanged when noDefaultButton is absent', () => {
    const calls = captureConfirm();
    void confirmDanger({ title: '删除' });
    expect(calls[0].focusable?.autoFocusButton).toBeUndefined();
    expect(dispatchEnter(document).defaultPrevented).toBe(false);
  });

  it('blocks Enter and removes the guard after settling', async () => {
    const calls = captureConfirm();
    const pending = confirmDanger({ title: '永久删除', noDefaultButton: true });
    expect(calls[0].focusable?.autoFocusButton).toBeNull();

    const enter = dispatchEnter(document);
    expect(enter.defaultPrevented).toBe(true);
    expect(calls[0].onOk).toHaveBeenCalledTimes(0);

    calls[0].onOk?.();
    await expect(pending).resolves.toBe(true);
    expect(dispatchEnter(document).defaultPrevented).toBe(false);
  });

  it('resolves false on cancel while the Enter guard is active', async () => {
    const calls = captureConfirm();
    const pending = confirmDanger({ title: '永久删除', noDefaultButton: true });
    expect(dispatchEnter(document).defaultPrevented).toBe(true);
    calls[0].onCancel?.();
    await expect(pending).resolves.toBe(false);
    expect(dispatchEnter(document).defaultPrevented).toBe(false);
  });
});

describe('dangerPopconfirm — opt-in noDefaultButton', () => {
  it('leaves default behavior unchanged when noDefaultButton is absent', async () => {
    const { getByTestId } = render(<button data-testid="trigger" type="button">删除</button>);
    act(() => {
      void dangerPopconfirm({ title: '普通删除', event: { currentTarget: getByTestId('trigger') } });
    });
    expect(await screen.findByText('普通删除')).toBeTruthy();
    expect(document.querySelector('[data-danger-popconfirm]')?.hasAttribute('data-no-default-button')).toBe(false);
  });

  it('blocks Enter on the confirm button and requires an explicit click', async () => {
    const { getByTestId } = render(<button data-testid="trigger" type="button">删除</button>);
    const trigger = getByTestId('trigger');
    let settled = false;
    let result: Promise<boolean> | null = null;
    act(() => {
      result = dangerPopconfirm({
        title: '永久删除凭据',
        okText: '删除',
        noDefaultButton: true,
        event: { currentTarget: trigger },
      });
      void result.then(() => { settled = true; });
    });
    expect(await screen.findByText('永久删除凭据')).toBeTruthy();
    const container = document.querySelector('[data-danger-popconfirm]');
    expect(container?.hasAttribute('data-no-default-button')).toBe(true);

    const buttons = Array.from(document.querySelectorAll('.ant-popover button')) as HTMLButtonElement[];
    const okBtn = buttons[buttons.length - 1];
    expect(okBtn.className).toContain('ant-btn-dangerous');
    okBtn.focus();
    const enter = dispatchEnter(okBtn);
    expect(enter.defaultPrevented).toBe(true);
    expect(settled).toBe(false);

    fireEvent.click(okBtn);
    await expect(result).resolves.toBe(true);
  });

  it('closes on cancel without confirming', async () => {
    const { getByTestId } = render(<button data-testid="trigger" type="button">删除</button>);
    const trigger = getByTestId('trigger');
    let result: Promise<boolean> | null = null;
    act(() => {
      result = dangerPopconfirm({ title: '永久删除', noDefaultButton: true, event: { currentTarget: trigger } });
    });
    expect(await screen.findByText('永久删除')).toBeTruthy();
    const buttons = Array.from(document.querySelectorAll('.ant-popover button')) as HTMLButtonElement[];
    fireEvent.click(buttons[0]);
    await expect(result).resolves.toBe(false);
  });
});

describe('R108-V1 — permanent delete call sites', () => {
  it('enables noDefaultButton on the three highest-risk permanent deletions', () => {
    const root = path.resolve(process.cwd(), 'src/pages');
    const files = [
      'ApplicationListPage.tsx',
      'UserManagementPage.tsx',
      'settings/ApiKeysSettings.tsx',
    ];
    for (const file of files) {
      const src = readFileSync(path.join(root, file), 'utf8');
      expect(src, file).toContain('noDefaultButton: true');
    }
  });
});
