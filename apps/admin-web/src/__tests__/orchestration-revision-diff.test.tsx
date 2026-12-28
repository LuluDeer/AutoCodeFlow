import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { client } from '../api/client';
import {
  createOrchestrationRevisionSnapshot,
  getOrchestrationRevisionDiff,
  listOrchestrationRevisions,
  rollbackOrchestrationRevision,
  type OrchestrationGraphRevisionDiffResponse,
  type OrchestrationGraphRevisionItem,
  type OrchestrationGraphRevisionListResponse,
  type OrchestrationGraphRevisionRollbackResponse,
} from '../api/orchestrationRevisions';
import { setLanguage } from '../i18n';
import OrchestrationRevisionDiffDrawer from '../pages/orchestration/components/OrchestrationRevisionDiffDrawer';
import { message } from '../utils/toast';

// jsdom shims required by Ant Design 6 components (Drawer/Select/Popconfirm)
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

const GRAPH_ID = 'graph-1111-2222-3333-444444444444';

const REVISION_V1: OrchestrationGraphRevisionItem = {
  id: 'rev-1',
  graphId: GRAPH_ID,
  version: 1,
  changeNote: '上线基线版本（含人工审批闸门）',
  actorUserId: 101,
  nodeCount: 3,
  edgeCount: 2,
  createdAt: '2026-04-01T08:00:00Z',
};

const REVISION_V2: OrchestrationGraphRevisionItem = {
  id: 'rev-2',
  graphId: GRAPH_ID,
  version: 2,
  changeNote: '放宽超时并切换分配员工',
  actorUserId: 102,
  nodeCount: 4,
  edgeCount: 3,
  createdAt: '2026-04-02T10:30:00Z',
};

const REVISION_LIST_V2: OrchestrationGraphRevisionListResponse = {
  graphId: GRAPH_ID,
  currentVersion: 2,
  items: [REVISION_V2, REVISION_V1],
};

const SAMPLE_DIFF_V1_TO_V2: OrchestrationGraphRevisionDiffResponse = {
  graphId: GRAPH_ID,
  fromVersion: 1,
  toVersion: 2,
  hasChanges: true,
  // Intentionally unsorted to verify high -> medium -> info ordering
  riskAlerts: [
    {
      severity: 'info',
      code: 'EDGE_MAPPING_EXTENDED',
      messageZh: '边交接映射新增了 releaseNotes 字段',
      messageEn: 'Edge input mapping added releaseNotes field',
    },
    {
      severity: 'high',
      code: 'APPROVAL_GATE_REMOVED',
      messageZh: '移除了高危发布节点的人工审批闸门',
      messageEn: 'Removed human approval gate on high-risk release node',
    },
    {
      severity: 'medium',
      code: 'SLA_TIMEOUT_RELAXED',
      messageZh: '节点超时时间从 60000ms 放宽至 300000ms',
      messageEn: 'Node SLA timeout relaxed from 60000ms to 300000ms',
    },
  ],
  addedNodes: [
    {
      nodeKey: 'notify_ops',
      label: '通知值班群',
      kind: 'script',
      config: { channel: 'ops-alert' },
    },
  ],
  removedNodes: [
    {
      nodeKey: 'release_approval',
      label: '生产发布审批',
      kind: 'human_approval',
      config: { approvers: ['release-lead'] },
    },
  ],
  modifiedNodes: [
    {
      nodeKey: 'deploy_worker',
      label: '自动发布执行',
      fieldChanges: [
        { field: 'config.requireApproval', before: true, after: false },
        { field: 'slaMs', before: 60000, after: 300000 },
        { field: 'config.assignedEmployeeId', before: 'emp-sre-01', after: 'emp-ops-02' },
      ],
    },
  ],
  addedEdges: [
    {
      edgeKey: 'deploy_worker->notify_ops',
      fromNodeKey: 'deploy_worker',
      toNodeKey: 'notify_ops',
      condition: { status: 'succeeded' },
      inputMapping: { summary: '$.output.summary' },
    },
  ],
  removedEdges: [
    {
      edgeKey: 'build->release_approval',
      fromNodeKey: 'build',
      toNodeKey: 'release_approval',
      condition: { ok: true },
    },
  ],
  modifiedEdges: [
    {
      edgeKey: 'build->deploy_worker',
      fromNodeKey: 'build',
      toNodeKey: 'deploy_worker',
      fieldChanges: [
        {
          field: 'condition',
          before: { approval: 'granted' },
          after: { branch: 'main' },
        },
        {
          field: 'inputMapping',
          before: { artifactId: '$.build.id' },
          after: { artifactId: '$.build.id', releaseNotes: '$.build.notes' },
        },
      ],
    },
  ],
};

