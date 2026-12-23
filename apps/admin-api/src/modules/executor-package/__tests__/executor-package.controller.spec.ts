import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as jwt from "jsonwebtoken";
import request from "supertest";
import * as fs from "fs";
import * as nodePath from "path";
import { Readable } from "stream";
import axios from "axios";
import { ExecutorPackageController } from "../executor-package.controller";
import { ExecutorPackageService } from "../executor-package.service";
import { buildContentDisposition } from "../executor-package.controller";
import { ExecutorService } from "../../executor/executor.service";
import { ExecutorStatus } from "../../executor/entities/executor.entity";
import { SystemConfigService } from "../../config/config.service";
import { UsersService } from "../../users/users.service";
import { UserRole } from "../../users/entities/user.entity";
import { assertSafeExecutorUrl } from "../../../common/utils/safe-http.util";

jest.mock("../../executor/executor.service", () => ({
  ExecutorService: jest.fn(),
}));
jest.mock("axios");
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeExecutorUrl: jest.fn().mockResolvedValue(undefined),
  // F-3（SEC-NEW）: push 出站现走 assertAndPinExecutorUrl——按入参原样返回
  // pinned:false 目标（URL 断言不受影响）。
  assertAndPinExecutorUrl: jest
    .fn()
    .mockImplementation(async (raw: string) => ({
      url: new URL(raw),
      pinnedIp: "93.184.216.34",
      pinned: false,
    })),
}));

