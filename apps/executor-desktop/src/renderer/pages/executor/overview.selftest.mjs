/** 执行器总览页局部自检：只覆盖本页文案表与纯视图子组件，不触碰其它切片。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const { createUiStub, createLucideStub } = await import('../../local-agent/selftest-ui-stub.mjs');
const here = resolve(import.meta.dirname);
let locale = 'zh';

function loadTs(file, deps = {}) {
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
    throw new Error(`overview selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}
const texts = loadTs(resolve(here, 'overview-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale },
});
const parts = loadTs(resolve(here, 'overview-parts.tsx'), {
  react: { __esModule: true, default: React },
  '../../ui': createUiStub(React.createElement),
  'lucide-react': createLucideStub(React.createElement),
  './overview-texts': texts,
});
const markup = (Component, props) => renderToStaticMarkup(React.createElement(Component, { ...props, t: texts.lt }));

// ① zh/en 键位严格对齐，且局部 lt 真的跟随 locale。
{
  const source = readFileSync(resolve(here, 'overview-texts.ts'), 'utf8');
  const keys = (block) => new Set([...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]));
  const zh = source.slice(source.indexOf('const ZH'), source.indexOf('const EN'));
  const en = source.slice(source.indexOf('const EN'), source.indexOf('export type'));
  assert.deepEqual([...keys(zh)].sort(), [...keys(en)].sort(), 'zh/en 键位必须一一对应');
  assert.equal(texts.lt('overview.title'), '执行器总览');
  assert.equal(texts.lt('overview.health.detail.port', 8231), '端口 8231');
  locale = 'en';
  assert.equal(texts.lt('overview.title'), 'Executor overview');
  assert.equal(texts.lt('overview.health.detail.port', 8231), 'Port 8231');
  locale = 'zh';
}

// ② 状态带：紧凑排布、降级为 —、起停按钮按运行态互斥、不再重复「今日执行」。
{
  const html = markup(parts.StatusBelt, {
    state: 'online', center: 'ok', agent: 'on', port: 8231, running: 2, limit: 4,
    centerHost: 'platform.local:8443', updated: '10:42', canStart: false, canStop: true,
    acting: null, bridgeMissing: false, onStart() {}, onStop() {}, onRefresh() {},
  });
  assert.ok(html.includes('data-testid="overview-status-belt"'));
  assert.ok(html.includes('>在线<') && html.includes('8231') && html.includes('2/4'));
  assert.ok(html.includes('platform.local:8443') && html.includes('运行中'));
  assert.ok(!html.includes('今日执行'), '今日执行只由 KpiRow 说一次');
  assert.ok(html.includes('data-testid="overview-stop"'));
  const missing = markup(parts.StatusBelt, {
    state: 'unknown', center: 'unknown', agent: 'unknown', port: null, running: null, limit: null,
    centerHost: '', updated: '—', canStart: false, canStop: false, acting: null, bridgeMissing: true,
    onStart() {}, onStop() {}, onRefresh() {},
  });
  assert.ok(missing.includes('—'));
  assert.ok(missing.includes('disabled=""'), '缺桥时按钮必须禁用');
}

// ③ KPI / 健康矩阵：数字克制、四列、异常行只提高对比而不滥用红色。
{
  const kpi = markup(parts.KpiRow, { total: null, success: 3, failed: 1, running: 0 });
  for (const id of ['total', 'success', 'failed', 'running']) {
    assert.ok(kpi.includes(`data-testid="overview-kpi-${id}"`), `KPI ${id} 必须在场`);
  }
  assert.ok(kpi.includes('—') && kpi.includes('tabular-nums'));
  const health = markup(parts.HealthMatrix, {
    rows: [
      { id: 'executor', label: '执行器进程', state: 'ok', value: '在线', detail: '端口 8231', updated: '10:42' },
      { id: 'registration', label: '中台注册', state: 'bad', value: '失败', detail: '', updated: '10:42' },
    ],
  });
  assert.ok(health.includes('data-testid="overview-health-executor"'));
  assert.ok(health.includes('data-testid="overview-health-registration"'));
  assert.ok(health.includes('bg-danger-soft'), '异常项用语义 soft 面突出');
  assert.ok(!health.includes('bg-danger"'), '异常项不得整块高饱和红');
}

// ④ 失败列表 / 日志尾翼：事件按钮到位，日志等宽且带行号。
{
  const failures = markup(parts.FailureList, {
    rows: [{ id: 'exec-1', name: '同步订单', time: '09:18', reason: 'connection reset' }],
    onOpenLog() {}, onOpenHistory() {},
  });
  assert.ok(failures.includes('data-testid="overview-failures-all"'));
  assert.ok(failures.includes('data-testid="overview-failure-exec-1"'));
  assert.ok(failures.includes('同步订单') && failures.includes('connection reset'));
  const logs = markup(parts.LogTail, {
    lines: ['[09:18] started', '[09:19] done'], waiting: false, onOpen() {},
  });
  assert.ok(logs.includes('data-testid="overview-logs-open"'));
  assert.ok(logs.includes('font-mono') && logs.includes('[09:18] started') && logs.includes('01'));

  // ⑤ 深链接线：失败行 → 白名单 requestTabSwitch（不再只发旧事件丢 executionId）。
  const pageSource = readFileSync(resolve(here, 'OverviewPage.tsx'), 'utf8');
  assert.ok(pageSource.includes('openHistoryDeepLink'), '失败行深链复用 requestTabSwitch 白名单 helper');
  assert.ok(pageSource.includes('openHistoryDeepLink(executionId)'), '点击行时把 executionId 传给深链');
  assert.ok(
    !pageSource.includes("new CustomEvent('acf:open-executor-history'"),
    '总览不再只发旧事件（App 仍兼容旧调用）',
  );
}

console.log('overview selftest: 5 groups passed (zh/en keys, status belt without duplicate today, KPI/health, failures/log tail, history deep link)');
