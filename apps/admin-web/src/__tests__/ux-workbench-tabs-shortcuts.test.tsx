/**
 * UX-OPT-3：工作台多标签 Alt 键帽浮标 + Alt+9/Alt+W + 样式令牌化 + 分组快捷键速查单测。
 *
 * 覆盖：
 *  1. Alt 按住 >180ms 置 altHeld=true 浮出 1..8 数字键帽；短按(<180ms)不闪烁；松开/blur 立即清零；
 *  2. IME 组合态（isComposing / keyCode=229）忽略 Alt 浮标与快捷键；
 *  3. Alt+1..8 切标、Alt+9 跳末标签（含 macOS Option 改写 e.key 走 e.code）、
 *     Alt+W 非输入态且无弹窗时安全关闭当前激活标签（输入焦点 / 弹窗打开 / repeat 均拦住）；
 *  4. WorkbenchTabStrip 无内联 <style>，溢出边缘渐隐状态随 scroll 更新；
 *     ux-workbench-tabs.css 令牌化（--acf-color-warning / 亮暗双主题 / 无 transition: all /
 *     130ms opacity, transform 键帽 / reduced-motion 全降级）；
 *  5. ShortcutHelpModal 双栏响应式三分组卡、路由匹配高亮置顶与「当前页面」badge（中/英双语）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ALT_KEYCAP_HOLD_DELAY_MS,
  WORKBENCH_TABS_STORAGE_KEY,
  useWorkbenchTabs,
  type WorkbenchTab,
} from '../pages/workbench/useWorkbenchTabs';
import WorkbenchTabStrip from '../pages/workbench/WorkbenchTabStrip';
import ShortcutHelpModal, {
  resolveShortcutSectionFromPath,
} from '../components/ShortcutHelpModal';
import i18n, { setLanguage, STORAGE_KEY as LANG_STORAGE_KEY } from '../i18n';

const TABS_CSS_PATH = resolve(__dirname, '../styles/ux-workbench-tabs.css');

function seedTabs(tabs: WorkbenchTab[], activeTabId: string | null) {
  window.sessionStorage.setItem(
    WORKBENCH_TABS_STORAGE_KEY,
    JSON.stringify({
      tabs,
      activeTabId,
      splitCompare: { enabled: false, secondaryTabId: null },
    }),
  );
}

function makeTab(id: string, title: string, status: WorkbenchTab['status'] = 'idle'): WorkbenchTab {
  return {
    id,
    sessionId: id,
    title,
    employeeName: null,
    status,
    scrollTop: 0,
    lastActiveAt: 1_700_000_000_000,
  };
}

function TabsHarness({
  onSelectSession,
  extra,
}: {
  onSelectSession?: (sessionId: string | null, tab: WorkbenchTab | null) => void;
  extra?: React.ReactNode;
}) {
  const ctl = useWorkbenchTabs({ onSelectSession });
  return (
    <div>
      <div data-testid="active-tab-id">{ctl.activeTabId ?? 'none'}</div>
      <div data-testid="tab-count">{ctl.tabs.length}</div>
      <div data-testid="alt-held-flag">{ctl.altHeld ? 'true' : 'false'}</div>
      <WorkbenchTabStrip controller={ctl} />
      {extra}
    </div>
  );
}

beforeEach(async () => {
  cleanup();
  window.sessionStorage.clear();
  localStorage.removeItem(LANG_STORAGE_KEY);
  await i18n.changeLanguage('zh');
});

afterEach(async () => {
  cleanup();
  window.sessionStorage.clear();
  localStorage.removeItem(LANG_STORAGE_KEY);
  await i18n.changeLanguage('zh');
  vi.useRealTimers();
});

describe('UX-OPT-3 — Alt 键帽浮标（>180ms 触发 / 松开与 blur 清零 / IME 忽略）', () => {
  it('短按 Alt（<180ms）不触发 altHeld，按住 >180ms 浮出 1..N 键帽，松开立即清零', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    seedTabs(
      [makeTab('s1', '会话一', 'running'), makeTab('s2', '会话二', 'waiting_input'), makeTab('s3', '会话三')],
      's1',
    );
    render(<TabsHarness />);

    const strip = screen.getByTestId('workbench-tab-strip');
    expect(strip.getAttribute('data-alt-held')).toBe('false');
    expect(screen.getByTestId('workbench-tab-keycap-1').getAttribute('data-visible')).toBe('false');

    // 短按 Alt 120ms 后松开：不应激活
    fireEvent.keyDown(window, { key: 'Alt', altKey: true });
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('false');
    fireEvent.keyUp(window, { key: 'Alt', altKey: false });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('false');

    // 长按 Alt > 180ms：浮出 1..3 数字键帽
    fireEvent.keyDown(window, { key: 'Alt', altKey: true });
    act(() => {
      vi.advanceTimersByTime(ALT_KEYCAP_HOLD_DELAY_MS - 1);
    });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('false');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('true');
    expect(strip.getAttribute('data-alt-held')).toBe('true');
    expect(screen.getByTestId('workbench-tab-keycap-1').textContent).toBe('1');
    expect(screen.getByTestId('workbench-tab-keycap-1').getAttribute('data-visible')).toBe('true');
    expect(screen.getByTestId('workbench-tab-keycap-2').textContent).toBe('2');
    expect(screen.getByTestId('workbench-tab-keycap-2').getAttribute('data-visible')).toBe('true');
    expect(screen.getByTestId('workbench-tab-keycap-3').textContent).toBe('3');
    expect(screen.getByTestId('workbench-tab-keycap-3').getAttribute('data-visible')).toBe('true');

    // 松开 Alt 立即清零
    fireEvent.keyUp(window, { key: 'Alt', altKey: false });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('false');
    expect(strip.getAttribute('data-alt-held')).toBe('false');
    expect(screen.getByTestId('workbench-tab-keycap-1').getAttribute('data-visible')).toBe('false');
  });

  it('窗口失焦（blur）立即清零 altHeld 并取消未到期的计时器', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    seedTabs([makeTab('s1', '会话一'), makeTab('s2', '会话二')], 's1');
    render(<TabsHarness />);

    fireEvent.keyDown(window, { key: 'Alt', altKey: true });
    act(() => {
      vi.advanceTimersByTime(ALT_KEYCAP_HOLD_DELAY_MS + 20);
    });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('true');

    fireEvent.blur(window);
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('false');

    // 失焦前未满 180ms 的挂起计时器同样被清理
    fireEvent.keyDown(window, { key: 'Alt', altKey: true });
    act(() => {
      vi.advanceTimersByTime(80);
    });
    fireEvent.blur(window);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('false');
  });

  it('IME 组合态（isComposing / keyCode=229）忽略 Alt 浮标与快捷键', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    seedTabs([makeTab('s1', '会话一'), makeTab('s2', '会话二')], 's1');
    render(<TabsHarness />);

    const imeAlt = new KeyboardEvent('keydown', {
      key: 'Alt',
      altKey: true,
      isComposing: true,
      bubbles: true,
    });
    act(() => {
      window.dispatchEvent(imeAlt);
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId('alt-held-flag').textContent).toBe('false');

    const imeJump = new KeyboardEvent('keydown', {
      key: '2',
      code: 'Digit2',
      altKey: true,
      isComposing: true,
      bubbles: true,
    });
    act(() => {
      window.dispatchEvent(imeJump);
    });
    expect(screen.getByTestId('active-tab-id').textContent).toBe('s1');

    // keyCode=229 兼容路径
    fireEvent.keyDown(window, { key: 'w', code: 'KeyW', altKey: true, keyCode: 229 });
    expect(screen.getByTestId('tab-count').textContent).toBe('2');
  });
});

describe('UX-OPT-3 — Alt+9 跳末标签与 Alt+W 安全关闭护栏', () => {
  it('Alt+1..8 与 Alt+9 跳末标签（兼容 macOS Option 改写 e.key 走 e.code）', () => {
    const onSelect = vi.fn();
    seedTabs(
      [makeTab('s1', '一'), makeTab('s2', '二'), makeTab('s3', '三'), makeTab('s4', '末标签')],
      's1',
    );
    render(<TabsHarness onSelectSession={onSelect} />);

    // Alt+9 跳末标签（macOS Option+9 常见 key='ª' + code='Digit9'）
    fireEvent.keyDown(window, { key: 'ª', code: 'Digit9', altKey: true });
    expect(screen.getByTestId('active-tab-id').textContent).toBe('s4');
    expect(onSelect).toHaveBeenLastCalledWith('s4', expect.objectContaining({ id: 's4' }));

    // Alt+2 切到第 2 个标签
    fireEvent.keyDown(window, { key: '™', code: 'Digit2', altKey: true });
    expect(screen.getByTestId('active-tab-id').textContent).toBe('s2');
  });

  it('Alt+W 在非输入焦点且无弹窗时关闭当前激活标签，并自动切换邻近标签', () => {
    const onSelect = vi.fn();
    seedTabs([makeTab('s1', '一'), makeTab('s2', '二'), makeTab('s3', '三')], 's2');
    render(<TabsHarness onSelectSession={onSelect} />);

    // repeat 连发不触发
    fireEvent.keyDown(window, { key: 'w', code: 'KeyW', altKey: true, repeat: true });
    expect(screen.getByTestId('tab-count').textContent).toBe('3');

    // 正常单次按下（兼容 macOS Option+W key='∑' + code='KeyW'）
    fireEvent.keyDown(window, { key: '∑', code: 'KeyW', altKey: true });
    expect(screen.getByTestId('tab-count').textContent).toBe('2');
    expect(screen.getByTestId('active-tab-id').textContent).toBe('s3');
    expect(onSelect).toHaveBeenLastCalledWith('s3', expect.objectContaining({ id: 's3' }));
  });

  it('Alt+W 在 input/textarea/select/contentEditable 聚焦时不关闭标签', () => {
    seedTabs([makeTab('s1', '一'), makeTab('s2', '二')], 's1');
    render(
      <TabsHarness
        extra={
          <div>
            <input aria-label="wb-input" />
            <textarea aria-label="wb-textarea" />
            <select aria-label="wb-select">
              <option value="1">1</option>
            </select>
            <div contentEditable aria-label="wb-editable" />
          </div>
        }
      />,
    );

    for (const label of ['wb-input', 'wb-textarea', 'wb-select', 'wb-editable']) {
      const el = screen.getByLabelText(label) as HTMLElement;
      if (label === 'wb-editable') {
        Object.defineProperty(el, 'isContentEditable', { value: true, configurable: true });
      }
      el.focus();
      fireEvent.keyDown(el, { key: 'w', code: 'KeyW', altKey: true, bubbles: true });
      expect(screen.getByTestId('tab-count').textContent).toBe('2');
    }
  });

  it('Alt+W 在存在可见弹窗/抽屉时不关闭标签，弹窗关闭后恢复生效', () => {
    seedTabs([makeTab('s1', '一'), makeTab('s2', '二')], 's1');
    const { rerender } = render(
      <TabsHarness
        extra={
          <div className="ant-modal-wrap">
            <div className="ant-modal" role="dialog" aria-modal="true">
              modal open
            </div>
          </div>
        }
      />,
    );

    fireEvent.keyDown(window, { key: 'w', code: 'KeyW', altKey: true });
    expect(screen.getByTestId('tab-count').textContent).toBe('2');

    // 隐藏态弹层（display: none）不应误拦截
    rerender(
      <TabsHarness
        extra={
          <div className="ant-modal-wrap" style={{ display: 'none' }}>
            <div className="ant-modal">hidden modal</div>
          </div>
        }
      />,
    );
    fireEvent.keyDown(window, { key: 'w', code: 'KeyW', altKey: true });
    expect(screen.getByTestId('tab-count').textContent).toBe('1');
  });
});

describe('UX-OPT-3 — 样式令牌化、溢出渐隐与 CSS 守卫', () => {
  it('方向键连续切换、关闭归焦，只有当前标签的关闭按钮进入 Tab 序列', async () => {
    seedTabs([makeTab('s1', '旧会话'), makeTab('s2', '待处理', 'waiting_approval'), makeTab('s3', '最近会话')], 's3');
    render(<TabsHarness />);
    const first = screen.getByTestId('workbench-tab-s1');
    const second = screen.getByTestId('workbench-tab-s2');
    const last = screen.getByTestId('workbench-tab-s3');
    expect(second.getAttribute('data-status')).toBe('waiting_approval');
    expect(second.getAttribute('aria-label')).toContain('待审批');
    last.focus();
    fireEvent.keyDown(last, { key: 'Home' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('workbench-tab-close-s2').tabIndex).toBe(0);
    expect(screen.getByTestId('workbench-tab-close-s1').tabIndex).toBe(-1);
    fireEvent.keyDown(second, { key: 'Delete', isComposing: true });
    expect(second.isConnected).toBe(true);
    fireEvent.keyDown(second, { key: 'Delete' });
    expect(second.isConnected).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(last));
  });

  it('WorkbenchTabStrip 不再渲染内联 <style>，且溢出滚动同步 data-overflow-left/right', () => {
    const tabs = [
      makeTab('s1', '长标签一', 'waiting_input'),
      makeTab('s2', '长标签二', 'running'),
      makeTab('s3', '长标签三', 'succeeded'),
    ];
    const { container } = render(
      <WorkbenchTabStrip tabs={tabs} activeTabId="s1" altHeld={false} />,
    );

    // 内联 <style> 已彻底迁出
    expect(container.querySelector('style')).toBeNull();
    expect(container.querySelector('.acf-wb-tab-dot--pulse')).toBeTruthy();

    // 模拟横向溢出与滚动
    const tablist = screen.getByRole('tablist');
    const scroller = screen.getByTestId('workbench-tab-scroller');
    let scrollLeftVal = 0;
    Object.defineProperty(tablist, 'clientWidth', { value: 240, configurable: true });
    Object.defineProperty(tablist, 'scrollWidth', { value: 540, configurable: true });
    Object.defineProperty(tablist, 'scrollLeft', {
      get: () => scrollLeftVal,
      set: (v: number) => {
        scrollLeftVal = v;
      },
      configurable: true,
    });

    fireEvent.scroll(tablist);
    expect(scroller.getAttribute('data-overflow-left')).toBe('false');
    expect(scroller.getAttribute('data-overflow-right')).toBe('true');

    scrollLeftVal = 120;
    fireEvent.scroll(tablist);
    expect(scroller.getAttribute('data-overflow-left')).toBe('true');
    expect(scroller.getAttribute('data-overflow-right')).toBe('true');

    scrollLeftVal = 300;
    fireEvent.scroll(tablist);
    expect(scroller.getAttribute('data-overflow-left')).toBe('true');
    expect(scroller.getAttribute('data-overflow-right')).toBe('false');
  });

  it('ux-workbench-tabs.css 复用 --acf-color-warning、覆盖亮/暗双主题、无 transition: all 且含 reduced-motion', () => {
    const rawCss = readFileSync(TABS_CSS_PATH, 'utf-8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('--acf-color-warning');
    expect(css).not.toMatch(/rgba\(\s*217\s*,\s*119\s*,\s*6/);
    expect(css).not.toMatch(/transition\s*:\s*all\b/i);
    expect(css).not.toMatch(/transition-property\s*:\s*all\b/i);
    expect(css).toContain(':root');
    expect(css).toContain("[data-theme='dark']");
    expect(css).toMatch(/\.acf-wb-tab-keycap[\s\S]*transition-property:\s*opacity,\s*transform/);
    expect(css).toMatch(/\.acf-wb-tab-keycap[\s\S]*transition-duration:\s*130ms/);
    expect(css).toContain('@keyframes acf-wb-tab-enter');
    expect(css).toContain('data-overflow-left');
    expect(css).toContain('data-overflow-right');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});

describe('UX-OPT-3 — ShortcutHelpModal 三分组速查与当前路由高亮置顶', () => {
  it('resolveShortcutSectionFromPath 按路由准确映射到三大模块', () => {
    expect(resolveShortcutSectionFromPath('/workbench')).toBe('workbench');
    expect(resolveShortcutSectionFromPath('/agent-sessions/s-1/plan')).toBe('workbench');
    expect(resolveShortcutSectionFromPath('/approval-center')).toBe('approvalsLogs');
    expect(resolveShortcutSectionFromPath('/inbox')).toBe('approvalsLogs');
    expect(resolveShortcutSectionFromPath('/executions')).toBe('approvalsLogs');
    expect(resolveShortcutSectionFromPath('/tasks/t-1/executions/e-2')).toBe('approvalsLogs');
    expect(resolveShortcutSectionFromPath('/dashboard')).toBe('navigation');
    expect(resolveShortcutSectionFromPath('/tasks')).toBe('navigation');
    expect(resolveShortcutSectionFromPath('/')).toBe('navigation');
  });

  it('在 /workbench 路由下将「工作台会话与输入」高亮置顶并标「当前页面」badge', () => {
    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <ShortcutHelpModal open onOpenChange={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('shortcut-help-modal')).toBeTruthy();
    const list = screen.getByRole('list', { name: '可用快捷键列表' });
    const sections = Array.from(list.querySelectorAll('section[data-testid^="shortcut-section-"]'));
    expect(sections.map((el) => el.getAttribute('data-testid'))).toEqual([
      'shortcut-section-workbench',
      'shortcut-section-navigation',
      'shortcut-section-approvalsLogs',
    ]);
    expect(sections[0].getAttribute('data-active-section')).toBe('true');
    expect(sections[1].getAttribute('data-active-section')).toBe('false');
    expect(sections[2].getAttribute('data-active-section')).toBe('false');

    const badge = screen.getByTestId('shortcut-current-page-badge');
    expect(badge.textContent).toBe('当前页面');
    expect(sections[0].contains(badge)).toBe(true);

    // 工作台新增快捷键与既有 role="listitem" 契约齐全
    expect(screen.getByText('Alt+1..8')).toBeTruthy();
    expect(screen.getByText('Alt+9')).toBeTruthy();
    expect(screen.getByText('Alt+W')).toBeTruthy();
    expect(screen.getAllByRole('listitem').length).toBeGreaterThanOrEqual(17);
  });

  it('在 /approval-center 与执行详情路由下将「审批与执行日志」高亮置顶', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/approval-center']}>
        <ShortcutHelpModal open onOpenChange={vi.fn()} />
      </MemoryRouter>,
    );
    const list1 = screen.getByRole('list', { name: '可用快捷键列表' });
    const first1 = list1.querySelector('section[data-testid^="shortcut-section-"]');
    expect(first1?.getAttribute('data-testid')).toBe('shortcut-section-approvalsLogs');
    expect(first1?.getAttribute('data-active-section')).toBe('true');
    expect(first1?.contains(screen.getByTestId('shortcut-current-page-badge'))).toBe(true);
    unmount();

    render(
      <MemoryRouter initialEntries={['/tasks/t-10/executions/e-99']}>
        <ShortcutHelpModal open onOpenChange={vi.fn()} />
      </MemoryRouter>,
    );
    const list2 = screen.getByRole('list', { name: '可用快捷键列表' });
    const first2 = list2.querySelector('section[data-testid^="shortcut-section-"]');
    expect(first2?.getAttribute('data-testid')).toBe('shortcut-section-approvalsLogs');
  });

  it('在 /dashboard 路由下将「全局导航」高亮置顶，且英文模式下全量词条正常切换', async () => {
    await setLanguage('en');
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <ShortcutHelpModal open onOpenChange={vi.fn()} />
      </MemoryRouter>,
    );

    const list = screen.getByRole('list', { name: 'Available keyboard shortcuts' });
    const sections = Array.from(list.querySelectorAll('section[data-testid^="shortcut-section-"]'));
    expect(sections[0].getAttribute('data-testid')).toBe('shortcut-section-navigation');
    expect(screen.getByTestId('shortcut-current-page-badge').textContent).toBe('Current page');
    expect(screen.getByText('Global navigation')).toBeTruthy();
    expect(screen.getByText('Workbench sessions & input')).toBeTruthy();
    expect(screen.getByText('Approvals & execution logs')).toBeTruthy();
    expect(screen.getByText('Jump to last session tab')).toBeTruthy();
    expect(screen.getByText('Close active session tab safely')).toBeTruthy();
  });
});
