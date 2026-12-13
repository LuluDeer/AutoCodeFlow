/**
 * AR-389-05（R390）：版本历史抽屉 Esc 关闭后焦点归还「更多」触发按钮。
 *
 * 缺陷：从页头「更多」下拉进入版本历史后，`rememberTrigger` 记录的
 * `document.activeElement` 可能是即将随下拉卸载的菜单项（或 BODY）——它们
 * `isConnected` 为 true 且带 focus()，旧 restoreFocus 只判 isConnected，隐藏项
 * focus() 不生效 ⇒ Esc 关闭后焦点落 BODY（R389 抽查 1/8 异常）。
 *
 * 本文件用真实 antd Drawer + `useDrawerA11y` 的「任务详情版本抽屉」同构 harness
 * 钉住 Esc 路径：打开时 activeElement 已是 BODY（下拉菜单点击后的真实形态），
 * 旧实现会把 BODY 当 primary；新实现应回退到常驻 `task-more-trigger`。
 */
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Drawer } from 'antd';
import { useDrawerA11y } from '../hooks/useDrawerA11y';

function VersionDrawerHarness() {
  const a11y = useDrawerA11y();
  const [open, setOpen] = useState(false);
  const openFromMoreMenu = () => {
    // 模拟 antd Dropdown 菜单项点击后的焦点现场：button 的 click 不保证聚焦，
    // 真实浏览器中 activeElement 也可能是即将卸载的菜单项/BODY。
    document.body.focus();
    a11y.rememberTrigger('[data-testid="task-more-trigger"]');
    setOpen(true);
  };
  return (
    <>
      <button data-testid="task-more-trigger" type="button">更多</button>
      <button data-testid="version-history" type="button" onClick={openFromMoreMenu}>版本历史</button>
      <Drawer
        title="版本历史"
        placement="right"
        open={open}
        onClose={() => setOpen(false)}
        afterOpenChange={a11y.afterOpenChange}
      >
        <div ref={a11y.contentRef}>
          <button type="button">刷新</button>
        </div>
      </Drawer>
    </>
  );
}

afterEach(() => cleanup());

describe('AR-389-05：版本历史抽屉 Esc 焦点归还', () => {
  it('打开前 activeElement=BODY 时，Esc 关闭后焦点回到 task-more-trigger（不落 BODY）', async () => {
    render(<VersionDrawerHarness />);
    const trigger = screen.getByTestId('task-more-trigger');
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(screen.getByTestId('version-history'));
    await waitFor(() => expect(document.querySelector('.ant-drawer-open')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape', keyCode: 27 });

    await waitFor(() => expect(document.querySelector('.ant-drawer-open')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(document.activeElement).not.toBe(document.body);
  });

  it('常规可见触发入口不回归：焦点仍归还 primary 触发按钮', async () => {
    function VisibleTriggerHarness() {
      const a11y = useDrawerA11y();
      const [open, setOpen] = useState(false);
      return (
        <>
          <button
            data-testid="visible-trigger"
            type="button"
            onClick={() => { a11y.rememberTrigger(); setOpen(true); }}
          >
            打开
          </button>
          <Drawer open={open} onClose={() => setOpen(false)} afterOpenChange={a11y.afterOpenChange} destroyOnHidden>
            <div ref={a11y.contentRef}><button type="button">内容</button></div>
          </Drawer>
        </>
      );
    }
    render(<VisibleTriggerHarness />);
    const trigger = screen.getByTestId('visible-trigger');
    trigger.focus();
    fireEvent.click(trigger);
    await waitFor(() => expect(document.querySelector('.ant-drawer-open')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape', keyCode: 27 });

    await waitFor(() => expect(document.querySelector('.ant-drawer-open')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});
