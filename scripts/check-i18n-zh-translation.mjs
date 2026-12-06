#!/usr/bin/env node
/**
 * zh 翻译质量守卫（零依赖）：zh 词条里不得残留整句未翻译英文。
 *
 * ## 判据来源（不要在此另立标准）
 *
 * 判据逐字复用 `apps/admin-web/src/__tests__/i18n-zh-translation-quality.test.ts`
 * 的 `looksLikeUntranslatedEnglish` / `findUntranslatedZh`（6 条反证在那份 vitest
 * spec 里）。那份 spec 只在 `test:web` 里跑；若 test:web 被跳过，则无人发现
 * 「整句英文被原样复制进 zh 词条」。本守卫是同一判据的零依赖 CLI 形态，
 * 接进 `lint:i18n` / `test:guards:repo` / CI 守卫 job，让这条不变量不依赖 vitest。
 *
 * ⚠ 两处判据并存是**已知且接受**的重复：spec 在 `apps/admin-web` 之下（前端文件，
 * 本切片无权改），不能改成 import 本脚本的纯函数。改判据时**两处必须同步**，
 * 否则 test:web 与本守卫会出现一绿一红的分叉。本文件头注与 spec 头注互相指认。
 *
 * ## 判据（保守，宁可漏报不制造假红）
 *
 * 一条 zh 值判违规，当且仅当：
 *   ① 不含任何 CJK（含汉字 ⇒ 中文句子夹技术词，属正常翻译）；
 *   ② 非多行值（多行是 YAML / 命令模板示例，不是散文句子）；
 *   ③ 剥掉占位符 `{{var}}` 与 URL 后，出现「≥2 个仅由空白分隔的小写单词」
 *      的连续串——英文散文的形态，而非 CPU / API Keys / Node.js /
 *      npm (Node.js) / macOS (Apple Silicon) / my-package 这类技术标识、
 *      品牌名或值示例。
 *
 * 只判「整句未翻译」，不判「技术术语是否该保留英文」（后者是产品口径，
 * 由 check:user-facing-language 的豁免词表处理）。
 *
 * ## 事实源与解析
 *
 * 从 `apps/admin-web/src/locales/zh.ts` 出发做**相对 import 闭包**（barrel →
 * `groups/*.zh.ts` → `generated/error-codes.zh.ts`），与 vitest 的 `import zh`
 * 拿到的是同一份字典。纯静态解析字符串字面量（自带转义解码与注释剥离），
 * 不引 typescript、不跑 vitest、不写任何仓库文件。
 *
 * ## 用法
 *
 *   node scripts/check-i18n-zh-translation.mjs             主跑（门禁）
 *   node scripts/check-i18n-zh-translation.mjs --selftest  反证（真子进程夹具）
 *   node scripts/check-i18n-zh-translation.mjs --root <目录>  把该目录当仓库根（夹具用）
 *
 * 退出码：0 = 通过；1 = 命中疑似未翻译 / 结构红 / 自检失败；2 = 用法错误。
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = resolve(dirname(SELF), '..');
const LOCALE_REL = join('apps', 'admin-web', 'src', 'locales');
const ENTRY = 'zh.ts';

/** 反永真下界：与 vitest spec 的「字典非空且远超下界」同口径。 */
const MIN_KEYS = 3000;
const MIN_FILES = 10;

/** 与 i18n-zh-translation-quality.test.ts / check-user-facing-language.mjs 同口径。 */
const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * 英文散文形态：≥2 个小写单词仅由空白分隔（句首大写词由后一个小写词触发）。
 * 词间若有 `-` / `.` / `/` / `(` 或换行则不构成连续串，故 `my-package`、
 * `https://…`、`npm (Node.js)` 与多行 YAML 模板不会误报。
 */
const PROSE_RE = /(?:^|[ \t])[a-z]{2,}(?:[ \t]+[a-z]{2,})+(?=[ \t]|$|[.,!?;:])/;

