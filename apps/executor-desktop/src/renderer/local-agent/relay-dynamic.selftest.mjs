/**
 * renderer 侧 P0 回归：relayReady 判据读真实中继四元组，不再拿 adminApiUrl 非空猜。
 * 不跑 tsc/vite：typescript.transpileModule + 内存求值，纯函数直接断言。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const source = readFileSync(resolve(root, 'view-model.ts'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: 'view-model.ts',
}).outputText;
const mod = { exports: {} };
const budgetJs = ts.transpileModule(
  readFileSync(resolve(root, 'context-budget.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: 'context-budget.ts' },
).outputText;
const budgetMod = { exports: {} };
new Function('exports', 'module', 'require', budgetJs)(
  budgetMod.exports, budgetMod, () => { throw new Error('unexpected dep'); },
);
new Function('exports', 'module', 'require', js)(
  mod.exports,
  mod,
  (spec) => {
    if (spec === './types') return { RELAY_MODEL_ID: '__relay__' };
    if (spec === './context-budget') return budgetMod.exports;
    if (spec === './followup-texts') return { tFollow: (key) => key };
    throw new Error(`relay-dynamic selftest 出现未注入依赖 ${spec}`);
  },
);
const vm = mod.exports;

const ready = {
  adminApiUrl: 'http://127.0.0.1:3105',
  executorToken: '••••••', // config:get 的脱敏掩码：非空即证明信封存在
  executorAddressPublic: '127.0.0.1:8002',
  workDir: '/tmp/workspace',
};

assert.equal(vm.relayConfigReady(ready), true);
assert.equal(vm.relayConfigReady(null), false);
assert.equal(vm.relayConfigReady({ adminApiUrl: ready.adminApiUrl }), false, 'URL 非空不再是 ready');
assert.equal(vm.relayConfigReady({ ...ready, executorToken: '' }), false, '缺 token 不展示 relay');
assert.equal(vm.relayConfigReady({ ...ready, workDir: '  ' }), false, '缺 workDir 不展示 relay');
assert.equal(
  vm.relayConfigReady({ ...ready, executorAddressPublic: '', executorHost: '127.0.0.1', executorPort: 8002 }),
  true,
  'host+port 可替代公网地址',
);
assert.equal(
  vm.relayConfigReady({ ...ready, executorAddressPublic: '', executorHost: '', executorPort: 0 }),
  false,
);
assert.equal(
  vm.isPlatformConfigured({ adminApiUrl: ready.adminApiUrl }),
  true,
  '旧平台判据保持原语义，其它调用方不受影响',
);

const apiSource = readFileSync(resolve(root, 'api.ts'), 'utf8');
const start = apiSource.indexOf('export async function isPlatformConnected');
const end = apiSource.indexOf('export function subscribeLocalAgentEvent', start);
assert.ok(start > 0 && end > start, 'api.ts 必须导出 isPlatformConnected');
const fn = apiSource.slice(start, end);
assert.match(fn, /relayConfigReady\(cfg\)/, 'isPlatformConnected 必须读真实中继字段');
assert.doesNotMatch(fn, /isPlatformConfigured/, '不得再用 adminApiUrl 非空判 relayReady');

console.log('local-agent/relay-dynamic renderer selftest ok (9 assertions + static guard)');
