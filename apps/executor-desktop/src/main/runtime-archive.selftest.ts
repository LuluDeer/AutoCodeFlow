/**
 * runtime-archive.ts（纯 JS 安全解压器）+ runtime-provisioner.ts 的 archive 条目接线自检。
 *
 * 纪律同 runtime-downloader.selftest.ts / runtime-provisioner.selftest.ts：真 fs、
 * mkdtemp + finally 清理、真 HTTP server（集成段）——唯一替身是「谁把字节送上来」，
 * 而那也是一个真 socket 上的真 HTTP server，不是 mock fetch。
 *
 * 覆盖的判据（docs/plan/desktop-package-slimming.md C7「归档解压」）：
 *   §1 解压器（单元）
 *     ① 正常 stored(0) + deflate(8)：目录/嵌套路径/逐文件 sha256/字节数
 *     ② 路径逃逸拒绝：`..`、反斜杠逃逸、绝对路径、盘符（含驱动器相对）、NUL、Windows 保留名
 *     ③ 重复条目拒绝（同名 + 大小写/分隔符折叠碰撞）
 *     ④ 符号链接 / 非普通文件条目拒绝
 *     ⑤ 加密条目 / ZIP64 / 未知压缩方法拒绝（明确错误码，不是"解出垃圾"）
 *     ⑥ 限额：条目数 / 单文件声明与实际字节 / 压缩比
 *     ⑦ 截断 buffer 拒绝（EOCD 缺失、中央目录越界）
 *     ⑧ CRC32 与声明不符 ⇒ checksum_mismatch
 *     ⑨ 落点纪律：targetDir 内的既有符号链接拒绝跟随；失败只清理自己写出的文件
 *     ⑩ verifyExtractedArchive：逐文件 sha256 / sizeBytes / 缺失 / 多余
 *   §2 provisioner 集成（真 fs + 真 HTTP + 真 manifest 文件）
 *     ⑪ archive 条目成功：解到 revision 目录、逐文件校验、zip 不残留、staging 不残留
 *     ⑫ 复用：第二次 ensure 不发请求（contents 声明了 sha256）
 *     ⑬ 混合清单：普通 file 条目 + archive 条目同时落位（file 语义不变）
 *     ⑭ 逐文件 sha256 与清单不符 ⇒ failed/integrity、revision 目录干净
 *     ⑮ 归档本身损坏 / 路径逃逸 / 未知方法 ⇒ failed/integrity、无残留、不越界
 *     ⑯ target 子目录形态：解到 revision/<target>，单次原子换入
 *
 * Run via: node dist-selftest/runtime-archive.selftest.js（tsconfig.selftest.json 已 include）
 *
 * ALLOW: 手写 zip 夹具（local/central header + EOCD + CRC32）与 18 段用例共用同一份
 * 字节生成器：拆成多文件会把「同一个 zip 夹具」复制成两份实现，比长度更危险。
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import {
  RuntimeArchiveError,
  extractZipArchive,
  normalizeArchiveRelativePath,
  swapExtractedArchive,
  verifyExtractedArchive,
  type RuntimeArchiveFailure,
  type ExtractedArchiveFile,
} from './runtime-archive';
import { RuntimeProvisioner } from './runtime-provisioner';

const WATCHDOG_MS = 90_000;
const watchdog = setTimeout(() => {
  console.error('runtime-archive.selftest: WATCHDOG TIMEOUT — an extraction/provision never settled');
  process.exit(1);
}, WATCHDOG_MS);
watchdog.unref?.();

/* ───────────────────────── zip 夹具生成（无第三方依赖） ───────────────────────── */

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const CRC32_TABLE: readonly number[] = (() => {
  const table: number[] = [];
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table.push(value >>> 0);
  }
  return table;
})();

