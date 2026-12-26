/**
 * P1 卡住的原因：把 `node_run.result` 的两个「为什么起不来」命名空间翻成人话。
 * 每条用例钉一条行为：
 *   · 读出预算终态 / 预算暂时态 / 推进器收敛三类形态，两个命名空间互斥时优先预算；
 *   · 五个稳定 code 各一条人话标签，未知取值落 unknown 并把原始 code 放进**独立片段**
 *     ——任何情况下不把裸 code 当标签渲染（那正是「只有状态没有原因」的反面）；
 *   · 终态说「需要人工处理」、暂时态说「自动重试中」（把「等一下就好」画成红色会
 *     训练用户忽略红色）；
 *   · 倒计时取 `sla_at` 列、副本兜底，数值来自 `slaRemainingInfo`（与审批时效同一
 *     实现），超时走 `--overdue` 红态；「已卡住多久」来自 `displayDuration`；
 *   · 每秒推进（定时器真的在走）；没有原因 ⇒ 整块不渲染；
 *   · run 详情节点列表与图详情页节点抽屉**都挂上了**（面板自测通过 ≠ 挂了）。
 *
 * 断言只用 vitest 内建：本仓没装 @testing-library/jest-dom，一律读 textContent /
 * getAttribute（同 orchestration-waiting-on.test.tsx）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import type { NodeRun, RunDetail } from '../api';
import {
  BLOCKED_REASON_CODES,
  blockedReasonApplies,
  blockedReasonSlaAt,
  isKnownBlockedReasonCode,
  readBlockedReason,
  readNodeRunBlockedReason,
} from '../blockedReason';
import BlockedReasonNote from '../components/BlockedReasonNote';
import NodeDetailDrawer from '../components/NodeDetailDrawer';
import RunTracePanel from '../components/RunTracePanel';
import { node, nodeRun, renderAt, run, runRow, T } from './helpers';

const NOW = Date.parse('2026-12-14T02:00:00.000Z');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const zh = (key: string, params?: Record<string, unknown>) =>
  String(params ? i18n.t(key, params) : i18n.t(key));
const textOf = (el: { textContent: string | null }) =>
  (el.textContent ?? '').replace(/\s+/g, ' ').trim();

/** 生成契约把 result 收成 `Record<string, never>`（unknown 的 openapi 投影）；测试
 *  夹具注入服务端真实下发的键，只在夹具处 cast，不伪造生产字段类型。 */
const resultOf = (payload: Record<string, unknown>): Record<string, never> =>
  payload as unknown as Record<string, never>;

/** 预算终态标记（budgetTerminalPatch 的形状）。 */
const budgetTerminal = (reason: string, over: Record<string, unknown> = {}) => ({
  reason,
  needsHuman: true,
  detail: 'backend sentence',
  blockedAt: iso(-120_000),
  slaAt: iso(60_000),
  ...over,
});

/** 预算暂时态标记（budgetDeferralPatch 的形状，刻意没有 blockedAt / slaAt）。 */
const budgetPending = () => ({
  reason: BLOCKED_REASON_CODES.budgetReservationPending,
  needsHuman: false,
  deferCount: 3,
  deferredSince: iso(-90_000),
  nextEligibleAt: iso(30_000),
  nextEligibleAtMs: NOW + 30_000,
});

/** 推进器收敛标记（CONVERGE_STALLED_PROMOTION_SQL 的形状，只有毫秒时间戳）。 */
const promoterConverged = () => ({
  reason: BLOCKED_REASON_CODES.queuedWithoutLiveLease,
  convergedAtMs: NOW - 60_000,
  leaseExpiresAtMs: NOW - 90_000,
});

const noteOf = (over: Partial<NodeRun> = {}) => ({
  ...nodeRun('blocked'),
  slaAt: iso(90_000),
  ...over,
});

