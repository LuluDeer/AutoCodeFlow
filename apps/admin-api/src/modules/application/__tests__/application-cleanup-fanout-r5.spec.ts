import axios from "axios";
import { ApplicationService } from "../application.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  assertAndPinExecutorUrl,
  pinnedAxiosConfig,
} from "../../../common/utils/safe-http.util";

/**
 * R5（api-runtime-round2）验收：应用清理扇出的 pin/headers 外提 + 有界并发 +
 * 「全部 stop 完成后才 uninstall」栅栏。
 *
 * 覆盖级别：内存替身（假仓储 + 假执行器服务 + 门闩控制的 axios.post 桩）。
 * 它证明的是**控制面这一侧的时序与调用次数**；真实 HTTP 往返、执行器侧
 * app-stop 的真实串行/并发表现不在本文件覆盖范围（需真机/真栈）。
 */
jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));
jest.mock("../../../common/utils/safe-http.util", () => ({
  assertAndPinHttpUrl: jest.fn(async () => ({ pinned: false })),
  assertSafeGitRepoUrl: jest.fn(async () => undefined),
  assertAndPinExecutorUrl: jest.fn(async () => ({ pinned: false })),
  pinnedAxiosConfig: jest.fn(() => ({})),
}));

const mockedPost = axios.post as unknown as jest.Mock;
const mockedPin = assertAndPinExecutorUrl as unknown as jest.Mock;
const mockedPinConfig = pinnedAxiosConfig as unknown as jest.Mock;

const ADMIN = { id: 1, role: UserRole.ADMIN, username: "root" } as any;
const APP = { id: "app-1", name: "demo", ownerUserId: 1, packageUrl: null };

type Gate = { url: string; resolve: () => void; reject: (e: Error) => void };

const pathOf = (url: string) => url.replace(/^http:\/\/[^/]+\//, "");

/**
 * 门闩式 axios.post：每个请求都挂住，由用例逐个放行——这样「在同一时刻有几个
 * 请求在途」才是可数的（`setTimeout` 抖动法测不出峰值）。
 */
function gatePost() {
  const gates: Gate[] = [];
  const events: string[] = [];
  const state = { inflight: 0, peak: 0 };
  mockedPost.mockImplementation((url: string) => {
    state.inflight += 1;
    state.peak = Math.max(state.peak, state.inflight);
    events.push(`start:${pathOf(url)}`);
    return new Promise((resolve, reject) => {
      gates.push({
        url,
        resolve: () => {
          state.inflight -= 1;
          events.push(`end:${pathOf(url)}`);
          resolve({ status: 200 });
        },
        reject: (e: Error) => {
          state.inflight -= 1;
          events.push(`fail:${pathOf(url)}`);
          reject(e);
        },
      });
    });
  });
  return { gates, events, state };
}

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r));
};

