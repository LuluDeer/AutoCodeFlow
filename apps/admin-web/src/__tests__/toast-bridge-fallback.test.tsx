/**
 * TOAST-01 反证：App.useApp() 桥卸载后必须回退 antd 静态 message。
 *
 * 缺陷现场：main.tsx 的 ErrorBoundary 位于 ThemedProviders(<App>) 之外；
 * 渲染崩溃 → <App> 整树卸载，但 utils/toast 的 appApi 曾永久指向 hook 实例。
 * antd 6 的 App.useApp().message 由 useMessage() 生成，holder 随 <App> 卸载后
 * holderRef.current=null，再调用只命中 no-op 分支（开发态 warning + 空 promise），
 * 用户完全无感；静态 message 自带 document.body holder，不依赖 React context。
 *
 * 本 spec 钉住「未挂载→静态 / 挂载中→实例 / 卸载后→静态」整条兜底链，
 * 以及 StrictMode 重挂时旧桥迟到 cleanup 不得抹掉新实例。
 */
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render } from '@testing-library/react';
import type { MessageInstance } from 'antd/es/message/interface';

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  return {
    ...actual,
    // 只替换静态出口；App.useApp() 走 antd 内部 useMessage hook，不受影响。
    message: {
      ...actual.message,
      error: vi.fn(),
      success: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
    },
  };
});

import { message as staticMessage } from 'antd';
import { ThemedProviders } from '../theme/ThemeProviders';
import {
  message,
  registerMessageApi,
  unregisterMessageApi,
} from '../utils/toast';

// vi.mock 把静态出口换成了 vi.fn；TS 仍按 antd 的 TypeOpen 类型看，需显式收窄。
const staticError = staticMessage.error as unknown as Mock;

beforeEach(() => {
  vi.clearAllMocks();
  // 用一次「注册同款再撤销」把模块级 appApi 归零，保证用例互不残留。
  const probe = {} as MessageInstance;
  registerMessageApi(probe);
  unregisterMessageApi(probe);
});

describe('utils/toast — 桥挂载状态与静态兜底', () => {
  it('桥未挂载时（启动早期 / 组件直渲）走静态 API', () => {
    message.error('boot-stage');
    expect(staticError).toHaveBeenCalledWith('boot-stage');
  });

  it('ThemedProviders 卸载后回退静态 API（反证：删掉 cleanup 本例必失败）', () => {
    const view = render(
      <ThemedProviders>
        <div data-testid="child" />
      </ThemedProviders>,
    );

    // 挂载期间用 App.useApp() 实例：静态出口不应被调用（主题化路径未被破坏）。
    staticError.mockClear();
    message.error('while-mounted');
    expect(staticError).not.toHaveBeenCalled();

    // 卸载 <App>：hook 实例的 holder 已失效，必须撤销注册回静态出口。
    view.unmount();
    message.error('after-unmount');
    expect(staticError).toHaveBeenCalledWith('after-unmount');
  });

  it('旧桥的迟到 cleanup 不抹掉新注册实例（StrictMode 重挂）', () => {
    const older = { error: vi.fn() } as unknown as MessageInstance;
    const newer = { error: vi.fn() } as unknown as MessageInstance;
    registerMessageApi(older);
    registerMessageApi(newer);

    unregisterMessageApi(older);
    message.error('still-the-new-one');

    expect(newer.error).toHaveBeenCalledWith('still-the-new-one');
    expect(staticError).not.toHaveBeenCalled();

    unregisterMessageApi(newer);
  });
});
