/**
 * MOBILE-P2（A 组审计 report-a P2）：390×844 真栈缺陷的 jsdom 侧守卫。
 *
 * ① 工作台失败横幅「去配置模型」：390 实测命中区 70×22，低于 32px 触控目标。
 *    修复在 workbench-v5.css（display:inline-flex / align-items:center /
 *    min-height:32px / padding-block:5px）。jsdom 无布局引擎，按本仓
 *    「源码形态守卫」先例（design-audit-shard-b.ux.test.ts）钉住 CSS 声明；
 *    像素级 32px 由真栈 Playwright 量测承担。
 * ② 事件订阅空表：390 下 .ant-table-content scrollWidth 350 > clientWidth 332
 *    且 overflow-x:visible（卡片内容区仅 332）。修复为移动端挂
 *    scroll={{ x: 760 }}：定宽列 80+140+130=350 + eventTypes/url 两个弹性列
 *    各 205。jsdom 不产布局，断言 rc-table 产物——移动端 table 内联
 *    width=760px；桌面不挂 scroll.x（antd 空表占位层会比表宽多 6px，
 *    1440 会凭空出现横向滚动条）。像素级量测同样由真栈 Playwright 承担。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import EventSubscriptionsSettings from '../pages/settings/EventSubscriptionsSettings';
import { eventSubscriptionsApi } from '../api/event-subscriptions';
import { useAuthStore } from '../store/auth';

vi.mock('../api/event-subscriptions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/event-subscriptions')>();
  return {
    ...actual,
    eventSubscriptionsApi: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      listDeadLetters: vi.fn(),
      replayDeadLetter: vi.fn(),
    },
  };
});

const mocked = vi.mocked(eventSubscriptionsApi);

// jsdom 缺口 polyfill（event-subscriptions-settings.test 先例）：antd Table 需要
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/** useIsMobile 读 (max-width: 768px)；按用例切换 matches 模拟 390 / 1440。 */
function setViewportMobile(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <EventSubscriptionsSettings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // 空表正是审计复现态：主表只剩表头，无行数据。
  mocked.list.mockResolvedValue([]);
  mocked.listDeadLetters.mockResolvedValue({ data: [], total: 0 });
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

describe('工作台失败横幅 CTA：≥32px 触控目标（CSS 契约）', () => {
  it('.cxwb-error-guide-link 声明 inline-flex + min-height:32px + padding-block:5px', () => {
    const css = readFileSync(join(__dirname, '../styles/workbench-v5.css'), 'utf8');
    const block = css.match(/\.cxwb-error-guide-link\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(block).toMatch(/display:\s*inline-flex/);
    expect(block).toMatch(/align-items:\s*center/);
    expect(block).toMatch(/min-height:\s*32px/);
    expect(block).toMatch(/padding-block:\s*5px/);
  });
});

describe('事件订阅主表：移动端横向滚动，桌面不产生无谓滚动', () => {
  it('390（≤768）按 scroll.x=760 渲染，宽度 ≥ 定宽列之和 350', async () => {
    setViewportMobile(true);
    renderPage();
    await screen.findByTestId('sub-table');

    const table = document.querySelector('.ant-table-content table') as HTMLElement | null;
    expect(table).not.toBeNull();
    expect(table!.style.width).toBe('760px');
    expect(Number.parseFloat(table!.style.width)).toBeGreaterThanOrEqual(80 + 140 + 130);
  });

  it('1440（>768）不挂 scroll.x，空表保持 baseline 宽度（scrollWidth 不溢出）', async () => {
    setViewportMobile(false);
    renderPage();
    await screen.findByTestId('sub-table');

    const table = document.querySelector('.ant-table-content table') as HTMLElement | null;
    expect(table).not.toBeNull();
    expect(table!.style.width).toBe('');
  });
});
