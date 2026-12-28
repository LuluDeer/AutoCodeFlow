// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { client } from '../api/client';
import {
  buildSessionShareUrl,
  buildSharedSessionMarkdown,
  classifySharedSessionError,
  createSessionShare,
  extractSnapshotToolCalls,
  getSharedSession,
  listSessionShares,
  normalizeCreatedSessionShare,
  normalizeSessionShareList,
  resolveSessionShareStatus,
  revokeSessionShare,
  type CreatedSessionShare,
  type SessionShareSummary,
  type SharedSessionDetail,
} from '../api/sessionShares';
import { downloadBlobSafely } from '../api/sessionExport';
import SessionShareModal from '../components/workbench/SessionShareModal';
import SharedSessionViewPage from '../pages/shared-session/SharedSessionViewPage';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../api/sessionExport', () => ({
  downloadBlobSafely: vi.fn((_content: unknown, filename: string) => filename),
}));

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const MOCK_SHARES: SessionShareSummary[] = [
  {
    id: 'share-active-1',
    sessionId: 'sess-100',
    tokenPrefix: 'shr_live9a',
    note: '发版评审快照',
    visibility: 'authenticated_team',
    viewCount: 12,
    expiresAt: '2099-01-01T00:00:00.000Z',
    createdAt: '2026-12-20T09:00:00.000Z',
    status: 'active',
  },
  {
    id: 'share-expired-2',
    sessionId: 'sess-100',
    tokenPrefix: 'shr_exp01b',
    note: '上周排查',
    visibility: 'private_link',
    viewCount: 3,
    expiresAt: '2020-01-01T00:00:00.000Z',
    createdAt: '2020-01-01T00:00:00.000Z',
  },
  {
    id: 'share-revoked-3',
    sessionId: 'sess-100',
    tokenPrefix: 'shr_rev02c',
    viewCount: 1,
    expiresAt: null,
    revokedAt: '2026-12-21T10:00:00.000Z',
    createdAt: '2026-12-19T08:00:00.000Z',
    status: 'revoked',
  },
];

const MOCK_CREATED: CreatedSessionShare = {
  id: 'share-new-9',
  sessionId: 'sess-100',
  shareToken: 'shr_full_secret_token_once_only_xyz',
  tokenPrefix: 'shr_full_s',
  title: '核心支付故障排查会话',
  note: '评审归档',
  visibility: 'private_link',
  snapshotSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  expiresAt: '2026-12-27T12:00:00.000Z',
  createdAt: '2026-12-26T12:00:00.000Z',
};

const MOCK_SHARED_DETAIL: SharedSessionDetail = {
  id: 'share-new-9',
  sessionId: 'sess-100',
  title: '核心支付故障排查会话',
  note: '供架构委员会只读复盘',
  visibility: 'authenticated_team',
  snapshotSha256: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3f1234567890abcdef1234567',
  integrityVerified: true,
  viewCount: 7,
  lastViewedAt: '2026-12-26T18:30:00.000Z',
  expiresAt: '2027-01-02T12:00:00.000Z',
  createdAt: '2026-12-26T12:00:00.000Z',
  snapshot: {
    title: '核心支付故障排查会话',
    employeeName: 'SRE 值班专家',
    steps: [
      {
        seq: 1,
        role: 'user',
        content: '请定位昨晚 **支付回调超时** 的根因并给出修复建议。',
        createdAt: '2026-12-26T11:50:00.000Z',
      },
      {
        seq: 2,
        role: 'assistant',
        content: '## 根因结论\n\n连接池上限为 `10`，高峰期队列积压导致 504。建议提升至 `40` 并启用熔断。',
        createdAt: '2026-12-26T11:55:00.000Z',
      },
    ],
    toolCalls: [
      {
        toolName: 'query_prometheus_metrics',
        status: 'ok',
        summary: 'P99 延迟从 120ms 飙升至 4800ms（凭据与内部地址已脱敏）。',
      },
      {
        toolName: 'inspect_k8s_pods',
        status: 'error',
        summary: '只读探针超时，已降级读取缓存事件日志。',
      },
    ],
    deliverables: [
      {
        path: 'reports/payment-timeout-postmortem.md',
        label: '故障复盘报告',
        summary: '包含时间线、根因分析与扩容变更清单。',
      },
    ],
  },
};

