/** R16：preload 审批事实投影白名单自检（不依赖 Electron；内存装载 preload/index.ts 的真实投影分支）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}, sourceOverride) {
  const sourceText = sourceOverride ?? readFileSync(file, 'utf8');
  const output = ts.transpileModule(sourceText, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
    fileName: file,
  }).outputText;
  const loaded = { exports: {} };
  new Function('exports', 'module', 'require', output)(loaded.exports, loaded, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`approval-facts selftest 出现未注入依赖 ${spec}`);
  });
  return loaded.exports;
}

const preloadFile = resolve(root, '..', '..', 'preload', 'index.ts');
const electronMock = {
  contextBridge: { exposeInMainWorld: () => undefined },
  ipcRenderer: { sendSync: () => null, on: () => () => undefined, invoke: async () => ({}) },
};
const preload = loadTsModule(preloadFile, {
  electron: electronMock,
  './bridge-args': loadTsModule(resolve(root, '..', '..', 'preload', 'bridge-args.ts')),
  './local-app-control-view': loadTsModule(resolve(root, '..', '..', 'preload', 'local-app-control-view.ts')),
  '../main/switch-tab-buffer': loadTsModule(resolve(root, '..', '..', 'main', 'switch-tab-buffer.ts')),
}, `${readFileSync(preloadFile, 'utf8')}\nexport { projectLocalApproval };\n`);

const approval = (extra) => preload.projectLocalApproval({
  key: 'ap-1', title: '审批', detail: '详情', createdAt: '2026-01-01T00:00:00.000Z', status: 'granted', ...extra,
});

// R16：审批事实投影白名单（optionIds / 指纹 / 摘要 / 决定人 / 路径）；未知字段不泄。
const facts = approval({
  optionIds: ['grant_once', 'grant_once', 'deny', 'bad id', 42, 'x'.repeat(60)],
  policyFingerprint: 'abc123def456',
  argsDigest: '0123456789abcdef',
  decidedBy: 'local',
  decidedAt: '2026-01-01T00:00:00.000Z',
  affectedPaths: ['src/a.ts', 'src/a.ts', '/abs/path', '../escape', 'C:/tmp/x', 'docs/readme.md'],
  secret: 'should-not-leak',
});
assert.deepEqual(facts.optionIds, ['grant_once', 'deny'], 'optionIds 去重 + 过滤非法 id');
assert.equal(facts.policyFingerprint, 'abc123def456');
assert.equal(facts.argsDigest, '0123456789abcdef');
assert.equal(facts.decidedBy, 'local');
assert.equal(facts.decidedAt, '2026-01-01T00:00:00.000Z');
assert.deepEqual(facts.affectedPaths, ['src/a.ts', 'docs/readme.md'], '受影响路径走相对路径白名单');
assert.equal('secret' in facts, false, '未知字段不进入投影');
assert.equal(approval({}).optionIds, undefined, '缺 optionIds 保持 undefined（读侧据此降级）');
assert.equal(approval({ optionIds: 'grant_once' }).optionIds, undefined, '非数组 optionIds 不投影');
assert.equal(approval({ policyFingerprint: 'has space' }).policyFingerprint, undefined, '非法指纹不投影');
assert.equal(approval({ decidedAt: 'not-a-date' }).decidedAt, undefined, '非法时间不投影');
console.log('ok - approval facts projection (R16)');
