/**
 * R348 用户批量导入 v1（切片 B）组件/页面测试。
 *
 * 覆盖契约 §2.2 B-2/B-3：
 *  - CSV 解析边界：BOM/CRLF/表头/空行/坏列/重复/空字段/非法邮箱/超 50 行；
 *  - 预览表（行号/用户名/邮箱/错误）与「导入 N 个用户」；
 *  - 成功结果表 + 初始口令 CSV 下载（逗号/引号/换行转义）；
 *  - 失败（含 409 冲突）不关闭、保留输入；
 *  - 用户管理页 PageHeader.extra 入口。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import UserImportModal from '../components/users/UserImportModal';
import UserManagementPage from '../pages/UserManagementPage';
import { usersApi } from '../api/users';
import type { User } from '../api/users';
import { showApiError } from '../utils/error';
import { useAuthStore } from '../store/auth';

vi.mock('../api/users', () => ({
  usersApi: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    offboard: vi.fn(),
    import: vi.fn(),
  },
}));

vi.mock('../utils/error', () => ({
  showApiError: vi.fn(),
  isFormValidationError: vi.fn(() => false),
}));

const mockedUsers = vi.mocked(usersApi, true);
const mockedShowApiError = vi.mocked(showApiError);

// jsdom 缺失 antd 依赖的浏览器 API（Table 在 Modal 内触发 rc-resize-observer；
// 既有测试文件同款最小 shim，避免 11 个用例全部 ReferenceError）。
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

const makeUser = (over: Partial<User>): User => ({
  id: 1,
  username: 'alice',
  email: 'alice@example.com',
  role: 'user',
  createdAt: '2026-09-01T08:00:00Z',
  updatedAt: '2026-09-01T08:00:00Z',
  ...over,
});

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let anchorClick: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockedUsers.list.mockReset().mockResolvedValue({
    items: [],
    list: [],
    total: 0,
    page: 1,
    pageSize: 20,
  });
  mockedUsers.create.mockReset();
  mockedUsers.update.mockReset();
  mockedUsers.remove.mockReset();
  mockedUsers.offboard.mockReset();
  mockedUsers.import.mockReset();
  mockedShowApiError.mockReset();
  useAuthStore.setState({ user: null });

  createObjectURL = vi.fn(() => 'blob:user-import');
  revokeObjectURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
  anchorClick = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  anchorClick.mockRestore();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
});

function renderModal() {
  return render(<UserImportModal />);
}

async function openModal() {
  renderModal();
  fireEvent.click(screen.getByText('批量导入'));
  await screen.findByText('批量导入用户');
}

async function pasteAndPreview(text: string) {
  fireEvent.change(screen.getByTestId('user-import-text'), {
    target: { value: text },
  });
  fireEvent.click(screen.getByTestId('user-import-preview-button'));
  return screen.findByTestId('user-import-preview');
}

describe('UserImportModal CSV 解析边界', () => {
  it('支持 BOM/CRLF，跳过表头与空行，并按源文件行号预览', async () => {
    await openModal();
    await pasteAndPreview(
      '\uFEFFusername,email\r\n\r\nalice,alice@example.com\r\n\r\nbob,bob@example.com\r\n',
    );

    expect(screen.getByTestId('user-import-preview-count').textContent).toBe('共 2 行');
    expect(screen.getByTestId('user-import-preview-row-3')).toBeTruthy();
    expect(screen.getByTestId('user-import-preview-row-5')).toBeTruthy();
    expect(screen.queryByTestId('user-import-preview-row-2')).toBeNull();
  });

  it('列数不是 2、空用户名/邮箱、非法邮箱都按行号报错并禁止提交', async () => {
    await openModal();
    await pasteAndPreview(
      'username,email\nalice\n,alice@example.com\ncarol,\nbad-email,not-an-email',
    );

    expect(screen.getByText('第 2 行：列数不是 2（应为 username,email）')).toBeTruthy();
    expect(screen.getByText('第 3 行：用户名不能为空')).toBeTruthy();
    expect(screen.getByText('第 4 行：邮箱不能为空')).toBeTruthy();
    expect(screen.getByText('第 5 行：邮箱格式不正确')).toBeTruthy();
    expect(screen.getByText('请先修正表格中的错误后再导入')).toBeTruthy();
    expect(
      (screen.getByTestId('user-import-submit') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('同批用户名/邮箱重复按行号报错', async () => {
    await openModal();
    await pasteAndPreview(
      'username,email\nalice,alice@example.com\nalice,other@example.com\nbob,alice@example.com',
    );

    expect(screen.getByText('第 3 行：用户名「alice」重复')).toBeTruthy();
    expect(screen.getByText('第 4 行：邮箱「alice@example.com」重复')).toBeTruthy();
    expect(
      (screen.getByTestId('user-import-submit') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('超过 50 行报第 51 行起超限并禁止提交', async () => {
    await openModal();
    const lines = ['username,email'];
    for (let i = 1; i <= 51; i += 1) {
      lines.push(`user${i},user${i}@example.com`);
    }
    await pasteAndPreview(lines.join('\n'));

    expect(
      screen.getByText('单批最多 50 行，当前共 51 行（第 51 行起超限）'),
    ).toBeTruthy();
    expect(
      (screen.getByTestId('user-import-submit') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('无有效数据时展示 parseError，不进入预览', async () => {
    await openModal();
    fireEvent.change(screen.getByTestId('user-import-text'), {
      target: { value: 'username,email\n\n' },
    });
    fireEvent.click(screen.getByTestId('user-import-preview-button'));

    expect(
      await screen.findByText(
        '没有可导入的数据，请粘贴或上传 username,email 两列 CSV',
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId('user-import-preview')).toBeNull();
  });
});

describe('UserImportModal 预览/提交/结果', () => {
  it('预览显示 2 行、提交按钮文案严格为「导入 2 个用户」并提交两列数据', async () => {
    mockedUsers.import.mockResolvedValue({
      count: 2,
      users: [
        {
          id: 11,
          username: 'alice',
          email: 'alice@example.com',
          initialPassword: 'Alpha1!Pass',
        },
        {
          id: 12,
          username: 'bob',
          email: 'bob@example.com',
          initialPassword: 'Bravo2!Pass',
        },
      ],
    });

    await openModal();
    await pasteAndPreview(
      'username,email\nalice,alice@example.com\nbob,bob@example.com',
    );

    expect(screen.getByTestId('user-import-preview-count').textContent).toBe('共 2 行');
    expect(screen.getByTestId('user-import-preview-row-2')).toBeTruthy();
    expect(screen.getByTestId('user-import-preview-row-3')).toBeTruthy();
    const submit = screen.getByTestId('user-import-submit') as HTMLButtonElement;
    expect(submit.textContent).toBe('导入 2 个用户');
    expect(submit.disabled).toBe(false);

    fireEvent.click(submit);
    await waitFor(() => {
      expect(mockedUsers.import).toHaveBeenCalledWith([
        { username: 'alice', email: 'alice@example.com' },
        { username: 'bob', email: 'bob@example.com' },
      ]);
    });
    expect(await screen.findByText('成功导入 2 个用户')).toBeTruthy();
    expect(screen.getByTestId('user-import-result')).toBeTruthy();
    expect(screen.getByText('Alpha1!Pass')).toBeTruthy();
    expect(screen.getByText('Bravo2!Pass')).toBeTruthy();
    // 成功后弹窗保持打开展示结果
    expect(screen.getByText('批量导入用户')).toBeTruthy();
  });

  it('下载初始口令 CSV：中文表头 + 逗号/引号/换行按 RFC4180 转义', async () => {
    mockedUsers.import.mockResolvedValue({
      count: 2,
      users: [
        {
          id: 11,
          username: 'alice',
          email: 'alice@example.com',
          initialPassword: 'A,b"C\nD',
        },
        {
          id: 12,
          username: 'bob',
          email: 'bob@example.com',
          initialPassword: 'Simple1!Pass',
        },
      ],
    });

    await openModal();
    await pasteAndPreview(
      'username,email\nalice,alice@example.com\nbob,bob@example.com',
    );
    fireEvent.click(screen.getByTestId('user-import-submit'));
    await screen.findByText('成功导入 2 个用户');

    fireEvent.click(screen.getByTestId('user-import-download'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const csv = await blob.text();
    expect(csv).toBe(
      '用户名,邮箱,初始口令\n' +
        'alice,alice@example.com,"A,b""C\nD"\n' +
        'bob,bob@example.com,Simple1!Pass\n',
    );
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:user-import');
  });

  it('模板下载内容为 username,email', async () => {
    await openModal();
    fireEvent.click(screen.getByTestId('user-import-template'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(await blob.text()).toBe('username,email\n');
  });

  it('409 冲突失败不关闭弹窗、保留预览与输入，可回上一步继续修改', async () => {
    mockedUsers.import.mockRejectedValue(
      Object.assign(new Error('User import conflict'), {
        errorCode: 'USER_IMPORT_CONFLICT',
      }),
    );

    await openModal();
    await pasteAndPreview(
      'username,email\nalice,alice@example.com\nbob,bob@example.com',
    );
    fireEvent.click(screen.getByTestId('user-import-submit'));

    await waitFor(() => expect(mockedUsers.import).toHaveBeenCalledTimes(1));
    expect(mockedShowApiError).toHaveBeenCalledWith(
      expect.anything(),
      '有用户名或邮箱已存在，请修改后重试（本批未创建任何用户）',
    );
    // 不关闭：仍是预览步，提交按钮还在
    expect(screen.getByTestId('user-import-preview')).toBeTruthy();
    expect(screen.getByTestId('user-import-submit')).toBeTruthy();
    expect(screen.getByText('批量导入用户')).toBeTruthy();
    // 输入仍保留：回到上一步可看到原文
    fireEvent.click(screen.getByText('上一步'));
    expect(
      (screen.getByTestId('user-import-text') as HTMLTextAreaElement).value,
    ).toContain('alice,alice@example.com');
  });

  it('点击完成关闭弹窗并清空口令结果', async () => {
    mockedUsers.import.mockResolvedValue({
      count: 1,
      users: [
        {
          id: 11,
          username: 'alice',
          email: 'alice@example.com',
          initialPassword: 'Alpha1!Pass',
        },
      ],
    });
    await openModal();
    await pasteAndPreview('username,email\nalice,alice@example.com');
    fireEvent.click(screen.getByTestId('user-import-submit'));
    await screen.findByText('成功导入 1 个用户');

    fireEvent.click(screen.getByTestId('user-import-done'));
    // jsdom 下 antd 退场动画不推进，destroyOnHidden 不会摘 DOM（a11y-focus 先例）；
    // 关闭语义以「再次打开回到干净上传步」为准：内存 result 已被 reset 清空。
    fireEvent.click(screen.getByText('批量导入'));
    expect(await screen.findByTestId('user-import-text')).toBeTruthy();
    expect(
      (screen.getByTestId('user-import-text') as HTMLTextAreaElement).value,
    ).toBe('');
    expect(screen.queryByText('Alpha1!Pass')).toBeNull();
  });
});

describe('UserManagementPage 批量导入入口', () => {
  it('PageHeader.extra 渲染「批量导入」，点击打开导入弹窗', async () => {
    mockedUsers.list.mockResolvedValue({
      items: [makeUser({ id: 1, role: 'admin' })],
      list: [makeUser({ id: 1, role: 'admin' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/users']}>
          <UserManagementPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('alice');
    fireEvent.click(screen.getByText('批量导入'));
    expect(await screen.findByText('批量导入用户')).toBeTruthy();
    expect(screen.getByTestId('user-import-file')).toBeTruthy();
  });
});
