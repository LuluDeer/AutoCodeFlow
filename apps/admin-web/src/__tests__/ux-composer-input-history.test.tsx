/**
 * UX-OPT-2：工作台输入框历史导航与字数余量微交互测试。
 *
 * 覆盖：
 * - `isCaretOnFirstLineWithoutSelection` / `isCaretOnLastLineWithoutSelection` 纯函数边界；
 * - ArrowUp / ArrowDown / Esc / 点击还原胶囊的完整历史回溯与草稿还原；
 * - 防误触护栏（@ / 弹层、IME、修饰键、多行光标位置、选区、disabled/sending）；
 * - 编辑历史条目立即退出历史浏览态并保留已编辑文本；
 * - 字符预算进度胶囊（<3200 隐藏、80–95% warning、95–100% near-limit、>100% danger + shake）；
 * - 中英双语切换与 CSS 双主题 / reduced-motion / 禁止 transition: all 静态契约。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setLanguage } from '../i18n';
import WorkbenchComposer, {
  WORKBENCH_PROMPT_MAX_CHARS,
  type ComposerDraft,
} from '../components/workbench/WorkbenchComposer';

const WORKBENCH_PROMPT_WARN_CHARS = Math.floor(WORKBENCH_PROMPT_MAX_CHARS * 0.8);
const WORKBENCH_PROMPT_NEAR_LIMIT_CHARS = Math.floor(
  WORKBENCH_PROMPT_MAX_CHARS * 0.95,
);
import {
  isCaretOnFirstLineWithoutSelection,
  isCaretOnLastLineWithoutSelection,
} from '../components/workbench/useComposerInputHistory';
import { saveHistory } from '../components/workbench/prompt-library/prompt-library';
import { useAuthStore } from '../store/auth';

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

function getComposerInput(): HTMLTextAreaElement {
  return screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.sessionStorage.clear();
  useAuthStore.setState({ user: { id: 7, username: 'ux-tester', role: 'user' } });
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  await setLanguage('zh');
});

describe('UX-OPT-2 光标行位纯函数判定', () => {
  it('空串与单行无选区均同时满足首行与末行条件；存在选区一律返回 false', () => {
    expect(isCaretOnFirstLineWithoutSelection('', 0, 0)).toBe(true);
    expect(isCaretOnLastLineWithoutSelection('', 0, 0)).toBe(true);

    expect(isCaretOnFirstLineWithoutSelection('hello', 0, 0)).toBe(true);
    expect(isCaretOnFirstLineWithoutSelection('hello', 5, 5)).toBe(true);
    expect(isCaretOnLastLineWithoutSelection('hello', 0, 0)).toBe(true);
    expect(isCaretOnLastLineWithoutSelection('hello', 5, 5)).toBe(true);

    expect(isCaretOnFirstLineWithoutSelection('hello', 1, 3)).toBe(false);
    expect(isCaretOnLastLineWithoutSelection('hello', 1, 3)).toBe(false);
  });

  it('多行文本严格区分首行、中间行与末行', () => {
    const text = 'line1\nline2\nline3';
    // 首行（0..5）
    expect(isCaretOnFirstLineWithoutSelection(text, 0, 0)).toBe(true);
    expect(isCaretOnFirstLineWithoutSelection(text, 5, 5)).toBe(true);
    expect(isCaretOnLastLineWithoutSelection(text, 5, 5)).toBe(false);

    // 中间行（6..11）
    expect(isCaretOnFirstLineWithoutSelection(text, 8, 8)).toBe(false);
    expect(isCaretOnLastLineWithoutSelection(text, 8, 8)).toBe(false);

    // 末行（12..17）
    expect(isCaretOnFirstLineWithoutSelection(text, 12, 12)).toBe(false);
    expect(isCaretOnLastLineWithoutSelection(text, 12, 12)).toBe(true);
    expect(isCaretOnLastLineWithoutSelection(text, 17, 17)).toBe(true);
  });
});

describe('UX-OPT-2 历史导航核心交互与微动效状态', () => {
  it('无历史记录时按 ArrowUp 不进入历史态、不显示胶囊', () => {
    render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();
    fireEvent.keyDown(input, { key: 'ArrowUp' });

    expect(input.value).toBe('');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();
    expect(input.getAttribute('data-history-swap')).toBeNull();
  });

  it('ArrowUp 步入历史并显示 1/N..N/N 胶囊，ArrowDown 回退到 -1 完整恢复未发草稿', () => {
    saveHistory(['最新指令', '第二条指令', '最早指令']);
    render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();

    // 先输入未发草稿（包含前后空格以验证完整保留）
    fireEvent.change(input, { target: { value: '  未发送草稿  ' } });
    input.setSelectionRange(4, 4);

    // ArrowUp 1 -> 1/3
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('最新指令');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 1/3',
    );
    expect(input.getAttribute('data-history-swap')).toBe('a');

    // ArrowUp 2 -> 2/3（交替 swap 相位触发 140ms 淡入）
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('第二条指令');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 2/3',
    );
    expect(input.getAttribute('data-history-swap')).toBe('b');

    // ArrowUp 3 -> 3/3
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('最早指令');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 3/3',
    );
    expect(input.getAttribute('data-history-swap')).toBe('a');

    // 到最旧条目再按 ArrowUp 保持不动、不回绕、不重复闪动
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('最早指令');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 3/3',
    );
    expect(input.getAttribute('data-history-swap')).toBe('a');

    // ArrowDown 逐步向新方向回退
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('第二条指令');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 2/3',
    );

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('最新指令');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 1/3',
    );

    // 回到 -1：完整恢复用户未发草稿，隐藏胶囊
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('  未发送草稿  ');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();
  });

  it('Esc 快捷键与点击胶囊还原按钮均立即退出历史态并恢复草稿', () => {
    saveHistory(['历史一', '历史二']);
    render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();
    fireEvent.change(input, { target: { value: '草稿快照' } });

    // 进入历史并通过 Esc 恢复
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('历史二');
    expect(screen.getByTestId('workbench-composer-history-pill')).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('草稿快照');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();

    // 再次进入历史并通过点击胶囊中的 Esc 按钮恢复
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('历史一');
    fireEvent.click(screen.getByTestId('workbench-composer-history-restore'));
    expect(input.value).toBe('草稿快照');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();
  });

  it('在回填的历史上键入任意字符立即退出历史浏览态并保留已编辑文本', () => {
    saveHistory(['巡检生产集群', '检查告警']);
    render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();
    fireEvent.change(input, { target: { value: '原草稿' } });

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('巡检生产集群');
    expect(screen.getByTestId('workbench-composer-history-pill')).toBeTruthy();

    // 用户编辑回填文本 -> 立刻退出历史态、保留编辑后文本
    fireEvent.change(input, { target: { value: '巡检生产集群 - 仅华东' } });
    expect(input.value).toBe('巡检生产集群 - 仅华东');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();
    expect(input.getAttribute('data-history-swap')).toBeNull();

    // 退出历史态后按 ArrowDown 不应误还原旧草稿
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('巡检生产集群 - 仅华东');
  });

  it('多行草稿与多行历史条目遵守首行 ArrowUp / 末行 ArrowDown 护栏', () => {
    saveHistory(['历史首行\n历史末行', '更早单行']);
    render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();

    // 多行草稿：光标在第二行时不拦截 ArrowUp
    fireEvent.change(input, { target: { value: '草稿首行\n草稿次行' } });
    input.setSelectionRange(8, 8);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('草稿首行\n草稿次行');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();

    // 光标在首行但存在选区时不拦截 ArrowUp
    input.setSelectionRange(0, 2);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('草稿首行\n草稿次行');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();

    // 光标在首行且无选区时步入历史
    input.setSelectionRange(2, 2);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('历史首行\n历史末行');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 1/2',
    );

    // 此时光标在多行历史的首行：按 ArrowDown 不应跳出条目（留给用户移到第二行）
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('历史首行\n历史末行');

    // 连按 ArrowUp 仍可继续向上翻到更早历史
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('更早单行');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 2/2',
    );

    // 按 ArrowDown 回到多行历史（光标落在末行），再按 ArrowDown 还原多行草稿
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('历史首行\n历史末行');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.value).toBe('草稿首行\n草稿次行');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();
  });

  it('防误触护栏：@ / 弹层打开、IME 组合态、修饰键、disabled / sending 均不拦截', () => {
    saveHistory(['历史条目']);
    const { rerender } = render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();

    // 1. 修饰键不拦截
    for (const mod of [
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
    ]) {
      fireEvent.keyDown(input, { key: 'ArrowUp', ...mod });
      expect(input.value).toBe('');
      expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();
    }

    // 2. IME 组合态（keyCode 229 或 compositionStart..End）不拦截
    fireEvent.keyDown(input, { key: 'ArrowUp', keyCode: 229 });
    expect(input.value).toBe('');

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('');
    fireEvent.compositionEnd(input);

    // 3. `/` 弹层打开时不拦截历史导航
    fireEvent.change(input, { target: { value: '/pl', selectionStart: 3 } });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('/pl');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();

    // 4. `@` 弹层打开时不拦截历史导航
    fireEvent.change(input, { target: { value: '@ops', selectionStart: 4 } });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('@ops');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();

    // 清空后验证 disabled / sending 不拦截
    fireEvent.change(input, { target: { value: '' } });
    rerender(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
        disabled
      />,
    );
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('');

    rerender(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending
      />,
    );
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('');
  });

  it('发送历史条目后立即记入历史并退出历史浏览态，seedToken 变化也会重置历史态', async () => {
    saveHistory(['旧指令']);
    const onSend = vi.fn();
    const { rerender } = render(
      <WorkbenchComposer
        onSend={onSend}
        onCancel={vi.fn()}
        running={false}
        sending={false}
        seedToken={0}
      />,
    );
    const input = getComposerInput();

    // 先发送一条新指令
    fireEvent.change(input, { target: { value: '最新执行任务' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect((onSend.mock.calls[0][0] as ComposerDraft).prompt).toBe('最新执行任务');
    expect(input.value).toBe('');

    // 立刻按 ArrowUp 应召回刚发送的指令作为 1/2
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.value).toBe('最新执行任务');
    expect(screen.getByTestId('workbench-composer-history-pill').textContent).toContain(
      '历史 1/2',
    );

    // 切换会话（seedToken 变化）自动退出历史态并清空草稿
    rerender(
      <WorkbenchComposer
        onSend={onSend}
        onCancel={vi.fn()}
        running={false}
        sending={false}
        seedToken={1}
      />,
    );
    expect(input.value).toBe('');
    expect(screen.queryByTestId('workbench-composer-history-pill')).toBeNull();
  });
});

describe('UX-OPT-2 字符预算进度反馈（80% / 95% / >100%）', () => {
  it('低于 3200 不渲染；3200–3800 为 warning，3801–4000 为 near-limit，>4000 为 over 并保留 too-long', () => {
    const onSend = vi.fn();
    render(
      <WorkbenchComposer
        onSend={onSend}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();

    // 3199 (< 80%) -> 隐藏
    fireEvent.change(input, {
      target: { value: 'a'.repeat(WORKBENCH_PROMPT_WARN_CHARS - 1) },
    });
    expect(screen.queryByTestId('workbench-composer-char-budget')).toBeNull();

    // 3200 (80%) -> warning, 余 800 字
    fireEvent.change(input, {
      target: { value: 'a'.repeat(WORKBENCH_PROMPT_WARN_CHARS) },
    });
    let budget = screen.getByTestId('workbench-composer-char-budget');
    expect(budget.getAttribute('data-level')).toBe('warning');
    expect(budget.getAttribute('data-remaining')).toBe('800');
    expect(budget.textContent).toContain('余 800 字');
    expect(screen.queryByTestId('workbench-composer-too-long')).toBeNull();

    // 3800 (95%) -> 仍为 warning, 余 200 字
    fireEvent.change(input, {
      target: { value: 'a'.repeat(WORKBENCH_PROMPT_NEAR_LIMIT_CHARS) },
    });
    budget = screen.getByTestId('workbench-composer-char-budget');
    expect(budget.getAttribute('data-level')).toBe('warning');
    expect(budget.getAttribute('data-remaining')).toBe('200');
    expect(budget.textContent).toContain('余 200 字');

    // 3801–4000 (>95%–100%) -> near-limit，4000 仍可发送
    fireEvent.change(input, {
      target: { value: 'a'.repeat(WORKBENCH_PROMPT_MAX_CHARS) },
    });
    budget = screen.getByTestId('workbench-composer-char-budget');
    expect(budget.getAttribute('data-level')).toBe('near-limit');
    expect(budget.getAttribute('data-remaining')).toBe('0');
    expect(budget.textContent).toContain('余 0 字');
    expect(screen.queryByTestId('workbench-composer-too-long')).toBeNull();
    expect((screen.getByTestId('workbench-send') as HTMLButtonElement).disabled).toBe(
      false,
    );

    // 4005 (>100%) -> over + 保留 workbench-composer-too-long + Enter 触发抖动但不提交
    fireEvent.change(input, {
      target: { value: 'a'.repeat(WORKBENCH_PROMPT_MAX_CHARS + 5) },
    });
    budget = screen.getByTestId('workbench-composer-char-budget');
    expect(budget.getAttribute('data-level')).toBe('over');
    expect(budget.getAttribute('data-remaining')).toBe('-5');
    expect(budget.textContent).toContain('超出 5 字');
    expect(screen.getByTestId('workbench-composer-too-long')).toBeTruthy();
    expect((screen.getByTestId('workbench-send') as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('workbench-composer-char-budget').getAttribute('data-shake'),
    ).toBe('b');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('workbench-composer-char-budget').getAttribute('data-shake'),
    ).toBe('a');

    // 回落到 3100 -> 恢复隐藏
    fireEvent.change(input, { target: { value: 'a'.repeat(3100) } });
    expect(screen.queryByTestId('workbench-composer-char-budget')).toBeNull();
    expect(screen.queryByTestId('workbench-composer-too-long')).toBeNull();
  });

  it('英文界面下历史胶囊与字符预算胶囊均输出完整英文文案，无裸 key', async () => {
    await setLanguage('en');
    saveHistory(['Check pod status', 'Tail error logs']);
    render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );
    const input = getComposerInput();

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    const pill = screen.getByTestId('workbench-composer-history-pill');
    expect(pill.textContent).toContain('History 1/2');
    expect(pill.textContent).toContain('Restore draft');
    expect(pill.textContent).not.toContain('workbenchPrefs.');

    fireEvent.change(input, {
      target: { value: 'x'.repeat(WORKBENCH_PROMPT_WARN_CHARS) },
    });
    const budgetWarn = screen.getByTestId('workbench-composer-char-budget');
    expect(budgetWarn.textContent).toContain('800 left');
    expect(budgetWarn.textContent).not.toContain('workbenchPrefs.');

    fireEvent.change(input, {
      target: { value: 'x'.repeat(WORKBENCH_PROMPT_MAX_CHARS + 3) },
    });
    const budgetOver = screen.getByTestId('workbench-composer-char-budget');
    expect(budgetOver.textContent).toContain('3 over');
  });
});

describe('UX-OPT-2 样式与动效契约守卫', () => {
  it('ux-workbench-composer.css 完整声明双主题 token、语义色、tabular-nums、reduced-motion 且无 transition: all', () => {
    const cssPath = resolve(
      __dirname,
      '..',
      'styles',
      'ux-workbench-composer.css',
    );
    const css = readFileSync(cssPath, 'utf-8');
    const codeOnly = css.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(codeOnly).not.toMatch(/transition\s*:\s*all/i);
    expect(codeOnly).not.toMatch(/transition-property\s*:[^;]*\ball\b/i);
    expect(codeOnly).toContain(':root');
    expect(codeOnly).toContain("[data-theme='dark']");
    expect(codeOnly).toContain('var(--acf-color-warning)');
    expect(codeOnly).toContain('var(--acf-color-danger)');
    expect(codeOnly).toContain('tabular-nums');
    expect(codeOnly).toContain('@media (prefers-reduced-motion: reduce)');
    expect(codeOnly).toContain('165ms');
    expect(codeOnly).toContain('140ms');
  });
});