function crc32Of(buf: Buffer): number {
  let value = 0xffffffff;
  for (let index = 0; index < buf.length; index += 1) {
    value = CRC32_TABLE[(value ^ buf[index]) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

interface ZipFixtureEntry {
  readonly name: string;
  readonly data: Buffer;
  /** 0 = stored，8 = deflate（缺省 deflate；空内容用 stored）。 */
  readonly method?: number;
  /** 中央目录里声明的未压缩字节（缺省 = data.length；用于「声明撒谎」用例）。 */
  readonly declaredUncompressed?: number;
  /** 覆盖中央目录的 CRC32（缺省 = data 实际 CRC）。 */
  readonly crc32?: number;
  /** GP flags（bit0 = 加密）。 */
  readonly flags?: number;
  /** 外部属性（高 16 位是 unix mode；符号链接 0o120777、FIFO 0o010644）。 */
  readonly externalAttrs?: number;
  /** 中央目录 extra field（已编码的 id+size+payload）。 */
  readonly extra?: Buffer;
}

interface ZipFixtureOptions {
  /** EOCD 里声明的条目数（缺省 = entries.length；zip64 用例传 0xffff）。 */
  readonly eocdEntryCount?: number;
  /** EOCD 里声明的中央目录偏移（缺省 = 实际值；越界用例可传超大值）。 */
  readonly eocdCentralOffset?: number;
  /** 末尾裁掉的字节数（截断用例）。 */
  readonly truncateBytes?: number;
}

/** 手写 local file header + central directory + EOCD，产出一个小 zip。 */
function buildZip(entries: readonly ZipFixtureEntry[], options: ZipFixtureOptions = {}): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const method = entry.method ?? (entry.data.length > 0 ? 8 : 0);
    const payload = method === 8 ? zlib.deflateRawSync(entry.data) : entry.data;
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const extra = entry.extra ?? Buffer.alloc(0);
    const crc = entry.crc32 ?? crc32Of(entry.data);
    const declared = entry.declaredUncompressed ?? entry.data.length;
    const flags = entry.flags ?? 0;
    const externalAttrs = entry.externalAttrs ?? 0;
    const localOffset = offset;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(SIG_CENTRAL, 0);
    central.writeUInt16LE(0x031e, 4); // made by: unix host（让 unix mode 生效）
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(externalAttrs >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, nameBuf, extra);

    offset += 30 + nameBuf.length + payload.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  const declaredCount = options.eocdEntryCount ?? entries.length;
  eocd.writeUInt16LE(declaredCount, 8);
  eocd.writeUInt16LE(declaredCount, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(options.eocdCentralOffset ?? offset, 16);
  eocd.writeUInt16LE(0, 20);

  const whole = Buffer.concat([...localParts, centralDirectory, eocd]);
  const cut = options.truncateBytes ?? 0;
  return cut > 0 ? whole.subarray(0, Math.max(0, whole.length - cut)) : whole;
}

function sha256Of(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * 确定性伪随机字节（xorshift32）。
 *
 * 用随机内容而不是 `'a'.repeat(n)` 做夹具：真实运行时归档是二进制（压缩比 1–3），
 * 而高度重复的内容会先撞上压缩比闸门（那正是 §⑥ 想单独测的东西）。同一个 seed
 * 产出同一份字节，断言才能写死期望值。
 */
function pseudoRandomBytes(length: number, seed: number): Buffer {
  const buf = Buffer.alloc(length);
  let state = seed >>> 0;
  for (let index = 0; index < length; index += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    buf[index] = state & 0xff;
  }
  return buf;
}

/* ───────────────────────── 通用工具 ───────────────────────── */

interface TempDir {
  root: string;
  cleanup: () => void;
}

function makeTempDir(prefix: string): TempDir {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** 递归收集目录里的文件相对路径（POSIX 形态）；目录不存在返回空数组。 */
function listFiles(root: string, prefix = ''): string[] {
  if (!fs.existsSync(root)) return [];
  const rows: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : prefix + '/' + entry.name;
    if (entry.isDirectory()) {
      rows.push(...listFiles(path.join(root, entry.name), rel));
    } else {
      rows.push(rel);
    }
  }
  return rows;
}

async function expectArchiveError(
  promise: Promise<unknown>,
  code: RuntimeArchiveFailure,
  label: string,
): Promise<RuntimeArchiveError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof RuntimeArchiveError, `${label}：必须抛 RuntimeArchiveError，实际 ${String(err)}`);
    assert.strictEqual(err.code, code, `${label}：错误码必须是 ${code}，实际 ${err.code}`);
    assert.ok(err.message.length > 0, `${label}：错误信息不能为空`);
    return err;
  }
  assert.fail(`${label}：必须失败（${code}），实际成功了`);
}

/* ───────────────────────── §1 解压器单元 ───────────────────────── */

const FILE_BIN = pseudoRandomBytes(4_608, 0x1234_5678);
const FILE_PAK = pseudoRandomBytes(6_144, 0x09ab_cdef);

async function testNormalExtraction(): Promise<void> {
  const temp = makeTempDir('acf-runtime-archive-');
  try {
    const target = path.join(temp.root, 'out');
    const zip = buildZip([
      { name: 'chrome-headless-shell-linux64/', data: Buffer.alloc(0), method: 0, externalAttrs: 0o040755 << 16 },
      { name: 'chrome-headless-shell-linux64/chrome-headless-shell', data: FILE_BIN, method: 0, externalAttrs: 0o100755 << 16 },
      { name: 'chrome-headless-shell-linux64/resources/headless_shell_resources.pak', data: FILE_PAK, method: 8 },
      { name: 'chrome-headless-shell-linux64/suid-masked', data: FILE_BIN, method: 0, externalAttrs: 0o104755 << 16 },
    ]);
    const extraction = await extractZipArchive(zip, { targetDir: target });
    assert.strictEqual(extraction.files.length, 3, '目录条目不计入 files');
    assert.strictEqual(extraction.entries, 4, 'entries 含目录条目');
    assert.strictEqual(extraction.totalBytes, FILE_BIN.length * 2 + FILE_PAK.length);

    const byPath = new Map(extraction.files.map((file) => [file.path, file]));
    const bin = byPath.get('chrome-headless-shell-linux64/chrome-headless-shell');
    assert.ok(bin, 'stored 文件必须解出');
    if (bin) {
      assert.strictEqual(bin.bytes, FILE_BIN.length);
      assert.strictEqual(bin.sha256, sha256Of(FILE_BIN));
    }
    const pak = byPath.get('chrome-headless-shell-linux64/resources/headless_shell_resources.pak');
    assert.ok(pak, 'deflate 文件必须解出');
    if (pak) {
      assert.strictEqual(pak.bytes, FILE_PAK.length, 'deflate 解出的字节数必须等于源');
      assert.strictEqual(pak.sha256, sha256Of(FILE_PAK), 'deflate 解出的内容必须逐字节一致');
    }

    // 落盘内容与源一致（不是只回报了对的 sha256）。
    const binPath = path.join(target, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    assert.ok(fs.readFileSync(binPath).equals(FILE_BIN), '落盘内容必须与归档内一致');
    if (process.platform !== 'win32') {
      // 运行时归归档带来的 +x 必须保留：没有它 playwright spawn 会直接 EACCES。
      assert.strictEqual(fs.statSync(binPath).mode & 0o777, 0o755, '归档声明的可执行位必须落盘');
      assert.strictEqual(
        fs.statSync(path.join(target, 'chrome-headless-shell-linux64', 'suid-masked')).mode & 0o777,
        0o755,
        'setuid/setgid 位必须被掩掉（只保留低 9 位）',
      );
    }
    assert.deepStrictEqual(listFiles(target).sort(), [...byPath.keys()].sort(), '落盘文件集合必须与回报一致');
    assert.strictEqual(byPath.size, 3);
    console.log('  ok ① stored/deflate 正常解压 + 逐文件 sha256 + 嵌套目录');
  } finally {
    temp.cleanup();
  }
}

async function testPathEscapesRejected(): Promise<void> {
  const temp = makeTempDir('acf-runtime-archive-');
  try {
    const target = path.join(temp.root, 'out');
    const traversal = [
      { label: '.. 逃逸', name: '../escape.txt' },
      { label: '多级 .. 逃逸', name: 'a/../../escape.txt' },
      { label: '反斜杠逃逸', name: '..\\escape.txt' },
      { label: '绝对路径', name: '/etc/passwd' },
      { label: '反斜杠绝对路径', name: '\\\\server\\share\\evil' },
      { label: '盘符绝对', name: 'C:\\Windows\\evil' },
      { label: '驱动器相对', name: 'C:evil.txt' },
      { label: 'NUL 截断', name: 'ok.txt\u0000../../evil' },
      { label: 'Windows 保留名', name: 'CON.txt' },
    ];
    for (const item of traversal) {
      await expectArchiveError(
        extractZipArchive(buildZip([{ name: item.name, data: Buffer.from('x'), method: 0 }]), { targetDir: target }),
        'path_traversal',
        item.label,
      );
    }
    // 逃逸失败不得在 targetDir 之外写任何东西（父目录清单不变）。
    assert.strictEqual(fs.existsSync(path.join(os.tmpdir(), 'escape.txt')), false, '不得写到 tmp 根');
    assert.deepStrictEqual(listFiles(temp.root), [], '不得在解压目标之外留下文件');
    console.log('  ok ② 路径逃逸 / 绝对路径 / 盘符 / NUL / 保留名 全部拒绝');
  } finally {
    temp.cleanup();
  }
}

async function testDuplicateEntriesRejected(): Promise<void> {
  const temp = makeTempDir('acf-runtime-archive-');
  try {
    const target = path.join(temp.root, 'out');
    await expectArchiveError(
      extractZipArchive(
        buildZip([
          { name: 'same.txt', data: Buffer.from('one'), method: 0 },
          { name: 'same.txt', data: Buffer.from('two'), method: 0 },
        ]),
        { targetDir: target },
      ),
      'duplicate_entry',
      '同名重复条目',
    );
    // 大小写折叠 + 分隔符折叠在 Windows 落盘语义下是同一个文件。
    await expectArchiveError(
      extractZipArchive(
        buildZip([
          { name: 'dir/file.txt', data: Buffer.from('one'), method: 0 },
          { name: 'dir\\FILE.txt', data: Buffer.from('two'), method: 0 },
        ]),
        { targetDir: target },
      ),
      'duplicate_entry',
      '大小写/分隔符折叠碰撞',
    );
    assert.deepStrictEqual(listFiles(target), [], '重复条目必须在写出任何字节之前拒绝');
    console.log('  ok ③ 重复条目（含大小写/分隔符折叠）拒绝');
  } finally {
    temp.cleanup();
  }
}

async function testEntryTypesRejected(): Promise<void> {
  const target = path.join(os.tmpdir(), 'acf-runtime-archive-never-created');
  await expectArchiveError(
    extractZipArchive(
      buildZip([{ name: 'link-to-etc', data: Buffer.from('/etc/passwd'), method: 0, externalAttrs: 0o120777 << 16 }]),
      { targetDir: target },
    ),
    'symlink_entry',
    '符号链接条目',
  );
  await expectArchiveError(
    extractZipArchive(
      buildZip([{ name: 'fifo', data: Buffer.alloc(0), method: 0, externalAttrs: 0o010644 << 16 }]),
      { targetDir: target },
    ),
    'non_regular_entry',
    'FIFO 非普通文件条目',
  );
  console.log('  ok ④ 符号链接 / 非普通文件条目拒绝');
}

async function testUnsupportedContainers(): Promise<void> {
  const target = path.join(os.tmpdir(), 'acf-runtime-archive-never-created');
  await expectArchiveError(
    extractZipArchive(buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 0, flags: 0x0001 }]), {
      targetDir: target,
    }),
    'encrypted_entry',
    '加密条目',
  );
  await expectArchiveError(
    extractZipArchive(buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 0 }], { eocdEntryCount: 0xffff }), {
      targetDir: target,
    }),
    'zip64_unsupported',
    'ZIP64 EOCD 哨兵',
  );
  await expectArchiveError(
    extractZipArchive(
      buildZip([
        { name: 'a.bin', data: Buffer.from('x'), method: 0, extra: Buffer.from([0x01, 0x00, 0x00, 0x00]) },
      ]),
      { targetDir: target },
    ),
    'zip64_unsupported',
    'ZIP64 extra field',
  );
  await expectArchiveError(
    extractZipArchive(buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 12 }]), { targetDir: target }),
    'unsupported_method',
    '未知压缩方法（bzip2=12）',
  );
  const unsupported = await expectArchiveError(
    extractZipArchive(buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 9 }]), { targetDir: target }),
    'unsupported_method',
    'deflate64=9',
  );
  assert.ok(/方法 9/.test(unsupported.message), '错误信息必须点名压缩方法');
  console.log('  ok ⑤ 加密 / ZIP64 / 未知方法 拒绝（码明确、文案点名）');
}

