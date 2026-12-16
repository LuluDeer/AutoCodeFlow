/** 保留组件、真实 orchestrationApi 和 Axios 的 JSON 序列化，仅在传输适配器截获请求。 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../api/client';
import InterventionActions from '../components/InterventionActions';
import RunActions from '../components/RunActions';
import { nodeRun, T } from './helpers';

const originalAdapter = client.defaults.adapter;
const requests: { method?: string; url?: string; body: unknown }[] = [];
const reason = '人工核实';
const expectedFencingToken = '9007199254740993';
const base = { reason, idempotencyKey: expect.stringMatching(/^\S{8,256}$/) };

beforeEach(() => {
  requests.length = 0;
  client.defaults.adapter = async (config) => {
    requests.push({ method: config.method, url: config.url, body: JSON.parse(config.data) });
    return { config, data: {}, headers: {}, status: 200, statusText: 'OK' };
  };
});

afterEach(() => {
  cleanup();
  client.defaults.adapter = originalAdapter;
});

function fillAndConfirm(kind: 'intervention' | 'run-action') {
  const dialog = within(screen.getByTestId(`orch-${kind}-dialog`));
  fireEvent.change(dialog.getByTestId(`orch-${kind}-reason`), { target: { value: ` ${reason} ` } });
  fireEvent.click(dialog.getByRole('button', { name: '确认执行' }));
}

describe('节点、升级与整 run 的实际 POST 契约', () => {
  it.each([
    ['running', 'pause', {}],
    ['failed', 'retry', { expectedFencingToken }],
    ['failed', 'reassign', { expectedFencingToken, toEmployeeId: T.e1 }],
    ['running', 'takeover', { expectedFencingToken }],
    ['blocked', 'resume', {}],
    ['blocked', 'cancel', {}],
    ['escalated', 'takeover', { action: 'takeover' }],
    ['escalated', 'cancel', { action: 'cancel' }],
    ['escalated', 'resume', { action: 'resume' }],
  ] as const)('%s → %s：路径用实例 id，体内用所属 runId，不夹带其它动作的字段', async (state, action, extra) => {
    // 让实例、定义、所属运行的三个 ID 都不同，避免把 fixture 默认值当成契约。
    const instance = nodeRun(state, T.nr2);
    const onRefetch = vi.fn();
    render(<InterventionActions run={instance} onRefetch={onRefetch} onError={vi.fn()} />);
    fireEvent.click(screen.getByTestId(`orch-act-${action}`));
    const token = screen.queryByTestId('orch-intervention-token');
    if (token) {
      const value = 'expectedFencingToken' in extra ? ` ${expectedFencingToken} ` : '  ';
      fireEvent.change(token, { target: { value } });
    }
    if (action === 'reassign') {
      fireEvent.change(screen.getByTestId('orch-intervention-target'), { target: { value: ` ${T.e1} ` } });
    }
    fillAndConfirm('intervention');
    await waitFor(() => expect(onRefetch).toHaveBeenCalledTimes(1));
    const endpoint = state === 'escalated' ? 'escalation-disposition' : action;
    expect(requests).toEqual([{
      method: 'post',
      url: `/orchestration/nodes/${T.nr2}/${endpoint}`,
      body: { ...base, runId: T.r1, ...extra },
    }]);
  });

  it.each(['pause', 'resume', 'cancel'])('整 run %s 仍只在路径指定 runId', async (action) => {
    const onRefetch = vi.fn();
    const state = action === 'resume' ? 'paused' : 'running';
    render(<RunActions runId={T.r1} state={state} onRefetch={onRefetch} onError={vi.fn()} />);
    fireEvent.click(screen.getByTestId(`orch-run-act-${action}`));
    fillAndConfirm('run-action');
    await waitFor(() => expect(onRefetch).toHaveBeenCalledTimes(1));
    expect(requests).toEqual([{
      method: 'post',
      url: `/orchestration/runs/${T.r1}/${action}`,
      body: base,
    }]);
  });
});
