/**
 * Wave 42 · Slice CLI-2 — `acf watch` 聚焦单测：
 * 1. 按键解码（跨 chunk 方向键）与 reducer（光标钳制、a/d 副作用、busy/空队列保护）；
 * 2. 模型归一化（--employee 过滤、排序、年龄/耗时、执行器汇总、错误保留）；
 * 3. 三面板渲染（宽/窄终端不越界、选中行游标、footer 按键栏、approvals-only、错误降级）；
 * 4. 命令注册与路由级执行（--once / --json / 过滤 / 失败降级 / 交互刷新乱序）。
 */
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('chalk', () => {
  const id = (s: unknown) => String(s);
  return {
    default: {
      green: id,
      gray: id,
      red: id,
      yellow: id,
      cyan: id,
      bold: id,
    },
  };
});

vi.mock('../client.js', () => ({
  get: vi.fn(),
  getRaw: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  resetClient: vi.fn(),
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: () => classifyState.value,
  ANALYZE_TIMEOUT_MS: 120_000,
  UPLOAD_TIMEOUT_MS: 300_000,
}));

const classifyState = { value: 'unknown' as string };

import { Command } from 'commander';
import { get, post } from '../client.js';
import { registerWatchCommand } from '../commands/watch.js';
import {
  buildWatchModel,
  clampWatchCursor,
  clearRefreshError,
  createInitialWatchState,
  decodeWatchInput,
  reduceWatchState,
  renderWatchDashboard,
  setWatchStatus,
  toJsonSnapshot,
  type PendingApprovalsResponse,
  type AgentSessionsResponse,
  type ExecutorItem,
  type WatchSnapshot,
} from '../view/watch-dashboard-view.js';

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);

const NOW = Date.parse('2026-12-26T10:00:00.000Z');

const approvalsFixture: PendingApprovalsResponse = {
  items: [
    {
      approvalKey: 'apr-1',
      sessionId: 'sess-1',
      sessionTitle: '销售日报',
      toolName: 'http_request',
      reason: '外发请求',
      createdAt: '2026-12-26T09:58:00.000Z',
      expiresAt: '2027-01-02T09:58:00.000Z',
      preview: 'POST https://example.com',
    },
    {
      approvalKey: 'apr-2',
      sessionId: 'sess-2',
      sessionTitle: null,
      toolName: 'Bash',
      reason: null,
      createdAt: '2026-12-26T09:55:00.000Z',
      expiresAt: '2027-01-02T09:55:00.000Z',
      preview: 'rm -rf /tmp/x',
    },
  ],
  total: 5,
  sessionTotal: 2,
  returned: 2,
  truncated: true,
  degraded: false,
};

const sessionsFixture: AgentSessionsResponse = {
  items: [
    {
      id: 'sess-1',
      kind: 'employee_chat',
      status: 'waiting_input',
      title: '销售日报',
      contextJson: { employeeId: 'emp-aaa11111' },
      createdAt: '2026-12-26T09:50:00.000Z',
      startedAt: '2026-12-26T09:50:00.000Z',
      updatedAt: '2026-12-26T09:59:00.000Z',
    },
    {
      id: 'sess-2',
      kind: 'ops_watch',
      status: 'running',
      title: '夜间巡检',
      contextJson: {},
      createdAt: '2026-12-26T09:40:00.000Z',
      startedAt: '2026-12-26T09:40:00.000Z',
      updatedAt: '2026-12-26T09:59:30.000Z',
    },
    {
      id: 'sess-3',
      kind: 'employee_chat',
      status: 'succeeded',
      title: '周报',
      contextJson: { employeeId: 'emp-bbb22222' },
      createdAt: '2026-12-26T08:00:00.000Z',
      startedAt: '2026-12-26T08:00:00.000Z',
      finishedAt: '2026-12-26T08:05:00.000Z',
      updatedAt: '2026-12-26T08:05:00.000Z',
    },
  ],
  total: 3,
};

