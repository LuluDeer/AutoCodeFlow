#!/usr/bin/env node
/**
 * check-supply-chain.mjs —— 供应链姿态守卫（ledger DEP-01 / DEP-02 / DEP-04 / DEP-05，round3 S3-4）。
 *
 * ## 为什么需要这道守卫
 *
 * 2026-12-15 分片 12 审计（docs/audit-live/2026-12-15/12-dependencies-supply-chain.md）
 * 实测出四条 P1 供应链姿态失效，本守卫把这四条钉成可机检的不变量：
 *
 *   ① 冷却闸落单元（DEP-01）：本仓是 8 个独立 npm 安装单元（无 workspace 提升，
 *      ARCH-20），npm 按「最近 package.json」定位项目级 `.npmrc`，仓库根 `.npmrc`
 *      不会被子目录读取。曾实测根 = 7、8 个子目录全为 unset，新发布的可疑版本可在
 *      子目录 `npm install` 时立刻进锁。判据：8 个单元各自 `.npmrc` 必须声明
 *      `min-release-age=7`。
 *   ② 锁源单一且在白名单内（DEP-02）：3,729 条 `resolved` 曾有 1,732 条（46%）
 *      指向第三方镜像 `registry.npmmirror.com`，`npm ci` 照 resolved 去镜像取包，
 *      字节来源不可审计、与镜像可用性耦合。判据：每条 `resolved` 的 host ∈ 白名单
 *      （仅官方 `registry.npmjs.org`），且每份 lock 只出现单一 host。
 *   ③ 指纹覆盖率 100%（DEP-03 / ledger DEP-04）：desktop 106 条、docs-site 5 条
 *      条目既无 `resolved` 也无 `integrity`，没有字节指纹 ⇒ `npm ci` 必须回源重
 *      解析，构建不可复现、离线安装不可行、投毒无从校验。判据：8 份 lock 的每个
 *      非根包条目都必须同时带非空 `resolved` 与 `integrity`。
 *   ④ 部署安装走锁（DEP-04 / ledger DEP-05）：`scripts/install.sh` 的本地 checkout
 *      回退分支曾用 `npm install --omit=dev`（或裸 `npm install`），生产机装的是
 *      「当时能解析到的最新 semver」而非锁里的版本。判据：脚本里不得出现裸
 *      `npm install` 命令调用；依赖安装必须走 `npm ci`。
 *
 * 纯静态读取 lock / .npmrc / install.sh，零依赖、不联网、不写盘，秒级。
 *
 * ## 用法
 *
 *   node scripts/check-supply-chain.mjs              # 正式检查（默认仓库根 = cwd）
 *   node scripts/check-supply-chain.mjs --selftest     # 有齿自检（真子进程 + 夹具反证）
 *   node scripts/check-supply-chain.mjs --root <dir>    # 只给 selftest：把夹具当仓库根
 *
 * 退出码：全通过 0；任一判据违反 / 结构错误 1。
 *
 * ## 接线状态（round3 S3-4 边界说明）
 *
 * 本切片只交付守卫本体；`package.json` 的 npm script、`guards-chain-steps.json`
 * 链段、`.github/workflows/ci.yml` 的 step 由主会话统一合并（见 round3-S3-4.md
 * 的「CI 接线步骤」）。在接线完成前，`check-guards-wired` 可能把本脚本报为未接线，
 * 那是预期的待办，不是本守卫判据失效。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expectExit, makeFixtureRepo, reportCases, runGuard } from './lib/guard-selftest.mjs';
import { printCoverageBanner } from './lib/agent-coverage.mjs';
import { isMainEntry } from './lib/script-entry.mjs';

// 覆盖计数：用例注册助手 `subprocess` 的调用点数（case ⑩ 走直接 push，不计入）。
printCoverageBanner(import.meta.url, 'subprocess');

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const REPO_ROOT = path.resolve(HERE, '..');

/** 8 个独立 npm 安装单元（与 check-no-hoisting.mjs 的 NPM_SUBPROJECTS 同口径）。 */
export const NPM_UNITS = [
  'apps/admin-api',
  'apps/admin-web',
  'apps/executor-node',
  'apps/executor-desktop',
  'packages/acf-cli',
  'packages/mcp-server',
  'packages/autocodeflow-node-sdk',
  'packages/docs-site',
];

