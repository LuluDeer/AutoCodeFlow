#!/usr/bin/env node
/**
 * Wave 56 DESKTOP-1 selftest:
 *   1. `src/main/local-doctor.ts` — Local Workstation Environment Doctor Engine
 *      (zero top-level Electron imports; 7 bounded, secret-safe dimensions:
 *      node_runtime, python_runtime, git_cli, work_dir disk thresholds,
 *      sandbox_readiness across linux/darwin/win32, control_plane_config URL
 *      & masked token safety, executor_health; overallStatus aggregation;
 *      strict secret/home-dir redaction proof; real temp-dir OS smoke test).
 *   2. `src/renderer/components/DesktopVaultAndDoctorDrawer.tsx` — Dual-tab
 *      Workstation Doctor & Encrypted Backup Vault Drawer
 *      (passphrase strength meter, typed BackupVaultErrorCode descriptions,
 *      doctor invoke envelope normalization, SSR render in zh & en across both
 *      Doctor and Vault tabs, and static design-system / lint hygiene checks).
 *
 * Run via:
 *   node apps/executor-desktop/tests/desktop-vault-doctor.selftest.mjs
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');
const requireFromDesktop = createRequire(path.join(DESKTOP_ROOT, 'package.json'));

const ts = requireFromDesktop('typescript');
const React = requireFromDesktop('react');
const ReactDOMServer = requireFromDesktop('react-dom/server');

const DOCTOR_PATH = path.join(DESKTOP_ROOT, 'src/main/local-doctor.ts');
const DRAWER_PATH = path.join(
  DESKTOP_ROOT,
  'src/renderer/components/DesktopVaultAndDoctorDrawer.tsx',
);
const OVERLAYS_PATH = path.join(
  DESKTOP_ROOT,
  'src/renderer/components/shell/DesktopWorkstationOverlays.tsx',
);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTsModule(filePath, extraDeps = {}, jsx = false) {
  const source = fs.readFileSync(filePath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: jsx ? ts.JsxEmit.React : ts.JsxEmit.None,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(extraDeps, spec)) {
      return extraDeps[spec];
    }
    if (
      spec.startsWith('node:') ||
      spec === 'fs' ||
      spec === 'os' ||
      spec === 'path' ||
      spec === 'child_process'
    ) {
      return requireFromDesktop(spec);
    }
    throw new Error(`Unexpected require "${spec}" while loading ${path.basename(filePath)}`);
  };

  new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', transpiled)(
    mod.exports,
    mod,
    customRequire,
    filePath,
    path.dirname(filePath),
    process,
  );
  return mod.exports;
}

function makeLucideStub() {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        return function MockIcon(props) {
          return React.createElement('svg', {
            'data-icon': String(prop),
            'aria-hidden': props?.['aria-hidden'] ?? 'true',
          });
        };
      },
    },
  );
}

function makeUiStub() {
  const passthrough = (tag) => {
    const Comp = React.forwardRef(({ children, ...rest }, ref) =>
      React.createElement(tag, { ...rest, ref }, children),
    );
    return Comp;
  };

  const TabsCtx = React.createContext('doctor');

  return {
    cn: (...parts) => parts.filter(Boolean).join(' '),
    Badge: ({ children, tone, size, ...rest }) =>
      React.createElement('span', { 'data-badge-tone': tone, 'data-badge-size': size, ...rest }, children),
    Button: ({ children, loading, variant, size, ...rest }) =>
      React.createElement(
        'button',
        { 'data-variant': variant, 'data-size': size, 'data-loading': loading ? 'true' : undefined, ...rest },
        children,
      ),
    Card: ({ children, elevated, interactive, ...rest }) =>
      React.createElement('div', { 'data-slot': 'card', ...rest }, children),
    Dialog: ({ open, children }) => (open ? React.createElement('div', { 'data-dialog': 'open' }, children) : null),
    DialogTitle: passthrough('h2'),
    DialogDescription: passthrough('p'),
    Field: ({ label, htmlFor, hint, error, required, children }) =>
      React.createElement(
        'div',
        { 'data-slot': 'field' },
        label ? React.createElement('label', { htmlFor }, label, required ? '*' : null) : null,
        children,
        error ? React.createElement('p', { role: 'alert' }, error) : hint ? React.createElement('p', null, hint) : null,
      ),
    Input: React.forwardRef(({ invalid, inputSize, ...rest }, ref) =>
      React.createElement('input', { ...rest, 'aria-invalid': invalid || undefined, ref }),
    ),
    Separator: () => React.createElement('hr'),
    SheetContent: ({ children, side, ...rest }) =>
      React.createElement('section', { 'data-sheet-side': side, ...rest }, children),
    StatusDot: ({ tone }) => React.createElement('span', { 'data-status-dot': tone }),
    Switch: ({ checked, onCheckedChange, ...rest }) =>
      React.createElement('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': Boolean(checked),
        onClick: () => onCheckedChange?.(!checked),
        ...rest,
      }),
    Tabs: ({ value, children, className }) =>
      React.createElement(
        TabsCtx.Provider,
        { value },
        React.createElement('div', { className, 'data-tabs-value': value }, children),
      ),
    TabsList: ({ children, ...rest }) => React.createElement('div', { role: 'tablist', ...rest }, children),
    TabsTrigger: ({ value, children, ...rest }) =>
      React.createElement('button', { type: 'button', role: 'tab', 'data-tab-trigger': value, ...rest }, children),
    TabsContent: ({ value, children, ...rest }) => {
      const current = React.useContext(TabsCtx);
      if (current !== value) return null;
      return React.createElement('div', { role: 'tabpanel', 'data-tab-content': value, ...rest }, children);
    },
  };
}

function makeHealthyDeps(overrides = {}) {
  const MiB = 1024 * 1024;
  return {
    now: () => new Date('2026-12-27T04:00:00.000Z'),
    platform: 'linux',
    arch: 'x64',
    appVersion: '1.12.4',
    embeddedNodeVersion: '22.14.0',
    nodeExecPath: '/usr/local/bin/node',
    workDir: '/Users/devuser/acf-work',
    homeDir: '/Users/devuser',
    controlPlane: {
      adminApiUrl: 'https://acf.example.internal',
      hasExecutorToken: true,
    },
    executor: {
      status: 'online',
      running: true,
      activeWorkCount: 2,
      executorPort: 9999,
      registrationConflict: false,
    },
    runCommand: async (cmd) => {
      if (cmd === 'node') return { ok: true, stdout: 'v22.14.0\n', stderr: '' };
      if (cmd === 'uv') return { ok: true, stdout: 'uv 0.5.12\n', stderr: '' };
      if (cmd === 'python3') return { ok: true, stdout: 'Python 3.12.7\n', stderr: '' };
      if (cmd === 'git') return { ok: true, stdout: 'git version 2.45.1\n', stderr: '' };
      if (cmd === 'bwrap') return { ok: true, stdout: 'bubblewrap 0.9.0\n', stderr: '' };
      return { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' };
    },
    existsFile: async () => false,
    workDirFs: {
      exists: async () => true,
      isDirectory: async () => true,
      isWritable: async () => ({ writable: true }),
      statfs: async () => ({ freeBytes: 4096 * MiB, totalBytes: 65536 * MiB }),
    },
    ...overrides,
  };
}

const doctor = loadTsModule(DOCTOR_PATH);
const drawerMod = loadTsModule(
  DRAWER_PATH,
  {
    react: React,
    'lucide-react': makeLucideStub(),
    '../i18n': { getRendererLocale: () => 'zh' },
    '../ui': makeUiStub(),
  },
  true,
);

/* ============================================================================
 * Part 1: local-doctor.ts Engine Tests
 * ========================================================================== */

