import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { setLanguage } from '../i18n';
import { useThemeStore } from '../theme/store';
import type { WorkbenchStep } from '../pages/workbench/types-public';
import SessionStepMinimap, {
  PREVIEW_MAX_CHARS,
  classifyStepKind,
  scrollToWorkbenchStep,
  summarizeStepPreview,
} from '../components/workbench/SessionStepMinimap';

function makeStep(
  seq: number,
  role: string,
  content?: string | null,
  extra?: Partial<WorkbenchStep>,
): WorkbenchStep {
  return {
    seq,
    role,
    content: content ?? null,
    ...extra,
  };
}

function makeRichSession(): WorkbenchStep[] {
  return [
    makeStep(1, 'user', '[user:42] 请帮我排查订单超时问题，并且全面检查数据库慢查询索引、连接池状态与下游服务重试配置是否异常导致雪崩'),
    makeStep(2, 'tool', 'db.query_slow_logs({ window: "15m", limit: 50 })'),
    makeStep(3, 'approval', '允许在生产只读副本上执行 EXPLAIN ANALYZE'),
    makeStep(4, 'error', 'Upstream timeout after 15000ms while fetching trace span'),
    makeStep(5, 'assistant', '已定位根因：orders 表缺少联合索引，建议补充索引并调低重试退避上限。'),
  ];
}

function makeLongSession(count = 40): WorkbenchStep[] {
  const roles = ['user', 'tool', 'tool', 'approval', 'tool', 'error', 'reasoning', 'assistant'];
  return Array.from({ length: count }, (_, idx) => {
    const seq = idx + 1;
    const role = roles[idx % roles.length];
    return makeStep(seq, role, `Step #${seq} (${role}) diagnostic payload content for long conversation testing`);
  });
}

function mockMatchMedia(reducedMotion: boolean) {
  const listeners = new Set<() => void>();
  const mock = vi.fn((query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: (_event: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_event: string, cb: () => void) => listeners.delete(cb),
    addListener: (cb: () => void) => listeners.add(cb),
    removeListener: (cb: () => void) => listeners.delete(cb),
    dispatchEvent: () => true,
  }));
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: mock,
  });
  return { mock, listeners };
}

const originalMatchMedia = window.matchMedia;

beforeEach(async () => {
  await setLanguage('zh');
  useThemeStore.getState().setMode('light');
  mockMatchMedia(false);
});

afterEach(async () => {
  cleanup();
  useThemeStore.getState().setMode('light');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  });
  await setLanguage('zh');
});

