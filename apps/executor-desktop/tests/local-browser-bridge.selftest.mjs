// ALLOW: Wave 44–58 功能与测试集中本文件（run@L234 函数体 627 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 DESKTOP-1 Selftest:
 *  1. `local-browser-bridge.ts` — Strict Localhost-Only / Explicit-Allowlist URL guard
 *     (blocks file:/javascript:/data:, cloud metadata 169.254.169.254 / IPv4-mapped IPv6 /
 *     link-local / octal / 0.0.0.0 even when allowlisted, RFC1918 LAN unless allowlisted,
 *     embedded credentials user:pass@, control chars, redirect SSRF bypasses).
 *  2. Bounded safe capture (`<= 256 KiB` streaming read with reader cancellation),
 *     allowlisted response headers (strips Set-Cookie / Authorization), read-only HTML/DOM
 *     extraction (title, headings, interactive controls, visible text), console & network
 *     error capture, and comprehensive local secret redaction.
 *  3. `formatBrowserErrorsForAgentPrompt(snapshot, locale)` — bilingual ZH/EN locally
 *     redacted prompt strictly `<= 4096` UTF-8 bytes ready for `requestWorkbenchPrefill`.
 *  4. `createLocalBrowserBridge` stateful ring buffer & per-origin event ingestion.
 *  5. `LocalBrowserPreviewDrawer.tsx` — bilingual SSR + interactive hooks harness
 *     (Diagnose Local Page Errors -> `requestWorkbenchPrefill`, tabs, pre-check guard,
 *     allowlist editor, capture flow) + static Design System / Motion / Security assertions.
 *
 * Run via:
 *   cd apps/executor-desktop && node tests/local-browser-bridge.selftest.mjs
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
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
    if (spec.startsWith('node:') || spec === 'fs' || spec === 'path' || spec === 'os') {
      return require(spec);
    }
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