console.log('\n[1/2] local-doctor.ts (Workstation Doctor Engine)');

await test('all 7 checks pass -> overallStatus healthy with structured report & sanitized markdown', async () => {
  const report = await doctor.runLocalWorkstationDoctor(makeHealthyDeps());
  assert.equal(report.format, 'acf-local-doctor/1');
  assert.equal(report.overallStatus, 'healthy');
  assert.equal(report.checkedAt, '2026-12-27T04:00:00.000Z');
  assert.equal(report.platform, 'linux');
  assert.equal(report.arch, 'x64');
  assert.equal(report.appVersion, '1.12.4');
  assert.deepEqual(report.counts, { pass: 7, warn: 0, fail: 0, total: 7 });

  const ids = report.checks.map((c) => c.id);
  assert.deepEqual(ids, [
    'node_runtime',
    'python_runtime',
    'git_cli',
    'work_dir',
    'sandbox_readiness',
    'control_plane_config',
    'executor_health',
  ]);
  for (const c of report.checks) {
    assert.equal(c.status, 'pass', `Expected ${c.id} to pass, got ${c.status}: ${c.summary}`);
    assert.equal(typeof c.durationMs, 'number');
  }
  assert.ok(report.summaryMarkdown.includes('OVERALL') || report.summaryMarkdown.includes('HEALTHY'));
  assert.ok(report.summaryMarkdown.includes('[PASS]'));
  assert.ok(!report.summaryMarkdown.includes('/Users/devuser'), 'homeDir must be redacted to ~');
  assert.ok(report.summaryMarkdown.includes('~/acf-work'));
});

