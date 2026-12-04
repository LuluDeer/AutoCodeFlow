/**
 * 全局 transition-property 守卫（R15 P0 · antd 弹层钉在视口外）。
 *
 * ## 为什么需要这条守卫
 * `acf-base.css` 的 `*` 规则只写 `transition-duration` / `transition-timing-function`
 * 时，`transition-property` 会回落到 CSS 默认值 `all`，于是 `left` / `top` / `inset`
 * 这些布局属性也被 220ms 过渡。`rc-trigger`（antd Dropdown / Select / Popover /
 * Tooltip 的定位引擎）会在同一帧测量弹层位置，读到的是过渡中的旧位置，最终把弹层
 * 永久钉在 `inset: -8000px`（视口外）——所有 antd 弹层“点开即消失”。
 *
 * jsdom 单测不跑布局/过渡，这条静态守卫是 CI 唯一能拦住回归的地方。
 *
 * ## 判据
 * - 用 postcss 扫描 `src/styles/*.css` 的每一条规则（支持多行规则与嵌套 @media）；
 * - 规则设置了 `transition-duration` / `transition-timing-function` /
 *   `transition-delay` 却没有 `transition-property` ⇒ 红；
 * - 唯一豁免：显式把时长压到 0 / 0ms / 0.001ms / 0.01ms 的「关闭动效」规则
 *   （`prefers-reduced-motion` 等）——它们不产生可观察的 all 过渡，也不需要
 *   再声明 property（否则会把 reduced-motion 变成“恢复动画”的反效果）；
 * - 结构红：`acf-base.css` 缺失或解析出的规则数为 0 ⇒ 红，防止扫描面塌方永绿。
 *
 * ## 反证
 * 撤掉 `acf-base.css` 中 `*` 规则的 `transition-property`（或删掉整条规则），
 * 本文件立即红；恢复成带 property 的合法写法即绿（见解析器反证用例）。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type Declaration } from 'postcss';

const STYLES_DIR = join(__dirname, '..', 'styles');
const BASE_CSS = join(STYLES_DIR, 'acf-base.css');

const TIMING_PROPS = new Set([
  'transition-duration',
  'transition-timing-function',
  'transition-delay',
]);
const PROPERTY_PROP = 'transition-property';

/** 真正需要动效的属性白名单（与 acf-base.css 的 `*` 规则一致）。 */
const REQUIRED_MOTION_PROPS = [
  'background-color',
  'border-color',
  'color',
  'box-shadow',
  'opacity',
  'transform',
];
/** 一旦出现在全局 transition-property 里就会重现 P0（或引入同类布局抖动）。 */
const LAYOUT_PROP_RE =
  /^(all|left$|right$|top$|bottom$|inset($|-)|width$|height$|inline-size$|block-size$|min-|max-|margin|padding|flex|grid)/;

interface Offender {
  file: string;
  line: number;
  selector: string;
  timing: string[];
}

/** 0 / 0s / 0ms / 0.001ms / 0.01ms 等“关闭动效”的时长不算 all 过渡风险。 */
function isMotionKillValue(value: string): boolean {
  return value.split(',').every((raw) => {
    const v = raw.trim().toLowerCase();
    if (v === '0' || v === '0s' || v === '0ms') return true;
    const m = /^(\d*\.?\d+)(ms|s)$/.exec(v);
    if (!m) return false;
    const ms = m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]);
    return ms <= 0.01;
  });
}

/** 纯函数：解析一段 CSS，返回“设了时长/曲线/延迟但没设 property”的规则。 */
function scanCssRules(fileName: string, css: string): Offender[] {
  const root = parse(css, { from: fileName });
  const offenders: Offender[] = [];
  root.walkRules((rule) => {
    const decls = rule.nodes.filter((node): node is Declaration => node.type === 'decl');
    const timingDecls = decls.filter((decl) =>
      TIMING_PROPS.has(decl.prop.toLowerCase()),
    );
    if (timingDecls.length === 0) return;
    const hasProperty = decls.some(
      (decl) => decl.prop.toLowerCase() === PROPERTY_PROP,
    );
    if (hasProperty) return;
    // 全部是 0/0.001ms 级别的规则是“关动效”，不是 all 风险。
    if (timingDecls.every((decl) => isMotionKillValue(decl.value))) return;
    offenders.push({
      file: fileName,
      line: rule.source?.start?.line ?? 0,
      selector: rule.selector.replace(/\s+/g, ' ').trim(),
      timing: timingDecls.map((decl) => `${decl.prop}: ${decl.value}`),
    });
  });
  return offenders;
}

function readStyleFiles(): string[] {
  return readdirSync(STYLES_DIR)
    .filter((file) => file.endsWith('.css'))
    .sort();
}

