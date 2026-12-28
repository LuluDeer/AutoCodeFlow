/**
 * employee-local-directory-access.selftest.ts — Wave 24 / C6 目录级本地授权自检。
 *
 * 无 electron / 无真网 / 无 DOM：真接线（dialog/powerMonitor/BrowserWindow）不在本
 * 文件覆盖范围（用源码护栏钉住关键接线），这里用**真临时目录** + **假 fetch**
 * 驱动可裸 Node 运行的纯逻辑与完整 handler 流程：
 *   ① 字面量 channel、限额常量、源码护栏；
 *   ② 扩展名白名单（大小写不敏感 / 拒绝路径片段 / 拒绝无扩展名）；
 *   ③ 顶层枚举：排序、扩展名过滤、符号链接/目录/空文件/子目录跳过、不递归；
 *   ④ 读取：二进制（NUL / 非法 UTF-8）跳过、每文件 64 KiB 前缀与截断标记、
 *      15360 字节（UTF-8）总预算与截断标记、20 文件上限与省略标记；
 *   ⑤ 确认摘要名（目录名 + N 个文本文件，约 M KiB）不含完整路径；
 *   ⑥ 换包防护：size/mtime/ino 变化、符号链接替换、目录替换 → read 返回 null；
 *   ⑦ 无合格文件 → capture null（pick 的 unsupported 来源）；
 *   ⑧ scope=directory 票据创建（POST 路径 + body）与编排复用；
 *   ⑨ 完整 handler 流程（bind → pick → confirm → decision → read → answer），
 *      批准前不读正文、拒绝不读、取消/unsupported 不确认、answer.text ≤ 15360 字节。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-local-directory-access.selftest.js
 */
