#!/usr/bin/env node
/**
 * executor-desktop 客户端 UI 设计系统守卫（ui-design-system-guard.mjs）
 *
 * 守护统一设计系统（Tailwind v4 + Radix UI + lucide-react）的单源不变量：
 *   ① globals.css 单源令牌：
 *      - `src/renderer/styles/globals.css` 存在且 `@import "tailwindcss";`
 *      - `:root` 与 `[data-theme="dark"]` 均定义必需语义令牌（--bg-app / --bg-surface / --fg-primary / --accent 等）
 *      - `@theme inline` 将语义令牌映射到 Tailwind 主题变量（--color-app / --color-surface / --color-fg-primary / --color-accent 等）
 *   ② 零 AntD 残留：`src/renderer/**\/*.{ts,tsx}` 不得出现 `antd`、`@ant-design/x` 或 `@ant-design/icons` 导入。
 *   ③ 零旧层 CSS 文件：禁止 `styles/{tokens,base,components,pages,local-workbench,acf-console}.css` 回流。
 *   ④ `src/renderer/ui/` 分层边界：
 *      - 相对 import 解析后必须仍在 `src/renderer/ui/` 内
 *      - 非相对 import 只允许白名单包：`react`、`radix-ui`、`class-variance-authority`、`clsx`、`tailwind-merge`、`lucide-react`
 *   ⑤ 状态色对比度：globals.css 的明暗语义 token 经 contrast-check 计算全部 ≥ AA 4.5:1
 *   ⑥ 控件高度：可交互元素（button/input/select/textarea/summary 或 role=button/tab）
 *      出现裸 h-6 / h-7 / min-h-6 / min-h-7 等 rem 高度工具类时，必须同时带
 *      `min-h-[...]` 或 `--control-h-*` 的绝对 px 下限；否则判红。
 *      豁免只在元素上一行或同一行写 `// ui-guard: height-ok`（默认不放宽）。
 *
 * 用法（包根由脚本自身位置推出，不依赖 cwd）：
 *   node apps/executor-desktop/scripts/ui-design-system-guard.mjs
 *   node apps/executor-desktop/scripts/ui-design-system-guard.mjs --selftest
 *   node apps/executor-desktop/scripts/ui-design-system-guard.mjs --json
 *   node apps/executor-desktop/scripts/ui-design-system-guard.mjs --root <dir>
 *
 * 退出码：0 = 全部通过 / 自检全过；1 = 判据红、结构红或自检失败。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isMainEntry } from '../../../scripts/lib/script-entry.mjs';
import { checkContrast } from './contrast-check.mjs';

export const SCRIPT_PATH = fileURLToPath(import.meta.url);
export const PACKAGE_ROOT = resolve(dirname(SCRIPT_PATH), '..');

export const UI_DIR_REL = 'src/renderer/ui';
export const STYLES_DIR_REL = 'src/renderer/styles';
export const RENDERER_DIR_REL = 'src/renderer';
export const GLOBALS_CSS_REL = 'src/renderer/styles/globals.css';

export const REQUIRED_SEMANTIC_TOKENS = [
  '--bg-app',
  '--bg-surface',
  '--bg-elevated',
  '--bg-subtle',
  '--bg-muted',
  '--surface-sidebar',
  '--surface-header',
  '--surface-panel',
  '--surface-card',
  '--surface-card-selected',
  '--surface-popover',
  '--surface-menu',
  '--surface-menu-hover',
  '--surface-input',
  '--surface-input-focused',
  '--border-subtle',
  '--border-default',
  '--border-strong',
  '--fg-primary',
  '--fg-secondary',
  '--fg-muted',
  '--fg-subtle',
  '--accent',
  '--accent-hover',
  '--accent-soft',
  '--accent-fg',
  '--success',
  '--success-soft',
  '--warning',
  '--warning-soft',
  '--danger',
  '--danger-soft',
  '--info',
  '--on-success',
  '--on-warning',
  '--on-danger',
];

export const REQUIRED_ROOT_TOKENS = [
  '--ui-font-size',
  '--control-h-xs',
  '--control-h-sm',
  '--control-h-md',
  '--control-h-lg',
  '--control-h-icon',
];

export const REQUIRED_THEME_INLINE_MAPPINGS = [
  '--color-app',
  '--color-surface',
  '--color-elevated',
  '--color-subtle',
  '--color-muted',
  '--color-sidebar',
  '--color-header',
  '--color-panel',
  '--color-card',
  '--color-card-selected',
  '--color-popover',
  '--color-menu',
  '--color-menu-hover',
  '--color-input',
  '--color-input-focused',
  '--color-border-subtle',
  '--color-border-default',
  '--color-border-strong',
  '--color-fg-primary',
  '--color-fg-secondary',
  '--color-fg-muted',
  '--color-fg-subtle',
  '--color-accent',
  '--color-accent-hover',
  '--color-accent-soft',
  '--color-accent-fg',
  '--color-success',
  '--color-warning',
  '--color-danger',
  '--color-info',
  '--color-on-success',
  '--color-on-warning',
  '--color-on-danger',
  '--control-size-xs',
  '--control-size-sm',
  '--control-size-md',
  '--control-size-lg',
  '--control-size-icon',
];

/**
 * 原生可交互元素 + 原生展开控件 summary。
 * 组件（<Button>/<Input>）不在此列：它们的高度由 ui/primitives.tsx 的 token 统一兜底。
 */
