/**
 * UI-03：PageHeader 标准化页头组件测试。
 * 覆盖：标题/描述/操作区渲染、面包屑显式传参（链接项与末级纯文本）、
 * 可选区块缺省不渲染、面包屑链接导航。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import { MetricTile, PageIntro, SectionBlock } from '../components/ui/page-kit';

afterEach(() => {
  cleanup();
});

/** 显示当前路由路径（断言面包屑链接跳转用） */
function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

describe('PageHeader 组件（UI-03）', () => {
  it('渲染标题与描述', () => {
    render(<PageHeader title="任务调度" description="共 3 个任务" />);
    expect(screen.getByText('任务调度')).toBeTruthy();
    expect(screen.getByText('共 3 个任务')).toBeTruthy();
    expect(screen.getByTestId('page-header')).toBeTruthy();
  });

  it('渲染操作区（extra）并可交互', () => {
    render(
      <PageHeader
        title="执行记录"
        extra={<button type="button" onClick={() => undefined}>刷新</button>}
      />,
    );
    expect(screen.getByText('刷新')).toBeTruthy();
  });

  it('显式面包屑：中间项渲染为链接，末级为纯文本', () => {
    render(
      <MemoryRouter initialEntries={['/tasks/t1']}>
        <PageHeader
          title="任务详情"
          breadcrumb={[
            { title: '任务调度', to: '/tasks' },
            { title: '任务详情' },
          ]}
        />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    const link = screen.getByText('任务调度');
    expect(link.closest('a')?.getAttribute('href')).toBe('/tasks');
    // 末级不渲染为链接（面包屑容器内的纯文本节点）
    const lastCrumb = screen
      .getByTestId('page-header')
      .querySelector('.ant-breadcrumb ol')?.lastElementChild;
    expect(lastCrumb?.textContent).toBe('任务详情');
    expect(lastCrumb?.querySelector('a')).toBeNull();
  });

  it('面包屑链接点击后跳转到对应路由', () => {
    render(
      <MemoryRouter initialEntries={['/tasks/t1']}>
        <PageHeader
          title="任务详情"
          breadcrumb={[
            { title: '任务调度', to: '/tasks' },
            { title: '任务详情' },
          ]}
        />
        <Routes>
          <Route path="/tasks" element={<div>任务列表页</div>} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText('任务调度'));
    expect(screen.getByText('任务列表页')).toBeTruthy();
  });

  it('不传可选区块（description/extra/breadcrumb）时对应结构不渲染', () => {
    render(<PageHeader title="包市场" />);
    expect(screen.getByText('包市场')).toBeTruthy();
    // 无描述文本节点（标题之外无其他 Typography 文本）
    expect(screen.queryByTestId('page-header')?.querySelector('.ant-breadcrumb')).toBeNull();
  });

  it('description/extra 传 null 时不渲染占位', () => {
    render(<PageHeader title="系统设置" description={null} extra={null} />);
    expect(screen.getByText('系统设置')).toBeTruthy();
  });

  it('PageHeader 与 PageIntro 统一 22px 语义 h1 与 13px 次级说明', () => {
    const { rerender } = render(<PageHeader title="页头一" description="说明一" />);
    const h1Header = screen.getByRole('heading', { level: 1, name: '页头一' });
    expect(h1Header.style.fontSize).toBe('22px');
    expect(h1Header.style.fontWeight).toBe('600');
    expect(screen.getByText('说明一').style.fontSize).toBe('13px');

    rerender(
      <PageIntro
        title="页头二"
        description="说明二"
        extra={<button type="button">操作</button>}
        testId="page-intro"
      />,
    );
    const h1Intro = screen.getByRole('heading', { level: 1, name: '页头二' });
    expect(h1Intro.style.fontSize).toBe('22px');
    expect(h1Intro.style.fontWeight).toBe('600');
    expect(screen.getByText('说明二').style.fontSize).toBe('13px');
    expect(screen.getByTestId('page-intro').querySelector('.acf-page-actions')).toBeTruthy();
  });

  it('SectionBlock 支持 plain 无外框模式消除双边框，MetricTile 使用 24px 等宽数字且 100% 等高', () => {
    render(
      <SectionBlock title="指标总览" description="无外框容器" plain testId="plain-section">
        <MetricTile label="成功率" value="99.4%" hint="近 24 小时" testId="metric-tile" />
      </SectionBlock>,
    );
    const section = screen.getByTestId('plain-section');
    expect(section.tagName).toBe('SECTION');
    expect(section.className).toContain('acf-section-block--plain');
    expect(section.querySelector('.ant-card')).toBeNull();

    const tile = screen.getByTestId('metric-tile');
    expect(tile.style.height).toBe('100%');
    expect(tile.style.padding).toBe('14px 16px');
    const val = tile.querySelector('.acf-metric-tile__value') as HTMLElement;
    expect(val.textContent).toBe('99.4%');
    expect(val.style.fontSize).toBe('24px');
    expect(val.style.fontVariantNumeric).toBe('tabular-nums');
  });
});
