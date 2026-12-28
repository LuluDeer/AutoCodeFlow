/**
 * C4（Wave 28）：`gen-runtime-manifest.cjs` 的自检。
 *
 * 与 `scripts/bundle-agent-worker.cjs` 的对称纪律：构建脚本也必须有闸——清单是
 * 「CDN 产物 ↔ 安装包 ↔ provisioner」三方共享的**字节契约**，写错一处不会在构建期
 * 爆炸，只会在用户机器上表现为 `config` / `integrity` 失败。
 *
 * 判据分三层（越往下越强）：
 *
 *   §1 生成侧（纯函数 + 真 fs 夹具）
 *     ① revision 从目录名提取；url = `<base>/<zipName>`；sha256/sizeBytes = zip 的字节
 *     ② contents 逐文件 sha256/sizeBytes 与盘上文件一致、按字节序排序、无 `target`
 *     ③ 确定性：同输入跑两次 ⇒ 清单 JSON 与 zip 字节逐字节相同
 *     ④ 缺失目录 / 缺 CDN 基址 / 无 headless-shell 目录 / 多候选 revision 的失败语义
 *     ⑤ `--optional` 只在「基址未配置」时跳过；基址已配但目录缺失仍然硬失败
 *     ⑥ 失败路径**不写出任何文件**（半截清单绝不落盘）
 *     ⑦ 路径安全：符号链接与符号链接目录不跟随；`..`/绝对路径/盘符/保留名被拒
 *
 *   §2 消费侧（**真解析器 + 真解压器**，非等价断言、非替身）
 *     ⑧ `parseRuntimeManifest(生成的 JSON)` ok，canonical 结果与生成物一致
 *     ⑨ `extractZipArchive(生成的 zip)` → `verifyExtractedArchive(contents)` ok、无多余成员、
 *        逐文件字节相同、可执行位保留（playwright 要 spawn 那个二进制）
 *     ⑩ `--zip` 模式：布局核对（顶层多包一层 / 内容被改 / 缺成员 都硬失败）；同源 zip 结果一致
 *     ⑪ 历史清单（无 `type`/`contents`）仍被解析器接受 —— 生成侧只加 archive，不改旧语义
 *     ⑫ `--deflate` 形态同样能过真解压器与逐文件校验
 *
 *   §3 端到端（真 provisioner + 真 fs + 真 HTTP server）
 *     ⑬ 生成清单 → provisioner.ensure → 就绪目录布局 = `<userData>/runtime/playwright/<revision>`、
 *        `readyDir` 的上级就是 PLAYWRIGHT_BROWSERS_PATH 要的 registry 根、staging 不残留
 *     ⑭ 第二次 ensure **不再发请求**（contents 的复用判定生效——没有它每次启动重下）
 *     ⑮ 归档内容与 contents 不符 ⇒ `integrity` 失败、revision 目录不产生半成品
 *
 * 运行：`node scripts/gen-runtime-manifest.selftest.mjs`（无 Electron、无真网；HTTP 走本机回环）
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const nodeRequire = createRequire(import.meta.url);
const gen = nodeRequire(join(here, 'gen-runtime-manifest.cjs'));
const ts = (await import('typescript')).default;

/**
 * 用 tsc 的 transpileModule 现场加载主进程 TS 模块（同 `employee-attention.selftest.mjs`）。
 * **刻意不读 dist-selftest**：本文件要能在没跑过 `tsc -p tsconfig.selftest.json` 的机器上
 * 直接证明「清单喂给真解析器/真解压器/真 provisioner 是通的」。
 */
function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec.startsWith('node:') || ['fs', 'path', 'crypto', 'http', 'https', 'zlib'].includes(spec)) {
      return nodeRequire(spec);
    }
    throw new Error(`gen-runtime-manifest selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const archive = loadTs(resolve(desktop, 'src/main/runtime-archive.ts'));
const downloader = loadTs(resolve(desktop, 'src/main/runtime-downloader.ts'), {
  './runtime-archive': archive,
});
const provisioning = loadTs(resolve(desktop, 'src/main/runtime-provisioner.ts'), {
  './runtime-downloader': downloader,
  './runtime-archive': archive,
});

/* ───────────────────────────── 夹具 ───────────────────────────── */

let cases = 0;
const failures = [];

async function check(name, fn) {
  cases += 1;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`FAIL ${name}\n     ${error && error.stack ? error.stack : String(error)}`);
  }
}

const tempDirs = [];

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), `acf-manifest-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function writeFixtureFile(filePath, bytes, mode = 0o644) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, bytes);
  chmodSync(filePath, mode);
  return { path: filePath, bytes };
}

