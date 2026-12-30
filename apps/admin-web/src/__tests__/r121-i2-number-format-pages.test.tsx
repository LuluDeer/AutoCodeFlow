/**
 * R121-I2: wire the unified numberFormat utility into two real stats/metric displays
 * (OpsBriefingPage + ExecutorDetailPage) with byte-identical legacy output and
 * locale-aware grouping. Level 2: source wiring + real antd DOM.
 */
// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as opsBriefingApi from '../api/opsBriefing';
import { setLanguage } from '../i18n';
import OpsBriefingPage, { type OpsBriefingSummary } from '../pages/ops-briefing/OpsBriefingPage';

vi.mock('../api/opsBriefing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/opsBriefing')>();
  return { ...actual, getOpsBriefingSummary: vi.fn(), getOpsBriefingMarkdown: vi.fn() };
});

const api = vi.mocked(opsBriefingApi, true);
const src = (rel: string) => readFileSync(join(process.cwd(), 'src', rel), 'utf-8');

function summary(overrides?: Partial<OpsBriefingSummary>): OpsBriefingSummary {
  return {
    generatedAt: '2026-12-26T18:30:00.000Z',
    windowHours: 24,
    healthScore: 74,
    healthLevel: 'attention',
    executions: {
      total: 1234, succeeded: 1200, failed: 5, running: 1, passRatePct: 86.5,
      topFailingTasks: [],
    },
    approvals: { pendingCount: 6, oldestPendingMinutes: 135 },
    sessions: { totalInWindow: 18, runningCount: 4, waitingApprovalCount: 2, failedCount: 1 },
    integrations: {
      unhealthyMcpCount: 1, failingSubscriptionsCount: 1, deadLetterCount: 2,
      expiringCredentialsCount: 1,
    },
    actionItems: [],
    degradedSections: [],
    ...overrides,
  };
}

function renderPage() {
  return render(
    <ConfigProvider>
      <MemoryRouter initialEntries={['/ops-briefing']}>
        <Routes>
          <Route path="/ops-briefing" element={<OpsBriefingPage />} />
          <Route path="*" element={<div data-testid="target-page" />} />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
});

beforeEach(async () => {
  vi.clearAllMocks();
  await act(async () => { await setLanguage('zh'); });
  api.getOpsBriefingSummary.mockResolvedValue(summary());
  api.getOpsBriefingMarkdown.mockResolvedValue({ markdown: '', generatedAt: '', healthScore: 74, windowHours: 24 });
});

afterEach(async () => {
  cleanup();
  await act(async () => { await setLanguage('zh'); });
});

describe('R121-I2 numberFormat display wiring', () => {
  it('wires formatPercent and formatNumber in both stats displays without legacy pct toFixed', () => {
    const ops = src('pages/ops-briefing/OpsBriefingPage.tsx');
    const exec = src('pages/ExecutorDetailPage.tsx');
    for (const [name, code] of [['OpsBriefingPage', ops], ['ExecutorDetailPage', exec]] as const) {
      expect(code, `${name} imports numberFormat`).toMatch(/from '\.\.\/\.\.\/utils\/numberFormat'|from '\.\.\/utils\/numberFormat'/);
      expect(code, `${name} uses formatPercent`).toContain('formatPercent(');
      expect(code, `${name} uses formatNumber`).toContain('formatNumber(');
      expect(code, `${name} has no raw toFixed percentage`).not.toMatch(/toFixed\(\d\)\}`%`/);
    }
  });

  it('renders identical pass-rate text and locale-grouped counts via numberFormat', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-health-score').textContent).toBe('74');
    });
    expect(screen.getByTestId('ops-briefing-kpi-executions').textContent).toContain('86.5%');
    expect(screen.getAllByText(/1,234/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1,200/).length).toBeGreaterThan(0);
  });

  it('keeps fail-closed em-dash on illegal pass rate', async () => {
    api.getOpsBriefingSummary.mockResolvedValue(
      summary({ executions: { ...summary().executions, passRatePct: Number.NaN } }),
    );
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-health-score').textContent).toBe('74');
    });
    expect(screen.getByTestId('ops-briefing-kpi-executions').textContent).toContain('—');
  });
});