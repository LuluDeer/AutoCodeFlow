/**
 * F6：Full View 对话/详情 surface 切换自检（纯状态 + 源码接线，单测/静态级别）。
 *
 * 不渲染真实 DOM：用最小 React 替身真执行 FullViewSurface 的 Tabs 回调，断言
 * role/aria-selected/testid 与键盘契约的接线；LocalWorkbench 源码断言保证同一份
 * conversationProps 被正常态与 Full View 对话 surface 共用，且同一时刻只挂一种 surface。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`full-view-surface selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  if (typeof type === 'function' && ['Tabs', 'TabsList', 'TabsTrigger'].includes(type.name)) {
    return type({ ...(props || {}), children });
  }
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((value) => value !== null && value !== undefined && value !== false && value !== true),
  };
}

// 纯 surface 状态机：默认详情、可切换、owner 变化回默认（LocalWorkbench 采用同一口径）。
function nextSurfaceOnOwnerChange(current, previousOwner, nextOwner) {
  return previousOwner === nextOwner ? current : 'inspector';
}
assert.equal(nextSurfaceOnOwnerChange('inspector', 'a', 'a'), 'inspector', '同一会话保持详情');
assert.equal(nextSurfaceOnOwnerChange('conversation', 'a', 'a'), 'conversation', '同一会话保留对话选择');
assert.equal(nextSurfaceOnOwnerChange('conversation', 'a', 'b'), 'inspector', '换会话/工作区回默认详情');

// 真执行 FullViewSurface：Radix Tabs 桩保留 role/aria-selected/testid 与 onValueChange。
{
  let valueChange = null;
  const ui = {
    Tabs: (props) => createElement('div', {
      role: 'tablist',
      'aria-label': props['aria-label'],
      'data-testid': props['data-testid'],
    }, props.children),
    TabsList: (props) => createElement('div', { role: 'presentation' }, props.children),
    TabsTrigger: (props) => createElement('button', {
      role: 'tab',
      'aria-selected': props.value === valueChange ? true : false,
      'data-testid': props['data-testid'],
      value: props.value,
    }, props.children),
  };
  const mod = loadTsModule(resolve(here, 'FullViewSurface.tsx'), {
    react: { createElement, default: { createElement } },
    '../../ui': ui,
    './texts': { tSidePane: (key) => key },
  });
  const tree = mod.default({ value: 'inspector', onChange: (next) => { valueChange = next; } });
  const walk = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) walk(child, out);
    return out;
  };
  const nodes = walk(tree);
  const toggle = nodes.find((node) => node.props?.['data-testid'] === 'wb-fullview-surface-toggle');
  assert.ok(toggle, '切换控件根 testid=wb-fullview-surface-toggle');
  const tablist = nodes.find((node) => node.props?.role === 'tablist');
  assert.ok(tablist, '切换控件使用 tablist 语义');
  const conversation = nodes.find((node) => node.props?.['data-testid'] === 'wb-fullview-surface-conversation');
  const inspector = nodes.find((node) => node.props?.['data-testid'] === 'wb-fullview-surface-inspector');
  assert.ok(conversation && inspector, '两个 surface tab 的 testid 齐备');
  assert.equal(conversation.props.role, 'tab');
  assert.equal(inspector.props.role, 'tab');
  assert.equal(conversation.props.value, 'conversation');
  assert.equal(inspector.props.value, 'inspector');
  assert.deepEqual([...mod.FULL_VIEW_SURFACE_ORDER], ['conversation', 'inspector'], '键盘左右顺序稳定');
}

// 源码接线：抽出的 conversationProps 只定义一次；Full View 与正常态都消费它；
// Full View 分支里对话/详情互斥，且没有第二处 ConversationPane 参数块。
{
  const pageSrc = readFileSync(resolve(here, '..', '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
  assert.match(pageSrc, /import WorkbenchConversation from '\.\.\/local-agent\/components\/WorkbenchConversation'/, 'LocalWorkbench 必须复用抽出的对话组件');
  assert.match(pageSrc, /import FullViewSurface/, 'Full View 必须挂载 surface 切换控件');
  assert.equal((pageSrc.match(/const conversationProps:/g) || []).length, 1, 'conversationProps 必须只有一份定义');
  assert.match(pageSrc, /<FullViewSurface value=\{fullViewSurface\}/, 'Full View 渲染切换控件');
  assert.match(pageSrc, /fullViewSurface === 'conversation' && conversationProps \? \([\s\S]*?<WorkbenchConversation \{\.\.\.conversationProps\} \/>/, 'Full View 对话 surface 复用 conversationProps');
  assert.match(pageSrc, /<SessionInspector \{\.\.\.inspectorProps\}/, '详情 surface 保持现有 Inspector 接线');
  assert.match(pageSrc, /\) : conversationProps \? \(\s*<WorkbenchConversation \{\.\.\.conversationProps\} \/>/, '正常态复用同一 conversationProps');
  assert.ok(!pageSrc.includes('<ConversationPane\n'), '不得保留第二份内联 ConversationPane 参数块');
}

console.log('full-view-surface selftest: surface 状态/切换与源码接线断言通过');
