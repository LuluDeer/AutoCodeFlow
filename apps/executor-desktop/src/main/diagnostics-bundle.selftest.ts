/**
 * C12：脱敏诊断包导出的行为闸（纯函数 + 真临时目录）。
 *
 * 断言口径：
 *   §1 固定条目清单：恰好 3 个、名字逐位等于常量清单；多一个/改名 ⇒ 拒绝。
 *   §2 逐值脱敏：构造含 token / 密码 / Bearer / JWT / 绝对路径 / URL 查询串的
 *      health 行、日志与配置 → 三个条目的整串输出都不含原串（打序列化结果，
 *      不逐字段挑着断言）。
 *   §3 zip：writeDiagnosticsZip 的产物能被既有 extractZipArchive 解开，
 *      条目数恰好 3、解出字节与 entries 逐字一致。
 *   §4 编排：成功只写用户选定路径（返回仅 basename + bytes）；取消不落盘；
 *      失败（写/rename 抛错）清理临时文件。
 *   §5 不递归工作区：工作目录里有诱饵文件也不会进包（条目恒为固定 3 个）。
 *   §6 边界：日志 500 行 / 单行 2000 字 / 字节预算；畸形输入不抛。
 *   §7 源码锚点：channel 字面量、注册函数签名、新模块无网络调用。
 *
 * Run via: node dist-selftest/diagnostics-bundle.selftest.js
 * （tsconfig.selftest.json 已 include 本文件与 diagnostics-bundle.ts）
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DIAGNOSTICS_BUNDLE_ENTRY_NAMES,
  DIAGNOSTICS_LOG_LINE_MAX_CHARS,
  DIAGNOSTICS_LOG_MAX_BYTES,
  DIAGNOSTICS_LOG_MAX_LINES,
  buildDiagnosticsBundle,
  diagnosticsBundleFileName,
  exportDiagnosticsBundle,
  redactDiagnosticText,
  writeDiagnosticsZip,
  type DiagnosticsBundleEntry,
  type DiagnosticsBundleInput,
  type DiagnosticsRuntimeSummary,
} from './diagnostics-bundle';
import { buildHealthPanel, type HealthPanelReport } from './health-panel';
import { extractZipArchive } from './runtime-archive';

const FIXED_NAMES = [...DIAGNOSTICS_BUNDLE_ENTRY_NAMES];

const SECRET_TOKEN = 'sk-live-SUPER_SECRET_TOKEN_1234567890';
const SECRET_PASSWORD = 'hunter2-password-9876543210';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
const ABS_PATH = '/Users/alice/private/project/secret.txt';
const WORK_DIR = '/Users/alice/private/project/work';
const WIN_PATH = 'C:\\Users\\alice\\AppData\\Roaming\\acf\\tasks';
const QUERY_URL = 'https://admin.example.com/api/health?token=QUERY_SECRET_abcdef&x=1';
const PROVIDER_URL = 'https://user:pass@provider.example/v1?api_key=QUERY_SECRET_abcdef';
const ENVELOPE = 'enc:ss:ENVELOPE_SECRET_abcdef';

interface Fixture {
  panel: ReturnType<typeof buildHealthPanel>;
  runtime: DiagnosticsRuntimeSummary;
  logs: string[];
  config: Record<string, unknown>;
  knownSecrets: string[];
}

function makeFixture(): Fixture {
  const report: HealthPanelReport = {
    sections: {
      runtime: {
        appVersion: '1.12.4',
        electronVersion: '45.7.0',
        nodeVersion: '24.0.0',
        platform: 'darwin',
        arch: 'arm64',
      },
      health: {
        executorStatus: 'online',
        executorRunning: true,
        localHealthLive: true,
        adminRegistration: 'registered',
        heartbeatStatus: 'ok',
        executorPort: 8002,
      },
      workDir: {
        path: WORK_DIR,
        exists: true,
        writable: false,
        probeError: `EACCES: permission denied, access '${ABS_PATH}'`,
        freeBytes: 100,
        totalBytes: 1000,
        freeHuman: '100 B',
      },
    },
  };
  const pythonEnv = {
    uvPath: '/Users/alice/.local/bin/uv',
    uvSource: 'config' as const,
    uvFromSystemEnv: false,
    poolEntries: ['cpython-3.12.1'],
    poolReadable: true,
  };
  const panel = buildHealthPanel(report, pythonEnv, {
    ok: false,
    message: `连接失败 ${QUERY_URL} token=${SECRET_TOKEN}`,
  });

  const logs = [
    `2026-12-25 INFO started token=${SECRET_TOKEN}`,
    `Authorization: Bearer ${SECRET_TOKEN}`,
    `jwt=${JWT}`,
    `fetch ${QUERY_URL}`,
    `reading ${ABS_PATH}`,
    `win path ${WIN_PATH}`,
    `file:///Users/alice/private/file.txt`,
    `password=${SECRET_PASSWORD}`,
    `apiKey: "${SECRET_PASSWORD}"`,
    `accessEnc=${ENVELOPE}`,
    `refreshEnc: ${ENVELOPE}`,
    '2026-12-25 INFO normal line',
  ];

  const config: Record<string, unknown> = {
    configured: true,
    executorToken: ENVELOPE,
    adminApiUrl: QUERY_URL,
    workDir: ABS_PATH,
    uvPath: '/Users/alice/.local/bin/uv',
    executorName: 'workstation-1',
    localAgentProviders: [
      {
        id: 'p1',
        baseUrl: PROVIDER_URL,
        apiKey: SECRET_TOKEN,
        apiKeyEnc: ENVELOPE,
        model: 'm',
        enabled: true,
      },
    ],
    acfConsoleSession: { accessEnc: ENVELOPE },
    personalNode: { machineTokenEnc: ENVELOPE },
    recentWorkspaces: [ABS_PATH],
    password: SECRET_PASSWORD,
  };

  return { panel, runtime: report.sections.runtime!, logs, config, knownSecrets: [SECRET_TOKEN, SECRET_PASSWORD] };
}

function listDir(dir: string): string[] {
  return fs.readdirSync(dir).sort();
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响断言结论 */
  }
}