function setupBrowserMocks() {
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });
  }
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
}

beforeAll(() => {
  setupBrowserMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(copyText).mockResolvedValue(true);
  await act(async () => {
    await i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('sessionShares API 与纯辅助契约', () => {
  it('listSessionShares 同时兼容裸数组与 { items } 包装格式', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(MOCK_SHARES);
    const fromBare = await listSessionShares('sess-100');
    expect(fromBare.items).toHaveLength(3);
    expect(client.get).toHaveBeenCalledWith('/agent/sessions/sess-100/shares', undefined);

    vi.mocked(client.get).mockResolvedValueOnce({ items: [MOCK_SHARES[0]] });
    const fromWrapped = await listSessionShares('sess-100');
    expect(fromWrapped.items).toHaveLength(1);
    expect(normalizeSessionShareList(null)).toEqual([]);
  });

  it('createSessionShare / revokeSessionShare / getSharedSession 严格对齐后端真实嵌套返回与兜底格式', async () => {
    // 1. 后端真实嵌套返回：{ share, shareToken, sharePath, snapshotSha256 }
    vi.mocked(client.post).mockResolvedValueOnce({
      share: {
        id: 'share-nested-1',
        sessionId: 'sess/100',
        tokenPrefix: 'acfsh_123456',
        title: '线上排障快照',
        note: '评审归档',
        visibility: 'private_link',
        status: 'active',
        snapshotSha256: MOCK_CREATED.snapshotSha256,
        viewCount: 0,
        lastViewedAt: null,
        expiresAt: '2026-12-27T12:00:00.000Z',
        revokedAt: null,
        createdAt: '2026-12-26T12:00:00.000Z',
      },
      shareToken: 'acfsh_1234567890abcdef',
      sharePath: '/shared-sessions/acfsh_1234567890abcdef',
      snapshotSha256: MOCK_CREATED.snapshotSha256,
    });
    const createdNested = await createSessionShare('sess/100', {
      expiresInHours: 24,
      note: '  评审归档  ',
      includeToolOutputs: false,
      visibility: 'private_link',
    });
    expect(client.post).toHaveBeenCalledWith(
      '/agent/sessions/sess%2F100/shares',
      {
        expiresInHours: 24,
        note: '评审归档',
        includeToolOutputs: false,
        visibility: 'private_link',
      },
      undefined,
    );
    expect(createdNested.id).toBe('share-nested-1');
    expect(createdNested.tokenPrefix).toBe('acfsh_123456');
    expect(createdNested.shareToken).toBe('acfsh_1234567890abcdef');
    expect(createdNested.sharePath).toBe('/shared-sessions/acfsh_1234567890abcdef');
    expect(normalizeCreatedSessionShare(MOCK_CREATED).shareToken).toBe(MOCK_CREATED.shareToken);

    // 2. 后端真实吊销返回：{ id, sessionId, status: 'revoked', revokedAt, alreadyRevoked }
    vi.mocked(client.delete).mockResolvedValueOnce({
      id: 'share-active-1',
      sessionId: 'sess-100',
      status: 'revoked',
      revokedAt: '2026-12-26T18:00:00.000Z',
      alreadyRevoked: false,
    });
    const revokeRes = await revokeSessionShare('share-active-1');
    expect(revokeRes).toMatchObject({
      revoked: true,
      id: 'share-active-1',
      status: 'revoked',
      revokedAt: '2026-12-26T18:00:00.000Z',
      alreadyRevoked: false,
    });
    expect(client.delete).toHaveBeenCalledWith('/agent/sessions/shares/share-active-1', undefined);

    // 3. 读取共享快照
    vi.mocked(client.get).mockResolvedValueOnce(MOCK_SHARED_DETAIL);
    const detail = await getSharedSession('tok_abc');
    expect(detail.id).toBe('share-new-9');
    expect(client.get).toHaveBeenCalledWith('/agent/shared-sessions/tok_abc', {
      skipGlobalToast: true,
    });
  });

  it('resolveSessionShareStatus、classifySharedSessionError（含 410 过期/吊销）与 buildSharedSessionMarkdown 行为准确', () => {
    const now = Date.parse('2026-12-26T12:00:00.000Z');
    expect(resolveSessionShareStatus(MOCK_SHARES[0], now)).toBe('active');
    expect(resolveSessionShareStatus(MOCK_SHARES[1], now)).toBe('expired');
    expect(resolveSessionShareStatus(MOCK_SHARES[2], now)).toBe('revoked');

    expect(
      classifySharedSessionError({ __status: 410, errorCode: 'AGENT_SESSION_SHARE_EXPIRED' }),
    ).toBe('expired');
    expect(
      classifySharedSessionError({ __status: 410, errorCode: 'AGENT_SESSION_SHARE_REVOKED' }),
    ).toBe('revoked');
    expect(classifySharedSessionError({ __status: 410, message: 'Gone' })).toBe('gone');
    expect(classifySharedSessionError({ __status: 404, message: 'Not Found' })).toBe('not_found');
    expect(classifySharedSessionError({ __status: 403 })).toBe('forbidden');
    expect(classifySharedSessionError({ __status: 500 })).toBe('generic');

    expect(
      buildSessionShareUrl(
        'acfsh_tok',
        '/shared-sessions',
        'https://acf.example.com',
        '/shared-sessions/acfsh_tok',
      ),
    ).toBe('https://acf.example.com/shared-sessions/acfsh_tok');

    // 验证嵌套 step.toolCalls + orphanToolCalls 提取
    const nestedCalls = extractSnapshotToolCalls({
      steps: [
        {
          seq: 1,
          role: 'assistant',
          toolCalls: [{ id: 'tc-1', toolName: 'sql_query', status: 'ok', outputText: 'rows=5' }],
        },
      ],
      orphanToolCalls: [{ id: 'tc-2', toolName: 'audit_ping', status: 'ok' }],
    });
    expect(nestedCalls.map((t) => t.toolName)).toEqual(['sql_query', 'audit_ping']);

    const md = buildSharedSessionMarkdown(MOCK_SHARED_DETAIL, 'zh');
    expect(md).toContain('# 核心支付故障排查会话');
    expect(md).toContain('query_prometheus_metrics');
    expect(md).toContain('reports/payment-timeout-postmortem.md');
  });
});

describe('SessionShareModal 交互全流程', () => {
  it('展示历史记录、支持创建快照并在仅此一次绿色卡片中提供诚实复制与新窗口预览', async () => {
    vi.mocked(client.get).mockResolvedValue({ items: MOCK_SHARES });
    vi.mocked(client.post).mockResolvedValueOnce(MOCK_CREATED);

    const onChanged = vi.fn();
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <SessionShareModal
          open
          sessionId="sess-100"
          sessionTitle="核心支付故障排查会话"
          onClose={vi.fn()}
          onChanged={onChanged}
        />
      </ConfigProvider>,
    );

    // 1. 历史列表渲染 tokenPrefix、状态徽标与浏览次数
    await waitFor(() => {
      expect(screen.getByTestId('session-share-history-list')).toBeTruthy();
    });
    expect(screen.getByText('shr_live9a')).toBeTruthy();
    expect(screen.getByText('生效中')).toBeTruthy();
    expect(screen.getByText('已过期')).toBeTruthy();
    expect(screen.getByText('已吊销')).toBeTruthy();
    expect(screen.getByText('12 次浏览')).toBeTruthy();

    // 2. 选择 24 小时、持链接可见、填写备注、关闭包含工具输出，提交创建
    fireEvent.click(within(screen.getByTestId('session-share-expiry-segmented')).getByText('24 小时'));
    fireEvent.click(within(screen.getByTestId('session-share-visibility-segmented')).getByText('持链接可见'));
    fireEvent.change(screen.getByTestId('session-share-note-input'), {
      target: { value: '评审归档' },
    });
    fireEvent.click(screen.getByTestId('session-share-include-tools-switch'));
    fireEvent.click(screen.getByTestId('session-share-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('session-share-created-card')).toBeTruthy();
    });
    expect(client.post).toHaveBeenCalledWith(
      '/agent/sessions/sess-100/shares',
      {
        expiresInHours: 24,
        note: '评审归档',
        includeToolOutputs: false,
        visibility: 'private_link',
      },
      undefined,
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByText('仅此一次展示完整分享链接')).toBeTruthy();
    expect(screen.getByTestId('session-share-created-url').textContent).toContain(
      '/shared-sessions/shr_full_secret_token_once_only_xyz',
    );

    const previewAnchor = screen.getByTestId('session-share-preview-btn').closest('a');
    expect(previewAnchor?.getAttribute('target')).toBe('_blank');
    expect(previewAnchor?.getAttribute('rel')).toContain('noopener');

    // 3. 诚实剪贴板复制：成功时切换为「已复制链接」
    fireEvent.click(screen.getByTestId('session-share-copy-btn'));
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith(
        expect.stringContaining('/shared-sessions/shr_full_secret_token_once_only_xyz'),
      );
      expect(screen.getByText('已复制链接')).toBeTruthy();
    });
    expect(message.success).toHaveBeenCalledWith('分享链接已复制到剪贴板');
  });

  it('选择「永不过期」时不发送 expiresInHours；复制失败时如实报错且不伪装已复制', async () => {
    vi.mocked(client.get).mockResolvedValue({ items: [] });
    vi.mocked(client.post).mockResolvedValueOnce({ ...MOCK_CREATED, expiresAt: null });
    vi.mocked(copyText).mockResolvedValueOnce(false);

    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <SessionShareModal open sessionId="sess-100" onClose={vi.fn()} />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('该会话暂未创建过分享链接')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('永不过期'));
    fireEvent.click(screen.getByTestId('session-share-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('session-share-created-card')).toBeTruthy();
    });
    expect(client.post).toHaveBeenCalledWith(
      '/agent/sessions/sess-100/shares',
      {
        includeToolOutputs: true,
        visibility: 'authenticated_team',
      },
      undefined,
    );

    fireEvent.click(screen.getByTestId('session-share-copy-btn'));
    await waitFor(() => {
      expect(message.error).toHaveBeenCalledWith('复制失败，请手动选中链接进行复制');
    });
    expect(screen.queryByText('已复制链接')).toBeNull();
  });

  it('点击历史项 Popconfirm 一键吊销后调用 DELETE 并就地更新为已吊销', async () => {
    vi.mocked(client.get).mockResolvedValueOnce({ items: [MOCK_SHARES[0]] });
    vi.mocked(client.delete).mockResolvedValueOnce({ revoked: true });

    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <SessionShareModal open sessionId="sess-100" onClose={vi.fn()} />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-share-revoke-btn-share-active-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('session-share-revoke-btn-share-active-1'));
    await waitFor(() => {
      expect(screen.getByText('确认吊销此分享链接？')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '确认吊销' }));

    await waitFor(() => {
      expect(client.delete).toHaveBeenCalledWith('/agent/sessions/shares/share-active-1', undefined);
      expect(screen.getByText('已吊销')).toBeTruthy();
    });
  });

  it('切换到英文语言时弹窗全量英文渲染', async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    vi.mocked(client.get).mockResolvedValueOnce({ items: [] });

    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <SessionShareModal open sessionId="sess-100" onClose={vi.fn()} />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Share Read-Only Session Snapshot')).toBeTruthy();
    });
    expect(screen.getByText('Generate Share Link')).toBeTruthy();
    expect(screen.getByText('Never')).toBeTruthy();
  });
});

