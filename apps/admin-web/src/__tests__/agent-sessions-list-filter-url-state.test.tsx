/**
 * R33 §7：积压深链（attention=backlog）下切换 status / 卡住筛选必须退出 backlog。
 *
 * 积压分支按 `/agent/sessions/backlogged` 的 id 快照客户端分页、只认 kind；旧补丁不清
 * attention 时 URL 里 status/stalled 已变、列表却仍是积压集合（筛选被静默忽略）。
 * 这里直接固定 hook 的 URL 补丁口径；页面级「普通列表请求 + hasFilters/空态一致」
 * 见 agent-sessions-backlog-states.test.tsx 的 (e)(f)。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useAgentListUrlState } from '../hooks/useAgentListUrlState';

let lastSearch = '';
function SearchProbe() {
  const { search } = useLocation();
  lastSearch = search;
  return null;
}

function Harness() {
  const state = useAgentListUrlState();
  return (
    <>
      <SearchProbe />
      <button onClick={() => state.filterStatus('running')}>status-running</button>
      <button onClick={() => state.filterStatus(undefined)}>status-clear</button>
      <button onClick={() => state.showStalled()}>stalled</button>
      <button onClick={() => state.filterKind('incident')}>kind-incident</button>
      <button onClick={() => state.clearFilters()}>clear-filters</button>
      <output data-testid="parsed">
        {JSON.stringify({
          page: state.page,
          kind: state.kindFilter ?? null,
          status: state.statusFilter ?? null,
          stalledOnly: state.stalledOnly,
        })}
      </output>
    </>
  );
}

function renderAt(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Harness />
    </MemoryRouter>,
  );
}

function query(): URLSearchParams {
  return new URLSearchParams(lastSearch);
}

function parsed() {
  return JSON.parse(screen.getByTestId('parsed').textContent ?? '{}');
}

afterEach(() => {
  cleanup();
});

describe('useAgentListUrlState：status/stalled 补丁退出积压深链', () => {
  it('filterStatus 清 attention、清 stalled/page、写 status，并保留 kind 等无关参数', () => {
    renderAt('/agent-sessions?attention=backlog&stalled=1&page=3&kind=incident&from=oncall');
    fireEvent.click(screen.getByText('status-running'));

    const q = query();
    expect([q.get('attention'), q.get('status'), q.get('stalled'), q.get('page'), q.get('kind'), q.get('from')])
      .toEqual([null, 'running', null, null, 'incident', 'oncall']);
    expect(parsed()).toEqual({ page: 1, kind: 'incident', status: 'running', stalledOnly: false });
  });

  it('showStalled 清 attention、清 status/page、写 stalled=1，并保留 kind/pageSize', () => {
    renderAt('/agent-sessions?attention=backlog&status=waiting_input&page=3&pageSize=50&kind=incident&from=oncall');
    fireEvent.click(screen.getByText('stalled'));

    const q = query();
    expect([q.get('attention'), q.get('stalled'), q.get('status'), q.get('page'), q.get('kind'), q.get('pageSize'), q.get('from')])
      .toEqual([null, '1', null, null, 'incident', '50', 'oncall']);
    expect(parsed()).toEqual({ page: 1, kind: 'incident', status: null, stalledOnly: true });
  });

  it('filterStatus(undefined)（清空状态下拉）同样退出积压，且不残留其它筛选', () => {
    renderAt('/agent-sessions?attention=backlog&status=pending&stalled=1&page=2');
    fireEvent.click(screen.getByText('status-clear'));

    const q = query();
    expect([q.get('attention'), q.get('status'), q.get('stalled'), q.get('page')])
      .toEqual([null, null, null, null]);
    expect(parsed()).toEqual({ page: 1, kind: null, status: null, stalledOnly: false });
  });

  it('filterKind 保持现状：不改写 attention（kind 仍是积压视图内的收窄条件）', () => {
    renderAt('/agent-sessions?attention=backlog&status=pending&page=3');
    fireEvent.click(screen.getByText('kind-incident'));

    const q = query();
    expect([q.get('attention'), q.get('kind'), q.get('status'), q.get('page')])
      .toEqual(['backlog', 'incident', 'pending', null]);
    expect(parsed()).toEqual({ page: 1, kind: 'incident', status: 'pending', stalledOnly: false });
  });

  it('clearFilters 既有语义保留：attention/kind/status/stalled/page 全清，无关参数不动', () => {
    renderAt('/agent-sessions?attention=backlog&kind=incident&status=pending&stalled=1&page=3&pageSize=50&from=oncall');
    fireEvent.click(screen.getByText('clear-filters'));

    const q = query();
    expect([q.get('attention'), q.get('kind'), q.get('status'), q.get('stalled'), q.get('page'), q.get('pageSize'), q.get('from')])
      .toEqual([null, null, null, null, null, '50', 'oncall']);
    expect(parsed()).toEqual({ page: 1, kind: null, status: null, stalledOnly: false });
  });
});
