/**
 * P2-2（本轮）：跨实例上传配额互斥；P2（Round 254）：降低上传锁连接占用。
 *
 * 旧行为：`ArtifactUploadLock` 只做**进程内** Promise 链。两个副本同时上传同一
 * execId 时各自 readdir 到「19 < 20」，然后一起 rename ⇒ 21 个文件，突破
 * MAX_ARTIFACT_COUNT。进程内锁对多副本天然无效（各自的 Map 互不可见）。
 *
 * 修复：`saveArtifact` 在进程内锁之内再包一层
 * `SystemConfigService.withAdvisoryLock('artifacts.upload.<execId>')`（PG 会话级
 * advisory lock），把「**权威计数预检 + rename**」整体放进跨实例互斥。
 *
 * Round 254 调整锁范围：昂贵的 writeFile(tmp) 移到两层锁**之外**，advisory
 * lock 只覆盖一次 readdir + rename，不再按 100MB 写盘时长独占 PG 池连接。
 * 本 spec 用**可控假锁**（共享一个 per-key FIFO mutex 的多个 service 实例 =
 * 多个副本）制造交错，钉住：
 *  1. 锁 key 稳定为 `artifacts.upload.<execId>`；
 *  2. writeFile 发生时尚未申请任何锁（锁外写盘）；
 *  3. 只有锁内的第二次 readdir 是权威判据（锁外快速预检仅优化）；
 *  4. 成功/抛错都释放锁（抛错后下一次上传不被卡死）；
 *  5. 拿锁失败 fail-closed（不落盘、不降级）；替身缺方法时显式降级为仅进程内锁；
 *  6. `.name.tmp-*` 不占配额（20 个正式 + tmp 仍判满；19 个正式 + tmp 仍可落 1 个）。
 *  7. P3：锁外快速预检遇非 BadRequest 异常仍可继续；锁内权威检查 fail-closed
 *     （readdir 抛 EACCES 时 saveArtifact reject，目录无新文件）。
 *
 * 反证：把 `withUploadQuotaLock` 退回直接 `run()` 后，「B 的权威预检被挡在锁外」
 * 与「并发 2 个只成 1 个」立即变红；把 writeFile 移回锁内后，「writeFile 在锁外」
 * 断言立即变红（见报告）。
 */
// Node 26 的 fs 顶层函数是 lazy getter（不可 spyOn），故用「委托真实实现」的
// 局部 mock 来观测 readdirSync（配额预检）的调用时机。
jest.mock("fs", () => {
  const actual = jest.requireActual("fs");
  return {
    ...actual,
    existsSync: jest.fn(actual.existsSync),
    readdirSync: jest.fn(actual.readdirSync),
  };
});
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Repository } from "typeorm";
import { ArtifactsService } from "../artifacts.service";
import { SystemConfigService } from "../../config/config.service";
import { ExecutorService } from "../../executor/executor.service";
import { TaskExecution } from "../../task/entities/task-execution.entity";
import { MAX_ARTIFACT_COUNT } from "../artifacts.constants";
import { artifactUploadLockKey } from "../artifact-upload-lock";

const EXEC_ID = "7c9e6679-7425-4de0-9445-4734e6b1cd7e";
const LOCK_KEY = `artifacts.upload.${EXEC_ID}`;
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

/**
 * 可控假锁：语义对齐 `SystemConfigService.withAdvisoryLock` 的 per-key 串行
 * （同一 key 的后来者必须等前一个回调结束），并记录 key / 并发度 / 等待者。
 */
interface LockServer {
  keys: string[];
  maxConcurrent: number;
  pending: number;
  held: Set<string>;
  withAdvisoryLock<T>(key: string, run: () => Promise<T>): Promise<T>;
}

