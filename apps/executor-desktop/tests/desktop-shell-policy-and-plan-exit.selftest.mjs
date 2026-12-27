// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 981 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 57 DESKTOP-1 Selftest:
 *   1. `shell-ast-policy.ts` — fail-closed POSIX shell AST tokenizer/evaluator,
 *      data-driven `SAFE_READONLY_COMMAND_FLAGS`, and persistent CWD sentinel
 *      helper (including real `/bin/sh` process execution in a temp workspace).
 *   2. `local-plan-exit.ts` — deterministic SHA-256 `planDigest`, step-narrowed
 *      `allowedScope`, and fail-closed `assertActionWithinLocalPlanScope`.
 *   3. `StructuredPlanExitCard.tsx` — bit-for-bit SHA-256 parity with main,
 *      bilingual `zh`/`en` SSR smoke, interactive approval/narrowing flow wired
 *      into main-process grant verification, and design-system / security guards.
 *
 * Run via:
 *   node apps/executor-desktop/tests/desktop-shell-policy-and-plan-exit.selftest.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');

const ts = require(path.join(DESKTOP_ROOT, 'node_modules', 'typescript'));
const React = require(path.join(DESKTOP_ROOT, 'node_modules', 'react'));
const ReactDOMServer = require(path.join(DESKTOP_ROOT, 'node_modules', 'react-dom/server'));
const lucideReact = require(path.join(DESKTOP_ROOT, 'node_modules', 'lucide-react'));

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTs(relPath, mocks = {}, jsx = false) {
  const filePath = path.isAbsolute(relPath) ? relPath : path.join(DESKTOP_ROOT, relPath);
  const source = fs.readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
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
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec];
    if (spec === 'react') return React;
    if (spec === 'lucide-react') return lucideReact;
    if (spec === 'node:crypto' || spec === 'crypto') return crypto;
    throw new Error(`unexpected require in selftest (${path.basename(filePath)}): ${spec}`);
  };
  new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', js)(
    mod.exports,
    mod,
    customRequire,
    filePath,
    path.dirname(filePath),
    process,
  );
  return mod.exports;
}

function createUiStub() {
  const cn = (...parts) =>
    parts
      .flat(Infinity)
      .filter((v) => typeof v === 'string' && v.trim())
      .join(' ');
  return { cn };
}

/** Minimal synchronous hook harness for testing interactive handlers without jsdom. */
function createInteractiveHarness() {
  const states = [];
  const refs = [];
  const effects = [];
  const cleanups = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let pendingEffects = [];

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const reactShim = {
    __esModule: true,
    createElement(type, props, ...children) {
      const flat = children
        .flat(Infinity)
        .filter((v) => v !== null && v !== undefined && v !== false && v !== true);
      return {
        type: typeof type === 'function' ? type.name || 'Component' : String(type),
        props: props || {},
        children: flat,
      };
    },
    Fragment: Symbol.for('selftest.Fragment'),
    useState(initial) {
      const idx = stateCursor;
      stateCursor += 1;
      if (idx >= states.length) {
        states.push(typeof initial === 'function' ? initial() : initial);
      }
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useMemo(factory) {
      return factory();
    },
    useRef(initial) {
      const idx = refCursor;
      refCursor += 1;
      if (idx >= refs.length) {
        refs.push({ current: initial });
      }
      return refs[idx];
    },
    useEffect(fn, deps) {
      const idx = effectCursor;
      effectCursor += 1;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        effects[idx] = { fn, deps };
        pendingEffects.push({ idx, fn });
      }
    },
  };
  reactShim.default = reactShim;

  const lucideStub = new Proxy(
    {},
    {
      get(_target, prop) {
        return function IconStub(props) {
          return reactShim.createElement('svg', { 'data-icon': String(prop), ...(props || {}) });
        };
      },
    },
  );

  function flushEffects() {
    const queue = pendingEffects;
    pendingEffects = [];
    let ran = false;
    for (const item of queue) {
      ran = true;
      if (typeof cleanups[item.idx] === 'function') {
        cleanups[item.idx]();
        cleanups[item.idx] = undefined;
      }
      const cleanup = item.fn();
      if (typeof cleanup === 'function') {
        cleanups[item.idx] = cleanup;
      }
    }
    return ran;
  }

  function render(Component, props) {
    stateCursor = 0;
    refCursor = 0;
    effectCursor = 0;
    pendingEffects = [];
    const tree = Component(props);
    if (flushEffects()) {
      // Re-render once if an effect updated state (mirrors React commit-phase re-render).
      stateCursor = 0;
      refCursor = 0;
      effectCursor = 0;
      pendingEffects = [];
      const nextTree = Component(props);
      flushEffects();
      return nextTree;
    }
    return tree;
  }

  function findAll(node, predicate, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        findAll(child, predicate, out);
      }
    }
    return out;
  }

  function findByTestId(tree, testId, extraFilter) {
    const matches = findAll(
      tree,
      (n) => n.props?.['data-testid'] === testId && (!extraFilter || extraFilter(n)),
    );
    return matches[0] || null;
  }

  return { reactShim, lucideStub, render, findAll, findByTestId };
}

const shellPolicy = loadTs('src/main/local-agent/shell-ast-policy.ts');
const planExit = loadTs('src/main/local-agent/local-plan-exit.ts');
const ssrCardMod = loadTs(
  'src/renderer/local-agent/components/StructuredPlanExitCard.tsx',
  {
    '../../i18n': { getRendererLocale: () => 'en' },
    '../../ui': createUiStub(),
  },
  true,
);

console.log('Wave 57 DESKTOP-1 Selftest — Shell AST Policy, Persistent CWD & Structured Plan Exit');

// ===========================================================================
// 1. shell-ast-policy.ts — Fail-closed tokenizer & AST permission evaluator
// ===========================================================================

await check('shell-ast-policy: fails closed on unclosed quotes and trailing escapes', () => {
  for (const cmd of [
    "rg 'unclosed src",
    'rg "unclosed src',
    'ls -la \\',
    'git status "foo\\',
  ]) {
    const res = shellPolicy.evaluateShellCommandPolicy(cmd);
    assert.equal(res.readOnly, false, `must reject: ${cmd}`);
    assert.ok(
      res.code === 'unclosed_quote' || res.code === 'unclosed_escape',
      `unexpected code ${res.code} for ${cmd}`,
    );
  }
});

