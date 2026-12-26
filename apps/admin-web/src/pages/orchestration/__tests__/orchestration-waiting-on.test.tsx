/**
 * P1-4 等待可见：run 详情「在等谁、等多久」的渲染判据。每条用例钉一条行为：
 *   · 无等待 / 老后端不返回这两键 ⇒ 整块不渲染（不占位，「没人等」≠「读不到」）；
 *   · 五个 waitingOnKind 各出人话标签，未知取值落 other，**任何情况下不裸出 code**；
 *   · 倒计时数值与超时阈值来自 slaRemainingInfo（与审批时效同一实现），
 *     `overdue` 取「后端判定 OR 本地时钟」，超时 data-overdue=true + 「已超时」；
 *   · 每秒推进（定时器真的在走，不是一次性快照）；
 *   · 多节点时主节点 + 其余节点都在，计数取 waitingNodeCount 而不是数组长度。
 *
 * 断言只用 vitest 内建：本仓没装 @testing-library/jest-dom，没有
 * toHaveTextContent / toHaveAttribute（既有 spec 一律读 textContent 与 getAttribute）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import type { RunDetail, RunWaitingOn, WaitingNode, WaitingOnKind } from '../api';
import RunTracePanel from '../components/RunTracePanel';
import WaitingOnPanel from '../components/WaitingOnPanel';
// 引入共用夹具即完成 __ACF_I18N__ 桥接（useT 读的就是它）。
import { renderAt, run, runRow, T } from './helpers';

const NOW = Date.parse('2026-12-14T02:00:00.000Z');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const zh = (key: string, params?: Record<string, unknown>) =>
  String(params ? i18n.t(key, params) : i18n.t(key));
/** 可见文本：拼接后压缩空白，避免 JSX 换行把断言变成脆弱匹配。 */
const textOf = (el: { textContent: string | null }) =>
  (el.textContent ?? '').replace(/\s+/g, ' ').trim();

const waitingOn = (over: Partial<RunWaitingOn> = {}): RunWaitingOn => ({
  nodeRunId: T.nr1,
  nodeId: 'node-alpha',
  waitingOnKind: 'approval',
  since: iso(-60_000),
  slaAt: iso(90_000),
  overdue: false,
  waitingNodeCount: 1,
  ...over,
});

const waitingNode = (over: Partial<WaitingNode> = {}): WaitingNode => ({
  nodeRunId: T.nr2,
  nodeId: 'node-beta',
  waitingOnKind: 'budget',
  since: iso(-30_000),
  slaAt: null,
  overdue: false,
  ...over,
});

const detailOf = (over: Partial<RunDetail> = {}): RunDetail => ({ ...run, ...over });

