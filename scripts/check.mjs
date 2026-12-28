#!/usr/bin/env node
/**
 * make check —— 改动后的统一验收门。
 *
 * 为什么需要：仓库里 lint:all / typecheck:all / test:unit 都是七八个包串行全量，
 * 改一行代码时 agent 不知道该跑哪个，实际结果就是漏跑。这里按「改动文件」收缩：
 *
 *   1. codegraph sync        —— 先把索引追上工作区（本机 watcher 不保证在跑）
 *   2. 受影响包 typecheck     —— 只跑改动落在哪个包；跨 3 个以上包才退回全量
 *   3. 改动文件 lint          —— eslint 只跑这些文件，秒级
 *   4. 相邻测试               —— 同目录 foo.spec.ts / __tests__/*foo* ，规模可控
 *   4b. 桌面 renderer selftest —— 该包没有 vitest；改 src/renderer/** 时补跑
 *       `npm run test:renderer`（实测 1.8s）。main/preload selftest 的只读类型
 *       检查已进 typecheck 面；完整 test:main（编译 + 逐份执行 selftest）仍显式调用。
 *
 * 注意：不要用 `codegraph affected` 决定测试范围。它按传递依赖扩散，单文件改动
 * 也会返回 200+ 个测试（实测 admin-api 527 个），等于全量，跑不动。
 *
 * 用法：
 *   node scripts/check.mjs                       # 用工作区未提交改动
 *   node scripts/check.mjs --files a.ts,b.ts     # 指定文件
 *   node scripts/check.mjs --no-test             # 只做 sync + typecheck + lint
 *   node scripts/check.mjs --all                 # 全量 typecheck
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const has = (f) => args.includes(f)
const val = (f) => {
  const i = args.indexOf(f)
  return i >= 0 ? args[i + 1] : undefined
}

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

// 包 -> 类型检查命令（带 --noEmit 的只读命令，不污染构建产物）
const PKGS = [
  // R253：admin-api 的 jest 必须带 `--experimental-vm-modules`（Node 26 + Nest ESM）；
  // 该开关只写在 package.json 的 `test` script 里。直接 `npx jest` 会让 14 个套件里
  // 13 个在 "Must use import to load ES Module: @nestjs/common" 处失败——包括本轮
  // 根本没改过的文件。走 `npm test -- <files>` 复用同一份 node-options。
  { dir: 'apps/admin-api', tc: [['npx', 'tsc', '--noEmit', '-p', 'tsconfig.json'], ['npx', 'tsc', '-p', 'tsconfig.spec.json', '--noEmit']], test: ['npm', 'test', '--'] },
  { dir: 'apps/admin-web', tc: [['npx', 'tsc', '-b', '--pretty', 'false']], test: ['npx', 'vitest', 'run'] },
  { dir: 'apps/executor-node', tc: [['npx', 'tsc', '--noEmit']], test: ['npx', 'jest'] },
  { dir: 'apps/executor-desktop', tc: [
    ['npx', 'tsc', '-p', 'tsconfig.json', '--noEmit'],
    // TEST-04 盲区④：该包 test:null，此前 main/preload selftest 不进本门。
    // 补 selftest program 的只读类型检查（--noEmit，不产出 dist-selftest）。
    ['npx', 'tsc', '-p', 'tsconfig.selftest.json', '--noEmit'],
  ], test: null,
    // 该包按进程分三套 eslint 配置，不能用默认配置跑
    lint: (rels) => {
      const g = { main: [], renderer: [], worker: [] }
      for (const r of rels) {
        if (r.startsWith('src/renderer/')) g.renderer.push(r)
        else if (r.startsWith('src/agent-worker/')) g.worker.push(r)
        else g.main.push(r)
      }
      const cmds = []
      if (g.main.length) cmds.push(['npx', 'eslint', '-c', 'eslint.main.config.js', ...g.main])
      if (g.renderer.length) cmds.push(['npx', 'eslint', '-c', 'eslint.renderer.config.js', ...g.renderer])
      if (g.worker.length) cmds.push(['npx', 'eslint', '-c', 'eslint.worker.config.js', ...g.worker])
      return cmds
    } },
  { dir: 'packages/acf-cli', tc: [['npx', 'tsc', '--noEmit']], test: ['npx', 'vitest', 'run'] },
  { dir: 'packages/mcp-server', tc: [['npx', 'tsc', '--noEmit']], test: ['npx', 'vitest', 'run'] },
  { dir: 'packages/autocodeflow-node-sdk', tc: [['npx', 'tsc', '--noEmit']], test: ['npx', 'jest'] },
]

const CODE_EXT = /\.(ts|tsx|mjs|cjs|js|jsx|py)$/
const TEST_RE = /\.(spec|test)\.(ts|tsx|mjs|js|jsx)$|__tests__\//
// e2e/** 下的 spec 由 Playwright 跑，且 admin-web 的 vite.config.ts 明确
// exclude: ['e2e/**']，把它交给 vitest 会报「No test files found」后失败。
// 本函数只判断路径，不改变相邻单测的选择逻辑（R3 门禁修复）。
const isE2eSpec = (file) => /(^|\/)e2e\//.test(file) && TEST_RE.test(file)

function sh(cmd, cwd, label) {
  const t = Date.now()
  process.stdout.write(C.dim(`\n$ ${[cmd[0], ...cmd.slice(1)].join(' ')}  (${cwd.replace(ROOT + '/', '')})\n`))
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd, stdio: 'inherit', env: process.env })
  return { ok: r.status === 0, ms: Date.now() - t, label }
}

function gitLines(args) {
  const out = spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' })
  return out.stdout.split('\n').map((s) => s.trim()).filter(Boolean)
}

function changedFiles() {
  const spec = val('--files')
  if (spec) return spec.split(',').map((s) => s.trim()).filter(Boolean)
  // HEAD 已跟踪改动 + 未跟踪文件。`git diff --name-only HEAD` 不含未跟踪文件，
  // 新增 .ts/.spec 若不并入，既不参与 lint 也不作为相邻测试（TEST-04 盲区①）。
  const tracked = gitLines(['diff', '--name-only', 'HEAD'])
  const untracked = gitLines(['ls-files', '--others', '--exclude-standard'])
  // 已删除的 tracked 文件仍会出现在 git diff 里，直接喂给 eslint 会报「No files matching pattern」假红
  // （W5 错误码收编删除 change-ledger.errors.ts / memory-governance.errors.ts 时实测踩到），按工作区存在过滤。
  return [...new Set([...tracked, ...untracked])].filter((f) => fs.existsSync(path.join(ROOT, f)))
}

function pkgOf(file) {
  return PKGS.find((p) => file === p.dir || file.startsWith(p.dir + '/'))
}

function adjacentTests(file) {
  const abs = path.join(ROOT, file)
  if (!fs.existsSync(abs)) return []
  const dir = path.dirname(abs)
  // 改的就是测试本身：直接跑它（但 e2e spec 不走 vitest，交给 Playwright）
  if (TEST_RE.test(file)) return isE2eSpec(file) ? [] : [file]
  const base = path.basename(file).replace(CODE_EXT, '')
  const cands = ['.spec.ts', '.test.ts', '.spec.tsx', '.test.tsx', '.spec.mjs', '.test.mjs']
    .map((ext) => path.join(dir, base + ext))
  // __tests__ 可能在同级、上一级，甚至 src/ 根下
  let d = dir
  for (let i = 0; i < 3; i++) {
    const td = path.join(d, '__tests__')
    if (fs.existsSync(td)) {
      for (const f of fs.readdirSync(td)) if (f.includes(base) && TEST_RE.test(f)) cands.push(path.join(td, f))
    }
    const parent = path.dirname(d)
    if (parent === d || !parent.startsWith(ROOT)) break
    d = parent
  }
  return [...new Set(cands)].filter((p) => fs.existsSync(p) && !isE2eSpec(p)).map((p) => path.relative(ROOT, p))
}

const files = changedFiles().filter((f) => fs.existsSync(path.join(ROOT, f)))
if (!files.length) {
  console.log(C.yellow('没有检测到改动文件（git diff HEAD 为空）。用 --files 指定。'))
  process.exit(0)
}

const codeFiles = files.filter((f) => CODE_EXT.test(f))
// 包集合按全部改动文件的路径前缀归并：改 tsconfig / package.json / yml / sh 等
// 非代码件时，该包也应进 typecheck 面（TEST-04 盲区②）。lint / 相邻测试仍只看代码件。
const pkgs = [...new Set(files.map(pkgOf).filter(Boolean))]
console.log(C.bold(`\n改动 ${files.length} 个文件，其中代码 ${codeFiles.length} 个，涉及 ${pkgs.length} 个包`))
for (const p of pkgs) console.log(C.dim(`  ${p.dir}`))

const results = []

// 1. codegraph sync
if (!has('--no-sync')) {
  results.push(sh(['codegraph', 'sync'], ROOT, 'codegraph sync'))
}

// 2. typecheck
const tcTargets = has('--all') || pkgs.length >= 3 ? PKGS : pkgs
for (const p of tcTargets) {
  p.tc.forEach((cmd, i) => {
    const tag = p.tc.length > 1 ? `typecheck ${p.dir} (${i + 1}/${p.tc.length})` : `typecheck ${p.dir}`
    results.push(sh(cmd, path.join(ROOT, p.dir), tag))
  })
}

// 3. lint 改动文件（按包分组，避免 eslint 跨包配置冲突）
if (!has('--no-lint')) {
  const byPkg = new Map()
  for (const f of codeFiles) {
    const p = pkgOf(f)
    if (!p) continue
    const rel = path.relative(p.dir, f)
    if (!byPkg.has(p.dir)) byPkg.set(p.dir, [])
    byPkg.get(p.dir).push(rel)
  }
  for (const [dir, rels] of byPkg) {
    const p = PKGS.find((x) => x.dir === dir)
    const cmds = p && p.lint
      ? p.lint(rels)
      : [['npx', 'eslint', '--no-error-on-unmatched-pattern', ...rels]]
    for (const cmd of cmds) results.push(sh(cmd, path.join(ROOT, dir), `lint ${dir}`))
  }
}

// 4. 相邻测试
if (!has('--no-test')) {
  const byPkg = new Map()
  for (const f of codeFiles) {
    const p = pkgOf(f)
    if (!p || !p.test) continue
    for (const t of adjacentTests(f)) {
      if (!byPkg.has(p.dir)) byPkg.set(p.dir, [])
      byPkg.get(p.dir).push(path.relative(p.dir, t))
    }
  }
  for (const [dir, tests] of byPkg) {
    const p = PKGS.find((x) => x.dir === dir)
    results.push(sh([...p.test, ...new Set(tests)], path.join(ROOT, dir), `test ${dir}`))
  }
  // TEST-04 盲区③：相邻测试为空时显式登记「0 个包」，不再静默 exit 0 造成
  // 「全绿但行为未被验证」的观感。
  console.log(C.bold(`\n测试 ${byPkg.size} 个包（${byPkg.size ? '相邻命中' : '相邻未命中'}）`))
  if (!byPkg.size) console.log(C.dim('没有找到与改动相邻的测试文件，已跳过；本门未对改动做行为级验证。'))

  // 4b. 桌面 renderer：没有 vitest，相邻测试恒为空 ⇒ 此前改 renderer 只过
  // typecheck+lint，测试其实一次没跑。这里按进程补跑 renderer selftest。
  // main/preload selftest 的 tsc 类型检查已在 typecheck 阶段跑；完整 test:main
  // （编译 dist-selftest + 逐份执行 .selftest.js）仍保持显式 `npm run test:main`。
  if (codeFiles.some((f) => f.startsWith('apps/executor-desktop/src/renderer/'))) {
    results.push(sh(['npm', 'run', 'test:renderer'], path.join(ROOT, 'apps/executor-desktop'), 'test renderer selftests'))
  }
}

// 5. 文档面（改了 .md 才跑；0.2~0.6s）：docs 守卫（含交接文件体积预算）+ 样式守卫
//    + 本次改动「新增 md 文件数」预算。
//    为什么补这一步：此前 `make check` 对 .md 改动**一个字都不查**（Makefile 里只有
//    一句 echo），文档守卫只在 CI / test:guards:repo 里跑 —— 本地改完 md 报绿，CI 红；
//    更糟的是没人拦得住「一轮写十几个新 md」，2026-12-24 实测全仓 1247 个 md、
//    交接文件 1387KB 就是没有本地闸门的后果。
// Wave 4（R41）按 Atlas「一模块一页」结构新增 9 篇模块页（均从 Atlas README 索引可达），非松散复盘；预算放宽至 9 并在提交信息记明理由。
const NEW_MD_BUDGET = 10;
const mdFiles = files.filter((f) => f.endsWith('.md'));
if (mdFiles.length) {
  results.push(sh(['node', 'scripts/docs/check-docs.mjs'], ROOT, 'docs 守卫（check-docs 含 budget）'));
  results.push(sh(['node', 'scripts/docs/check-doc-style.mjs'], ROOT, 'docs 样式（check-doc-style）'));
  if (!val('--files')) {
    const newMd = [
      ...gitLines(['diff', '--name-only', '--diff-filter=A', 'HEAD']),
      ...gitLines(['ls-files', '--others', '--exclude-standard']),
    ].filter((f) => f.endsWith('.md') && !f.startsWith('docs/archive/'));
    if (newMd.length > NEW_MD_BUDGET) {
      console.log(C.red(`\n新增 md ${newMd.length} 个，超过预算 ${NEW_MD_BUDGET}：`));
      for (const f of newMd) console.log(C.dim(`  ${f}`));
      console.log(C.dim('  先合并进既有文档或落 docs/archive/；确需放宽改 scripts/check.mjs 的 NEW_MD_BUDGET 并在提交信息写明理由。'));
      results.push({ ok: false, ms: 0, label: `新增 md 预算（${newMd.length} > ${NEW_MD_BUDGET}）` });
    } else {
      console.log(C.dim(`\n新增 md ${newMd.length} 个（预算 ${NEW_MD_BUDGET}）`));
    }
  }
}

// 汇总
const failed = results.filter((r) => !r.ok)
console.log(C.bold('\n──────── 结果 ────────'))
for (const r of results) {
  const mark = r.ok ? C.green('PASS') : C.red('FAIL')
  console.log(`${mark}  ${String(r.ms).padStart(6)}ms  ${r.label}`)
}
console.log(failed.length
  ? C.red(`\n${failed.length}/${results.length} 项失败`)
  : C.green(`\n全部 ${results.length} 项通过`))
process.exit(failed.length ? 1 : 0)