const REVISION = 'chromium_headless_shell-1255';

/**
 * 造一个「staged playwright registry」夹具：
 *   <root>/playwright/chromium_headless_shell-1255/...（三个文件，含一个可执行二进制）
 *   <root>/playwright/ffmpeg-1011/...（同级目标，证明 sibling 只提示不参与清单）
 *   <root>/outside-secret.txt（符号链接目标：绝不能进归档）
 */
function makeRegistry() {
  const root = tempDir('registry');
  const playwrightDir = join(root, 'playwright');
  const revisionDir = join(playwrightDir, REVISION);
  const outside = writeFixtureFile(join(root, 'outside-secret.txt'), Buffer.from('SHOULD-NEVER-BE-ARCHIVED\n'));

  const binary = writeFixtureFile(
    join(revisionDir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
    Buffer.from('fake-headless-shell-binary-'.repeat(64)),
    0o755,
  );
  const icu = writeFixtureFile(join(revisionDir, 'icudtl.dat'), Buffer.from([...Array(512).keys()].map((i) => i % 251)));
  const pak = writeFixtureFile(join(revisionDir, 'locales', 'en-US.pak'), Buffer.from('fixture-pak-'.repeat(16)));
  // registry 里实测会出现的两种链接形态：普通符号链接 + 符号链接目录。
  symlinkSync(outside.path, join(revisionDir, 'link-to-outside'));
  symlinkSync(join(root, 'link-dir-target'), join(revisionDir, 'link-dir'));
  mkdirSync(join(root, 'link-dir-target'), { recursive: true });
  writeFixtureFile(join(root, 'link-dir-target', 'secret.txt'), Buffer.from('LINKED-DIR-SECRET\n'));

  writeFixtureFile(join(playwrightDir, 'ffmpeg-1011', 'ffmpeg-linux'), Buffer.from('ffmpeg-bytes\n'));

  return { root, playwrightDir, revisionDir, sandbox: { binary, icu, pak, outside } };
}

const REGISTRY = makeRegistry();

/* ───────────────────────────── §1 生成侧 ───────────────────────────── */

await check('① revision 从目录名提取 / url 拼接 / zip 的 sha256+sizeBytes', () => {
  const generated = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw' });
  assert.equal(generated.revision, REVISION);
  assert.equal(generated.revisionDir, REGISTRY.revisionDir);

  const manifest = generated.manifest;
  assert.equal(manifest.runtime, 'playwright');
  assert.equal(manifest.revision, REVISION);
  assert.equal(manifest.files.length, 1);

  const entry = manifest.files[0];
  assert.equal(entry.type, 'archive');
  assert.equal(entry.name, `${REVISION}.zip`);
  assert.equal(entry.url, `https://cdn.example.com/pw/${REVISION}.zip`, 'url = <base>/<zipName>');
  assert.equal(entry.sha256, sha256(generated.zipBytes), 'sha256 必须是 zip 的字节哈希（不是目录的）');
  assert.equal(entry.sizeBytes, generated.zipBytes.length);
  assert.equal('target' in entry, false, 'target 缺省 = 归档根落到 revision 目录本身（registry 布局）');

  // 基址带尾斜杠也要归一掉（否则会出现 `//` 的 URL）。
  const slashy = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw///' });
  assert.equal(slashy.manifest.files[0].url, `https://cdn.example.com/pw/${REVISION}.zip`);
});

await check('② contents 逐文件 sha256/sizeBytes 正确、按字节序排序、符号链接不跟随', () => {
  const generated = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw' });
  const contents = generated.manifest.files[0].contents;

  assert.deepEqual(
    contents.map((content) => content.path),
    [
      'chrome-headless-shell-mac-arm64/chrome-headless-shell',
      'icudtl.dat',
      'locales/en-US.pak',
    ],
    '排序必须是字节序（与 locale 无关 ⇒ 确定性）',
  );
  const sources = {
    'chrome-headless-shell-mac-arm64/chrome-headless-shell': REGISTRY.sandbox.binary.path,
    'icudtl.dat': REGISTRY.sandbox.icu.path,
    'locales/en-US.pak': REGISTRY.sandbox.pak.path,
  };
  for (const content of contents) {
    const bytes = readFileSync(sources[content.path]);
    assert.equal(content.sha256, sha256(bytes), `contents sha256 与盘上文件一致：${content.path}`);
    assert.equal(content.sizeBytes, bytes.length, `contents sizeBytes 与盘上文件一致：${content.path}`);
    assert.match(content.sha256, /^[0-9a-f]{64}$/);
  }

  // 符号链接（含符号链接目录）必须被跳过且如实回报——跟随它会把 revision 之外的文件
  // 甚至整机文件打进归档。
  assert.deepEqual(
    generated.skipped.map((item) => `${item.reason}:${item.path}`),
    ['symbolic-link:link-dir', 'symbolic-link:link-to-outside'],
  );
  for (const content of contents) {
    assert.ok(!content.path.includes('secret'), '符号链接目标不得进入清单');
  }
  assert.equal(generated.siblings.join(','), 'ffmpeg-1011', '同级 registry 目标只提示不进清单');
});

await check('③ 确定性：同输入两次生成 ⇒ 清单 JSON 与 zip 字节完全一致', () => {
  const first = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw' });
  const second = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw' });
  assert.equal(gen.formatManifestJson(first.manifest), gen.formatManifestJson(second.manifest));
  assert.ok(first.zipBytes.equals(second.zipBytes), 'store-only + 固定时间戳/权限位 ⇒ zip 逐字节可复现');
  assert.equal(sha256(first.zipBytes), sha256(second.zipBytes));
  // 清单文本本身也必须收敛（否则「构建期产物」每次都会在安装包里产生无意义 diff）。
  assert.equal(
    gen.formatManifestJson(first.manifest),
    `${JSON.stringify(first.manifest, null, 2)}\n`,
  );
});

await check('④ 失败语义：缺目录 / 缺基址 / 无 headless-shell 目录 / 多候选 revision', () => {
  // 缺目录
  assert.throws(
    () => gen.generate({ playwrightDir: join(REGISTRY.root, 'no-such-dir'), baseUrl: 'https://cdn.example.com' }),
    (error) => error instanceof gen.ManifestError && /playwright 目录不存在/.test(error.message),
  );
  // 缺基址（显式空串；不依赖进程 env 是否被外部设置）
  assert.throws(
    () => gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: '' }),
    (error) => error instanceof gen.ManifestError && /缺 CDN 基址/.test(error.message),
  );
  // 非 http(s) 基址
  assert.throws(
    () => gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'file:///tmp/pw' }),
    (error) => error instanceof gen.ManifestError && /只允许 http\/https/.test(error.message),
  );
  // 目录存在但没有 chromium_headless_shell-*
  const ffOnly = tempDir('ff-only');
  writeFixtureFile(join(ffOnly, 'playwright', 'ffmpeg-1011', 'ffmpeg-linux'), Buffer.from('x'));
  assert.throws(
    () => gen.generate({ playwrightDir: join(ffOnly, 'playwright'), baseUrl: 'https://cdn.example.com' }),
    (error) => error instanceof gen.ManifestError && /没有 chromium_headless_shell-/.test(error.message),
  );
  // 两个候选（陈旧产物没清）⇒ 拒绝猜
  const two = tempDir('two-revs');
  const twoPlaywright = join(two, 'playwright');
  for (const revision of [REVISION, 'chromium_headless_shell-1300']) {
    writeFixtureFile(join(twoPlaywright, revision, 'icudtl.dat'), Buffer.from(revision));
  }
  assert.throws(
    () => gen.generate({ playwrightDir: twoPlaywright, baseUrl: 'https://cdn.example.com' }),
    (error) => error instanceof gen.ManifestError && /2 个 chromium_headless_shell-<rev> 候选/.test(error.message),
  );
  // --revision 显式指定时放行（同一个目录另选一个 revision 也能出清单）
  const forced = gen.generate({
    playwrightDir: twoPlaywright,
    baseUrl: 'https://cdn.example.com',
    revision: 'chromium_headless_shell-1300',
  });
  assert.equal(forced.manifest.revision, 'chromium_headless_shell-1300');
  assert.deepEqual(forced.manifest.files[0].contents.map((content) => content.path), ['icudtl.dat']);
});

