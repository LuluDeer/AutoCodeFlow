/**
 * Round3 UX fix: empty-state composer + 900px-visible send area.
 * 验收级别：单测 / 内存替身（DOM 布局断言，不触网）。
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { setLanguage } from '../i18n';
import WorkbenchCenter from '../pages/workbench/WorkbenchCenter';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';
import WorkbenchPage from '../pages/WorkbenchPage';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const sessionStartChat = vi.hoisted(() => vi.fn());
const formFixture = vi.hoisted(() => ({
  goal: '',
  setGoal: vi.fn(),
  cadence: 'once' as const,
  setCadence: vi.fn(),
  paramText: '',
  setParamText: vi.fn(),
  result: null,
  canConfirm: false,
  committing: false,
  commitError: null,
  handleConfirm: vi.fn(),
  commitResult: null,
  approvalStatus: 'none',
  approvalKey: '',
  isAdmin: false,
  error: null,
  previewing: false,
  handlePreview: vi.fn(),
  previewFromDraft: vi.fn(),
  records: [],
  converting: false,
  convertError: null,
  handleConvertToSop: vi.fn(),
}));

vi.mock('../hooks/workbench-form', () => ({
  useWorkbenchForm: () => formFixture,
}));

vi.mock('../hooks/useWorkbenchSession', () => ({
  readWorkbenchAnchor: () => null,
  sessionAnchor: () => null,
  useWorkbenchSession: () => ({
    sessions: [],
    sessionsState: 'ready',
    sessionsError: null,
    reset: vi.fn(),
    startChat: sessionStartChat,
    sendMessage: vi.fn(),
    detail: null,
    streamStatus: 'live',
    sessionId: null,
    startingChat: false,
    decideApproval: vi.fn(),
    cancel: vi.fn(),
    error: null,
    actionError: null,
    starting: false,
    session: null,
    restore: vi.fn(),
    reloadSessions: vi.fn(),
  }),
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const DETAIL = {
  sessionId: 's-ux-1',
  kind: 'chat',
  status: 'running',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
} as unknown as WorkbenchSessionDetail;

function centerProps(detail: WorkbenchSessionDetail | null) {
  return {
    detail,
    live: false,
    running: false,
    sending: false,
    actingKey: null,
    starterPrompt: '',
    starterCadence: 'once' as const,
    seedToken: 0,
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onDecide: vi.fn(),
    onRetry: vi.fn(),
  };
}

function shellProps(center: ReactNode, overrides: Partial<WorkbenchShellProps> = {}): WorkbenchShellProps {
  return {
    isMobile: false,
    railOpen: false,
    inspectorOpen: true,
    rail: <div data-testid="mobile-rail-fixture">rail fixture content</div>,
    center,
    inspector: <div>inspector fixture content</div>,
    error: null,
    fallback: false,
    onOpenRail: vi.fn(),
    onCloseRail: vi.fn(),
    onToggleInspector: vi.fn(),
    onCloseInspector: vi.fn(),
    ...overrides,
  };
}

beforeEach(async () => {
  await setLanguage('zh');
  sessionStartChat.mockReset();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/workbench');
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  await setLanguage('zh');
});

describe('工作台 UX：空态可输入 + 900px 可见发送区', () => {
  it('空态渲染可输入的 Composer，同时保留 Empty 引导与预设按钮', () => {
    render(<WorkbenchCenter {...centerProps(null)} />);
    expect(screen.getByTestId('workbench-empty-composer')).toBeTruthy();
    expect(screen.getByTestId('workbench-composer-input')).toBeTruthy();
    expect(screen.getByTestId('workbench-send')).toBeTruthy();
    expect(screen.getByText('一句话开始协作')).toBeTruthy();
    expect(screen.getByTestId('workbench-empty-start')).toBeTruthy();
  });

  it('空态输入并点击发送，onSend 收到真实草稿', () => {
    const props = centerProps(null);
    render(<WorkbenchCenter {...props} />);
    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: '帮我汇总今天的巡检' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));
    expect(props.onSend).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: '帮我汇总今天的巡检' }),
    );
  });

  it('空态 Composer 经 WorkbenchPage 的 handleSend 走 startChat 路径', () => {
    render(<MemoryRouter><WorkbenchPage /></MemoryRouter>);
    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: '一句话启动会话' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));
    expect(sessionStartChat).toHaveBeenCalledWith({ prompt: '一句话启动会话' });
  });

  it('会话态 Composer sticky 贴底、时间线在限高容器内滚动', () => {
    render(
      <WorkbenchShell {...shellProps(<WorkbenchCenter {...centerProps(DETAIL)} />)} />,
    );
    const shell = screen.getByTestId('workbench-shell') as HTMLElement;
    expect(shell.style.height).toContain('100vh');
    expect(shell.style.height).toContain('210px');
    const dock = screen.getByTestId('workbench-composer-dock') as HTMLElement;
    expect(dock.style.position).toBe('sticky');
    expect(dock.style.bottom).toBe('0px');
    expect((screen.getByTestId('workbench-center-timeline') as HTMLElement).style.overflow).toBe('auto');
    expect(screen.getByTestId('workbench-composer-input')).toBeTruthy();
    expect(screen.getByTestId('workbench-send')).toBeTruthy();
  });

  it('降级横幅出现时从 grid 高度扣除，发送区仍在容器内', () => {
    render(
      <WorkbenchShell
        {...shellProps(<WorkbenchCenter {...centerProps(DETAIL)} />, { fallback: true })}
      />,
    );
    const shell = screen.getByTestId('workbench-shell') as HTMLElement;
    expect(shell.style.height).toContain('100vh');
    expect(shell.style.height).toContain('270px');
    expect(screen.getByTestId('workbench-composer-dock')).toBeTruthy();
  });

  it('移动端保持单栏 + Drawer 分支，Composer 不丢失', () => {
    render(
      <WorkbenchShell
        {...shellProps(<WorkbenchCenter {...centerProps(DETAIL)} />, {
          isMobile: true,
          railOpen: true,
          inspectorOpen: false,
        })}
      />,
    );
    const shell = screen.getByTestId('workbench-shell') as HTMLElement;
    expect(shell.style.height).toBe('');
    expect(shell.style.minHeight).toBe('560px');
    expect(screen.getByTestId('workbench-rail-toggle')).toBeTruthy();
    expect(screen.getByTestId('mobile-rail-fixture')).toBeTruthy();
    expect(shell.textContent ?? '').not.toContain('rail fixture content');
    expect(screen.getByTestId('workbench-composer-input')).toBeTruthy();
  });
});
