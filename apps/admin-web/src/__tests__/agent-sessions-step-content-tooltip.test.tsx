/**
 * 截断反证：AgentSessionsPage 步骤表「内容」列只在单元格里显示 200 字，
 * 但 hover 的 tooltip 必须给出**未截断**的 summary/content 全文，否则完整摘要
 * 不可达——与同页 :273-274 digest 列的 `title={digest}` 正确口径对齐。
 *
 * 缺陷现场：该列 `ellipsis: true` + 数据层 `.slice(0, 200)`，rc-table 的自动
 * title 取自渲染后的截断串，hover 看到的仍是 200 字（等于什么都没多给）。
 * 修复改为 `<Text ellipsis={{ tooltip: full }}>`。
 *
 * jsdom 无真实布局，antd Typography 的 ellipsis Tooltip 会因检测不到溢出而
 * disabled，hover 打不开；以受控替身把 Tooltip 的 title 暴露到 data 属性，
 * 仅用于捕获断言（同 __tests__/executor-list-audit.test.tsx 手法）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession, AgentStep } from '../api/agent';

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    listPendingApprovals: vi.fn(),
    backloggedCount: vi.fn(),
  },
  AGENT_SESSION_STATUSES: ['pending', 'running', 'waiting_input', 'succeeded', 'failed', 'aborted', 'budget_exceeded'],
}));

// 受控替身：不注入文本节点（避免干扰既有 getByText 断言），只把 title 暴露到 data 属性。
vi.mock('antd/es/tooltip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd/es/tooltip')>();
  return {
    ...actual,
    default: ({ title, children }: { title?: ReactNode; children?: ReactNode }) => (
      <>
        {children}
        {title != null && (
          <span data-testid="antd-tooltip-captured" data-title={typeof title === 'string' ? title : ''} />
        )}
      </>
    ),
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

const SESSION_ID = 's-long';
const FULL = `${'甲'.repeat(180)}MIDDLE${'乙'.repeat(180)}`; // 366 字 > 200
const FALLBACK_FULL = `${'丙'.repeat(190)}TAIL_MARKER_只有全文才有${'丁'.repeat(20)}`; // summary 为 null 时走 content 全文

const sessionOf = (id: string): AgentSession => ({
  id, kind: 'incident', status: 'succeeded', title: `会话-${id}`,
  triggerSource: 'cron', createdBy: 'user:alice', parentSessionId: null,
  contextJson: {}, scopeJson: {}, budgetJson: null, resultJson: null,
  summary: null, errorMessage: null, totalSteps: 1, totalTokensIn: 1,
  totalTokensOut: 2, totalToolCalls: 0, waitingFor: null, startedAt: null,
  finishedAt: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

const stepOf = (id: string, summary: string | null, content: string): AgentStep => ({
  id, sessionId: SESSION_ID, seq: 1, role: 'assistant',
  content, summary, reasoning: null, toolCallsJson: null, toolCallId: null,
  provider: 'deepseek', model: 'deepseek-chat', tokensIn: 1, tokensOut: 2,
  latencyMs: 3, createdAt: '2026-01-01T00:00:00Z',
});

function renderDrawer() {
  return render(
    <MemoryRouter initialEntries={[`/agent-sessions?session=${SESSION_ID}`]}>
      <AgentSessionsPage />
    </MemoryRouter>,
  );
}

/** 步骤表单元格：antd Typography 可能在 jsdom 里追加省略号，故按前缀包含匹配。 */
async function findContentCell(prefix: string): Promise<HTMLElement> {
  return screen.findByText((_, el) =>
    !!el && el.classList.contains('ant-typography') && (el.textContent ?? '').includes(prefix),
  );
}

function capturedTitles(): string[] {
  return screen.getAllByTestId('antd-tooltip-captured')
    .map((n) => n.getAttribute('data-title') ?? '');
}

beforeEach(() => {
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({
    items: [sessionOf(SESSION_ID)], total: 1,
  });
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
  } as never);
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AgentSessionsPage 步骤内容列：tooltip 必须是全文而非截断值', () => {
  it('>200 字 summary：单元格只显示前 200 字，tooltip 是完整 summary', async () => {
    vi.mocked(agentApi.detail).mockReset().mockResolvedValue({
      session: sessionOf(SESSION_ID),
      steps: [stepOf('st-long', FULL, 'content 不该被用到')],
      toolCalls: [], children: [],
    } as never);

    renderDrawer();

    const cell = await findContentCell(FULL.slice(0, 40));
    // 单元格文本只到 200 字（与旧实现同口径），全文不在单元格里
    expect((cell.textContent ?? '').startsWith(FULL.slice(0, 200))).toBe(true);
    expect((cell.textContent ?? '').includes(FULL.slice(200))).toBe(false);

    // 反证：修复前 ellipsis 未配 tooltip（自动 title 取已截断值）⇒ 捕获不到全文。
    // 修复后 title 必须是**完整** summary，且不得只是 200 字截断值。
    const titles = capturedTitles();
    expect(titles.some((v) => v === FULL)).toBe(true);
    expect(titles.some((v) => v === FULL.slice(0, 200))).toBe(false);
  });

  it('summary 为 null 时回退 content：tooltip 是完整 content 全文', async () => {
    vi.mocked(agentApi.detail).mockReset().mockResolvedValue({
      session: sessionOf(SESSION_ID),
      steps: [stepOf('st-fallback', null, FALLBACK_FULL)],
      toolCalls: [], children: [],
    } as never);

    renderDrawer();

    const cell = await findContentCell(FALLBACK_FULL.slice(0, 40));
    expect((cell.textContent ?? '').includes('TAIL_MARKER_只有全文才有')).toBe(false);
    expect(capturedTitles().some((v) => v === FALLBACK_FULL)).toBe(true);
  });
});
