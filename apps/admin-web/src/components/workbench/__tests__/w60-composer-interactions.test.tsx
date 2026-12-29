// @vitest-environment jsdom
/**
 * R16 · Wave 60 交互切片 4：Composer 原子 chip / 附件逐项重试 组件级单测。
 * 验收级别：单测 / 内存替身（jsdom + antd，不触网）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import * as workbenchMentionsApi from '../../../api/workbenchMentions';
import * as promptSnippetsApi from '../../../api/promptSnippets';
import WorkbenchComposer from '../WorkbenchComposer';

describe('Wave 60 · Composer 原子 chip 与附件逐项状态', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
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
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    await setLanguage('en');
    vi.spyOn(workbenchMentionsApi, 'searchWorkbenchMentions').mockResolvedValue({
      items: [
        {
          kind: 'kb',
          id: 'kb-42',
          label: 'Incident Triage Playbook',
          subtitle: 'v3',
          badge: 'KB',
          insertToken: '@kb:incident-triage',
        },
      ],
      degradedKinds: [],
    });
    vi.spyOn(workbenchMentionsApi, 'resolveWorkbenchMentions').mockResolvedValue({
      contextBlock: '',
      items: [],
      unresolved: [],
    });
    vi.spyOn(promptSnippetsApi, 'listPromptSnippets').mockResolvedValue({
      items: [
        {
          id: 'snip-1',
          ownerUserId: 1,
          scope: 'team',
          title: 'Summarize',
          description: null,
          content: 'Summarize the incident',
          variables: [],
          category: 'general',
          tags: [],
          employeeId: null,
          slashCommand: 'summarize',
          usageCount: 0,
          isPinned: false,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 12,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('选中 @提及 后不把裸 token 留在 textarea，提交时按既有纯文本契约序列化', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const textarea = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '@inc', selectionStart: 4, selectionEnd: 4 } });
    await waitFor(() => expect(screen.getByTestId('mention-option-kb-0')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mention-option-kb-0'));
    await waitFor(() => expect(screen.getByTestId('reference-chip-kb-kb-42')).toBeTruthy());
    expect(textarea.value).toBe('');

    fireEvent.change(textarea, { target: { value: 'please check' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const draft = onSend.mock.calls[0][0] as { prompt: string };
    expect(draft.prompt).toBe('@kb:incident-triage please check');
  });

  it('textarea 起点按 Backspace 整块删除最后一个 chip（不退化成裸文本）', async () => {
    render(<WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />);
    const textarea = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '@inc', selectionStart: 4, selectionEnd: 4 } });
    await waitFor(() => expect(screen.getByTestId('mention-option-kb-0')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mention-option-kb-0'));
    await waitFor(() => expect(screen.getByTestId('reference-chip-kb-kb-42')).toBeTruthy());
    expect(textarea.value).toBe('');

    fireEvent.keyDown(textarea, { key: 'Backspace' });
    await waitFor(() => expect(screen.queryByTestId('reference-chip-kb-kb-42')).toBeNull());
    expect(textarea.value).toBe('');
  });

  it('斜杠片段成为原子命令 chip，提交时序列化回片段正文', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const textarea = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/summ', selectionStart: 5, selectionEnd: 5 } });
    await waitFor(() => expect(screen.getByTestId('slash-snippet-0')).toBeTruthy());
    fireEvent.click(screen.getByTestId('slash-snippet-0'));
    await waitFor(() => expect(screen.getByTestId('composer-command-token-snip-1')).toBeTruthy());
    expect(textarea.value).toBe('');

    fireEvent.change(textarea, { target: { value: 'please run' } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const draft = onSend.mock.calls[0][0] as { prompt: string };
    expect(draft.prompt).toBe('Summarize the incident please run');
  });

  it('附件读取失败逐项 error + 原地重试成功转 done', async () => {
    class FlakyReader {
      result: string | null = null;
      error: Error | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private static failNext = true;
      readAsText() {
        if (FlakyReader.failNext) {
          FlakyReader.failNext = false;
          this.error = new Error('boom');
          window.setTimeout(() => this.onerror?.(), 0);
          return;
        }
        this.result = 'recovered content';
        window.setTimeout(() => this.onload?.(), 0);
      }
      readAsDataURL() {
        this.readAsText();
      }
    }
    const original = globalThis.FileReader;
    vi.stubGlobal('FileReader', FlakyReader as unknown as typeof FileReader);
    try {
      render(<WorkbenchComposer onSend={vi.fn()} onCancel={vi.fn()} running={false} sending={false} />);
      const input = screen.getByTestId('workbench-composer-file') as HTMLInputElement;
      fireEvent.change(input, {
        target: { files: [new File(['flaky'], 'flaky.txt', { type: 'text/plain' })] },
      });
      await waitFor(() => expect(screen.getByTestId('workbench-composer-attachment-error-0')).toBeTruthy());
      const retry = screen.getByTestId('workbench-composer-attachment-retry-0') as HTMLButtonElement;
      expect(retry.style.minHeight).toBe('24px');
      fireEvent.click(retry);
      await waitFor(() => expect(screen.getByTestId('workbench-composer-attachment-weight-0')).toBeTruthy());
      expect(screen.queryByTestId('workbench-composer-attachment-error-0')).toBeNull();
    } finally {
      vi.stubGlobal('FileReader', original);
    }
  });
});
