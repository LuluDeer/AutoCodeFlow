/** 真实步骤标题、分组及脱敏，React 仅替身到折叠头；不代替浏览器交互验收。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

function load(path, deps = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    },
  });
  const result = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(deps, name), `缺少依赖 ${name}`);
    return deps[name];
  }, result);
  return result;
}

function createElement(type, props, ...children) {
  return { type, props: props ?? {}, children: children.flat().filter(Boolean) };
}
const texts = load('./texts-step-row.ts', { '../i18n': { getRendererLocale: () => 'zh' } });
const viewModel = load('./view-model.ts', {
  './types': { RELAY_MODEL_ID: '__relay__' }, './context-budget': load('./context-budget.ts'),
  './followup-texts': { tFollow: (key) => key },
});
const { StepGroupRow } = load('./components/shared-step-row.tsx', {
  react: { createElement, useState: (value) => [value, () => {}] },
  'lucide-react': createLucideStub(createElement), '../../ui': createUiStub(createElement),
  '../view-model': viewModel, '../texts-step-row': texts,
  './step-row-human': load('./components/step-row-human.ts', { '../texts-step-row': texts }),
  '../api': {}, '../texts': {}, '../texts-result': {}, '../texts-context': {}, './step-row-parts': {},
});

const step = (summary, status) => ({
  kind: 'tool', summary, toolName: 'run_command',
  toolPart: { tool: 'run_command', status, input: 'private input', output: 'private output' },
});
const done = step('读取依赖清单', 'ok');
const failed = step('npm install 安装依赖失败', 'error');
const running = step('执行本地检查', 'running');
const cancelled = step('手动取消了导出', 'error');
const header = (steps) => {
  const row = StepGroupRow({ steps, open: false, headerExtra: 'status' });
  assert.equal(row.children.length, 1, '折叠时不挂载步骤列表');
  const summary = row.children[0];
  assert.equal(summary.type, 'summary');
  assert.equal(summary.props['aria-expanded'], false);
  const child = (id) => summary.children.find((item) => item.props?.['data-testid'] === id);
  return { action: child('step-group-action'), status: child('step-group-summary') };
};

const error = header([done, cancelled, failed]);
assert.equal(error.action.children[0], failed.summary, '取消不冒充失败，失败动作优先于计数');
assert.match(error.status.props.className, /sr-only/, '失败徽标旁不再重复显示失败次数');
assert.equal(header([done, running]).action.children[0], running.summary);
assert.equal(header([done, done]).action, undefined, '成功历史只显示一条摘要');
assert.equal(header([done, cancelled]).action, undefined, '取消不展示为失败');
assert.equal(header([done, step('run_command npm test --watch', 'error')]).action.children[0], '运行命令');
assert.equal(header([done, step('运行失败 token=abcdef', 'error')]).action.children[0], '运行失败 token=[redacted]');
assert.equal(header([step('运行失败 token=abcdef', 'error')]).status.children[0], '运行失败 token=[redacted]');
console.log('flow-reading: 折叠组的动作、状态、取消分流、脱敏通过');
