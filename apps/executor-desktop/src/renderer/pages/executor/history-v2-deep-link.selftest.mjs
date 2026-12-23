/**
 * 历史 V2 深链纯函数 + 页面接线自检。
 * 运行：node apps/executor-desktop/src/renderer/pages/executor/history-v2-deep-link.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require(resolve(here, '../../../../node_modules/typescript'));

let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepStrictEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

function loadTs(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`history-v2-deep-link selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const historyNav = loadTs(resolve(here, '../history/history-nav.ts'));
const historyCursor = loadTs(resolve(here, '../history/history-cursor.ts'), { './history-nav': historyNav });
const deepLink = loadTs(resolve(here, 'history-v2-deep-link.ts'), { '../history/history-cursor': historyCursor });

const rec = (executionId, startTime) => ({ executionId, startTime });

// ① 已加载：直接命中，不触发翻页。
{
  const records = [rec('exec-1', 100), rec('exec-2', 50)];
  let calls = 0;
  const result = await deepLink.pageV2UntilFound({
    executionId: 'exec-1', records, cursor: null,
    fetchPage: async () => { calls += 1; return { records: [] }; },
  });
  eq(result.status, 'found', '已加载目标直接命中');
  eq(calls, 0, '命中已加载记录不翻页');
  eq(result.pages, 0, '零页');
}

// ② 翻页直到命中：去重、游标推进、hasMore 透传。
{
  const records = [rec('exec-1', 100), rec('exec-2', 50)];
  const pages = [
    { records: [rec('exec-3', 10), rec('exec-2', 50)], nextBefore: 'cursor-2', hasMore: true },
    { records: [rec('exec-9', 5), rec('exec-0', 1), rec('exec-9', 5)], nextBefore: 'cursor-3', hasMore: false },
  ];
  const calls = [];
  const result = await deepLink.pageV2UntilFound({
    executionId: 'exec-0', records, cursor: 'cursor-1',
    fetchPage: async (before) => { calls.push(before); return pages.shift(); },
  });
  eq(calls, ['cursor-1', 'cursor-2'], '按服务端游标逐页请求');
  eq(result.status, 'found', '第二页命中');
  eq(result.pages, 2, '翻了两页');
  eq(result.records.map((record) => record.executionId), ['exec-1', 'exec-2', 'exec-3', 'exec-9', 'exec-0'], '累计去重保序');
  eq(result.cursor, 'cursor-3', '命中后回传最新游标');
  eq(result.hasMore, false, 'hasMore 透传');
}

// ③ 找不到 / 游标不前进 / 错误 / 页数上限：都得停，不挂 UI。
{
  const missing = await deepLink.pageV2UntilFound({
    executionId: 'nope', records: [rec('exec-1', 100)], cursor: 'c1',
    fetchPage: async () => ({ records: [rec('exec-2', 10)], nextBefore: null, hasMore: false }),
  });
  eq(missing.status, 'missing', '无更多即 missing');
  eq(missing.pages, 1, '只请求一页');

  const stuck = await deepLink.pageV2UntilFound({
    executionId: 'nope', records: [rec('exec-1', 100)], cursor: 'c1',
    fetchPage: async () => ({ records: [rec('exec-2', 10)], nextBefore: 'c1', hasMore: true }),
  });
  eq(stuck.status, 'missing', '游标不前进即停');
  eq(stuck.pages, 1, '不重复拉同一页');

  const failed = await deepLink.pageV2UntilFound({
    executionId: 'nope', records: [rec('exec-1', 100)], cursor: 'c1',
    fetchPage: async () => { throw new Error('ipc boom'); },
  });
  eq(failed.status, 'error', '读取异常归 error');
  ok(failed.error.includes('ipc boom'), '错误原文保留');

  let calls = 0;
  const capped = await deepLink.pageV2UntilFound({
    executionId: 'nope', records: [rec('exec-1', 100)], cursor: 'c1', maxPages: 2,
    fetchPage: async (before) => {
      calls += 1;
      return { records: [rec(`exec-x${calls}`, 1)], nextBefore: `c${calls + 1}`, hasMore: true };
    },
  });
  eq(capped.status, 'missing', '上限内未命中');
  eq(calls, 2, 'maxPages 硬上限');
  eq(capped.hasMore, true, '停止时如实保留 hasMore');

  const noCursor = await deepLink.pageV2UntilFound({
    executionId: 'nope', records: [], cursor: null,
    fetchPage: async () => ({ records: [] }),
  });
  eq(noCursor.pages, 0, '空记录且无游标不请求');
}

// ④ 页面接线：监听 TAB_SWITCH_EVENT、复用白名单解析、翻页 helper、落选中。
{
  const page = readFileSync(resolve(here, 'HistoryPageV2.tsx'), 'utf8');
  const hook = readFileSync(resolve(here, 'use-history-v2-deep-link.ts'), 'utf8');
  ok(page.includes('useHistoryV2DeepLink'), '页面挂载深链 hook');
  ok(hook.includes("from '../../tab-switch'") && hook.includes('TAB_SWITCH_EVENT'), '监听白名单切页事件');
  ok(hook.includes('window.addEventListener(TAB_SWITCH_EVENT'), '注册事件监听');
  ok(hook.includes('historyDeepLinkFromDetail') && hook.includes('resolveHistoryDeepLink'), '复用既有深链解析');
  ok(hook.includes('pageV2UntilFound'), '窗口外目标自动翻页');
  ok(hook.includes('setSelectedId(link.executionId)') && hook.includes('setSelectedId(pendingId)'), '命中后选中 executionId');
  ok(hook.includes('setStatus(\'all\')') && hook.includes('setQuery(\'\')'), '命中后清筛选/搜索，确保目标可见');
}

console.log(`history-v2-deep-link selftest: ${checks} checks passed`);
