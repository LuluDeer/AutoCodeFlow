import { ConfigProvider } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import i18n from '../i18n';
import { client } from '../api/client';
import {
  createSseClient,
  type CreateSseClientOptions,
  type SseClientStatus,
} from '../api/sse-client';
import {
  INBOUND_TRIGGER_LIVE_STREAM_PATH,
  normalizeLiveStreamEvent,
  normalizeReplayResponse,
  parseLiveStreamFrameData,
  replayInboundTriggerDelivery,
  subscribeInboundTriggerLiveStream,
} from '../api/inboundTriggerInspector';
import type { InboundTriggerView } from '../api/inboundTriggers';
import {
  INBOUND_LIVE_INSPECTOR_MAX_EVENTS,
  InboundTriggerLiveInspectorDrawer,
} from '../pages/inbound-triggers/InboundTriggerLiveInspectorDrawer';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
  },
  getApiBaseUrl: vi.fn(() => '/api'),
}));

vi.mock('../api/sse-client', () => ({
  createSseClient: vi.fn(),
}));

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const MOCK_TRIGGER: InboundTriggerView = {
  id: 'trig-uuid-live-001',
  projectId: null,
  name: 'GitHub PR Auto Review',
  sourceType: 'github',
  secretMasked: 'acfit_****9a2f',
  ingestPath: '/api/inbound-triggers/trig-uuid-live-001/ingest',
  matchRules: [{ path: 'action', op: 'eq', value: 'opened' }],
  dedupKeyPath: 'pull_request.html_url',
  coalesceWindowSec: 120,
  targetKind: 'employee',
  targetId: 'emp-uuid-888',
  sessionStrategy: 'reuse_active_steer',
  promptTemplate: 'Review PR #{{payload.pull_request.number}}',
  enabled: true,
  createdBy: 1,
  createdAt: '2026-12-26T00:00:00Z',
  updatedAt: '2026-12-26T00:00:00Z',
};

interface MockSseHandle {
  options: CreateSseClientOptions;
  close: ReturnType<typeof vi.fn>;
  emitStatus: (status: SseClientStatus) => void;
  emitMessage: (data: unknown, namedEvent?: string) => void;
}

const sseHandles: MockSseHandle[] = [];

function latestSseHandle(): MockSseHandle {
  const handle = sseHandles[sseHandles.length - 1];
  if (!handle) {
    throw new Error('Expected at least one createSseClient call');
  }
  return handle;
}

function installSseMock() {
  sseHandles.length = 0;
  vi.mocked(createSseClient).mockImplementation((options) => {
    const close = vi.fn();
    const handle: MockSseHandle = {
      options,
      close,
      emitStatus(status) {
        options.onStatus?.(status);
      },
      emitMessage(data, namedEvent) {
        const serialized = typeof data === 'string' ? data : JSON.stringify(data);
        const evt = { data: serialized } as MessageEvent;
        if (namedEvent && options.events?.[namedEvent]) {
          options.events[namedEvent](evt);
        } else {
          options.onMessage?.(evt);
        }
      },
    };
    sseHandles.push(handle);
    return { close };
  });
}

function makeRawEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'deliv-rec-001',
    deliveryRecordId: 'deliv-rec-001',
    deliveryId: 'gh-deliv-abc-001',
    triggerId: MOCK_TRIGGER.id,
    triggerName: MOCK_TRIGGER.name,
    sourceType: 'github',
    signatureStatus: 'valid',
    eventName: 'pull_request.opened',
    status: 'dispatched',
    dedupKey: 'https://github.com/acme/core/pull/418',
    latencyMs: 28,
    sessionId: 'sess-live-0001-9999',
    steered: false,
    redactedPayload: {
      action: 'opened',
      pull_request: {
        number: 418,
        title: 'fix: harden signature check',
      },
      token: '[REDACTED]',
    },
    headersSummary: {
      'X-GitHub-Event': 'pull_request',
      'X-Hub-Signature-256': 'sha256=***',
    },
    receivedAt: '2026-12-26T10:15:30.250Z',
    ...overrides,
  };
}

