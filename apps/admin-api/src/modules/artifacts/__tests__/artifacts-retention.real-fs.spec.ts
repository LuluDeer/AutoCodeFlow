/**
 * P2-3（本轮）：retention 删除阶段只处理 UUID 形状目录。
 *
 * 旧行为：对 root 下**所有**过期子目录 `rm -rf`，非 UUID 过滤只发生在 DB 回收
 * 阶段。`LOG_ARTIFACT_DIR` 一旦指向共享/误配目录，root 下别的服务的过期子目录
 * 会被直接递归删除（不可逆），事后只剩一条「非 UUID 已清盘」warn。
 *
 * 本 spec 用**真实临时目录**（不 mock fs）钉住：旧 UUID 目录被删 + 旧非 UUID
 * 目录原样保留（含文件）+ 新目录保留 + 根下普通文件不被误删 + DB 回收只针对
 * UUID 目录名。
 *
 * P2（Round 254）：同一每日清理还要 best-effort 清掉 mtime 超过 24h 的
 * `.name.tmp-*` 上传残留；本 spec 用真实文件钉住「旧 tmp 被清、新 tmp 保留、
 * 正式产物（含名字里带 .tmp- 但不带前导点的）不受影响」。
 *
 * P3（Round 255）：root 下 UUID 形状的 symlink 目录必须被 lstat 识别并跳过，
 * 不跟随、不删除链接本身；外部目标目录里的旧正式文件与旧 tmp 必须原样保留。
 *
 * 反证：去掉删除前的 UUID 形状判断（退回旧实现）后，`shared-data/` 会被删掉，
 * 「非 UUID 目录保留」断言立即变红（见报告）。
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { DataSource, Repository } from "typeorm";
import { ArtifactsRetentionService } from "../artifacts-retention.service";
import { TaskExecution } from "../../task/entities/task-execution.entity";
import { ExecutionArtifactRow } from "../entities/execution-artifact.entity";

const NOW = new Date("2026-09-20T03:45:00.000Z");
const DAY_MS = 86_400_000;
/** 40 天前 → 早于 30 天保留期；1 天前 → 保留。 */
const OLD = new Date(NOW.getTime() - 40 * DAY_MS);
const FRESH = new Date(NOW.getTime() - 1 * DAY_MS);

const OLD_EXEC = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const FRESH_EXEC = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
/** 非 UUID 目录 = 误配共享目录里别人的数据（绝不能被删）。 */
const SHARED_DIR = "shared-data";
/** UUID 形状的**普通文件**：形状通过但不是目录，仍不在清理面。 */
const UUID_FILE = "9b2f6f8c-1b0f-4d0e-9a55-3b1d2c4e5f60";

