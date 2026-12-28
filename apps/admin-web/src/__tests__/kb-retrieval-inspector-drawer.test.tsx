// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import {
  inspectKbRetrieval,
  kbRetrievalInspectorApi,
  type KbRetrievalInspectResponse,
} from '../api/kbRetrievalInspector';
import { KbRetrievalInspectorDrawer } from '../pages/knowledge-base/KbRetrievalInspectorDrawer';
import { highlightSnippetTerms } from '../pages/knowledge-base/kbRetrievalInspectorTypes';

vi.mock('../api/client', () => ({
  client: {
    post: vi.fn(),
  },
}));

// jsdom lacks ResizeObserver & matchMedia needed by AntD Drawer/Slider/Collapse.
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

const mockPost = client.post as unknown as ReturnType<typeof vi.fn>;

function makeHybridResponse(
  overrides: Partial<KbRetrievalInspectResponse> = {},
): KbRetrievalInspectResponse {
  return {
    query: 'redis failover runbook',
    normalizedTerms: ['redis', 'failover', 'runbook'],
    elapsedMs: 38,
    mode: 'hybrid',
    candidateCount: 18,
    returnedCount: 2,
    chunks: [
      {
        chunkId: 'chunk-01',
        docId: 'doc-redis-01',
        docTitle: 'Redis Cluster Failover Runbook',
        chunkIndex: 2,
        sensitivity: 'internal',
        isMasked: false,
        snippet:
          'When Redis sentinel detects primary timeout, execute failover runbook step 3 and verify replica lag.',
        matchedTerms: ['redis', 'failover', 'runbook'],
        scores: {
          finalScore: 0.864,
          vectorScore: 0.91,
          lexicalScore: 0.78,
          freshnessMultiplier: 1.0,
          sensitivityMultiplier: 1.0,
        },
        charCount: 102,
        reviewedAt: '2026-12-20T09:15:00.000Z',
      },
      {
        chunkId: 'chunk-02',
        docId: 'doc-secret-02',
        docTitle: 'Legacy Redis Credentials Matrix',
        chunkIndex: 0,
        sensitivity: 'confidential',
        isMasked: true,
        snippet: '[MASKED CONFIDENTIAL CONTENT]',
        matchedTerms: ['redis'],
        scores: {
          finalScore: 0.312,
          vectorScore: 0.65,
          lexicalScore: 0.58,
          freshnessMultiplier: 0.5,
          sensitivityMultiplier: 0.8,
        },
        charCount: 418,
        reviewedAt: null,
      },
    ],
    ...overrides,
  };
}