await test('node_runtime: warns on outdated CLI or missing CLI with embedded runtime, fails when unavailable', async () => {
  const outdated = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      runCommand: async (cmd) =>
        cmd === 'node'
          ? { ok: true, stdout: 'v16.20.2\n', stderr: '' }
          : makeHealthyDeps().runCommand(cmd, ['--version'], 1000),
    }),
  );
  const outdatedCheck = outdated.checks.find((c) => c.id === 'node_runtime');
  assert.equal(outdatedCheck.status, 'warn');
  assert.ok(outdatedCheck.remediation);
  assert.equal(outdated.overallStatus, 'degraded');

  const embeddedOnly = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      runCommand: async (cmd) =>
        cmd === 'node'
          ? { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' }
          : makeHealthyDeps().runCommand(cmd, ['--version'], 1000),
    }),
  );
  assert.equal(embeddedOnly.checks.find((c) => c.id === 'node_runtime').status, 'warn');

  const totalMissing = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      embeddedNodeVersion: null,
      runCommand: async (cmd) =>
        cmd === 'node'
          ? { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' }
          : makeHealthyDeps().runCommand(cmd, ['--version'], 1000),
    }),
  );
  assert.equal(totalMissing.checks.find((c) => c.id === 'node_runtime').status, 'fail');
  assert.equal(totalMissing.overallStatus, 'unhealthy');
});

await test('python_runtime: passes with uv alone, warns with python3 alone, fails with neither', async () => {
  const uvOnly = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      runCommand: async (cmd) => {
        if (cmd === 'python3') return { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' };
        return makeHealthyDeps().runCommand(cmd, ['--version'], 1000);
      },
    }),
  );
  assert.equal(uvOnly.checks.find((c) => c.id === 'python_runtime').status, 'pass');

  const pyOnly = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      runCommand: async (cmd) => {
        if (cmd === 'uv') return { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' };
        return makeHealthyDeps().runCommand(cmd, ['--version'], 1000);
      },
    }),
  );
  assert.equal(pyOnly.checks.find((c) => c.id === 'python_runtime').status, 'warn');

  const neither = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      runCommand: async (cmd) => {
        if (cmd === 'uv' || cmd === 'python3') {
          return { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' };
        }
        return makeHealthyDeps().runCommand(cmd, ['--version'], 1000);
      },
    }),
  );
  assert.equal(neither.checks.find((c) => c.id === 'python_runtime').status, 'fail');
});

await test('git_cli: passes on Git 2+, warns on Git 1.x, fails when missing or timed out', async () => {
  const oldGit = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      runCommand: async (cmd) =>
        cmd === 'git'
          ? { ok: true, stdout: 'git version 1.9.5\n', stderr: '' }
          : makeHealthyDeps().runCommand(cmd, ['--version'], 1000),
    }),
  );
  assert.equal(oldGit.checks.find((c) => c.id === 'git_cli').status, 'warn');

  const noGit = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      runCommand: async (cmd) =>
        cmd === 'git'
          ? { ok: false, stdout: '', stderr: '', timedOut: true }
          : makeHealthyDeps().runCommand(cmd, ['--version'], 1000),
    }),
  );
  const noGitCheck = noGit.checks.find((c) => c.id === 'git_cli');
  assert.equal(noGitCheck.status, 'fail');
  assert.ok(noGitCheck.summary.toLowerCase().includes('timed out'));
});

await test('work_dir: enforces < 100 MiB fail, 100..500 MiB warn, >= 500 MiB pass, and writability checks', async () => {
  const MiB = 1024 * 1024;

  // Low disk warning: 250 MiB (< 500 MiB, >= 100 MiB)
  const lowWarn = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      workDirFs: {
        exists: async () => true,
        isDirectory: async () => true,
        isWritable: async () => ({ writable: true }),
        statfs: async () => ({ freeBytes: 250 * MiB, totalBytes: 10_000 * MiB }),
      },
    }),
  );
  assert.equal(lowWarn.checks.find((c) => c.id === 'work_dir').status, 'warn');

  // Critically low disk fail: 64 MiB (< 100 MiB)
  const lowFail = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      workDirFs: {
        exists: async () => true,
        isDirectory: async () => true,
        isWritable: async () => ({ writable: true }),
        statfs: async () => ({ freeBytes: 64 * MiB, totalBytes: 10_000 * MiB }),
      },
    }),
  );
  assert.equal(lowFail.checks.find((c) => c.id === 'work_dir').status, 'fail');
  assert.equal(lowFail.overallStatus, 'unhealthy');

  // Exact 500 MiB boundary -> pass
  const exact500 = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      workDirFs: {
        exists: async () => true,
        isDirectory: async () => true,
        isWritable: async () => ({ writable: true }),
        statfs: async () => ({ freeBytes: 500 * MiB }),
      },
    }),
  );
  assert.equal(exact500.checks.find((c) => c.id === 'work_dir').status, 'pass');

  // Not writable -> fail
  const notWritable = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      workDirFs: {
        exists: async () => true,
        isDirectory: async () => true,
        isWritable: async () => ({ writable: false, error: 'EACCES: permission denied' }),
        statfs: async () => ({ freeBytes: 4096 * MiB }),
      },
    }),
  );
  assert.equal(notWritable.checks.find((c) => c.id === 'work_dir').status, 'fail');

  // Missing dir -> fail
  const missingDir = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      workDirFs: {
        exists: async () => false,
        isDirectory: async () => false,
        isWritable: async () => ({ writable: false }),
        statfs: async () => null,
      },
    }),
  );
  assert.equal(missingDir.checks.find((c) => c.id === 'work_dir').status, 'fail');
});