describe("ExecutorPackageController download HTTP contract", () => {
  let app: INestApplication;
  const id = "11111111-1111-4111-8111-111111111111";
  const path = `/api/executor-packages/${id}/download`;
  const secret = "download-access-test-secret";
  const buffer = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]);
  const pkg = {
    id,
    name: "runner",
    version: "1.0.0",
    originalFilename: "runner.zip",
  };
  const config = new ConfigService({
    "jwt.secret": secret,
    "executor.sharedToken": "env-token",
    // R-12（DEEP_REVIEW 0ef3bbe）：pushToExecutors 改读映射节 app.adminApiUrl
    // （经 configuration.ts 的 ADMIN_API_URL→app.adminApiUrl），裸平键不再命中。
    // 本 spec 原先只提供平键 ADMIN_API_URL，导致基线（HEAD）该用例 503 红——
    // 此处对齐为嵌套键（值不变）。
    "app.adminApiUrl": "http://admin:3002/api/",
  });
  const systemConfig = { findOne: jest.fn() };
  // P1 鉴权修复：管理 JWT 通道内联复用 UsersService（与 jwt.strategy 同口径）。
  const findByIdOrNull = jest.fn<any, any>();
  // R37 F-C2：内联 ADMIN JWT 分支从 UsersService 解析 refresh 仓库查 sid 吊销。
  const refreshFindOne = jest.fn<any, any>();
  const usersService = {
    findByIdOrNull,
    refreshTokenRepository: { findOne: refreshFindOne },
  };
  const adminUser = () => ({
    id: 1,
    username: "admin",
    role: UserRole.ADMIN,
    isActive: true,
    sessionVersion: 7,
  });
  // R9: the download route consumes the streaming openPackageFile contract
  // (Readable + on-disk size) instead of the old in-memory getFileBuffer.
  const openPackageFile = jest.fn<any, any>();
  const service = {
    openPackageFile,
    findOne: jest.fn().mockResolvedValue(pkg),
    update: jest.fn().mockResolvedValue(pkg),
    configService: config,
    logger: { log: jest.fn(), warn: jest.fn() },
    pushToExecutors: ExecutorPackageService.prototype.pushToExecutors,
    // A-8: push-result 回调的 pushHistory 持久化下沉到服务的追加方法
    //（事务 + FOR UPDATE 重读），控制器不再自行 findOne→拼数组→整行 save。
    appendPushHistory: jest.fn().mockResolvedValue(undefined),
  };
  const streamPayload = () => ({
    stream: Readable.from([buffer]),
    fileSize: buffer.length,
    pkg,
  });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ExecutorPackageController],
      providers: [
        { provide: ExecutorPackageService, useValue: service },
        { provide: ConfigService, useValue: config },
        { provide: SystemConfigService, useValue: systemConfig },
        { provide: UsersService, useValue: usersService },
        {
          provide: ExecutorService,
          useValue: {
            // A-9: push 控制器改走 findPushTargets（push 场景专用查询，
            // 空 executorIds = ONLINE 全量分页扫描，不经 findAll 列表投影）。
            // 夹具必须带 status——真实查询按 ONLINE 过滤。
            findPushTargets: jest.fn().mockResolvedValue([
              {
                id: "exec-1",
                address: "http://executor:8002",
                status: ExecutorStatus.ONLINE,
              },
            ]),
          },
        },
      ],
    }).compile();
    // Keep the real class-level JWT and role guards: metadata is part of the contract.
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    systemConfig.findOne.mockResolvedValue({ value: "db-token" });
    findByIdOrNull.mockResolvedValue(adminUser());
    refreshFindOne.mockResolvedValue({ id: 12 });
    openPackageFile.mockResolvedValue(streamPayload());
    service.update.mockResolvedValue(pkg);
  });
  afterAll(async () => {
    await app.close();
  });

  it("streams file bytes with the DB shared token (R9: streaming contract)", async () => {
    const response = await request(app.getHttpServer())
      .get(path)
      .set("Authorization", "Bearer db-token")
      .expect(200);
    expect(response.body).toEqual(buffer);
    expect(response.headers["content-disposition"]).toBe(
      'attachment; filename="runner.zip"',
    );
    expect(response.headers["content-length"]).toBe(String(buffer.length));
    expect(openPackageFile).toHaveBeenCalledWith(id);
    expect(systemConfig.findOne).toHaveBeenCalledWith("executor.sharedToken");
    // 机器通道保持独立：共享令牌命中后不查用户库。
    expect(findByIdOrNull).not.toHaveBeenCalled();
  });

  it("preserves administrator access JWT downloads", async () => {
    const token = jwt.sign(
      { sub: 1, username: "admin", type: "access", ver: 7 },
      secret,
      { expiresIn: "15m" },
    );
    const response = await request(app.getHttpServer())
      .get(path)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(response.body).toEqual(buffer);
    expect(findByIdOrNull).toHaveBeenCalledWith(1);
  });

  // P1 鉴权修复：@Roles() 清空了类级 ADMIN 元数据，JWT 通道必须内联恢复
  // role / isActive / sessionVersion 校验（口径同 jwt.strategy.validate）。
  const expectDownloadDenied = async (tokenString: string) => {
    const response = await request(app.getHttpServer())
      .get(path)
      .set("Authorization", `Bearer ${tokenString}`)
      .expect(401);
    expect(response.body.message).toBe(
      "未授权：下载执行器包需要有效的 access JWT 或执行器令牌",
    );
    expect(openPackageFile).not.toHaveBeenCalled();
  };

  it("rejects a viewer role access JWT (ADMIN rechecked from the DB)", async () => {
    findByIdOrNull.mockResolvedValue({
      id: 2,
      username: "viewer",
      role: UserRole.USER,
      isActive: true,
      sessionVersion: 7,
    });
    await expectDownloadDenied(
      jwt.sign({ sub: 2, username: "viewer", type: "access", ver: 7 }, secret, {
        expiresIn: "15m",
      }),
    );
    expect(findByIdOrNull).toHaveBeenCalledWith(2);
  });

  it("rejects an admin access JWT with a stale session version", async () => {
    await expectDownloadDenied(
      jwt.sign({ sub: 1, username: "admin", type: "access", ver: 6 }, secret, {
        expiresIn: "15m",
      }),
    );
  });

  // R37 F-C2：download 的内联 JWT 分支与 jwt.strategy 共用 sid 吊销判定。
  it("rejects an admin access JWT whose sid maps to a revoked refresh row", async () => {
    refreshFindOne.mockResolvedValueOnce(null);
    const response = await request(app.getHttpServer())
      .get(path)
      .set(
        "Authorization",
        `Bearer ${jwt.sign(
          {
            sub: 1,
            username: "admin",
            type: "access",
            ver: 7,
            sid: "sid-revoked",
          },
          secret,
          { expiresIn: "15m" },
        )}`,
      )
      .expect(401);
    expect(response.body.message).toBe(
      "未授权：下载执行器包需要有效的 access JWT 或执行器令牌",
    );
    expect(openPackageFile).not.toHaveBeenCalled();
    expect(refreshFindOne).toHaveBeenCalledWith({
      where: { jti: "sid-revoked", userId: 1, revoked: false },
      select: { id: true },
    });
  });

  it("allows a non-revoked sid; legacy tokens without sid skip the refresh lookup", async () => {
    await request(app.getHttpServer())
      .get(path)
      .set(
        "Authorization",
        `Bearer ${jwt.sign(
          {
            sub: 1,
            username: "admin",
            type: "access",
            ver: 7,
            sid: "sid-live",
          },
          secret,
          { expiresIn: "15m" },
        )}`,
      )
      .expect(200);
    expect(refreshFindOne).toHaveBeenCalledWith({
      where: { jti: "sid-live", userId: 1, revoked: false },
      select: { id: true },
    });

    refreshFindOne.mockClear();
    // 每次下载消费一个独立 Readable（beforeEach 的那条已被上一请求读空）。
    openPackageFile.mockResolvedValue(streamPayload());
    await request(app.getHttpServer())
      .get(path)
      .set(
        "Authorization",
        `Bearer ${jwt.sign(
          { sub: 1, username: "admin", type: "access", ver: 7 },
          secret,
          { expiresIn: "15m" },
        )}`,
      )
      .expect(200);
    expect(refreshFindOne).not.toHaveBeenCalled();
  });

  it("rejects a disabled admin access JWT", async () => {
    findByIdOrNull.mockResolvedValue({ ...adminUser(), isActive: false });
    await expectDownloadDenied(
      jwt.sign({ sub: 1, username: "admin", type: "access", ver: 7 }, secret, {
        expiresIn: "15m",
      }),
    );
  });

  it("rejects a refresh token even when it carries an admin sub", async () => {
    await expectDownloadDenied(
      jwt.sign({ sub: 1, username: "admin", type: "refresh", ver: 7 }, secret, {
        expiresIn: "15m",
      }),
    );
    expect(findByIdOrNull).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["wrong", "Bearer wrong-token"],
    ["superseded env token", "Bearer env-token"],
    ["refresh", `Bearer ${jwt.sign({ type: "refresh" }, secret)}`],
    ["missing type", `Bearer ${jwt.sign({ sub: 1 }, secret)}`],
    [
      "expired",
      `Bearer ${jwt.sign({ type: "access" }, secret, { expiresIn: -1 })}`,
    ],
    [
      "wrong signature",
      `Bearer ${jwt.sign({ type: "access" }, "other-secret")}`,
    ],
  ])(
    "rejects %s credentials before opening the file stream",
    async (_name, header) => {
      const req = request(app.getHttpServer()).get(path);
      if (header) req.set("Authorization", header);
      const response = await req.expect(401);
      expect(response.body.message).toBe(
        "未授权：下载执行器包需要有效的 access JWT 或执行器令牌",
      );
      expect(openPackageFile).not.toHaveBeenCalled();
    },
  );

  // 2-B 钉子（R32-A3）：包下载的路径面只有「DB 行里的 filePath」，请求侧唯一
  // 可控成分是 :id，而它走 ParseUUIDPipe——穿越串在参数层就被 400 拒绝，
  // 根本到不了 openPackageFile（连 DB 都不查）。本用例钉死这条边界，
  // 防止后续有人把 ParseUUIDPipe 换成裸 @Param。
  it.each([
    ["dot-dot traversal", "..%2f..%2f..%2fetc%2fpasswd"],
    ["encoded separators", "%2e%2e%2f%2e%2e%2fexecutor-packages"],
    ["plain non-uuid", "not-a-uuid"],
  ])("rejects a %s id before touching the filesystem", async (_name, rawId) => {
    await request(app.getHttpServer())
      .get(`/api/executor-packages/${rawId}/download`)
      .set("Authorization", "Bearer db-token")
      .expect(400);
    expect(openPackageFile).not.toHaveBeenCalled();
  });

  it("downloads the URL generated by the push payload using its DB credential", async () => {
    jest.mocked(assertSafeExecutorUrl).mockResolvedValue(undefined);
    jest.mocked(axios.post).mockResolvedValue({ data: {} });
    // E-P2-S3：push 现在接收 PushExecutorPackageDto 作为第二参；
    // 此处模拟 push 到全部在线执行器（无 executorIds）。
    const result = await app.get(ExecutorPackageController).push(id, {});
    expect(result[0].success).toBe(true);
    const [, rawPayload, rawOptions] = jest.mocked(axios.post).mock.calls[0];
    const payload = rawPayload as { downloadUrl: string };
    const options = rawOptions as { headers: { Authorization: string } };
    expect(payload.downloadUrl).toBe(`http://admin:3002${path}`);
    expect(options.headers.Authorization).toBe("Bearer db-token");
    const response = await request(app.getHttpServer())
      .get(new URL(payload.downloadUrl).pathname)
      .set("Authorization", options.headers.Authorization)
      .expect(200);
    expect(response.body).toEqual(buffer);
  });

  // WIKI-PKG-GUARD: push-result authenticates through the method-level
  // ExecutorSharedTokenGuard (same verifyExecutorToken util). These HTTP
  // contract tests run against the real class-level JwtAuthGuard/RolesGuard
  // plus the new guard, pinning the machine-callback semantics end to end.
  describe("push-result via ExecutorSharedTokenGuard (WIKI-PKG-GUARD)", () => {
    const pushPath = "/api/executor-packages/push-result";
    const payload = {
      packageId: id,
      executorId: "exec-1",
      status: "downloaded",
      version: "2.0.0",
    };

    it("accepts the DB shared token and records push history", async () => {
      const response = await request(app.getHttpServer())
        .post(pushPath)
        .set("Authorization", "Bearer db-token")
        .send(payload)
        .expect(200);
      expect(response.body).toEqual({ ok: true });
      // A-8: 持久化下沉为 appendPushHistory（事务内 FOR UPDATE 重读最新行再
      // 追加）——回调请求体原样透传，version 缺省回填由服务侧基于锁内行处理。
      expect(service.appendPushHistory).toHaveBeenCalledWith(
        id,
        expect.objectContaining({
          executorId: "exec-1",
          status: "downloaded",
          version: "2.0.0",
        }),
      );
    });

    it("accepts a report without version/error (service fills the defaults)", async () => {
      const response = await request(app.getHttpServer())
        .post(pushPath)
        .set("Authorization", "Bearer db-token")
        .send({ packageId: id, executorId: "exec-1", status: "failed" })
        .expect(200);
      expect(response.body).toEqual({ ok: true });
      expect(service.appendPushHistory).toHaveBeenCalledWith(
        id,
        expect.objectContaining({
          executorId: "exec-1",
          status: "failed",
          version: undefined,
          error: undefined,
        }),
      );
    });

    it("rejects an invalid shared token with the util's exact 401 body", async () => {
      const response = await request(app.getHttpServer())
        .post(pushPath)
        .set("Authorization", "Bearer wrong-token")
        .send(payload)
        .expect(401);
      expect(response.body.message).toBe("执行器令牌无效");
      expect(service.appendPushHistory).not.toHaveBeenCalled();
    });

    it("rejects a missing authorization header with 401", async () => {
      const response = await request(app.getHttpServer())
        .post(pushPath)
        .send(payload)
        .expect(401);
      expect(response.body.message).toBe("执行器令牌无效");
      expect(service.appendPushHistory).not.toHaveBeenCalled();
    });
  });

  // R9: the upload must use multer diskStorage into the service temp dir and
  // the download must stream — no whole-file buffer round-trips remain.
  it("uses multer diskStorage and streaming IO end to end (R9)", () => {
    const src = fs.readFileSync(
      nodePath.join(__dirname, "..", "executor-package.controller.ts"),
      "utf-8",
    );
    expect(src).toContain("diskStorage(");
    expect(src).not.toContain("memoryStorage(");
    expect(src).toContain("pipeline(");

    const svcSrc = fs.readFileSync(
      nodePath.join(__dirname, "..", "executor-package.service.ts"),
      "utf-8",
    );
    // streaming hash + streaming download + atomic move
    expect(svcSrc).toContain("createReadStream");
    expect(svcSrc).toContain("rename(");
    expect(svcSrc).not.toContain("writeFileSync");
    expect(svcSrc).not.toContain("readFileSync");
  });
});

