import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * 单一流程工作台渲染入口：WorkbenchPage 依赖 Router（深链 / 导航），
 * 但已不再有「展开高级模式」的旧版入口；任何用例都不应再去点 legacy toggle。
 */
export function renderWorkbench(page: ReactElement): void {
  render(<MemoryRouter>{page}</MemoryRouter>);
}
