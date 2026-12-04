/**
 * 移动端控件尺寸契约（2026-12-04 真栈审查）。
 *
 * ## 为什么需要这条守卫
 * `acf-responsive.css` 在 `@media (max-width: 768px)` 里有两条**宽口径**规则：
 *   1. `button { min-height: var(--acf-touch-target) }` —— antd Switch 渲染成
 *      `<button role="switch">`，被撑成 28×44 的高胶囊，滑块/轨道错位；
 *   2. `.recharts-responsive-container { min-height: 200px }` —— KPI 迷你趋势线
 *      （`.cx-kpi-spark` 固定 34px）内部容器被撑到 200px，弧线溢出卡片、跨卡重叠。
 *
 * 真栈实测（390×844，Chromium）：修复前 Switch `28x44`、`.cx-kpi` 157px 而
 * 内部 recharts 容器 `325x200`；修复后 Switch `28x16`、容器 `325x34`。
 *
 * jsdom 不跑媒体查询/布局，单测里这两条永远看不见；这里用 postcss 做**结构守卫**：
 * 只断言"显式例外存在且没有把主图规则改宽"，不重复实现 CSS 级联。
 *
 * ## 反证
 *  - 删掉 `.ant-switch` 的 min-height 例外 ⇒ Switch 断言红；
 *  - 删掉 `.cx-kpi-spark .recharts-responsive-container` 例外 ⇒ sparkline 断言红；
 *  - 把通用 `.recharts-responsive-container` 也改成 0/100%（全局削弱，主图塌成 34px）
 *    ⇒ 主图下界断言红；
 *  - 文件不存在或 @media 块解析为空 ⇒ 结构红（不许"扫不到就绿"）。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AtRule, type Rule } from 'postcss';

const CSS_PATH = join(__dirname, '..', 'styles', 'acf-responsive.css');
const MOBILE_MEDIA = 'max-width: 768px';

interface Declared {
  selector: string;
  prop: string;
  value: string;
}

function mobileDeclarations(): Declared[] {
  if (!existsSync(CSS_PATH)) throw new Error(`缺 ${CSS_PATH}（扫描面塌方）`);
  const root = parse(readFileSync(CSS_PATH, 'utf8'));
  const found: Declared[] = [];
  root.walkAtRules('media', (at: AtRule) => {
    if (!at.params.replace(/\s+/g, ' ').includes(MOBILE_MEDIA)) return;
    at.walkRules((rule: Rule) => {
      rule.walkDecls((decl) => {
        found.push({ selector: rule.selector.replace(/\s+/g, ' '), prop: decl.prop, value: decl.value.trim() });
      });
    });
  });
  if (found.length === 0) throw new Error('@media (max-width: 768px) 内解析出 0 条声明（结构红）');
  return found;
}

/** 选择器列表里是否精确包含某个复合选择器（逗号分隔、空白归一）。 */
function hasSelector(decls: Declared[], selector: string, prop: string): Declared | undefined {
  return decls.find(
    (d) => d.prop === prop && d.selector.split(',').map((s) => s.trim()).includes(selector),
  );
}

function px(value: string): number | null {
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
  return m ? Number(m[1]) : null;
}

const SYSTEM_CSS_PATH = join(__dirname, '..', 'styles', 'system-pages-v5.css');
const WRAP_MEDIA = 'max-width: 819px';

function wrapDeclarations(): Declared[] {
  if (!existsSync(SYSTEM_CSS_PATH)) throw new Error(`缺 ${SYSTEM_CSS_PATH}（扫描面塌方）`);
  const root = parse(readFileSync(SYSTEM_CSS_PATH, 'utf8'));
  const found: Declared[] = [];
  root.walkAtRules('media', (at: AtRule) => {
    if (!at.params.replace(/\s+/g, ' ').includes(WRAP_MEDIA)) return;
    at.walkRules((rule: Rule) => {
      rule.walkDecls((decl) => {
        found.push({ selector: rule.selector.replace(/\s+/g, ' '), prop: decl.prop, value: decl.value.trim() });
      });
    });
  });
  if (found.length === 0) throw new Error(`@media (${WRAP_MEDIA}) 内解析出 0 条声明（结构红）`);
  return found;
}

