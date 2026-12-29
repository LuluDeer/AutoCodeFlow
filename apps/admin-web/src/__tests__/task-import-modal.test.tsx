import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { message } from 'antd';
import { ConfigProvider } from 'antd';
import React from 'react';
import { tasksApi } from '../api/tasks';
import TaskImportModal from '../components/TaskImportModal';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    importDefinition: vi.fn(() => {
      throw new Error('Preview tests must not submit an import');
    }),
  },
}));

const dialog = () => screen.getByRole('dialog', { name: '导入任务定义' });
const parseButton = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: '解析并校验' });
const definition = (name: string) => JSON.stringify({ schemaVersion: '1', task: { name, triggerType: 'manual' } });

function pendingFile(filename: string) {
  let resolve!: (text: string) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const file = new File(['pending'], filename, { type: 'application/json' });
  const text = vi.fn(() => promise);
  Object.defineProperty(file, 'text', { value: text });
  return { file, text, resolve, reject };
}

async function chooseFile(user: ReturnType<typeof userEvent.setup>, selection: ReturnType<typeof pendingFile>) {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('AntD file chooser input not found');
  const chooserClick = vi.fn();
  input.addEventListener('click', chooserClick, { once: true });
  await user.click(within(dialog()).getByText('点击或拖拽上传 JSON 导出文件（.json）'));
  expect(chooserClick).toHaveBeenCalledTimes(1);
  await user.upload(input, selection.file);
  expect(selection.text).toHaveBeenCalledTimes(1);
  expect(within(dialog()).getByText(selection.file.name)).toBeTruthy();
}

function reviewName(): string {
  const label = within(dialog()).getByText('任务名称', { exact: true });
  return label.closest('.ant-descriptions-item-container')?.querySelector('.ant-descriptions-item-content')?.textContent ?? '';
}

function pasteBox() {
  return within(dialog()).getByPlaceholderText<HTMLTextAreaElement>('粘贴从任务详情导出的 JSON 定义…');
}

async function pasteDefinition(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.click(pasteBox());
  await user.clear(pasteBox());
  await user.paste(text);
  expect(pasteBox().value).toBe(text);
}

async function openPasteTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(dialog()).getByRole('tab', { name: '粘贴 JSON' }));
}

function renderHarness() {
  function Harness() {
    const [open, setOpen] = React.useState(false);
    return (
      <ConfigProvider theme={{ token: { motion: false } }}>
        <button onClick={() => setOpen(true)}>打开导入</button>
        <TaskImportModal
          open={open}
          onClose={() => setOpen(false)}
          existing={[]}
          onImported={vi.fn()}
          onViewDetail={vi.fn()}
        />
      </ConfigProvider>
    );
  }
  return render(<Harness />);
}

async function settleModalClose() {
  await act(async () => Promise.resolve());
}

afterEach(() => {
  expect(tasksApi.importDefinition).not.toHaveBeenCalled();
  message.destroy();
});