/** resolved host 白名单：只允许官方 registry（镜像源不在白名单内）。 */
export const ALLOWED_HOSTS = ['registry.npmjs.org'];

/** 冷却闸目标值（天）。 */
export const COOLING_KEY = 'min-release-age';
export const COOLING_VALUE = '7';

/** 部署安装脚本相对路径。 */
export const INSTALL_SH = 'scripts/install.sh';

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

/** 解析 .npmrc：剥注释/空行，返回 Map（`key=value`；数组键 `key[]=value` 原样保留键）。 */
export function parseNpmrc(text) {
  const map = new Map();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    map.set(key, value);
  }
  return map;
}

/**
 * 从一行 shell 代码里探测裸 `npm install` 命令调用。
 *
 * 先剥整行/行内注释，再删掉引号内字符串（echo 文案里提到 "npm install" 不算命令），
 * 最后按命令边界匹配 `npm install`。`npm ci` / `npm run` / `npm audit` 等不误伤。
 */
export function bareNpmInstall(line) {
  if (line.trim().startsWith('#')) return false; // 整行注释不算命令
  let code = line.replace(/\s+#.*$/, ''); // 行内注释
  code = code.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''"); // 引号字符串
  return /(^|[\s;&|()])npm\s+install\b/.test(code);
}

/** 收集一份 lock 里所有 resolved 的 host 集合，以及缺指纹的条目。 */
function scanLock(lock) {
  const hosts = new Set();
  const missingFingerprint = [];
  const collect = (entries) => {
    for (const [key, v] of Object.entries(entries || {})) {
      if (!key || key === '') continue; // 根条目不算依赖
      if (!v || typeof v !== 'object') continue;
      if (typeof v.resolved === 'string' && v.resolved.trim() !== '') {
        try {
          hosts.add(new URL(v.resolved).host);
        } catch {
          hosts.add('(bad-url:' + v.resolved + ')');
        }
      }
      if (!v.resolved || typeof v.resolved !== 'string' || v.resolved.trim() === '') {
        missingFingerprint.push(`${key}（缺 resolved）`);
      } else if (!v.integrity || typeof v.integrity !== 'string' || v.integrity.trim() === '') {
        missingFingerprint.push(`${key}（缺 integrity）`);
      }
    }
  };
  collect(lock?.packages);
  collect(lock?.dependencies);
  return { hosts, missingFingerprint };
}

/**
 * 在给定仓库根上执行全部判据。
 *
 * @returns {{failures: string[], checks: string[], structure: string[]}}
 *   `failures` 判据被违反；`structure` 事实源缺失/不可解析（判据本身不可信）。
 */
export function check(repoRoot) {
  const failures = [];
  const checks = [];
  const structure = [];

  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    structure.push(`仓库根不存在或不是目录：${repoRoot}（--root 指错了树？）`);
    return { failures, checks, structure };
  }

  // ── ④ install.sh 存在性（结构） ──────────────────────────────────────────
  const installShPath = path.join(repoRoot, INSTALL_SH);
  let installShText = '';
  if (!fs.existsSync(installShPath)) {
    structure.push(`结构红：读不到 ${INSTALL_SH}（④ 部署安装判据的事实源缺失）`);
  } else {
    installShText = fs.readFileSync(installShPath, 'utf8');
  }

  // ── ① 冷却闸落单元 ─────────────────────────────────────────────────────
  const coolingMiss = [];
  for (const unit of NPM_UNITS) {
    const rcPath = path.join(repoRoot, unit, '.npmrc');
    if (!fs.existsSync(rcPath)) {
      coolingMiss.push(`${unit}（缺 .npmrc）`);
      continue;
    }
    const rc = parseNpmrc(fs.readFileSync(rcPath, 'utf8'));
    const value = rc.get(COOLING_KEY);
    if (value !== COOLING_VALUE) {
      coolingMiss.push(`${unit}（min-release-age=${value === undefined ? 'unset' : value}）`);
    }
  }
  if (coolingMiss.length > 0) {
    failures.push(
      `冷却闸未落到全部安装单元（DEP-01）：${coolingMiss.join('、')}。npm 按最近 package.json ` +
        `定位项目 .npmrc，根 .npmrc 不被子目录读取；需在各单元 .npmrc 声明 \`${COOLING_KEY}=${COOLING_VALUE}\`。`,
    );
  } else {
    checks.push(`全部 ${NPM_UNITS.length} 个安装单元 .npmrc 均声明 ${COOLING_KEY}=${COOLING_VALUE}`);
  }

  // ── ② 锁源白名单 + 单源；③ 指纹覆盖率 100% ──────────────────────────────
  let lockStructCount = 0;
  for (const unit of NPM_UNITS) {
    const lockPath = path.join(repoRoot, unit, 'package-lock.json');
    if (!fs.existsSync(lockPath)) {
      structure.push(`结构红：读不到 ${unit}/package-lock.json（②③ 判据事实源缺失）`);
      lockStructCount++;
      continue;
    }
    const lock = readJson(lockPath);
    if (!lock) {
      structure.push(`结构红：${unit}/package-lock.json 不是合法 JSON（②③ 判据不可信）`);
      lockStructCount++;
      continue;
    }
    const { hosts, missingFingerprint } = scanLock(lock);

    for (const host of hosts) {
      if (!ALLOWED_HOSTS.includes(host)) {
        failures.push(
          `${unit}/package-lock.json 出现白名单外的 resolved host：${host}（DEP-02）。` +
            `白名单仅 ${ALLOWED_HOSTS.join(', ')}；第三方镜像/私有源需先在本守卫登记。`,
        );
      }
    }
    if (hosts.size > 1) {
      failures.push(
        `${unit}/package-lock.json resolved 不是单一源：${[...hosts].join('、')}（DEP-02）。` +
          `每份 lock 应只指向一个 registry host。`,
      );
    }
    if (missingFingerprint.length > 0) {
      const sample = missingFingerprint.slice(0, 5).join('、');
      failures.push(
        `${unit}/package-lock.json 有 ${missingFingerprint.length} 条条目缺 resolved/integrity（DEP-03）：` +
          `${sample}${missingFingerprint.length > 5 ? ` 等 ${missingFingerprint.length} 条` : ''}。` +
          `无字节指纹 ⇒ npm ci 必须回源重解析，构建不可复现。`,
      );
    } else {
      checks.push(`${unit}: resolved host ∈ 白名单且 resolved+integrity 覆盖率 100%`);
    }
  }

  // ── ④ install.sh 不得裸 npm install ──────────────────────────────────────
  if (installShText) {
    const badLines = [];
    installShText.split(/\r?\n/).forEach((line, i) => {
      if (bareNpmInstall(line)) badLines.push(`第 ${i + 1} 行：${line.trim()}`);
    });
    if (badLines.length > 0) {
      failures.push(
        `${INSTALL_SH} 仍出现裸 \`npm install\` 命令（DEP-04）：${badLines.join('；')}。` +
          `生产机必须按锁安装（\`npm ci\`），不能解析当时最新 semver。`,
      );
    } else if (!/\bnpm\s+ci\b/.test(installShText)) {
      failures.push(`${INSTALL_SH} 未发现 \`npm ci\` 调用（DEP-04）：依赖安装应走锁安装。`);
    } else {
      checks.push(`${INSTALL_SH} 依赖安装走 npm ci，无裸 npm install`);
    }
  }

  return { failures, checks, structure };
}