function countRules(css: string, from: string): number {
  const root = parse(css, { from });
  let count = 0;
  root.walkRules(() => {
    count += 1;
  });
  return count;
}

describe('R15 P0 守卫：全局 transition 必须显式声明 transition-property', () => {
  it('结构红：styles 扫描面非空、acf-base.css 存在且可解析出规则', () => {
    expect(existsSync(STYLES_DIR), `样式目录不存在: ${STYLES_DIR}`).toBe(true);
    expect(existsSync(BASE_CSS), `acf-base.css 不存在: ${BASE_CSS}`).toBe(true);

    const files = readStyleFiles();
    expect(files.length, 'styles/*.css 扫描面为空').toBeGreaterThan(10);
    expect(files).toContain('acf-base.css');

    const baseRuleCount = countRules(readFileSync(BASE_CSS, 'utf-8'), BASE_CSS);
    expect(baseRuleCount, 'acf-base.css 解析不出规则（扫描器/文件已失效）').toBeGreaterThan(10);

    const totalRuleCount = files.reduce(
      (sum, file) => sum + countRules(readFileSync(join(STYLES_DIR, file), 'utf-8'), file),
      0,
    );
    expect(totalRuleCount, 'styles/*.css 合计规则数异常，扫描面可能塌方').toBeGreaterThan(1000);
  });

  it('全部样式规则：设了 duration/timing-function/delay 就必须有 transition-property', () => {
    const files = readStyleFiles();
    const offenders = files.flatMap((file) =>
      scanCssRules(file, readFileSync(join(STYLES_DIR, file), 'utf-8')),
    );
    expect(
      offenders,
      '以下规则只设了 transition-duration/timing-function/delay 而没有 transition-property；' +
        'CSS 默认 property=all 会把 left/top/inset 等布局属性也动画化（R15 P0：antd 弹层被钉到 -8000px）。' +
        `请补 transition-property 白名单:\n${offenders
          .map((o) => `${o.file}:${o.line} { ${o.selector} } -> ${o.timing.join('; ')}`)
          .join('\n')}`,
    ).toEqual([]);
  });

  it('acf-base.css 的全局动效时钟使用白名单且不含布局属性', () => {
    const root = parse(readFileSync(BASE_CSS, 'utf-8'), { from: BASE_CSS });
    const motionRules: Declaration[][] = [];
    root.walkRules((rule) => {
      if (rule.selector.replace(/\s+/g, '') !== '*,*::before,*::after') return;
      const decls = rule.nodes.filter(
        (node): node is Declaration => node.type === 'decl',
      );
      if (decls.some((decl) => decl.prop.toLowerCase() === 'transition-duration')) {
        motionRules.push(decls);
      }
    });
    expect(motionRules, '找不到 `*, *::before, *::after { transition-duration: ... }` 规则').toHaveLength(1);

    const propertyDecl = motionRules[0].find(
      (decl) => decl.prop.toLowerCase() === PROPERTY_PROP,
    );
    expect(propertyDecl, '全局动效时钟缺少 transition-property（默认 all 会重现 P0）').toBeDefined();
    expect(propertyDecl?.important, '全局 transition-property 应以 !important 压住组件库的 all').toBe(true);

    const props = (propertyDecl?.value ?? '')
      .split(',')
      .map((prop) => prop.trim().toLowerCase())
      .filter(Boolean);
    for (const required of REQUIRED_MOTION_PROPS) {
      expect(props, `全局 transition-property 缺少必要动效属性 ${required}`).toContain(required);
    }
    for (const prop of props) {
      expect(LAYOUT_PROP_RE.test(prop), `全局 transition-property 不得包含布局属性 ${prop}`).toBe(false);
    }
  });

  it('解析器反证：多行裸 duration 判红、合法写法判绿、0ms 关动效不误报', () => {
    const bareMultiLine = `*,
*::before,
*::after {
  transition-duration: 220ms;
  transition-timing-function: ease;
}`;
    const bad = scanCssRules('fixture-bad.css', bareMultiLine);
    expect(bad).toHaveLength(1);
    expect(bad[0].timing.join('; ')).toContain('220ms');

    const legalSameRule = `*,
*::before,
*::after {
  transition-duration: 220ms;
  transition-timing-function: ease;
  transition-property: color, opacity, transform;
}`;
    expect(scanCssRules('fixture-good.css', legalSameRule)).toEqual([]);

    const legalPropertyLast = `.x {
  transition-duration: 220ms;
  transition-property: background-color, transform;
}`;
    expect(scanCssRules('fixture-good-after.css', legalPropertyLast)).toEqual([]);

    const motionKill = `@media (prefers-reduced-motion: reduce) {
  * {
    transition-duration: 0.001ms;
    transition-delay: 0s;
  }
}`;
    expect(scanCssRules('fixture-kill.css', motionKill)).toEqual([]);
  });
});
