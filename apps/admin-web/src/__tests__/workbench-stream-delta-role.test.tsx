/**
 * 工作台 SSE 增量拼接：真实后端 `delta` 帧没有 seq（AgentDeltaFrame），
 * 首个 token 必须在「最后一条消息之后」新开 assistant 步骤，不能写进 user 步骤。
 *
 * 反证（修复前）：`applyWorkbenchFrame` 无 seq 时直接取 `steps[last].seq`，
 * 于是 user 气泡变成「请汇总今天的巡检」+「好的，我先读取数据」，
 * 时间线里没有 assistant 消息；下面断言在旧实现上必红。
 *
 * 同时覆盖显式 seq 与不同 role 步骤冲突（事件 seq 与 step seq 是两个命名空间），
 * 以及 reasoning_delta / assistant token 的分流；验收级别：单测 / 纯函数（无 DOM、无网络）。
 */
import { describe, expect, it } from 'vitest';
import { applyWorkbenchFrame } from '../pages/workbench/stream';
import type { WorkbenchSessionDetail } from '../pages/workbench/types';

function detailWithUserStep(): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-delta-role',
    kind: 'chat',
    status: 'running',
    steps: [{ seq: 1, role: 'user', content: '请汇总今天的巡检' }],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
  };
}

describe('工作台 SSE delta 的落点与 role 分流', () => {
  it('首个 token 新建 assistant 步骤，原有 user 步骤内容不被污染', () => {
    const next = applyWorkbenchFrame(detailWithUserStep(), {
      type: 'token_delta',
      text: '好的，我先读取数据',
    });

    expect(next.steps).toHaveLength(2);
    expect(next.steps[0]).toMatchObject({ seq: 1, role: 'user', content: '请汇总今天的巡检' });
    expect(next.steps[1]).toMatchObject({ seq: 2, role: 'assistant', content: '好的，我先读取数据' });
  });

  it('后续 token 续写同一条 assistant 步骤，而不是每个 token 新建一步', () => {
    const first = applyWorkbenchFrame(detailWithUserStep(), {
      type: 'token_delta',
      text: '好的',
    });
    const second = applyWorkbenchFrame(first, {
      type: 'token_delta',
      text: '，正在处理',
    });

    const assistants = second.steps.filter((step) => step.role === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({ seq: 2, content: '好的，正在处理' });
    expect(second.steps.find((step) => step.role === 'user')?.content).toBe('请汇总今天的巡检');
  });

  it('显式 seq 命中 user 步骤时，尾部同 role assistant 内容保留并追加', () => {
    const base: WorkbenchSessionDetail = {
      ...detailWithUserStep(),
      steps: [
        { seq: 1, role: 'user', content: '问题' },
        { seq: 2, role: 'assistant', content: '已有回答' },
      ],
    };

    const next = applyWorkbenchFrame(base, {
      type: 'token_delta',
      seq: 1,
      text: '继续',
    });

    expect(next.steps.find((step) => step.seq === 1)).toMatchObject({ role: 'user', content: '问题' });
    expect(next.steps.find((step) => step.seq === 2)).toMatchObject({
      role: 'assistant',
      content: '已有回答继续',
    });
  });

  it('reasoning_delta 与 assistant token 各自成步，不互相覆盖', () => {
    const reasoning = applyWorkbenchFrame(detailWithUserStep(), {
      type: 'reasoning_delta',
      text: '先分析',
    });
    const assistant = applyWorkbenchFrame(reasoning, {
      type: 'token_delta',
      text: '结论',
    });
    const continued = applyWorkbenchFrame(assistant, {
      type: 'token_delta',
      text: '，完成',
    });

    expect(continued.steps).toEqual([
      expect.objectContaining({ seq: 1, role: 'user', content: '请汇总今天的巡检' }),
      expect.objectContaining({ seq: 2, role: 'reasoning', content: '先分析' }),
      expect.objectContaining({ seq: 3, role: 'assistant', content: '结论，完成' }),
    ]);
  });
});