await check('shell-ast-policy: fails closed on subshells, command/process substitution, redirects, and expansions', () => {
  const cases = [
    ['(ls -la)', 'subshell'],
    ['git status && (ls)', 'subshell'],
    ['cat $(echo README.md)', 'command_substitution'],
    ['rg "$(whoami)" src', 'command_substitution'],
    ['ls `id`', 'command_substitution'],
    ['cat "`id`"', 'command_substitution'],
    ['cat <(ls)', 'process_substitution'],
    ['cat >(cat)', 'process_substitution'],
    ['ls > out.txt', 'output_redirect'],
    ['git status >> log.txt', 'output_redirect'],
    ['ls 2> err.txt', 'output_redirect'],
    ['ls &> all.txt', 'output_redirect'],
    ['cat a <> b', 'output_redirect'],
    ['ls |& head', 'output_redirect'],
    ['cat < /etc/passwd', 'input_redirect'],
    ['cat <<EOF', 'heredoc_redirect'],
    ['cat <<<hello', 'heredoc_redirect'],
    ['ls &', 'background_execution'],
    ['cat $HOME/.ssh/id_rsa', 'variable_expansion'],
    ['rg "$OPENAI_API_KEY" src', 'variable_expansion'],
    ['head -n $((1+1)) README.md', 'arithmetic_expansion'],
    ["ls $'a\\nb'", 'ansi_quoting'],
    ['git status\nrm -rf /', 'multiline_command'],
    ['{ ls; }', 'compound_group'],
  ];

  for (const [cmd, expectedCode] of cases) {
    const res = shellPolicy.evaluateShellCommandPolicy(cmd);
    assert.equal(res.readOnly, false, `must fail closed: ${cmd}`);
    assert.equal(res.code, expectedCode, `cmd=${cmd} got code=${res.code}`);
  }
});

await check('shell-ast-policy: enforces strict locale/color env override allowlist ONLY', () => {
  for (const safeCmd of [
    'LANG=C.UTF-8 git status --short',
    'LC_ALL=C NO_COLOR=1 ls -la',
    'CLICOLOR=0 FORCE_COLOR=0 rg -n "TODO" src',
    'LANG="C.UTF-8" git diff --stat',
  ]) {
    const res = shellPolicy.evaluateShellCommandPolicy(safeCmd);
    assert.equal(res.readOnly, true, `locale/color env override should pass: ${safeCmd} (${res.reason})`);
  }

  for (const unsafeCmd of [
    'TAR_OPTIONS=--checkpoint=1 ls',
    'HOME=/tmp git status',
    'GIT_DIR=/tmp/evil git status',
    'GIT_WORK_TREE=/tmp git diff',
    'GIT_SSH_COMMAND=sh git log',
    'PAGER=sh git log',
    'LD_PRELOAD=/tmp/x.so ls',
    'PATH=/tmp/evil ls',
    'KUBECONFIG=/tmp/k kubectl get pods',
    'DOCKER_HOST=tcp://1.2.3.4:2375 docker ps',
    'NODE_OPTIONS=--require=/tmp/pwn.js ls',
    'LANG=C',
  ]) {
    const res = shellPolicy.evaluateShellCommandPolicy(unsafeCmd);
    assert.equal(res.readOnly, false, `non-allowlisted env override must fail closed: ${unsafeCmd}`);
    assert.ok(
      res.code === 'disallowed_env_override' || res.code === 'env_only_assignment',
      `cmd=${unsafeCmd} got code=${res.code}`,
    );
  }
});

await check('shell-ast-policy: classifies destructive commands and compound pipelines safely', () => {
  for (const destructiveCmd of [
    'rm -rf /',
    'git reset --hard HEAD~1',
    'git push --force origin main',
    'docker rm -f container1',
    'kubectl delete pod my-pod',
    'chmod 777 .',
    'sudo ls',
    'git status && rm -rf build',
    'ls | tee out.txt',
  ]) {
    const res = shellPolicy.evaluateShellCommandPolicy(destructiveCmd);
    assert.equal(res.readOnly, false, `must reject destructive: ${destructiveCmd}`);
    assert.equal(res.destructive, true, `must flag destructive=true: ${destructiveCmd}`);
  }

  // Safe compound pipeline / list
  for (const safeChain of [
    'git status --short && git diff --stat | head -n 20',
    'rg -n "foo$" src | head -20',
    "rg '$HOME' src | tail -n 10",
    'cat package.json | jq -r ".name"',
  ]) {
    const res = shellPolicy.evaluateShellCommandPolicy(safeChain);
    assert.equal(res.readOnly, true, `safe compound chain should pass: ${safeChain} (${res.reason})`);
    assert.equal(res.destructive, false);
  }
});