describe('SharedSessionViewPage 只读快照视图', () => {
  function renderRoute(path: string, dark = false) {
    return render(
      <ConfigProvider
        theme={{
          algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
          token: { motion: false },
        }}
      >
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/shared-sessions/:token" element={<SharedSessionViewPage />} />
          </Routes>
        </MemoryRouter>
      </ConfigProvider>,
    );
  }

  it('按路由 :token 加载快照，渲染安全横幅、SHA-256 绿标、时间线 Markdown、可折叠工具与交付物并支持导出 Markdown', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(MOCK_SHARED_DETAIL);

    renderRoute('/shared-sessions/tok_live_999', true);

    await waitFor(() => {
      expect(screen.getByTestId('shared-session-view-page')).toBeTruthy();
    });

    expect(client.get).toHaveBeenCalledWith('/agent/shared-sessions/tok_live_999', {
      signal: expect.any(AbortSignal),
      skipGlobalToast: true,
    });

    expect(screen.getByText('已自动脱敏的不可变只读快照')).toBeTruthy();
    expect(screen.getByTestId('shared-session-integrity-badge').textContent).toContain(
      'SHA-256 完整性已校验',
    );
    expect(screen.getByTestId('shared-session-view-count').textContent).toContain('7 次浏览');
    expect(screen.getByText('核心支付故障排查会话')).toBeTruthy();
    expect(screen.getByText('SRE 值班专家')).toBeTruthy();
    expect(screen.getByText('供架构委员会只读复盘')).toBeTruthy();

    // MarkdownView 渲染对话内容
    expect(screen.getByText('根因结论')).toBeTruthy();
    expect(screen.getByText('支付回调超时')).toBeTruthy();

    // 可折叠工具调用摘要默认收起，点击展开后显示脱敏摘要
    expect(screen.getByText('query_prometheus_metrics')).toBeTruthy();
    fireEvent.click(screen.getByTestId('shared-session-toggle-tools-btn'));
    await waitFor(() => {
      expect(screen.getByText(/P99 延迟从 120ms 飙升至 4800ms/)).toBeTruthy();
    });

    // 交付物清单卡片
    expect(screen.getByText('故障复盘报告')).toBeTruthy();
    expect(screen.getByText('reports/payment-timeout-postmortem.md')).toBeTruthy();

    // 一键导出 Markdown
    fireEvent.click(screen.getByTestId('shared-export-markdown-btn'));
    expect(downloadBlobSafely).toHaveBeenCalledWith(
      expect.stringContaining('# 核心支付故障排查会话'),
      'shared-session-sess-100.md',
      'text/markdown; charset=utf-8',
    );
    expect(message.success).toHaveBeenCalled();
  });

  it('优雅处理过期（410）、已吊销（410）、通用 410 与 404 错误态', async () => {
    vi.mocked(client.get).mockRejectedValueOnce({
      __status: 410,
      errorCode: 'AGENT_SESSION_SHARE_EXPIRED',
      message: 'Share link expired',
    });
    const first = renderRoute('/shared-sessions/tok_expired');
    await waitFor(() => {
      expect(screen.getByTestId('shared-session-error-expired')).toBeTruthy();
    });
    expect(screen.getByText('分享链接已过期')).toBeTruthy();
    first.unmount();

    vi.mocked(client.get).mockRejectedValueOnce({
      __status: 410,
      errorCode: 'AGENT_SESSION_SHARE_REVOKED',
    });
    const second = renderRoute('/shared-sessions/tok_revoked');
    await waitFor(() => {
      expect(screen.getByTestId('shared-session-error-revoked')).toBeTruthy();
    });
    expect(screen.getByText('分享链接已被吊销')).toBeTruthy();
    second.unmount();

    vi.mocked(client.get).mockRejectedValueOnce({ __status: 410 });
    const third = renderRoute('/shared-sessions/tok_gone');
    await waitFor(() => {
      expect(screen.getByTestId('shared-session-error-gone')).toBeTruthy();
    });
    expect(screen.getByText('分享链接已过期或已被吊销')).toBeTruthy();
    third.unmount();

    vi.mocked(client.get).mockRejectedValueOnce({ __status: 404, message: 'Not Found' });
    renderRoute('/shared-sessions/tok_missing');
    await waitFor(() => {
      expect(screen.getByTestId('shared-session-error-not_found')).toBeTruthy();
    });
    expect(screen.getByText('未找到该分享快照')).toBeTruthy();
  });

  it('完整渲染后端真实冻结嵌套快照（snapshot.session / snapshot.employee / step.toolCalls / deliverable.display）', async () => {
    vi.mocked(client.get).mockResolvedValueOnce({
      id: 'share-real-1',
      sessionId: 'sess-real-1',
      tokenPrefix: 'acfsh_99aa11',
      title: '支付网关巡检只读快照',
      note: '周会评审用',
      visibility: 'authenticated_team',
      status: 'active',
      viewCount: 3,
      lastViewedAt: '2026-12-26T19:00:00.000Z',
      expiresAt: '2027-01-01T00:00:00.000Z',
      createdAt: '2026-12-26T12:00:00.000Z',
      snapshotSha256: 'deadbeef'.repeat(8),
      integrityVerified: true,
      snapshot: {
        schemaVersion: 1,
        includeToolOutputs: true,
        session: { id: 'sess-real-1', title: '支付网关巡检' },
        employee: { employeeId: 'emp-1', employeeName: '网关值守助手' },
        steps: [
          {
            id: 'st-1',
            seq: 1,
            role: 'assistant',
            content: '已完成巡检，发现 1 条慢查询告警。',
            toolCalls: [
              {
                id: 'tc-1',
                toolName: 'check_gateway_health',
                status: 'ok',
                durationMs: 145,
                outputIncluded: true,
                argsText: '{"region":"cn-east"}',
                outputText: 'status=degraded, slowQueries=1',
              },
            ],
          },
        ],
        orphanToolCalls: [],
        deliverables: [
          {
            turnSeq: 1,
            path: 'docs/gateway-audit.md',
            display: '网关巡检报告',
            source: 'declared',
            added: 42,
            deleted: 3,
            binary: false,
          },
        ],
      },
    });

    renderRoute('/shared-sessions/acfsh_real_token');
    await waitFor(() => {
      expect(screen.getByTestId('shared-session-view-page')).toBeTruthy();
    });
    expect(screen.getByText('网关值守助手')).toBeTruthy();
    expect(screen.getByText('check_gateway_health')).toBeTruthy();
    expect(screen.getByText('网关巡检报告')).toBeTruthy();
    expect(screen.getByText('+42')).toBeTruthy();
    expect(screen.getByText('-3')).toBeTruthy();

    fireEvent.click(screen.getByTestId('shared-session-toggle-tools-btn'));
    await waitFor(() => {
      expect(screen.getByText(/status=degraded, slowQueries=1/)).toBeTruthy();
    });
  });

  it('校验未通过时明确告警且支持英文界面完整切换', async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    vi.mocked(client.get).mockResolvedValueOnce({
      ...MOCK_SHARED_DETAIL,
      integrityVerified: false,
      expiresAt: null,
    });

    renderRoute('/shared-sessions/tok_tampered');
    await waitFor(() => {
      expect(screen.getByTestId('shared-session-view-page')).toBeTruthy();
    });

    expect(screen.getByText('Auto-Redacted Immutable Read-Only Snapshot')).toBeTruthy();
    expect(screen.getByTestId('shared-session-integrity-badge').textContent).toContain(
      'SHA-256 Integrity Check Failed',
    );
    expect(screen.getByText('Never expires')).toBeTruthy();
    expect(screen.getByText('Export Markdown')).toBeTruthy();
  });

  it('源码守卫：新增文件不含 transition: all 与裸 navigator.clipboard.writeText', () => {
    const files = [
      resolve(__dirname, '../api/sessionShares.ts'),
      resolve(__dirname, '../components/workbench/SessionShareModal.tsx'),
      resolve(__dirname, '../pages/shared-session/SharedSessionViewPage.tsx'),
    ];
    for (const file of files) {
      const content = readFileSync(file, 'utf-8');
      expect(content).not.toMatch(/transition\s*:\s*['"`]?all\b/i);
      expect(content).not.toMatch(/navigator\.clipboard\.writeText/);
    }
  });
});