async function testLimits(): Promise<void> {
  const temp = makeTempDir('acf-runtime-archive-');
  try {
    const target = path.join(temp.root, 'out');
    // ⑥-1 条目数
    await expectArchiveError(
      extractZipArchive(
        buildZip([
          { name: 'a.txt', data: Buffer.from('a'), method: 0 },
          { name: 'b.txt', data: Buffer.from('b'), method: 0 },
          { name: 'c.txt', data: Buffer.from('c'), method: 0 },
        ]),
        { targetDir: target, maxEntries: 2 },
      ),
      'too_large',
      '条目数超限',
    );
    // ⑥-2 单文件声明尺寸（声明值也是攻击者可控，写出前就判）
    const entryTooLarge = await expectArchiveError(
      extractZipArchive(buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 0, declaredUncompressed: 10 * 1024 * 1024 }]), {
        targetDir: target,
        maxEntryBytes: 1024,
      }),
      'too_large',
      '单文件声明超限',
    );
    assert.ok(/单文件上限/.test(entryTooLarge.message), '文案必须说明是单文件上限');
    // ⑥-3 压缩比（zip 炸弹的最小形态：高度可压缩的大内容）
    const bomb = Buffer.alloc(64 * 1024, 'a');
    await expectArchiveError(
      extractZipArchive(buildZip([{ name: 'bomb.bin', data: bomb, method: 8 }]), {
        targetDir: target,
        maxCompressionRatio: 100,
      }),
      'compression_ratio',
      '压缩比超限',
    );
    // ⑥-4 整个归档解压后的实际总字节（即使逐文件都不超限）
    const chunk = Buffer.alloc(2 * 1024 * 1024, 'z');
    await expectArchiveError(
      extractZipArchive(
        buildZip([
          { name: 'x1.bin', data: chunk, method: 8 },
          { name: 'x2.bin', data: chunk, method: 8 },
        ]),
        { targetDir: target, maxCompressionRatio: 10_000, maxUncompressedBytes: 2 * 1024 * 1024 },
      ),
      'too_large',
      '整包总字节超限',
    );
    assert.deepStrictEqual(listFiles(target), [], '限额失败不得留下任何文件');
    console.log('  ok ⑥ 条目数 / 单文件 / 压缩比 / 总字节 上限生效');
  } finally {
    temp.cleanup();
  }
}

