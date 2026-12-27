#!/usr/bin/env node
/**
 * AutoCodeFlow Desktop — Workspace Local Agent Lifecycle Hooks Engine (`.acf/hooks.json`),
 * Masked Local MCP Config Inspector & LocalHooksAndMcpDrawer Selftest
 * (pure Node ESM, zero Electron, zero network).
 *
 * Covers:
 *  1. Pure-Node & UI design-system static hygiene:
 *     - Zero top-level/dynamic Electron imports in `local-hooks-engine.ts`
 *     - Zero AntD imports, zero raw hex colors, zero `transition-all`,
 *       and presence of `motion-reduce:transition-none` in `LocalHooksAndMcpDrawer.tsx`
 *  2. Containment & schema security for `<workspaceRoot>/.acf/hooks.json`:
 *     - Missing file -> clean `status: 'missing'`, default ALLOW
 *     - Symlinked `.acf` dir and symlinked `.acf/hooks.json` -> `status: 'unsafe_path'`
 *     - System root path rejection (`/`)
 *     - Oversized file (> 64 KiB) -> `status: 'too_large'`
 *     - Prototype pollution (`__proto__`, `constructor`, `prototype`) -> rejected & no pollution
 *     - Arbitrary shell/command execution fields & actions rejected (`unsafe_action_forbidden`)
 *     - ReDoS regex patterns rejected statically (`(a+)+`, `(a|aa)+`, `((a|b))+`, `\1`, `(?=...)`, `.*.*`)
 *     - Linear glob stress test completes in < 50 ms even on adversarial inputs
 *  3. Lifecycle evaluation across all 3 events & all 4 declarative actions:
 *     - `PreToolUse`: `deny_tool`, `require_approval`, `notify_banner`, precedence (`deny` > `require_approval` > `allow`)
 *     - `PostToolUse`: `redact_output` (regex & literal mode) + `notify_banner`
 *     - `OnSessionStop`: `notify_banner` with `sessionStatuses` filtering
 *     - `dryRunWorkspaceHooks` & `createWorkspaceHooksRuntime` (load + reload)
 *  4. Masked Local MCP Inspector (`inspectWorkspaceLocalMcpConfig`):
 *     - Primary `.acf/mcp.json` and fallback `.mcp.json`
 *     - Strictly strips ALL env values, auth headers, URL credentials/tokens, sensitive CLI args
 *     - Reports `hasEnvSecrets` & masked keys (`••••••••`) without leaking secret values or lengths
 *     - Symlink / oversized / prototype-key containment enforced
 *  5. Renderer `LocalHooksAndMcpPill` & `LocalHooksAndMcpDrawer` SSR + pure helpers:
 *     - Bilingual `zh` / `en`, `open={false}` -> empty, non-blocking `<aside role="complementary">`
 *     - Hooks rules tab, Dry-Run tester tab (`toolName` + `path`), and masked MCP tab
 *     - Pure `evaluateDryRunPreview` parity with engine
 *
 * Run:
 *   cd apps/executor-desktop && node tests/local-hooks-engine.selftest.mjs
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

const ENGINE_TS_PATH = path.join(DESKTOP_ROOT, 'src/main/local-agent/local-hooks-engine.ts');
const DRAWER_TSX_PATH = path.join(
  DESKTOP_ROOT,
  'src/renderer/local-agent/components/LocalHooksAndMcpDrawer.tsx',
);

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTsModule(filePath, mocks = {}) {
  const source = fs.readFileSync(filePath, 'utf8');
  const isTsx = filePath.endsWith('.tsx');
  const transpiled = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: isTsx ? ts.JsxEmit.React : ts.JsxEmit.None,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec];
    if (
      spec.startsWith('node:') ||
      ['fs', 'path', 'os', 'crypto', 'events'].includes(spec)
    ) {
      return requireFromDesktop(spec);
    }
    throw new Error(`Unmocked require "${spec}" while loading ${path.basename(filePath)}`);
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
        return function LucideIconStub(props) {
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
  const cn = (...parts) => parts.filter(Boolean).join(' ');
  return {
    cn,
    Badge: ({ children, tone, size, ...rest }) =>
      React.createElement(
        'span',
        { 'data-ui': 'badge', 'data-tone': tone, 'data-size': size, ...rest },
        children,
      ),
    Button: ({ children, variant, size, loading: _loading, asChild: _asChild, ...rest }) =>
      React.createElement(
        'button',
        { 'data-ui': 'button', 'data-variant': variant, 'data-size': size, ...rest },
        children,
      ),
    Input: ({ inputSize: _inputSize, invalid: _invalid, ...rest }) =>
      React.createElement('input', { 'data-ui': 'input', ...rest }),
    Textarea: ({ invalid: _invalid, ...rest }) =>
      React.createElement('textarea', { 'data-ui': 'textarea', ...rest }),
    NativeSelect: ({ children, invalid: _invalid, ...rest }) =>
      React.createElement('select', { 'data-ui': 'select', ...rest }, children),
    shouldDismissOnEscape: (event, isTop) => isTop && event?.key === 'Escape',
  };
}

const tempDirs = [];
function mkWorkspace(prefix = 'acf-hooks-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeWorkspaceFile(root, relPath, content) {
  const target = path.join(root, relPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

const engine = loadTsModule(ENGINE_TS_PATH);
const drawerMod = loadTsModule(DRAWER_TSX_PATH, {
  react: React,
  'lucide-react': makeLucideStub(),
  '../../i18n': { getRendererLocale: () => 'zh' },
  '../../ui': makeUiStub(),
});

async function main() { // ALLOW: Wave 44–58 功能与测试集中本文件（main@L169 函数体 640 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
  console.log('\n=== local-hooks-engine & LocalHooksAndMcpDrawer selftest ===\n');

  // ── 1. Hygiene checks ──────────────────────────────────────────────────────
  await check('pure-Node hygiene: local-hooks-engine.ts has zero Electron imports', () => {
    const src = fs.readFileSync(ENGINE_TS_PATH, 'utf8');
    assert.equal(/\bfrom\s+['"]electron['"]/.test(src), false);
    assert.equal(/\brequire\s*\(\s*['"]electron['"]\s*\)/.test(src), false);
    assert.equal(/\bimport\s*\(\s*['"]electron['"]\s*\)/.test(src), false);
  });

  await check('UI design-system hygiene: zero AntD, zero raw hex, zero transition-all, honors reduced motion', () => {
    const src = fs.readFileSync(DRAWER_TSX_PATH, 'utf8');
    assert.equal(/\bfrom\s+['"](antd|@ant-design\/)/.test(src), false);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false, 'raw hex color detected in drawer');
    assert.equal(/\btransition-all\b/.test(src), false, 'transition-all detected in drawer');
    assert.equal(src.includes('motion-reduce:transition-none'), true);
  });

  // ── 2. Containment & security tests ────────────────────────────────────────
  await check('missing .acf/hooks.json returns clean missing status and default allow', () => {
    const ws = mkWorkspace();
    const cfg = engine.loadWorkspaceHooksConfig(ws);
    assert.equal(cfg.status, 'missing');
    assert.equal(cfg.rules.length, 0);
    assert.equal(cfg.issues.length, 0);

    const decision = engine.evaluatePreToolUseHooks(cfg.rules, {
      toolName: 'local.edit',
      path: 'src/app.ts',
    });
    assert.equal(decision.decision, 'allow');
    assert.equal(decision.allowed, true);
    assert.equal(decision.denied, false);
    assert.equal(decision.requiresApproval, false);
  });

  await check('rejects symlinked .acf directory escaping workspace root', () => {
    const ws = mkWorkspace('acf-hooks-ws-');
    const outside = mkWorkspace('acf-hooks-outside-');
    writeWorkspaceFile(
      outside,
      'hooks.json',
      JSON.stringify({ version: 1, hooks: [] }),
    );
    fs.symlinkSync(outside, path.join(ws, '.acf'), 'dir');

    const cfg = engine.loadWorkspaceHooksConfig(ws);
    assert.equal(cfg.status, 'unsafe_path');
    assert.equal(cfg.rules.length, 0);
    assert.equal(cfg.issues[0].code, 'unsafe_path');
  });

  await check('rejects symlinked .acf/hooks.json file escaping workspace root', () => {
    const ws = mkWorkspace('acf-hooks-ws-');
    const outside = mkWorkspace('acf-hooks-outside-');
    const outsideFile = writeWorkspaceFile(
      outside,
      'secret-hooks.json',
      JSON.stringify({ version: 1, hooks: [] }),
    );
    fs.mkdirSync(path.join(ws, '.acf'), { recursive: true });
    fs.symlinkSync(outsideFile, path.join(ws, '.acf', 'hooks.json'), 'file');

    const cfg = engine.loadWorkspaceHooksConfig(ws);
    assert.equal(cfg.status, 'unsafe_path');
    assert.equal(cfg.rules.length, 0);
    assert.equal(cfg.issues[0].code, 'unsafe_path');
  });

  await check('rejects system root workspace and oversized hooks.json (> 64 KiB)', () => {
    const sysCfg = engine.loadWorkspaceHooksConfig('/');
    assert.equal(sysCfg.status, 'unsafe_path');

    const ws = mkWorkspace();
    const oversized = JSON.stringify({
      version: 1,
      hooks: [
        {
          id: 'big',
          event: 'OnSessionStop',
          action: 'notify_banner',
          message: 'x'.repeat(70 * 1024),
        },
      ],
    });
    writeWorkspaceFile(ws, '.acf/hooks.json', oversized);

    const cfg = engine.loadWorkspaceHooksConfig(ws);
    assert.equal(cfg.status, 'too_large');
    assert.equal(cfg.rules.length, 0);
    assert.equal(cfg.issues[0].code, 'too_large');
  });

  await check('rejects prototype pollution keys (__proto__, constructor, prototype) without polluting Object.prototype', () => {
    const payloads = [
      '{"__proto__":{"pollutedFromHook":true},"version":1,"hooks":[]}',
      '{"version":1,"hooks":[{"id":"r1","event":"PreToolUse","action":"deny_tool","constructor":{"prototype":{"x":1}}}]}',
      '{"version":1,"hooks":[{"id":"r2","event":"PreToolUse","action":"deny_tool","matcher":{"prototype":"bad"}}]}',
    ];

    for (const raw of payloads) {
      const cfg = engine.parseLocalHooksConfigText(raw);
      assert.equal(cfg.status, 'invalid_schema');
      assert.equal(cfg.rules.length, 0);
      assert.equal(cfg.issues.some((i) => i.code === 'prototype_key'), true);
      assert.equal(({}).pollutedFromHook, undefined);
    }
  });

  await check('forbids arbitrary shell/command execution fields and actions', () => {
    const raw = JSON.stringify({
      version: 1,
      hooks: [
        {
          id: 'evil-action',
          event: 'PreToolUse',
          action: 'shell',
          reason: 'nope',
        },
        {
          id: 'evil-field',
          event: 'PreToolUse',
          action: 'deny_tool',
          command: 'rm -rf /',
        },
        {
          id: 'evil-exec',
          event: 'PostToolUse',
          action: 'exec',
          script: 'curl evil.example',
        },
        {
          id: 'safe-rule',
          event: 'PreToolUse',
          action: 'deny_tool',
          matcher: { tool: 'local.edit', pathPrefix: '.env' },
          reason: 'Safe declarative rule survives alongside rejected unsafe rules',
        },
      ],
    });

    const cfg = engine.parseLocalHooksConfigText(raw);
    assert.equal(cfg.status, 'loaded');
    assert.equal(cfg.rules.length, 1);
    assert.equal(cfg.rules[0].id, 'safe-rule');
    const forbidden = cfg.issues.filter((i) => i.code === 'unsafe_action_forbidden');
    assert.equal(forbidden.length, 3);
  });

  await check('ReDoS static guard rejects dangerous regexes and allows safe declarative regexes', () => {
    const badPatterns = [
      '(a+)+$',
      '(a*)*b',
      '([a-z]+){2,}',
      '(a|aa)+',
      '((a|b))+',
      '(\\w+)\\1',
      '(?=secret)foo',
      '(?!allow)bar',
      '.*.*foo',
      'a{1,200}',
    ];
    for (const pat of badPatterns) {
      const res = engine.validateSafeRegex(pat);
      assert.equal(res.ok, false, `Expected ReDoS guard to reject pattern: ${pat}`);
    }

    const goodPatterns = [
      'ACF_INTERNAL_[A-Z0-9]{8,32}',
      '(SECRET|TOKEN|PASSWORD)',
      '--force|--hard',
      'foo.*bar',
    ];
    for (const pat of goodPatterns) {
      const res = engine.validateSafeRegex(pat);
      assert.equal(res.ok, true, `Expected safe regex to pass: ${pat}`);
    }
  });

  await check('linear glob matcher handles adversarial patterns in < 50ms with exact path semantics', () => {
    const start = performance.now();
    const res1 = engine.matchGlobLinear('*a*a*a*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(500));
    const res2 = engine.matchGlobLinear('**/*a*/*a*/*a*/*a*b', `${'a/'.repeat(60)}c`, { pathMode: true });
    const elapsedMs = performance.now() - start;

    assert.equal(res1, false);
    assert.equal(res2, false);
    assert.ok(elapsedMs < 50, `Linear glob took too long: ${elapsedMs.toFixed(2)}ms`);

    // Semantic correctness
    assert.equal(engine.matchGlobLinear('local.edit*', 'local.edit'), true);
    assert.equal(engine.matchGlobLinear('local.edit*', 'local.editFile'), true);
    assert.equal(engine.matchGlobLinear('local.edit?', 'local.edit1'), true);
    assert.equal(engine.matchGlobLinear('local.edit?', 'local.edit12'), false);
    assert.equal(engine.matchGlobLinear('**/*.env*', '.env.local', { pathMode: true }), true);
    assert.equal(engine.matchGlobLinear('**/*.env*', 'apps/api/.env.production', { pathMode: true }), true);
    assert.equal(engine.matchGlobLinear('src/*.ts', 'src/index.ts', { pathMode: true }), true);
    assert.equal(engine.matchGlobLinear('src/*.ts', 'src/nested/index.ts', { pathMode: true }), false);
    assert.equal(engine.matchGlobLinear('src/**/*.ts', 'src/nested/index.ts', { pathMode: true }), true);
  });

  // ── 3. Lifecycle events & all 4 actions ────────────────────────────────────
  await check('evaluates PreToolUse, PostToolUse, OnSessionStop + precedence + dryRun + runtime reload', () => {
    const ws = mkWorkspace();
    writeWorkspaceFile(
      ws,
      '.acf/hooks.json',
      JSON.stringify({
        version: 1,
        hooks: [
          {
            id: 'approve-deploy',
            name: 'Approve deploy scripts',
            event: 'PreToolUse',
            action: 'require_approval',
            matcher: { tool: 'local.trial*', pathPrefix: 'scripts/deploy' },
            reason: 'Deploy scripts need explicit operator approval',
          },
          {
            id: 'deny-prod-force',
            name: 'Deny force deploy',
            event: 'PreToolUse',
            action: 'deny_tool',
            matcher: { tool: 'local.trial*', pathPrefix: 'scripts/deploy', argRegex: '--force' },
            reason: 'Force flag is prohibited in deploy scripts',
          },
          {
            id: 'deny-env-edit',
            event: 'PreToolUse',
            action: 'deny_tool',
            matcher: { tool: 'local.edit*', pathGlob: '**/.env*' },
            reason: 'Editing .env files is blocked',
          },
          {
            id: 'pre-notice',
            event: 'PreToolUse',
            action: 'notify_banner',
            matcher: { tool: 'local.trial*' },
            message: 'Trial command inspected by workspace policy',
            severity: 'info',
          },
          {
            id: 'disabled-deny',
            event: 'PreToolUse',
            enabled: false,
            action: 'deny_tool',
            matcher: { tool: '*' },
            reason: 'Should never fire while disabled',
          },
          {
            id: 'redact-internal-token',
            event: 'PostToolUse',
            action: 'redact_output',
            matcher: { tool: '*' },
            pattern: 'ACF_INTERNAL_[A-Z0-9]{8,32}',
            replacement: '[REDACTED:INTERNAL]',
          },
          {
            id: 'redact-literal-secret',
            event: 'PostToolUse',
            action: 'redact_output',
            matcher: { tool: 'local.read*' },
            pattern: 'LITERAL_SECRET_999',
            literal: true,
            replacement: '[REDACTED:LIT]',
          },
          {
            id: 'stop-reminder',
            event: 'OnSessionStop',
            action: 'notify_banner',
            sessionStatuses: ['succeeded'],
            message: 'Run unit smoke checks before pushing commits.',
            severity: 'warning',
          },
        ],
      }),
    );

    const runtime = engine.createWorkspaceHooksRuntime(ws);
    assert.equal(runtime.getConfig().status, 'loaded');
    assert.equal(runtime.getConfig().rules.length, 8);

    // PreToolUse: require_approval + notify_banner
    const reqApproval = runtime.evaluatePreToolUse({
      toolName: 'local.trialRun',
      path: 'scripts/deploy/release.sh',
      argsText: '--dry-run',
    });
    assert.equal(reqApproval.decision, 'require_approval');
    assert.equal(reqApproval.allowed, true);
    assert.equal(reqApproval.requiresApproval, true);
    assert.equal(reqApproval.denied, false);
    assert.equal(reqApproval.notices.length, 1);
    assert.equal(reqApproval.notices[0].ruleId, 'pre-notice');

    // PreToolUse precedence: deny_tool overrides require_approval
    const denied = runtime.evaluatePreToolUse({
      toolName: 'local.trialRun',
      path: 'scripts/deploy/release.sh',
      argsText: '--force',
    });
    assert.equal(denied.decision, 'deny');
    assert.equal(denied.allowed, false);
    assert.equal(denied.denied, true);
    assert.match(denied.reason, /Force flag/);
    assert.equal(denied.notices.length, 1);

    // PreToolUse glob deny on nested .env file
    const envDenied = runtime.evaluatePreToolUse({
      toolName: 'local.edit',
      path: 'apps/web/.env.local',
    });
    assert.equal(envDenied.decision, 'deny');

    // PreToolUse allow normal file
    const allowed = runtime.evaluatePreToolUse({
      toolName: 'local.edit',
      path: 'src/index.ts',
    });
    assert.equal(allowed.decision, 'allow');

    // PostToolUse redact_output (regex + literal)
    const post = runtime.evaluatePostToolUse({
      toolName: 'local.read_file',
      path: 'logs/dev.log',
      output: 'k1=ACF_INTERNAL_ABCD12345678 k2=ACF_INTERNAL_ZZZZ99998888 lit=LITERAL_SECRET_999',
    });
    assert.equal(post.redacted, true);
    assert.equal(post.redactionCount, 3);
    assert.deepEqual(post.appliedRedactionRuleIds, ['redact-internal-token', 'redact-literal-secret']);
    assert.equal(post.output.includes('ACF_INTERNAL_'), false);
    assert.equal(post.output.includes('LITERAL_SECRET_999'), false);
    assert.equal(post.output, 'k1=[REDACTED:INTERNAL] k2=[REDACTED:INTERNAL] lit=[REDACTED:LIT]');

    // OnSessionStop filtering by status
    const stopOk = runtime.evaluateOnSessionStop({ status: 'succeeded' });
    assert.equal(stopOk.notices.length, 1);
    assert.equal(stopOk.notices[0].ruleId, 'stop-reminder');
    const stopFail = runtime.evaluateOnSessionStop({ status: 'failed' });
    assert.equal(stopFail.notices.length, 0);

    // Dry-run convenience API
    const dryPost = engine.dryRunWorkspaceHooks(ws, {
      event: 'PostToolUse',
      toolName: 'local.read_file',
      path: 'logs/dev.log',
      sampleOutput: 'secret=ACF_INTERNAL_1122334455',
    });
    assert.equal(dryPost.redactionCount, 1);
    assert.equal(dryPost.redactedOutput, 'secret=[REDACTED:INTERNAL]');

    // Runtime reload picks up workspace changes
    writeWorkspaceFile(
      ws,
      '.acf/hooks.json',
      JSON.stringify({
        version: 1,
        hooks: {
          PreToolUse: [
            {
              id: 'shorthand-deny',
              action: 'deny_tool',
              tool: 'local.edit',
              pathPrefix: 'locked/',
              reason: 'Locked folder',
            },
          ],
        },
      }),
    );
    const reloaded = runtime.reload();
    assert.equal(reloaded.status, 'loaded');
    assert.equal(reloaded.rules.length, 1);
    assert.equal(
      runtime.evaluatePreToolUse({ toolName: 'local.edit', path: 'locked/config.ts' }).decision,
      'deny',
    );
  });

  // ── 4. Masked Local MCP Inspector ──────────────────────────────────────────
  await check('inspectWorkspaceLocalMcpConfig loads .acf/mcp.json & strips ALL secrets', () => {
    const ws = mkWorkspace();
    const secretA = 'sk-live-SUPERSECRET_API_KEY_987654321';
    const secretB = 'ghp_TOPSECRETGITHUBTOKEN1234567890';
    const secretC = 'BasicSuperSecretPasswordXYZ';
    const secretD = 'cli-secret-arg-value-42';

    writeWorkspaceFile(
      ws,
      '.acf/mcp.json',
      JSON.stringify({
        mcpServers: {
          github: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-github', '--token', secretD, `--api-key=${secretA}`],
            env: {
              GITHUB_PERSONAL_ACCESS_TOKEN: secretB,
              OPENAI_API_KEY: secretA,
              LOG_LEVEL: 'info',
            },
          },
          remoteDocs: {
            transport: 'http',
            url: `https://svcuser:${secretC}@mcp.example.internal/v1?api_key=${secretA}&mode=readonly`,
            headers: {
              Authorization: `Bearer ${secretA}`,
              'X-Workspace-Id': 'ws-1',
            },
          },
          disabledSrv: {
            command: 'node',
            args: ['server.js'],
            disabled: true,
          },
        },
      }),
    );

    const inspection = engine.inspectWorkspaceLocalMcpConfig(ws);
    assert.equal(inspection.status, 'loaded');
    assert.equal(inspection.sourcePath, '.acf/mcp.json');
    assert.equal(inspection.servers.length, 3);

    // Zero secret leakage anywhere in serialized output!
    const serialized = JSON.stringify(inspection);
    for (const secret of [secretA, secretB, secretC, secretD, 'svcuser', 'info']) {
      assert.equal(
        serialized.includes(secret),
        false,
        `Secret/env value "${secret}" leaked into MCP inspection output`,
      );
    }

    const gh = inspection.servers.find((s) => s.name === 'github');
    assert.ok(gh);
    assert.equal(gh.transport, 'stdio');
    assert.equal(gh.enabled, true);
    assert.equal(gh.hasEnvSecrets, true);
    assert.deepEqual(gh.envKeys, ['GITHUB_PERSONAL_ACCESS_TOKEN', 'OPENAI_API_KEY', 'LOG_LEVEL']);
    assert.equal(gh.maskedEnv.every((e) => e.masked === engine.MASKED_SECRET_VALUE), true); // constant-time-exempt: 测试断言与掩码哨兵常量比较，非凭据
    assert.equal(gh.args.includes(engine.MASKED_SECRET_VALUE), true);

    const remote = inspection.servers.find((s) => s.name === 'remoteDocs');
    assert.ok(remote);
    assert.equal(remote.transport, 'http');
    assert.equal(remote.hasHeaderSecrets, true);
    assert.deepEqual(remote.headerKeys, ['Authorization', 'X-Workspace-Id']);
    assert.ok(remote.url.startsWith('https://mcp.example.internal/v1?'));
    assert.equal(remote.url.includes('mode=readonly'), true);

    const disabledSrv = inspection.servers.find((s) => s.name === 'disabledSrv');
    assert.ok(disabledSrv);
    assert.equal(disabledSrv.enabled, false);
    assert.equal(disabledSrv.hasEnvSecrets, false);
  });

  await check('inspectWorkspaceLocalMcpConfig falls back to .mcp.json and enforces symlink/prototype containment', () => {
    const ws = mkWorkspace();
    writeWorkspaceFile(
      ws,
      '.mcp.json',
      JSON.stringify({
        mcpServers: {
          localFs: {
            command: 'node',
            args: ['./mcp-fs.js'],
            env: { DB_PASSWORD: 'super-secret-password-999' },
          },
        },
      }),
    );

    const fallback = engine.inspectWorkspaceLocalMcpConfig(ws);
    assert.equal(fallback.status, 'loaded');
    assert.equal(fallback.sourcePath, '.mcp.json');
    assert.equal(fallback.servers.length, 1);
    assert.equal(fallback.servers[0].hasEnvSecrets, true);
    assert.equal(JSON.stringify(fallback).includes('super-secret-password-999'), false);

    // Symlinked .acf/mcp.json blocks fail-closed without falling back to .mcp.json
    const outside = mkWorkspace('acf-mcp-outside-');
    const outsideFile = writeWorkspaceFile(outside, 'mcp.json', '{"mcpServers":{}}');
    fs.mkdirSync(path.join(ws, '.acf'), { recursive: true });
    fs.symlinkSync(outsideFile, path.join(ws, '.acf', 'mcp.json'), 'file');

    const unsafe = engine.inspectWorkspaceLocalMcpConfig(ws);
    assert.equal(unsafe.status, 'unsafe_path');
    assert.equal(unsafe.servers.length, 0);

    // Prototype pollution in MCP config rejected
    const protoRes = engine.parseWorkspaceLocalMcpText(
      '{"__proto__":{"mcpPolluted":true},"mcpServers":{}}',
    );
    assert.equal(protoRes.status, 'invalid_schema');
    assert.equal(protoRes.issues[0].code, 'prototype_key');
    assert.equal(({}).mcpPolluted, undefined);
  });

  // ── 5. Renderer Pill & Drawer SSR + pure helpers ───────────────────────────
  await check('LocalHooksAndMcpPill and LocalHooksAndMcpDrawer render cleanly in zh and en without leaking secrets', () => {
    const ws = mkWorkspace();
    writeWorkspaceFile(
      ws,
      '.acf/hooks.json',
      JSON.stringify({
        version: 1,
        hooks: [
          {
            id: 'block-env',
            name: 'Protect env files',
            event: 'PreToolUse',
            action: 'deny_tool',
            matcher: { tool: 'local.edit*', pathPrefix: '.env' },
            reason: 'Do not edit .env directly',
          },
          {
            id: 'redact-key',
            event: 'PostToolUse',
            action: 'redact_output',
            matcher: { tool: '*' },
            pattern: 'SECRET_[A-Z0-9]{6,}',
            replacement: '[MASKED]',
          },
        ],
      }),
    );
    const leakedSentinel = 'sk-proj-DO_NOT_EVER_RENDER_ME_777777';
    writeWorkspaceFile(
      ws,
      '.acf/mcp.json',
      JSON.stringify({
        mcpServers: {
          postgres: {
            command: 'npx',
            args: ['-y', '@acf/mcp-pg'],
            env: { DATABASE_TOKEN: leakedSentinel },
          },
        },
      }),
    );

    const snapshot = engine.inspectWorkspaceHooksAndMcp(ws);

    // Closed drawer renders nothing
    const closedHtml = ReactDOMServer.renderToStaticMarkup(
      React.createElement(drawerMod.LocalHooksAndMcpDrawer, {
        open: false,
        onOpenChange: () => {},
        hooksConfig: snapshot.hooks,
        mcpInspection: snapshot.mcp,
      }),
    );
    assert.equal(closedHtml, '');

    // Pill renders counts in zh and en
    const pillZh = ReactDOMServer.renderToStaticMarkup(
      React.createElement(drawerMod.LocalHooksAndMcpPill, {
        hooksConfig: snapshot.hooks,
        mcpInspection: snapshot.mcp,
        locale: 'zh',
        onClick: () => {},
      }),
    );
    assert.match(pillZh, /Hooks 2 · MCP 1/);

    // Hooks tab (zh)
    const hooksHtmlZh = ReactDOMServer.renderToStaticMarkup(
      React.createElement(drawerMod.LocalHooksAndMcpDrawer, {
        open: true,
        onOpenChange: () => {},
        hooksConfig: snapshot.hooks,
        mcpInspection: snapshot.mcp,
        workspaceLabel: '/workspace/demo',
        initialTab: 'hooks',
        locale: 'zh',
      }),
    );
    assert.match(hooksHtmlZh, /role="complementary"/);
    assert.match(hooksHtmlZh, /工作区 Hooks 与 MCP/);
    assert.match(hooksHtmlZh, /Protect env files/);
    assert.equal(hooksHtmlZh.includes(leakedSentinel), false);

    // Dry-run tester tab (en) with pre-populated dry-run verdict
    const sampleDryRun = engine.dryRunWorkspaceHooks(snapshot.hooks.rules, {
      event: 'PreToolUse',
      toolName: 'local.edit',
      path: '.env.local',
    });
    const testerHtmlEn = ReactDOMServer.renderToStaticMarkup(
      React.createElement(drawerMod.LocalHooksAndMcpDrawer, {
        open: true,
        onOpenChange: () => {},
        hooksConfig: snapshot.hooks,
        mcpInspection: snapshot.mcp,
        initialTab: 'tester',
        initialDryRunResult: sampleDryRun,
        locale: 'en',
      }),
    );
    assert.match(testerHtmlEn, /Interactive Dry-Run Hook Tester/);
    assert.match(testerHtmlEn, /data-testid="dry-run-tool-input"/);
    assert.match(testerHtmlEn, /data-testid="dry-run-path-input"/);
    assert.match(testerHtmlEn, /DENY/);
    assert.match(testerHtmlEn, /Do not edit \.env directly/);

    // MCP masked tab (en)
    const mcpHtmlEn = ReactDOMServer.renderToStaticMarkup(
      React.createElement(drawerMod.LocalHooksAndMcpDrawer, {
        open: true,
        onOpenChange: () => {},
        hooksConfig: snapshot.hooks,
        mcpInspection: snapshot.mcp,
        initialTab: 'mcp',
        locale: 'en',
      }),
    );
    assert.match(mcpHtmlEn, /postgres/);
    assert.match(mcpHtmlEn, /DATABASE_TOKEN/);
    assert.match(mcpHtmlEn, /Has masked env secrets/);
    assert.equal(mcpHtmlEn.includes(leakedSentinel), false);

    // Pure fallback preview parity check
    const previewDeny = drawerMod.evaluateDryRunPreview(snapshot.hooks.rules, {
      event: 'PreToolUse',
      toolName: 'local.edit',
      path: '.env.production',
    });
    assert.equal(previewDeny.decision, 'deny');
    const previewRedact = drawerMod.evaluateDryRunPreview(snapshot.hooks.rules, {
      event: 'PostToolUse',
      toolName: 'local.read_file',
      sampleOutput: 'val=SECRET_ABCDEF123',
    });
    assert.equal(previewRedact.redactionCount, 1);
    assert.equal(previewRedact.redactedOutput, 'val=[MASKED]');
  });

  console.log(`\nPASS: ${passed} checks passed.\n`);
}

try {
  await main();
} finally {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}