describe('KbRetrievalInspectorDrawer & kbRetrievalInspector API', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('zh');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('forwards POST /kb-retrieval/inspect payload and AbortSignal through API client', async () => {
    const response = makeHybridResponse();
    mockPost.mockResolvedValueOnce(response);
    const ac = new AbortController();

    const payload = {
      query: 'redis failover',
      projectId: 'proj-42',
      kbDocIds: ['doc-1', 'doc-2'],
      topK: 10,
      minScore: 0.2,
      vectorWeight: 0.7,
      lexicalWeight: 0.3,
      includeUnreviewedPenalty: true,
    };

    const res = await inspectKbRetrieval(payload, ac.signal);
    expect(res).toEqual(response);
    expect(mockPost).toHaveBeenCalledWith('/kb-retrieval/inspect', payload, {
      signal: ac.signal,
      skipGlobalToast: true,
    });

    mockPost.mockResolvedValueOnce(response);
    await kbRetrievalInspectorApi.inspect({ query: 'ping' });
    expect(mockPost).toHaveBeenLastCalledWith(
      '/kb-retrieval/inspect',
      { query: 'ping' },
      { skipGlobalToast: true },
    );
  });

  it('highlights matched terms safely with pure React segments (longest match, regex-safe, case-preserving)', () => {
    const segments = highlightSnippetTerms(
      'Upgrade C++ (v2.0) deployment script before Deploy check.',
      ['deploy', 'deployment', 'c++ (v2.0)'],
    );
    const matched = segments.filter((s) => s.matched).map((s) => s.text);
    expect(matched).toEqual(['C++ (v2.0)', 'deployment', 'Deploy']);
    expect(segments.map((s) => s.text).join('')).toBe(
      'Upgrade C++ (v2.0) deployment script before Deploy check.',
    );
  });

  it('submits on Enter, renders KPI summary, score bars, freshness x0.5 warning, masked banner, and invokes onOpenDoc', async () => {
    mockPost.mockResolvedValueOnce(makeHybridResponse());
    const onOpenDoc = vi.fn();

    render(
      <KbRetrievalInspectorDrawer
        open
        onClose={() => {}}
        projectId="proj-ops-1"
        kbDocIds={['doc-redis-01', 'doc-secret-02']}
        onOpenDoc={onOpenDoc}
      />,
    );

    // Idle state before search & Run button disabled when query is empty
    expect(screen.getByTestId('kb-inspect-idle')).toBeTruthy();
    const runBtn = screen.getByTestId('kb-inspect-run-btn') as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);

    const input = screen.getByTestId('kb-inspect-query-input');
    fireEvent.change(input, { target: { value: 'redis failover runbook' } });
    expect(runBtn.disabled).toBe(false);

    // Submit with Enter key
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', charCode: 13 });

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    expect(mockPost).toHaveBeenCalledWith(
      '/kb-retrieval/inspect',
      {
        query: 'redis failover runbook',
        projectId: 'proj-ops-1',
        kbDocIds: ['doc-redis-01', 'doc-secret-02'],
        topK: 8,
        minScore: 0.1,
        vectorWeight: 0.65,
        lexicalWeight: 0.35,
        includeUnreviewedPenalty: true,
      },
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        skipGlobalToast: true,
      }),
    );

    // Summary KPI strip
    expect(await screen.findByTestId('kb-inspect-summary')).toBeTruthy();
    expect(screen.getByTestId('kb-inspect-mode-badge').textContent).toContain('混合检索');
    expect(screen.getByTestId('kb-inspect-elapsed').textContent).toBe('38 ms');
    expect(screen.getByTestId('kb-inspect-counts').textContent).toBe('2 / 18');

    const termChips = screen.getAllByTestId('kb-inspect-term-chip');
    expect(termChips.map((el) => el.textContent)).toEqual([
      'redis',
      'failover',
      'runbook',
    ]);

    // Chunk 1: normal internal doc with highlighted terms & score bars
    const card1 = screen.getByTestId('kb-inspect-chunk-card-chunk-01');
    expect(within(card1).getByText('Redis Cluster Failover Runbook')).toBeTruthy();
    expect(within(card1).getByText('分块 #2')).toBeTruthy();
    expect(within(card1).getByTestId('kb-inspect-score-final-chunk-01').textContent).toContain('0.864');
    expect(within(card1).getByTestId('kb-inspect-score-vector-chunk-01').textContent).toContain('0.910');
    expect(within(card1).getByTestId('kb-inspect-score-lexical-chunk-01').textContent).toContain('0.780');
    expect(within(card1).getByTestId('kb-inspect-freshness-ok-chunk-01')).toBeTruthy();
    expect(within(card1).queryByTestId('kb-inspect-masked-banner-chunk-01')).toBeNull();

    const highlights1 = within(card1).getAllByTestId('kb-inspect-highlight');
    expect(highlights1.map((el) => el.textContent)).toEqual([
      'Redis',
      'failover',
      'runbook',
    ]);

    // Chunk 2: confidential masked banner + freshness x0.5 warning + unreviewed metadata
    const card2 = screen.getByTestId('kb-inspect-chunk-card-chunk-02');
    expect(within(card2).getByTestId('kb-inspect-masked-banner-chunk-02')).toBeTruthy();
    expect(within(card2).getByTestId('kb-inspect-sensitivity-chunk-02').textContent).toContain('机密');
    expect(
      within(card2).getByTestId('kb-inspect-freshness-warning-chunk-02').textContent,
    ).toContain('0.5');
    expect(within(card2).getByTestId('kb-inspect-reviewed-chunk-02').textContent).toContain('未复核');

    // Open Doc callback
    fireEvent.click(within(card1).getByTestId('kb-inspect-open-doc-chunk-01'));
    expect(onOpenDoc).toHaveBeenCalledWith('doc-redis-01');
  });

  it('applies tuning controls (topK, minScore, weight balance, penalty switch) to POST payload', async () => {
    mockPost.mockResolvedValueOnce(makeHybridResponse());

    render(<KbRetrievalInspectorDrawer open onClose={() => {}} />);

    // Expand collapsible tuning panel
    const collapseHeader = screen.getByText('检索调优参数');
    fireEvent.click(collapseHeader);
    expect(await screen.findByTestId('kb-inspect-tuning-body')).toBeTruthy();

    // Adjust topK -> 15
    const topKInput = screen.getByTestId('kb-inspect-topk-input');
    fireEvent.change(topKInput, { target: { value: '15' } });
    fireEvent.blur(topKInput);

    // Adjust minScore -> 0.35
    const minScoreInput = screen.getByTestId('kb-inspect-minscore-input');
    fireEvent.change(minScoreInput, { target: { value: '0.35' } });
    fireEvent.blur(minScoreInput);

    // Adjust vectorWeight -> 0.8 (lexicalWeight becomes 0.20)
    const vecWeightInput = screen.getByTestId('kb-inspect-vector-weight-input');
    fireEvent.change(vecWeightInput, { target: { value: '0.8' } });
    fireEvent.blur(vecWeightInput);

    await waitFor(() => {
      expect(screen.getByTestId('kb-inspect-vector-weight-label').textContent).toContain('0.80');
      expect(screen.getByTestId('kb-inspect-lexical-weight-label').textContent).toContain('0.20');
    });

    // Toggle includeUnreviewedPenalty switch OFF
    fireEvent.click(screen.getByTestId('kb-inspect-penalty-switch'));

    // Enter query and run inspect
    fireEvent.change(screen.getByTestId('kb-inspect-query-input'), {
      target: { value: 'deployment checklist' },
    });
    fireEvent.click(screen.getByTestId('kb-inspect-run-btn'));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/kb-retrieval/inspect',
        {
          query: 'deployment checklist',
          topK: 15,
          minScore: 0.35,
          vectorWeight: 0.8,
          lexicalWeight: 0.2,
          includeUnreviewedPenalty: false,
        },
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          skipGlobalToast: true,
        }),
      );
    });

    // Reset tuning defaults
    fireEvent.click(screen.getByTestId('kb-inspect-reset-tuning-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('kb-inspect-vector-weight-label').textContent).toContain('0.65');
      expect(screen.getByTestId('kb-inspect-lexical-weight-label').textContent).toContain('0.35');
    });
  });

  it('cancels in-flight requests via AbortController on Cancel click and supersedes stale responses on re-run', async () => {
    const signals: AbortSignal[] = [];
    let resolveFirst: ((v: KbRetrievalInspectResponse) => void) | null = null;
    let resolveSecond: ((v: KbRetrievalInspectResponse) => void) | null = null;

    mockPost
      .mockImplementationOnce((_url, _body, config?: { signal?: AbortSignal }) => {
        if (config?.signal) signals.push(config.signal);
        return new Promise<KbRetrievalInspectResponse>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce((_url, _body, config?: { signal?: AbortSignal }) => {
        if (config?.signal) signals.push(config.signal);
        return new Promise<KbRetrievalInspectResponse>((resolve) => {
          resolveSecond = resolve;
        });
      });

    render(<KbRetrievalInspectorDrawer open onClose={() => {}} />);

    const input = screen.getByTestId('kb-inspect-query-input');
    fireEvent.change(input, { target: { value: 'first query' } });
    fireEvent.click(screen.getByTestId('kb-inspect-run-btn'));

    // Loading state shows Cancel button
    expect(await screen.findByTestId('kb-inspect-cancel-btn')).toBeTruthy();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    // Trigger second query while first is still in flight -> first signal aborted!
    fireEvent.change(input, { target: { value: 'second query' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', charCode: 13 });

    await waitFor(() => {
      expect(signals).toHaveLength(2);
    });
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    // Even if first promise resolves late, it must NOT overwrite state
    await act(async () => {
      resolveFirst?.(
        makeHybridResponse({
          query: 'first query',
          elapsedMs: 999,
          chunks: [],
          returnedCount: 0,
        }),
      );
    });
    expect(screen.queryByText('999 ms')).toBeNull();

    // Second promise resolves -> displayed
    await act(async () => {
      resolveSecond?.(makeHybridResponse({ query: 'second query', elapsedMs: 24 }));
    });
    expect(await screen.findByTestId('kb-inspect-elapsed')).toBeTruthy();
    expect(screen.getByTestId('kb-inspect-elapsed').textContent).toBe('24 ms');

    // Now test explicit Cancel button
    let thirdSignal: AbortSignal | undefined;
    mockPost.mockImplementationOnce((_url, _body, config?: { signal?: AbortSignal }) => {
      thirdSignal = config?.signal;
      return new Promise<KbRetrievalInspectResponse>(() => {});
    });
    fireEvent.click(screen.getByTestId('kb-inspect-run-btn'));
    const cancelBtn = await screen.findByTestId('kb-inspect-cancel-btn');
    fireEvent.click(cancelBtn);

    expect(thirdSignal?.aborted).toBe(true);
    expect(screen.queryByTestId('kb-inspect-cancel-btn')).toBeNull();
  });

  it('renders lexical_fallback mode, escapes HTML-like snippets without XSS, handles error retry and empty chunks', async () => {
    // 1. Error -> Retry
    mockPost.mockRejectedValueOnce(new Error('backend unavailable'));
    render(<KbRetrievalInspectorDrawer open onClose={() => {}} />);

    fireEvent.change(screen.getByTestId('kb-inspect-query-input'), {
      target: { value: 'alert script' },
    });
    fireEvent.click(screen.getByTestId('kb-inspect-run-btn'));

    expect(await screen.findByText('检索诊断请求失败')).toBeTruthy();

    // 2. Retry succeeds with lexical_fallback + XSS-like payload in snippet
    mockPost.mockResolvedValueOnce(
      makeHybridResponse({
        mode: 'lexical_fallback',
        elapsedMs: 12,
        candidateCount: 4,
        returnedCount: 1,
        chunks: [
          {
            chunkId: 'chunk-xss',
            docId: 'doc-xss',
            docTitle: 'Security Escaping Guide',
            chunkIndex: 1,
            sensitivity: 'public',
            isMasked: false,
            snippet: 'Never inject <img src=x onerror=alert(1)> into alert script templates.',
            matchedTerms: ['alert', 'script'],
            scores: {
              finalScore: 0.54,
              vectorScore: null,
              lexicalScore: 0.54,
              freshnessMultiplier: 1.0,
              sensitivityMultiplier: 1.0,
            },
            charCount: 70,
            reviewedAt: '2026-12-25T10:00:00.000Z',
          },
        ],
      }),
    );

    const retryBtn = screen.getByRole('button', { name: /重试|Retry/i });
    fireEvent.click(retryBtn);

    expect(await screen.findByTestId('kb-inspect-mode-badge')).toBeTruthy();
    expect(screen.getByTestId('kb-inspect-mode-badge').textContent).toContain('词法回退');
    expect(
      screen.getByTestId('kb-inspect-score-vector-chunk-xss').textContent,
    ).toContain('未启用');

    // Snippet must escape raw HTML tags (zero injected <img> DOM element)
    const snippetEl = screen.getByTestId('kb-inspect-snippet-chunk-xss');
    expect(snippetEl.querySelector('img')).toBeNull();
    expect(snippetEl.textContent).toContain('<img src=x onerror=alert(1)>');

    // 3. Empty chunks state -> Reset minScore to 0 & retry
    mockPost.mockResolvedValueOnce(
      makeHybridResponse({
        candidateCount: 5,
        returnedCount: 0,
        chunks: [],
      }),
    );
    fireEvent.click(screen.getByTestId('kb-inspect-run-btn'));
    expect(await screen.findByTestId('kb-inspect-empty-chunks')).toBeTruthy();

    mockPost.mockResolvedValueOnce(makeHybridResponse());
    fireEvent.click(screen.getByTestId('kb-inspect-relax-minscore-btn'));
    await waitFor(() => {
      expect(mockPost).toHaveBeenLastCalledWith(
        '/kb-retrieval/inspect',
        expect.objectContaining({ minScore: 0 }),
        expect.any(Object),
      );
    });
  });

  it('switches cleanly to English copy and renders in dark theme with zero AntD deprecation warnings', async () => {
    await setLanguage('en');
    mockPost.mockResolvedValueOnce(makeHybridResponse());
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <KbRetrievalInspectorDrawer
          open
          onClose={() => {}}
          initialQuery="redis failover runbook"
          onOpenDoc={() => {}}
        />
      </ConfigProvider>,
    );

    expect(
      await screen.findByText('RAG Retrieval & Chunk Inspector'),
    ).toBeTruthy();
    expect(await screen.findByTestId('kb-inspect-summary')).toBeTruthy();
    expect(screen.getByTestId('kb-inspect-mode-badge').textContent).toContain('Hybrid');
    expect(screen.getByText('Confidential content masked')).toBeTruthy();
    expect(
      screen.getByTestId('kb-inspect-freshness-warning-chunk-02').textContent,
    ).toContain('Freshness x0.5 (Unreviewed >30d)');

    const allDiagnostics = [
      ...warnSpy.mock.calls.map((c) => String(c[0] ?? '')),
      ...errSpy.mock.calls.map((c) => String(c[0] ?? '')),
    ];
    const antdDeprecations = allDiagnostics.filter((msg) =>
      /deprecated|Warning: \[antd:/i.test(msg),
    );
    expect(antdDeprecations).toEqual([]);
  });

  it('static hygiene guard: drawer uses formatDateTime, zero dangerouslySetInnerHTML, zero transition: all', () => {
    const drawerPath = resolve(
      __dirname,
      '../pages/knowledge-base/KbRetrievalInspectorDrawer.tsx',
    );
    const src = readFileSync(drawerPath, 'utf-8');
    expect(src).toContain('formatDateTime');
    expect(src).not.toContain('dangerouslySetInnerHTML');
    expect(src).not.toMatch(/transition\s*:\s*['"`]?\s*all\b/i);
    expect(src).not.toMatch(/toLocale(String|DateString)\(/);
  });
});