await check('shell-ast-policy: data-driven SAFE_READONLY_COMMAND_FLAGS covers all 11 commands', () => {
  for (const key of ['git', 'rg', 'ls', 'cat', 'head', 'tail', 'ps', 'docker', 'kubectl', 'find', 'jq']) {
    assert.ok(shellPolicy.SAFE_READONLY_COMMAND_FLAGS[key], `missing table entry: ${key}`);
  }

  const allowed = [
    'git status --short --branch',
    'git --no-pager diff --stat --cached',
    'git log --oneline -n 10',
    'git log -5 --stat',
    'git show HEAD --stat',
    'rg -in --glob "*.ts" "export" src',
    'ls -la src',
    'cat -n README.md',
    'head -n 25 README.md',
    'head -10 README.md',
    'tail -n 30 README.md',
    'tail -20 README.md',
    'ps aux',
    'ps -ef',
    'ps -p 123 -o pid,comm',
    'docker ps -a --format "{{.Names}}"',
    'docker inspect my-ctr',
    'docker logs --tail 50 --timestamps my-ctr',
    'kubectl get pods -n dev -o json',
    'kubectl describe pod web-0 -n dev',
    'kubectl logs web-0 -n dev --tail 100',
    'find src -maxdepth 3 -name "*.ts" -type f',
    'find src \\( -name "*.ts" -o -name "*.tsx" \\) -type f',
    "jq -r '.items[] | .name' data.json",
    "jq '.env' config.json",
    "jq --arg target main '.branch == $target' meta.json",
  ];

  for (const cmd of allowed) {
    const res = shellPolicy.evaluateShellCommandPolicy(cmd);
    assert.equal(res.readOnly, true, `expected readOnly=true for "${cmd}", got ${res.code}: ${res.reason}`);
  }

  const denied = [
    'git -c core.pager=sh log',
    'git -C /etc status',
    'git diff --output=pwn.txt',
    'git diff --ext-diff',
    'git checkout -- README.md',
    'rg --pre sh "foo" src',
    'rg --pre=cat "foo" src',
    'rg --pre-glob "*.sh" "foo" src',
    'rg -f /etc/passwd "foo" src',
    'tail -f app.log',
    'tail -F app.log',
    'tail --follow app.log',
    'tail --follow=name app.log',
    'tail -qf app.log',
    'docker logs -f my-ctr',
    'docker logs --follow my-ctr',
    'docker -H tcp://1.2.3.4:2375 ps',
    'docker exec -it my-ctr sh',
    'kubectl get pods -w',
    'kubectl logs -f web-0',
    'kubectl --kubeconfig=/tmp/k get pods',
    'kubectl --context=prod get pods',
    'find . -exec rm {} +',
    'find . -execdir sh {} ;',
    'find . -delete',
    'find . -ok cat {} ;',
    'find . -fprint out.txt',
    "jq 'env' data.json",
    "jq 'env.HOME' data.json",
    "jq '$ENV' data.json",
    "jq '$ENV.API_KEY' data.json",
    'jq \'"\\($ENV.SECRET)"\' data.json',
    'jq \'"\\(env.SECRET)"\' data.json',
    'jq -f evil.jq data.json',
    '/bin/ls -la',
  ];

  for (const cmd of denied) {
    const res = shellPolicy.evaluateShellCommandPolicy(cmd);
    assert.equal(res.readOnly, false, `expected readOnly=false for "${cmd}"`);
  }
});

// ===========================================================================
// 2. shell-ast-policy.ts — Persistent CWD Sentinel Helper (unit + real /bin/sh)
// ===========================================================================

await check('shell-ast-policy: wrapCommandWithPwdSentinel + extractVerifiedCwdFromOutput real /bin/sh integration', () => {
  const rawTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cwd-sentinel-'));
  const workspaceRoot = fs.realpathSync(rawTmp);
  const subDir = path.join(workspaceRoot, 'nested', 'pkg');
  fs.mkdirSync(subDir, { recursive: true });

  try {
    // (a) Staying inside workspace via `cd nested/pkg`
    const wrappedOk = shellPolicy.wrapCommandWithPwdSentinel('cd nested/pkg && printf "ok-body"');
    const runOk = spawnSync('/bin/sh', ['-c', wrappedOk], {
      cwd: workspaceRoot,
      encoding: 'utf8',
    });
    assert.equal(runOk.status, 0);
    const extractedOk = shellPolicy.extractVerifiedCwdFromOutput(runOk.stdout, workspaceRoot);
    assert.equal(extractedOk.ok, true);
    assert.equal(extractedOk.escaped, false);
    assert.equal(extractedOk.cwd, subDir);
    assert.equal(extractedOk.cleanedStdout, 'ok-body');

    // (b) Preserving non-zero exit code while still capturing valid CWD
    const wrappedFailExit = shellPolicy.wrapCommandWithPwdSentinel('cd nested && (exit 7)');
    const runFailExit = spawnSync('/bin/sh', ['-c', wrappedFailExit], {
      cwd: workspaceRoot,
      encoding: 'utf8',
    });
    assert.equal(runFailExit.status, 7, 'wrapper must preserve command exit code');
    const extractedFailExit = shellPolicy.extractVerifiedCwdFromOutput(
      runFailExit.stdout,
      workspaceRoot,
    );
    assert.equal(extractedFailExit.ok, true);
    assert.equal(extractedFailExit.cwd, path.join(workspaceRoot, 'nested'));

    // (c) Directory escape (`cd ..`) MUST fail closed
    const wrappedEscape = shellPolicy.wrapCommandWithPwdSentinel('cd ..');
    const runEscape = spawnSync('/bin/sh', ['-c', wrappedEscape], {
      cwd: workspaceRoot,
      encoding: 'utf8',
    });
    assert.equal(runEscape.status, 0);
    const extractedEscape = shellPolicy.extractVerifiedCwdFromOutput(
      runEscape.stdout,
      workspaceRoot,
    );
    assert.equal(extractedEscape.ok, false);
    assert.equal(extractedEscape.cwd, null);
    assert.equal(extractedEscape.escaped, true);
    assert.equal(extractedEscape.reason, 'outside_workspace');

    // (d) Sibling prefix trap (`/workspace-evil` vs `/workspace`) MUST fail closed
    const siblingStdout = `done\n${shellPolicy.PWD_SENTINEL_PREFIX}${workspaceRoot}-evil\n`;
    const extractedSibling = shellPolicy.extractVerifiedCwdFromOutput(
      siblingStdout,
      workspaceRoot,
    );
    assert.equal(extractedSibling.ok, false);
    assert.equal(extractedSibling.cwd, null);
    assert.equal(extractedSibling.escaped, true);
    assert.equal(extractedSibling.reason, 'outside_workspace');

    // (e) Traversal segment in spoofed sentinel output MUST fail closed
    const dotDotStdout = `\n${shellPolicy.PWD_SENTINEL_PREFIX}${workspaceRoot}/../etc\n`;
    const extractedDotDot = shellPolicy.extractVerifiedCwdFromOutput(dotDotStdout, workspaceRoot);
    assert.equal(extractedDotDot.ok, false);
    assert.equal(extractedDotDot.cwd, null);
    assert.equal(extractedDotDot.escaped, true);
    assert.equal(extractedDotDot.reason, 'invalid_cwd_path');

    // (f) Missing sentinel MUST fail closed
    const missing = shellPolicy.extractVerifiedCwdFromOutput('plain stdout', workspaceRoot);
    assert.equal(missing.ok, false);
    assert.equal(missing.cwd, null);
    assert.equal(missing.reason, 'missing_sentinel');
  } finally {
    fs.rmSync(rawTmp, { recursive: true, force: true });
  }
});

