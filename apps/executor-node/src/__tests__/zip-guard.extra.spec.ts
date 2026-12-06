/**
 * 覆盖率补洞（owner-cov-node-util）：zip-guard.ts 的低覆盖分支定向补测。
 *
 * 只新增本文件，不改生产代码 / 已有 spec。所有断言都指向真实实现分支：
 * - parseCentralDirectory 的损坏 / 越界拒绝
 * - assertZipSafe 的嵌套 zip 提取（stored / deflate / 失败 / 深度阀）
 * - getZipGuardLimitsFromEnv 的正/负值钳制
 * - assertZipFileSafe 的流式 CD 审查、nested 探测、guardZipOrThrow 包装
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import {
  assertZipFileSafe,
  assertZipSafe,
  getZipGuardLimitsFromEnv,
  guardZipOrThrow,
  parseCentralDirectory,
  ZipGuardError,
  type ZipGuardLimits,
  type ZipGuardViolation,
} from '../zip-guard';

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

interface EntrySpec {
  name: string;
  data?: Buffer;
  method?: number;
  /** 直接塞进 local 记录的原始字节（用于制造 inflate 失败等异常样件） */
  payload?: Buffer;
  declComp?: number;
  declUncomp?: number;
  cdLocalOffset?: number;
  cdExtra?: Buffer;
  cdComment?: Buffer;
  localSig?: number;
}

interface BuiltZip {
  buf: Buffer;
  cdStart: number;
  locals: number[];
}

/** 可控的 zip 构造器：能单独篡改方法、声明尺寸、本地头等字段。 */
function buildZip(entries: EntrySpec[]): BuiltZip {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  const localOffsets: number[] = [];
  let cursor = 0;

  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = e.data ?? Buffer.alloc(0);
    const method = e.method ?? (e.data ? 8 : 0);
    const stored = e.payload ?? (method === 8 ? zlib.deflateRawSync(data) : Buffer.from(data));
    const comp = e.declComp ?? stored.length;
    const uncomp = e.declUncomp ?? data.length;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(e.localSig ?? 0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp, 18);
    local.writeUInt32LE(uncomp, 22);
    local.writeUInt16LE(name.length, 26);
    localOffsets.push(cursor);
    locals.push(local, name, stored);
    cursor += local.length + name.length + stored.length;

    const cdExtra = e.cdExtra ?? Buffer.alloc(0);
    const cdComment = e.cdComment ?? Buffer.alloc(0);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp, 20);
    cd.writeUInt32LE(uncomp, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(cdExtra.length, 30);
    cd.writeUInt16LE(cdComment.length, 32);
    cd.writeUInt32LE(e.cdLocalOffset ?? localOffsets[localOffsets.length - 1], 42);
    centrals.push(cd, name, cdExtra, cdComment);
  }

  const cdStart = cursor;
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  return { buf: Buffer.concat([...locals, cdBuf, eocd]), cdStart, locals: localOffsets };
}

const LIMITS: ZipGuardLimits = {
  maxRatio: 1_000_000,
  maxEntries: 10_000,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalUncompressedBytes: 128 * 1024 * 1024,
  maxNestingDepth: 1,
};

/** 只构造 EOCD、故意不写 CD——用于制造「内层 zip 不可解析」。 */
function brokenInnerZip(): Buffer {
  const inner = Buffer.alloc(22);
  inner.writeUInt32LE(0x06054b50, 0);
  inner.writeUInt16LE(1, 8);
  inner.writeUInt16LE(1, 10);
  inner.writeUInt32LE(0, 12);
  inner.writeUInt32LE(22, 16);
  return inner;
}

