/**
 * R31：后端新 DTO 字段的前端数据管道消费。
 * 覆盖 normalizeDetail（含 usage 形状归一）、stream.ts 的解析白名单与 synced 合并、
 * 以及会话列表分页去重时 kind/updatedAt 的保留。纯单测 / 内存替身，无网络。
 */
import { describe, expect, it } from 'vitest';
import {
  mergeSessionPage,
  normalizeDetail,
  type SessionSnapshot,
} from '../hooks/useWorkbenchSession';
import {
  applyWorkbenchFrame,
  mergeSyncedDetail,
  mergeSyncedToolCalls,
  parseApproval,
  parseSessionSnapshot,
  parseToolCall,
} from '../pages/workbench/stream';
import type {
  WorkbenchSessionDetail,
  WorkbenchSessionListItem,
} from '../pages/workbench/types';

function rawSnapshot(overrides: Record<string, unknown> = {}): SessionSnapshot {
  return {
    sessionId: 'sess-raw',
    kind: 'chat',
    status: 'running',
    scope: {},
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
    ...overrides,
  } as unknown as SessionSnapshot;
}

function detail(overrides: Partial<WorkbenchSessionDetail> = {}): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-1',
    kind: 'chat',
    status: 'running',
    steps: [],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    ...overrides,
  };
}

describe('normalizeDetail：R31 DTO 新字段全量保留', () => {
  it('映射 createdBy、审批 preview/callId/decidedAt、工具调用 callId/approvalId 与 usage', () => {
    const next = normalizeDetail('sess-raw', rawSnapshot({
      createdBy: 'user:42',
      toolCalls: [{
        id: 'tc-1',
        callId: 'call-1',
        approvalId: 'apr-1',
        toolName: 'shell',
        status: 'awaiting_approval',
        argsPreview: 'ls -la',
        outputPreview: null,
        errorSummary: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        stateChangedAt: null,
      }],
      approvalItems: [{
        approvalKey: 'apr-1',
        toolName: 'shell',
        status: 'pending',
        preview: 'rm -rf /tmp/x',
        callId: 'call-1',
        decidedBy: 'user:1',
        decidedAt: '2026-01-02T03:04:05.000Z',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      }],
      usage: { total: 120, window: 8192, input: 100, output: 20, cache: 0, reasoning: 0 },
    }));

    expect(next.createdBy).toBe('user:42');
    expect(next.toolCalls[0]).toMatchObject({
      id: 'tc-1',
      callId: 'call-1',
      approvalId: 'apr-1',
    });
    expect(next.approvalItems[0]).toMatchObject({
      approvalKey: 'apr-1',
      preview: 'rm -rf /tmp/x',
      callId: 'call-1',
      decidedAt: '2026-01-02T03:04:05.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(next.usage).toEqual({
      total: 120,
      window: 8192,
      input: 100,
      output: 20,
      cache: 0,
      reasoning: 0,
    });
  });

  it('usage 只保留有限非负数；负数/NaN/Infinity/非数字逐项归一为 null 且六键不丢', () => {
    const next = normalizeDetail('sess-raw', rawSnapshot({
      usage: {
        total: 0,
        window: -1,
        input: Number.NaN,
        output: Number.POSITIVE_INFINITY,
        cache: '12',
        reasoning: null,
      },
    }));

    expect(next.usage).toEqual({
      total: 0,
      window: null,
      input: null,
      output: null,
      cache: null,
      reasoning: null,
    });
    expect(Object.keys(next.usage ?? {}).sort()).toEqual([
      'cache', 'input', 'output', 'reasoning', 'total', 'window',
    ]);
  });

  it.each([undefined, null, 'oops', 7, []])('usage=%s 时归一为 null 且不抛错', (usage) => {
    const next = normalizeDetail('sess-raw', rawSnapshot({ usage }));
    expect(next.usage).toBeNull();
  });

  it('旧响应缺新字段时全部落为 null，不炸', () => {
    const next = normalizeDetail('sess-raw', rawSnapshot({
      toolCalls: [{ toolName: 'read_file', status: 'completed' }],
      approvalItems: [{ approvalKey: 'apr-old', toolName: 'shell', status: 'granted' }],
    }));

    expect(next.createdBy).toBeNull();
    expect(next.toolCalls[0]).toMatchObject({ callId: null, approvalId: null });
    expect(next.approvalItems[0]).toMatchObject({
      preview: null,
      callId: null,
      decidedAt: null,
    });
    expect(next.usage).toBeNull();
  });
});

