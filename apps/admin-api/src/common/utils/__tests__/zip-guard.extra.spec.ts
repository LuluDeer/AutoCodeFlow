/**
 * SEC-05 — on-disk zip guard coverage slice (owner-cov-zipguard).
 *
 * The existing zip-guard.util.spec.ts exercises the in-memory `assertZipSafe`
 * path; this file targets the streaming ON-DISK path (`assertZipFileSafe`) and
 * its defensive branches, plus the few untested in-memory fail-closed paths.
 * All fixtures are built with the shared `buildZip` byte builder and written
 * to a throwaway temp directory (no binary fixtures checked in).
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import {
  ZipGuardError,
  assertZipFileSafe,
  assertZipSafe,
  parseCentralDirectory,
  resolveZipGuardLimits,
  type ZipGuardLimits,
} from "../zip-guard.util";
import { buildBenignZip, buildZip } from "./zip-samples";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zip-guard-extra-"));
const written: string[] = [];

function onDisk(buf: Buffer, tag: string): string {
  const p = path.join(TMP, `${tag}-${written.length}.zip`);
  fs.writeFileSync(p, buf);
  written.push(p);
  return p;
}

afterAll(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

/** Assert a ZipGuardError with the exact fail-closed reason code. */
function expectViolation(fn: () => unknown, violation: string): void {
  try {
    fn();
    fail(`expected ZipGuardError("${violation}")`);
  } catch (err) {
    expect(err).toBeInstanceOf(ZipGuardError);
    expect((err as ZipGuardError).violation).toBe(violation);
  }
}

const LIMITS: ZipGuardLimits = resolveZipGuardLimits({
  maxRatio: 100,
  maxEntries: 10_000,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalUncompressedBytes: 128 * 1024 * 1024,
  maxNestingDepth: 1,
});

/** EOCD fixed record is 22 bytes; builders here never append a comment. */
const eocd = (z: Buffer): number => z.length - 22;
const cdOff = (z: Buffer): number => z.readUInt32LE(eocd(z) + 16);

/** A small, valid inner archive used as a nested `*.zip` member. */
function innerZip(): Buffer {
  return buildZip([
    { name: "inner.txt", data: Buffer.from("hello from inner") },
  ]);
}

// ---------------------------------------------------------------------------
// assertZipFileSafe — happy paths (whole streaming pipeline)
// ---------------------------------------------------------------------------

