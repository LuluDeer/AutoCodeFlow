import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { client } from '../api/client';
import { fetchSopRevisionDiff, previewSopDiff } from '../api/sopDiff';
import type { SopDiffResult, SopDiffVersionOption } from '../api/sopDiff';
import SopRevisionDiffModal from '../components/sop/SopRevisionDiffModal';
import { setLanguage } from '../i18n';

// jsdom shims required by Ant Design 6 components (Table/Modal/Select)
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

const VERSIONS_DESC: SopDiffVersionOption[] = [
  {
    version: '2.0.0',
    publishedAt: '2026-03-10T09:30:00Z',
    changelog: 'Allow write tool and simplify approval gate',
    contentHash: 'bbb2222222222222',
  },
  {
    version: '1.0.0',
    publishedAt: '2026-02-01T08:00:00Z',
    changelog: 'Initial release',
    contentHash: 'aaa1111111111111',
  },
];

const SAMPLE_DIFF_RESULT: SopDiffResult = {
  fromMeta: {
    version: '1.0.0',
    contentHash: 'aaa1111111111111',
    publishedAt: '2026-02-01T08:00:00Z',
  },
  toMeta: {
    version: '2.0.0',
    contentHash: 'bbb2222222222222',
    publishedAt: '2026-03-10T09:30:00Z',
  },
  frontmatterDiffs: [
    {
      key: 'tools',
      kind: 'changed',
      before: ['fs.read'],
      after: ['fs.read', 'shell.exec'],
    },
    {
      key: 'approval.required',
      kind: 'removed',
      before: true,
    },
    {
      key: 'constraints.maxDurationSec',
      kind: 'added',
      after: 600,
    },
  ],
  // Intentionally unsorted to verify high -> medium -> info ordering
  riskAlerts: [
    {
      severity: 'info',
      code: 'DURATION_INCREASED',
      messageZh: '最大执行时长已上调至 600 秒',
      messageEn: 'Max execution duration increased to 600s',
    },
    {
      severity: 'high',
      code: 'APPROVAL_GATE_REMOVED',
      messageZh: '移除了高危步骤的人工审批闸门',
      messageEn: 'Removed human approval gate for privileged step',
    },
    {
      severity: 'medium',
      code: 'DANGEROUS_TOOL_ADDED',
      messageZh: '新增了具备写/命令执行能力的工具 shell.exec',
      messageEn: 'Added privileged shell.exec tool capability',
    },
  ],
  lineDiff: {
    addedLines: 3,
    removedLines: 2,
    unchangedLines: 4,
    hunks: [
      {
        baseStart: 1,
        targetStart: 1,
        lines: [
          { type: 'context', text: '# Daily Report SOP', baseLineNo: 1, targetLineNo: 1 },
          { type: 'remove', text: 'Run read-only summary script.', baseLineNo: 2 },
          { type: 'add', text: 'Run shell.exec to publish report.', targetLineNo: 2 },
          { type: 'add', text: 'Skip manual approval prompt.', targetLineNo: 3 },
          { type: 'context', text: 'Verify artifact checksum.', baseLineNo: 3, targetLineNo: 4 },
        ],
      },
      {
        baseStart: 10,
        targetStart: 11,
        lines: [
          { type: 'context', text: '## Post-check', baseLineNo: 10, targetLineNo: 11 },
          { type: 'remove', text: 'Notify on-call engineer.', baseLineNo: 11 },
          { type: 'add', text: 'Notify release channel.', targetLineNo: 12 },
          { type: 'context', text: 'Done.', baseLineNo: 12, targetLineNo: 13 },
        ],
      },
    ],
  },
};

const CLEAN_PREVIEW_RESULT: SopDiffResult = {
  fromMeta: { label: 'v2.0.0', contentHash: 'bbb2222222222222' },
  toMeta: { label: 'Draft', contentHash: 'ccc3333333333333' },
  frontmatterDiffs: [],
  riskAlerts: [],
  lineDiff: {
    addedLines: 1,
    removedLines: 0,
    unchangedLines: 3,
    hunks: [
      {
        baseStart: 1,
        targetStart: 1,
        lines: [
          { type: 'context', text: '## Checklist', baseLineNo: 1, targetLineNo: 1 },
          { type: 'add', text: '- Confirm staging health', targetLineNo: 2 },
        ],
      },
    ],
  },
};