const executorsFixture: ExecutorItem[] = [
  {
    id: 'ex-1',
    appName: 'node-a',
    address: 'http://10.0.0.1:4000',
    status: 'online',
    executorVersion: '2.7.0',
    runningTaskCount: 2,
    maxConcurrentTasks: 4,
    lastHeartbeat: '2026-12-26T09:59:55.000Z',
  },
  {
    id: 'ex-2',
    appName: 'node-b',
    address: 'http://10.0.0.2:4000',
    status: 'offline',
    executorVersion: '2.6.5',
    runningTaskCount: 0,
    maxConcurrentTasks: 4,
    lastHeartbeat: '2026-12-26T09:00:00.000Z',
  },
];

function snapshotOf(overrides: Partial<WatchSnapshot> = {}): WatchSnapshot {
  return {
    approvals: approvalsFixture,
    sessions: sessionsFixture,
    executors: executorsFixture,
    errors: {},
    fetchedAt: '2026-12-26T10:00:00.000Z',
    ...overrides,
  };
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
}

function displayWidth(text: string): number {
  let width = 0;
  for (const ch of stripAnsi(text)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x300 && cp <= 0x36f) continue;
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0x1f300 && cp <= 0x1f64f);
    width += wide ? 2 : 1;
  }
  return width;
}

