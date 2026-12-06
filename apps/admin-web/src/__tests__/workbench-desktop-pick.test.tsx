import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../i18n';
import { getDesktopBridge } from '../api/desktop-bridge';
import WorkbenchComposer from '../components/workbench/WorkbenchComposer';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

type BridgeStub = {
  pickLocalFiles: ReturnType<typeof vi.fn>;
  getDesktopContext: ReturnType<typeof vi.fn>;
  getRecentAgentEvents: ReturnType<typeof vi.fn>;
  onAgentEvent: ReturnType<typeof vi.fn>;
  cancelAgentAssignment: ReturnType<typeof vi.fn>;
};

function installBridge(overrides: Partial<BridgeStub> = {}): BridgeStub {
  const bridge: BridgeStub = {
    pickLocalFiles: vi.fn(async () => []),
    getDesktopContext: vi.fn(async () => ({})),
    getRecentAgentEvents: vi.fn(async () => []),
    onAgentEvent: vi.fn(() => () => {}),
    cancelAgentAssignment: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
  (window as unknown as { workbenchApi?: unknown }).workbenchApi = bridge;
  return bridge;
}

function clearBridge() {
  delete (window as unknown as { workbenchApi?: unknown }).workbenchApi;
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
  clearBridge();
  vi.restoreAllMocks();
});

/**
 * IA-v2：附件入口收进 Composer「更多选项」折叠区（默认收起）。
 * 先按真实用户路径展开（aria-expanded 翻转），再点击附件按钮。
 * 注意 file input 挂在折叠区内，展开后才会 mount——spy 必须在展开之后绑。
 */
function openAttachments(): HTMLInputElement {
  const more = screen.getByTestId('workbench-composer-more');
  expect(more.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(more);
  expect(more.getAttribute('aria-expanded')).toBe('true');
  const attachBtn = screen.getByRole('button', { name: '附件' });
  expect(attachBtn).toBeTruthy();
  // file input 挂在折叠区内，展开后才 mount——必须在展开之后取节点。
  return screen.getByTestId('workbench-composer-file') as HTMLInputElement;
}

describe('工作台附件：桌面桥与 Web 回退', () => {
  it('无桥或桥方法不全时 getDesktopBridge 返回 null，附件按钮保留 input 路径', () => {
    clearBridge();
    expect(getDesktopBridge()).toBeNull();

    render(<WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />);
    const clickSpy = vi.spyOn(openAttachments(), 'click');
    fireEvent.click(screen.getByRole('button', { name: '附件' }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('桥上缺少 pickLocalFiles 时仅附件能力降级，保留 input 路径', () => {
    (window as unknown as { workbenchApi?: unknown }).workbenchApi = {
      getDesktopContext: vi.fn(async () => ({})),
      getRecentAgentEvents: vi.fn(async () => []),
    };

    render(<WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />);
    const clickSpy = vi.spyOn(openAttachments(), 'click');
    fireEvent.click(screen.getByRole('button', { name: '附件' }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('部分桥只要 pickLocalFiles 可用仍走桌面附件', async () => {
    const pickLocalFiles = vi.fn(async () => [{ name: 'partial.txt', size: 4 }]);
    (window as unknown as { workbenchApi?: unknown }).workbenchApi = { pickLocalFiles };

    render(<WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />);
    const clickSpy = vi.spyOn(openAttachments(), 'click');
    fireEvent.click(screen.getByRole('button', { name: '附件' }));

    await screen.findByText('partial.txt');
    expect(pickLocalFiles).toHaveBeenCalledTimes(1);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('有桥时调用 pickLocalFiles，写入 attachmentNames；textPreview 仅本地展示且不进请求', async () => {
    const pickLocalFiles = vi.fn(async () => [
      { name: 'report.txt', size: 12, mimeType: 'text/plain', textPreview: 'preview-alpha' },
      { name: 'notes.txt', size: 8, mimeType: 'text/plain', textPreview: '<img src=x onerror=alert(1)>' },
      { name: '', textPreview: 'ignored' },
      { size: 1, textPreview: 'ignored' },
      null,
    ]);
    installBridge({ pickLocalFiles });
    const onSend = vi.fn();
    const { container } = render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const clickSpy = vi.spyOn(openAttachments(), 'click');
    fireEvent.click(screen.getByRole('button', { name: '附件' }));
    await screen.findByText('report.txt');

    expect(pickLocalFiles).toHaveBeenCalledTimes(1);
    expect(clickSpy).not.toHaveBeenCalled();
    expect(screen.getByText('notes.txt')).toBeTruthy();
    expect(screen.queryByText('ignored')).toBeNull();
    expect(container.textContent).toContain('preview-alpha');
    expect(container.querySelector('img')).toBeNull();

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '分析附件' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as {
      prompt: string;
      attachmentNames: string[];
    };
    expect(draft.attachmentNames).toEqual(['report.txt', 'notes.txt']);
    const serialized = JSON.stringify(draft);
    expect(serialized).not.toContain('textPreview');
    expect(serialized).not.toContain('preview-alpha');
    expect(serialized).not.toContain('onerror=alert(1)');
  });
});

/**
 * 反证：浏览器 file input 批量读取时，单个文件读失败（FileReader.onerror）
 * 不得连带丢弃同批其它可读文件——旧实现 Promise.all 一处 reject ⇒ 整批空手。
 */
describe('工作台附件：批量读取的部分失败降级', () => {
  it('一个文件读失败 → 其余可读文件照常挂载，错误位如实提示', async () => {
    const NativeFileReader = globalThis.FileReader;
    class FailingReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      error = new Error('read denied');
      result: string | null = null;
      readAsText(file: File) {
        this.result = 'text content';
        queueMicrotask(() => {
          if (file.name === 'bad.txt') this.onerror?.();
          else this.onload?.();
        });
      }
      readAsDataURL(file: File) { this.readAsText(file); }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = FailingReader;
    try {
      render(<WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />);
      const input = openAttachments();
      fireEvent.change(input, {
        target: {
          files: [
            new File(['ok'], 'good.txt', { type: 'text/plain' }),
            new File(['bad'], 'bad.txt', { type: 'text/plain' }),
          ],
        },
      });

      await screen.findByText('good.txt');
      expect(screen.queryByText('bad.txt')).toBeNull();
      const err = screen.getByTestId('workbench-composer-attach-error');
      expect(err.textContent).toContain('本机文件选择失败');
    } finally {
      (globalThis as unknown as { FileReader: unknown }).FileReader = NativeFileReader;
    }
  });
});
