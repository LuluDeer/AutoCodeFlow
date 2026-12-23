import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const file = resolve(here, 'action-state.ts');
const js = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file,
  compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 },
}).outputText;
const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

assert.equal(mod.composerActionDisabled({ active: false, canCancel: false, canSubmitOverride: true, sendDisabled: true }), false, '可提交覆盖优先于旧 sendDisabled');
assert.equal(mod.composerActionDisabled({ active: false, canCancel: false, canSubmitOverride: false, sendDisabled: false }), true, '不可提交不可被旧 sendDisabled 洗白');
assert.equal(mod.composerActionDisabled({ active: false, canCancel: false, sendDisabled: true }), true, '未传覆盖时回落 sendDisabled=true');
assert.equal(mod.composerActionDisabled({ active: false, canCancel: false, sendDisabled: false }), false, '未传覆盖时回落 sendDisabled=false');
assert.equal(mod.composerActionDisabled({ active: true, canCancel: true, sendDisabled: true }), false, '运行态允许取消');
assert.equal(mod.composerActionDisabled({ active: true, canCancel: false, sendDisabled: false }), true, '运行态不可取消则禁用');
const toolbar = readFileSync(resolve(here, '../components/ComposerToolbar.tsx'), 'utf8');
assert.ok(toolbar.includes('composerActionDisabled('), 'Toolbar 必须复用纯判据');
console.log('composer-action-state selftest ok (6 checks)');
