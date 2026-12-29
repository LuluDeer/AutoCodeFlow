/**
 * 候选包交付可见性回归（客户端 agent 制作自动化应用旅程）：
 * 指派完成回报含 pending_deploy / autoDeployed=false + packageRef 时，指派表必须
 * 诚实展示「待部署」、可复制的包引用与直达 /applications 的下一步引导，不得让用户
 * 误以为已自动部署；无候选包字段时保持原列与行为不变。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import SopsPage from '../pages/SopsPage';
import { sopsApi } from '../api/sops';
import type { Sop, SopAssignment } from '../api/sops';

const captured = vi.hoisted(() => ({
  tables: [] as Array<{ columns: unknown[]; dataSource: unknown[]; scroll?: unknown }>,
}));

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  const React = await import('react');
  const Table = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    captured.tables.push({
      columns: Array.isArray(props.columns) ? props.columns : [],
      dataSource: Array.isArray(props.dataSource) ? props.dataSource : [],
      scroll: props.scroll,
    });
    return React.createElement(actual.Table as never, { ...props, ref } as never);
  });
  (Table as unknown as { displayName: string }).displayName = 'Table';
  return { ...actual, Table };
});

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(),
    get: vi.fn(),
    draft: vi.fn(),
    updateDraft: vi.fn(),
    publish: vi.fn(),
    deprecate: vi.fn(),
    restore: vi.fn(),
    cancelAssignments: vi.fn(),
    assign: vi.fn(),
    versions: vi.fn(),
    assignments: vi.fn(),
    assignment: vi.fn(),
    replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(),
    assignmentMedia: vi.fn(),
    viewMedia: vi.fn(),
  },
}));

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

const sop: Sop = {
  id: 'sop-1',
  slug: 'demo',
  title: 'Demo SOP',
  status: 'published',
  currentVersion: '1.0.0',
  applicationId: null,
  frontMatterJson: {},
  bodyMarkdown: 'body',
  createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const makeAssignment = (over: Partial<SopAssignment> = {}): SopAssignment => ({
  id: 'asg-1',
  sopId: 'sop-1',
  sopVersion: '1.0.0',
  targetExecutorId: 'exec-1',
  targetAgentSessionId: null,
  status: 'completed',
  clarificationRound: 0,
  maxRounds: 5,
  resultJson: null,
  parentSessionId: null,
  pulledAt: '2026-01-01T01:00:00Z',
  lastProgressAt: null,
  progressJson: null,
  attempt: 1,
  lastReplyDeliveredAt: null,
  capabilitySnapshotJson: null,
  permissionProfileAtPull: null,
  assignedBy: 'tester',
  verificationStatus: null,
  verificationSessionId: null,
  verificationCheckedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T02:00:00Z',
  ...over,
});

function installBackend(assignments: SopAssignment[]) {
  vi.mocked(sopsApi.list).mockResolvedValue({ items: [sop], total: 1 });
  vi.mocked(sopsApi.get).mockResolvedValue(sop);
  vi.mocked(sopsApi.versions).mockResolvedValue([]);
  vi.mocked(sopsApi.assignments).mockResolvedValue(assignments);
  vi.mocked(sopsApi.assignment).mockImplementation(async (id) => ({
    assignment: assignments.find((a) => a.id === id) ?? makeAssignment({ id }),
    clarifications: [],
  }));
  vi.mocked(sopsApi.assignmentMedia).mockResolvedValue([]);
}

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/sops?sop=sop-1&assignment=asg-1']}>
      <SopsPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  captured.tables.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  Modal.destroyAll();
  cleanup();
  vi.restoreAllMocks();
});

describe('SopsPage 指派表：候选包交付状态与下一步', () => {
  it('completed + pending_deploy/autoDeployed=false + packageRef 时展示待部署标识、可复制包引用与 /applications 直达链接，且不误导已自动部署', async () => {
    const asg = makeAssignment({
      resultJson: {
        packageRef: 'sop-demo-1',
        deploymentStatus: 'pending_deploy',
        autoDeployed: false,
        deploymentNote: '候选包待部署/复核中，未自动部署',
      },
    });
    installBackend([asg]);
    renderDetail();

    const row = await waitFor(() => {
      const el = document.getElementById('sop-assignment-asg-1');
      expect(el).toBeTruthy();
      return el!;
    });
    const cell = within(row);

    // 1. 待部署标识 + 后端 deploymentNote 原文（不编造、不宣称已部署）
    expect(cell.getByText('候选包待部署')).toBeTruthy();
    expect(cell.getByText('候选包待部署/复核中，未自动部署')).toBeTruthy();

    // 2. 可复制的 packageRef（截断展示 + title 全文）
    const refEl = cell.getByTitle('sop-demo-1');
    expect(refEl.textContent).toContain('sop-demo-1');
    expect(refEl.querySelector('.ant-typography-copy')).toBeTruthy();

    // 3. 明确下一步引导 + 直达 /applications 的链接
    expect(cell.getByText(/需管理员.*上传\/部署/)).toBeTruthy();
    const nextLink = cell.getByRole('link', { name: /应用管理|applications/i });
    expect(nextLink.getAttribute('href')).toBe('/applications');

    // 4. 不出现「已自动部署」的误导
    expect(row.textContent).not.toContain('已自动部署');
  });

  it('无 resultJson 的指派保持原有列与行为，不展示候选包区域', async () => {
    installBackend([makeAssignment({ resultJson: null })]);
    renderDetail();

    const row = await waitFor(() => {
      const el = document.getElementById('sop-assignment-asg-1');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(row.textContent).not.toContain('候选包待部署');
    expect(row.textContent).not.toContain('sop-demo-1');
    expect(row.querySelector('a[href="/applications"]')).toBeNull();

    const assignmentTable = captured.tables.find((t) => t.dataSource.some((d) => (d as SopAssignment).id === 'asg-1'));
    expect(assignmentTable).toBeTruthy();
    expect(assignmentTable!.columns.length).toBe(7);
    expect(assignmentTable!.scroll).toEqual({ x: 850 });
    expect(screen.queryByText('候选包交付')).toBeNull();
  });
});