describe("zip-guard.util — on-disk assertZipFileSafe: happy paths", () => {
  it("正常磁盘包：读取 EOCD+CD 后返回正确汇总（流式路径全程）", () => {
    const summary = assertZipFileSafe(
      onDisk(buildBenignZip(), "benign"),
      LIMITS,
    );
    expect(summary.entries).toBe(2);
    expect(summary.totalUncompressed).toBeGreaterThan(0);
    expect(summary.totalCompressed).toBeGreaterThan(0);
    expect(summary.nestedZipNames).toEqual([]);
  });

  it("带 EOCD 注释的磁盘包：倒序扫描仍能定位 EOCD", () => {
    const base = buildBenignZip();
    const withComment = Buffer.concat([base, Buffer.from("packaged by CI")]);
    withComment.writeUInt16LE(14, base.length - 2);
    const summary = assertZipFileSafe(onDisk(withComment, "commented"), LIMITS);
    expect(summary.entries).toBe(2);
  });

  it("嵌套 zip（deflate 成员）在磁盘路径一层探测后放行", () => {
    const outer = buildZip([{ name: "inner.zip", data: innerZip() }]);
    const summary = assertZipFileSafe(onDisk(outer, "nested-deflate"), LIMITS);
    expect(summary.entries).toBe(1);
    expect(summary.nestedZipNames).toEqual(["inner.zip"]);
  });

  it("嵌套 zip（stored 成员）走 method=0 分支放行", () => {
    const outer = buildZip([
      { name: "readme.txt", data: Buffer.from("skip me") },
      { name: "inner.zip", data: innerZip(), method: 0 },
    ]);
    const summary = assertZipFileSafe(onDisk(outer, "nested-stored"), LIMITS);
    expect(summary.nestedZipNames).toEqual(["inner.zip"]);
  });

  it("maxNestingDepth=0 时磁盘路径跳过内层探测", () => {
    const outer = buildZip([{ name: "inner.zip", data: innerZip() }]);
    const noProbe = resolveZipGuardLimits({ ...LIMITS, maxNestingDepth: 0 });
    expect(() =>
      assertZipFileSafe(onDisk(outer, "no-probe"), noProbe),
    ).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// assertZipFileSafe — parse / structural fail-closed branches
// ---------------------------------------------------------------------------

describe("zip-guard.util — on-disk assertZipFileSafe: fail-closed", () => {
  it("文件小于 EOCD 固定长度 → unparseable", () => {
    expectViolation(
      () => assertZipFileSafe(onDisk(Buffer.from("tiny"), "tiny"), LIMITS),
      "unparseable",
    );
  });

  it("尾部无 EOCD 签名 → unparseable", () => {
    expectViolation(
      () =>
        assertZipFileSafe(onDisk(Buffer.alloc(100, 0x41), "no-eocd"), LIMITS),
      "unparseable",
    );
  });

  it("zip64 哨兵字段 → unparseable（磁盘 EOCD）", () => {
    const z = Buffer.from(buildBenignZip());
    z.writeUInt32LE(0xffffffff, eocd(z) + 16); // cdOffset sentinel
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "zip64"), LIMITS),
      "unparseable",
    );
  });

  it("CD 越过文件末尾 → unparseable", () => {
    const z = Buffer.from(buildBenignZip());
    z.writeUInt32LE(0x0000ffff, eocd(z) + 12); // cdSize overruns file
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "overrun"), LIMITS),
      "unparseable",
    );
  });

  it("CD 首个记录签名损坏 → unparseable", () => {
    const z = Buffer.from(buildBenignZip());
    z.writeUInt32LE(0xdeadbeef, cdOff(z));
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "bad-cd-sig"), LIMITS),
      "unparseable",
    );
  });

  it("CD 文件名长度越界 → unparseable", () => {
    const z = Buffer.from(
      buildZip([{ name: "a.txt", data: Buffer.from("hi") }]),
    );
    z.writeUInt16LE(0xffff, cdOff(z) + 28); // nameLen overruns cd buffer
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "name-overrun"), LIMITS),
      "unparseable",
    );
  });

  it("CD 遍历终点与 EOCD 声明大小不一致 → unparseable", () => {
    const z = Buffer.from(
      buildZip([{ name: "a.txt", data: Buffer.from("hi") }]),
    );
    z.writeUInt16LE(16, cdOff(z) + 30); // forged extraLen advances `off`
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "size-mismatch"), LIMITS),
      "unparseable",
    );
  });
});

// ---------------------------------------------------------------------------
// assertZipFileSafe — aggregate limits reached through the on-disk path
// ---------------------------------------------------------------------------

describe("zip-guard.util — on-disk assertZipFileSafe: aggregate limits", () => {
  it("条目数超限 → too_many_entries", () => {
    const one = resolveZipGuardLimits({ ...LIMITS, maxEntries: 1 });
    expectViolation(
      () => assertZipFileSafe(onDisk(buildBenignZip(), "too-many"), one),
      "too_many_entries",
    );
  });

  it("压缩比超限 → ratio_exceeded", () => {
    // Declared 10001/100 = 100.01 > limit 100; no 42 MiB allocation needed.
    const z = buildZip([
      {
        name: "b.bin",
        data: Buffer.from("x"),
        declaredUncompressed: 10001,
        declaredCompressed: 100,
      },
    ]);
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "ratio"), LIMITS),
      "ratio_exceeded",
    );
  });

  it("解压总量超限 → total_uncompressed_exceeded", () => {
    const z = buildZip([
      {
        name: "b.bin",
        data: Buffer.from("x"),
        declaredUncompressed: 4096,
        declaredCompressed: 1,
      },
    ]);
    const tight = resolveZipGuardLimits({
      ...LIMITS,
      maxRatio: 1_000_000,
      maxTotalUncompressedBytes: 1024,
    });
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "total"), tight),
      "total_uncompressed_exceeded",
    );
  });

  it("单文件解压大小超限 → single_file_too_large", () => {
    const z = buildZip([
      {
        name: "f.bin",
        data: Buffer.from("hello"),
        declaredUncompressed: 1000,
      },
    ]);
    const tight = resolveZipGuardLimits({
      ...LIMITS,
      maxRatio: 1_000_000,
      maxFileBytes: 100,
      maxTotalUncompressedBytes: 100_000,
    });
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "single-file"), tight),
      "single_file_too_large",
    );
  });
});

