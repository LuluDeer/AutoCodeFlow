/**
 * 第 13 轮 P2-6：工作台 `.cxwb` 作用域内 focus-visible 对齐动作蓝。
 *
 * 口径：
 *  - 作用域焦点环用本地令牌 `--wb-focus`（亮面 #175cd3 / 暗面 #3b73d6），
 *    对比度 ≥3:1（WCAG 2.2 SC 1.4.11 焦点可见下限）。
 *  - 全局 `--color-focus-ring` 与既有 a11y 对比守卫**不改**；本测试只断言 v5 样式表
 *    没有在作用域内重定义全局焦点环令牌。
 *
 * jsdom 不计算 CSS 布局 / outline，故这里走源码静态断言（同 primary-button-contrast 口径），
 * 真机观感由独立验收 worker 的真 Chrome 矩阵复核。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf-8');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');

const WB = stripComments(read('styles/workbench-v5.css'));

function relLuminance(hex: string): number {
  const c = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  const f = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: string, b: string): number {
  const [x, y] = [relLuminance(a), relLuminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

describe('P2-6 工作台作用域焦点环对齐动作蓝', () => {
  it('亮面 --wb-focus 为动作蓝 #175cd3，白面对比 ≥3:1', () => {
    expect(WB).toMatch(/--wb-focus:\s*#175cd3/);
    expect(contrast('#175cd3', '#ffffff')).toBeGreaterThanOrEqual(3);
  });

  it('暗面 --wb-focus 为 #3b73d6，暗面背景对比 ≥3:1', () => {
    expect(WB).toMatch(/--wb-focus:\s*#3b73d6/);
    expect(contrast('#3b73d6', '#151920')).toBeGreaterThanOrEqual(3);
  });

  it('作用域内不重定义全局 --color-focus-ring（全局守卫保持不动）', () => {
    expect(WB, 'v5 样式表不得重定义全局 --color-focus-ring').not.toMatch(/--color-focus-ring\s*:/);
  });
});