// ===========================================================================
// 3. local-plan-exit.ts — SHA-256 planDigest, Scope Narrowing & Fail-Closed Guard
// ===========================================================================

const SAMPLE_STEPS = [
  {
    id: 'step-1',
    text: 'Update shell AST policy validator',
    tools: ['local.edit', 'local.preflight'],
    pathPrefixes: ['src/main/local-agent/'],
    estimatedSideEffects: 2,
    state: 'pending',
  },
  {
    id: 'step-2',
    text: 'Run deploy script in infra',
    tools: ['local.shell', 'local.gitWrite'],
    pathPrefixes: ['infra/deploy/'],
    estimatedSideEffects: 5,
    state: 'pending',
  },
  {
    id: 'step-3',
    text: 'Add unit tests for plan exit',
    tools: ['local.edit', 'local.trialRun'],
    pathPrefixes: ['tests/'],
    estimatedSideEffects: 3,
    state: 'pending',
  },
];

await check('local-plan-exit: deterministic SHA-256 planDigest ignores state ticks and detects edits', () => {
  const d1 = planExit.computeLocalPlanDigest(SAMPLE_STEPS);
  assert.match(d1, /^[0-9a-f]{64}$/);

  // Reordered tools/prefixes & different runtime `state` yield identical digest
  const reorderedSame = SAMPLE_STEPS.map((s) => ({
    ...s,
    state: 'completed',
    tools: [...s.tools].reverse(),
    pathPrefixes: [...s.pathPrefixes].reverse(),
  }));
  assert.equal(planExit.computeLocalPlanDigest(reorderedSame), d1);

  // Mutating step text or order changes digest
  const textMutated = [{ ...SAMPLE_STEPS[0], text: 'Different text' }, SAMPLE_STEPS[1], SAMPLE_STEPS[2]];
  assert.notEqual(planExit.computeLocalPlanDigest(textMutated), d1);

  const orderMutated = [SAMPLE_STEPS[1], SAMPLE_STEPS[0], SAMPLE_STEPS[2]];
  assert.notEqual(planExit.computeLocalPlanDigest(orderMutated), d1);
});

await check('local-plan-exit: narrows allowedScope strictly from checked steps and blocks widening', () => {
  const digest = planExit.computeLocalPlanDigest(SAMPLE_STEPS);
  const grant = planExit.createLocalPlanApprovalGrant({
    steps: SAMPLE_STEPS,
    approvedStepIds: ['step-1', 'step-3'], // skip step-2 (`local.shell`, `local.gitWrite`, `infra/deploy`)
    targetMode: 'guarded',
    expectedPlanDigest: digest,
    sessionId: 'sess-42',
    workspaceRoot: '/workspace/repo',
    requestedScope: {
      // Attempt to narrow `src/main/local-agent` -> `src/main/local-agent/shell-ast-policy.ts`
      // AND attempt to sneakily widen into `infra/deploy` and `local.shell` and maxSideEffects=99
      tools: ['local.edit', 'local.trialRun', 'local.shell'],
      pathPrefixes: ['src/main/local-agent/shell-ast-policy.ts', 'tests', 'infra/deploy', '../etc'],
      maxSideEffects: 99,
    },
    now: '2026-12-27T05:00:00.000Z',
  });

  assert.equal(grant.planDigest, digest);
  assert.deepEqual(grant.approvedStepIds, ['step-1', 'step-3']);
  assert.deepEqual(grant.skippedStepIds, ['step-2']);
  assert.deepEqual(grant.allowedScope.tools, ['local.edit', 'local.trialRun']);
  assert.deepEqual(grant.allowedScope.pathPrefixes, [
    'src/main/local-agent/shell-ast-policy.ts',
    'tests',
  ]);
  // Clamped to step-1 (2) + step-3 (3) = 5, NOT 99!
  assert.equal(grant.allowedScope.maxSideEffects, 5);
});

