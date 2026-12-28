/**
 * Wave 50 SOP 交互运行器（SopInteractiveRunnerModal）与版本对比审计（SopRevisionDiffModal）
 * 接入 SopsPage 的端到端渲染与回调回归。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../../../i18n';
import SopsPage from '../../SopsPage';
import { sopsApi } from '../../../api/sops';
import type { Sop, SopVersion } from '../../../api/sops';
import { fetchSopRevisionDiff, previewSopDiff } from '../../../api/sopDiff';
import type { SopDiffResult } from '../../../api/sopDiff';
import { validateSopMarkdown } from '../../../api/sopValidate';

vi.mock('../../../api/sops', () => ({
  sopsApi: {
    list: vi.fn(),
    get: vi.fn(),
    draft: vi.fn(),
    updateDraft: vi.fn(),
    publish: vi.fn(),
    deprecate: vi.fn(),
    restore: vi.fn(),
    cancelAssignments: vi.fn(),
    assign: vi.fn(),
    versions: vi.fn(),
    assignments: vi.fn(),
    assignment: vi.fn(),
    replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(),
    assignmentMedia: vi.fn(),
    viewMedia: vi.fn(),
  },
}));

vi.mock('../../../api/sopDiff', () => ({
  fetchSopRevisionDiff: vi.fn(),
  previewSopDiff: vi.fn(),
  sopDiffApi: {
    getRevisionDiff: vi.fn(),
    previewDiff: vi.fn(),
  },
}));

vi.mock('../../../api/sopValidate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/sopValidate')>();
  return {
    ...actual,
    validateSopMarkdown: vi.fn(),
  };
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const publishedSop: Sop = {
  id: 'sop-1',
  slug: 'daily-report',
  title: 'Daily Report SOP',
  status: 'published',
  currentVersion: '1.1.0',
  applicationId: null,
  frontMatterJson: {
    sop: {
      target: { application: 'report-app' },
      capabilities: ['browser'],
      constraints: { maxDurationSec: 600 },
    },
  },
  bodyMarkdown: '## Steps\n1. Open dashboard for {{env}}\n2. Export daily summary\n',
  createdBy: 'user:1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

const draftSop: Sop = {
  id: 'sop-2',
  slug: 'draft-only',
  title: 'Unpublished Draft SOP',
  status: 'draft',
  currentVersion: null,
  applicationId: null,
  frontMatterJson: { sop: { capabilities: ['shell'] } },
  bodyMarkdown: '## Steps\n1. Dry run healthcheck\n',
  createdBy: 'user:1',
  createdAt: '2026-01-03T00:00:00Z',
  updatedAt: '2026-01-03T00:00:00Z',
};

const versionV110: SopVersion = {
  id: 'ver-2',
  sopId: 'sop-1',
  version: '1.1.0',
  frontMatterJson: { sop: { capabilities: ['browser'] } },
  bodyMarkdown: '## Steps\n1. Open dashboard\n2. Export daily summary\n',
  changelog: 'Add export step',
  contentHash: '22222222222222222222222222222222',
  publishedBy: 'user:1',
  publishedAt: '2026-01-02T00:00:00Z',
  createdAt: '2026-01-02T00:00:00Z',
};

const versionV100: SopVersion = {
  id: 'ver-1',
  sopId: 'sop-1',
  version: '1.0.0',
  frontMatterJson: { sop: { capabilities: ['browser'] } },
  bodyMarkdown: '## Steps\n1. Open dashboard\n',
  changelog: 'Initial release',
  contentHash: '11111111111111111111111111111111',
  publishedBy: 'user:1',
  publishedAt: '2026-01-01T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
};

const sampleDiffResult: SopDiffResult = {
  fromMeta: { version: '1.0.0', lineCount: 2 },
  toMeta: { version: '1.1.0', lineCount: 3 },
  frontmatterDiffs: [],
  riskAlerts: [
    {
      severity: 'medium',
      code: 'WRITE_STEP_ADDED',
      messageZh: '新增导出步骤',
      messageEn: 'Added export step',
    },
  ],
  lineDiff: {
    addedLines: 1,
    removedLines: 0,
    unchangedLines: 2,
    hunks: [
      {
        baseStart: 1,
        targetStart: 1,
        lines: [
          { type: 'context', text: '1. Open dashboard', baseLineNo: 1, targetLineNo: 1 },
          { type: 'add', text: '2. Export daily summary', baseLineNo: null, targetLineNo: 2 },
        ],
      },
    ],
  },
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/sops']}>
      <LocationProbe />
      <SopsPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.mocked(sopsApi.list).mockReset().mockResolvedValue({
    items: [publishedSop, draftSop],
    total: 2,
  });
  vi.mocked(sopsApi.versions).mockReset().mockResolvedValue([versionV110, versionV100]);
  vi.mocked(sopsApi.assignments).mockReset().mockResolvedValue([]);
  vi.mocked(sopsApi.assignment).mockReset().mockResolvedValue({
    assignment: {} as never,
    clarifications: [],
  });
  vi.mocked(sopsApi.assignmentMedia).mockReset().mockResolvedValue([]);
  vi.mocked(fetchSopRevisionDiff).mockReset().mockResolvedValue(sampleDiffResult);
  vi.mocked(previewSopDiff).mockReset().mockResolvedValue(sampleDiffResult);
  vi.mocked(validateSopMarkdown).mockReset().mockResolvedValue({
    valid: true,
    errors: [],
    warnings: [],
    parsedMeta: null,
    contentHash: 'abc123',
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SopsPage — SopInteractiveRunnerModal & SopRevisionDiffModal wiring', () => {
  it('opens SopInteractiveRunnerModal from SOP row, validates & closes cleanly', async () => {
    renderPage();
    await screen.findByText('daily-report');

    // Draft without published version has disabled diff button, enabled run button
    const draftDiffBtn = screen.getByTestId('sop-diff-draft-only') as HTMLButtonElement;
    expect(draftDiffBtn.disabled).toBe(true);
    expect((screen.getByTestId('sop-run-draft-only') as HTMLButtonElement).disabled).toBe(false);

    // Launch interactive runner from published SOP row
    fireEvent.click(screen.getByTestId('sop-run-daily-report'));
    expect(await screen.findByTestId('sop-runner-slug-tag')).toBeTruthy();
    expect(screen.getByTestId('sop-runner-slug-tag').textContent).toBe('daily-report');

    // Trigger static dry-run validation callback
    fireEvent.click(screen.getByTestId('sop-runner-static-validate-btn'));
    await waitFor(() => expect(validateSopMarkdown).toHaveBeenCalledTimes(1));

    // Close modal -> lazy modal unmounts cleanly
    fireEvent.click(screen.getByTestId('sop-runner-cancel-btn'));
    await waitFor(() => expect(screen.queryByTestId('sop-runner-slug-tag')).toBeNull());
  });

  it('launches SOP in Workbench from SopInteractiveRunnerModal via real router navigate', async () => {
    vi.mocked(sopsApi.list).mockResolvedValue({
      items: [
        {
          ...draftSop,
          slug: 'quick-check',
          frontMatterJson: { sop: { capabilities: [] } },
          bodyMarkdown: '## Steps\n1. Check service status\n',
        },
      ],
      total: 1,
    });
    renderPage();
    await screen.findByText('quick-check');

    fireEvent.click(screen.getByTestId('sop-run-quick-check'));
    expect(await screen.findByTestId('sop-runner-slug-tag')).toBeTruthy();

    // Confirm pre-flight checklist before launching in Workbench
    const checkAllBtn = screen.queryByTestId('sop-runner-check-all-btn');
    if (checkAllBtn) {
      fireEvent.click(checkAllBtn);
    }

    fireEvent.click(screen.getByTestId('sop-runner-launch-btn'));
    await waitFor(() => {
      const loc = screen.getByTestId('location-probe').textContent ?? '';
      expect(loc.startsWith('/workbench?')).toBe(true);
      expect(loc).toContain('starter=');
      expect(loc).toContain('sop=quick-check');
    });
  });

  it('opens SopRevisionDiffModal from SOP row (auto-fetching versions & diff) and closes cleanly', async () => {
    renderPage();
    await screen.findByText('daily-report');

    fireEvent.click(screen.getByTestId('sop-diff-daily-report'));

    await waitFor(() => expect(sopsApi.versions).toHaveBeenCalledWith('sop-1'));
    await waitFor(() =>
      expect(fetchSopRevisionDiff).toHaveBeenCalledWith(
        'sop-1',
        { fromVersion: '1.0.0', toVersion: '1.1.0' },
        expect.objectContaining({ skipGlobalToast: true }),
      ),
    );
    expect(await screen.findByText('新增导出步骤')).toBeTruthy();

    fireEvent.click(screen.getByTestId('sop-diff-close-btn'));
    await waitFor(() => expect(screen.queryByTestId('sop-diff-close-btn')).toBeNull());
  });

  it('opens both modals from detail drawer header and versions tab (including working-copy preview diff)', async () => {
    renderPage();
    await screen.findByText('daily-report');

    // Open detail drawer for first row (daily-report)
    fireEvent.click(screen.getAllByText('详 情')[0]);
    await waitFor(() => expect(sopsApi.versions).toHaveBeenCalledWith('sop-1'));

    // Detail header Run button
    fireEvent.click(await screen.findByTestId('sop-detail-run-daily-report'));
    expect(await screen.findByTestId('sop-runner-slug-tag')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sop-runner-cancel-btn'));
    await waitFor(() => expect(screen.queryByTestId('sop-runner-slug-tag')).toBeNull());

    // Detail header Diff button reuses already-loaded versions (no redundant versions call)
    const versionsCallsBefore = vi.mocked(sopsApi.versions).mock.calls.length;
    fireEvent.click(screen.getByTestId('sop-detail-diff-daily-report'));
    await waitFor(() => expect(fetchSopRevisionDiff).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sopsApi.versions).mock.calls.length).toBe(versionsCallsBefore);
    fireEvent.click(screen.getByTestId('sop-diff-close-btn'));
    await waitFor(() => expect(screen.queryByTestId('sop-diff-close-btn')).toBeNull());

    // Versions tab: per-row diff & working-copy preview diff
    fireEvent.click(screen.getByText('版本历史'));
    fireEvent.click(await screen.findByTestId('sop-versions-draft-diff-btn'));
    await waitFor(() => expect(previewSopDiff).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('sop-diff-close-btn'));
    await waitFor(() => expect(screen.queryByTestId('sop-diff-close-btn')).toBeNull());

    // Per-version row diff button
    fireEvent.click(screen.getByTestId('sop-version-diff-1.1.0'));
    await waitFor(() => expect(fetchSopRevisionDiff).toHaveBeenCalledTimes(2));
  });
});
