import { HttpStatus } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as http from "http";
import * as net from "net";
import type { AddressInfo } from "net";
import { RegistryController } from "../registry.controller";
import { AuditService } from "../../audit/audit.service";

/**
 * R256（registry 读面整体 deadline）：fetchText 的 8s socket 空闲 timeout 只
 * 保证「连接不会完全静止」，挡不住慢速 trickle——上游每 <8s 吐 1 字节就能无限
 * 重置空闲计时。本 spec 覆盖新增的 FETCH_OVERALL_TIMEOUT_MS 墙钟 deadline：
 *   · 慢速 trickle 总时长超过 overall ⇒ 在 deadline 附近 504、销毁连接，
 *     不会一路累积到 1MB 字节闸；
 *   · 正常 2xx 在 deadline 内完成 ⇒ 仍是成功，不误判 504；
 *   · socket 空闲 timeout 先到时 overall timer 必须被清理 ⇒ 两个 timer 竞争
 *     只收口一次（destroy 仅一次，不会二次 settle）。
 *
 * 生产默认 15s；测试直接覆盖类的 private static 字段缩短，避免真的等 15s。
 */

const makeController = (
  cfg: Record<string, unknown> = {},
): RegistryController =>
  new RegistryController(new ConfigService(cfg as never), {
    log: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditService);

/** Start a server on an ephemeral 127.0.0.1 port and return the port. */
const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port),
    );
  });

/** Destroy every client socket so server.close() cannot hang the test. */
const trackSockets = (
  server: http.Server,
): { sockets: Set<net.Socket>; destroyAll: () => void } => {
  const sockets = new Set<net.Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return {
    sockets,
    destroyAll: () => sockets.forEach((socket) => socket.destroy()),
  };
};

/** Poll until predicate is true or the timeout elapses; returns final result. */
const waitFor = async (
  predicate: () => boolean,
  timeoutMs: number,
): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
};

type FetchTimeoutStatics = {
  FETCH_SOCKET_TIMEOUT_MS: number;
  FETCH_OVERALL_TIMEOUT_MS: number;
};

const fetchTimeouts = RegistryController as unknown as FetchTimeoutStatics;
const DEFAULT_SOCKET_TIMEOUT_MS = fetchTimeouts.FETCH_SOCKET_TIMEOUT_MS;
const DEFAULT_OVERALL_TIMEOUT_MS = fetchTimeouts.FETCH_OVERALL_TIMEOUT_MS;

beforeEach(() => {
  fetchTimeouts.FETCH_SOCKET_TIMEOUT_MS = DEFAULT_SOCKET_TIMEOUT_MS;
  fetchTimeouts.FETCH_OVERALL_TIMEOUT_MS = DEFAULT_OVERALL_TIMEOUT_MS;
});

afterEach(() => {
  fetchTimeouts.FETCH_SOCKET_TIMEOUT_MS = DEFAULT_SOCKET_TIMEOUT_MS;
  fetchTimeouts.FETCH_OVERALL_TIMEOUT_MS = DEFAULT_OVERALL_TIMEOUT_MS;
});