await test('sandbox_readiness: Linux bwrap pass/warn and macOS/Windows native isolation advisories', async () => {
  const linuxNoBwrap = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      platform: 'linux',
      runCommand: async (cmd) =>
        cmd === 'bwrap'
          ? { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' }
          : makeHealthyDeps().runCommand(cmd, ['--version'], 1000),
    }),
  );
  const lb = linuxNoBwrap.checks.find((c) => c.id === 'sandbox_readiness');
  assert.equal(lb.status, 'warn');
  assert.ok(lb.remediation.includes('bubblewrap'));

  const macos = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({ platform: 'darwin' }),
  );
  const mc = macos.checks.find((c) => c.id === 'sandbox_readiness');
  assert.equal(mc.status, 'pass');
  assert.equal(mc.meta.backend, 'macos-native');
  assert.ok(mc.remediation.includes('Advisory'));

  const windows = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({ platform: 'win32' }),
  );
  const wc = windows.checks.find((c) => c.id === 'sandbox_readiness');
  assert.equal(wc.status, 'pass');
  assert.equal(wc.meta.backend, 'windows-native');
  assert.ok(wc.remediation.includes('Advisory'));
});

await test('control_plane_config: validates URL, warns on HTTP/missing token, and NEVER leaks secrets', async () => {
  const secretToken = 'acf-ultra-secret-exec-token-99887766';
  const embeddedPass = 'superHunter2Pass!';
  const queryLeak = 'leakQueryToken445566';
  const extraSecret = 'sk-live-secret-key-xyz987654';

  const withEmbedded = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      workDir: '/Users/secretperson/acf-work',
      homeDir: '/Users/secretperson',
      knownSecrets: [extraSecret],
      controlPlane: {
        adminApiUrl: `https://admin:${embeddedPass}@acf.corp.internal/api?token=${queryLeak}`,
        executorToken: secretToken,
      },
      executor: {
        status: 'stopped',
        running: false,
        activeWorkCount: 0,
        lastError: `Auth failed with Bearer ${secretToken} and ${extraSecret} at /Users/secretperson/app`,
      },
    }),
  );

  const cpCheck = withEmbedded.checks.find((c) => c.id === 'control_plane_config');
  assert.equal(cpCheck.status, 'warn');
  assert.equal(cpCheck.meta.urlDisplay, 'https://acf.corp.internal/api');
  assert.equal(cpCheck.meta.tokenPresent, true);

  const serialized = JSON.stringify(withEmbedded);
  for (const forbidden of [secretToken, embeddedPass, queryLeak, extraSecret, 'secretperson']) {
    assert.ok(
      !serialized.includes(forbidden),
      `SECRET LEAK DETECTED: "${forbidden}" appeared in LocalDoctorReport!`,
    );
    assert.ok(
      !withEmbedded.summaryMarkdown.includes(forbidden),
      `SECRET LEAK DETECTED: "${forbidden}" appeared in summaryMarkdown!`,
    );
  }

  // Invalid protocol fails
  const badUrl = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      controlPlane: { adminApiUrl: 'javascript:alert(1)', hasExecutorToken: true },
    }),
  );
  assert.equal(badUrl.checks.find((c) => c.id === 'control_plane_config').status, 'fail');

  // Non-loopback HTTP warns
  const plainHttp = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      controlPlane: { adminApiUrl: 'http://prod.example.com', hasExecutorToken: true },
    }),
  );
  assert.equal(plainHttp.checks.find((c) => c.id === 'control_plane_config').status, 'warn');

  // Loopback HTTP with token passes
  const localHttp = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      controlPlane: { adminApiUrl: 'http://127.0.0.1:3000', hasExecutorToken: true },
    }),
  );
  assert.equal(localHttp.checks.find((c) => c.id === 'control_plane_config').status, 'pass');
});

await test('executor_health: reflects active work count, stopped warn, and 409 conflict fail', async () => {
  const conflictReport = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      executor: {
        status: 'online',
        running: true,
        activeWorkCount: 1,
        executorPort: 9999,
        registrationConflict: true,
      },
    }),
  );
  assert.equal(conflictReport.checks.find((c) => c.id === 'executor_health').status, 'fail');
  assert.equal(conflictReport.overallStatus, 'unhealthy');

  const stoppedClean = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      executor: { status: 'stopped', running: false, activeWorkCount: 0 },
    }),
  );
  assert.equal(stoppedClean.checks.find((c) => c.id === 'executor_health').status, 'warn');
  assert.equal(stoppedClean.overallStatus, 'degraded');
});

