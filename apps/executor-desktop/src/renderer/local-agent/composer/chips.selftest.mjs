import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const file = resolve(here, 'chips.ts');
const js = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file,
  compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 },
}).outputText;
const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

assert.deepEqual(mod.mergeComposerPaths(['b'], ['a', 'b', 'c']), ['b', 'a', 'c'], 'picker 在前、正文提及去重保序');
assert.deepEqual(mod.mergeComposerPaths([], ['README.md']), ['README.md'], '仅正文提及');
assert.deepEqual(mod.mergeComposerPaths(['README.md'], []), ['README.md'], '仅 picker 勾选');
assert.deepEqual(mod.mergeComposerPaths(null, undefined), [], '空值安全');
assert.deepEqual(mod.mergeComposerPaths([' a ', 'a', '', 42], ['b']), ['a', 'b'], 'trim/坏值/去重');
const hook = readFileSync(resolve(here, 'useComposerCore.ts'), 'utf8');
assert.ok(hook.includes('mergeComposerPaths('), 'hook 使用统一路径归并');
assert.ok(hook.includes('effectivePaths.map((path)'), 'UI chips 覆盖 picker 勾选');
console.log('composer-chips selftest ok (7 checks)');