async function testFixedEntriesAndRedaction(): Promise<void> {
  const fixture = makeFixture();
  const bundle = buildDiagnosticsBundle({
    now: new Date('2026-12-25T10:00:00.000Z'),
    health: fixture.panel,
    runtime: fixture.runtime,
    logs: fixture.logs,
    config: fixture.config,
    knownSecrets: fixture.knownSecrets,
  });

  // §1 固定条目清单
  assert.deepStrictEqual(
    bundle.entries.map((entry) => entry.name),
    FIXED_NAMES,
    '固定条目清单必须逐位等于 health.json / logs.txt / config.json',
  );
  assert.strictEqual(bundle.entries.length, 3, '条目数必须恰好 3');

  // §2 逐值脱敏：打整串输出，任何原串出现都是失败
  const forbidden = [
    SECRET_TOKEN,
    SECRET_PASSWORD,
    JWT,
    ABS_PATH,
    WORK_DIR,
    WIN_PATH,
    QUERY_URL,
    'QUERY_SECRET_abcdef',
    ENVELOPE,
    'user:pass',
    '/Users/alice',
    'C:\\Users\\alice',
  ];
  for (const entry of bundle.entries) {
    for (const needle of forbidden) {
      assert.ok(
        !entry.content.includes(needle),
        `条目 ${entry.name} 泄漏原串：${needle.slice(0, 48)}`,
      );
    }
  }

  const healthEntry = bundle.entries[0];
  const logsEntry = bundle.entries[1];
  const configEntry = bundle.entries[2];

  // health.json：行/摘要投影在，且路径/查询串被抹掉
  const healthDoc = JSON.parse(healthEntry.content) as {
    format: string;
    networkProbes: string;
    health: { rows: unknown[]; summary: { overall: string } };
    runtime: DiagnosticsRuntimeSummary;
  };
  assert.strictEqual(healthDoc.format, 'acf-diagnostics-bundle/1');
  assert.strictEqual(healthDoc.networkProbes, 'skipped');
  assert.strictEqual(healthDoc.health.rows.length, fixture.panel.rows.length);
  assert.deepStrictEqual(healthDoc.health.summary, fixture.panel.summary);
  assert.strictEqual(healthDoc.runtime.appVersion, '1.12.4');
  assert.ok(healthEntry.content.includes('[path]'), 'health.json 的绝对路径必须替换为 [path]');
  assert.ok(healthEntry.content.includes('?[redacted]'), 'health.json 的 URL 查询串必须被替换');

  // logs.txt：既有脱敏形态（Bearer / JWT / 路径 / 查询串）
  assert.ok(logsEntry.content.includes('Bearer ***'), 'logs.txt 的 Bearer 必须脱敏');
  assert.ok(logsEntry.content.includes('<token>'), 'logs.txt 的 JWT 必须脱敏');
  assert.ok(logsEntry.content.includes('[path]'), 'logs.txt 的绝对路径必须脱敏');
  assert.ok(logsEntry.content.includes('?[redacted]'), 'logs.txt 的 URL 查询串必须脱敏');
  assert.ok(!logsEntry.content.includes('?token='), '查询串参数名/值不得残留');
  assert.ok(logsEntry.content.includes('INFO normal line'), '正常日志行必须保留');

  // config.json：projectConfigForRead 的掩码投影 + 二次路径/查询脱敏
  const configDoc = JSON.parse(configEntry.content) as Record<string, unknown>;
  assert.strictEqual(configDoc.executorToken, '******', 'executorToken 必须掩码');
  assert.strictEqual(configDoc.workDir, '[path]', 'config.workDir 绝对路径必须替换');
  assert.strictEqual(configDoc.uvPath, '[path]', 'config.uvPath 绝对路径必须替换');
  assert.ok(
    typeof configDoc.adminApiUrl === 'string' && configDoc.adminApiUrl.endsWith('?[redacted]'),
    'config.adminApiUrl 查询串必须替换',
  );
  assert.ok(!('acfConsoleSession' in configDoc), '用户视图键不得进 config.json');
  assert.ok(!('personalNode' in configDoc), '设备绑定键不得进 config.json');
  assert.ok(!('recentWorkspaces' in configDoc), '最近工作区绝对路径键不得进 config.json');
  assert.ok(!('password' in configDoc), '未知凭据键不得进 config.json');
  const providers = configDoc.localAgentProviders as Array<Record<string, unknown>>;
  assert.strictEqual(providers.length, 1);
  assert.strictEqual(providers[0].apiKeyEnc, '******', 'provider 密钥必须掩码');
  assert.ok(!('apiKey' in providers[0]), 'provider 明文 apiKey 字段必须剔除');
  assert.ok(
    !String(providers[0].baseUrl).includes('user:pass'),
    'provider baseUrl 的 userinfo 不得出现',
  );

  // §6 纯函数确定性 + 畸形输入不抛
  const again = buildDiagnosticsBundle({
    now: new Date('2026-12-25T10:00:00.000Z'),
    health: fixture.panel,
    runtime: fixture.runtime,
    logs: fixture.logs,
    config: fixture.config,
    knownSecrets: fixture.knownSecrets,
  });
  assert.deepStrictEqual(again, bundle, '同一输入必须得到同一输出（无时钟/环境依赖）');
  const empty = buildDiagnosticsBundle({});
  assert.deepStrictEqual(empty.entries.map((entry) => entry.name), FIXED_NAMES);
  assert.doesNotThrow(() => JSON.parse(empty.entries[0].content));
  assert.doesNotThrow(() => JSON.parse(empty.entries[2].content));

  // §6 日志窗口：只留最后 500 行，顺序不变
  const many = Array.from({ length: 650 }, (_, i) => `line-${i}`);
  const windowed = buildDiagnosticsBundle({ logs: many });
  const keptLines = windowed.entries[1].content.split('\n').filter((line) => line.length > 0);
  assert.strictEqual(keptLines.length, DIAGNOSTICS_LOG_MAX_LINES, 'logs.txt 只留最后 500 行');
  assert.strictEqual(keptLines[0], 'line-150');
  assert.strictEqual(keptLines[keptLines.length - 1], 'line-649');

  // §6 单行上限 + 字节预算
  const huge = buildDiagnosticsBundle({ logs: ['x'.repeat(10_000)] });
  const hugeLine = huge.entries[1].content.split('\n')[0];
  assert.strictEqual(hugeLine.length, DIAGNOSTICS_LOG_LINE_MAX_CHARS, '单行必须截到 2000 字');
  const chunky = Array.from({ length: 500 }, (_, i) => `${i}:${'汉'.repeat(1990)}`);
  const budgeted = buildDiagnosticsBundle({ logs: chunky });
  assert.ok(
    Buffer.byteLength(budgeted.entries[1].content, 'utf8') <= DIAGNOSTICS_LOG_MAX_BYTES,
    'logs.txt 必须守住 512KB 字节预算',
  );
  assert.ok(
    budgeted.entries[1].content.includes('499:'),
    '字节预算裁剪必须从最旧的行开始（最新一行保留）',
  );

  // §6 极端超大配置：config.json 走 512KB 字节闸 → 退化为有界键名摘要（不带值）
  const bulkyProvider = {
    id: 'p',
    baseUrl: 'https://x.example',
    model: 'm',
    enabled: true,
    models: Array.from({ length: 30 }, (_, i) => `${i}_${'m'.repeat(3000)}`),
  };
  const bulky = buildDiagnosticsBundle({
    config: {
      localAgentProviders: Array.from({ length: 100 }, (_, i) => ({ ...bulkyProvider, id: `p${i}` })),
    },
  });
  const bulkyDoc = JSON.parse(bulky.entries[2].content) as { truncated?: boolean; keys?: string[] };
  assert.strictEqual(bulkyDoc.truncated, true, '超大配置必须走有界摘要降级');
  assert.ok(
    Array.isArray(bulkyDoc.keys) && bulkyDoc.keys.includes('localAgentProviders'),
    '降级摘要只带键名清单',
  );
  assert.ok(!bulky.entries[2].content.includes('mmmmmmmmmmmmmmmmmmmm'), '降级摘要不得带配置值');

  // 直接驱动脱敏器（口径本体）
  assert.strictEqual(redactDiagnosticText(`Bearer ${SECRET_TOKEN}`), 'Bearer ***');
  assert.strictEqual(redactDiagnosticText(JWT), '<token>');
  assert.strictEqual(redactDiagnosticText('password=abcdef123456'), 'password=******');
  assert.ok(!redactDiagnosticText(QUERY_URL).includes('QUERY_SECRET_abcdef'));
  assert.strictEqual(redactDiagnosticText(ABS_PATH), '[path]');
}