beforeEach(() => {
  // 倒计时文案必须与真实时钟无关：系统时间钉在 NOW，advanceTimersByTime 推进它。
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('readBlockedReason：从共享 jsonb 里只读不猜', () => {
  it('预算终态三种 code 都读出来：终态 + 需要人 + 起点与 SLA 副本', () => {
    for (const code of [
      BLOCKED_REASON_CODES.budgetExhausted,
      BLOCKED_REASON_CODES.budgetAllocationMissing,
      BLOCKED_REASON_CODES.budgetReservationTimeout,
    ]) {
      const reason = readBlockedReason({ dispatch: { budget: budgetTerminal(code) } });
      expect(reason).not.toBeNull();
      expect(reason?.source).toBe('budget');
      expect(reason?.code).toBe(code);
      expect(reason?.terminal).toBe(true);
      expect(reason?.needsHuman).toBe(true);
      expect(reason?.sinceMs).toBe(NOW - 120_000);
      expect(reason?.slaAt).toBe(iso(60_000));
    }
  });

  it('预算暂时态：不判死、不要人动手、没有 SLA 副本', () => {
    const reason = readBlockedReason({ dispatch: { budget: budgetPending() } });
    expect(reason?.terminal).toBe(false);
    expect(reason?.needsHuman).toBe(false);
    expect(reason?.slaAt).toBeNull();
    expect(reason?.sinceMs).toBeNull();
  });

  it('推进器收敛：终态 + 需要人，起点取 convergedAtMs，不带 SLA 副本', () => {
    const reason = readBlockedReason({ promoter: promoterConverged() });
    expect(reason?.source).toBe('promoter');
    expect(reason?.code).toBe(BLOCKED_REASON_CODES.queuedWithoutLiveLease);
    expect(reason?.terminal).toBe(true);
    expect(reason?.needsHuman).toBe(true);
    expect(reason?.sinceMs).toBe(NOW - 60_000);
    expect(reason?.slaAt).toBeNull();
  });

  it('两个命名空间同时存在时优先预算（它带写者留下的一句话说明）', () => {
    const reason = readBlockedReason({
      dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) },
      promoter: promoterConverged(),
    });
    expect(reason?.source).toBe('budget');
  });

  it('形状不对一律当成「没有原因」：null / 标量 / 数组 / 空 reason / 缺命名空间', () => {
    expect(readBlockedReason(null)).toBeNull();
    expect(readBlockedReason(undefined)).toBeNull();
    expect(readBlockedReason('budget_exhausted')).toBeNull();
    expect(readBlockedReason([])).toBeNull();
    expect(readBlockedReason({})).toBeNull();
    expect(readBlockedReason({ dispatch: 'budget' })).toBeNull();
    expect(readBlockedReason({ dispatch: { budget: [] } })).toBeNull();
    expect(readBlockedReason({ dispatch: { budget: { reason: '   ' } } })).toBeNull();
    expect(readBlockedReason({ promoter: { reason: '' } })).toBeNull();
    // 别的写者往同一个 jsonb 里合并的键不算原因。
    expect(readBlockedReason({ output: { ok: true }, dispatch: { attempt: 2 } })).toBeNull();
  });

  it('未知 code 原样保留（供排障），并且被判定为闭集外', () => {
    const reason = readBlockedReason({
      dispatch: { budget: budgetTerminal('some_future_code') },
    });
    expect(reason?.code).toBe('some_future_code');
    expect(isKnownBlockedReasonCode('some_future_code')).toBe(false);
    for (const known of Object.values(BLOCKED_REASON_CODES)) {
      expect(isKnownBlockedReasonCode(known)).toBe(true);
    }
  });

  it('截止时刻列优先、result 副本兜底', () => {
    const reason = readBlockedReason({ dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) } });
    expect(reason).not.toBeNull();
    if (!reason) return;
    expect(blockedReasonSlaAt(reason, iso(120_000))).toBe(iso(120_000));
    expect(blockedReasonSlaAt(reason, null)).toBe(iso(60_000));
    expect(blockedReasonSlaAt(reason, '  ')).toBe(iso(60_000));
    // 推进器没有副本，列缺省时如实返回 null（不编造期限）。
    const promoted = readBlockedReason({ promoter: promoterConverged() });
    expect(promoted).not.toBeNull();
    if (!promoted) return;
    expect(blockedReasonSlaAt(promoted, null)).toBeNull();
  });
});

/**
 * resume / 升级放回只改 state，不清 `result.dispatch.budget`（见 blockedReason.ts 的
 * 注释）——这一组用例钉住「旧原因不许跟着恢复后的节点继续挂着」。
 */