await test('sanitizeDoctorText & timedCheck meta: redacts acf_*, underscore GitHub PATs, raw 3-part JWTs, and nested check.meta strings', async () => {
  const acfKey = 'acf_live_secret_token_99887766';
  const ghpToken = 'ghp_1234567890abcdef1234567890abcdef1234';
  const ghrToken = 'ghr_RefreshTokenExample1234567890';
  const ghoToken = 'gho_OauthTokenExample1234567890';
  const ghuToken = 'ghu_UserToServerExample1234567890';
  const ghsToken = 'ghs_ServerToServerExample1234567890';
  const skToken = 'sk-proj-secretKeyValue12345678';
  const glpatToken = 'glpat-' + 'GitLabSecret12345678';
  const rawJwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFsaWNlIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const trailingDashJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.sig123456-';

  const input = [
    `acf=${acfKey}`,
    `ghp=${ghpToken}`,
    `ghr=${ghrToken}`,
    `gho=${ghoToken}`,
    `ghu=${ghuToken}`,
    `ghs=${ghsToken}`,
    `sk=${skToken}`,
    `glpat=${glpatToken}`,
    `jwt=${rawJwt}`,
    `jwt2=${trailingDashJwt}`,
    'env=ACF_ADMIN_API_URL format=acf-local-doctor/1 dir=work-directory',
  ].join(' ');

  const cleaned = doctor.sanitizeDoctorText(input, { homeDir: '/Users/secretperson', maxChars: 2_000 });
  for (const secret of [
    acfKey,
    ghpToken,
    ghrToken,
    ghoToken,
    ghuToken,
    ghsToken,
    skToken,
    glpatToken,
    rawJwt,
    trailingDashJwt,
  ]) {
    assert.ok(!cleaned.includes(secret), `sanitizeDoctorText leaked secret: ${secret}`);
  }
  assert.ok(cleaned.includes('ACF_ADMIN_API_URL'), 'Must not mangle uppercase ACF_* env var names');
  assert.ok(cleaned.includes('acf-local-doctor/1'), 'Must not mangle acf-local-doctor format identifier');
  assert.ok(cleaned.includes('work-directory'), 'Must not mangle ordinary hyphenated words');

  // Direct recursive meta sanitizer check (nested objects, arrays, circular refs, depth limit)
  const cyclic = { label: `token ${acfKey}`, count: 3, ok: true, empty: null };
  cyclic.self = cyclic;
  const deep = { a: { b: { c: { d: { e: `deep ${ghpToken}` } } } } };
  const cleanedMeta = doctor.sanitizeDoctorMeta(
    {
      nested: { jwt: rawJwt, path: '/Users/secretperson/project' },
      list: [ghpToken, 42, false],
      cyclic,
      deep,
    },
    (s) => doctor.sanitizeDoctorText(s, { homeDir: '/Users/secretperson' }),
  );
  const metaJson = JSON.stringify(cleanedMeta);
  assert.ok(!metaJson.includes(acfKey), 'meta sanitizer leaked acf_*');
  assert.ok(!metaJson.includes(ghpToken), 'meta sanitizer leaked ghp_*');
  assert.ok(!metaJson.includes(rawJwt), 'meta sanitizer leaked JWT');
  assert.ok(!metaJson.includes('secretperson'), 'meta sanitizer leaked homeDir');
  assert.equal(cleanedMeta.list[1], 42);
  assert.equal(cleanedMeta.list[2], false);
  assert.equal(cleanedMeta.cyclic.self, '[circular]');
  assert.equal(cleanedMeta.deep.a.b.c, '[depth-limit]');

  // End-to-end timedCheck meta sanitization: subprocess stdout echoed into check.meta is scrubbed
  const report = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      homeDir: '/Users/secretperson',
      runCommand: async (cmd) => {
        if (cmd === 'git') {
          return {
            ok: true,
            stdout: `custom-git-wrapper ${acfKey} ${ghpToken} ${rawJwt} /Users/secretperson/bin\n`,
            stderr: '',
          };
        }
        if (cmd === 'uv') {
          return {
            ok: true,
            stdout: `uv-wrapper ${ghrToken} /Users/secretperson/.local/bin\n`,
            stderr: '',
          };
        }
        return makeHealthyDeps().runCommand(cmd, ['--version'], 1000);
      },
    }),
  );
  const gitCheck = report.checks.find((c) => c.id === 'git_cli');
  const pyCheck = report.checks.find((c) => c.id === 'python_runtime');
  assert.equal(typeof gitCheck.meta.version, 'string');
  assert.equal(typeof pyCheck.meta.uvVersion, 'string');
  const fullSerialized = JSON.stringify(report);
  for (const leaked of [acfKey, ghpToken, ghrToken, rawJwt, 'secretperson']) {
    assert.ok(!fullSerialized.includes(leaked), `Doctor report (including check.meta) leaked: ${leaked}`);
  }
});

