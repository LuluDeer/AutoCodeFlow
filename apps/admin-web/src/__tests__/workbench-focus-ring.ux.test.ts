/** 工作台与全局复用焦点色，主工作区和 Portal 抽屉都要可见。 */
import { describe, expect, it } from 'vitest';
import { contrast, readCss, themeColor } from './theme-color-contract';

const wb = readCss('styles/workbench-v5.css');

describe('P2-6 工作台作用域焦点环对齐动作蓝', () => {
  it('工作台、抽屉使用同一别名，不能私自重定义焦点色', () => {
    expect(wb).toMatch(/\.cxwb,\s*\.cxwb-drawer\s*\{\s*--wb-focus:\s*var\(--color-focus-ring\);/);
    expect(wb.match(/--wb-focus\s*:/g)).toHaveLength(1);
    expect(wb).not.toMatch(/--(?:acf-)?color-focus-ring\s*:/);
    expect(wb).toMatch(/\.cxwb \.ant-btn:focus-visible[^{]*\{[^}]*outline:\s*2px solid var\(--wb-focus\)/);
  });

  for (const [mode, expected] of [['light', '#175cd3'], ['dark', '#93c5fd']] as const) {
    it(`${mode}：焦点环在工作台各层表面均 ≥3:1`, () => {
      const ring = themeColor(mode, '--color-focus-ring');
      expect(ring).toBe(expected);
      for (const surface of ['canvas', 'surface', 'surface-2', 'surface-3', 'accent-soft']) {
        const bg = themeColor(mode, `--cx-${surface}`);
        expect(contrast(ring, bg), `${ring} on ${bg}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
