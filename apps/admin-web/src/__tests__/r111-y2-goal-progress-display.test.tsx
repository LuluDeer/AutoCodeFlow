/**
 * R111-Y2: real progress display in EmployeeGoalsPage using R110-X2 display-only model.
 * Level 2 (jsdom + real antd DOM).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { EmployeeGoalsPage } from '../pages/employee-goals/EmployeeGoalsPage';
import { employeeGoalsApi } from '../pages/employee-goals/api';
import type { Goal } from '../pages/employee-goals/types';
import { useAuthStore } from '../store/auth';

vi.mock('../pages/employee-goals/api', () => ({
  employeeGoalsApi: {
    listAccessibleEmployees: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    transition: vi.fn(),
    addMilestone: vi.fn(),
    updateMilestone: vi.fn(),
    removeMilestone: vi.fn(),
    toggleMilestone: vi.fn(),
  },
}));

const OLD = '2020-01-01T00:00:00.000Z';
const NOW = new Date().toISOString();

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: 'goal-1',
    employeeId: 'emp-1',
    title: 'Goal One',
    objective: 'Objective',
    status: 'active',
    priority: 'normal',
    progress: 60,
    dueAt: null,
    latestSummary: null,
    creatorName: null,
    completedAt: null,
    createdAt: OLD,
    updatedAt: NOW,
    ...overrides,
  };
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  vi.mocked(employeeGoalsApi.listAccessibleEmployees).mockReset().mockResolvedValue([]);
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

async function renderWithGoals(goals: Goal[]) {
  vi.mocked(employeeGoalsApi.list).mockReset().mockResolvedValue({ data: goals, total: goals.length, page: 1, pageSize: 20 });
  const view = render(<MemoryRouter><EmployeeGoalsPage /></MemoryRouter>);
  await act(async () => { await Promise.resolve(); });
  return view;
}

function progressBarValue(): number {
  const bar = document.querySelector('[role="progressbar"]');
  const raw = bar?.getAttribute('aria-valuenow');
  return raw === null || raw === undefined ? NaN : Number(raw);
}

describe('EmployeeGoalsPage progress display (R111-Y2)', () => {
  it('caps active goal display strictly below 100 and never writes back', async () => {
    await renderWithGoals([makeGoal({ status: 'active', progress: 60, createdAt: OLD, updatedAt: OLD })]);
    await waitFor(() => expect(screen.getByText('Goal One')).toBeTruthy());
    expect(screen.getByTestId('goal-progress-text').textContent).toBe('99%');
    const pct = progressBarValue();
    expect(pct).toBeGreaterThan(60);
    expect(pct).toBeLessThan(100);
    expect(employeeGoalsApi.update).not.toHaveBeenCalled();
    expect(employeeGoalsApi.transition).not.toHaveBeenCalled();
  });

  it('shows 100% for terminal completed goal even when stored is 99', async () => {
    await renderWithGoals([makeGoal({ status: 'completed', progress: 99 })]);
    await waitFor(() => expect(screen.getByText('Goal One')).toBeTruthy());
    expect(screen.getByTestId('goal-progress-text').textContent).toBe('100%');
    expect(progressBarValue()).toBe(100);
    expect(employeeGoalsApi.update).not.toHaveBeenCalled();
  });

  it('preserves stored progress for other terminal states (cancelled)', async () => {
    await renderWithGoals([makeGoal({ status: 'cancelled', progress: 40 })]);
    await waitFor(() => expect(screen.getByText('Goal One')).toBeTruthy());
    expect(screen.getByTestId('goal-progress-text').textContent).toBe('40%');
    expect(progressBarValue()).toBe(40);
  });

  it('does not climb for paused goals', async () => {
    await renderWithGoals([makeGoal({ status: 'paused', progress: 42, createdAt: OLD, updatedAt: OLD })]);
    await waitFor(() => expect(screen.getByText('Goal One')).toBeTruthy());
    expect(screen.getByTestId('goal-progress-text').textContent).toBe('42%');
    expect(progressBarValue()).toBe(42);
  });
});