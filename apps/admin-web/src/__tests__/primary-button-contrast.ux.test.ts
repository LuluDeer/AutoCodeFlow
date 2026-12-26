/**
 * 阶段一设计遗留（设计建议#1）：主操作按钮白字对比度守卫。
 *
 * 品牌绿 #22C55E 上白字仅 2.28:1。所有实心主操作沿用工作台操作蓝。
 *
 * 与 ux09 焦点环守卫同一哲学：既断言"值改对了"，也**自己算对比度**——
 * 不把选色依据留成注释里的口头承诺。亮/暗双主题同源（按钮填充不随主题翻转，
 * 文字恒为 antd colorTextLightSolid 白），故对两主题做同一组断言。
 *
 * 反证：把任一态令牌改回 #22c55e（或删整块覆盖），对应用例立即变红。
 */
import { describe, expect, it } from 'vitest';
import { DANGER_BUTTON, PRIMARY_BUTTON } from '../theme/tokens';
import { contrast, readCss, themeColor } from './theme-color-contract';

const cleanCss = readCss('index.css');
const cleanWbCss = readCss('styles/workbench-v2.css');

/** 解析 hex 或 var(--token)，令牌从 :root 取值；兼容重构前后的两种写法。 */
function cssColor(value: string | undefined): string | null {
  if (!value) return null;
  const raw = value.trim();
  const variable = /^var\((--[\w-]+)\)$/.exec(raw);
  return variable ? themeColor('light', variable[1]) : raw.toLowerCase();
}

/** 从 .ant-btn-primary 覆盖块里抽某一态的完整选择器与背景色（不含危险按钮）。 */
function primaryButtonRule(state: 'base' | 'hover' | 'active'): { selector: string; bg: string; color: string } | null {
  const suffix = state === 'base' ? '' : `:${state}`;
  const re = new RegExp(
    `(\\.ant-btn-primary(?::not\\([^)]*\\))+)${suffix}\\s*\\{([^}]*)\\}`,
  );
  const m = re.exec(cleanCss);
  if (!m) return null;
  const bg = cssColor(/background:\s*([^;!]+)/.exec(m[2])?.[1]);
  const color = cssColor(/(?<!-)color:\s*([^;!]+)/.exec(m[2])?.[1]);
  return bg && color ? { selector: m[1], bg, color } : null;
}