// ---------------------------------------------------------------------------
// Nested-zip defensive branches (on disk + in memory)
// ---------------------------------------------------------------------------

describe("zip-guard.util — nested zip fail-closed branches", () => {
  it("内层声明超过 nested-inflate 预算（磁盘）→ nested_zip_too_large", () => {
    // The budget is charged against the nested member's DECLARED uncompressed
    // size in the parent CD (not the inner archive's own entries). 4096 / ~120
    // compressed stays under the ratio limit so the nested check is reached.
    const outer = buildZip([
      {
        name: "inner.zip",
        data: innerZip(),
        method: 0,
        declaredUncompressed: 4096,
      },
    ]);
    const tight = resolveZipGuardLimits({
      ...LIMITS,
      maxNestedInflateBytes: 1024,
    });
    expectViolation(
      () => assertZipFileSafe(onDisk(outer, "nested-large"), tight),
      "nested_zip_too_large",
    );
  });

  it("内层声明超过 nested-inflate 预算（内存）→ nested_zip_too_large", () => {
    const outer = buildZip([
      {
        name: "inner.zip",
        data: innerZip(),
        method: 0,
        declaredUncompressed: 4096,
      },
    ]);
    const tight = resolveZipGuardLimits({
      ...LIMITS,
      maxNestedInflateBytes: 1024,
    });
    expectViolation(() => assertZipSafe(outer, tight), "nested_zip_too_large");
  });

  it("内层 zip 内容损坏（磁盘）→ unparseable 并带 nested 标签", () => {
    const outer = buildZip([
      { name: "inner.zip", data: Buffer.from("not a zip at all"), method: 0 },
    ]);
    try {
      assertZipFileSafe(onDisk(outer, "nested-corrupt"), LIMITS);
      fail("must reject");
    } catch (err) {
      expect((err as ZipGuardError).violation).toBe("unparseable");
      expect((err as Error).message).toContain("corrupt or unreadable");
    }
  });

  it("内层 zip 内容损坏（内存）→ unparseable 重抛为 nested 标签", () => {
    const outer = buildZip([
      { name: "inner.zip", data: Buffer.from("garbage"), method: 0 },
    ]);
    try {
      assertZipSafe(outer, LIMITS);
      fail("must reject");
    } catch (err) {
      expect((err as ZipGuardError).violation).toBe("unparseable");
      expect((err as Error).message).toContain("corrupt or unreadable");
    }
  });

  it("内层非 unparseable 违规（ratio）原样上抛（磁盘）", () => {
    const bomb = buildZip([
      {
        name: "b.bin",
        data: Buffer.from("x"),
        declaredUncompressed: 100_000,
        declaredCompressed: 10,
      },
    ]);
    const outer = buildZip([{ name: "inner.zip", data: bomb, method: 0 }]);
    const wide = resolveZipGuardLimits({
      ...LIMITS,
      maxNestedInflateBytes: 2 * 1024 * 1024,
      maxFileBytes: 2 * 1024 * 1024,
      maxTotalUncompressedBytes: 16 * 1024 * 1024,
    });
    expectViolation(
      () => assertZipFileSafe(onDisk(outer, "nested-ratio"), wide),
      "ratio_exceeded",
    );
  });

  it("local header offset 越界 → 内层不可定位（磁盘 + 内存）", () => {
    const makeOuter = () => {
      const z = Buffer.from(
        buildZip([{ name: "inner.zip", data: innerZip(), method: 0 }]),
      );
      z.writeUInt32LE(0x7fffffff, cdOff(z) + 42);
      return z;
    };
    expectViolation(
      () => assertZipFileSafe(onDisk(makeOuter(), "bad-local-disk"), LIMITS),
      "unparseable",
    );
    expectViolation(() => assertZipSafe(makeOuter(), LIMITS), "unparseable");
  });

  it("local header 签名损坏 → 内层不可定位（磁盘）", () => {
    const z = Buffer.from(
      buildZip([{ name: "inner.zip", data: innerZip(), method: 0 }]),
    );
    const local = z.readUInt32LE(cdOff(z) + 42);
    z.writeUInt32LE(0xdeadbeef, local);
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "bad-local-sig"), LIMITS),
      "unparseable",
    );
  });

  it("声明的 compressed size 越界 → 内层不可定位（磁盘）", () => {
    const z = Buffer.from(
      buildZip([{ name: "inner.zip", data: innerZip(), method: 0 }]),
    );
    z.writeUInt32LE(0x0fffffff, cdOff(z) + 20);
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "bad-comp-size"), LIMITS),
      "unparseable",
    );
  });

  it("method=8 但载荷非 deflate → inflate 失败、内层不可定位（磁盘）", () => {
    const z = Buffer.from(
      buildZip([
        {
          name: "inner.zip",
          data: Buffer.from("definitely not deflate bytes"),
          method: 0,
        },
      ]),
    );
    z.writeUInt16LE(8, cdOff(z) + 10); // flip CD method to deflate
    expectViolation(
      () => assertZipFileSafe(onDisk(z, "bad-inflate"), LIMITS),
      "unparseable",
    );
  });

  it("不支持的压缩方法（bzip2/lzma）→ 内层不可定位（磁盘 + 内存）", () => {
    const makeOuter = () =>
      buildZip([{ name: "inner.zip", data: innerZip(), method: 12 }]);
    expectViolation(
      () => assertZipFileSafe(onDisk(makeOuter(), "bad-method"), LIMITS),
      "unparseable",
    );
    expectViolation(() => assertZipSafe(makeOuter(), LIMITS), "unparseable");
  });

  it("直接以 depth>=16 调用 → nested_zip_too_deep 硬止损", () => {
    const outer = buildZip([{ name: "inner.zip", data: innerZip() }]);
    expectViolation(
      () => assertZipSafe(outer, LIMITS, 16),
      "nested_zip_too_deep",
    );
  });
});