describe('readNodeRunBlockedReason：原因必须与状态自洽', () => {
  const terminalRow = (state: string) => ({
    state,
    result: { dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) } },
  });
  const pendingRow = (state: string) => ({
    state,
    result: { dispatch: { budget: budgetPending() } },
  });

  it('终态原因在 blocked / escalated 上成立', () => {
    expect(readNodeRunBlockedReason(terminalRow('blocked'))).not.toBeNull();
    expect(readNodeRunBlockedReason(terminalRow('escalated'))).not.toBeNull();
  });

  it('暂时态原因在 queued 上成立', () => {
    expect(readNodeRunBlockedReason(pendingRow('queued'))).not.toBeNull();
  });

  it('已恢复成 queued 的节点不再显示旧的终态原因', () => {
    expect(readNodeRunBlockedReason(terminalRow('queued'))).toBeNull();
  });

  it('暂时态原因不会挂在 blocked 上（那说明结果已过期）', () => {
    expect(readNodeRunBlockedReason(pendingRow('blocked'))).toBeNull();
  });

  it('已成功 / 已失败 / 已取消 / 未开始的节点都不显示原因', () => {
    for (const state of ['succeeded', 'failed', 'cancelled', 'created', 'running', 'taken_over']) {
      expect(readNodeRunBlockedReason(terminalRow(state))).toBeNull();
      expect(readNodeRunBlockedReason(pendingRow(state))).toBeNull();
    }
  });

  it('blockedReasonApplies 是唯一判据（终态 / 暂时态两支）', () => {
    const terminal = readBlockedReason({
      dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) },
    });
    const pending = readBlockedReason({ dispatch: { budget: budgetPending() } });
    expect(terminal).not.toBeNull();
    expect(pending).not.toBeNull();
    if (!terminal || !pending) return;
    expect(blockedReasonApplies(terminal, 'blocked')).toBe(true);
    expect(blockedReasonApplies(terminal, 'queued')).toBe(false);
    expect(blockedReasonApplies(pending, 'queued')).toBe(true);
    expect(blockedReasonApplies(pending, 'blocked')).toBe(false);
  });
});

