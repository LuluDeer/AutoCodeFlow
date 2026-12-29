import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { recordPromptHistory } from '../components/workbench/prompt-library/prompt-library';
import WorkbenchCenter, { type WorkbenchCenterProps } from '../pages/workbench/WorkbenchCenter';

const mediaQueryList = (query: string, matches: boolean): MediaQueryList => ({
  matches,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
}) as unknown as MediaQueryList;

beforeEach(async () => {
  await setLanguage('zh');
  if (!window.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function start(props: Partial<WorkbenchCenterProps> = {}) {
  const onSend = vi.fn();
  const onDraftChange = vi.fn();
  render(
    <WorkbenchCenter
      detail={null} live={false} running={false} sending={false} actingKey={null}
      starterPrompt="" starterCadence="once" seedToken={0}
      onSend={onSend} onDraftChange={onDraftChange} onCancel={vi.fn()} onDecide={vi.fn()} onRetry={vi.fn()}
      {...props}
    />,
  );
  return {
    input: screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement,
    summary: screen.getByTestId('workbench-empty-start'),
    plan: screen.getByTestId('workbench-empty-quick-plan'),
    onSend,
    onDraftChange,
  };
}

function expectEditing(input: HTMLTextAreaElement, value: string) {
  expect(input.value).toBe(value);
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([value.length, value.length]);
}

describe('空态示例 → 继续编辑', () => {
  it('键盘激活只填入；可切换纯示例，长按 Enter 或输入法确认不误发', async () => {
    const user = userEvent.setup();
    const { input, summary, plan, onSend, onDraftChange } = start();
    expect(screen.getByRole('textbox', { description: /Shift\+Enter/ })).toBe(input);
    expect(screen.getByRole('button', { name: /总结当前进展/, description: '选择示例，编辑后发送' })).toBe(summary);
    await act(async () => {
      summary.focus();
      await user.keyboard('{Enter>}');
    });
    expectEditing(input, summary.title);
    expect(onDraftChange).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    await act(() => user.keyboard('{/Enter}'));
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(plan);
    expectEditing(input, plan.title);
    await act(() => user.keyboard('{Shift>}{Enter}{/Shift}补充目标'));
    expectEditing(input, `${plan.title}\n补充目标`);
    expect(onSend).not.toHaveBeenCalled();
    await act(() => user.keyboard('{Enter}'));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ prompt: `${plan.title}\n补充目标` }));
  });

  it('长草稿追加示例并聚焦文末，重复选择时不重复插入，不重置频率', () => {
    const draft = '保留已有内容\n'.repeat(14);
    const { input, summary, onSend } = start({ starterPrompt: draft, starterCadence: 'daily' });
    Object.defineProperty(input, 'scrollHeight', { get: () => input.value.length * 2 });
    for (let i = 0; i < 2; i += 1) {
      input.scrollTop = 0;
      input.setSelectionRange(1, 5);
      act(() => summary.focus());
      fireEvent.click(summary);
      expectEditing(input, draft + summary.title);
      expect(input.scrollTop).toBe(input.scrollHeight);
    }
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('workbench-send'));
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({
      prompt: draft + summary.title, cadence: 'daily',
    }));
  });

  it('手改后追加示例，超长时仍保留全部输入但不能发送', () => {
    const { input, summary, plan, onSend } = start();
    fireEvent.click(summary);
    const edited = summary.title.padEnd(4_000, '字');
    fireEvent.change(input, { target: { value: edited } });
    fireEvent.click(plan);
    expectEditing(input, `${edited}\n${plan.title}`);
    expect(screen.getByTestId('workbench-composer-too-long')).toBeTruthy();
    expect((screen.getByTestId('workbench-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('插入历史也算手改，再点示例不会吞掉已填入的内容', async () => {
    recordPromptHistory('只看本周');
    const { input, summary, plan, onSend } = start();
    fireEvent.click(summary);
    fireEvent.click(await screen.findByTestId('workbench-prefs-library-button'));
    fireEvent.click(await screen.findByTestId('workbench-prefs-history-item'));
    expect(input.value).toBe(`${summary.title}只看本周`);
    fireEvent.click(plan);
    expectEditing(input, `${summary.title}只看本周\n${plan.title}`);
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('空态执行频率', () => {
  const picker = () => screen.getByRole('combobox', { name: '执行频率' });

  it.each([
    ['单次', 'once'], ['每小时', 'hourly'], ['每天', 'daily'], ['每周', 'weekly'], ['每月', 'monthly'],
  ])('窄屏更多里只有一个入口：选择%s并提交原始频率', async (label, cadence) => {
    const { summary, input, onSend } = start({ starterCadence: cadence === 'once' ? 'daily' : 'once' });
    const more = screen.getByTestId('workbench-composer-more');
    expect(screen.queryByTestId('workbench-cadence')).toBeNull();
    fireEvent.click(more);
    fireEvent.mouseDown(picker());
    const option = await screen.findByRole('option', { name: label });
    expect(screen.getAllByRole('option')).toHaveLength(5);
    fireEvent.click(option);
    const trigger = screen.getByTestId('workbench-cadence');
    expect(trigger.textContent).toBe(label);
    expect(trigger.classList.contains('cxwb-cadence-select--active')).toBe(cadence !== 'once');
    fireEvent.click(more);
    fireEvent.click(summary);
    expectEditing(input, summary.title);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('workbench-send'));
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ prompt: summary.title, cadence }));
  });

  it('宽屏始终只有一个入口，键盘切换不影响已有输入，也不发送', async () => {
    const width = 1280;
    vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
      mediaQueryList(query, query === '(min-width: 1280px)' && width >= 1280),
    );
    const { input, onSend } = start({ starterPrompt: '每周核对' });
    const cadence = picker();
    fireEvent.click(screen.getByTestId('workbench-composer-more'));
    expect(picker()).toBe(cadence);
    act(() => cadence.focus());
    fireEvent.keyDown(cadence, { key: 'Enter', which: 13, keyCode: 13 });
    await screen.findByRole('option', { name: '每小时' });
    fireEvent.keyDown(cadence, { key: 'ArrowDown', which: 40, keyCode: 40 });
    fireEvent.keyDown(cadence, { key: 'Enter', which: 13, keyCode: 13 });
    expect(screen.getByTestId('workbench-cadence').textContent).toBe('每小时');
    expect(input.value).toBe('每周核对');
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('空态「制作自动化应用」起步示例', () => {
  it('快速开始包含应用制作示例，点击只填入结构化 prompt 并聚焦文末，不直接发送', () => {
    const { input, onSend } = start();
    const cards = screen.getByTestId('workbench-center-empty').querySelectorAll('.cxwb-suggest-item');
    expect(cards).toHaveLength(5);
    const appBuild = screen.getByTestId('workbench-empty-quick-appBuild');
    expect(appBuild.textContent).toContain('制作自动化应用');
    expect(appBuild.getAttribute('title')).toContain('管理员权限');
    fireEvent.click(appBuild);
    const prompt = appBuild.getAttribute('title')!;
    expect(prompt).toContain('目标');
    expect(prompt).toContain('运行环境');
    expect(prompt).toContain('验收标准');
    for (const stage of ['开发', '本地试跑', '上传', '部署', '迭代']) {
      expect(prompt).toContain(stage);
    }
    // 措辞刻意避开 /计划|方案|规划|拆解步骤/，否则推断为只读 plan 会话
    expect(prompt).not.toMatch(/计划|方案|规划|拆解步骤/);
    expectEditing(input, prompt);
    expect(onSend).not.toHaveBeenCalled();
  });
});
