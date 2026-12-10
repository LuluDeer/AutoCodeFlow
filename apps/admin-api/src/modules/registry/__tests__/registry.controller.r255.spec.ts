import { HttpException, HttpStatus } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as http from "http";
import * as net from "net";
import { Writable } from "stream";
import type { AddressInfo } from "net";
import { RegistryController } from "../registry.controller";
import { AuditService } from "../../audit/audit.service";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { Request } from "express";

/**
 * R255（本轮 registry 审计）：从 registry.controller.spec.ts 拆出的新增回归用例。
 *
 * 拆分原因：`check-size-caps` 要求单文件非注释行 ≤ 900；原 spec 已到 1147，
 * 这些用例覆盖读面断流/UTF-8、上传面 SSRF/响应体上限，以及本轮补的
 * S4/P1-1/B-3 证据项，整体迁移不改变任何断言或测试语义。
 */

/** A7：控制器需要 AuditService（上传审计）与调用主体（审计要记「谁传的」）。 */
const makeAudit = (): AuditService =>
  ({ log: jest.fn().mockResolvedValue(undefined) }) as unknown as AuditService;

const makeController = (
  cfg: Record<string, unknown> = {},
  audit: AuditService = makeAudit(),
): RegistryController =>
  new RegistryController(new ConfigService(cfg as never), audit);

const adminUser: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const reqStub = { ip: "127.0.0.1" } as unknown as Request;

/** Start a server on an ephemeral 127.0.0.1 port and return the port. */
const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port),
    );
  });

/** Destroy every client socket so server.close() cannot hang the test. */
const trackSockets = (server: http.Server) => {
  const sockets = new Set<net.Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return () => sockets.forEach((s) => s.destroy());
};

const makeMulterFile = (
  content = "fake-wheel-bytes",
  originalname = "pkg-1.0.0.whl",
): Express.Multer.File =>
  ({
    fieldname: "content",
    originalname,
    encoding: "7bit",
    mimetype: "application/octet-stream",
    buffer: Buffer.from(content),
    size: Buffer.byteLength(content),
  }) as unknown as Express.Multer.File;

/** Stand-in for the registry-pypi /simple/ index page (same as original spec). */
const makeSimpleIndexServer = (status: number, body: string): http.Server =>
  http.createServer((_req, res) => {
    res.setHeader("Connection", "close");
    res.writeHead(status, { "Content-Type": "text/html" });
    res.end(body);
  });