describe('BlockedReasonNote：人话标签与兜底', () => {
  const renderNote = (result: Record<string, unknown>, over: Partial<NodeRun> = {}) =>
    render(<BlockedReasonNote nodeRun={noteOf({ result: resultOf(result), ...over })} nowMs={NOW} />);

  it('五个稳定 code 各一条人话标签，可见文本里不出现裸 code', () => {
    // 每条：code / 词条键 / 该原因成立时的节点状态（终态挂 blocked，暂时态挂 queued）。
    const cases: Array<[string, string, Partial<NodeRun>]> = [
      [BLOCKED_REASON_CODES.budgetExhausted, 'orch.blockedReason.reason.budget_exhausted', {}],
      [BLOCKED_REASON_CODES.budgetAllocationMissing, 'orch.blockedReason.reason.budget_allocation_missing', {}],
      [BLOCKED_REASON_CODES.budgetReservationTimeout, 'orch.blockedReason.reason.budget_reservation_timeout', {}],
      [BLOCKED_REASON_CODES.budgetReservationPending, 'orch.blockedReason.reason.budget_reservation_pending', { state: 'queued' }],
      [BLOCKED_REASON_CODES.queuedWithoutLiveLease, 'orch.blockedReason.reason.queued_without_live_lease', {}],
    ];
    for (const [code, key, over] of cases) {
      const view = renderNote(
        code === BLOCKED_REASON_CODES.queuedWithoutLiveLease
          ? { promoter: promoterConverged() }
          : code === BLOCKED_REASON_CODES.budgetReservationPending
            ? { dispatch: { budget: budgetPending() } }
            : { dispatch: { budget: budgetTerminal(code) } },
        over,
      );
      const note = screen.getByTestId('orch-blocked-reason');
      expect(textOf(note)).toContain(zh(key));
      expect(note.getAttribute('data-code')).toBe(code);
      // data-code 是属性；可见文本里不该再出现枚举值。
      expect(textOf(note)).not.toContain(code);
      view.unmount();
    }
  });

  it('未知 code 显示「未知原因」并把原始 code 放进独立片段', () => {
    renderNote({ dispatch: { budget: budgetTerminal('some_future_code') } });
    const note = screen.getByTestId('orch-blocked-reason');
    expect(textOf(note)).toContain(zh('orch.blockedReason.reason.unknown'));
    const code = screen.getByTestId('orch-blocked-reason-code');
    expect(textOf(code)).toBe(zh('orch.blockedReason.code', { code: 'some_future_code' }));
    // 原始 code 只在那个片段里出现一次，不混进人话句子。
    expect(textOf(note).split('some_future_code')).toHaveLength(2);
  });

  it('终态说「需要人工处理」，暂时态说「自动重试中」', () => {
    const terminal = renderNote({ dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) } });
    expect(textOf(screen.getByTestId('orch-blocked-reason-handling'))).toBe(
      zh('orch.blockedReason.needsHuman'),
    );
    expect(screen.getByTestId('orch-blocked-reason').getAttribute('data-terminal')).toBe('true');
    terminal.unmount();

    renderNote({ dispatch: { budget: budgetPending() } }, { state: 'queued' });
    expect(textOf(screen.getByTestId('orch-blocked-reason-handling'))).toBe(
      zh('orch.blockedReason.retrying'),
    );
    expect(screen.getByTestId('orch-blocked-reason').getAttribute('data-terminal')).toBe('false');
    expect(screen.getByTestId('orch-blocked-reason').getAttribute('data-source')).toBe('budget');
  });

  it('推进器收敛的来源可辨（data-source=promoter）', () => {
    renderNote({ promoter: promoterConverged() });
    const note = screen.getByTestId('orch-blocked-reason');
    expect(note.getAttribute('data-source')).toBe('promoter');
    expect(textOf(note)).toContain(zh('orch.blockedReason.reason.queued_without_live_lease'));
  });

  it('「已卡住多久」走 displayDuration（>=60s 用「n 分 n 秒」词条）', () => {
    renderNote({ dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted, {
      blockedAt: iso(-65_000),
    }) } });
    expect(textOf(screen.getByTestId('orch-blocked-reason-stuck'))).toBe(
      zh('orch.blockedReason.stuckFor', {
        duration: zh('time.duration.minSec', { n: 1, s: 5 }),
      }),
    );
  });

  it('倒计时取列上的 sla_at（不是 result 副本），随注入的时钟前移', () => {
    const result = { dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) } };
    const view = render(
      <BlockedReasonNote nodeRun={noteOf({ result: resultOf(result) })} nowMs={NOW} />,
    );
    expect(screen.getByTestId('orch-blocked-reason-sla').getAttribute('data-overdue')).toBe('false');
    expect(textOf(screen.getByTestId('orch-blocked-reason-sla'))).toBe(
      zh('orch.waiting.remaining', { duration: '01m 30s' }),
    );
    // 列上写 90s、result 副本写 60s：倒计时只认列，换时钟后按 90s 递减。
    view.rerender(
      <BlockedReasonNote
        nodeRun={noteOf({ result: resultOf(result) })}
        nowMs={NOW + 30_000}
      />,
    );
    expect(textOf(screen.getByTestId('orch-blocked-reason-sla'))).toBe(
      zh('orch.waiting.remaining', { duration: '01m 0s' }),
    );
  });

  it('越过截止点进红态（复用等待面板的 --overdue 红态）', () => {
    renderNote(
      { dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) } },
      { slaAt: iso(-5_000) },
    );
    const sla = screen.getByTestId('orch-blocked-reason-sla');
    expect(sla.getAttribute('data-overdue')).toBe('true');
    // slaRemainingInfo 只补零分钟、不补零秒（既有口径，不改它）⇒ 5s 渲染成 "5s"。
    expect(textOf(sla)).toBe(zh('orch.waiting.overdue', { duration: '5s' }));
    expect(sla.className).toContain('acf-orch-wait__sla--overdue');
  });

  it('没有 sla_at 时如实说「未设 SLA」，不编造倒计时', () => {
    renderNote(
      { dispatch: { budget: budgetPending() } },
      { state: 'queued', slaAt: null },
    );
    expect(textOf(screen.getByTestId('orch-blocked-reason-sla-none'))).toBe(
      zh('orch.waiting.noSla'),
    );
    expect(screen.queryByTestId('orch-blocked-reason-stuck')).toBeNull();
  });

  it('没有原因时整块不渲染（「没有原因」≠「原因是空」）', () => {
    const view = render(<BlockedReasonNote nodeRun={noteOf({ result: null })} nowMs={NOW} />);
    expect(screen.queryByTestId('orch-blocked-reason')).toBeNull();
    view.unmount();
    render(
      <BlockedReasonNote
        nodeRun={noteOf({ result: resultOf({ output: { ok: true } }) })}
        nowMs={NOW}
      />,
    );
    expect(screen.queryByTestId('orch-blocked-reason')).toBeNull();
  });
});

