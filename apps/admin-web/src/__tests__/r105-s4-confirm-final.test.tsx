/**
 * R105-S4: final bounded confirmDanger migration (8 sites).
 * Level 2 (jsdom): real antd Modal.confirm DOM on confirmBatchReloadConfig +
 * source guards pinning all migrated call sites to the single confirmDanger entry.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import { Modal } from 'antd';
import { confirmBatchReloadConfig } from '../components/executor/batchActions';
import { executorsApi, type Executor } from '../api/executors';
import { message } from '../utils/toast';

vi.mock('../api/executors', () => ({
  executorsApi: { reloadConfig: vi.fn() },
}));

function clickConfirmLayerButton(indexFromEnd: number) {
  const layer = document.body.querySelector('.ant-modal-confirm') as HTMLElement | null;
  if (!layer) throw new Error('confirmDanger modal not mounted');
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  fireEvent.click(btns[btns.length - 1 - indexFromEnd]);
}

const t = ((k: string, vars?: Record<string, unknown>) =>
  vars ? `${k}:${JSON.stringify(vars)}` : k) as never;
const makeExecutor = (id: string): Executor => ({
  id, appName: `app-${id}`, address: `127.0.0.1:${id}`, status: 'online',
}) as Executor;

async function openReloadConfirm() {
  confirmBatchReloadConfig({ executors: [makeExecutor('a'), makeExecutor('b')], t });
  await waitFor(() => expect(document.body.querySelector('.ant-modal-confirm')).toBeTruthy());
}

beforeEach(() => {
  vi.mocked(executorsApi.reloadConfig).mockReset().mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  message.destroy();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('R105-S4 confirmDanger migration', () => {
  it('wired confirmBatchReloadConfig: cancel does not push config', async () => {
    await openReloadConfirm();
    clickConfirmLayerButton(1); // cancel
    // jsdom 不触发 antd 离场动画：只排空微任务，断言副作用未发生。
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(executorsApi.reloadConfig).not.toHaveBeenCalled();
  });

  it('wired confirmBatchReloadConfig: danger confirm pushes to all executors', async () => {
    await openReloadConfirm();
    const dangerBtn = document.body.querySelector('.ant-modal-confirm .ant-btn-dangerous');
    expect(dangerBtn).toBeTruthy();
    clickConfirmLayerButton(0); // danger confirm
    await waitFor(() => expect(executorsApi.reloadConfig).toHaveBeenCalledTimes(2));
  });

  it('source guard: all 8 migrated sites use confirmDanger', () => {
    const fullyMigrated = [
      'pages/TaskFormPage.tsx',
      'pages/task-form-code-source.tsx',
      'pages/settings/EventSubscriptionsSettings.tsx',
      'pages/agent-sessions/useSessionBatch.tsx',
      'pages/AgentSessionsPage.tsx',
      'components/agent/SessionGrantsPanel.tsx',
    ];
    for (const rel of fullyMigrated) {
      const src = readFileSync(`src/${rel}`, 'utf8');
      expect(src, rel).toContain('confirmDanger(');
      expect(src, rel).not.toMatch(/(Modal|confirmModal)\.confirm\(/);
    }
    // batchActions.tsx 最后一处 width:560 的 Token 轮换确认也已迁到 confirmDanger。
    const batchSrc = readFileSync('src/components/executor/batchActions.tsx', 'utf8');
    expect(batchSrc).toContain('confirmDanger(');
    expect(batchSrc).not.toMatch(/(Modal|confirmModal)\.confirm\(/);
  });
});
