import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import i18n from '../i18n';
import { destroyActiveDangerPopconfirm } from '../utils/dangerPopconfirm';
import ExecutionsBatchKillButton from '../components/executions/ExecutionsBatchKillButton';

const SRC = path.resolve(__dirname, '..');
function read(rel: string): string {
  return readFileSync(path.join(SRC, rel), 'utf-8');
}
function popoverButtons(): HTMLButtonElement[] {
  const popover = document.querySelector('.ant-popover');
  return popover ? Array.from(popover.querySelectorAll('button')) as HTMLButtonElement[] : [];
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

describe('R116-D4 confirm batch 5 — real antd DOM', () => {
  it('cancels batch kill without calling onConfirm, then confirms via dangerPopconfirm', async () => {
    const onConfirm = vi.fn();
    render(<ExecutionsBatchKillButton count={3} busy={false} progress={null} onConfirm={onConfirm} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /批量终止|终止/ })); });
    expect(await screen.findByText(/确认终止/)).toBeTruthy();
    expect(document.querySelector('[data-danger-popconfirm]')).toBeTruthy();
    await act(async () => { fireEvent.click(popoverButtons()[0]); });
    expect(onConfirm).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /批量终止|终止/ })); });
    expect(await screen.findByText(/确认终止/)).toBeTruthy();
    const btns = popoverButtons();
    const ok = btns[btns.length - 1];
    expect(ok.className).toContain('ant-btn-dangerous');
    await act(async () => { fireEvent.click(ok); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('R116-D4 confirm batch 5 — migrated sites source guards', () => {
  const sites: Array<[string, string]> = [
    ['components/executions/ExecutionsBatchKillButton.tsx', 'execs.batchKill.confirm'],
    ['components/views/SavedViewsBar.tsx', 'views.removeConfirm'],
    ['components/views/ServerSavedViewsBar.tsx', 'copy.deleteConfirmTitle'],
    ['components/workbench/FollowUpTodosDrawer.tsx', '忽略此待办？'],
    ['components/workbench/SessionShareModal.tsx', 'copy.revokeConfirmTitle'],
    ['components/workbench/SessionWorkspaceCanvasDrawer.tsx', 'copy.deleteConfirmTitle'],
    ['pages/executions/mobileCards.tsx', 'execs.killConfirmRunningDesc'],
    ['pages/maintenance-windows/WindowsManagementTab.tsx', '确认删除该维护窗口？'],
    ['pages/model-presets/ModelPresetsPage.tsx', 'c.deleteConfirmTitle'],
    ['pages/permission-rules/PermissionRulesPage.tsx', '确认删除该权限规则？'],
    ['pages/settings/hooks/AgentHooksAndInstructionsPanel.tsx', 'copy.deleteHookConfirm'],
    ['pages/settings/tool-permissions/ToolPermissionPolicyPanel.tsx', 'copy.deleteConfirmTitle'],
    ['pages/task-detail/ExecutionsTab.tsx', 'taskDetail.killConfirmTitle'],
    ['pages/task-list-columns.tsx', 'taskList.deleteConfirm'],
  ];
  it.each(sites)('%s uses dangerPopconfirm for %s', (rel, titleKey) => {
    const src = read(rel);
    expect(src).toContain("import { dangerPopconfirm }");
    const idx = src.indexOf(titleKey);
    expect(idx, `${rel} missing ${titleKey}`).toBeGreaterThan(-1);
    expect(src.slice(Math.max(0, idx - 200), idx + 400)).toContain('dangerPopconfirm({');
  });
  it('never uses window.confirm in migrated sites', () => {
    for (const [rel] of sites) {
      expect(read(rel)).not.toMatch(/window\.confirm\s*\(/);
    }
  });
});