beforeEach(() => {
  // 倒计时文案必须与真实时钟无关：系统时间钉在 NOW，advanceTimersByTime 推进它。
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('WaitingOnPanel', () => {
  it('没有等待信息时不占位（字段缺省 ≠ 没人在等）', () => {
    render(<WaitingOnPanel detail={detailOf()} />);
    expect(screen.queryByTestId('orch-waiting-on')).toBeNull();
  });

  it('waitingOn 为 null 且 waitingNodes 为空时同样不渲染', () => {
    render(
      <WaitingOnPanel
        detail={detailOf({ waitingOn: null, waitingNodes: [] })}
      />,
    );
    expect(screen.queryByTestId('orch-waiting-on')).toBeNull();
  });

  it('等待类型出人话标签，不把 waitingOnKind 原始 code 摊给用户', () => {
    render(<WaitingOnPanel detail={detailOf({ waitingOn: waitingOn() })} />);
    const kind = screen.getByTestId('orch-waiting-primary-kind');
    expect(textOf(kind)).toBe(zh('orch.waiting.kind.approval'));
    expect(kind.getAttribute('data-kind')).toBe('approval');
    // 可见文本里不该出现闭集 code 本身（data-kind 是属性，不算可见文本）。
    expect(textOf(screen.getByTestId('orch-waiting-on'))).not.toContain('approval');
  });

  it('未超时时显示剩余时间，data-overdue=false', () => {
    render(<WaitingOnPanel detail={detailOf({ waitingOn: waitingOn() })} />);
    const sla = screen.getByTestId('orch-waiting-sla');
    expect(sla.getAttribute('data-overdue')).toBe('false');
    expect(textOf(sla)).toBe(zh('orch.waiting.remaining', { duration: '01m 30s' }));
  });

  it('后端判定逾期时红态并显示已超时时长', () => {
    render(
      <WaitingOnPanel
        detail={detailOf({
          waitingOn: waitingOn({ overdue: true, since: iso(-600_000), slaAt: iso(-300_000) }),
        })}
      />,
    );
    const sla = screen.getByTestId('orch-waiting-sla');
    expect(sla.getAttribute('data-overdue')).toBe('true');
    // slaRemainingInfo 只补零分钟、不补零秒 ⇒ 300s 渲染成 "05m 0s"（既有口径，不改它）。
    expect(textOf(sla)).toBe(zh('orch.waiting.overdue', { duration: '05m 0s' }));
    expect(sla.className).toContain('acf-orch-wait__sla--overdue');
  });

  it('后端没判逾期但本地时钟已越过截止点，同样进红态（取或，不取与）', () => {
    render(
      <WaitingOnPanel
        detail={detailOf({ waitingOn: waitingOn({ overdue: false, slaAt: iso(-1_000) }) })}
      />,
    );
    expect(screen.getByTestId('orch-waiting-sla').getAttribute('data-overdue')).toBe('true');
  });

  it('倒计时每秒推进（定时器确实在走）', () => {
    render(<WaitingOnPanel detail={detailOf({ waitingOn: waitingOn() })} />);
    const slaText = () => textOf(screen.getByTestId('orch-waiting-sla'));
    expect(slaText()).toBe(zh('orch.waiting.remaining', { duration: '01m 30s' }));
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(slaText()).toBe(zh('orch.waiting.remaining', { duration: '01m 29s' }));
  });

  it('since 缺省时明说未知，不编造起点', () => {
    render(
      <WaitingOnPanel
        detail={detailOf({ waitingOn: waitingOn({ since: null }) })}
      />,
    );
    expect(textOf(screen.getByTestId('orch-waiting-since'))).toBe(
      zh('orch.waiting.sinceUnknown'),
    );
  });

  it('无 SLA 时不显示倒计时，只说不适用', () => {
    render(
      <WaitingOnPanel
        detail={detailOf({ waitingOn: waitingOn({ slaAt: null }) })}
      />,
    );
    expect(screen.queryByTestId('orch-waiting-sla')).toBeNull();
    expect(textOf(screen.getByTestId('orch-waiting-sla-none'))).toBe(
      zh('orch.waiting.noSla'),
    );
  });

  it('未知 waitingOnKind 落 other，不裸出 code', () => {
    const unknown = 'brand_new_kind' as WaitingOnKind;
    render(
      <WaitingOnPanel detail={detailOf({ waitingOn: waitingOn({ waitingOnKind: unknown }) })} />,
    );
    const kind = screen.getByTestId('orch-waiting-primary-kind');
    expect(textOf(kind)).toBe(zh('orch.waiting.kind.other'));
    expect(textOf(kind)).not.toContain('brand_new_kind');
  });

  it('多节点时主节点点名、其余节点逐个列出，计数取 waitingNodeCount', () => {
    render(
      <WaitingOnPanel
        detail={detailOf({
          waitingOn: waitingOn({ waitingNodeCount: 2 }),
          // 数组里同时含主节点（同一 nodeRunId）——不允许在面板里出现两遍。
          waitingNodes: [
            waitingNode({ nodeRunId: T.nr1, nodeId: 'node-alpha' }),
            waitingNode(),
          ],
        })}
      />,
    );
    expect(textOf(screen.getByTestId('orch-waiting-count'))).toBe(
      zh('orch.waiting.count', { total: 2 }),
    );
    expect(screen.getAllByTestId('orch-waiting-primary')).toHaveLength(1);
    // 主节点已由摘要行点名，列表只补其余节点 ⇒ 恰好一个。
    expect(screen.getAllByTestId('orch-waiting-node')).toHaveLength(1);
    const other = screen.getByTestId('orch-waiting-node');
    expect(other.getAttribute('data-node-run-id')).toBe(T.nr2);
    expect(textOf(screen.getByTestId('orch-waiting-node-kind'))).toBe(
      zh('orch.waiting.kind.budget'),
    );
  });

  it('只有 waitingNodes 没有 waitingOn 时按第一个节点兜底', () => {
    render(
      <WaitingOnPanel
        detail={detailOf({ waitingOn: null, waitingNodes: [waitingNode()] })}
      />,
    );
    expect(
      screen.getByTestId('orch-waiting-primary').getAttribute('data-node-run-id'),
    ).toBe(T.nr2);
    expect(textOf(screen.getByTestId('orch-waiting-count'))).toBe(
      zh('orch.waiting.count', { total: 1 }),
    );
  });
});

/**
 * 挂载点：面板自测通过不等于 run 详情里真的挂了它。
 * 走 renderAt 而不是裸 render —— RunTracePanel 内的 TakeoverSkeleton 调 useNavigate。
 */
describe('RunTracePanel 挂载 WaitingOnPanel', () => {
  it('run 详情渲染出等待面板', () => {
    renderAt(
      '/',
      '/',
      <RunTracePanel
        runs={[runRow]}
        selectedRunId={T.r1}
        onSelectRun={() => undefined}
        runDetail={detailOf({ waitingOn: waitingOn() })}
        spans={[]}
      />,
    );
    expect(screen.getByTestId('orch-waiting-on')).toBeTruthy();
    expect(textOf(screen.getByTestId('orch-waiting-primary-kind'))).toBe(
      zh('orch.waiting.kind.approval'),
    );
  });

  it('run 详情没有等待信息时面板不出现（不占位）', () => {
    renderAt(
      '/',
      '/',
      <RunTracePanel
        runs={[runRow]}
        selectedRunId={T.r1}
        onSelectRun={() => undefined}
        runDetail={detailOf()}
        spans={[]}
      />,
    );
    expect(screen.queryByTestId('orch-waiting-on')).toBeNull();
  });
});