beforeEach(() => {
  vi.clearAllMocks();
  classifyState.value = 'unknown';
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

// ---------------------------------------------------------------------------
// 按键解码与 reducer
// ---------------------------------------------------------------------------

describe('decodeWatchInput', () => {
  it('支持方向键、j/k、a/d/r/q 与 Ctrl-C，忽略未知按键', () => {
    expect(decodeWatchInput('\u001b[A')).toEqual({ keys: ['up'], rest: '' });
    expect(decodeWatchInput('\u001b[B')).toEqual({ keys: ['down'], rest: '' });
    expect(decodeWatchInput('\u001bOA')).toEqual({ keys: ['up'], rest: '' });
    expect(decodeWatchInput('k')).toEqual({ keys: ['up'], rest: '' });
    expect(decodeWatchInput('j')).toEqual({ keys: ['down'], rest: '' });
    expect(decodeWatchInput('a')).toEqual({ keys: ['approve'], rest: '' });
    expect(decodeWatchInput('d')).toEqual({ keys: ['deny'], rest: '' });
    expect(decodeWatchInput('r')).toEqual({ keys: ['refresh'], rest: '' });
    expect(decodeWatchInput('q')).toEqual({ keys: ['quit'], rest: '' });
    expect(decodeWatchInput('\u0003')).toEqual({ keys: ['interrupt'], rest: '' });
    expect(decodeWatchInput('xQ\u0007')).toEqual({ keys: [], rest: '' });
  });

  it('跨 chunk 的方向键尾部会保留在 rest 里等待补齐', () => {
    expect(decodeWatchInput('\u001b')).toEqual({ keys: [], rest: '\u001b' });
    expect(decodeWatchInput('\u001b[')).toEqual({ keys: [], rest: '\u001b[' });
    const first = decodeWatchInput('j\u001b[');
    expect(first).toEqual({ keys: ['down'], rest: '\u001b[' });
    expect(decodeWatchInput(`${first.rest}A`)).toEqual({ keys: ['up'], rest: '' });
  });

  it('一个 chunk 内多键按顺序产出', () => {
    expect(decodeWatchInput('jjrq').keys).toEqual(['down', 'down', 'refresh', 'quit']);
  });
});

describe('reduceWatchState', () => {
  it('上下移动并钳制在审批单数量范围内', () => {
    const state = createInitialWatchState();
    expect(reduceWatchState(state, 'down', { approvalCount: 2 }).state.cursor).toBe(1);
    const atEnd = reduceWatchState({ ...state, cursor: 1 }, 'down', { approvalCount: 2 });
    expect(atEnd.state.cursor).toBe(1);
    const atTop = reduceWatchState(atEnd.state, 'up', { approvalCount: 2 });
    expect(atTop.state.cursor).toBe(0);
    expect(clampWatchCursor({ ...state, cursor: 5 }, 2).cursor).toBe(1);
    expect(clampWatchCursor({ ...state, cursor: 5 }, 0).cursor).toBe(0);
  });

  it('a/d 在有待审批单且非 busy 时产出 approve/deny 副作用', () => {
    const state = createInitialWatchState();
    expect(reduceWatchState(state, 'approve', { approvalCount: 1 })).toMatchObject({ effect: 'approve' });
    expect(reduceWatchState(state, 'deny', { approvalCount: 1 })).toMatchObject({ effect: 'deny' });
    expect(reduceWatchState(state, 'approve', { approvalCount: 1, busy: true }).effect).toBe('none');
    expect(reduceWatchState(state, 'deny', { approvalCount: 1, busy: true }).effect).toBe('none');
  });

  it('空队列按 a/d 不产生副作用并给出状态提示', () => {
    const res = reduceWatchState(createInitialWatchState(), 'approve', { approvalCount: 0 });
    expect(res.effect).toBe('none');
    expect(res.state.status?.text).toContain('No pending approvals');
    const deny = reduceWatchState(createInitialWatchState(), 'deny', { approvalCount: 0 });
    expect(deny.effect).toBe('none');
    expect(deny.state.status?.text).toContain('No pending approvals');
  });

  it('r/q/Ctrl-C 映射 refresh/quit/interrupt', () => {
    const state = createInitialWatchState();
    expect(reduceWatchState(state, 'refresh', { approvalCount: 0 }).effect).toBe('refresh');
    expect(reduceWatchState(state, 'quit', { approvalCount: 0 }).effect).toBe('quit');
    expect(reduceWatchState(state, 'interrupt', { approvalCount: 0 }).effect).toBe('interrupt');
  });

  it('setWatchStatus 空串清空状态', () => {
    const withStatus = setWatchStatus(createInitialWatchState(), 'ok', 'ok');
    expect(withStatus.status).toEqual({ text: 'ok', tone: 'ok' });
    expect(setWatchStatus(withStatus, '   ').status).toBeNull();
  });

  it('clearRefreshError 只清轮询错误，不吞审批动作的失败提示', () => {
    const base = createInitialWatchState();
    const refreshErr = setWatchStatus(base, 'Refresh failed: timeout', 'error');
    expect(clearRefreshError(refreshErr).status).toBeNull();
    const actionErr = setWatchStatus(base, 'Approve failed: Forbidden (403)', 'error');
    expect(clearRefreshError(actionErr).status).toEqual(actionErr.status);
    const ok = setWatchStatus(base, 'Approved Bash (once)', 'ok');
    expect(clearRefreshError(ok).status).toEqual(ok.status);
  });
});

// ---------------------------------------------------------------------------
// 模型归一化
// ---------------------------------------------------------------------------

describe('buildWatchModel', () => {
  it('归一化三块数据：审批年龄、活动会话优先排序、执行器汇总', () => {
    const model = buildWatchModel(snapshotOf(), { now: NOW });
    expect(model.approvals.rows).toHaveLength(2);
    expect(model.approvals.rows[0]).toMatchObject({
      approvalKey: 'apr-1',
      sessionLabel: '销售日报',
      employeeLabel: 'emp:emp-aaa1',
      toolName: 'http_request',
      ageMs: 120_000,
      ageLabel: '2m',
      detail: 'POST https://example.com',
    });
    // sessionTitle 为 null 时回落到会话列表里的标题；无关联会话才显示占位符
    expect(model.approvals.rows[1]).toMatchObject({
      sessionLabel: '夜间巡检',
      employeeLabel: null,
      ageLabel: '5m',
    });
    expect(model.approvals.total).toBe(5);
    expect(model.approvals.sessionTotal).toBe(2);
    expect(model.approvals.truncated).toBe(true);

    // 活动态（running/waiting_input）排在终态（succeeded）之前，活动态内按最近更新降序
    expect(model.sessions.rows.map((r) => r.id)).toEqual(['sess-2', 'sess-1', 'sess-3']);
    expect(model.sessions.activeCount).toBe(2);
    expect(model.sessions.rows[0]).toMatchObject({ status: 'running', active: true, timeLabel: '20m' });
    expect(model.sessions.rows[2]).toMatchObject({ status: 'succeeded', active: false, timeLabel: '1h ago' });

    expect(model.executors.summary).toEqual({
      total: 2,
      online: 1,
      offline: 1,
      activeSlots: 2,
      capacity: 8,
    });
    expect(model.executors.rows[0]).toMatchObject({
      appName: 'node-a',
      version: '2.7.0',
      occupiedSlots: 2,
      maxConcurrentTasks: 4,
      heartbeatLabel: 'hb 5s',
    });
  });

  it('--employee 过滤会话与审批单（通过会话 contextJson.employeeId 关联）', () => {
    const model = buildWatchModel(snapshotOf(), { now: NOW, employeeId: 'emp-aaa11111' });
    expect(model.sessions.rows.map((r) => r.id)).toEqual(['sess-1']);
    expect(model.approvals.rows.map((r) => r.approvalKey)).toEqual(['apr-1']);
    expect(model.approvals.rows[0]?.employeeLabel).toBe('emp:emp-aaa1');
    expect(model.employeeId).toBe('emp-aaa11111');
    // 过滤态下各面板计数按过滤后的可见集合展示，不拿全库 total 误导
    expect(model.sessions.total).toBe(1);
    expect(model.approvals.total).toBe(1);
    expect(model.approvals.sessionTotal).toBe(1);
  });

  it('--employee 兼容 workbench 形状 contextJson.extra.employeeId', () => {
    const model = buildWatchModel(
      snapshotOf({
        sessions: {
          items: [
            {
              id: 'sess-1',
              kind: 'employee_chat',
              status: 'waiting_input',
              title: '销售日报',
              contextJson: { extra: { employeeId: 'emp-aaa11111' } },
              createdAt: '2026-12-26T09:50:00.000Z',
              updatedAt: '2026-12-26T09:59:00.000Z',
            },
          ],
          total: 1,
        },
        approvals: { ...approvalsFixture, items: [approvalsFixture.items![0]!], total: 1, sessionTotal: 1 },
      }),
      { now: NOW, employeeId: 'emp-aaa11111' },
    );
    expect(model.sessions.rows.map((r) => r.id)).toEqual(['sess-1']);
    expect(model.approvals.rows.map((r) => r.approvalKey)).toEqual(['apr-1']);
  });

  it('--employee 下会话列表读失败时审批面板 fail-closed（不把未知归属渲染成空队列）', () => {
    const model = buildWatchModel(
      snapshotOf({
        sessions: null,
        errors: { sessions: 'Forbidden (403)' },
      }),
      { now: NOW, employeeId: 'emp-aaa11111' },
    );
    expect(model.approvals.rows).toHaveLength(0);
    expect(model.approvals.error).toContain('employee filter unavailable');
    const text = renderWatchDashboard({
      model,
      state: createInitialWatchState(),
      width: 100,
      now: NOW,
    }).join('\n');
    expect(text).toContain('⚠ unavailable: employee filter unavailable: sessions Forbidden (403)');
    expect(text).not.toContain('No pending approvals');
    expect(toJsonSnapshot(model).ok).toBe(false);
  });

  it('approvals-only：跳过 sessions/executors 时模型标记 loaded=false 且不伪造数据', () => {
    const model = buildWatchModel(
      snapshotOf({ sessions: null, executors: null }),
      { now: NOW, approvalsOnly: true },
    );
    expect(model.sessions.loaded).toBe(false);
    expect(model.executors.loaded).toBe(false);
    expect(model.approvals.rows).toHaveLength(2);
  });

  it('单面板失败保留 error 文本而不是渲染成空队列', () => {
    const model = buildWatchModel(
      snapshotOf({ approvals: null, errors: { approvals: 'Forbidden (403): denied' } }),
      { now: NOW },
    );
    expect(model.approvals.error).toBe('Forbidden (403): denied');
    expect(model.approvals.rows).toHaveLength(0);
    expect(toJsonSnapshot(model).ok).toBe(false);
  });

  it('服务端文本里的 ANSI 转义与控制字符会被清洗', () => {
    const model = buildWatchModel(
      snapshotOf({
        sessions: {
          items: [
            {
              id: 'sess-x',
              kind: 'chat',
              status: 'running',
              title: '\u001b[31mEVIL\u001b[0m\nTitle',
              contextJson: null,
              createdAt: '2026-12-26T09:59:00.000Z',
            },
          ],
          total: 1,
        },
      }),
      { now: NOW },
    );
    expect(model.sessions.rows[0]?.title).toBe('EVIL Title');
  });
});

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

describe('renderWatchDashboard', () => {
  it('宽终端渲染三个面板 + 选中游标 + 完整 footer 按键栏', () => {
    const model = buildWatchModel(snapshotOf(), { now: NOW });
    const lines = renderWatchDashboard({
      model,
      state: { ...createInitialWatchState(), cursor: 0 },
      width: 100,
      intervalSec: 3,
      now: NOW,
    });
    const text = lines.join('\n');
    expect(text).toContain('Pending approvals · 5 · 2 sessions · truncated');
    expect(text).toContain('http_request');
    expect(text).toContain('emp:emp-aaa1 · 销售日报');
    expect(text).toContain('▸');
    expect(text).toContain('Bash');
    expect(text).toContain('Sessions · 2 active / 3 total');
    expect(text).toContain('waiting_input');
    expect(text).toContain('Executor fleet · 1 online / 1 offline · slots 2/8');
    expect(text).toContain('2.7.0');
    expect(text).toContain('2.6.5');
    expect(text).toContain('↑/↓ select · [a] approve · [d] deny · [r] refresh · [q] quit');
    expect(lines[lines.length - 1]).toContain('[q] quit');
    // 所有行不超出终端宽度
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(100);
    // 选中行游标跟随 cursor
    const cursorOne = renderWatchDashboard({
      model,
      state: { ...createInitialWatchState(), cursor: 1 },
      width: 100,
      now: NOW,
    }).join('\n');
    const bashLine = cursorOne.split('\n').find((l) => l.includes('Bash'));
    expect(bashLine).toContain('▸');
  });

  it('窄终端（44 列）逐级收列且所有行不换行越界，footer 自动缩写', () => {
    const model = buildWatchModel(snapshotOf(), { now: NOW });
    const lines = renderWatchDashboard({
      model,
      state: createInitialWatchState(),
      width: 44,
      intervalSec: 3,
      now: NOW,
    });
    expect(lines.length).toBeGreaterThan(6);
    for (const line of lines) {
      expect(displayWidth(line)).toBeLessThanOrEqual(44);
    }
    const last = lines[lines.length - 1] ?? '';
    expect(last).toContain('approve');
    expect(last).toContain('quit');
    // 面板内容仍存在（收列但没整块消失）
    const text = lines.join('\n');
    expect(text).toContain('Pending approvals');
    expect(text).toContain('Sessions');
    expect(text).toContain('Executor fleet');
  });

  it('面板内每一行严格铺满终端宽度（含审批行右侧框线对齐）', () => {
    const model = buildWatchModel(snapshotOf(), { now: NOW });
    for (const width of [100, 72, 60, 44]) {
      const lines = renderWatchDashboard({
        model,
        state: { ...createInitialWatchState(), cursor: 0 },
        width,
        now: NOW,
      });
      const panelLines = lines.filter((l) => /^[┌│└]/.test(stripAnsi(l)));
      expect(panelLines.length).toBeGreaterThan(10);
      for (const line of panelLines) {
        expect(displayWidth(line)).toBe(width);
      }
    }
  });

  it('审批队列长于面板高度时选中行滚入可见窗口（▸ 跟随 cursor）', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      approvalKey: `apr-${i}`,
      sessionId: `sess-${i}`,
      sessionTitle: `session-${i}`,
      toolName: `tool-${String(i).padStart(2, '0')}`,
      reason: null,
      createdAt: '2026-12-26T09:59:00.000Z',
      expiresAt: '2027-01-02T09:59:00.000Z',
      preview: null,
    }));
    const model = buildWatchModel(
      snapshotOf({ approvals: { items, total: 20, sessionTotal: 20 } }),
      { now: NOW },
    );
    const lines = renderWatchDashboard({
      model,
      state: { ...createInitialWatchState(), cursor: 15 },
      width: 100,
      now: NOW,
    });
    const text = lines.join('\n');
    const selected = lines.find((l) => l.includes('▸'));
    expect(selected).toBeDefined();
    expect(selected).toContain('tool-15');
    expect(text).toContain('9 above');
    expect(text).toContain('+4 more');
    expect(text).not.toContain('tool-00');
    // 全部行仍收在宽度内（滚窗指示行也是铺满内宽）
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(100);
  });