/** 该 zh 值是否是一整句未翻译的英文散文（与 vitest spec 逐字同源）。 */
export function looksLikeUntranslatedEnglish(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  if (CJK_RE.test(text)) return false;
  // 多行值是 YAML / 命令模板示例（如 sops.frontMatterPlaceholder），不是待翻译散文。
  if (text.includes('\n')) return false;
  const cleaned = text.replace(/\{\{[^}]*\}\}/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  return PROSE_RE.test(cleaned);
}

/** 从字典里找出所有残留整句英文的 zh 词条，输出 `key => value` 便于定位。 */
export function findUntranslatedZh(dict) {
  const out = [];
  for (const [key, value] of dict instanceof Map ? dict : Object.entries(dict)) {
    if (looksLikeUntranslatedEnglish(value)) out.push(`${key} => ${String(value)}`);
  }
  return out.sort();
}

function usageError(message) {
  console.error(`❌ check-i18n-zh-translation 用法错误：${message}`);
  console.error('   用法：node scripts/check-i18n-zh-translation.mjs [--selftest] [--root <目录>]');
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { selftest: false, root: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--selftest') opts.selftest = true;
    else if (arg === '--root') {
      if (!argv[i + 1]) usageError('--root 后必须跟目录');
      opts.root = resolve(argv[(i += 1)]);
    } else usageError(`未知参数：${arg}`);
  }
  return opts;
}

/** 解析 TS 字符串字面量（含 \n / \\ / \' / \" / \uXXXX 转义），跳过注释。 */
function tokenizeStrings(src) {
  const tokens = [];
  const simple = { n: '\n', r: '\r', t: '\t', '\\': '\\', "'": "'", '"': '"', '`': '`' };
  let i = 0;
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    const quote = src[i];
    if (quote === "'" || quote === '"') {
      let value = '';
      let j = i + 1;
      let closed = false;
      while (j < src.length) {
        const c = src[j];
        if (c === '\\') {
          const n = src[j + 1];
          if (n === undefined) break;
          if (Object.prototype.hasOwnProperty.call(simple, n)) {
            value += simple[n];
            j += 2;
            continue;
          }
          if (n === 'u') {
            const hex = src.slice(j + 2, j + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              value += String.fromCharCode(parseInt(hex, 16));
              j += 6;
              continue;
            }
          }
          value += n;
          j += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          j += 1;
          break;
        }
        value += c;
        j += 1;
      }
      if (closed) {
        tokens.push({ value, start: i, end: j });
        i = j;
        continue;
      }
    }
    i += 1;
  }
  return tokens;
}

/** 从一个 locale 源文件里抽出 `'key': 'value'` 形态的词条（spread / 非字符串值跳过）。 */
function parseLocaleFile(src, dict) {
  const tokens = tokenizeStrings(src);
  for (let k = 0; k + 1 < tokens.length; k += 1) {
    const between = src.slice(tokens[k].end, tokens[k + 1].start);
    if (/^\s*:\s*$/.test(between)) dict.set(tokens[k].value, tokens[k + 1].value);
  }
}

/** 只跟 locales 目录内的相对 import，避免把无关文件拖进扫描面。 */
function resolveImport(fromFile, spec, localesDir) {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  const candidates = base.endsWith('.ts') ? [base] : [base + '.ts', join(base, 'index.ts')];
  for (const candidate of candidates) {
    if (candidate.startsWith(localesDir + '/') && existsSync(candidate)) return candidate;
  }
  return null;
}

/** 从 zh.ts barrel 做相对 import 闭包，得到与 vitest `import zh` 同源的文件集。 */
function collectLocaleFiles(root) {
  const localesDir = join(root, LOCALE_REL);
  const entry = join(localesDir, ENTRY);
  if (!existsSync(entry)) {
    throw new Error(`结构红：找不到 ${join(LOCALE_REL, ENTRY)}（仓库根=${root}）`);
  }
  const seen = new Set();
  const files = [];
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    files.push(file);
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from\s*|import\s*)['"]([^'"]+)['"]/g)) {
      const next = resolveImport(file, m[1], localesDir);
      if (next) stack.push(next);
    }
  }
  return { localesDir, files };
}

