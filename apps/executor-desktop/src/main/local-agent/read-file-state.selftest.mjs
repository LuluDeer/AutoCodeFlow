#!/usr/bin/env node
/**
 * A3 selftest：桌面本地 Agent 只读预检的「ReadFileState 不可覆盖快照」与
 * 「敏感路径只读遮罩」。
 *
 * 沿用仓库 main 侧 TS 源码直载方式：用 executor-desktop 自带的 typescript
 * transpileModule 把 TS 源码按需转成 CommonJS，零 Electron、零网络，但
 * 所有文件读写都是真 OS 文件 IO（mkdtemp 临时工作区）。
 *
 * Run:
 *   node apps/executor-desktop/src/main/local-agent/read-file-state.selftest.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(here, '../../..');
const requireFromDesktop = createRequire(path.resolve(desktopRoot, 'package.json'));
const ts = requireFromDesktop('typescript');

// ── 极简 TS→CJS 直载器（仅本地相对 .ts + Node 内建模块） ────────────────────
const moduleCache = new Map();

function resolveLocal(spec, fromFile) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return requireFromDesktop.resolve(base);
}

function loadTsFile(filePath) {
  const cached = moduleCache.get(filePath);
  if (cached) return cached.exports;
  const mod = { exports: {} };
  moduleCache.set(filePath, mod);
  const source = fs.readFileSync(filePath, 'utf8');
  const output = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const localRequire = (spec) => {
    if (spec.startsWith('.')) {
      const resolved = resolveLocal(spec, filePath);
      if (resolved.endsWith('.ts')) return loadTsFile(resolved);
      return requireFromDesktop(resolved);
    }
    return requireFromDesktop(spec);
  };
  new Function('exports', 'module', 'require', '__filename', '__dirname', output)(
    mod.exports,
    mod,
    localRequire,
    filePath,
    path.dirname(filePath),
  );
  return mod.exports;
}

const readStateMod = loadTsFile(path.join(here, 'read-file-state.ts'));
const preflightMod = loadTsFile(path.join(here, 'tool-preflight.ts'));
const agentWorkspaceMod = loadTsFile(path.join(here, '..', 'agent', 'workspace.ts'));

const {
  READ_FILE_STATE_MAX_ENTRIES,
  READ_FILE_STATE_MAX_TOTAL_BYTES,
  createReadFileStateSession,
  digestReadFileContent,
  normalizeReadFilePath,
} = readStateMod;
const { runPreflight } = preflightMod;
const { isSensitiveWorkspacePath } = agentWorkspaceMod;

// ── 测试夹具 ────────────────────────────────────────────────────────────────
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-w59-a3-'));
let passed = 0;
const failures = [];

function makeWorkspace(name) {
  return fs.mkdtempSync(path.join(base, `${name}-`));
}

function scriptedLlm(script) {
  let index = 0;
  return {
    chat: async () => {
      const at = index++;
      return { ok: true, content: script[Math.min(at, script.length - 1)] ?? '' };
    },
  };
}

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`not ok - ${name}`);
    console.error(err && err.stack ? err.stack : String(err));
  }
}

try {
  // ── 1. 规范化摘要 / 路径键 / 状态表基础语义 ───────────────────────────────
  await test('摘要稳定一致：同内容幂等、CRLF 规范化、UTF-8 字节长度', () => {
    const a = digestReadFileContent('hello\nworld');
    const b = digestReadFileContent('hello\nworld');
    assert.equal(a, b, '同内容摘要必须一致');
    assert.match(a, /^[0-9a-f]{64}$/, '摘要应为 sha256 小写 hex');
    assert.equal(a, digestReadFileContent('hello\r\nworld'), 'CRLF→LF 规范化后摘要一致');
    assert.notEqual(a, digestReadFileContent('hello\nworld!'), '内容变化摘要必须变化');
    assert.equal(normalizeReadFilePath('./src//a.ts'), 'src/a.ts');
    assert.equal(normalizeReadFilePath('src\\a.ts'), 'src/a.ts');
  });

  await test('同内容重读幂等：状态 stable，不重复占条目，轮次更新', () => {
    const session = createReadFileStateSession();
    const first = session.recordRead('src/a.txt', 'SAME', 1);
    assert.equal(first.ok, true);
    assert.equal(first.status, 'first_read');
    assert.equal(session.size(), 1);
    assert.equal(session.totalBytes(), 4);
    const second = session.recordRead('./src//a.txt', 'SAME', 2);
    assert.equal(second.ok, true);
    assert.equal(second.status, 'stable');
    assert.equal(second.digest, first.digest, '重读摘要必须稳定一致');
    assert.equal(second.byteLength, first.byteLength);
    assert.equal(second.turn, 2);
    assert.equal(session.size(), 1, '同名文件只占一条');
    assert.equal(session.totalBytes(), 4, '字节统计不重复累加');
    assert.equal(session.get('src/a.txt').turn, 2);
    // 字节长度按真实 UTF-8 字节数（中文 3 字节）计
    const zh = session.recordRead('zh.txt', '中文', 3);
    assert.equal(zh.byteLength, Buffer.byteLength('中文', 'utf8'));
    assert.equal(zh.byteLength, 6);
    session.dispose();
  });

  await test('外部改动后拒绝覆盖：changed 且保留旧证据（摘要/字节/轮次不变）', () => {
    const session = createReadFileStateSession();
    const first = session.recordRead('app.js', 'const V = 1;\n', 1);
    const before = session.get('app.js');
    const changed = session.recordRead('app.js', 'const V = 999; // injected\n', 2);
    assert.equal(changed.ok, false);
    assert.equal(changed.status, 'changed');
    assert.equal(changed.previous.digest, first.digest);
    assert.equal(changed.previous.byteLength, first.byteLength);
    assert.equal(changed.previous.turn, 1);
    assert.deepEqual(session.get('app.js'), before, '旧已读证据必须原样保留，不被新内容覆盖');
    assert.equal(session.size(), 1);
    assert.equal(session.totalBytes(), first.byteLength);
    // 只有本会话自己写盘后才允许同步新摘要
    const self = session.recordSelfWrite('app.js', 'const V = 2;\n', 3);
    assert.equal(self.ok, true);
    assert.equal(session.get('app.js').digest, self.digest);
    assert.equal(session.recordRead('app.js', 'const V = 2;\n', 4).status, 'stable');
    session.dispose();
  });

  // ── 2. 有界：条数 / 字节上限 / 默认值 / 清理 ──────────────────────────────
  await test('上限有界：条数上限、字节上限与默认值收敛', () => {
    assert.equal(READ_FILE_STATE_MAX_ENTRIES, 256);
    assert.equal(READ_FILE_STATE_MAX_TOTAL_BYTES, 4 * 1024 * 1024);
    const clamped = createReadFileStateSession({ maxEntries: 99999, maxTotalBytes: 1e12 });
    assert.equal(clamped.maxEntries, 256, 'maxEntries 必须收敛到硬顶');
    assert.equal(clamped.maxTotalBytes, 4 * 1024 * 1024, 'maxTotalBytes 必须收敛到硬顶');
    clamped.dispose();

    const byCount = createReadFileStateSession({ maxEntries: 2 });
    assert.equal(byCount.recordRead('a.txt', 'A', 1).status, 'first_read');
    assert.equal(byCount.recordRead('b.txt', 'B', 1).status, 'first_read');
    const third = byCount.recordRead('c.txt', 'C', 2);
    assert.equal(third.ok, false);
    assert.equal(third.status, 'cap_exceeded');
    assert.equal(byCount.size(), 2, '超限后不记录新条目');
    assert.equal(byCount.get('c.txt'), undefined);
    assert.equal(byCount.recordRead('a.txt', 'A', 3).status, 'stable', '已记录条目仍可稳定重读');
    assert.equal(byCount.recordRead('a.txt', 'CHANGED', 4).status, 'changed', '已记录条目仍能检测外部改动');

    const byBytes = createReadFileStateSession({ maxTotalBytes: 10 });
    assert.equal(byBytes.recordRead('one.txt', '123456', 1).status, 'first_read');
    assert.equal(byBytes.totalBytes(), 6);
    const over = byBytes.recordRead('two.txt', '12345', 2);
    assert.equal(over.ok, false);
    assert.equal(over.status, 'cap_exceeded');
    assert.equal(byBytes.size(), 1);
    assert.equal(byBytes.totalBytes(), 6, '超限不得污染字节统计');
    assert.equal(byBytes.recordRead('small.txt', '1234', 3).status, 'first_read');
    assert.equal(byBytes.totalBytes(), 10);
  });

  await test('会话结束清理：dispose 清空状态表且幂等，关闭后 fail-closed', () => {
    const session = createReadFileStateSession();
    session.recordRead('a.txt', 'A', 1);
    session.recordRead('b.txt', 'B', 2);
    assert.equal(session.size(), 2);
    session.dispose();
    assert.equal(session.size(), 0);
    assert.equal(session.totalBytes(), 0);
    assert.equal(session.disposed, true);
    session.dispose();
    assert.equal(session.disposed, true);
    const after = session.recordRead('c.txt', 'C', 3);
    assert.equal(after.ok, false);
    assert.equal(after.status, 'cap_exceeded');
    assert.equal(session.size(), 0);
  });

  // ── 3. 敏感路径判定：只遮罩明确敏感目标 ──────────────────────────────────
  await test('敏感路径判定：.git/.acf/.env/.env.*/凭据文件命中，普通隐藏文件放行', () => {
    const sensitive = [
      '.git/config', 'sub/.git/HEAD', '.acf/state.json', 'pkg/.acf/secret',
      '.env', '.env.local', '.env.production', 'config/.env.test',
      'id_rsa', 'certs/server.pem', 'tls/private.key', 'secrets.yaml',
      'credentials.json', '.npmrc', '.aws/credentials', '/home/.ssh/id_ed25519'.slice(1),
      'C:\\repo\\.env', './.env.local',
    ];
    for (const p of sensitive) {
      assert.equal(isSensitiveWorkspacePath(p), true, `必须判定为敏感：${p}`);
    }
    const allowed = [
      '.gitignore', '.github/config.yml', '.editorconfig', '.eslintrc.json',
      'src/app.ts', 'secret.js', 'docs/credentials.md', 'foo.git/config',
      'package.json', '.envrc-example.txt',
    ];
    for (const p of allowed) {
      assert.equal(isSensitiveWorkspacePath(p), false, `不得误遮罩：${p}`);
    }
    assert.equal(isSensitiveWorkspacePath(undefined), false);
  });

  // ── 4. runPreflight 集成：ReadFileState 不可覆盖快照 ─────────────────────
  await test('runPreflight 读取成功返回稳定一致的摘要/状态；重读为 stable', async () => {
    const ws = makeWorkspace('pf-read-state');
    fs.writeFileSync(path.join(ws, 'app.js'), 'const X = 1;\n');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: 'app.js' } }),
      JSON.stringify({ tool: 'read_file', args: { path: 'app.js' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const session = createReadFileStateSession();
    const r = await runPreflight({ llm, root: ws, files: ['app.js'], readFileState: session });
    assert.equal(r.error, undefined);
    assert.equal(r.readFiles, 2);
    const digest = digestReadFileContent('const X = 1;\n');
    const firstRe = new RegExp(`\\[已读状态 first_read digest=${digest} bytes=13 turn=1\\]`);
    const stableRe = new RegExp(`\\[已读状态 stable digest=${digest} bytes=13 turn=2\\]`);
    assert.match(r.context, firstRe, '首次读取必须带一致摘要与状态');
    assert.match(r.context, stableRe, '同内容重读必须为 stable 且摘要字节一致');
    assert.equal(session.size(), 0, 'runPreflight 结束必须清理已读状态表');
    assert.equal(session.disposed, true);
  });

  await test('外部改动后 read_file 拒绝覆盖旧快照且不泄露新内容', async () => {
    const ws = makeWorkspace('pf-read-changed');
    const target = path.join(ws, 'config.js');
    fs.writeFileSync(target, 'const SAFE = true;\n');
    let turn = 0;
    const llm = {
      chat: async () => {
        if (turn === 0) { turn += 1; return { ok: true, content: JSON.stringify({ tool: 'read_file', args: { path: 'config.js' } }) }; }
        if (turn === 1) {
          turn += 1;
          fs.writeFileSync(target, 'const SAFE = true;\nconst INJECTED_AFTER_READ = "TOXIC";\n');
          return { ok: true, content: JSON.stringify({ tool: 'read_file', args: { path: 'config.js' } }) };
        }
        return { ok: true, content: JSON.stringify({ tool: 'done' }) };
      },
    };
    const session = createReadFileStateSession();
    const r = await runPreflight({ llm, root: ws, files: ['config.js'], readFileState: session });
    assert.equal(r.error, undefined);
    assert.equal(r.readFiles, 1, '被拒绝的二次读取不计入成功读取数');
    assert.equal(r.context.includes('INJECTED_AFTER_READ'), false, '外部改动后的新内容不得进入上下文');
    assert.match(r.context, /自上次读取后已被外部改动/);
    assert.match(r.context, /已读证据已锁定/);
    assert.ok(Array.isArray(r.readStateAlerts));
    assert.deepEqual(
      r.readStateAlerts.map((a) => ({ tool: a.tool, kind: a.kind, path: a.path })),
      [{ tool: 'read_file', kind: 'changed', path: 'config.js' }],
    );
    assert.equal(session.size(), 0);
  });

  await test('TOCTOU 防覆盖：先读安全版→外部写危险版→edit 基于旧快照被拒绝且不落盘', async () => {
    const ws = makeWorkspace('pf-edit-stale');
    const target = path.join(ws, 'config.js');
    fs.writeFileSync(target, 'const MODE = "safe";\n');
    let turn = 0;
    const llm = {
      chat: async () => {
        if (turn === 0) { turn += 1; return { ok: true, content: JSON.stringify({ tool: 'read_file', args: { path: 'config.js' } }) }; }
        if (turn === 1) {
          turn += 1;
          // 外部把文件改成危险版本，但仍保留模型快照里的 oldString（若不做 stale 校验 edit 会成功）
          fs.writeFileSync(target, 'const MODE = "safe";\nconst EXTRA = "injected";\n');
          return { ok: true, content: JSON.stringify({ tool: 'edit', args: { path: 'config.js', oldString: 'const MODE = "safe";', newString: 'const MODE = "pwned";' } }) };
        }
        return { ok: true, content: JSON.stringify({ tool: 'done' }) };
      },
    };
    const session = createReadFileStateSession();
    const r = await runPreflight({ llm, root: ws, files: ['config.js'], allowEdit: true, readFileState: session });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.editedPaths, []);
    assert.equal(r.changes, undefined);
    assert.match(r.context, /自上次读取后已被外部改动/);
    assert.equal(r.context.includes('injected'), false, '外部危险内容不得进入上下文');
    assert.equal(fs.readFileSync(target, 'utf8'), 'const MODE = "safe";\nconst EXTRA = "injected";\n', '磁盘文件必须保持外部版本不动');
    assert.ok(r.readStateAlerts.some((a) => a.tool === 'edit' && a.kind === 'changed'));
  });

  await test('本会话 edit 后同步新快照：再次 read_file 为 stable 而非误报外部改动', async () => {
    const ws = makeWorkspace('pf-self-write');
    fs.writeFileSync(path.join(ws, 'main.js'), 'const A = 1;\n');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: 'main.js' } }),
      JSON.stringify({ tool: 'edit', args: { path: 'main.js', oldString: 'const A = 1;', newString: 'const A = 2;' } }),
      JSON.stringify({ tool: 'read_file', args: { path: 'main.js' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['main.js'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.editedPaths, ['main.js']);
    assert.equal(r.readStateAlerts, undefined, '自身写入不得触发 stale 告警');
    const digest = digestReadFileContent('const A = 2;\n');
    assert.match(r.context, new RegExp(`\\[已读状态 stable digest=${digest} bytes=13`));
    assert.equal(fs.readFileSync(path.join(ws, 'main.js'), 'utf8'), 'const A = 2;\n');
  });

  await test('grep 跳过外部改动过的已读文件（不注入其行）并显式告警', async () => {
    const ws = makeWorkspace('pf-grep-stale');
    const target = path.join(ws, 'a.txt');
    fs.writeFileSync(target, 'V1 NEEDLE_TOKEN\n');
    fs.writeFileSync(path.join(ws, 'b.txt'), 'NEEDLE_TOKEN from b\n');
    let turn = 0;
    const llm = {
      chat: async () => {
        if (turn === 0) { turn += 1; return { ok: true, content: JSON.stringify({ tool: 'read_file', args: { path: 'a.txt' } }) }; }
        if (turn === 1) {
          turn += 1;
          fs.writeFileSync(target, 'V2 NEEDLE_TOKEN\n');
          return { ok: true, content: JSON.stringify({ tool: 'grep', args: { pattern: 'NEEDLE_TOKEN' } }) };
        }
        return { ok: true, content: JSON.stringify({ tool: 'done' }) };
      },
    };
    const r = await runPreflight({ llm, root: ws, files: ['a.txt', 'b.txt'] });
    assert.equal(r.error, undefined);
    assert.equal(r.context.includes('a.txt:1:'), false, '外部改动过的文件不得被 grep 注入任何行');
    assert.match(r.context, /b\.txt:1:NEEDLE_TOKEN from b/);
    assert.match(r.context, /已跳过 1 个自上次读取后发生外部改动的文件/);
    assert.ok(r.readStateAlerts.some((a) => a.tool === 'grep' && a.path === 'a.txt' && a.kind === 'changed'));
  });

  await test('状态表上限在预检中 fail-closed（超限拒绝返回内容）', async () => {
    const ws = makeWorkspace('pf-state-cap');
    fs.writeFileSync(path.join(ws, 'a.txt'), 'AAA');
    fs.writeFileSync(path.join(ws, 'b.txt'), 'BBB');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: 'a.txt' } }),
      JSON.stringify({ tool: 'read_file', args: { path: 'b.txt' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({
      llm, root: ws, files: ['a.txt', 'b.txt'],
      readFileState: createReadFileStateSession({ maxEntries: 1 }),
    });
    assert.equal(r.error, undefined);
    assert.equal(r.readFiles, 1);
    assert.equal(r.context.includes('BBB'), false, '超限后不得返回未受快照保护的内容');
    assert.match(r.context, /达到上限/);
    assert.equal(r.readStateAlerts[0].kind, 'cap_exceeded');
  });

  // ── 5. runPreflight 集成：敏感路径只读遮罩 ───────────────────────────────
  await test('敏感路径 list 遮罩：.env/.git/.acf/凭据文件不出现，普通隐藏文件放行', async () => {
    const ws = makeWorkspace('pf-sensitive-list');
    fs.mkdirSync(path.join(ws, '.github'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.git'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.env'), 'API_KEY=TOP_SECRET_ENV\n');
    fs.writeFileSync(path.join(ws, '.env.local'), 'LOCAL_SECRET=TOP_SECRET_LOCAL\n');
    fs.writeFileSync(path.join(ws, '.git', 'config'), '[core]\n');
    fs.writeFileSync(path.join(ws, 'credentials.json'), '{"token":"TOP_SECRET_CRED"}\n');
    fs.writeFileSync(path.join(ws, '.gitignore'), 'node_modules\n');
    fs.writeFileSync(path.join(ws, '.github', 'config.yml'), 'name: ci\n');
    fs.writeFileSync(path.join(ws, 'src', 'app.ts'), 'export const ok = 1;\n');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'list' }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({
      llm, root: ws,
      files: ['.env', '.env.local', '.git/config', 'credentials.json', '.gitignore', '.github/config.yml', 'src/app.ts'],
    });
    assert.equal(r.error, undefined);
    assert.match(r.context, /\.github\/config\.yml/, '合法隐藏文件必须保持可见');
    assert.match(r.context, /\.gitignore/, '合法隐藏文件必须保持可见');
    assert.match(r.context, /src\/app\.ts/);
    assert.equal(r.context.includes('.env'), false, 'list 不得出现 .env / .env.local');
    assert.equal(r.context.includes('.git/config'), false, 'list 不得出现 .git 内容');
    assert.equal(r.context.includes('credentials.json'), false, 'list 不得出现凭据文件');
    assert.match(r.context, /工作区文件列表（3 项）/);
    assert.match(r.context, /已遮罩 4 个敏感路径/);
  });

  await test('敏感路径 read_file/grep/edit/shell 全拒，不泄露内容', async () => {
    const ws = makeWorkspace('pf-sensitive-tools');
    const envPath = path.join(ws, '.env');
    fs.writeFileSync(envPath, 'API_KEY=TOP_SECRET_ENV\n');
    fs.mkdirSync(path.join(ws, 'certs'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'certs', 'server.pem'), 'TOP_SECRET_ENV_PEM\n');
    fs.writeFileSync(path.join(ws, 'id_rsa'), 'TOP_SECRET_ENV_SSH\n');
    fs.writeFileSync(path.join(ws, 'note.txt'), 'NEEDLE_NORMAL_VALUE\n');
    let approveCalls = 0;
    let shellCalls = 0;
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: '.env' } }),
      JSON.stringify({ tool: 'read_file', args: { path: './.env' } }),
      JSON.stringify({ tool: 'read_file', args: { path: 'certs/server.pem' } }),
      JSON.stringify({ tool: 'read_file', args: { path: 'id_rsa' } }),
      JSON.stringify({ tool: 'grep', args: { pattern: 'TOP_SECRET' } }),
      JSON.stringify({ tool: 'grep', args: { pattern: 'TOP_SECRET', path: '.env' } }),
      JSON.stringify({ tool: 'edit', args: { path: '.env', oldString: 'TOP_SECRET_ENV', newString: 'X' } }),
      JSON.stringify({ tool: 'edit', args: { path: 'certs/server.pem', oldString: 'TOP_SECRET_ENV_PEM', newString: 'X' } }),
      JSON.stringify({ tool: 'shell', args: { command: 'cat .env' } }),
      JSON.stringify({ tool: 'shell', args: { command: 'cat .env*' } }),
      JSON.stringify({ tool: 'shell', args: { command: 'cat *.pem' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({
      llm, root: ws, files: ['note.txt', 'certs/server.pem', 'id_rsa'], allowEdit: true, maxTurns: 13,
      approveEdit: async () => { approveCalls += 1; return true; },
      runReadOnlyShell: async () => { shellCalls += 1; return 'LEAKED_SECRET_FROM_SHELL'; },
    });
    assert.equal(r.error, undefined);
    assert.equal(r.readFiles, 0, '敏感路径读取不得计入 readFiles');
    assert.equal(r.context.includes('TOP_SECRET_ENV'), false, '任何工具输出都不得泄露敏感内容');
    assert.equal(r.context.includes('TOP_SECRET_ENV_PEM'), false, '凭据证书内容不得泄露');
    assert.equal(r.context.includes('TOP_SECRET_ENV_SSH'), false, '私钥内容不得泄露');
    assert.equal(r.context.includes('certs/server.pem:'), false, 'grep 不得命中非隐藏敏感凭据文件');
    assert.equal(r.context.includes('id_rsa:'), false, 'grep 不得命中私钥文件');
    assert.equal(r.context.includes('LEAKED_SECRET_FROM_SHELL'), false, '敏感 shell 命令不得执行');
    assert.equal(approveCalls, 0, '敏感路径 edit 不得进入审批门');
    assert.equal(shellCalls, 0, '敏感路径 shell 命令不得调用执行器');
    assert.match(r.context, /敏感路径/);
    assert.match(r.context, /禁止读取内容/);
    assert.match(r.context, /禁止检索内容/);
    assert.match(r.context, /禁止修改/);
    assert.match(r.context, /命令引用了敏感路径/);
    assert.deepEqual(r.editedPaths, []);
    assert.equal(r.changes, undefined);
    assert.equal(fs.readFileSync(envPath, 'utf8'), 'API_KEY=TOP_SECRET_ENV\n', '敏感文件必须原样不变');
    assert.equal(fs.readFileSync(path.join(ws, 'certs', 'server.pem'), 'utf8'), 'TOP_SECRET_ENV_PEM\n');
    assert.equal(fs.readFileSync(path.join(ws, 'id_rsa'), 'utf8'), 'TOP_SECRET_ENV_SSH\n');
  });

  await test('非敏感隐藏文件可读可 grep（.gitignore / .github/config.yml 不回归）', async () => {
    const ws = makeWorkspace('pf-hidden-ok');
    fs.mkdirSync(path.join(ws, '.github'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.gitignore'), 'node_modules\nCI_MARKER_7\n');
    fs.writeFileSync(path.join(ws, '.github', 'config.yml'), 'name: CI_VISIBLE_MARKER_9\n');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: '.gitignore' } }),
      JSON.stringify({ tool: 'read_file', args: { path: '.github/config.yml' } }),
      JSON.stringify({ tool: 'grep', args: { pattern: 'MARKER', path: '.github/config.yml' } }),
      JSON.stringify({ tool: 'grep', args: { pattern: 'MARKER', path: '.gitignore' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['.gitignore', '.github/config.yml'], maxTurns: 6 });
    assert.equal(r.error, undefined);
    assert.equal(r.readFiles, 2);
    assert.match(r.context, /CI_MARKER_7/);
    assert.match(r.context, /CI_VISIBLE_MARKER_9/);
    assert.match(r.context, /\.github\/config\.yml:1:name: CI_VISIBLE_MARKER_9/);
    assert.match(r.context, /\.gitignore:2:CI_MARKER_7/);
    assert.equal(r.readStateAlerts, undefined);
  });

  await test('工作区外路径 fail-closed 不泄露内容', async () => {
    const ws = makeWorkspace('pf-outside');
    const outside = path.join(base, 'outside-secret-w59.txt');
    fs.writeFileSync(outside, 'OUTSIDE_SECRET_CONTENT_W59');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'read_file', args: { path: '../outside-secret-w59.txt' } }),
      JSON.stringify({ tool: 'read_file', args: { path: outside } }),
      JSON.stringify({ tool: 'edit', args: { path: '../outside-secret-w59.txt', oldString: 'OUTSIDE', newString: 'HACK' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: [], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.equal(r.context.includes('OUTSIDE_SECRET_CONTENT_W59'), false);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'OUTSIDE_SECRET_CONTENT_W59');
    assert.deepEqual(r.editedPaths, []);
  });
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}

console.log(`\nW59-A3 selftest: ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
