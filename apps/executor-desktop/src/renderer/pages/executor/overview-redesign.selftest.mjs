/**
 * 执行器总览「三问 Hero + 今日明细」重构的补充自检（不改既有 overview.selftest.mjs）。
 * 只读本目录四个文件，验证重新排布的静态契约与无回归的既有 testid。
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
    throw new Error(`overview redesign selftest: ${file} 出现未注入依赖 ${spec}`);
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

// ① 页面壳：唯一 h1 + 统一 1200 容器 + 20px 页头。
{
  const page = readFileSync(resolve(here, 'OverviewPage.tsx'), 'utf8');
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1, 'OverviewPage 只能有一个 h1');
  assert.ok(page.includes('text-ui-xl font-semibold'), 'h1 用 20px text-ui-xl font-semibold');
  assert.ok(page.includes('max-w-[1200px]') && page.includes('px-6 py-5') && page.includes('gap-4'));
  assert.ok(page.includes('overview.updated'), '页头显示「更新于」');
  assert.ok(page.includes('data-testid="overview-refresh"'), '刷新保留在页头');
  assert.ok(!page.includes('text-ui-xs'), '正文不再用 11px text-ui-xs');
}

// ② 三问 Hero：在线大字 + dot、并发/端口、待处理；今日执行交给 KpiRow 唯一明细；单一主操作。
{
  const hero = markup(parts.StatusBelt, {
    state: 'online', center: 'ok', agent: 'on', port: 8231, running: 2, limit: 4,
    centerHost: 'platform.local:8443', failed: 1,
    canStart: false, canStop: true, acting: null,
    onStart() {}, onStop() {},
  });
  assert.ok(hero.includes('data-testid="overview-status-belt"'));
  assert.ok(hero.includes('text-ui-xl') && hero.includes('>在线<') && hero.includes('status-dot'));
  assert.ok(hero.includes('并发 2/4 · 端口 8231'));
  assert.ok(hero.includes('1 条待处理'));
  assert.ok(hero.includes('lg:grid-cols-3'), '三问 Hero 用三列');
  assert.ok(!hero.includes('今日执行') && !hero.includes('成功率'), '今日口径只属于 KpiRow');
  assert.ok(hero.includes('data-testid="overview-stop"') && hero.includes('danger-subtle'));
  assert.ok(!hero.includes('data-testid="overview-start"'), '在线时不得并排出现启动按钮');

  const stopped = markup(parts.StatusBelt, {
    state: 'stopped', center: 'unknown', agent: 'unknown', port: null, running: null, limit: null,
    centerHost: '', failed: null,
    canStart: true, canStop: false, acting: null,
    onStart() {}, onStop() {},
  });
  assert.ok(stopped.includes('data-testid="overview-start"') && stopped.includes('primary'));
  assert.ok(!stopped.includes('data-testid="overview-stop"'), '停止时不得并排出现停止按钮');
  assert.ok(stopped.includes('—'));

  const missing = markup(parts.StatusBelt, {
    state: 'unknown', center: 'unknown', agent: 'unknown', port: null, running: null, limit: null,
    centerHost: '', failed: null,
    canStart: false, canStop: false, acting: null, bridgeMissing: true,
    onStart() {}, onStop() {},
  });
  assert.ok(missing.includes('disabled=""'), '缺桥时按钮必须禁用');
}

// ③ KpiRow 是唯一「今日执行」明细，并能从 total/success 算成功率；health 三列表头 + 单一更新于。
{
  const kpi = markup(parts.KpiRow, { total: 4, success: 3, failed: 1, running: 0 });
  assert.ok(kpi.includes('data-testid="overview-kpi"'));
  assert.ok(kpi.includes('今日执行') && kpi.includes('成功率') && kpi.includes('75%'));
  assert.equal((kpi.match(/今日执行/g) ?? []).length, 1, '今日执行在明细块只出现一次');
  assert.ok(kpi.includes('tabular-nums'));

  const health = markup(parts.HealthMatrix, {
    rows: [{ id: 'executor', label: '执行器进程', state: 'ok', value: '在线', detail: '端口 8231', updated: '10:42' }],
    updated: '10:42',
  });
  assert.ok(health.includes('data-testid="overview-health-executor"'));
  assert.ok(health.includes('项目') && health.includes('状态') && health.includes('说明'));
  assert.ok(health.includes('更新于 10:42'));
  assert.equal((health.match(/10:42/g) ?? []).length, 1, '更新于只显示一次');
  assert.ok(!health.includes('>更新<'), '逐行更新列已删除');
  assert.ok(!health.includes('text-ui-xs'));
}

// ④ FailureList 列头 + 行点击带 executionId（不再走 onOpenLog）；LogTail 终端面。
{
  const failures = markup(parts.FailureList, {
    rows: [{ id: 'exec-1', name: '同步订单', time: '09:18', reason: 'connection reset' }],
    onOpenHistory() {},
  });
  assert.ok(failures.includes('任务') && failures.includes('时间') && failures.includes('原因'));
  assert.ok(failures.includes('data-testid="overview-failure-exec-1"'));

  const source = readFileSync(resolve(here, 'overview-parts.tsx'), 'utf8');
  assert.ok(source.includes('props.onOpenHistory(row.id)'), '失败行点击须带上该条 executionId');

  const logs = markup(parts.LogTail, {
    lines: ['[09:18] started', '[09:19] done'], waiting: false, onOpen() {},
  });
  assert.ok(logs.includes('font-mono'));
  assert.ok(logs.includes('bg-[var(--log-bg)]') && logs.includes('text-[var(--log-fg)]'));
  assert.ok(logs.includes('[09:18] started') && logs.includes('01'));
  assert.ok(logs.includes('data-line="01"'));
  assert.ok(!logs.includes('text-fg-secondary'), '日志不再用亮底普通前景色');
}

console.log('overview redesign selftest: 4 groups passed (page shell, three-question hero, kpi/health, failure/log tail)');
