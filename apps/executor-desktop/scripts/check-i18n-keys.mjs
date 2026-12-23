#!/usr/bin/env node
/**
 * executor-desktop **独立 i18n 键位守卫**（Round 10 / task-43 B）。
 *
 * ## 为什么不能复用 admin-web 的那一个
 *
 * `apps/admin-web/scripts/i18n-key-check.mjs` 的 `ROOT` 钉死在
 * `resolve(import.meta.dirname, '..')`，再拼 `src/locales/zh.ts` —— 它的扫描面
 * 与键位来源都是 admin-web 自己的形状（单一 zh.ts/en.ts + `t('key')` 调用）。
 * 桌面端是 **9 个 `texts-*.ts` + 5 种不同的取值函数**（tConn / tSession /
 * tDiag / tResult / tRevert / tWs / tCtx / tGate / lt），直接复用既跑不起来，
 * 也会把「桌面端自己的表结构」硬塞进 admin-web 的假设里。
 *
 * ## 为什么原来那道「守卫」不算守卫
 *
 * Round 9 的口径是 `retryable-chain.selftest.mjs` 里的一段断言：
 *   `assert.deepEqual(zhKeys, enKeys)`
 * 它**只覆盖 texts-connect.ts 一个文件**，而且是**手写**在某个具体用例里的。
 * 新加一个键忘了补 en ⇒ 那道断言照样绿（它压根没扫到那个文件）；新加一个
 * `texts-*.ts` 文件 ⇒ 也不会被发现。这正是「有断言 ≠ 有强制力」。
 *
 * ## 判据（对 `src/**\/texts-*.ts` 全量，双向）
 *
 *   ① **zh/en 键集合完全相等**：漏 en 红、漏 zh 红，逐键点名（不是只报个数）。
 *   ② **被代码引用的键都存在于两侧**：扫 `src/**` 里对上述取值函数的静态调用
 *      （`tConn('x.y')` 等），任何引用了表里没有的键 ⇒ 红。这一条抓的是
 *      「删了词条但调用点还在」——UI 上会直接渲染出键名。
 *   ③ **带占位符的键，zh/en 的占位符集合一致**：`{0}` / `{1}` 这类插值下标
 *      必须两侧同集合。只在一侧写 `{1}` ⇒ 另一种语言少一个参数位（或多了
 *      一个永远填不上的洞），这是键位对齐**看不出**的一类缺陷。
 *
 * ## 反永真（不许「扫到 0 个 = 全绿」）
 *
 *   · 扫到的 texts 文件数 < `MIN_TEXTS_FILES`(8) ⇒ 结构红；
 *   · 扫到的键总数 < `MIN_KEYS`(300) ⇒ 结构红；
 *   · 一个取值函数的调用点都没解析出来 ⇒ 结构红（正则/改名失效）；
 *   · 某个文件里找不到 ZH 或 EN 块 ⇒ 结构红（排版变了，判据不可信）。
 *   结构红与判据红走**同一条退出码**（1），但文案分开——处置动作不同：
 *   前者是「先修判据」，后者是「去补词条」。
 *
 * ## 已知边界（诚实登记，不假装覆盖）
 *
 *   · **动态键不判**：`tConn(\`connection.state.${status.state}\`)` 这类模板串
 *     静态不可解。本守卫把它们计入 `dynamicCalls` 并在输出里**列出个数**，
 *     但不做存在性断言——把它当「已验证」是假的。这类键的存在性由
 *     `connection-api.ts` 的 `ConnectionState`/`ConnectionReason` 联合类型 +
 *     tsc 兜（键名写错 TS 会红），属于编译期而非本守卫的能力。
 *   · 只扫 `.ts/.tsx`；`.mjs/.cjs` 里的文案（selftest 断言文本）不在判据内。
 *   · 只认「ZH/EN 两个对象字面量」这一种表形态。若将来改成 JSON 或
 *     `Record` 拼接，本守卫会以**结构红**报出来，而不是静默漏扫。
 *
 * ## 用法
 *
 *   node scripts/check-i18n-keys.mjs              # 扫本包（apps/executor-desktop）
 *   node scripts/check-i18n-keys.mjs --selftest   # 验证判据本身（10 条用例，含 texts-plan/后缀表形态正例）
 *   node scripts/check-i18n-keys.mjs --root <dir> # 指定包根（selftest 用）
 *
 * 默认根**由脚本位置推出**（`<本文件>/..`），不读 `process.cwd()`——否则从仓库根
 * 敲 `node apps/executor-desktop/scripts/check-i18n-keys.mjs` 会扫到 0 个文件，
 * 而「扫到 0 个」正是本守卫结构红要防的形态（见下方「反永真」）。
 *   node scripts/check-i18n-keys.mjs --json       # 机器可读结果
 *
 * 退出码：0 = 全部通过；1 = 判据红或结构红。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// 仓库共用件：入口判定（含 macOS realpath 归一）。相对路径从本脚本位置上溯 4 级到仓库根。
import { isMainEntry as isMainEntryShared } from '../../../scripts/lib/script-entry.mjs';

/** 本包根（`apps/executor-desktop`）：由脚本位置推出，**不读 cwd**（见文件头用法注）。 */
export const PACKAGE_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