describe("R256 · fetchText 整体 deadline", () => {
  it("生产默认值锁定：socket 8s / overall 15s（测试覆盖不改变默认）", () => {
    expect(DEFAULT_SOCKET_TIMEOUT_MS).toBe(8_000);
    expect(DEFAULT_OVERALL_TIMEOUT_MS).toBe(15_000);
  });

  it("慢速 trickle 超过 overall：deadline 附近 504、连接销毁、不累积到 1MB", async () => {
    fetchTimeouts.FETCH_OVERALL_TIMEOUT_MS = 300;
    let bytesWritten = 0;
    const server = http.createServer((_req, res) => {
      res.on("error", () => undefined);
      res.writeHead(200, { "Content-Type": "text/html" });
      const first = '<a href="demo/">demo</a>';
      bytesWritten += Buffer.byteLength(first);
      res.write(first);
      // 每 40ms 一小块，远小于 8s socket 空闲上限：旧实现能靠它一直重置空闲
      // 计时，永远不会触发 8s timeout。
      const trickle = setInterval(() => {
        if (res.destroyed || res.writableEnded) return;
        const chunk = "x".repeat(32);
        bytesWritten += chunk.length;
        res.write(chunk);
      }, 40);
      res.on("close", () => clearInterval(trickle));
    });
    const { sockets, destroyAll } = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
    });

    try {
      const startedAt = Date.now();
      await expect(controller.listPypiPackages()).rejects.toMatchObject({
        status: HttpStatus.GATEWAY_TIMEOUT,
        errorCode: "REGISTRY_UPSTREAM_TIMEOUT",
      });
      const elapsedMs = Date.now() - startedAt;

      // 在 300ms deadline 附近收口；远早于 8s socket 空闲 timeout。
      expect(elapsedMs).toBeGreaterThanOrEqual(200);
      expect(elapsedMs).toBeLessThan(3_000);
      // 关键反证：没有 overall deadline 时 trickle 会一路写到 1MB 字节闸。
      expect(bytesWritten).toBeLessThan(64 * 1024);
      expect(bytesWritten).toBeLessThan(1024 * 1024);

      // deadline 到点必须销毁上游连接，不能把 socket 留在半开状态。
      await waitFor(() => sockets.size === 0, 1_000);
      expect(sockets.size).toBe(0);
    } finally {
      destroyAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("正常 2xx 在 overall 内完成：仍成功返回，不误判 504", async () => {
    fetchTimeouts.FETCH_OVERALL_TIMEOUT_MS = 800;
    const server = http.createServer((_req, res) => {
      // 延迟 60ms 再响应：证明 deadline 不会提前打断一个正常（但非瞬时）的请求。
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end('<a href="demo/">demo</a><a href="other/">other</a>');
      }, 60);
    });
    const { destroyAll } = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
    });

    try {
      const startedAt = Date.now();
      await expect(controller.listPypiPackages()).resolves.toEqual({
        packages: ["demo", "other"],
      });
      expect(Date.now() - startedAt).toBeLessThan(800);
    } finally {
      destroyAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("socket 空闲 timeout 先到：overall timer 被清理，超时只收口一次", async () => {
    fetchTimeouts.FETCH_SOCKET_TIMEOUT_MS = 100;
    fetchTimeouts.FETCH_OVERALL_TIMEOUT_MS = 800;

    let connections = 0;
    // 永不响应：socket 空闲 timeout 会在 100ms 先触发，早于 800ms 的 overall。
    const server = http.createServer(() => undefined);
    const { destroyAll } = trackSockets(server);
    server.on("connection", () => {
      connections += 1;
    });
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
    });

    // 通过 core 模块的 request 拿到真实 ClientRequest，给 destroy 计数。
    // `import * as http` 在 CommonJS 下是 __importStar 包装层（属性是不可配置
    // 的 getter），spy 必须打在真实 core 模块对象上（与 r255 spec 同法）。
    const actualHttp = jest.requireActual<typeof http>("http");
    const originalRequest = actualHttp.request;
    let destroySpy: jest.SpyInstance | undefined;
    let reqSetTimeoutSpy: jest.SpyInstance | undefined;
    const requestSpy = jest.spyOn(actualHttp, "request").mockImplementation(((
      ...args: Parameters<typeof http.request>
    ) => {
      const req = originalRequest.apply(actualHttp, args);
      destroySpy = jest.spyOn(req, "destroy");
      reqSetTimeoutSpy = jest.spyOn(req, "setTimeout");
      return req;
    }) as typeof http.request);
    // 直接观测 overall timer 的 clearTimeout：只靠 destroy 计数无法区分
    // 「timer 被清理」与「timer 仍触发但被 settled 守卫挡住」。
    const setTimeoutSpy = jest.spyOn(globalThis, "setTimeout");
    const clearTimeoutSpy = jest.spyOn(globalThis, "clearTimeout");

    try {
      const startedAt = Date.now();
      await expect(controller.listPypiPackages()).rejects.toMatchObject({
        status: HttpStatus.GATEWAY_TIMEOUT,
        errorCode: "REGISTRY_UPSTREAM_TIMEOUT",
      });
      // 先到的是 100ms socket timeout，而不是 800ms overall。
      expect(Date.now() - startedAt).toBeLessThan(700);
      expect(destroySpy).toBeDefined();
      expect(destroySpy?.mock.calls.length).toBe(1);
      // socket 空闲 timeout 不是独立 JS timer：收口时必须以 setTimeout(0) 关闭。
      expect(reqSetTimeoutSpy).toBeDefined();
      expect(reqSetTimeoutSpy?.mock.calls.some(([ms]) => ms === 0)).toBe(true);
      const overallCallIndex = setTimeoutSpy.mock.calls.findIndex(
        (call) => call[1] === 800,
      );
      expect(overallCallIndex).toBeGreaterThanOrEqual(0);
      const overallTimerHandle =
        setTimeoutSpy.mock.results[overallCallIndex].value;
      expect(
        clearTimeoutSpy.mock.calls.some(
          ([handle]) => handle === overallTimerHandle,
        ),
      ).toBe(true);

      // 跨过 overall deadline：确认没有第二个 timeout 收口动作（destroy 仍 1 次）。
      // timer 是否被清理由上面的 clearTimeout 断言直接证明；这里再守一层
      // 「即使 timer 仍触发，settled 守卫也不得产生第二次 destroy」。
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(destroySpy?.mock.calls.length).toBe(1);
      // 只发起过一次上游请求（没有因二次 settle 重试/重连）。
      expect(connections).toBe(1);
    } finally {
      requestSpy.mockRestore();
      destroySpy?.mockRestore();
      reqSetTimeoutSpy?.mockRestore();
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      destroyAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