function createHooksHarness() {
  const states = [];
  const refs = [];
  const memos = [];
  const effects = [];
  const cleanups = [];
  let stateCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;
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

  const reactStub = {
    ...React,
    useState(initial) {
      const idx = stateCursor;
      stateCursor += 1;
      if (!(idx in states)) {
        states[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refCursor;
      refCursor += 1;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useMemo(factory, deps) {
      const idx = memoCursor;
      memoCursor += 1;
      const entry = memos[idx];
      if (!entry || depsChanged(entry.deps, deps)) {
        const value = factory();
        memos[idx] = { deps, value };
        return value;
      }
      return entry.value;
    },
    useCallback(fn, deps) {
      return reactStub.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const idx = effectCursor;
      effectCursor += 1;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        effects[idx] = { deps };
        pendingEffects.push({ idx, fn });
      }
    },
  };

  function render(Component, props) {
    stateCursor = 0;
    refCursor = 0;
    memoCursor = 0;
    effectCursor = 0;
    pendingEffects = [];
    const tree = Component(props);
    for (const eff of pendingEffects) {
      if (typeof cleanups[eff.idx] === 'function') cleanups[eff.idx]();
      const res = eff.fn();
      cleanups[eff.idx] = typeof res === 'function' ? res : undefined;
    }
    return tree;
  }

  function unmount() {
    for (const fn of cleanups) {
      if (typeof fn === 'function') fn();
    }
  }

  return { reactStub, render, unmount };
}

function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findNode(child, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (predicate(node)) return node;
  if (node.props && node.props.children) {
    return findNode(node.props.children, predicate);
  }
  return null;
}

function createUiStub(reactImpl) {
  const cn = (...parts) =>
    parts.flat(Infinity).filter((v) => typeof v === 'string' && v.trim()).join(' ');
  return {
    cn,
    Badge: ({ children, tone, size, ...rest }) =>
      reactImpl.createElement('span', { ...rest, 'data-ui': 'badge', 'data-tone': tone, 'data-size': size }, children),
    Button: ({ children, variant, size, ...rest }) =>
      reactImpl.createElement('button', { ...rest, 'data-ui': 'button', 'data-variant': variant, 'data-size': size }, children),
    Dialog: ({ open, children }) =>
      (open ? reactImpl.createElement('div', { 'data-ui': 'dialog' }, children) : null),
    DialogTitle: ({ children, ...rest }) =>
      reactImpl.createElement('h2', { ...rest, 'data-ui': 'dialog-title' }, children),
    DialogDescription: ({ children, ...rest }) =>
      reactImpl.createElement('p', { ...rest, 'data-ui': 'dialog-desc' }, children),
    Input: (props) => reactImpl.createElement('input', { ...props, 'data-ui': 'input' }),
    Separator: (props) => reactImpl.createElement('hr', { ...props, 'data-ui': 'separator' }),
    SheetContent: ({ children, side, ...rest }) =>
      reactImpl.createElement('section', { ...rest, 'data-ui': 'sheet-content', 'data-side': side }, children),
  };
}

// ── Load Modules Under Test ───────────────────────────────────────────────────

const bridgeMod = loadTs('src/main/local-agent/local-browser-bridge.ts');
const smartErrorMod = loadTs('src/renderer/utils/smart-error-detector.ts');
const gitHunkMod = loadTs('src/renderer/local-agent/git-hunk-parser.ts', {
  '../utils/smart-error-detector': smartErrorMod,
});

function loadDrawer(reactImpl, opts = {}) {
  const prefillCalls = [];
  const localeRef = { current: opts.locale ?? 'zh' };
  const drawerMod = loadTs(
    'src/renderer/local-agent/components/LocalBrowserPreviewDrawer.tsx',
    {
      react: reactImpl,
      '../../i18n': { getRendererLocale: () => localeRef.current },
      '../../ui': createUiStub(reactImpl),
      '../../components/shell/desktop-workstation-events': {
        requestWorkbenchPrefill: (detail) => {
          prefillCalls.push(detail);
        },
      },
      '../../utils/smart-error-detector': smartErrorMod,
      '../git-hunk-parser': gitHunkMod,
    },
    true,
  );
  return { drawerMod, prefillCalls, localeRef };
}

async function run() {
  console.log('Wave 58 DESKTOP-1: Local Co-Browsing Snapshot & Console/DOM Inspector Selftest');

  // ── 1. Strict Localhost-Only / Explicit-Allowlist URL Guard ─────────────────

  await check('URL guard permits default localhost / 127.0.0.1 / [::1] over HTTP', () => {
    for (const url of [
      'http://localhost:5173/dashboard?tab=1',
      'http://localhost',
      'http://127.0.0.1:3000/api/health',
      'http://[::1]:8080/preview',
    ]) {
      const res = bridgeMod.validateLocalBrowserUrl(url);
      assert.equal(res.ok, true, `expected allowed: ${url}`);
      assert.equal(res.matchSource, 'default_localhost');
      assert.equal(res.protocol, 'http:');
    }
  });

  await check('URL guard unconditionally blocks file:, javascript:, data:, ftp:, ws:, and non-allowlisted https', () => {
    const cases = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'ftp://localhost:21/file',
      'ws://localhost:5173/hmr',
      'https://localhost:5173',
    ];
    for (const url of cases) {
      const res = bridgeMod.validateLocalBrowserUrl(url);
      assert.equal(res.ok, false, `expected blocked: ${url}`);
      assert.equal(res.errorCode, 'scheme_blocked', `expected scheme_blocked for ${url}, got ${res.errorCode}`);
    }
  });

  await check('URL guard unconditionally blocks cloud metadata, link-local, 0.0.0.0, octal & IPv4-mapped IPv6 even if allowlisted', () => {
    const metadataUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'http://169.254.170.2/v2/credentials',
      'http://0251.0376.0251.0376/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://[fe80::1]:80/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://169.254.169.254.nip.io/',
      'http://0.0.0.0:3000/',
      'http://[::]:3000/',
    ];
    const hostileAllowlist = [
      'http://169.254.169.254:80',
      'http://169.254.169.254:*',
      'http://metadata.google.internal:*',
      'http://0.0.0.0:3000',
    ];
    for (const url of metadataUrls) {
      const res = bridgeMod.validateLocalBrowserUrl(url, hostileAllowlist);
      assert.equal(res.ok, false, `expected metadata blocked: ${url}`);
      assert.equal(res.errorCode, 'cloud_metadata_blocked', `expected cloud_metadata_blocked for ${url}, got ${res.errorCode}`);
    }
  });

  await check('URL guard blocks embedded credentials, control chars, and authority backslashes', () => {
    for (const url of [
      'http://admin:secret@localhost:3000/',
      'http://localhost:80@169.254.169.254/',
      'http://@localhost:3000/',
    ]) {
      const res = bridgeMod.validateLocalBrowserUrl(url);
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'embedded_credentials_blocked', `wrong code for ${url}: ${res.errorCode}`);
    }

    for (const url of [
      'http://localhost:3000/\r\nX-Injected: 1',
      'http://localhost:3000/\u0000path',
      'http://localhost:3000/\tindex.html',
    ]) {
      const res = bridgeMod.validateLocalBrowserUrl(url);
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'control_chars_blocked', `wrong code for ${url}: ${res.errorCode}`);
    }

    const slashRes = bridgeMod.validateLocalBrowserUrl('http://evil.com\\@localhost:3000/');
    assert.equal(slashRes.ok, false);
    assert.equal(slashRes.errorCode, 'invalid_url');
  });

  await check('URL guard blocks RFC1918 LAN and external hosts by default, permits exact allowlist match', () => {
    for (const lanUrl of [
      'http://192.168.1.50:3000/',
      'http://10.0.0.8:8080/',
      'http://172.16.12.4:5173/',
      'http://[::ffff:192.168.1.50]:3000/',
    ]) {
      const res = bridgeMod.validateLocalBrowserUrl(lanUrl);
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'lan_host_not_allowlisted', `wrong code for ${lanUrl}: ${res.errorCode}`);
    }

    for (const extUrl of [
      'https://example.com/',
      'http://8.8.8.8/',
      'http://127.0.0.2:3000/',
      'http://localhost.evil.com:3000/',
    ]) {
      const res = bridgeMod.validateLocalBrowserUrl(extUrl);
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'host_not_allowed', `wrong code for ${extUrl}: ${res.errorCode}`);
    }

    // Explicit allowlist allows exact origin and wildcard-port on exact host, rejects wrong port
    const allow = ['http://192.168.1.50:3000', 'https://localhost:5173', 'http://10.0.0.8:*'];
    const okLan = bridgeMod.validateLocalBrowserUrl('http://192.168.1.50:3000/app', allow);
    assert.equal(okLan.ok, true);
    assert.equal(okLan.matchSource, 'explicit_allowlist');

    const badPort = bridgeMod.validateLocalBrowserUrl('http://192.168.1.50:9999/app', allow);
    assert.equal(badPort.ok, false);
    assert.equal(badPort.errorCode, 'lan_host_not_allowlisted');

    const okHttps = bridgeMod.validateLocalBrowserUrl('https://localhost:5173/preview', allow);
    assert.equal(okHttps.ok, true);
    assert.equal(okHttps.matchSource, 'explicit_allowlist');

    const okWildPort = bridgeMod.validateLocalBrowserUrl('http://10.0.0.8:4173/', allow);
    assert.equal(okWildPort.ok, true);

    // Unsafe allowlist entries are dropped by normalizer
    const normalized = bridgeMod.normalizeLocalBrowserAllowlist([
      '*',
      'http://*.example.com:3000',
      'http://169.254.169.254:80',
      'file:///etc',
      'http://u:p@192.168.1.50:3000',
      'http://192.168.1.50:3000',
    ]);
    assert.deepEqual(
      normalized.map((r) => r.canonical),
      ['http://192.168.1.50:3000'],
    );
  });

  // ── 2. Redirect SSRF Defense, Timeout, Content-Type & 256 KiB Cap ───────────

  await check('captureLocalBrowserSnapshot blocks redirect to cloud metadata & file: without fetching target', async () => {
    const calledUrls = [];
    const resMeta = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:3000/redir',
      fetchFn: async (url) => {
        calledUrls.push(url);
        return {
          status: 302,
          statusText: 'Found',
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        };
      },
    });
    assert.equal(resMeta.ok, false);
    assert.equal(resMeta.errorCode, 'redirect_blocked');
    assert.deepEqual(calledUrls, ['http://localhost:3000/redir']);

    const resFile = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:3000/redir2',
      fetchFn: async () => ({
        status: 301,
        headers: { location: 'file:///etc/passwd' },
      }),
    });
    assert.equal(resFile.ok, false);
    assert.equal(resFile.errorCode, 'redirect_blocked');
  });

  await check('captureLocalBrowserSnapshot follows safe localhost redirect and enforces max redirect hops', async () => {
    let calls = 0;
    const okRes = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:3000/',
      fetchFn: async (url) => {
        calls += 1;
        if (url === 'http://localhost:3000/') {
          return { status: 302, headers: { location: '/home' } };
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/html; charset=utf-8' },
          text: async () => '<html><head><title>Home</title></head><body><h1>Welcome</h1></body></html>',
        };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(calls, 2);
    assert.equal(okRes.snapshot.redirectsFollowed, 1);
    assert.equal(okRes.snapshot.finalUrl, 'http://localhost:3000/home');
    assert.equal(okRes.snapshot.title, 'Home');

    const loopRes = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:3000/loop',
      fetchFn: async () => ({ status: 302, headers: { location: '/loop' } }),
    });
    assert.equal(loopRes.ok, false);
    assert.equal(loopRes.errorCode, 'too_many_redirects');
  });

  await check('captureLocalBrowserSnapshot enforces <= 256 KiB streaming body cap and cancels excess chunks', async () => {
    let cancelled = false;
    let reads = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x61); // 64 KiB of 'a'
    const res = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:5173/huge',
      fetchFn: async () => ({
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'text/html' },
        body: {
          getReader() {
            return {
              async read() {
                reads += 1;
                if (reads <= 10) return { done: false, value: chunk };
                return { done: true };
              },
              async cancel() {
                cancelled = true;
              },
            };
          },
        },
      }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.snapshot.bodyBytes, bridgeMod.LOCAL_BROWSER_MAX_BODY_BYTES);
    assert.equal(res.snapshot.bodyTruncated, true);
    assert.equal(cancelled, true);
    assert.ok(reads <= 6, `expected reader to stop early, got ${reads} reads`);
  });

  await check('captureLocalBrowserSnapshot rejects unsupported binary content-type and handles timeout', async () => {
    const binRes = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:5173/archive.bin',
      fetchFn: async () => ({
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        text: async () => 'binary',
      }),
    });
    assert.equal(binRes.ok, false);
    assert.equal(binRes.errorCode, 'unsupported_content_type');

    const timeoutRes = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:5173/slow',
      timeoutMs: 100,
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.errorCode, 'fetch_timeout');
  });

  // ── 3. DOM Extraction, Header Allowlist, Secret Redaction & Error Detection ─

  const SECRET_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyMTIzIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const SECRET_API_KEY = 'sk-proj-supersecret9876543210abcdef';
  const SECRET_ACF = 'acf_live_secret_token_998877';
  const SECRET_COOKIE = 'sessionid=ultraSecretCookieVal12345';

  let richSnapshot;
  await check('captureLocalBrowserSnapshot extracts DOM/headings/controls/headers and redacts all secrets', async () => {
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="description" content="Local dev app token=${SECRET_ACF}" />
  <title>Checkout App - ${SECRET_API_KEY}</title>
  <link rel="stylesheet" href="/app.css" />
  <script>const leaked = "${SECRET_JWT}"; document.cookie = "auth_session=secretCookieXYZ";</script>
</head>
<body>
  <h1 id="main-heading">Order Checkout</h1>
  <h2>Payment Summary</h2>
  <p>Authorization: Bearer ${SECRET_JWT}</p>
  <p>Cookie: ${SECRET_COOKIE}</p>
  <pre>Uncaught TypeError: Cannot read properties of undefined (reading 'price') with api_key=${SECRET_API_KEY}</pre>
  <form id="pay-form">
    <input type="hidden" name="csrf" value="hidden-csrf-value" />
    <input type="password" name="pwd" placeholder="Enter password" value="TopSecretPassword123!" />
    <input type="email" name="email" placeholder="Email address" />
    <button id="submit-btn" type="submit">Pay Now</button>
    <a href="/help?token=querySecret999&tab=billing">Billing Help</a>
    <a href="javascript:alert(1)">Bad Link</a>
  </form>
</body>
</html>`;

    const result = await bridgeMod.captureLocalBrowserSnapshot({
      url: 'http://localhost:5173/checkout?api_key=urlLeakSecret888&view=cart',
      now: () => 1_760_000_000_000,
      fetchFn: async () => ({
        status: 500,
        statusText: 'Internal Server Error',
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Powered-By': 'ViteDev',
          'Set-Cookie': 'sid=rawServerCookieSecret; HttpOnly; Path=/',
          Authorization: `Bearer ${SECRET_JWT}`,
          'X-Custom-Secret': SECRET_API_KEY,
        },
        text: async () => html,
      }),
      consoleEntries: [
        {
          level: 'error',
          message: `Failed with token=${SECRET_ACF} and jwt ${SECRET_JWT}`,
          source: 'http://localhost:5173/src/checkout.tsx?token=srcSecret777',
          line: 42,
        },
        {
          level: 'warn',
          message: 'React hydration mismatch warning on <PriceBadge>',
          source: 'http://localhost:5173/src/PriceBadge.tsx',
          line: 18,
        },
      ],
      networkErrors: [
        {
          url: 'http://localhost:5173/api/pay?access_token=netLeakSecret555',
          method: 'POST',
          status: 502,
          statusText: 'Bad Gateway',
          errorText: `Upstream rejected Bearer ${SECRET_JWT}`,
          durationMs: 145,
        },
      ],
    });

    assert.equal(result.ok, true);
    richSnapshot = result.snapshot;

    // Header allowlist verification
    assert.equal(richSnapshot.responseHeaders['content-type'], 'text/html; charset=utf-8');
    assert.equal(richSnapshot.responseHeaders['cache-control'], 'no-store');
    assert.equal(richSnapshot.responseHeaders['x-powered-by'], 'ViteDev');
    assert.equal('set-cookie' in richSnapshot.responseHeaders, false);
    assert.equal('authorization' in richSnapshot.responseHeaders, false);
    assert.equal('x-custom-secret' in richSnapshot.responseHeaders, false);

    // Headings & interactive controls verification
    assert.deepEqual(
      richSnapshot.headings.map((h) => ({ level: h.level, text: h.text })),
      [
        { level: 1, text: 'Order Checkout' },
        { level: 2, text: 'Payment Summary' },
      ],
    );
    assert.equal(richSnapshot.htmlMeta.lang, 'zh-CN');
    assert.equal(richSnapshot.htmlMeta.scriptCount, 1);
    assert.equal(richSnapshot.htmlMeta.stylesheetCount, 1);
    assert.equal(richSnapshot.htmlMeta.formCount, 1);
    assert.equal(richSnapshot.htmlMeta.linkCount, 2);

    // Hidden input skipped, password value never leaked, javascript: href neutralized
    assert.equal(richSnapshot.interactiveControls.some((c) => c.name === 'csrf'), false);
    assert.equal(richSnapshot.interactiveControls.some((c) => c.tag === 'button' && c.label === 'Pay Now'), true);
    const badLink = richSnapshot.interactiveControls.find((c) => c.label === 'Bad Link');
    assert.equal(badLink?.href, '[blocked-scheme]');

    // Network & console errors captured (HTTP 500 + caller network + caller console + inferred overlay)
    assert.equal(richSnapshot.networkErrors.length, 2);
    assert.equal(richSnapshot.networkErrors[0].status, 500);
    assert.equal(richSnapshot.consoleEntries.length, 3);
    assert.ok(richSnapshot.redactionCount >= 8, `expected >= 8 redactions, got ${richSnapshot.redactionCount}`);

    // Zero raw secret leakage across the ENTIRE serialized snapshot!
    const serialized = JSON.stringify(richSnapshot);
    for (const secret of [
      SECRET_JWT,
      SECRET_API_KEY,
      SECRET_ACF,
      'ultraSecretCookieVal12345',
      'rawServerCookieSecret',
      'TopSecretPassword123!',
      'urlLeakSecret888',
      'querySecret999',
      'srcSecret777',
      'netLeakSecret555',
      'secretCookieXYZ',
    ]) {
      assert.equal(serialized.includes(secret), false, `SECRET LEAKED IN SNAPSHOT: ${secret}`);
    }
    assert.equal(serialized.includes('[REDACTED]'), true);
  });

  // ── 4. formatBrowserErrorsForAgentPrompt (<= 4096 UTF-8 bytes, ZH/EN) ───────

  await check('formatBrowserErrorsForAgentPrompt formats ZH & EN prompts <= 4096 UTF-8 bytes with zero secret leaks', () => {
    const zhPrompt = bridgeMod.formatBrowserErrorsForAgentPrompt(richSnapshot, 'zh');
    const enPrompt = bridgeMod.formatBrowserErrorsForAgentPrompt(richSnapshot, 'en');

    assert.ok(zhPrompt.includes('排查本地协同浏览快照'), 'expected ZH intro');
    assert.ok(zhPrompt.includes('HTTP 500'), 'expected status in ZH prompt');
    assert.ok(zhPrompt.includes('已本地脱敏'), 'expected ZH redaction notice');
    assert.ok(bridgeMod.utf8ByteLength(zhPrompt) <= 4096);

    assert.ok(enPrompt.includes('Please diagnose local page errors'), 'expected EN intro');
    assert.ok(enPrompt.includes('HTTP 500'), 'expected status in EN prompt');
    assert.ok(enPrompt.includes('locally redacted'), 'expected EN redaction notice');
    assert.ok(bridgeMod.utf8ByteLength(enPrompt) <= 4096);

    // Oversized synthetic snapshot with CJK + emoji + raw unredacted secrets still bounded <= 4096 bytes and redacted
    const hugeSynthetic = {
      ...richSnapshot,
      url: `http://localhost:5173/admin?token=${SECRET_ACF}`,
      finalUrl: `http://localhost:5173/admin?token=${SECRET_ACF}`,
      domTextSummary: `密钥=${SECRET_API_KEY} 🚀 `.repeat(600),
      consoleEntries: Array.from({ length: 15 }, (_, idx) => ({
        level: 'error',
        message: `崩溃报错 #${idx} Bearer ${SECRET_JWT} 🔥`.repeat(4),
        source: 'http://localhost:5173/app.tsx',
        line: idx + 1,
        timestamp: '2026-01-01T00:00:00.000Z',
      })),
    };
    const hugePayload = bridgeMod.buildBrowserDiagnosticAgentPayload(hugeSynthetic, 'zh');
    assert.ok(hugePayload.bytes <= 4096, `expected <= 4096 bytes, got ${hugePayload.bytes}`);
    assert.equal(hugePayload.bytes, bridgeMod.utf8ByteLength(hugePayload.promptText));
    assert.equal(hugePayload.truncated, true);
    assert.equal(hugePayload.promptText.includes(SECRET_JWT), false);
    assert.equal(hugePayload.promptText.includes(SECRET_API_KEY), false);
    assert.equal(hugePayload.promptText.includes(SECRET_ACF), false);
    // No broken lone UTF-16 surrogates
    for (let i = 0; i < hugePayload.promptText.length; i += 1) {
      const code = hugePayload.promptText.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = hugePayload.promptText.charCodeAt(i + 1);
        assert.ok(next >= 0xdc00 && next <= 0xdfff, 'found dangling high surrogate');
        i += 1;
      }
    }
  });

  // ── 5. Stateful createLocalBrowserBridge Ring Buffer ────────────────────────

  await check('createLocalBrowserBridge records per-origin events, caps history, and merges into snapshots', async () => {
    let clock = 1_760_000_000_000;
    const bridge = bridgeMod.createLocalBrowserBridge({
      maxHistory: 2,
      now: () => {
        clock += 10;
        return clock;
      },
      fetchFn: async (url) => ({
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        text: async () => JSON.stringify({ error: 'ApiBoom', message: `fail at ${url}` }),
      }),
    });

    assert.equal(bridge.recordConsoleEntry('http://169.254.169.254/', { level: 'error', message: 'nope' }), false);
    assert.equal(
      bridge.recordConsoleEntry('http://localhost:4173/page', {
        level: 'error',
        message: `Uncaught error key=${SECRET_API_KEY}`,
      }),
      true,
    );

    const s1 = await bridge.captureSnapshot({ url: 'http://localhost:4173/a' });
    const s2 = await bridge.captureSnapshot({ url: 'http://localhost:4173/b' });
    const s3 = await bridge.captureSnapshot({ url: 'http://localhost:4173/c' });

    assert.equal(s1.ok && s2.ok && s3.ok, true);
    assert.equal(bridge.getHistory().length, 2);
    assert.equal(bridge.getLatestSnapshot().finalUrl, 'http://localhost:4173/c');
    assert.equal(s1.snapshot.consoleEntries.length, 2); // recorded + inferred JSON error
    assert.equal(JSON.stringify(s1.snapshot).includes(SECRET_API_KEY), false);
  });

  // ── 6. Renderer LocalBrowserPreviewDrawer.tsx (SSR + Interactive Harness) ───

  await check('LocalBrowserPreviewDrawer renders bilingual ZH & EN SSR cleanly', () => {
    const { drawerMod: zhMod } = loadDrawer(React, { locale: 'zh' });
    const htmlZh = ReactDOMServer.renderToStaticMarkup(
      React.createElement(zhMod.LocalBrowserPreviewDrawer, {
        open: true,
        onOpenChange: () => {},
        initialSnapshot: richSnapshot,
      }),
    );
    assert.ok(htmlZh.includes('本地协同浏览检查器'));
    assert.ok(htmlZh.includes('排查本地页面错误'));
    assert.ok(htmlZh.includes('仅本地只读'));
    assert.ok(htmlZh.includes('本地脱敏'));
    assert.equal(htmlZh.includes(SECRET_JWT), false);

    const { drawerMod: enMod } = loadDrawer(React, { locale: 'en' });
    const htmlEn = ReactDOMServer.renderToStaticMarkup(
      React.createElement(enMod.LocalBrowserPreviewDrawer, {
        open: true,
        onOpenChange: () => {},
        initialSnapshot: richSnapshot,
        locale: 'en',
      }),
    );
    assert.ok(htmlEn.includes('Local Co-Browsing Inspector'));
    assert.ok(htmlEn.includes('Diagnose Local Page Errors'));
    assert.ok(htmlEn.includes('Localhost Read-Only'));
    assert.ok(htmlEn.includes('redacted locally'));
  });

  await check('LocalBrowserPreviewDrawer interactive flow: Diagnose CTA -> requestWorkbenchPrefill, tabs, guard & capture', async () => {
    const harness = createHooksHarness();
    const { drawerMod, prefillCalls } = loadDrawer(harness.reactStub, { locale: 'en' });
    const captureRequests = [];

    const baseProps = {
      open: true,
      onOpenChange: () => {},
      initialUrl: 'http://localhost:5173',
      initialSnapshot: richSnapshot,
      locale: 'en',
      captureSnapshot: async (req) => {
        captureRequests.push(req);
        return { ok: true, data: { ...richSnapshot, finalUrl: req.url, url: req.url, httpStatus: 200, httpStatusText: 'OK', networkErrors: [], consoleEntries: [] } };
      },
    };

    let tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);

    // 1. Click "Diagnose Local Page Errors" -> dispatches requestWorkbenchPrefill
    const diagBtn = findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-diagnose-btn');
    assert.ok(diagBtn, 'expected diagnose button');
    diagBtn.props.onClick();
    assert.equal(prefillCalls.length, 1);
    assert.equal(prefillCalls[0].source, 'local-browser-errors');
    assert.ok(prefillCalls[0].prompt.includes('Please diagnose local page errors'));
    assert.ok(bridgeMod.utf8ByteLength(prefillCalls[0].prompt) <= 4096);
    assert.equal(prefillCalls[0].prompt.includes(SECRET_JWT), false);

    // 2. Switch tabs to DOM, Controls, Headers
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-tab-dom').props.onClick();
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-panel-dom'));
    assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-headings-list'));

    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-tab-controls').props.onClick();
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-controls-list'));

    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-tab-headers').props.onClick();
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-headers-list'));

    // 3. Typing cloud metadata URL triggers client-side pre-check alert and disables capture button
    const urlInput = findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-url-input');
    urlInput.props.onChange({ target: { value: 'http://169.254.169.254/latest/meta-data/' } });
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-precheck-alert'));
    assert.equal(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-capture-btn').props.disabled, true);

    // 4. Open allowlist panel -> reject cloud metadata, accept explicit LAN origin
    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-allowlist-toggle').props.onClick();
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-allowlist-input').props.onChange({
      target: { value: 'http://169.254.169.254:80' },
    });
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-allowlist-add-btn').props.onClick();
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-allowlist-error'));

    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-allowlist-input').props.onChange({
      target: { value: 'http://192.168.1.50:3000' },
    });
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-allowlist-add-btn').props.onClick();
    tree = harness.render(drawerMod.LocalBrowserPreviewDrawer, baseProps);
    assert.ok(findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-allowlist-list'));

    // 5. Clicking quick port :3000 invokes captureSnapshot with allowlist
    const portBtn = findNode(tree, (n) => n.props?.['data-testid'] === 'local-browser-port-3000');
    portBtn.props.onClick();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(captureRequests.length, 1);
    assert.equal(captureRequests[0].url, 'http://localhost:3000/');
    assert.deepEqual(captureRequests[0].allowlist, ['http://192.168.1.50:3000']);

    harness.unmount();
  });

  // ── 7. Static Security, Zero-Electron, Design System & Motion Guards ────────

  await check('Static invariants: zero Electron in bridge, zero AntD/hex/transition-all in drawer, motion-reduce present', () => {
    const bridgeSrc = fs.readFileSync(
      path.join(DESKTOP_ROOT, 'src/main/local-agent/local-browser-bridge.ts'),
      'utf8',
    );
    const drawerSrc = fs.readFileSync(
      path.join(DESKTOP_ROOT, 'src/renderer/local-agent/components/LocalBrowserPreviewDrawer.tsx'),
      'utf8',
    );

    // Pure Node main bridge (zero electron imports)
    assert.equal(/from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\)/.test(bridgeSrc), false);
    assert.equal(/\beval\s*\(|new\s+Function\s*\(/.test(bridgeSrc), false);

    // Renderer design system & a11y invariants
    assert.equal(/from\s+['"](?:antd|@ant-design\/)/.test(drawerSrc), false, 'AntD forbidden');
    assert.equal(/\btransition-all\b/.test(drawerSrc), false, 'transition-all forbidden');
    assert.equal(drawerSrc.includes('motion-reduce:transition-none'), true, 'motion-reduce:transition-none required');
    assert.equal(drawerSrc.includes('getRendererLocale'), true, 'getRendererLocale() required');
    assert.equal(drawerSrc.includes('requestWorkbenchPrefill'), true, 'requestWorkbenchPrefill required');
    assert.equal(/from\s+['"][^'"]*\/main\//.test(drawerSrc), false, 'renderer must not import src/main');
    assert.equal(/eslint-disable/.test(drawerSrc), false, 'no inline eslint-disable allowed in renderer');
    // Zero hardcoded hex color literals (excluding id prefixes like `#${ctrl.id}` or CSS-unrelated strings)
    const hexColorRe = /#[0-9a-fA-F]{3,8}\b/g;
    assert.equal(hexColorRe.test(drawerSrc), false, 'hardcoded hex colors forbidden in drawer');
  });

  console.log(`\nPASS: ${passed} checks passed.`);
}

run().catch((err) => {
  console.error('\nFAIL:', err);
  process.exit(1);
});
