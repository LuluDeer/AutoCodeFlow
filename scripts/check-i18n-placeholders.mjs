#!/usr/bin/env node
/**
 * R118-F2：i18n 占位符一致性 CLI 统一门禁（独立守卫，不改 lint:i18n 阈值与基线）。
 *
 * 口径与 `apps/admin-web/src/__tests__/i18n-key-parity.test.ts:110 placeholdersOf` 一致：
 *   · i18next 占位符为 `{{name}}`（`{{ name }}` 等价，trim 后按集合排序比较）；
 *   · 同名键 zh/en 占位符集合必须完全相等（漏、多均红；书写顺序不同不算漂移）；
 *   · 空/非法占位符 `{{}}` / `{{   }}` 两侧任一侧出现即红；
 *   · 嵌套对象按点号展开后逐键比较。
 *
 * 用法：
 *   node scripts/check-i18n-placeholders.mjs             # 真仓守卫
 *   node scripts/check-i18n-placeholders.mjs --selftest  # 判据正/负样本自检
 *   node scripts/check-i18n-placeholders.mjs --json      # 机器可读输出
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import vm from 'node:vm';
import { isMainEntry } from './lib/script-entry.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const WEB_ROOT = join(REPO_ROOT, 'apps', 'admin-web');
const ZH_LOCALE = join(WEB_ROOT, 'src', 'locales', 'zh.ts');
const EN_LOCALE = join(WEB_ROOT, 'src', 'locales', 'en.ts');
const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;


/**
 * 纯对象字面量 TS 词典的零依赖轻量转译：
 *   · 只支持 locale 文件实际使用的 `import x from './x'` / `export default` / `as const`；
 *   · 不需要 typescript 包（CI check-migrations job 没有安装 admin-web 依赖）。
 */
export function transpileLocaleModule(src) {
  return src
    .replace(/^\s*import\s+(\w+)\s+from\s+['"]([^'"]+)['"];?\s*$/gm, "const $1 = __import('$2');")
    .replace(/\bexport\s+default\s+/g, 'module.exports.default = ')
    .replace(/\s+as\s+const\b/g, '');
}

/** 加载纯对象字面量 TS 词典（轻量转译 + vm 沙箱，递归穿透相对导入）。 */
export function loadLocaleDict(file, seen = new Set()) {
  if (seen.has(file)) throw new Error(`locale 文件循环导入: ${file}`);
  seen.add(file);
  const src = readFileSync(file, 'utf-8');
  const js = transpileLocaleModule(src);
  const sandboxRequire = (spec) => {
    if (!String(spec).startsWith('.')) return {};
    const base = resolve(dirname(file), spec);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts')]) {
      if (existsSync(cand) && statSync(cand).isFile()) {
        return { __esModule: true, default: loadLocaleDict(cand, seen) };
      }
    }
    throw new Error(`locale 片段未找到: ${spec}（来自 ${file}）`);
  };
  const sandbox = {
    exports: {},
    module: { exports: {} },
    require: sandboxRequire,
    __import: (spec) => sandboxRequire(spec).default,
  };
  sandbox.module.exports = sandbox.exports;
  vm.runInNewContext(js, sandbox, { filename: file });
  const dict = sandbox.exports.default ?? sandbox.module.exports.default;
  if (!dict || typeof dict !== 'object') {
    throw new Error(`locale 文件无 default 对象导出: ${file}`);
  }
  return dict;
}

/** 展开嵌套对象为扁平 key -> value（数组/非字符串叶子原样保留）。 */
export function flattenDict(obj, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(obj ?? {})) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenDict(value, full, out);
    } else {
      out[full] = value;
    }
  }
  return out;
}

/** 与 i18n-key-parity.test.ts placeholdersOf 同口径：trim 后去重排序。 */
export function placeholdersOf(value) {
  if (typeof value !== 'string') return { names: [], invalid: [] };
  const names = new Set();
  const invalid = [];
  for (const m of value.matchAll(PLACEHOLDER_RE)) {
    const name = m[1].trim();
    if (!name || /[\s{}]/.test(name)) invalid.push(m[0]);
    else names.add(name);
  }
  return { names: [...names].sort(), invalid };
}

