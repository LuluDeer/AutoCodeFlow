/**
 * AR-02（R374）：系统配置表「按容器宽切三档」的列宽/横滚契约。
 *
 * ## 为什么单开这个文件
 *
 * 1024×768 实测（R9 矩阵 + R10 探针 before）：`.ant-table-content`
 * clientWidth 764 / scrollWidth 820（+56），操作列右缘 1060 > 容器右缘 1004，
 * 3 个行内按钮只有第 1 个完整可见（第 2 个 982–1006 被裁、第 3 个 1010–1034
 * 在容器外且 `elementFromPoint` 命中不到）。修法是按容器宽切三档列宽
 * （`pages/settings/configTableLayout.ts`），本文件钉住**档位计算**与
 * **渲染产物**两层：
 *
 *   ① 纯函数：wide 820 / compact 704 / ultra 544 的 scroll.x 与列宽；
 *   ② 不变式：紧凑档放得进 1024 内容区（764），超紧凑档放得进 769 内容区（649）；
 *      操作列容得下 3 个 24px 图标按钮（3×24 + 2×4 间距 + 2×8 单元格内距 = 96）；
 *   ③ DOM：matchMedia 桩把页面切到各档后，`<table style="width">`、colgroup
 *      列宽、列数（ultra 收起 类型/标签）、三个操作按钮全在、横滚提示类挂上。
 *
 * jsdom 无布局引擎，像素级「3 个按钮 rect.right ≤ 容器 right」由真 Chromium
 * 探针承担（artifacts/verification/client-ui-r10/ar02/after-metrics.json +
 * interaction-and-sweep.json）；本文件只证明「声明与列定义正确」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import SettingsPage from '../pages/settings/index';
import {
  CONFIG_TABLE_DESC_MIN,
  CONFIG_TABLE_WIDTHS_COMPACT,
  CONFIG_TABLE_WIDTHS_ULTRA,
  CONFIG_TABLE_WIDTHS_WIDE,
  configTableLayout,
  configTableTier,
} from '../pages/settings/configTableLayout';
import { configApi } from '../api/config';
import { aiApi } from '../api/ai';
import { useAuthStore } from '../store/auth';

vi.mock('../api/ai', () => ({
  aiApi: {
    getConfig: vi.fn(),
    saveConfig: vi.fn(),
    testConfig: vi.fn(),
    analyzeApp: vi.fn(),
    suggestSchedule: vi.fn(),
    listProviders: vi.fn().mockResolvedValue({
      providers: [],
      errors: [],
      routes: {
        analysis: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
        agent: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
        video: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
      },
    }),
    saveProvider: vi.fn(),
    deleteProvider: vi.fn(),
    assignRoute: vi.fn(),
  },
}));
vi.mock('../api/config', () => ({
  configApi: {
    findAll: vi.fn(),
    findOne: vi.fn(),
    upsert: vi.fn(),
    remove: vi.fn(),
    getHistory: vi.fn(),
    rollback: vi.fn(),
    generateExecutorToken: vi.fn(),
    getExecutorToken: vi.fn(),
  },
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（对齐 settings-page-b0-branches 先例）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/**
 * 档位桩：只认本表的两条断点查询，其余（含 useIsMobile 的 768）一律 false
 * ⇒ 页面仍渲染桌面 Table。
 */
