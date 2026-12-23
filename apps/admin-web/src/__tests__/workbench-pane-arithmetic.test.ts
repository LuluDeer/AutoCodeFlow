/**
 * R30 中台线 I4 —— 三栏停靠算术判据（纯函数，jsdom 直接断言）。
 *
 * 口径：中心栏可用宽度 = 容器宽 − 左栏宽 − 右栏宽（再扣 8px 拖柄占位）；
 * 中心地板 360；closing 迟滞 4；先让右栏再让左栏。
 * 这些用例不渲染组件，只验证纯函数的边界与迟滞；组件接线见
 * workbench-shell-layout.ux.test.tsx。
 */
import { describe, expect, it } from 'vitest';
import {
  INSPECTOR_WIDTH_DEFAULT,
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  PANE_CENTER_FLOOR,
  PANE_CLOSE_HYSTERESIS,
  PANE_RESIZE_HANDLE_WIDTH,
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_MAX,
  RAIL_WIDTH_MIN,
  centerAvailableWidth,
  resolvePaneLayout,
  type PaneLayoutInput,
} from '../pages/workbench/pane-layout-r30';

function input(overrides: Partial<PaneLayoutInput> = {}): PaneLayoutInput {
  return {
    containerWidth: 1172,
    railWidth: RAIL_WIDTH_DEFAULT,
    inspectorWidth: INSPECTOR_WIDTH_DEFAULT,
    inspectorTarget: true,
    singleColumn: false,
    wasDocked: false,
    ...overrides,
  };
}

