/**
 * Quick-Ask 安全加固与剪贴板大图防 OOM 回归自测（BUG-PLAT-01 [P0] / BUG-PLAT-07 [P1]）。
 *
 * 真模块 + 真实临时文件系统 + 内存 Electron 替身：
 *  1) preload/index.ts `quickAsk.readDroppedFileExcerpt`：严禁回落到原始字符串 / filePath / path，
 *     仅允许真实 OS 拖放 File 经 `webUtils.getPathForFile` 解析出的路径；
 *  2) quick-ask-ipc.ts 敏感文件名（`.npmrc`/`.env`/`.env.*`/`.pypirc`/`.netrc`/`.git-credentials`/
 *     `id_rsa`/`id_ed25519`/`*.pem`/`*.key`）与敏感目录（`.ssh`/`.aws`/`.gnupg`/`.kube`/`.docker`/
 *     Electron `userData`）黑名单 + realpath 符号链接绕过防御；
 *  3) `quickAsk:readDroppedFileExcerpt` IPC handler 调用来源必须严格等于 `getQuickAskWindow()?.webContents`；
 *  4) `readQuickAskClipboardImageData` 在 `toPNG()` 前校验 `getSize()`（>4096 或 >4096*4096 先按比例
 *     `resize` 或拒绝）并按 Base64 4/3 膨胀率预判原始 PNG 上限，避免 5K/8K 大图主线程 OOM 与无意义 Base64 分配。
 *
 * 手动运行：
 *   npx tsc --outDir dist-selftest --rootDir src/main --module node16 \
 *     --moduleResolution node16 --target ES2020 --lib ES2020 --strict \
 *     --esModuleInterop --skipLibCheck --resolveJsonModule --sourceMap false \
 *     src/main/quick-ask-ipc.selftest.ts && node dist-selftest/quick-ask-ipc.selftest.js
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';
import * as ipcSenderGuard from './ipc-sender-guard';
import * as ipcErrorSanitize from './ipc-error-sanitize';
import * as localFileReader from './workbench-local-file-access-reader';
import * as excerptPure from './acf-console/employee-local-file-excerpt-pure';

const DESKTOP_ROOT = path.join(__dirname, '..');

function loadTranspiledTs(filePath: string, mocks: Record<string, unknown>): Record<string, any> {
  const source = fs.readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod: { exports: Record<string, any> } = { exports: {} };
  const customRequire = (id: string): unknown => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id];
    }
    throw new Error(`unexpected require in selftest (${path.basename(filePath)}): ${id}`);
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

function loadPreloadQuickAskBridge(options: {
  getPathForFile?: (file: unknown) => string;
  onInvoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
}): {
  readDroppedFileExcerpt: (input: unknown) => Promise<any>;
} {
  const exposedHolder: { api: Record<string, any> | null } = { api: null };
  const bridgeArgs = loadTranspiledTs(path.join(DESKTOP_ROOT, 'src', 'preload', 'bridge-args.ts'), {});
  const localAppControlView = loadTranspiledTs(
    path.join(DESKTOP_ROOT, 'src', 'preload', 'local-app-control-view.ts'),
    {},
  );
  const switchTabBuffer = loadTranspiledTs(
    path.join(DESKTOP_ROOT, 'src', 'main', 'switch-tab-buffer.ts'),
    {},
  );
  const electronMock: Record<string, unknown> = {
    contextBridge: {
      exposeInMainWorld(key: string, api: Record<string, any>) {
        if (key === 'electronAPI') exposedHolder.api = api;
      },
    },
    ipcRenderer: {
      sendSync: () => null,
      on: () => undefined,
      removeListener: () => undefined,
      invoke: (channel: string, ...args: unknown[]) => options.onInvoke(channel, ...args),
    },
    ...(options.getPathForFile ? { webUtils: { getPathForFile: options.getPathForFile } } : {}),
  };

  loadTranspiledTs(path.join(DESKTOP_ROOT, 'src', 'preload', 'index.ts'), {
    electron: electronMock,
    './bridge-args': bridgeArgs,
    './local-app-control-view': localAppControlView,
    '../main/switch-tab-buffer': switchTabBuffer,
  });

  const exposedApi = exposedHolder.api;
  assert.ok(exposedApi && exposedApi.quickAsk, 'preload 必须暴露 electronAPI.quickAsk');
  return exposedApi.quickAsk;
}

function loadQuickAskIpcModule(options: {
  userDataDir: string;
  getQuickAskWindow: () => any;
}): Record<string, any> {
  const electronMock = {
    app: {
      getPath: (name: string) => (name === 'userData' ? options.userDataDir : os.tmpdir()),
    },
    BrowserWindow: { getAllWindows: () => [] },
    clipboard: { readText: () => '', read: async () => [] },
    ipcMain: { handle() {}, on() {} },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0), getSize: () => ({ width: 0, height: 0 }) }) },
  };

  return loadTranspiledTs(path.join(DESKTOP_ROOT, 'src', 'main', 'quick-ask-ipc.ts'), {
    'node:fs': fs,
    'node:path': path,
    electron: electronMock,
    './ipc-sender-guard': ipcSenderGuard,
    './ipc-error-sanitize': ipcErrorSanitize,
    './logger': { info() {}, warn() {}, error() {} },
    './index': { windowManager: { focusOrOpenStatus() {} } },
    './window-manager': { resolveRendererIndex: () => __filename },
    './quick-ask-window': {
      getQuickAskWindow: () => options.getQuickAskWindow(),
      hideQuickAskWindow() {},
      preloadQuickAskWindow() {},
      toggleQuickAskPin: () => false,
    },
    './workbench-local-file-access-reader': localFileReader,
    './acf-console/employee-local-file-excerpt-pure': excerptPure,
  });
}

async function testPreloadFailClosed(): Promise<void> {
  const invokes: Array<{ channel: string; args: unknown[] }> = [];
  const realDroppedFile = { __osDroppedFile: true, name: 'notes.md' };
  const badNullFile = { __osDroppedFile: true, name: 'null.txt' };
  const tooLongFile = { __osDroppedFile: true, name: 'long.txt' };
  const syntheticFile = { __synthetic: true, name: 'fake.txt' };

  const quickAsk = loadPreloadQuickAskBridge({
    getPathForFile(candidate: unknown): string {
      if (candidate === realDroppedFile) return '/tmp/project/notes.md';
      if (candidate === badNullFile) return '/tmp/project/a\u0000b.txt';
      if (candidate === tooLongFile) return `/${'a'.repeat(5000)}.txt`;
      if (candidate === syntheticFile) return '';
      throw new TypeError('not a native File');
    },
    async onInvoke(channel: string, ...args: unknown[]) {
      invokes.push({ channel, args });
      return { ok: true, data: { name: 'notes.md', text: 'hello excerpt', truncated: false } };
    },
  });

  // 1) 严禁接受原始字符串 / filePath / path 兜底回落
  const attackInputs: unknown[] = [
    '/Users/alice/.npmrc',
    '/etc/passwd',
    { filePath: '/Users/alice/.npmrc' },
    { path: '/Users/alice/.ssh/id_rsa' },
    { filePath: '/tmp/notes.md', path: '/tmp/notes.md' },
    { file: '/Users/alice/.npmrc' },
    { file: { filePath: '/Users/alice/.npmrc' } },
    syntheticFile,
    { file: syntheticFile },
    badNullFile,
    tooLongFile,
    null,
    undefined,
    123,
    ['/tmp/notes.md'],
  ];
  for (const payload of attackInputs) {
    const res = await quickAsk.readDroppedFileExcerpt(payload);
    assert.strictEqual(res.ok, false, `preload 必须 fail-closed 拒绝非真实拖放输入: ${JSON.stringify(payload)}`);
    assert.strictEqual(res.error, 'dropped file path unavailable');
  }
  assert.strictEqual(invokes.length, 0, '非真实 OS File 输入绝不能触发任何 IPC 调用');

  // 2) 无 webUtils.getPathForFile 时同样 fail-closed
  const noWebUtilsBridge = loadPreloadQuickAskBridge({
    async onInvoke(channel: string, ...args: unknown[]) {
      invokes.push({ channel, args });
      return { ok: true, data: { name: 'notes.md', text: 'should not happen', truncated: false } };
    },
  });
  const noWebUtilsRes = await noWebUtilsBridge.readDroppedFileExcerpt({ filePath: '/tmp/notes.md' });
  assert.strictEqual(noWebUtilsRes.ok, false, '缺少 webUtils.getPathForFile 时必须 fail-closed');
  assert.strictEqual(invokes.length, 0);

  // 3) 真实 OS 拖放 File（直接传 File 或 { file } 包装）允许放行
  const okDirect = await quickAsk.readDroppedFileExcerpt(realDroppedFile);
  assert.strictEqual(okDirect.ok, true);
  assert.deepStrictEqual(okDirect.data, { name: 'notes.md', text: 'hello excerpt', truncated: false });
  assert.strictEqual(invokes.length, 1);
  assert.strictEqual(invokes[0].channel, 'quickAsk:readDroppedFileExcerpt');
  assert.deepStrictEqual(invokes[0].args, [{ filePath: '/tmp/project/notes.md' }]);

  const okWrapped = await quickAsk.readDroppedFileExcerpt({ file: realDroppedFile });
  assert.strictEqual(okWrapped.ok, true);
  assert.strictEqual(invokes.length, 2);
}

async function testSensitiveDenylistAndSenderGuard(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-quick-ask-sec-'));
  const userDataDir = path.join(tmpRoot, 'electron-userdata');
  const siblingUserDataDir = path.join(tmpRoot, 'electron-userdata-other');
  const workDir = path.join(tmpRoot, 'work');
  const homeDir = path.join(tmpRoot, 'home');

  let currentQuickAskWin: any = null;
  const mod = loadQuickAskIpcModule({
    userDataDir,
    getQuickAskWindow: () => currentQuickAskWin,
  });

  try {
    // 准备真实文件与目录结构
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(path.join(userDataDir, 'logs'), { recursive: true });
    fs.mkdirSync(siblingUserDataDir, { recursive: true });
    for (const dirName of ['.ssh', '.aws', '.gnupg', '.kube', '.docker']) {
      fs.mkdirSync(path.join(homeDir, dirName), { recursive: true });
    }

    const safeNotePath = path.join(workDir, 'notes.md');
    fs.writeFileSync(safeNotePath, '# Safe Notes\nHello Quick Ask!\n', 'utf8');
    const siblingNotePath = path.join(siblingUserDataDir, 'notes.txt');
    fs.writeFileSync(siblingNotePath, 'sibling directory text\n', 'utf8');

    // A) 敏感文件名黑名单（含 .npmrc 移除白名单）
    const sensitiveNames = [
      '.npmrc',
      '.NPMRC',
      '.npmrc.local',
      'project.npmrc',
      '.npmrc.',
      '.env',
      '.env.local',
      '.env.production',
      '.env.json',
      '.env.yaml',
      '.env.txt',
      '.env.example',
      '.pypirc',
      '.netrc',
      '_netrc',
      '.git-credentials',
      'id_rsa',
      'id_rsa.pub',
      'id_rsa.txt',
      'id_ed25519',
      'id_ed25519.txt',
      'server.pem',
      'private.key',
      'CERT.PEM',
      'TLS.KEY',
    ];
    for (const name of sensitiveNames) {
      assert.strictEqual(
        mod.isAllowedQuickAskTextFileName(name),
        false,
        `isAllowedQuickAskTextFileName 必须拒绝敏感文件名: ${name}`,
      );
      assert.strictEqual(
        mod.isSensitiveQuickAskFileName(name),
        true,
        `isSensitiveQuickAskFileName 必须识别敏感文件名: ${name}`,
      );
    }

    for (const allowedName of ['notes.md', 'index.ts', 'package.json', 'README', 'Makefile', '.gitignore', 'env.ts', 'key-helper.ts']) {
      assert.strictEqual(
        mod.isAllowedQuickAskTextFileName(allowedName),
        true,
        `合法文本文件名不应被误伤: ${allowedName}`,
      );
    }

    // 在磁盘真实写入敏感文件，确认 readQuickAskDroppedFileExcerpt 全部拒绝
    for (const name of [
      '.npmrc',
      '.env',
      '.env.local',
      '.env.json',
      '.pypirc',
      '.netrc',
      '.git-credentials',
      'id_rsa',
      'id_ed25519',
      'server.pem',
      'private.key',
    ]) {
      const target = path.join(workDir, name);
      fs.writeFileSync(target, 'SECRET_TOKEN=top-secret\n', 'utf8');
      const res = await mod.readQuickAskDroppedFileExcerpt({ filePath: target });
      assert.strictEqual(res.ok, false, `敏感文件 ${name} 必须被拒绝读取`);
    }

    // B) 敏感目录黑名单（即使文件扩展名属于 .txt/.ini/.conf/.yaml/.json 白名单）
    const sensitiveDirFiles = [
      path.join(homeDir, '.ssh', 'config.txt'),
      path.join(homeDir, '.aws', 'credentials.ini'),
      path.join(homeDir, '.gnupg', 'gpg.conf'),
      path.join(homeDir, '.kube', 'config.yaml'),
      path.join(homeDir, '.docker', 'config.json'),
      path.join(userDataDir, 'config.json'),
      path.join(userDataDir, 'logs', 'main.log'),
    ];
    for (const target of sensitiveDirFiles) {
      fs.writeFileSync(target, '{"secret":"should-not-leak"}\n', 'utf8');
      const res = await mod.readQuickAskDroppedFileExcerpt({ filePath: target });
      assert.strictEqual(res.ok, false, `敏感目录文件必须被拒绝: ${target}`);
    }

    // C) 符号链接祖先目录与符号链接文件绕过防御
    const dockerLinkDir = path.join(tmpRoot, 'innocent-docker-link');
    const userDataLinkDir = path.join(tmpRoot, 'innocent-userdata-link');
    const npmrcFileLink = path.join(workDir, 'innocent-alias.txt');
    fs.symlinkSync(path.join(homeDir, '.docker'), dockerLinkDir);
    fs.symlinkSync(userDataDir, userDataLinkDir);
    fs.symlinkSync(path.join(workDir, '.npmrc'), npmrcFileLink);

    const viaDockerLink = await mod.readQuickAskDroppedFileExcerpt({
      filePath: path.join(dockerLinkDir, 'config.json'),
    });
    assert.strictEqual(viaDockerLink.ok, false, '符号链接指向 .docker 目录时必须被 realpath 拦下');

    const viaUserDataLink = await mod.readQuickAskDroppedFileExcerpt({
      filePath: path.join(userDataLinkDir, 'config.json'),
    });
    assert.strictEqual(viaUserDataLink.ok, false, '符号链接指向 Electron userData 时必须被 realpath 拦下');

    const viaFileLink = await mod.readQuickAskDroppedFileExcerpt({ filePath: npmrcFileLink });
    assert.strictEqual(viaFileLink.ok, false, '符号链接指向 .npmrc 时必须被拒绝');

    // D) 正常文本文件 & userData 兄弟前缀目录仍可正常读取
    // Windows 无 POSIX O_NOFOLLOW | O_NONBLOCK，supportsSecureEmployeeFileReads()
    // 为 false ⇒ readQuickAskDroppedFileExcerpt 按安全设计 fail-closed（全量拒绝）。
    // 在支持安全读取的平台断言「合法文件可读」，在不支持的平台断言 fail-closed，
    // 避免 Windows 打包前置 test:main 因平台能力差异必红。
    if (!localFileReader.supportsSecureEmployeeFileReads()) {
      const deniedSafe = await mod.readQuickAskDroppedFileExcerpt({ filePath: safeNotePath });
      assert.strictEqual(deniedSafe.ok, false, '缺少 O_NOFOLLOW/O_NONBLOCK 的平台必须 fail-closed');
      const deniedSibling = await mod.readQuickAskDroppedFileExcerpt({ filePath: siblingNotePath });
      assert.strictEqual(deniedSibling.ok, false, '缺少安全读取能力的平台必须 fail-closed');
    } else {
      const okSafe = await mod.readQuickAskDroppedFileExcerpt({ filePath: safeNotePath });
      assert.strictEqual(okSafe.ok, true, '合法文本文件应正常摘录');
      assert.strictEqual(okSafe.data.name, 'notes.md');
      assert.ok(okSafe.data.text.includes('Hello Quick Ask!'));

      const okSibling = await mod.readQuickAskDroppedFileExcerpt({ filePath: siblingNotePath });
      assert.strictEqual(okSibling.ok, true, '非 userData 子目录的同前缀目录不应被误伤');
    }

    // E) IPC handler 调用来源校验：仅允许 getQuickAskWindow()?.webContents
    const handlers = new Map<string, (event: any, ...args: any[]) => any>();
    const fakeIpc = {
      handle(channel: string, listener: (event: any, ...args: any[]) => any) {
        handlers.set(channel, listener);
      },
      on() {},
    };
    mod.registerQuickAskIpc(fakeIpc, { preload: () => undefined });
    const droppedHandler = handlers.get(mod.QUICK_ASK_READ_DROPPED_FILE_EXCERPT_CHANNEL);
    assert.ok(droppedHandler, '必须注册 quickAsk:readDroppedFileExcerpt handler');

    const quickAskWebContents = { id: 101 };
    const mainWindowWebContents = { id: 202 };

    // 1. 不存在 Quick-Ask 窗口实例时 fail-closed（防止 undefined === undefined 绕过及主窗趁未开窗调用）
    currentQuickAskWin = null;
    const resNoWinMissingSender = await droppedHandler({}, { filePath: safeNotePath });
    assert.strictEqual(resNoWinMissingSender.ok, false, 'Quick-Ask 窗口不存在且无 sender 时必须拒绝');
    const resNoWinMainSender = await droppedHandler({ sender: mainWindowWebContents }, { filePath: safeNotePath });
    assert.strictEqual(resNoWinMainSender.ok, false, 'Quick-Ask 窗口不存在时主窗口调用必须拒绝');

    // 2. Quick-Ask 窗口存在，非 Quick-Ask webContents 调用必须拒绝
    currentQuickAskWin = { webContents: quickAskWebContents, isDestroyed: () => false };
    const resWrongSender = await droppedHandler({ sender: mainWindowWebContents }, { filePath: safeNotePath });
    assert.strictEqual(resWrongSender.ok, false, '非 Quick-Ask 窗口的 sender 必须被拒绝');

    // 3. Quick-Ask 窗口已销毁时拒绝
    currentQuickAskWin = { webContents: quickAskWebContents, isDestroyed: () => true };
    const resDestroyedWin = await droppedHandler({ sender: quickAskWebContents }, { filePath: safeNotePath });
    assert.strictEqual(resDestroyedWin.ok, false, '已销毁 Quick-Ask 窗口必须被拒绝');

    // 4. 真实 Quick-Ask webContents 调用允许读取合法文件，仍拦截敏感文件
    // 无 O_NOFOLLOW/O_NONBLOCK 的平台（Windows）全量 fail-closed，故只在此断言
    // 「发送者校验通过进入了读取流程」而非成功读出正文；POSIX 保持完整放行断言。
    currentQuickAskWin = { webContents: quickAskWebContents, isDestroyed: () => false };
    const resAllowedSender = await droppedHandler({ sender: quickAskWebContents }, { filePath: safeNotePath });
    if (!localFileReader.supportsSecureEmployeeFileReads()) {
      assert.strictEqual(resAllowedSender.ok, false, '缺少安全读取能力的平台必须 fail-closed');
      assert.ok(
        String(resAllowedSender.error).includes('secure local file reading is unavailable'),
        'fail-closed 原因必须是平台不支持安全读取，而非 sender 校验误拒',
      );
    } else {
      assert.strictEqual(resAllowedSender.ok, true, 'Quick-Ask 窗口自身调用合法文件必须放行');
      assert.strictEqual(resAllowedSender.data.name, 'notes.md');
    }

    const resAllowedSenderSensitive = await droppedHandler(
      { sender: quickAskWebContents },
      { filePath: path.join(workDir, '.npmrc') },
    );
    assert.strictEqual(resAllowedSenderSensitive.ok, false, '即便来自 Quick-Ask 窗口也必须拒绝 .npmrc');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function testClipboardImageOomGuard(): void {
  const mod = loadQuickAskIpcModule({
    userDataDir: os.tmpdir(),
    getQuickAskWindow: () => null,
  });

  // 1) 空图返回 null
  assert.deepStrictEqual(mod.readQuickAskClipboardImageData(null), { ok: true, data: null });
  assert.deepStrictEqual(
    mod.readQuickAskClipboardImageData({
      isEmpty: () => true,
      getSize: () => ({ width: 0, height: 0 }),
      toPNG: () => {
        throw new Error('empty image must not call toPNG');
      },
    }),
    { ok: true, data: null },
  );

  // 2) 正常尺寸图片：getSize() 必须在 toPNG() 之前调用
  const callOrder: string[] = [];
  const normalPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const normalRes = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => {
      callOrder.push('getSize');
      return { width: 1280, height: 720 };
    },
    toPNG: () => {
      callOrder.push('toPNG');
      return normalPng;
    },
  });
  assert.strictEqual(normalRes.ok, true);
  assert.deepStrictEqual(callOrder, ['getSize', 'toPNG'], '必须先读 getSize 再调用 toPNG');
  assert.strictEqual(normalRes.data.width, 1280);
  assert.strictEqual(normalRes.data.height, 720);
  assert.strictEqual(normalRes.data.bytes, normalPng.byteLength);

  // 3) 5K 大图（5120x2880）带 resize：不得对原图调 toPNG()，必须按比例降采样到 4096x2304 后编码
  let resizeArgs: { width?: number; height?: number; quality?: string } | null = null;
  const smallResizedPng = Buffer.from('resized-5k-png');
  const res5k = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => ({ width: 5120, height: 2880 }),
    toPNG: () => {
      throw new Error('5K oversized image must NEVER call raw toPNG() before resize');
    },
    resize: (opts: { width?: number; height?: number; quality?: string }) => {
      resizeArgs = opts;
      return {
        isEmpty: () => false,
        getSize: () => ({ width: opts.width ?? 0, height: opts.height ?? 0 }),
        toPNG: () => smallResizedPng,
      };
    },
  });
  assert.strictEqual(res5k.ok, true, '5K 图降采样后应成功编码');
  assert.deepStrictEqual(resizeArgs, { width: 4096, height: 2304, quality: 'good' });
  assert.strictEqual(res5k.data.width, 4096);
  assert.strictEqual(res5k.data.height, 2304);

  // 4) 8K 大图（7680x4320）带 resize：同样不得对原图调 toPNG()，按比例降采样到 4096x2304
  let resize8kArgs: { width?: number; height?: number; quality?: string } | null = null;
  const res8k = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => ({ width: 7680, height: 4320 }),
    toPNG: () => {
      throw new Error('8K oversized image must NEVER call raw toPNG() before resize');
    },
    resize: (opts: { width?: number; height?: number; quality?: string }) => {
      resize8kArgs = opts;
      return {
        isEmpty: () => false,
        getSize: () => ({ width: opts.width ?? 0, height: opts.height ?? 0 }),
        toPNG: () => smallResizedPng,
      };
    },
  });
  assert.strictEqual(res8k.ok, true);
  assert.deepStrictEqual(resize8kArgs, { width: 4096, height: 2304, quality: 'good' });

  // 5) 8K 大图无 resize 能力（或 resize 后仍超限）：直接拒绝且绝不调用 toPNG()
  const resNoResize = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => ({ width: 7680, height: 4320 }),
    toPNG: () => {
      throw new Error('oversized image without resize must NOT call toPNG()');
    },
  });
  assert.strictEqual(resNoResize.ok, false, '超限大图无 resize 能力时必须拒绝');

  const resBrokenResize = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => ({ width: 7680, height: 4320 }),
    toPNG: () => {
      throw new Error('must NOT call raw toPNG()');
    },
    resize: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 5000, height: 3000 }),
      toPNG: () => {
        throw new Error('still-oversized resized image must NOT call toPNG()');
      },
    }),
  });
  assert.strictEqual(resBrokenResize.ok, false, 'resize 后仍超限必须拒绝且不调用 toPNG');

  // 6) 非法非有限尺寸直接拒绝且不调用 toPNG()
  const resInfinite = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => ({ width: Number.POSITIVE_INFINITY, height: 100 }),
    toPNG: () => {
      throw new Error('non-finite size must NOT call toPNG()');
    },
  });
  assert.strictEqual(resInfinite.ok, false);

  // 7) Base64 4/3 膨胀率预判：raw > Math.floor((limit - 22) * 3 / 4) 时直接拒绝，绝不调用 png.toString('base64')
  const limit = mod.QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES;
  const maxRawBytes = Math.floor(((limit - 22) * 3) / 4);
  const overRawPng = Buffer.alloc(maxRawBytes + 1, 0x41);
  let toStringCalled = false;
  const origToString = overRawPng.toString.bind(overRawPng);
  (overRawPng as unknown as { toString: (...args: any[]) => string }).toString = (...args: any[]) => {
    toStringCalled = true;
    return origToString(...args);
  };
  const resOverRaw = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => ({ width: 1920, height: 1080 }),
    toPNG: () => overRawPng,
  });
  assert.strictEqual(resOverRaw.ok, false, '原始 PNG 超过 Base64 预判上限时必须拒绝');
  assert.strictEqual(toStringCalled, false, '超过 maxRawBytes 时绝不得分配大 Base64 字符串');

  // 8) 刚好落在上限内（maxRawBytes - 1 = 1572846 -> 22 + 2097128 = 2097150 <= 2097152）正常通过
  const fitRawPng = Buffer.alloc(maxRawBytes - 1, 0x42);
  const resFitRaw = mod.readQuickAskClipboardImageData({
    isEmpty: () => false,
    getSize: () => ({ width: 1920, height: 1080 }),
    toPNG: () => fitRawPng,
  });
  assert.strictEqual(resFitRaw.ok, true, '在 Base64 预判上限内的 PNG 应放行');
  assert.ok(Buffer.byteLength(resFitRaw.data.dataUrl, 'utf8') <= limit);
}

async function testPreloadEnvelopesAndColdOpenBuffer(): Promise<void> {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const exposedHolder: { api: Record<string, any> | null } = { api: null };
  const bridgeArgs = loadTranspiledTs(path.join(DESKTOP_ROOT, 'src', 'preload', 'bridge-args.ts'), {});
  const localAppControlView = loadTranspiledTs(
    path.join(DESKTOP_ROOT, 'src', 'preload', 'local-app-control-view.ts'),
    {},
  );
  const switchTabBuffer = loadTranspiledTs(
    path.join(DESKTOP_ROOT, 'src', 'main', 'switch-tab-buffer.ts'),
    {},
  );
  let invokeHandler: (channel: string, ...args: unknown[]) => Promise<unknown> = async () => ({
    ok: false,
    error: 'unmocked',
  });
  const electronMock: Record<string, unknown> = {
    contextBridge: {
      exposeInMainWorld(key: string, api: Record<string, any>) {
        if (key === 'electronAPI') exposedHolder.api = api;
      },
    },
    ipcRenderer: {
      sendSync: () => null,
      on: (channel: string, fn: (...args: unknown[]) => void) => {
        const list = listeners.get(channel) ?? [];
        list.push(fn);
        listeners.set(channel, list);
      },
      removeListener: (channel: string, fn: (...args: unknown[]) => void) => {
        const list = listeners.get(channel) ?? [];
        listeners.set(channel, list.filter((item) => item !== fn));
      },
      invoke: (channel: string, ...args: unknown[]) => invokeHandler(channel, ...args),
    },
  };
  loadTranspiledTs(path.join(DESKTOP_ROOT, 'src', 'preload', 'index.ts'), {
    electron: electronMock,
    './bridge-args': bridgeArgs,
    './local-app-control-view': localAppControlView,
    '../main/switch-tab-buffer': switchTabBuffer,
  });
  const api = exposedHolder.api!;
  assert.ok(api, 'preload must expose electronAPI');

  // 1) quick-ask:expand 早到缓冲：在 onExpand 订阅前推送的事件不得丢失
  const earlyPayload = { target: 'local', prompt: 'cold open prompt' };
  for (const fn of listeners.get('quick-ask:expand') ?? []) {
    fn({}, earlyPayload);
  }
  const received: unknown[] = [];
  const unsub = api.quickAsk.onExpand((payload: unknown) => received.push(payload));
  assert.deepStrictEqual(received, [earlyPayload], 'quickAsk.onExpand 必须补投早到缓冲的冷启动载荷');
  unsub();

  // 2) getWorkspaceGitDiff 单层包络（不再双层 { ok: true, data: { ok: true, data } }）
  invokeHandler = async (channel) => {
    assert.strictEqual(channel, 'localAgent:getWorkspaceGitDiff');
    return { ok: true, data: { path: 'src/a.ts', diff: '@@ -1 +1 @@\n-a\n+b\n', truncated: false, totalLines: 3 } };
  };
  const diffRes = await api.getWorkspaceGitDiff({ sessionId: 's1', path: 'src/a.ts' });
  assert.deepStrictEqual(diffRes, {
    ok: true,
    data: { path: 'src/a.ts', diff: '@@ -1 +1 @@\n-a\n+b\n', totalLines: 3 },
  });

  // 3) revertFile 失败提取 data.reason 且外层 ok 必须为 false（绝不伪装 ok:true）
  invokeHandler = async () => ({ ok: true, data: { ok: false, reason: 'changed_since_diff' } });
  const revertFail = await api.revertFile({ sessionId: 's1', seq: 2 });
  assert.strictEqual(revertFail.ok, false);
  assert.strictEqual(revertFail.error, 'changed_since_diff');
  assert.strictEqual(revertFail.reason, 'changed_since_diff');

  invokeHandler = async () => ({ ok: true, data: { ok: true } });
  const revertOk = await api.revertFile({ sessionId: 's1', seq: 2 });
  assert.strictEqual(revertOk.ok, true);

  // 4) createTerminalSession / writeTerminal 单层包络
  invokeHandler = async () => ({ ok: true, data: { ok: false, error: 'too_many_sessions' } });
  const termFail = await api.createTerminalSession({ sessionId: 's1', workspaceRoot: '/ws' });
  assert.strictEqual(termFail.ok, false);
  assert.strictEqual(termFail.error, 'too_many_sessions');

  invokeHandler = async () => ({ ok: true, data: { ok: true, sessionId: 's1' } });
  const termOk = await api.createTerminalSession({ sessionId: 's1', workspaceRoot: '/ws' });
  assert.deepStrictEqual(termOk, { ok: true, sessionId: 's1' });

  invokeHandler = async () => ({ ok: true, data: { written: false } });
  const writeFail = await api.writeTerminal('s1', 'ls\n');
  assert.strictEqual(writeFail.ok, false);
  assert.ok(typeof writeFail.error === 'string' && writeFail.error.length > 0);
}

async function testColdOpenExpandDelivery(): Promise<void> {
  const { EventEmitter } = await import('node:events');
  const { pathToFileURL } = await import('node:url');
  const rendererFile = path.join(DESKTOP_ROOT, 'dist', 'renderer', 'index.html');
  const sent: Array<{ channel: string; payload: unknown }> = [];
  let loadedUrl = '';
  let loading = true;
  const wc = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: () => loadedUrl,
    isLoading: () => loading,
    send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
  });
  const statusWin = { isDestroyed: () => false, webContents: wc };
  const handlers = new Map<string, (event: any, ...args: any[]) => any>();
  const mod = loadTranspiledTs(path.join(DESKTOP_ROOT, 'src', 'main', 'quick-ask-ipc.ts'), {
    'node:fs': fs,
    'node:path': path,
    electron: {
      app: { getPath: () => os.tmpdir() },
      BrowserWindow: { getAllWindows: () => [statusWin] },
      clipboard: { readText: () => '', read: async () => [] },
      ipcMain: { handle() {}, on() {} },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }) },
    },
    './ipc-sender-guard': ipcSenderGuard,
    './ipc-error-sanitize': ipcErrorSanitize,
    './logger': { info() {}, warn() {}, error() {} },
    './index': {
      windowManager: {
        focusOrOpenStatus() {},
        getStatusWindow: () => statusWin,
      },
    },
    './window-manager': { resolveRendererIndex: () => rendererFile },
    './quick-ask-window': {
      getQuickAskWindow: () => null,
      hideQuickAskWindow() {},
      preloadQuickAskWindow() {},
      toggleQuickAskPin: () => false,
    },
    './workbench-local-file-access-reader': localFileReader,
    './acf-console/employee-local-file-excerpt-pure': excerptPure,
  });
  mod.registerQuickAskIpc(
    { handle: (ch: string, fn: any) => handlers.set(ch, fn), on: () => undefined },
    { preload: () => undefined },
  );
  const expandHandler = handlers.get(mod.QUICK_ASK_EXPAND_CHANNEL);
  assert.ok(expandHandler, 'must register quickAsk:expand handler');
  const res = expandHandler({}, { target: 'local', prompt: 'hello cold open' });
  assert.deepStrictEqual(res, { ok: true, data: { delivered: true } }, '冷启动主窗 URL 为空时不得拒投');
  assert.strictEqual(sent.length, 0, 'did-finish-load 之前暂缓投递');

  loadedUrl = `${pathToFileURL(rendererFile).href}#workbench`;
  loading = false;
  wc.emit('did-finish-load');
  assert.strictEqual(sent.length, 1, 'did-finish-load 后必须投递 quick-ask:expand');
  assert.strictEqual(sent[0].channel, 'quick-ask:expand');
  assert.deepStrictEqual(sent[0].payload, { target: 'local', prompt: 'hello cold open' });
}

async function main(): Promise<void> {
  await testPreloadFailClosed();
  await testSensitiveDenylistAndSenderGuard();
  testClipboardImageOomGuard();
  await testPreloadEnvelopesAndColdOpenBuffer();
  await testColdOpenExpandDelivery();
  console.log('quick-ask-ipc selftest: all assertions passed (BUG-PLAT-01 + BUG-PLAT-07 + P0/P1 fixes)');
}

void main().catch((err) => {
  console.error('quick-ask-ipc selftest failed:', err);
  process.exit(1);
});