// ── 自检 ────────────────────────────────────────────────────────────────────
function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1];
  return null;
}

/** 造一份「干净」夹具：8 单元各持 .npmrc + 完整 lock，install.sh 走 npm ci。 */
function cleanTree(overrides = {}) {
  const files = {};
  for (const unit of NPM_UNITS) {
    files[`${unit}/package.json`] = { name: unit, version: '0.0.1', private: true };
    files[`${unit}/.npmrc`] = `${COOLING_KEY}=${COOLING_VALUE}\n`;
    files[`${unit}/package-lock.json`] = {
      lockfileVersion: 3,
      packages: {
        '': { name: unit, version: '0.0.1' },
        'node_modules/foo': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
          integrity: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        },
      },
    };
  }
  files[INSTALL_SH] = '#!/usr/bin/env bash\nnpm ci --omit=dev --silent\n';
  return { ...files, ...overrides };
}

export function selftest() {
  const cases = [];
  const subprocess = (name, files, expect) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: 'supply-chain-selftest-' });
        try {
          expectExit(runGuard(SELF, { args: ['--root', repo.dir] }), {
            ...expect,
            withinMs: 3000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  };

  // 正例控制组：干净夹具必须全绿（否则守卫是「永远红」，等于没有）
  subprocess('① 干净夹具（8 单元冷却闸 + 单源白名单 + 指纹齐 + npm ci）→ 绿', cleanTree(), {
    code: 0,
    contains: [
      `全部 ${NPM_UNITS.length} 个安装单元 .npmrc 均声明 ${COOLING_KEY}=${COOLING_VALUE}`,
      'resolved+integrity 覆盖率 100%',
      '依赖安装走 npm ci',
    ],
    absent: ['✘', '结构红'],
  });

  // ① 反证：某单元 .npmrc 缺冷却闸 → 红
  subprocess(
    '② 某单元 .npmrc 未设 min-release-age → 红（冷却闸落空）',
    cleanTree({
      'apps/admin-api/.npmrc': '# 没有冷却闸\n',
    }),
    { code: 1, contains: ['冷却闸未落到全部安装单元', 'apps/admin-api'], absent: ['供应链姿态完整'] },
  );

  // ① 反证：值不是 7 → 红
  subprocess(
    '③ 某单元 min-release-age=0 → 红（取值不符）',
    cleanTree({
      'packages/docs-site/.npmrc': `${COOLING_KEY}=0\n`,
    }),
    { code: 1, contains: ['min-release-age=0', 'packages/docs-site'] },
  );

  // ② 反证：lock 指向镜像 → 红（白名单外 host）
  subprocess(
    '④ lock resolved 指向 npmmirror 镜像 → 红（白名单外 host）',
    cleanTree({
      'apps/admin-web/package-lock.json': {
        lockfileVersion: 3,
        packages: {
          '': { name: 'apps/admin-web', version: '0.0.1' },
          'node_modules/foo': {
            version: '1.0.0',
            resolved: 'https://registry.npmmirror.com/foo/-/foo-1.0.0.tgz',
            integrity: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
          },
        },
      },
    }),
    { code: 1, contains: ['白名单外的 resolved host', 'registry.npmmirror.com'] },
  );

  // ② 反证：同一份 lock 混两个 host → 红（非单源）
  subprocess(
    '⑤ 同一份 lock 混两个 host → 红（非单一源）',
    cleanTree({
      'apps/executor-node/package-lock.json': {
        lockfileVersion: 3,
        packages: {
          '': { name: 'apps/executor-node', version: '0.0.1' },
          'node_modules/foo': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
            integrity: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
          },
          'node_modules/bar': {
            version: '2.0.0',
            resolved: 'https://registry.example.com/bar/-/bar-2.0.0.tgz',
            integrity: 'sha512-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=',
          },
        },
      },
    }),
    { code: 1, contains: ['resolved 不是单一源', 'registry.example.com'] },
  );

  // ③ 反证：条目缺 integrity → 红
  subprocess(
    '⑥ lock 条目缺 integrity → 红（指纹覆盖率不足）',
    cleanTree({
      'apps/executor-desktop/package-lock.json': {
        lockfileVersion: 3,
        packages: {
          '': { name: 'apps/executor-desktop', version: '0.0.1' },
          'node_modules/react': { version: '19.3.1', resolved: 'https://registry.npmjs.org/react/-/react-19.3.1.tgz' },
        },
      },
    }),
    { code: 1, contains: ['缺 resolved/integrity', '缺 integrity', 'react'] },
  );

  // ③ 反证：条目缺 resolved → 红
  subprocess(
    '⑦ lock 条目缺 resolved → 红（指纹覆盖率不足）',
    cleanTree({
      'packages/docs-site/package-lock.json': {
        lockfileVersion: 3,
        packages: {
          '': { name: 'packages/docs-site', version: '0.0.1' },
          'node_modules/minisearch': { version: '7.2.0', integrity: 'sha512-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=' },
        },
      },
    }),
    { code: 1, contains: ['缺 resolved', 'minisearch'] },
  );

  // ④ 反证：install.sh 裸 npm install → 红
  subprocess(
    '⑧ install.sh 出现裸 npm install → 红（未走锁安装）',
    cleanTree({
      [INSTALL_SH]: '#!/usr/bin/env bash\nnpm install --omit=dev --silent\n',
    }),
    { code: 1, contains: ['仍出现裸 `npm install`', 'npm install'] },
  );

  // ④ 反证：注释/echo 里提到 npm install 不算命令 → 不误报
  subprocess(
    '⑨ 注释与 echo 文案提到 npm install → 绿（不得误报）',
    cleanTree({
      [INSTALL_SH]: '#!/usr/bin/env bash\n# 历史上用过 npm install，现已改 npm ci\necho "skip npm install"\nnpm ci --silent\n',
    }),
    { code: 0, contains: ['依赖安装走 npm ci'], absent: ['仍出现裸'] },
  );

  // 反证有牙：真实仓库当前状态喂进去必须绿（守卫真的在跑）
  cases.push({
    name: '⑩ 真实仓库当前状态全绿（守卫真的在跑，默认根=仓库根）',
    fn: () => {
      expectExit(runGuard(SELF), {
        code: 0,
        withinMs: 3000,
        contains: [`全部 ${NPM_UNITS.length} 个安装单元 .npmrc 均声明 ${COOLING_KEY}=${COOLING_VALUE}`],
        absent: ['✘', '结构红'],
        label: '⑩ 真实仓库',
      });
    },
  });

  const failed = reportCases(cases, { title: 'check-supply-chain selftest' });
  if (failed > 0) process.exit(1);
}

// ── CLI ─────────────────────────────────────────────────────────────────────
if (isMainEntry(import.meta.url, process.argv)) {
  if (process.argv.includes('--selftest')) {
    selftest();
  } else {
    const root = path.resolve(argValue(process.argv, '--root') ?? process.cwd());
    const { failures, checks, structure } = check(root);

    if (structure.length > 0) {
      console.error('');
      console.error('✖ 供应链守卫结构错误（判据本身不可信）：');
      for (const e of structure) console.error(`  · ${e}`);
      console.error('');
      process.exit(1);
    }
    for (const c of checks) console.log(`  ✔ ${c}`);
    if (failures.length > 0) {
      console.error('');
      for (const f of failures) console.error(`  ✘ ${f}`);
      console.error(`\n供应链守卫失败（${failures.length} 项）。依据见 docs/audit-live/2026-12-15/12-dependencies-supply-chain.md。`);
      process.exit(1);
    }
    console.log('\n供应链姿态完整（DEP-01/02/03/04 四条不变量均满足）。');
  }
}