async function testZipRoundTrip(): Promise<void> {
  const fixture = makeFixture();
  const bundle = buildDiagnosticsBundle({
    now: new Date('2026-12-25T10:00:00.000Z'),
    health: fixture.panel,
    runtime: fixture.runtime,
    logs: fixture.logs,
    config: fixture.config,
    knownSecrets: fixture.knownSecrets,
  });
  const zip = writeDiagnosticsZip(bundle.entries, new Date('2026-12-25T10:00:00.000Z'));
  assert.strictEqual(zip.subarray(0, 4).toString('hex'), '504b0304', 'zip 必须是 PK\\x03\\x04 开头');

  // 固定条目闸：多一个 / 改名都拒绝
  assert.throws(
    () => writeDiagnosticsZip([...bundle.entries, { name: 'extra.txt', content: 'x' } as unknown as DiagnosticsBundleEntry]),
    /恰好 3 个/,
  );
  assert.throws(
    () =>
      writeDiagnosticsZip([
        { ...bundle.entries[0], name: 'workspace.txt' as never },
        bundle.entries[1],
        bundle.entries[2],
      ]),
    /第 1 项/,
  );

  const outDir = makeTempDir('acf-diag-bundle-extract-');
  try {
    const extraction = await extractZipArchive(zip, { targetDir: outDir });
    assert.strictEqual(extraction.entries, 3, 'zip 条目数必须恰好 3');
    assert.strictEqual(extraction.files.length, 3, '解出的文件必须恰好 3 个');
    assert.deepStrictEqual(
      extraction.files.map((file) => file.path).sort(),
      [...FIXED_NAMES].sort(),
      '解出的文件名必须等于固定条目清单',
    );
    for (const entry of bundle.entries) {
      const extracted = fs.readFileSync(path.join(outDir, ...entry.name.split('/')), 'utf8');
      assert.strictEqual(extracted, entry.content, `解出内容必须与 ${entry.name} 逐字一致`);
    }
    const totalBytes = bundle.entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.content, 'utf8'), 0);
    assert.strictEqual(extraction.totalBytes, totalBytes, '解出总字节必须等于条目字节之和');
  } finally {
    removeDir(outDir);
  }
}

