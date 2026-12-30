/**
 * R118-F1：统一 Intl.NumberFormat 数字/货币/百分比出口（currentLocale 单一来源）
 * 与 TemplateStatsDrawer 真实接线（页数、通过率）红→绿验证。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

import { setLanguage } from '../i18n';
import { currentLocale } from '../utils/locale';
import {
  formatNumber,
  formatCompactNumber,
  formatCurrency,
  formatPercent,
} from '../utils/numberFormat';
import TemplateStatsDrawer from '../pages/compliance-checks/TemplateStatsDrawer';
import { getComplianceCheckTemplateStats } from '../api/complianceChecks';
import type {
  ComplianceCheckTemplate,
  ComplianceCheckTemplateStats,
} from '../pages/compliance-checks/types';

vi.mock('../api/complianceChecks', () => ({
  getComplianceCheckTemplateStats: vi.fn(),
}));

const TEMPLATE: ComplianceCheckTemplate = {
  id: 'tpl-1',
  name: 'Compliance Baseline',
  description: null,
  category: null,
  items: [],
  enabled: true,
  createdByUserId: 'admin',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const STATS: ComplianceCheckTemplateStats = {
  templateId: 'tpl-1',
  totalRuns: 1234,
  completedRuns: 1200,
  lastRun: {
    runId: 'run-1',
    status: 'completed',
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:01:00.000Z',
    passedItems: 19,
    failedItems: 1,
    totalItems: 20,
    passRate: 95.5,
  },
  recentRuns: [
    {
      runId: 'run-1',
      status: 'completed',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:01:00.000Z',
      passedItems: 19,
      failedItems: 1,
      totalItems: 20,
      passRate: 88.25,
    },
  ],
};

beforeEach(async () => {
  await setLanguage('en');
  vi.mocked(getComplianceCheckTemplateStats).mockReset().mockResolvedValue(STATS);
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('numberFormat util (level 2: pure TS + currentLocale)', () => {
  it('formats number/percent/currency with locale grouping and decimals', async () => {
    expect(currentLocale()).toBe('en-US');
    expect(formatNumber(1234567.891)).toBe('1,234,567.891');
    expect(formatPercent(95.5)).toBe('95.50%');
    expect(formatPercent(88.25, 1)).toBe('88.3%');
    expect(formatCurrency(1234.5)).toBe('$1,234.50');
    expect(formatCompactNumber(1234567)).toBe('1.2M');

    await setLanguage('zh');
    expect(currentLocale()).toBe('zh-CN');
    expect(formatCompactNumber(1234567)).toBe('123.5万');
    expect(formatCurrency(1234.5)).toBe('US$1,234.50');
    expect(formatPercent(95.5)).toBe('95.50%');
  });

  it('fails closed on illegal inputs and invalid Intl options', () => {
    for (const bad of [NaN, Infinity, -Infinity, null, undefined, '123' as unknown as number]) {
      expect(formatNumber(bad)).toBe('—');
      expect(formatCompactNumber(bad)).toBe('—');
      expect(formatCurrency(bad)).toBe('—');
      expect(formatPercent(bad)).toBe('—');
    }
    expect(formatCurrency(10, 'NOT_A_CURRENCY')).toBe('—');
    expect(formatPercent(50, NaN)).toBe('—');
  });
});

describe('TemplateStatsDrawer wiring (level 2: real antd DOM)', () => {
  it('renders grouped counts and locale-aware pass rates via numberFormat', async () => {
    render(<TemplateStatsDrawer template={TEMPLATE} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText('1,234')).toBeTruthy();
    });
    expect(screen.getByText('1,200')).toBeTruthy();
    expect(screen.getByText('95.50%')).toBeTruthy();
    expect(screen.getByText('88.25%')).toBeTruthy();
    expect(getComplianceCheckTemplateStats).toHaveBeenCalledTimes(1);
  });
});
