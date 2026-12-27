import { BadRequestException, NotFoundException } from "@nestjs/common";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Request } from "express";
import type { SystemConfigService } from "../../config/config.service";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  EVENT_LOOP_RESOLUTION_MS,
  WORKSPACE_BANNERS_CONFIG_KEY,
  WORKSPACE_BANNERS_MAX_COUNT,
} from "../runtime-ops.types";
import {
  WorkspaceBannersService,
  normalizeBannerActionUrl,
  sanitizeBannerText,
} from "../workspace-banners.service";
import {
  EventLoopWatchdogService,
  type EventLoopHistogramLike,
} from "../event-loop-watchdog.service";
import { StorageHygieneService } from "../storage-hygiene.service";
import { RuntimeOpsController } from "../runtime-ops.controller";

// ─── Test Helpers ───────────────────────────────────────────────────────────

function createInMemorySystemConfig() {
  const store = new Map<string, string>();
  let lockCalls = 0;

  const service = {
    async findOne(key: string) {
      if (!store.has(key)) {
        throw new AppError(ErrorCode.CONFIG_ITEM_NOT_FOUND, { key });
      }
      return {
        key,
        value: store.get(key)!,
        valueType: "json",
        isSecret: false,
      };
    },
    async upsert(dto: { key: string; value?: string }) {
      store.set(dto.key, dto.value ?? "");
      return {
        key: dto.key,
        value: dto.value ?? "",
        valueType: "json",
        isSecret: false,
      };
    },
    async withAdvisoryLock<T>(
      _key: string,
      run: (
        read: (
          configKey: string,
        ) => Promise<{ key: string; value: string } | null>,
      ) => Promise<T>,
    ): Promise<T> {
      lockCalls += 1;
      return run(async (configKey) =>
        store.has(configKey)
          ? { key: configKey, value: store.get(configKey)! }
          : null,
      );
    },
  };

  return {
    service: service as unknown as SystemConfigService,
    store,
    getLockCalls: () => lockCalls,
  };
}

function createFakeAudit() {
  const entries: AuditLogPayload[] = [];
  const service = {
    async log(payload: AuditLogPayload): Promise<void> {
      entries.push(payload);
    },
  };
  return {
    service: service as unknown as AuditService,
    entries,
  };
}

class FakeHistogram implements EventLoopHistogramLike {
  enabled = false;
  resetCalls = 0;
  disableCalls = 0;
  p50Ns = 0;
  p95Ns = 0;
  p99Ns = 0;
  min = 0;
  max = 0;
  mean = 0;
  count = 0;

  enable(): boolean {
    this.enabled = true;
    return true;
  }

  disable(): boolean {
    this.enabled = false;
    this.disableCalls += 1;
    return true;
  }

  reset(): void {
    this.resetCalls += 1;
    this.p50Ns = 0;
    this.p95Ns = 0;
    this.p99Ns = 0;
    this.min = 0;
    this.max = 0;
    this.mean = 0;
    this.count = 0;
  }

  percentile(p: number): number {
    if (p === 50) return this.p50Ns;
    if (p === 95) return this.p95Ns;
    if (p === 99) return this.p99Ns;
    return this.p50Ns;
  }
}

// ─── WorkspaceBannersService Tests ──────────────────────────────────────────