describe('移动端控件尺寸契约（390px 真栈回归）', () => {
  const decls = mobileDeclarations();

  it('结构：通用 button 触控最小高度仍在（例外不是靠删通用规则实现的）', () => {
    const generic = decls.filter((d) => d.prop === 'min-height' && d.selector.split(',').map((s) => s.trim()).includes('button'));
    expect(generic.length).toBeGreaterThan(0);
  });

  it('antd Switch 不被通用 button 规则撑高：显式 min-height ≤ 24px（small ≤ 18px）', () => {
    const normal = hasSelector(decls, '.ant-switch', 'min-height');
    const small = hasSelector(decls, '.ant-switch.ant-switch-small', 'min-height');
    expect(normal, '缺 .ant-switch 的 min-height 例外').toBeTruthy();
    expect(small, '缺 .ant-switch.ant-switch-small 的 min-height 例外').toBeTruthy();
    expect(px(normal!.value)).not.toBeNull();
    expect(px(normal!.value)!).toBeLessThanOrEqual(24);
    expect(px(small!.value)!).toBeLessThanOrEqual(18);
  });

  it('KPI 迷你趋势线不继承主图 200px 下界：显式 min-height 不是 ≥100px', () => {
    for (const selector of [
      '.cx-kpi-spark .recharts-responsive-container',
      '.dash5-spark .recharts-responsive-container',
    ]) {
      const override = hasSelector(decls, selector, 'min-height');
      expect(override, `缺 ${selector} 的 min-height 例外`).toBeTruthy();
      const asPx = px(override!.value);
      // 允许 0 / 100% / 34px 这类"跟随父容器"的值；≥100px 等于没有收口。
      if (asPx !== null) expect(asPx, `${selector} 仍 ≥100px`).toBeLessThan(100);
      expect(override!.value).not.toBe('200px');
    }
  });

  it('主图仍保留 200px 下界（例外不得全局削弱移动端图表）', () => {
    const main = hasSelector(decls, '.recharts-responsive-container', 'min-height');
    expect(main, '缺主图 .recharts-responsive-container 的 min-height').toBeTruthy();
    expect(px(main!.value)).toBe(200);
  });
});

describe('窄屏折行 Tabs：激活下划线必须落在 active tab 自身', () => {
  const decls = wrapDeclarations();

  it('settings / notifications 的 ink-bar 在 ≤819px 隐藏（antd 按单行测量会错行）', () => {
    for (const selector of [
      '.sysset-tabs.ant-tabs > .ant-tabs-nav .ant-tabs-ink-bar',
      '.sysnotif-tabs.ant-tabs > .ant-tabs-nav .ant-tabs-ink-bar',
    ]) {
      const rule = hasSelector(decls, selector, 'display');
      expect(rule, `缺 ${selector} 的 display 规则`).toBeTruthy();
      expect(rule!.value).toBe('none');
    }
  });

  it('active tab 用 box-shadow 画 2px 下划线（折行时跟随自身行）', () => {
    for (const selector of [
      '.sysset-tabs.ant-tabs > .ant-tabs-nav .ant-tabs-tab.ant-tabs-tab-active',
      '.sysnotif-tabs.ant-tabs > .ant-tabs-nav .ant-tabs-tab.ant-tabs-tab-active',
    ]) {
      const rule = hasSelector(decls, selector, 'box-shadow');
      expect(rule, `缺 ${selector} 的 box-shadow 规则`).toBeTruthy();
      expect(rule!.value).toContain('inset 0 -2px 0');
      expect(rule!.value).toContain('var(--cx-accent)');
    }
  });
});
