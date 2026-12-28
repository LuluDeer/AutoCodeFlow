#!/usr/bin/env node
/** S9 设置页纯逻辑自检：作用域归一化、扩展条目、信任门槛、桥降级与双语文案。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

function loadTs(file, deps = {}) {
  const source = readFileSync(resolve(here, file), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`settings selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

let passed = 0;
const check = (condition, message) => {
  assert.ok(condition, message);
  passed += 1;
};

const model = loadTs('extension-model.ts');
const bridge = loadTs('bridge.ts');
const texts = loadTs('texts.ts', {
  '../../i18n': {
    createCfgTexts: () => (key) => `cfg:${key}`,
  },
});

// ① 作用域：缺桥也补齐本地用户 / 两个工作区 / 远端只读占位。
const targets = model.normalizeTargets([
  { id: 'ws-x', label: 'Project X', kind: 'workspace' },
  { id: 'bad', kind: 'workspace' },
  { label: 'no id' },
  null,
]);
check(targets.map((t) => t.id).join(',') === 'ws-x,bad,local-user,workspace-a,workspace-b,remote',
  '作用域归一化补齐缺省项且去重');
check(targets[1].label === 'bad' && targets[2].label === 'settings.scope.user',
  '空 label 回落 id，缺省 label 走局部文案 key');
check(model.normalizeTargets('not-array').length === 4, '非法返回值回落四个缺省作用域');

// ② 扩展条目：字符串/对象/enabled/status/error 全部宽松归一化。
const items = model.normalizeResourceList([
  'mcp-a',
  { id: 'p1', label: 'Plugin One', enabled: false, status: 'disabled', source: 'workspace' },
  { id: 'h1', name: 'Hook One', status: 'failed', error: 'boom', source: 'workspace' },
  null,
  { id: '', name: '' },
]);
check(items.length === 3, '空值与空 id 被丢弃');
check(items[0].name === 'mcp-a' && items[0].status === 'active', '字符串条目转 active 项');
check(items[1].enabled === false && items[1].status === 'inactive', 'disabled 映射为停用态');
check(items[2].status === 'error' && items[2].error === 'boom', '错误文本可见');
check(items[2].source === 'workspace', '对象条目保留来源字段');

// ③ 工作区 hook 首次出现必须显式信任。
const workspace = targets.find((t) => t.id === 'workspace-a');
const user = targets.find((t) => t.id === 'local-user');
const hook = items[2];
check(model.needsTrustConfirmation('hooks', workspace, hook) === true, '工作区未信任 hook 需要确认');
check(model.needsTrustConfirmation('hooks', workspace, { ...hook, trusted: true }) === false, '已信任后不再要求确认');
check(model.needsTrustConfirmation('hooks', user, hook) === false, '本地用户 hook 不需要信任门槛');
check(model.needsTrustConfirmation('mcp', workspace, hook) === false, '非 hook 类型不走信任门槛');

// ④ 保存载荷：JSON 配置解析，失败按原文保留。
const payload = model.resourcePayload(items[1], {
  name: 'Renamed', description: 'desc', config: '{"url":"http://localhost"}',
});
check(payload.id === 'p1' && payload.name === 'Renamed' && payload.description === 'desc', '编辑载荷保留 id 并覆盖文本字段');
check(payload.config?.url === 'http://localhost', 'JSON 配置解析为对象');
check(model.resourcePayload(null, { name: 'new', config: '{bad' }).config === '{bad', '非法 JSON 原文保留');

// ⑤ 信封解析与可选桥降级。
check(bridge.unwrapEnvelope({ ok: false, error: 'bad' }).error === 'bad', 'ok:false 错误透传');
check(bridge.unwrapEnvelope({ ok: true, data: [1, 2] }).data.length === 2, 'ok:true 解包 data');
check(bridge.unwrapEnvelope([1, 2]).ok === true, '非信封返回值按数据处理');
check(bridge.isBridgeReady(['listMcpServers'], { listMcpServers: async () => [] }) === true, '方法齐全判为就绪');
check(bridge.isBridgeReady(['listMcpServers'], {}) === false, '缺方法判为未就绪');

Object.defineProperty(globalThis, 'window', {
  value: { electronAPI: undefined }, configurable: true, writable: true,
});
const missing = await bridge.callBridge('listMcpServers');
check(!missing.ok && missing.error === bridge.NEWER_CLIENT, '缺桥返回 NEWER_CLIENT 而不抛错');

let forwarded = null;
const fakeApi = {
  listMcpServers: async (arg) => {
    forwarded = arg;
    return { ok: true, data: [{ id: 'one' }] };
  },
  deleteMcpServer: async () => { throw new Error('boom'); },
};
const ok = await bridge.callBridge('listMcpServers', ['workspace-a'], fakeApi);
check(ok.ok === true && ok.data[0].id === 'one', '信封 data 被解包');
check(forwarded === 'workspace-a', '调用参数被转发');
const thrown = await bridge.callBridge('deleteMcpServer', ['one'], fakeApi);
check(thrown.ok === false && /boom/.test(thrown.error ?? ''), 'IPC reject 变成结构化错误');

// ⑥ 局部双语表：新增键走 zh/en，未登记键回落既有 cfg 表。
check(/MCP/.test(textsZh('settings.ext.mcp')), '中文新增文案生效');
check(/MCP/.test(textsEn('settings.ext.mcp')), '英文新增文案生效');
check(textsZh('cfg.conn.title') === 'cfg:cfg.conn.title', '未登记键回落既有文案入口');

// ⑦ 三层定位 IA：基础设置 / Agent 能力 / 执行器与运维覆盖 11 区，偏好即时保存、运维显式保存。
const modelView = loadTs('model.ts', {
  'lucide-react': new Proxy({}, { get: () => () => null }),
});
const grouped = modelView.NAV_GROUPS.flatMap((group) => group.viewIds).sort();
const allViews = modelView.VIEWS.map((view) => view.id).sort();
check(grouped.join(',') === allViews.join(','), '三层导航分组覆盖全部 11 区且不重复');
check(modelView.NAV_GROUPS.length === 3 && modelView.NAV_GROUPS.every((group) => group.viewIds.length >= 2),
  '三层分组均包含 2 项以上，无孤立分组');
check(modelView.NAV_GROUPS[1].viewIds.includes('mcp')
  && modelView.NAV_GROUPS[1].viewIds.includes('skills')
  && modelView.NAV_GROUPS[1].viewIds.includes('hooks'), 'MCP/技能/钩子提升为 Agent 能力一等一级导航');
check(modelView.VIEW_FIELD_KEYS.appearance.includes('themeMode')
  && modelView.VIEW_FIELD_KEYS.appearance.includes('uiFontSize'), '主题与字号归属独立外观页');
check(modelView.DIRTY_VIEW_FIELD_KEYS.general.length === 0
  && modelView.DIRTY_VIEW_FIELD_KEYS.connection.includes('adminApiUrl'), '偏好项走即时保存，运维项走显式保存');
check(modelView.VIEW_FIELD_KEYS.general.includes('gitWriteEnabled')
  && modelView.FIELD_LABEL_KEYS.some(([field, key]) => field === 'gitWriteEnabled' && key === 'settings.general.gitWriteTitle'),
  'R14 Git 写权限开关归属常规页并接入搜索/字段标签');
check(textsZh('settings.general.gitWriteTitle') === '允许本地 Git 写操作'
  && textsEn('settings.general.gitWriteTitle') === 'Allow local Git write operations',
  'R14 Git 写权限开关文案 zh/en 成对');
const generalSrc = readFileSync(resolve(here, 'GeneralSection.tsx'), 'utf8');
check(generalSrc.includes('field="gitWriteEnabled"')
  && generalSrc.includes('checked={form.gitWriteEnabled !== false}')
  && generalSrc.includes('instantSave({ gitWriteEnabled: value })')
  && generalSrc.includes('data-testid="cfg-git-write-enabled"')
  && generalSrc.includes("settings.general.groupPrefs"),
  'R14 Git 写权限开关位于常规页偏好组，默认开启，切换走 instantSave');
check(modelView.legacySectionToView('localModel') === 'models'
  && modelView.legacySectionToView('python') === 'system'
  && modelView.legacySectionToView('extensions') === 'mcp'
  && modelView.legacySectionToView('data') === 'system', '旧分区 id 正确映射到新视图');
check(textsZh('settings.nav.backToWorkbench') === '返回工作台', '中文「返回工作台」入口文案');
check(textsEn('settings.nav.backToWorkbench') === 'Back to workbench', '英文返回入口文案');

// ⑧ C15：macOS 的 gui 能力诚实边界 —— 设置页必须给出只读说明与替代能力。
// 这里钉的是「界面真的接了这条文案」：删掉说明段落、或把判据换回"永远可用"，
// 下面的断言会红（不是只验了文案表里有字）。
const agentPartsSrc = readFileSync(resolve(here, 'agent-section-parts.tsx'), 'utf8');
check(
  agentPartsSrc.includes('data-testid="agent-gui-platform-note"')
  && agentPartsSrc.includes('settings.agent.guiUnsupportedNote')
  && agentPartsSrc.includes('settings.agent.capAppsUnsupportedMac')
  && agentPartsSrc.includes('guiSupportedOnHostPlatform'),
  'C15：能力矩阵在 macOS 标 GUI 不可用并渲染只读说明',
);
const guiNoteZh = textsZh('settings.agent.guiUnsupportedNote');
check(
  guiNoteZh.includes('macOS 暂不支持本机 GUI 自动化')
  && guiNoteZh.includes('browser')
  && guiNoteZh.includes('filesystem')
  && guiNoteZh.includes('本地文件问答'),
  'C15：中文说明点名 macOS 并列出 browser/filesystem/本地文件问答',
);
check(
  textsEn('settings.agent.guiUnsupportedNote').includes('not supported on macOS')
  && textsEn('settings.agent.capAppsUnsupportedMac') === 'Unavailable (macOS)'
  && textsZh('settings.agent.capAppsUnsupportedMac') === '不可用（macOS）',
  'C15：GUI 平台说明 zh/en 成对',
);

console.log(`✔ S9 settings selftest：${passed} 条断言通过`);

function textsZh(key) {
  return texts.createSettingsTexts('zh')(key);
}

function textsEn(key) {
  return texts.createSettingsTexts('en')(key);
}
