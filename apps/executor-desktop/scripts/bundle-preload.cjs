#!/usr/bin/env node
// preload 自包含打包。
//
// 沙箱（webPreferences.sandbox: true）里的 preload 只拿到受限 require——
// 仅 electron / events / timers / url 可用，**相对路径 require 一律加载失败**
// （"module not found: ./xxx"）。tsc 的输出是逐文件 emit，preload 一旦出现
// `import { ... } from './bridge-args'` 就会编译成 require("./bridge-args")，
// 整个 preload 加载失败：contextBridge 没执行，渲染层的 window.electronAPI
// 是 undefined，Wizard 在 useEffect 里读 getConfig 直接抛错、被 ErrorBoundary
// 兜成错误页（CI desktop-e2e-smoke 全红即此形态，R102-A1 实证）。
//
// 所以生产构建必须把 preload（及其相对依赖）内联成单文件；electron 保持
// external，由沙箱注入。esbuild 已是本包 devDependency（agent-worker bundle
// 同源），产物确定。
//
// 用法：node scripts/bundle-preload.cjs            # 构建并校验两份产物
//       node scripts/bundle-preload.cjs --selftest  # 4 条反证夹具（不碰 dist）
'use strict';

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const DESKTOP = path.resolve(__dirname, '..');
const ENTRY = path.join(DESKTOP, 'src', 'preload', 'index.ts');
// 独立工作台窗口用最小权限 preload（ADR-044：业务人员工作台与执行器配置
// 权限隔离），必须是独立产物；与主 preload 同目录、同构建规则。
const WORKBENCH_ENTRY = path.join(DESKTOP, 'src', 'preload', 'workbench.ts');
const OUT_DIR = path.join(DESKTOP, 'dist', 'preload');
const OUT = path.join(OUT_DIR, 'index.js');
const WORKBENCH_OUT = path.join(OUT_DIR, 'workbench.js');
const KEEP = new Set(['index.js', 'index.js.map', 'workbench.js', 'workbench.js.map']);

/**
 * 两份沙箱 preload 产物的单一事实源。D1 事故（见 docs/archive/handoffs/
 * agent-handoff-2026-11.md）：workbench.js 曾被清理循环删掉，而 loadURL 指向
 * 它 ⇒ 真机确定性白屏，所有 selftest 仍绿。KEEP 白名单修掉了那一次删除，
 * 但「两份产物都在且都自包含」此前没有任何判据：第二 esbuild 入口被漏配 /
 * 产物没落盘时，build:main 仍 exit 0。判据必须遍历本数组，不能只盯 index.js。
 */
const OUTPUTS = [
  { label: 'index', entry: ENTRY, out: OUT },
  { label: 'workbench', entry: WORKBENCH_ENTRY, out: WORKBENCH_OUT },
];

/**
 * 沙箱 preload 产物判据：`contents` 是以绝对产物路径为键的已读文件内容表
 * （缺键 = 产物不在场）。两份都必须存在且都不含相对 require——沙箱 preload
 * 只拿到受限 require，相对路径一律加载失败（本文件头注 R102-A1 实证）。
 *
 * 抽成纯函数是为了让反证不依赖真实 esbuild 构建：--selftest 用内存夹具逐条
 * 断言「缺产物 / 相对 require」会红，避免「判据写在构建脚本里却从没被验过」。
 */
function findOutputProblems(contents, outputs = OUTPUTS) {
  const problems = [];
  for (const { label, out } of outputs) {
    if (!Object.prototype.hasOwnProperty.call(contents, out)) {
      problems.push(
        `[bundle-preload] 缺少 ${label} 产物（${path.relative(DESKTOP, out)}）——` +
          'loadURL 指向的沙箱 preload 加载不到，窗口确定性白屏（D1 事故形态）',
      );
      continue;
    }
    const relativeRequire = String(contents[out]).match(/require\(\s*["']\.\.?\//);
    if (relativeRequire) {
      problems.push(
        `[bundle-preload] ${label} 产物仍含相对 require（${relativeRequire[0]}）——沙箱 preload 无法加载`,
      );
    }
  }
  return problems;
}

function build() {
  for (const { entry, out } of OUTPUTS) {
    esbuild.buildSync({
      entryPoints: [entry],
      outfile: out,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'es2020',
      external: ['electron'],
      sourcemap: true,
      logLevel: 'warning',
    });
  }

  // tsc 会为 preload 目录下的其它模块单独 emit；打包后它们都是死文件
  // （沙箱里也 require 不到），清掉避免造成"运行时还会做模块解析"的误判。
  for (const name of fs.readdirSync(OUT_DIR)) {
    if (KEEP.has(name)) continue;
    if (name.endsWith('.js') || name.endsWith('.js.map')) {
      fs.rmSync(path.join(OUT_DIR, name));
    }
  }

  // 不变量守卫：两份产物都在、且都不含相对 require。esbuild 正常打包不会
  // 留下相对 require，但这条判据让"改回 tsc 直出" / "漏配第二入口" /
  // "产物被清理循环删掉"在构建期就红，而不是等到真机以白屏形式暴露。
  const contents = {};
  for (const { out } of OUTPUTS) {
    if (fs.existsSync(out)) contents[out] = fs.readFileSync(out, 'utf8');
  }
  const problems = findOutputProblems(contents);
  if (problems.length > 0) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
}

/** 反证（不跑 esbuild、不碰真实 dist）：4 条内存夹具逐条断言判据会红。 */
function selftest() {
  const ok = "const { contextBridge } = require('electron');\n";
  const bad = "require('./bridge-args');\n";
  const cases = [
    {
      name: '① 两份产物都在且自包含 → 绿',
      contents: { [OUT]: ok, [WORKBENCH_OUT]: ok },
      count: 0,
    },
    {
      name: '② workbench.js 缺失（D1 事故形态）→ 红',
      contents: { [OUT]: ok },
      count: 1,
      text: '缺少 workbench 产物',
    },
    {
      name: '③ workbench.js 含相对 require → 红',
      contents: { [OUT]: ok, [WORKBENCH_OUT]: bad },
      count: 1,
      text: 'workbench 产物仍含相对 require',
    },
    {
      name: '④ index.js 含相对 require → 红（既有判据不回退）',
      contents: { [OUT]: bad, [WORKBENCH_OUT]: ok },
      count: 1,
      text: 'index 产物仍含相对 require',
    },
  ];
  let failed = 0;
  for (const c of cases) {
    const problems = findOutputProblems(c.contents);
    const pass =
      problems.length === c.count &&
      (!c.text || problems.some((p) => p.includes(c.text)));
    if (pass) {
      console.log(`✔ ${c.name}`);
    } else {
      failed += 1;
      console.error(`✖ ${c.name}：期望 ${c.count} 项，实得 ${JSON.stringify(problems)}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log(`bundle-preload selftest：${cases.length}/${cases.length} 通过`);
}

if (require.main === module) {
  if (process.argv.includes('--selftest')) selftest();
  else build();
}

module.exports = { findOutputProblems, OUTPUTS, OUT, WORKBENCH_OUT };
