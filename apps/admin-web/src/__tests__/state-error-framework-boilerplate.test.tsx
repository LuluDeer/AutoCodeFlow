/**
 * 缺陷 B：`StateError` 的回退路径不得把框架样板英文（`Forbidden resource` 等）
 * 直接展示给用户。命中 `api/client.ts` 的 `isFrameworkBoilerplateMessage` 时，
 * 按 HTTP 状态码取本地化 `http.error.<code>` 文案；无对应状态 key 则回落
 * `stateError.requestFailed`。非样板业务文案必须保持原样，复制内容仍保留服务端原文。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import StateError from '../components/StateError';
import { setLanguage } from '../i18n';

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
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
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(async () => {
  cleanup();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('缺陷 B — StateError 框架样板消息本地化', () => {
  it('{statusCode, message} 形态：Forbidden resource 渲染为本地化 403 文案', () => {
    render(<StateError error={{ statusCode: 403, message: 'Forbidden resource' }} />);
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain('没有操作权限');
    expect(text).not.toContain('Forbidden resource');
  });

  it('{__status, message} 形态（client 拦截器实际 reject 值）：同样本地化', () => {
    render(<StateError error={{ __status: 403, message: 'Forbidden resource' }} />);
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain('没有操作权限');
    expect(text).not.toContain('Forbidden resource');
  });

  it('Error 带 response.data 形态：同样本地化', () => {
    const err = new Error('Request failed with status code 403');
    (err as unknown as { response: unknown }).response = {
      status: 403,
      data: { statusCode: 403, message: 'Forbidden resource' },
    };
    render(<StateError error={err} />);
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain('没有操作权限');
    expect(text).not.toContain('Forbidden resource');
  });

  it.each([
    [403, '没有操作权限'],
    [404, '请求的资源不存在'],
    [500, '服务器内部错误，请稍后重试'],
  ])('HTTP %i 样板消息按状态码本地化', (statusCode, expected) => {
    render(<StateError error={{ statusCode, message: 'Forbidden resource' }} />);
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain(expected);
    expect(text).not.toContain('Forbidden resource');
  });

  it('无对应状态码 key 时回落 stateError.requestFailed', () => {
    render(<StateError error={{ statusCode: 418, message: 'Forbidden resource' }} />);
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain('请求失败，请稍后重试');
    expect(text).not.toContain('Forbidden resource');
  });

  it('非样板业务文案保持逐字不变', () => {
    render(<StateError error={{ statusCode: 403, message: '你的项目已归档，无法操作' }} />);
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain('你的项目已归档，无法操作');
    expect(text).not.toContain('没有操作权限');
  });

  it('Error 自身业务文案不被 response.data 的样板覆盖', () => {
    const err = new Error('自定义业务失败原因');
    (err as unknown as { response: unknown }).response = {
      status: 500,
      data: { statusCode: 500, message: 'Internal Server Error' },
    };
    render(<StateError error={err} />);
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain('自定义业务失败原因');
    expect(text).not.toContain('服务器内部错误');
  });

  it('带 errorCode 的业务错误仍按 errorCode 本地化', () => {
    render(
      <StateError
        error={{
          statusCode: 400,
          errorCode: 'SSRF_HOST_DENIED',
          params: { host: '10.0.0.9' },
          message: 'URL host is on the deny list',
        }}
      />,
    );
    const text = screen.getByTestId('state-error').textContent ?? '';
    expect(text).toContain('URL host 10.0.0.9 在拒绝名单内');
    expect(text).not.toContain('URL host is on the deny list');
  });

  it('复制错误信息仍保留服务端原文 Forbidden resource', async () => {
    render(<StateError error={{ statusCode: 403, message: 'Forbidden resource' }} />);
    fireEvent.click(screen.getByRole('button', { name: /复制错误信息/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0][0];
    expect(copied).toContain('没有操作权限');
    expect(copied).toContain('Forbidden resource');
  });
});
