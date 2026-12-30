#!/usr/bin/env node
// Real-stack Playwright e2e preflight: catch a stale apps/admin-api/dist before
//
// Usage: node apps/admin-web/scripts/check-real-e2e-preflight.mjs
// Env:
//   REAL_E2E_AUTO_BUILD=1        auto-run `npm run build` in apps/admin-api when stale
//   REAL_E2E_CHECK_DB_MIGRATIONS=1  also run scripts/verify-e2e-migration-readiness.sh

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(scriptDir, '../../..');
const apiDir = join(root, 'apps/admin-api');
const srcDir = join(apiDir, 'src');
const distDir = join(apiDir, 'dist');
const distMain = join(distDir, 'main.js');
const distMigCli = join(distDir, 'migration-lock-cli.js');

const REMEDIATION = 'cd apps/admin-api && npm run build';
const DB_HINT = 'bash scripts/verify-e2e-migration-readiness.sh';

function fail(message) {
  console.error('[real-e2e-preflight] FAIL: ' + message);
  console.error('[real-e2e-preflight] Fix: ' + REMEDIATION);
  console.error('[real-e2e-preflight] Then (if DB is behind): ' + DB_HINT);
  process.exit(1);
}

function collectBuildInputs(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'test') continue;
      collectBuildInputs(full, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (/\.(spec|e2e-spec)\.ts$/.test(entry.name) || /\.d\.ts$/.test(entry.name)) continue;
    out.push(full);
  }
  return out;
}

function compiledMigrations() {
  const src = readdirSync(join(srcDir, 'migrations'))
    .filter((n) => n.endsWith('.ts') && !n.endsWith('.spec.ts') && !n.endsWith('.d.ts'))
    .map((n) => n.replace(/\.ts$/, ''))
    .sort();
  const dist = existsSync(join(distDir, 'migrations'))
    ? readdirSync(join(distDir, 'migrations'))
        .filter((n) => n.endsWith('.js'))
        .map((n) => n.replace(/\.js$/, ''))
        .sort()
    : [];
  return { src, dist, missing: src.filter((n) => !dist.includes(n)) };
}

function checkFreshness() {
  if (!existsSync(distMain) || !existsSync(distMigCli)) {
    fail('apps/admin-api/dist/main.js or dist/migration-lock-cli.js missing (build required)');
  }
  const distMtime = statSync(distMain).mtimeMs;
  const inputs = [
    ...collectBuildInputs(srcDir),
    join(apiDir, 'package.json'),
    join(apiDir, 'tsconfig.build.json'),
    join(apiDir, 'tsconfig.json'),
  ].filter((p) => existsSync(p));
  const stale = inputs.filter((p) => statSync(p).mtimeMs > distMtime);
  const mig = compiledMigrations();
  return { distMtime, inputs, stale, mig };
}

function report(stale, mig) {
  const problem = [];
  if (stale.length) {
    problem.push(
      `${stale.length} build input(s) newer than dist/main.js (e.g. ${relative(root, stale[0])})`
    );
  }
  if (mig.missing.length) {
    problem.push(
      `${mig.missing.length} migration(s) not compiled in dist (${mig.src.length} src vs ${mig.dist.length} dist, e.g. ${mig.missing[0]})`
    );
  }
  return problem;
}

let state = checkFreshness();
let problems = report(state.stale, state.mig);
if (problems.length && process.env.REAL_E2E_AUTO_BUILD === '1') {
  console.log('[real-e2e-preflight] stale dist detected, running: ' + REMEDIATION);
  execFileSync('npm', ['run', 'build'], { cwd: apiDir, stdio: 'inherit' });
  state = checkFreshness();
  problems = report(state.stale, state.mig);
}
if (problems.length) fail(problems.join('; '));

console.log(
  `[real-e2e-preflight] OK: dist fresh (${state.inputs.length} build inputs <= dist/main.js), ` +
    `${state.mig.dist.length}/${state.mig.src.length} migrations compiled`
);
console.log('[real-e2e-preflight] DB migration readiness: ' + DB_HINT);
if (process.env.REAL_E2E_CHECK_DB_MIGRATIONS === '1') {
  execFileSync('bash', ['scripts/verify-e2e-migration-readiness.sh'], { cwd: root, stdio: 'inherit' });
}