describe("R255 · RegistryController upload proxy（S4/P1-1）", () => {
  it("S4: 超时后销毁上游连接（server 侧 socket 关闭，不悬挂泄漏）", async () => {
    const sockets = new Set<net.Socket>();
    const server = http.createServer(() => {
      /* intentionally never respond */
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
      REGISTRY_UPLOAD_TIMEOUT_MS: "200",
    });

    try {
      await expect(
        controller.uploadPypiPackage(
          makeMulterFile(),
          "pkg",
          "1.0.0",
          adminUser,
          reqStub,
        ),
      ).rejects.toMatchObject({
        status: HttpStatus.GATEWAY_TIMEOUT,
        errorCode: "REGISTRY_UPLOAD_TIMEOUT",
      });

      const deadline = Date.now() + 1000;
      while (sockets.size > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(sockets.size).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("并发上传互不干扰：两个请求各自独立成功（无共享 FormData/超时状态）", async () => {
    const server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("ok");
        }, 30);
      });
    });
    const destroyAll = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
      REGISTRY_UPLOAD_TIMEOUT_MS: "3000",
    });

    try {
      await expect(
        Promise.all([
          controller.uploadPypiPackage(
            makeMulterFile("bytes-a", "a-1.0.0.whl"),
            "a",
            "1.0.0",
            adminUser,
            reqStub,
          ),
          controller.uploadPypiPackage(
            makeMulterFile("bytes-b", "b-2.0.0.whl"),
            "b",
            "2.0.0",
            adminUser,
            reqStub,
          ),
        ]),
      ).resolves.toEqual([{ success: true }, { success: true }]);
    } finally {
      destroyAll();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("P1-1: form-data 显式携带精确 Content-Length（上游 411 闸的前提）", async () => {
    let headerLength: string | undefined;
    let bodyLength = 0;
    const server = http.createServer((req, res) => {
      req.on("data", (chunk: Buffer) => {
        bodyLength += chunk.length;
      });
      req.on("end", () => {
        headerLength = req.headers["content-length"] as string | undefined;
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
      });
    });
    const destroyAll = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
      REGISTRY_UPLOAD_TIMEOUT_MS: "3000",
    });

    try {
      await expect(
        controller.uploadPypiPackage(
          makeMulterFile(),
          "pkg",
          "1.0.0",
          adminUser,
          reqStub,
        ),
      ).resolves.toEqual({ success: true });
      expect(headerLength).toBeDefined();
      expect(Number(headerLength)).toBe(bodyLength);
      expect(bodyLength).toBeGreaterThan(0);
    } finally {
      destroyAll();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("R255 · RegistryController list proxy（B-3/P3-6）", () => {
  it("B-3: 上游 3xx 不跟随、按 502 透出（列表代理与上传同口径）", async () => {
    let hits = 0;
    const server = http.createServer((_req, res) => {
      hits += 1;
      res.setHeader("Connection", "close");
      res.writeHead(302, { Location: "/simple/" });
      res.end();
    });
    const destroyAll = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
    });

    try {
      await expect(controller.listPypiPackages()).rejects.toMatchObject({
        status: HttpStatus.BAD_GATEWAY,
        message: expect.stringContaining("302"),
      });
      // 未跟随：只发生一次上游请求。
      expect(hits).toBe(1);
    } finally {
      destroyAll();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("P3-6: 上游响应体超过 1MB 字节闸 → 502（不再无界累积）", async () => {
    const server = makeSimpleIndexServer(200, "x".repeat(1024 * 1024 + 1));
    const destroyAll = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
    });

    try {
      await expect(controller.listPypiPackages()).rejects.toMatchObject({
        status: HttpStatus.BAD_GATEWAY,
        message: expect.stringContaining("exceeded 1048576"),
      });
    } finally {
      destroyAll();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

/**
 * R255（本轮 registry 审计）：fetchText 的「响应流中途断开」与「UTF-8 跨
 * chunk」两个边界。它们都不落在「上游状态码」或「socket 空闲超时」的语义内：
 *  · headers 已到、body 未读完时上游 RST：Node 只发 res 'aborted'/'error' +
 *    req 'close'，不发 req 'error'，也没有 'end'——不监听就会永久 pending，
 *    把 admin 的列表请求（及其连接）挂死。
 *  · 逐块 `data += chunk` 会对每个 Buffer 单独 toString：多字节 UTF-8 字符
 *    横跨 chunk 时被拆成 U+FFFD，JSON 能 parse 但包描述/名称已经损坏。
 */
describe("R255 · fetchText 响应流边界（断流 / UTF-8）", () => {
  it("headers 后上游 RST：按 502 收口，绝不永久挂起", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Length": "100",
      });
      res.write('<a href="demo/">demo');
      setTimeout(() => res.destroy(), 20);
    });
    const destroyAll = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
    });

    let hungTimer: NodeJS.Timeout | undefined;
    try {
      const hung = new Promise((resolve) => {
        hungTimer = setTimeout(() => resolve({ kind: "hung" as const }), 1000);
      });
      const outcome = await Promise.race([
        controller.listPypiPackages().then(
          () => ({ kind: "resolved" as const }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        ),
        hung,
      ]);
      if (hungTimer) clearTimeout(hungTimer);

      expect(outcome).not.toMatchObject({ kind: "hung" });
      expect(outcome).toMatchObject({ kind: "rejected" });
      const error = (outcome as { error: HttpException }).error;
      expect(error.getStatus()).toBe(HttpStatus.BAD_GATEWAY);
      expect(error.message).toMatch(/aborted|closed|ECONNRESET/i);
    } finally {
      if (hungTimer) clearTimeout(hungTimer);
      destroyAll();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("UTF-8 多字节字符跨 TCP chunk 不被拆成 U+FFFD（npm 中文描述）", async () => {
    const payload = JSON.stringify([
      { name: "pkg", version: "1.0.0", description: "中文描述" },
    ]);
    const buf = Buffer.from(payload, "utf8");
    // 切在「中」字三字节序列的中间：chunk1 以半个字符收尾，chunk2 补齐。
    const cut = buf.indexOf(Buffer.from("中文描述", "utf8")) + 2;
    expect(cut).toBeGreaterThan(2);

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write(buf.subarray(0, cut));
      setTimeout(() => res.end(buf.subarray(cut)), 20);
    });
    const destroyAll = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      registry: { npm: { url: `http://127.0.0.1:${port}` } },
    });

    try {
      await expect(controller.listNpmPackages()).resolves.toEqual({
        packages: [{ name: "pkg", latest: "1.0.0", description: "中文描述" }],
      });
    } finally {
      destroyAll();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

/**
 * R255：上传面的两个「与读面对等性」缺口。
 *  · fetchText 在 R85 已加出站闸（避免误配到 link-local/metadata 时把
 *    Basic Auth 发出去），上传代理却自己 new http.request，完全绕过该判定；
 *    上传同样带 `Authorization: Basic`，风险面一模一样。
 *  · 读面有 1MB 响应体上限；上传面 `body += c` 无上限，上游错误页可无界累积。
 */
describe("R255 · 上传面出站闸与响应体上限", () => {
  it("metadata/link-local 配置在上传前被拦（不发出携带 Basic Auth 的请求）", async () => {
    const controller = makeController({
      PYPI_REGISTRY_URL: "http://169.254.169.254",
      REGISTRY_UPLOAD_TIMEOUT_MS: "100",
    });
    // 替身只用于捕获是否真的发起了出站请求；闸生效时不应被调用。
    // 必须是真 Writable（form-data 的 pipe 依赖 removeListener/事件语义）。
    const fakeReq = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    }) as unknown as http.ClientRequest & { setTimeout: jest.Mock };
    fakeReq.setTimeout = jest.fn();
    // `import * as http` 在 CommonJS 下是 __importStar 包装层（属性是不可配置的
    // getter），spy 必须打在真实 core 模块对象上，包装层的 getter 才会读到替身。
    const actualHttp = jest.requireActual<typeof http>("http");
    const requestSpy = jest
      .spyOn(actualHttp, "request")
      .mockReturnValue(fakeReq as unknown as http.ClientRequest);

    try {
      await expect(
        controller.uploadPypiPackage(
          makeMulterFile(),
          "pkg",
          "1.0.0",
          adminUser,
          reqStub,
        ),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_GATEWAY,
        message: expect.stringMatching(/deny list|blocked address class/),
      });
      expect(requestSpy).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
    }
  });

  it("上游 5xx 响应体无界：错误参数只保留有界前缀（5MB → ≤200B）", async () => {
    const bigBody = "x".repeat(5 * 1024 * 1024);
    const server = http.createServer((_req, res) => {
      res.setHeader("Connection", "close");
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(bigBody);
    });
    const destroyAll = trackSockets(server);
    const port = await listen(server);
    const controller = makeController({
      PYPI_REGISTRY_URL: `http://127.0.0.1:${port}`,
      REGISTRY_UPLOAD_TIMEOUT_MS: "3000",
    });

    let caught: unknown;
    try {
      await controller.uploadPypiPackage(
        makeMulterFile(),
        "pkg",
        "1.0.0",
        adminUser,
        reqStub,
      );
    } catch (error: unknown) {
      caught = error;
    } finally {
      destroyAll();
      await new Promise<void>((r) => server.close(() => r()));
    }

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(HttpStatus.BAD_GATEWAY);
    const detail = (caught as { params?: { detail?: string } }).params?.detail;
    expect(typeof detail).toBe("string");
    expect((detail ?? "").length).toBeLessThanOrEqual(200);
  });
});
