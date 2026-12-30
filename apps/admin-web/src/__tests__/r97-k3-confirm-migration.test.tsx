/**
 * R97-K3: bounded confirmDanger migration coverage (9 sites).
 * Level 2 (jsdom): real antd Modal.confirm DOM on a wired destructive path +
 * source guards pinning all migrated call sites to the single confirmDanger entry.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { Modal } from 'antd';
import EmployeeReactivateAction from '../pages/employee-detail/EmployeeReactivateAction';
import { employeesApi } from '../api/employees';

vi.mock('../api/employees', () => ({
  employeesApi: { reactivate: vi.fn() },
}));

function clickConfirmLayerButton(indexFromEnd: number) {
  const layer = document.body.querySelector('.ant-modal-confirm') as HTMLElement | null;
  if (!layer) throw new Error('confirmDanger modal not mounted');
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  fireEvent.click(btns[btns.length - 1 - indexFromEnd]);
}

async function openReactivateConfirm() {
  render(<EmployeeReactivateAction employeeId="emp-1" archived onDone={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /复职/ }));
  await waitFor(() => expect(document.body.querySelector('.ant-modal-confirm')).toBeTruthy());
}

beforeEach(() => {
  vi.mocked(employeesApi.reactivate).mockReset().mockResolvedValue({ notRestored: [] } as never);
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('R97-K3 confirmDanger migration', () => {
  it('wired EmployeeReactivateAction: cancel does not reactivate', async () => {
    await openReactivateConfirm();
    clickConfirmLayerButton(1); // cancel
    expect(employeesApi.reactivate).not.toHaveBeenCalled();
  });

  it('wired EmployeeReactivateAction: danger confirm reactivates the archived employee', async () => {
    await openReactivateConfirm();
    clickConfirmLayerButton(0); // danger confirm
    await waitFor(() => expect(employeesApi.reactivate).toHaveBeenCalledWith('emp-1'));
  });

  it('source guard: all 9 migrated sites use confirmDanger', () => {
    const fullyMigrated = [
      'pages/ApplicationDetailPage.tsx',
      'pages/settings/TelemetrySettings.tsx',
      'pages/node/NodePairingGovernanceCard.tsx',
      'pages/app-authorizations/MyAuthorizationsPage.tsx',
      'pages/settings/aiProviderColumns.tsx',
      'pages/employee-detail/EmployeeReactivateAction.tsx',
      'pages/ApplicationListPage.tsx',
    ];
    for (const rel of fullyMigrated) {
      const src = readFileSync(`src/${rel}`, 'utf8');
      expect(src, rel).toContain('confirmDanger(');
      expect(src, rel).not.toMatch(/(Modal|confirmModal)\.confirm\(/);
    }
    const partial = [
      'pages/SopsPage.tsx',
      'components/executor/batchActions.tsx',
    ];
    for (const rel of partial) {
      const src = readFileSync(`src/${rel}`, 'utf8');
      expect(src, rel).toContain('confirmDanger(');
    }
  });
});