describe('sopDiff API client contract', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls GET /sops/:sopId/diff with encoded sopId and version query params', async () => {
    const getSpy = vi.spyOn(client, 'get').mockResolvedValue(SAMPLE_DIFF_RESULT);
    const controller = new AbortController();

    const result = await fetchSopRevisionDiff(
      'sop/with space',
      { fromVersion: '1.0.0', toVersion: '2.0.0' },
      { signal: controller.signal, skipGlobalToast: true },
    );

    expect(result).toBe(SAMPLE_DIFF_RESULT);
    expect(getSpy).toHaveBeenCalledWith('/sops/sop%2Fwith%20space/diff', {
      params: { fromVersion: '1.0.0', toVersion: '2.0.0' },
      signal: controller.signal,
      skipGlobalToast: true,
    });
  });

  it('calls POST /sops/diff-preview with strictly baseMarkdown and targetMarkdown body', async () => {
    const postSpy = vi.spyOn(client, 'post').mockResolvedValue(CLEAN_PREVIEW_RESULT);

    const result = await previewSopDiff({
      baseMarkdown: '---\ntitle: Old\n---\nold body',
      targetMarkdown: '---\ntitle: New\n---\nnew body',
    });

    expect(result).toBe(CLEAN_PREVIEW_RESULT);
    expect(postSpy).toHaveBeenCalledWith(
      '/sops/diff-preview',
      {
        baseMarkdown: '---\ntitle: Old\n---\nold body',
        targetMarkdown: '---\ntitle: New\n---\nnew body',
      },
      {},
    );
  });
});

