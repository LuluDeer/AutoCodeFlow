// @vitest-environment jsdom
/**
 * R16 · Wave 61 · Composer 工具栏 7 档几何收敛 — 纯函数与实测工具单测。
 * 验收级别：单测 / jsdom 内存替身（不触网）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  TOOLBAR_TIER_MAX,
  TOOLBAR_UPGRADE_SPARE_PX,
  collectToolbarFlowItems,
  computeToolbarFlowMetrics,
  decideNextToolbarTier,
  measureToolbarFlow,
  type ToolbarFlowMetrics,
  type ToolbarTier,
} from '../toolbar-disclosure';

function metrics(partial: Partial<ToolbarFlowMetrics> = {}): ToolbarFlowMetrics {
  return {
    containerWidth: 300,
    flowWidth: 200,
    gap: 8,
    itemCount: 3,
    overflow: false,
    sparePx: 100,
    ...partial,
  };
}

function rect(width: number): DOMRect {
  return {
    width,
    height: 24,
    top: 0,
    left: 0,
    right: width,
    bottom: 24,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('computeToolbarFlowMetrics', () => {
  it('按子项宽 + 间距求和，等于容器宽不算超宽', () => {
    const m = computeToolbarFlowMetrics(316, [100, 100, 100], 8);
    expect(m.flowWidth).toBe(316);
    expect(m.itemCount).toBe(3);
    expect(m.overflow).toBe(false);
    expect(m.sparePx).toBe(0);
  });

  it('超过容器宽（含 1px 容差）才判超宽', () => {
    expect(computeToolbarFlowMetrics(315, [100, 100, 100], 8).overflow).toBe(false);
    expect(computeToolbarFlowMetrics(314, [100, 100, 100], 8).overflow).toBe(true);
    expect(computeToolbarFlowMetrics(314, [100, 100, 100], 8).sparePx).toBe(-2);
  });

  it('过滤非正/非法宽度，空列表不超宽', () => {
    const m = computeToolbarFlowMetrics(100, [0, -5, Number.NaN, 40], 8);
    expect(m.itemCount).toBe(1);
    expect(m.flowWidth).toBe(40);
    expect(m.overflow).toBe(false);
    const empty = computeToolbarFlowMetrics(100, [], 8);
    expect(empty.flowWidth).toBe(0);
    expect(empty.overflow).toBe(false);
  });
});

describe('decideNextToolbarTier', () => {
  it('超宽逐档收紧，到 6 封顶', () => {
    const over = metrics({ overflow: true });
    expect(decideNextToolbarTier({ current: 0, metrics: over, allowUpgrade: false })).toBe(1);
    expect(decideNextToolbarTier({ current: 2, metrics: over, allowUpgrade: true })).toBe(3);
    expect(decideNextToolbarTier({ current: TOOLBAR_TIER_MAX as ToolbarTier, metrics: over, allowUpgrade: true })).toBe(6);
  });

  it('未超宽且允许升档 + 富余 >= 迟滞阈值 → 回收一档', () => {
    const fit = metrics({ sparePx: TOOLBAR_UPGRADE_SPARE_PX });
    expect(decideNextToolbarTier({ current: 3, metrics: fit, allowUpgrade: true })).toBe(2);
  });

  it('富余不足迟滞阈值或不允许升档 → 保持原档（防抖）', () => {
    expect(decideNextToolbarTier({ current: 3, metrics: metrics({ sparePx: TOOLBAR_UPGRADE_SPARE_PX - 1 }), allowUpgrade: true })).toBe(3);
    expect(decideNextToolbarTier({ current: 3, metrics: metrics({ sparePx: 200 }), allowUpgrade: false })).toBe(3);
    expect(decideNextToolbarTier({ current: 0, metrics: metrics({ sparePx: 200 }), allowUpgrade: true })).toBe(0);
  });

  it('容器宽 0（不可量）不改档', () => {
    expect(decideNextToolbarTier({ current: 2, metrics: metrics({ containerWidth: 0, overflow: true }), allowUpgrade: true })).toBe(2);
  });
});

describe('collectToolbarFlowItems / measureToolbarFlow', () => {
  function buildFooter(widths: Record<string, number>, containerWidth: number): HTMLElement {
    const foot = document.createElement('div');
    foot.className = 'cxwb-composer-foot';
    const left = document.createElement('div');
    left.className = 'cxwb-composer-left';
    const right = document.createElement('div');
    right.className = 'cxwb-composer-right';
    const add = (parent: HTMLElement, id: string, tag = 'button'): HTMLElement => {
      const el = document.createElement(tag);
      el.id = id;
      el.getBoundingClientRect = () => rect(widths[id] ?? 0);
      parent.appendChild(el);
      return el;
    };
    add(left, 'attach');
    add(left, 'quick');
    const extras = document.createElement('div');
    extras.className = 'cxwb-composer-extras';
    add(extras, 'plan');
    add(extras, 'voice');
    left.appendChild(extras);
    const abs = add(left, 'abs');
    abs.style.position = 'absolute';
    const hidden = document.createElement('input');
    hidden.type = 'file';
    hidden.id = 'file';
    hidden.getBoundingClientRect = () => rect(999);
    left.appendChild(hidden);
    add(right, 'send');
    foot.appendChild(left);
    foot.appendChild(right);
    Object.defineProperty(foot, 'clientWidth', { configurable: true, value: containerWidth });
    document.body.appendChild(foot);
    return foot;
  }

  it('只收正常流子项：display:contents 递归、排除 absolute 与隐藏 input', () => {
    const foot = buildFooter({ attach: 80, quick: 24, plan: 40, voice: 24, send: 60, abs: 500 }, 400);
    const ids = collectToolbarFlowItems(foot).map((el) => el.id);
    expect(ids).toEqual(['attach', 'quick', 'plan', 'voice', 'send']);
  });

  it('实测求和 + 间距判超宽', () => {
    const foot = buildFooter({ attach: 80, quick: 24, plan: 40, voice: 24, send: 60, abs: 500 }, 250);
    const m = measureToolbarFlow(foot);
    expect(m).not.toBeNull();
    expect(m?.itemCount).toBe(5);
    expect(m?.flowWidth).toBe(80 + 24 + 40 + 24 + 60 + 4 * 8);
    expect(m?.overflow).toBe(true);
    expect(m?.containerWidth).toBe(250);
  });

  it('容器不可量（clientWidth 0）返回 null；null 容器返回 null', () => {
    const foot = buildFooter({ attach: 80 }, 0);
    expect(measureToolbarFlow(foot)).toBeNull();
    expect(measureToolbarFlow(null)).toBeNull();
  });
});
