/** P4-C 组件测试共用夹具与渲染辅助（本文件不是 spec，不会被 vitest 当测试跑）。 */
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import i18n from '../../../i18n';
// 组件测试直渲页面（不经过 router），在此复刻 router 挂出的 i18n 桥。
(globalThis as unknown as Record<string, unknown>).__ACF_I18N__ = i18n;
import { orchestrationApi } from '../api';
import type { GraphDto, GraphNode, GraphRow, NodeRun, RunDto, RunRow, TraceSpan } from '../api';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

export const T = {
  g1: '11111111-1111-4111-8111-111111111111',
  g2: '22222222-2222-4222-8222-222222222222',
  r1: '33333333-3333-4333-8333-333333333333',
  nr1: '44444444-4444-4444-8444-444444444444',
  nr2: '55555555-5555-4555-8555-555555555555',
  e1: '66666666-6666-4666-8666-666666666666',
  s1: '77777777-7777-4777-8777-777777777777',
};

export const node = (id: string, key: string, nodeType: GraphNode['nodeType']): GraphNode => ({
  id,
  graphId: T.g1,
  nodeKey: key,
  nodeType,
  config: {},
  joinPolicy: null,
  maxAttempts: 1,
  slaMs: null,
  createdAt: '2026-12-14T01:00:00.000Z',
});

export const graph: GraphDto = {
  id: T.g1,
  name: 'Three employees and approval',
  version: 1,
  status: 'active',
  dedupeKey: 'p4c-demo-v1',
  ownerEmployeeId: T.e1,
  spec: {},
  createdAt: '2026-12-14T01:00:00.000Z',
  updatedAt: '2026-12-14T02:00:00.000Z',
  nodes: [
    node(T.nr1, 'employee-a', 'employee_node'),
    node(T.nr2, 'approval-1', 'human_approval'),
  ],
  edges: [
    {
      id: T.s1,
      graphId: T.g1,
      fromNodeId: T.nr1,
      toNodeId: T.nr2,
      branchKey: 'approved',
      // 生成契约把 condition 收成 Record<string, never>（空对象）；测试夹具注入真实
      // 服务端会下发的键，仅在此处 cast，不伪造生产字段类型。
      condition: { verdict: 'allow' } as unknown as Record<string, never>,
      createdAt: '2026-12-14T01:10:00.000Z',
    },
  ],
};

export const graphRow: GraphRow = {
  id: T.g1,
  name: graph.name,
  version: 1,
  status: 'active',
  dedupeKey: graph.dedupeKey,
  createdAt: graph.createdAt,
  updatedAt: graph.updatedAt,
};

export const runRow: RunRow = {
  id: T.r1,
  graphId: T.g1,
  status: 'blocked',
  traceId: 'trace-1',
  createdAt: '2026-12-14T01:20:00.000Z',
};

export const nodeRun = (state: NodeRun['state'], id = T.nr1): NodeRun => ({
  id,
  runId: T.r1,
  nodeId: T.nr1,
  state,
  attempt: 1,
  dedupeKey: `nr-${id}`,
  checkpointSeq: 2,
  inputSnapshot: {},
  result: null,
  assignedEmployeeId: null,
  assignedCloneId: null,
  budgetAllocationId: null,
  ownerUserId: null,
  joinPolicy: null,
  slaAt: '2026-12-14T02:00:00.000Z',
  startedAt: '2026-12-14T01:21:00.000Z',
  finishedAt: null,
});

export const run: RunDto = {
  id: T.r1,
  graphId: T.g1,
  graphVersion: 1,
  rootWorkItemId: T.e1,
  traceId: 'trace-1',
  state: 'blocked',
  idempotencyKey: 'idem-1',
  contextSnapshot: {},
  startedAt: '2026-12-14T01:20:00.000Z',
  finishedAt: null,
  createdAt: '2026-12-14T01:20:00.000Z',
  nodeRuns: [nodeRun('blocked')],
};

