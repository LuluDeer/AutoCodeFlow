/**
 * R102-P3：高危 Popconfirm 统一确认入口 dangerPopconfirm。
 * 覆盖：确认/取消两路径、默认 danger 与关闭、单次 settle、单一实例、
 * fail-closed（无容器/渲染异常不挂起）、锚点移除自动取消、禁 window.confirm。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import i18n from '../i18n';
import { dangerPopconfirm, destroyActiveDangerPopconfirm } from '../utils/dangerPopconfirm';

function popoverButtons(): HTMLButtonElement[] {
  const popover = document.querySelector('.ant-popover');
  if (!popover) return [];
  return Array.from(popover.querySelectorAll('button')) as HTMLButtonElement[];
}

beforeEach(async () => {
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

describe('dangerPopconfirm — unified destructive popconfirm', () => {
  it('renders an antd Popconfirm and resolves true on OK', async () => {
    const { getByTestId } = render(<button data-testid="trigger" type="button">删除</button>);
    const trigger = getByTestId('trigger');
    let result: Promise<boolean> | null = null;
    act(() => {
      result = dangerPopconfirm({
        title: '确认删除该条目？',
        description: '删除后不可恢复',
        okText: '删除',
        cancelText: '取消',
        event: { currentTarget: trigger },
      });
    });
    expect(await screen.findByText('确认删除该条目？')).toBeTruthy();
    const btns = popoverButtons();
    expect(btns.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(btns[btns.length - 1]);
    await expect(result).resolves.toBe(true);
  });

  it('resolves false on cancel', async () => {
    render(<button data-testid="trigger" type="button">删除</button>);
    const trigger = screen.getByTestId('trigger');
    let result: Promise<boolean> | null = null;
    act(() => {
      result = dangerPopconfirm({ title: '确认撤销？', event: { currentTarget: trigger } });
    });
    expect(await screen.findByText('确认撤销？')).toBeTruthy();
    const btns = popoverButtons();
    fireEvent.click(btns[0]);
    await expect(result).resolves.toBe(false);
  });

  it('defaults the confirm button to danger and can turn it off', async () => {
    render(<button data-testid="trigger" type="button">删除</button>);
    const trigger = screen.getByTestId('trigger');
    act(() => {
      void dangerPopconfirm({ title: '默认危险', okText: '删除', event: { currentTarget: trigger } });
    });
    expect(await screen.findByText('默认危险')).toBeTruthy();
    const okBtn = popoverButtons()[popoverButtons().length - 1] as HTMLButtonElement;
    expect(okBtn.className).toContain('ant-btn-dangerous');
    destroyActiveDangerPopconfirm();
    await waitFor(() => expect(document.querySelector('.ant-popover')).toBeNull());

    act(() => {
      void dangerPopconfirm({ title: '非危险', danger: false, okText: '确认', event: { currentTarget: trigger } });
    });
    expect(await screen.findByText('非危险')).toBeTruthy();
    const okBtn2 = popoverButtons()[popoverButtons().length - 1] as HTMLButtonElement;
    expect(okBtn2.className).not.toContain('ant-btn-dangerous');
  });

  it('settles once and cancels a previous pending popconfirm when a new one opens', async () => {
    render(<button data-testid="trigger" type="button">删除</button>);
    const trigger = screen.getByTestId('trigger');
    let first: Promise<boolean> | null = null;
    let second: Promise<boolean> | null = null;
    act(() => {
      first = dangerPopconfirm({ title: '第一个', event: { currentTarget: trigger } });
    });
    expect(await screen.findByText('第一个')).toBeTruthy();
    act(() => {
      second = dangerPopconfirm({ title: '第二个', event: { currentTarget: trigger } });
    });
    await expect(first).resolves.toBe(false);
    expect(await screen.findByText('第二个')).toBeTruthy();
    fireEvent.click(popoverButtons()[popoverButtons().length - 1] as HTMLButtonElement);
    await expect(second).resolves.toBe(true);
    // 已 settle 后再调用 destroy 不改结果。
    destroyActiveDangerPopconfirm();
    await expect(second).resolves.toBe(true);
  });

  it('fails closed (resolves false) when the container cannot be created', async () => {
    const result = dangerPopconfirm({
      title: 'x',
      getContainer: () => {
        throw new Error('no container');
      },
    });
    await expect(result).resolves.toBe(false);
  });

  it('cancels when the anchor leaves the document', async () => {
    const { unmount } = render(<button data-testid="trigger" type="button">删除</button>);
    const trigger = screen.getByTestId('trigger');
    let result: Promise<boolean> | null = null;
    act(() => {
      result = dangerPopconfirm({ title: '锚点消失', event: { currentTarget: trigger } });
    });
    expect(await screen.findByText('锚点消失')).toBeTruthy();
    unmount();
    await expect(result).resolves.toBe(false);
  });

  it('fails closed (resolves false) when there is no DOM environment', async () => {
    vi.stubGlobal('document', undefined);
    try {
      const result = dangerPopconfirm({ title: 'no dom' });
      await expect(result).resolves.toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never uses window.confirm (source guard)', () => {
    const src = readFileSync(path.resolve(process.cwd(), 'src/utils/dangerPopconfirm.ts'), 'utf8');
    expect(src).not.toMatch(/window\.confirm\s*\(/);
    expect(src).toContain('Popconfirm');
    expect(src).toContain('ConfigProvider');
  });
});

describe('R102-P3 — migrated high-risk Popconfirm sites', () => {
  const repoFile = (rel: string) => path.resolve(process.cwd(), rel);
  const noPopconfirmFiles = [
    'src/pages/settings/ApiKeysSettings.tsx',
    'src/pages/NotificationSettingsPage.tsx',
    'src/pages/executions/execTableColumns.tsx',
    'src/pages/UserManagementPage.tsx',
    'src/pages/settings/index.tsx',
  ];

  it.each(noPopconfirmFiles)('%s uses dangerPopconfirm and no longer renders <Popconfirm>', (rel) => {
    const src = readFileSync(repoFile(rel), 'utf8');
    expect(src).toMatch(/from '(\.\.\/)+utils\/dangerPopconfirm'/);
    expect(src).toContain('dangerPopconfirm({');
    expect(src).not.toContain('<Popconfirm');
    expect(src).not.toMatch(/window\.confirm\s*\(/);
  });

  it('TaskListPage batch delete is migrated while other batch Popconfirms remain', () => {
    const src = readFileSync(repoFile('src/pages/TaskListPage.tsx'), 'utf8');
    expect(src).toMatch(/from '(\.\.\/)+utils\/dangerPopconfirm'/);
    expect(src).toContain('dangerPopconfirm({');
    expect(src).not.toMatch(/<Popconfirm[^>]*taskList\.batchDelete\.confirm/);
    expect(src).toMatch(/<Popconfirm[^>]*taskList\.batchTrigger\.ask/);
    expect(src).not.toMatch(/window\.confirm\s*\(/);
  });
});