await check('local-plan-exit: assertActionWithinLocalPlanScope enforces fail-closed security boundaries', () => {
  const digest = planExit.computeLocalPlanDigest(SAMPLE_STEPS);
  const grant = planExit.createLocalPlanApprovalGrant({
    steps: SAMPLE_STEPS,
    approvedStepIds: ['step-1'],
    targetMode: 'guarded',
    sessionId: 'sess-42',
    workspaceRoot: '/workspace/repo',
  });

  // Positive: in-scope edit
  const okRes = planExit.assertActionWithinLocalPlanScope(grant, {
    tool: 'local.edit',
    path: 'src/main/local-agent/shell-ast-policy.ts',
    planDigest: digest,
    stepId: 'step-1',
    sessionId: 'sess-42',
    sideEffectsUsed: 0,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.remainingSideEffects, 1);

  // Positive: workspace-absolute path inside approved prefix
  const okAbs = planExit.assertActionWithinLocalPlanScope(grant, {
    tool: 'local.edit',
    path: '/workspace/repo/src/main/local-agent/local-plan-exit.ts',
    planDigest: digest,
    stepId: 'step-1',
    sessionId: 'sess-42',
    sideEffectsUsed: 1,
  });
  assert.equal(okAbs.ok, true);
  assert.equal(okAbs.remainingSideEffects, 0);

  // Positive: read-only action (`sideEffect: false`) still passes when side-effect budget reached
  const okReadOnly = planExit.assertActionWithinLocalPlanScope(grant, {
    tool: 'local.preflight',
    path: 'src/main/local-agent/types.ts',
    planDigest: digest,
    sessionId: 'sess-42',
    sideEffect: false,
    sideEffectsUsed: 2,
  });
  assert.equal(okReadOnly.ok, true);

  // Negative cases
  const badDigest = (digest[0] === 'a' ? 'b' : 'a') + digest.slice(1);
  const negCases = [
    [
      'digest mismatch',
      { tool: 'local.edit', path: 'src/main/local-agent/a.ts', planDigest: badDigest, sessionId: 'sess-42' },
      'plan_digest_mismatch',
    ],
    [
      'session mismatch',
      { tool: 'local.edit', path: 'src/main/local-agent/a.ts', planDigest: digest, sessionId: 'sess-other' },
      'session_mismatch',
    ],
    [
      'skipped stepId',
      { tool: 'local.edit', path: 'src/main/local-agent/a.ts', planDigest: digest, stepId: 'step-2', sessionId: 'sess-42' },
      'step_not_approved',
    ],
    [
      'disallowed tool',
      { tool: 'local.shell', path: 'src/main/local-agent/a.ts', planDigest: digest, sessionId: 'sess-42' },
      'tool_not_allowed',
    ],
    [
      'sibling prefix trap',
      { tool: 'local.edit', path: 'src/main/local-agent-evil/a.ts', planDigest: digest, sessionId: 'sess-42' },
      'path_outside_scope',
    ],
    [
      'outside approved directory',
      { tool: 'local.edit', path: 'infra/deploy/run.sh', planDigest: digest, sessionId: 'sess-42' },
      'path_outside_scope',
    ],
    [
      'path traversal ..',
      { tool: 'local.edit', path: 'src/main/local-agent/../../etc/passwd', planDigest: digest, sessionId: 'sess-42' },
      'invalid_path',
    ],
    [
      'absolute path outside workspaceRoot',
      { tool: 'local.edit', path: '/etc/passwd', planDigest: digest, sessionId: 'sess-42' },
      'invalid_path',
    ],
    [
      'missing path for file-mutating tool',
      { tool: 'local.edit', planDigest: digest, sessionId: 'sess-42' },
      'path_outside_scope',
    ],
    [
      'side effect budget exceeded',
      { tool: 'local.edit', path: 'src/main/local-agent/a.ts', planDigest: digest, sessionId: 'sess-42', sideEffectsUsed: 2 },
      'side_effect_budget_exceeded',
    ],
  ];

  for (const [label, action, expectedCode] of negCases) {
    assert.throws(
      () => planExit.assertActionWithinLocalPlanScope(grant, action),
      (err) => err instanceof planExit.LocalPlanScopeError && err.code === expectedCode,
      `expected ${expectedCode} for ${label}`,
    );
  }
});

// ===========================================================================
// 4. StructuredPlanExitCard.tsx — Parity, SSR, Interactive Flow & Guards
// ===========================================================================

await check('StructuredPlanExitCard: SHA-256 digest matches main-process node:crypto bit-for-bit', () => {
  // Raw FIPS-180-4 test vectors (empty, ASCII, Unicode/CJK, multi-block >64B)
  for (const sample of [
    '',
    'abc',
    'AutoCodeFlow 计划摘要校验 — multi-block payload '.repeat(4),
  ]) {
    const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
    assert.equal(ssrCardMod.sha256HexSync(sample), expected);
  }

  // Exact plan digest parity across main & renderer
  const mainDigest = planExit.computeLocalPlanDigest(SAMPLE_STEPS);
  const rendererDigest = ssrCardMod.computePlanStepsDigest(SAMPLE_STEPS);
  assert.equal(rendererDigest, mainDigest);
});

await check('StructuredPlanExitCard: SSR renders bilingual en/zh with SHA-256 badge and CTA', () => {
  const Card = ssrCardMod.default;
  const expectedDigest = planExit.computeLocalPlanDigest(SAMPLE_STEPS);

  const htmlEn = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Card, {
      steps: SAMPLE_STEPS,
      locale: 'en',
      onApproveScopedPlan: () => {},
      onDismiss: () => {},
    }),
  );
  assert.ok(htmlEn.includes('data-testid="wb-structured-plan-exit"'));
  assert.ok(htmlEn.includes(`sha256:${expectedDigest.slice(0, 12)}`));
  assert.ok(htmlEn.includes('Approve Scoped Plan'));
  assert.ok(htmlEn.includes('Guarded'));
  assert.ok(htmlEn.includes('Full Access'));

  const htmlZh = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Card, {
      steps: SAMPLE_STEPS,
      locale: 'zh',
      onApproveScopedPlan: () => {},
    }),
  );
  assert.ok(htmlZh.includes('批准受限计划'));
  assert.ok(htmlZh.includes('受控审批'));
  assert.ok(htmlZh.includes('完全放行'));
});