/** 扫描面下界（2026-12-03 实测：9 个 texts-*.ts、395 个键、141 个静态引用点）。只增不减。 */
export const MIN_TEXTS_FILES = 8;
export const MIN_KEYS = 300;

/** 取值函数名 → 该函数读取的键空间（仅用于报错文案，判据本身不区分）。 */
export const TEXTS_CALLS = [
  'lt', 'tConn', 'tSession', 'tDiag', 'tResult', 'tRevert', 'tWs', 'tCtx', 'tGate',
];

/** 跳过目录：构建产物、依赖、测试替身目录不是文案来源。 */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-selftest', 'coverage', '.git']);

function walk(dir, out, { matchFile, skipDirs = SKIP_DIRS } = {}) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!skipDirs.has(e.name)) walk(p, out, { matchFile, skipDirs });
    } else if (matchFile(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/**
 * 从源码里取出 `const <NAME> = { ... }` 的对象字面量文本（含花括号）。
 *
 * 手写扫描而不是正则：值里可能含 `'}'`、模板串、箭头函数体里的花括号
 * （`texts-diag.ts` 的 `(n) => \`已做 ${n} 步\`` 就带 `${}`），正则匹配括号
 * 必然错位。字符串/模板串状态机跳过引号内的花括号。
 */
export function extractObjectLiteral(src, name) {
  const re = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?const\\s+${name}\\b`);
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index + m[0].length - 1);
  if (open < 0) return null;
  let depth = 0;
  let quote = null;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

/**
 * 解析一个对象字面量里的**顶层**键与值。
 *
 * 只取深度 1 的 `'key': <value>` 或 `key: <value>` 两种常见键形态；嵌套对象
 * （表形态可能演化）不会被误当成键。值取到「同层的逗号」为止，供占位符提取用。
 */
export function parseEntries(block) {
  // 注释里常出现 `// R396: ...` / `// ... diff: ...` 这类伪键，先剥掉再扫，
  // 否则无引号键识别会把注释说明当成词条，挤掉紧随其后的真键。
  block = stripComments(block);
  const entries = new Map();
  let depth = 0;
  let quote = null;
  let i = 0;
  let keyStart = -1;
  let pendingKey = null;
  let pendingKeyStart = -1;
  let expectKey = true;
  while (i < block.length) {
    const c = block[i];
    if (quote) {
      if (c === '\\') { i += 2; continue; }
      if (c === quote) {
        quote = null;
        // 引号闭合：若这是深度 1 的键（后面紧跟冒号），记下来。
        if (depth === 1 && keyStart >= 0) {
          const after = block.slice(i + 1).match(/^\s*:/);
          if (after) {
            pendingKey = block.slice(keyStart + 1, i);
            pendingKeyStart = keyStart;
            expectKey = false;
            keyStart = -1;
          } else {
            keyStart = -1;
          }
        }
      }
      i += 1;
      continue;
    }
    // 无引号标识符键（`git-change-review-texts.ts` 的 `title:` 形态）。
    if (depth === 1 && expectKey && /[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][\w$]*/.exec(block.slice(i));
      if (m) {
        const after = block.slice(i + m[0].length).match(/^\s*:/);
        if (after) {
          pendingKey = m[0];
          pendingKeyStart = i;
          expectKey = false;
          i += m[0].length;
          continue;
        }
      }
    }
    if (c === "'" || c === '"' || c === '`') {
      if (depth === 1 && expectKey && keyStart < 0) keyStart = i;
      quote = c;
      i += 1;
      continue;
    }
    if (c === '{' || c === '(' || c === '[') { depth += 1; i += 1; continue; }
    if (c === '}' || c === ')' || c === ']') { depth -= 1; i += 1; continue; }
    if (c === ',' && depth === 1) {
      if (pendingKey !== null) {
        entries.set(pendingKey, valueText(block, i, pendingKeyStart));
        pendingKey = null;
        pendingKeyStart = -1;
      }
      expectKey = true;
      i += 1;
      continue;
    }
    i += 1;
  }
  if (pendingKey !== null) entries.set(pendingKey, valueText(block, block.length, pendingKeyStart));
  return entries;
}

/** 从对象字面量里取出某个键对应的值文本（只用于占位符提取，不追求完整语义）。 */
function valueText(block, commaIndex, keyStart) {
  if (keyStart < 0) return '';
  const colon = block.indexOf(':', keyStart);
  if (colon < 0 || colon > commaIndex) return '';
  return block.slice(colon + 1, commaIndex);
}

/** 占位符集合：`{0}` / `{1}` … 的下标集合（排序后拼成稳定字符串便于比对）。 */
export function placeholdersOf(valueTextSrc) {
  const set = new Set();
  for (const m of String(valueTextSrc).matchAll(/\{(\d+)\}/g)) set.add(m[1]);
  return [...set].sort((a, b) => Number(a) - Number(b));
}

/**
 * 从一段源码里收集静态键引用：`tConn('a.b')` / `tConn("a.b")`。
 *
 * 模板串（`` tConn(`a.${x}`) ``）属动态键，单独计数、不做存在性断言
 * （见文件头「已知边界」）。注释里的调用**不算**——先剥注释再扫。
 */
export function collectRefs(src) {
  const code = stripComments(src);
  const staticRefs = [];
  const dynamicRefs = [];
  const names = TEXTS_CALLS.join('|');
  const staticRe = new RegExp(`\\b(?:${names})\\(\\s*(['"])([^'"]+)\\1`, 'g');
  let m;
  while ((m = staticRe.exec(code))) staticRefs.push({ key: m[2], callee: m[0].split('(')[0] });
  const dynRe = new RegExp(`\\b(?:${names})\\(\\s*\`([^\`]*)\``, 'g');
  while ((m = dynRe.exec(code))) dynamicRefs.push({ template: m[1] });
  return { staticRefs, dynamicRefs };
}

/** 剥掉块注释与整行 `//` 注释（与 renderer.selftest.mjs 的 stripComments 同口径）。 */
export function stripComments(src) {
  return String(src)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/**
 * 判据本体。
 *
 * @returns {{structure: string[], problems: Array<{kind: string, items: string[]}>, counts: object}}
 */
export function check({ root = PACKAGE_ROOT } = {}) {
  const structure = [];
  const problems = [];
  const srcDir = join(root, 'src');
  const counts = {
    files: 0, keys: 0, refs: 0, dynamicRefs: 0,
    missingInEn: 0, missingInZh: 0, unknownRefs: 0, placeholderMismatch: 0,
  };

  // 两种常见命名都算文案表：`texts-*.ts`（前缀）与 `*-texts.ts`（后缀，
  // 如 overview-texts.ts）。后缀族里只有真正含 ZH/EN 对象字面量的才纳表——
  // 同名模块若不是 zh/en 表，不因为命名强行判结构错；一旦纳入，判据完全
  // 同等严格（键集合/占位符/引用），不因命名不同而放宽。
  const prefixTables = walk(srcDir, [], { matchFile: (n) => /^texts-.*\.ts$/.test(n) });
  const sourceByFile = new Map();
  const suffixTables = walk(srcDir, [], { matchFile: (n) => /-texts\.ts$/.test(n) })
    .filter((file) => {
      const src = readFileSync(file, 'utf8');
      sourceByFile.set(file, src);
      return Boolean(extractObjectLiteral(src, 'ZH') && extractObjectLiteral(src, 'EN'));
    });
  const textsFiles = [...prefixTables, ...suffixTables];
  // `texts.ts` 也是同一族的表（`lt` 的 139 个键），一并纳入——Round 9 的口径
  // 漏了它，而它恰恰是本地工作台最大的一张表。
  const rootTexts = join(srcDir, 'renderer', 'local-agent', 'texts.ts');
  try {
    if (statSync(rootTexts).isFile()) textsFiles.push(rootTexts);
  } catch {
    structure.push('读不到 src/renderer/local-agent/texts.ts —— 最大的那张文案表不在扫描面里（不是「它没有键」）。');
  }

  counts.files = textsFiles.length;
  if (textsFiles.length < MIN_TEXTS_FILES) {
    structure.push(
      `只扫到 ${textsFiles.length} 个 texts-*.ts（下界 ${MIN_TEXTS_FILES}）—— 目录改名或大面积排除，判据不可信。`,
    );
    return { structure, problems, counts };
  }

  /** 全量键表：key → { file, zh: string[], en: string[] }。 */
  const tables = new Map();
  const collisions = [];
  for (const file of textsFiles) {
    const rel = relative(root, file).replace(/\\/g, '/');
    const src = sourceByFile.get(file) ?? readFileSync(file, 'utf8');
    const zhBlock = extractObjectLiteral(src, 'ZH');
    const enBlock = extractObjectLiteral(src, 'EN');
    if (!zhBlock || !enBlock) {
      structure.push(`${rel} 里找不到 ZH/EN 对象字面量 —— 表形态变了，本守卫的解析前提失效。`);
      continue;
    }
    const zh = parseEntries(zhBlock);
    const en = parseEntries(enBlock);
    if (zh.size === 0 || en.size === 0) {
      structure.push(`${rel} 的 ZH/EN 解析出 0 个键 —— 排版与解析前提不符（不是「表是空的」）。`);
      continue;
    }
    for (const [key, value] of zh) {
      if (tables.has(key)) {
        collisions.push(`${key}（${tables.get(key).file} 与 ${rel}）`);
      }
      tables.set(key, { file: rel, zh: placeholdersOf(value), en: null });
    }
    for (const [key, value] of en) {
      const existing = tables.get(key);
      if (existing && existing.file === rel) {
        existing.en = placeholdersOf(value);
      } else if (!existing) {
        tables.set(key, { file: rel, zh: null, en: placeholdersOf(value) });
      }
    }
  }

  if (collisions.length > 0) {
    // 跨文件重复键：后加载的表会覆盖先加载的，同一键在两种语言里可能取到
    // **不同文件**的值。这是真的缺陷，不是风格问题。
    problems.push({ kind: 'duplicate-key', items: collisions });
  }

  counts.keys = tables.size;
  if (tables.size < MIN_KEYS) {
    structure.push(`只解析出 ${tables.size} 个键（下界 ${MIN_KEYS}）—— 解析器失效，判据不可信。`);
    return { structure, problems, counts };
  }

  // ── ① zh/en 键集合相等 ────────────────────────────────────────────────
  const missingInEn = [];
  const missingInZh = [];
  for (const [key, meta] of tables) {
    if (meta.zh === null) missingInZh.push(`${key}  (${meta.file})`);
    if (meta.en === null) missingInEn.push(`${key}  (${meta.file})`);
  }
  counts.missingInEn = missingInEn.length;
  counts.missingInZh = missingInZh.length;
  if (missingInEn.length > 0) problems.push({ kind: 'missing-en', items: missingInEn.sort() });
  if (missingInZh.length > 0) problems.push({ kind: 'missing-zh', items: missingInZh.sort() });

  // ── ③ 占位符集合一致 ─────────────────────────────────────────────────
  const phMismatch = [];
  for (const [key, meta] of tables) {
    if (meta.zh === null || meta.en === null) continue; // 缺键已由 ① 报，不重复计
    if (meta.zh.join(',') !== meta.en.join(',')) {
      phMismatch.push(
        `${key}  (${meta.file})  zh={${meta.zh.join(',')}} en={${meta.en.join(',')}}`,
      );
    }
  }
  counts.placeholderMismatch = phMismatch.length;
  if (phMismatch.length > 0) problems.push({ kind: 'placeholder-mismatch', items: phMismatch.sort() });

  // ── ② 被引用的键必须存在 ─────────────────────────────────────────────
  const codeFiles = walk(srcDir, [], {
    matchFile: (n) => (n.endsWith('.ts') || n.endsWith('.tsx'))
      && !n.endsWith('.d.ts')
      && !n.endsWith('.selftest.ts'),
  });
  const unknownRefs = [];
  let refCount = 0;
  let dynamicCount = 0;
  for (const file of codeFiles) {
    const rel = relative(root, file).replace(/\\/g, '/');
    const { staticRefs, dynamicRefs } = collectRefs(readFileSync(file, 'utf8'));
    refCount += staticRefs.length;
    dynamicCount += dynamicRefs.length;
    for (const { key, callee } of staticRefs) {
      if (!tables.has(key)) unknownRefs.push(`${key}  (${callee} @ ${rel})`);
    }
  }
  counts.refs = refCount;
  counts.dynamicRefs = dynamicCount;
  counts.unknownRefs = unknownRefs.length;
  if (refCount === 0) {
    structure.push('一个静态文案引用都没解析出来 —— 取值函数改名/换了调用形态，判据②已经瞎了。');
  }
  if (unknownRefs.length > 0) problems.push({ kind: 'unknown-ref', items: [...new Set(unknownRefs)].sort() });

  return { structure, problems, counts };
}

// ── 自检（10 条：正例 + 反证 + 结构红 + texts-plan/后缀表形态）─────────────
//
// 立场与 `scripts/lib/guard-selftest.mjs` 一致：selftest 必须把守卫当**黑盒**
// 跑子进程，断言退出码 + 关键文本。只调 `check()` 再 assert 是测函数不是测闸——
// 把 CLI 的 `process.exit(1)` 删掉，那种 selftest 照样全绿。

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const SELF = fileURLToPath(import.meta.url);

/** fixture 里的一张标准表：n 个键、zh/en 成对、占位符一致。 */
function tableSource({ zhExtra = [], enExtra = [], dropEn = [], dropZh = [], phEn = {}, phZh = {}, header = 'connect' } = {}) {
  const base = Array.from({ length: 4 }, (_, i) => `${header}.k${i}`);
  const zhLines = [];
  const enLines = [];
  for (const k of base) {
    if (!dropZh.includes(k)) zhLines.push(`  '${k}': '中文 ${k} {0}',`);
    if (!dropEn.includes(k)) enLines.push(`  '${k}': 'EN ${k} {0}',`);
  }
  for (const [k, v] of Object.entries(phZh)) zhLines.push(`  '${k}': '中文 ${v}',`);
  for (const [k, v] of Object.entries(phEn)) enLines.push(`  '${k}': 'EN ${v}',`);
  for (const k of zhExtra) zhLines.push(`  '${k}': '只有中文',`);
  for (const k of enExtra) enLines.push(`  '${k}': 'only english',`);
  return [
    "const ZH = {",
    ...zhLines,
    "};",
    "const EN = {",
    ...enLines,
    "};",
    "export function tConn(key) { return ZH[key] ?? EN[key] ?? key; }",
    "",
  ].join('\n');
}

/** 造一个满足下界的 fixture 仓库：8 个 texts 文件 + texts.ts + 调用点。 */
function fixtureRepo({ overrides = {}, callers = null } = {}) {
  const files = {};
  // 文件名 → 该表使用的键前缀（与真实仓一致：文件名即键前缀族）。
  const names = [
    ['renderer/local-agent/texts-connect.ts', 'connect'],
    ['renderer/local-agent/texts-session.ts', 'session'],
    ['renderer/local-agent/texts-diag.ts', 'diag'],
    ['renderer/local-agent/texts-context.ts', 'context'],
    ['renderer/local-agent/texts-workspace.ts', 'workspace'],
    ['renderer/local-agent/texts-result.ts', 'result'],
    ['renderer/local-agent/texts-revert.ts', 'revert'],
    ['renderer/acf-console/texts-gate.ts', 'gate'],
  ];
  // 每个文件 4 键 × 8 文件 = 32；再加 texts.ts 的 280 键，凑过 MIN_KEYS(300)。
  for (const [n, header] of names) {
    files[`src/${n}`] = overrides[n] ?? tableSource({ header });
  }
  // texts.ts 需要 280 键：直接生成（前缀 `bulk`，与上面 8 个文件不冲突）。
  if (!overrides['renderer/local-agent/texts.ts']) {
    const zh = [];
    const en = [];
    for (let i = 0; i < 280; i += 1) {
      zh.push(`  'bulk.k${i}': '中文 ${i} {0}',`);
      en.push(`  'bulk.k${i}': 'EN ${i} {0}',`);
    }
    files['src/renderer/local-agent/texts.ts'] = [
      'const ZH = {', ...zh, '};',
      'const EN = {', ...en, '};',
      'export function lt(key) { return ZH[key] ?? key; }',
      '',
    ].join('\n');
  }
  // 额外/任意路径的覆盖（texts-plan、后缀表等）：统一按 `src/` 相对路径落盘。
  for (const [rel, content] of Object.entries(overrides)) {
    files[`src/${rel}`] = content;
  }
  files['src/renderer/pages/SomePage.tsx'] =
    callers ?? [
      "import { tConn } from '../local-agent/texts-connect';",
      'export function Page() {',
      "  return <div>{tConn('connect.k0')}{tConn('connect.k1')}</div>;",
      '}',
      '',
    ].join('\n');
  return files;
}

const SELF_CASES = [];

/** 一条用例：把 fixture 写进临时仓库，跑真脚本，断言退出码 + 文本。 */
function subprocessCase(name, files, { code, contains = [], absent = [] }) {
  SELF_CASES.push({
    name,
    fn: () => {
      const dir = mkdtempSync(join(tmpdir(), 'acf-i18n-keys-selftest-'));
      try {
        for (const [rel, content] of Object.entries(files)) {
          const abs = join(dir, rel);
          mkdirSync(join(abs, '..'), { recursive: true });
          writeFileSync(abs, content);
        }
        const child = spawnSync(process.execPath, [SELF, '--root', dir], {
          encoding: 'utf8',
          timeout: 20_000,
        });
        const out = `${child.stdout ?? ''}${child.stderr ?? ''}`;
        const fail = (msg) => {
          throw new Error(`${msg}\n  输出：\n${out.split('\n').map((l) => '    ' + l).join('\n')}`);
        };
        if (child.status !== code) fail(`退出码 ${child.status}，期望 ${code}`);
        for (const needle of contains) if (!out.includes(needle)) fail(`输出缺少「${needle}」`);
        for (const needle of absent) if (out.includes(needle)) fail(`输出不该出现「${needle}」`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  });
}

export function selftest() {
  SELF_CASES.length = 0;

  // ① 正例：键位成对、引用存在、占位符一致 → 绿
  subprocessCase('① 干净树：zh/en 成对 + 引用都存在 + 占位符一致 → 绿', fixtureRepo(), {
    code: 0,
    contains: ['i18n 键位一致'],
    absent: ['结构错误', '漏 en', '漏 zh', '不存在的键', '占位符'],
  });

  // ② 反证·漏 en：zh 多一个键 → 红并点名
  subprocessCase(
    '② 【反证·漏 en】zh 有 connect.extra、en 没有 → 红并点名该键',
    fixtureRepo({
      overrides: {
        'renderer/local-agent/texts-connect.ts': tableSource({
          header: 'connect',
          zhExtra: ['connect.extra'],
        }),
      },
    }),
    { code: 1, contains: ['漏 en', 'connect.extra'], absent: ['i18n 键位一致'] },
  );

  // ③ 反证·漏 zh：en 多一个键 → 红并点名
  subprocessCase(
    '③ 【反证·漏 zh】en 有 connect.onlyEn、zh 没有 → 红并点名该键',
    fixtureRepo({
      overrides: {
        'renderer/local-agent/texts-connect.ts': tableSource({
          header: 'connect',
          enExtra: ['connect.onlyEn'],
        }),
      },
    }),
    { code: 1, contains: ['漏 zh', 'connect.onlyEn'], absent: ['i18n 键位一致'] },
  );

  // ④ 反证·引用不存在的键
  subprocessCase(
    '④ 【反证·引用不存在的键】调用点引用了表里没有的键 → 红并点名',
    fixtureRepo({
      callers: [
        "import { tConn } from '../local-agent/texts-connect';",
        'export function Page() {',
        "  return <div>{tConn('connect.k0')}{tConn('connect.typoKey')}</div>;",
        '}',
        '',
      ].join('\n'),
    }),
    { code: 1, contains: ['不存在的键', 'connect.typoKey'], absent: ['i18n 键位一致'] },
  );

  // ⑤ 反证·占位符不一致（两侧键都在，只有插值下标不同）
  subprocessCase(
    '⑤ 【反证·占位符】同一键 zh 写 {0}{1}、en 只写 {0} → 红并点名',
    fixtureRepo({
      overrides: {
        'renderer/local-agent/texts-connect.ts': [
          'const ZH = {',
          "  'connect.ph': '中文 {0} 和 {1}',",
          "  'connect.k1': '中文 {0}',",
          "  'connect.k2': '中文 {0}',",
          "  'connect.k3': '中文 {0}',",
          '};',
          'const EN = {',
          "  'connect.ph': 'EN {0} only',",
          "  'connect.k1': 'EN {0}',",
          "  'connect.k2': 'EN {0}',",
          "  'connect.k3': 'EN {0}',",
          '};',
          'export function tConn(key) { return ZH[key] ?? EN[key] ?? key; }',
          '',
        ].join('\n'),
      },
    }),
    { code: 1, contains: ['占位符', 'connect.ph'], absent: ['i18n 键位一致'] },
  );

  // ⑥ 结构红：扫描面塌了（只剩 2 个 texts 文件）→ 必须报结构错，而不是「全绿」
  subprocessCase(
    '⑥ 【结构红】只剩 2 个 texts 文件 → 结构红（不是「没有漏键」）',
    {
      'src/renderer/local-agent/texts-connect.ts': tableSource({ header: 'connect' }),
      'src/renderer/local-agent/texts.ts': tableSource({ header: 'big' }),
      'src/renderer/pages/SomePage.tsx': "export const x = 1;\n",
    },
    { code: 1, contains: ['结构错误', `下界 ${MIN_TEXTS_FILES}`], absent: ['i18n 键位一致'] },
  );

  // ⑦ 反证·删掉判据：zh/en 键集合比较被拿掉 ⇒ ②③ 那类树必须**不再**报漏键。
  //    这条用「同一棵漏 en 的树」跑一个把判据关掉的等价实现，证明判据本身在起作用。
  SELF_CASES.push({
    name: '⑦ 【反证·判据自身】去掉「键集合相等」判据后，同一棵漏 en 的树不再报红',
    fn: () => {
      const dir = mkdtempSync(join(tmpdir(), 'acf-i18n-keys-nocriteria-'));
      try {
        const files = fixtureRepo({
          overrides: {
            'renderer/local-agent/texts-connect.ts': tableSource({
              header: 'connect',
              zhExtra: ['connect.extra'],
            }),
          },
        });
        for (const [rel, content] of Object.entries(files)) {
          const abs = join(dir, rel);
          mkdirSync(join(abs, '..'), { recursive: true });
          writeFileSync(abs, content);
        }
        // 判据在位 → 红
        const withCriteria = spawnSync(process.execPath, [SELF, '--root', dir], { encoding: 'utf8' });
        if (withCriteria.status !== 1) {
          throw new Error(`判据在位时本该红（退出码 ${withCriteria.status}）——本守卫已失效`);
        }
        // 判据被拿掉（模拟「有人把 ① 那段删了」）→ 同一棵树必须绿
        const stripped = readFileSync(SELF, 'utf8').replace(
          /  \/\/ ── ① zh\/en 键集合相等[\s\S]*?if \(missingInZh\.length > 0\) problems\.push\(\{ kind: 'missing-zh', items: missingInZh\.sort\(\) \}\);/,
          '  // 【反证注入】判据① 已被删除\n',
        );
        if (stripped === readFileSync(SELF, 'utf8')) {
          throw new Error('反证注入点没匹配上——判据① 的源码结构变了，本条用例已失效（必须修 fixture，不能删用例）');
        }
        // 补丁副本必须落在**本脚本同目录**：它 import 了仓库共用件
        // `../../../scripts/lib/script-entry.mjs`，写进 tmpdir 会让那条相对
        // import 解析失败（ESM 报 ERR_MODULE_NOT_FOUND，与判据无关地变红）。
        const patched = join(dirname(SELF), `.tmp-nocriteria-${process.pid}.mjs`);
        writeFileSync(patched, stripped);
        let withoutCriteria;
        try {
          withoutCriteria = spawnSync(process.execPath, [patched, '--root', dir], {
            encoding: 'utf8',
          });
        } finally {
          rmSync(patched, { force: true });
        }
        if (withoutCriteria.status !== 0) {
          const out = `${withoutCriteria.stdout ?? ''}${withoutCriteria.stderr ?? ''}`;
          throw new Error(
            `拿掉判据① 后仍红（退出码 ${withoutCriteria.status}）——说明别的判据在替它兜，反证不成立\n${out}`,
          );
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  });

  // ⑧ texts-plan.ts 当前形态：类型化 ZH/EN + 函数值 + 兼容别名 → 守卫必须认得出。
  {
    const planSrc = readFileSync(
      join(PACKAGE_ROOT, 'src', 'renderer', 'local-agent', 'texts-plan.ts'),
      'utf8',
    );
    subprocessCase(
      '⑧ 【texts-plan.ts 当前形态】类型化 ZH/EN + 函数值 + 兼容别名 → 绿',
      fixtureRepo({
        overrides: {
          'renderer/local-agent/texts-plan.ts': planSrc,
        },
      }),
      {
        code: 0,
        contains: ['i18n 键位一致'],
        absent: ['结构错误', '漏 en', '漏 zh', '不存在的键', '占位符'],
      },
    );
  }

  // ⑨ 反证·中英键不等：两侧各多一个独有键 ⇒ 必须双向点名，不能只报一边。
  subprocessCase(
    '⑨ 【中英键不等】zh 多 onlyZh、en 多 onlyEn → 红且双向点名',
    fixtureRepo({
      overrides: {
        'renderer/local-agent/texts-connect.ts': tableSource({
          header: 'connect',
          zhExtra: ['connect.onlyZh'],
          enExtra: ['connect.onlyEn'],
        }),
      },
    }),
    {
      code: 1,
      contains: ['漏 en', 'connect.onlyZh', '漏 zh', 'connect.onlyEn'],
      absent: ['i18n 键位一致'],
    },
  );

  // ⑩ 后缀表 `*-texts.ts` 与前缀表同等严格：overview-texts.ts 里 en 多一个键 ⇒ 红。
  subprocessCase(
    '⑩ 【后缀表】overview-texts.ts 形态的 en 独有键 → 红并点名',
    fixtureRepo({
      overrides: {
        'renderer/pages/executor/overview-texts.ts': tableSource({
          header: 'overview',
          enExtra: ['overview.onlyEn'],
        }),
      },
    }),
    { code: 1, contains: ['漏 zh', 'overview.onlyEn'], absent: ['i18n 键位一致'] },
  );

  let failed = 0;
  for (const { name, fn } of SELF_CASES) {
    try {
      fn();
      console.log(`✔ ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`✘ ${name}`);
      console.error(`    ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log('');
  console.log(`check-i18n-keys selftest：${SELF_CASES.length - failed}/${SELF_CASES.length} 通过`);
  return failed;
}

// ── CLI ────────────────────────────────────────────────────────────────────
function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1];
  return null;
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    // 走仓库共用件而不是裸 `resolve(argv[1]) === SELF`：Node 26 的 ESM loader 把
    // `import.meta.url` 解析成 realpath，而 `process.argv[1]` 保留调用方字面路径，
    // macOS 的 `/var` → `/private/var` 下二者永不相等 ⇒ 入口静默不执行、exit 0
    // 且输出全空（最贵的假绿形态，见 scripts/lib/script-entry.mjs 头注）。
    return isMainEntryShared(import.meta.url);
  } catch {
    return false;
  }
}

const LABELS = {
  'missing-en': '个键**漏 en**（zh 有、en 没有）',
  'missing-zh': '个键**漏 zh**（en 有、zh 没有）',
  'unknown-ref': '个**被代码引用但不存在的键**（UI 会直接渲染键名）',
  'placeholder-mismatch': '个键的**占位符集合不一致**（插值下标两侧不同）',
  'duplicate-key': '个键**跨文件重复定义**（后加载的表会覆盖先加载的）',
};

const FIX_HINT = {
  'missing-en': '去对应 texts-*.ts 的 EN 表补上同名键（文案成对是硬要求）。',
  'missing-zh': '去对应 texts-*.ts 的 ZH 表补上同名键。',
  'unknown-ref': '调用点引用的键在表里不存在：要么补词条，要么改调用点（别删判据）。',
  'placeholder-mismatch': '让 zh/en 两侧的 {0}/{1}… 下标集合完全一致；两侧都要能填满参数。',
  'duplicate-key': '同一个键只允许在一张表里定义（换名或合并表）。',
};

if (isMainEntry()) {
  if (process.argv.includes('--selftest')) {
    process.exit(selftest() > 0 ? 1 : 0);
  }
  const root = resolve(argValue(process.argv, '--root') ?? PACKAGE_ROOT);
  const { structure, problems, counts } = check({ root });

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ structure, problems, counts }, null, 2));
  }

  if (structure.length > 0) {
    console.error('');
    console.error('✖ i18n 键位守卫结构错误（判据本身不可信，不是「没有漏键」）：');
    for (const e of structure) console.error('  · ' + e);
    console.error('');
    process.exit(1);
  }

  if (problems.length > 0) {
    console.error('');
    for (const p of problems) {
      console.error(`✖ ${p.items.length} ${LABELS[p.kind] ?? p.kind}：`);
      for (const item of p.items) console.error('  · ' + item);
      console.error('  修法：' + (FIX_HINT[p.kind] ?? '见脚本头注。'));
      console.error('');
    }
    process.exit(1);
  }

  console.log(
    `✔ i18n 键位一致：${counts.files} 个文案表、${counts.keys} 个键 zh/en 两侧成对；` +
      `${counts.refs} 个静态引用全部存在于两侧；插值下标两侧同集合。` +
      (counts.dynamicRefs > 0
        ? `（另有 ${counts.dynamicRefs} 个动态键引用未做存在性断言，见脚本头注「已知边界」）`
        : ''),
  );
}