async function testExportOrchestration(): Promise<void> {
  const fixture = makeFixture();
  const now = new Date(2026, 11, 25, 10, 30, 0);
  const expected = buildDiagnosticsBundle({
    now,
    health: fixture.panel,
    runtime: fixture.runtime,
    logs: fixture.logs,
    config: fixture.config,
    knownSecrets: fixture.knownSecrets,
  });

  // ① 成功：只写用户选定路径，返回只有 basename + bytes（没有绝对路径）
  const root = makeTempDir('acf-diag-bundle-export-');
  try {
    const target = path.join(root, 'chosen-name.zip');
    let dialogOptions: { defaultPath?: string; filters?: Array<{ extensions: string[] }> } = {};
    const result = await exportDiagnosticsBundle({
      now: () => now,
      collectHealth: () => ({ panel: fixture.panel, runtime: fixture.runtime }),
      collectLogs: () => fixture.logs,
      collectConfig: () => fixture.config,
      collectKnownSecrets: () => fixture.knownSecrets,
      showSaveDialog: async (options) => {
        dialogOptions = options;
        return { canceled: false, filePath: target };
      },
      downloadsDir: root,
      nonce: () => 'selftest-nonce',
    });
    assert.strictEqual(result.saved, true);
    assert.strictEqual(result.fileName, 'chosen-name.zip', '只回 basename，不回绝对路径');
    assert.strictEqual(result.bytes, fs.statSync(target).size, 'bytes 必须是实际落盘字节数');
    assert.deepStrictEqual(Object.keys(result).sort(), ['bytes', 'fileName', 'saved']);
    assert.ok(!JSON.stringify(result).includes(root), '返回载荷不得含绝对路径');
    assert.strictEqual(
      dialogOptions.defaultPath,
      path.join(root, diagnosticsBundleFileName(now)),
      '默认文件名必须是 acf-diagnostics-时间戳.zip',
    );
    assert.deepStrictEqual(dialogOptions.filters?.[0]?.extensions, ['zip']);
    assert.deepStrictEqual(listDir(root), ['chosen-name.zip'], '临时文件必须已 rename 掉（不留 .tmp）');

    const outDir = path.join(root, 'extract');
    const extraction = await extractZipArchive(fs.readFileSync(target), { targetDir: outDir });
    assert.strictEqual(extraction.entries, 3);
    for (const entry of expected.entries) {
      assert.strictEqual(
        fs.readFileSync(path.join(outDir, entry.name), 'utf8'),
        entry.content,
        `导出的 ${entry.name} 必须与纯函数输出一致`,
      );
    }
  } finally {
    removeDir(root);
  }

  // ② 取消：一个字节都不落盘
  const cancelRoot = makeTempDir('acf-diag-bundle-cancel-');
  try {
    let dialogCalls = 0;
    const result = await exportDiagnosticsBundle({
      now: () => now,
      collectHealth: () => ({ panel: fixture.panel, runtime: fixture.runtime }),
      collectLogs: () => fixture.logs,
      collectConfig: () => fixture.config,
      showSaveDialog: async () => {
        dialogCalls += 1;
        return { canceled: true };
      },
      downloadsDir: cancelRoot,
    });
    assert.deepStrictEqual(result, { saved: false }, '取消必须返回 {saved:false}');
    assert.strictEqual(dialogCalls, 1);
    assert.deepStrictEqual(listDir(cancelRoot), [], '取消不得落盘任何文件');
  } finally {
    removeDir(cancelRoot);
  }

  // ③ 失败清理：rename 抛错 ⇒ 临时文件必须被删掉
  const failRoot = makeTempDir('acf-diag-bundle-fail-');
  try {
    await assert.rejects(
      exportDiagnosticsBundle({
        now: () => now,
        collectHealth: () => ({ panel: fixture.panel, runtime: fixture.runtime }),
        collectLogs: () => fixture.logs,
        collectConfig: () => fixture.config,
        showSaveDialog: async () => ({ canceled: false, filePath: path.join(failRoot, 'fail.zip') }),
        downloadsDir: failRoot,
        nonce: () => 'fail-nonce',
        renameFile: async () => {
          throw new Error('simulated rename failure');
        },
      }),
      /simulated rename failure/,
    );
    assert.deepStrictEqual(listDir(failRoot), [], '失败后临时文件必须清理干净');
  } finally {
    removeDir(failRoot);
  }

  // ④ 失败清理：writeFile 抛错 ⇒ 目录同样干净
  const writeFailRoot = makeTempDir('acf-diag-bundle-writefail-');
  try {
    await assert.rejects(
      exportDiagnosticsBundle({
        now: () => now,
        collectHealth: () => ({ panel: fixture.panel, runtime: fixture.runtime }),
        collectLogs: () => fixture.logs,
        collectConfig: () => fixture.config,
        showSaveDialog: async () => ({ canceled: false, filePath: path.join(writeFailRoot, 'w.zip') }),
        downloadsDir: writeFailRoot,
        writeFile: async () => {
          throw new Error('simulated disk full');
        },
      }),
      /simulated disk full/,
    );
    assert.deepStrictEqual(listDir(writeFailRoot), [], '写失败后不得残留文件');
  } finally {
    removeDir(writeFailRoot);
  }

  // ⑤ 文件名（本地时区）格式
  assert.strictEqual(
    diagnosticsBundleFileName(new Date(2026, 0, 2, 3, 4, 5)),
    'acf-diagnostics-20260102-030405.zip',
  );
}