/** 挂载点：组件自测通过 ≠ run 详情 / 节点抽屉里真的挂了它。 */
describe('挂载点', () => {
  const blockedNodeRun = (over: Partial<NodeRun> = {}): NodeRun => ({
    ...nodeRun('blocked', T.nr1),
    slaAt: iso(90_000),
    result: resultOf({ dispatch: { budget: budgetTerminal(BLOCKED_REASON_CODES.budgetExhausted) } }),
    ...over,
  });

  const detailOf = (nodeRuns: NodeRun[]): RunDetail => ({ ...run, nodeRuns });

  it('run 详情的节点列表里显示卡住原因', () => {
    renderAt(
      '/',
      '/',
      <RunTracePanel
        runs={[runRow]}
        selectedRunId={T.r1}
        onSelectRun={() => undefined}
        runDetail={detailOf([blockedNodeRun()])}
        spans={[]}
      />,
    );
    const note = screen.getByTestId('orch-blocked-reason');
    expect(textOf(note)).toContain(
      zh('orch.blockedReason.reason.budget_exhausted'),
    );
  });

  it('run 详情里倒计时逐秒推进（父级那只 1s 表真的在走）', () => {
    renderAt(
      '/',
      '/',
      <RunTracePanel
        runs={[runRow]}
        selectedRunId={T.r1}
        onSelectRun={() => undefined}
        runDetail={detailOf([blockedNodeRun()])}
        spans={[]}
      />,
    );
    expect(textOf(screen.getByTestId('orch-blocked-reason-sla'))).toBe(
      zh('orch.waiting.remaining', { duration: '01m 30s' }),
    );
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(textOf(screen.getByTestId('orch-blocked-reason-sla'))).toBe(
      zh('orch.waiting.remaining', { duration: '01m 0s' }),
    );
  });

  it('run 详情的节点没有任何原因时不出现该块', () => {
    renderAt(
      '/',
      '/',
      <RunTracePanel
        runs={[runRow]}
        selectedRunId={T.r1}
        onSelectRun={() => undefined}
        runDetail={detailOf([nodeRun('blocked', T.nr1)])}
        spans={[]}
      />,
    );
    expect(screen.queryByTestId('orch-blocked-reason')).toBeNull();
  });

  it('已成功但有旧原因的节点不被标成卡住（resume 不清 result）', () => {
    renderAt(
      '/',
      '/',
      <RunTracePanel
        runs={[runRow]}
        selectedRunId={T.r1}
        onSelectRun={() => undefined}
        runDetail={detailOf([blockedNodeRun({ state: 'succeeded' })])}
        spans={[]}
      />,
    );
    expect(screen.queryByTestId('orch-blocked-reason')).toBeNull();
  });

  it('图详情页的节点抽屉里显示卡住原因', () => {
    renderAt(
      '/',
      '/',
      <NodeDetailDrawer
        node={node(T.nr1, 'employee-a', 'agent_run')}
        nodeRuns={[blockedNodeRun()]}
        runDetail={null}
        onClose={() => undefined}
        onActionDone={() => undefined}
        onActionError={() => undefined}
      />,
    );
    const note = screen.getByTestId('orch-blocked-reason');
    expect(note.getAttribute('data-source')).toBe('budget');
    expect(textOf(note)).toContain(
      zh('orch.blockedReason.reason.budget_exhausted'),
    );
  });

  it('节点抽屉里推进器收敛的节点同样可见', () => {
    renderAt(
      '/',
      '/',
      <NodeDetailDrawer
        node={node(T.nr1, 'employee-a', 'agent_run')}
        nodeRuns={[
          blockedNodeRun({
            result: resultOf({ promoter: promoterConverged() }),
            slaAt: null,
          }),
        ]}
        runDetail={null}
        onClose={() => undefined}
        onActionDone={() => undefined}
        onActionError={() => undefined}
      />,
    );
    const note = screen.getByTestId('orch-blocked-reason');
    expect(note.getAttribute('data-source')).toBe('promoter');
    expect(textOf(note)).toContain(
      zh('orch.blockedReason.reason.queued_without_live_lease'),
    );
  });
});
