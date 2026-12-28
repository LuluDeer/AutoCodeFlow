/**
 * 全站动效与工作台视觉精修 CSS 守卫（UX-MOTION-1）。
 *
 * 验证范围：`src/styles/motion-polish.css`、`src/styles/workbench-polish.css`
 * 及 `src/main.tsx` 入口接线。
 *
 * 核心判据：
 * 1. 零 `transition: all` / `transition-property: all`，且不得过渡布局属性；
 *    任何声明 duration/timing-function/delay 的规则（0.01ms 关动效除外）
 *    都必须显式声明 `transition-property`；不破坏 `.ant-tooltip` R16 P1 豁免。
 * 2. 全部关键帧消费选择器与非零过渡选择器，都必须在同文件的
 *    `@media (prefers-reduced-motion: reduce)` 块内有显式降级。
 * 3. 无写死仅适配亮色的不透明背景色（`#fff` / `white` / `rgb(255,255,255)` 等）；
 *    所有亮色表面/玻璃/信号令牌在 `html[data-theme='dark'], [data-theme='dark']`
 *    均具备成对暗色覆盖。
 * 4. 自检反证：对恶意 CSS 片段（`transition: all`、漏写 reduced-motion、
 *    写死白底背景）必须立即判红，防止守卫永绿。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AtRule, type Declaration, type Node, type Rule } from 'postcss';

const SRC_DIR = join(__dirname, '..');
const STYLES_DIR = join(SRC_DIR, 'styles');
const MAIN_TSX = join(SRC_DIR, 'main.tsx');

const TARGET_FILES = ['motion-polish.css', 'workbench-polish.css'] as const;

const TIMING_PROPS = new Set([
  'transition-duration',
  'transition-timing-function',
  'transition-delay',
]);

const FORBIDDEN_TRANSITION_PROP_RE =
  /^(all|left|right|top|bottom|inset|inset-inline|inset-block|width|height|inline-size|block-size|min-width|max-width|min-height|max-height|margin|margin-top|margin-right|margin-bottom|margin-left|padding|padding-top|padding-right|padding-bottom|padding-left|flex|flex-basis|grid|grid-template-columns|grid-template-rows)$/;

const LIGHT_NAMED_BG_RE =
  /\b(white|snow|ivory|ghostwhite|whitesmoke|aliceblue|azure|beige|linen|floralwhite|mintcream|seashell|oldlace|cornsilk|lavenderblush|honeydew)\b/i;

const HEX_COLOR_RE = /#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi;
const RGB_FUNC_RE = /\brgba?\(\s*([^)]+)\)/gi;

function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, ' ').trim();
}

function splitSelectors(selector: string): string[] {
  return selector
    .split(',')
    .map(normalizeSelector)
    .filter(Boolean);
}

function isInsideReducedMotion(node: Node): boolean {
  let cur: Node | undefined = node.parent;
  while (cur) {
    if (
      cur.type === 'atrule' &&
      (cur as AtRule).name.toLowerCase() === 'media' &&
      /prefers-reduced-motion\s*:\s*reduce/i.test((cur as AtRule).params)
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isInsideKeyframes(node: Node): boolean {
  let cur: Node | undefined = node.parent;
  while (cur) {
    if (cur.type === 'atrule' && /keyframes$/i.test((cur as AtRule).name)) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isMotionKillDuration(value: string): boolean {
  return value.split(',').every((raw) => {
    const v = raw.trim().toLowerCase();
    if (v === '0' || v === '0s' || v === '0ms') return true;
    const m = /^(\d*\.?\d+)(ms|s)$/.exec(v);
    if (!m) return false;
    const ms = m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]);
    return ms <= 0.01;
  });
}

function isLightOpaqueHex(hex: string): boolean {
  const raw = hex.slice(1).toLowerCase();
  let r: number;
  let g: number;
  let b: number;
  let a = 1;
  if (raw.length === 3 || raw.length === 4) {
    r = parseInt(raw[0] + raw[0], 16);
    g = parseInt(raw[1] + raw[1], 16);
    b = parseInt(raw[2] + raw[2], 16);
    if (raw.length === 4) a = parseInt(raw[3] + raw[3], 16) / 255;
  } else if (raw.length === 6 || raw.length === 8) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
    if (raw.length === 8) a = parseInt(raw.slice(6, 8), 16) / 255;
  } else {
    return false;
  }
  if (a < 0.85) return false;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance >= 0.55;
}

function isLightOpaqueRgb(args: string): boolean {
  const parts = args
    .replace(/\//g, ',')
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 3) return false;
  const nums = parts.slice(0, 3).map((v) => Number(v));
  if (nums.some((n) => Number.isNaN(n))) return false;
  const alpha = parts.length >= 4 ? Number(parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parts[3]) : 1;
  if (Number.isNaN(alpha) || alpha < 0.85) return false;
  const luminance = (0.2126 * nums[0] + 0.7152 * nums[1] + 0.0722 * nums[2]) / 255;
  return luminance >= 0.55;
}

export function scanForbiddenTransitions(fileName: string, css: string): string[] {
  const root = parse(css, { from: fileName });
  const issues: string[] = [];

  root.walkRules((rule: Rule) => {
    if (isInsideKeyframes(rule)) return;
    const line = rule.source?.start?.line ?? 0;
    const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');

    for (const decl of decls) {
      const prop = decl.prop.toLowerCase();
      if (prop === 'transition') {
        const items = decl.value.split(',').map((s) => s.trim()).filter(Boolean);
        for (const item of items) {
          const firstToken = item.split(/\s+/)[0]?.toLowerCase() ?? '';
          if (/\ball\b/i.test(item) || FORBIDDEN_TRANSITION_PROP_RE.test(firstToken)) {
            issues.push(`${fileName}:${line} { ${normalizeSelector(rule.selector)} } -> transition: ${decl.value}`);
          }
        }
      }
      if (prop === 'transition-property') {
        const props = decl.value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
        for (const p of props) {
          if (FORBIDDEN_TRANSITION_PROP_RE.test(p)) {
            issues.push(`${fileName}:${line} { ${normalizeSelector(rule.selector)} } -> transition-property: ${p}`);
          }
        }
      }
    }

    const timingDecls = decls.filter((d) => TIMING_PROPS.has(d.prop.toLowerCase()));
    if (timingDecls.length > 0) {
      const hasProperty = decls.some((d) => d.prop.toLowerCase() === 'transition-property');
      const allKill = timingDecls.every((d) => isMotionKillDuration(d.value));
      if (!hasProperty && !allKill) {
        issues.push(
          `${fileName}:${line} { ${normalizeSelector(rule.selector)} } -> timing without transition-property`,
        );
      }
    }
  });

  return issues;
}

export function scanReducedMotionCoverage(fileName: string, css: string): {
  hasReducedMotionBlock: boolean;
  uncoveredAnimated: string[];
  uncoveredTransitioned: string[];
  unusedKeyframes: string[];
} {
  const root = parse(css, { from: fileName });
  const declaredKeyframes = new Set<string>();
  const referencedKeyframes = new Set<string>();
  const animatedSelectors = new Set<string>();
  const transitionedSelectors = new Set<string>();
  const reducedAnimationKillSelectors = new Set<string>();
  const reducedTransitionKillSelectors = new Set<string>();
  let hasReducedMotionBlock = false;

  root.walkAtRules((atRule: AtRule) => {
    const name = atRule.name.toLowerCase();
    if (/keyframes$/.test(name)) {
      declaredKeyframes.add(atRule.params.trim());
    } else if (name === 'media' && /prefers-reduced-motion\s*:\s*reduce/i.test(atRule.params)) {
      hasReducedMotionBlock = true;
    }
  });

  root.walkRules((rule: Rule) => {
    if (isInsideKeyframes(rule)) return;
    const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');
    const selectors = splitSelectors(rule.selector);

    if (isInsideReducedMotion(rule)) {
      const killsAnim = decls.some((d) => {
        const p = d.prop.toLowerCase();
        const v = d.value.trim().toLowerCase();
        return (
          (p === 'animation' && v.startsWith('none')) ||
          (p === 'animation-name' && v === 'none') ||
          (p === 'animation-duration' && isMotionKillDuration(v))
        );
      });
      const killsTrans = decls.some((d) => {
        const p = d.prop.toLowerCase();
        const v = d.value.trim().toLowerCase();
        return (
          (p === 'transition' && v.startsWith('none')) ||
          (p === 'transition-property' && v === 'none') ||
          (p === 'transition-duration' && isMotionKillDuration(v))
        );
      });
      if (killsAnim) selectors.forEach((s) => reducedAnimationKillSelectors.add(s));
      if (killsTrans) selectors.forEach((s) => reducedTransitionKillSelectors.add(s));
      return;
    }

    for (const decl of decls) {
      const p = decl.prop.toLowerCase();
      const v = decl.value.trim();
      if ((p === 'animation' || p === 'animation-name') && !/^none\b/i.test(v)) {
        selectors.forEach((s) => animatedSelectors.add(s));
        for (const kf of declaredKeyframes) {
          if (new RegExp(`\\b${kf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(v)) {
            referencedKeyframes.add(kf);
          }
        }
      }
      if (p === 'transition' && !/^none\b/i.test(v)) {
        selectors.forEach((s) => transitionedSelectors.add(s));
      }
      if (p === 'transition-duration' && !isMotionKillDuration(v)) {
        selectors.forEach((s) => transitionedSelectors.add(s));
      }
    }
  });

  const hasUniversalAnimKill =
    reducedAnimationKillSelectors.has('*') && reducedAnimationKillSelectors.has('*::before');
  const hasUniversalTransKill =
    reducedTransitionKillSelectors.has('*') && reducedTransitionKillSelectors.has('*::before');

  const uncoveredAnimated = hasUniversalAnimKill
    ? []
    : [...animatedSelectors].filter((s) => !reducedAnimationKillSelectors.has(s));

  const uncoveredTransitioned = hasUniversalTransKill
    ? []
    : [...transitionedSelectors].filter((s) => !reducedTransitionKillSelectors.has(s));

  const unusedKeyframes = [...declaredKeyframes].filter((kf) => !referencedKeyframes.has(kf));

  return {
    hasReducedMotionBlock,
    uncoveredAnimated,
    uncoveredTransitioned,
    unusedKeyframes,
  };
}

export function scanLightOnlyOpaqueBackgrounds(fileName: string, css: string): string[] {
  const root = parse(css, { from: fileName });
  const issues: string[] = [];

  root.walkRules((rule: Rule) => {
    if (isInsideKeyframes(rule)) return;
    const sel = normalizeSelector(rule.selector);
    if (/data-theme=['"]?dark['"]?/i.test(sel)) return;

    const line = rule.source?.start?.line ?? 0;
    const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');

    for (const decl of decls) {
      const prop = decl.prop.toLowerCase();
      if (prop !== 'background' && prop !== 'background-color') continue;
      const val = decl.value;

      if (LIGHT_NAMED_BG_RE.test(val)) {
        issues.push(`${fileName}:${line} { ${sel} } -> ${prop}: ${val}`);
        continue;
      }

      HEX_COLOR_RE.lastIndex = 0;
      let hexMatch: RegExpExecArray | null;
      while ((hexMatch = HEX_COLOR_RE.exec(val)) !== null) {
        if (isLightOpaqueHex(hexMatch[0])) {
          issues.push(`${fileName}:${line} { ${sel} } -> ${prop}: ${val}`);
          break;
        }
      }

      RGB_FUNC_RE.lastIndex = 0;
      let rgbMatch: RegExpExecArray | null;
      while ((rgbMatch = RGB_FUNC_RE.exec(val)) !== null) {
        if (isLightOpaqueRgb(rgbMatch[1])) {
          issues.push(`${fileName}:${line} { ${sel} } -> ${prop}: ${val}`);
          break;
        }
      }
    }
  });

  return issues;
}

describe('UX-MOTION-1：全站动效与工作台精修 CSS 守卫', () => {
  it('减动效不应清除标签和分段控件选中标识的定位变换', () => {
    const css = readFileSync(join(STYLES_DIR, 'motion-polish.css'), 'utf-8');
    const offenders: string[] = [];
    parse(css).walkRules((rule) => {
      if (!/\.ant-(tabs-ink-bar|segmented-thumb)\b/.test(rule.selector)) return;
      rule.walkDecls('transform', (decl) => {
        if (decl.value === 'none' && decl.important) offenders.push(rule.selector);
      });
    });
    expect(offenders).toEqual([]);
  });

  it('结构与入口接线：两个 CSS 文件均存在、可解析且已由 main.tsx 引入', () => {
    for (const file of TARGET_FILES) {
      const fullPath = join(STYLES_DIR, file);
      expect(existsSync(fullPath), `缺少样式文件: ${fullPath}`).toBe(true);
      const css = readFileSync(fullPath, 'utf-8');
      const root = parse(css, { from: file });
      let ruleCount = 0;
      let keyframeCount = 0;
      root.walkRules(() => { ruleCount += 1; });
      root.walkAtRules((ar) => {
        if (/keyframes$/i.test(ar.name)) keyframeCount += 1;
      });
      expect(ruleCount, `${file} 解析出的规则数过少`).toBeGreaterThan(15);
      expect(keyframeCount, `${file} 未定义关键帧`).toBeGreaterThanOrEqual(5);
    }

    const mainSrc = readFileSync(MAIN_TSX, 'utf-8');
    const firstImport = mainSrc.match(/^\s*import\s+['"]([^'"]+)['"]/m)?.[1];
    expect(firstImport, 'main.tsx 首个 import 必须保持 ./bootstrap-errors').toBe('./bootstrap-errors');
    expect(mainSrc).toContain("import './styles/motion-polish.css';");
    expect(mainSrc).toContain("import './styles/workbench-polish.css';");
    expect(mainSrc.indexOf('./styles/motion-polish.css')).toBeGreaterThan(
      mainSrc.indexOf('./styles/console-lists-v5.css'),
    );
    expect(mainSrc.indexOf('./styles/workbench-polish.css')).toBeGreaterThan(
      mainSrc.indexOf('./styles/motion-polish.css'),
    );
  });

  it('零 transition: all 且不得过渡布局属性，不破坏 .ant-tooltip R16 P1 豁免', () => {
    for (const file of TARGET_FILES) {
      const css = readFileSync(join(STYLES_DIR, file), 'utf-8');
      expect(scanForbiddenTransitions(file, css), `${file} 存在禁止的 transition 声明`).toEqual([]);

      // 确认没有对 .ant-tooltip 引入 transform 过渡（R16 P1）
      const root = parse(css, { from: file });
      const tooltipTransformOffenders: string[] = [];
      root.walkRules((rule) => {
        const selectors = splitSelectors(rule.selector);
        if (!selectors.some((s) => s === '.ant-tooltip' || s.endsWith(' .ant-tooltip'))) return;
        rule.walkDecls((decl) => {
          if (/transition/i.test(decl.prop) && /\btransform\b/i.test(decl.value)) {
            tooltipTransformOffenders.push(`${file}:${rule.source?.start?.line ?? 0}`);
          }
        });
      });
      expect(tooltipTransformOffenders).toEqual([]);
    }
  });

  it('全部关键帧与过渡均包含 @media (prefers-reduced-motion: reduce) 完整降级', () => {
    for (const file of TARGET_FILES) {
      const css = readFileSync(join(STYLES_DIR, file), 'utf-8');
      const report = scanReducedMotionCoverage(file, css);
      expect(report.hasReducedMotionBlock, `${file} 缺少 @media (prefers-reduced-motion: reduce)`).toBe(true);
      expect(
        report.uncoveredAnimated,
        `${file} 以下动画选择器未在 prefers-reduced-motion 中降级`,
      ).toEqual([]);
      expect(
        report.uncoveredTransitioned,
        `${file} 以下过渡选择器未在 prefers-reduced-motion 中降级`,
      ).toEqual([]);
      expect(
        report.unusedKeyframes,
        `${file} 存在未使用的孤立 @keyframes`,
      ).toEqual([]);
    }
  });

  it('无写死仅适配亮色的不透明背景色，且全部主题视觉令牌均具备暗色对等定义', () => {
    for (const file of TARGET_FILES) {
      const css = readFileSync(join(STYLES_DIR, file), 'utf-8');
      expect(
        scanLightOnlyOpaqueBackgrounds(file, css),
        `${file} 存在写死的亮色不透明背景`,
      ).toEqual([]);

      const root = parse(css, { from: file });
      const lightVisualVars = new Set<string>();
      const darkVisualVars = new Set<string>();

      root.walkRules((rule) => {
        const sel = normalizeSelector(rule.selector);
        const isRoot = sel === ':root';
        const isDark = /data-theme=['"]?dark['"]?/i.test(sel);
        if (!isRoot && !isDark) return;
        rule.walkDecls((decl) => {
          if (!decl.prop.startsWith('--')) return;
          // 时长 / 曲线 / 阶梯属于主题无关的动效标尺，不要求暗色重复定义
          if (/^--acf-(motion|ease)-/.test(decl.prop)) return;
          if (isRoot) lightVisualVars.add(decl.prop);
          if (isDark) darkVisualVars.add(decl.prop);
        });
      });

      expect(lightVisualVars.size, `${file} 应定义主题视觉令牌`).toBeGreaterThan(5);
      const missingDark = [...lightVisualVars].filter((v) => !darkVisualVars.has(v));
      expect(missingDark, `${file} 以下视觉令牌缺少暗色主题定义`).toEqual([]);
    }
  });

  it('不越权篡改焦点环颜色或暗色主按钮对比度守卫', () => {
    for (const file of TARGET_FILES) {
      const css = readFileSync(join(STYLES_DIR, file), 'utf-8');
      expect(css).not.toMatch(/--(?:acf-)?color-focus-ring\s*:/);
      expect(css).not.toMatch(/--wb-focus\s*:/);
      expect(css).not.toMatch(/html\[data-theme=['"]dark['"]\]\s+\.ant-btn-primary[^{]*\{[^}]*background\s*:/);
    }
  });

  it('导出 .acf-motion-* 公共工具类并覆盖全站与工作台核心选择器', () => {
    const motionCss = readFileSync(join(STYLES_DIR, 'motion-polish.css'), 'utf-8');
    for (const cls of [
      '.acf-motion-enter',
      '.acf-motion-rise',
      '.acf-motion-scale-in',
      '.acf-motion-shimmer',
      '.acf-motion-breathe',
      '.acf-motion-card-lift',
      '.acf-motion-press',
      '.acf-motion-focus-ring',
      '.acf-motion-glass',
    ]) {
      expect(motionCss, `motion-polish.css 缺少工具类 ${cls}`).toContain(cls);
    }

    const wbCss = readFileSync(join(STYLES_DIR, 'workbench-polish.css'), 'utf-8');
    for (const hook of [
      '.cxwb-timeline .cxwb-msg',
      '.cxwb-timeline .cxwb-msg-fold',
      "workbench-live-draft-reasoning",
      '.cxwb-approval.is-pending',
      '.acf-wb-tab-strip',
      "workbench-selection-quote",
      '.acf-motion-wb-thinking',
    ]) {
      expect(wbCss, `workbench-polish.css 缺少工作台目标选择器 ${hook}`).toContain(hook);
    }
  });

  it('反证自检：恶意 transition: all / 缺 reduced-motion / 写死白底必须判红', () => {
    expect(
      scanForbiddenTransitions('bad.css', '.x { transition: all 180ms ease; }'),
    ).toHaveLength(1);
    expect(
      scanForbiddenTransitions('bad.css', '.x { transition-property: left, opacity; transition-duration: 180ms; }'),
    ).toHaveLength(1);
    expect(
      scanForbiddenTransitions('good.css', '.x { transition: transform 180ms ease, opacity 180ms ease; }'),
    ).toEqual([]);

    const missingReduced = scanReducedMotionCoverage(
      'bad.css',
      '@keyframes k { from { opacity: 0; } to { opacity: 1; } } .a { animation: k 200ms ease; }',
    );
    expect(missingReduced.hasReducedMotionBlock).toBe(false);
    expect(missingReduced.uncoveredAnimated).toEqual(['.a']);

    expect(
      scanLightOnlyOpaqueBackgrounds('bad.css', '.card { background: #ffffff; }'),
    ).toHaveLength(1);
    expect(
      scanLightOnlyOpaqueBackgrounds('bad.css', '.card { background-color: white; }'),
    ).toHaveLength(1);
    expect(
      scanLightOnlyOpaqueBackgrounds('bad.css', '.card { background: rgb(248, 250, 252); }'),
    ).toHaveLength(1);
    expect(
      scanLightOnlyOpaqueBackgrounds('good.css', '.card { background: var(--acf-color-surface); }'),
    ).toEqual([]);
  });
});