async function testTruncatedArchive(): Promise<void> {
  const target = path.join(os.tmpdir(), 'acf-runtime-archive-never-created');
  await expectArchiveError(
    extractZipArchive(buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 0 }], { truncateBytes: 12 }), {
      targetDir: target,
    }),
    'bad_archive',
    '截断（EOCD 缺失）',
  );
  await expectArchiveError(
    extractZipArchive(buildZip([{ name: 'a.bin', data: Buffer.from('payload'), method: 0 }], { eocdCentralOffset: 1_000_000 }), {
      targetDir: target,
    }),
    'bad_archive',
    '中央目录越界',
  );
  // 本地头与中央目录都还在，但条目数据被截断（声明尺寸与实际不符）。
  const whole = buildZip([{ name: 'a.bin', data: Buffer.from('payload'), method: 0 }]);
  const dataCut = Buffer.concat([whole.subarray(0, 30 + 5 + 4), whole.subarray(30 + 5 + 4 + 3)]);
  await expectArchiveError(extractZipArchive(dataCut, { targetDir: target }), 'bad_archive', '条目数据越界');
  console.log('  ok ⑦ 截断 / 越界 buffer 拒绝（不按错位偏移读出垃圾）');
}

async function testCrcMismatch(): Promise<void> {
  const target = path.join(os.tmpdir(), 'acf-runtime-archive-never-created');
  await expectArchiveError(
    extractZipArchive(
      buildZip([{ name: 'a.bin', data: Buffer.from('payload'), method: 0, crc32: 0xdeadbeef }]),
      { targetDir: target },
    ),
    'checksum_mismatch',
    'CRC32 不符',
  );
  console.log('  ok ⑧ CRC32 与声明不符 ⇒ checksum_mismatch');
}

async function testExistingSymlinkTargetRejected(): Promise<void> {
  const temp = makeTempDir('acf-runtime-archive-');
  try {
    const target = path.join(temp.root, 'out');
    fs.mkdirSync(target, { recursive: true });
    const victim = path.join(temp.root, 'victim.txt');
    fs.writeFileSync(victim, 'not-to-be-touched');
    fs.symlinkSync(victim, path.join(target, 'evil.txt'));
    await expectArchiveError(
      extractZipArchive(buildZip([{ name: 'evil.txt', data: Buffer.from('overwrite'), method: 0 }]), { targetDir: target }),
      'path_traversal',
      'targetDir 内既有符号链接',
    );
    assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'not-to-be-touched', '不得跟随符号链接写穿到目标目录之外');
    assert.ok(fs.lstatSync(path.join(target, 'evil.txt')).isSymbolicLink(), '既有符号链接不得被替换成普通文件');
    console.log('  ok ⑨ 既有符号链接不对跟随写入（O_EXCL + lstat 预检）');
  } finally {
    temp.cleanup();
  }
}

