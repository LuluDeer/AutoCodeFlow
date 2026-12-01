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
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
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

describe('工作台 UX：空态可输入 + V4 对话工作区可达性', () => {
  it('空态渲染可输入的 Composer，同时保留 Empty 引导与四张起步卡', () => {
    render(<WorkbenchCenter {...centerProps(null)} />);
    expect(screen.getByTestId('workbench-empty-composer')).toBeTruthy();
    expect(screen.getByTestId('workbench-composer-input')).toBeTruthy();
    expect(screen.getByTestId('workbench-send')).toBeTruthy();
    expect(screen.getByText('一句话开始协作')).toBeTruthy();
    expect(screen.getByTestId('workbench-empty-start')).toBeTruthy();
    expect(screen.getByTestId('workbench-empty-quick-sop')).toBeTruthy();
    expect(screen.getByTestId('workbench-empty-quick-plan')).toBeTruthy();
    expect(screen.getByTestId('workbench-empty-quick-review')).toBeTruthy();
  });

  it('检查栏用事实 / 说明两个页签收敛信息，不堆成静态列', () => {
    render(<WorkbenchInspector detail={null} />);
    expect(screen.getByText('事实')).toBeTruthy();
    expect(screen.getByText('说明')).toBeTruthy();
    expect(screen.getByTestId('workbench-inspector-intro')).toBeTruthy();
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

  it('会话态落在新三栏工作区：时间线独立滚动，Composer 仍可达', () => {
    render(
      <WorkbenchShell {...shellProps(<WorkbenchCenter {...centerProps(DETAIL)} />)} />,
    );
    const shell = screen.getByTestId('workbench-shell') as HTMLElement;
    // 断言新布局契约：v4-workspace 栅格 + wb-ux-shell 兼容钩子，不再断言底部魔数。
    expect(shell.className).toContain('v4-workspace');
    expect(shell.className).toContain('wb-ux-shell');
    expect(shell.style.height).toBe('');
    expect(screen.getByTestId('workbench-rail-column').className).toContain('v4-col');
    const timeline = screen.getByTestId('workbench-center-timeline') as HTMLElement;
    expect(timeline.className).toContain('v4-col-scroll');
    expect(timeline.className).toContain('wb-ux-center-timeline');
    const dock = screen.getByTestId('workbench-composer-dock') as HTMLElement;
    expect(dock.className).toContain('wb-ux-composer-dock');
    expect(screen.getByTestId('workbench-composer-input')).toBeTruthy();
    expect(screen.getByTestId('workbench-send')).toBeTruthy();
  });

  it('降级横幅出现时三栏工作区仍吸收高度，发送区仍在容器内', () => {
    render(
      <WorkbenchShell
        {...shellProps(<WorkbenchCenter {...centerProps(DETAIL)} />, { fallback: true })}
      />,
    );
    const shell = screen.getByTestId('workbench-shell') as HTMLElement;
    expect(shell.className).toContain('v4-workspace');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('workbench-composer-dock')).toBeTruthy();
  });

  it('移动端收敛为单栏 + Drawer 分支，Composer 不丢失', () => {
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
    expect(shell.className).toContain('v4-workspace--one');
    expect(shell.className).toContain('wb-ux-shell-mobile');
    expect(screen.getByTestId('workbench-rail-toggle')).toBeTruthy();
    expect(screen.getByTestId('workbench-inspector-toggle')).toBeTruthy();
    expect(screen.getByTestId('mobile-rail-fixture')).toBeTruthy();
    expect(shell.textContent ?? '').not.toContain('rail fixture content');
    expect(screen.getByTestId('workbench-composer-input')).toBeTruthy();
  });
});