describe('INNOV-23 · SessionStepMinimap', () => {
  it('步骤少于 3 步时自动隐藏零噪音，>= 3 步时正常渲染', () => {
    const onJump = vi.fn();

    const { rerender } = render(
      <SessionStepMinimap steps={[]} onJumpToStep={onJump} />,
    );
    expect(screen.queryByTestId('session-step-minimap')).toBeNull();

    rerender(
      <SessionStepMinimap
        steps={[makeStep(1, 'user', 'hi'), makeStep(2, 'assistant', 'hello')]}
        onJumpToStep={onJump}
      />,
    );
    expect(screen.queryByTestId('session-step-minimap')).toBeNull();

    rerender(
      <SessionStepMinimap
        steps={[
          makeStep(1, 'user', 'hi'),
          makeStep(2, 'tool', 'search'),
          makeStep(3, 'assistant', 'done'),
        ]}
        onJumpToStep={onJump}
      />,
    );
    expect(screen.getByTestId('session-step-minimap')).toBeTruthy();
    expect(screen.getByTestId('step-minimap-node-1')).toBeTruthy();
    expect(screen.getByTestId('step-minimap-node-2')).toBeTruthy();
    expect(screen.getByTestId('step-minimap-node-3')).toBeTruthy();
  });

  it('按角色精确映射 5 类微缩图元（提问圆点 / 工具青色短杠 / 审批橙色菱标 / 错误红点 / 回答绿点）', () => {
    expect(classifyStepKind({ role: 'user' })).toBe('user');
    expect(classifyStepKind({ role: 'tool' })).toBe('tool');
    expect(classifyStepKind({ role: 'tool_call' })).toBe('tool');
    expect(classifyStepKind({ role: 'approval' })).toBe('approval');
    expect(classifyStepKind({ role: 'human_approval' })).toBe('approval');
    expect(classifyStepKind({ role: 'error' })).toBe('error');
    expect(classifyStepKind({ role: 'tool_error' })).toBe('error');
    expect(classifyStepKind({ role: 'assistant' })).toBe('answer');
    expect(classifyStepKind({ role: 'reasoning' })).toBe('process');

    render(<SessionStepMinimap steps={makeRichSession()} onJumpToStep={vi.fn()} />);

    const userNode = screen.getByTestId('step-minimap-node-1');
    const toolNode = screen.getByTestId('step-minimap-node-2');
    const approvalNode = screen.getByTestId('step-minimap-node-3');
    const errorNode = screen.getByTestId('step-minimap-node-4');
    const answerNode = screen.getByTestId('step-minimap-node-5');

    expect(userNode.getAttribute('data-step-kind')).toBe('user');
    expect(userNode.querySelector('[data-glyph="dot"]')).not.toBeNull();

    expect(toolNode.getAttribute('data-step-kind')).toBe('tool');
    expect(toolNode.querySelector('[data-glyph="dash"]')).not.toBeNull();

    expect(approvalNode.getAttribute('data-step-kind')).toBe('approval');
    expect(approvalNode.querySelector('[data-glyph="diamond"]')).not.toBeNull();

    expect(errorNode.getAttribute('data-step-kind')).toBe('error');
    expect(errorNode.querySelector('[data-glyph="dot"]')).not.toBeNull();

    expect(answerNode.getAttribute('data-step-kind')).toBe('answer');
    expect(answerNode.querySelector('[data-glyph="dot"]')).not.toBeNull();
  });

  it('右侧悬停展开精简大纲浮层，展示步号、角色图标与 40 字摘要预览（自动剥除 actor 前缀）', () => {
    const steps = makeRichSession();
    render(<SessionStepMinimap steps={steps} onJumpToStep={vi.fn()} />);

    expect(screen.queryByTestId('session-step-minimap-outline')).toBeNull();

    const root = screen.getByTestId('session-step-minimap');
    fireEvent.mouseEnter(root);

    const outline = screen.getByTestId('session-step-minimap-outline');
    expect(outline).toBeTruthy();
    expect(outline.textContent).toContain('步骤大纲');
    expect(outline.textContent).toContain('5 步');

    // 第 1 步超长文本剥除 [user:42] 并截断为 40 字 + 省略号
    const preview1 = screen.getByTestId('step-minimap-preview-1').textContent ?? '';
    expect(preview1).not.toContain('[user:42]');
    expect(preview1.endsWith('…')).toBe(true);
    expect(Array.from(preview1).length).toBe(PREVIEW_MAX_CHARS + 1);
    expect(screen.getByTestId('step-minimap-seq-1').textContent).toBe('#1');

    // 错误与审批计数徽标可见
    expect(screen.getByTestId('step-minimap-error-badge').textContent).toContain('1');
    expect(screen.getByTestId('step-minimap-approval-badge').textContent).toContain('1');

    // 固定大纲后移出鼠标不收起，按 Escape 立即关闭
    fireEvent.click(screen.getByTestId('step-minimap-pin'));
    fireEvent.mouseLeave(root);
    expect(screen.getByTestId('session-step-minimap-outline')).toBeTruthy();

    fireEvent.keyDown(root, { key: 'Escape' });
    expect(screen.queryByTestId('session-step-minimap-outline')).toBeNull();
  });

  it('summarizeStepPreview 正确处理空白折叠、contentPreview 回退与空文本', () => {
    expect(
      summarizeStepPreview(makeStep(1, 'user', '[user:u1]   第一行\n\n第二行  ')),
    ).toBe('第一行 第二行');
    expect(
      summarizeStepPreview(makeStep(2, 'tool', null, { contentPreview: 'preview fallback' })),
    ).toBe('preview fallback');
    expect(summarizeStepPreview(makeStep(3, 'assistant', '   '))).toBe('');
    const longText = '测'.repeat(55);
    const clipped = summarizeStepPreview(makeStep(4, 'assistant', longText));
    expect(clipped).toBe(`${'测'.repeat(40)}…`);
  });

  it('点击微缩轨节点或大纲行均调用 onJumpToStep(seq)，并维护当前位置高亮指示器', () => {
    const onJump = vi.fn();
    const { rerender } = render(
      <SessionStepMinimap
        steps={makeRichSession()}
        activeStepSeq={2}
        onJumpToStep={onJump}
      />,
    );

    const node2 = screen.getByTestId('step-minimap-node-2');
    expect(node2.getAttribute('data-active')).toBe('true');
    expect(node2.getAttribute('aria-current')).toBe('step');
    expect(screen.getByTestId('step-minimap-active-indicator')).toBeTruthy();

    // 直接点微缩轨节点
    fireEvent.click(screen.getByTestId('step-minimap-node-5'));
    expect(onJump).toHaveBeenCalledWith(5);

    // 受控 activeStepSeq 更新后高亮跟随切换
    rerender(
      <SessionStepMinimap
        steps={makeRichSession()}
        activeStepSeq={5}
        onJumpToStep={onJump}
      />,
    );
    expect(screen.getByTestId('step-minimap-node-5').getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('step-minimap-node-2').getAttribute('data-active')).toBe('false');

    // 悬停大纲后点击第 3 步
    fireEvent.mouseEnter(screen.getByTestId('session-step-minimap'));
    expect(screen.getByTestId('step-minimap-outline-item-5').getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('step-minimap-outline-active-badge').textContent).toBe('当前');

    fireEvent.click(screen.getByTestId('step-minimap-outline-item-3'));
    expect(onJump).toHaveBeenLastCalledWith(3);
  });

  it('内置「仅看提问与最终回答 / 全部步骤」筛选开关在 40 步长会话下精准过滤并可还原', () => {
    const longSteps = makeLongSession(40);
    render(<SessionStepMinimap steps={longSteps} activeStepSeq={1} onJumpToStep={vi.fn()} />);

    const root = screen.getByTestId('session-step-minimap');
    fireEvent.mouseEnter(root);

    // 40 步中 8 步一周期含 1 user + 1 assistant = 共 10 条 Q&A
    expect(screen.getByTestId('step-minimap-count').textContent).toBe('40 步');
    expect(screen.getAllByTestId(/^step-minimap-outline-item-/).length).toBe(40);

    fireEvent.click(screen.getByTestId('step-minimap-filter-qa'));
    expect(root.getAttribute('data-filter')).toBe('qa');
    expect(screen.getByTestId('step-minimap-filter-qa').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('step-minimap-count').textContent).toBe('10/40 步');
    expect(screen.getAllByTestId(/^step-minimap-outline-item-/).length).toBe(10);
    expect(screen.getAllByTestId(/^step-minimap-node-/).length).toBe(10);
    expect(screen.getByTestId('step-minimap-filter-active-dot')).toBeTruthy();

    fireEvent.click(screen.getByTestId('step-minimap-filter-all'));
    expect(root.getAttribute('data-filter')).toBe('all');
    expect(screen.getAllByTestId(/^step-minimap-outline-item-/).length).toBe(40);
    expect(screen.queryByTestId('step-minimap-filter-active-dot')).toBeNull();
  });

  it('无提问与最终回答步骤时切换到 Q&A 筛选展示空态并提供一键复位按钮', () => {
    const toolOnlySteps = [
      makeStep(1, 'tool', 'step a'),
      makeStep(2, 'approval', 'approve b'),
      makeStep(3, 'error', 'boom c'),
    ];
    render(<SessionStepMinimap steps={toolOnlySteps} onJumpToStep={vi.fn()} />);

    fireEvent.mouseEnter(screen.getByTestId('session-step-minimap'));
    fireEvent.click(screen.getByTestId('step-minimap-filter-qa'));

    expect(screen.getByTestId('step-minimap-empty-filtered')).toBeTruthy();
    fireEvent.click(screen.getByTestId('step-minimap-reset-filter'));
    expect(screen.queryByTestId('step-minimap-empty-filtered')).toBeNull();
    expect(screen.getAllByTestId(/^step-minimap-outline-item-/).length).toBe(3);
  });

  it('中英双语自适应切换无裸 key，compact 模式正确生效', async () => {
    await setLanguage('en');
    render(<SessionStepMinimap steps={makeRichSession()} compact onJumpToStep={vi.fn()} />);

    const root = screen.getByTestId('session-step-minimap');
    expect(root.getAttribute('data-compact')).toBe('true');
    expect(root.getAttribute('aria-label')).toBe('Session step minimap');

    fireEvent.mouseEnter(root);
    const outline = screen.getByTestId('session-step-minimap-outline');
    expect(outline.textContent).toContain('Step Outline');
    expect(outline.textContent).toContain('All steps');
    expect(outline.textContent).toContain('Q&A only');
    expect(outline.textContent).toContain('Question');
    expect(outline.textContent).toContain('Tool call');
    expect(outline.textContent).toContain('Approval');
    expect(outline.textContent).toContain('Error');
    expect(outline.textContent).toContain('Final answer');
    expect(outline.textContent).not.toContain('步骤大纲');
  });

  it('亮/暗双主题适配（store 与 antd darkAlgorithm 均正确识别）', () => {
    const { rerender } = render(
      <SessionStepMinimap steps={makeRichSession()} onJumpToStep={vi.fn()} />,
    );
    expect(screen.getByTestId('session-step-minimap').getAttribute('data-theme-mode')).toBe('light');

    act(() => {
      useThemeStore.getState().setMode('dark');
    });
    expect(screen.getByTestId('session-step-minimap').getAttribute('data-theme-mode')).toBe('dark');

    act(() => {
      useThemeStore.getState().setMode('light');
    });
    rerender(
      <ConfigProvider theme={{ algorithm: theme.darkAlgorithm }}>
        <SessionStepMinimap steps={makeRichSession()} onJumpToStep={vi.fn()} />
      </ConfigProvider>,
    );
    expect(screen.getByTestId('session-step-minimap').getAttribute('data-theme-mode')).toBe('dark');
  });

  it('非受控模式点击节点自动更新当前高亮，键盘聚焦展开且失焦收起', () => {
    const onJump = vi.fn();
    render(
      <SessionStepMinimap
        steps={[
          makeStep(1, 'user', '问题 A'),
          makeStep(2, 'tool', null),
          makeStep(3, 'assistant', '答案 A'),
        ]}
        onJumpToStep={onJump}
      />,
    );

    const root = screen.getByTestId('session-step-minimap');
    const node2 = screen.getByTestId('step-minimap-node-2');

    // 键盘聚焦自动展开大纲，空内容步骤显示兜底文案
    fireEvent.focus(node2);
    expect(screen.getByTestId('session-step-minimap-outline')).toBeTruthy();
    expect(screen.getByTestId('step-minimap-preview-2').textContent).toBe('暂无摘要');

    // 非受控下点击节点 3 同步触发 onJumpToStep 并激活高亮指示器
    fireEvent.click(screen.getByTestId('step-minimap-outline-item-3'));
    expect(onJump).toHaveBeenCalledWith(3);
    expect(screen.getByTestId('step-minimap-node-3').getAttribute('data-active')).toBe('true');

    // 失焦到容器外自动收起大纲
    fireEvent.blur(root, { relatedTarget: document.body });
    expect(screen.queryByTestId('session-step-minimap-outline')).toBeNull();
  });

  it('遵循 prefers-reduced-motion：组件关闭过渡且 scrollToWorkbenchStep 回退 auto', () => {
    const container = document.createElement('div');
    const stepEl = document.createElement('div');
    stepEl.setAttribute('data-step-seq', '7');
    const scrollIntoView = vi.fn();
    stepEl.scrollIntoView = scrollIntoView;
    container.appendChild(stepEl);

    mockMatchMedia(false);
    expect(scrollToWorkbenchStep(container, 7)).toBe(true);
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });

    mockMatchMedia(true);
    expect(scrollToWorkbenchStep(container, 7)).toBe(true);
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      behavior: 'auto',
      block: 'center',
      inline: 'nearest',
    });
    expect(scrollToWorkbenchStep(container, 999)).toBe(false);

    render(<SessionStepMinimap steps={makeRichSession()} activeStepSeq={1} onJumpToStep={vi.fn()} />);
    const root = screen.getByTestId('session-step-minimap');
    expect(root.getAttribute('data-reduced-motion')).toBe('true');
    const rail = screen.getByTestId('session-step-minimap-rail');
    expect(rail.style.transitionProperty).toBe('none');
  });

  it('源码守卫：组件内零 transition: all 且不调用未注册的 t() key', () => {
    const src = readFileSync(
      resolve(__dirname, '../components/workbench/SessionStepMinimap.tsx'),
      'utf-8',
    );
    expect(src).not.toMatch(/transition\s*:\s*['"`][^'"`]*\ball\b/i);
    expect(src).not.toMatch(/transitionProperty\s*:\s*['"`]\s*all\s*['"`]/i);
    expect(src).not.toMatch(/\bt\(\s*['"`]/);
  });
});