import assert from 'node:assert/strict';
import { constants as fsConstants, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { TextDecoder } from 'node:util';
import {
  EMPLOYEE_DIRECTORY_FILE_MAX_BYTES,
  EMPLOYEE_DIRECTORY_FILE_TRUNCATION_MARKER,
  EMPLOYEE_DIRECTORY_MAX_FILES,
  EMPLOYEE_DIRECTORY_TEXT_EXTENSIONS,
  EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES,
  EMPLOYEE_DIRECTORY_TEXT_MAX_CHARS,
  EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER,
  EMPLOYEE_LOCAL_DIRECTORY_ASK_CHANNEL,
  aggregateEmployeeDirectoryText,
  captureSelectedEmployeeDirectory,
  createEmployeeLocalDirectoryTicket,
  employeeDirectoryOmittedMarker,
  formatEmployeeDirectorySummary,
  inspectEmployeeDirectory,
  isEmployeeDirectoryTextName,
  readEmployeeDirectoryText,
  runEmployeeLocalDirectoryAsk,
  type EmployeeDirectoryInspection,
  type EmployeeLocalDirectoryRequest,
} from './employee-local-directory-access-pure';
import {
  EMPLOYEE_LOCAL_FILE_ERRORS,
  EMPLOYEE_LOCAL_FILE_SESSIONS_PATH,
  type EmployeeLocalFileAskResponse,
} from './employee-local-file-access-pure';
import {
  createEmployeeFileAccessHandler,
  type EmployeeFileAccessRequest,
  type EmployeeFileAccessResult,
} from '../workbench-local-file-access';
import { supportsSecureEmployeeFileReads } from '../workbench-local-file-access-reader';

const PKG_ROOT = resolve(__dirname, '..', '..');
const SESSION_ID = 'bc310d07-0953-4d12-8abe-46366820d81b';
const REQUEST_ID = '3be212e8-7a29-4b68-9478-a29d8125195d';
const NODE_ID = 'adb27c51-2c77-4e09-a759-8fcc88dabb99';
const BASE_URL = 'https://workbench.example.test/acf';

let cases = 0;
const tempDirs: string[] = [];

function ok(name: string) {
  cases += 1;
  console.log(`ok - ${name}`);
}

async function makeTempDir(prefix = 'acf-employee-dir-test-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

async function cleanup() {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
}

// ① 常量 / channel / 源码护栏 ------------------------------------------------

function verifyConstantsAndSourceGuards() {
  assert.equal(EMPLOYEE_LOCAL_DIRECTORY_ASK_CHANNEL, 'acfConsole:employeeLocalDirectoryAsk');
  assert.deepEqual([...EMPLOYEE_DIRECTORY_TEXT_EXTENSIONS], [
    '.txt', '.md', '.log', '.json', '.csv', '.yaml', '.yml', '.xml', '.ini', '.conf', '.toml',
  ]);
  assert.equal(EMPLOYEE_DIRECTORY_MAX_FILES, 20);
  assert.equal(EMPLOYEE_DIRECTORY_FILE_MAX_BYTES, 64 * 1024);
  assert.equal(EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES, 15_360);
  assert.equal(EMPLOYEE_DIRECTORY_TEXT_MAX_CHARS, 16_000);

  const pureSource = readFileSync(
    join(PKG_ROOT, 'src/main/acf-console/employee-local-directory-access-pure.ts'),
    'utf8',
  );
  assert.ok(pureSource.includes(`'${EMPLOYEE_LOCAL_DIRECTORY_ASK_CHANNEL}'`), 'channel 必须是字面量');
  assert.ok(pureSource.includes("scope: 'directory'"), '目录票据 body 必须带 scope=directory');
  assert.ok(!/from ['"]electron['"]/.test(pureSource), '纯模块不得 import electron');
  assert.ok(!pureSource.includes('console.'), '纯模块不得静默打印');

  const wiringSource = readFileSync(
    join(PKG_ROOT, 'src/main/acf-console/employee-local-directory-access.ts'),
    'utf8',
  );
  assert.ok(wiringSource.includes('EMPLOYEE_LOCAL_DIRECTORY_ASK_CHANNEL'), '必须用纯模块导出的 channel');
  assert.ok(
    wiringSource.includes('const branch = createEmployeeFileAccessHandler()'),
    '必须是独立 handler 实例（与单文件/工作台隔离）',
  );
  assert.ok(wiringSource.includes('showOpenDialog'), '原生目录选择器');
  assert.ok(
    wiringSource.includes("properties: ['openDirectory', 'noResolveAliases']"),
    '必须是 openDirectory + noResolveAliases',
  );
  assert.ok(wiringSource.includes('picked.filePaths.length !== 1'), '只接受 1 个目录');
  assert.ok(wiringSource.includes('showMessageBox'), '原生确认框');
  assert.ok(wiringSource.includes('powerMonitor'), '锁屏/休眠必须失效在途请求');
  assert.ok(wiringSource.includes('evaluateEmployeeFileAccessCurrent'), 'isCurrent 复用单文件同强度判据');
  assert.ok(wiringSource.includes('getActiveContext'), '登录上下文同一性校验');
  assert.ok(wiringSource.includes('getPersonalNodeManager'), '个人节点在线/绑定校验');
  assert.ok(wiringSource.includes('employeeFileAccessBaseUrl'), 'baseUrl 走同一口径');
  assert.ok(wiringSource.includes('允许并提问'), '确认框按钮（允许并提问）');
  assert.ok(wiringSource.includes('拒绝'), '确认框按钮（拒绝）');
  assert.ok(wiringSource.includes('中台配置的模型'), '确认框须说明会发送给中台配置的模型');
  assert.ok(!wiringSource.includes('console.'), '接线不写日志（路径/正文/凭据不进日志面）');
  assert.ok(!wiringSource.includes('log.warn'), '接线不写日志（同上）');
  assert.ok(!/\bwriteFile\b/.test(wiringSource), '接线不得落盘任何内容');
  assert.ok(!wiringSource.includes('localStorage'), '原生侧不存储');
  ok('常量/channel/源码护栏：openDirectory+noResolveAliases、独立 handler、同强度 isCurrent、无日志无落盘');
}

// ② 扩展名白名单 ------------------------------------------------------------

function verifyExtensionAllowlist() {
  for (const name of [
    'notes.txt', 'README.MD', 'app.log', 'a.json', 'a.csv', 'a.yaml', 'a.yml',
    'a.xml', 'a.ini', 'a.conf', 'a.toml', 'x.TxT', 'x.YML', '.hidden.md',
  ]) {
    assert.equal(isEmployeeDirectoryTextName(name), true, `应允许：${name}`);
  }
  for (const name of [
    'a.ts', 'a.sqlite', 'a.txt.exe', 'a', 'a.', '.txt', '.', '..', 'a.txt/', '../a.txt',
    'a\\b.txt', 'a.txt ', '', 7, null, undefined,
  ]) {
    assert.equal(isEmployeeDirectoryTextName(name), false, `应拒绝：${String(name)}`);
  }
  ok('扩展名白名单：11 种文本扩展名、大小写不敏感、拒绝路径片段/无扩展名/未知扩展名');
}

// ③ 顶层枚举 ----------------------------------------------------------------

async function verifyTopLevelEnumeration(): Promise<void> {
  const dir = await makeTempDir();
  await writeFile(join(dir, 'B.md'), 'B content');
  await writeFile(join(dir, 'a.TXT'), 'A content');
  await writeFile(join(dir, 'c.json'), '{"c":1}');
  await writeFile(join(dir, 'skip.ts'), 'not allowed');
  await writeFile(join(dir, 'noext'), 'no extension');
  await writeFile(join(dir, 'empty.txt'), '');
  await writeFile(join(dir, 'binary.txt'), Buffer.from([0x61, 0x00, 0x62]));
  await writeFile(join(dir, 'badutf8.txt'), Buffer.from([0x61, 0xc3, 0x28]));
  await mkdir(join(dir, 'sub'));
  await writeFile(join(dir, 'sub', 'nested.txt'), 'nested text');
  await mkdir(join(dir, 'folder.txt'));
  await symlink(join(dir, 'a.TXT'), join(dir, 'link.txt'));

  const inspection = await inspectEmployeeDirectory(dir);
  assert.ok(inspection);
  assert.equal(inspection.directoryPath, dir);
  assert.equal(inspection.directoryName, basename(dir));
  assert.deepEqual(
    inspection.candidates.map((candidate) => candidate.name),
    ['B.md', 'a.TXT', 'badutf8.txt', 'binary.txt', 'c.json'],
    '只应保留顶层普通文件，按文件名 code-unit 升序；符号链接/目录/空文件/子目录被排除',
  );
  assert.equal(inspection.omittedCount, 0);
  assert.ok(inspection.candidates.every((candidate) => candidate.stats.size > 0n));

  if (!supportsSecureEmployeeFileReads()) {
    assert.equal(await captureSelectedEmployeeDirectory(dir), null);
    ok('顶层枚举（本平台不支持安全只读 → capture 必须 null）');
    return;
  }

  const captured = await captureSelectedEmployeeDirectory(dir, 'zh');
  assert.ok(captured, 'capture 应成功');
  const expectedKib = Math.max(1, Math.ceil(inspection.totalBytes / 1024));
  assert.equal(captured.name, `${basename(dir)}（5 个文本文件，约 ${expectedKib} KiB）`);
  assert.ok(!captured.name.includes(dir), '摘要名不得含完整路径');
  assert.ok(!captured.name.includes('/'), '摘要名不得含路径分隔符');
  const en = await captureSelectedEmployeeDirectory(dir, 'en');
  assert.ok(en);
  assert.equal(en.name, `${basename(dir)} (5 text files, ~${expectedKib} KiB)`);

  const text = await captured.read(signal());
  assert.equal(text, [
    '### B.md', 'B content', '',
    '### a.TXT', 'A content', '',
    '### c.json', '{"c":1}',
  ].join('\n'));
  assert.ok(!text.includes('binary'), 'NUL 文件必须跳过');
  assert.ok(!text.includes('badutf8'), '非法 UTF-8 文件必须跳过');
  assert.ok(!text.includes('nested'), '不得递归子目录');
  assert.ok(!text.includes('link.txt'), '符号链接必须跳过');
  assert.ok(!text.includes('skip.ts'));
  ok('顶层枚举：排序/扩展名过滤/子目录不递归/符号链接与目录跳过/空文件排除/二进制读取时跳过');
}

// ④ 预算 / 截断 / 20 文件上限 ------------------------------------------------

async function verifyFileLimitAndOmitted(): Promise<void> {
  const dir = await makeTempDir();
  for (let i = 0; i < 25; i += 1) {
    await writeFile(join(dir, `f${String(i).padStart(2, '0')}.txt`), `content-${i}`);
  }
  const inspection = await inspectEmployeeDirectory(dir);
  assert.ok(inspection);
  assert.equal(inspection.candidates.length, EMPLOYEE_DIRECTORY_MAX_FILES);
  assert.equal(inspection.omittedCount, 5);
  assert.equal(inspection.candidates[0].name, 'f00.txt');
  assert.equal(inspection.candidates[19].name, 'f19.txt');
  assert.ok(!inspection.candidates.some((candidate) => candidate.name === 'f20.txt'));

  if (!supportsSecureEmployeeFileReads()) return;
  const captured = await captureSelectedEmployeeDirectory(dir);
  assert.ok(captured);
  assert.ok(captured.name.includes('20 个文本文件，约'), 'N 应为入选的 20 个');
  assert.ok(captured.name.includes('另有 5 个未包含'), '摘要应提示被省略的数量');
  const text = await captured.read(signal());
  assert.ok(text);
  assert.ok(text.includes('### f00.txt\ncontent-0'));
  assert.ok(text.includes('### f19.txt\ncontent-19'));
  assert.ok(!text.includes('f20.txt'), '第 21 个起不得纳入');
  assert.ok(text.includes(employeeDirectoryOmittedMarker(5)), '聚合文本应带省略标记');
  assert.ok(text.includes('另有 5 个合格文本文件未包含'));
  assert.ok(Buffer.byteLength(text, 'utf8') <= EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES);
  ok('20 文件上限：按文件名取前 20、omittedCount=5、摘要/聚合均带省略提示');
}

async function verifyBudgetAndTruncation(): Promise<void> {
  const dir = await makeTempDir();
  await writeFile(join(dir, '01.txt'), 'a'.repeat(9_000));
  await writeFile(join(dir, '02.txt'), 'b'.repeat(9_000));
  await writeFile(join(dir, '03.txt'), 'c');
  const inspection = await inspectEmployeeDirectory(dir);
  assert.ok(inspection);
  if (!supportsSecureEmployeeFileReads()) return;
  const text = await readEmployeeDirectoryText(inspection, signal());
  assert.ok(text);
  assert.equal(Buffer.byteLength(text, 'utf8'), EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES, '总预算必须被严格截到 15360 字节');
  assert.ok(text.startsWith('### 01.txt\na'));
  assert.ok(text.includes('\n\n### 02.txt\n'));
  assert.ok(text.endsWith(EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER), '必须带明确的总截断标记');
  assert.ok(!text.includes('### 03.txt'), '总预算耗尽后不得再纳入后续文件');

  // 直接驱动聚合：恰好等于预算不加标记；超 1 字符就截断并加标记。
  const one = aggregateEmployeeDirectoryText([{ name: 'a.txt', text: 'x'.repeat(100) }]);
  assert.ok(one.startsWith('### a.txt\n'));
  const oneBytes = Buffer.byteLength(one, 'utf8');
  assert.equal(aggregateEmployeeDirectoryText([{ name: 'a.txt', text: 'x'.repeat(100) }], 0, oneBytes), one);
  const over = aggregateEmployeeDirectoryText([{ name: 'a.txt', text: 'x'.repeat(100) }], 0, oneBytes - 1);
  assert.ok(Buffer.byteLength(over, 'utf8') <= oneBytes - 1);
  assert.ok(over.endsWith(EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER));
  assert.ok(aggregateEmployeeDirectoryText([{ name: 'a.txt', text: 'x' }], 3).includes(employeeDirectoryOmittedMarker(3)));

  // 代理对不被切成半个（预算截断处）。
  const emoji = aggregateEmployeeDirectoryText([{ name: 'e.txt', text: '😀'.repeat(50) }], 0, 100);
  assert.ok(Buffer.byteLength(emoji, 'utf8') <= 100);
  const prefix = emoji.slice(0, emoji.length - EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER.length);
  assert.ok(!/[\uD800-\uDBFF]$/.test(prefix), '不得以孤立高代理结尾');

  // 中文多字节反证：6000 个汉字 = 18000 字节 > 15360 → 必被截断到 ≤15360 字节，
  // 且按码点切分后仍是合法 UTF-8（无 U+FFFD），码元数自然 < 16384（DTO @Length）。
  const chinese = aggregateEmployeeDirectoryText([{ name: '中文.txt', text: '汉'.repeat(6_000) }]);
  assert.ok(Buffer.byteLength(chinese, 'utf8') <= EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES);
  assert.ok(chinese.endsWith(EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER));
  assert.ok(!chinese.includes('\uFFFD'), '按码点切分不得产生替换字符');
  const han = (chinese.match(/汉/g) ?? []).length;
  assert.ok(han > 4_000 && han < 6_000, `6000 汉字必须被截断（实际保留 ${han}）`);
  assert.ok(chinese.length < 16_384, 'UTF-16 码元数必须 < 16384');
  new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(chinese, 'utf8'));
  ok('15360 字节总预算：严格截断 + 明确截断标记；边界=预算不加标记；代理对/多字节不切半；6000 汉字被截断且解码有效');
}

async function verifyChineseReadBudget(): Promise<void> {
  if (!supportsSecureEmployeeFileReads()) return;
  const dir = await makeTempDir();
  await writeFile(join(dir, '中文.txt'), '汉'.repeat(6_000));
  const inspection = await inspectEmployeeDirectory(dir);
  assert.ok(inspection);
  const text = await readEmployeeDirectoryText(inspection, signal());
  assert.ok(text);
  assert.ok(
    Buffer.byteLength(text, 'utf8') <= EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES,
    '6000 汉字（18000 字节）的聚合必须 ≤ 15360 字节（后端按字节拒绝）',
  );
  assert.ok(text.endsWith(EMPLOYEE_DIRECTORY_TOTAL_TRUNCATION_MARKER));
  assert.ok(!text.includes('\uFFFD'), '截断后仍须是合法 UTF-8');
  assert.ok(text.length < 16_384, '码元数必须 < 16384');
  new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(text, 'utf8'));
  ok('中文读取路径：6000 汉字文件被截断到 ≤15360 字节、带标记、fatal 解码不抛');
}

async function verifyPerFilePrefix(): Promise<void> {
  if (!supportsSecureEmployeeFileReads()) return;

  const bigDir = await makeTempDir();
  await writeFile(join(bigDir, 'big.log'), 'x'.repeat(70_000));
  const big = await inspectEmployeeDirectory(bigDir);
  assert.ok(big);
  assert.equal(big.candidates[0].stats.size, 70_000n);
  const bigText = await readEmployeeDirectoryText(big, signal(), 200_000);
  assert.equal(
    bigText,
    `### big.log\n${'x'.repeat(EMPLOYEE_DIRECTORY_FILE_MAX_BYTES)}${EMPLOYEE_DIRECTORY_FILE_TRUNCATION_MARKER}`,
    '超 64 KiB 只读前 64 KiB 并标注截断',
  );
  assert.ok(bigText);
  assert.ok(!bigText.includes('x'.repeat(EMPLOYEE_DIRECTORY_FILE_MAX_BYTES + 1)));

  const exactDir = await makeTempDir();
  await writeFile(join(exactDir, 'exact.txt'), 'y'.repeat(EMPLOYEE_DIRECTORY_FILE_MAX_BYTES));
  const exact = await inspectEmployeeDirectory(exactDir);
  assert.ok(exact);
  const exactText = await readEmployeeDirectoryText(exact, signal(), 200_000);
  assert.equal(exactText, `### exact.txt\n${'y'.repeat(EMPLOYEE_DIRECTORY_FILE_MAX_BYTES)}`, '恰好 64 KiB 不截断');
  assert.ok(!exactText?.includes(EMPLOYEE_DIRECTORY_FILE_TRUNCATION_MARKER));

  const multiDir = await makeTempDir();
  await writeFile(join(multiDir, 'multi.txt'), `${'a'.repeat(65_535)}你`);
  const multi = await inspectEmployeeDirectory(multiDir);
  assert.ok(multi);
  const multiText = await readEmployeeDirectoryText(multi, signal(), 200_000);
  assert.equal(
    multiText,
    `### multi.txt\n${'a'.repeat(65_535)}${EMPLOYEE_DIRECTORY_FILE_TRUNCATION_MARKER}`,
    '64 KiB 边界切到多字节字符中间时应丢弃残字节而不是判成二进制',
  );
  assert.ok(!multiText?.includes('\uFFFD'));
  ok('单文件 64 KiB：超限只读前缀+文件级截断标记；边界不截断；多字节边界安全');
}

// ⑤ 摘要与确认文案 ----------------------------------------------------------

function verifySummary(): void {
  const inspection = {
    directoryName: '季度资料',
    candidates: [{}, {}, {}] as unknown as EmployeeDirectoryInspection['candidates'],
    omittedCount: 0,
    totalBytes: 2_500,
  };
  assert.equal(formatEmployeeDirectorySummary(inspection, 'zh'), '季度资料（3 个文本文件，约 3 KiB）');
  assert.equal(formatEmployeeDirectorySummary(inspection, 'en'), '季度资料 (3 text files, ~3 KiB)');
  const withOmitted = { ...inspection, omittedCount: 2 };
  assert.equal(formatEmployeeDirectorySummary(withOmitted, 'zh'), '季度资料（3 个文本文件，约 3 KiB；另有 2 个未包含）');
  assert.ok(formatEmployeeDirectorySummary(withOmitted, 'en').includes('2 more not included'));
  assert.equal(formatEmployeeDirectorySummary({ ...inspection, directoryName: '' }, 'zh'), '所选目录（3 个文本文件，约 3 KiB）');
  assert.equal(formatEmployeeDirectorySummary({ ...inspection, directoryName: '' }, 'en'), 'Selected folder (3 text files, ~3 KiB)');
  assert.equal(formatEmployeeDirectorySummary({ ...inspection, totalBytes: 1 }, 'zh'), '季度资料（3 个文本文件，约 1 KiB）');
  ok('确认摘要：目录名 + 「N 个文本文件，约 M KiB」、省略提示、空名回落且无路径');
}

// ⑥ 换包防护 ----------------------------------------------------------------

async function verifySwapDetection(): Promise<void> {
  if (!supportsSecureEmployeeFileReads()) return;
  const root = await makeTempDir();

  const sizeDir = join(root, 'size');
  await mkdir(sizeDir);
  await writeFile(join(sizeDir, 'a.txt'), 'hello');
  const sizeSelected = await captureSelectedEmployeeDirectory(sizeDir);
  assert.ok(sizeSelected);
  assert.equal(await sizeSelected.read(signal()), '### a.txt\nhello');
  await writeFile(join(sizeDir, 'a.txt'), 'hello world');
  assert.equal(await sizeSelected.read(signal()), null, 'size 变化必须 fail-closed');

  const mtimeDir = join(root, 'mtime');
  await mkdir(mtimeDir);
  await writeFile(join(mtimeDir, 'a.txt'), 'hello');
  const mtimeSelected = await captureSelectedEmployeeDirectory(mtimeDir);
  assert.ok(mtimeSelected);
  await utimes(join(mtimeDir, 'a.txt'), new Date(2020, 0, 1), new Date(2020, 0, 1));
  assert.equal(await mtimeSelected.read(signal()), null, 'mtime 变化必须 fail-closed');

  const inoDir = join(root, 'ino');
  await mkdir(inoDir);
  await writeFile(join(inoDir, 'a.txt'), 'hello');
  const inoSelected = await captureSelectedEmployeeDirectory(inoDir);
  assert.ok(inoSelected);
  await rename(join(inoDir, 'a.txt'), join(inoDir, 'old.txt'));
  await writeFile(join(inoDir, 'a.txt'), 'hello');
  assert.equal(await inoSelected.read(signal()), null, 'ino 变化（同内容换文件）必须 fail-closed');

  const linkDir = join(root, 'link');
  await mkdir(linkDir);
  await writeFile(join(linkDir, 'a.txt'), 'hello');
  const linkSelected = await captureSelectedEmployeeDirectory(linkDir);
  assert.ok(linkSelected);
  await rename(join(linkDir, 'a.txt'), join(linkDir, 'old.txt'));
  await symlink(join(linkDir, 'old.txt'), join(linkDir, 'a.txt'));
  assert.equal(await linkSelected.read(signal()), null, '换成符号链接必须 fail-closed');

  const swapDir = join(root, 'swap');
  await mkdir(swapDir);
  await writeFile(join(swapDir, 'a.txt'), 'hello');
  const swapSelected = await captureSelectedEmployeeDirectory(swapDir);
  assert.ok(swapSelected);
  await rename(swapDir, join(root, 'swap-old'));
  await mkdir(swapDir);
  await writeFile(join(swapDir, 'a.txt'), 'hello');
  assert.equal(await swapSelected.read(signal()), null, '目录本身被替换（dev/ino 变）必须 fail-closed');

  const abortDir = join(root, 'abort');
  await mkdir(abortDir);
  await writeFile(join(abortDir, 'a.txt'), 'hello');
  const abortSelected = await captureSelectedEmployeeDirectory(abortDir);
  assert.ok(abortSelected);
  assert.equal(await abortSelected.read(AbortSignal.abort()), null, '已 abort 不得读正文');
  ok('换包防护：size/mtime/ino/符号链接替换/目录替换/已 abort → read 一律 null');
}

// ⑦ 无合格文件 / 符号链接目录 ------------------------------------------------

async function verifyUnsupportedSelections(): Promise<void> {
  const empty = await makeTempDir();
  const emptyInspection = await inspectEmployeeDirectory(empty);
  assert.ok(emptyInspection);
  assert.equal(emptyInspection.candidates.length, 0);
  assert.equal(await captureSelectedEmployeeDirectory(empty), null, '空目录 → null（pick 折成 unsupported）');

  const noExt = await makeTempDir();
  await writeFile(join(noExt, 'a.ts'), 'not allowed');
  await writeFile(join(noExt, 'empty.txt'), '');
  assert.equal(await captureSelectedEmployeeDirectory(noExt), null, '无合格文件 → null');

  const binaryOnly = await makeTempDir();
  await writeFile(join(binaryOnly, 'a.txt'), Buffer.from([0x61, 0x00, 0x62]));
  const binaryInspection = await inspectEmployeeDirectory(binaryOnly);
  assert.ok(binaryInspection);
  assert.equal(binaryInspection.candidates.length, 1, '元数据阶段看不出二进制，仍会被枚举');
  // Windows 无 POSIX O_NOFOLLOW | O_NONBLOCK，supportsSecureEmployeeFileReads() 为 false ⇒
  // captureSelectedEmployeeDirectory 按安全设计 fail-closed，所有 selection 均为 null。
  if (!supportsSecureEmployeeFileReads()) {
    assert.equal(
      Boolean(fsConstants.O_NOFOLLOW && fsConstants.O_NONBLOCK),
      false,
      'fail-closed 原因必须是平台不支持安全读取（缺 O_NOFOLLOW/O_NONBLOCK）',
    );
    assert.equal(await captureSelectedEmployeeDirectory(binaryOnly), null, '不支持安全读取的平台必须 fail-closed');
  } else {
    const binarySelected = await captureSelectedEmployeeDirectory(binaryOnly);
    assert.ok(binarySelected);
    assert.equal(await binarySelected.read(signal()), null, '全二进制 → read null（handler 折成 unsupported）');
  }

  const real = await makeTempDir();
  await writeFile(join(real, 'a.txt'), 'hello');
  const link = `${real}-link`;
  await symlink(real, link);
  assert.equal(await inspectEmployeeDirectory(link), null, '符号链接目录必须拒绝');
  assert.equal(await captureSelectedEmployeeDirectory(link), null);
  assert.equal(await inspectEmployeeDirectory(join(real, 'a.txt')), null, '文件路径不是目录 → null');
  assert.equal(await inspectEmployeeDirectory('relative/path'), null, '相对路径 → null');
  ok(supportsSecureEmployeeFileReads()
    ? '无合格文件/符号链接目录：capture null → pick unsupported（不确认不读）；全二进制 → read null'
    : '无合格文件/符号链接目录/全二进制：不支持安全读取的平台全部 selection null（fail-closed）');
}

// ⑧ 票据创建（scope=directory）与编排复用 ------------------------------------

function ticketPayload() {
  return {
    requestId: REQUEST_ID,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

async function verifyTicketAndOrchestration(): Promise<void> {
  const calls: Array<{ path: string; options: unknown }> = [];
  const fakeRequest: EmployeeLocalDirectoryRequest = async (path, options) => {
    calls.push({ path, options });
    return { ok: true, data: ticketPayload() };
  };
  const outcome = await createEmployeeLocalDirectoryTicket(SESSION_ID, fakeRequest);
  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, `${EMPLOYEE_LOCAL_FILE_SESSIONS_PATH}/${SESSION_ID}`);
  assert.deepEqual(calls[0].options, { method: 'POST', body: { scope: 'directory' } });

  const rejected = await createEmployeeLocalDirectoryTicket(SESSION_ID, async () => ({ ok: false, error: 'raw 中台原文' }));
  assert.deepEqual(rejected, { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketRejected, unavailable: true });
  const thrown = await createEmployeeLocalDirectoryTicket(SESSION_ID, async () => {
    throw new Error('network down');
  });
  assert.deepEqual(thrown, { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketRejected, unavailable: true });

  // 编排：守卫不过 → 不建票据；入参非法 → 不进入 runtime。
  let ticketCalled = false;
  const runtime = {
    canOpen: () => false,
    createTicket: async () => {
      ticketCalled = true;
      return { ok: true as const, data: ticketPayload() };
    },
    open: () => null,
    handle: async (): Promise<EmployeeFileAccessResult> => ({ status: 'cancelled' }),
  };
  const guarded: EmployeeLocalFileAskResponse = await runEmployeeLocalDirectoryAsk(
    { sessionId: SESSION_ID, question: '总结一下' },
    runtime,
  );
  assert.deepEqual(guarded, { ok: true, data: { status: 'unavailable' } });
  assert.equal(ticketCalled, false, '守卫不过不得建票据');

  const invalid = await runEmployeeLocalDirectoryAsk({ sessionId: 'not-a-uuid', question: 'q' }, runtime);
  assert.equal(invalid.ok, false);

  // 编排 happy path（注入真实票据解析 + 假 handle）
  const seen: string[] = [];
  const happyRuntime = {
    canOpen: () => true,
    createTicket: async (sessionId: string) => {
      seen.push(`ticket:${sessionId}`);
      return createEmployeeLocalDirectoryTicket(sessionId, fakeRequest);
    },
    open: () => null,
    handle: async (requestId: string, question: string): Promise<EmployeeFileAccessResult> => {
      seen.push(`handle:${requestId}:${question}`);
      return { status: 'answered', answer: '模型回答' };
    },
  };
  const happy = await runEmployeeLocalDirectoryAsk(
    { sessionId: SESSION_ID, question: '  总结一下  ' },
    happyRuntime,
  );
  assert.deepEqual(happy, { ok: true, data: { status: 'answered', answer: '模型回答' } });
  assert.deepEqual(seen, [`ticket:${SESSION_ID}`, `handle:${REQUEST_ID}:总结一下`]);

  // 票据形状异常 → 不进入 handle
  const badTicket = await runEmployeeLocalDirectoryAsk(
    { sessionId: SESSION_ID, question: 'q' },
    { ...happyRuntime, createTicket: async () => ({ ok: true as const, data: { requestId: 'nope' } }) },
  );
  assert.equal(badTicket.ok, false);
  assert.deepEqual(badTicket, { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketShape });
  ok('scope=directory 票据：路径/body 正确、失败折成 unavailable、编排顺序与单文件一致');
}

// ⑨ 完整 handler 流程（假 fetch） --------------------------------------------

interface FlowFixture {
  request: EmployeeFileAccessRequest;
  calls: string[];
  confirmArgs: Array<{ employeeName: string; summary: string }>;
  answerBody: Record<string, unknown> | null;
  readStarted: () => boolean;
}

function makeFlowFixture(
  dir: string,
  locale: 'zh' | 'en',
  options: { confirmResponse?: number; overridePick?: EmployeeFileAccessRequest['pick'] } = {},
): FlowFixture {
  const calls: string[] = [];
  const confirmArgs: Array<{ employeeName: string; summary: string }> = [];
  let answerBody: Record<string, unknown> | null = null;
  let readStarted = false;
  let approved = false;

  const request: EmployeeFileAccessRequest = {
    baseUrl: BASE_URL,
    nodeId: NODE_ID,
    accessToken: 'access-fixture',
    machineToken: 'device-fixture',
    isCurrent: () => true,
    fetch: async (url, init) => {
      const prefix = `${BASE_URL}/api/employee-desk/local-file-access/${REQUEST_ID}/`;
      assert.ok(String(url).startsWith(prefix), '只允许票据生成的精确 URL');
      const path = String(url).slice(prefix.length);
      calls.push(path);
      const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (path === 'bind') {
        assert.deepEqual(payload, { nodeId: NODE_ID });
        return Response.json({ employeeName: '员工甲', sessionId: SESSION_ID });
      }
      if (path === 'decision') {
        assert.equal(typeof payload.decision, 'string');
        approved = payload.decision === 'approve';
        return Response.json({ state: approved ? 'approved' : 'denied' });
      }
      if (path === 'answer') {
        assert.equal(approved, true, '只有 approved 后才可 answer');
        answerBody = payload;
        return Response.json({ answer: '模型回答' });
      }
      throw new Error('Unexpected endpoint');
    },
    pick: async (sig) => {
      calls.push('pick');
      if (options.overridePick) return options.overridePick(sig);
      const directory = await captureSelectedEmployeeDirectory(dir, locale);
      if (!directory) return { status: 'unsupported' as const };
      return {
        status: 'selected' as const,
        file: {
          name: directory.name,
          read: (innerSignal: AbortSignal) => {
            readStarted = true;
            calls.push('read');
            return directory.read(innerSignal);
          },
        },
      };
    },
    confirm: async (employeeName, summary) => {
      calls.push('confirm');
      assert.equal(readStarted, false, '原生确认前不得读正文');
      confirmArgs.push({ employeeName, summary });
      return options.confirmResponse ?? 1;
    },
    observeInvalidation: () => () => {
      calls.push('cleanup');
    },
  };
  return {
    request,
    calls,
    confirmArgs,
    get answerBody() {
      return answerBody;
    },
    readStarted: () => readStarted,
  };
}

async function verifyHandlerFlow(): Promise<void> {
  if (!supportsSecureEmployeeFileReads()) return;

  const dir = await makeTempDir();
  await writeFile(join(dir, 'a.txt'), 'alpha');
  await writeFile(join(dir, 'b.md'), 'beta');
  await writeFile(join(dir, 'skip.ts'), 'nope');

  // happy path：用真 handler + 真目录捕获 + 假 fetch
  const fixture = makeFlowFixture(dir, 'zh');
  const handler = createEmployeeFileAccessHandler();
  const answered = await handler.run(REQUEST_ID, ' 总结这些文件 ', () => fixture.request);
  assert.deepEqual(answered, { status: 'answered', answer: '模型回答' });
  assert.deepEqual(fixture.calls, ['bind', 'pick', 'confirm', 'decision', 'read', 'answer', 'cleanup']);
  assert.equal(fixture.confirmArgs.length, 1);
  assert.equal(fixture.confirmArgs[0].employeeName, '员工甲');
  const summary = fixture.confirmArgs[0].summary;
  assert.ok(summary.includes(basename(dir)), '确认文案应含目录名');
  assert.ok(summary.includes('2 个文本文件，约 1 KiB'), '确认文案应含数量/约 M KiB');
  assert.ok(!summary.includes(dir), '确认文案不得含完整路径');
  assert.ok(!summary.includes('/'), '确认文案不得含路径分隔符');
  assert.ok(fixture.answerBody, '必须提交 answer');
  const answerText = String(fixture.answerBody.text);
  assert.ok(answerText.startsWith('### a.txt\nalpha\n\n### b.md\nbeta'));
  assert.ok(Buffer.byteLength(answerText, 'utf8') <= EMPLOYEE_DIRECTORY_TEXT_MAX_BYTES, 'answer.text 必须 ≤ 15360 字节');
  assert.ok(answerText.length < 16_384, 'answer.text 码元数必须 < 16384');
  assert.equal(fixture.answerBody.question, '总结这些文件');
  assert.equal(fixture.answerBody.nodeId, NODE_ID);
  assert.ok(!answerText.includes(dir), '聚合文本不含绝对路径');
  assert.ok(!answerText.includes('skip.ts'));

  // 拒绝：confirm=0 → decision=deny → 不读正文
  const deniedFixture = makeFlowFixture(dir, 'zh', { confirmResponse: 0 });
  const denied = await handler.run(REQUEST_ID, '总结这些文件', () => deniedFixture.request);
  assert.deepEqual(denied, { status: 'denied' });
  assert.deepEqual(deniedFixture.calls, ['bind', 'pick', 'confirm', 'decision', 'cleanup']);
  assert.equal(deniedFixture.readStarted(), false, '拒绝后不得读正文');
  assert.equal(deniedFixture.answerBody, null);

  // 取消选择：不 confirm、不读正文
  const cancelledFixture = makeFlowFixture(dir, 'zh', {
    overridePick: async () => ({ status: 'cancelled' as const }),
  });
  const cancelled = await handler.run(REQUEST_ID, '总结这些文件', () => cancelledFixture.request);
  assert.deepEqual(cancelled, { status: 'cancelled' });
  assert.deepEqual(cancelledFixture.calls, ['bind', 'pick', 'decision', 'cleanup']);
  assert.equal(cancelledFixture.confirmArgs.length, 0, '取消选择不得弹确认');
  assert.equal(cancelledFixture.readStarted(), false);

  // 无合格文件：pick 返回 unsupported → 不 confirm、不读正文
  const emptyDir = await makeTempDir();
  const unsupportedFixture = makeFlowFixture(emptyDir, 'zh');
  const unsupported = await handler.run(REQUEST_ID, '总结这些文件', () => unsupportedFixture.request);
  assert.deepEqual(unsupported, { status: 'unsupported' });
  assert.deepEqual(unsupportedFixture.calls, ['bind', 'pick', 'decision', 'cleanup']);
  assert.equal(unsupportedFixture.confirmArgs.length, 0, 'unsupported 不得弹确认');
  assert.equal(unsupportedFixture.readStarted(), false, 'unsupported 不得读正文');

  // 完整编排（runEmployeeLocalDirectoryAsk）→ 真 handler → 假 fetch
  const fullFixture = makeFlowFixture(dir, 'en');
  const fullRuntime = {
    canOpen: () => true,
    createTicket: async (sessionId: string) =>
      createEmployeeLocalDirectoryTicket(sessionId, async () => ({ ok: true as const, data: ticketPayload() })),
    open: () => fullFixture.request,
    handle: (requestId: string, question: string, open: () => EmployeeFileAccessRequest | null) =>
      handler.run(requestId, question, open),
  };
  const full = await runEmployeeLocalDirectoryAsk(
    { sessionId: SESSION_ID, question: 'Summarize these files' },
    fullRuntime,
  );
  assert.deepEqual(full, { ok: true, data: { status: 'answered', answer: '模型回答' } });
  assert.ok(fullFixture.confirmArgs[0].summary.includes('(2 text files, ~1 KiB)'), 'en 确认摘要');
  assert.ok(String(fullFixture.answerBody?.text).includes('### a.txt\nalpha'));
  ok('完整流程：bind→pick→confirm→decision→read→answer；确认前/拒绝/取消/unsupported 均不读正文');
}

async function run() {
  verifyConstantsAndSourceGuards();
  verifyExtensionAllowlist();
  await verifyTopLevelEnumeration();
  await verifyFileLimitAndOmitted();
  await verifyBudgetAndTruncation();
  await verifyChineseReadBudget();
  await verifyPerFilePrefix();
  verifySummary();
  await verifySwapDetection();
  await verifyUnsupportedSelections();
  await verifyTicketAndOrchestration();
  await verifyHandlerFlow();
  console.log(`employee-local-directory-access selftest ok (${cases} cases)`);
}

void run()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
  });
