#!/usr/bin/env node
/**
 * i18n 单元清单生成器（P3.6）。
 *
 * ## 真值源与推导规则
 *
 * 单元集合**从文件系统真实推导**：扫 `src/locales/groups/bundle/*.ts` 的文件名
 * （剥 `.ts` 后缀）。`shell` 是首屏同步静态注册的那一份——由 `i18n/index.ts`
 * 静态 import，不进 `UNIT_LOADERS`，但仍保留在 `I18nUnit` 联合类型里。
 *
 * 顺序以 `src/locales/zh.ts`（与 `en.ts` 的 import 顺序一致）为准；bundle 里有、
 * barrel 里还没登记的新单元按字母序追加。barrel 里登记但 bundle 文件缺失 →
 * 结构红（fail-closed，不静默丢单元）。
 *
 * ## 用法
 *
 *   node scripts/gen-i18n-units.mjs            # 重新生成 src/i18n/units.generated.ts
 *   node scripts/gen-i18n-units.mjs --check   # 只校验无漂移；不一致 exit 1，不写文件
 *
 * 改词条：改 `src/locales/groups/<unit>.{zh,en}.ts` 后重跑 `npm run i18n:units`；
 * 不要手改生成物。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const BUNDLE_DIR = path.join(appRoot, 'src/locales/groups/bundle');
const BARREL = path.join(appRoot, 'src/locales/zh.ts');
const OUT_FILE = path.join(appRoot, 'src/i18n/units.generated.ts');

const SHELL_UNIT = 'shell';
/** 已登录壳层挂载前必须就绪的单元（AUTH_SHELL_UNITS 语义固化在生成物里）。 */
const AUTH_SHELL_UNITS = ['shared', 'rest'];

/** 扫 bundle 目录得到单元集合（字母序）。 */
function listBundleUnits() {
  const out = [];
  for (const entry of fs.readdirSync(BUNDLE_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    out.push(entry.name.slice(0, -3));
  }
  return out.sort();
}

/** 读 barrel（zh.ts）的 import 顺序作为 canonical 单元顺序。 */
function barrelOrder() {
  const text = fs.readFileSync(BARREL, 'utf8');
  const re = /import (\w+) from '\.\/groups\/[^']+';/g;
  const order = [];
  let m;
  while ((m = re.exec(text))) order.push(m[1]);
  return order;
}

/** 合并 FS 集合与 barrel 顺序，返回有序单元列表。 */
function buildUnits() {
  const fsUnits = listBundleUnits();
  const fsSet = new Set(fsUnits);
  const order = barrelOrder();

  // barrel 登记但 bundle 缺失 → 结构红（fail-closed，不静默丢单元）。
  const missing = order.filter((u) => !fsSet.has(u));
  if (missing.length > 0) {
    throw new Error(
      `barrel 登记的单元在 bundle 下找不到文件：${missing.join(', ')}；请补齐 bundle 词条包或修正 barrel。`,
    );
  }

  const units = [...order];
  for (const u of fsUnits) {
    if (!units.includes(u)) units.push(u); // 新单元按字母序追加（fsUnits 已排序）
  }
  return units;
}

/** 渲染生成物文本。 */
function render(units) {
  const loaders = units.filter((u) => u !== SHELL_UNIT);
  const lines = [];
  lines.push('// 本文件由 `scripts/gen-i18n-units.mjs` 生成（`npm run i18n:units`），请勿手改。');
  lines.push('// 真值源：`src/locales/groups/bundle/*.ts` 的文件名；`shell` 由 i18n/index.ts 静态注册，不在加载器表里。');
  lines.push('// 改词条请改 `src/locales/groups/<unit>.{zh,en}.ts` 后重跑 `npm run i18n:units`；不要直接改本文件。');
  lines.push('');
  lines.push('export type I18nUnit =');
  units.forEach((u, i) => {
    const last = i === units.length - 1;
    lines.push(`  | '${u}'${last ? ';' : ''}`);
  });
  lines.push('');
  lines.push('export type I18nUnitBundle = { zh: Record<string, string>; en: Record<string, string> };');
  lines.push('');
  lines.push('/** 懒加载单元 → 双语 bundle 加载器（Vite 据此为每个单元产出一个独立 chunk）。 */');
  lines.push(
    `export const UNIT_LOADERS: Record<Exclude<I18nUnit, '${SHELL_UNIT}'>, () => Promise<I18nUnitBundle>> = {`,
  );
  for (const u of loaders) {
    lines.push(`  ${u}: () => import('../locales/groups/bundle/${u}'),`);
  }
  lines.push('};');
  lines.push('');
  lines.push('/** 已登录壳层（MainLayout）挂载前必须就绪的单元：跨路由共享 + 静态不可达的存量键。 */');
  lines.push(
    `export const AUTH_SHELL_UNITS: readonly I18nUnit[] = ['${AUTH_SHELL_UNITS.join("', '")}'];`,
  );
  lines.push('');
  return lines.join('\n');
}

function main() {
  const check = process.argv.includes('--check');
  let units;
  try {
    units = buildUnits();
  } catch (err) {
    console.error(`✘ i18n 单元清单结构红：${err.message}`);
    return 1;
  }

  const next = render(units);
  const prev = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8') : null;

  if (prev === next) {
    console.log(`✔ units.generated.ts 已是最新（${units.length} 个单元，含 shell；${units.length - 1} 个懒加载）`);
    return 0;
  }

  if (check) {
    console.error('✘ units.generated.ts 与文件系统推导结果不一致（漂移）');
    console.error('处置：跑 `npm run i18n:units` 重新生成并提交产物，不要手改生成物。');
    return 1;
  }

  fs.writeFileSync(OUT_FILE, next, 'utf8');
  console.log(`✍ 已写入 src/i18n/units.generated.ts（${units.length} 个单元，含 shell；${units.length - 1} 个懒加载）`);
  return 0;
}

process.exit(main());
