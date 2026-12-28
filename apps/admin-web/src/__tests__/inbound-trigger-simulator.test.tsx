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
  normalizeSamplePayloadsResponse,
  type InboundSamplePayloadPreset,
  type InboundTriggerSimulateResponse,
} from '../api/inboundSimulator';
import type { InboundTriggerView } from '../api/inboundTriggers';
import { InboundTriggerSimulatorDrawer } from '../pages/inbound-triggers/InboundTriggerSimulatorDrawer';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
  },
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
  id: 'trig-uuid-001',
  projectId: null,
  name: 'GitHub PR Auto Review',
  sourceType: 'github',
  secretMasked: 'acfit_****9a2f',
  ingestPath: '/api/inbound-triggers/trig-uuid-001/ingest',
  matchRules: [
    { path: 'action', op: 'eq', value: 'opened' },
    { path: 'pull_request.number', op: 'exists' },
  ],
  dedupKeyPath: 'pull_request.html_url',
  coalesceWindowSec: 120,
  targetKind: 'employee',
  targetId: 'emp-uuid-888',
  sessionStrategy: 'reuse_active_steer',
  promptTemplate:
    'Review PR #{{payload.pull_request.number}} ({{payload.pull_request.title}})',
  enabled: true,
  createdBy: 1,
  createdAt: '2026-12-26T00:00:00Z',
  updatedAt: '2026-12-26T00:00:00Z',
};

const SERVER_SAMPLE_PRESETS: InboundSamplePayloadPreset[] = [
  {
    key: 'github',
    sourceType: 'github',
    label: 'GitHub Push / PR',
    description: 'Server GitHub PR sample',
    headers: {
      'X-GitHub-Event': 'pull_request',
      'X-GitHub-Delivery': 'srv-gh-deliv-1',
    },
    payload: {
      action: 'opened',
      pull_request: {
        number: 777,
        title: 'feat: server sample PR',
        html_url: 'https://github.com/acme/core/pull/777',
      },
    },
  },
  {
    key: 'gitlab',
    sourceType: 'gitlab',
    label: 'GitLab Pipeline',
    description: 'Server GitLab pipeline sample',
    headers: {
      'X-Gitlab-Event': 'Pipeline Hook',
      'X-Gitlab-Token': 'gl-token-sample',
    },
    payload: {
      object_kind: 'pipeline',
      object_attributes: { id: 501, ref: 'release/v2', status: 'failed' },
    },
  },
  {
    key: 'alertmanager',
    sourceType: 'alertmanager',
    label: 'Alertmanager Firing',
    description: 'Server Alertmanager firing sample',
    headers: {
      Authorization: 'Bearer am-secret-sample',
    },
    payload: {
      status: 'firing',
      groupKey: 'alert-high-cpu',
      commonLabels: { alertname: 'HighCPU', severity: 'critical' },
    },
  },
  {
    key: 'hmac_generic',
    sourceType: 'hmac_generic',
    label: 'Custom HMAC',
    description: 'Server Custom HMAC sample',
    headers: {
      'X-ACF-Signature': 'sha256=deadbeef',
      'X-ACF-Delivery-ID': 'hmac-deliv-9',
    },
    payload: {
      event: 'release.rollback',
      service: 'billing-worker',
    },
  },
];

const DISPATCH_RESPONSE: InboundTriggerSimulateResponse = {
  trigger: {
    id: MOCK_TRIGGER.id,
    name: MOCK_TRIGGER.name,
    sourceType: MOCK_TRIGGER.sourceType,
    targetKind: MOCK_TRIGGER.targetKind,
    targetId: MOCK_TRIGGER.targetId,
    sessionStrategy: MOCK_TRIGGER.sessionStrategy,
    coalesceWindowSec: MOCK_TRIGGER.coalesceWindowSec,
    dedupKeyPath: MOCK_TRIGGER.dedupKeyPath,
    enabled: true,
  },
  wouldDispatch: true,
  stages: [
    {
      stage: 'signature',
      status: 'skipped',
      detail: 'Signature verification skipped by simulator option.',
    },
    {
      stage: 'match_rules',
      status: 'pass',
      detail: { matched: 2, total: 2 },
    },
    {
      stage: 'dedupe',
      status: 'pass',
      detail: 'Extracted dedupe key from pull_request.html_url',
    },
    {
      stage: 'coalesce',
      status: 'pass',
      detail: 'No active session found within 120s coalesce window.',
    },
    {
      stage: 'prompt_render',
      status: 'pass',
      detail: 'Rendered 45 characters successfully.',
    },
  ],
  renderedPrompt: 'Review PR #777 (feat: server sample PR)',
  computedDedupeKey: 'https://github.com/acme/core/pull/777',
  coalesceConflict: { matched: false, activeSessionId: null },
  sideEffects: { sessionCreated: false, databaseMutations: 0 },
};

