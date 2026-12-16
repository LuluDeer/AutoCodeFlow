/**
 * P1.5 设计锁 §6.3：干预抽屉与二次确认框的键盘可达 / 焦点管理。
 *
 * ## 这批修的是什么（修前实测证据，见每条 it 里的「反证」注释）
 *  · 抽屉打开后焦点落在「× 关闭」而不是面板/标题 → 读屏不播标题，Enter 直接误关；
 *  · 关闭后焦点掉回 BODY → 键盘用户要从页首重新 Tab 一遍才能回到原来的节点；
 *  · 抽屉里再开二次确认框时，Esc 被**两层**都处理 → 取消确认连带关掉整个抽屉
 *    （两个监听都挂在 document 上，先注册的抽屉先跑）；
 *  · 「×」的可访问名就是字面量「×」；
 *  · pause 的确认框 body 只有 textarea，旧的 `querySelector('input, button')`
 *    什么都匹配不到 ⇒ 焦点留在背景的动作按钮上（模态只声明、不生效）。
 *
 * ## 判据边界（不假装）
 * jsdom 不做布局、不做命中测试：下面能证明的是**焦点落点、aria 属性、事件语义**
 * （focus / Esc / Tab 走的是同一套 DOM 事件，与浏览器一致）。
 * 不能证明、必须留给真浏览器的：焦点环是否可见、`aria-modal` 是否真的挡住读屏的
 * 浏览模式、44px 触屏热区的实际命中面积（这里只做 CSS 结构守卫）、遮罩对指针事件
 * 的真实拦截。
 *
 * 一处 jsdom 与浏览器的语义差：jsdom **不实现**按钮的键盘激活
 * （实测 fireEvent.keyDown(button, {key:'Enter'|' '}) ⇒ onClick 调用 0 次），
 * 所以「Enter/Space 等价于点击」只能用 user-event 模拟 UA 行为，其余交互一律走
 * fireEvent（与既有 42 个用例同款，避免 act 噪声）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AtRule, type Declaration, type Rule } from 'postcss';
import { orchestrationApi } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import { ModalDialog, SideDrawer } from '../components/Ui';
import { nodeRun, renderAt, resetApiMock, run, runRow, T } from './helpers';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    orchestrationApi: {
      listGraphs: vi.fn(),
      createGraph: vi.fn(),
      getGraph: vi.fn(),
      listRuns: vi.fn(),
      getRun: vi.fn(),
      getTrace: vi.fn(),
      pauseRun: vi.fn(),
      resumeRun: vi.fn(),
      nodeAction: vi.fn(),
    },
  };
});

beforeEach(() => {
  resetApiMock();
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({
    data: [runRow],
    total: 1,
    page: 1,
    pageSize: 50,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mockState(state: string) {
  vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, nodeRuns: [nodeRun(state)] });
}

/**
 * 点一个按钮并按浏览器的真实顺序落焦点（mousedown 先聚焦，再 click）：
 * fireEvent.click 不搬焦点，单靠它会掩盖「触发按钮是不是焦点起点」这件事。
 */
function press(el: HTMLElement) {
  el.focus();
  fireEvent.click(el);
}

/** 打开 employee-a 节点抽屉；用户路径是「先聚焦节点（Tab 或点击）再进入」。 */
async function openDrawer() {
  renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
  await waitFor(() => expect(screen.getAllByTestId('orch-node').length).toBeGreaterThan(0));
  const trigger = document.querySelector<HTMLElement>(
    '[data-testid="orch-node"][data-node-key="employee-a"]',
  );
  if (!trigger) throw new Error('节点按钮缺失（夹具与 DAG 渲染不一致）');
  press(trigger);
  await waitFor(() => expect(screen.getByTestId('orch-node-drawer')).toBeTruthy());
  return trigger;
}

function panel() {
  return screen.getByTestId('orch-node-drawer');
}

/** 面板内可操作元素（文档序），与 dialogFocus 的候选集保持一致。 */
function focusablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
}

