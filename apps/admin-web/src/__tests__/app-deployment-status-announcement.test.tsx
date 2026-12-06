/**
 * A11Y：应用部署页「部署状态迁移」的读屏播报 + **防轮询刷屏**反证。
 *
 * 该页在有 in-flight 部署时每 3s 轮询。若把状态文本直接挂到 live region，
 * 同一段文字会被每拍重写 ⇒ 读屏反复打断。本用例钉住：
 *  (a) 首拍（ref 为空）不播报历史行；
 *  (b) in-flight → 终态播报一次，文本含行标识 + 状态标签；
 *  (c) 同一状态重复轮询（多拍数据完全相同）不重复播报、播报区文本不变；
 *  (d) 同一拍多条迁移合并成一条（>3 条折叠为「等 N 条」）；
 *  (e) 播报节点常驻（内容为空时也在 DOM 里，role/aria-live 口径对齐 R241）；
 *  (f) 页面级接线：真实渲染 AppDeploymentPage，deployments 变化后播报区出现文本。
 *
 * 纯函数（diffDeploymentAnnouncements）不依赖 React，故 (a)-(d) 可直接调用，
 * 反证比只测组件更硬。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor, fireEvent } from '@testing-library/react';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import {
  diffDeploymentAnnouncements,
  useDeploymentAnnouncement,
  STATUS_ANNOUNCEMENT_TESTID,
  type DeploymentStatusRow,
  type Translate,
} from '../pages/app-deployment/deploymentAnnouncement';
import { deploymentsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  deploymentsApi: { list: vi.fn(), deploy: vi.fn(), stop: vi.fn(), upgrade: vi.fn() },
  applicationsApi: { upgradeAll: vi.fn() },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（对齐 app-deployment-polling 先例）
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

/** 与 locale 同形的假 t（只覆盖本用例断言到的键；插值语义与 i18next 一致）。 */
const LABELS: Record<string, string> = {
  'appDeploy.status.pending': '等待中',
  'appDeploy.status.deploying': '部署中',
  'appDeploy.status.upgrading': '升级中',
  'appDeploy.status.running': '运行中',
  'appDeploy.status.stopped': '已停止',
  'appDeploy.status.failed': '失败',
  'appDeploy.announce.more': '等 {{count}} 条',
  // 分隔符走词条（i18n-punctuation-guard 判据②），假 t 需同形映射。
  'common.listSep.semicolon': '；',
};
const t = ((key: string, options?: Record<string, unknown>) =>
  (LABELS[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''))) as unknown as Translate;

const row = (id: string, status: string): DeploymentStatusRow => ({ id, status });

/** 组件级 harness：只验证 hook 的「无迁移拍不改写文本」行为。 */
function Harness({ rows }: { rows: DeploymentStatusRow[] }) {
  const text = useDeploymentAnnouncement(rows, t);
  return <span data-testid="announcement-harness">{text}</span>;
}

const deployment = (id: string, status: string) => ({
  id,
  applicationId: 'app-1',
  executorId: `exec-${id}`,
  executorAddress: '10.0.0.1',
  status,
  runMode: 'daemon',
  createdAt: '2026-12-06T00:00:00Z',
  updatedAt: '2026-12-06T00:00:00Z',
});

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(executorsApi.list).mockReset();
  vi.mocked(executorsApi.picker)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, truncated: false, limit: 2000 } as never);
  vi.mocked(deploymentsApi.list).mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('diffDeploymentAnnouncements 纯函数', () => {
  it('(a) 首拍（ref 为空）不播报：只建立快照，历史行一律不念', () => {
    const { text, next } = diffDeploymentAnnouncements(
      new Map(),
      [row('hist-running', 'running'), row('hist-failed', 'failed'), row('hist-deploying', 'deploying')],
      t,
    );
    expect(text).toBe('');
    expect(next.get('hist-running')).toBe('running');
    expect(next.get('hist-deploying')).toBe('deploying');
  });

  it('(b) deploying → running 播报一次：文本含行标识与 running 标签', () => {
    const { text } = diffDeploymentAnnouncements(
      new Map([['d1', 'deploying']]),
      [row('d1', 'running')],
      t,
    );
    expect(text).toBe('d1 运行中');
    expect(text).toContain('d1');
    expect(text).toContain(t('appDeploy.status.running'));
  });

  it('③ 两侧都在 in-flight 的迁移（deploying → upgrading）也播报', () => {
    const { text } = diffDeploymentAnnouncements(
      new Map([['d1', 'deploying']]),
      [row('d1', 'upgrading')],
      t,
    );
    expect(text).toBe('d1 升级中');
  });

  it('② 某行首次出现且为 in-flight（新发起部署）播报；首次出现即终态不播报', () => {
    const prev = new Map([['existing', 'running']]);
    const { text } = diffDeploymentAnnouncements(
      prev,
      [row('existing', 'running'), row('new-row', 'pending'), row('old-row', 'stopped')],
      t,
    );
    expect(text).toBe('new-row 等待中');
  });

  it('(c) 防刷屏：同一状态重复轮询（多拍数据完全相同）不再产出播报文本', () => {
    const prev = new Map([['d1', 'deploying']]);
    const rows = [row('d1', 'running')];
    const first = diffDeploymentAnnouncements(prev, rows, t);
    expect(first.text).toBe('d1 运行中');

    const second = diffDeploymentAnnouncements(first.next, rows, t);
    const third = diffDeploymentAnnouncements(second.next, rows, t);
    expect(second.text).toBe('');
    expect(third.text).toBe('');
    expect(second.next.get('d1')).toBe('running');
  });

  it('(d) 同一拍多条迁移合并成一条（最多 3 条 + 「等 N 条」）', () => {
    const prev = new Map([
      ['d1', 'deploying'],
      ['d2', 'pending'],
      ['d3', 'upgrading'],
      ['d4', 'deploying'],
      ['d5', 'pending'],
    ]);
    const { text } = diffDeploymentAnnouncements(
      prev,
      [
        row('d1', 'running'),
        row('d2', 'failed'),
        row('d3', 'running'),
        row('d4', 'stopped'),
        row('d5', 'upgrading'),
      ],
      t,
    );
    // 一条播报（不是 5 条）：前 3 条逐项列出，剩余折叠为「等 2 条」。
    expect(text).toBe('d1 运行中；d2 失败；d3 运行中；等 2 条');
    expect(text.split('；')).toHaveLength(4);
  });

  it('同一拍恰好两条迁移时合并为一条、不追加「等 N 条」', () => {
    const { text } = diffDeploymentAnnouncements(
      new Map([['a', 'deploying'], ['b', 'pending']]),
      [row('a', 'running'), row('b', 'failed')],
      t,
    );
    expect(text).toBe('a 运行中；b 失败');
  });

  it('非 in-flight 起点的变化（如 running → stopped）不播报，避免与轮询拍混淆', () => {
    const { text } = diffDeploymentAnnouncements(
      new Map([['d1', 'running']]),
      [row('d1', 'stopped')],
      t,
    );
    expect(text).toBe('');
  });
});

