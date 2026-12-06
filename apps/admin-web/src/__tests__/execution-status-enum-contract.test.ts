/**
 * ENUM-CONTRACT · 后端 ExecutionStatus ⊆ 前端手写状态映射。
 *
 * 背景：`check:enum-drift` 守的是 admin-api 的 TS enum ⊆ PG enum，且前端只锚了
 * ExecutorListPage 的筛选项；`check:interface-maps` 管的是 API 接口形状。
 * **前端手写的 enum→文案/色映射没有任何守卫**——后端加值时页面静默回退裸 token。
 *
 * 实证漂移：ExecutionStatus.WAITING（互斥排队态，迁移 1790000000044）在
 * ExecutorDetailPage / ExecutionsTab / utils/status-color 三处映射里缺失，
 * 而 ExecutionsPage / ExecutionDetailPage 两处是齐的——同一枚举五份手抄，必漏。
 *
 * 本测试：① 从**后端 entity 源码**读 ExecutionStatus 的值集合；② 从前端源码/
 * 导出对象取各映射的键集合；③ 断言后端值 ⊆ 每份前端映射。反证见「新增值」用例：
 * 模拟后端加一个值 ⇒ 同一判据立即变红（不是只测当前快照）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import zh from '../locales/zh';
import en from '../locales/en';
import { EXECUTION_BADGE_STATUS, EXECUTION_TAG_COLOR } from '../utils/status-color';

const SRC = join(__dirname, '..');
const REPO = join(__dirname, '../../../..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf-8');
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** 后端事实源：entity 里的 enum 声明（不是前端自己抄的常量表）。 */
function backendExecutionStatuses(): string[] {
  const src = readFileSync(
    join(REPO, 'apps/admin-api/src/modules/task/entities/task-execution.entity.ts'),
    'utf-8',
  );
  const m = /export enum ExecutionStatus\s*\{([\s\S]*?)\n\}/.exec(src);
  if (!m) throw new Error('后端 ExecutionStatus 声明未找到——契约测试失明，不能当成通过');
  const values = [...m[1].matchAll(/=\s*["']([^"']+)["']/g)].map((x) => x[1]);
  if (values.length < 8) throw new Error(`只解析到 ${values.length} 个 ExecutionStatus 值——解析器失效`);
  return values;
}

/** 只取映射对象**顶层**键，跳过 `badge:` / `label:` 这类嵌套键。 */
function topLevelKeys(body: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === '{' || c === '[' || c === '(') { depth += 1; i += 1; continue; }
    if (c === '}' || c === ']' || c === ')') { depth -= 1; i += 1; continue; }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i += 1;
      while (i < body.length && body[i] !== q) { if (body[i] === '\\') i += 1; i += 1; }
      i += 1;
      continue;
    }
    if (depth === 0 && /[A-Za-z_$]/.test(c)) {
      const m = /^([A-Za-z_$][\w$]*)\s*:/.exec(body.slice(i));
      if (m) { keys.push(m[1]); i += m[0].length; continue; }
    }
    i += 1;
  }
  return keys;
}

/**
 * 从 `const NAME = … => ({ … })` 抽顶层键。
 * 锚 `=> ({` 而非首个 `{`：返回类型 `Record<string, { badge: … }>` 里也有花括号。
 */
function mapKeys(src: string, anchor: string): string[] {
  const clean = stripComments(src);
  const at = clean.indexOf(anchor);
  if (at < 0) throw new Error(`找不到前端映射锚点 ${anchor}——映射被搬走/改名，测试失明`);
  const arrow = clean.indexOf('=> ({', at);
  if (arrow < 0 || arrow > at + 200) throw new Error(`${anchor} 不是 => ({ … }) 形态，解析器需更新`);
  const open = clean.indexOf('{', arrow);
  let depth = 0;
  let close = -1;
  for (let i = open; i < clean.length; i += 1) {
    if (clean[i] === '{') depth += 1;
    else if (clean[i] === '}') {
      depth -= 1;
      if (depth === 0) { close = i; break; }
    }
  }
  if (close < 0) throw new Error(`${anchor} 对象体括号不配平`);
  return topLevelKeys(clean.slice(open + 1, close));
}

/** 判据本体：后端值里没出现在前端映射键集合中的那部分。 */
export const missingBackendValues = (backend: string[], frontendKeys: string[]): string[] =>
  backend.filter((v) => !frontendKeys.includes(v));

const backend = backendExecutionStatuses();
const EXECUTOR_DETAIL = read('pages/ExecutorDetailPage.tsx');
const EXEC_TAB = read('pages/task-detail/ExecutionsTab.tsx');
const EXECS_PAGE = read('pages/ExecutionsPage.tsx');
const EXEC_DETAIL = read('pages/ExecutionDetailPage.tsx');
const COMPARE = read('components/ExecutionCompare.tsx');

const maps: Array<[string, string[]]> = [
  ['utils/status-color.EXECUTION_BADGE_STATUS', Object.keys(EXECUTION_BADGE_STATUS)],
  ['utils/status-color.EXECUTION_TAG_COLOR', Object.keys(EXECUTION_TAG_COLOR)],
  ['ExecutorDetailPage.STATUS_MAP', mapKeys(EXECUTOR_DETAIL, 'const STATUS_MAP')],
  ['ExecutionsTab.STATUS_LABEL（ExecMobileCard 复用）', mapKeys(EXEC_TAB, 'const STATUS_LABEL')],
  ['ExecutionsPage.STATUS_MAP', mapKeys(EXECS_PAGE, 'const STATUS_MAP')],
  ['ExecutionDetailPage.STATUS_MAP', mapKeys(EXEC_DETAIL, 'const STATUS_MAP')],
];

describe('ENUM-CONTRACT：后端 ExecutionStatus 全部值必须命中前端手写映射', () => {
  it('判据有牙：后端 entity 解析出 ≥8 个值，且含 waiting', () => {
    expect(backend.length).toBeGreaterThanOrEqual(8);
    expect(backend).toContain('waiting');
  });

  for (const [name, keys] of maps) {
    it(`${name} 覆盖后端全部 ExecutionStatus 值`, () => {
      expect(missingBackendValues(backend, keys), `${name} 漏了后端枚举值`).toEqual([]);
    });
  }

  it('反证：模拟后端新增一个枚举值 ⇒ 每份映射的同一判据立即变红', () => {
    const hypothetical = [...backend, 'recovering'];
    for (const [name, keys] of maps) {
      expect(missingBackendValues(hypothetical, keys), `${name} 应检出新增值`).toContain('recovering');
    }
    // 反证不能靠「前端表为空」蒙混：空表的缺失集合必须等于整个后端集合。
    expect(missingBackendValues(backend, [])).toEqual(backend);
  });

  it('ExecutionCompare 不再复刻状态色 ternary，改走 status-color 唯一事实源', () => {
    expect(COMPARE).toContain("from '../utils/status-color'");
    expect(COMPARE).toContain('EXECUTION_TAG_COLOR[');
    expect(COMPARE).not.toMatch(/v === 'success' \?/);
    expect(COMPARE).not.toMatch(/val === 'success' \?/);
  });

  it('补进前端映射的 waiting 文案键在 zh/en 都真实存在', () => {
    for (const d of [zh, en] as Array<Record<string, string>>) {
      expect(d['execs.status.waiting']).toBeTruthy();
    }
  });
});