// ---------------------------------------------------------------------------
// In-memory parse branches remaining uncovered by the original spec
// ---------------------------------------------------------------------------

describe("zip-guard.util — in-memory parse leftovers", () => {
  it("CD 记录签名损坏 → parseCentralDirectory unparseable", () => {
    const z = Buffer.from(
      buildZip([{ name: "a.txt", data: Buffer.from("hi") }]),
    );
    z.writeUInt32LE(0xdeadbeef, cdOff(z));
    expectViolation(() => parseCentralDirectory(z), "unparseable");
  });

  it("CD 文件名越界 → parseCentralDirectory unparseable", () => {
    const z = Buffer.from(
      buildZip([{ name: "a.txt", data: Buffer.from("hi") }]),
    );
    z.writeUInt16LE(0xffff, cdOff(z) + 28);
    expectViolation(() => parseCentralDirectory(z), "unparseable");
  });

  it("内存 stored 嵌套成员走 method=0 返回分支", () => {
    const outer = buildZip([
      { name: "inner.zip", data: innerZip(), method: 0 },
    ]);
    expect(() => assertZipSafe(outer, LIMITS)).not.toThrow();
  });

  it("内存 method=8 但载荷非 deflate → inflate 失败、内层不可定位", () => {
    const z = Buffer.from(
      buildZip([
        {
          name: "inner.zip",
          data: Buffer.from("definitely not deflate bytes"),
          method: 0,
        },
      ]),
    );
    z.writeUInt16LE(8, cdOff(z) + 10);
    expectViolation(() => assertZipSafe(z, LIMITS), "unparseable");
  });
});