/** 比对 zh/en 两本扁平词典，返回 { keyCount, shared, mismatches, invalid }。 */
export function checkDictionaries(zhRaw, enRaw) {
  const zh = flattenDict(zhRaw);
  const en = flattenDict(enRaw);
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  const zhSet = new Set(zhKeys);
  const enSet = new Set(enKeys);
  const mismatches = [];
  const invalid = [];
  for (const key of zhKeys) {
    const a = placeholdersOf(zh[key]);
    if (a.invalid.length) invalid.push({ lang: 'zh', key, tokens: a.invalid });
  }
  for (const key of enKeys) {
    const b = placeholdersOf(en[key]);
    if (b.invalid.length) invalid.push({ lang: 'en', key, tokens: b.invalid });
  }
  let shared = 0;
  for (const key of zhKeys) {
    if (!enSet.has(key)) continue;
    shared += 1;
    const a = placeholdersOf(zh[key]);
    const b = placeholdersOf(en[key]);
    if (a.names.length !== b.names.length || a.names.some((p, i) => p !== b.names[i])) {
      mismatches.push({ key, zh: a.names, en: b.names });
    }
  }
  return {
    zhCount: zhKeys.length,
    enCount: enKeys.length,
    shared,
    onlyZh: zhKeys.filter((k) => !enSet.has(k)),
    onlyEn: enKeys.filter((k) => !zhSet.has(k)),
    mismatches,
    invalid,
  };
}

function assert(cond, label) {
  if (!cond) throw new Error(label);
  console.log(`  ✔ ${label}`);
}

export function selftest() {
  console.log('[i18n-placeholders] selftest 开始');
  // 正样本：集合相同、顺序不同、嵌套对象、无占位符
  assert(checkDictionaries({ a: '共 {{count}} 条 / {{name}}' }, { a: '{{name}} of {{count}}' }).mismatches.length === 0,
    '正样本 ①：占位符集合相同、书写顺序不同不算漂移');
  assert(checkDictionaries({ sec: { a: '{{n}}/{{total}}' } }, { sec: { a: '{{total}} / {{ n }}' } }).mismatches.length === 0,
    '正样本 ②：嵌套对象展平后 {{ n }} 与 {{n}} 等价');
  assert(checkDictionaries({ a: '无占位符' }, { a: 'plain text' }).mismatches.length === 0,
    '正样本 ③：两侧均无占位符通过');
  // 负样本：漏、多、空/非法、嵌套不一致
  assert(checkDictionaries({ a: '{{count}}' }, { a: 'plain' }).mismatches.length === 1,
    '负样本 ①：英文漏占位符被检出');
  assert(checkDictionaries({ a: '{{count}}' }, { a: '{{count}} {{name}}' }).mismatches.length === 1,
    '负样本 ②：英文多余占位符被检出');
  assert(checkDictionaries({ a: '{{count}}' }, { a: '{{ }}' }).invalid.length === 1,
    '负样本 ③：空/非法占位符 {{ }} 被检出');
  assert(checkDictionaries({ sec: { a: '{{name}}' } }, { sec: { a: '{{title}}' } }).mismatches.length === 1,
    '负样本 ④：嵌套对象占位符不一致被检出');
  assert(checkDictionaries({ a: '{{}}' }, { a: '{{}}' }).invalid.length === 2,
    '负样本 ⑤：两侧同时空占位符仍被检出（不互相掩盖）');
  console.log('[i18n-placeholders] selftest 8/8 通过');
  return 0;
}

function run() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--selftest')) return selftest();
  if (!existsSync(ZH_LOCALE) || !existsSync(EN_LOCALE)) {
    console.error('[i18n-placeholders] 找不到 zh.ts / en.ts 词典');
    return 1;
  }
  const result = checkDictionaries(loadLocaleDict(ZH_LOCALE), loadLocaleDict(EN_LOCALE));
  if (args.has('--json')) {
    console.log(JSON.stringify(result, null, 2));
    return result.mismatches.length + result.invalid.length === 0 ? 0 : 1;
  }
  const violations = result.mismatches.length + result.invalid.length;
  console.log(`[i18n-placeholders] zh=${result.zhCount} en=${result.enCount} shared=${result.shared} mismatch=${result.mismatches.length} invalid=${result.invalid.length}`);
  for (const m of result.mismatches.slice(0, 50)) {
    console.log(`  · 占位符不一致 ${m.key}: zh=[${m.zh.join(', ')}] en=[${m.en.join(', ')}]`);
  }
  for (const v of result.invalid.slice(0, 50)) {
    console.log(`  · 非法占位符 [${v.lang}] ${v.key}: ${v.tokens.join(', ')}`);
  }
  if (violations > 0) {
    console.error(`[i18n-placeholders] 失败：${violations} 处占位符违规`);
    return 1;
  }
  console.log('[i18n-placeholders] ✔ zh/en 同名键占位符集合完全一致');
  return 0;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exitCode = run();
}