import { ConfigProvider, theme as antdTheme } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import {
  clampKeepRecentSteps,
  type ApplyCompactionResponse,
  type CompactionPreviewResponse,
} from '../api/compactionPreview';
import { CompactionPreviewModal } from '../components/workbench/CompactionPreviewModal';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

function makePreview(
  overrides: Partial<CompactionPreviewResponse> = {},
): CompactionPreviewResponse {
  return {
    sessionId: 'sess-compact-1',
    totalSteps: 4,
    estimatedTokensBefore: 40_000,
    estimatedTokensAfter: 22_000,
    estimatedSavedTokens: 18_000,
    estimatedSavingsPct: 45,
    pinnedStepIds: ['step-1'],
    steps: [
      {
        stepId: 'step-1',
        seq: 1,
        role: 'user',
        kind: 'prompt',
        preview: '排查昨晚支付网关超时根因，固定保留原始需求与 SLA 指标约束。',
        estimatedTokens: 3_200,
        pinned: true,
        disposition: 'keep_pinned',
      },
      {
        stepId: 'step-2',
        seq: 2,
        role: 'tool',
        kind: 'tool_result',
        preview: 'kubectl logs output chunk with verbose repetitive healthcheck pings',
        estimatedTokens: 11_800,
        pinned: false,
        disposition: 'summarize',
      },
      {
        stepId: 'step-3',
        seq: 3,
        role: 'tool',
        kind: 'tool_result',
        preview: 'duplicate retry payload snapshot superseded by step 4',
        estimatedTokens: 6_200,
        pinned: false,
        disposition: 'drop_redundant',
      },
      {
        stepId: 'step-4',
        seq: 4,
        role: 'assistant',
        kind: 'response',
        preview: '根因已确认：连接池上限为 10，建议扩容至 40 并配置熔断策略。',
        estimatedTokens: 18_800,
        pinned: false,
        disposition: 'keep_recent',
      },
    ],
    ...overrides,
  };
}

function makeApplyResult(
  overrides: Partial<ApplyCompactionResponse> = {},
): ApplyCompactionResponse {
  return {
    sessionId: 'sess-compact-1',
    dryRun: false,
    summarizedStepCount: 2,
    keptStepCount: 2,
    estimatedSavedTokens: 18_000,
    summaryStepId: 'step-summary-99',
    ...overrides,
  };
}

function stubMatchMedia(reducedMotion = false) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
}

function renderModal(
  props: Partial<React.ComponentProps<typeof CompactionPreviewModal>> = {},
  options: { dark?: boolean } = {},
) {
  const onClose = props.onClose ?? vi.fn();
  return {
    onClose,
    ...render(
      <ConfigProvider
        theme={{
          algorithm: options.dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
          token: { motion: false },
        }}
      >
        <CompactionPreviewModal
          open
          sessionId="sess-compact-1"
          sessionTitle="支付网关故障排查会话"
          onClose={onClose}
          {...props}
        />
      </ConfigProvider>,
    ),
  };
}