export const INTERACTIVE_CONTROL_TAGS = new Set(['button', 'input', 'select', 'textarea', 'summary']);

/** 需要下限兜底的 rem 高度工具类：h-6=24 意图、h-7=28 意图（含 min-h-6/7）。 */
export const BARE_CONTROL_HEIGHT_RE = /\b(?:min-h|h)-(?:6|7)\b/g;
export const CONTROL_HEIGHT_FALLBACK_RE = /min-h-\[|--control-h-/;
export const CONTROL_HEIGHT_EXEMPT_RE = /ui-guard:\s*height-ok/;

export const FORBIDDEN_LEGACY_CSS_FILES = [
  'src/renderer/styles/tokens.css',
  'src/renderer/styles/base.css',
  'src/renderer/styles/components.css',
  'src/renderer/styles/pages.css',
  'src/renderer/styles/local-workbench.css',
  'src/renderer/styles/acf-console.css',
];

export const FORBIDDEN_ANTD_PACKAGES = new Set([
  'antd',
  '@ant-design/x',
  '@ant-design/icons',
]);

export const ALLOWED_UI_EXTERNAL = new Set([
  'react',
  'radix-ui',
  'class-variance-authority',
  'clsx',
  'tailwind-merge',
  'lucide-react',
]);

export const STRUCTURE_FLOORS = {
  uiSourceFiles: 4,
  rendererCodeFiles: 10,
};

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-selftest',
  'coverage',
  '.git',
  '__tests__',
  '__fixtures__',
  'test-fixtures',
]);
const TS_CODE_RE = /\.(ts|tsx)$/;

function toPosix(p) {
  return p.split(sep).join('/');
}

function walkFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...walkFiles(p));
    } else if (entry.isFile()) {
      out.push(p);
    }
  }
  return out.sort();
}