async function testNoWorkspaceRecursion(): Promise<void> {
  // 工作目录里放一个「诱饵」用户文件：诊断包只能有固定 3 个条目，不能把它带进来。
  const workspace = makeTempDir('acf-diag-bundle-workspace-');
  try {
    const decoy = 'WORKSPACE_FILE_CONTENT_SHOULD_NOT_LEAK_12345';
    fs.writeFileSync(path.join(workspace, 'USER_SECRET_FILE.txt'), decoy, 'utf8');
    fs.mkdirSync(path.join(workspace, 'nested'));
    fs.writeFileSync(path.join(workspace, 'nested', 'another.txt'), decoy, 'utf8');

    const fixture = makeFixture();
    const input: DiagnosticsBundleInput = {
      now: new Date('2026-12-25T10:00:00.000Z'),
      health: fixture.panel,
      runtime: fixture.runtime,
      logs: fixture.logs,
      config: { ...fixture.config, workDir: workspace },
      knownSecrets: fixture.knownSecrets,
    };
    const bundle = buildDiagnosticsBundle(input);
    assert.strictEqual(bundle.entries.length, 3, '条目数恒为 3（不递归工作区）');
    assert.deepStrictEqual(bundle.entries.map((entry) => entry.name), FIXED_NAMES);
    for (const entry of bundle.entries) {
      assert.ok(!entry.content.includes(decoy), `不得夹带工作区文件内容：${entry.name}`);
      assert.ok(!entry.content.includes('USER_SECRET_FILE.txt'), `不得夹带工作区文件名：${entry.name}`);
    }
    const zip = writeDiagnosticsZip(bundle.entries);
    assert.strictEqual(zip.readUInt16LE(zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) + 10), 3);
  } finally {
    removeDir(workspace);
  }
}

