/**
 * R33 · 共享原语 `WorkbenchStatusDot` 的生产消费（会话行 + 审批行）。
 *
 * 依据 `artifacts/verification/admin-r32/AUDIT-UI.md` §1.2–1.3：
 *  · 原语 tone 是四值语义（neutral/info/success/warning/danger），而 `statusTone()`
 *    是 console-v5 的五值口径（success/processing/warning/error/default）⇒ 必须
 *    显式映射：success→success、processing→info、warning→warning、error→danger、
 *    default→neutral；尺寸用 size="sm"（6px）保持既有视觉。
 *  · 接入不得破坏既有 `data-testid`、`.cxwb-session-state` / `.cxwb-session-sub`
 *    结构与 `.cxwb-inspector-row`；也不能同时保留 `.cxwb-dot`（会双色叠加）。
 *
 * 验收级别：单测 / 内存替身（jsdom；不触网、不启浏览器）。
 */
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import WorkbenchSessionRail, {
  type WorkbenchSessionRailProps,
} from '../components/workbench/WorkbenchSessionRail';
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
  WorkbenchSessionListItem,
} from '../pages/workbench/types-public';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const SESSIONS: WorkbenchSessionListItem[] = [
  { sessionId: 's-running', title: 'running row', status: 'running', createdAt: '2026-01-01T00:00:00.000Z' },
  { sessionId: 's-input', title: 'waiting input row', status: 'waiting_input', createdAt: '2026-01-02T00:00:00.000Z' },
  { sessionId: 's-ok', title: 'succeeded row', status: 'succeeded', createdAt: '2026-01-03T00:00:00.000Z' },
  { sessionId: 's-failed', title: 'failed row', status: 'failed', createdAt: '2026-01-04T00:00:00.000Z' },
  { sessionId: 's-unknown', title: 'unknown row', status: 'mystery', createdAt: '2026-01-05T00:00:00.000Z' },
];

function renderRail(): void {
  const props: WorkbenchSessionRailProps = {
    sessions: SESSIONS,
    state: 'ready',
    error: null,
    activeId: null,
    onNew: vi.fn(),
    onStarter: vi.fn(),
    onRestore: vi.fn(),
    onReload: vi.fn(),
  };
  render(<WorkbenchSessionRail {...props} />);
}

function rowOf(title: string): HTMLElement {
  const row = screen
    .getAllByTestId('workbench-rail-session')
    .find((node) => node.querySelector('.cxwb-session-title')?.textContent === title);
  if (!row) throw new Error(`session row not found: ${title}`);
  return row;
}

function approval(over: Partial<WorkbenchApprovalItem>): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-r33',
    toolName: 'terminal_send',
    status: 'pending',
    reason: null,
    decidedBy: null,
    createdAt: '2026-12-22T00:00:00.000Z',
    argsDigest: null,
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    ...over,
  };
}

function renderInspector(detail: WorkbenchSessionDetail): void {
  render(
    <MemoryRouter>
      <WorkbenchInspector detail={detail} />
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('会话行状态点接入 WorkbenchStatusDot', () => {
  it('保留 testid 与 .cxwb-session-sub/.cxwb-session-state 结构，tone 按 audit 映射且 size=sm', () => {
    renderRail();

    const cases: Array<[string, string]> = [
      ['running row', 'info'], // statusTone=processing → info
      ['waiting input row', 'warning'],
      ['succeeded row', 'success'],
      ['failed row', 'danger'], // statusTone=error → danger
      ['unknown row', 'neutral'], // statusTone=default → neutral
    ];
    for (const [title, tone] of cases) {
      const row = rowOf(title);
      // 既有结构仍在（CSS 与 R31 断言依赖这两个类）。
      expect(row.querySelector('.cxwb-session-sub')).toBeTruthy();
      const state = row.querySelector('.cxwb-session-state');
      expect(state).toBeTruthy();
      const dot = state?.querySelector('[data-slot="wb-status-dot"]') as HTMLElement | null;
      expect(dot, title).toBeTruthy();
      expect(dot?.getAttribute('data-tone')).toBe(tone);
      expect(dot?.getAttribute('data-size')).toBe('sm');
      expect(dot?.getAttribute('aria-hidden')).toBe('true');
      // 不保留旧 .cxwb-dot：双类会双色叠加（audit §1.3-1）。
      expect(row.querySelector('.cxwb-dot')).toBeNull();
      // kind 文案仍跟在状态点后面。
      expect(state?.textContent?.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('审批行状态点接入 WorkbenchStatusDot', () => {
  it('pending=warning、已决=neutral；保留 testid 与 .cxwb-inspector-row', () => {
    renderInspector({
      sessionId: 's-r33-inspector',
      kind: 'chat',
      status: 'waiting_approval',
      steps: [],
      toolCalls: [],
      approvalItems: [
        approval({ approvalKey: 'ap-pending', toolName: 'terminal_send' }),
        approval({ approvalKey: 'ap-granted', toolName: 'git_push', status: 'granted', decidedBy: 'admin:alice' }),
      ],
      artifacts: [],
    });

    const rows = screen.getAllByTestId('workbench-inspector-approval');
    expect(rows).toHaveLength(2);
    const expected = ['warning', 'neutral'];
    rows.forEach((row, index) => {
      expect(row.className).toContain('cxwb-inspector-row');
      const dot = row.querySelector('[data-slot="wb-status-dot"]') as HTMLElement | null;
      expect(dot).toBeTruthy();
      expect(dot?.getAttribute('data-tone')).toBe(expected[index]);
      expect(dot?.getAttribute('data-size')).toBe('sm');
      expect(row.querySelector('.cxwb-dot')).toBeNull();
    });
  });
});