const BLOCKED_RESPONSE: InboundTriggerSimulateResponse = {
  trigger: {
    id: MOCK_TRIGGER.id,
    name: MOCK_TRIGGER.name,
    sourceType: MOCK_TRIGGER.sourceType,
  },
  wouldDispatch: false,
  stages: [
    {
      stage: 'signature',
      status: 'skipped',
      detail: 'Skipped by simulator flag.',
    },
    {
      stage: 'match_rules',
      status: 'fail',
      detail: 'Rule action == opened did not match actual value "closed".',
    },
    {
      stage: 'dedupe',
      status: 'skipped',
      detail: 'Skipped after rule filter block.',
    },
    {
      stage: 'coalesce',
      status: 'skipped',
      detail: 'Skipped after rule filter block.',
    },
    {
      stage: 'prompt_render',
      status: 'skipped',
      detail: 'Skipped after rule filter block.',
    },
  ],
  renderedPrompt: undefined,
  computedDedupeKey: null,
  coalesceConflict: null,
  sideEffects: { sessionCreated: false, databaseMutations: 0 },
};

const COALESCE_RESPONSE: InboundTriggerSimulateResponse = {
  trigger: {
    id: MOCK_TRIGGER.id,
    name: MOCK_TRIGGER.name,
    sourceType: MOCK_TRIGGER.sourceType,
    sessionStrategy: 'reuse_active_steer',
    coalesceWindowSec: 120,
  },
  wouldDispatch: false,
  stages: [
    {
      stage: 'signature',
      status: 'skipped',
      detail: 'Skipped by simulator flag.',
    },
    {
      stage: 'match_rules',
      status: 'pass',
      detail: 'Matched 2/2 rules.',
    },
    {
      stage: 'dedupe',
      status: 'pass',
      detail: 'Computed dedupe key.',
    },
    {
      stage: 'coalesce',
      status: 'warn',
      detail: 'Active session sess-live-9001 matched within 120s window.',
    },
    {
      stage: 'prompt_render',
      status: 'pass',
      detail: 'Steer prompt ready.',
    },
  ],
  renderedPrompt: 'Steer active session for PR #777',
  computedDedupeKey: 'https://github.com/acme/core/pull/777',
  coalesceConflict: {
    matched: true,
    activeSessionId: 'sess-live-9001',
  },
  sideEffects: { sessionCreated: false, databaseMutations: 0 },
};

function renderDrawer(
  overrides: Partial<React.ComponentProps<typeof InboundTriggerSimulatorDrawer>> = {},
) {
  const onClose = overrides.onClose ?? vi.fn();
  const onOpenSession = overrides.onOpenSession ?? vi.fn();
  const utils = render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <InboundTriggerSimulatorDrawer
        trigger={MOCK_TRIGGER}
        open={true}
        onClose={onClose}
        onOpenSession={onOpenSession}
        {...overrides}
      />
    </ConfigProvider>,
  );
  return { ...utils, onClose, onOpenSession };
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
  vi.mocked(client.get).mockReset().mockResolvedValue({
    samples: SERVER_SAMPLE_PRESETS,
  });
  vi.mocked(client.post).mockReset().mockResolvedValue(DISPATCH_RESPONSE);
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
  vi.mocked(message.success).mockReset();
  vi.mocked(message.error).mockReset();
});

afterEach(() => {
  cleanup();
});