beforeAll(() => {
  stubMatchMedia(false);
  if (typeof ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

beforeEach(async () => {
  vi.clearAllMocks();
  stubMatchMedia(false);
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('CompactionPreviewModal 上下文压缩预览与步骤固定弹窗', () => {
  it('打开时按默认 keepRecentSteps=8 拉取预览，渲染前后 Token 预算对比、节省胶囊与 4 种处置态', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(makePreview());

    renderModal({ sessionId: 'sess/special 1' });

    await waitFor(() => {
      expect(client.get).toHaveBeenCalledWith(
        '/agent/sessions/sess%2Fspecial%201/compaction/preview',
        expect.objectContaining({
          params: { keepRecentSteps: 8 },
          skipGlobalToast: true,
        }),
      );
    });

    const savingsPill = await screen.findByTestId('compaction-savings-pill');
    expect(savingsPill.textContent).toContain('-45% · 预计节省 ~18k tokens');
    expect(screen.getByTestId('compaction-tokens-before').textContent).toContain('40,000 tokens');
    expect(screen.getByTestId('compaction-tokens-after').textContent).toContain('22,000 tokens');

    expect(screen.getByTestId('compaction-step-disposition-step-1').textContent).toContain(
      '已固定',
    );
    expect(screen.getByTestId('compaction-step-disposition-step-2').textContent).toContain(
      '将被摘要',
    );
    expect(screen.getByTestId('compaction-step-disposition-step-3').textContent).toContain(
      '丢弃冗余',
    );
    expect(screen.getByTestId('compaction-step-disposition-step-4').textContent).toContain(
      '保留近期',
    );

    expect(screen.getByTestId('compaction-step-seq-step-2').textContent).toBe('#2');
    expect(screen.getByTestId('compaction-step-tokens-step-2').textContent).toContain(
      '~11,800 tokens',
    );
  });

  it('调整 keepRecentSteps 后重新拉取预览并更新 Token 预算展示', async () => {
    const initial = makePreview();
    const updated = makePreview({
      estimatedTokensAfter: 30_000,
      estimatedSavedTokens: 10_000,
      estimatedSavingsPct: 25,
    });
    vi.mocked(client.get).mockResolvedValueOnce(initial).mockResolvedValueOnce(updated);

    renderModal();
    await screen.findByTestId('compaction-step-row-step-1');

    const input = screen.getByTestId('compaction-keep-recent-input');
    fireEvent.change(input, { target: { value: '12' } });

    await waitFor(() => {
      expect(client.get).toHaveBeenCalledWith(
        '/agent/sessions/sess-compact-1/compaction/preview',
        expect.objectContaining({
          params: { keepRecentSteps: 12 },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('compaction-savings-pill').textContent).toContain('-25%');
      expect(screen.getByTestId('compaction-tokens-after').textContent).toContain('30,000 tokens');
    });
  });

  it('支持按处置态标签与关键词实时筛选步骤列表', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(makePreview());

    renderModal();
    await screen.findByTestId('compaction-step-row-step-1');

    fireEvent.click(screen.getByTestId('compaction-filter-summarize'));
    expect(screen.queryByTestId('compaction-step-row-step-1')).toBeNull();
    expect(screen.getByTestId('compaction-step-row-step-2')).toBeTruthy();
    expect(screen.queryByTestId('compaction-step-row-step-3')).toBeNull();

    fireEvent.click(screen.getByTestId('compaction-filter-all'));
    expect(screen.getByTestId('compaction-step-row-step-3')).toBeTruthy();

    const searchInput = screen.getByTestId('compaction-step-search');
    fireEvent.change(searchInput, { target: { value: '连接池' } });
    expect(screen.queryByTestId('compaction-step-row-step-2')).toBeNull();
    expect(screen.getByTestId('compaction-step-row-step-4')).toBeTruthy();
  });

  it('一键 Pin / Unpin / 清空固定 调用 PUT /compaction/pins 并立即刷新预览', async () => {
    const initial = makePreview();
    const afterPin = makePreview({
      pinnedStepIds: ['step-1', 'step-2'],
      estimatedTokensAfter: 33_800,
      estimatedSavedTokens: 6_200,
      estimatedSavingsPct: 15.5,
      steps: initial.steps.map((s) =>
        s.stepId === 'step-2'
          ? { ...s, pinned: true, disposition: 'keep_pinned' }
          : s,
      ),
    });
    const afterUnpin = makePreview({
      pinnedStepIds: ['step-2'],
      steps: afterPin.steps.map((s) =>
        s.stepId === 'step-1'
          ? { ...s, pinned: false, disposition: 'summarize' }
          : s,
      ),
    });
    const afterClear = makePreview({
      pinnedStepIds: [],
      steps: afterUnpin.steps.map((s) => ({
        ...s,
        pinned: false,
        disposition: s.disposition === 'keep_pinned' ? 'summarize' : s.disposition,
      })),
    });

    vi.mocked(client.get)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(afterPin)
      .mockResolvedValueOnce(afterUnpin)
      .mockResolvedValueOnce(afterClear);
    vi.mocked(client.put)
      .mockResolvedValueOnce({ sessionId: 'sess-compact-1', pinnedStepIds: ['step-1', 'step-2'] })
      .mockResolvedValueOnce({ sessionId: 'sess-compact-1', pinnedStepIds: ['step-2'] })
      .mockResolvedValueOnce({ sessionId: 'sess-compact-1', pinnedStepIds: [] });

    renderModal();
    await screen.findByTestId('compaction-step-row-step-2');

    // Pin step-2
    fireEvent.click(screen.getByTestId('compaction-pin-btn-step-2'));

    await waitFor(() => {
      expect(client.put).toHaveBeenCalledWith(
        '/agent/sessions/sess-compact-1/compaction/pins',
        { pinnedStepIds: ['step-1', 'step-2'] },
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    await waitFor(() => {
      expect(client.get).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('compaction-step-disposition-step-2').textContent).toContain(
        '已固定',
      );
      expect(screen.getByTestId('compaction-pin-btn-step-2').getAttribute('aria-pressed')).toBe(
        'true',
      );
    });

    // Unpin step-1
    fireEvent.click(screen.getByTestId('compaction-pin-btn-step-1'));

    await waitFor(() => {
      expect(client.put).toHaveBeenCalledWith(
        '/agent/sessions/sess-compact-1/compaction/pins',
        { pinnedStepIds: ['step-2'] },
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    await waitFor(() => {
      expect(client.get).toHaveBeenCalledTimes(3);
      expect(screen.getByTestId('compaction-step-disposition-step-1').textContent).toContain(
        '将被摘要',
      );
    });

    // Clear all pins
    fireEvent.click(screen.getByTestId('compaction-clear-pins-btn'));

    await waitFor(() => {
      expect(client.put).toHaveBeenLastCalledWith(
        '/agent/sessions/sess-compact-1/compaction/pins',
        { pinnedStepIds: [] },
        expect.objectContaining({ skipGlobalToast: true }),
      );
      expect(client.get).toHaveBeenCalledTimes(4);
    });
  });

  it('点击主 CTA 展示确认摘要，确认后以 dryRun: false 执行压缩并回调 onCompacted', async () => {
    const initial = makePreview();
    const postCompact = makePreview({
      totalSteps: 2,
      estimatedTokensBefore: 22_000,
      estimatedTokensAfter: 22_000,
      estimatedSavedTokens: 0,
      estimatedSavingsPct: 0,
      steps: [initial.steps[0], initial.steps[3]],
    });
    const applyRes = makeApplyResult();
    const onCompacted = vi.fn();

    vi.mocked(client.get)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(postCompact);
    vi.mocked(client.post).mockResolvedValueOnce(applyRes);

    renderModal({ onCompacted });
    await screen.findByTestId('compaction-step-row-step-1');

    // 打开确认气泡
    fireEvent.click(screen.getByTestId('compaction-apply-btn'));
    const confirmSummary = await screen.findByTestId('compaction-confirm-summary');
    expect(confirmSummary.textContent).toContain(
      '本次将对 2 步执行摘要/清理，保留 2 步（含 1 步已固定步骤）',
    );

    // 确认执行
    fireEvent.click(screen.getByTestId('compaction-confirm-ok-btn'));

    await waitFor(() => {
      expect(client.post).toHaveBeenCalledWith(
        '/agent/sessions/sess-compact-1/compaction/apply',
        { keepRecentSteps: 8, dryRun: false },
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    await waitFor(() => {
      expect(onCompacted).toHaveBeenCalledWith(applyRes);
      expect(message.success).toHaveBeenCalled();
      expect(screen.getByTestId('compaction-apply-success').textContent).toContain(
        'step-summary-99',
      );
    });

    // 压缩后零待压缩步骤时按钮应自动禁用
    await waitFor(() => {
      const btn = screen.getByTestId('compaction-apply-btn') as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
    });
  });

  it('回合运行中禁用执行压缩，但仍允许查看预览并支持错误重试', async () => {
    vi.mocked(client.get)
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce(makePreview());

    renderModal({ running: true });

    expect(await screen.findByTestId('compaction-running-banner')).toBeTruthy();
    const errEl = await screen.findByTestId('compaction-preview-error');
    expect(errEl.textContent).toContain('network timeout');

    fireEvent.click(screen.getByTestId('compaction-retry-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('compaction-step-row-step-1')).toBeTruthy();
    });
    const applyBtn = screen.getByTestId('compaction-apply-btn') as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
  });

  it('支持英文界面、暗色主题、prefers-reduced-motion 零过渡及边界钳制', async () => {
    await act(async () => {
      await setLanguage('en');
    });
    stubMatchMedia(true);
    vi.mocked(client.get).mockResolvedValueOnce(makePreview());

    renderModal({}, { dark: true });

    expect(await screen.findByText('Context Compaction Preview & Step Pinning')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('compaction-savings-pill').textContent).toContain(
        '-45% / ~18k tokens saved',
      );
    });
    expect(screen.getByTestId('compaction-apply-btn').textContent).toContain('Compact Now');
    expect(screen.getByTestId('compaction-step-disposition-step-1').textContent).toContain(
      'Pinned',
    );
    expect(screen.getByTestId('compaction-step-disposition-step-2').textContent).toContain(
      'Will Summarize',
    );
    expect(screen.getByTestId('compaction-step-disposition-step-3').textContent).toContain(
      'Drop Redundant',
    );
    expect(screen.getByTestId('compaction-step-disposition-step-4').textContent).toContain(
      'Keep Recent',
    );

    // reduced-motion 下进度条 transition 必须显式为 none（且绝无 transition: all）
    expect(screen.getByTestId('compaction-after-bar-fill').style.transition).toBe('none');

    // keepRecentSteps 边界钳制验证（2..24，默认 8）
    expect(clampKeepRecentSteps(undefined)).toBe(8);
    expect(clampKeepRecentSteps(0)).toBe(2);
    expect(clampKeepRecentSteps(99)).toBe(24);
    expect(clampKeepRecentSteps(14.9)).toBe(14);
  });

  it('切换会话时立即清空旧会话预览并在加载中/会话不匹配时禁用压缩与固定按钮 (Bug 7)', async () => {
    const previewA = makePreview({ sessionId: 'sess-compact-a' });
    let resolveB!: (value: CompactionPreviewResponse) => void;
    const pendingB = new Promise<CompactionPreviewResponse>((resolve) => {
      resolveB = resolve;
    });
    let resolveRefreshB!: (value: CompactionPreviewResponse) => void;
    const pendingRefreshB = new Promise<CompactionPreviewResponse>((resolve) => {
      resolveRefreshB = resolve;
    });

    vi.mocked(client.get)
      .mockResolvedValueOnce(previewA)
      .mockReturnValueOnce(pendingB)
      .mockReturnValueOnce(pendingRefreshB);

    const { rerender } = renderModal({ sessionId: 'sess-compact-a' });
    await screen.findByTestId('compaction-step-row-step-2');

    expect((screen.getByTestId('compaction-apply-btn') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('compaction-pin-btn-step-2') as HTMLButtonElement).disabled).toBe(
      false,
    );

    // 切换到 sess-compact-b（预览仍在请求中）
    rerender(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CompactionPreviewModal
          open
          sessionId="sess-compact-b"
          sessionTitle="Session B"
          onClose={vi.fn()}
        />
      </ConfigProvider>,
    );

    // 旧会话步骤立即清空，主 CTA 禁用，无法误操作旧会话数据
    await waitFor(() => {
      expect(screen.queryByTestId('compaction-step-row-step-2')).toBeNull();
    });
    expect((screen.getByTestId('compaction-apply-btn') as HTMLButtonElement).disabled).toBe(true);

    // sess-compact-b 预览返回后按钮恢复可用
    const previewB = makePreview({
      sessionId: 'sess-compact-b',
      steps: previewA.steps.map((s) => ({ ...s, stepId: `${s.stepId}-b` })),
      pinnedStepIds: ['step-1-b'],
    });
    await act(async () => {
      resolveB(previewB);
    });
    await screen.findByTestId('compaction-step-row-step-2-b');
    expect((screen.getByTestId('compaction-apply-btn') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('compaction-pin-btn-step-2-b') as HTMLButtonElement).disabled).toBe(
      false,
    );

    // 刷新加载中时，主 CTA 与单步 Pin 按钮也必须保持禁用
    fireEvent.click(screen.getByTestId('compaction-refresh-btn'));
    await waitFor(() => {
      expect((screen.getByTestId('compaction-apply-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(
        (screen.getByTestId('compaction-pin-btn-step-2-b') as HTMLButtonElement).disabled,
      ).toBe(true);
    });

    await act(async () => {
      resolveRefreshB(previewB);
    });
    await waitFor(() => {
      expect((screen.getByTestId('compaction-apply-btn') as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
  });
});
