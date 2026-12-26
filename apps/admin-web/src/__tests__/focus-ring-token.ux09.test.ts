/** UX-09：从实际样式表解析主题别名，验证焦点环、跳转链接及选中状态。 */
import { describe, expect, it } from 'vitest';
import { contrast, readCss, themeColor } from './theme-color-contract';

const focus = readCss('styles/a11y-focus.css');
const components = readCss('styles/acf-components.css');

describe('UX-09：原生与组件焦点环使用同一可见操作色', () => {
  it('全局焦点、表单、键盘跳转链接不使用硬编码色或绿色品牌标识', () => {
    expect(focus.toLowerCase()).not.toContain('#1677ff');
    expect(focus).not.toMatch(/--color-(?:accent|ring|primary)\b/);
    expect(focus).toMatch(/(^|\n):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--color-focus-ring\);/);
    expect(focus).not.toMatch(/\.autoflow-layout\s+:focus-visible\s*\{/);
    expect(focus).toMatch(/#main-content:focus-visible\s*\{[\s\S]*?outline:\s*none/);
    expect(focus).toMatch(/\.a11y-skip-link\s*\{[^}]*background:\s*var\(--color-cta\);[^}]*color:\s*var\(--color-on-cta\);/);
    expect(components).toMatch(/\.ant-btn:focus-visible[^{]*\{[^}]*outline:\s*2px solid var\(--acf-color-focus-ring\)/);
    expect(components).toMatch(/\.ant-input-affix-wrapper-focused,[^{]*\.ant-picker-focused\s*\{[^}]*border-color:\s*var\(--acf-color-focus-ring\)/);
    expect(readCss('index.css')).not.toMatch(/--color-focus-ring\s*:/);
  });

  it('选中行的蓝底不能被斑马纹或悬停底覆盖，选中导航的竖条和链接同色', () => {
    expect(components).toMatch(/tr\.ant-table-row-selected > td\s*\{\s*background:\s*var\(--acf-color-accent-soft\)/);
    for (const bg of ['table-zebra', 'table-row-hover']) {
      const selector = new RegExp(`([^{}]+)\\{[^{}]*background:\\s*var\\(--acf-color-${bg}\\)`).exec(components)?.[1];
      expect(selector).toContain(':not(.ant-table-row-selected');
    }
    const nav = readCss('styles/nav-v2.css');
    expect(nav).toMatch(/\.acf-nav-v2 \.ant-menu-item-selected\s*\{[^}]*color:\s*var\(--acf-color-link\)[^}]*background:\s*var\(--acf-color-accent-soft\)[^}]*inset 3px 0 0 currentColor/);
  });

  it('暗面复选框：仅可用且完整勾选时提亮描边，在选中行、普通表面及蓝色填充上均 ≥3:1', () => {
    const rule = /([^{}]*\.ant-checkbox-checked[^{}]*)\{\s*border-color:\s*var\(--acf-color-link\);\s*\}/.exec(components);
    expect(rule).toBeTruthy();
    const selector = rule![1].trim();
    const doc = document.implementation.createHTMLDocument();
    const wrapper = doc.body.appendChild(doc.createElement('label'));
    wrapper.className = 'ant-checkbox-wrapper';
    const box = wrapper.appendChild(doc.createElement('span'));
    box.className = 'ant-checkbox ant-checkbox-checked';
    doc.documentElement.dataset.theme = 'light';
    expect(box.matches(selector)).toBe(false);
    doc.documentElement.dataset.theme = 'dark';
    expect(box.matches(selector)).toBe(true);
    for (const state of ['disabled', 'indeterminate']) {
      box.classList.add(`ant-checkbox-${state}`);
      expect(box.matches(selector)).toBe(false);
      box.classList.remove(`ant-checkbox-${state}`);
    }
    box.classList.remove('ant-checkbox-checked');
    expect(box.matches(selector)).toBe(false);
    const border = themeColor('dark', '--acf-color-link');
    for (const surface of ['accent-soft', 'surface', 'surface-raised', 'primary', 'primary-hover']) {
      expect(contrast(border, themeColor('dark', `--acf-color-${surface}`)), surface).toBeGreaterThanOrEqual(3);
    }
  });

  for (const [mode, expected] of [['light', '#175cd3'], ['dark', '#93c5fd']] as const) {
    const color = (name: string) => themeColor(mode, name);
    it(`${mode}：焦点环对所有表面 ≥3:1；链接、危险文字和辅助文字 ≥4.5:1`, () => {
      const ring = color('--color-focus-ring');
      expect(ring).toBe(expected);
      expect(color('--acf-color-focus-ring')).toBe(ring);
      for (const surface of ['bg', 'surface', 'surface-raised', 'table-zebra', 'table-row-hover', 'accent-soft']) {
        const bg = color(`--acf-color-${surface}`);
        expect(contrast(ring, bg), `${ring} on ${bg}`).toBeGreaterThanOrEqual(3);
        for (const text of ['link', 'link-hover', 'text-tertiary', 'danger-text']) {
          const fg = color(`--acf-color-${text}`);
          expect(contrast(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`${mode}：跳转链接白字蓝底与原品牌色前景各自达到 4.5:1`, () => {
      expect(color('--color-cta')).toBe('#175cd3');
      expect(color('--color-on-cta')).toBe('#ffffff');
      expect(contrast(color('--color-cta'), color('--color-on-cta'))).toBeGreaterThanOrEqual(4.5);
      expect(color('--color-accent')).toBe('#22c55e');
      expect(contrast(color('--color-accent'), color('--color-on-accent'))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('反例：品牌绿在白底不足 3:1，结构深色在暗底不足 1.5:1', () => {
    expect(contrast(themeColor('light', '--color-accent'), '#ffffff')).toBeLessThan(3);
    expect(contrast('#0f172a', '#1a1e2f')).toBeLessThan(1.5);
  });
});