describe('inboundSimulator API 响应归一化', () => {
  it('支持数组、包装对象和按 sourceType 键映射三种 sample-payloads 响应形态', () => {
    const fromArray = normalizeSamplePayloadsResponse(SERVER_SAMPLE_PRESETS);
    expect(fromArray).toHaveLength(4);
    expect(fromArray[0]?.sourceType).toBe('github');

    const fromWrapped = normalizeSamplePayloadsResponse({
      items: SERVER_SAMPLE_PRESETS,
    });
    expect(fromWrapped.map((p) => p.sourceType)).toEqual([
      'github',
      'gitlab',
      'alertmanager',
      'hmac_generic',
    ]);

    const fromMap = normalizeSamplePayloadsResponse({
      github: {
        label: 'GitHub Push',
        headers: { 'X-GitHub-Event': 'push' },
        payload: { ref: 'refs/heads/main' },
      },
      hmac: {
        payload: { event: 'custom.ping' },
      },
    });
    expect(fromMap).toHaveLength(2);
    expect(fromMap[0]).toMatchObject({
      key: 'github',
      sourceType: 'github',
      label: 'GitHub Push',
      headers: { 'X-GitHub-Event': 'push' },
      payload: { ref: 'refs/heads/main' },
    });
    expect(fromMap[1]).toMatchObject({
      key: 'hmac',
      sourceType: 'hmac_generic',
      payload: { event: 'custom.ping' },
    });
  });
});

