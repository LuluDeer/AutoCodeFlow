import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n';
import { client } from '../../api/client';
import {
  getKbFolderTree,
  getKbIndexHealth,
  KB_BATCH_MAX_FILE_BYTES,
  KB_BATCH_MAX_FILES,
  reindexStaleKbDocs,
  uploadKbBatch,
  type KbBatchReindexStaleResponse,
  type KbBatchUploadResponse,
  type KbFolderTreeResponse,
  type KbIndexHealthResponse,
} from '../../api/kbBatch';
import KbBatchUploadAndTreePanel, {
  KbBatchUploadAndTreePanel as NamedKbBatchUploadAndTreePanel,
} from './KbBatchUploadAndTreePanel';
import {
  collectAncestorFolderPaths,
  encodeArrayBufferToBase64,
  flattenVisibleFolderNodes,
  formatByteSize,
  normalizeFolderPath,
  resolveCoverageBand,
  validateBatchFile,
} from './kbBatchTypes';

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
  },
}));

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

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
if (!window.getComputedStyle) {
  window.getComputedStyle = (() => ({
    getPropertyValue: () => '',
  })) as unknown as typeof window.getComputedStyle;
}

const mockGet = client.get as unknown as ReturnType<typeof vi.fn>;
const mockPost = client.post as unknown as ReturnType<typeof vi.fn>;

function makeTreeResponse(
  overrides: Partial<KbFolderTreeResponse> = {},
): KbFolderTreeResponse {
  return {
    nodes: [
      {
        path: 'ops',
        name: 'ops',
        docCount: 1,
        totalDocCount: 5,
        children: [
          {
            path: 'ops/runbooks',
            name: 'runbooks',
            docCount: 2,
            totalDocCount: 4,
            children: [
              {
                path: 'ops/runbooks/redis',
                name: 'redis',
                docCount: 2,
                totalDocCount: 2,
                children: [],
              },
            ],
          },
        ],
      },
      {
        path: 'security',
        name: 'security',
        docCount: 3,
        totalDocCount: 3,
        children: [],
      },
    ],
    rootDocCount: 2,
    totalDocs: 10,
    folderCount: 4,
    degraded: false,
    generatedAt: '2026-12-27T04:55:00.000Z',
    ...overrides,
  };
}

function makeHealthResponse(
  overrides: Partial<KbIndexHealthResponse> = {},
): KbIndexHealthResponse {
  return {
    totalDocs: 10,
    indexedDocs: 7,
    unchunkedDocs: 2,
    staleChunkDocs: 1,
    coveragePct: 70,
    totalChunks: 42,
    avgChunksPerDoc: 4.2,
    degraded: false,
    generatedAt: '2026-12-27T04:55:00.000Z',
    ...overrides,
  };
}

function makeDryRunResponse(
  overrides: Partial<KbBatchReindexStaleResponse> = {},
): KbBatchReindexStaleResponse {
  return {
    dryRun: true,
    limit: 50,
    candidateCount: 2,
    processedCount: 2,
    reindexedCount: 0,
    unchangedCount: 0,
    failedCount: 0,
    totalChunksWritten: 0,
    items: [
      {
        docId: 'doc-1',
        title: 'Redis Failover Runbook',
        folderPath: 'ops/runbooks/redis',
        reason: 'unchunked',
        status: 'would_reindex',
        chunkCount: 0,
      },
      {
        docId: 'doc-2',
        title: 'TLS Rotation Guide',
        folderPath: 'security',
        reason: 'stale',
        status: 'would_reindex',
        chunkCount: 3,
      },
    ],
    degraded: false,
    generatedAt: '2026-12-27T04:56:00.000Z',
    ...overrides,
  };
}

function makeAppliedReindexResponse(
  overrides: Partial<KbBatchReindexStaleResponse> = {},
): KbBatchReindexStaleResponse {
  return {
    dryRun: false,
    limit: 50,
    candidateCount: 2,
    processedCount: 2,
    reindexedCount: 2,
    unchangedCount: 0,
    failedCount: 0,
    totalChunksWritten: 11,
    items: [
      {
        docId: 'doc-1',
        title: 'Redis Failover Runbook',
        folderPath: 'ops/runbooks/redis',
        reason: 'unchunked',
        status: 'reindexed',
        chunkCount: 6,
      },
      {
        docId: 'doc-2',
        title: 'TLS Rotation Guide',
        folderPath: 'security',
        reason: 'stale',
        status: 'reindexed',
        chunkCount: 5,
      },
    ],
    degraded: false,
    generatedAt: '2026-12-27T04:57:00.000Z',
    ...overrides,
  };
}