/** 读字典；结构塌方一律抛错（绝不把「解析不到」当「零命中全绿」）。 */
function readZhDictionary(root) {
  const { localesDir, files } = collectLocaleFiles(root);
  const dict = new Map();
  for (const file of files) parseLocaleFile(readFileSync(file, 'utf8'), dict);
  if (files.length < MIN_FILES || dict.size < MIN_KEYS) {
    throw new Error(
      `结构红：zh barrel 闭包只有 ${files.length} 个文件 / ${dict.size} 条词条` +
        `（下界 ${MIN_FILES} 文件 / ${MIN_KEYS} 词条）—— 解析失效不许判绿；扫描面=${join(LOCALE_REL, ENTRY)}`,
    );
  }
  return { dict, fileCount: files.length, localesDir };
}

function runMain(root) {
  let loaded;
  try {
    loaded = readZhDictionary(root);
  } catch (err) {
    console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  const { dict, fileCount } = loaded;
  const hits = findUntranslatedZh(dict);
  if (hits.length > 0) {
    console.error(`❌ zh 翻译质量守卫：${fileCount} 个文件 / ${dict.size} 条词条中命中 ${hits.length} 条疑似未翻译英文：`);
    for (const hit of hits) console.error(`   · ${hit}`);
    console.error('   处置：把 zh 侧值翻成中文；技术标识/品牌名不在本判据面（含 CJK 即放行）。');
    return 1;
  }
  console.log(`✔ zh 翻译质量守卫：${fileCount} 个文件 / ${dict.size} 条词条，命中 0 条疑似未翻译英文。`);
  return 0;
}

// ── 反证：真子进程夹具（不用内存替身，断言真实退出码与输出）──────────────

function check(cond, msg) {
  if (!cond) throw new Error(msg);
}

function spawnGuard(root) {
  const r = spawnSync(process.execPath, [SELF, '--root', root], {
    cwd: DEFAULT_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** 造一棵最小 barrel 夹具；pad 到 MIN_KEYS / MIN_FILES 以上，
 *  确保红灯来自判据或「无 barrel」结构红，而不是被结构下界误伤。 */
function makeFixture(entries, { pad = true, withBarrel = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zh-translation-guard-'));
  const locales = join(root, LOCALE_REL);
  mkdirSync(join(locales, 'groups'), { recursive: true });
  const lines = [];
  if (pad) {
    for (let i = 0; i < MIN_KEYS + 4; i += 1) lines.push(`  'pad.${i}': '填充词条 ${i}',`);
  }
  for (const [key, value] of entries) lines.push(`  '${key}': ${JSON.stringify(value)},`);
  writeFileSync(
    join(locales, 'groups', 'fixture.zh.ts'),
    `export default {\n${lines.join('\n')}\n} as const;\n`,
    'utf8',
  );
  // barrel 本身算 1 个文件，再补 MIN_FILES-2 个空组，凑够文件数下界。
  const groupCount = Math.max(0, MIN_FILES - 2);
  for (let g = 0; g < groupCount; g += 1) {
    writeFileSync(join(locales, 'groups', `pad${g}.zh.ts`), 'export default {} as const;\n', 'utf8');
  }
  if (withBarrel) {
    const imports = ["import fixture from './groups/fixture.zh';"];
    const spreads = ['  ...fixture,'];
    for (let g = 0; g < groupCount; g += 1) {
      imports.push(`import pad${g} from './groups/pad${g}.zh';`);
      spreads.push(`  ...pad${g},`);
    }
    writeFileSync(
      join(locales, ENTRY),
      `${imports.join('\n')}\nexport default {\n${spreads.join('\n')}\n} as const;\n`,
      'utf8',
    );
  }
  return root;
}

function runSelftest() {
  let failed = 0;
  const cases = [];
  const test = (name, fn) => {
    try {
      fn();
      cases.push(['ok', name]);
      console.log(`ok - ${name}`);
    } catch (err) {
      failed += 1;
      cases.push(['fail', name]);
      console.error(`not ok - ${name}\n    ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  test('当前真仓 ⇒ 绿（真子进程跑主判据）', () => {
    const r = spawnGuard(DEFAULT_ROOT);
    check(r.code === 0, `当前真仓应绿，实际 exit=${r.code}；${r.out}`);
    check(/命中 0 条/.test(r.out), `应打印 0 命中；${r.out}`);
  });

  test('注入历史缺陷 ⇒ 红，逐条点名（真子进程反证）', () => {
    const root = makeFixture([
      ['glueEditor.saveFail', 'Failed to save glue script'],
      ['glueEditor.saveSuccess', 'Glue script saved'],
      ['glueEditor.save', '保存脚本'],
    ]);
    try {
      const r = spawnGuard(root);
      check(r.code === 1, `缺陷夹具应红，实际 exit=${r.code}；${r.out}`);
      check(r.out.includes('glueEditor.saveFail => Failed to save glue script'), `缺 saveFail 点名；${r.out}`);
      check(r.out.includes('glueEditor.saveSuccess => Glue script saved'), `缺 saveSuccess 点名；${r.out}`);
      check(!r.out.includes('glueEditor.save =>'), `控制组中文词条不得命中；${r.out}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('技术标识 / 品牌名 / 占位符 / URL / 多行模板不误报 ⇒ 绿', () => {
    const root = makeFixture([
      ['legit.cpu', 'CPU'],
      ['legit.sha', 'SHA-256'],
      ['legit.apiKeys', 'API Keys'],
      ['legit.node', 'Node.js'],
      ['legit.python', 'Python'],
      ['legit.cron', 'Cron'],
      ['legit.npm', 'npm (Node.js)'],
      ['legit.macos', 'macOS (Apple Silicon)'],
      ['legit.win', 'Windows (x86_64)'],
      ['legit.pkg', 'my-package'],
      ['legit.url', 'https://github.com/org/repo.git'],
      ['legit.ph', '{{address}} · {{status}}'],
      ['legit.count', '{{count}}'],
      ['legit.lang', '中文'],
      ['legit.mixed', '保存 Glue 脚本失败'],
      ['legit.empty', ''],
      // 源文件里的 \n 转义必须解码成真实换行，才能命中「多行放行」判据。
      ['legit.yaml', 'sop:\n  target:\n    application: daily-report-app\n  capabilities:\n    - browser'],
      ['legit.long', '查看安装日志（pip/uv/npm）定位失败依赖，固定版本后重跑；离线执行器需可达的索引源。'],
    ]);
    try {
      const r = spawnGuard(root);
      check(r.code === 0, `合法夹具应绿，实际 exit=${r.code}；${r.out}`);
      check(/命中 0 条/.test(r.out), `应打印 0 命中；${r.out}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('字典塌方（无 barrel）⇒ 结构红，不做空集假绿', () => {
    const root = makeFixture([['x.only', 'Failed to save glue script']], {
      pad: false,
      withBarrel: false,
    });
    try {
      const r = spawnGuard(root);
      check(r.code === 1, `结构塌方应红，实际 exit=${r.code}；${r.out}`);
      check(/结构红/.test(r.out), `应点名结构红；${r.out}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  console.log(`check-i18n-zh-translation selftest：${cases.length - failed}/${cases.length} 通过`);
  return failed === 0 ? 0 : 1;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.selftest) {
  process.exit(runSelftest());
} else {
  process.exit(runMain(opts.root));
}
