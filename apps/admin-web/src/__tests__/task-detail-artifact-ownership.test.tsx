/**
 * P1（本轮）：任务详情执行 Tab 的产物块必须显式绑定所属执行行。
 * 旧实现取 executions[0].id，翻到第 2 页时 [0] 已是第 21 条，
 * 界面无任何归属标识 → 用户会把第 21 条的产物当成第 1 条的下载。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ExecutionsTab from '../pages/task-detail/ExecutionsTab';
import type { TaskExecution } from '../api/tasks';

vi.mock('../components/ArtifactsList', () => ({
  default: ({ execId }: { execId: string }) => <div data-testid="artifacts-exec">{execId}</div>,
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const rows = [21, 22].map((n) => ({
  id: `exec-${n}`, taskId: 'task-1', taskName: 'job', status: 'success',
  triggerType: 'manual', createdAt: '2026-11-30T02:00:00.000Z',
  startTime: `2026-11-30T02:0${n % 10}:00.000Z`,
} as unknown as TaskExecution));

function renderTab() {
  return render(
    <MemoryRouter>
    <ExecutionsTab
      executions={rows}
      execTotal={40}
      execPage={2}
      onExecPageChange={vi.fn()}
      execLoading={false}
      execError={null}
      onRetry={vi.fn()}
      onRefresh={vi.fn()}
      onManualTrigger={vi.fn()}
      onKill={vi.fn()}
      killingId={null}
      onOpenDetail={vi.fn()}
      nameOf={() => null}
    />
    </MemoryRouter>,
  );
}

const originalMatchMedia = window.matchMedia;
function setViewportMobile(matches: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: matches && q.includes('max-width: 768px'), media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
beforeEach(() => cleanup());
afterEach(() => { window.matchMedia = originalMatchMedia; });

describe('ExecutionsTab 产物归属', () => {
  it('第 2 页产物标识与当前页首行 id 一致（不再指向跨页缓存）', async () => {
    renderTab();
    expect(await screen.findByTestId('artifacts-exec')).toBeTruthy();
    expect(screen.getByTestId('artifacts-exec').textContent).toBe('exec-21');
    expect(document.body.textContent).toContain('exec-21');
  });

  it('勾选另一行后产物块切换到该行', async () => {
    renderTab();
    await screen.findByTestId('artifacts-exec');
    const radios = document.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(radios[1]);
    await waitFor(() => expect(screen.getByTestId('artifacts-exec').textContent).toBe('exec-22'));
  });

  it('移动端渲染执行卡片列表而非桌面表格', async () => {
    setViewportMobile(true);
    renderTab();
    const list = await screen.findByTestId('task-executions-mobile-list');
    expect(document.querySelector('.ant-table')).toBeNull();
    expect(within(list).getAllByTestId('executions-mobile-card').length).toBe(2);
  });

  it('移动卡片勾选第二行切换产物归属', async () => {
    setViewportMobile(true);
    renderTab();
    const list = await screen.findByTestId('task-executions-mobile-list');
    const checkboxes = within(list).getAllByRole('checkbox');
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(checkboxes[1]);
    await waitFor(() => expect(screen.getByTestId('artifacts-exec').textContent).toBe('exec-22'));
  });
});
