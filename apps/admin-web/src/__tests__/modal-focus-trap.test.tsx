import { describe, expect, it, beforeAll } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import ModalFocusTrap from '../components/ui/ModalFocusTrap';

/**
 * R18-A11Y：Modal 焦点环兜底。jsdom 不执行原生 Tab 遍历，故直接向 document 发
 * keydown 验证捕获层；真实浏览器的 Tab 序列由 e2e/ux-r18-browser-findings.spec.ts 覆盖。
 */
beforeAll(() => {
  // jsdom 的 getClientRects 恒为空，组件用它与 display/visibility 一起判可见性。
  Object.defineProperty(HTMLElement.prototype, 'getClientRects', {
    configurable: true,
    value() {
      return [{ width: 10, height: 10 }] as unknown as DOMRectList;
    },
  });
});

describe('R18 ModalFocusTrap', () => {
  it('Tab 从最后一个可聚焦元素回到第一个，Shift+Tab 反向闭合', () => {
    render(
      <>
        <ModalFocusTrap />
        <div className="ant-modal">
          <button type="button">first</button>
          <button type="button">last</button>
        </div>
      </>,
    );
    const first = screenButton('first');
    const last = screenButton('last');

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    cleanup();
  });

  it('Drawer：Tab 到末尾后焦点回到抽屉内，不得落到 body（rc useLockFocus 同款兜底）', () => {
    render(
      <>
        <ModalFocusTrap />
        <div className="ant-drawer">
          <button type="button">drawer-first</button>
          <button type="button">drawer-last</button>
        </div>
      </>,
    );
    const first = screenButton('drawer-first');
    const last = screenButton('drawer-last');

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    cleanup();
  });

  it('焦点已落到 body 时：Tab/Shift+Tab 从浮层首尾闭合（浏览器漏一拍形态）', () => {
    render(
      <>
        <ModalFocusTrap />
        <div className="ant-drawer">
          <button type="button">lost-first</button>
          <button type="button">lost-last</button>
        </div>
      </>,
    );
    const first = screenButton('lost-first');
    const last = screenButton('lost-last');

    document.body.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    document.body.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    cleanup();
  });

  it('没有 .ant-modal 时不接管 Tab（焦点留在原处）', () => {
    render(
      <>
        <ModalFocusTrap />
        <button type="button">outside</button>
      </>,
    );
    const outside = screenButton('outside');
    outside.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(outside);
    cleanup();
  });
});

function screenButton(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) => (item.textContent ?? '').trim() === label,
  );
  if (!button) throw new Error(`button not found: ${label}`);
  return button as HTMLButtonElement;
}