await check('⑤ --optional 只跳过「基址未配置」；基址已配但目录缺失仍硬失败', () => {
  const outDir = tempDir('optional');
  const outPath = join(outDir, 'resource-out', 'runtime-manifest.json');
  const saved = process.env.ACF_RUNTIME_CDN_BASE;
  const record = () => {
    const stdout = [];
    const stderr = [];
    return {
      io: { out: { write: (chunk) => stdout.push(chunk) }, err: { write: (chunk) => stderr.push(chunk) } },
      text: () => ({ stdout: stdout.join(''), stderr: stderr.join('') }),
    };
  };
  try {
    delete process.env.ACF_RUNTIME_CDN_BASE;
    const skipped = record();
    const code = gen.runCli(['--playwright-dir', REGISTRY.playwrightDir, '--out', outPath, '--optional'], skipped.io);
    assert.equal(code, 0, '--optional + 未配置基址 = 跳过且成功');
    const text = skipped.text();
    assert.match(text.stdout, /SKIP: ACF_RUNTIME_CDN_BASE 未配置/);
    assert.equal(existsSync(outPath), false, '跳过时绝不写清单');

    // 基址已配（走 env）但目录不存在：--optional **不**把这种真错配置吞掉。
    process.env.ACF_RUNTIME_CDN_BASE = 'https://cdn.example.com';
    const failed = record();
    const codeErr = gen.runCli(
      ['--playwright-dir', join(REGISTRY.root, 'missing-dir'), '--out', outPath, '--optional'],
      failed.io,
    );
    assert.equal(codeErr, 1);
    assert.match(failed.text().stderr, /playwright 目录不存在/);
    assert.equal(existsSync(outPath), false);
  } finally {
    if (saved !== undefined) process.env.ACF_RUNTIME_CDN_BASE = saved;
  }
});