describe('useDeploymentAnnouncement hook 防刷屏', () => {
  it('(c-hook) 首拍不播报；迁移播一次；随后多拍相同数据文本不变、不重复', () => {
    const { rerender } = render(<Harness rows={[row('d1', 'deploying')]} />);
    expect(screen.getByTestId('announcement-harness').textContent).toBe('');

    rerender(<Harness rows={[row('d1', 'running')]} />);
    expect(screen.getByTestId('announcement-harness').textContent).toBe('d1 运行中');

    // 模拟 5 次 3s 轮询：每拍都是全新数组、数据完全相同。
    for (let i = 0; i < 5; i += 1) {
      rerender(<Harness rows={[row('d1', 'running')]} />);
    }
    const text = screen.getByTestId('announcement-harness').textContent;
    expect(text).toBe('d1 运行中');
    expect(text?.match(/运行中/g)).toHaveLength(1);
  });
});

describe('AppDeploymentPage 接线', () => {
  it('(e) 播报节点常驻：无迁移时节点仍在 DOM，role/aria-live 口径正确、内容为空', async () => {
    vi.mocked(deploymentsApi.list).mockResolvedValue({
      data: [deployment('hist-1', 'running')],
      total: 1,
    } as never);

    render(<AppDeploymentPage applicationId="app-1" />);
    await screen.findByText('10.0.0.1');

    const live = screen.getByTestId(STATUS_ANNOUNCEMENT_TESTID);
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('');
  });

  it('(f) 页面级反证：deploying → running 后播报区出现该行标识与状态标签', async () => {
    let current = [deployment('d-row-1', 'deploying')];
    vi.mocked(deploymentsApi.list).mockImplementation(async () => ({
      data: current,
      total: current.length,
    }) as never);

    render(<AppDeploymentPage applicationId="app-1" />);
    await screen.findByText('10.0.0.1');
    const live = screen.getByTestId(STATUS_ANNOUNCEMENT_TESTID);
    // 首拍：历史/首屏行不播报。
    expect(live.textContent).toBe('');

    current = [deployment('d-row-1', 'running')];
    // 按钮可读名含 antd 图标自带的 aria-label（如 "reload 刷新"），故用正则匹配。
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));

    await waitFor(() => {
      expect(screen.getByTestId(STATUS_ANNOUNCEMENT_TESTID).textContent).toBe('d-row-1 运行中');
    });
    // 常驻节点：内容更新后仍是同一个 DOM 节点（没有被卸载重建）。
    expect(screen.getByTestId(STATUS_ANNOUNCEMENT_TESTID)).toBe(live);

    // 再拉一拍、数据完全相同（模拟 3s 轮询）：播报区文本不得被重写/追加。
    const callsBefore = vi.mocked(deploymentsApi.list).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));
    await waitFor(() => expect(vi.mocked(deploymentsApi.list).mock.calls.length).toBe(callsBefore + 1));
    expect(screen.getByTestId(STATUS_ANNOUNCEMENT_TESTID).textContent).toBe('d-row-1 运行中');
    expect(screen.getByTestId(STATUS_ANNOUNCEMENT_TESTID).textContent?.match(/运行中/g)).toHaveLength(1);
  });

  it('播报文案复用既有 locale 键：zh/en 两套都齐全（仅新增 announce.more）', async () => {
    const zh = (await import('../locales/zh')).default as Record<string, string>;
    const en = (await import('../locales/en')).default as Record<string, string>;
    const statuses = ['pending', 'deploying', 'upgrading', 'running', 'stopped', 'failed'];
    for (const dict of [zh, en]) {
      for (const status of statuses) {
        expect(dict[`appDeploy.status.${status}`]).toBeTruthy();
      }
      expect(dict['appDeploy.announce.more']).toBeTruthy();
    }
  });
});