export const span: TraceSpan = {
  id: T.s1,
  traceId: 'trace-1',
  spanId: 'span-1',
  parentSpanId: null,
  runId: T.r1,
  nodeRunId: T.nr1,
  agentRunId: null,
  sessionId: null,
  workItemId: null,
  employeeId: null,
  cloneId: null,
  principalId: null,
  brainVersion: null,
  managerEmployeeId: null,
  humanOwnerUserId: null,
  kind: 'intervention',
  payload: {},
  correlationId: null,
  startedAt: '2026-12-14T01:22:00.000Z',
  endedAt: '2026-12-14T01:23:00.000Z',
};

/** 把顶层页面挂到指定路径，并把跳转落到可断言的 LocationProbe。 */
export function renderAt(initialPath: string, routePath: string, ui: ReactElement) {
  function LocationProbe() {
    const location = useLocation();
    return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
  }
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path={routePath} element={ui} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

export function resetApiMock() {
  vi.mocked(orchestrationApi.listGraphs).mockReset();
  vi.mocked(orchestrationApi.createGraph).mockReset();
  vi.mocked(orchestrationApi.getGraph).mockReset();
  vi.mocked(orchestrationApi.listRuns).mockReset();
  vi.mocked(orchestrationApi.getRun).mockReset();
  vi.mocked(orchestrationApi.getTrace).mockReset();
  vi.mocked(orchestrationApi.pauseRun).mockReset();
  vi.mocked(orchestrationApi.resumeRun).mockReset();
  vi.mocked(orchestrationApi.nodeAction).mockReset();
  vi.mocked(orchestrationApi.listGraphs).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 50 });
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 50 });
  vi.mocked(orchestrationApi.getGraph).mockResolvedValue(graph);
  vi.mocked(orchestrationApi.getRun).mockResolvedValue(run);
  vi.mocked(orchestrationApi.getTrace).mockResolvedValue([span]);
  vi.mocked(orchestrationApi.createGraph).mockResolvedValue(graph);
  // 干预写面默认成功且无响应体：用例只断言「发了什么」和「是否重拉」。
  vi.mocked(orchestrationApi.pauseRun).mockResolvedValue(undefined);
  vi.mocked(orchestrationApi.resumeRun).mockResolvedValue(undefined);
  vi.mocked(orchestrationApi.nodeAction).mockResolvedValue(undefined);
  // R30 作者流写面：旧 spec 的 vi.mock 工厂里不一定有这三个函数，存在才重置。
  if (typeof orchestrationApi.addGraphNode === 'function') {
    vi.mocked(orchestrationApi.addGraphNode).mockReset();
    vi.mocked(orchestrationApi.addGraphNode).mockResolvedValue(node(T.nr1, 'new-node', 'script'));
  }
  if (typeof orchestrationApi.addGraphEdge === 'function') {
    vi.mocked(orchestrationApi.addGraphEdge).mockReset();
    vi.mocked(orchestrationApi.addGraphEdge).mockResolvedValue({
      id: T.s1,
      graphId: T.g1,
      fromNodeId: T.nr1,
      toNodeId: T.nr2,
      branchKey: null,
      condition: {} as Record<string, never>,
      createdAt: '2026-12-14T01:30:00.000Z',
    });
  }
  if (typeof orchestrationApi.startGraphRun === 'function') {
    vi.mocked(orchestrationApi.startGraphRun).mockReset();
    vi.mocked(orchestrationApi.startGraphRun).mockResolvedValue(run);
  }
  // P4-E 升级处置：老用例的 vi.mock 工厂里没有这两个函数（滚动升级窗口），
  // 存在才重置——否则 helpers 会替每个 spec 决定它必须 mock 什么。
  if (typeof orchestrationApi.disposeEscalation === 'function') {
    vi.mocked(orchestrationApi.disposeEscalation).mockReset();
    vi.mocked(orchestrationApi.disposeEscalation).mockResolvedValue(undefined);
  }
  if (typeof orchestrationApi.listEscalationPending === 'function') {
    vi.mocked(orchestrationApi.listEscalationPending).mockReset();
    // 默认「没有待处置」：面板不渲染，避免干扰其它用例的断言。
    vi.mocked(orchestrationApi.listEscalationPending).mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 5,
    });
  }
}

export function httpError(status: number, message = 'request failed') {
  return Object.assign(new Error(message), { __status: status, message });
}

export { cleanup };