/** 从 .ant-btn-primary.ant-btn-dangerous 覆盖块里抽某一态的 background 与 color hex。 */
function dangerButtonRule(state: 'base' | 'hover' | 'active'): { bg: string; color: string } | null {
  const suffix = state === 'base' ? '' : `:${state}`;
  const re = new RegExp(
    `\\.ant-btn-primary\\.ant-btn-dangerous(?::not\\([^)]*\\))+${suffix}[^{]*\\{([^}]*)\\}`,
  );
  const m = re.exec(cleanCss);
  if (!m) return null;
  const bg = /background:\s*(#[0-9a-fA-F]{6})/.exec(m[1]);
  const color = /(?<!-)color:\s*(#[0-9a-fA-F]{6})/.exec(m[1]);
  return bg && color ? { bg: bg[1].toLowerCase(), color: color[1].toLowerCase() } : null;
}

describe('阶段一遗留：主操作按钮白字对比度（WCAG AA ≥4.5:1）', () => {
  const baseRule = primaryButtonRule('base');
  const hoverRule = primaryButtonRule('hover');
  const activeRule = primaryButtonRule('active');
  const base = baseRule?.bg ?? null;
  const hover = hoverRule?.bg ?? null;
  const active = activeRule?.bg ?? null;

  it('三态覆盖块都存在且取出了 hex（反永真：块被删/改名即红）', () => {
    expect(base, '缺少 .ant-btn-primary base 覆盖块').toBeTruthy();
    expect(hover, '缺少 .ant-btn-primary:hover 覆盖块').toBeTruthy();
    expect(active, '缺少 .ant-btn-primary:active 覆盖块').toBeTruthy();
  });

  it('三态主按钮覆盖选择器必须排除危险、幽灵及禁用按钮', () => {
    for (const [name, rule] of [
      ['base', baseRule],
      ['hover', hoverRule],
      ['active', activeRule],
    ] as const) {
      expect(rule, `缺少 .ant-btn-primary ${name} 规则`).toBeTruthy();
      expect(rule!.selector, `${name} 未排除 .ant-btn-dangerous`).toContain(':not(.ant-btn-dangerous)');
      expect(rule!.selector, `${name} 未排除 .ant-btn-color-dangerous`).toContain(':not(.ant-btn-color-dangerous)');
      for (const excluded of ['.ant-btn-background-ghost', ':disabled', '.ant-btn-disabled']) {
        expect(rule!.selector).toContain(`:not(${excluded})`);
      }
    }
  });

  it('危险实心主按钮（base/hover/active）独立使用深红且白字对比度 ≥4.5:1', () => {
    const dangerBase = dangerButtonRule('base');
    const dangerHover = dangerButtonRule('hover');
    const dangerActive = dangerButtonRule('active');
    for (const [name, rule] of [
      ['bg', dangerBase],
      ['hoverBg', dangerHover],
      ['activeBg', dangerActive],
    ] as const) {
      expect(rule, `缺少危险实心主按钮 ${name} 规则`).toBeTruthy();
      expect(rule!.bg).not.toBe(base);
      expect(rule!.bg).toBe(DANGER_BUTTON[name]);
      expect(rule!.color).toBe('#ffffff');
      const r = contrast(rule!.bg, rule!.color);
      expect(r, `危险实心按钮 ${name} ${rule!.bg} on ${rule!.color} 仅 ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
    expect(DANGER_BUTTON.text.toLowerCase()).toBe('#ffffff');
  });

  it('base / hover / active 白字对比度均 ≥4.5:1', () => {
    for (const [name, bg] of [
      ['base', base],
      ['hover', hover],
      ['active', active],
    ] as const) {
      const r = contrast(bg!, '#ffffff');
      expect(r, `主按钮 ${name} ${bg} 白字仅 ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('明暗双主题同源——暗面不得把主按钮填充改回亮绿', () => {
    // 若有人加了 `html[data-theme='dark'] .ant-btn-primary { background:#22c55e }`，
    // 暗面主按钮会退回 2.28:1。这里钉死不存在这种主题翻转覆盖。
    const darkOverride = /html\[data-theme=['"]dark['"]\]\s+\.ant-btn-primary[^{]*\{[^}]*background\s*:/.test(
      cleanCss,
    );
    expect(darkOverride, '存在暗面 .ant-btn-primary background 翻转覆盖').toBe(false);
  });

  it('品牌绿在非文字场景保留——--color-accent 仍为 #22c55e', () => {
    const accentLight = themeColor('light', '--color-accent');
    expect(accentLight).toBe('#22c55e');
  });

  it('tokens.ts 的 PRIMARY_BUTTON 三态与 antd 主按钮覆盖块逐项同源（防两处漂移）', () => {
    for (const [state, name] of [
      ['base', 'bg'],
      ['hover', 'hoverBg'],
      ['active', 'activeBg'],
    ] as const) {
      const rule = primaryButtonRule(state);
      expect(rule, `缺少 .ant-btn-primary ${state} 规则`).toBeTruthy();
      expect(PRIMARY_BUTTON[name]).toBe(rule!.bg);
      expect(rule!.color).toBe('#ffffff');
      expect(themeColor('light', `--color-cta${state === 'base' ? '' : `-${state}`}`)).toBe(rule!.bg);
    }
    expect(PRIMARY_BUTTON.text.toLowerCase()).toBe(baseRule!.color);
    expect(themeColor('light', '--color-on-cta')).toBe(baseRule!.color);
  });

  it('反例存档：品牌绿直接当主按钮底色是不达标的（解释为何要加深）', () => {
    expect(contrast('#22c55e', '#ffffff')).toBeLessThan(4.5);
    // 同色系 #16a34a 不达标；现在的成功文字色 #15803d 在白底可读。
    expect(contrast('#16a34a', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#15803d', '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('工作台 CTA 与 antd 主按钮共用同一组 --color-cta* 令牌（消除亮绿深字分叉）', () => {
    const wbPrimary = /\.wb2-primary\s*\{([^}]*)\}/.exec(cleanWbCss)?.[1] ?? '';
    expect(wbPrimary, '.wb2-primary 规则缺失').toBeTruthy();
    expect(wbPrimary).toMatch(/background:\s*var\(--color-cta\)/);
    expect(wbPrimary).toMatch(/color:\s*var\(--color-on-cta\)/);
    expect(wbPrimary, '仍在使用分叉的 wb2-green 令牌').not.toContain('var(--wb2-green)');
    expect(wbPrimary, '仍在使用分叉的 wb2-green-ink 令牌').not.toContain('var(--wb2-green-ink)');
    for (const state of ['hover', 'active'] as const) {
      const rule = new RegExp(`\\.wb2-primary:${state}:not\\(:disabled\\)\\s*\\{([^}]*)\\}`).exec(cleanWbCss)?.[1] ?? '';
      expect(rule, `.wb2-primary:${state} 未复用主按钮令牌`).toContain(
        `var(--color-cta${state === 'hover' ? '-hover' : '-active'})`,
      );
    }
    // WorkbenchComposer 的 antd 主按钮显式挂同一组令牌。
    expect(cleanWbCss).toMatch(/\.wb2-cta-token\.ant-btn-primary[^{]*\{[^}]*var\(--color-cta\)/);
    expect(themeColor('light', '--color-cta')).toBe(base);
    expect(readCss('styles/workbench-v5.css')).not.toMatch(/--(?:wb-primary|color-cta)[\w-]*\s*:/);
  });

  it('亮/暗主题 CTA 令牌同源，暗面不得回退亮绿', () => {
    for (const name of ['--color-cta', '--color-cta-hover', '--color-cta-active', '--color-on-cta']) {
      expect(themeColor('dark', name)).toBe(themeColor('light', name));
    }
    expect([base, hover, active]).toEqual(['#175cd3', '#155eab', '#0f4f9e']);
    expect(cleanCss).not.toMatch(/--(?:color-cta|color-on-cta|acf-color-primary)[\w-]*\s*:/);
  });
});