async function testVerifyExtractedArchive(): Promise<void> {
  const files: ExtractedArchiveFile[] = [
    { path: 'a.bin', bytes: FILE_BIN.length, sha256: sha256Of(FILE_BIN) },
    { path: 'data/b.pak', bytes: FILE_PAK.length, sha256: sha256Of(FILE_PAK) },
  ];
  const ok = verifyExtractedArchive(files, [
    { path: 'a.bin', sha256: sha256Of(FILE_BIN), sizeBytes: FILE_BIN.length },
    { path: './data\\b.pak', sha256: sha256Of(FILE_PAK) },
  ]);
  assert.strictEqual(ok.ok, true, '声明与解压结果一致时校验必须通过');
  if (ok.ok) assert.deepStrictEqual(ok.extraPaths, [], '全部文件已声明时没有多余文件');

  const extra = verifyExtractedArchive(files, [{ path: 'a.bin', sha256: sha256Of(FILE_BIN) }]);
  assert.strictEqual(extra.ok, true);
  if (extra.ok) assert.deepStrictEqual(extra.extraPaths, ['data/b.pak'], '未声明文件要如实回报');

  const mismatched = verifyExtractedArchive(files, [{ path: 'a.bin', sha256: sha256Of(Buffer.from('other')) }]);
  assert.strictEqual(mismatched.ok, false, 'sha256 不符必须失败');
  if (!mismatched.ok) assert.ok(/sha256/.test(mismatched.message));

  const missing = verifyExtractedArchive(files, [{ path: 'missing.bin', sha256: sha256Of(FILE_BIN) }]);
  assert.strictEqual(missing.ok, false, '声明了却没解出必须失败');
  if (!missing.ok) assert.ok(/没有/.test(missing.message));

  const wrongSize = verifyExtractedArchive(files, [{ path: 'a.bin', sha256: sha256Of(FILE_BIN), sizeBytes: FILE_BIN.length + 1 }]);
  assert.strictEqual(wrongSize.ok, false, 'sizeBytes 不符必须失败');
  if (!wrongSize.ok) assert.ok(/字节数/.test(wrongSize.message));
  console.log('  ok ⑩ 逐文件 sha256 / sizeBytes / 缺失 / 多余 判定');
}