function testSourceAnchors(): void {
  const mainDir = path.join(__dirname, '..', 'src', 'main');
  const ipcSource = fs.readFileSync(path.join(mainDir, 'diagnostics-ipc.ts'), 'utf8');
  assert.ok(
    ipcSource.includes("'acfConsole:diagnosticsExportBundle'"),
    'IPC channel 必须是字面量 acfConsole:diagnosticsExportBundle',
  );
  assert.ok(
    /export function registerDiagnosticsBundleIpcHandlers\(\s*acfIpc:\s*GuardedIpcMain\s*\):\s*void/.test(ipcSource),
    '必须导出 registerDiagnosticsBundleIpcHandlers(acfIpc: GuardedIpcMain): void',
  );
  assert.ok(
    ipcSource.includes('acfIpc.handle(DIAGNOSTICS_BUNDLE_CHANNEL'),
    'handler 必须注册在传入的 GuardedIpcMain 上',
  );
  // 不上传、不发网络请求：两个新模块都不得 import 网络模块或调用 fetch。
  for (const file of ['diagnostics-bundle.ts', 'diagnostics-ipc.ts']) {
    const source = fs.readFileSync(path.join(mainDir, file), 'utf8');
    assert.ok(
      !/from\s+['"](?:node:)?(?:http|https|http2|net|tls|dgram)['"]/.test(source),
      `${file} 不得 import 网络模块`,
    );
    assert.ok(!/\bfetch\s*\(/.test(source), `${file} 不得调用 fetch`);
    assert.ok(!/\bXMLHttpRequest\b/.test(source), `${file} 不得使用 XMLHttpRequest`);
  }
}

async function main(): Promise<void> {
  await testFixedEntriesAndRedaction();
  await testZipRoundTrip();
  await testExportOrchestration();
  await testNoWorkspaceRecursion();
  testSourceAnchors();
  console.log(
    '[selftest] diagnostics-bundle: OK（固定 3 条目 / 逐值脱敏 / extractZipArchive roundtrip / 取消不落盘 / 失败清临时 / 不递归工作区）',
  );
}

main().catch((err) => {
  console.error('diagnostics-bundle.selftest FAILED:', err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
