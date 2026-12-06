/**
 * 移动端 null 行白屏残留防御（owner-mobile-null-guard）。
 *
 * ## 可达性判断（CodeGraph 实证，决定「改谁 / 跳过谁」）
 *
 * · VersionListMobile —— **真实可达**：唯一调用方 TaskDetailPage 把
 *   `useTaskVersionRollback.versions` 原样透传；`loadVersions` 对
 *   `tasksApi.versions()` 的响应直接 `setVersions(nextVersions)`，没有 null 过滤。
 *   后端 items 偶发含 null 元素（上一轮 ExecutionCompareModal 同型根因）即可到达本组件。
 * · ExecMobileCard —— **真实可达**：ExecutionsPage / ExecutionsTab 都把执行列表
 *   `data?.items` 原样铺成卡片；同一数据源正是上轮给 ExecutionCompareModal 加
 *   `filter(e => e != null)` 的原因。本卡片自身读 `r.status` / `r.id` 会抛错。
 * · VersionDiffMobile —— **不可达，跳过**：`rows` 由 `buildDiffRows` 对
 *   `Object.entries(versionDiff)` 逐键构造，元素恒为新建 `{ key, old, new }` 对象，
 *   不存在 null 元素；正常链路无法构造出 null 行。
 * · ExecutionCompare default export —— **不可达，跳过**：CodeGraph `callers
 *   ExecutionCompare` = 0，是兼容保留的孤儿入口，产品链路无人渲染。
 *
 * ## 反证口径
 *
 * 修复前两处在 return 前直接读 `row.id` / `r.status`，注入 null 必抛 TypeError ⇒
 * 整页白屏。本文件注入 null 后断言「不抛 + 有效行照常渲染 + 不产生空卡片」，
 * 这两条在原代码必红。
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { TFunction } from 'i18next';

import VersionListMobile from '../pages/task-detail/VersionListMobile';
import ExecMobileCard from '../pages/executions/mobileCards';
import type { TaskVersion } from '../api/tasks';

// jsdom 缺失 antd 依赖的浏览器 API（对齐既有 mobile spec 先例）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const fakeT = ((key: string) => key) as unknown as TFunction;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const version = (id: string, v: string): TaskVersion => ({
  id,
  taskId: 'task-1',
  version: v,
  snapshot: {},
  createdAt: '2026-11-08T00:00:00.000Z',
});

const execRow = (id: string) => ({
  id,
  taskId: 'task-1',
  taskName: '任务A',
  status: 'success',
  triggerType: 'manual',
  executorAddress: '127.0.0.1',
  startTime: '2026-11-08T00:00:00.000Z',
  duration: 1000,
});

describe('畸形数据防御：移动端版本列表 null 行不白屏', () => {
  it('versions 含 null 元素时跳过空元素，有效版本仍渲染（原代码必红）', () => {
    const onSelectChange = vi.fn();
    // 反证：修复前 `versions.map(row => <Card key={row.id}>…{row.version}…)`，
    // null 元素直接读 .id / .version ⇒ TypeError，整页白屏。
    expect(() => render(
      <MemoryRouter>
        <VersionListMobile
          versions={[null, version('v-1', '1'), version('v-2', '2')] as never}
          columns={[{ title: '版本', dataIndex: 'version', key: 'version' }] as never}
          selectedRowKeys={[]}
          selectDisabled={false}
          onSelectChange={onSelectChange}
          emptyText="暂无版本"
          compareHint="对比版本"
        />
      </MemoryRouter>,
    )).not.toThrow();

    const list = screen.getByTestId('version-list-mobile');
    expect(screen.getByTestId('version-list-mobile-v-1')).toBeTruthy();
    expect(screen.getByTestId('version-list-mobile-v-2')).toBeTruthy();
    // 空元素不产生空卡片：卡片数 = 有效版本数
    expect(list.querySelectorAll('[data-testid^="version-list-mobile-"]').length).toBe(2);

    // 全选也只收有效 id：null 元素不进 compare 的 from/to 顺序
    fireEvent.click(within(list).getByLabelText('对比版本'));
    expect(onSelectChange).toHaveBeenCalledWith(['v-1', 'v-2']);
  });
});

describe('畸形数据防御：移动端执行卡片 null 行不白屏', () => {
  it('row 为 null 的卡片自身跳过，有效执行仍渲染（原代码必红）', () => {
    const renderCard = (row: unknown, key: string) => (
      <ExecMobileCard
        key={key}
        row={row as never}
        t={fakeT}
        statusMap={{ success: { badge: 'success', label: '成功' } } as never}
        nameOf={() => null}
        selected={false}
        killingId={null}
        onSelectChange={() => {}}
        onKill={() => {}}
        onOpen={() => {}}
      />
    );
    // 反证：修复前函数体首行 `statusMap[r.status]` 在 r=null 读 .status ⇒ TypeError。
    // key 用 index 而非 row.id——父页面自身读 row.id 属本切片之外的残留，故不从整页入口注入。
    expect(() => render(
      <MemoryRouter>
        <div>{[null, execRow('e-1')].map((row, i) => renderCard(row, String(i)))}</div>
      </MemoryRouter>,
    )).not.toThrow();

    const cards = screen.getAllByTestId('executions-mobile-card');
    expect(cards.length).toBe(1);
    expect(within(cards[0]).getByText('任务A')).toBeTruthy();
  });
});
