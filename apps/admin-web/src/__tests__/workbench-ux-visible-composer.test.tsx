/**
 * Round3 UX fix: empty-state composer + 900px-visible send area.
 * 验收级别：单测 / 内存替身（DOM 布局断言，不触网）。
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { setLanguage } from '../i18n';
import WorkbenchCenter from '../pages/workbench/WorkbenchCenter';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';
import WorkbenchPage from '../pages/WorkbenchPage';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const sessionStartChat = vi.hoisted(() => vi.fn());
// IMAGE-FALLBACK 反证用：产物图片 blob 替身（不改其它 artifactsApi 能力）
const imageFetchBlob = vi.hoisted(() => vi.fn());
vi.mock('../api/artifacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/artifacts')>();
  return {
    ...actual,
    artifactsApi: { ...actual.artifactsApi, fetchBlob: imageFetchBlob },
  };
});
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

/**
 * IMAGE-FALLBACK 反证：工作台图片预览此前给 antd <Image> 传 blob URL 却无 onError/fallback。
 * 产物 kind 只按扩展名判定，blob 不是可解码图片时 rc-image 仅加 rc-image-error 类、
 * 浏览器留破图且无任何错误反馈。反证基线：删掉 WorkbenchInspector 的 <Image onError>
 * ⇒ 「错误 Alert 出现 / 破图移除」两条断言必红。
 * 验收级别：单测 / DOM（jsdom + 内存替身，不触网）。
 */
describe('IMAGE-FALLBACK — 工作台图片预览解码失败降级', () => {
  const DETAIL_WITH_IMAGE = {
    sessionId: 's-img-fallback',
    kind: 'chat',
    status: 'running',
    steps: [],
    toolCalls: [],
    approvalItems: [],
    artifacts: [{
      id: 'a-img-1',
      name: 'not-an-image.png',
      size: 8,
      previewUrl: '/tasks/executions/exec-img-1/artifacts/not-an-image.png',
    }],
  } as unknown as WorkbenchSessionDetail;

  beforeEach(() => {
    imageFetchBlob.mockReset();
    imageFetchBlob.mockResolvedValue(new Blob(['not really a png'], { type: 'image/png' }));
  });

  it('图片解码失败 → onError 收敛到错误 Alert，破图被移除', async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    (URL as unknown as Record<string, unknown>).createObjectURL = () => 'blob:broken-image';
    (URL as unknown as Record<string, unknown>).revokeObjectURL = () => {};
    try {
      render(<MemoryRouter><WorkbenchInspector detail={DETAIL_WITH_IMAGE} /></MemoryRouter>);
      await act(async () => {
        fireEvent.click(screen.getByTestId('workbench-artifact-preview'));
      });

      await waitFor(() => {
        expect(document.querySelector('img.cxwb-preview-image')).toBeTruthy();
      });
      const img = document.querySelector('img.cxwb-preview-image') as HTMLImageElement;

      // 浏览器解码失败：触发 img 的 error（无 onError 时此事件无人处理，UI 仅剩破图）
      await act(async () => {
        fireEvent.error(img);
      });

      await waitFor(() => expect(screen.getByText('产物预览失败')).toBeTruthy());
      expect(document.querySelector('img.cxwb-preview-image')).toBeNull();
    } finally {
      (URL as unknown as Record<string, unknown>).createObjectURL = originalCreate;
      (URL as unknown as Record<string, unknown>).revokeObjectURL = originalRevoke;
    }
  });
});
