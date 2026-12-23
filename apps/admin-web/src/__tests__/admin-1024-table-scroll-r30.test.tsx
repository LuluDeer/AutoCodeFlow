/**
 * R30 · 1024 表格内滚收口回归（切片 I8）。
 *
 * 覆盖 8 个改动面：
 *   CapabilitiesPage / ExecutorListPage / ExecutorDetailPage / NotificationSettingsPage
 *   / CostEventTable / EmployeeGrantsPanel / EmployeeAuditPanel / EmployeeWorkItemsTab
 *
 * 断言口径（jsdom 无布局引擎，故断言渲染产物 + 源码守卫）：
 *   · 每个表格都接 `rootClassName="cx-table-scroll"`（可见滚动提示）；
 *   · <1440 走 compact 列集合、<1024 再收窄，≥1440 恢复全列（信息不丢）；
 *   · rc-table 的 `<table style="width: …">` = 可见列宽合计（1024 内容宽内不内滚）。
 *
 * 像素级 scrollWidth/clientWidth 与真实列可见性仍需浏览器探针，本文件只到单测级。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesPage from '../pages/CapabilitiesPage';
import CostEventTable from '../pages/cost-report/CostEventTable';
import EmployeeAuditPanel from '../pages/employee-detail/EmployeeAuditPanel';
import EmployeeWorkItemsTab from '../pages/employee-detail/EmployeeWorkItemsTab';
import { capabilitiesApi, type Capability } from '../api/capabilities';
import { listAuditActions, type AuditActionListItem } from '../api/audit-actions';
import { listEmployeeWorkItems, type WorkItem } from '../api/employee-work-items';
import { useAuthStore } from '../store/auth';
import type { CostEvent } from '../api/employee-cost-events';

vi.mock('../api/capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/capabilities')>();
  return {
    ...actual,
    capabilitiesApi: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      resolve: vi.fn(),
      dump: vi.fn(),
      transfer: vi.fn(),
    },
  };
});

vi.mock('../api/audit-actions', () => ({
  listAuditActions: vi.fn(),
  AUDIT_ACTION_PAGE_SIZE: 50,
}));

vi.mock('../api/employee-work-items', () => ({
  listEmployeeWorkItems: vi.fn(),
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/** 复刻 useListTableCompact 的媒体查询契约：1439/1023 两个断点 + useIsMobile 768。 */
function setViewportWidth(width: number) {
  window.matchMedia = ((query: string) => ({
    matches:
      query === '(max-width: 1439px)'
        ? width <= 1439
        : query === '(max-width: 1023px)'
          ? width <= 1023
          : query === '(max-width: 768px)'
            ? width <= 768
            : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const headerTexts = (): string[] =>
  Array.from(document.querySelectorAll('.ant-table thead th'))
    .map((th) => (th.textContent ?? '').trim())
    .filter((text) => text.length > 0);

const tableScrollWidth = (): number => {
  const table = document.querySelector('.ant-table-content table') as HTMLElement | null;
  expect(table).not.toBeNull();
  return Number.parseFloat(table!.style.width);
};

const hasScrollHint = (): boolean =>
  document.querySelector('.ant-table-wrapper.cx-table-scroll') !== null;

const CAP: Capability = {
  id: '11111111-2222-4333-8444-555555555555',
  key: 'browser',
  kind: 'mcp',
  label: '浏览器能力',
  description: '浏览器自动化',
  version: '1.2.0',
  source: { type: 'builtin' },
  visibility: 'global',
  scope: { mode: 'managed', guidance: 'L2' },
  manifest: { timeout: 60 },
  enabled: true,
  createdBy: null,
  owner: null,
  backer: null,
  versionPin: null,
  attestation: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

const COST_EVENT: CostEvent = {
  id: 'evt-1',
  scope: 'work_item',
  scopeId: '11111111-1111-4111-8111-111111111111',
  workItemId: '11111111-1111-4111-8111-111111111111',
  amountRu: 12.5,
  createdAt: '2026-12-14T08:00:00.000Z',
} as CostEvent;

function auditRow(): AuditActionListItem {
  return {
    id: 'audit-1',
    employeeId: 'emp-1',
    principalId: 'user:1',
    capabilityId: 'cap.allow',
    nodeId: null,
    threadId: '11111111-1111-4111-8111-111111111111',
    argsHash: 'a'.repeat(64),
    decision: 'allow',
    reasonCode: 'ALLOW_GRANT',
    resultStatus: null,
    createdAt: '2026-12-09T06:00:00.000Z',
  };
}

function workItem(): WorkItem {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    employeeId: 'emp-1',
    businessObjectId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    businessObjectName: null,
    employeeName: null,
    cloneOwnerName: null,
    state: 'created',
    priority: 0,
    dedupeKey: null,
    slaAt: null,
    slaExpired: false,
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    source: 'human',
    acceptanceCriteria: {},
  };
}

function renderWithQuery(node: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({
    user: { id: 7, username: 'tester', role: 'admin' } as never,
  });
  vi.mocked(capabilitiesApi.list).mockResolvedValue([CAP]);
  vi.mocked(listAuditActions).mockResolvedValue({
    data: [auditRow()],
    total: 1,
    page: 1,
    pageSize: 50,
  });
  vi.mocked(listEmployeeWorkItems).mockResolvedValue({
    data: [workItem()],
    total: 1,
    page: 1,
    pageSize: 20,
  });
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

// ── 静态守卫：8 个改动面都有滚动提示 + compact/narrow 双档 + 动态 scroll.x ──
describe('R30 静态守卫：rootClassName / compact+narrow / 不再写死 scroll.x', () => {
  const SRC = join(__dirname, '..');
  const files = [
    'pages/CapabilitiesPage.tsx',
    'pages/ExecutorListPage.tsx',
    'pages/ExecutorDetailPage.tsx',
    'pages/NotificationSettingsPage.tsx',
    'pages/cost-report/CostEventTable.tsx',
    'pages/employee-detail/EmployeeGrantsPanel.tsx',
    'pages/employee-detail/EmployeeAuditPanel.tsx',
    'pages/employee-detail/EmployeeWorkItemsTab.tsx',
  ];
  const staleScrollX = [
    'scroll={{ x: 1080 }}',
    'scroll={{ x: 956 }}',
    'scroll={{ x: 780 }}',
    'scroll={{ x: 900 }}',
    'scroll={{ x: 1040 }}',
    'scroll={{ x: 1150 }}',
    'scroll={{ x: 1220 }}',
  ];

  for (const file of files) {
    it(`${file} 接 cx-table-scroll + compact/narrow + 动态 scroll.x`, () => {
      const source = readFileSync(join(SRC, file), 'utf-8');
      expect(source).toContain('rootClassName="cx-table-scroll"');
      expect(source).toContain('useListTableCompact');
      expect(source).toContain('useListTableNarrow');
      expect(source).toContain('scroll={{ x:');
      for (const stale of staleScrollX) {
        expect(source).not.toContain(stale);
      }
    });
  }

  it('较重四页的 compact/narrow 列集合源码守卫（1024 保留关键列、1440 全列）', () => {
    const execList = readFileSync(join(SRC, 'pages/executors/list-columns-r30.tsx'), 'utf-8');
    expect(execList).toContain("key !== 'groupTags' && key !== 'resources'");
    expect(execList).toContain('isNarrowTable ? 600 : isCompactTable ? 700 : 956');

    const execDetail = readFileSync(join(SRC, 'pages/ExecutorDetailPage.tsx'), 'utf-8');
    expect(execDetail).toContain("key !== 'duration' && key !== 'exitCode'");
    expect(execDetail).toContain('isNarrowTable ? 540 : isCompactTable ? 636 : 780');

    const notif = readFileSync(join(SRC, 'pages/NotificationSettingsPage.tsx'), 'utf-8');
    expect(notif).toContain("key === 'remaining' || key === 'createdBy'");
    expect(notif).toContain("key === 'channel'");

    const grants = readFileSync(join(SRC, 'pages/employee-detail/EmployeeGrantsPanel.tsx'), 'utf-8');
    expect(grants).toContain("key === 'expiryAt' || key === 'grantedAt' || key === 'parentGrantId'");
    expect(grants).toContain("key === 'capabilitySubset'");
    expect(grants).toContain("fixed: 'right' as const");
  });
});

// ── 渲染断言：1024 紧凑列集合与 scroll.x（≥1440 恢复全列）─────────────────
describe('R30 /capabilities 1024/1440 列集合与 scroll.x', () => {
  it('1024：标识/类型/名称/启用/操作，scroll.x=720，rootClassName 命中', async () => {
    setViewportWidth(1024);
    renderWithQuery(<CapabilitiesPage />);
    await screen.findByText('browser');

    expect(headerTexts()).toEqual(['标识', '类型', '名称', '启用', '操作']);
    expect(tableScrollWidth()).toBe(720);
    expect(hasScrollHint()).toBe(true);
  });

  it('1440：全列恢复（信息不丢，含 R31 治理四列），scroll.x=1910', async () => {
    setViewportWidth(1440);
    renderWithQuery(<CapabilitiesPage />);
    await screen.findByText('browser');

    expect(headerTexts()).toEqual([
      '标识', '类型', '名称', '版本', '可见范围', '作用域',
      '发布者', '背书方', '钉死版本', '背书声明', '启用', '操作',
    ]);
    expect(tableScrollWidth()).toBe(1910);
    expect(hasScrollHint()).toBe(true);
  });

  it('820：窄屏再收类型列，scroll.x=580', async () => {
    setViewportWidth(820);
    renderWithQuery(<CapabilitiesPage />);
    await screen.findByText('browser');

    expect(headerTexts()).toEqual(['标识', '名称', '启用', '操作']);
    expect(tableScrollWidth()).toBe(580);
  });
});

describe('R30 /employee-cost-report CostEventTable 1024/1440', () => {
  const emptyNode = <span>empty</span>;

  it('1024：保留发生时间/层级/层级对象 ID/金额（RU），收起工作项 ID，scroll.x=580', () => {
    setViewportWidth(1024);
    render(<CostEventTable rows={[COST_EVENT]} loading={false} emptyNode={emptyNode} />);

    expect(headerTexts()).toEqual(['发生时间', '层级', '层级对象 ID', '金额（RU）']);
    expect(tableScrollWidth()).toBe(580);
    expect(hasScrollHint()).toBe(true);
  });

  it('1440：五列全量恢复，scroll.x=720', () => {
    setViewportWidth(1440);
    render(<CostEventTable rows={[COST_EVENT]} loading={false} emptyNode={emptyNode} />);

    expect(headerTexts()).toEqual(['发生时间', '层级', '层级对象 ID', '工作项 ID', '金额（RU）']);
    expect(tableScrollWidth()).toBe(720);
    expect(hasScrollHint()).toBe(true);
  });

  it('820：再收层级列，scroll.x=470', () => {
    setViewportWidth(820);
    render(<CostEventTable rows={[COST_EVENT]} loading={false} emptyNode={emptyNode} />);

    expect(headerTexts()).toEqual(['发生时间', '层级对象 ID', '金额（RU）']);
    expect(tableScrollWidth()).toBe(470);
  });
});

describe('R30 /employees/:id?tab=audit EmployeeAuditPanel 1024/1440', () => {
  it('1024：保住参数摘要/会话线程，收起主体/原因码，scroll.x=690', async () => {
    setViewportWidth(1024);
    render(<EmployeeAuditPanel employeeId="emp-1" />);
    await screen.findAllByText('a'.repeat(64));

    expect(headerTexts()).toEqual(['时间', '能力', '决策', '参数摘要', '会话线程']);
    expect(tableScrollWidth()).toBe(690);
    expect(hasScrollHint()).toBe(true);
  });

  it('1440：七列全量恢复，scroll.x=1150', async () => {
    setViewportWidth(1440);
    render(<EmployeeAuditPanel employeeId="emp-1" />);
    await screen.findAllByText('a'.repeat(64));

    expect(headerTexts()).toEqual(['时间', '主体', '能力', '决策', '原因码', '参数摘要', '会话线程']);
    expect(tableScrollWidth()).toBe(1150);
    expect(hasScrollHint()).toBe(true);
  });

  it('820：再收能力列，scroll.x=540', async () => {
    setViewportWidth(820);
    render(<EmployeeAuditPanel employeeId="emp-1" />);
    await screen.findAllByText('a'.repeat(64));

    expect(headerTexts()).toEqual(['时间', '决策', '参数摘要', '会话线程']);
    expect(tableScrollWidth()).toBe(540);
  });
});

describe('R30 /employees/:id?tab=workItems EmployeeWorkItemsTab 1024/1440', () => {
  it('1024：保住工作项/业务对象/状态/优先级/SLA，收起去重键/创建时间，scroll.x=690', async () => {
    setViewportWidth(1024);
    render(<EmployeeWorkItemsTab employeeId="emp-1" />);
    await screen.findAllByText('工作项 ID');

    expect(headerTexts()).toEqual(['工作项 ID', '业务对象', '状态', '优先级', 'SLA']);
    expect(tableScrollWidth()).toBe(690);
    expect(hasScrollHint()).toBe(true);
  });

  it('1440：七列全量恢复，scroll.x=1220', async () => {
    setViewportWidth(1440);
    render(<EmployeeWorkItemsTab employeeId="emp-1" />);
    await screen.findAllByText('工作项 ID');

    expect(headerTexts()).toEqual(['工作项 ID', '业务对象', '状态', '优先级', '去重键', 'SLA', '创建时间']);
    expect(tableScrollWidth()).toBe(1220);
    expect(hasScrollHint()).toBe(true);
  });

  it('820：再收业务对象列，scroll.x=550', async () => {
    setViewportWidth(820);
    render(<EmployeeWorkItemsTab employeeId="emp-1" />);
    await screen.findAllByText('工作项 ID');

    expect(headerTexts()).toEqual(['工作项 ID', '状态', '优先级', 'SLA']);
    expect(tableScrollWidth()).toBe(550);
  });
});
