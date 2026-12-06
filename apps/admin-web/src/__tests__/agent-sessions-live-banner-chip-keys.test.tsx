/**
 * 会话详情实时横幅 chips 的 key 契约 + 空状态文案回归。
 *
 * 缺陷 1（React duplicate key）：`liveBannerModel` 把**服务端来源**的 chip key
 * （`tc.key` / `a.key`，来自 SSE 增量帧，服务端可控）与本地**固定键**
 * （status / fallback / phase / truncated / tool-count / approval-count）放在同一
 * 命名空间。服务端回 `tc.key === 'status'`（或 `a.key === 'tool-count'`）时
 * `chips.map` 出现 duplicate key ⇒ React 复用错节点、chip 渲染错乱/丢项；顺带让
 * 服务端 chip 误吃 `role="status"`（组件按 `c.key === 'status'` 判角色）。
 * 修法：服务端来源 key 加前缀 `tool:` / `approval:`，固定键保持裸值（契约变更）。
 *
 * 缺陷 2（尾随分隔符）：`${name} · ${status ? label : status}` 在 status 为空串时
 * 渲染成 `grep · `。修法：status 为空/undefined 时只渲染名称，不带分隔符。
 *
 * 断言口径：
 *  (a) tc.key === 'status' 时 chips 里不存在重复 key；
 *  (b) a.key === 'tool-count' 时同样不冲突（含跨命名空间同值）；
 *  (c) status === '' 时 chip 文本不含尾随 `·`（toolCall 与 approval 两侧）；
 *  (d) status === 'ok' 时仍含 ` · ` 与本地化标签（防过度修复）；
 *  (e) 固定键 status/fallback/phase/truncated/tool-count/approval-count 的 key 值不变；
 *  (f) 渲染层反证：上述冲突数据渲染时不触发 React 的 duplicate key 告警。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import i18n from '../i18n';
import {
  AgentSessionLiveBanner,
  liveBannerModel,
} from '../pages/agent-sessions/liveBannerModel';
import {
  EMPTY_AGENT_LIVE_STATE,
  type AgentLiveApproval,
  type AgentLiveState,
  type AgentLiveToolCall,
} from '../hooks/useAgentSessionLiveSession';

const T = i18n.t;
const ANNOUNCEMENT_TESTID = 'agent-live-stream-announcement';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function liveOf(patch: Partial<AgentLiveState> = {}): AgentLiveState {
  return { ...EMPTY_AGENT_LIVE_STATE, ...patch };
}

function toolCall(patch: Partial<AgentLiveToolCall> = {}): AgentLiveToolCall {
  return { key: 'tc-1', toolName: 'grep', status: 'ok', ...patch };
}

function approval(patch: Partial<AgentLiveApproval> = {}): AgentLiveApproval {
  return { key: 'ap-1', status: 'pending', ...patch };
}

/** 唯一的 key 契约断言：重复 key ⇒ React 复用错节点。 */
function expectUniqueKeys(chips: Array<{ key: string }>): void {
  expect(new Set(chips.map((c) => c.key)).size).toBe(chips.length);
}

beforeEach(() => {
  void i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  void i18n.changeLanguage('zh');
});

describe('chip key 命名空间：服务端数据键 vs 本地固定键', () => {
  it('(a) 服务端 tc.key === "status" 时 chips 不存在重复 key', () => {
    const live = liveOf({ toolCalls: [toolCall({ key: 'status', toolName: 'grep' })] });
    const { chips } = liveBannerModel('live', live, T);

    expectUniqueKeys(chips);
    // 固定键仍是裸值、服务端键带前缀：两侧共存而不是互相顶掉。
    expect(chips.map((c) => c.key)).toEqual(['status', 'tool-count', 'tool:status']);
  });

  it('(b) 服务端 a.key === "tool-count" 时同样不冲突（含跨命名空间同值）', () => {
    const live = liveOf({
      // 工具键撞 approval 固定键、审批键撞 tool 固定键：两个方向都覆盖。
      toolCalls: [toolCall({ key: 'approval-count' })],
      approvals: [approval({ key: 'tool-count' })],
    });
    const { chips } = liveBannerModel('live', live, T);

    expectUniqueKeys(chips);
    expect(chips.map((c) => c.key)).toEqual([
      'status',
      'tool-count',
      'tool:approval-count',
      'approval-count',
      'approval:tool-count',
    ]);
    // 同一服务端 key 同时出现在 tool/approval 两个命名空间也不互相顶掉。
    const sameKeyBoth = liveBannerModel('live', liveOf({
      toolCalls: [toolCall({ key: 'dup' })],
      approvals: [approval({ key: 'dup' })],
    }), T);
    expectUniqueKeys(sameKeyBoth.chips);
    expect(sameKeyBoth.chips.map((c) => c.key)).toContain('tool:dup');
    expect(sameKeyBoth.chips.map((c) => c.key)).toContain('approval:dup');
  });

  it('(f) 渲染层反证：冲突数据渲染时不触发 React duplicate key 告警', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <AgentSessionLiveBanner
        status="live"
        live={liveOf({
          toolCalls: [toolCall({ key: 'status' })],
          approvals: [approval({ key: 'tool-count' })],
        })}
        t={T}
      />,
    );
    // 横幅本体确实渲染了（不是「没渲染所以没告警」）。
    expect(screen.getByTestId(ANNOUNCEMENT_TESTID)).toBeTruthy();
    const duplicateWarnings = errorSpy.mock.calls
      .map((args) => args.map((a) => String(a)).join(' '))
      .filter((msg) => /same key/i.test(msg));
    expect(duplicateWarnings).toEqual([]);
  });
});

