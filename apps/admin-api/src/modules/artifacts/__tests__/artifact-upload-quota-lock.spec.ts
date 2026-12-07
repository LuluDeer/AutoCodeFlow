/**
 * P2-2（本轮）：跨实例上传配额互斥。
 *
 * 旧行为：`ArtifactUploadLock` 只做**进程内** Promise 链。两个副本同时上传同一
 * execId 时各自 readdir 到「19 < 20」，然后一起 rename ⇒ 21 个文件，突破
 * MAX_ARTIFACT_COUNT。进程内锁对多副本天然无效（各自的 Map 互不可见）。
 *
 * 修复：`saveArtifact` 在进程内锁之内再包一层
 * `SystemConfigService.withAdvisoryLock('artifacts.upload.<execId>')`（PG 会话级
 * advisory lock），把「计数预检 + 写文件」整体放进跨实例互斥。
 *
 * 本 spec 用**可控假锁**（共享一个 per-key FIFO mutex 的多个 service 实例 =
 * 多个副本）制造交错，钉住：
 *  1. 锁 key 稳定为 `artifacts.upload.<execId>`；
 *  2. 计数预检（readdir）发生在锁**内**——A 持锁写入期间 B 的预检必须还没发生；
 *  3. 成功/抛错都释放锁（抛错后下一次上传不被卡死）；
 *  4. 拿锁失败 fail-closed（不落盘、不降级）；替身缺方法时显式降级为仅进程内锁。
 *
 * 反证：把 `withUploadQuotaLock` 退回直接 `run()` 后，「B 的预检被挡在锁外」
 * 与「并发 2 个只成 1 个」立即变红（见报告）。
 */
// Node 26 的 fs 顶层函数是 lazy getter（不可 spyOn），故用「委托真实实现」的
// 局部 mock 来观测 readdirSync（配额预检）的调用时机。
jest.mock("fs", () => {
  const actual = jest.requireActual("fs");
  return { ...actual, readdirSync: jest.fn(actual.readdirSync) };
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
  const readdirMock = () => fs.readdirSync as unknown as jest.Mock;

  const seed = (n: number) => {
    for (let i = 0; i < n; i += 1) {
      fs.writeFileSync(
        path.join(execDir, `seed-${String(i).padStart(2, "0")}.bin`),
        "x",
      );
    }
  };

  const files = () => fs.readdirSync(execDir).filter((f) => !f.startsWith("."));

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "acf-artifact-quota-"));
    process.env.LOG_ARTIFACT_DIR = tmpRoot;
    execDir = path.join(tmpRoot, EXEC_ID);
    fs.mkdirSync(execDir, { recursive: true });
    readdirMock().mockReset();
    readdirMock().mockImplementation((p: fs.PathLike) => realReaddirSync(p));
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

  it("锁 key 稳定为 artifacts.upload.<execId>，且计数预检在锁内执行", async () => {
    const lock = makeLockServer();
    const svc = buildService(lock);
    const heldDuringPrecheck: boolean[] = [];
    readdirMock().mockImplementation((p: fs.PathLike): string[] => {
      if (String(p) === execDir) {
        heldDuringPrecheck.push(lock.held.has(LOCK_KEY));
      }
      return realReaddirSync(p);
    });

    const buf = Buffer.from("payload");
    const item = await svc.saveArtifact(EXEC_ID, "a.bin", buf, sha(buf));

    expect(item).toMatchObject({ name: "a.bin", size: buf.length });
    // key 稳定（纯函数口径与调用口径一致）
    expect(artifactUploadLockKey(EXEC_ID)).toBe(LOCK_KEY);
    expect(lock.keys).toEqual([LOCK_KEY]);
    // 配额判据（readdir）确实发生在持锁期间
    expect(heldDuringPrecheck).toEqual([true]);
    // 成功路径已释放
    expect(lock.held.size).toBe(0);
    expect(lock.pending).toBe(0);
  });

  it("锁内抛错（sha 不匹配）也释放：错误原样上抛，后续上传不被卡死", async () => {
    const lock = makeLockServer();
    const svc = buildService(lock);

    await expect(
      svc.saveArtifact(
        EXEC_ID,
        "bad.bin",
        Buffer.from("genuine"),
        sha(Buffer.from("other")),
      ),
    ).rejects.toMatchObject({ errorCode: "ARTIFACT_SHA256_MISMATCH" });

    expect(lock.held.size).toBe(0);
    expect(lock.pending).toBe(0);

    // 锁没卡死：同一 key 的下一次上传照常完成
    await expect(
      svc.saveArtifact(EXEC_ID, "ok.bin", Buffer.from("ok")),
    ).resolves.toMatchObject({ name: "ok.bin" });
    expect(lock.keys).toHaveLength(2);
  });

  it("交错：A 持锁写入期间 B 的计数预检被挡在锁外，释放后 B 读到 20 被拒", async () => {
    seed(MAX_ARTIFACT_COUNT - 1); // 19 个
    const lock = makeLockServer();
    // 两个实例 = 两个副本：各自持进程内锁，只有共享的 advisory lock 能互斥。
    const replicaA = buildService(lock);
    const replicaB = buildService(lock);

    const precheckCount = () =>
      (readdirMock().mock.calls as [fs.PathLike][]).filter(
        (c) => String(c[0]) === execDir,
      ).length;

    // 把 A 卡在写 tmp 文件处：此时 A 的预检已完成、锁仍持有。
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let enteredWrite!: () => void;
    const writeEntered = new Promise<void>((resolve) => {
      enteredWrite = resolve;
    });
    const realWriteFile = fs.promises.writeFile;
    jest.spyOn(fs.promises, "writeFile").mockImplementation((async (
      p: fs.PathLike,
      data: string | Uint8Array,
    ) => {
      enteredWrite();
      await writeGate;
      return realWriteFile(p, data);
    }) as unknown as typeof fs.promises.writeFile);

    const pendingA = replicaA.saveArtifact(EXEC_ID, "a.bin", Buffer.from("a"));
    await writeEntered;
    expect(precheckCount()).toBe(1);

    const pendingB = replicaB.saveArtifact(EXEC_ID, "b.bin", Buffer.from("b"));
    // 让 B 跑到「等锁」并确认它没有在锁外做预检
    await new Promise((resolve) => setImmediate(resolve));
    expect(lock.pending).toBe(1);
    expect(precheckCount()).toBe(1);

    releaseWrite();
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
    // 释放后 B 才做预检（第二次 readdir），看到 20 个 → 拒绝
    expect(precheckCount()).toBe(2);
    expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);
  });

  it("拿锁失败 fail-closed：不落盘、不降级为无锁写", async () => {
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
  });
});
