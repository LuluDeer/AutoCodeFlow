#!/usr/bin/env node
/**
 * executor-desktop 状态色对比度守卫（contrast-check.mjs）
 *
 * 从 globals.css 解析明暗主题的语义 token，按 WCAG 2.x 相对亮度公式计算对比度，
 * 断言所有约定组合达到 AA（≥ 4.5:1）：
 *   ① 浅色 / 暗色主题的 --success / --warning / --danger 状态文字，在
 *      --bg-surface / --surface-card / --bg-elevated 及各自 --*-soft 叠加底色上；
 *   ② 明暗主题的实色状态面前景 --on-success / --on-warning / --on-danger
 *      分别对 --success / --warning / --danger。
 *
 * 用法（包根由脚本自身位置推出，不依赖 cwd）：
 *   node apps/executor-desktop/scripts/contrast-check.mjs
 *   node apps/executor-desktop/scripts/contrast-check.mjs --selftest
 *   node apps/executor-desktop/scripts/contrast-check.mjs --json
 *   node apps/executor-desktop/scripts/contrast-check.mjs --root <dir>
 *
 * 退出码：0 = 全部通过 / 自检全过；1 = 对比度不足、token 缺失或自检失败。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/script-entry.mjs';

export const SCRIPT_PATH = fileURLToPath(import.meta.url);
export const PACKAGE_ROOT = resolve(dirname(SCRIPT_PATH), '..');
export const GLOBALS_CSS_REL = 'src/renderer/styles/globals.css';

/** WCAG 2.x AA 普通文本最小对比度。 */
export const AA_NORMAL = 4.5;