await test('real OS smoke test: executes default Node/FS probes cleanly against a real temp workDir', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-local-doctor-smoke-'));
  try {
    const report = await doctor.runLocalWorkstationDoctor({
      workDir: tmpDir,
      controlPlane: { adminApiUrl: 'https://acf.example.internal', hasExecutorToken: true },
      executor: { status: 'online', running: true, activeWorkCount: 0, executorPort: 9999 },
      commandTimeoutMs: 2_000,
    });
    assert.equal(report.format, 'acf-local-doctor/1');
    assert.equal(report.checks.length, 7);
    const wd = report.checks.find((c) => c.id === 'work_dir');
    assert.ok(wd.status === 'pass' || wd.status === 'warn', `Unexpected real workDir status: ${wd.summary}`);
    assert.equal(wd.meta.writable, true);
    assert.ok(report.summaryMarkdown.length > 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * Part 2: DesktopVaultAndDoctorDrawer.tsx Logic, SSR & Compliance Tests
 * ========================================================================== */

console.log('\n[2/2] DesktopVaultAndDoctorDrawer.tsx (Pure Helpers, SSR & Design System)');

await test('evaluatePassphraseStrength enforces 8-char minimum and scales weak -> fair -> strong', () => {
  assert.equal(drawerMod.evaluatePassphraseStrength('').level, 'empty');
  assert.equal(drawerMod.evaluatePassphraseStrength('1234567').level, 'too_short');
  assert.equal(drawerMod.evaluatePassphraseStrength('1234567').meetsMinLength, false);

  const weak = drawerMod.evaluatePassphraseStrength('abcdefgh');
  assert.equal(weak.meetsMinLength, true);
  assert.equal(weak.level, 'weak');

  const fair = drawerMod.evaluatePassphraseStrength('Abcd1234');
  assert.equal(fair.meetsMinLength, true);
  assert.equal(fair.level, 'fair');

  const strong = drawerMod.evaluatePassphraseStrength('Correct-Horse-99!');
  assert.equal(strong.meetsMinLength, true);
  assert.equal(strong.level, 'strong');
  assert.equal(strong.score, 4);
});

await test('describeVaultErrorCode covers all BackupVaultErrorCode variants in zh and en', () => {
  const codes = [
    'WRONG_PASSPHRASE_OR_TAMPERED',
    'INVALID_FORMAT',
    'CHECKSUM_MISMATCH',
    'WEAK_PASSPHRASE',
    'FILE_TOO_LARGE',
    'CONFIG_REJECTED',
    'INTERNAL_ERROR',
  ];
  for (const locale of ['zh', 'en']) {
    for (const code of codes) {
      const desc = drawerMod.describeVaultErrorCode(code, locale, 'raw fallback');
      assert.ok(desc.title.length > 0, `Missing title for ${code} (${locale})`);
      assert.ok(desc.remediation.length > 0, `Missing remediation for ${code} (${locale})`);
    }
  }
});

await test('normalizeDoctorInvokeResult handles raw reports, envelopes, and invalid payloads', async () => {
  const sample = await doctor.runLocalWorkstationDoctor(makeHealthyDeps());
  assert.equal(drawerMod.normalizeDoctorInvokeResult(sample)?.format, 'acf-local-doctor/1');
  assert.equal(
    drawerMod.normalizeDoctorInvokeResult({ ok: true, report: sample })?.format,
    'acf-local-doctor/1',
  );
  assert.equal(drawerMod.normalizeDoctorInvokeResult({ ok: false, error: 'boom' }), null);
  assert.equal(drawerMod.normalizeDoctorInvokeResult(null), null);
});

await test('SSR renders Doctor tab (with report & remediation) and Vault tab in zh & en', async () => {
  const sampleReport = await doctor.runLocalWorkstationDoctor(
    makeHealthyDeps({
      platform: 'linux',
      runCommand: async (cmd) =>
        cmd === 'bwrap'
          ? { ok: false, stdout: '', stderr: '', errorCode: 'ENOENT' }
          : makeHealthyDeps().runCommand(cmd, ['--version'], 1000),
    }),
  );

  // Closed renders empty
  const closedHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerMod.DesktopVaultAndDoctorDrawer, {
      open: false,
      onOpenChange: () => undefined,
    }),
  );
  assert.equal(closedHtml, '');

  // Doctor tab (en) with populated report
  const doctorEnHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerMod.DesktopVaultAndDoctorDrawer, {
      open: true,
      onOpenChange: () => undefined,
      defaultTab: 'doctor',
      locale: 'en',
      initialReport: sampleReport,
    }),
  );
  assert.ok(doctorEnHtml.includes('Workstation Doctor'));
  assert.ok(doctorEnHtml.includes('Run Diagnostics'));
  assert.ok(doctorEnHtml.includes('Copy Sanitized Report'));
  assert.ok(doctorEnHtml.includes('doctor-check-node_runtime'));
  assert.ok(doctorEnHtml.includes('doctor-check-executor_health'));
  assert.ok(doctorEnHtml.includes('doctor-check-remediation-sandbox_readiness'));
  assert.ok(doctorEnHtml.includes('bubblewrap'));

  // Doctor tab (zh) empty state
  const doctorZhEmpty = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerMod.DesktopVaultAndDoctorDrawer, {
      open: true,
      onOpenChange: () => undefined,
      defaultTab: 'doctor',
      locale: 'zh',
    }),
  );
  assert.ok(doctorZhEmpty.includes('运行诊断'));
  assert.ok(doctorZhEmpty.includes('复制脱敏报告'));
  assert.ok(doctorZhEmpty.includes('doctor-empty-state'));

  // Vault tab (en) with Export & Restore cards
  const vaultEnHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerMod.DesktopVaultAndDoctorDrawer, {
      open: true,
      onOpenChange: () => undefined,
      defaultTab: 'vault',
      locale: 'en',
      vaultBridge: {
        exportVault: async () => ({ ok: false, canceled: true }),
        inspectVault: async () => ({ ok: false, canceled: true }),
        importVault: async () => ({ ok: false, canceled: true }),
      },
    }),
  );
  assert.ok(vaultEnHtml.includes('vault-export-card'));
  assert.ok(vaultEnHtml.includes('vault-restore-card'));
  assert.ok(vaultEnHtml.includes('vault-passphrase-strength'));
  assert.ok(vaultEnHtml.includes('Export .acfvault'));
  assert.ok(vaultEnHtml.includes('Pick &amp; Inspect .acfvault'));
  assert.ok(vaultEnHtml.includes('Restore Backup'));

  // Vault tab (zh)
  const vaultZhHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerMod.DesktopVaultAndDoctorDrawer, {
      open: true,
      onOpenChange: () => undefined,
      defaultTab: 'vault',
      locale: 'zh',
      vaultBridge: {
        exportVault: async () => ({ ok: false, canceled: true }),
        inspectVault: async () => ({ ok: false, canceled: true }),
        importVault: async () => ({ ok: false, canceled: true }),
      },
    }),
  );
  assert.ok(vaultZhHtml.includes('导出 .acfvault'));
  assert.ok(vaultZhHtml.includes('选择并检视 .acfvault'));
  assert.ok(vaultZhHtml.includes('解密并恢复备份'));
});

