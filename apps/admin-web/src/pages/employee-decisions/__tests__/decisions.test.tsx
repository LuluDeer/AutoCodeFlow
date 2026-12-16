/**
 * P1 S4 · 待裁决视图单测（单测 / 内存替身级）。
 *
 * HTTP 边界以 vi.mock 替换，覆盖：列表列与超时置顶标红、空态入口、抽屉字段/等待
 * 建议文案、needsHuman 只允许人工覆盖、裁决提交 payload、Esc 关闭与焦点归还、
 * decidedBy 的中英区分。不证明真后端持久化与浏览器路径。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import EmployeeDecisionsPage from '../EmployeeDecisionsPage';
import {
  getEmployeeDecision,
  listEmployeeDecisions,
  overrideEmployeeDecision,
  resolveEmployeeDecision,
  slaRemainingInfo,
  type EmployeeDecision,
} from '../../../api/employee-decisions';
import { setLanguage } from '../../../i18n';
import { en, zh } from '../../../locales/merged';

vi.mock('../../../api/employee-decisions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/employee-decisions')>();
  return {
    ...actual,
    listEmployeeDecisions: vi.fn(),
    getEmployeeDecision: vi.fn(),
    resolveEmployeeDecision: vi.fn(),
    overrideEmployeeDecision: vi.fn(),
    countProposedEmployeeDecisions: vi.fn(),
  };
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const NOW = Date.now();
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const OPTIONS = [
  { key: 'A', label: '以 10 万为准', impact: '按合同金额答复客户' },
  { key: 'B', label: '以 8 万为准', impact: '需重新核算预算' },
];

function makeDecision(overrides: Partial<EmployeeDecision> = {}): EmployeeDecision {
  return {
    id: 'decision-1',
    employeeId: 'emp-00000001',
    cloneId: 'clone-0001',
    threadId: 'thread-0001',
    kind: 'fact',
    subjectType: 'customer',
    subjectId: 'customer-42',
    question: '预算到底是 10 万还是 8 万？',
    options: OPTIONS,
    evidence: ['张三说预算 10 万', '李四说预算 8 万'],
    chosen: null,
    rationale: null,
    policyVersion: 'v3',
    status: 'proposed',
    decidedBy: null,
    needsHuman: false,
    slaAt: iso(20 * 60_000),
    createdAt: iso(-10 * 60_000),
    decidedAt: null,
    ...overrides,
  };
}

const WAITING = makeDecision({ id: 'waiting', question: '等待主脑的预算冲突' });
const OVERDUE = makeDecision({
  id: 'overdue',
  question: '逾期的退款策略冲突',
  kind: 'strategy',
  slaAt: iso(-5 * 60_000),
  createdAt: iso(-40 * 60_000),
});
const HUMAN_ONLY = makeDecision({
  id: 'human-only',
  question: '红档退款金额冲突',
  needsHuman: true,
  slaAt: iso(8 * 60_000),
});
const BRAIN_SUGGESTION = makeDecision({
  id: 'brain-suggestion',
  question: '主脑给出建议但尚未裁决',
  chosen: 'A',
  rationale: '合同金额优先',
  decidedBy: null,
});
const BRAIN_DECIDED = makeDecision({
  id: 'brain-decided',
  question: '主脑已裁决的事实冲突',
  status: 'decided',
  chosen: 'A',
  rationale: '合同更有说服力',
  decidedBy: 'brain',
  decidedAt: iso(-2 * 60_000),
  slaAt: null,
});

const HUMAN_DECIDED = makeDecision({
  ...BRAIN_DECIDED,
  id: 'human-decided',
  decidedBy: 'human' as const,
  chosen: 'B',
  rationale: '主管批准退款',
});

const MANAGER_DECIDED = makeDecision({
  ...BRAIN_DECIDED,
  id: 'manager-decided',
  question: '主管已裁决的预算冲突',
  decidedBy: 'manager' as const,
  chosen: 'B',
  rationale: '主管按授权审批',
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(entry = '/employee-decisions') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/employee-decisions" element={<EmployeeDecisionsPage />} />
        <Route path="/employees/:id" element={<div data-testid="employee-detail-target">detail</div>} />
        <Route path="/employees" element={<div data-testid="employee-list-target">list</div>} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

const mockList = vi.mocked(listEmployeeDecisions);
const mockGet = vi.mocked(getEmployeeDecision);
const mockResolve = vi.mocked(resolveEmployeeDecision);
const mockOverride = vi.mocked(overrideEmployeeDecision);

beforeEach(() => {
  setLanguage('zh');
  vi.clearAllMocks();
  mockList.mockResolvedValue({ items: [WAITING, OVERDUE], total: 2, page: 1, pageSize: 20 });
  mockGet.mockImplementation((id) => Promise.resolve(
    [WAITING, OVERDUE, HUMAN_ONLY, BRAIN_SUGGESTION, BRAIN_DECIDED, HUMAN_DECIDED, MANAGER_DECIDED].find((item) => item.id === id) ?? WAITING,
  ));
  mockResolve.mockResolvedValue(WAITING);
  mockOverride.mockResolvedValue(HUMAN_ONLY);
});

afterEach(() => {
  cleanup();
});

describe('slaRemainingInfo', () => {
  it('按注入时钟区分超时/剩余，且无效 SLA 不编造值', () => {
    expect(slaRemainingInfo(iso(-5 * 60_000 - 30_000), NOW)).toEqual({ overdue: true, duration: '05m 30s' });
    expect(slaRemainingInfo(iso(2 * 3600_000 + 3 * 60_000), NOW)).toEqual({ overdue: false, duration: '2h 03m' });
    expect(slaRemainingInfo(null, NOW)).toBeNull();
    expect(slaRemainingInfo('not-a-date', NOW)).toBeNull();
  });
});

describe('EmployeeDecisionsPage', () => {
  it('展示六列；超时行标红置顶，SLA 文案来自后端 slaAt', async () => {
    renderPage('/employee-decisions?employeeId=emp-00000001');
    expect((await screen.findAllByTestId('employee-decision-row')).length).toBeGreaterThan(0);
    for (const label of ['员工', '分身（业务人员）', '类型', '问题', 'SLA 剩余', '状态']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    const rows = screen.getAllByTestId('employee-decision-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByTestId('decision-question').textContent).toContain('逾期的退款策略冲突');
    expect(rows[0].getAttribute('data-overdue')).toBe('true');
    expect(rows[0].style.color).toContain('var(--acf-color-danger-text)');
    expect(within(rows[0]).getByTestId('decision-sla').textContent).toContain('已超时');
    expect(within(rows[1]).getByTestId('decision-sla').textContent).toContain('剩余');
    expect(within(rows[0]).getByTestId('decision-status').textContent).toBe('待裁决');
  });

  it('空态给「去员工详情」入口并带上员工 ID', async () => {
    mockList.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    renderPage('/employee-decisions?employeeId=emp-00000001');
    const button = await screen.findByTestId('decisions-empty-go-detail');
    expect(button.textContent).toBe('去员工详情');
    fireEvent.click(button);
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toBe('/employees/emp-00000001');
    });
  });

  it('抽屉只呈现后端字段：无 chosen 显示等待主脑裁决，Esc 关闭后焦点归还', async () => {
    renderPage();
    const rows = await screen.findAllByTestId('employee-decision-row');
    const row = rows.find((item) => within(item).queryByText('等待主脑的预算冲突')) ?? rows[0];
    fireEvent.click(row);
    const drawer = await screen.findByTestId('decision-detail-drawer');
    expect(within(drawer).getByText('等待主脑裁决')).toBeTruthy();
    expect(within(drawer).getByText('张三说预算 10 万')).toBeTruthy();
    expect(within(drawer).getByText('李四说预算 8 万')).toBeTruthy();
    expect(within(drawer).getByText('A · 以 10 万为准')).toBeTruthy();
    expect(within(drawer).getByTestId('decision-detail-rationale')).toBeTruthy();
    expect(within(drawer).getByTestId('decision-resolve')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('decision-detail-drawer')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it('needsHuman 只保留人工覆盖；提交时携带选择的 key 与理由', async () => {
    mockList.mockResolvedValue({ items: [HUMAN_ONLY], total: 1, page: 1, pageSize: 20 });
    renderPage();
    const row = await screen.findByTestId('employee-decision-row');
    fireEvent.click(row);
    const drawer = await screen.findByTestId('decision-detail-drawer');
    expect(within(drawer).queryByTestId('decision-resolve')).toBeNull();
    expect(within(drawer).getByText(/仅可人工覆盖/)).toBeTruthy();

    fireEvent.click(within(drawer).getByRole('radio', { name: /以 8 万为准/ }));
    fireEvent.change(within(drawer).getByTestId('decision-detail-rationale'), {
      target: { value: '红档必须人工确认' },
    });
    fireEvent.click(within(drawer).getByTestId('decision-override'));
    await waitFor(() => expect(mockOverride).toHaveBeenCalledWith('human-only', {
      chosen: 'B',
      rationale: '红档必须人工确认',
    }));
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it('主脑建议、主脑裁决与人工裁决按字段区分，不混译', async () => {
    // ① proposed + chosen + decidedBy=null：只展示后端给的建议，decidedBy 仍是未裁决。
    mockList.mockResolvedValue({ items: [BRAIN_SUGGESTION], total: 1, page: 1, pageSize: 20 });
    renderPage();
    fireEvent.click(await screen.findByTestId('employee-decision-row'));
    const suggestionDrawer = await screen.findByTestId('decision-detail-drawer');
    expect(within(suggestionDrawer).getByText('主脑建议（待裁决）')).toBeTruthy();
    expect(within(suggestionDrawer).queryByText('主脑裁决')).toBeNull();
    expect(within(suggestionDrawer).getByTestId('decision-resolve')).toBeTruthy();

    // ② decidedBy=brain：裁决结论与主脑身份都要显示，且抽屉只读。
    cleanup();
    mockList.mockResolvedValue({ items: [BRAIN_DECIDED], total: 1, page: 1, pageSize: 20 });
    renderPage();
    fireEvent.click(await screen.findByTestId('employee-decision-row'));
    const drawer = await screen.findByTestId('decision-detail-drawer');
    expect(within(drawer).getByText('主脑裁决')).toBeTruthy();
    expect(within(drawer).queryByTestId('decision-resolve')).toBeNull();

    // ③ decidedBy=human：译文必须与 brain 不同，不能复用「主脑建议」措辞。
    cleanup();
    mockList.mockResolvedValue({ items: [HUMAN_DECIDED], total: 1, page: 1, pageSize: 20 });
    renderPage();
    fireEvent.click(await screen.findByTestId('employee-decision-row'));
    const humanDrawer = await screen.findByTestId('decision-detail-drawer');
    expect(within(humanDrawer).getByText('人工裁决结论')).toBeTruthy();
    expect(within(humanDrawer).getByTestId('decision-detail-readonly').textContent).toContain('人工裁决');
    expect(within(humanDrawer).queryByTestId('decision-detail-readonly')?.textContent).not.toContain('主脑裁决');

    expect(zh['empDetail.decisions.decidedBy.brain']).not.toBe(zh['empDetail.decisions.decidedBy.human']);
    expect(en['empDetail.decisions.decidedBy.brain']).not.toBe(en['empDetail.decisions.decidedBy.human']);
    expect(en['empDetail.decisions.suggestion.waiting']).toBe('Waiting for brain decision');
  });

  it('decidedBy=manager 显示「主管裁决」/ "Manager decision"，与 brain/human 互不混译', async () => {
    mockList.mockResolvedValue({ items: [MANAGER_DECIDED], total: 1, page: 1, pageSize: 20 });
    renderPage();
    fireEvent.click(await screen.findByTestId('employee-decision-row'));
    const drawer = await screen.findByTestId('decision-detail-drawer');
    expect(within(drawer).getByText('主管裁决')).toBeTruthy();
    expect(within(drawer).getByTestId('decision-detail-readonly').textContent).toContain('主管裁决');
    expect(within(drawer).queryByText('人工裁决')).toBeNull();
    expect(within(drawer).queryByText('主脑裁决')).toBeNull();

    expect(zh['empDetail.decisions.decidedBy.manager']).toBe('主管裁决');
    expect(en['empDetail.decisions.decidedBy.manager']).toBe('Manager decision');
    expect(zh['empDetail.decisions.decidedBy.manager']).not.toBe(zh['empDetail.decisions.decidedBy.brain']);
    expect(zh['empDetail.decisions.decidedBy.manager']).not.toBe(zh['empDetail.decisions.decidedBy.human']);
    expect(en['empDetail.decisions.decidedBy.manager']).not.toBe(en['empDetail.decisions.decidedBy.brain']);
    expect(en['empDetail.decisions.decidedBy.manager']).not.toBe(en['empDetail.decisions.decidedBy.human']);

    cleanup();
    setLanguage('en');
    renderPage();
    fireEvent.click(await screen.findByTestId('employee-decision-row'));
    const enDrawer = await screen.findByTestId('decision-detail-drawer');
    expect(within(enDrawer).getByText('Manager decision')).toBeTruthy();
    expect(within(enDrawer).getByTestId('decision-detail-readonly').textContent).toContain('Manager decision');
  });

  it('query decisionId 深链：列表到齐后自动打开对应决策抽屉', async () => {
    renderPage('/employee-decisions?decisionId=waiting');
    const drawer = await screen.findByTestId('decision-detail-drawer');
    await waitFor(() => expect(within(drawer).getByText('等待主脑裁决')).toBeTruthy());
    expect(mockGet).toHaveBeenCalledWith('waiting');
  });

  it('S3 CustomEvent 与 query 深链共用同一打开逻辑', async () => {
    renderPage();
    fireEvent(window, new CustomEvent('acf:open-employee-decision', {
      detail: { decisionId: 'waiting' },
    }));
    const drawer = await screen.findByTestId('decision-detail-drawer');
    await waitFor(() => expect(within(drawer).getByText('等待主脑裁决')).toBeTruthy());
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toContain('decisionId=waiting');
    });
  });

  it('decisionId 不存在时给出明确空态而不是白屏', async () => {
    mockGet.mockRejectedValueOnce(new Error('404'));
    renderPage('/employee-decisions?decisionId=missing-id');
    const warning = await screen.findByTestId('decisions-deeplink-missing');
    expect(warning.textContent).toContain('未找到该决策：missing-id');
    expect(screen.queryByTestId('decision-detail-drawer')).toBeNull();
  });
});