describe('TaskImportModal: file read ownership', () => {
  it('disables parsing after choosing B while its file read is pending, even after A was ready', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const a = pendingFile('same.json');
    const b = pendingFile('same.json');
    await chooseFile(user, a);
    await act(async () => a.resolve(definition('Task A')));
    expect(parseButton().disabled).toBe(false);

    await chooseFile(user, b);
    expect(parseButton().disabled).toBe(true);
  });

  it('accepts the current B read and previews B after A/B resolve out of order', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const a = pendingFile('same.json');
    const b = pendingFile('same.json');
    await chooseFile(user, a);
    await chooseFile(user, b);

    await act(async () => b.resolve(definition('Task B')));
    await act(async () => a.resolve(definition('Task A')));
    expect(parseButton().disabled).toBe(false);
    await user.click(parseButton());
    expect(reviewName()).toBe('Task B');
  });

  it('ignores an old reject and only reports a failure from the current file', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const a = pendingFile('A.json');
    const b = pendingFile('B.json');
    await chooseFile(user, a);
    await chooseFile(user, b);
    await act(async () => a.reject(new Error('old read failed')));
    expect(parseButton().disabled).toBe(true);
    expect(screen.queryAllByText('读取文件失败，请重试', { exact: true })).toHaveLength(0);
    await act(async () => b.resolve(definition('Task B')));
    expect(parseButton().disabled).toBe(false);
    expect(within(dialog()).getByText('B.json')).toBeTruthy();
    expect(within(dialog()).queryByPlaceholderText('粘贴从任务详情导出的 JSON 定义…')).toBeNull();
    expect(parseButton().disabled).toBe(false);
    expect(screen.queryAllByText('读取文件失败，请重试', { exact: true })).toHaveLength(0);
  });

  it('keeps the attempted filename, empties text, disables parse, and shows an error for current failure', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const failed = pendingFile('broken.json');
    await chooseFile(user, failed);
    await act(async () => failed.reject(new Error('read failed')));
    await openPasteTab(user);
    expect(within(dialog()).getByText('broken.json')).toBeTruthy();
    expect((pasteBox() as HTMLTextAreaElement).value).toBe('');
    expect(parseButton().disabled).toBe(true);
    expect(screen.getAllByText('读取文件失败，请重试', { exact: true }).length).toBeGreaterThan(0);
  });

  it('does not let an old read resolve or reject across close and reopen', async () => {
    const user = userEvent.setup();
    renderHarness();
    await user.click(screen.getByRole('button', { name: '打开导入' }));
    const old = pendingFile('old.json');
    await chooseFile(user, old);
    await user.click(within(dialog()).getByText('取 消', { exact: true }));
    await settleModalClose();
    await user.click(screen.getByRole('button', { name: '打开导入' }));
    const current = pendingFile('current.json');
    await chooseFile(user, current);
    await act(async () => current.resolve(definition('Current task')));
    expect(parseButton().disabled).toBe(false);

    await act(async () => old.resolve(definition('Old task')));
    expect(within(dialog()).getByText('current.json')).toBeTruthy();
    expect(within(dialog()).queryByPlaceholderText('粘贴从任务详情导出的 JSON 定义…')).toBeNull();
    expect(parseButton().disabled).toBe(false);
    await user.click(parseButton());
    expect(reviewName()).toBe('Current task');
  });

  it('ignores an old reject after close and reopen', async () => {
    const user = userEvent.setup();
    const messageError = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    renderHarness();
    await user.click(screen.getByRole('button', { name: '打开导入' }));
    const old = pendingFile('old.json');
    await chooseFile(user, old);
    await user.click(within(dialog()).getByText('取 消', { exact: true }));
    await settleModalClose();
    await user.click(screen.getByRole('button', { name: '打开导入' }));
    const current = pendingFile('current.json');
    await chooseFile(user, current);
    await act(async () => current.resolve(definition('Current task')));
    expect(parseButton().disabled).toBe(false);
    await act(async () => old.reject(new Error('old failure after reopen')));
    expect(messageError).not.toHaveBeenCalled();
    expect(parseButton().disabled).toBe(false);
    messageError.mockRestore();
  });

  it('keeps the first pending dropped file when switching to paste and previews it after reading', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const dropped = pendingFile('dropped.json');
    const ignored = pendingFile('ignored.json');
    const target = dialog().querySelector('.ant-upload-drag-container');
    if (!target) throw new Error('AntD drag target not found');
    await act(async () => {
      fireEvent.drop(target, { dataTransfer: { files: [dropped.file, ignored.file], items: [] } });
    });
    expect(dropped.text).toHaveBeenCalledTimes(1);
    expect(ignored.text).not.toHaveBeenCalled();
    await openPasteTab(user);
    expect(parseButton().disabled).toBe(true);
    await act(async () => dropped.resolve(definition('Dropped task')));
    expect(pasteBox().value).toBe(definition('Dropped task'));
    expect(parseButton().disabled).toBe(false);
    await user.click(parseButton());
    expect(reviewName()).toBe('Dropped task');
  });

  it.each(['resolve', 'reject'] as const)('keeps edited paste over a pending file when the old read %s', async (outcome) => {
    const user = userEvent.setup();
    const messageError = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const old = pendingFile('old.json');
    await chooseFile(user, old);
    await openPasteTab(user);
    await pasteDefinition(user, definition('Pasted task'));

    await act(async () => {
      if (outcome === 'resolve') old.resolve(definition('Old task'));
      else old.reject(new Error('old read failed'));
    });

    expect(pasteBox().value).toBe(definition('Pasted task'));
    expect(within(dialog()).queryByText('old.json')).toBeNull();
    expect(parseButton().disabled).toBe(false);
    if (outcome === 'reject') {
      expect(messageError).not.toHaveBeenCalled();
    }
    await user.click(parseButton());
    expect(reviewName()).toBe('Pasted task');
    messageError.mockRestore();
  });

  it('lets an edited paste replace a completed file before preview', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const file = pendingFile('ready.json');
    await chooseFile(user, file);
    await act(async () => file.resolve(definition('File task')));
    await openPasteTab(user);
    await pasteDefinition(user, definition('Pasted task'));
    await user.click(parseButton());
    expect(reviewName()).toBe('Pasted task');
  });

  it('shows validation feedback for blank and invalid pasted text without importing', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    await openPasteTab(user);
    expect(parseButton().disabled).toBe(true);
    await pasteDefinition(user, '{ not json');
    expect(parseButton().disabled).toBe(false);
    await user.click(parseButton());
    expect(screen.getByText('文件不是合法 JSON，请检查格式')).toBeTruthy();
    expect(screen.queryByText('任务名称', { exact: true })).toBeNull();
  });

  it('previews a newly selected valid file and never calls the import transport', async () => {
    const user = userEvent.setup();
    render(<TaskImportModal open onClose={vi.fn()} existing={[]} onImported={vi.fn()} onViewDetail={vi.fn()} />);
    const file = pendingFile('new.json');
    await chooseFile(user, file);
    await act(async () => file.resolve(definition('New task')));
    await user.click(parseButton());
    expect(reviewName()).toBe('New task');
    expect(tasksApi.importDefinition).not.toHaveBeenCalled();
  });
});