await test('copySanitizedDoctorReport & DesktopWorkstationOverlays clipboard bridge handle ok:false and missing bridge truthfully', async () => {
  // 1. Drawer helper: explicit true succeeds without calling navigator fallback
  let navCalls = [];
  const okDirect = await drawerMod.copySanitizedDoctorReport('# Report', {
    onCopyReport: async () => true,
    clipboardWriteText: async (text) => {
      navCalls.push(text);
    },
  });
  assert.equal(okDirect, true);
  assert.deepEqual(navCalls, [], 'Must not invoke fallback when onCopyReport returns true');

  // 2. Drawer helper: explicit false fails without invoking fallback
  navCalls = [];
  const failDirect = await drawerMod.copySanitizedDoctorReport('# Report', {
    onCopyReport: async () => false,
    clipboardWriteText: async (text) => {
      navCalls.push(text);
    },
  });
  assert.equal(failDirect, false);
  assert.deepEqual(navCalls, [], 'Must not invoke fallback when onCopyReport returns false');

  // 3. Drawer helper: undefined from onCopyReport falls through to clipboardWriteText (success when present)
  navCalls = [];
  const fallbackOk = await drawerMod.copySanitizedDoctorReport('# Report', {
    onCopyReport: () => undefined,
    clipboardWriteText: async (text) => {
      navCalls.push(text);
    },
  });
  assert.equal(fallbackOk, true);
  assert.deepEqual(navCalls, ['# Report'], 'undefined result must fall through to navigator clipboard');

  // 4. Drawer helper: undefined from onCopyReport + no navigator.clipboard fails truthfully (NOT falsely copied)
  const prevNavigator = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
      writable: true,
    });
    const fallbackMissing = await drawerMod.copySanitizedDoctorReport('# Report', {
      onCopyReport: () => undefined,
    });
    assert.equal(fallbackMissing, false, 'Must report failure when onCopyReport returns undefined and clipboard is unavailable');

    // 5. Drawer helper: undefined from onCopyReport + rejecting navigator.clipboard fails truthfully
    const fallbackReject = await drawerMod.copySanitizedDoctorReport('# Report', {
      onCopyReport: async () => undefined,
      clipboardWriteText: async () => {
        throw new Error('clipboard permission denied');
      },
    });
    assert.equal(fallbackReject, false);
  } finally {
    if (prevNavigator === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNavigator,
        configurable: true,
        writable: true,
      });
    }
  }

  // 6. DesktopWorkstationOverlays copyDoctorReportViaDesktopBridge: checks res.ok === true & falls back truthfully
  const noopModule = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === '__esModule') return true;
        if (prop === 'default') return () => null;
        return () => null;
      },
    },
  );
  const overlaysSource = fs.readFileSync(OVERLAYS_PATH, 'utf8');
  const overlaysTranspiled = ts.transpileModule(overlaysSource, {
    fileName: OVERLAYS_PATH,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const overlaysMod = { exports: {} };
  new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', overlaysTranspiled)(
    overlaysMod.exports,
    overlaysMod,
    (spec) => {
      if (spec === 'react') return React;
      if (spec === 'lucide-react') return makeLucideStub();
      return noopModule;
    },
    OVERLAYS_PATH,
    path.dirname(OVERLAYS_PATH),
    process,
  );

  const copyViaDesktop = overlaysMod.exports.copyDoctorReportViaDesktopBridge;
  assert.equal(typeof copyViaDesktop, 'function', 'copyDoctorReportViaDesktopBridge must be exported');

  // { ok: true } -> true
  assert.equal(
    await copyViaDesktop('# Report', {
      writeClipboardText: async () => ({ ok: true }),
      clipboardWriteText: undefined,
    }),
    true,
  );

  // { ok: false, error: 'denied' } -> false (must NOT swallow ok:false!)
  let fallbackUsedOnDenied = false;
  assert.equal(
    await copyViaDesktop('# Report', {
      writeClipboardText: async () => ({ ok: false, error: 'denied' }),
      clipboardWriteText: async () => {
        fallbackUsedOnDenied = true;
      },
    }),
    false,
  );
  assert.equal(fallbackUsedOnDenied, false, 'Explicit { ok: false } from Electron bridge must return false');

  // Rejected Electron bridge -> false
  assert.equal(
    await copyViaDesktop('# Report', {
      writeClipboardText: async () => {
        throw new Error('ipc boom');
      },
      clipboardWriteText: undefined,
    }),
    false,
  );

  // Missing writeClipboardText -> falls back to navigator.clipboard.writeText truthfully
  const copiedFallback = [];
  assert.equal(
    await copyViaDesktop('# Report', {
      writeClipboardText: undefined,
      clipboardWriteText: async (text) => {
        copiedFallback.push(text);
      },
    }),
    true,
  );
  assert.deepEqual(copiedFallback, ['# Report']);

  // Missing writeClipboardText + missing navigator.clipboard -> false
  assert.equal(
    await copyViaDesktop('# Report', {
      writeClipboardText: undefined,
      clipboardWriteText: undefined,
    }),
    false,
  );

  // Falsy undefined bridge response -> falls back to navigator.clipboard.writeText
  const copiedFromFalsy = [];
  assert.equal(
    await copyViaDesktop('# Report', {
      writeClipboardText: async () => undefined,
      clipboardWriteText: async (text) => {
        copiedFromFalsy.push(text);
      },
    }),
    true,
  );
  assert.deepEqual(copiedFromFalsy, ['# Report']);
});

