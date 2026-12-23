import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchComposer, {
  WORKBENCH_PROMPT_MAX_CHARS,
  buildPromptWithTextAttachments,
  clearStagedWorkbenchAttachments,
  readStagedWorkbenchAttachments,
  type ComposerAttachment,
  type ComposerDraft,
} from '../components/workbench/WorkbenchComposer';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function attachment(overrides: Partial<ComposerAttachment>): ComposerAttachment {
  return {
    name: 'a.txt',
    size: 1,
    mimeType: 'text/plain',
    content: 'x',
    source: 'file',
    ...overrides,
  };
}

function attachFiles(files: File[]): void {
  fireEvent.change(screen.getByTestId('workbench-composer-file'), { target: { files } });
}

function clearBridge(): void {
  delete (window as unknown as { workbenchApi?: unknown }).workbenchApi;
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearStagedWorkbenchAttachments();
});

afterEach(async () => {
  cleanup();
  clearBridge();
  clearStagedWorkbenchAttachments();
  window.localStorage.clear();
  window.sessionStorage.clear();
  await setLanguage('zh');
});

describe('工作台 Composer 文本附件注入 prompt', () => {
  it('多个文本附件按顺序以内聚段落注入，全文本时不再提示只提交文件名', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    attachFiles([
      new File(['alpha-content'], 'alpha.txt', { type: 'text/plain' }),
      new File(['# beta'], 'b.md', { type: 'text/markdown' }),
    ]);
    await screen.findByText('alpha.txt');
    expect(screen.getByText('b.md')).toBeTruthy();

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '分析附件' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt).toBe(
      '分析附件\n\nAttached file: alpha.txt\nalpha-content\n\nAttached file: b.md\n# beta',
    );
    expect(draft.attachmentNames).toEqual(['alpha.txt', 'b.md']);
    expect(Object.keys(draft)).toEqual(['prompt', 'cadence', 'params', 'attachmentNames']);
    expect(Object.prototype.propertyIsEnumerable.call(draft, 'attachments')).toBe(false);
    expect(draft.attachments?.map((item) => item.content)).toEqual(['alpha-content', '# beta']);
    expect(JSON.stringify(draft)).not.toContain('"attachments"');

    // 全文本且已注入：不再显示「只提交文件名」提示。
    expect(screen.queryByTestId('workbench-composer-attach-unsupported')).toBeNull();
    // 暂存语义保持不变。
    expect(readStagedWorkbenchAttachments().map((item) => item.content)).toEqual(['alpha-content', '# beta']);
    // 发送成功后草稿清空。
    expect((screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('alpha.txt')).toBeNull();
    expect(screen.queryByText('b.md')).toBeNull();
  });

  it('二进制附件仍只提交文件名并保留后端不支持提示，不把 data URL 注入 prompt', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    attachFiles([new File([new Uint8Array([1, 2, 3])], 'img.png', { type: 'image/png' })]);
    await screen.findByText('img.png');

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '描述图片' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt).toBe('描述图片');
    expect(draft.attachmentNames).toEqual(['img.png']);
    expect(JSON.stringify(draft)).not.toContain('data:image');
    expect(screen.getByTestId('workbench-composer-attach-unsupported').textContent).toContain('只提交文件名');
    expect(readStagedWorkbenchAttachments()[0]?.content.startsWith('data:image/png')).toBe(true);
  });

  it('文本与二进制混合：文本注入，二进制只提交文件名，仍保留后端不支持提示', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    attachFiles([
      new File(['mixed-text'], 'mixed.txt', { type: 'text/plain' }),
      new File([new Uint8Array([9, 8, 7])], 'bin.dat', { type: 'application/octet-stream' }),
    ]);
    await screen.findByText('mixed.txt');
    expect(screen.getByText('bin.dat')).toBeTruthy();

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '处理混合附件' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt).toBe('处理混合附件\n\nAttached file: mixed.txt\nmixed-text');
    expect(draft.prompt).not.toContain('data:application');
    expect(draft.attachmentNames).toEqual(['mixed.txt', 'bin.dat']);
    expect(screen.getByTestId('workbench-composer-attach-unsupported')).toBeTruthy();
  });

  it('桌面桥 textPreview 只本地展示：不注入 prompt，仍只提交文件名并保留提示', async () => {
    const pickLocalFiles = vi.fn(async () => [
      { name: 'preview.txt', size: 14, mimeType: 'text/plain', textPreview: 'preview-secret' },
    ]);
    (window as unknown as { workbenchApi?: unknown }).workbenchApi = { pickLocalFiles };
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    fireEvent.click(screen.getByTestId('workbench-composer-more'));
    fireEvent.click(screen.getByRole('button', { name: '附件' }));
    await screen.findByText('preview.txt');

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '看预览' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt).toBe('看预览');
    expect(JSON.stringify(draft)).not.toContain('preview-secret');
    expect(draft.attachmentNames).toEqual(['preview.txt']);
    expect(screen.getByTestId('workbench-composer-attach-unsupported')).toBeTruthy();
  });

  it('注入后总长不超过 4000 字符：保留原 prompt，截断附件正文并显示可见截断提示', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    attachFiles([new File(['A'.repeat(WORKBENCH_PROMPT_MAX_CHARS + 500)], 'big.txt', { type: 'text/plain' })]);
    await screen.findByText('big.txt');

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '请总结' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt.length).toBe(WORKBENCH_PROMPT_MAX_CHARS);
    expect(draft.prompt.startsWith('请总结\n\nAttached file: big.txt\n')).toBe(true);
    expect(draft.prompt.slice(-1)).toBe('A');
    const notice = screen.getByTestId('workbench-composer-attach-unsupported');
    expect(notice.textContent).toContain('内容已截断');
    // 全文本且已注入（只是被截断）时不说「只提交文件名」。
    expect(notice.textContent).not.toContain('只提交文件名');
  });

  it('注入结果恰好 4000 字符时不截断，也不显示截断或后端不支持提示', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const prompt = '请总结';
    const heading = '\n\nAttached file: exact.txt\n';
    const content = 'B'.repeat(WORKBENCH_PROMPT_MAX_CHARS - prompt.length - heading.length);
    attachFiles([new File([content], 'exact.txt', { type: 'text/plain' })]);
    await screen.findByText('exact.txt');

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: prompt } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt.length).toBe(WORKBENCH_PROMPT_MAX_CHARS);
    expect(draft.prompt).toBe(`${prompt}${heading}${content}`);
    expect(screen.queryByTestId('workbench-composer-attach-unsupported')).toBeNull();
  });

  it('原文 trimmed 长度 4001：阻断发送并显示可见的长文提示，不静默截断', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const longPrompt = 'P'.repeat(WORKBENCH_PROMPT_MAX_CHARS + 1);
    attachFiles([new File(['should-not-appear'], 'a.txt', { type: 'text/plain' })]);
    await screen.findByText('a.txt');

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: longPrompt } });
    const send = screen.getByTestId('workbench-send') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(screen.getByTestId('workbench-composer-too-long').textContent).toContain('最多 4000 字符');
    fireEvent.click(send);
    // Enter 路径同样被 canSend 阻断，不调用 onSend。
    fireEvent.keyDown(screen.getByTestId('workbench-composer-input'), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    // 原文不被静默截断，仍在输入框中。
    expect((screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement).value).toBe(longPrompt);
  });

  it('原文长度按 trimmed 计：首尾空白不占注入预算', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const core = 'Q'.repeat(3900);
    attachFiles([new File(['ok'], 'a.txt', { type: 'text/plain' })]);
    await screen.findByText('a.txt');

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: `  ${core}  ` } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt).toBe(`${core}\n\nAttached file: a.txt\nok`);
    expect(draft.prompt.length).toBeLessThanOrEqual(WORKBENCH_PROMPT_MAX_CHARS);
    expect(screen.queryByTestId('workbench-composer-attach-unsupported')).toBeNull();
  });

  it('prompt 必填契约不变：仅有文本附件、空 prompt 时发送按钮禁用且不调用 onSend', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    attachFiles([new File(['alpha-content'], 'alpha.txt', { type: 'text/plain' })]);
    await screen.findByText('alpha.txt');

    const send = screen.getByTestId('workbench-send') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '   ' } });
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('buildPromptWithTextAttachments 边界', () => {
  it('只注入 source=file 且非 data URL 的纯文本内容', () => {
    const result = buildPromptWithTextAttachments('Q', [
      attachment({ name: 'preview.txt', content: 'preview-only', source: 'desktop-preview' }),
      attachment({ name: 'binary.txt', content: 'data:text/plain;base64,eA==' }),
      attachment({ name: 'empty.txt', content: '' }),
      attachment({ name: 'ok.txt', content: 'real-text' }),
    ]);
    expect(result.prompt).toBe('Q\n\nAttached file: ok.txt\nreal-text');
    expect(result.injected).toBe(true);
    expect(result.truncated).toBe(false);
  });

  it('无可用文本附件时原样返回 prompt', () => {
    const result = buildPromptWithTextAttachments('Q', [
      attachment({ name: 'preview.txt', content: 'preview-only', source: 'desktop-preview' }),
      attachment({ name: 'binary.txt', content: 'data:application/octet-stream;base64,AA==' }),
    ]);
    expect(result).toEqual({ prompt: 'Q', injected: false, truncated: false });
  });

  it('prompt 已占满 4000 预算时不注入附件并标记截断', () => {
    const longPrompt = 'P'.repeat(WORKBENCH_PROMPT_MAX_CHARS);
    const result = buildPromptWithTextAttachments(longPrompt, [
      attachment({ name: 'a.txt', content: 'should-not-appear' }),
    ]);
    expect(result.prompt).toBe(longPrompt);
    expect(result.injected).toBe(false);
    expect(result.truncated).toBe(true);
  });

  it('原文 4001 时原样返回且标记截断', () => {
    const longPrompt = 'P'.repeat(WORKBENCH_PROMPT_MAX_CHARS + 1);
    const result = buildPromptWithTextAttachments(longPrompt, [
      attachment({ name: 'a.txt', content: 'should-not-appear' }),
    ]);
    expect(result).toEqual({ prompt: longPrompt, injected: false, truncated: true });
  });

  it('预算不够放第二个附件时保留第一个并标记截断，不产生半截文件名段落', () => {
    const result = buildPromptWithTextAttachments('Q', [
      attachment({ name: 'a.txt', content: 'A'.repeat(WORKBENCH_PROMPT_MAX_CHARS - 1 - '\n\nAttached file: a.txt\n'.length) }),
      attachment({ name: 'b.txt', content: 'B'.repeat(100) }),
    ]);
    expect(result.prompt.length).toBe(WORKBENCH_PROMPT_MAX_CHARS);
    expect(result.prompt).toContain('Attached file: a.txt');
    expect(result.prompt).not.toContain('b.txt');
    expect(result.injected).toBe(true);
    expect(result.truncated).toBe(true);
  });
});