describe('chip 文案：空状态不带尾随分隔符', () => {
  it('(c1) tc.status === "" 时只渲染 toolName，不含尾随 "·"', () => {
    const { chips } = liveBannerModel('live', liveOf({
      toolCalls: [toolCall({ toolName: 'grep', status: '' })],
    }), T);
    const chip = chips.find((c) => c.key === 'tool:tc-1');
    expect(chip?.text).toBe('grep');
    expect(chip?.text).not.toContain('·');
    expect(chip?.text.endsWith('·')).toBe(false);
  });

  it('(c2) approval.status === "" 时只渲染名称，不含尾随 "·"', () => {
    const { chips } = liveBannerModel('live', liveOf({
      approvals: [approval({ key: 'ap-9', status: '' })],
    }), T);
    const chip = chips.find((c) => c.key === 'approval:ap-9');
    expect(chip?.text).toBe('ap-9');
    expect(chip?.text).not.toContain('·');
    expect(chip?.text.endsWith('·')).toBe(false);
  });

  it('(d) 正常状态仍含 " · " 与本地化标签（防过度修复）', () => {
    const okLabel = i18n.t('agents.toolStatus.ok');
    const pendingLabel = i18n.t('agents.approvalStatus.pending');
    // 译文必须是真实词条（不是裸 key），否则「含标签」断言会被 key 蒙混过关。
    expect(okLabel).toBe('成功');
    expect(pendingLabel).toBe('待批准');

    const { chips } = liveBannerModel('live', liveOf({
      toolCalls: [toolCall({ toolName: 'grep', status: 'ok' })],
      approvals: [approval({ key: 'ap-9', status: 'pending' })],
    }), T);
    const toolChip = chips.find((c) => c.key === 'tool:tc-1');
    const approvalChip = chips.find((c) => c.key === 'approval:ap-9');
    expect(toolChip?.text).toBe(`grep · ${okLabel}`);
    expect(toolChip?.text).toContain(' · ');
    expect(approvalChip?.text).toBe(`ap-9 · ${pendingLabel}`);
    expect(approvalChip?.text).toContain(' · ');
  });
});

describe('固定键回归：服务端键加前缀，固定键保持裸值', () => {
  it('(e1) 无服务端数据时固定键逐字不变', () => {
    const { chips } = liveBannerModel('reconnecting', liveOf({
      phase: 'plan',
      truncated: true,
    }), T);
    expect(chips.map((c) => c.key)).toEqual(['status', 'fallback', 'phase', 'truncated']);
    // 角色判定仍按裸 'status' 命中：固定 status chip 是 role="status"。
    expect(chips.find((c) => c.key === 'status')?.text).toBe(i18n.t('dashboard.stream.reconnecting'));
  });

  it('(e2) 有服务端数据时固定键仍是裸值（只有数据键带前缀）', () => {
    const { chips } = liveBannerModel('polling', liveOf({
      phase: 'plan',
      truncated: true,
      toolCalls: [toolCall({ key: 'status' })],
      approvals: [approval({ key: 'fallback' })],
    }), T);
    const keys = chips.map((c) => c.key);
    expect(keys).toEqual([
      'status',
      'phase',
      'truncated',
      'tool-count',
      'tool:status',
      'approval-count',
      'approval:fallback',
    ]);
    expect(keys.filter((k) => k === 'status')).toHaveLength(1);
    expect(keys.filter((k) => k === 'tool-count')).toHaveLength(1);
    expect(keys.filter((k) => k === 'approval-count')).toHaveLength(1);
    // 固定键没被顺手加前缀（反例：fixed:status / chip:status 之类）。
    expect(keys).not.toContain('tool:tool-count');
    expect(keys).not.toContain('approval:approval-count');
    expect(keys).not.toContain('fixed:status');
  });
});