await test('static hygiene: zero Electron in local-doctor, zero AntD/raw-hex/transition-all/any/eslint-disable', () => {
  const doctorSrc = fs.readFileSync(DOCTOR_PATH, 'utf8');
  const drawerSrc = fs.readFileSync(DRAWER_PATH, 'utf8');

  assert.ok(
    !/from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\)/.test(doctorSrc),
    'local-doctor.ts must have ZERO Electron imports',
  );
  assert.ok(
    !/from\s+['"](?:antd|@ant-design\/)/.test(drawerSrc),
    'DesktopVaultAndDoctorDrawer.tsx must not import AntD',
  );
  assert.ok(
    !/#[0-9a-fA-F]{3,8}\b/.test(drawerSrc),
    'DesktopVaultAndDoctorDrawer.tsx must not contain raw hex colors',
  );
  assert.ok(
    !/transition-all|transition:\s*all/.test(drawerSrc),
    'DesktopVaultAndDoctorDrawer.tsx must not use transition-all',
  );
  assert.ok(
    !/eslint-disable/.test(drawerSrc) && !/eslint-disable/.test(doctorSrc),
    'Neither file may contain eslint-disable comments',
  );
  assert.ok(
    !/:\s*any\b|\bas\s+any\b/.test(drawerSrc) && !/:\s*any\b|\bas\s+any\b/.test(doctorSrc),
    'Neither file may use explicit any',
  );
});

console.log(`\nPASS: desktop-vault-doctor selftest (${passed} checks)\n`);
