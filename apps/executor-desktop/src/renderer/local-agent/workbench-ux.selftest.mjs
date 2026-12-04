/**
 * 工作台 UX 自检：旧最小 React stub 树断言已删除（无法证明 DOM/焦点/可见性）。
 * 抽屉焦点、审批跳转、窄屏断点、深浅色与键盘路径统一由 e2e/workbench-ux.spec.js
 * 在真实 Electron DOM 上断言；这里保留新 IA 文案可解析的真执行检查。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const file = resolve(here, 'texts.ts');
const js = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const mod = { exports: {} };
const text = (key, ...args) => key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
  if (spec === '../i18n') return { resolveRendererLocale: () => 'zh', createCfgTexts: () => text };
  throw new Error(`workbench-ux selftest: 未注入依赖 ${spec}`);
});

const keys = [
  'localWb4.landing.title', 'localWb4.landing.placeholder', 'localWb4.landing.start',
  'localWb4.action.details', 'localWb4.execution.view', 'localWb4.execution.hide',
  'localWb4.conversation.you', 'localWb4.conversation.agent', 'localWb4.approval.title',
  'localWb4.connection.online', 'localWb4.connection.offline',
];
for (const key of keys) {
  assert.notEqual(mod.exports.lt(key), key, `${key} 中文文案可解析`);
}
console.log(`工作台 UX 文案自检: ${keys.length} keys passed（DOM 行为见 e2e/workbench-ux.spec.js）`);