async function testSwapExtractedArchive(): Promise<void> {
  const temp = makeTempDir('acf-runtime-archive-');
  try {
    // target 子目录形态：一次 rename，旧目标被整体替换。
    const stagingRoot = path.join(temp.root, 'stage', 'unpacked');
    fs.mkdirSync(path.join(stagingRoot, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(stagingRoot, 'nested', 'new.txt'), 'new');
    const finalDir = path.join(temp.root, 'revision');
    fs.mkdirSync(path.join(finalDir, 'target', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(finalDir, 'target', 'nested', 'old.txt'), 'old');
    const swapped = await swapExtractedArchive({
      stagingRoot,
      finalDir: path.join(finalDir, 'target'),
      target: 'target',
    });
    assert.deepStrictEqual(swapped.movedPaths, ['target']);
    assert.ok(!fs.existsSync(path.join(finalDir, 'target', 'nested', 'old.txt')), '旧目标必须被替换');
    assert.strictEqual(fs.readFileSync(path.join(finalDir, 'target', 'nested', 'new.txt'), 'utf8'), 'new');

    // target '' 形态：逐顶层子项迁移，既有同名目录被接管。
    const stagingRoot2 = path.join(temp.root, 'stage2', 'unpacked');
    fs.mkdirSync(path.join(stagingRoot2, 'chrome-linux64'), { recursive: true });
    fs.writeFileSync(path.join(stagingRoot2, 'chrome-linux64', 'chrome'), 'bin');
    const finalDir2 = path.join(temp.root, 'revision2');
    fs.mkdirSync(path.join(finalDir2, 'chrome-linux64'), { recursive: true });
    fs.writeFileSync(path.join(finalDir2, 'chrome-linux64', 'stale.bin'), 'stale');
    const swapped2 = await swapExtractedArchive({ stagingRoot: stagingRoot2, finalDir: finalDir2, target: '' });
    assert.deepStrictEqual(swapped2.removedPaths, ['chrome-linux64'], '同名顶层目录必须如实回报被接管');
    assert.strictEqual(fs.readFileSync(path.join(finalDir2, 'chrome-linux64', 'chrome'), 'utf8'), 'bin');
    assert.ok(!fs.existsSync(path.join(finalDir2, 'chrome-linux64', 'stale.bin')), '旧内容不得残留');
    console.log('  ok ⑪ staging → revision 换入（单次 rename / 顶层子项迁移）');
  } finally {
    temp.cleanup();
  }
}

function testRelativePathNormalization(): void {
  const cases: ReadonlyArray<readonly [unknown, string | null]> = [
    ['', ''],
    ['.', ''],
    ['./', ''],
    ['chromium_headless_shell-1255', 'chromium_headless_shell-1255'],
    ['a/b/c', 'a/b/c'],
    ['a\\b\\c', 'a/b/c'],
    ['../evil', null],
    ['a/../../evil', null],
    ['/etc/passwd', null],
    ['C:\\Windows', null],
    ['C:evil', null],
    ['evil\u0000', null],
    [42, null],
    [undefined, null],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(
      normalizeArchiveRelativePath(input),
      expected,
      `normalizeArchiveRelativePath(${JSON.stringify(input)}) 必须是 ${String(expected)}`,
    );
  }
  console.log('  ok ⑫ 相对路径归一（清单 target / contents.path 同口径）');
}

/* ───────────────────────── §2 provisioner 集成 ───────────────────────── */

const RUNTIME = 'playwright';
const REVISION = 'chromium_headless_shell-1255';
const CHROME_BODY = pseudoRandomBytes(3_584, 0x0f0f_0f0f);
const PAK_BODY = pseudoRandomBytes(4_096, 0x5151_5151);
const PLAIN_BODY = pseudoRandomBytes(256, 0x7a7a_7a7a);

interface StubServer {
  url: string;
  hits: Map<string, number>;
  close: () => Promise<void>;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

async function startStub(handler: Handler): Promise<StubServer> {
  const hits = new Map<string, number>();
  const server = http.createServer((req, res) => {
    const key = (req.url ?? '/').split('?')[0];
    hits.set(key, (hits.get(key) ?? 0) + 1);
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  return {
    url: `http://127.0.0.1:${String(addr.port)}`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

interface Workspace {
  root: string;
  userData: string;
  manifestPath: string;
  cleanup: () => void;
}

function makeWorkspace(): Workspace {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-runtime-archive-provision-'));
  const userData = path.join(root, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  return {
    root,
    userData,
    manifestPath: path.join(root, 'runtime-manifest.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function revisionDir(ws: Workspace): string {
  return path.join(ws.userData, 'runtime', RUNTIME, REVISION);
}

/** 归档内容（相对归档根）→ 解压后落在 revision 目录里的路径。 */
function archiveContents(): Array<{ path: string; sha256: string; sizeBytes: number }> {
  return [
    { path: 'chrome-headless-shell-linux64/chrome-headless-shell', sha256: sha256Of(CHROME_BODY), sizeBytes: CHROME_BODY.length },
    { path: 'chrome-headless-shell-linux64/resources.pak', sha256: sha256Of(PAK_BODY), sizeBytes: PAK_BODY.length },
  ];
}

function buildRuntimeZip(): Buffer {
  return buildZip([
    { name: 'chrome-headless-shell-linux64/', data: Buffer.alloc(0), method: 0, externalAttrs: 0o040755 << 16 },
    { name: 'chrome-headless-shell-linux64/chrome-headless-shell', data: CHROME_BODY, method: 8, externalAttrs: 0o100755 << 16 },
    { name: 'chrome-headless-shell-linux64/resources.pak', data: PAK_BODY, method: 8 },
    { name: 'chrome-headless-shell-linux64/resources/', data: Buffer.alloc(0), method: 0, externalAttrs: 0o040755 << 16 },
  ]);
}

function makeProvisioner(ws: Workspace): RuntimeProvisioner {
  return new RuntimeProvisioner({
    userDataDir: ws.userData,
    manifestPath: ws.manifestPath,
    progressIntervalMs: 0,
  });
}

function stagingResidue(ws: Workspace): string[] {
  const runtimeRoot = path.join(ws.userData, 'runtime', RUNTIME);
  if (!fs.existsSync(runtimeRoot)) return [];
  return fs.readdirSync(runtimeRoot).filter((name) => name.startsWith('.staging-') || name.includes('.part'));
}

async function testArchiveProvisionSuccess(): Promise<void> {
  const ws = makeWorkspace();
  const zip = buildRuntimeZip();
  const stub = await startStub((req, res) => {
    const key = (req.url ?? '/').split('?')[0];
    if (key === '/chromium.zip') {
      res.writeHead(200, { 'content-length': String(zip.length) });
      res.end(zip);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not found"}');
  });
  try {
    fs.writeFileSync(
      ws.manifestPath,
      JSON.stringify({
        runtime: RUNTIME,
        revision: REVISION,
        files: [
          {
            type: 'archive',
            name: 'chromium.zip',
            url: stub.url + '/chromium.zip',
            sha256: sha256Of(zip),
            sizeBytes: zip.length,
            contents: archiveContents(),
          },
        ],
      }),
    );
    const provisioner = makeProvisioner(ws);
    assert.strictEqual(provisioner.readyDir(RUNTIME), null, '下载前 readyDir 必须是 null');

    const outcome = await provisioner.ensure(RUNTIME);
    assert.strictEqual(outcome.ok, true, `archive 条目 ensure 必须成功：${outcome.ok ? '' : outcome.message}`);
    if (!outcome.ok) return;
    assert.strictEqual(outcome.dir, revisionDir(ws));
    assert.strictEqual(outcome.files, 2, 'files = 解压出的文件数');
    assert.strictEqual(outcome.reused, false);

    // 落盘断言：内容与 sha256，不是一个"看起来有文件"的空壳。
    const chromePath = path.join(revisionDir(ws), 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    assert.ok(fs.readFileSync(chromePath).equals(CHROME_BODY), 'chrome 二进制必须逐字节落盘');
    assert.strictEqual(fs.readFileSync(chromePath).length, CHROME_BODY.length);
    assert.strictEqual(
      sha256Of(fs.readFileSync(path.join(revisionDir(ws), 'chrome-headless-shell-linux64', 'resources.pak'))),
      sha256Of(PAK_BODY),
      'pak 的 sha256 必须与清单声明一致',
    );
    if (process.platform !== 'win32') {
      assert.strictEqual(
        fs.statSync(chromePath).mode & 0o777,
        0o755,
        '解压后的可执行位必须保留（playwright 起进程需要 +x）',
      );
    }

    // zip 不应留在 revision 目录（只有解压产物）；staging/.part 不得残留。
    assert.deepStrictEqual(
      fs.readdirSync(revisionDir(ws)).sort(),
      ['chrome-headless-shell-linux64'],
      'revision 目录里只能有解压产物（zip 必须清掉）',
    );
    assert.deepStrictEqual(stagingResidue(ws), [], '不得残留 staging / .part');

    const snap = provisioner.snapshot(RUNTIME);
    assert.strictEqual(snap.status, 'ready');
    assert.strictEqual(snap.dir, revisionDir(ws));
    assert.strictEqual(snap.total, zip.length);
    assert.strictEqual(snap.received, zip.length, '进度总量 = 归档字节（解压不计入下载进度）');
    console.log('  ok ⑬ archive 条目成功：解到 revision 目录 / 逐文件校验 / 无残留');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testArchiveReuseWithoutRequest(): Promise<void> {
  const ws = makeWorkspace();
  const zip = buildRuntimeZip();
  const stub = await startStub((req, res) => {
    const key = (req.url ?? '/').split('?')[0];
    if (key === '/chromium.zip') {
      res.writeHead(200, { 'content-length': String(zip.length) });
      res.end(zip);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    fs.writeFileSync(
      ws.manifestPath,
      JSON.stringify({
        runtime: RUNTIME,
        revision: REVISION,
        files: [
          {
            type: 'archive',
            name: 'chromium.zip',
            url: stub.url + '/chromium.zip',
            sha256: sha256Of(zip),
            sizeBytes: zip.length,
            contents: archiveContents(),
          },
        ],
      }),
    );
    const provisioner = makeProvisioner(ws);
    const first = await provisioner.ensure(RUNTIME);
    assert.strictEqual(first.ok, true);
    const hitsAfterFirst = stub.hits.get('/chromium.zip') ?? 0;
    assert.strictEqual(hitsAfterFirst, 1);

    const second = await provisioner.ensure(RUNTIME);
    assert.strictEqual(second.ok, true, '已校验通过的解压产物必须能复用');
    if (second.ok) assert.strictEqual(second.reused, true, '复用必须如实回报');
    assert.strictEqual(stub.hits.get('/chromium.zip') ?? 0, 1, '复用不得再发 HTTP 请求');

    // 篡改一个文件 → 复用判定失效 → 重新下载并修复。
    fs.writeFileSync(path.join(revisionDir(ws), 'chrome-headless-shell-linux64', 'chrome-headless-shell'), 'tampered');
    const third = await provisioner.ensure(RUNTIME);
    assert.strictEqual(third.ok, true, '盘上被篡改时必须重新解压修复');
    assert.strictEqual(stub.hits.get('/chromium.zip') ?? 0, 2, '篡改后必须重新下载');
    assert.ok(
      fs.readFileSync(path.join(revisionDir(ws), 'chrome-headless-shell-linux64', 'chrome-headless-shell')).equals(CHROME_BODY),
      '修复后内容必须与清单一致',
    );
    console.log('  ok ⑭ 复用（不下载）/ 篡改后重新解压修复');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testMixedFileAndArchiveEntries(): Promise<void> {
  const ws = makeWorkspace();
  const zip = buildRuntimeZip();
  const stub = await startStub((req, res) => {
    const key = (req.url ?? '/').split('?')[0];
    if (key === '/chromium.zip') {
      res.writeHead(200, { 'content-length': String(zip.length) });
      res.end(zip);
      return;
    }
    if (key === '/plain.bin') {
      res.writeHead(200, { 'content-length': String(PLAIN_BODY.length) });
      res.end(PLAIN_BODY);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    fs.writeFileSync(
      ws.manifestPath,
      JSON.stringify({
        runtime: RUNTIME,
        revision: REVISION,
        files: [
          { name: 'plain.bin', url: stub.url + '/plain.bin', sha256: sha256Of(PLAIN_BODY), sizeBytes: PLAIN_BODY.length },
          {
            type: 'archive',
            name: 'chromium.zip',
            url: stub.url + '/chromium.zip',
            sha256: sha256Of(zip),
            sizeBytes: zip.length,
            contents: archiveContents(),
          },
        ],
      }),
    );
    const provisioner = makeProvisioner(ws);
    const outcome = await provisioner.ensure(RUNTIME);
    assert.strictEqual(outcome.ok, true);
    if (!outcome.ok) return;
    assert.strictEqual(outcome.files, 3, 'files = 1 个普通文件 + 2 个解压文件（file 条目语义不变）');
    assert.ok(fs.existsSync(path.join(revisionDir(ws), 'plain.bin')), '普通文件条目必须照旧落盘');
    assert.ok(
      fs.readFileSync(path.join(revisionDir(ws), 'plain.bin')).equals(PLAIN_BODY),
      '普通文件条目的内容必须一致',
    );
    assert.ok(
      fs.existsSync(path.join(revisionDir(ws), 'chrome-headless-shell-linux64', 'chrome-headless-shell')),
      'archive 条目必须同时落位',
    );
    assert.strictEqual(stub.hits.get('/plain.bin') ?? 0, 1);
    assert.strictEqual(stub.hits.get('/chromium.zip') ?? 0, 1);
    console.log('  ok ⑮ 混合清单：file 条目 + archive 条目 同时落位');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testArchiveContentMismatch(): Promise<void> {
  const ws = makeWorkspace();
  const zip = buildRuntimeZip();
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'content-length': String(zip.length) });
    res.end(zip);
  });
  try {
    // 归档 sha256 正确、但逐文件声明与归档内容不符（清单与产物不是同一份）。
    fs.writeFileSync(
      ws.manifestPath,
      JSON.stringify({
        runtime: RUNTIME,
        revision: REVISION,
        files: [
          {
            type: 'archive',
            name: 'chromium.zip',
            url: stub.url + '/chromium.zip',
            sha256: sha256Of(zip),
            contents: [
              { path: 'chrome-headless-shell-linux64/chrome-headless-shell', sha256: sha256Of(Buffer.from('wrong')) },
            ],
          },
        ],
      }),
    );
    const provisioner = makeProvisioner(ws);
    const outcome = await provisioner.ensure(RUNTIME);
    assert.strictEqual(outcome.ok, false);
    if (!outcome.ok) {
      assert.strictEqual(outcome.reason, 'integrity', '逐文件校验不符是 integrity（重试同一 URL 无用）');
      assert.strictEqual(outcome.retryable, false, 'integrity 不可重试');
      assert.ok(/sha256|校验/.test(outcome.message), '文案必须点名逐文件校验');
    }
    assert.strictEqual(provisioner.readyDir(RUNTIME), null, '失败后 readyDir 必须仍是 null');
    assert.deepStrictEqual(fs.existsSync(revisionDir(ws)) ? listFiles(revisionDir(ws)) : [], [], '失败必须清理干净');
    assert.deepStrictEqual(stagingResidue(ws), [], '失败后不得残留 staging');
    assert.strictEqual(stub.hits.get('/chromium.zip') ?? 0, 1);
    console.log('  ok ⑯ 逐文件 sha256 不符 ⇒ failed/integrity、干净清理');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function testBrokenArchivesInProvisioner(): Promise<void> {
  const cases: ReadonlyArray<{ label: string; zip: Buffer }> = [
    { label: '截断归档', zip: buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 0 }], { truncateBytes: 12 }) },
    { label: '路径逃逸归档', zip: buildZip([{ name: '../escape.txt', data: Buffer.from('x'), method: 0 }]) },
    { label: '未知方法归档', zip: buildZip([{ name: 'a.bin', data: Buffer.from('x'), method: 12 }]) },
    { label: '符号链接归档', zip: buildZip([{ name: 'link', data: Buffer.from('/etc/passwd'), method: 0, externalAttrs: 0o120777 << 16 }]) },
  ];
  for (const item of cases) {
    const ws = makeWorkspace();
    // sha256 与 sizeBytes 都写"服务端真的会发的字节"：失败必须来自解压闸门，
    // 不是"下载校验发现的"——否则就测错了层。
    const stub = await startStub((req, res) => {
      res.writeHead(200, { 'content-length': String(item.zip.length) });
      res.end(item.zip);
    });
    try {
      fs.writeFileSync(
        ws.manifestPath,
        JSON.stringify({
          runtime: RUNTIME,
          revision: REVISION,
          files: [
            {
              type: 'archive',
              name: 'runtime.zip',
              url: stub.url + '/runtime.zip',
              sha256: sha256Of(item.zip),
              contents: [{ path: 'a.bin', sha256: sha256Of(Buffer.from('x')) }],
            },
          ],
        }),
      );
      const provisioner = makeProvisioner(ws);
      const outcome = await provisioner.ensure(RUNTIME);
      assert.strictEqual(outcome.ok, false, `${item.label} 必须失败`);
      if (!outcome.ok) {
        assert.strictEqual(outcome.reason, 'integrity', `${item.label}：归档违规 → integrity（实际 ${outcome.reason}）`);
        assert.strictEqual(outcome.retryable, false, `${item.label}：不可重试`);
        assert.ok(outcome.message.length > 0);
      }
      assert.strictEqual(provisioner.readyDir(RUNTIME), null);
      assert.deepStrictEqual(fs.existsSync(revisionDir(ws)) ? listFiles(revisionDir(ws)) : [], [], `${item.label}：revision 目录必须干净`);
      assert.deepStrictEqual(stagingResidue(ws), [], `${item.label}：不得残留 staging`);
      assert.strictEqual(fs.existsSync(path.join(ws.userData, 'escape.txt')), false, `${item.label}：不得越界写出`);
    } finally {
      await stub.close();
      ws.cleanup();
    }
  }
  console.log('  ok ⑰ 损坏 / 逃逸 / 未知方法归档 ⇒ failed/integrity、无残留、不越界');
}

async function testArchiveTargetSubdirectory(): Promise<void> {
  const ws = makeWorkspace();
  const zip = buildRuntimeZip();
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'content-length': String(zip.length) });
    res.end(zip);
  });
  try {
    fs.writeFileSync(
      ws.manifestPath,
      JSON.stringify({
        runtime: RUNTIME,
        revision: REVISION,
        files: [
          {
            type: 'archive',
            name: 'chromium.zip',
            url: stub.url + '/chromium.zip',
            sha256: sha256Of(zip),
            target: 'chrome',
            contents: archiveContents(),
          },
        ],
      }),
    );
    const provisioner = makeProvisioner(ws);
    const outcome = await provisioner.ensure(RUNTIME);
    assert.strictEqual(outcome.ok, true);
    assert.deepStrictEqual(
      fs.readdirSync(revisionDir(ws)).sort(),
      ['chrome'],
      'target 形态：解压产物进 revision/<target>，revision 目录只放子目录',
    );
    assert.ok(
      fs.readFileSync(path.join(revisionDir(ws), 'chrome', 'chrome-headless-shell-linux64', 'chrome-headless-shell')).equals(CHROME_BODY),
      'target 子目录里的内容必须正确',
    );
    assert.deepStrictEqual(stagingResidue(ws), [], '不得残留 staging');
    console.log('  ok ⑱ target 子目录形态（单次原子换入）');
  } finally {
    await stub.close();
    ws.cleanup();
  }
}

async function main(): Promise<void> {
  console.log('runtime-archive.selftest');
  // §1 解压器
  await testNormalExtraction();
  await testPathEscapesRejected();
  await testDuplicateEntriesRejected();
  await testEntryTypesRejected();
  await testUnsupportedContainers();
  await testLimits();
  await testTruncatedArchive();
  await testCrcMismatch();
  await testExistingSymlinkTargetRejected();
  await testVerifyExtractedArchive();
  await testSwapExtractedArchive();
  testRelativePathNormalization();
  // §2 provisioner 集成
  await testArchiveProvisionSuccess();
  await testArchiveReuseWithoutRequest();
  await testMixedFileAndArchiveEntries();
  await testArchiveContentMismatch();
  await testBrokenArchivesInProvisioner();
  await testArchiveTargetSubdirectory();
  console.log('runtime-archive.selftest: all assertions passed');
}

main().catch((err) => {
  console.error('runtime-archive.selftest FAILED:', err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