it('给定 height 时限制总行数并保证 footer 在最后一行', () => {
    const model = buildWatchModel(snapshotOf(), { now: NOW });
    const lines = renderWatchDashboard({
      model,
      state: createInitialWatchState(),
      width: 80,
      height: 18,
      now: NOW,
    });
    expect(lines.length).toBeLessThanOrEqual(18);
    expect(lines[lines.length - 1]).toContain('[q] quit');
  });

  it('approvals-only 只渲染待审批面板', () => {
    const model = buildWatchModel(
      snapshotOf({ sessions: null, executors: null }),
      { now: NOW, approvalsOnly: true },
    );
    const text = renderWatchDashboard({
      model,
      state: createInitialWatchState(),
      width: 90,
      approvalsOnly: true,
      now: NOW,
    }).join('\n');
    expect(text).toContain('Pending approvals');
    expect(text).not.toContain('Sessions ·');
    expect(text).not.toContain('Executor fleet');
  });

  it('面板错误渲染为 ⚠ unavailable 而不是「没有数据」', () => {
    const model = buildWatchModel(
      snapshotOf({
        approvals: null,
        errors: { approvals: 'Forbidden (403): ADMIN required', executors: 'Network error' },
        executors: null,
      }),
      { now: NOW },
    );
    const text = renderWatchDashboard({
      model,
      state: createInitialWatchState(),
      width: 100,
      now: NOW,
    }).join('\n');
    expect(text).toContain('⚠ unavailable: Forbidden (403): ADMIN required');
    expect(text).toContain('⚠ unavailable: Network error');
    expect(text).not.toContain('No pending approvals');
    expect(text).not.toContain('No executors registered');
  });

  it('状态行（ok/error/info）渲染在 footer 之前', () => {
    const model = buildWatchModel(snapshotOf(), { now: NOW });
    const state = setWatchStatus(createInitialWatchState(), 'Approved http_request (once)', 'ok');
    const lines = renderWatchDashboard({ model, state, width: 100, now: NOW });
    const statusIdx = lines.findIndex((l) => l.includes('Approved http_request (once)'));
    expect(statusIdx).toBeGreaterThan(0);
    expect(statusIdx).toBe(lines.length - 2);
  });
});