describe('stream.ts：解析白名单与增量合并保留 R31 字段', () => {
  it('parseApproval 保留 preview/callId/decidedAt，缺失为 null', () => {
    const parsed = parseApproval({
      approvalKey: 'apr-1',
      toolName: 'shell',
      status: 'pending',
      preview: 'ls -la',
      callId: 'call-1',
      decidedAt: '2026-07-01T00:00:00.000Z',
    });
    expect(parsed).toMatchObject({
      approvalKey: 'apr-1',
      preview: 'ls -la',
      callId: 'call-1',
      decidedAt: '2026-07-01T00:00:00.000Z',
    });

    const bare = parseApproval({ approvalKey: 'apr-2' });
    expect(bare).toMatchObject({
      toolName: 'tool',
      status: 'pending',
      preview: null,
      callId: null,
      decidedAt: null,
    });
  });

  it('parseToolCall 保留 callId/approvalId，缺失为 null', () => {
    const parsed = parseToolCall({
      id: 'tc-1',
      toolName: 'read_file',
      status: 'completed',
      callId: 'call-1',
      approvalId: 'apr-1',
    });
    expect(parsed).toMatchObject({
      id: 'tc-1',
      callId: 'call-1',
      approvalId: 'apr-1',
    });

    const bare = parseToolCall({ toolName: 'read_file' });
    expect(bare).toMatchObject({
      status: 'unknown',
      callId: null,
      approvalId: null,
    });
  });

  it('parseSessionSnapshot 保留 createdBy 以及嵌套审批/工具调用的新字段', () => {
    const parsed = parseSessionSnapshot({
      sessionId: 'sess-1',
      status: 'running',
      createdBy: 'user:9',
      approvalItems: [{
        approvalKey: 'apr-1',
        toolName: 'shell',
        status: 'pending',
        preview: 'echo ok',
        callId: 'call-1',
        decidedAt: null,
      }],
      toolCalls: [{
        toolName: 'shell',
        status: 'completed',
        callId: 'call-1',
        approvalId: 'apr-1',
      }],
    });

    expect(parsed?.createdBy).toBe('user:9');
    expect(parsed?.approvalItems?.[0]).toMatchObject({
      preview: 'echo ok',
      callId: 'call-1',
      decidedAt: null,
    });
    expect(parsed?.toolCalls?.[0]).toMatchObject({
      callId: 'call-1',
      approvalId: 'apr-1',
    });
  });

  it('applyWorkbenchFrame：缺省新字段的增量帧不会抹掉已有 preview/callId/decidedAt/approvalId', () => {
    const base = detail({
      toolCalls: [{
        id: 'tc-1',
        toolName: 'shell',
        status: 'awaiting_approval',
        callId: 'call-1',
        approvalId: 'apr-1',
      }],
      approvalItems: [{
        approvalKey: 'apr-1',
        toolName: 'shell',
        status: 'pending',
        preview: 'ls -la',
        callId: 'call-1',
        decidedAt: null,
      }],
    });

    const next = applyWorkbenchFrame(base, {
      type: 'approval_decided',
      approval: {
        approvalKey: 'apr-1',
        toolName: 'shell',
        status: 'granted',
        decidedAt: '2026-07-01T00:00:00.000Z',
      },
      toolCall: { id: 'tc-1', toolName: 'shell', status: 'completed' },
    });

    expect(next.approvalItems[0]).toMatchObject({
      status: 'granted',
      preview: 'ls -la',
      callId: 'call-1',
      decidedAt: '2026-07-01T00:00:00.000Z',
    });
    expect(next.toolCalls[0]).toMatchObject({
      status: 'completed',
      callId: 'call-1',
      approvalId: 'apr-1',
    });
  });
});

