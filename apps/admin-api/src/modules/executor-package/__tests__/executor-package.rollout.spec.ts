import { ConfigService } from "@nestjs/config";
import axios from "axios";
import { ExecutorPackageService } from "../executor-package.service";
import { ExecutorPackageController } from "../executor-package.controller";
import {
  ExecutorPackage,
  ExecutorPackageStatus,
} from "../executor-package.entity";

// 与主 service spec 同款：executor/users 服务外壳 + axios + URL 守卫 mock。
jest.mock("../../executor/executor.service", () => ({
  ExecutorService: jest.fn(),
}));
jest.mock("../../users/users.service", () => ({ UsersService: class {} }));
jest.mock("axios");
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeExecutorUrl: jest.fn().mockResolvedValue(undefined),
  assertAndPinExecutorUrl: jest
    .fn()
    .mockImplementation(async (raw: string) => ({
      url: new URL(raw),
      pinnedIp: "93.184.216.34",
      pinned: false,
    })),
}));

const TARGETS = Array.from({ length: 100 }, (_, i) => ({
  id: `exec-${i.toString().padStart(3, "0")}`,
  address: `http://exec-${i}:8002`,
  status: "online",
})) as Array<{ id: string; address: string; status: string }>;

const pkg: ExecutorPackage = {
  id: "pkg-001",
  name: "my-executor",
  version: "1.0.0",
  type: "node",
  platform: "linux",
  description: "test",
  filename: "pkg.zip",
  filePath: "/tmp/pkg.zip" as unknown as string,
  originalFilename: "pkg.zip",
  mimeType: "application/zip",
  fileSize: 1024,
  checksum: "abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234",
  status: ExecutorPackageStatus.ACTIVE,
  uploadedBy: "admin",
  createdAt: new Date("2024-01-01"),
  updatedAt: new Date("2024-01-01"),
  projectId: null,
  rolloutStrategy: null,
  rolloutRing: null,
  rolloutPercent: null,
  rolloutState: null,
  rolloutMeta: null,
} as ExecutorPackage;

function makeHarness() {
  const repo = {
    findOne: jest.fn().mockResolvedValue(pkg),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    save: jest.fn(),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === "app.adminApiUrl" ? "http://host:3002/" : "env-token",
    ),
  } as unknown as ConfigService;
  const systemConfig = {
    findOne: jest.fn().mockResolvedValue({ value: "db-token" }),
  };
  const executorService = {
    findPushTargets: jest.fn().mockResolvedValue(TARGETS),
  };
  // 第三参 executorService 留空：退化为纯 push HTTP 链路（axios.post），
  // 与主 service spec 的推送用例装配一致，不走命令队列分支。
  const service = new ExecutorPackageService(repo as never, config, undefined);
  const controller = new ExecutorPackageController(
    service,
    executorService as never,
    config,
    systemConfig as never,
    {} as never,
  );
  return { repo, controller, executorService };
}

describe("W43-F 执行器包灰度推送", () => {
  beforeEach(() => {
    jest.mocked(axios.post).mockClear();
    jest.mocked(axios.post).mockResolvedValue({ data: {} });
  });

  it("percent=100 / ring=100 全量推送，结果落库为 completed", async () => {
    const { repo, controller } = makeHarness();
    await controller.push("pkg-001", { strategy: "percent", percent: 100 });
    expect(axios.post).toHaveBeenCalledTimes(100);
    expect(repo.update).toHaveBeenCalledWith(
      { id: "pkg-001" },
      expect.objectContaining({
        rolloutStrategy: "percent",
        rolloutPercent: 100,
        rolloutState: "completed",
      }),
    );
  });

  it("小比例档位只选确定性子集，重复两次推送集合一致", async () => {
    const { controller } = makeHarness();
    const first = await controller.push("pkg-001", {
      strategy: "percent",
      percent: 10,
    });
    const firstIds = first.map((r) => r.executorId);
    const second = await controller.push("pkg-001", {
      strategy: "percent",
      percent: 10,
    });
    expect(second.map((r) => r.executorId)).toEqual(firstIds);
    expect(firstIds.length).toBeGreaterThan(0);
    expect(firstIds.length).toBeLessThan(100);
  });

  it("ring=canary 与 percent=1 选台一致", async () => {
    const { controller } = makeHarness();
    const ring = await controller.push("pkg-001", {
      strategy: "ring",
      ring: "canary",
    });
    const pct = await controller.push("pkg-001", {
      strategy: "percent",
      percent: 1,
    });
    expect(ring.map((r) => r.executorId)).toEqual(pct.map((r) => r.executorId));
  });

  it("任一台失败即停在当前环：状态 paused、失败目标入审计元信息，不自动回滚", async () => {
    const { repo, controller } = makeHarness();
    // 第一台被选中的执行器推送失败，其余成功。
    jest
      .mocked(axios.post)
      .mockRejectedValueOnce(new Error("install timeout"))
      .mockResolvedValue({ data: {} });

    const results = await controller.push("pkg-001", {
      strategy: "ring",
      ring: "10",
    });
    const failed = results.filter((r) => r.status === "error");
    expect(failed.length).toBeGreaterThan(0);
    const patch = repo.update.mock.calls[0][1] as Record<string, unknown>;
    expect(patch.rolloutState).toBe("paused");
    expect(patch.rolloutStrategy).toBe("ring");
    expect(patch.rolloutRing).toBe("10");
    const meta = patch.rolloutMeta as {
      failed: number;
      failedTargets: unknown[];
    };
    expect(meta.failed).toBe(failed.length);
    expect(meta.failedTargets.length).toBe(failed.length);
    // 不自动回滚：除被选中的目标外，没有向旧版本/其他机器补发降级推送。
    expect(axios.post).toHaveBeenCalledTimes(results.length);
  });

  it("非法 strategy/ring/percent → 400 ROLLOUT_INVALID，且不触达执行器", async () => {
    const { repo, controller } = makeHarness();
    await expect(
      controller.push("pkg-001", { strategy: "ring", ring: "nope" }),
    ).rejects.toMatchObject({
      errorCode: "EXECUTOR_PACKAGE_ROLLOUT_INVALID",
    });
    await expect(
      controller.push("pkg-001", { strategy: "percent", percent: 150 }),
    ).rejects.toMatchObject({
      errorCode: "EXECUTOR_PACKAGE_ROLLOUT_INVALID",
    });
    expect(axios.post).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("旧全量推送（无策略）不改写灰度列", async () => {
    const { repo, controller } = makeHarness();
    await controller.push("pkg-001", {});
    expect(axios.post).toHaveBeenCalledTimes(100);
    expect(repo.update).not.toHaveBeenCalled();
  });
});