describe('InboundTriggerSimulatorDrawer', () => {
  it('展示零副作用安全标识、拉取 4 类服务端预设并支持一键加载 payload 与 headers', async () => {
    renderDrawer();

    expect(
      screen.getByTestId('simulator-zero-side-effects-banner'),
    ).toBeTruthy();
    expect(screen.getByText(/零副作用安全演练沙箱/)).toBeTruthy();

    await waitFor(() => {
      expect(client.get).toHaveBeenCalledWith(
        '/inbound-triggers/sample-payloads',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    // 打开时自动按 trigger.sourceType(github) 刷新为服务端样例
    await waitFor(() => {
      const textarea = screen.getByTestId(
        'simulator-payload-input',
      ) as HTMLTextAreaElement;
      expect(textarea.value).toContain('feat: server sample PR');
    });

    // 一键切换至 GitLab Pipeline 样例，校验 payload 与 headers 同步更新
    fireEvent.click(screen.getByTestId('simulator-preset-gitlab'));
    const textarea = screen.getByTestId(
      'simulator-payload-input',
    ) as HTMLTextAreaElement;
    expect(textarea.value).toContain('release/v2');
    expect(
      (screen.getByTestId('simulator-header-key-0') as HTMLInputElement).value,
    ).toBe('X-Gitlab-Event');
    expect(
      (screen.getByTestId('simulator-header-value-0') as HTMLInputElement)
        .value,
    ).toBe('Pipeline Hook');

    // 4 类预设按钮齐全
    expect(screen.getByTestId('simulator-preset-github')).toBeTruthy();
    expect(screen.getByTestId('simulator-preset-gitlab')).toBeTruthy();
    expect(screen.getByTestId('simulator-preset-alertmanager')).toBeTruthy();
    expect(screen.getByTestId('simulator-preset-hmac_generic')).toBeTruthy();
  });

  it('实时校验 JSON 语法，非对象或非法 JSON 阻止演练；合法 JSON 支持一键格式化', async () => {
    renderDrawer();

    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(1));

    const textarea = screen.getByTestId(
      'simulator-payload-input',
    ) as HTMLTextAreaElement;
    const runBtn = screen.getByTestId(
      'simulator-run-btn',
    ) as HTMLButtonElement;
    const formatBtn = screen.getByTestId(
      'simulator-format-json-btn',
    ) as HTMLButtonElement;

    // 非法 JSON 语法
    fireEvent.change(textarea, { target: { value: '{ invalid json' } });
    expect(screen.getByTestId('simulator-json-status-invalid')).toBeTruthy();
    expect(screen.getByTestId('simulator-json-error-alert')).toBeTruthy();
    expect(runBtn.disabled).toBe(true);
    expect(formatBtn.disabled).toBe(true);

    // JSON 数组（非对象）同样拦截
    fireEvent.change(textarea, { target: { value: '[1, 2, 3]' } });
    expect(screen.getByTestId('simulator-json-status-invalid')).toBeTruthy();
    expect(runBtn.disabled).toBe(true);

    // 合法压缩 JSON → 恢复有效并可格式化
    fireEvent.change(textarea, {
      target: { value: '{"action":"opened","pull_request":{"number":9}}' },
    });
    expect(screen.getByTestId('simulator-json-status-valid')).toBeTruthy();
    expect(runBtn.disabled).toBe(false);
    expect(formatBtn.disabled).toBe(false);

    fireEvent.click(formatBtn);
    expect(textarea.value).toBe(
      JSON.stringify(
        { action: 'opened', pull_request: { number: 9 } },
        null,
        2,
      ),
    );
    expect(message.success).toHaveBeenCalledWith('JSON 已格式化');
  });

  it('支持编辑 Headers 键值与跳过签名校验开关，并展示「会触发派发」结论卡、5 阶段展开与一键复制', async () => {
    renderDrawer();

    await waitFor(() => {
      const textarea = screen.getByTestId(
        'simulator-payload-input',
      ) as HTMLTextAreaElement;
      expect(textarea.value).toContain('feat: server sample PR');
    });

    // 新增一条自定义 Header
    fireEvent.click(screen.getByTestId('simulator-add-header-btn'));
    fireEvent.change(screen.getByTestId('simulator-header-key-2'), {
      target: { value: 'X-Custom-Env' },
    });
    fireEvent.change(screen.getByTestId('simulator-header-value-2'), {
      target: { value: 'staging' },
    });

    // 关闭「跳过签名校验」开关（测试 skipSignatureCheck: false 透传）
    fireEvent.click(screen.getByTestId('simulator-skip-signature-switch'));

    // 点击模拟演练
    fireEvent.click(screen.getByTestId('simulator-run-btn'));

    await waitFor(() => {
      expect(client.post).toHaveBeenCalledWith(
        '/inbound-triggers/trig-uuid-001/simulate',
        {
          payload: SERVER_SAMPLE_PRESETS[0].payload,
          headers: {
            'X-GitHub-Event': 'pull_request',
            'X-GitHub-Delivery': 'srv-gh-deliv-1',
            'X-Custom-Env': 'staging',
          },
          skipSignatureCheck: false,
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    // 结论卡：会触发派发
    const verdict = await screen.findByTestId('simulator-verdict-card');
    expect(verdict.getAttribute('data-verdict')).toBe('dispatch');
    expect(verdict.textContent).toContain('会触发派发');
    expect(verdict.textContent).toContain('sessionCreated: false');
    expect(verdict.textContent).toContain('databaseMutations: 0');

    // 5 阶段流水线步骤条：逐项展开与一键全部展开/收起
    expect(screen.getByTestId('simulator-stages-card')).toBeTruthy();
    expect(screen.queryByTestId('simulator-stage-detail-1')).toBeNull();
    fireEvent.click(screen.getByTestId('simulator-stage-toggle-1'));
    expect(screen.getByTestId('simulator-stage-detail-1').textContent).toContain(
      '"matched": 2',
    );

    fireEvent.click(screen.getByTestId('simulator-toggle-all-stages-btn'));
    expect(screen.getByTestId('simulator-stage-detail-4').textContent).toContain(
      'Rendered 45 characters successfully.',
    );

    // Dedupe Key 与渲染后提示词展示 + 一键复制
    expect(
      screen.getByTestId('simulator-dedupe-key-value').textContent,
    ).toBe('https://github.com/acme/core/pull/777');
    expect(
      screen.getByTestId('simulator-rendered-prompt-preview').textContent,
    ).toBe('Review PR #777 (feat: server sample PR)');

    fireEvent.click(screen.getByTestId('simulator-copy-dedupe-btn'));
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith(
        'https://github.com/acme/core/pull/777',
      );
    });

    fireEvent.click(screen.getByTestId('simulator-copy-prompt-btn'));
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith(
        'Review PR #777 (feat: server sample PR)',
      );
    });
  });

  it('当事件被过滤拦截时展示「被过滤拦截」结论卡并自动展开失败阶段详情', async () => {
    vi.mocked(client.post).mockResolvedValueOnce(BLOCKED_RESPONSE);
    renderDrawer();

    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('simulator-run-btn'));

    const verdict = await screen.findByTestId('simulator-verdict-card');
    expect(verdict.getAttribute('data-verdict')).toBe('blocked');
    expect(verdict.textContent).toContain('被过滤拦截');

    // fail 阶段自动展开
    expect(screen.getByTestId('simulator-stage-detail-1').textContent).toContain(
      'did not match actual value "closed"',
    );
  });

  it('当命中活跃会话合并冲突时展示「将合并至现有活跃会话」结论卡并支持打开目标会话', async () => {
    vi.mocked(client.post).mockResolvedValueOnce(COALESCE_RESPONSE);
    const { onOpenSession } = renderDrawer();

    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('simulator-run-btn'));

    const verdict = await screen.findByTestId('simulator-verdict-card');
    expect(verdict.getAttribute('data-verdict')).toBe('coalesce');
    expect(verdict.textContent).toContain('将合并至现有活跃会话');
    expect(
      screen.getByTestId('simulator-coalesce-session-id').textContent,
    ).toBe('sess-live-9001');

    // warn 阶段自动展开
    expect(screen.getByTestId('simulator-stage-detail-3').textContent).toContain(
      'sess-live-9001',
    );

    fireEvent.click(screen.getByRole('button', { name: /打开会话/ }));
    expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('sess-live-9001');
  });

  it('兼容真实后端五阶段 DTO（enabled_check..prompt_render 与 hasConflict/conflictKind/remainingWindowSec）', async () => {
    vi.mocked(client.post).mockResolvedValueOnce({
      trigger: {
        id: MOCK_TRIGGER.id,
        name: MOCK_TRIGGER.name,
        sourceType: MOCK_TRIGGER.sourceType,
        enabled: true,
        targetEmployeeId: MOCK_TRIGGER.targetId,
        targetKind: 'employee',
        targetId: MOCK_TRIGGER.targetId,
        sessionStrategy: 'reuse_active_steer',
        coalesceWindowSec: 120,
      },
      wouldDispatch: false,
      stages: [
        { stage: 'enabled_check', status: 'pass', detail: '触发器处于启用状态' },
        { stage: 'signature_check', status: 'skipped', detail: '已跳过签名校验' },
        { stage: 'filter_match', status: 'pass', detail: '全部 2 条过滤规则匹配通过' },
        {
          stage: 'dedupe_coalesce_preview',
          status: 'warn',
          detail: '命中 120s 风暴合并窗口（剩余约 45s）',
        },
        { stage: 'prompt_render', status: 'pass', detail: '提示词渲染成功' },
      ],
      renderedPrompt: 'Review PR #777',
      computedDedupeKey: 'https://github.com/acme/core/pull/777',
      coalesceConflict: {
        hasConflict: true,
        conflictKind: 'coalesce_window',
        matchedDeliveryRecordId: 'deliv-100',
        activeSessionId: 'sess-window-42',
        matchedReceivedAt: '2026-12-26T00:00:00Z',
        windowSec: 120,
        remainingWindowSec: 45,
      },
      sideEffects: { sessionCreated: false, databaseMutations: 0 },
    });

    renderDrawer();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('simulator-run-btn'));

    const verdict = await screen.findByTestId('simulator-verdict-card');
    expect(verdict.getAttribute('data-verdict')).toBe('coalesce');
    expect(verdict.textContent).toContain('将合并至现有活跃会话');
    expect(verdict.textContent).toContain('合并窗口剩余约 45 秒');
    expect(
      screen.getByTestId('simulator-coalesce-session-id').textContent,
    ).toBe('sess-window-42');
    expect(screen.getByText('1. 触发器启用状态检查')).toBeTruthy();
    expect(screen.getByText('4. 去重与风暴合并预览')).toBeTruthy();
  });

  it('兼容服务端 4 类 7 组 { items, bySourceType } 样例格式与 active_session_steer 复用判定', async () => {
    vi.mocked(client.get).mockResolvedValueOnce({
      items: [
        {
          id: 'github_push',
          sourceType: 'github',
          eventKey: 'push',
          label: 'GitHub Push (main)',
          description: 'GitHub push',
          signatureHeader: 'x-hub-signature-256 (sha256=<HMAC>)',
          headers: { 'x-github-event': 'push' },
          payload: { ref: 'refs/heads/main' },
        },
        {
          id: 'github_pull_request',
          sourceType: 'github',
          eventKey: 'pull_request',
          label: 'GitHub Pull Request (opened)',
          description: 'GitHub PR',
          signatureHeader: 'x-hub-signature-256 (sha256=<HMAC>)',
          headers: { 'x-github-event': 'pull_request' },
          payload: { action: 'opened', pull_request: { number: 88 } },
        },
        {
          id: 'gitlab_pipeline',
          sourceType: 'gitlab',
          eventKey: 'pipeline',
          label: 'GitLab Pipeline',
          description: 'GitLab CI',
          signatureHeader: 'x-gitlab-token',
          headers: { 'x-gitlab-event': 'Pipeline Hook' },
          payload: { object_kind: 'pipeline' },
        },
        {
          id: 'alertmanager_firing',
          sourceType: 'alertmanager',
          eventKey: 'firing',
          label: 'Alertmanager Firing',
          description: 'Alert firing',
          signatureHeader: 'Authorization: Bearer <secret>',
          headers: { authorization: 'Bearer test' },
          payload: { status: 'firing' },
        },
        {
          id: 'hmac_generic',
          sourceType: 'hmac_generic',
          eventKey: 'deployment.failed',
          label: 'Custom HMAC',
          description: 'Generic HMAC',
          signatureHeader: 'x-acf-signature',
          headers: { 'x-acf-signature': 'sha256=test' },
          payload: { event: 'deployment.failed' },
        },
      ],
      bySourceType: {},
    });

    vi.mocked(client.post).mockResolvedValueOnce({
      trigger: {
        id: MOCK_TRIGGER.id,
        name: MOCK_TRIGGER.name,
        sourceType: MOCK_TRIGGER.sourceType,
        enabled: true,
        sessionStrategy: 'reuse_active_steer',
        coalesceWindowSec: 120,
      },
      wouldDispatch: true,
      stages: [
        { stage: 'enabled_check', status: 'pass', detail: '已启用' },
        { stage: 'signature_check', status: 'skipped', detail: '已跳过' },
        { stage: 'filter_match', status: 'pass', detail: '匹配通过' },
        {
          stage: 'dedupe_coalesce_preview',
          status: 'pass',
          detail: '将复用活跃会话 sess-steer-7',
        },
        { stage: 'prompt_render', status: 'pass', detail: '渲染完成' },
      ],
      renderedPrompt: 'Steer prompt for PR #88',
      computedDedupeKey: 'pr-88',
      coalesceConflict: {
        hasConflict: false,
        conflictKind: 'active_session_steer',
        matchedDeliveryRecordId: 'deliv-88',
        activeSessionId: 'sess-steer-7',
        matchedReceivedAt: '2026-12-26T00:00:00Z',
        windowSec: 120,
        remainingWindowSec: null,
      },
      sideEffects: { sessionCreated: false, databaseMutations: 0 },
    });

    renderDrawer();
    await waitFor(() => {
      expect(screen.getByTestId('simulator-preset-github_pull_request')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('simulator-preset-github_pull_request'));
    expect(
      (screen.getByTestId('simulator-payload-input') as HTMLTextAreaElement)
        .value,
    ).toContain('"number": 88');

    fireEvent.click(screen.getByTestId('simulator-run-btn'));
    const verdict = await screen.findByTestId('simulator-verdict-card');
    expect(verdict.getAttribute('data-verdict')).toBe('coalesce');
    expect(
      screen.getByTestId('simulator-coalesce-session-id').textContent,
    ).toBe('sess-steer-7');
  });

  it('服务端样例拉取失败时优雅回落至内置样例，且模拟失败时展示可重试错误提示', async () => {
    vi.mocked(client.get).mockRejectedValueOnce(new Error('Network down'));
    vi.mocked(client.post).mockRejectedValueOnce(new Error('503 Service Unavailable'));

    renderDrawer();

    await waitFor(() => {
      expect(screen.getByText(/内置 4 类标准样例/)).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('simulator-run-btn'));

    const errAlert = await screen.findByTestId('simulator-error-alert');
    expect(errAlert.textContent).toContain('503 Service Unavailable');
  });

  it('英文界面下完整切换为英文文案，且源码不包含 transition: all', async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });

    renderDrawer();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(1));

    expect(screen.getByText('Inbound Trigger Offline Simulator')).toBeTruthy();
    expect(screen.getByText('Zero-Side-Effect Dry-Run Sandbox')).toBeTruthy();
    expect(screen.getByTestId('simulator-run-btn').textContent).toContain(
      'Run Simulation',
    );
    expect(
      screen.getByTestId('simulator-format-json-btn').textContent,
    ).toContain('Format JSON');

    fireEvent.click(screen.getByTestId('simulator-run-btn'));
    const verdict = await screen.findByTestId('simulator-verdict-card');
    expect(verdict.textContent).toContain('Would Dispatch');

    // 静态守卫：组件源码禁止出现 transition: all
    const drawerSrc = readFileSync(
      resolve(
        __dirname,
        '../pages/inbound-triggers/InboundTriggerSimulatorDrawer.tsx',
      ),
      'utf8',
    );
    expect(drawerSrc).not.toMatch(/transition\s*[:=]\s*['"`]?all\b/i);
  });
});