await check('⑥ 失败路径不落盘：坏输入 CLI 退出 1 且目标文件不存在（连临时文件都不留）', () => {
  const outDir = tempDir('no-write');
  const outPath = join(outDir, 'runtime-manifest.json');
  const code = gen.runCli(
    ['--playwright-dir', join(REGISTRY.root, 'missing'), '--base-url', 'https://cdn.example.com', '--out', outPath],
    { out: { write: () => {} }, err: { write: () => {} } },
  );
  assert.equal(code, 1);
  assert.equal(existsSync(outPath), false);
  assert.deepEqual(
    readdirSync(outDir).filter((name) => name.includes('runtime-manifest')),
    [],
    '半截清单 / .tmp 残留都不许出现',
  );
});

await check('⑦ 路径安全：相对路径归一与 zip 成员名不带穿越', () => {
  // 单测口径（与 runtime-archive.normalizeArchiveRelativePath 同一组判据）
  assert.equal(gen.safeRelativePath('../escape.txt'), null);
  assert.equal(gen.safeRelativePath('/abs/escape.txt'), null);
  assert.equal(gen.safeRelativePath('C:drive.txt'), null);
  assert.equal(gen.safeRelativePath('a\\..\\escape.txt'), null);
  assert.equal(gen.safeRelativePath('nul\0byte'), null);
  assert.equal(gen.safeRelativePath('con/anything.txt'), null, 'Windows 保留设备名');
  assert.equal(gen.safeRelativePath('a/./b.txt'), 'a/b.txt');
  assert.equal(gen.safeRelativePath(''), null);

  const generated = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com' });
  const names = gen.listZipEntries(generated.zipBytes).map((entry) => entry.name);
  assert.deepEqual(names, generated.manifest.files[0].contents.map((content) => content.path));
  for (const name of names) {
    assert.equal(gen.safeRelativePath(name), name, `zip 成员名必须已经是安全相对路径：${name}`);
    assert.ok(!name.startsWith('/') && !name.includes('..') && !name.includes('\\'));
  }
  // 符号链接目录不被遍历：外部目录里的 secret 不在归档里。
  assert.ok(!names.some((name) => name.includes('link-dir')), '不跟随符号链接目录');
  assert.ok(!names.some((name) => name.includes('secret')));
});

/* ───────────────────────────── §2 消费侧（真解析器 + 真解压器） ───────────────────────────── */

const GENERATED = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw' });
const ENTRY = GENERATED.manifest.files[0];