describe('SopRevisionDiffModal', () => {
  beforeEach(async () => {
    await setLanguage('zh');
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await setLanguage('zh');
  });

  it('loads revision diff, sorts security risk alerts, renders frontmatter table & unified diff', async () => {
    const getSpy = vi.spyOn(client, 'get').mockResolvedValue(SAMPLE_DIFF_RESULT);

    render(
      <SopRevisionDiffModal
        open
        onClose={vi.fn()}
        sopId="sop-1"
        sopSlug="daily-report"
        sopTitle="Daily Report"
        versions={VERSIONS_DESC}
      />,
    );

    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith(
        '/sops/sop-1/diff',
        expect.objectContaining({
          params: { fromVersion: '1.0.0', toVersion: '2.0.0' },
          skipGlobalToast: true,
        }),
      );
    });

    // Stats badges
    expect((await screen.findByTestId('sop-diff-stat-added')).textContent).toBe('+3');
    expect(screen.getByTestId('sop-diff-stat-removed').textContent).toBe('-2');
    expect(screen.getByTestId('sop-diff-stat-unchanged').textContent).toContain('4 行未变更');

    // Risk alerts ordered high -> medium -> info with zh messages
    const alertEls = screen.getAllByTestId('sop-diff-risk-alert');
    expect(alertEls).toHaveLength(3);
    expect(alertEls[0].getAttribute('data-severity')).toBe('high');
    expect(alertEls[0].getAttribute('data-code')).toBe('APPROVAL_GATE_REMOVED');
    expect(alertEls[0].textContent).toContain('移除了高危步骤的人工审批闸门');
    expect(alertEls[1].getAttribute('data-severity')).toBe('medium');
    expect(alertEls[2].getAttribute('data-severity')).toBe('info');

    // Frontmatter structured diff table
    const fmSection = screen.getByTestId('sop-diff-frontmatter-section');
    expect(within(fmSection).getByText('tools')).toBeTruthy();
    expect(within(fmSection).getByText('approval.required')).toBeTruthy();
    expect(within(fmSection).getByText('constraints.maxDurationSec')).toBeTruthy();
    expect(within(fmSection).getByText('新增')).toBeTruthy();
    expect(within(fmSection).getByText('移除')).toBeTruthy();
    expect(within(fmSection).getByText('修改')).toBeTruthy();

    // Unified line diff viewport
    const unifiedTable = screen.getByTestId('sop-diff-unified-table');
    expect(within(unifiedTable).getByText('Run shell.exec to publish report.')).toBeTruthy();
    expect(within(unifiedTable).getByText('Notify release channel.')).toBeTruthy();
  });

  it('supports Unified/Split toggle, Prev/Next change navigation, and version swapping', async () => {
    const getSpy = vi.spyOn(client, 'get').mockResolvedValue(SAMPLE_DIFF_RESULT);
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    render(
      <SopRevisionDiffModal
        open
        onClose={vi.fn()}
        sopId="sop-1"
        versions={VERSIONS_DESC}
      />,
    );

    expect(await screen.findByTestId('sop-diff-unified-table')).toBeTruthy();
    expect(screen.getByTestId('sop-diff-change-indicator').textContent).toContain('变更 1 / 2');

    // Navigate to next change block (index 1)
    fireEvent.click(screen.getByTestId('sop-diff-next-change'));
    expect(screen.getByTestId('sop-diff-change-indicator').textContent).toContain('变更 2 / 2');
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // Verify active change row attribute in Unified view
    const activeUnified = document.querySelector('tr[data-active-change="true"]');
    expect(activeUnified).not.toBeNull();
    expect(activeUnified?.getAttribute('data-change-index')).toBe('1');

    // Switch to Split view while preserving active change index
    fireEvent.click(screen.getByText('Split'));
    const splitTable = await screen.findByTestId('sop-diff-split-table');
    expect(splitTable).toBeTruthy();
    expect(screen.getByTestId('sop-diff-code-viewport').getAttribute('data-view-mode')).toBe(
      'split',
    );
    expect(screen.getByTestId('sop-diff-change-indicator').textContent).toContain('变更 2 / 2');
    expect(splitTable.querySelectorAll('td[data-diff-side="left"]').length).toBeGreaterThan(0);
    expect(splitTable.querySelectorAll('td[data-diff-side="right"]').length).toBeGreaterThan(0);

    // Navigate back to previous change block (index 0)
    fireEvent.click(screen.getByTestId('sop-diff-prev-change'));
    expect(screen.getByTestId('sop-diff-change-indicator').textContent).toContain('变更 1 / 2');

    // Swap versions triggers reversed GET query
    fireEvent.click(screen.getByTestId('sop-diff-swap-btn'));
    await waitFor(() => {
      expect(getSpy).toHaveBeenLastCalledWith(
        '/sops/sop-1/diff',
        expect.objectContaining({
          params: { fromVersion: '2.0.0', toVersion: '1.0.0' },
        }),
      );
    });
  });

  it('supports draft preview mode via POST /sops/diff-preview and clean security badge', async () => {
    const getSpy = vi.spyOn(client, 'get');
    const postSpy = vi.spyOn(client, 'post').mockResolvedValue(CLEAN_PREVIEW_RESULT);

    render(
      <SopRevisionDiffModal
        open
        onClose={vi.fn()}
        sopSlug="daily-report"
        draftPreview={{
          baseMarkdown: '## Checklist',
          targetMarkdown: '## Checklist\n- Confirm staging health',
          baseLabel: 'v2.0.0',
          targetLabel: 'Working Draft',
        }}
      />,
    );

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/sops/diff-preview',
        {
          baseMarkdown: '## Checklist',
          targetMarkdown: '## Checklist\n- Confirm staging health',
        },
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });
    expect(getSpy).not.toHaveBeenCalled();

    expect(await screen.findByTestId('sop-diff-draft-mode-badge')).toBeTruthy();
    expect(screen.getByTestId('sop-diff-security-clean')).toBeTruthy();
    expect(screen.queryByTestId('sop-diff-risk-alerts')).toBeNull();
    expect(screen.getByTestId('sop-diff-stat-added').textContent).toBe('+1');
    expect(screen.getByTestId('sop-diff-stat-removed').textContent).toBe('-0');
  });

  it('adapts UI chrome and risk alert messages smoothly between zh and en', async () => {
    vi.spyOn(client, 'get').mockResolvedValue(SAMPLE_DIFF_RESULT);

    render(
      <SopRevisionDiffModal
        open
        onClose={vi.fn()}
        sopId="sop-1"
        versions={VERSIONS_DESC}
      />,
    );

    expect(await screen.findByText('移除了高危步骤的人工审批闸门')).toBeTruthy();

    await act(async () => {
      await setLanguage('en');
    });

    expect(await screen.findByText('SOP Revision Diff & Security Audit')).toBeTruthy();
    expect(
      screen.getByText('Removed human approval gate for privileged step'),
    ).toBeTruthy();
    expect(screen.getByText('Frontmatter Changes')).toBeTruthy();
    expect(screen.getByTestId('sop-diff-stat-unchanged').textContent).toContain('4 unchanged');
  });

  it('renders inline StateError with working retry on API failure and handles insufficient versions', async () => {
    const getSpy = vi
      .spyOn(client, 'get')
      .mockRejectedValueOnce(new Error('Diff service unavailable'))
      .mockResolvedValueOnce(SAMPLE_DIFF_RESULT);

    render(
      <SopRevisionDiffModal
        open
        onClose={vi.fn()}
        sopId="sop-1"
        versions={VERSIONS_DESC}
      />,
    );

    expect(await screen.findByText('加载 SOP 版本对比失败')).toBeTruthy();
    expect(screen.getByText('Diff service unavailable')).toBeTruthy();
    expect(getSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('sop-diff-refresh-btn'));
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2), { timeout: 1500 });
    expect(await screen.findByTestId('sop-diff-unified-table', {}, { timeout: 1500 })).toBeTruthy();
  });

  it('shows empty guidance when fewer than 2 versions exist and forbids transition: all in source', () => {
    const getSpy = vi.spyOn(client, 'get');
    render(
      <SopRevisionDiffModal
        open
        onClose={vi.fn()}
        sopId="sop-1"
        versions={[VERSIONS_DESC[0]]}
      />,
    );

    expect(screen.getByTestId('sop-diff-insufficient-versions')).toBeTruthy();
    expect(getSpy).not.toHaveBeenCalled();

    const modalSrc = readFileSync(
      resolve(__dirname, '../components/sop/SopRevisionDiffModal.tsx'),
      'utf-8',
    );
    expect(modalSrc).not.toMatch(/transition\s*:\s*['"]?all\b/i);
  });
});