function renderDrawer(
  overrides: Partial<
    React.ComponentProps<typeof InboundTriggerLiveInspectorDrawer>
  > = {},
) {
  const onClose = overrides.onClose ?? vi.fn();
  const onOpenSession = overrides.onOpenSession ?? vi.fn();
  const onReplayed = overrides.onReplayed ?? vi.fn();
  const utils = render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <InboundTriggerLiveInspectorDrawer
        open={true}
        onClose={onClose}
        trigger={MOCK_TRIGGER}
        onOpenSession={onOpenSession}
        onReplayed={onReplayed}
        {...overrides}
      />
    </ConfigProvider>,
  );
  return { ...utils, onClose, onOpenSession, onReplayed };
}

beforeAll(() => {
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

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('zh');
  });
  installSseMock();
  vi.mocked(client.post).mockReset().mockResolvedValue({
    newDeliveryId: 'deliv-replay-new-9001',
    originalDeliveryId: 'deliv-rec-001',
    triggerId: MOCK_TRIGGER.id,
    status: 'dispatched',
    sessionId: 'sess-replayed-8888',
  });
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
  vi.mocked(message.success).mockReset();
  vi.mocked(message.error).mockReset();
});

afterEach(() => {
  cleanup();
});

describe('inboundTriggerInspector API 契约与帧归一化', () => {
  it('归一化标准字段与常见别名并静默忽略心跳帧及畸形 JSON', () => {
    const normalized = normalizeLiveStreamEvent({
      id: 'rec-alias-1',
      trigger: { id: 'trig-9', name: 'Alert Router', sourceType: 'alertmanager' },
      signatureValid: false,
      eventType: 'alertmanager.firing',
      status: 'failed',
      dedupeKey: 'alert:HighErrorRate',
      durationMs: 42.6,
      dispatch: { sessionId: 'sess-alias-1', steered: true },
      payloadSummary: { alertname: 'HighErrorRate', secret: '[REDACTED]' },
      error: 'signature mismatch',
    });

    expect(normalized).not.toBeNull();
    expect(normalized).toMatchObject({
      id: 'rec-alias-1',
      deliveryRecordId: 'rec-alias-1',
      triggerId: 'trig-9',
      triggerName: 'Alert Router',
      sourceType: 'alertmanager',
      signatureStatus: 'invalid',
      eventName: 'alertmanager.firing',
      status: 'failed',
      dedupKey: 'alert:HighErrorRate',
      latencyMs: 43,
      sessionId: 'sess-alias-1',
      steered: true,
      errorMessage: 'signature mismatch',
      redactedPayload: { alertname: 'HighErrorRate', secret: '[REDACTED]' },
    });

    expect(parseLiveStreamFrameData('{"type":"heartbeat"}')).toEqual([]);
    expect(parseLiveStreamFrameData('ping')).toEqual([]);
    expect(parseLiveStreamFrameData('{invalid-json')).toEqual([]);

    const batch = parseLiveStreamFrameData(
      JSON.stringify({
        items: [makeRawEvent({ id: 'b-1' }), makeRawEvent({ id: 'b-2' })],
      }),
    );
    expect(batch.map((e) => e.id)).toEqual(['b-1', 'b-2']);
  });

  it('订阅 GET /api/inbound-triggers/live-stream 并消费默认帧与具名事件帧', () => {
    const onEvent = vi.fn();
    const onStatus = vi.fn();

    const sub = subscribeInboundTriggerLiveStream({
      triggerId: 'trig-abc',
      onEvent,
      onStatus,
    });

    expect(createSseClient).toHaveBeenCalledTimes(1);
    const handle = latestSseHandle();
    expect(handle.options.baseUrl).toBe('/api');
    expect(handle.options.path).toBe(INBOUND_TRIGGER_LIVE_STREAM_PATH);
    expect(handle.options.query).toEqual({ triggerId: 'trig-abc' });

    handle.emitStatus('live');
    expect(onStatus).toHaveBeenCalledWith('live');

    handle.emitMessage(makeRawEvent({ id: 'evt-default' }));
    handle.emitMessage(makeRawEvent({ id: 'evt-named' }), 'inbound.delivery');
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onEvent.mock.calls[0]?.[0]?.id).toBe('evt-default');
    expect(onEvent.mock.calls[1]?.[0]?.id).toBe('evt-named');

    sub.close();
    expect(handle.close).toHaveBeenCalledTimes(1);
  });

  it('调用 POST /api/inbound-triggers/:id/deliveries/:deliveryId/replay 并归一化不同响应形态', async () => {
    vi.mocked(client.post).mockResolvedValueOnce({
      delivery: {
        id: 'deliv-nested-777',
        triggerId: 'trig/1',
        status: 'dispatched',
        sessionId: 'sess-nested-1',
      },
    });

    const result = await replayInboundTriggerDelivery('trig/1', 'rec/2');
    expect(client.post).toHaveBeenCalledWith(
      '/inbound-triggers/trig%2F1/deliveries/rec%2F2/replay',
    );
    expect(result).toMatchObject({
      newDeliveryId: 'deliv-nested-777',
      sourceDeliveryId: 'rec/2',
      triggerId: 'trig/1',
      status: 'dispatched',
      sessionId: 'sess-nested-1',
    });

    const controller = new AbortController();
    vi.mocked(client.post).mockResolvedValueOnce({
      newDeliveryId: 'deliv-signal-1',
      status: 'dispatched',
    });
    await replayInboundTriggerDelivery('trig-1', 'rec-2', controller.signal);
    expect(client.post).toHaveBeenLastCalledWith(
      '/inbound-triggers/trig-1/deliveries/rec-2/replay',
      undefined,
      { signal: controller.signal },
    );

    const direct = normalizeReplayResponse(
      { deliveryId: 'deliv-direct-1', status: 'coalesced' },
      't-1',
      'd-0',
    );
    expect(direct.newDeliveryId).toBe('deliv-direct-1');
    expect(direct.status).toBe('coalesced');
  });
});