function setupDefaultGetMocks(
  treeOverrides?: Partial<KbFolderTreeResponse>,
  healthOverrides?: Partial<KbIndexHealthResponse>,
) {
  mockGet.mockImplementation((url: string) => {
    if (url === '/kb-batch/folders/tree') {
      return Promise.resolve(makeTreeResponse(treeOverrides));
    }
    if (url === '/kb-batch/index-health') {
      return Promise.resolve(makeHealthResponse(healthOverrides));
    }
    return Promise.reject(new Error(`Unexpected GET ${url}`));
  });
}

function renderPanel(props?: {
  canManage?: boolean;
  selectedFolderPath?: string | null;
  onSelectFolder?: (path: string | null) => void;
  onUploaded?: () => void;
}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <KbBatchUploadAndTreePanel {...props} />
    </I18nextProvider>,
  );
}

describe('KbBatchUploadAndTreePanel & kbBatch API', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
  });

  it('exports both named and default component for React.lazy compatibility', () => {
    expect(KbBatchUploadAndTreePanel).toBe(NamedKbBatchUploadAndTreePanel);
  });

  it('validates pure helper functions cleanly', () => {
    expect(normalizeFolderPath(' /ops\\runbooks/../redis/./ ')).toBe(
      'ops/runbooks/redis',
    );
    expect(normalizeFolderPath(null)).toBe('');
    expect(collectAncestorFolderPaths('ops/runbooks/redis')).toEqual([
      'ops',
      'ops/runbooks',
    ]);

    expect(validateBatchFile({ name: 'guide.md', size: 120 })).toBeNull();
    expect(validateBatchFile({ name: 'report.PDF', size: 1024 })).toBeNull();
    expect(validateBatchFile({ name: 'malware.exe', size: 100 })).toBe(
      'unsupported_extension',
    );
    expect(
      validateBatchFile({ name: 'huge.pdf', size: KB_BATCH_MAX_FILE_BYTES + 1 }),
    ).toBe('too_large');
    expect(validateBatchFile({ name: 'empty.txt', size: 0 })).toBe(
      'empty_file',
    );

    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KiB');
    expect(formatByteSize(2 * 1024 * 1024)).toBe('2.00 MiB');

    expect(resolveCoverageBand(95)).toBe('healthy');
    expect(resolveCoverageBand(75)).toBe('watch');
    expect(resolveCoverageBand(40)).toBe('risk');

    const bytes = new Uint8Array([72, 101, 108, 108, 111]);
    expect(encodeArrayBufferToBase64(bytes.buffer)).toBe('SGVsbG8=');

    const tree = makeTreeResponse();
    const collapsed = flattenVisibleFolderNodes(tree.nodes, new Set());
    expect(collapsed.map((r) => r.node.path)).toEqual(['ops', 'security']);
    const expanded = flattenVisibleFolderNodes(
      tree.nodes,
      new Set(['ops', 'ops/runbooks']),
    );
    expect(expanded.map((r) => r.node.path)).toEqual([
      'ops',
      'ops/runbooks',
      'ops/runbooks/redis',
      'security',
    ]);
  });

  it('calls exact BE-11 endpoints with normalized params in api/kbBatch.ts', async () => {
    setupDefaultGetMocks();
    mockPost.mockResolvedValueOnce({
      totalFiles: 1,
      succeededCount: 1,
      failedCount: 0,
      items: [],
    } satisfies KbBatchUploadResponse);
    mockPost.mockResolvedValueOnce(makeDryRunResponse());

    await getKbFolderTree({ visibility: 'authenticated' });
    expect(mockGet).toHaveBeenCalledWith(
      '/kb-batch/folders/tree',
      expect.objectContaining({
        params: { visibility: 'authenticated' },
        skipGlobalToast: true,
      }),
    );

    await getKbIndexHealth({ folderPath: '/ops\\runbooks/' });
    expect(mockGet).toHaveBeenCalledWith(
      '/kb-batch/index-health',
      expect.objectContaining({
        params: { folderPath: 'ops/runbooks' },
        skipGlobalToast: true,
      }),
    );

    await uploadKbBatch({
      files: [{ filename: 'a.md', contentText: '# Hi', folderPath: '/ops/' }],
      defaultFolderPath: '/ops/',
      defaultSensitivity: 'internal',
    });
    expect(mockPost).toHaveBeenCalledWith(
      '/kb-batch/upload',
      expect.objectContaining({
        defaultFolderPath: 'ops',
        defaultSensitivity: 'internal',
        files: [
          expect.objectContaining({
            filename: 'a.md',
            folderPath: 'ops',
            contentText: '# Hi',
          }),
        ],
      }),
      expect.objectContaining({ timeout: 60_000 }),
    );

    await reindexStaleKbDocs({
      dryRun: true,
      limit: 999,
      folderPath: '/security/',
    });
    expect(mockPost).toHaveBeenCalledWith(
      '/kb-batch/reindex-stale',
      {
        dryRun: true,
        limit: 50,
        folderPath: 'security',
      },
      expect.objectContaining({ timeout: 60_000 }),
    );
  });

  it('renders nested folder tree, index health metrics, expand/collapse, and folder selection', async () => {
    setupDefaultGetMocks();
    const onSelectFolder = vi.fn();

    renderPanel({ canManage: true, onSelectFolder });

    await waitFor(() => {
      expect(screen.getByTestId('kb-health-coverage-pct').textContent).toBe(
        '70.0%',
      );
    });

    expect(screen.getByTestId('kb-health-indexed-count').textContent).toContain(
      '7/10',
    );
    expect(
      screen.getByTestId('kb-health-unchunked-count').textContent,
    ).toContain('2');
    expect(screen.getByTestId('kb-health-stale-count').textContent).toContain(
      '1',
    );
    expect(screen.getByTestId('kb-health-total-chunks').textContent).toContain(
      '42',
    );

    // Top-level folder 'ops' starts expanded so 'ops/runbooks' is visible, 'ops/runbooks/redis' is collapsed
    expect(screen.getByTestId('kb-tree-node-ops')).toBeTruthy();
    expect(screen.getByTestId('kb-tree-node-ops/runbooks')).toBeTruthy();
    expect(screen.queryByTestId('kb-tree-node-ops/runbooks/redis')).toBeNull();

    // Expand 'ops/runbooks' via chevron button
    fireEvent.click(screen.getByTestId('kb-tree-toggle-ops/runbooks'));
    expect(screen.getByTestId('kb-tree-node-ops/runbooks/redis')).toBeTruthy();

    // Collapse 'ops' hides both descendants
    fireEvent.click(screen.getByTestId('kb-tree-toggle-ops'));
    expect(screen.queryByTestId('kb-tree-node-ops/runbooks')).toBeNull();

    // Re-expand and select 'ops/runbooks'
    fireEvent.click(screen.getByTestId('kb-tree-toggle-ops'));
    fireEvent.click(screen.getByTestId('kb-tree-node-ops/runbooks'));

    expect(onSelectFolder).toHaveBeenCalledWith('ops/runbooks');
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        '/kb-batch/index-health',
        expect.objectContaining({
          params: { folderPath: 'ops/runbooks' },
        }),
      );
    });
  });

  it('supports WAI-ARIA keyboard navigation on the nested folder tree', async () => {
    setupDefaultGetMocks();
    const onSelectFolder = vi.fn();

    renderPanel({ onSelectFolder });

    await waitFor(() => {
      expect(screen.getByTestId('kb-tree-node-ops')).toBeTruthy();
    });

    const opsNode = screen.getByTestId('kb-tree-node-ops');
    opsNode.focus();

    // ArrowLeft collapses 'ops'
    fireEvent.keyDown(opsNode, { key: 'ArrowLeft' });
    expect(screen.queryByTestId('kb-tree-node-ops/runbooks')).toBeNull();

    // ArrowRight expands 'ops'
    fireEvent.keyDown(opsNode, { key: 'ArrowRight' });
    expect(screen.getByTestId('kb-tree-node-ops/runbooks')).toBeTruthy();

    // ArrowDown focuses 'ops/runbooks', then Enter selects it
    fireEvent.keyDown(opsNode, { key: 'ArrowDown' });
    const runbooksNode = screen.getByTestId('kb-tree-node-ops/runbooks');
    expect(document.activeElement).toBe(runbooksNode);

    fireEvent.keyDown(runbooksNode, { key: 'Enter' });
    expect(onSelectFolder).toHaveBeenCalledWith('ops/runbooks');
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        '/kb-batch/index-health',
        expect.objectContaining({
          params: { folderPath: 'ops/runbooks' },
        }),
      );
    });
  });

  it('accepts drag-and-drop onto a specific folder node and targets that folder on upload', async () => {
    setupDefaultGetMocks();
    const onSelectFolder = vi.fn();
    const onUploaded = vi.fn();

    const uploadResp: KbBatchUploadResponse = {
      totalFiles: 1,
      succeededCount: 1,
      failedCount: 0,
      items: [
        {
          filename: 'redis-ha.md',
          docId: 'doc-new-1',
          title: 'redis-ha',
          folderPath: 'ops/runbooks',
          status: 'created',
          chunkCount: 4,
          charCount: 320,
          warnings: [],
        },
      ],
    };
    mockPost.mockResolvedValueOnce(uploadResp);

    renderPanel({ onSelectFolder, onUploaded });

    await waitFor(() => {
      expect(screen.getByTestId('kb-tree-node-ops/runbooks')).toBeTruthy();
    });

    const mdFile = new File(['# Redis HA\nSentinel setup'], 'redis-ha.md', {
      type: 'text/markdown',
    });

    const targetRow = screen.getByTestId('kb-tree-node-ops/runbooks');
    fireEvent.dragOver(targetRow, {
      dataTransfer: { files: [mdFile], dropEffect: 'copy' },
    });
    fireEvent.drop(targetRow, {
      dataTransfer: { files: [mdFile] },
    });

    expect(onSelectFolder).toHaveBeenCalledWith('ops/runbooks');
    expect(
      (screen.getByTestId('kb-batch-target-folder-input') as HTMLInputElement)
        .value,
    ).toBe('ops/runbooks');
    expect(screen.getByTestId('kb-batch-file-row-redis-ha.md')).toBeTruthy();

    fireEvent.click(screen.getByTestId('kb-batch-upload-submit-btn'));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/kb-batch/upload',
        expect.objectContaining({
          defaultFolderPath: 'ops/runbooks',
          defaultSensitivity: 'internal',
          files: [
            expect.objectContaining({
              filename: 'redis-ha.md',
              folderPath: 'ops/runbooks',
              contentText: '# Redis HA\nSentinel setup',
            }),
          ],
        }),
        expect.any(Object),
      );
    });

    await waitFor(() => {
      expect(onUploaded).toHaveBeenCalledTimes(1);
    });
    expect(
      within(screen.getByTestId('kb-batch-file-row-redis-ha.md')).getByText(
        '4 chunks',
      ),
    ).toBeTruthy();
  });

  it('enforces client-side validation (extension, 5 MiB cap, 10-file limit), encodes text+base64, and renders per-file warnings & failures', async () => {
    setupDefaultGetMocks();

    const uploadResp: KbBatchUploadResponse = {
      totalFiles: 2,
      succeededCount: 1,
      failedCount: 1,
      items: [
        {
          filename: 'notes.md',
          docId: 'doc-101',
          title: 'notes',
          folderPath: 'security',
          status: 'created',
          chunkCount: 3,
          charCount: 180,
          redacted: true,
          warnings: ['Redacted 1 secret token before indexing'],
        },
        {
          filename: 'corrupt.pdf',
          status: 'failed',
          chunkCount: 0,
          charCount: 0,
          warnings: [],
          error: 'PDF parser rejected malformed xref table',
        },
      ],
    };
    mockPost.mockResolvedValueOnce(uploadResp);

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('kb-batch-file-input')).toBeTruthy();
    });

    // Select 'Confidential' sensitivity
    fireEvent.click(screen.getByText('Confidential'));
    expect(screen.getByTestId('kb-batch-confidential-hint')).toBeTruthy();

    // Type target folder
    fireEvent.change(screen.getByTestId('kb-batch-target-folder-input'), {
      target: { value: 'security' },
    });

    const badExt = new File(['binary'], 'payload.exe', {
      type: 'application/octet-stream',
    });
    const oversized = new File(['x'], 'too-big.pdf', {
      type: 'application/pdf',
    });
    Object.defineProperty(oversized, 'size', {
      value: KB_BATCH_MAX_FILE_BYTES + 10,
    });
    const validMd = new File(['API_KEY=secret123'], 'notes.md', {
      type: 'text/markdown',
    });
    const validPdf = new File([new Uint8Array([37, 80, 68, 70])], 'corrupt.pdf', {
      type: 'application/pdf',
    });

    fireEvent.change(screen.getByTestId('kb-batch-file-input'), {
      target: { files: [badExt, oversized, validMd, validPdf] },
    });

    expect(
      within(screen.getByTestId('kb-batch-file-row-payload.exe')).getByText(
        /Unsupported format/i,
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('kb-batch-file-row-too-big.pdf')).getByText(
        /5 MiB/i,
      ),
    ).toBeTruthy();

    // Submit only the 2 valid files
    fireEvent.click(screen.getByTestId('kb-batch-upload-submit-btn'));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/kb-batch/upload',
        expect.objectContaining({
          defaultFolderPath: 'security',
          defaultSensitivity: 'confidential',
          files: [
            expect.objectContaining({
              filename: 'notes.md',
              sensitivity: 'confidential',
              contentText: 'API_KEY=secret123',
            }),
            expect.objectContaining({
              filename: 'corrupt.pdf',
              sensitivity: 'confidential',
              contentBase64: 'JVBERg==',
            }),
          ],
        }),
        expect.any(Object),
      );
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('kb-batch-upload-summary').textContent,
      ).toContain('1 created, 1 failed');
    });

    expect(
      screen.getByTestId('kb-batch-file-warnings-notes.md').textContent,
    ).toContain('Redacted 1 secret token before indexing');
    expect(
      within(screen.getByTestId('kb-batch-file-row-notes.md')).getByText(
        'Redacted',
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('kb-batch-file-row-corrupt.pdf')).getByText(
        'PDF parser rejected malformed xref table',
      ),
    ).toBeTruthy();

    // Verify 10-file batch limit enforcement on fresh queue
    fireEvent.click(screen.getByTestId('kb-batch-clear-btn'));
    const elevenFiles = Array.from(
      { length: KB_BATCH_MAX_FILES + 1 },
      (_, idx) =>
        new File([`doc ${idx}`], `doc-${idx + 1}.txt`, { type: 'text/plain' }),
    );
    fireEvent.change(screen.getByTestId('kb-batch-file-input'), {
      target: { files: elevenFiles },
    });
    expect(
      within(screen.getByTestId('kb-batch-file-row-doc-11.txt')).getByText(
        /maximum of 10 files/i,
      ),
    ).toBeTruthy();
  });

  it('gates Reindex Stale button for non-admins and runs dry-run preview + apply for admins', async () => {
    setupDefaultGetMocks();

    // Non-admin view: disabled button, never calls reindex endpoint
    const { rerender } = renderPanel({ canManage: false });

    await waitFor(() => {
      const btn = screen.getByTestId(
        'kb-batch-reindex-stale-btn',
      ) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
    });

    fireEvent.click(screen.getByTestId('kb-batch-reindex-stale-btn'));
    expect(mockPost).not.toHaveBeenCalled();

    // Admin view: opens modal -> dry-run preview -> apply
    mockPost.mockResolvedValueOnce(makeDryRunResponse());
    mockPost.mockResolvedValueOnce(makeAppliedReindexResponse());

    rerender(
      <I18nextProvider i18n={i18n}>
        <KbBatchUploadAndTreePanel canManage />
      </I18nextProvider>,
    );

    const reindexBtn = screen.getByTestId(
      'kb-batch-reindex-stale-btn',
    ) as HTMLButtonElement;
    expect(reindexBtn.disabled).toBe(false);
    fireEvent.click(reindexBtn);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/kb-batch/reindex-stale',
        { dryRun: true, limit: 50 },
        expect.any(Object),
      );
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('kb-batch-reindex-banner').textContent,
      ).toContain('Dry-run preview: found 2 candidate doc(s)');
    });
    expect(screen.getByText('Redis Failover Runbook')).toBeTruthy();
    expect(screen.getByText('TLS Rotation Guide')).toBeTruthy();

    fireEvent.click(screen.getByTestId('kb-batch-reindex-apply-btn'));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/kb-batch/reindex-stale',
        { dryRun: false, limit: 50 },
        expect.any(Object),
      );
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('kb-batch-reindex-banner').textContent,
      ).toContain(
        'Reindex complete: 2 reindexed, 0 unchanged, 0 failed (11 chunks written).',
      );
    });
  });

  it('shows degraded alert and keeps EN UI free of fullwidth punctuation', async () => {
    setupDefaultGetMocks({ degraded: true }, { degraded: true });

    const { container } = renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('kb-batch-degraded-alert')).toBeTruthy();
    });

    // Ensure no CJK fullwidth punctuation leaks into EN rendered copy
    const enText = container.textContent ?? '';
    expect(enText).not.toMatch(
      /[\uFF01-\uFF5E\u3001\u3002\u3010\u3011\u201C\u201D]/,
    );
  });
});
