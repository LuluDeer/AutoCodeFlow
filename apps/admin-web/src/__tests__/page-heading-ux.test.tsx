import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import PageHeader from '../components/PageHeader';

afterEach(cleanup);

it('长标题仍是单独的 h1；描述、操作与实时播报不进入标题名称', () => {
  const title = '任务_' + 'Abc123'.repeat(20);
  const refresh = vi.fn();
  render(
    <PageHeader
      title={title}
      description="本项目的执行记录"
      extra={
        <>
          <button type="button" disabled>导出</button>
          <span role="status" style={{ position: 'absolute' }}>正在导出</span>
          <button type="button" onClick={refresh}>刷新</button>
        </>
      }
    />,
  );

  expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy();
  expect(screen.getByText('本项目的执行记录')).toBeTruthy();
  const button = screen.getByRole('button', { name: '刷新' });
  const actions = button.closest('.acf-page-actions');
  // 绝对定位的播报必须直接脱离布局，不能被额外的间距容器包成空操作位。
  expect(screen.getByRole('status').parentElement).toBe(actions);
  expect(screen.getAllByRole('button').map(item => item.textContent)).toEqual(['导出', '刷新']);
  fireEvent.click(button);
  expect(refresh).toHaveBeenCalledTimes(1);
});