export function blankCssComments(text) {
  return String(text).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/** 提取指定 CSS 块（支持简单单层 `{ ... }`）内部文本。 */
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

export function extractDeclaredCustomProps(blockText) {
  const declared = new Set();
  if (!blockText) return declared;
  for (const m of blockText.matchAll(/^[ \t]*(--[a-z0-9-]+)[ \t]*:/gm)) {
    declared.add(m[1]);
  }
  return declared;
}

/** 抽静态 import / export-from / 动态 import / require 的模块说明符。 */
export function extractImportSpecifiers(source) {
  const found = [];
  const lines = String(source).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(?:import|export)\b/.test(line)) {
      let block = line;
      let j = i;
      while (!/['"]/.test(block) && j + 1 < lines.length && j - i < 30) {
        j += 1;
        block += '\n' + lines[j];
      }
      const m =
        block.match(/\bfrom\s*['"]([^'"]+)['"]/) ||
        block.match(/^[ \t]*(?:import|export)\s*(?:type\s*)?['"]([^'"]+)['"]/);
      if (m) found.push({ spec: m[1], line: i + 1 });
    }
    for (const m of line.matchAll(/(?:^|[^\w$])import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      found.push({ spec: m[1], line: i + 1 });
    }
    for (const m of line.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      found.push({ spec: m[1], line: i + 1 });
    }
  }
  return found;
}

function packageNameOf(spec) {
  if (spec.startsWith('@')) return spec.split('/').slice(0, 2).join('/');
  return spec.split('/')[0];
}

export function isAllowedUiExternal(spec) {
  const name = packageNameOf(spec);
  if (ALLOWED_UI_EXTERNAL.has(name)) return true;
  return [...ALLOWED_UI_EXTERNAL].some((p) => spec === p || spec.startsWith(p + '/'));
}

export function isForbiddenAntdSpec(spec) {
  const name = packageNameOf(spec);
  return FORBIDDEN_ANTD_PACKAGES.has(name);
}

/** 收集 JSX 元素 className / class 属性里的字符串字面量（含 cn(...) 内的字符串）。 */
function collectJsxClassStringNodes(node, sourceFile) {
  const strings = [];
  const visit = (child) => {
    if (ts.isStringLiteral(child) || ts.isNoSubstitutionTemplateLiteral(child)) {
      strings.push(child);
      return;
    }
    ts.forEachChild(child, visit);
  };
  for (const prop of node.attributes.properties) {
    if (!ts.isJsxAttribute(prop)) continue;
    const propName = prop.name.getText(sourceFile);
    if (propName !== 'className' && propName !== 'class') continue;
    if (prop.initializer) visit(prop.initializer);
  }
  return strings;
}

/** role="button" / role="tab" 的原生 DOM 元素也算可交互控件。 */
function jsxHasInteractiveRole(node, sourceFile) {
  for (const prop of node.attributes.properties) {
    if (!ts.isJsxAttribute(prop) || prop.name.getText(sourceFile) !== 'role' || !prop.initializer) continue;
    const init = prop.initializer;
    if (ts.isStringLiteral(init) && (init.text === 'button' || init.text === 'tab')) return true;
    if (
      ts.isJsxExpression(init) &&
      init.expression &&
      ts.isStringLiteral(init.expression) &&
      (init.expression.text === 'button' || init.expression.text === 'tab')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * ⑥ 控件高度下限：原生可交互元素不得只写 h-6/h-7/min-h-6/min-h-7 这类 rem 高度。
 * 这些工具类会跟着 html 的 13px 根字号缩水（h-6=19.5px、h-7=22.75px），
 * 必须叠加 min-h-[var(--control-h-*)] 或任意 min-h-[...] 绝对下限。
 *
 * 豁免：元素起始行或上一行写 `// ui-guard: height-ok`（默认不放宽）。
 */
export function checkBareControlHeights(root, files) {
  const violations = [];
  const rootAbs = resolve(root);
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const lines = source.split('\n');
    const visit = (node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tagName = node.tagName.getText(sourceFile);
        const isNativeTag = /^[a-z]/.test(tagName);
        if (isNativeTag && (INTERACTIVE_CONTROL_TAGS.has(tagName) || jsxHasInteractiveRole(node, sourceFile))) {
          const tagText = node.getText(sourceFile);
          const heightTokens = [
            ...new Set(
              collectJsxClassStringNodes(node, sourceFile).flatMap((str) =>
                [...str.text.matchAll(BARE_CONTROL_HEIGHT_RE)].map((m) => m[0]),
              ),
            ),
          ];
          if (heightTokens.length > 0 && !CONTROL_HEIGHT_FALLBACK_RE.test(tagText)) {
            const lineIndex = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
            const exempt =
              CONTROL_HEIGHT_EXEMPT_RE.test(lines[lineIndex] ?? '') ||
              CONTROL_HEIGHT_EXEMPT_RE.test(lines[lineIndex - 1] ?? '');
            if (!exempt) {
              const rel = toPosix(relative(rootAbs, file));
              violations.push(
                `${rel}:${lineIndex + 1} <${tagName}> 裸高度 ${heightTokens.join('/')} 无 min-h-[...] 或 --control-h-* 下限`,
              );
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return { ok: violations.length === 0, violations, scanned: files.length };
}

/**
 * 判据本体。返回 { ok, root, structureErrors, checks }。
 */
export function check(root = PACKAGE_ROOT) {
  const rootAbs = resolve(root);
  const uiDir = join(rootAbs, UI_DIR_REL);
  const rendererDir = join(rootAbs, RENDERER_DIR_REL);
  const globalsCssPath = join(rootAbs, GLOBALS_CSS_REL);
  const contrastResult = checkContrast(rootAbs);

  const uiCodeFiles = walkFiles(uiDir).filter((f) => TS_CODE_RE.test(f));
  const rendererCodeFiles = walkFiles(rendererDir).filter((f) => TS_CODE_RE.test(f));

  const structureErrors = [];
  if (!existsSync(uiDir) || !statSync(uiDir).isDirectory()) {
    structureErrors.push('结构错误：src/renderer/ui 目录不存在');
  } else if (uiCodeFiles.length < STRUCTURE_FLOORS.uiSourceFiles) {
    structureErrors.push(
      `结构错误：src/renderer/ui 源文件只有 ${uiCodeFiles.length} 个 < 下界 ${STRUCTURE_FLOORS.uiSourceFiles}`,
    );
  }
  if (!existsSync(rendererDir) || !statSync(rendererDir).isDirectory()) {
    structureErrors.push('结构错误：src/renderer 目录不存在');
  } else if (rendererCodeFiles.length < STRUCTURE_FLOORS.rendererCodeFiles) {
    structureErrors.push(
      `结构错误：src/renderer 源文件只有 ${rendererCodeFiles.length} 个 < 下界 ${STRUCTURE_FLOORS.rendererCodeFiles}`,
    );
  }
  if (!existsSync(globalsCssPath)) {
    structureErrors.push(`结构错误：${GLOBALS_CSS_REL} 不存在`);
  }

  // ① globals.css 令牌与 Tailwind v4 契约
  const globalsIssues = [];
  if (existsSync(globalsCssPath)) {
    const css = readFileSync(globalsCssPath, 'utf8');
    const blank = blankCssComments(css);
    if (!/@import\s+["']tailwindcss["']\s*;/.test(blank)) {
      globalsIssues.push(`${GLOBALS_CSS_REL} 缺少 @import "tailwindcss";`);
    }

    const rootBlock = extractCssBlock(css, /(?:^|\n)\s*:root\s*\{/);
    if (!rootBlock) {
      globalsIssues.push(`${GLOBALS_CSS_REL} 缺少 :root { ... } 语义令牌块`);
    } else {
      const rootProps = extractDeclaredCustomProps(rootBlock);
      const missingRoot = [...REQUIRED_SEMANTIC_TOKENS, ...REQUIRED_ROOT_TOKENS].filter((t) => !rootProps.has(t));
      if (missingRoot.length > 0) {
        globalsIssues.push(`:root 缺少必需语义令牌: ${missingRoot.join(', ')}`);
      }
    }

    const darkBlock = extractCssBlock(css, /(?:^|\n)\s*\[data-theme\s*=\s*["']dark["']\]\s*\{/);
    if (!darkBlock) {
      globalsIssues.push(`${GLOBALS_CSS_REL} 缺少 [data-theme="dark"] { ... } 暗色令牌块`);
    } else {
      const darkProps = extractDeclaredCustomProps(darkBlock);
      const missingDark = REQUIRED_SEMANTIC_TOKENS.filter((t) => !darkProps.has(t));
      if (missingDark.length > 0) {
        globalsIssues.push(`[data-theme="dark"] 缺少必需语义令牌: ${missingDark.join(', ')}`);
      }
    }

    const themeInlineBlock = extractCssBlock(css, /(?:^|\n)\s*@theme\s+inline\s*\{/);
    if (!themeInlineBlock) {
      globalsIssues.push(`${GLOBALS_CSS_REL} 缺少 @theme inline { ... } 主题映射块`);
    } else {
      const mappedProps = extractDeclaredCustomProps(themeInlineBlock);
      const missingMapped = REQUIRED_THEME_INLINE_MAPPINGS.filter((t) => !mappedProps.has(t));
      if (missingMapped.length > 0) {
        globalsIssues.push(`@theme inline 缺少必需主题映射: ${missingMapped.join(', ')}`);
      }
    }
  }

  // ② 零 antd / @ant-design/x / @ant-design/icons 导入
  const antdImports = [];
  for (const file of rendererCodeFiles) {
    const text = readFileSync(file, 'utf8');
    for (const { spec, line } of extractImportSpecifiers(text)) {
      if (isForbiddenAntdSpec(spec)) {
        antdImports.push(`${toPosix(relative(rootAbs, file))}:${line} -> ${spec}`);
      }
    }
  }

  // ③ 零旧层 CSS 文件
  const legacyCssPresent = FORBIDDEN_LEGACY_CSS_FILES.filter((rel) => existsSync(join(rootAbs, rel)));

  // ⑥ 控件高度下限（放在 ④ 前，保证违规报告顺序稳定）
  const bareControlHeights = checkBareControlHeights(rootAbs, rendererCodeFiles);

  // ④ src/renderer/ui/ 分层边界
  const uiBoundaryViolations = [];
  for (const file of uiCodeFiles) {
    const text = readFileSync(file, 'utf8');
    const relFile = toPosix(relative(rootAbs, file));
    for (const { spec, line } of extractImportSpecifiers(text)) {
      if (spec.startsWith('.')) {
        const target = resolve(dirname(file), spec);
        const relToUi = relative(uiDir, target);
        if (relToUi.startsWith('..') || isAbsolute(relToUi)) {
          uiBoundaryViolations.push(`${relFile}:${line} 越界相对导入 "${spec}"`);
        }
      } else if (!isAllowedUiExternal(spec)) {
        uiBoundaryViolations.push(`${relFile}:${line} 禁止的外部依赖 "${spec}"`);
      }
    }
  }

  const checks = {
    globalsTokens: { ok: globalsIssues.length === 0, issues: globalsIssues },
    zeroAntdImports: { ok: antdImports.length === 0, violations: antdImports },
    zeroLegacyCss: { ok: legacyCssPresent.length === 0, files: legacyCssPresent },
    zeroBareControlHeights: bareControlHeights,
    uiLayerBoundary: { ok: uiBoundaryViolations.length === 0, violations: uiBoundaryViolations },
    contrastTokens: {
      ok: contrastResult.ok,
      issues: contrastResult.issues,
      pairsChecked: contrastResult.pairs.length,
      minRatio: contrastResult.minPair ? Number(contrastResult.minPair.ratio.toFixed(2)) : null,
    },
  };

  const ok =
    structureErrors.length === 0 &&
    Object.values(checks).every((c) => c.ok);

  return {
    ok,
    root: rootAbs,
    scanned: {
      uiCodeFiles: uiCodeFiles.length,
      rendererCodeFiles: rendererCodeFiles.length,
    },
    structureErrors,
    checks,
  };
}

const FIXTURE_THEME_TOKENS = {
  light: {
    '--bg-surface': '#ffffff',
    '--surface-card': '#f8f9fb',
    '--bg-elevated': '#ffffff',
    '--success': '#065f46',
    '--success-soft': 'rgba(5, 150, 105, 0.09)',
    '--warning': '#92400e',
    '--warning-soft': 'rgba(217, 119, 6, 0.1)',
    '--danger': '#b91c1c',
    '--danger-soft': 'rgba(220, 38, 38, 0.09)',
    '--on-success': '#ffffff',
    '--on-warning': '#ffffff',
    '--on-danger': '#ffffff',
  },
  dark: {
    '--bg-surface': '#16181d',
    '--surface-card': '#1d2027',
    '--bg-elevated': '#1e2128',
    '--success': '#34d399',
    '--success-soft': 'rgba(52, 211, 153, 0.13)',
    '--warning': '#fbbf24',
    '--warning-soft': 'rgba(251, 191, 36, 0.13)',
    '--danger': '#f87171',
    '--danger-soft': 'rgba(248, 113, 113, 0.13)',
    '--on-success': '#111114',
    '--on-warning': '#111114',
    '--on-danger': '#111114',
  },
};

function makeFixtureRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'acf-ui-guard-'));
  const uiDir = join(dir, UI_DIR_REL);
  const stylesDir = join(dir, STYLES_DIR_REL);
  const pagesDir = join(dir, RENDERER_DIR_REL, 'pages');
  mkdirSync(uiDir, { recursive: true });
  mkdirSync(stylesDir, { recursive: true });
  mkdirSync(pagesDir, { recursive: true });

  const tokenLinesFor = (theme) =>
    REQUIRED_SEMANTIC_TOKENS.map((t) => `  ${t}: ${FIXTURE_THEME_TOKENS[theme][t] ?? '#111111'};`).join('\n');
  const rootExtraLines = REQUIRED_ROOT_TOKENS.map((t) => `  ${t}: 14px;`).join('\n');
  const mapLines = REQUIRED_THEME_INLINE_MAPPINGS.map((t) => `  ${t}: var(--bg-app);`).join('\n');
  writeFileSync(
    join(dir, GLOBALS_CSS_REL),
    `@import "tailwindcss";\n:root {\n${tokenLinesFor('light')}\n${rootExtraLines}\n}\n[data-theme="dark"] {\n${tokenLinesFor('dark')}\n}\n@theme inline {\n${mapLines}\n}\n`,
    'utf8',
  );

  writeFileSync(join(uiDir, 'cn.ts'), `import { clsx } from 'clsx';\nimport { twMerge } from 'tailwind-merge';\nexport const cn = (...a: string[]) => twMerge(clsx(a));\n`);
  writeFileSync(join(uiDir, 'primitives.tsx'), `import React from 'react';\nimport { cva } from 'class-variance-authority';\nimport { Slot } from 'radix-ui';\nimport { Loader2 } from 'lucide-react';\nimport { cn } from './cn';\nexport { React, cva, Slot, Loader2, cn };\n`);
  writeFileSync(join(uiDir, 'overlays.tsx'), `import React from 'react';\nimport { Dialog } from 'radix-ui';\nimport { X } from 'lucide-react';\nimport { cn } from './cn';\nexport { React, Dialog, X, cn };\n`);
  writeFileSync(join(uiDir, 'index.ts'), `export * from './cn';\nexport * from './primitives';\nexport * from './overlays';\n`);

  for (let i = 0; i < 6; i += 1) {
    writeFileSync(join(pagesDir, `Page${i}.tsx`), `import React from 'react';\nimport { cn } from '../ui';\nexport default () => cn('p-2');\n`);
  }
  return dir;
}

export function runSelftest() {
  // 1. 干净 fixture 必须全绿
  {
    const dir = makeFixtureRoot();
    try {
      const res = check(dir);
      assert.equal(res.ok, true, `干净 fixture 应通过，实际: ${JSON.stringify(res)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 2. globals.css 缺令牌 / 缺工作台表面令牌 / 缺 --ui-font-size / 缺 @import "tailwindcss" / 缺 @theme inline 必须判红
  {
    const dir = makeFixtureRoot();
    try {
      const p = join(dir, GLOBALS_CSS_REL);
      const orig = readFileSync(p, 'utf8');
      writeFileSync(
        p,
        orig
          .replace('@import "tailwindcss";', '')
          .replace('--accent: #111111;', '')
          .replace('--surface-sidebar: #111111;', '')
          .replace('--ui-font-size: 14px;', '')
          .replace('--color-sidebar: var(--bg-app);', ''),
        'utf8',
      );
      const res = check(dir);
      assert.equal(res.ok, false);
      assert.equal(res.checks.globalsTokens.ok, false);
      assert.ok(res.checks.globalsTokens.issues.some((s) => s.includes('tailwindcss')));
      assert.ok(res.checks.globalsTokens.issues.some((s) => s.includes('--accent')));
      assert.ok(res.checks.globalsTokens.issues.some((s) => s.includes('--surface-sidebar')));
      assert.ok(res.checks.globalsTokens.issues.some((s) => s.includes('--ui-font-size')));
      assert.ok(res.checks.globalsTokens.issues.some((s) => s.includes('--color-sidebar')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 3. 任意 renderer 文件引入 antd 或 @ant-design/x 必须判红
  {
    const dir = makeFixtureRoot();
    try {
      writeFileSync(
        join(dir, RENDERER_DIR_REL, 'pages', 'Page0.tsx'),
        `import { Button } from 'antd';\nimport { Bubble } from '@ant-design/x';\nexport { Button, Bubble };\n`,
      );
      const res = check(dir);
      assert.equal(res.ok, false);
      assert.equal(res.checks.zeroAntdImports.ok, false);
      assert.equal(res.checks.zeroAntdImports.violations.length, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 4. 旧层 CSS 文件回流必须判红
  {
    const dir = makeFixtureRoot();
    try {
      writeFileSync(join(dir, 'src/renderer/styles/tokens.css'), ':root {}\n');
      const res = check(dir);
      assert.equal(res.ok, false);
      assert.equal(res.checks.zeroLegacyCss.ok, false);
      assert.deepEqual(res.checks.zeroLegacyCss.files, ['src/renderer/styles/tokens.css']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 5. src/renderer/ui/ 越界相对导入或非白名单外部包必须判红
  {
    const dir = makeFixtureRoot();
    try {
      writeFileSync(
        join(dir, UI_DIR_REL, 'primitives.tsx'),
        `import { foo } from '../pages/Page0';\nimport axios from 'axios';\nexport { foo, axios };\n`,
      );
      const res = check(dir);
      assert.equal(res.ok, false);
      assert.equal(res.checks.uiLayerBoundary.ok, false);
      assert.equal(res.checks.uiLayerBoundary.violations.length, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 6. 反永真：ui 目录缺失时走结构红
  {
    const dir = makeFixtureRoot();
    try {
      rmSync(join(dir, UI_DIR_REL), { recursive: true, force: true });
      const res = check(dir);
      assert.equal(res.ok, false);
      assert.ok(res.structureErrors.length > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 7. 状态色对比度不足 / 缺少 on-* 前景令牌必须判红
  {
    const dir = makeFixtureRoot();
    try {
      const p = join(dir, GLOBALS_CSS_REL);
      const orig = readFileSync(p, 'utf8');
      const broken = orig
        .replace('--success: #065f46;', '--success: #059669;')
        .replace('--on-danger: #111114;', '--on-danger: #ffffff;');
      assert.notEqual(broken, orig);
      writeFileSync(p, broken, 'utf8');
      const res = check(dir);
      assert.equal(res.ok, false);
      assert.equal(res.checks.contrastTokens.ok, false);
      assert.ok(res.checks.contrastTokens.issues.some((s) => s.includes('--success')));
      assert.ok(res.checks.contrastTokens.issues.some((s) => s.includes('--on-danger')));

      writeFileSync(p, orig.replace('--on-warning: #111114;', ''), 'utf8');
      const missingRes = check(dir);
      assert.equal(missingRes.ok, false);
      assert.equal(missingRes.checks.contrastTokens.ok, false);
      assert.ok(missingRes.checks.contrastTokens.issues.some((s) => s.includes('缺少 --on-warning')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 8. 原生可交互元素裸 h-6/h-7/min-h-7 必须判红
  {
    const dir = makeFixtureRoot();
    try {
      writeFileSync(
        join(dir, RENDERER_DIR_REL, 'pages', 'Page0.tsx'),
        [
          "import React from 'react';",
          'export const A = () => <button className="h-6 px-2">A</button>;',
          'export const B = () => <input className="h-7" />;',
          'export const C = () => <summary className="min-h-7">C</summary>;',
        ].join('\n'),
      );
      const res = check(dir);
      assert.equal(res.ok, false);
      assert.equal(res.checks.zeroBareControlHeights.ok, false);
      assert.equal(res.checks.zeroBareControlHeights.violations.length, 3);
      assert.ok(res.checks.zeroBareControlHeights.violations.some((v) => v.includes('h-6')));
      assert.ok(res.checks.zeroBareControlHeights.violations.some((v) => v.includes('min-h-7')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 9. 有 min-h-[...] / --control-h-* 下限或显式豁免时必须全绿
  {
    const dir = makeFixtureRoot();
    try {
      writeFileSync(
        join(dir, RENDERER_DIR_REL, 'pages', 'Page0.tsx'),
        [
          "import React from 'react';",
          'export const A = () => <button className="h-6 min-h-[24px]">A</button>;',
          'export const B = () => <input className="h-7 min-h-[var(--control-h-sm)]" />;',
          'export const C = () => <div role="tab" className="h-7 min-h-[var(--control-h-sm)]">C</div>;',
          '// ui-guard: height-ok',
          'export const D = () => <button className="h-6">D</button>;',
        ].join('\n'),
      );
      const res = check(dir);
      assert.equal(res.ok, true);
      assert.equal(res.checks.zeroBareControlHeights.ok, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  console.log('ui-design-system-guard selftest: all 9 assertions passed');
}

function formatReport(res) {
  if (res.ok) {
    return (
      `✔ UI 设计系统守卫通过（Tailwind v4 + Radix UI + lucide-react）：` +
      `扫描 ui=${res.scanned.uiCodeFiles} 个、renderer=${res.scanned.rendererCodeFiles} 个源文件；` +
      `globals.css 令牌齐全、状态色对比度 ${res.checks.contrastTokens.pairsChecked} 组全部 ≥ AA、` +
      `零 antd 残留、零旧层 CSS、零裸控件高度、ui/ 分层边界干净。`
    );
  }
  const lines = ['✘ UI 设计系统守卫未通过：'];
  for (const err of res.structureErrors) lines.push(`  [结构] ${err}`);
  for (const issue of res.checks.globalsTokens.issues) lines.push(`  [globals.css] ${issue}`);
  for (const v of res.checks.zeroAntdImports.violations) lines.push(`  [antd 残留] ${v}`);
  for (const f of res.checks.zeroLegacyCss.files) lines.push(`  [旧层 CSS] 禁止保留 ${f}`);
  for (const v of res.checks.zeroBareControlHeights.violations) lines.push(`  [控件高度] ${v}`);
  for (const v of res.checks.uiLayerBoundary.violations) lines.push(`  [ui 分层] ${v}`);
  for (const issue of res.checks.contrastTokens.issues) lines.push(`  [对比度] ${issue}`);
  return lines.join('\n');
}

if (isMainEntry(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) {
    runSelftest();
    process.exit(0);
  }
  const rootIdx = args.indexOf('--root');
  const rootArg = rootIdx >= 0 ? args[rootIdx + 1] : PACKAGE_ROOT;
  const res = check(rootArg);
  if (args.includes('--json')) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(formatReport(res));
  }
  process.exit(res.ok ? 0 : 1);
}