describe('orchestrationRevisions API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('aligns all 4 HTTP endpoints and tolerates revisions fallback field', async () => {
    const getSpy = vi.spyOn(client, 'get');
    const postSpy = vi.spyOn(client, 'post');

    // 1. GET /revisions with fallback `revisions` key
    getSpy.mockResolvedValueOnce({
      graphId: GRAPH_ID,
      currentVersion: 2,
      revisions: [REVISION_V2, REVISION_V1],
    });
    const listRes = await listOrchestrationRevisions(GRAPH_ID);
    expect(getSpy).toHaveBeenCalledWith(
      `/orchestration-graphs/${GRAPH_ID}/revisions`,
      {},
    );
    expect(listRes.currentVersion).toBe(2);
    expect(listRes.items).toHaveLength(2);

    // 2. POST /revisions/snapshot
    postSpy.mockResolvedValueOnce(REVISION_V2);
    const snapRes = await createOrchestrationRevisionSnapshot(GRAPH_ID, {
      changeNote: '  pre-release  ',
    });
    expect(postSpy).toHaveBeenCalledWith(
      `/orchestration-graphs/${GRAPH_ID}/revisions/snapshot`,
      { changeNote: 'pre-release' },
      {},
    );
    expect(snapRes.version).toBe(2);

    // 3. GET /revisions/diff?from=<v1>&to=<v2>
    getSpy.mockResolvedValueOnce(SAMPLE_DIFF_V1_TO_V2);
    const diffRes = await getOrchestrationRevisionDiff(GRAPH_ID, { from: 1, to: 2 });
    expect(getSpy).toHaveBeenCalledWith(
      `/orchestration-graphs/${GRAPH_ID}/revisions/diff`,
      { params: { from: 1, to: 2 } },
    );
    expect(diffRes.hasChanges).toBe(true);

    // 4. POST /revisions/:version/rollback
    const rollbackPayload: OrchestrationGraphRevisionRollbackResponse = {
      graphId: GRAPH_ID,
      previousVersion: 2,
      rolledBackToVersion: 1,
      newVersion: 3,
      revisionId: 'rev-3',
      restoredNodeCount: 3,
      restoredEdgeCount: 2,
      createdAt: '2026-04-03T09:00:00Z',
    };
    postSpy.mockResolvedValueOnce(rollbackPayload);
    const rbRes = await rollbackOrchestrationRevision(GRAPH_ID, 1, {
      changeNote: '恢复审批闸门',
    });
    expect(postSpy).toHaveBeenCalledWith(
      `/orchestration-graphs/${GRAPH_ID}/revisions/1/rollback`,
      { changeNote: '恢复审批闸门' },
      {},
    );
    expect(rbRes.newVersion).toBe(3);
  });
});