function stubTier(compact: boolean, ultra: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('max-width: 1199px')
      ? compact
      : q.includes('max-width: 899px')
        ? ultra
        : false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const configFixture = [
  {
    id: 1,
    key: 'runtime.mode',
    value: 'worker',
    description: '运行时模式',
    valueType: 'string' as const,
    isSecret: false,
    tag: 'runtime',
    createdAt: '2026-08-31T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
  {
    id: 2,
    key: 'scheduler.leader.lock.ttl',
    value: '15',
    description: '调度器领导锁 TTL(秒)',
    valueType: 'number' as const,
    isSecret: false,
    tag: 'scheduler',
    createdAt: '2026-08-31T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
];

function renderConfigTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/settings?tab=config']}>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 渲染出的表格本体（antd 把 scroll.x 落成 <table style="width: Npx">）。 */
const tableEl = (): HTMLTableElement => {
  const el = document.querySelector('.ant-table table') as HTMLTableElement | null;
  expect(el, '未渲染桌面配置表').toBeTruthy();
  return el!;
};
const colWidths = (): number[] =>
  Array.from(tableEl().querySelectorAll('colgroup col')).map((c) =>
    parseFloat((c as HTMLElement).style.width),
  );
const headerTexts = (): string[] =>
  Array.from(tableEl().querySelectorAll('thead th')).map((th) =>
    (th.textContent ?? '').replace(/\s+/g, '').trim(),
  );

beforeEach(() => {
  vi.mocked(configApi.findAll).mockReset().mockResolvedValue(configFixture as never);
  vi.mocked(configApi.getExecutorToken)
    .mockReset()
    .mockResolvedValue({ hasToken: false, token: null } as never);
  vi.mocked(aiApi.getConfig)
    .mockReset()
    .mockResolvedValue({ provider: 'disabled', hasApiKey: false } as never);
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  stubTier(false, false);
});

describe('AR-02 档位纯函数', () => {
  it('宽档（≥1200）：列宽与改动前逐列一致，scroll.x=820', () => {
    const layout = configTableLayout('wide');
    expect(layout.widths).toEqual(CONFIG_TABLE_WIDTHS_WIDE);
    expect(layout.widths).toEqual({ key: 220, value: 180, type: 80, tag: 100, actions: 120 });
    expect(layout.hideSecondary).toBe(false);
    expect(layout.scrollX).toBe(820);
  });

  it('紧凑档（900–1199）：6 列全留，scroll.x=704 且放得进 1024 内容区（764）', () => {
    const layout = configTableLayout('compact');
    expect(layout.widths).toEqual(CONFIG_TABLE_WIDTHS_COMPACT);
    expect(layout.hideSecondary).toBe(false);
    expect(layout.scrollX).toBe(704);
    // 1024×768 真 Chromium 实测内容区 764（R9 矩阵）
    expect(layout.scrollX).toBeLessThanOrEqual(764);
    // 定宽合计 + 说明列下限 = scroll.x（说明列是唯一无 width 的弹性列）
    const fixed = layout.widths.key + layout.widths.value + layout.widths.type
      + layout.widths.tag + layout.widths.actions;
    expect(fixed + CONFIG_TABLE_DESC_MIN).toBe(layout.scrollX);
  });

  it('超紧凑档（<900）：收起 类型/标签，scroll.x=544 且放得进 769 内容区（649）', () => {
    const layout = configTableLayout('ultra');
    expect(layout.hideSecondary).toBe(true);
    expect(layout.scrollX).toBe(544);
    // 769×900 真 Chromium 实测内容区 649（R10 sweep）
    expect(layout.scrollX).toBeLessThanOrEqual(649);
    // 只算参与布局的三列（类型/标签 不渲染）
    expect(layout.widths.key + layout.widths.value + layout.widths.actions + CONFIG_TABLE_DESC_MIN)
      .toBe(layout.scrollX);
    expect(layout.widths).toEqual(CONFIG_TABLE_WIDTHS_ULTRA);
  });

  it('三档的操作列都容得下 3 个 24px 图标按钮（3×24 + 2×4 间距 + 2×8 单元格内距 = 96）', () => {
    for (const tier of ['wide', 'compact', 'ultra'] as const) {
      expect(configTableLayout(tier).widths.actions, tier).toBeGreaterThanOrEqual(96);
    }
  });

  it('档位判定：ultra 优先于 compact；两断点都不命中 = 宽档（jsdom 默认）', () => {
    expect(configTableTier(false, false)).toBe('wide');
    expect(configTableTier(true, false)).toBe('compact');
    expect(configTableTier(true, true)).toBe('ultra');
    // 极端组合（900 以下必然也命中 1199）也必须落到 ultra
    expect(configTableTier(false, true)).toBe('ultra');
  });
});

describe('AR-02 渲染产物', () => {
  it('紧凑档（1024）：scroll.x 落成 704px、6 列、操作列 104、3 个按钮全在', async () => {
    stubTier(true, false);
    renderConfigTab();
    await screen.findByText('runtime.mode');

    expect(tableEl().style.width).toBe('704px');
    expect(colWidths()).toEqual([180, 140, 76, 84, NaN, 104]); // 说明列无 width（弹性）
    expect(headerTexts()).toHaveLength(6);

    const actionCell = tableEl().querySelector('tbody tr.ant-table-row td:last-child') as HTMLElement;
    const buttons = Array.from(actionCell.querySelectorAll('button'));
    expect(buttons).toHaveLength(3);
    // 入口一个都不能少（AR-02 明确禁止「简单删掉删除/编辑」）
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      '编辑此系统配置',
      '查看此配置的变更历史',
      '删除此系统配置',
    ]);
  });

  it('超紧凑档（800）：类型/标签整列不渲染（4 列），scroll.x 落成 544px，3 个按钮全在', async () => {
    stubTier(true, true);
    renderConfigTab();
    await screen.findByText('runtime.mode');

    expect(tableEl().style.width).toBe('544px');
    expect(headerTexts()).toHaveLength(4);
    // 收起的是「类型 / 标签」两个定宽 Tag 列；说明列保留（弹性列，收它会留死白）
    expect(headerTexts().some((t) => t.includes('类型'))).toBe(false);
    expect(headerTexts().some((t) => t.includes('标签'))).toBe(false);
    expect(headerTexts().some((t) => t.includes('描述'))).toBe(true);

    const actionCell = tableEl().querySelector('tbody tr.ant-table-row td:last-child') as HTMLElement;
    expect(Array.from(actionCell.querySelectorAll('button'))).toHaveLength(3);
  });

  it('三档都挂 `.cx-table-scroll`（残留横滚必须可感知）', async () => {
    stubTier(false, false);
    renderConfigTab();
    await screen.findByText('runtime.mode');
    expect(document.querySelector('.cx-table-scroll')).toBeTruthy();
    expect(document.querySelector('.cx-table-scroll .ant-table')).toBeTruthy();
  });

  it('移动端（≤768）仍走卡片列表：不进 ultra 过滤，类型/标签字段照常渲染', async () => {
    // useIsMobile 的 768 查询命中的桩（本文件只桩两档断点，这里单独给 768=true）
    window.matchMedia = ((q: string) => ({
      matches: q.includes('max-width: 768px'),
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    renderConfigTab();
    const list = await screen.findByTestId('system-config-mobile-list');
    // 卡片内容随 findAll 异步落地：等首行键出现再断言字段
    await screen.findByText('runtime.mode');
    expect(list).toBeTruthy();
    expect(document.querySelector('.ant-table')).toBeNull();
    // 卡片逐列复用完整 cols（6 列字段都在）
    expect(list.textContent).toContain('类型');
    expect(list.textContent).toContain('标签');
  });
});