await check('⑧ 真解析器（parseRuntimeManifest）接受生成的清单，canonical 结果与生成物一致', () => {
  const parsed = downloader.parseRuntimeManifest(JSON.parse(gen.formatManifestJson(GENERATED.manifest)));
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.message);
  const canonical = parsed.manifest;
  assert.equal(canonical.runtime, 'playwright');
  assert.equal(canonical.revision, REVISION);
  assert.equal(canonical.files.length, 1);
  const file = canonical.files[0];
  assert.equal(file.type, 'archive');
  assert.equal(file.name, ENTRY.name);
  assert.equal(file.url, ENTRY.url);
  assert.equal(file.sha256, ENTRY.sha256);
  assert.equal(file.sizeBytes, ENTRY.sizeBytes);
  assert.deepEqual(
    file.contents,
    ENTRY.contents,
    'contents 过解析器后逐条不变（path 已归一、sha256 小写、sizeBytes 保留）',
  );
});

await check('⑨ 真解压器往返：解出的文件与 contents 完全对上，可执行位保留', async () => {
  const target = join(tempDir('extract'), 'unpacked');
  const extraction = await archive.extractZipArchive(GENERATED.zipBytes, { targetDir: target });
  assert.equal(extraction.files.length, ENTRY.contents.length);

  const verdict = archive.verifyExtractedArchive(extraction.files, ENTRY.contents);
  assert.equal(verdict.ok, true, verdict.ok ? '' : verdict.message);
  assert.deepEqual(verdict.extraPaths, [], '清单声明了全部成员 ⇒ 没有「未声明」的多余文件');

  const sources = {
    'chrome-headless-shell-mac-arm64/chrome-headless-shell': REGISTRY.sandbox.binary.path,
    'icudtl.dat': REGISTRY.sandbox.icu.path,
    'locales/en-US.pak': REGISTRY.sandbox.pak.path,
  };
  for (const content of ENTRY.contents) {
    const extractedPath = join(target, ...content.path.split('/'));
    const actual = readFileSync(extractedPath);
    assert.ok(actual.equals(readFileSync(sources[content.path])), `解出的字节与源文件一致：${content.path}`);
    assert.equal(sha256(actual), content.sha256);
  }
  // playwright 要 spawn `chrome-headless-shell`：POSIX 下权限位不落地会 EACCES。
  // Windows NTFS 无 POSIX 可执行位，zip 外部属性里的 mode 在 Windows 解压时不还原
  // （Node 的 chmod 在 Windows 只能切只读位，实测 mode 恒为 0o666），
  // 因此 Windows 只验证「解压无错误 + 逐文件字节/sha256 与 contents 一致」
  // （上方已逐条断言，这里再核对总字节数），不检查 POSIX exec bit。
  if (process.platform !== 'win32') {
    const binaryMode = lstatSync(join(target, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell')).mode;
    assert.ok((binaryMode & 0o111) !== 0, `可执行位必须保留（实际 mode 0o${(binaryMode & 0o777).toString(8)}）`);
  } else {
    const expectedBytes = ENTRY.contents.reduce((sum, content) => sum + content.sizeBytes, 0);
    assert.equal(extraction.totalBytes, expectedBytes, 'Windows 下解压产物字节总量与 contents 一致');
  }
});

await check('⑩ --zip 布局核对：同源 zip 一致；顶层多包一层 / 内容被改 / 缺成员 全部硬失败', () => {
  const zipPath = join(tempDir('zip'), 'upload.zip');
  gen.writeFileAtomic(zipPath, GENERATED.zipBytes);

  const fromZip = gen.generate({
    playwrightDir: REGISTRY.playwrightDir,
    baseUrl: 'https://cdn.example.com/pw',
    zipPath,
  });
  assert.equal(
    gen.formatManifestJson(fromZip.manifest),
    gen.formatManifestJson(GENERATED.manifest),
    '--zip 与现场打包必须给出同一份清单（sha256/sizeBytes 相同）',
  );

  // 顶层多包一层（playwright 官方分发形态）⇒ 成员名对不上，必须报错并指出常见原因。
  const wrapped = gen.buildDeterministicZip([
    { path: `${REVISION}/icudtl.dat`, data: readFileSync(REGISTRY.sandbox.icu.path) },
  ]);
  const wrappedPath = join(tempDir('zip-wrapped'), 'wrapped.zip');
  gen.writeFileAtomic(wrappedPath, wrapped);
  assert.throws(
    () => gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com', zipPath: wrappedPath }),
    (error) => error instanceof gen.ManifestError && /缺少清单声明的/.test(error.message) && /revision 目录/.test(error.message),
  );

  // 目录内容在打包之后被改动 ⇒ 旧 zip 与新 contents 的 CRC/尺寸对不上。
  writeFixtureFile(
    join(REGISTRY.revisionDir, 'icudtl.dat'),
    Buffer.concat([readFileSync(REGISTRY.sandbox.icu.path), Buffer.from('MUTATED')]), // mutation-residue-ok: 该字符串是被验证的变异夹具：篡改 icudtl.dat 以断言 CRC/尺寸校验报错，属被测对象而非残留
  );
  assert.throws(
    () => gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com', zipPath }),
    (error) => error instanceof gen.ManifestError && /CRC32|尺寸与目录文件不符/.test(error.message),
  );
  // 复原，后续用例继续用同一夹具。
  writeFixtureFile(join(REGISTRY.revisionDir, 'icudtl.dat'), REGISTRY.sandbox.icu.bytes);
});

await check('⑪ contents 缺省：生成侧永不产出无 contents 清单；历史清单仍被解析器接受', () => {
  const zipName = `${REVISION}.zip`;
  assert.throws(
    () =>
      gen.buildManifest({
        runtime: 'playwright',
        revision: REVISION,
        zipName,
        baseUrl: 'https://cdn.example.com',
        zipBytes: GENERATED.zipBytes,
        contents: [],
      }),
    (error) => error instanceof gen.ManifestError && /contents 不能为空/.test(error.message),
  );

  // 旧清单（R57 之前的形态：只有 name/url/sha256）必须继续可用——本切片只是**新增**
  // archive 条目，不改读侧兼容性。
  const legacy = downloader.parseRuntimeManifest({
    runtime: 'playwright',
    revision: 'chromium-1148',
    files: [
      {
        name: 'chrome.zip',
        url: 'https://cdn.example.com/chrome.zip',
        sha256: 'a'.repeat(64),
        sizeBytes: 1024,
      },
    ],
  });
  assert.equal(legacy.ok, true, legacy.ok ? '' : legacy.message);
  // 历史 file 条目的 `type` 在 canonical 结果里是**缺省**（undefined），语义即 'file'；
  // 这正是「缺省 = 普通文件」的兼容性契约，不要断言成字面量 'file'。
  assert.equal(legacy.manifest.files[0].type, undefined);
  assert.equal(legacy.manifest.files[0].contents, undefined);
});

await check('⑫ --deflate 形态同样能过真解压器与逐文件校验', async () => {
  const deflated = gen.generate({ playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw', deflate: true });
  // deflate 版本更小（本夹具全是可压缩文本），且与 store 版本不是同一份字节。
  assert.ok(deflated.zipBytes.length < GENERATED.zipBytes.length);
  assert.notEqual(deflated.manifest.files[0].sha256, GENERATED.manifest.files[0].sha256);

  const target = join(tempDir('extract-deflate'), 'unpacked');
  const extraction = await archive.extractZipArchive(deflated.zipBytes, { targetDir: target });
  const verdict = archive.verifyExtractedArchive(extraction.files, deflated.manifest.files[0].contents);
  assert.equal(verdict.ok, true, verdict.ok ? '' : verdict.message);
  assert.deepEqual(verdict.extraPaths, []);
});

await check('⑯ revision ↔ browsers.json：缺省只 WARN，--require-revision-match 升成硬失败', () => {
  const base = { playwrightDir: REGISTRY.playwrightDir, baseUrl: 'https://cdn.example.com/pw' };

  // 一致：browsers.json 的 chromium-headless-shell revision 就是那个目录名。
  const coreMatch = join(tempDir('core-match'), 'playwright-core');
  writeFixtureFile(
    join(coreMatch, 'browsers.json'),
    JSON.stringify({
      browsers: [
        { name: 'chromium-headless-shell', revision: '1255', browserVersion: '125.0' },
        { name: 'chromium', revision: '1200' },
      ],
    }),
  );
  const matched = gen.generate({ ...base, playwrightCoreDir: coreMatch, requireRevisionMatch: true });
  assert.equal(matched.revisionCheck.matched, true);
  assert.deepEqual(matched.revisionCheck.expected, [REVISION], '只取 headless-shell 目标，且 `-` → `_`');

  // 不一致：默认只 WARN（本地实验不被卡住），加 --require-revision-match 变硬失败。
  const coreMismatch = join(tempDir('core-mismatch'), 'playwright-core');
  writeFixtureFile(
    join(coreMismatch, 'browsers.json'),
    JSON.stringify({ browsers: [{ name: 'chromium-headless-shell', revision: '1300' }] }),
  );
  const warned = gen.generate({ ...base, playwrightCoreDir: coreMismatch });
  assert.equal(warned.revisionCheck.matched, false);
  assert.match(warned.revisionCheck.note, /Executable doesn't exist/, '错误文案必须指出真实后果');
  assert.throws(
    () => gen.generate({ ...base, playwrightCoreDir: coreMismatch, requireRevisionMatch: true }),
    (error) => error instanceof gen.ManifestError && /不在随包 playwright-core 期待的/.test(error.message),
  );

  // 没有 browsers.json（没跑过 npm ci 的离线机）：缺省放行 + 如实 NOTE；发布闸模式硬失败。
  const coreMissing = join(tempDir('core-missing'), 'playwright-core');
  const unknown = gen.generate({ ...base, playwrightCoreDir: coreMissing });
  assert.equal(unknown.revisionCheck.matched, null);
  assert.match(unknown.revisionCheck.note, /读不到/);
  const recorded = { out: { write: () => {} }, err: { write: () => {} } };
  assert.equal(
    gen.runCli(
      [
        '--playwright-dir', REGISTRY.playwrightDir,
        '--base-url', 'https://cdn.example.com/pw',
        '--playwright-core-dir', coreMissing,
        '--require-revision-match',
        '--out', join(tempDir('core-missing-out'), 'runtime-manifest.json'),
      ],
      recorded,
    ),
    1,
    '发布闸模式下「无法核对 revision」不能静默放行',
  );
});

/* ───────────────────────────── §3 端到端（真 provisioner + 真 HTTP） ───────────────────────────── */

/** 起一个本机回环 HTTP server 提供 zip；返回 { url, requests(), close() }。 */
async function serveZip(zipBytes) {
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    response.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(zipBytes.length) });
    response.end(zipBytes);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests: () => requests,
    close: () => new Promise((done) => server.close(done)),
  };
}

function provisionerManifest(baseUrl) {
  return {
    runtime: 'playwright',
    revision: REVISION,
    files: [
      {
        ...ENTRY,
        url: `${baseUrl}/${ENTRY.name}`,
      },
    ],
  };
}

await check('⑬-⑭ 端到端：生成清单 → 真 provisioner 下载解压就位；第二次 ensure 不再请求', async () => {
  const server = await serveZip(GENERATED.zipBytes);
  try {
    const userDataDir = tempDir('userdata');
    const manifestPath = join(userDataDir, 'runtime-manifest.json');
    gen.writeFileAtomic(manifestPath, gen.formatManifestJson(provisionerManifest(server.url)));

    const provisioner = new provisioning.RuntimeProvisioner({ userDataDir, manifestPath });
    const first = await provisioner.ensure('playwright', 'manual');
    assert.equal(first.ok, true, first.ok ? '' : `${first.reason}: ${first.message}`);
    assert.equal(server.requests(), 1);

    const readyDir = provisioner.readyDir('playwright');
    assert.equal(readyDir, join(userDataDir, 'runtime', 'playwright', REVISION));
    // PLAYWRIGHT_BROWSERS_PATH 的取值口径（index.ts 的 provisionedBrowsersRoot）= readyDir 的上级。
    assert.equal(resolve(dirname(readyDir)), resolve(userDataDir, 'runtime', 'playwright'));

    for (const content of ENTRY.contents) {
      const filePath = join(readyDir, ...content.path.split('/'));
      assert.ok(existsSync(filePath), `就位文件存在：${content.path}`);
      assert.equal(sha256(readFileSync(filePath)), content.sha256, `就位文件字节与清单一致：${content.path}`);
    }
    // staging 目录（zip + 解压残留）必须清掉。
    const leftovers = readdirSync(join(userDataDir, 'runtime', 'playwright')).filter((name) => name.startsWith('.staging-'));
    assert.deepEqual(leftovers, []);

    // 第二次 ensure：contents 逐文件校验通过 ⇒ 复用，绝不重新下载（否则每次启动 96 MB）。
    const second = await provisioner.ensure('playwright', 'manual');
    assert.equal(second.ok, true);
    assert.equal(server.requests(), 1, 'contents 声明生效时第二次 ensure 不得再发请求');
  } finally {
    await server.close();
  }
});

await check('⑮ 归档内容与 contents 不符 ⇒ integrity 失败，且不产生半成品 revision 目录', async () => {
  // 用「内容被改过」的归档：sha256 与 sizeBytes 都按这份新 zip 算（下载层因此通过），
  // 但 contents 声明的是原始字节 ⇒ 逐文件校验必须拦下（这是清单与 CDN 产物错配时的表现）。
  const sources = {
    'chrome-headless-shell-mac-arm64/chrome-headless-shell': REGISTRY.sandbox.binary.bytes,
    'icudtl.dat': REGISTRY.sandbox.icu.bytes,
    'locales/en-US.pak': REGISTRY.sandbox.pak.bytes,
  };
  const tamperedMembers = [
    ...ENTRY.contents.map((content) => {
      const bytes = sources[content.path];
      const data = content.path === 'icudtl.dat' ? Buffer.concat([bytes, Buffer.from('TAMPER')]) : bytes;
      return { path: content.path, data };
    }),
  ];
  const tamperedZip = gen.buildDeterministicZip(tamperedMembers);
  const server = await serveZip(tamperedZip);
  try {
    const userDataDir = tempDir('userdata-tampered');
    const manifestPath = join(userDataDir, 'runtime-manifest.json');
    const manifest = provisionerManifest(server.url);
    manifest.files[0].sha256 = sha256(tamperedZip);
    manifest.files[0].sizeBytes = tamperedZip.length;
    gen.writeFileAtomic(manifestPath, gen.formatManifestJson(manifest));

    const provisioner = new provisioning.RuntimeProvisioner({ userDataDir, manifestPath });
    const outcome = await provisioner.ensure('playwright', 'manual');
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, 'integrity', `期望 integrity，实际 ${outcome.reason}`);
    assert.match(outcome.message, /逐文件校验不符/);
    assert.equal(
      existsSync(join(userDataDir, 'runtime', 'playwright', REVISION)),
      false,
      '校验未通过时 revision 目录不得出现（staging + 单次换入的语义）',
    );
  } finally {
    await server.close();
  }
});

/* ───────────────────────────── 命令行面 ───────────────────────────── */

await check('CLI：--help 打印用法退出 0；未知参数退出 1；--quiet 成功跑通并写盘', () => {
  const texts = () => {
    const stdout = [];
    const stderr = [];
    return {
      io: { out: { write: (chunk) => stdout.push(chunk) }, err: { write: (chunk) => stderr.push(chunk) } },
      stdout: () => stdout.join(''),
      stderr: () => stderr.join(''),
    };
  };
  const help = texts();
  assert.equal(gen.runCli(['--help'], help.io), 0);
  assert.match(help.stdout(), /--base-url/);
  assert.match(help.stdout(), /--optional/);

  const unknown = texts();
  assert.equal(gen.runCli(['--nope'], unknown.io), 1);
  assert.match(unknown.stderr(), /未知参数/);

  const outPath = join(tempDir('cli'), 'resources', 'runtime-manifest.json');
  const ok = texts();
  assert.equal(
    gen.runCli(
      ['--playwright-dir', REGISTRY.playwrightDir, '--base-url', 'https://cdn.example.com/pw', '--out', outPath, '--quiet'],
      ok.io,
    ),
    0,
  );
  assert.match(ok.stdout(), /\[runtime-manifest\] ok/);
  const written = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.equal(gen.formatManifestJson(written), gen.formatManifestJson(GENERATED.manifest));
});

/* ───────────────────────────── 收口 ───────────────────────────── */

for (const dir of tempDirs) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响判定 */
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length}/${cases} 失败：`);
  for (const failure of failures) console.error(`  - ${failure.name}`);
  process.exit(1);
}
console.log(`\ngen-runtime-manifest selftest: ${cases} 项全部通过`);