describe("WorkspaceBannersService", () => {
  const fixedNow = new Date("2026-12-27T10:00:00.000Z");
  const actor = { userId: 7, username: "ops-admin", ip: "10.0.0.15" };

  it("支持 CRUD 持久化至 system_configs、时间窗过滤与角色隔离，并写入审计日志", async () => {
    const cfg = createInMemorySystemConfig();
    const audit = createFakeAudit();
    const svc = new WorkspaceBannersService(
      cfg.service,
      audit.service,
      () => fixedNow,
    );

    const activeAll = await svc.create(
      {
        title: "数据库例行维护",
        message: "将于 **02:00–03:00** 维护，期间暂停提交。",
        severity: "warning",
        audience: "all",
        startsAt: "2026-12-27T09:00:00.000Z",
        endsAt: "2026-12-27T12:00:00.000Z",
        actionLabel: "查看公告",
        actionUrl: "/settings",
      },
      actor,
    );

    const activeAdminOnly = await svc.create(
      {
        title: "旧模型即将下线",
        message: "请管理员尽快完成路由切换。",
        severity: "danger",
        audience: "admin",
        startsAt: "2026-12-27T10:00:00.000Z", // 边界：startsAt === now
        endsAt: "2026-12-27T10:00:00.000Z", // 边界：endsAt === now
      },
      actor,
    );

    const scheduledFuture = await svc.create(
      {
        title: "下周升级预告",
        message: "提前通知。",
        severity: "info",
        audience: "user",
        startsAt: "2026-12-28T00:00:00.000Z",
      },
      actor,
    );

    const expiredPast = await svc.create(
      {
        title: "已过期公告",
        message: "昨日维护已完成。",
        severity: "info",
        audience: "all",
        endsAt: "2026-12-27T09:59:59.000Z",
      },
      actor,
    );

    expect(cfg.store.has(WORKSPACE_BANNERS_CONFIG_KEY)).toBe(true);
    expect(cfg.getLockCalls()).toBe(4);
    expect(scheduledFuture.status).toBe("scheduled");
    expect(expiredPast.status).toBe("expired");

    // 管理员可见 all + admin，且按 danger > warning 排序
    const forAdmin = await svc.listActiveForRole(UserRole.ADMIN, fixedNow);
    expect(forAdmin.map((b) => b.id)).toEqual([
      activeAdminOnly.id,
      activeAll.id,
    ]);

    // 普通用户仅见 all（不含 admin-only、不含未开始、不含已过期）
    const forUser = await svc.listActiveForRole(UserRole.USER, fixedNow);
    expect(forUser.map((b) => b.id)).toEqual([activeAll.id]);

    // 更新：停用 activeAll
    const updated = await svc.update(
      activeAll.id,
      { enabled: false, title: "数据库例行维护（已取消）" },
      actor,
    );
    expect(updated.status).toBe("disabled");
    expect(updated.title).toBe("数据库例行维护（已取消）");
    expect(await svc.listActiveForRole(UserRole.USER, fixedNow)).toEqual([]);

    // 删除
    const removed = await svc.remove(activeAdminOnly.id, actor);
    expect(removed).toEqual({ deleted: true, id: activeAdminOnly.id });

    // 审计覆盖 create / update / delete
    const actions = audit.entries.map((e) => e.action);
    expect(actions).toEqual([
      "runtime_ops.banner.create",
      "runtime_ops.banner.create",
      "runtime_ops.banner.create",
      "runtime_ops.banner.create",
      "runtime_ops.banner.update",
      "runtime_ops.banner.delete",
    ]);
    expect(audit.entries[0].userId).toBe(7);
    expect(audit.entries[0].username).toBe("ops-admin");
    expect(audit.entries[0].ip).toBe("10.0.0.15");
  });

  it("自动净化脚本标签与危险 Markdown 链接，并校验非法时间窗与 URL", async () => {
    expect(
      sanitizeBannerText("<script>alert(1)</script><b>重要通知</b>", {
        allowNewlines: false,
        maxLength: 120,
      }),
    ).toBe("重要通知");
    expect(
      sanitizeBannerText("点击[这里](javascript:alert(1))查看 **详情**", {
        allowNewlines: true,
        maxLength: 500,
      }),
    ).toBe("点击这里查看 **详情**");

    // Nested obfuscated HTML tags and leftover angle brackets must not survive
    const nested = sanitizeBannerText(
      "<scr<b>ipt>alert(1)</scr<b>ipt>安全公告<scr<scr<b>ipt>ipt>x</scr<scr<b>ipt>ipt>",
      { allowNewlines: false, maxLength: 200 },
    );
    expect(nested).toBe("安全公告");
    expect(nested).not.toContain("<");
    expect(nested).not.toContain(">");

    const unclosed = sanitizeBannerText("提示 <script src=//evil", {
      allowNewlines: false,
      maxLength: 200,
    });
    expect(unclosed).not.toContain("<");
    expect(unclosed).toContain("&lt;script");

    expect(normalizeBannerActionUrl("/runtime-ops")).toBe("/runtime-ops");
    expect(normalizeBannerActionUrl("https://status.example.com/notice")).toBe(
      "https://status.example.com/notice",
    );
    expect(() => normalizeBannerActionUrl("javascript:alert(1)")).toThrow(
      BadRequestException,
    );
    expect(() => normalizeBannerActionUrl("//evil.example.com")).toThrow(
      BadRequestException,
    );

    const cfg = createInMemorySystemConfig();
    const svc = new WorkspaceBannersService(cfg.service, null, () => fixedNow);

    await expect(
      svc.create({
        title: "<script>alert(1)</script>",
        message: "正文正常",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });

    await expect(
      svc.create({
        title: "非法时间窗",
        message: "开始晚于结束",
        startsAt: "2026-12-28T10:00:00.000Z",
        endsAt: "2026-12-27T10:00:00.000Z",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
  });

  it("强制执行 30 条上限，且更新/删除不存在 ID 时抛 404", async () => {
    const cfg = createInMemorySystemConfig();
    const svc = new WorkspaceBannersService(cfg.service, null, () => fixedNow);

    for (let i = 0; i < WORKSPACE_BANNERS_MAX_COUNT; i += 1) {
      await svc.create({
        title: `公告 #${i + 1}`,
        message: `内容 ${i + 1}`,
      });
    }

    await expect(
      svc.create({
        title: "第 31 条",
        message: "超限",
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });

    await expect(
      svc.update("00000000-0000-4000-8000-000000000000", { enabled: false }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      svc.remove("00000000-0000-4000-8000-000000000000"),
    ).rejects.toThrow(NotFoundException);
  });
});

// ─── EventLoopWatchdogService Tests ─────────────────────────────────────────

describe("EventLoopWatchdogService", () => {
  it("真实 perf_hooks.monitorEventLoopDelay 生命周期完整启停且无句柄泄漏", () => {
    const svc = new EventLoopWatchdogService();
    svc.onModuleInit();

    const snap = svc.getSnapshot();
    expect(snap.monitorActive).toBe(true);
    expect(snap.resolutionMs).toBe(EVENT_LOOP_RESOLUTION_MS);
    expect(snap.memory.heapUsedMb).toBeGreaterThan(0);
    expect(snap.memory.rssMb).toBeGreaterThan(0);
    expect(snap.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(["healthy", "degraded", "stalled"]).toContain(snap.status);

    const afterReset = svc.reset();
    expect(afterReset.stallCount).toBe(0);
    expect(afterReset.lastStallAt).toBeNull();

    svc.onModuleDestroy();
    expect(svc.getSnapshot().monitorActive).toBe(false);
  });

  it("准确区分 healthy / degraded / stalled 并记录滚动卡顿计数与 reset", () => {
    let nowMs = Date.parse("2026-12-27T10:00:00.000Z");
    let hrNs = 1_000_000_000n;
    const hist = new FakeHistogram();

    const svc = new EventLoopWatchdogService({
      probeIntervalMs: 1000,
      histogramFactory: () => hist,
      clock: () => new Date(nowMs),
      hrtimeNs: () => hrNs,
      memoryUsage: () => ({
        heapUsed: 128 * 1024 * 1024,
        heapTotal: 256 * 1024 * 1024,
        rss: 300 * 1024 * 1024,
        external: 16 * 1024 * 1024,
        arrayBuffers: 0,
      }),
      uptimeSec: () => 420.9,
    });

    svc.onModuleInit();
    expect(hist.enabled).toBe(true);

    // 1. healthy
    hist.count = 50;
    hist.min = 1_000_000;
    hist.mean = 5_000_000;
    hist.p50Ns = 4_000_000;
    hist.p95Ns = 18_000_000;
    hist.p99Ns = 30_000_000;
    hist.max = 45_000_000;
    const healthySnap = svc.getSnapshot();
    expect(healthySnap.status).toBe("healthy");
    expect(healthySnap.p99Ms).toBe(30);
    expect(healthySnap.maxMs).toBe(45);
    expect(healthySnap.warnings).toEqual([]);
    expect(healthySnap.memory).toEqual({
      heapUsedMb: 128,
      heapTotalMb: 256,
      rssMb: 300,
      externalMb: 16,
    });
    expect(healthySnap.uptimeSec).toBe(420);

    // 2. degraded（P99 = 140ms > 100ms 且 <= 250ms）
    hist.p95Ns = 110_000_000;
    hist.p99Ns = 140_000_000;
    hist.max = 180_000_000;
    const degradedSnap = svc.getSnapshot();
    expect(degradedSnap.status).toBe("degraded");
    expect(degradedSnap.warnings.length).toBeGreaterThan(0);

    // 3. stalled（探针检测到 1380ms 实际间隔 => 380ms 漂移 > 250ms）
    nowMs += 1380;
    hrNs += 1_380_000_000n;
    svc.runProbeTick();
    const stalledSnap = svc.getSnapshot();
    expect(stalledSnap.status).toBe("stalled");
    expect(stalledSnap.stallCount).toBe(1);
    expect(stalledSnap.recentStallCount).toBe(1);
    expect(stalledSnap.lastStallMs).toBe(380);
    expect(stalledSnap.maxMs).toBe(380);

    // 4. reset 后恢复 healthy 并清空计数
    const resetSnap = svc.reset();
    expect(hist.resetCalls).toBe(1);
    expect(resetSnap.status).toBe("healthy");
    expect(resetSnap.stallCount).toBe(0);
    expect(resetSnap.recentStallCount).toBe(0);
    expect(resetSnap.lastStallAt).toBeNull();

    // 5. destroy 时停用直方图
    svc.onModuleDestroy();
    expect(hist.disableCalls).toBe(1);
    expect(hist.enabled).toBe(false);
  });
});

// ─── StorageHygieneService Tests ────────────────────────────────────────────

describe("StorageHygieneService", () => {
  let sandboxRoot: string;
  let outsideRoot: string;

  beforeEach(async () => {
    sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "acf-runtime-ops-sandbox-"),
    );
    outsideRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "acf-runtime-ops-outside-"),
    );
  });

  afterEach(async () => {
    await fs.rm(sandboxRoot, { recursive: true, force: true });
    await fs.rm(outsideRoot, { recursive: true, force: true });
  });

  it("有界扫描占用、跳过符号链接、拒绝越界路径，并支持确认门控清理与审计", async () => {
    const fixedNow = new Date("2026-12-27T12:00:00.000Z");
    const spillDir = path.join(sandboxRoot, "agent-spill");
    const tempDir = path.join(sandboxRoot, "runtime-temp");
    const escapedDir = path.join(outsideRoot, "do-not-touch");
    const symlinkBucket = path.join(sandboxRoot, "symlink-bucket");

    await fs.mkdir(path.join(spillDir, "nested"), { recursive: true });
    await fs.mkdir(tempDir, { recursive: true });
    await fs.mkdir(escapedDir, { recursive: true });
    await fs.symlink(escapedDir, symlinkBucket);

    // 构造旧文件（3 小时前）、新文件（10 分钟前）、外部目标与内部符号链接
    const oldFile = path.join(spillDir, "nested", "old.log");
    const freshFile = path.join(spillDir, "fresh.log");
    const outsideSecret = path.join(escapedDir, "keep-me.txt");
    const innerSymlink = path.join(spillDir, "link-to-outside.log");

    await fs.writeFile(oldFile, "x".repeat(512), "utf8");
    await fs.writeFile(freshFile, "y".repeat(256), "utf8");
    await fs.writeFile(outsideSecret, "DO_NOT_DELETE", "utf8");
    await fs.symlink(outsideSecret, innerSymlink);

    const threeHoursAgo = new Date(fixedNow.getTime() - 3 * 3600_000);
    const tenMinutesAgo = new Date(fixedNow.getTime() - 10 * 60_000);
    await fs.utimes(oldFile, threeHoursAgo, threeHoursAgo);
    await fs.utimes(freshFile, tenMinutesAgo, tenMinutesAgo);

    const audit = createFakeAudit();
    const svc = new StorageHygieneService(null, audit.service, {
      allowedRoots: [sandboxRoot],
      bucketPaths: {
        "agent-spill": spillDir,
        "ai-media-cache": escapedDir, // 越界：不在 sandboxRoot 内
        "package-upload-tmp": symlinkBucket, // 桶本身是 symlink
        "runtime-temp": tempDir,
      },
      clock: () => fixedNow,
    });

    // 1. 只读扫描
    const footprint = await svc.getFootprint();
    const spillFootprint = footprint.buckets.find(
      (b) => b.id === "agent-spill",
    )!;
    expect(spillFootprint.contained).toBe(true);
    expect(spillFootprint.exists).toBe(true);
    expect(spillFootprint.fileCount).toBe(2);
    expect(spillFootprint.totalBytes).toBe(768);
    expect(spillFootprint.skippedSymlinks).toBe(1);

    const escapedFootprint = footprint.buckets.find(
      (b) => b.id === "ai-media-cache",
    )!;
    expect(escapedFootprint.contained).toBe(false);
    expect(escapedFootprint.fileCount).toBe(0);

    const symlinkBucketFootprint = footprint.buckets.find(
      (b) => b.id === "package-upload-tmp",
    )!;
    expect(symlinkBucketFootprint.contained).toBe(false);

    // 2. 参数门控：olderThanHours < 1 或 dryRun=false 未 confirm=true 均拒绝
    await expect(
      svc.cleanup({ buckets: ["agent-spill"], olderThanHours: 0 }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });

    await expect(
      svc.cleanup({
        buckets: ["agent-spill"],
        olderThanHours: 1,
        dryRun: false,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });

    // 3. 默认 dryRun=true：只预览不删盘
    const preview = await svc.cleanup(
      { buckets: ["agent-spill", "ai-media-cache"], olderThanHours: 1 },
      { userId: 1, username: "admin", ip: "127.0.0.1" },
    );
    expect(preview.dryRun).toBe(true);
    expect(preview.totalCandidateFiles).toBe(1);
    expect(preview.totalCandidateBytes).toBe(512);
    expect(preview.totalDeletedFiles).toBe(0);
    expect(preview.totalReclaimedBytes).toBe(0);
    // 旧文件仍在磁盘
    await expect(fs.stat(oldFile)).resolves.toBeDefined();

    // 4. 真实清理（dryRun=false + confirm=true）
    const executed = await svc.cleanup(
      {
        buckets: ["agent-spill", "ai-media-cache"],
        olderThanHours: 1,
        dryRun: false,
        confirm: true,
      },
      { userId: 1, username: "admin", ip: "127.0.0.1" },
    );
    expect(executed.dryRun).toBe(false);
    expect(executed.totalDeletedFiles).toBe(1);
    expect(executed.totalReclaimedBytes).toBe(512);

    const spillCleanup = executed.buckets.find((b) => b.id === "agent-spill")!;
    expect(spillCleanup.skippedRecentFiles).toBe(1);
    expect(spillCleanup.skippedSymlinks).toBe(1);
    expect(spillCleanup.removedEmptyDirs).toBe(1); // nested/ 空目录顺带移除

    // 磁盘副作用断言：旧文件已删，新文件保留，外部目标与符号链接未被破坏
    await expect(fs.stat(oldFile)).rejects.toThrow();
    await expect(fs.stat(freshFile)).resolves.toBeDefined();
    await expect(fs.readFile(outsideSecret, "utf8")).resolves.toBe(
      "DO_NOT_DELETE",
    );
    await expect(fs.lstat(innerSymlink)).resolves.toBeDefined();
    // 桶根目录本身绝不被删
    await expect(fs.stat(spillDir)).resolves.toBeDefined();

    // 两次清理（预览 + 真实执行）均有审计记录
    expect(audit.entries.length).toBe(2);
    expect(audit.entries[0].action).toBe("runtime_ops.storage.cleanup");
    expect(audit.entries[0].detail?.dryRun).toBe(true);
    expect(audit.entries[1].detail?.dryRun).toBe(false);
    expect(audit.entries[1].detail?.totalDeletedFiles).toBe(1);
  });

  it("目录深度超过 4 层或超出单桶文件上限时标记 truncated 且不越界扫描", async () => {
    const deepBucket = path.join(sandboxRoot, "deep-bucket");
    const depth5Dir = path.join(deepBucket, "d1", "d2", "d3", "d4", "d5");
    await fs.mkdir(depth5Dir, { recursive: true });
    await fs.writeFile(path.join(deepBucket, "d1", "ok.txt"), "ok", "utf8");
    await fs.writeFile(path.join(depth5Dir, "too-deep.txt"), "deep", "utf8");

    const svc = new StorageHygieneService(null, null, {
      allowedRoots: [sandboxRoot],
      bucketPaths: {
        "agent-spill": deepBucket,
        "ai-media-cache": path.join(sandboxRoot, "missing-1"),
        "package-upload-tmp": path.join(sandboxRoot, "missing-2"),
        "runtime-temp": path.join(sandboxRoot, "missing-3"),
      },
      maxDepth: 4,
      maxFilesPerBucket: 5000,
    });

    const fp = await svc.getFootprint();
    const bucket = fp.buckets.find((b) => b.id === "agent-spill")!;
    expect(bucket.truncated).toBe(true);
    expect(bucket.fileCount).toBe(1);
  });
});

// ─── RuntimeOpsController Delegation Smoke ──────────────────────────────────

describe("RuntimeOpsController", () => {
  it("按调用方角色透传活动公告，并透传运维端点请求", async () => {
    const cfg = createInMemorySystemConfig();
    const banners = new WorkspaceBannersService(cfg.service);
    const watchdog = new EventLoopWatchdogService();
    watchdog.onModuleInit();
    const storage = new StorageHygieneService(null, null, {
      allowedRoots: [os.tmpdir()],
      bucketPaths: {
        "agent-spill": path.join(os.tmpdir(), "acf-nonexistent-ctrl-test-1"),
        "ai-media-cache": path.join(os.tmpdir(), "acf-nonexistent-ctrl-test-2"),
        "package-upload-tmp": path.join(
          os.tmpdir(),
          "acf-nonexistent-ctrl-test-3",
        ),
        "runtime-temp": path.join(os.tmpdir(), "acf-nonexistent-ctrl-test-4"),
      },
    });

    const controller = new RuntimeOpsController(banners, watchdog, storage);
    const adminUser: AuthUser = {
      id: 1,
      username: "root",
      email: "root@example.com",
      role: UserRole.ADMIN,
      isActive: true,
    };
    const normalUser: AuthUser = {
      id: 2,
      username: "alice",
      email: "alice@example.com",
      role: UserRole.USER,
      isActive: true,
    };
    const req = { ip: "127.0.0.1" } as unknown as Request;

    await controller.createBanner(
      { title: "管理员专用", message: "仅管理员可见", audience: "admin" },
      adminUser,
      req,
    );
    await controller.createBanner(
      { title: "全员广播", message: "所有成员可见", audience: "all" },
      adminUser,
      req,
    );

    expect((await controller.listActiveBanners(adminUser)).length).toBe(2);
    expect((await controller.listActiveBanners(normalUser)).length).toBe(1);
    expect(controller.getEventLoopSnapshot().monitorActive).toBe(true);
    expect(controller.resetEventLoopSnapshot().stallCount).toBe(0);

    const fp = await controller.getStorageFootprint();
    expect(fp.buckets.length).toBe(4);

    const preview = await controller.cleanupStorage(
      { dryRun: true, olderThanHours: 24 },
      adminUser,
      req,
    );
    expect(preview.dryRun).toBe(true);

    watchdog.onModuleDestroy();
  });
});
