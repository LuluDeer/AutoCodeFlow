/**
 * 候选包 → 应用（PROMOTE-CANDIDATE-PACKAGE）回归：
 * 指派表「候选包交付」单元格在能取到 packageId 时，为 ADMIN 提供「转为应用」入口；
 * 确认后只调 `POST /applications/from-candidate-package`（创建/更新应用，不触发部署），
 * 成功后给出直达新应用 `/applications/<id>` 的链接。非 ADMIN、无 packageId（packageRef
 * 只是字符串）不显示该入口；在确认框点取消不得发请求。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import SopsPage from '../pages/SopsPage';
import { sopsApi } from '../api/sops';
import { applicationsApi } from '../api/applications';
import { useAuthStore } from '../store/auth';
import type { Application } from '../api/applications';
import type { Sop, SopAssignment } from '../api/sops';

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

vi.mock('../api/applications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/applications')>();
  return {
    ...actual,
    applicationsApi: { ...actual.applicationsApi, promoteCandidatePackage: vi.fn() },
  };
});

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

/** 桌面 agent 上报的对象形态（agent-host.ts:1332）：{ packageId, name, version } */
const objectRefAssignment = () => makeAssignment({
  resultJson: {
    packageRef: { packageId: 'pkg-42', name: 'demo-app', version: '1.2.3' },
    deploymentStatus: 'pending_deploy',
    autoDeployed: false,
  },
});

/** 旧的字符串形态：没有 packageId，无法转应用（只能保留展示 + 前往应用管理） */
const stringRefAssignment = () => makeAssignment({
  resultJson: {
    packageRef: 'sop-demo-1',
    deploymentStatus: 'pending_deploy',
    autoDeployed: false,
  },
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

async function findAssignmentRow() {
  return waitFor(() => {
    const el = document.getElementById('sop-assignment-asg-1');
    expect(el).toBeTruthy();
    return el!;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: null, token: null });
});

afterEach(() => {
  Modal.destroyAll();
  cleanup();
  // 命令式 Modal.confirm 渲染在 document.body（React 树之外），cleanup 不会
  // 回收其 DOM；不清掉的话下个用例会命中上一个用例的隐藏确认框（文案相同）。
  // 必须在 cleanup 之后清，否则 React 卸载时会去删已不在树上的节点而抛错。
  document.body.querySelectorAll('.ant-modal-root, .ant-modal-wrap').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('SopsPage 候选包 → 应用（ADMIN）', () => {
  it('ADMIN 在候选包列看到「转为应用」，确认后调用 promoteCandidatePackage 并发起创建，成功后给出新应用直达链接', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    const user = userEvent.setup();
    vi.mocked(applicationsApi.promoteCandidatePackage).mockResolvedValue({
      id: 'app-9',
      name: 'demo-app',
    } as Application);
    installBackend([objectRefAssignment()]);
    renderDetail();

    const row = within(await findAssignmentRow());
    // 对象形态 packageRef 仍要如实展示待部署标识（不得退化成 [object Object]）
    expect(row.getByText('候选包待部署')).toBeTruthy();
    expect(row.queryByText(/\[object Object\]/)).toBeNull();

    const promoteBtn = await row.findByRole('button', { name: '转为应用' });
    await user.click(promoteBtn);

    // 确认框必须说明后果：建/更新应用、不自动部署、部署仍需走审批
    expect(await screen.findByText(/不会自动部署/)).toBeTruthy();
    expect(screen.getByText(/同名则更新/)).toBeTruthy();
    expect(applicationsApi.promoteCandidatePackage).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '确认转为应用' }));

    await waitFor(() => {
      expect(applicationsApi.promoteCandidatePackage).toHaveBeenCalledTimes(1);
      expect(applicationsApi.promoteCandidatePackage).toHaveBeenCalledWith({ packageId: 'pkg-42' });
    });

    const link = await screen.findByRole('link', { name: /打开应用/ });
    expect(link.getAttribute('href')).toBe('/applications/app-9');
  });

  it('非 ADMIN 不显示「转为应用」，但候选包待部署标识照常展示', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
    installBackend([objectRefAssignment()]);
    renderDetail();

    const cell = within(await findAssignmentRow());
    await waitFor(() => expect(cell.getByText('候选包待部署')).toBeTruthy());
    expect(cell.queryByRole('button', { name: '转为应用' })).toBeNull();
    expect(applicationsApi.promoteCandidatePackage).not.toHaveBeenCalled();
  });

  it('packageRef 只是字符串（无 packageId）时不显示「转为应用」，保留原有展示与 /applications 引导', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    installBackend([stringRefAssignment()]);
    renderDetail();

    const cell = within(await findAssignmentRow());
    await waitFor(() => expect(cell.getByText('候选包待部署')).toBeTruthy());
    expect(cell.getByTitle('sop-demo-1')).toBeTruthy();
    expect(cell.getByRole('link', { name: /应用管理/ }).getAttribute('href')).toBe('/applications');
    expect(cell.queryByRole('button', { name: '转为应用' })).toBeNull();
  });

  it('确认框点取消不发请求（不能让「打开确认框」等价于已创建应用）', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    const user = userEvent.setup();
    installBackend([objectRefAssignment()]);
    renderDetail();

    const row = within(await findAssignmentRow());
    await user.click(await row.findByRole('button', { name: '转为应用' }));
    const confirmBody = await screen.findByText(/不会自动部署/);

    // 只在确认框内找取消键（页面上其它弹窗可能带同名按钮）；AntD 中文双字
    // 按钮会插入空格（「取 消」），用正则匹配两种渲染。
    const confirmDialog = confirmBody.closest('.ant-modal') as HTMLElement;
    expect(confirmDialog).toBeTruthy();
    await user.click(within(confirmDialog).getByRole('button', { name: /取\s*消/ }));

    // jsdom 不触发过渡结束，节点不会真的消失；断言确认框已进入离场态（取消已生效）。
    await waitFor(() => expect(confirmDialog.className).toContain('ant-zoom-leave'));
    expect(applicationsApi.promoteCandidatePackage).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: /打开应用/ })).toBeNull();
  });
});