describe('synced 合并：R31 字段不被覆盖丢', () => {
  it('mergeSyncedDetail 保留 createdBy、审批与工具调用的新字段', () => {
    const local = detail({
      createdBy: 'user:42',
      toolCalls: [{
        id: 'tc-1',
        toolName: 'shell',
        status: 'awaiting_approval',
        // 本地较新但增量帧缺新 DTO 字段（null），不能用它抹掉服务端值。
        callId: null,
        approvalId: null,
        stateChangedAt: '2026-07-01T00:00:00.000Z',
      }],
      approvalItems: [{
        approvalKey: 'apr-1',
        toolName: 'shell',
        status: 'pending',
        preview: 'ls -la',
        callId: 'call-local',
        decidedAt: '2026-07-01T01:00:00.000Z',
      }, {
        approvalKey: 'apr-local',
        toolName: 'shell',
        status: 'pending',
        preview: 'only local',
        callId: 'call-only-local',
        decidedAt: null,
      }],
    });
    const server = detail({
      toolCalls: [{
        id: 'tc-1',
        toolName: 'shell',
        status: 'completed',
        callId: 'call-server',
        approvalId: 'apr-1',
        stateChangedAt: '2026-06-30T00:00:00.000Z',
      }, {
        id: 'tc-server',
        toolName: 'read_file',
        status: 'completed',
        callId: 'call-only-server',
        approvalId: 'apr-server',
      }],
      approvalItems: [{
        approvalKey: 'apr-1',
        toolName: 'shell',
        status: 'running',
      }, {
        approvalKey: 'apr-server',
        toolName: 'shell',
        status: 'granted',
        preview: 'server preview',
        callId: 'call-only-server',
        decidedAt: '2026-07-02T00:00:00.000Z',
      }],
    });

    const merged = mergeSyncedDetail(local, server);

    expect(merged.createdBy).toBe('user:42');
    expect(merged.toolCalls.find((c) => c.id === 'tc-1')).toMatchObject({
      status: 'awaiting_approval',
      callId: 'call-server',
      approvalId: 'apr-1',
    });
    expect(merged.toolCalls.find((c) => c.id === 'tc-server')).toMatchObject({
      callId: 'call-only-server',
      approvalId: 'apr-server',
    });
    expect(merged.approvalItems.find((a) => a.approvalKey === 'apr-1')).toMatchObject({
      status: 'running',
      preview: 'ls -la',
      callId: 'call-local',
      decidedAt: '2026-07-01T01:00:00.000Z',
    });
    expect(merged.approvalItems.find((a) => a.approvalKey === 'apr-server')).toMatchObject({
      preview: 'server preview',
      callId: 'call-only-server',
      decidedAt: '2026-07-02T00:00:00.000Z',
    });
    expect(merged.approvalItems.find((a) => a.approvalKey === 'apr-local')).toMatchObject({
      preview: 'only local',
      callId: 'call-only-local',
    });
  });

  it('mergeSyncedToolCalls：本地独有/服务端独有行与新字段都保留', () => {
    const merged = mergeSyncedToolCalls(
      [{
        id: 'tc-local',
        toolName: 'write_file',
        status: 'in_flight',
        callId: 'call-local',
        approvalId: 'apr-local',
      }],
      [{
        id: 'tc-server',
        toolName: 'read_file',
        status: 'completed',
        callId: 'call-server',
        approvalId: 'apr-server',
      }],
    );

    expect(merged).toHaveLength(2);
    expect(merged.find((c) => c.id === 'tc-local')).toMatchObject({
      callId: 'call-local',
      approvalId: 'apr-local',
    });
    expect(merged.find((c) => c.id === 'tc-server')).toMatchObject({
      callId: 'call-server',
      approvalId: 'apr-server',
    });
  });
});

describe('列表分页去重：保留 kind/updatedAt', () => {
  it('后到同 id 行的新 kind/updatedAt 合并进首项，且不覆盖首项标题、不产生重复', () => {
    const current: WorkbenchSessionListItem[] = [
      {
        sessionId: 'a',
        title: 'A',
        kind: null,
        status: 'running',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      {
        sessionId: 'b',
        title: 'B',
        kind: 'sop_authoring',
        status: 'succeeded',
        updatedAt: '2026-07-02T00:00:00.000Z',
      },
    ];
    const incoming: WorkbenchSessionListItem[] = [
      {
        sessionId: 'a',
        title: 'A-dup',
        kind: 'plan',
        status: 'running',
        updatedAt: '2026-07-03T00:00:00.000Z',
      },
      {
        sessionId: 'c',
        title: 'C',
        kind: 'chat',
        status: 'pending',
        updatedAt: '2026-07-04T00:00:00.000Z',
      },
      {
        sessionId: 'b',
        title: 'B-dup',
        kind: null,
        status: 'succeeded',
      },
    ];

    const merged = mergeSessionPage(current, incoming);

    expect(merged.map((item) => item.sessionId)).toEqual(['a', 'b', 'c']);
    expect(merged[0]).toMatchObject({
      title: 'A',
      kind: 'plan',
      updatedAt: '2026-07-03T00:00:00.000Z',
    });
    expect(merged[1]).toMatchObject({
      title: 'B',
      kind: 'sop_authoring',
      updatedAt: '2026-07-02T00:00:00.000Z',
    });
    expect(merged[2]).toMatchObject({
      kind: 'chat',
      updatedAt: '2026-07-04T00:00:00.000Z',
    });
  });

  it('缺 kind/updatedAt 的旧列表响应保持原状，不抛错', () => {
    const merged = mergeSessionPage([], [
      { sessionId: 'old', title: null, status: 'pending' },
    ]);
    expect(merged).toEqual([{ sessionId: 'old', title: null, status: 'pending' }]);
  });
});