await check('StructuredPlanExitCard: interactive approval flow narrows scope and validates via main engine', () => {
  const harness = createInteractiveHarness();
  const interactiveMod = loadTs(
    'src/renderer/local-agent/components/StructuredPlanExitCard.tsx',
    {
      react: harness.reactShim,
      'lucide-react': harness.lucideStub,
      '../../i18n': { getRendererLocale: () => 'en' },
      '../../ui': createUiStub(),
    },
    true,
  );
  const Card = interactiveMod.default;
  const submissions = [];
  const props = {
    steps: SAMPLE_STEPS,
    locale: 'en',
    onApproveScopedPlan: (payload) => submissions.push(payload),
    onDismiss: () => {},
  };

  let tree = harness.render(Card, props);

  // 1. Uncheck step-2 (drops infra/deploy + local.shell + local.gitWrite)
  const step2Box = harness.findByTestId(
    tree,
    'wb-plan-exit-step-checkbox',
    (n) => n.props['data-step-id'] === 'step-2',
  );
  assert.ok(step2Box);
  step2Box.props.onChange();
  tree = harness.render(Card, props);

  // Verify infra/deploy chip disappeared
  const chipsAfterUncheck = harness
    .findAll(tree, (n) => n.props?.['data-testid'] === 'wb-plan-exit-prefix-chip')
    .map((n) => n.props['data-prefix']);
  assert.deepEqual(chipsAfterUncheck, ['src/main/local-agent', 'tests']);

  // 2. Reject path traversal in inline prefix input
  let prefixInput = harness.findByTestId(tree, 'wb-plan-exit-prefix-input');
  prefixInput.props.onChange({ target: { value: '../etc/passwd' } });
  tree = harness.render(Card, props);
  harness.findByTestId(tree, 'wb-plan-exit-prefix-add').props.onClick();
  tree = harness.render(Card, props);
  assert.ok(harness.findByTestId(tree, 'wb-plan-exit-prefix-error'), 'must show inline error for ../');

  // 3. Reject prefix widening outside checked step ceilings (`infra/deploy`)
  prefixInput = harness.findByTestId(tree, 'wb-plan-exit-prefix-input');
  prefixInput.props.onChange({ target: { value: 'infra/deploy' } });
  tree = harness.render(Card, props);
  harness.findByTestId(tree, 'wb-plan-exit-prefix-add').props.onClick();
  tree = harness.render(Card, props);
  assert.ok(
    harness.findByTestId(tree, 'wb-plan-exit-prefix-error'),
    'must reject prefix outside checked steps ceiling',
  );

  // 4. Add narrowed sub-prefix inside step-1 ceiling (`src/main/local-agent/shell-ast-policy.ts`)
  prefixInput = harness.findByTestId(tree, 'wb-plan-exit-prefix-input');
  prefixInput.props.onChange({ target: { value: 'src/main/local-agent/shell-ast-policy.ts' } });
  tree = harness.render(Card, props);
  harness.findByTestId(tree, 'wb-plan-exit-prefix-add').props.onClick();
  tree = harness.render(Card, props);
  assert.equal(harness.findByTestId(tree, 'wb-plan-exit-prefix-error'), null);

  // Remove the broad `src/main/local-agent` chip so only the narrowed file + `tests` remain
  const removeBroadBtn = harness.findByTestId(
    tree,
    'wb-plan-exit-prefix-remove',
    (n) => n.props['data-prefix'] === 'src/main/local-agent',
  );
  assert.ok(removeBroadBtn);
  removeBroadBtn.props.onClick();
  tree = harness.render(Card, props);

  // 5. Switch target mode to `full_access` and verify caution note appears
  harness.findByTestId(tree, 'wb-plan-exit-mode-full_access').props.onClick();
  tree = harness.render(Card, props);
  assert.ok(harness.findByTestId(tree, 'wb-plan-exit-full-access-notice'));

  // 6. Clear all -> Approve CTA disabled & cannot submit
  harness.findByTestId(tree, 'wb-plan-exit-clear-all').props.onClick();
  tree = harness.render(Card, props);
  const disabledApprove = harness.findByTestId(tree, 'wb-plan-exit-approve');
  assert.equal(disabledApprove.props.disabled, true);
  disabledApprove.props.onClick();
  assert.equal(submissions.length, 0);

  // 7. Re-check step-1 & step-3 and submit "Approve Scoped Plan"
  harness
    .findByTestId(tree, 'wb-plan-exit-step-checkbox', (n) => n.props['data-step-id'] === 'step-1')
    .props.onChange();
  tree = harness.render(Card, props);
  harness
    .findByTestId(tree, 'wb-plan-exit-step-checkbox', (n) => n.props['data-step-id'] === 'step-3')
    .props.onChange();
  tree = harness.render(Card, props);

  const approveBtn = harness.findByTestId(tree, 'wb-plan-exit-approve');
  assert.equal(approveBtn.props.disabled, false);
  approveBtn.props.onClick();
  assert.equal(submissions.length, 1);

  const payload = submissions[0];
  assert.equal(payload.planDigest, planExit.computeLocalPlanDigest(SAMPLE_STEPS));
  assert.deepEqual(payload.approvedStepIds, ['step-1', 'step-3']);
  assert.equal(payload.targetMode, 'full_access');
  assert.deepEqual(payload.allowedScope, {
    tools: ['local.edit', 'local.preflight', 'local.trialRun'],
    pathPrefixes: ['src/main/local-agent/shell-ast-policy.ts', 'tests'],
    maxSideEffects: 5,
  });

  // 8. End-to-end handoff: UI payload -> main-process grant -> runtime scope enforcement
  const grant = planExit.createLocalPlanApprovalGrant({
    steps: SAMPLE_STEPS,
    approvedStepIds: payload.approvedStepIds,
    targetMode: payload.targetMode,
    expectedPlanDigest: payload.planDigest,
    requestedScope: payload.allowedScope,
  });
  const allowedAction = planExit.assertActionWithinLocalPlanScope(grant, {
    tool: 'local.edit',
    path: 'src/main/local-agent/shell-ast-policy.ts',
    planDigest: payload.planDigest,
    stepId: 'step-1',
  });
  assert.equal(allowedAction.ok, true);

  assert.throws(
    () =>
      planExit.assertActionWithinLocalPlanScope(grant, {
        tool: 'local.edit',
        path: 'src/main/local-agent/other.ts',
        planDigest: payload.planDigest,
        stepId: 'step-1',
      }),
    (err) => err instanceof planExit.LocalPlanScopeError && err.code === 'path_outside_scope',
  );
});