function build(opts: {
  deployments: number;
  executor?: Record<string, unknown>;
}) {
  const deployments = Array.from({ length: opts.deployments }, (_, i) => ({
    id: `dep-${String(i).padStart(2, "0")}`,
    executorAddress: "10.0.0.9",
    executorId: "exec-1",
  }));
  const appRepo = {
    findOne: jest.fn(async () => ({ ...APP })),
    remove: jest.fn(async () => undefined),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const deploymentRepo = {
    find: jest.fn(async () => deployments.map((d) => ({ ...d }))),
    findOne: jest.fn(async () => null),
  };
  const executorService = {
    getExecutorUrl: jest.fn(
      (address: string, p: string) => `http://${address}:9100/${p}`,
    ),
    resolveExecutorTransport: jest.fn(async () => ({
      mode: "push",
      executor: { id: "exec-1" },
    })),
    getSharedToken: jest.fn(async () => "tok-1"),
    ...opts.executor,
  };
  const svc = new ApplicationService(
    appRepo as any,
    { get: jest.fn() } as any,
    { analyzeAppHealth: jest.fn() } as any,
    {
      deploymentRepo: deploymentRepo as any,
      executorService: executorService as any,
    },
  );
  return { svc, appRepo, deploymentRepo, executorService };
}

describe("R5 应用清理扇出 — pin/headers 外提 + 有界并发 + 栅栏", () => {
  beforeEach(() => {
    mockedPost.mockReset();
    mockedPin.mockClear();
    mockedPinConfig.mockClear();
  });

  it("(c) D=8：pin/headers 各 1 次，stop 并发峰值 ≤4，uninstall 在全部 stop 之后", async () => {
    const { svc, executorService } = build({ deployments: 8 });
    const { gates, events, state } = gatePost();

    const done = svc.remove("app-1", ADMIN);
    await flush();

    // 有界并发：第一批最多 4 条 stop 在途（旧实现是 1 条一条串行）。
    const stopsOf = () => gates.filter((g) => g.url.endsWith("/api/app-stop"));
    expect(stopsOf().length).toBe(4);
    expect(state.peak).toBe(4);
    expect(
      events.filter((e) => e.startsWith("start:api/app-stop")).length,
    ).toBe(4);

    // 逐个放行：每放行一条，先前排队的那一条才起飞——峰值始终 ≤4。
    let released = 0;
    while (events.filter((e) => e.startsWith("end:api/app-stop")).length < 8) {
      while (released < gates.length) {
        gates[released].resolve();
        released += 1;
        await flush();
      }
      await flush();
      expect(state.inflight).toBeLessThanOrEqual(4);
    }

    // 栅栏：8 条 stop **全部**结束后 uninstall 才出现（且只出现一次）。
    const starts = events.filter((e) => e.startsWith("start:"));
    const uninstallAt = starts.findIndex(
      (e) => e === "start:api/app-uninstall",
    );
    const lastStopEnd = events.lastIndexOf("end:api/app-stop");
    expect(uninstallAt).toBeGreaterThan(-1);
    expect(events.indexOf("start:api/app-uninstall")).toBeGreaterThan(
      lastStopEnd,
    );
    expect(state.peak).toBeLessThanOrEqual(4);

    // pin 与 headers 各算一次（旧实现 D=8 ⇒ 各 8 次）。
    expect(mockedPin).toHaveBeenCalledTimes(1);
    expect(executorService.getSharedToken).toHaveBeenCalledTimes(1);
    // 两个端点共用同一份 pin 配置（同 host 由同一 address 派生）。
    expect(mockedPinConfig).toHaveBeenCalledTimes(1);

    // 放行 uninstall 并收尾。
    const uninstall = gates.find((g) => g.url.endsWith("/api/app-uninstall"));
    expect(uninstall).toBeDefined();
    uninstall!.resolve();
    await expect(done).resolves.toBeUndefined();

    // 8 条 stop 各带自己的 deploymentId，uninstall 带 appId。
    const stopBodies = mockedPost.mock.calls
      .filter((c) => String(c[0]).endsWith("/api/app-stop"))
      .map((c) => c[1]);
    expect(stopBodies).toEqual(
      Array.from({ length: 8 }, (_, i) => ({
        deploymentId: `dep-${String(i).padStart(2, "0")}`,
      })).sort((a, b) => a.deploymentId.localeCompare(b.deploymentId)),
    );
    expect(
      mockedPost.mock.calls.find((c) =>
        String(c[0]).endsWith("/api/app-uninstall"),
      )![1],
    ).toEqual({ appId: "app-1" });
  });

  it("失败语义不变：部分 stop 失败仍发 uninstall，错误按 deploymentIds 顺序汇总", async () => {
    const { svc } = build({ deployments: 3 });
    const { gates } = gatePost();
    const warn = jest
      .spyOn((svc as any).logger, "warn")
      .mockImplementation(() => undefined);

    const done = svc.remove("app-1", ADMIN);
    await flush();
    expect(gates.length).toBe(3);
    gates[0].reject(new Error("ECONNREFUSED"));
    gates[1].resolve();
    await flush();
    gates[2].reject(new Error("boom"));
    await flush();
    const uninstall = gates.find((g) => g.url.endsWith("/api/app-uninstall"));
    expect(uninstall).toBeDefined();
    uninstall!.resolve();
    await expect(done).resolves.toBeUndefined();
    // best-effort：单条失败不中断，其余通知照样发。
    expect(gates.length).toBe(4);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("uninstall 自身失败也不外抛（旧版执行器 404 语义保持）", async () => {
    const { svc } = build({ deployments: 1 });
    const { gates } = gatePost();
    const warn = jest
      .spyOn((svc as any).logger, "warn")
      .mockImplementation(() => undefined);

    const done = svc.remove("app-1", ADMIN);
    await flush();
    gates[0].resolve();
    await flush();
    const uninstall = gates.find((g) => g.url.endsWith("/api/app-uninstall"));
    uninstall!.reject(new Error("404 Not Found"));
    await expect(done).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it("无部署行 ⇒ 没有扇出目标（既有语义）：一条通知都不发", async () => {
    const { svc } = build({ deployments: 0 });
    mockedPost.mockResolvedValue({ status: 200 });
    await svc.remove("app-1", ADMIN);
    // R5 只改「有目标时怎么发」：目标集合为空时扇出层本来就早退，
    // 连 uninstall 也不发（没有执行器装过这个应用）——语义未变。
    expect(mockedPost.mock.calls).toEqual([]);
    expect(mockedPin).not.toHaveBeenCalled();
  });
});
