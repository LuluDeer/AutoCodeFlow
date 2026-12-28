#!/usr/bin/env node
/**
 * 前后对比两份 `audit-report.json`：按 `(target, page, kind)` 聚合后做差集。
 *
 * 为什么需要它：UI 缺陷修复的验收不能只看「当前 err 数」——必须证明
 * ① 目标缺陷组真的从 N 降到 0；② 没有把别处的问题挪成新告警（回归）。
 * 手翻 100 行 summary 表格看不出「同组前后差值」，所以把对比固化成命令。
 *
 * 用法：
 *   node scripts/ui-audit/compare-audits.mjs <baseline.json> <current.json>
 *   make ui-audit-diff BASE=artifacts/verification/ui-audit-baseline/audit-report.json
 *
 * 退出码：存在**任何 err 上升**的组 → 1（可当门禁）；否则 0。
 * 注意：探针检测器增删（kind 集合变化）时，新增 kind 会全部落入「新增/上升」，
 * 这是预期行为——请先确认它们是真缺陷还是新检测器的误报，再决定是否放行。
 */
import { readFileSync } from 'node:fs';

const [, , basePath, currentPath] = process.argv;
if (!basePath || !currentPath) {
  console.error('用法: node scripts/ui-audit/compare-audits.mjs <baseline.json> <current.json>');
  process.exit(2);
}

/** @param {string} p */
function load(p) {
  const report = JSON.parse(readFileSync(p, 'utf8'));
  /** @type {Map<string, {target:string,page:string,kind:string,err:number,warn:number,info:number,sample:any}>} */
  const agg = new Map();
  for (const c of report.cases || []) {
    for (const issue of c.issues || []) {
      const key = `${c.target}|${c.page}|${issue.kind}`;
      const cur =
        agg.get(key) ||
        { target: c.target, page: c.page, kind: issue.kind, err: 0, warn: 0, info: 0, sample: issue };
      cur[issue.sev] = (cur[issue.sev] || 0) + 1;
      agg.set(key, cur);
    }
  }
  return { totals: report.totals || {}, agg };
}

const A = load(basePath);
const B = load(currentPath);

const fmt = (t) =>
  `cases=${t.cases ?? '?'} err=${t.err ?? '?'} warn=${t.warn ?? '?'} info=${t.info ?? '?'} ` +
  `clean=${t.casesClean ?? '?'} pageErr=${t.pageErrors ?? '?'}`;

console.log('Baseline:', fmt(A.totals));
console.log('Current :', fmt(B.totals));
const delta = (k) => {
  const v = (B.totals[k] ?? 0) - (A.totals[k] ?? 0);
  return `${k} ${v >= 0 ? '+' : ''}${v}`;
};
console.log('Delta   :', ['err', 'warn', 'info', 'casesClean'].map(delta).join('  '));

const rows = [];
for (const [key, b] of B.agg) {
  const a = A.agg.get(key);
  const de = (b.err || 0) - (a?.err || 0);
  const dw = (b.warn || 0) - (a?.warn || 0);
  if (de !== 0 || dw !== 0) rows.push({ key, a, b, de, dw });
}
for (const [key, a] of A.agg) {
  if (B.agg.has(key)) continue;
  rows.push({ key, a, b: null, de: -(a.err || 0), dw: -(a.warn || 0) });
}

const fixed = rows.filter((r) => r.de < 0 || r.dw < 0);
const regressed = rows.filter((r) => r.de > 0 || r.dw > 0);

console.log(`\n已消解/下降 (${fixed.length})`);
for (const r of fixed.sort((x, y) => x.de + x.dw - (y.de + y.dw))) {
  console.log(`  ${r.key}  err ${r.a?.err || 0}→${r.b?.err || 0}  warn ${r.a?.warn || 0}→${r.b?.warn || 0}`);
}
console.log(`\n新增/上升 (${regressed.length})`);
for (const r of regressed.sort((x, y) => y.de + y.dw - (x.de + x.dw))) {
  const sel = (r.b?.sample?.target || '').slice(0, 90);
  console.log(
    `  ${r.key}  err ${r.a?.err || 0}→${r.b?.err || 0}  warn ${r.a?.warn || 0}→${r.b?.warn || 0}  sample: ${sel}`,
  );
}

process.exit(regressed.some((r) => r.de > 0) ? 1 : 0);