function makeLockServer(): LockServer {
  const tails = new Map<string, Promise<void>>();
  const current = new Map<string, number>();
  const server: LockServer = {
    keys: [],
    maxConcurrent: 0,
    pending: 0,
    held: new Set<string>(),
    async withAdvisoryLock<T>(key: string, run: () => Promise<T>): Promise<T> {
      server.keys.push(key);
      const prev = tails.get(key) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tail = prev.then(() => gate);
      tails.set(key, tail);
      server.pending += 1;
      await prev;
      server.pending -= 1;

      server.held.add(key);
      const now = (current.get(key) ?? 0) + 1;
      current.set(key, now);
      server.maxConcurrent = Math.max(server.maxConcurrent, now);
      try {
        return await run();
      } finally {
        current.set(key, now - 1);
        server.held.delete(key);
        release();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
  return server;
}

const buildService = (locker: unknown, config?: unknown): ArtifactsService =>
  new ArtifactsService(
    {} as unknown as Repository<TaskExecution>,
    null,
    (config ?? { get: () => undefined }) as unknown as ConfigService,
    locker as SystemConfigService,
    {} as unknown as ExecutorService,
  );

describe("ArtifactsService.saveArtifact —— 跨实例配额互斥（P2-2）", () => {
  let tmpRoot: string;
  let execDir: string;
  const originalLogArtifactDir = process.env.LOG_ARTIFACT_DIR;

  const realReaddirSync = jest.requireActual("fs").readdirSync as (
    p: fs.PathLike,
  ) => string[];
  const realExistsSync = jest.requireActual("fs").existsSync as (
    p: fs.PathLike,
  ) => boolean;
  const realWriteFile = jest.requireActual("fs").promises.writeFile as (
    p: fs.PathLike,
    data: string | Uint8Array,
  ) => Promise<void>;
  const realRename = jest.requireActual("fs").promises.rename as (
    from: fs.PathLike,
    to: fs.PathLike,
  ) => Promise<void>;
  const readdirMock = () => fs.readdirSync as unknown as jest.Mock;
  const existsMock = () => fs.existsSync as unknown as jest.Mock;

  const seed = (n: number) => {
    for (let i = 0; i < n; i += 1) {
      fs.writeFileSync(
        path.join(execDir, `seed-${String(i).padStart(2, "0")}.bin`),
        "x",
      );
    }
  };

  const files = () => fs.readdirSync(execDir).filter((f) => !f.startsWith("."));
  const hidden = () => fs.readdirSync(execDir).filter((f) => f.startsWith("."));

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "acf-artifact-quota-"));
    process.env.LOG_ARTIFACT_DIR = tmpRoot;
    execDir = path.join(tmpRoot, EXEC_ID);
    fs.mkdirSync(execDir, { recursive: true });
    readdirMock().mockReset();
    readdirMock().mockImplementation((p: fs.PathLike) => realReaddirSync(p));
    existsMock().mockReset();
    existsMock().mockImplementation((p: fs.PathLike) => realExistsSync(p));
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (originalLogArtifactDir === undefined) {
      delete process.env.LOG_ARTIFACT_DIR;
    } else {
      process.env.LOG_ARTIFACT_DIR = originalLogArtifactDir;
    }
  });

  it("锁 key 稳定；writeFile 在锁外，权威计数预检在锁内", async () => {
    const lock = makeLockServer();
    const svc = buildService(lock);
    const heldDuringPrecheck: boolean[] = [];
    readdirMock().mockImplementation((p: fs.PathLike): string[] => {
      if (String(p) === execDir) {
        heldDuringPrecheck.push(lock.held.has(LOCK_KEY));
      }
      return realReaddirSync(p);
    });
    // 关键断言：writeFile 被调用时，advisory lock 连申请都还没发生。
    const heldAtWrite: number[] = [];
    const lockKeysAtWrite: string[][] = [];
    jest.spyOn(fs.promises, "writeFile").mockImplementation((async (
      p: fs.PathLike,
      data: string | Uint8Array,
    ) => {
      heldAtWrite.push(lock.held.size);
      lockKeysAtWrite.push([...lock.keys]);
      return realWriteFile(p, data);
    }) as unknown as typeof fs.promises.writeFile);

    const buf = Buffer.from("payload");
    const item = await svc.saveArtifact(EXEC_ID, "a.bin", buf, sha(buf));

    expect(item).toMatchObject({ name: "a.bin", size: buf.length });
    // key 稳定（纯函数口径与调用口径一致）
    expect(artifactUploadLockKey(EXEC_ID)).toBe(LOCK_KEY);
    expect(lock.keys).toEqual([LOCK_KEY]);
    // writeFile 在锁外：当时没有任何 advisory lock 被持有，甚至尚未申请。
    expect(heldAtWrite).toEqual([0]);
    expect(lockKeysAtWrite).toEqual([[]]);
    // 第一次 readdir 是锁外快速预检，第二次才是锁内权威检查。
    expect(heldDuringPrecheck).toEqual([false, true]);
    // 成功路径已释放
    expect(lock.held.size).toBe(0);
    expect(lock.pending).toBe(0);
    expect(hidden()).toEqual([]);
  });

  it("锁内抛错（rename 失败）也释放：错误原样上抛，后续上传不被卡死", async () => {
    const lock = makeLockServer();
    const svc = buildService(lock);
    jest
      .spyOn(fs.promises, "rename")
      .mockRejectedValueOnce(new Error("rename failed"));

    await expect(
      svc.saveArtifact(EXEC_ID, "bad.bin", Buffer.from("payload")),
    ).rejects.toThrow("rename failed");

    expect(lock.held.size).toBe(0);
    expect(lock.pending).toBe(0);
    expect(hidden()).toEqual([]);

    // 锁没卡死：同一 key 的下一次上传照常完成
    await expect(
      svc.saveArtifact(EXEC_ID, "ok.bin", Buffer.from("ok")),
    ).resolves.toMatchObject({ name: "ok.bin" });
    expect(lock.keys).toHaveLength(2);
  });

  it("交错：A 持锁 rename 期间 B 的权威预检被挡在锁外，释放后 B 读到 20 被拒", async () => {
    seed(MAX_ARTIFACT_COUNT - 1); // 19 个
    const lock = makeLockServer();
    // 两个实例 = 两个副本：各自持进程内锁，只有共享的 advisory lock 能互斥。
    const replicaA = buildService(lock);
    const replicaB = buildService(lock);

    // 记录每次 readdir 时 `withAdvisoryLock` 已被调用的次数（0=还没申请锁；
    // A/B 各自持进程内锁，这个计数能区分「某副本自己的锁请求」发生在预检前还是后）。
    const precheckLockCallOrder: number[] = [];
    readdirMock().mockImplementation((p: fs.PathLike): string[] => {
      if (String(p) === execDir) {
        precheckLockCallOrder.push(lock.keys.length);
      }
      return realReaddirSync(p);
    });

    // 把 A 卡在锁内 rename 处：此时 A 的写 tmp 与权威预检都已完成、锁仍持有。
    let releaseRename!: () => void;
    const renameGate = new Promise<void>((resolve) => {
      releaseRename = resolve;
    });
    let enteredRename!: () => void;
    const renameEntered = new Promise<void>((resolve) => {
      enteredRename = resolve;
    });
    jest.spyOn(fs.promises, "rename").mockImplementation((async (
      from: fs.PathLike,
      to: fs.PathLike,
    ) => {
      enteredRename();
      await renameGate;
      return realRename(from, to);
    }) as unknown as typeof fs.promises.rename);

    const pendingA = replicaA.saveArtifact(EXEC_ID, "a.bin", Buffer.from("a"));
    let pendingB: Promise<unknown> | null = null;
    const waitFor = async (cond: () => boolean) => {
      const deadline = Date.now() + 2000;
      while (!cond()) {
        if (Date.now() > deadline) throw new Error("waitFor timeout");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    try {
      await renameEntered;
      expect(lock.held.has(LOCK_KEY)).toBe(true);

      pendingB = replicaB.saveArtifact(EXEC_ID, "b.bin", Buffer.from("b"));
      // 等 B 真正进入 advisory lock 等待队列（withAdvisoryLock 被调用即 push key）。
      await waitFor(() => lock.keys.length === 2);
      expect(lock.pending).toBe(1);
      // A：锁外快速预检（0 次请求）+ 锁内权威预检（1 次请求）；
      // B：只完成了锁外快速预检（此时仍只有 A 的 1 次请求），尚未申请自己的锁。
      expect(precheckLockCallOrder).toEqual([0, 1, 1]);

      releaseRename();
      const [resA, resB] = await Promise.allSettled([pendingA, pendingB]);

      expect(resA.status).toBe("fulfilled");
      expect(resB.status).toBe("rejected");
      if (resB.status === "rejected") {
        expect(resB.reason).toMatchObject({
          errorCode: "ARTIFACT_COUNT_LIMIT_REACHED",
        });
      }
      // 跨实例锁把两个回调严格串行（没有重叠执行）
      expect(lock.maxConcurrent).toBe(1);
      expect(lock.held.size).toBe(0);
      // 释放后 B 才做权威预检（第四次 readdir、此时已有 2 次锁请求），看到 20 → 拒绝
      expect(precheckLockCallOrder).toEqual([0, 1, 1, 2]);
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);
      // 被拒的 B 已清理自己的 tmp，不留半截文件
      expect(hidden()).toEqual([]);
    } finally {
      // 断言失败时也必须放行 A/B，避免用例结束后残留异步写盘。
      releaseRename();
      await Promise.allSettled(pendingB ? [pendingA, pendingB] : [pendingA]);
    }
  });

  it("拿锁失败 fail-closed：已写出的 tmp 被清理、不降级为无锁写", async () => {
    const withAdvisoryLock = jest
      .fn()
      .mockRejectedValue(new Error("pg_advisory_lock failed"));
    const svc = buildService({ withAdvisoryLock });

    await expect(
      svc.saveArtifact(EXEC_ID, "never.bin", Buffer.from("x")),
    ).rejects.toThrow("pg_advisory_lock failed");

    expect(withAdvisoryLock).toHaveBeenCalledWith(
      LOCK_KEY,
      expect.any(Function),
    );
    expect(fs.existsSync(path.join(execDir, "never.bin"))).toBe(false);
    expect(files()).toHaveLength(0);
    // 锁外写盘的 tmp 在拿锁失败后必须清掉（500 不留孤儿 tmp）
    expect(hidden()).toEqual([]);
  });

  it("测试替身没有 withAdvisoryLock → 显式降级为仅进程内锁（生产注入恒有该方法）", async () => {
    const svc = buildService({ findOne: jest.fn() });

    await expect(
      svc.saveArtifact(EXEC_ID, "legacy.bin", Buffer.from("legacy")),
    ).resolves.toMatchObject({ name: "legacy.bin", size: 6 });
    expect(files()).toEqual(["legacy.bin"]);
  });

  it("非测试环境（app.nodeEnv=production）缺 withAdvisoryLock → fail-closed，不落盘", async () => {
    const svc = buildService(
      { findOne: jest.fn() },
      {
        get: (key: string) =>
          key === "app.nodeEnv" ? "production" : undefined,
      },
    );

    await expect(
      svc.saveArtifact(EXEC_ID, "must-not-land.bin", Buffer.from("x")),
    ).rejects.toThrow(/跨实例配额锁/);
    expect(files()).toHaveLength(0);
    expect(hidden()).toEqual([]);
  });

  // P3（Round 255）：锁外快速预检保持 best-effort；锁内权威检查 fail-closed。
  // 旧实现两处共用 assertWithinCountCap 且一律吞掉非 BadRequest 异常：readdir
  // 因权限/IO 故障失败时会被当成「目录没满」，配额保护静默失效。
  describe("P3（Round 255）：权威配额检查 fail-closed", () => {
    const eacces = () =>
      Object.assign(
        new Error("EACCES: permission denied, scandir '/artifacts'"),
        { code: "EACCES" },
      );

    it("锁外快速预检 [] → 锁内权威检查 readdir 抛 EACCES → saveArtifact reject，目录无新文件", async () => {
      const lock = makeLockServer();
      const svc = buildService(lock);
      const err = eacces();
      existsMock().mockReturnValue(true);
      readdirMock()
        // 第 1 次 = 锁外快速预检：目录为空，放行
        .mockImplementationOnce(() => [])
        // 第 2 次 = 锁内权威检查：权限故障必须原样抛出（500），不能吞
        .mockImplementationOnce(() => {
          throw err;
        });

      await expect(
        svc.saveArtifact(EXEC_ID, "must-not-land.bin", Buffer.from("x")),
      ).rejects.toBe(err);

      // 两次 readdir 都发生过：快速预检放行后确实走到了锁内权威检查。
      expect(readdirMock()).toHaveBeenCalledTimes(2);
      // 失败后不落正式文件、也不留半截 tmp；advisory lock 已释放。
      expect(files()).toEqual([]);
      expect(hidden()).toEqual([]);
      expect(lock.held.size).toBe(0);
    });

    it("锁外快速预检 readdir 抛 EACCES → best-effort 继续，锁内检查通过后正常落盘", async () => {
      const lock = makeLockServer();
      const svc = buildService(lock);
      existsMock().mockReturnValue(true);
      readdirMock()
        // 第 1 次 = 锁外快速预检：权限故障按 best-effort 吞掉（继续）
        .mockImplementationOnce(() => {
          throw eacces();
        })
        // 第 2 次 = 锁内权威检查：正常读到空目录
        .mockImplementationOnce(() => []);

      await expect(
        svc.saveArtifact(EXEC_ID, "ok.bin", Buffer.from("ok")),
      ).resolves.toMatchObject({ name: "ok.bin", size: 2 });

      expect(readdirMock()).toHaveBeenCalledTimes(2);
      expect(files()).toEqual(["ok.bin"]);
      expect(hidden()).toEqual([]);
    });
  });

  describe("P2（Round 254）：.name.tmp-* 临时文件不占配额", () => {
    it("20 个正式产物 + 崩溃遗留 tmp → 预检按 20 判满，拒绝新正式产物", async () => {
      seed(MAX_ARTIFACT_COUNT);
      fs.writeFileSync(path.join(execDir, ".crashed.tmp-0123456789ab"), "part");
      fs.writeFileSync(path.join(execDir, ".other.tmp-deadbeef00"), "part");
      const lock = makeLockServer();
      const svc = buildService(lock);

      await expect(
        svc.saveArtifact(EXEC_ID, "new.bin", Buffer.from("x")),
      ).rejects.toMatchObject({ errorCode: "ARTIFACT_COUNT_LIMIT_REACHED" });

      // 正式产物仍是 20 个；遗留 tmp 不是本次上传的，不得被顺手清掉
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);
      expect(hidden()).toHaveLength(2);
      // 快速预检在锁外就拒绝：连锁都没申请、也不会白写 tmp
      expect(lock.keys).toEqual([]);
      expect(fs.existsSync(path.join(execDir, "new.bin"))).toBe(false);
    });

    it("19 个正式产物 + 遗留 tmp → tmp 不占名额，仍允许落 1 个", async () => {
      seed(MAX_ARTIFACT_COUNT - 1);
      fs.writeFileSync(path.join(execDir, ".crashed.tmp-0123456789ab"), "part");
      const svc = buildService(makeLockServer());

      const stored = await svc.saveArtifact(
        EXEC_ID,
        "last.bin",
        Buffer.from("last"),
      );

      expect(stored).toMatchObject({ name: "last.bin", size: 4 });
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);
      expect(hidden()).toHaveLength(1);
    });

    it("20 个正式产物 + 遗留 tmp → 同名重传仍成功且不占新名额", async () => {
      seed(MAX_ARTIFACT_COUNT);
      fs.writeFileSync(path.join(execDir, ".crashed.tmp-0123456789ab"), "part");
      const svc = buildService(makeLockServer());

      await expect(
        svc.saveArtifact(EXEC_ID, "seed-00.bin", Buffer.from("new")),
      ).resolves.toMatchObject({ name: "seed-00.bin", size: 3 });
      expect(fs.readFileSync(path.join(execDir, "seed-00.bin"), "utf8")).toBe(
        "new",
      );
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);
      expect(hidden()).toHaveLength(1);
    });
  });
});