describe('InboundTriggerLiveInspectorDrawer', () => {
  it('展示实时连接状态指示灯（连接中 / 实时监听中 / 断线重连 / 已暂停）并支持暂停与继续', async () => {
    renderDrawer();

    const statusBadge = screen.getByTestId('live-inspector-connection-status');
    expect(statusBadge.getAttribute('data-status')).toBe('connecting');
    expect(statusBadge.textContent).toContain('连接中');

    act(() => {
      latestSseHandle().emitStatus('live');
    });
    expect(statusBadge.getAttribute('data-status')).toBe('live');
    expect(statusBadge.textContent).toContain('实时监听中');

    act(() => {
      latestSseHandle().emitStatus('reconnecting');
    });
    expect(statusBadge.getAttribute('data-status')).toBe('reconnecting');
    expect(statusBadge.textContent).toContain('断线重连');
    expect(screen.getByTestId('live-inspector-reconnecting-alert')).toBeTruthy();

    // 点击暂停：关闭 SSE 连接，切换为已暂停状态，忽略残留推送
    const firstHandle = latestSseHandle();
    fireEvent.click(screen.getByTestId('live-inspector-pause-btn'));

    expect(firstHandle.close).toHaveBeenCalledTimes(1);
    expect(statusBadge.getAttribute('data-status')).toBe('paused');
    expect(statusBadge.textContent).toContain('已暂停');

    act(() => {
      firstHandle.emitMessage(makeRawEvent({ id: 'ignored-while-paused' }));
    });
    expect(screen.queryByTestId('live-event-card-ignored-while-paused')).toBeNull();

    // 点击继续：重建 SSE 订阅并切回实时监听中
    fireEvent.click(screen.getByTestId('live-inspector-pause-btn'));
    expect(sseHandles).toHaveLength(2);
    expect(statusBadge.getAttribute('data-status')).toBe('connecting');

    act(() => {
      latestSseHandle().emitStatus('live');
    });
    expect(statusBadge.getAttribute('data-status')).toBe('live');
  });

  it('实时渲染事件流卡片关键字段并支持点击目标会话链接与清空', () => {
    const { onOpenSession } = renderDrawer();

    act(() => {
      latestSseHandle().emitStatus('live');
      latestSseHandle().emitMessage(
        makeRawEvent({
          id: 'evt-1',
          sourceType: 'github',
          signatureStatus: 'valid',
          eventName: 'pull_request.opened',
          dedupKey: 'pr:acme/core#418',
          latencyMs: 28,
          sessionId: 'sess-live-0001-9999',
          status: 'dispatched',
        }),
      );
    });

    const card = screen.getByTestId('live-event-card-evt-1');
    expect(card.textContent).toContain('GitHub');
    expect(card.textContent).toContain('验签通过');
    expect(card.textContent).toContain('pull_request.opened');
    expect(card.textContent).toContain('pr:acme/core#418');
    expect(card.textContent).toContain('28 ms');

    fireEvent.click(screen.getByTestId('live-event-session-link-evt-1'));
    expect(onOpenSession).toHaveBeenCalledWith('sess-live-0001-9999');

    // 清空按钮将事件流清空并归零计数
    fireEvent.click(screen.getByTestId('live-inspector-clear-btn'));
    expect(screen.queryByTestId('live-event-card-evt-1')).toBeNull();
    expect(screen.getByTestId('live-inspector-buffer-count').textContent).toBe(
      `0 / ${INBOUND_LIVE_INSPECTOR_MAX_EVENTS}`,
    );
  });

  it('按状态过滤事件（全部 / 已派发 / 合并 / 过滤 / 失败）', () => {
    renderDrawer();

    act(() => {
      latestSseHandle().emitStatus('live');
      latestSseHandle().emitMessage(
        makeRawEvent({ id: 'e-dispatched', status: 'dispatched' }),
      );
      latestSseHandle().emitMessage(
        makeRawEvent({ id: 'e-coalesced', status: 'coalesced' }),
      );
      latestSseHandle().emitMessage(
        makeRawEvent({ id: 'e-filtered', status: 'filtered' }),
      );
      latestSseHandle().emitMessage(
        makeRawEvent({
          id: 'e-failed',
          status: 'failed',
          signatureStatus: 'invalid',
          errorMessage: 'HMAC signature verification failed',
        }),
      );
    });

    expect(screen.getByTestId('live-event-card-e-dispatched')).toBeTruthy();
    expect(screen.getByTestId('live-event-card-e-coalesced')).toBeTruthy();
    expect(screen.getByTestId('live-event-card-e-filtered')).toBeTruthy();
    expect(screen.getByTestId('live-event-card-e-failed')).toBeTruthy();

    fireEvent.click(screen.getByTestId('live-inspector-filter-coalesced'));
    expect(screen.getByTestId('live-event-card-e-coalesced')).toBeTruthy();
    expect(screen.queryByTestId('live-event-card-e-dispatched')).toBeNull();
    expect(screen.queryByTestId('live-event-card-e-failed')).toBeNull();

    fireEvent.click(screen.getByTestId('live-inspector-filter-failed'));
    expect(screen.getByTestId('live-event-card-e-failed')).toBeTruthy();
    expect(screen.queryByTestId('live-event-card-e-coalesced')).toBeNull();

    fireEvent.click(screen.getByTestId('live-inspector-filter-filtered'));
    expect(screen.getByTestId('live-event-card-e-filtered')).toBeTruthy();
    expect(screen.queryByTestId('live-event-card-e-failed')).toBeNull();

    fireEvent.click(screen.getByTestId('live-inspector-filter-all'));
    expect(screen.getByTestId('live-event-card-e-dispatched')).toBeTruthy();
    expect(screen.getByTestId('live-event-card-e-failed')).toBeTruthy();
  });

  it('事件流上限严格保留最新 200 条以防内存增长', () => {
    renderDrawer();

    act(() => {
      latestSseHandle().emitStatus('live');
      for (let i = 1; i <= 215; i += 1) {
        latestSseHandle().emitMessage(
          makeRawEvent({
            id: `evt-${i}`,
            deliveryRecordId: `rec-${i}`,
            eventName: `push.${i}`,
          }),
        );
      }
    });

    expect(screen.getByTestId('live-inspector-buffer-count').textContent).toBe(
      '200 / 200',
    );
    // 最新第 215 条和第 16 条保留，最早第 1~15 条已被裁剪
    expect(screen.getByTestId('live-event-card-evt-215')).toBeTruthy();
    expect(screen.getByTestId('live-event-card-evt-16')).toBeTruthy();
    expect(screen.queryByTestId('live-event-card-evt-15')).toBeNull();
    expect(screen.queryByTestId('live-event-card-evt-1')).toBeNull();
  });

  it('支持展开/收起脱敏 Payload 预览以及 Popconfirm 确认后一键重放并反馈新投递 ID', async () => {
    const { onReplayed } = renderDrawer();

    act(() => {
      latestSseHandle().emitStatus('live');
      latestSseHandle().emitMessage(
        makeRawEvent({
          id: 'evt-replay-1',
          deliveryRecordId: 'deliv-rec-001',
        }),
      );
    });

    // 1. 展开与收起脱敏 Payload 预览
    expect(screen.queryByTestId('live-event-payload-preview-evt-replay-1')).toBeNull();
    fireEvent.click(screen.getByTestId('live-event-payload-toggle-evt-replay-1'));
    const preview = screen.getByTestId('live-event-payload-preview-evt-replay-1');
    expect(preview.textContent).toContain('已脱敏预览');
    expect(preview.textContent).toContain('[REDACTED]');
    expect(preview.textContent).toContain('X-Hub-Signature-256');

    fireEvent.click(screen.getByTestId('live-event-payload-toggle-evt-replay-1'));
    expect(screen.queryByTestId('live-event-payload-preview-evt-replay-1')).toBeNull();

    // 2. 点击一键重放 → Popconfirm 确认 → 调用 /replay → 展示新投递 ID
    fireEvent.click(screen.getByTestId('live-event-replay-btn-evt-replay-1'));
    const confirmBtn = await screen.findByRole('button', { name: /确认重放/ });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(client.post).toHaveBeenCalledWith(
        `/inbound-triggers/${encodeURIComponent(MOCK_TRIGGER.id)}/deliveries/deliv-rec-001/replay`,
      );
    });

    await waitFor(() => {
      expect(message.success).toHaveBeenCalledWith(
        expect.stringContaining('deliv-replay-new-9001'),
      );
    });

    const inlineBanner = await screen.findByTestId(
      'live-event-replay-result-evt-replay-1',
    );
    expect(inlineBanner.textContent).toContain('deliv-replay-new-9001');
    expect(onReplayed).toHaveBeenCalledTimes(1);
  });

  it('重放接口失败时弹出错误提示且不丢失当前事件流', async () => {
    vi.mocked(client.post).mockRejectedValueOnce(new Error('Replay storage unavailable'));
    renderDrawer();

    act(() => {
      latestSseHandle().emitStatus('live');
      latestSseHandle().emitMessage(
        makeRawEvent({
          id: 'evt-replay-err',
          deliveryRecordId: 'deliv-rec-err',
        }),
      );
    });

    fireEvent.click(screen.getByTestId('live-event-replay-btn-evt-replay-err'));
    const confirmBtn = await screen.findByRole('button', { name: /确认重放/ });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(message.error).toHaveBeenCalledWith(
        expect.stringContaining('Replay storage unavailable'),
      );
    });
    expect(screen.getByTestId('live-event-card-evt-replay-err')).toBeTruthy();
  });

  it('切换英文语言包时完整渲染英文双语文案', async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });

    renderDrawer();
    act(() => {
      latestSseHandle().emitStatus('live');
    });

    expect(screen.getByText('Inbound Trigger Live Inspector')).toBeTruthy();
    expect(
      screen.getByTestId('live-inspector-connection-status').textContent,
    ).toContain('Live Listening');
    expect(screen.getByTestId('live-inspector-pause-btn').textContent).toContain(
      'Pause',
    );
    expect(
      screen.getByTestId('live-inspector-filter-dispatched').textContent,
    ).toContain('Dispatched');
  });

  it('静态护栏：零全属性 CSS 过渡、支持 prefers-reduced-motion 且 API 文件遵守 check-web-type-drift', () => {
    const drawerSrc = readFileSync(
      resolve(
        __dirname,
        '../pages/inbound-triggers/InboundTriggerLiveInspectorDrawer.tsx',
      ),
      'utf-8',
    );
    expect(drawerSrc).not.toMatch(/transition\s*:\s*['"`]?all\b/i);
    expect(drawerSrc).toContain('prefers-reduced-motion');
    expect(drawerSrc).toContain('useReducedMotion');

    const apiSrc = readFileSync(
      resolve(__dirname, '../api/inboundTriggerInspector.ts'),
      'utf-8',
    );
    // 遵守 check-web-type-drift：api 文件不得包含顶层 interface / type 声明（仅允许 export type { ... } 重导出）
    expect(apiSrc).not.toMatch(/^(?:export\s+)?(interface|type)\s+[A-Za-z_$][\w$]*/m);
  });
});
