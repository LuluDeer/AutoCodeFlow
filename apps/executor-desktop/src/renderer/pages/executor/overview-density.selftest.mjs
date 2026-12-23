/**
 * 执行器总览「今日执行」口径去重自检：状态带只回答 运行状态 / 接活能力 / 需要处理
 * 三问，今日明细与成功率只由 KpiRow 说一次。固化 1440×900 首屏文案口径、
 * 既有 testid 契约与源码接线，防止重复口径回流。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const { createUiStub, createLucideStub } = await import('../../local-agent/selftest-ui-stub.mjs');
const here = resolve(import.meta.dirname);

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
    throw new Error(`overview density selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const texts = loadTs(resolve(here, 'overview-texts.ts'), {
  '../../i18n': { getRendererLocale: () => 'zh' },
});
const parts = loadTs(resolve(here, 'overview-parts.tsx'), {
  react: { __esModule: true, default: React },
  '../../ui': createUiStub(React.createElement),
  'lucide-react': createLucideStub(React.createElement),
  './overview-texts': texts,
});
const markup = (Component, props) => renderToStaticMarkup(React.createElement(Component, { ...props, t: texts.lt }));

const beltProps = {
  state: 'online', center: 'ok', agent: 'on', port: 8231, running: 2, limit: 4,
  centerHost: 'platform.local:8443', failed: 1,
  canStart: false, canStop: true, acting: null,
  onStart() {}, onStop() {},
};
const kpiProps = { total: 4, success: 3, failed: 1, running: 0 };

// ① 首屏可见口径：页头摘要 + 状态带 + KpiRow 合起来，「今日执行」「成功率」各只出现一次。
{
  const subtitle = texts.lt('overview.subtitle');
  const belt = markup(parts.StatusBelt, beltProps);
  const kpi = markup(parts.KpiRow, kpiProps);
  const firstScreen = `${subtitle}${belt}${kpi}`;
  const count = (text) => firstScreen.split(text).length - 1;
  assert.equal(count('今日执行'), 1, '1440×900 首屏「今日执行」必须 exact 1 次');
  assert.equal(count('成功率'), 1, '成功率只由唯一明细块给出');
  assert.ok(!subtitle.includes('今日执行'), '页头摘要不抢「今日执行」唯一口径');
  assert.ok(!belt.includes('今日执行'), '状态带不再重复今日执行');
  assert.equal((kpi.match(/今日执行/g) ?? []).length, 1, 'KpiRow 标题是唯一主口径');
}

// ② testid 契约：状态带与 KPI 明细块的既有锚点一个都不能少。
{
  const belt = markup(parts.StatusBelt, beltProps);
  const kpi = markup(parts.KpiRow, kpiProps);
  assert.ok(belt.includes('data-testid="overview-status-belt"'));
  assert.ok(kpi.includes('data-testid="overview-kpi"'));
  for (const id of ['total', 'success', 'failed', 'running']) {
    assert.ok(kpi.includes(`data-testid="overview-kpi-${id}"`), `KPI ${id} 必须在场`);
  }
}

// ③ 去重后的信息架构：三问 Hero + 唯一今日明细，起停仍单态。
{
  const belt = markup(parts.StatusBelt, beltProps);
  for (const label of ['运行状态', '接活能力', '需要处理']) assert.ok(belt.includes(label), `Hero 缺 ${label}`);
  assert.ok(belt.includes('并发 2/4') && belt.includes('端口 8231') && belt.includes('1 条待处理'));
  assert.ok(!belt.includes('今日') && !belt.includes('成功率'), 'Hero 不再承载今日明细');
  assert.ok(belt.includes('lg:grid-cols-3'), '三问 Hero 用三列');
  assert.ok(belt.includes('data-testid="overview-stop"') && !belt.includes('data-testid="overview-start"'));
  const stopped = markup(parts.StatusBelt, {
    ...beltProps, state: 'stopped', center: 'unknown', agent: 'unknown', port: null,
    running: null, limit: null, centerHost: '', failed: null, canStart: true, canStop: false,
  });
  assert.ok(stopped.includes('data-testid="overview-start"') && !stopped.includes('data-testid="overview-stop"'));

  const kpi = markup(parts.KpiRow, kpiProps);
  for (const label of ['今日执行', '执行次数', '成功', '失败', '运行中', '成功率']) {
    assert.ok(kpi.includes(label), `今日明细缺 ${label}`);
  }
  assert.ok(kpi.includes('75%') && kpi.includes('tabular-nums'));
}

// ④ 源码接线：页面唯一 h1/无横向溢出、各渲染一次，今日口径只在 KpiRow。
{
  const page = readFileSync(resolve(here, 'OverviewPage.tsx'), 'utf8');
  const partsSource = readFileSync(resolve(here, 'overview-parts.tsx'), 'utf8');
  const textsSource = readFileSync(resolve(here, 'overview-texts.ts'), 'utf8');
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1, 'OverviewPage 只能有一个 h1');
  assert.ok(page.includes('text-ui-xl font-semibold'), 'h1 用 20px text-ui-xl font-semibold');
  assert.ok(page.includes('overflow-x-hidden'), '首屏不得横向溢出');
  assert.equal((page.match(/<StatusBelt\b/g) ?? []).length, 1, '状态带只渲染一次');
  assert.equal((page.match(/<KpiRow\b/g) ?? []).length, 1, '今日明细只渲染一次');
  const kpiCall = page.slice(page.indexOf('<KpiRow'));
  for (const field of ['total', 'success', 'failed', 'running']) {
    assert.ok(kpiCall.includes(`${field}={summary?.${field} ?? null}`), `KpiRow 必须接 ${field}`);
  }
  const beltSource = partsSource.slice(
    partsSource.indexOf('export function StatusBelt'), partsSource.indexOf('export function KpiRow'));
  assert.ok(!beltSource.includes('overview.kpi.title'), '状态带不得再读今日执行标题');
  assert.ok(!beltSource.includes('overview.hero.today'), '状态带不得再读今日汇总句');
  assert.ok(!textsSource.includes('overview.hero.today'), '今日口径只保留 KpiRow 一处');
  assert.ok(textsSource.includes("'overview.kpi.title': '今日执行'"));
}

console.log('overview density selftest: 4 groups passed (single today wording, testids, three-question hero, source wiring)');