describe('§6.3 干预抽屉：焦点进场、标题播报、焦点归还', () => {
  it('打开后焦点进入抽屉面板本身，并由 aria-labelledby 播报标题', async () => {
    mockState('failed');
    await openDrawer();

    const drawer = panel();
    // 面板是可编程焦点（tabIndex=-1）：读屏先读标题，再让用户 Tab 进第一个动作。
    expect(drawer.getAttribute('role')).toBe('dialog');
    expect(drawer.getAttribute('aria-modal')).toBe('true');
    expect(drawer.getAttribute('tabindex')).toBe('-1');
    const labelId = drawer.getAttribute('aria-labelledby');
    expect(labelId).toBeTruthy();
    const title = document.getElementById(labelId as string)?.textContent ?? '';
    expect(title.length).toBeGreaterThan(0);
    expect(drawer.textContent).toContain(title);

    // 反证：修前这里是 `×` 按钮（acf-btn--text），焦点从未进入面板本体。
    expect(document.activeElement).toBe(drawer);
    // 可访问名来自标题而不是 aria-label：role+name 查询走的是真实无障碍名计算。
    expect(screen.getByRole('dialog', { name: title })).toBe(drawer);
  });

  it('「×」有真实可访问名，面板内按钮都是 type=button 且带 aria-label', async () => {
    mockState('failed');
    await openDrawer();

    const closeBtn = within(panel()).getByRole('button', { name: '关闭对话框' });
    // 反证：修前可访问名是字面量「×」，读屏会念「乘号 按钮」。
    expect(closeBtn.textContent).toBe('×');
    expect(closeBtn.getAttribute('type')).toBe('button');

    const buttons = Array.from(panel().querySelectorAll('button'));
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) {
      // 表单外的按钮显式 type=button：缺省 submit 会在 <form> 上下文里误提交。
      expect(button.getAttribute('type')).toBe('button');
      expect((button.getAttribute('aria-label') ?? button.textContent ?? '').length).toBeGreaterThan(0);
    }
    // 动作按钮的可访问名说清作用对象，不是裸动词。
    expect(within(panel()).getByRole('button', { name: '重试该失败节点' })).toBeTruthy();
  });

  // 三个有动作的 state 各跑一遍，才覆盖到全部六个动作按钮：只测 failed 会漏掉
  // cancel（它只在 blocked 出现），这正是「Label in Name」缺陷藏身的位置。
  it.each(['blocked', 'failed', 'running'])(
    '动作按钮的可访问名包含可见文案（state=%s，WCAG 2.5.3 Label in Name）',
    async (state) => {
      // aria-label 会**覆盖**可见文本成为无障碍名：两者一旦不成包含关系，语音输入
      // 用户念界面上的「取消执行」就找不到同一个按钮。修前 cancel 正是这样：
      // 可见「取消执行」，可访问名却是「取消该节点的执行」。
      mockState(state);
      await openDrawer();

      const actions = within(panel()).getAllByTestId(/^orch-act-/);
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) {
        const visible = (action.textContent ?? '').trim();
        const accessible = action.getAttribute('aria-label') ?? '';
        expect(visible.length, `${action.getAttribute('data-testid')} 缺可见文案`).toBeGreaterThan(0);
        expect(accessible, `${action.getAttribute('data-testid')} 的可访问名不含可见文案`).toContain(
          visible,
        );
      }
    },
  );

  it('Esc 关闭后焦点归还到打开它的节点按钮', async () => {
    mockState('failed');
    const trigger = await openDrawer();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('orch-node-drawer')).toBeNull());

    // 反证：修前焦点落在 BODY，键盘位置凭空丢失。
    expect(document.activeElement).toBe(trigger);
  });

  it('点「×」关闭同样把焦点还给触发节点', async () => {
    mockState('failed');
    const trigger = await openDrawer();

    press(within(panel()).getByRole('button', { name: '关闭对话框' }));
    await waitFor(() => expect(screen.queryByTestId('orch-node-drawer')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('触发入口已不在文档里时退回页面容器，不把焦点丢给 BODY', async () => {
    const drawer = (open: boolean) => (
      <>
        <div data-testid="page-shell" tabIndex={-1} />
        <SideDrawer
          open={open}
          title="节点详情"
          closeLabel="关闭对话框"
          onClose={() => undefined}
          returnFocusSelector='[data-node-key="gone"]'
          fallbackSelector='[data-testid="page-shell"]'
          testId="orch-node-drawer"
        >
          <p>内容</p>
        </SideDrawer>
      </>
    );
    const { rerender } = render(drawer(true));
    await waitFor(() => expect(document.activeElement).toBe(panel()));

    rerender(drawer(false));
    await waitFor(() => expect(screen.queryByTestId('orch-node-drawer')).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId('page-shell'));
  });

  it('Tab 在面板内循环：最后一个动作按钮之后回到「×」，Shift+Tab 反向', async () => {
    mockState('failed');
    await openDrawer();

    const items = focusablesIn(panel());
    expect(items.length).toBeGreaterThan(2);
    const first = items[0];
    const last = items[items.length - 1];

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

describe('§6.3 二次确认框：默认焦点 / Esc 不提交 / Enter 提交 / 焦点还原', () => {
  it('打开后焦点进入对话框内的首个输入控件（确认按钮未启用时）', async () => {
    mockState('running');
    await openDrawer();

    press(within(panel()).getByRole('button', { name: '暂停该节点' }));
    const dialog = await screen.findByTestId('orch-intervention-dialog');

    // 反证：修前 pause 的 body 只有 textarea，`input, button` 匹配不到，
    // 焦点留在背景的「暂停」按钮上（模态只声明、不生效）。
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId('orch-intervention-reason'));
  });

  it('确认按钮可聚焦时拿到默认焦点（data-autofocus 契约）', async () => {
    render(
      <ModalDialog
        open
        title="确认人工干预"
        onClose={() => undefined}
        onConfirm={() => undefined}
        confirmLabel="确认执行"
        cancelLabel="返回"
        closeLabel="关闭对话框"
        testId="orch-intervention-dialog"
      >
        <textarea data-testid="probe-field" />
      </ModalDialog>,
    );
    const confirm = await screen.findByRole('button', { name: '确认执行' });
    expect(confirm.getAttribute('data-autofocus')).toBe('');
    // 可聚焦 ⇒ 就是它拿默认焦点；产品路径里它因「理由必填」处于 disabled，
    // 于是自动降级到首个输入控件（上一条用例覆盖的正是降级分支）。
    expect(document.activeElement).toBe(confirm);
  });

  it('对话框内 Esc 只取消本层：不提交、且不连带关掉整个抽屉', async () => {
    mockState('running');
    await openDrawer();
    const pause = within(panel()).getByRole('button', { name: '暂停该节点' });
    press(pause);
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());
    fireEvent.change(screen.getByTestId('orch-intervention-reason'), {
      target: { value: '先填好理由再取消' },
    });

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull());
    // 反证：修前两层的 document 监听都会跑，抽屉一起被关掉。
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
    expect(orchestrationApi.pauseRun).not.toHaveBeenCalled();
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
    // 取消后焦点回到打开它的动作按钮，而不是掉到 BODY。
    expect(document.activeElement).toBe(pause);
  });

  it('Enter 等价于点击确认（只发一次请求）', async () => {
    const user = userEvent.setup();
    mockState('failed');
    await openDrawer();
    press(within(panel()).getByRole('button', { name: '重试该失败节点' }));
    fireEvent.change(await screen.findByTestId('orch-intervention-reason'), {
      target: { value: '按 Enter 提交' },
    });

    const confirm = within(screen.getByTestId('orch-intervention-dialog')).getByRole('button', {
      name: '确认执行',
    }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    confirm.focus();
    // 只有 user-event 会模拟 UA 的「按钮 Enter 激活」；包一层 act 免得状态更新
    // 落在 act 之外（jsdom 本身不派发这次 click，见文件头说明）。
    await act(async () => {
      await user.keyboard('{Enter}');
    });

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull());
  });

  it('成功后对话框关闭、焦点回到打开它的动作按钮（不是 BODY）', async () => {
    mockState('failed');
    await openDrawer();
    const retry = within(panel()).getByRole('button', { name: '重试该失败节点' });
    press(retry);
    fireEvent.change(await screen.findByTestId('orch-intervention-reason'), {
      target: { value: '重试并复核' },
    });
    press(
      within(screen.getByTestId('orch-intervention-dialog')).getByRole('button', { name: '确认执行' }),
    );

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull());
    expect(document.activeElement).toBe(retry);
  });

  it('失败后焦点落到顶部错误条（可读位置），对话框已关闭、抽屉仍开', async () => {
    mockState('failed');
    await openDrawer();
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue({ __status: 403 });

    press(within(panel()).getByRole('button', { name: '重试该失败节点' }));
    fireEvent.change(await screen.findByTestId('orch-intervention-reason'), {
      target: { value: '越权尝试' },
    });
    press(
      within(screen.getByTestId('orch-intervention-dialog')).getByRole('button', { name: '确认执行' }),
    );

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.getAttribute('tabindex')).toBe('-1');
    // 对话框按既有语义关闭（失败要保留旧数据并回到页面），焦点必须落在仍然可读的
    // 失败文案上，而不是掉到 BODY。
    await waitFor(() => expect(document.activeElement).toBe(banner));
    expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull();
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();

    // 错误条在抽屉打开期间仍要可键盘到达（R13 定下的决策）：Tab 不把它拽回抽屉。
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(banner);
  });

  it('对话框内 Tab 在面板内循环，焦点不外泄到抽屉背景', async () => {
    mockState('running');
    await openDrawer();
    press(within(panel()).getByRole('button', { name: '暂停该节点' }));
    const dialog = await screen.findByTestId('orch-intervention-dialog');

    const items = focusablesIn(dialog);
    expect(items.length).toBeGreaterThan(1);
    const last = items[items.length - 1];
    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(items[0]);
  });
});

describe('§6.3 移动端热区（CSS 结构守卫）', () => {
  const CSS_PATH = join(__dirname, '..', 'orchestration.css');

  function mediaBlocks(): { params: string; rules: { selector: string; decls: Declaration[] }[] }[] {
    if (!existsSync(CSS_PATH)) throw new Error(`缺 ${CSS_PATH}（扫描面塌方）`);
    const root = parse(readFileSync(CSS_PATH, 'utf8'));
    const found: { params: string; rules: { selector: string; decls: Declaration[] }[] }[] = [];
    root.walkAtRules('media', (at: AtRule) => {
      const rules: { selector: string; decls: Declaration[] }[] = [];
      at.walkRules((rule: Rule) => {
        const decls: Declaration[] = [];
        rule.walkDecls((decl: Declaration) => {
          decls.push(decl);
        });
        rules.push({ selector: rule.selector.replace(/\s+/g, ' '), decls });
      });
      found.push({ params: at.params, rules });
    });
    if (found.length === 0) throw new Error('orchestration.css 里没有任何 @media（结构红）');
    return found;
  }

  it('窄屏媒体查询里，抽屉与确认框内按钮的 min-height 达到 44px', () => {
    // 文件里还有 1100px 的布局断点：按选择器找规则，不按「第一个 max-width」找块，
    // 否则扫到的是一张不含热区规则的块（这条断言自己先踩过一次）。
    const narrow = mediaBlocks().filter((block) => /max-width/.test(block.params));
    expect(narrow.length, '缺窄屏 @media（热区规则无处安放）').toBeGreaterThan(0);
    for (const selector of ['.acf-orch-drawer .acf-btn', '.acf-orch-dialog .acf-btn']) {
      const rule = narrow
        .flatMap((block) => block.rules)
        .find((item) => item.selector.split(',').map((s) => s.trim()).includes(selector));
      expect(rule, `缺 ${selector} 的窄屏规则`).toBeTruthy();
      const minHeight = rule?.decls.find((decl) => decl.prop === 'min-height');
      // 令牌 --acf-touch-target 在 acf-tokens.css 里就是 44px；这里连兜底值一起认。
      expect(minHeight?.value ?? '').toMatch(/44px/);
    }
  });

  it('面板本体不画整块焦点外框（可见键盘环留给面板内的控件）', () => {
    const decls: { selector: string; prop: string; value: string }[] = [];
    const root = parse(readFileSync(CSS_PATH, 'utf8'));
    root.walkRules((rule: Rule) => {
      rule.walkDecls((decl: Declaration) => {
        decls.push({
          selector: rule.selector.replace(/\s+/g, ' '),
          prop: decl.prop,
          value: decl.value.trim(),
        });
      });
    });
    for (const selector of ['.acf-orch-drawer:focus', '.acf-orch-dialog:focus']) {
      const hit = decls.find(
        (item) =>
          item.prop === 'outline' && item.selector.split(',').map((s) => s.trim()).includes(selector),
      );
      expect(hit, `缺 ${selector} { outline }`).toBeTruthy();
      expect(hit?.value).toBe('none');
    }
    // 可操作控件仍必须有自己可见的焦点环（不能被上面的 outline:none 波及）。
    for (const selector of ['.acf-btn:focus-visible', '.acf-input:focus-visible']) {
      const hit = decls.find(
        (item) =>
          item.prop === 'outline' && item.selector.split(',').map((s) => s.trim()).includes(selector),
      );
      expect(hit, `缺 ${selector} 的焦点环`).toBeTruthy();
      expect(hit?.value).toContain('solid');
    }
  });
});