describe("ArtifactsRetentionService —— 真实临时目录：UUID 目录删除与残留 tmp 清理", () => {
  let root: string;
  let execRepo: { update: jest.Mock };
  let indexRepo: { delete: jest.Mock };
  let warnSpy: jest.SpyInstance;
  const originalLogArtifactDir = process.env.LOG_ARTIFACT_DIR;

  const makeService = () =>
    new ArtifactsRetentionService(
      { get: () => 30 } as unknown as ConfigService,
      null,
      execRepo as unknown as Repository<TaskExecution>,
      indexRepo as unknown as Repository<ExecutionArtifactRow>,
      null as unknown as DataSource,
    );

  /** 建目录 + 一个文件，并把「文件 mtime、目录 mtime」都拨到指定时间。 */
  const makeDir = (name: string, at: Date, fileName = "payload.bin") => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, "bytes");
    fs.utimesSync(file, at, at);
    fs.utimesSync(dir, at, at);
    return dir;
  };

  const makeFile = (name: string, at: Date) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, "bytes");
    fs.utimesSync(file, at, at);
    return file;
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "acf-retention-real-"));
    process.env.LOG_ARTIFACT_DIR = root;
    execRepo = { update: jest.fn().mockResolvedValue({ affected: 1 }) };
    indexRepo = { delete: jest.fn().mockResolvedValue({ affected: 1 }) };
    warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
    if (originalLogArtifactDir === undefined) {
      delete process.env.LOG_ARTIFACT_DIR;
    } else {
      process.env.LOG_ARTIFACT_DIR = originalLogArtifactDir;
    }
  });

  it("旧 UUID 目录被删；旧非 UUID 目录/普通文件/新目录原样保留；DB 只清 UUID", async () => {
    const oldDir = makeDir(OLD_EXEC, OLD);
    const sharedDir = makeDir(SHARED_DIR, OLD, "keep.txt");
    const freshDir = makeDir(FRESH_EXEC, FRESH);
    const notes = makeFile("notes.txt", OLD);
    const uuidShapedFile = makeFile(UUID_FILE, OLD);

    const removed = await makeService().cleanupExpiredArtifacts(NOW);

    // 只删了那个过期 UUID 目录
    expect(removed).toBe(1);
    expect(fs.existsSync(oldDir)).toBe(false);
    // 非 UUID 目录（共享/误配目录里别人的数据）原样保留，连内部文件都在
    expect(fs.existsSync(sharedDir)).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, "keep.txt"))).toBe(true);
    // 未过期目录、根下普通文件、UUID 形状的普通文件都不动
    expect(fs.existsSync(freshDir)).toBe(true);
    expect(fs.existsSync(notes)).toBe(true);
    expect(fs.existsSync(uuidShapedFile)).toBe(true);

    // DB 回收只针对 UUID 目录名（= 真正被删的那个 execId）
    const updateArg = execRepo.update.mock.calls[0][0] as {
      id: { value: string[] };
    };
    expect(updateArg.id.value).toEqual([OLD_EXEC]);
    expect(indexRepo.delete.mock.calls[0][0]).toMatchObject({
      executionId: { value: [OLD_EXEC] },
    });

    // 跳过必须留证：一条汇总 warn，带数量与非 UUID 目录名，且不把普通文件算进去
    const warns = warnSpy.mock.calls.map((c) => String(c[0]));
    const skipWarn = warns.filter((m) => m.includes("非 UUID 子目录"));
    expect(skipWarn).toHaveLength(1);
    expect(skipWarn[0]).toContain("1 个");
    expect(skipWarn[0]).toContain(SHARED_DIR);
    expect(skipWarn[0]).not.toContain("notes.txt");
    expect(skipWarn[0]).not.toContain(UUID_FILE);
  });

  it("残留 tmp 清理：超过 24h 的旧 tmp 被清；新 tmp / 正式产物 / 目录不受影响", async () => {
    // 未过期目录（正式产物 1 天前）里放旧、新两个 tmp
    const freshDir = makeDir(FRESH_EXEC, FRESH);
    // 名字里含 `.tmp-` 但不以点开头的正式产物：不是临时文件，绝不能被清
    const keepTmpLike = path.join(freshDir, "keep.tmp-abc.bin");
    fs.writeFileSync(keepTmpLike, "formal");
    fs.utimesSync(keepTmpLike, FRESH, FRESH);

    const oldTmp = path.join(freshDir, ".crashed.tmp-0123456789ab");
    fs.writeFileSync(oldTmp, "partial");
    const oldAt = new Date(NOW.getTime() - 2 * DAY_MS); // 48h 前 > 24h 阈值
    fs.utimesSync(oldTmp, oldAt, oldAt);

    const newTmp = path.join(freshDir, ".inflight.tmp-abcdef012345");
    fs.writeFileSync(newTmp, "partial");
    const newAt = new Date(NOW.getTime() - 60 * 60 * 1000); // 1h 前 < 24h 阈值
    fs.utimesSync(newTmp, newAt, newAt);

    // 写文件会改目录 mtime：拨回 1 天前，确保整目录本身不触发 30d 过期删除
    fs.utimesSync(freshDir, FRESH, FRESH);

    const removed = await makeService().cleanupExpiredArtifacts(NOW);

    // 只清旧 tmp：不删目录、不动新 tmp / 正式产物
    expect(removed).toBe(0);
    expect(fs.existsSync(oldTmp)).toBe(false);
    expect(fs.existsSync(newTmp)).toBe(true);
    expect(fs.existsSync(keepTmpLike)).toBe(true);
    expect(fs.existsSync(path.join(freshDir, "payload.bin"))).toBe(true);
    expect(fs.existsSync(freshDir)).toBe(true);
  });

  it("过期目录里同时有 stale tmp：仍按原始目录/正式产物 mtime 删除（tmp 清理不得续命）", async () => {
    // 目录与正式产物都是 40 天前；里面再放一个 48h 前的崩溃 tmp。
    // 旧顺序「先 sweep tmp 再 newestMtimeMs」会让 unlink 刷新目录 mtime，
    // 从而把已过期目录多留一个 retention 周期；修复后必须在 sweep 前取 mtime。
    const oldDir = makeDir(OLD_EXEC, OLD);
    const oldTmp = path.join(oldDir, ".crashed.tmp-0123456789ab");
    fs.writeFileSync(oldTmp, "partial");
    fs.utimesSync(oldTmp, OLD, OLD);
    fs.utimesSync(oldDir, OLD, OLD);
    const dirMtimeBefore = fs.statSync(oldDir).mtimeMs;

    const removed = await makeService().cleanupExpiredArtifacts(NOW);

    expect(removed).toBe(1);
    expect(fs.existsSync(oldDir)).toBe(false);
    // 目录删除前原始 mtime 确实是过期时间（不是 tmp 清理后的 now）
    expect(dirMtimeBefore).toBeLessThan(NOW.getTime() - 30 * 86_400_000);
  });

  // P3（Round 255）：root 下 UUID 形状的 symlink 目录不得被跟随。旧实现用
  // statSync 判目录：目标目录 mtime 为「新」时不会触发整目录删除，却会进入
  // sweepStaleTmpFiles，顺着链接把**目标目录**里的旧 `.tmp-*` unlink 掉。
  it("root 下 UUID 形状 symlink：不跟随、不删除链接本身，目标目录（旧正式文件+旧 tmp）原样保留；普通旧 tmp 仍清理", async () => {
    const targetRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "acf-retention-symlink-target-"),
    );
    try {
      const targetDir = path.join(targetRoot, "external");
      fs.mkdirSync(targetDir);
      const targetFormal = path.join(targetDir, "external.bin");
      fs.writeFileSync(targetFormal, "formal-bytes");
      fs.utimesSync(targetFormal, OLD, OLD);
      const targetTmp = path.join(targetDir, ".crashed.tmp-0123456789ab");
      fs.writeFileSync(targetTmp, "partial");
      fs.utimesSync(targetTmp, OLD, OLD);
      // 目标目录自身 mtime 保持「新」：旧实现 lstat/stat 跟随链接后会认为目录
      // 未过期，从而进入 sweep 并删掉目标里的旧 tmp（本用例的关键反证点）。
      fs.utimesSync(targetDir, FRESH, FRESH);

      const linkName = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
      const link = path.join(root, linkName);
      fs.symlinkSync(targetDir, link, "dir");

      // 同一轮里放一个正常未过期目录 + 旧 tmp：证明 symlink 防护没有把正常
      // 的残留 tmp 清理路径一并关掉。
      const freshDir = makeDir(FRESH_EXEC, FRESH);
      const normalOldTmp = path.join(freshDir, ".normal.tmp-0123456789ab");
      fs.writeFileSync(normalOldTmp, "partial");
      const oldAt = new Date(NOW.getTime() - 2 * DAY_MS);
      fs.utimesSync(normalOldTmp, oldAt, oldAt);
      fs.utimesSync(freshDir, FRESH, FRESH);

      const removed = await makeService().cleanupExpiredArtifacts(NOW);

      // symlink 条目被跳过：removed 不增加，链接本身保留（仍是 symlink）。
      expect(removed).toBe(0);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      // 外部目标目录完全不动：目录、旧正式文件、旧 tmp 都在且内容不变。
      expect(fs.existsSync(targetDir)).toBe(true);
      expect(fs.existsSync(targetFormal)).toBe(true);
      expect(fs.readFileSync(targetFormal, "utf8")).toBe("formal-bytes");
      expect(fs.existsSync(targetTmp)).toBe(true);
      expect(fs.readFileSync(targetTmp, "utf8")).toBe("partial");
      // 正常目录里的旧 tmp 仍被清理；正常目录本身保留。
      expect(fs.existsSync(normalOldTmp)).toBe(false);
      expect(fs.existsSync(freshDir)).toBe(true);
      // 跳过留证：一条汇总 warn 带数量与链接名。
      const warns = warnSpy.mock.calls.map((c) => String(c[0]));
      const symlinkWarn = warns.filter((m) => m.includes("符号链接条目"));
      expect(symlinkWarn).toHaveLength(1);
      expect(symlinkWarn[0]).toContain("1 个");
      expect(symlinkWarn[0]).toContain(linkName);
    } finally {
      fs.rmSync(targetRoot, { recursive: true, force: true });
    }
  });

  it("root 下 UUID 形状 symlink 指向已过期目录：不 rm 链接本身（removed 不增加），目标原样保留", async () => {
    const targetRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "acf-retention-symlink-old-"),
    );
    try {
      const targetDir = path.join(targetRoot, "expired-external");
      fs.mkdirSync(targetDir);
      const targetFormal = path.join(targetDir, "external.bin");
      fs.writeFileSync(targetFormal, "formal-bytes");
      fs.utimesSync(targetFormal, OLD, OLD);
      const targetTmp = path.join(targetDir, ".crashed.tmp-0123456789ab");
      fs.writeFileSync(targetTmp, "partial");
      fs.utimesSync(targetTmp, OLD, OLD);
      // 目标目录整体已过期：旧实现 statSync 跟随链接后会把链接路径当过期目录
      // `rm -rf`（链接本身被删、removed+1），这正是本用例要钉住的旧行为。
      fs.utimesSync(targetDir, OLD, OLD);

      const linkName = "3f2504e0-4f89-41d3-9a0c-0305e82c3303";
      const link = path.join(root, linkName);
      fs.symlinkSync(targetDir, link, "dir");

      const removed = await makeService().cleanupExpiredArtifacts(NOW);

      expect(removed).toBe(0);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(targetDir)).toBe(true);
      expect(fs.readFileSync(targetFormal, "utf8")).toBe("formal-bytes");
      expect(fs.readFileSync(targetTmp, "utf8")).toBe("partial");
      const warns = warnSpy.mock.calls.map((c) => String(c[0]));
      expect(
        warns.some((m) => m.includes("符号链接条目") && m.includes(linkName)),
      ).toBe(true);
    } finally {
      fs.rmSync(targetRoot, { recursive: true, force: true });
    }
  });

  it("sweepStaleTmpFiles 入口为 symlink 目录：直接返回 0，不清理目标内的旧 tmp", async () => {
    const targetRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "acf-retention-sweep-entry-"),
    );
    try {
      const targetDir = path.join(targetRoot, "external");
      fs.mkdirSync(targetDir);
      const targetTmp = path.join(targetDir, ".crashed.tmp-0123456789ab");
      fs.writeFileSync(targetTmp, "partial");
      fs.utimesSync(targetTmp, OLD, OLD);
      // root 条目已通过一次 lstat，模拟随后、真正调用 sweep 前被替换为
      // symlink 的 TOCTOU 窗口：入口必须再次 lstat 并拒绝进入。
      const link = path.join(root, "3f2504e0-4f89-41d3-9a0c-0305e82c3305");
      fs.symlinkSync(targetDir, link, "dir");

      const service = makeService() as unknown as {
        sweepStaleTmpFiles(dir: string, nowMs: number): Promise<number>;
      };
      const removedTmp = await service.sweepStaleTmpFiles(link, NOW.getTime());

      expect(removedTmp).toBe(0);
      expect(fs.existsSync(targetTmp)).toBe(true);
      expect(fs.readFileSync(targetTmp, "utf8")).toBe("partial");
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    } finally {
      fs.rmSync(targetRoot, { recursive: true, force: true });
    }
  });

  it("目录内 .foo.tmp-* symlink 不删目标、不参与目录 mtime；过期只看正式产物", async () => {
    const targetRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "acf-retention-tmp-link-"),
    );
    try {
      const externalOld = path.join(targetRoot, "external-old.bin");
      fs.writeFileSync(externalOld, "external-old");
      fs.utimesSync(externalOld, OLD, OLD);
      const externalFresh = path.join(targetRoot, "external-fresh.bin");
      fs.writeFileSync(externalFresh, "external-fresh");
      fs.utimesSync(externalFresh, FRESH, FRESH);

      // 目录 A：正式产物 1 天前（保留），内部放旧 tmp symlink 指向外部旧文件；
      // sweep 只能清真实旧 tmp，既不能 unlink symlink，也不能碰目标文件。
      const keepDir = makeDir(FRESH_EXEC, FRESH);
      const tmpLink = path.join(keepDir, ".foo.tmp-0123456789ab");
      fs.symlinkSync(externalOld, tmpLink);
      const normalOldTmp = path.join(keepDir, ".normal.tmp-0123456789ab");
      fs.writeFileSync(normalOldTmp, "partial");
      const oldAt = new Date(NOW.getTime() - 2 * DAY_MS);
      fs.utimesSync(normalOldTmp, oldAt, oldAt);
      fs.utimesSync(keepDir, FRESH, FRESH);

      // 目录 B：正式产物 40 天前（过期），内部 non-tmp symlink 指向外部新文件。
      // 旧 newestMtimeMs 会 stat 跟随、把 FRESH 当目录更新而续命；新实现跳过
      // symlink，按正式产物 mtime 判过期并删除整个真实目录。
      const oldExec = "3f2504e0-4f89-41d3-9a0c-0305e82c3306";
      const oldDir = makeDir(oldExec, OLD);
      const freshLink = path.join(oldDir, "fresh-link.bin");
      fs.symlinkSync(externalFresh, freshLink);
      fs.utimesSync(oldDir, OLD, OLD);

      const removed = await makeService().cleanupExpiredArtifacts(NOW);

      // 目录 A 保留：旧 tmp symlink 原样保留，外部旧目标文件未被删除；真实旧
      // tmp 仍被正常清理。
      expect(fs.existsSync(keepDir)).toBe(true);
      expect(fs.lstatSync(tmpLink).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(externalOld)).toBe(true);
      expect(fs.readFileSync(externalOld, "utf8")).toBe("external-old");
      expect(fs.existsSync(normalOldTmp)).toBe(false);
      // 目录 B 按正式产物 mtime 判过期删除；外部新目标文件不动。
      expect(removed).toBe(1);
      expect(fs.existsSync(oldDir)).toBe(false);
      expect(fs.existsSync(externalFresh)).toBe(true);
      expect(fs.readFileSync(externalFresh, "utf8")).toBe("external-fresh");
    } finally {
      fs.rmSync(targetRoot, { recursive: true, force: true });
    }
  });

  it("根目录不存在 → 返回 0（不抛、不建目录）", async () => {
    process.env.LOG_ARTIFACT_DIR = path.join(root, "does-not-exist");
    await expect(makeService().cleanupExpiredArtifacts(NOW)).resolves.toBe(0);
    expect(fs.existsSync(path.join(root, "does-not-exist"))).toBe(false);
  });
});