// ---------------------------------------------------------------------------
// 命令层（--once / --json / 过滤 / 失败降级）
// ---------------------------------------------------------------------------

function wireGet(): void {
  mockedGet.mockImplementation(((path: string) => {
    if (path === '/agent/approvals/pending') return Promise.resolve(approvalsFixture);
    if (path === '/agent/sessions') return Promise.resolve(sessionsFixture);
    if (path === '/executors') return Promise.resolve(executorsFixture);
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

async function runWatchCli(args: string[]): Promise<string> {
  const solo = new Command();
  const cmd = registerWatchCommand(solo);
  solo.exitOverride();
  cmd.exitOverride();
  cmd.configureOutput({ outputError: () => {}, writeErr: () => {} });
  const logs: string[] = [];
  const writes: string[] = [];
  const logSpy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
    logs.push(a.join(' '));
  }) as never);
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    writes.push(String(chunk));
    return true;
  }) as never);
  try {
    await solo.parseAsync(['node', 'acf', 'watch', ...args], { from: 'node' });
  } finally {
    logSpy.mockRestore();
    writeSpy.mockRestore();
  }
  return [...logs, ...writes].join('\n');
}

describe('registerWatchCommand', () => {
  it('注册 watch 命令及 5 个旗标（interval 默认 3）', () => {
    const host = new Command();
    const cmd = registerWatchCommand(host);
    expect(cmd.name()).toBe('watch');
    expect(host.commands.map((c) => c.name())).toContain('watch');
    const longs = cmd.options.map((o) => o.long);
    expect(longs).toEqual(
      expect.arrayContaining(['--interval', '--employee', '--approvals-only', '--once', '--json']),
    );
    expect(cmd.options.find((o) => o.long === '--interval')?.defaultValue).toBe(3);
  });

  it('--once 拉三端点（精确路径/参数）并打印一帧后退出', async () => {
    wireGet();
    const out = await runWatchCli(['--once']);
    expect(mockedGet).toHaveBeenCalledWith('/agent/approvals/pending', { limit: 200 });
    expect(mockedGet).toHaveBeenCalledWith('/agent/sessions', { page: 1, pageSize: 100 });
    expect(mockedGet).toHaveBeenCalledWith('/executors');
    expect(out).toContain('Pending approvals');
    expect(out).toContain('↑/↓ select · [a] approve · [d] deny · [r] refresh · [q] quit');
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('非 TTY 下不带 --once 也只打一帧并干净退出（不读 stdin）', async () => {
    wireGet();
    const out = await runWatchCli([]);
    expect(out).toContain('Pending approvals');
    expect(mockedGet).toHaveBeenCalledTimes(3);
  });

  it('--once --json 输出单行 NDJSON 快照', async () => {
    wireGet();
    const out = await runWatchCli(['--once', '--json']);
    const lines = out.split('\n').filter((l) => l.trim().length > 0);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, any>;
    expect(parsed.ok).toBe(true);
    expect(parsed.approvals.items).toHaveLength(2);
    expect(parsed.approvals.items[0].approvalKey).toBe('apr-1');
    expect(parsed.sessions.active).toBe(2);
    expect(parsed.executors.summary).toMatchObject({ online: 1, offline: 1, activeSlots: 2 });
    expect(parsed.executors.items[0].version).toBe('2.7.0');
  });

  it('--approvals-only 只请求待审批端点并只渲染一个面板', async () => {
    wireGet();
    const out = await runWatchCli(['--once', '--approvals-only']);
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet).toHaveBeenCalledWith('/agent/approvals/pending', { limit: 200 });
    expect(out).toContain('Pending approvals');
    expect(out).not.toContain('Sessions ·');
    expect(out).not.toContain('Executor fleet');
  });

  it('较旧的定时刷新成功不能覆盖较新的手动刷新失败', async () => {
    let resolvePoll!: (snapshot: PendingApprovalsResponse) => void;
    const poll = new Promise<PendingApprovalsResponse>((resolve) => { resolvePoll = resolve; });
    mockedGet
      .mockResolvedValueOnce(approvalsFixture)
      .mockReturnValueOnce(poll)
      .mockRejectedValueOnce(new Error('manual refresh unavailable'));

    const input = Object.assign(new EventEmitter(), {
      isTTY: true,
      resume: vi.fn(),
      pause: vi.fn(),
      setEncoding: vi.fn(),
    });
    const frames: string[] = [];
    const output = Object.assign(new EventEmitter(), {
      isTTY: true,
      columns: 100,
      fd: -1, // No real terminal FD: writeOut falls back to this in-memory sink.
      write(chunk: string) {
        if (chunk.startsWith('\u001b[H')) frames.push(stripAnsi(chunk));
        return true;
      },
    });
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
    const stdout = vi.spyOn(process, 'stdout', 'get').mockReturnValue(output as unknown as typeof process.stdout);
    const events = ['exit', 'SIGINT', 'SIGTERM'] as const;
    const originalListeners = events.map((event) => process.listeners(event));
    vi.useFakeTimers();
    const host = new Command();
    registerWatchCommand(host);
    const run = host.parseAsync(['node', 'acf', 'watch', '--approvals-only', '--interval', '2']);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(frames.at(-1)).toContain('销售日报');
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockedGet).toHaveBeenCalledTimes(2);

      input.emit('data', 'r');
      await vi.advanceTimersByTimeAsync(0);
      const failure = 'Refresh failed: manual refresh unavailable';
      expect(frames.at(-1)).toContain(failure);
      expect(mockedGet.mock.calls).toEqual(
        Array.from({ length: 3 }, () => ['/agent/approvals/pending', { limit: 200 }]),
      );

      resolvePoll({ items: [], total: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(frames.at(-1)).toContain(failure);
      expect(frames.at(-1)).toContain('销售日报');
    } finally {
      try {
        input.emit('data', 'q');
      } catch (e) {
        // The existing process.exit mock throws after watch restores its streams.
        if (!(e instanceof Error) || e.message !== 'process.exit(0)') throw e;
      } finally {
        events.forEach((event, i) => {
          for (const listener of process.listeners(event)) {
            if (!originalListeners[i]?.includes(listener)) process.removeListener(event, listener);
          }
        });
        vi.useRealTimers();
        stdin.mockRestore();
        stdout.mockRestore();
      }
      await run;
    }
  });

  it('--employee 过滤：仍拉 sessions 以做归属映射，但只输出匹配员工的审批/会话', async () => {
    wireGet();
    const out = await runWatchCli(['--once', '--approvals-only', '--employee', 'emp-aaa11111']);
    expect(mockedGet).toHaveBeenCalledWith('/agent/sessions', { page: 1, pageSize: 100 });
    expect(mockedGet).not.toHaveBeenCalledWith('/executors');
    expect(out).toContain('http_request');
    expect(out).not.toContain('Bash');
    expect(out).toContain('emp:emp-aaa1');
  });

  it('单面板失败：面板内标 unavailable 但其余面板照常渲染', async () => {
    mockedGet.mockImplementation(((path: string) => {
      if (path === '/agent/approvals/pending') return Promise.reject(new Error('Forbidden (403)'));
      if (path === '/agent/sessions') return Promise.resolve(sessionsFixture);
      if (path === '/executors') return Promise.resolve(executorsFixture);
      return Promise.reject(new Error(`unexpected ${path}`));
    }) as never);
    const out = await runWatchCli(['--once']);
    expect(out).toContain('⚠ unavailable: Forbidden (403)');
    expect(out).toContain('Executor fleet');
    expect(out).toContain('node-a');
  });

  it('全部请求失败：走 emitError 退出码分类（网络 → 4）', async () => {
    classifyState.value = 'network';
    mockedGet.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await expect(runWatchCli(['--once'])).rejects.toThrow(/process\.exit\(4\)/);
  });

  it('--interval 非法值在解析期拒绝（exit 2 语义）', async () => {
    await expect(runWatchCli(['--once', '--interval', 'abc'])).rejects.toThrow(/--interval must be a number/);
    await expect(runWatchCli(['--once', '--interval', '0'])).rejects.toThrow(/--interval must be a number/);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('--employee 空串是本地用法错误（exit 2），不发请求', async () => {
    await expect(runWatchCli(['--once', '--employee', '   '])).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedGet).not.toHaveBeenCalled();
  });
});
