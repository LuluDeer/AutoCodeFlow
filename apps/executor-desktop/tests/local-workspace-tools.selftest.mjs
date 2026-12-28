#!/usr/bin/env node
/**
 * AutoCodeFlow Desktop — Local Workspace Rules Manager & Embedded Artifact Preview Pane
 * Self-contained Node ESM verification test (zero Electron, zero network).
 *
 * Run:
 *   node apps/executor-desktop/tests/local-workspace-tools.selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, '..');
const requireFromDesktop = createRequire(resolve(desktopRoot, 'package.json'));

const ts = requireFromDesktop('typescript');
const React = requireFromDesktop('react');
const ReactDOMServer = requireFromDesktop('react-dom/server');

const RULES_TSX_PATH = resolve(
  desktopRoot,
  'src/renderer/components/LocalWorkspaceRulesDrawer.tsx',
);
const PREVIEW_TSX_PATH = resolve(
  desktopRoot,
  'src/renderer/components/EmbeddedArtifactPreviewPane.tsx',
);
const CSS_PATH = resolve(
  desktopRoot,
  'src/renderer/components/local-workspace-tools.css',
);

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
      React.createElement('span', { 'data-ui': 'badge', 'data-tone': tone, 'data-size': size, ...rest }, children),
    Button: ({ children, variant, size, loading: _loading, asChild: _asChild, ...rest }) =>
      React.createElement('button', { 'data-ui': 'button', 'data-variant': variant, 'data-size': size, ...rest }, children),
    Dialog: ({ open, children }) =>
      open ? React.createElement('div', { 'data-ui': 'dialog', 'data-open': 'true' }, children) : null,
    SheetContent: ({ children, side, ...rest }) =>
      React.createElement('section', { 'data-ui': 'sheet-content', 'data-side': side, ...rest }, children),
    DialogTitle: ({ children, ...rest }) =>
      React.createElement('h2', { 'data-ui': 'dialog-title', ...rest }, children),
    DialogDescription: ({ children, ...rest }) =>
      React.createElement('p', { 'data-ui': 'dialog-description', ...rest }, children),
    Input: (props) => React.createElement('input', { 'data-ui': 'input', ...props }),
    Textarea: (props) => React.createElement('textarea', { 'data-ui': 'textarea', ...props }),
    Switch: ({ checked, onCheckedChange: _onChange, ...rest }) =>
      React.createElement('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'data-ui': 'switch',
        ...rest,
      }),
    Separator: () => React.createElement('hr', { 'data-ui': 'separator' }),
    Kbd: ({ children, ...rest }) => React.createElement('kbd', { 'data-ui': 'kbd', ...rest }, children),
    shouldDismissOnEscape: (event, open) =>
      Boolean(open && event && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing),
  };
}

function loadTsxModule(filePath, locale = 'zh') {
  const source = readFileSync(filePath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;

  const deps = {
    react: React,
    'lucide-react': makeLucideStub(),
    '../i18n': {
      getRendererLocale: () => locale,
    },
    '../ui': makeUiStub(),
    './local-workspace-tools.css': {},
  };

  const mod = { exports: {} };
  new Function('exports', 'module', 'require', transpiled)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`Unmocked dependency "${spec}" in ${filePath}`);
  });
  return mod.exports;
}

function makeMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, val) {
      store.set(key, String(val));
    },
    removeItem(key) {
      store.delete(key);
    },
    keys() {
      return [...store.keys()];
    },
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const rulesMod = loadTsxModule(RULES_TSX_PATH, 'zh');
const previewMod = loadTsxModule(PREVIEW_TSX_PATH, 'zh');

// ============================================================================
// 1. LocalWorkspaceRulesDrawer — Pure Logic & Persistence
// ============================================================================

await test('normalizeWorkspacePath & workspaceRulesStorageKey normalize cross-platform paths', () => {
  assert.equal(rulesMod.normalizeWorkspacePath('/Users/dev/project///'), '/Users/dev/project');
  assert.equal(rulesMod.normalizeWorkspacePath('C:\\Users\\Dev\\Repo\\'), 'C:/Users/Dev/Repo');
  assert.equal(rulesMod.normalizeWorkspacePath('/'), '/');
  assert.equal(rulesMod.normalizeWorkspacePath('C:\\'), 'C:/');
  assert.equal(rulesMod.normalizeWorkspacePath('   '), '');

  assert.equal(
    rulesMod.workspaceRulesStorageKey('C:\\Work\\App\\'),
    rulesMod.workspaceRulesStorageKey('c:/Work/App'),
  );
  assert.notEqual(
    rulesMod.workspaceRulesStorageKey('/repo/a'),
    rulesMod.workspaceRulesStorageKey('/repo/b'),
  );
});

await test('loadWorkspaceRules / saveWorkspaceRules isolate workspaces and recover from corrupt JSON', () => {
  const storage = makeMemoryStorage({
    [rulesMod.workspaceRulesStorageKey('/repo/corrupt')]: '{not valid json',
  });

  const recovered = rulesMod.loadWorkspaceRules('/repo/corrupt', storage);
  assert.equal(recovered.workspacePath, '/repo/corrupt');
  assert.ok(recovered.rules.length >= 3, 'should restore built-in rules on corrupt storage');

  const customCfg = {
    ...recovered,
    workspacePath: '/repo/alpha',
    rules: [
      ...recovered.rules,
      {
        id: 'custom-no-push',
        title: '禁止 force push',
        content: 'Never run git push --force in this repo.',
        category: 'safety',
        priority: 'required',
        enabled: true,
      },
    ],
    allowedPaths: ['src/**', 'src/**', 'tests/**'],
    deniedPaths: ['.env*', 'secrets/**'],
  };
  const saved = rulesMod.saveWorkspaceRules(customCfg, storage);
  assert.deepEqual(saved.allowedPaths, ['src/**', 'tests/**'], 'should deduplicate globs');

  const reloadedAlpha = rulesMod.loadWorkspaceRules('/repo/alpha/', storage);
  assert.ok(reloadedAlpha.rules.some((r) => r.id === 'custom-no-push'));
  assert.deepEqual(reloadedAlpha.deniedPaths, ['.env*', 'secrets/**']);

  const reloadedBeta = rulesMod.loadWorkspaceRules('/repo/beta', storage);
  assert.ok(
    !reloadedBeta.rules.some((r) => r.id === 'custom-no-push'),
    'different workspace must remain isolated',
  );
});

await test('buildWorkspaceRulesAddendum returns exact shape, active count, boundaries & token estimate', () => {
  const storage = makeMemoryStorage();
  const base = rulesMod.buildWorkspaceRulesAddendum('/Users/dev/acf', storage);
  assert.equal(typeof base.ruleCount, 'number');
  assert.equal(base.ruleCount, 3, 'default config enables 3 built-in rules');
  assert.equal(typeof base.addendum, 'string');
  assert.ok(base.addendum.includes('<workspace-rules path="/Users/dev/acf">'));
  assert.ok(base.addendum.includes('Never touch .env / secrets'));
  assert.ok(base.addendum.includes('Always run tests before commit'));
  assert.ok(base.addendum.includes('Allowed write globs:'));
  assert.ok(base.addendum.includes('Denied / protected globs'));
  assert.ok(base.estimatedTokens > 20, `expected > 20 tokens, got ${base.estimatedTokens}`);

  // Disabling all rules and clearing globs yields empty addendum and 0 tokens
  const loaded = rulesMod.loadWorkspaceRules('/Users/dev/acf', storage);
  rulesMod.saveWorkspaceRules(
    {
      ...loaded,
      rules: loaded.rules.map((r) => ({ ...r, enabled: false })),
      allowedPaths: [],
      deniedPaths: [],
    },
    storage,
  );
  const empty = rulesMod.buildWorkspaceRulesAddendum('/Users/dev/acf', storage);
  assert.deepEqual(empty, { ruleCount: 0, addendum: '', estimatedTokens: 0 });
});

await test('.acf-rules.md and JSON serializers round-trip cleanly + handle hand-written markdown', () => {
  const cfg = rulesMod.createDefaultWorkspaceRules('/Users/dev/demo');
  cfg.rules.push({
    id: 'custom-a11y',
    title: 'AA 对比度守卫',
    content: 'Keep AA contrast >= 4.5:1 in light and dark themes.',
    category: 'quality',
    priority: 'required',
    enabled: true,
  });

  // Markdown round-trip
  const md = rulesMod.serializeWorkspaceRulesMarkdown(cfg);
  assert.ok(md.includes('format: acf-workspace-rules/v1'));
  assert.ok(md.includes('- [x] **AA 对比度守卫** [quality|required]:'));
  const mdImported = rulesMod.importWorkspaceRulesText(md, '/Users/dev/demo');
  assert.equal(mdImported.ok, true);
  assert.equal(mdImported.format, 'markdown');
  assert.equal(mdImported.config.rules.length, cfg.rules.length);
  assert.deepEqual(mdImported.config.allowedPaths, cfg.allowedPaths);
  assert.deepEqual(mdImported.config.deniedPaths, cfg.deniedPaths);

  // JSON round-trip
  const json = rulesMod.serializeWorkspaceRulesJson(cfg);
  const jsonImported = rulesMod.importWorkspaceRulesText(json, '/Users/dev/demo');
  assert.equal(jsonImported.ok, true);
  assert.equal(jsonImported.format, 'json');
  assert.equal(jsonImported.config.rules.length, cfg.rules.length);

  // Hand-written markdown import
  const handWritten = [
    '# Project Guardrails',
    '- [x] Run lint: Always run eslint before pushing',
    '- [ ] Avoid mocks: Prefer real fixtures when fast',
    '- Keep commits small and focused',
  ].join('\n');
  const hw = rulesMod.importWorkspaceRulesText(handWritten, '/Users/dev/hand');
  assert.equal(hw.ok, true);
  assert.equal(hw.config.rules.length, 3);
  assert.equal(hw.config.rules[0].enabled, true);
  assert.equal(hw.config.rules[1].enabled, false);
  assert.equal(hw.config.rules[2].enabled, true);

  // Invalid inputs fail gracefully
  assert.equal(rulesMod.importWorkspaceRulesText('').ok, false);
  assert.equal(rulesMod.importWorkspaceRulesText('{bad json').ok, false);
});

// ============================================================================
// 2. EmbeddedArtifactPreviewPane — Pure Detection, Sandboxing & Parsers
// ============================================================================

await test('detectArtifactKind detects explicit kinds, extensions, and content accurately', () => {
  assert.equal(previewMod.detectArtifactKind('hello', 'report.html'), 'html');
  assert.equal(previewMod.detectArtifactKind('hello', 'icon.svg'), 'svg');
  assert.equal(previewMod.detectArtifactKind('hello', 'data.json'), 'json');
  assert.equal(previewMod.detectArtifactKind('hello', 'patch.diff'), 'diff');
  assert.equal(previewMod.detectArtifactKind('hello', 'README.md'), 'markdown');
  assert.equal(previewMod.detectArtifactKind('plain', 'README.md', 'html'), 'html');

  assert.equal(previewMod.detectArtifactKind('{"ok":true}'), 'json');
  assert.equal(previewMod.detectArtifactKind('<svg viewBox="0 0 10 10"></svg>'), 'svg');
  assert.equal(previewMod.detectArtifactKind('<!doctype html><div>Hi</div>'), 'html');
  assert.equal(
    previewMod.detectArtifactKind('diff --git a/a.ts b/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b'),
    'diff',
  );
  assert.equal(previewMod.detectArtifactKind('# Title\n- item'), 'markdown');
});

await test('buildSandboxedHtmlSrcDoc & buildSandboxedSvgSrcDoc enforce CSP and neutralize SVG scripts', () => {
  assert.equal(previewMod.STRICT_IFRAME_SANDBOX, '', 'sandbox must be strictly empty string');

  const htmlDoc = previewMod.buildSandboxedHtmlSrcDoc('<div><h1>Card</h1></div>');
  assert.ok(htmlDoc.includes('Content-Security-Policy'));
  assert.ok(htmlDoc.includes("default-src 'none'"));
  assert.ok(htmlDoc.includes('<h1>Card</h1>'));

  // Regression [Wave 55 Audit P1 #6]: HTML comments like <!-- <head> --> must NOT trap CSP meta,
  // and <meta http-equiv="refresh"> / <base> tags must be stripped.
  const commentBypass = previewMod.buildSandboxedHtmlSrcDoc(
    '<!-- <head> --><html><head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example"><title>Safe</title></head><body>Hi</body></html>',
  );
  assert.ok(!commentBypass.includes('<!--'), 'HTML comments must be stripped before head match');
  assert.ok(!/http-equiv\s*=\s*["']?refresh/i.test(commentBypass), 'meta refresh must be stripped');
  assert.ok(!/<base\b/i.test(commentBypass), 'base tag must be stripped');
  assert.ok(
    /<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'/.test(commentBypass),
    'CSP meta must be injected directly into real <head> outside comments',
  );
  const commentOnlyHead = previewMod.buildSandboxedHtmlSrcDoc('<!-- <head> --><p>Body</p>');
  assert.ok(!commentOnlyHead.includes('<!--'), 'comment-only head spoof must be stripped');
  assert.ok(
    commentOnlyHead.includes('<meta http-equiv="Content-Security-Policy"') && commentOnlyHead.includes('<p>Body</p>'),
    'fragment with commented <head> must still be wrapped with active CSP meta',
  );

  // Regression checks for Wave 55 Audit P1 #2, #4, #5
  const rulesDrawerSrc = readFileSync(RULES_TSX_PATH, 'utf8');
  const commitIdx = rulesDrawerSrc.indexOf('const commitConfig = useCallback(');
  const commitBlock = rulesDrawerSrc.slice(commitIdx, rulesDrawerSrc.indexOf('const handleToggleRule', commitIdx));
  assert.ok(
    !commitBlock.includes('setConfig((prev)'),
    'LocalWorkspaceRulesDrawer commitConfig must not invoke saveWorkspaceRules/onConfigChange inside setConfig updater',
  );
  const updateBannerSrc = readFileSync(
    resolve(desktopRoot, 'src/renderer/components/UpdateBanner.tsx'),
    'utf8',
  );
  const retryIdx = updateBannerSrc.indexOf('const handleRetry = useCallback(');
  const retryBlock = updateBannerSrc.slice(retryIdx, updateBannerSrc.indexOf('const handleDismiss', retryIdx));
  assert.ok(
    !retryBlock.includes("phase: 'idle'") && retryBlock.includes('res.ok === false'),
    'UpdateBanner handleRetry must keep error phase during retry and handle { ok: false, error } responses',
  );
  const appSrc = readFileSync(resolve(desktopRoot, 'src/renderer/App.tsx'), 'utf8');
  const empExpandIdx = appSrc.indexOf("if (nextTab === 'employee')");
  const empExpandBlock = appSrc.slice(empExpandIdx, appSrc.indexOf("if (nextTab === 'workbench')", empExpandIdx));
  assert.ok(
    !empExpandBlock.includes('else if (prompt && !detail.playbookId)')
      && empExpandBlock.includes('if (prompt && !detail.playbookId)'),
    'App.tsx must run both queueEmployeePopoutOpen and requestEmployeePrefill when sessionId & prompt are both present',
  );

  const maliciousSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><foreignObject><div/></foreignObject><a href="javascript:alert(3)"><circle r="5"/></a></svg>';
  const svgDoc = previewMod.buildSandboxedSvgSrcDoc(maliciousSvg);
  assert.ok(svgDoc.includes("default-src 'none'"));
  assert.ok(!svgDoc.includes('<script'), 'SVG script tag must be stripped');
  assert.ok(!svgDoc.includes('onload='), 'SVG inline handler must be stripped');
  assert.ok(!svgDoc.includes('<foreignObject'), 'SVG foreignObject must be stripped');
  assert.ok(!svgDoc.includes('javascript:'), 'SVG javascript href must be stripped');
  assert.ok(svgDoc.includes('<circle r="5"/>'), 'legitimate SVG geometry must survive');
});

await test('parseMarkdownBlocks parses headings, lists, code blocks, quotes, tables, and hr', () => {
  const md = [
    '# Summary',
    '',
    'Intro paragraph with `code` and **bold**.',
    '',
    '## Steps',
    '- First item',
    '- Second item',
    '',
    '```ts',
    'const x = 42;',
    '```',
    '',
    '> Guarded quote',
    '',
    '| Key | Value |',
    '| --- | --- |',
    '| mode | desktop |',
    '',
    '---',
  ].join('\n');

  const blocks = previewMod.parseMarkdownBlocks(md);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['heading', 'paragraph', 'heading', 'list', 'code', 'blockquote', 'table', 'hr'],
  );
  assert.equal(blocks[3].items.length, 2);
  assert.equal(blocks[4].language, 'ts');
  assert.equal(blocks[6].headers[0], 'Key');
  assert.equal(blocks[6].rows[0][1], 'desktop');
});

await test('parseUnifiedDiff computes exact line numbers and add/remove stats', () => {
  const diff = [
    'diff --git a/src/app.ts b/src/app.ts',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -10,3 +10,4 @@ export function run() {',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    '+const c = 4;',
    ' return a + b;',
  ].join('\n');

  const parsed = previewMod.parseUnifiedDiff(diff);
  assert.equal(parsed.hunks, 1);
  assert.equal(parsed.added, 2);
  assert.equal(parsed.removed, 1);

  const delLine = parsed.lines.find((l) => l.kind === 'del');
  const addLines = parsed.lines.filter((l) => l.kind === 'add');
  assert.equal(delLine.oldLine, 11);
  assert.equal(delLine.newLine, null);
  assert.equal(addLines[0].newLine, 11);
  assert.equal(addLines[1].newLine, 12);
});

await test('safeParseJson and suggestArtifactFilename handle valid and edge inputs', () => {
  const ok = previewMod.safeParseJson('{"a":1,"b":[true,null]}');
  assert.equal(ok.ok, true);
  assert.ok(ok.formatted.includes('\n'));

  const bad = previewMod.safeParseJson('{oops}');
  assert.equal(bad.ok, false);
  assert.ok(bad.error.length > 0);

  assert.equal(
    previewMod.suggestArtifactFilename({ title: 'Report Card', content: '' }, 'html'),
    'Report-Card.html',
  );
  assert.equal(
    previewMod.suggestArtifactFilename({ filename: '../../dir/patch.diff', content: '' }, 'diff'),
    'patch.diff',
  );
});

// ============================================================================
// 3. React SSR Smoke Tests (Real Transpiled TSX Components)
// ============================================================================

await test('LocalWorkspaceRulesDrawer renders rule cards, scope chips, and live context preview (ZH + EN)', () => {
  const storage = makeMemoryStorage();
  const zhHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(rulesMod.LocalWorkspaceRulesDrawer, {
      open: true,
      onOpenChange: () => {},
      workspacePath: '/Users/dev/AutoCodeFlow',
      storage,
      locale: 'zh',
    }),
  );

  assert.ok(zhHtml.includes('data-testid="local-workspace-rules-drawer"'));
  assert.ok(zhHtml.includes('本地工作区规则'));
  assert.ok(zhHtml.includes('/Users/dev/AutoCodeFlow'));
  assert.ok(zhHtml.includes('lwr-rule-card-builtin-run-tests'));
  assert.ok(zhHtml.includes('lwr-rule-card-builtin-protect-secrets'));
  assert.ok(zhHtml.includes('data-scope="allow"'));
  assert.ok(zhHtml.includes('data-scope="deny"'));
  assert.ok(zhHtml.includes('预览注入上下文'));
  assert.ok(zhHtml.includes('&lt;workspace-rules path=&quot;/Users/dev/AutoCodeFlow&quot;&gt;'));

  const enHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(rulesMod.LocalWorkspaceRulesDrawer, {
      open: true,
      onOpenChange: () => {},
      workspacePath: '/Users/dev/AutoCodeFlow',
      storage,
      locale: 'en',
    }),
  );
  assert.ok(enHtml.includes('Local Workspace Rules'));
  assert.ok(enHtml.includes('Preview Attached Context'));
  assert.ok(enHtml.includes('Always run tests before commit'));
});

await test('EmbeddedArtifactPreviewPane renders all 5 artifact kinds with strict HTML/SVG sandboxing', () => {
  // 1. HTML — strict sandbox=""
  const htmlRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      artifact: {
        title: 'Landing Card',
        kind: 'html',
        content: '<section><h2>Hello Desktop</h2><script>alert(1)</script></section>',
      },
      onClose: () => {},
      locale: 'zh',
    }),
  );
  assert.ok(htmlRender.includes('data-artifact-kind="html"'));
  assert.ok(htmlRender.includes('sandbox=""'), 'HTML iframe MUST use strictly empty sandbox=""');
  assert.ok(!htmlRender.includes('allow-scripts'), 'HTML iframe MUST NOT allow scripts');
  assert.ok(!htmlRender.includes('allow-same-origin'), 'HTML iframe MUST NOT allow same-origin');
  assert.ok(htmlRender.includes('eap-mode-preview'));
  assert.ok(htmlRender.includes('eap-mode-source'));
  assert.ok(htmlRender.includes('eap-copy-btn'));
  assert.ok(htmlRender.includes('eap-export-btn'));
  assert.ok(htmlRender.includes('eap-close-btn'));
  assert.ok(htmlRender.includes('Esc'));

  // 2. SVG — strict sandbox="" + backdrop switcher
  const svgRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      artifact: {
        filename: 'diagram.svg',
        content: '<svg viewBox="0 0 24 24"><rect width="24" height="24"/></svg>',
      },
      onClose: () => {},
      locale: 'en',
    }),
  );
  assert.ok(svgRender.includes('data-artifact-kind="svg"'));
  assert.ok(svgRender.includes('sandbox=""'));
  assert.ok(svgRender.includes('eap-svg-backdrop-switch'));

  // 3. Markdown
  const mdRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      artifact: {
        filename: 'notes.md',
        content: '# Release Notes\n- Added rules drawer\n```bash\nnpm test\n```',
      },
      onClose: () => {},
    }),
  );
  assert.ok(mdRender.includes('data-testid="eap-markdown-preview"'));
  assert.ok(mdRender.includes('<h1>Release Notes</h1>'));
  assert.ok(mdRender.includes('<li>Added rules drawer</li>'));
  assert.ok(mdRender.includes('<code>npm test</code>'));

  // 4. JSON (valid + invalid)
  const jsonRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      artifact: {
        filename: 'config.json',
        content: JSON.stringify({ status: 'ok', count: 3, active: true, empty: null }),
      },
      onClose: () => {},
    }),
  );
  assert.ok(jsonRender.includes('data-testid="eap-json-tree"'));
  assert.ok(jsonRender.includes('acf-eap-json-string'));
  assert.ok(jsonRender.includes('acf-eap-json-number'));

  const badJsonRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      artifact: { filename: 'broken.json', kind: 'json', content: '{broken' },
      onClose: () => {},
    }),
  );
  assert.ok(badJsonRender.includes('data-testid="eap-json-invalid"'));

  // 5. Unified Diff
  const diffRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      artifact: {
        filename: 'fix.diff',
        content: '@@ -1,2 +1,2 @@\n-oldLine()\n+newLine()\n unchanged()',
      },
      onClose: () => {},
    }),
  );
  assert.ok(diffRender.includes('data-testid="eap-diff-preview"'));
  assert.ok(diffRender.includes('data-kind="del"'));
  assert.ok(diffRender.includes('data-kind="add"'));
  assert.ok(diffRender.includes('+1'));
  assert.ok(diffRender.includes('-1'));

  // 6. Source mode & closed state
  const sourceRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      artifact: { filename: 'sample.html', content: '<p>raw</p>' },
      defaultMode: 'source',
      onClose: () => {},
    }),
  );
  assert.ok(sourceRender.includes('data-testid="eap-source-view"'));

  const closedRender = ReactDOMServer.renderToStaticMarkup(
    React.createElement(previewMod.EmbeddedArtifactPreviewPane, {
      open: false,
      artifact: { filename: 'sample.html', content: '<p>hidden</p>' },
      onClose: () => {},
    }),
  );
  assert.equal(closedRender, '');
});

// ============================================================================
// 4. Static Design System & Security Hygiene Guards
// ============================================================================

await test('CSS & TSX files enforce zero transition-all, reduced-motion, token-only colors, and strict sandboxing', () => {
  const css = readFileSync(CSS_PATH, 'utf8');
  const rulesSrc = readFileSync(RULES_TSX_PATH, 'utf8');
  const previewSrc = readFileSync(PREVIEW_TSX_PATH, 'utf8');

  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  // No all-property transitions
  assert.ok(!/transition\s*:\s*all\b/i.test(cssNoComments), 'CSS must not use broad all-property transition');
  assert.ok(!/transition-all\b/.test(rulesSrc), 'LocalWorkspaceRulesDrawer must not use transition-all');
  assert.ok(!/transition-all\b/.test(previewSrc), 'EmbeddedArtifactPreviewPane must not use transition-all');

  // Mandatory prefers-reduced-motion
  assert.ok(
    /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(css),
    'CSS must include @media (prefers-reduced-motion: reduce)',
  );

  // Zero hardcoded hex colors in CSS
  assert.ok(
    !/(?<!&)#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/.test(cssNoComments),
    'local-workspace-tools.css must only use globals.css semantic tokens (zero hardcoded hex)',
  );

  // Zero AntD imports
  for (const [label, src] of [
    ['LocalWorkspaceRulesDrawer.tsx', rulesSrc],
    ['EmbeddedArtifactPreviewPane.tsx', previewSrc],
  ]) {
    assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(src), `${label} must not import antd`);
  }

  // Zero dangerous HTML injection or script-enabled iframe sandbox
  assert.ok(
    !previewSrc.includes('dangerouslySetInnerHTML'),
    'EmbeddedArtifactPreviewPane must never use dangerouslySetInnerHTML',
  );
  assert.ok(
    !previewSrc.includes('allow-scripts'),
    'EmbeddedArtifactPreviewPane must never enable allow-scripts in sandbox',
  );
  assert.ok(
    !previewSrc.includes('allow-same-origin'),
    'EmbeddedArtifactPreviewPane must never enable allow-same-origin in sandbox',
  );
});

console.log(`\nlocal-workspace-tools.selftest: ${passed} tests passed`);
