/**
 * R5 终端 tab id helper 独立自检：与主进程同一格式与失败语义。
 * 运行：node src/renderer/local-agent/terminal-session-id.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;
const source = readFileSync(resolve(here, 'terminal-session-id.ts'), 'utf8');
const js = ts.transpileModule(source, {
  fileName: 'terminal-session-id.ts',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const mod = { exports: {} };
new Function('exports', 'module', 'require', js)(mod.exports, mod, () => { throw new Error('helper 不应有运行时依赖'); });

const { makeTabTerminalSessionId: make, parseTabTerminalSessionId: parse } = mod.exports;

assert.equal(make('abc', 1), 'abc', '第一 tab 保留 base');
assert.equal(make('abc', 2), 'abc::tab::2');
assert.equal(make('abc', 3), 'abc::tab::3');
assert.equal(make('abc', 4), 'abc::tab::4');
assert.equal(make('  abc  ', 2), null, 'base 首尾空白不自动清理，与主进程一致');
assert.equal(make('a/b', 2), null, '路径分隔符不是合法 base');
assert.equal(make('a:b', 2), null, '冒号不是合法 base');
assert.equal(make('a'.repeat(128), 2), `${'a'.repeat(128)}::tab::2`, '128 字符 base 仍合法');
assert.equal(make('a'.repeat(129), 2), null, '超长 base 非法');
for (const bad of [0, 5, -1, 1.5, NaN]) assert.equal(make('abc', bad), null, `index=${String(bad)} 非法`);
for (const bad of ['', '   ', null, undefined, 42]) assert.equal(make(bad, 2), null, `base=${String(bad)} 非法`);

assert.deepEqual(parse('abc'), { baseSessionId: 'abc', index: 1 }, 'base-only 归一为 index 1');
assert.deepEqual(parse('abc::tab::1'), { baseSessionId: 'abc', index: 1 });
assert.deepEqual(parse('abc::tab::4'), { baseSessionId: 'abc', index: 4 });
for (const bad of ['', '   ', null, undefined, 42, 'abc::tab::0', 'abc::tab::5', 'abc::tab::x', '::tab::2', 'abc::tab::', 'abc::tab::2::tab::3', 'a/b', 'a:b', 'a'.repeat(129)]) {
  assert.equal(parse(bad), null, `fullId=${String(bad)} 非法`);
}

console.log('terminal-session-id selftest: all checks passed');