await check('[W58 P1-1]: workspace-root sentinel "." supports plain Markdown plans while keeping fail-closed guards', () => {
  // 1. Path normalization & containment semantics for '.'
  assert.equal(planExit.normalizeLocalScopePath('.'), '.');
  assert.equal(planExit.normalizeLocalScopePath('./'), '.');
  assert.equal(planExit.normalizeLocalScopePath('.\\'), '.');
  assert.equal(planExit.normalizeLocalScopePath('..'), null);
  assert.equal(planExit.normalizeLocalScopePath('./..'), null);
  assert.equal(planExit.normalizeLocalScopePath('/etc/passwd'), null);
  assert.equal(planExit.normalizeLocalScopePath('~/secret'), null);

  assert.equal(planExit.isRelativePathWithinPrefix('src/a.ts', '.'), true);
  assert.equal(planExit.isRelativePathWithinPrefix('README.md', '.'), true);
  assert.equal(planExit.isRelativePathWithinPrefix('.', '.'), true);
  assert.equal(planExit.isRelativePathWithinPrefix('../outside.ts', '.'), false);
  assert.equal(planExit.isRelativePathWithinPrefix('/etc/passwd', '.'), false);
  assert.equal(planExit.isRelativePathWithinPrefix('.', 'src/main'), false, 'must never widen subdirectory prefix to "."');

  // 2. Main-process Markdown step parser matches renderer parsePlanSteps bit-for-bit
  const rendererPlanStepsMod = loadTs('src/renderer/local-agent/conversation/planSteps.ts');
  const markdown = '1. Update main entry\n- [x] Verify tests\n- [ ] Document changes';
  const mainParsed = planExit.parseLocalPlanStepsFromMarkdown(markdown);
  const rendererParsed = rendererPlanStepsMod.parsePlanSteps(markdown);
  assert.deepEqual(mainParsed, rendererParsed);
  assert.equal(
    planExit.computeLocalPlanDigest(mainParsed),
    ssrCardMod.computePlanStepsDigest(rendererParsed),
  );

  // 3. createLocalPlanApprovalGrant STILL rejects empty pathPrefixes when path-scoped tools are included
  assert.throws(
    () =>
      planExit.createLocalPlanApprovalGrant({
        steps: mainParsed,
        approvedStepIds: mainParsed.map((s) => s.id),
        targetMode: 'guarded',
        requestedScope: { pathPrefixes: [] },
      }),
    (err) => err instanceof planExit.LocalPlanScopeError && err.code === 'path_outside_scope',
  );
  assert.throws(
    () =>
      planExit.createLocalPlanApprovalGrant({
        steps: mainParsed,
        approvedStepIds: mainParsed.map((s) => s.id),
        targetMode: 'guarded',
      }),
    (err) => err instanceof planExit.LocalPlanScopeError && err.code === 'path_outside_scope',
  );
  // Read-only tool list with empty pathPrefixes remains allowed
  const readOnlyGrant = planExit.createLocalPlanApprovalGrant({
    steps: mainParsed,
    approvedStepIds: [mainParsed[0].id],
    targetMode: 'guarded',
    requestedScope: { tools: ['local.preflight'], pathPrefixes: [] },
  });
  assert.deepEqual(readOnlyGrant.allowedScope.pathPrefixes, []);

  // 4. Attempting to widen a step with explicit ['src/main'] to ['.'] is rejected fail-closed
  assert.throws(
    () =>
      planExit.createLocalPlanApprovalGrant({
        steps: SAMPLE_STEPS,
        approvedStepIds: ['step-1'],
        targetMode: 'guarded',
        requestedScope: { pathPrefixes: ['.'] },
      }),
    (err) => err instanceof planExit.LocalPlanScopeError && err.code === 'path_outside_scope',
  );

  // 5. Plain Markdown steps in StructuredPlanExitCard default to ['.'] with bilingual workspace badge
  const Card = ssrCardMod.default;
  const htmlZh = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Card, { steps: mainParsed, locale: 'zh', onApproveScopedPlan: () => {} }),
  );
  assert.ok(htmlZh.includes('&quot;.&quot; (整个工作区)'), 'zh badge must clearly label "." (整个工作区)');
  const htmlEn = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Card, { steps: mainParsed, locale: 'en', onApproveScopedPlan: () => {} }),
  );
  assert.ok(htmlEn.includes('&quot;.&quot; (Entire workspace)'), 'en badge must clearly label "." (Entire workspace)');

  // 6. End-to-end plain Markdown card submission -> grant -> runtime scope enforcement & narrowing
  const harness = createInteractiveHarness();
  const interactiveMod = loadTs(
    'src/renderer/local-agent/components/StructuredPlanExitCard.tsx',
    {
      react: harness.reactShim,
      'lucide-react': harness.lucideStub,
      '../../i18n': { getRendererLocale: () => 'en' },
      '../../ui': createUiStub(),
    },
    true,
  );
  const InteractiveCard = interactiveMod.default;
  const submissions = [];
  const props = {
    steps: mainParsed,
    locale: 'en',
    onApproveScopedPlan: (payload) => submissions.push(payload),
  };

  let tree = harness.render(InteractiveCard, props);
  const initialChips = harness
    .findAll(tree, (n) => n.props?.['data-testid'] === 'wb-plan-exit-prefix-chip')
    .map((n) => n.props['data-prefix']);
  assert.deepEqual(initialChips, ['.']);

  harness.findByTestId(tree, 'wb-plan-exit-approve').props.onClick();
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].allowedScope.pathPrefixes, ['.']);

  const grant = planExit.createLocalPlanApprovalGrant({
    steps: mainParsed,
    approvedStepIds: submissions[0].approvedStepIds,
    targetMode: submissions[0].targetMode,
    expectedPlanDigest: submissions[0].planDigest,
    requestedScope: submissions[0].allowedScope,
  });
  assert.deepEqual(grant.allowedScope.pathPrefixes, ['.']);
  assert.equal(grant.sideEffectsUsed, 0);
  assert.equal(
    planExit.assertActionWithinLocalPlanScope(grant, {
      tool: 'local.edit',
      path: 'src/app.ts',
      planDigest: submissions[0].planDigest,
    }).ok,
    true,
  );
  assert.throws(
    () =>
      planExit.assertActionWithinLocalPlanScope(grant, {
        tool: 'local.edit',
        path: '../escape.ts',
        planDigest: submissions[0].planDigest,
      }),
    (err) => err instanceof planExit.LocalPlanScopeError && err.code === 'invalid_path',
  );

  // Adding a specific prefix narrows cleanly from ['.'] -> ['src/main']
  harness.findByTestId(tree, 'wb-plan-exit-prefix-input').props.onChange({ target: { value: 'src/main' } });
  tree = harness.render(InteractiveCard, props);
  harness.findByTestId(tree, 'wb-plan-exit-prefix-add').props.onClick();
  tree = harness.render(InteractiveCard, props);
  const narrowedChips = harness
    .findAll(tree, (n) => n.props?.['data-testid'] === 'wb-plan-exit-prefix-chip')
    .map((n) => n.props['data-prefix']);
  assert.deepEqual(narrowedChips, ['src/main']);

  // Removing all prefixes disables Approve CTA & displays required-prefix warning
  harness.findByTestId(tree, 'wb-plan-exit-prefix-remove', (n) => n.props['data-prefix'] === 'src/main').props.onClick();
  tree = harness.render(InteractiveCard, props);
  assert.equal(harness.findByTestId(tree, 'wb-plan-exit-approve').props.disabled, true);
  assert.ok(harness.findByTestId(tree, 'wb-plan-exit-prefixes-required-warning'));
});