export const THEMES = [
  { key: 'light', selector: /(?:^|\n)\s*:root\s*\{/ },
  { key: 'dark', selector: /(?:^|\n)\s*\[data-theme\s*=\s*["']dark["']\]\s*\{/ },
];

export const STATUS_TONES = ['success', 'warning', 'danger'];

/** 状态文字实际出现的主表面（含各自 soft 叠加）。 */
export const TEXT_SURFACE_TOKENS = ['--bg-surface', '--surface-card', '--bg-elevated'];

export function blankCssComments(text) {
  return String(text).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/** 提取指定 CSS 块（支持单层 `{ ... }`）内部文本；注释先置空。 */
export function extractCssBlock(cssText, headerRegex) {
  const blank = blankCssComments(cssText);
  const m = blank.match(headerRegex);
  if (!m || m.index === undefined) return null;
  const openBrace = blank.indexOf('{', m.index + m[0].length - 1);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < blank.length; i += 1) {
    const ch = blank[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return blank.slice(openBrace + 1, i);
    }
  }
  return null;
}

export function parseDeclarations(blockText) {
  const tokens = new Map();
  if (!blockText) return tokens;
  for (const m of blockText.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens.set(m[1], m[2].trim());
  }
  return tokens;
}

/** 解析 #rgb / #rrggbb / rgb() / rgba()；不支持的颜色直接抛错。 */
export function parseCssColor(value) {
  const text = String(value).trim();
  const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const raw = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return {
      r: Number.parseInt(raw.slice(0, 2), 16),
      g: Number.parseInt(raw.slice(2, 4), 16),
      b: Number.parseInt(raw.slice(4, 6), 16),
      a: 1,
    };
  }
  const fn = text.match(
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i,
  );
  if (fn) {
    return {
      r: Number(fn[1]),
      g: Number(fn[2]),
      b: Number(fn[3]),
      a: fn[4] === undefined ? 1 : Number(fn[4]),
    };
  }
  throw new Error(`不支持的 CSS 颜色值: ${value}`);
}

/** 半透明前景色叠加在不透明底色上。 */
export function compositeOver(fg, bg) {
  const a = fg.a ?? 1;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function linearChannel(channel) {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color) {
  return (
    0.2126 * linearChannel(color.r) +
    0.7152 * linearChannel(color.g) +
    0.0722 * linearChannel(color.b)
  );
}

export function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function formatRatio(ratio) {
  return `${ratio.toFixed(2)}:1`;
}

export function describePair(pair) {
  return `${pair.theme} ${pair.fgToken} on ${pair.bgLabel} = ${formatRatio(pair.ratio)}`;
}

/**
 * 判据本体：从 CSS 文本解析 token 并计算全部约定组合。
 * 返回 { ok, pairs, issues, minPair }。
 */
export function checkContrastCss(cssText) {
  const issues = [];
  const pairs = [];

  for (const theme of THEMES) {
    const block = extractCssBlock(cssText, theme.selector);
    if (!block) {
      issues.push(`缺少 ${theme.key} 主题 token 块`);
      continue;
    }
    const tokens = parseDeclarations(block);
    const required = [
      ...TEXT_SURFACE_TOKENS,
      ...STATUS_TONES.flatMap((tone) => [`--${tone}`, `--${tone}-soft`, `--on-${tone}`]),
    ];
    const missing = required.filter((token) => !tokens.has(token));
    if (missing.length > 0) {
      for (const token of missing) issues.push(`${theme.key} 主题缺少 ${token}`);
      continue;
    }

    const colors = new Map();
    let invalid = false;
    for (const token of required) {
      try {
        colors.set(token, parseCssColor(tokens.get(token)));
      } catch (error) {
        issues.push(`${theme.key} ${token} 解析失败（${tokens.get(token)}）: ${error.message}`);
        invalid = true;
      }
    }
    if (invalid) continue;

    for (const tone of STATUS_TONES) {
      const fgToken = `--${tone}`;
      const onToken = `--on-${tone}`;
      const softToken = `--${tone}-soft`;
      const fgColor = colors.get(fgToken);

      pairs.push({
        theme: theme.key,
        tone,
        kind: 'solid',
        fgToken: onToken,
        bgToken: fgToken,
        bgLabel: fgToken,
        ratio: contrastRatio(colors.get(onToken), colors.get(fgToken)),
      });

      for (const surfaceToken of TEXT_SURFACE_TOKENS) {
        const surfaceColor = colors.get(surfaceToken);
        pairs.push({
          theme: theme.key,
          tone,
          kind: 'text',
          fgToken,
          bgToken: surfaceToken,
          bgLabel: surfaceToken,
          ratio: contrastRatio(fgColor, surfaceColor),
        });
        pairs.push({
          theme: theme.key,
          tone,
          kind: 'soft',
          fgToken,
          bgToken: softToken,
          bgLabel: `${softToken} over ${surfaceToken}`,
          ratio: contrastRatio(fgColor, compositeOver(colors.get(softToken), surfaceColor)),
        });
      }
    }
  }

  const failing = pairs.filter((pair) => pair.ratio < AA_NORMAL);
  for (const pair of failing) {
    issues.push(`${describePair(pair)} < AA ${formatRatio(AA_NORMAL)}`);
  }

  let minPair = null;
  for (const pair of pairs) {
    if (!minPair || pair.ratio < minPair.ratio) minPair = pair;
  }

  return {
    ok: issues.length === 0 && pairs.length > 0,
    pairs,
    issues,
    minPair,
  };
}

export function checkContrast(root = PACKAGE_ROOT) {
  const cssPath = join(resolve(root), GLOBALS_CSS_REL);
  if (!existsSync(cssPath)) {
    return { ok: false, pairs: [], issues: [`${GLOBALS_CSS_REL} 不存在`], minPair: null };
  }
  return checkContrastCss(readFileSync(cssPath, 'utf8'));
}

export function formatReport(result) {
  const lines = [];
  const head = result.ok ? '✔ contrast-check 通过' : '✘ contrast-check 未通过';
  const min = result.minPair
    ? `，最小 ${formatRatio(result.minPair.ratio)}（${describePair(result.minPair)}）`
    : '';
  lines.push(`${head}：${result.pairs.length} 组对比，AA 阈值 ${formatRatio(AA_NORMAL)}${min}`);
  for (const theme of ['light', 'dark']) {
    const surfacePairs = STATUS_TONES.map((tone) =>
      result.pairs.find(
        (p) => p.theme === theme && p.tone === tone && p.kind === 'text' && p.bgToken === '--bg-surface',
      ),
    );
    const solidPairs = STATUS_TONES.map((tone) =>
      result.pairs.find((p) => p.theme === theme && p.tone === tone && p.kind === 'solid'),
    );
    if (surfacePairs.every(Boolean)) {
      lines.push(
        `  ${theme} 状态文字 on --bg-surface：` +
          surfacePairs.map((p) => `${p.fgToken} ${formatRatio(p.ratio)}`).join('，'),
      );
    }
    if (solidPairs.every(Boolean)) {
      lines.push(
        `  ${theme} 实色状态面：` +
          solidPairs.map((p) => `${p.fgToken} on ${p.bgLabel} ${formatRatio(p.ratio)}`).join('，'),
      );
    }
    const softPairs = result.pairs.filter((p) => p.theme === theme && p.kind === 'soft');
    if (softPairs.length > 0) {
      const softMin = softPairs.reduce((a, b) => (a.ratio <= b.ratio ? a : b));
      lines.push(`  ${theme} soft 底色最小：${formatRatio(softMin.ratio)}（${describePair(softMin)}）`);
    }
  }
  if (!result.ok) {
    for (const issue of result.issues) lines.push(`  [未通过] ${issue}`);
  }
  return lines.join('\n');
}

export function runSelftest() {
  let groups = 0;
  const group = (fn) => {
    fn();
    groups += 1;
  };

  group(() => {
    const white = parseCssColor('#ffffff');
    const black = parseCssColor('#000000');
    assert.equal(relativeLuminance(white), 1);
    assert.equal(relativeLuminance(black), 0);
    assert.ok(Math.abs(contrastRatio(black, white) - 21) < 1e-9);
    assert.ok(Math.abs(contrastRatio(white, black) - 21) < 1e-9);
    assert.ok(Math.abs(contrastRatio(white, white) - 1) < 1e-9);
  });

  group(() => {
    assert.equal(parseCssColor('#fff').r, 255);
    const rgba = parseCssColor('rgba(5, 150, 105, 0.09)');
    assert.equal(rgba.a, 0.09);
    const over = compositeOver(rgba, parseCssColor('#ffffff'));
    assert.equal(over.a, 1);
    assert.ok(Math.abs(over.r - (5 * 0.09 + 255 * 0.91)) < 1e-9);
    assert.ok(Math.abs(over.g - (150 * 0.09 + 255 * 0.91)) < 1e-9);
    assert.ok(Math.abs(over.b - (105 * 0.09 + 255 * 0.91)) < 1e-9);
  });

  group(() => {
    // 审计原值：浅色 --success 在白底只有 ~3.77:1，必须被 AA 判红。
    const low = contrastRatio(parseCssColor('#059669'), parseCssColor('#ffffff'));
    assert.ok(low < AA_NORMAL && low > 3.7 && low < 3.8, `unexpected #059669 ratio: ${low}`);
    // 暗色实色状态面使用深色前景后的目标值。
    const darkOn = contrastRatio(parseCssColor('#111114'), parseCssColor('#34d399'));
    assert.ok(darkOn > 9.5 && darkOn < 10, `unexpected #111114 on #34d399 ratio: ${darkOn}`);
  });

  const css = readFileSync(join(PACKAGE_ROOT, GLOBALS_CSS_REL), 'utf8');

  group(() => {
    const res = checkContrastCss(css);
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    assert.equal(res.pairs.length, 42);
    assert.ok(res.minPair && res.minPair.ratio >= AA_NORMAL);
    assert.ok(res.pairs.every((pair) => pair.ratio >= AA_NORMAL));
  });

  group(() => {
    const broken = css.replace('--success: #065f46;', '--success: #059669;');
    assert.notEqual(broken, css);
    const res = checkContrastCss(broken);
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((issue) => issue.includes('--success')));
  });

  group(() => {
    const broken = css.replace('--on-danger: #111114;', '--on-danger: #ffffff;');
    assert.notEqual(broken, css);
    const res = checkContrastCss(broken);
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((issue) => issue.includes('--on-danger')));
  });

  group(() => {
    const broken = css.replace('--warning-soft: rgba(217, 119, 6, 0.1);', '--warning-soft: rgba(217, 119, 6, 0.5);');
    assert.notEqual(broken, css);
    const res = checkContrastCss(broken);
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((issue) => issue.includes('--warning-soft')));
  });

  group(() => {
    const broken = css.replace('--on-warning: #111114;', '');
    const res = checkContrastCss(broken);
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((issue) => issue.includes('缺少 --on-warning')));
  });

  console.log(`contrast-check selftest: all ${groups} assertion groups passed`);
}

if (isMainEntry(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) {
    runSelftest();
    process.exit(0);
  }
  const rootIdx = args.indexOf('--root');
  const rootArg = rootIdx >= 0 ? args[rootIdx + 1] : PACKAGE_ROOT;
  const res = checkContrast(rootArg);
  if (args.includes('--json')) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(formatReport(res));
  }
  process.exit(res.ok ? 0 : 1);
}