// QA10: the stored originalFilename is attacker-controlled — the
// Content-Disposition header value must never carry CR/LF (header
// injection), unbalanced quotes or raw non-ASCII bytes.
describe("buildContentDisposition (QA10 sanitization)", () => {
  const build = (raw: string | null | undefined) =>
    buildContentDisposition(raw);

  it("keeps a plain ASCII filename unchanged", () => {
    expect(build("runner.zip")).toBe('attachment; filename="runner.zip"');
  });

  it("strips CR/LF and control characters (header injection)", () => {
    const out = build("evil.zip\r\nX-Injected: 1\nmore.zip");
    expect(out).not.toMatch(/[\r\n]/);
    expect(out).toBe('attachment; filename="evil.zipX-Injected: 1more.zip"');
  });

  it("falls back to the sanitized default for empty/whitespace-only names", () => {
    expect(build(null)).toBe('attachment; filename="download"');
    expect(build(undefined)).toBe('attachment; filename="download"');
    expect(build("")).toBe('attachment; filename="download"');
    expect(build("\r\n")).toBe('attachment; filename="download"');
  });

  it("carries a non-ASCII (Chinese) name in filename* with an ASCII fallback", () => {
    const out = build("数据包.zip");
    // legacy filename param contains no raw non-ASCII bytes
    expect(out).toMatch(/^attachment; filename="[A-Za-z0-9._-]+"; /);
    expect(out).not.toMatch(/[^\x00-\x7f]/);
    // RFC 5987 extended parameter carries the UTF-8 percent-encoded name
    // intact (data loss is confined to the legacy ASCII fallback)
    expect(out).toBe(
      `attachment; filename=".zip"; filename*=UTF-8''${encodeURIComponent("数据包.zip")}`,
    );
  });

  it("encodes quotes and backslashes out of the quoted-string (no breakout)", () => {
    const out = build('we"ird\\name.zip');
    // CR/LF-free and the quote never terminates the quoted-string early
    expect(out).not.toMatch(/[\r\n]/);
    // non-ASCII-safe path is taken only when needed; quotes/backslash are
    // printable ASCII but excluded from the quoted-string allowlist, so the
    // RFC 5987 path must carry them.
    expect(out).toContain("filename*=UTF-8''");
    const encoded = out.split("filename*=UTF-8''")[1];
    expect(decodeURIComponent(encoded)).toBe('we"ird\\name.zip');
  });
});