await check('[W58 P1-3]: StructuredPlanExitCard resets stale selection/prefix state when planDigest changes & ConversationPane keys card', () => {
  const harness = createInteractiveHarness();
  const interactiveMod = loadTs(
    'src/renderer/local-agent/components/StructuredPlanExitCard.tsx',
    {
      react: harness.reactShim,
      'lucide-react': harness.lucideStub,
      '../../i18n': { getRendererLocale: () => 'en' },
      '../../ui': createUiStub(),
    },
    true,
  );
  const Card = interactiveMod.default;
  const planA = [
    { id: 'a1', text: 'Plan A step 1', pathPrefixes: ['src/a'] },
    { id: 'a2', text: 'Plan A step 2', pathPrefixes: ['src/b'] },
  ];
  const planB = [
    { id: 'b1', text: 'Plan B step 1', pathPrefixes: ['docs'] },
    { id: 'b2', text: 'Plan B step 2', pathPrefixes: ['tests'] },
  ];

  let tree = harness.render(Card, { steps: planA, locale: 'en', onApproveScopedPlan: () => {} });
  // Mutate selection, custom prefix, draft, and error on Plan A
  harness.findByTestId(tree, 'wb-plan-exit-step-checkbox', (n) => n.props['data-step-id'] === 'a2').props.onChange();
  tree = harness.render(Card, { steps: planA, locale: 'en', onApproveScopedPlan: () => {} });
  harness.findByTestId(tree, 'wb-plan-exit-prefix-input').props.onChange({ target: { value: '../bad' } });
  tree = harness.render(Card, { steps: planA, locale: 'en', onApproveScopedPlan: () => {} });
  harness.findByTestId(tree, 'wb-plan-exit-prefix-add').props.onClick();
  tree = harness.render(Card, { steps: planA, locale: 'en', onApproveScopedPlan: () => {} });
  assert.ok(harness.findByTestId(tree, 'wb-plan-exit-prefix-error'));
  assert.equal(harness.findByTestId(tree, 'wb-plan-exit-prefix-input').props.value, '../bad');

  // Switch to Plan B on the SAME mounted instance -> useEffect keyed on resolvedPlanDigest resets all state!
  tree = harness.render(Card, { steps: planB, locale: 'en', onApproveScopedPlan: () => {} });
  const checkedB = harness
    .findAll(tree, (n) => n.props?.['data-testid'] === 'wb-plan-exit-step-checkbox' && n.props.checked)
    .map((n) => n.props['data-step-id']);
  assert.deepEqual(checkedB, ['b1', 'b2'], 'all new plan steps must be checked after plan switch');
  assert.equal(harness.findByTestId(tree, 'wb-plan-exit-prefix-input').props.value, '', 'prefixDraft must reset');
  assert.equal(harness.findByTestId(tree, 'wb-plan-exit-prefix-error'), null, 'prefixError must reset');
  const chipsB = harness
    .findAll(tree, (n) => n.props?.['data-testid'] === 'wb-plan-exit-prefix-chip')
    .map((n) => n.props['data-prefix']);
  assert.deepEqual(chipsB, ['docs', 'tests'], 'customPrefixes must reset to new plan defaults');

  // ConversationPane must key StructuredPlanExitCard by `${activeSession.id}:${latestPlanStep.id}`
  const convPaneSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/renderer/local-agent/components/ConversationPane.tsx'),
    'utf8',
  );
  assert.ok(
    /<planApprovalRuntime\.StructuredPlanExitCard\s+key=\{`\$\{activeSession\.id\}:\$\{latestPlanStep\.id\}`\}/.test(convPaneSrc),
    'ConversationPane must key StructuredPlanExitCard by `${activeSession.id}:${latestPlanStep.id}`',
  );
});

await check('static guards: zero Node deps in shell-ast-policy, design-system & bilingual parity in card', () => {
  const shellSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/main/local-agent/shell-ast-policy.ts'),
    'utf8',
  );
  const cardSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/renderer/local-agent/components/StructuredPlanExitCard.tsx'),
    'utf8',
  );

  // Zero Node / Electron imports in shell-ast-policy.ts
  assert.equal(/\bfrom\s+['"](?:node:|electron|fs|path|os|crypto|child_process)/.test(shellSrc), false);
  assert.equal(/\brequire\s*\(/.test(shellSrc), false);

  // Design-system & security hygiene in StructuredPlanExitCard.tsx
  assert.equal(/\btransition-all\b|transition:\s*all/i.test(cardSrc), false, 'no transition-all');
  assert.ok(cardSrc.includes('motion-reduce:transition-none'), 'must honor prefers-reduced-motion');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cardSrc), false, 'no raw hex colors in JSX/Tailwind');
  assert.equal(/\bantd\b|@ant-design/.test(cardSrc), false, 'no AntD imports');
  assert.equal(/\bfrom\s+['"][^'"]*\/main\//.test(cardSrc), false, 'no cross-layer main import');
  assert.equal(/\bwindow\.confirm\b/.test(cardSrc), false, 'no blocking window.confirm');
  assert.equal(/eslint-disable/.test(cardSrc), false, 'no eslint-disable inline comments');

  // Bilingual zh/en key parity
  const zhKeys = Object.keys(ssrCardMod.STRUCTURED_PLAN_EXIT_COPY.zh).sort();
  const enKeys = Object.keys(ssrCardMod.STRUCTURED_PLAN_EXIT_COPY.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  for (const key of zhKeys) {
    assert.ok(ssrCardMod.STRUCTURED_PLAN_EXIT_COPY.zh[key].trim().length > 0, `empty zh key: ${key}`);
    assert.ok(ssrCardMod.STRUCTURED_PLAN_EXIT_COPY.en[key].trim().length > 0, `empty en key: ${key}`);
  }
});

console.log(`\ndesktop-shell-policy-and-plan-exit.selftest: ALL ${passed} checks passed`);