describe('R30 三栏停靠算术判据', () => {
  it('常量：中心地板 360、迟滞 4、拖柄 8；默认 264 / 320', () => {
    expect(PANE_CENTER_FLOOR).toBe(360);
    expect(PANE_CLOSE_HYSTERESIS).toBe(4);
    expect(PANE_RESIZE_HANDLE_WIDTH).toBe(8);
    expect(RAIL_WIDTH_DEFAULT).toBe(264);
    expect(INSPECTOR_WIDTH_DEFAULT).toBe(320);
  });

  it('中心栏可用宽度 = 容器宽 − 左栏宽 − 右栏宽', () => {
    expect(centerAvailableWidth(1000, 264, 320)).toBe(416);
    expect(centerAvailableWidth(1172, 264, 320)).toBe(588);
    expect(centerAvailableWidth(960, 264, 320)).toBe(376);
    expect(centerAvailableWidth(964, 264, 320)).toBe(380);
  });

  it('没有显式 inspectorTarget：宽容器也走默认 264/1fr 两栏（不停靠）', () => {
    const layout = resolvePaneLayout(input({ containerWidth: 1440, inspectorTarget: false }));
    expect(layout.mode).toBe('two');
    expect(layout.docked).toBe(false);
    expect(layout.railWidth).toBe(264);
    expect(layout.inspectorWidth).toBe(0);
    expect(layout.centerWidth).toBe(1440 - PANE_RESIZE_HANDLE_WIDTH - 264);
  });

  it('宽容器 + 显式 target：1172 三栏，中心 = 1172 − 16 − 264 − 320 = 572', () => {
    const layout = resolvePaneLayout(input());
    expect(layout.mode).toBe('three');
    expect(layout.docked).toBe(true);
    expect(layout.railWidth).toBe(264);
    expect(layout.inspectorWidth).toBe(320);
    expect(layout.centerWidth).toBe(572);
    expect(layout.railYielded).toBe(false);
    expect(layout.inspectorYielded).toBe(false);
  });

  it('冷启动停靠边界：中心 ≥ 364 才停靠 → 容器 964 三栏 / 963 两栏', () => {
    const at964 = resolvePaneLayout(input({ containerWidth: 964 }));
    expect(at964.mode).toBe('three');
    expect(at964.centerWidth).toBe(364);

    const at963 = resolvePaneLayout(input({ containerWidth: 963 }));
    expect(at963.mode).toBe('two');
    expect(at963.docked).toBe(false);
    expect(at963.centerWidth).toBe(963 - PANE_RESIZE_HANDLE_WIDTH - 264);
  });

  it('closing 迟滞：已停靠时中心 360..363 保持三栏，360 以下才退两栏', () => {
    const at363 = resolvePaneLayout(input({ containerWidth: 963, wasDocked: true }));
    expect(at363.mode).toBe('three');
    expect(at363.centerWidth).toBe(363);

    const at360 = resolvePaneLayout(input({ containerWidth: 960, wasDocked: true }));
    expect(at360.mode).toBe('three');
    expect(at360.centerWidth).toBe(360);

    const at959 = resolvePaneLayout(input({ containerWidth: 959, wasDocked: true }));
    expect(at959.mode).toBe('three');
    expect(at959.centerWidth).toBe(360);
    expect(at959.inspectorYielded).toBe(true);
    expect(at959.inspectorWidth).toBe(319);

    // 同一宽度未停靠（wasDocked=false）时不重新停靠：360 < 364。
    expect(resolvePaneLayout(input({ containerWidth: 960 })).mode).toBe('two');
    expect(resolvePaneLayout(input({ containerWidth: 963 })).mode).toBe('two');
  });

  it('先让右栏再让左栏：容器 950 只压检查面板（264 / 310），容器 880 才压左栏（244 / 260）', () => {
    const at950 = resolvePaneLayout(input({ containerWidth: 950, wasDocked: true }));
    expect(at950.mode).toBe('three');
    expect(at950.railWidth).toBe(264);
    expect(at950.inspectorWidth).toBe(310);
    expect(at950.railYielded).toBe(false);
    expect(at950.inspectorYielded).toBe(true);
    expect(at950.centerWidth).toBe(360);

    const at900 = resolvePaneLayout(input({ containerWidth: 900, wasDocked: true }));
    expect(at900.mode).toBe('three');
    expect(at900.railWidth).toBe(264);
    expect(at900.inspectorWidth).toBe(260);
    expect(at900.centerWidth).toBe(360);

    const at880 = resolvePaneLayout(input({ containerWidth: 880, wasDocked: true }));
    expect(at880.mode).toBe('three');
    expect(at880.railWidth).toBe(244);
    expect(at880.inspectorWidth).toBe(260);
    expect(at880.railYielded).toBe(true);
    expect(at880.centerWidth).toBe(360);
  });

  it('三栏最小可行容器 = 16 + 210 + 260 + 360 = 846；845 退两栏（rail 264）', () => {
    const at846 = resolvePaneLayout(input({ containerWidth: 846, wasDocked: true }));
    expect(at846.mode).toBe('three');
    expect(at846.railWidth).toBe(RAIL_WIDTH_MIN);
    expect(at846.inspectorWidth).toBe(INSPECTOR_WIDTH_MIN);
    expect(at846.centerWidth).toBe(360);

    const at845 = resolvePaneLayout(input({ containerWidth: 845, wasDocked: true }));
    expect(at845.mode).toBe('two');
    expect(at845.docked).toBe(false);
    expect(at845.railWidth).toBe(264);
    expect(at845.inspectorWidth).toBe(0);
    expect(at845.centerWidth).toBe(845 - PANE_RESIZE_HANDLE_WIDTH - 264);
  });

  it('两栏的让位与单栏边界：容器 600 → rail 232；578 → rail 210；577 → 单栏', () => {
    const at600 = resolvePaneLayout(input({ containerWidth: 600, inspectorTarget: false }));
    expect(at600.mode).toBe('two');
    expect(at600.railWidth).toBe(232);
    expect(at600.railYielded).toBe(true);
    expect(at600.centerWidth).toBe(360);

    const at578 = resolvePaneLayout(input({ containerWidth: 578, inspectorTarget: false }));
    expect(at578.mode).toBe('two');
    expect(at578.railWidth).toBe(RAIL_WIDTH_MIN);
    expect(at578.centerWidth).toBe(360);

    const at577 = resolvePaneLayout(input({ containerWidth: 577, inspectorTarget: false }));
    expect(at577.mode).toBe('one');
    expect(at577.railWidth).toBe(0);
    expect(at577.centerWidth).toBe(577);
  });

  it('视口单栏语义优先：singleColumn=true 时 1440 也是单栏', () => {
    const layout = resolvePaneLayout(input({ containerWidth: 1440, singleColumn: true }));
    expect(layout.mode).toBe('one');
    expect(layout.docked).toBe(false);
    expect(layout.railWidth).toBe(0);
    expect(layout.inspectorWidth).toBe(0);
  });

  it('容器宽未测到（0 / 非有限）：退回默认两栏，不凭断点猜停靠', () => {
    for (const containerWidth of [0, Number.NaN, -10]) {
      const layout = resolvePaneLayout(input({ containerWidth }));
      expect(layout.mode).toBe('two');
      expect(layout.docked).toBe(false);
      expect(layout.railWidth).toBe(264);
      expect(layout.inspectorWidth).toBe(0);
    }
  });

  it('存值宽度超界先夹取（rail 999 → 360；inspector 999 → 560），再让位', () => {
    const layout = resolvePaneLayout(input({
      containerWidth: 1172,
      railWidth: 999,
      inspectorWidth: 999,
      wasDocked: true,
    }));
    expect(layout.mode).toBe('three');
    expect(layout.railWidth).toBe(RAIL_WIDTH_MAX);
    expect(layout.inspectorWidth).toBe(436);
    expect(layout.centerWidth).toBe(360);
    expect(layout.inspectorWidth).toBeLessThanOrEqual(INSPECTOR_WIDTH_MAX);
  });

  it('宽度为负/极小容器不会产出负的中心宽度', () => {
    const layout = resolvePaneLayout(input({ containerWidth: 100, wasDocked: true }));
    expect(layout.mode).toBe('one');
    expect(layout.centerWidth).toBe(100);
    expect(layout.railWidth).toBe(0);
  });

  it('让位态当前可加宽上限：880 时 railMax=244 / inspectorMax=260；950 时 264 / 310；两栏 600 时 232', () => {
    const at880 = resolvePaneLayout(input({ containerWidth: 880, wasDocked: true }));
    expect(at880.mode).toBe('three');
    expect(at880.railWidth).toBe(244);
    expect(at880.inspectorWidth).toBe(260);
    expect(at880.railMax).toBe(244);
    expect(at880.inspectorMax).toBe(260);

    const at950 = resolvePaneLayout(input({ containerWidth: 950, wasDocked: true }));
    expect(at950.railMax).toBe(264);
    expect(at950.inspectorMax).toBe(310);

    const at600 = resolvePaneLayout(input({ containerWidth: 600, inspectorTarget: false }));
    expect(at600.mode).toBe('two');
    expect(at600.railWidth).toBe(232);
    expect(at600.railMax).toBe(232);
    expect(at600.inspectorMax).toBe(0);

    const one = resolvePaneLayout(input({ containerWidth: 390, singleColumn: true }));
    expect(one.railMax).toBe(0);
    expect(one.inspectorMax).toBe(0);
  });
});