function expectViolation(fn: () => unknown, violation: ZipGuardViolation): void {
  try {
    fn();
    throw new Error(`expected ZipGuardError[${violation}] but call succeeded`);
  } catch (err) {
    expect(err).toBeInstanceOf(ZipGuardError);
    expect((err as ZipGuardError).violation).toBe(violation);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-guard-extra-'));
let fileSeq = 0;
function writeZip(buf: Buffer): string {
  const file = path.join(tmpDir, `case-${fileSeq++}.zip`);
  fs.writeFileSync(file, buf);
  return file;
}
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('zip-guard.extra — parseCentralDirectory 损坏分支', () => {
  it('中央目录记录签名损坏 → unparseable', () => {
    const { buf, cdStart } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    buf.writeUInt32LE(0xdeadbeef, cdStart);
    expectViolation(() => parseCentralDirectory(buf), 'unparseable');
  });

  it('中央目录条目名长度越出缓冲区 → unparseable', () => {
    const { buf, cdStart } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    buf.writeUInt16LE(0xffff, cdStart + 28);
    expectViolation(() => parseCentralDirectory(buf), 'unparseable');
  });

  it('zip64 哨兵（cdSize / cdOffset 两种形态）→ unparseable', () => {
    for (const fieldOffset of [12, 16]) {
      const { buf } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
      const eocd = buf.length - 22;
      buf.writeUInt32LE(0xffffffff, eocd + fieldOffset);
      expectViolation(() => parseCentralDirectory(buf), 'unparseable');
    }
  });

  it('额外字段/注释被正确计入 CD 游标，正常汇总返回', () => {
    const { buf } = buildZip([
      {
        name: 'a.txt',
        data: Buffer.from('hi'),
        cdExtra: Buffer.alloc(4),
        cdComment: Buffer.alloc(3),
      },
    ]);
    const summary = parseCentralDirectory(buf);
    expect(summary.entries).toBe(1);
    expect(summary.nestedZipNames).toEqual([]);
  });
});

describe('zip-guard.extra — assertZipSafe 嵌套 zip 分支', () => {
  it('stored(method=0) 嵌套 zip 被解出并递归审查成功', () => {
    const inner = buildZip([{ name: 'core.txt', data: Buffer.from('payload') }]).buf;
    const outer = buildZip([{ name: 'inner.zip', data: inner, method: 0 }]).buf;
    const summary = assertZipSafe(outer, LIMITS);
    expect(summary.nestedZipNames).toEqual(['inner.zip']);
  });

  it('deflate(method=8) 嵌套 zip 正常 inflate 并递归审查', () => {
    const inner = buildZip([{ name: 'core.txt', data: Buffer.from('payload') }]).buf;
    const outer = buildZip([{ name: 'inner.zip', data: inner, method: 8 }]).buf;
    expect(assertZipSafe(outer, LIMITS).nestedZipNames).toEqual(['inner.zip']);
  });

  it('deflate 载荷损坏 → inflate 失败 → unparseable', () => {
    const outer = buildZip([
      {
        name: 'inner.zip',
        data: Buffer.alloc(6),
        method: 8,
        payload: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
      },
    ]).buf;
    expectViolation(() => assertZipSafe(outer, LIMITS), 'unparseable');
  });

  it('不支持的压缩方法 → fail-closed unparseable', () => {
    const outer = buildZip([
      { name: 'inner.zip', data: Buffer.from('x'), method: 99 },
    ]).buf;
    expectViolation(() => assertZipSafe(outer, LIMITS), 'unparseable');
  });

  it('本地头签名损坏 → 无法定位成员 → unparseable', () => {
    const inner = buildZip([{ name: 'core.txt', data: Buffer.from('x') }]).buf;
    const built = buildZip([{ name: 'inner.zip', data: inner, method: 0 }]);
    built.buf.writeUInt32LE(0xdeadbeef, built.locals[0]);
    expectViolation(() => assertZipSafe(built.buf, LIMITS), 'unparseable');
  });

  it('声明压缩尺寸越出缓冲区 → 无法定位成员 → unparseable', () => {
    const inner = buildZip([{ name: 'core.txt', data: Buffer.from('x') }]).buf;
    const built = buildZip([{ name: 'inner.zip', data: inner, method: 0 }]);
    built.buf.writeUInt32LE(built.buf.length + 100, built.cdStart + 20);
    expectViolation(() => assertZipSafe(built.buf, LIMITS), 'unparseable');
  });

  it('内层 zip 不可解析 → 包装为带成员名的 unparseable', () => {
    const outer = buildZip([
      { name: 'inner.zip', data: brokenInnerZip(), method: 0 },
    ]).buf;
    try {
      assertZipSafe(outer, LIMITS);
      throw new Error('expected failure');
    } catch (err) {
      expect((err as ZipGuardError).violation).toBe('unparseable');
      expect((err as Error).message).toContain('已损坏或不可读');
    }
  });

  it('内层 zip 触发非 unparseable 违规 → 原样抛出', () => {
    const bomb = buildZip([{ name: 'bomb.bin', data: Buffer.alloc(200_000) }]).buf;
    const outer = buildZip([{ name: 'inner.zip', data: bomb, method: 0 }]).buf;
    const strict = { ...LIMITS, maxRatio: 2 };
    expectViolation(() => assertZipSafe(outer, strict), 'ratio_exceeded');
  });

  it('depth>=16 且仍有嵌套成员 → nested_zip_too_deep 安全阀', () => {
    const outer = buildZip([
      { name: 'inner.zip', data: Buffer.from('x'), method: 0 },
    ]).buf;
    expectViolation(
      () => assertZipSafe(outer, { ...LIMITS, maxNestingDepth: 0 }, 16),
      'nested_zip_too_deep',
    );
  });
});

describe('zip-guard.extra — getZipGuardLimitsFromEnv 钳制', () => {
  it('非正值回落默认、合法值透传、depth 允许 0', () => {
    expect(
      getZipGuardLimitsFromEnv({
        ZIP_MAX_RATIO: '0',
        ZIP_MAX_ENTRIES: '-3',
        ZIP_MAX_FILE_BYTES: '1024',
        ZIP_MAX_TOTAL_BYTES: '2048',
        ZIP_MAX_NESTING_DEPTH: '0',
      }),
    ).toEqual({
      maxRatio: 100,
      maxEntries: 10_000,
      maxFileBytes: 1024,
      maxTotalUncompressedBytes: 2048,
      maxNestingDepth: 0,
    });
  });

  it('NaN 回落默认、负 depth 回落默认 depth=1', () => {
    const limits = getZipGuardLimitsFromEnv({
      ZIP_MAX_RATIO: 'bogus',
      ZIP_MAX_ENTRIES: 'bogus',
      ZIP_MAX_FILE_BYTES: 'bogus',
      ZIP_MAX_TOTAL_BYTES: 'bogus',
      ZIP_MAX_NESTING_DEPTH: '-1',
    });
    expect(limits).toEqual({
      maxRatio: 100,
      maxEntries: 10_000,
      maxFileBytes: 512 * 1024 * 1024,
      maxTotalUncompressedBytes: 1024 * 1024 * 1024,
      maxNestingDepth: 1,
    });
  });

  it('正数 depth 透传', () => {
    expect(getZipGuardLimitsFromEnv({ ZIP_MAX_NESTING_DEPTH: '5' }).maxNestingDepth).toBe(5);
  });
});

describe('zip-guard.extra — assertZipFileSafe 流式审查', () => {
  it('正常 zip 从磁盘流式放行并返回汇总', () => {
    const file = writeZip(buildZip([
      { name: 'main.py', data: Buffer.from('print(1)') },
      { name: 'm.pyc', data: Buffer.from('abc') },
    ]).buf);
    const summary = assertZipFileSafe(file, LIMITS);
    expect(summary.entries).toBe(2);
    expect(summary.nestedZipNames).toEqual([]);
  });

  it('zip64 哨兵 → unparseable', () => {
    const { buf } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    const eocd = buf.length - 22;
    buf.writeUInt32LE(0xffffffff, eocd + 12);
    expectViolation(() => assertZipFileSafe(writeZip(buf), LIMITS), 'unparseable');
  });

  it('CD 偏移越出 EOCD → unparseable', () => {
    const { buf } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    const eocd = buf.length - 22;
    buf.writeUInt32LE(eocd + 1, eocd + 16);
    expectViolation(() => assertZipFileSafe(writeZip(buf), LIMITS), 'unparseable');
  });

  it('CD 记录签名损坏 → unparseable', () => {
    const { buf, cdStart } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    buf.writeUInt32LE(0xdeadbeef, cdStart);
    expectViolation(() => assertZipFileSafe(writeZip(buf), LIMITS), 'unparseable');
  });

  it('CD 条目名越界 → unparseable', () => {
    const { buf, cdStart } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    buf.writeUInt16LE(0xffff, cdStart + 28);
    expectViolation(() => assertZipFileSafe(writeZip(buf), LIMITS), 'unparseable');
  });

  it('EOCD 声明的 CD 尺寸与游标不一致 → unparseable', () => {
    const { buf } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    const eocd = buf.length - 22;
    buf.writeUInt32LE(buf.readUInt32LE(eocd + 12) + 5, eocd + 12);
    expectViolation(() => assertZipFileSafe(writeZip(buf), LIMITS), 'unparseable');
  });

  it('单文件声明尺寸超上限 → single_file_too_large', () => {
    const { buf, cdStart } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    buf.writeUInt32LE(1_000_000, cdStart + 24);
    const limits = { ...LIMITS, maxFileBytes: 10, maxTotalUncompressedBytes: 2_000_000, maxRatio: 1e9 };
    expectViolation(() => assertZipFileSafe(writeZip(buf), limits), 'single_file_too_large');
  });

  it('stored / deflate 两种嵌套成员均被递归审查通过', () => {
    const inner = buildZip([{ name: 'core.txt', data: Buffer.from('payload') }]).buf;
    for (const method of [0, 8]) {
      const file = writeZip(buildZip([{ name: 'inner.zip', data: inner, method }]).buf);
      const summary = assertZipFileSafe(file, LIMITS);
      expect(summary.nestedZipNames).toEqual(['inner.zip']);
    }
  });

  it('嵌套成员本地头签名损坏 → unparseable', () => {
    const inner = buildZip([{ name: 'core.txt', data: Buffer.from('x') }]).buf;
    const built = buildZip([{ name: 'inner.zip', data: inner, method: 0 }]);
    built.buf.writeUInt32LE(0xdeadbeef, built.locals[0]);
    expectViolation(() => assertZipFileSafe(writeZip(built.buf), LIMITS), 'unparseable');
  });

  it('嵌套内层 zip 不可解析 → 包装为带成员名的 unparseable', () => {
    const file = writeZip(buildZip([
      { name: 'inner.zip', data: brokenInnerZip(), method: 0 },
    ]).buf);
    try {
      assertZipFileSafe(file, LIMITS);
      throw new Error('expected failure');
    } catch (err) {
      expect((err as ZipGuardError).violation).toBe('unparseable');
      expect((err as Error).message).toContain('已损坏或不可读');
    }
  });

  it('嵌套内层 zip 触发非 unparseable 违规 → 原样抛出', () => {
    const bomb = buildZip([{ name: 'bomb.bin', data: Buffer.alloc(200_000) }]).buf;
    const file = writeZip(buildZip([{ name: 'inner.zip', data: bomb, method: 0 }]).buf);
    expectViolation(
      () => assertZipFileSafe(file, { ...LIMITS, maxRatio: 2 }),
      'ratio_exceeded',
    );
  });

  it('guardZipOrThrow：ZipGuardError 转为带 [violation] 的普通 Error', () => {
    const { buf, cdStart } = buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]);
    buf.writeUInt32LE(0xdeadbeef, cdStart);
    const file = writeZip(buf);
    expect(() => guardZipOrThrow(file)).toThrow(/\[unparseable\]/);
  });

  it('guardZipOrThrow：非 ZipGuardError（文件不存在）原样抛出', () => {
    expect(() => guardZipOrThrow(path.join(tmpDir, 'does-not-exist.zip'))).toThrow(/ENOENT/);
  });

  it('guardZipOrThrow：合法 zip 不抛错', () => {
    const file = writeZip(buildZip([{ name: 'a.txt', data: Buffer.from('hi') }]).buf);
    expect(() => guardZipOrThrow(file)).not.toThrow();
  });

  it('嵌套 deflate 载荷损坏 / 不支持方法 → 从磁盘路径 fail-closed', () => {
    const badDeflate = buildZip([
      {
        name: 'inner.zip',
        data: Buffer.alloc(6),
        method: 8,
        payload: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
      },
    ]).buf;
    expectViolation(
      () => assertZipFileSafe(writeZip(badDeflate), LIMITS),
      'unparseable',
    );

    const badMethod = buildZip([
      { name: 'inner.zip', data: Buffer.from('x'), method: 99 },
    ]).buf;
    expectViolation(
      () => assertZipFileSafe(writeZip(badMethod), LIMITS),
      'unparseable',
    );
  });
});