describe('OrchestrationRevisionDiffDrawer', () => {
  beforeEach(async () => {
    vi.spyOn(message, 'success').mockImplementation((() => undefined) as never);
    vi.spyOn(message, 'error').mockImplementation((() => undefined) as never);
    await act(async () => {
      await setLanguage('zh');
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('loads revision timeline, renders sorted risk alerts and semantic node/edge field diffs', async () => {
    const getSpy = vi.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/revisions')) return REVISION_LIST_V2;
      if (url.endsWith('/revisions/diff')) return SAMPLE_DIFF_V1_TO_V2;
      throw new Error(`Unexpected GET ${url}`);
    });

    render(
      <OrchestrationRevisionDiffDrawer
        open
        graphId={GRAPH_ID}
        graphName="生产发布编排图"
        currentVersion={2}
        onClose={vi.fn()}
      />,
    );

    // Timeline & diff auto-loaded with from=1, to=2
    await waitFor(() => {
      expect(screen.getByTestId('orch-rev-item-v2')).toBeTruthy();
      expect(screen.getByTestId('orch-rev-item-v1')).toBeTruthy();
      expect(screen.getByTestId('orch-diff-node-modified-deploy_worker')).toBeTruthy();
    });

    expect(getSpy).toHaveBeenCalledWith(
      `/orchestration-graphs/${GRAPH_ID}/revisions/diff`,
      expect.objectContaining({ params: { from: 1, to: 2 } }),
    );

    // Risk alerts ordered high -> medium -> info
    const alertsRegion = screen.getByTestId('orch-rev-risk-alerts');
    const alertsText = alertsRegion.textContent ?? '';
    expect(alertsText.indexOf('APPROVAL_GATE_REMOVED')).toBeLessThan(
      alertsText.indexOf('SLA_TIMEOUT_RELAXED'),
    );
    expect(alertsText.indexOf('SLA_TIMEOUT_RELAXED')).toBeLessThan(
      alertsText.indexOf('EDGE_MAPPING_EXTENDED'),
    );

    // Semantic node cards: added / modified (approval, timeout, employee) / removed
    expect(screen.getByTestId('orch-diff-node-added-notify_ops')).toBeTruthy();
    expect(screen.getByTestId('orch-diff-node-removed-release_approval')).toBeTruthy();

    const modNode = screen.getByTestId('orch-diff-node-modified-deploy_worker');
    expect(within(modNode).getByText('config.requireApproval')).toBeTruthy();
    expect(within(modNode).getByText('60000')).toBeTruthy();
    expect(within(modNode).getByText('300000')).toBeTruthy();
    expect(within(modNode).getByText('emp-sre-01')).toBeTruthy();
    expect(within(modNode).getByText('emp-ops-02')).toBeTruthy();

    // Semantic edge cards: added / modified (condition + inputMapping) / removed
    expect(screen.getByTestId('orch-diff-edge-added-deploy_worker->notify_ops')).toBeTruthy();
    expect(screen.getByTestId('orch-diff-edge-removed-build->release_approval')).toBeTruthy();
    const modEdge = screen.getByTestId('orch-diff-edge-modified-build->deploy_worker');
    expect(within(modEdge).getByText('condition')).toBeTruthy();
    expect(within(modEdge).getByText('inputMapping')).toBeTruthy();
    expect(modEdge.textContent).toContain('releaseNotes');

    // Swap A/B triggers diff request with reversed version pair
    fireEvent.click(screen.getByTestId('orch-rev-swap-btn'));
    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith(
        `/orchestration-graphs/${GRAPH_ID}/revisions/diff`,
        expect.objectContaining({ params: { from: 2, to: 1 } }),
      );
    });
  });

  it('saves a manual snapshot in one click and invokes onSnapshotCreated', async () => {
    const revV3: OrchestrationGraphRevisionItem = {
      id: 'rev-3',
      graphId: GRAPH_ID,
      version: 3,
      changeNote: '发布前人工基线',
      actorUserId: 105,
      nodeCount: 4,
      edgeCount: 3,
      createdAt: '2026-04-03T11:00:00Z',
    };

    let listCallCount = 0;
    vi.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/revisions')) {
        listCallCount += 1;
        return listCallCount === 1
          ? REVISION_LIST_V2
          : { graphId: GRAPH_ID, currentVersion: 3, items: [revV3, REVISION_V2, REVISION_V1] };
      }
      if (url.endsWith('/revisions/diff')) {
        return { ...SAMPLE_DIFF_V1_TO_V2, fromVersion: 2, toVersion: 3 };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const postSpy = vi.spyOn(client, 'post').mockResolvedValueOnce(revV3);
    const onSnapshotCreated = vi.fn();

    render(
      <OrchestrationRevisionDiffDrawer
        open
        graphId={GRAPH_ID}
        onClose={vi.fn()}
        onSnapshotCreated={onSnapshotCreated}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orch-rev-item-v2')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('orch-rev-snapshot-note-input'), {
      target: { value: '发布前人工基线' },
    });
    fireEvent.click(screen.getByTestId('orch-rev-save-snapshot-btn'));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        `/orchestration-graphs/${GRAPH_ID}/revisions/snapshot`,
        { changeNote: '发布前人工基线' },
        expect.objectContaining({ skipGlobalToast: true }),
      );
      expect(onSnapshotCreated).toHaveBeenCalledWith(revV3);
      expect(screen.getByTestId('orch-rev-item-v3')).toBeTruthy();
    });
  });

  it('shows Popconfirm safety notice on rollback and fires onRolledBack after confirmation', async () => {
    const rollbackResult: OrchestrationGraphRevisionRollbackResponse = {
      graphId: GRAPH_ID,
      previousVersion: 2,
      rolledBackToVersion: 1,
      newVersion: 3,
      revisionId: 'rev-3',
      restoredNodeCount: 3,
      restoredEdgeCount: 2,
      createdAt: '2026-04-03T12:00:00Z',
    };
    const revV3: OrchestrationGraphRevisionItem = {
      id: 'rev-3',
      graphId: GRAPH_ID,
      version: 3,
      changeNote: '回滚至 v1 恢复审批闸门',
      actorUserId: 101,
      nodeCount: 3,
      edgeCount: 2,
      createdAt: '2026-04-03T12:00:00Z',
    };

    let listCallCount = 0;
    vi.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/revisions')) {
        listCallCount += 1;
        return listCallCount === 1
          ? REVISION_LIST_V2
          : { graphId: GRAPH_ID, currentVersion: 3, items: [revV3, REVISION_V2, REVISION_V1] };
      }
      if (url.endsWith('/revisions/diff')) {
        return SAMPLE_DIFF_V1_TO_V2;
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const postSpy = vi.spyOn(client, 'post').mockResolvedValueOnce(rollbackResult);
    const onRolledBack = vi.fn();

    render(
      <OrchestrationRevisionDiffDrawer
        open
        graphId={GRAPH_ID}
        onClose={vi.fn()}
        onRolledBack={onRolledBack}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orch-rev-rollback-btn-v1')).toBeTruthy();
    });

    // Open Popconfirm on historical revision v1
    fireEvent.click(screen.getByTestId('orch-rev-rollback-btn-v1'));

    await waitFor(() => {
      expect(
        screen.getByText(/生成新版本号回滚，不影响在途历史运行实例/),
      ).toBeTruthy();
    });

    // Optional rollback note + confirm
    fireEvent.change(screen.getByTestId('orch-rev-rollback-note-v1'), {
      target: { value: '回滚至 v1 恢复审批闸门' },
    });
    fireEvent.click(screen.getByTestId('orch-rev-rollback-confirm-v1'));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        `/orchestration-graphs/${GRAPH_ID}/revisions/1/rollback`,
        { changeNote: '回滚至 v1 恢复审批闸门' },
        expect.objectContaining({ skipGlobalToast: true }),
      );
      expect(onRolledBack).toHaveBeenCalledWith(rollbackResult);
      expect(screen.getByTestId('orch-rev-current-version').textContent).toContain('v3');
    });
  });

  it('switches cleanly to English UI copy and renders empty state', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    vi.spyOn(client, 'get').mockResolvedValueOnce({
      graphId: GRAPH_ID,
      currentVersion: 0,
      items: [],
    });

    render(
      <OrchestrationRevisionDiffDrawer
        open
        graphId={GRAPH_ID}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Orchestration Revision Diff & Safe Rollback')).toBeTruthy();
      expect(screen.getByText('No revision snapshots yet')).toBeTruthy();
      expect(screen.getByTestId('orch-rev-need-two')).toBeTruthy();
    });
  });

  it('recovers from list error via retry and filters node/edge diff sections in English', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    let failFirstList = true;
    const getSpy = vi.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/revisions')) {
        if (failFirstList) {
          failFirstList = false;
          throw new Error('Network error');
        }
        return REVISION_LIST_V2;
      }
      if (url.endsWith('/revisions/diff')) {
        return SAMPLE_DIFF_V1_TO_V2;
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    render(
      <OrchestrationRevisionDiffDrawer
        open
        graphId={GRAPH_ID}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Failed to load revision history')).toBeTruthy();
    });

    // The error panel may render before the Ant button has left its loading state.
    const refresh = screen.getByTestId('orch-rev-refresh-btn');
    await waitFor(() => {
      expect(refresh.matches(':disabled, .ant-btn-loading')).toBe(false);
    });
    fireEvent.click(refresh);

    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith(
        `/orchestration-graphs/${GRAPH_ID}/revisions/diff`,
        expect.objectContaining({ params: { from: 1, to: 2 } }),
      );
      expect(
        screen.getByText('Removed human approval gate on high-risk release node'),
      ).toBeTruthy();
      expect(screen.getByTestId('orch-rev-nodes-section')).toBeTruthy();
      expect(screen.getByTestId('orch-rev-edges-section')).toBeTruthy();
    });

    // Filter to Edges Only
    fireEvent.click(screen.getByText('Edges Only'));
    await waitFor(() => {
      expect(screen.queryByTestId('orch-rev-nodes-section')).toBeNull();
      expect(screen.getByTestId('orch-rev-edges-section')).toBeTruthy();
    });

    // Filter to Nodes Only
    fireEvent.click(screen.getByText('Nodes Only'));
    await waitFor(() => {
      expect(screen.getByTestId('orch-rev-nodes-section')).toBeTruthy();
      expect(screen.queryByTestId('orch-rev-edges-section')).toBeNull();
    });
  });

  it('satisfies static code quality guards (zero transition: all, zero api type drift)', () => {
    const drawerSrc = readFileSync(
      resolve(__dirname, '../pages/orchestration/components/OrchestrationRevisionDiffDrawer.tsx'),
      'utf-8',
    );
    const apiSrc = readFileSync(
      resolve(__dirname, '../api/orchestrationRevisions.ts'),
      'utf-8',
    );

    expect(drawerSrc).not.toMatch(/transition\s*:\s*['"`]?\s*all\b/i);
    expect(apiSrc).not.toMatch(/^\s*export\s+interface\s+/m);
    expect(apiSrc).not.toMatch(/^\s*export\s+type\s+\w+\s*=/m);
  });
});
