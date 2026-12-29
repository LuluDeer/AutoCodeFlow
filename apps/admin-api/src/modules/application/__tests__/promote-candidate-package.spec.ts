import {
  BadRequestException,
  ExecutionContext,
  NotFoundException,
  ValidationPipe,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { AppError } from "../../../common/errors/app-error";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { buildZip } from "../../../common/utils/__tests__/zip-samples";
import { UserRole } from "../../users/entities/user.entity";
import { ApplicationController } from "../application.controller";
import { PromoteCandidatePackageDto } from "../dto/application.dto";

/**
 * 候选包 → 应用（POST /applications/from-candidate-package）。
 *
 * 闭环缺口：桌面 agent 把 SOP 指派结果打成候选包传到 executor_packages 后，
 * 此前没有任何后端路径把它变成 applications 里可部署的行，管理员只能手工
 * 下载 zip 再走 /applications/upload。
 *
 * 本组用例跑的是**真实控制器 + 真实文件系统**（只在仓库 uploads/ 下建临时
 * 文件，afterEach 清掉），service 用内存替身：
 *   · 源包 pkg.filePath 必须留在 executor-packages 上传根内（真实包含性断言）；
 *   · 落地目标是与应用 upload 同一布局 uploads/packages/<appId>/<sha>/<name>.zip；
 *   · 源包**只复制、不移动不删除**（执行器还要下载它）。
 */
const ADMIN = {
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
} as any;

// 真实上传根（executor-package.service 的 UPLOAD_DIR 在模块加载期用
// process.cwd() 固定，故测试必须把源包放在这个真实目录里）。
const EXEC_PKG_ROOT = path.join(process.cwd(), "uploads", "executor-packages");
const APP_PKG_ROOT = path.join(process.cwd(), "uploads", "packages");

const PACKAGE_ID = "3f1c2a4e-5b6d-4c7e-8f90-a1b2c3d4e5f6";
const APP_ID = "0b7f6e5d-4c3b-4a29-8877-665544332211";
const API_BASE = "https://api.example.com";

/** manifest.yaml → readManifestFromZip 的最小 YAML 归一分支。 */
const candidateZip = () =>
  buildZip([
    {
      name: "manifest.yaml",
      data: Buffer.from("entrypoint: main.py\nruntime: python\n"),
    },
    { name: "main.py", data: Buffer.from("print('hi')\n") },
  ]);

const shaOf = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

describe("POST /applications/from-candidate-package", () => {
  let svc: {
    findByName: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    recordUploadVersion: jest.Mock;
  };
  let packages: { findOne: jest.Mock };
  let controller: ApplicationController;
  let apiBase: string | undefined;
  let pkgBytes: Buffer;
  let pkgFile: string;
  let seq = 0;

  const configStub = () =>
    ({
      get: (key: string) => (key === "app.apiBaseUrl" ? apiBase : undefined),
    }) as any;

  const packageRow = (over: Record<string, unknown> = {}) => ({
    id: PACKAGE_ID,
    name: "sop-nightly-report",
    version: "2.0.0+agent.k2",
    filePath: pkgFile,
    fileSize: pkgBytes.length,
    originalFilename: "candidate.zip",
    filename: "candidate.zip",
    type: "python",
    ...over,
  });

  beforeEach(() => {
    apiBase = API_BASE;
    svc = {
      findByName: jest.fn().mockResolvedValue(null),
      create: jest.fn(async (dto: any) => ({ id: APP_ID, ...dto })),
      update: jest.fn(async (id: string, dto: any) => ({ id, ...dto })),
      recordUploadVersion: jest.fn().mockResolvedValue(undefined),
    };
    packages = { findOne: jest.fn(async () => packageRow()) };
    controller = new ApplicationController(
      svc as any,
      {} as any,
      configStub(),
      undefined,
      undefined,
      undefined,
      packages as any,
    );

    fs.mkdirSync(EXEC_PKG_ROOT, { recursive: true });
    pkgBytes = candidateZip();
    pkgFile = path.join(
      EXEC_PKG_ROOT,
      `promote-candidate-${process.pid}-${Date.now()}-${seq++}.zip`,
    );
    fs.writeFileSync(pkgFile, pkgBytes);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    try {
      if (pkgFile) fs.rmSync(pkgFile, { force: true });
    } catch {
      // best-effort
    }
    try {
      fs.rmSync(path.join(APP_PKG_ROOT, APP_ID), {
        recursive: true,
        force: true,
      });
    } catch {
      // best-effort
    }
  });

  const landedPath = (sha: string, origName = "candidate.zip") =>
    path.join(APP_PKG_ROOT, APP_ID, sha, origName);

  it("成功：落盘到内容寻址目录、回填 entrypoint/runtime，且源包未被移动", async () => {
    const sha = shaOf(pkgBytes);
    const app = await controller.promoteCandidatePackage(
      { packageId: PACKAGE_ID },
      ADMIN,
    );

    // 返回与 GET /applications/:id 同形的应用行（201 由 Nest 的 POST 默认给）
    expect(app.id).toBe(APP_ID);
    expect(app.packageUrl).toBe(
      `${API_BASE}/uploads/packages/${APP_ID}/${sha}/candidate.zip`,
    );

    // 真实落盘，字节与源包一致
    const target = landedPath(sha);
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readFileSync(target).equals(pkgBytes)).toBe(true);

    // 源包仍在原位（执行器还要下载它）——copy 语义，不是 move
    expect(fs.existsSync(pkgFile)).toBe(true);
    expect(fs.readFileSync(pkgFile).equals(pkgBytes)).toBe(true);

    // 名称由 sop-<slug> 派生，版本缺省 1.0.0，manifest 回填
    expect(svc.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "nightly-report",
        version: "1.0.0",
        runtime: "python",
        entrypoint: "main.py",
        manifest: expect.objectContaining({ entrypoint: "main.py" }),
      }),
      ADMIN,
    );
    expect(svc.update).toHaveBeenCalledWith(
      APP_ID,
      expect.objectContaining({
        packageUrl: `${API_BASE}/uploads/packages/${APP_ID}/${sha}/candidate.zip`,
        runtime: "python",
        version: "1.0.0",
        entrypoint: "main.py",
      }),
      ADMIN,
      // 上传流自拼的 URL 不是用户输入 ⇒ 声明可信来源（与 /applications/upload 同）
      { trustedPackageUrl: true },
    );
    expect(svc.recordUploadVersion).toHaveBeenCalledWith(app, ADMIN);
  });

  it("同名再次调用复用同一应用 id（upsert），不重复建行", async () => {
    await controller.promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN);
    svc.findByName.mockResolvedValue({ id: APP_ID, name: "nightly-report" });

    const second = await controller.promoteCandidatePackage(
      { packageId: PACKAGE_ID },
      ADMIN,
    );

    expect(svc.create).toHaveBeenCalledTimes(1);
    expect(second.id).toBe(APP_ID);
    expect(svc.update).toHaveBeenLastCalledWith(
      APP_ID,
      expect.objectContaining({ packageUrl: expect.stringContaining(APP_ID) }),
      ADMIN,
      { trustedPackageUrl: true },
    );
  });

  it("显式 name/version/projectId 覆盖缺省派生值", async () => {
    await controller.promoteCandidatePackage(
      {
        packageId: PACKAGE_ID,
        name: "explicit-app",
        version: "9.9.9",
        projectId: "default",
      },
      ADMIN,
    );
    expect(svc.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "explicit-app",
        version: "9.9.9",
        projectId: "default",
      }),
      ADMIN,
    );
  });

  it("包内无 runtime 声明时沿用既有应用的 runtime（不静默改写）", async () => {
    // 无 manifest 的候选包 + type=universal：旧实现会回落 python，把一个既有
    // node 应用改坏（下次部署用错解释器）。
    pkgBytes = buildZip([
      { name: "main.js", data: Buffer.from("console.log(1)\n") },
    ]);
    fs.writeFileSync(pkgFile, pkgBytes);
    packages.findOne.mockResolvedValue(
      packageRow({ type: "universal", fileSize: pkgBytes.length }),
    );
    svc.findByName.mockResolvedValue({
      id: APP_ID,
      name: "nightly-report",
      runtime: "node",
    });

    await controller.promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN);

    expect(svc.update).toHaveBeenCalledWith(
      APP_ID,
      expect.objectContaining({ runtime: "node" }),
      ADMIN,
      { trustedPackageUrl: true },
    );
  });

  it("DTO：packageId 非 UUID / 缺失 / 超长 name → 400", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const validate = (value: object) =>
      pipe.transform(value, {
        type: "body",
        metatype: PromoteCandidatePackageDto,
      });

    await expect(validate({ packageId: "not-a-uuid" })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validate({})).rejects.toThrow(BadRequestException);
    await expect(
      validate({ packageId: PACKAGE_ID, name: "x".repeat(101) }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validate({ packageId: PACKAGE_ID, projectId: "not-a-project" }),
    ).rejects.toThrow(BadRequestException);
    await expect(validate({ packageId: PACKAGE_ID })).resolves.toBeTruthy();
  });

  it("包文件缺失 → EXECUTOR_PACKAGE_FILE_MISSING（404），不落盘", async () => {
    packages.findOne.mockResolvedValue(
      packageRow({ filePath: path.join(EXEC_PKG_ROOT, "does-not-exist.zip") }),
    );
    const err = await controller
      .promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN)
      .catch((e) => e);
    // AppError 按状态码改写原型链 ⇒ 断言 Nest 内置类 + errorCode（仓库既有口径）
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as AppError).errorCode).toBe("EXECUTOR_PACKAGE_FILE_MISSING");
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("filePath 越出上传根 → EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED（400）", async () => {
    packages.findOne.mockResolvedValue(packageRow({ filePath: "/etc/passwd" }));
    const err = await controller
      .promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN)
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as AppError).errorCode).toBe(
      "EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED",
    );
    // 越界路径连 stat 都不该发生（读取原语在闸后被挡住）
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("上传根内但不是常规文件（目录）→ EXECUTOR_PACKAGE_FILE_MISSING", async () => {
    const dir = path.join(EXEC_PKG_ROOT, `dir-${process.pid}-${Date.now()}`);
    fs.mkdirSync(dir, { recursive: true });
    packages.findOne.mockResolvedValue(packageRow({ filePath: dir }));
    try {
      const err = await controller
        .promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN)
        .catch((e) => e);
      expect((err as AppError).errorCode).toBe("EXECUTOR_PACKAGE_FILE_MISSING");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("内容不是 zip → APP_UPLOAD_NOT_ZIP_ARCHIVE（400）", async () => {
    fs.writeFileSync(pkgFile, Buffer.from("not a zip at all"));
    const err = await controller
      .promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN)
      .catch((e) => e);
    expect((err as AppError).errorCode).toBe("APP_UPLOAD_NOT_ZIP_ARCHIVE");
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("超过 200MB → 被体积闸拒绝（与 /applications/upload 同上限）", async () => {
    jest.spyOn(fs.promises, "stat").mockResolvedValue({
      size: 200 * 1024 * 1024 + 1,
      isFile: () => true,
    } as any);
    const err = await controller
      .promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN)
      .catch((e) => e);
    expect((err as AppError).errorCode).toBe("APP_UPLOAD_ZIP_GUARD_REJECTED");
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("未配置 API_BASE_URL → APP_UPLOAD_BASE_URL_NOT_CONFIGURED（500），不落盘", async () => {
    apiBase = undefined;
    controller = new ApplicationController(
      svc as any,
      {} as any,
      configStub(),
      undefined,
      undefined,
      undefined,
      packages as any,
    );
    const err = await controller
      .promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN)
      .catch((e) => e);
    expect((err as AppError).errorCode).toBe(
      "APP_UPLOAD_BASE_URL_NOT_CONFIGURED",
    );
    expect(
      fs.existsSync(path.join(APP_PKG_ROOT, APP_ID)) &&
        fs.readdirSync(path.join(APP_PKG_ROOT, APP_ID)).length > 0,
    ).toBe(false);
  });

  it("update 失败时清理本次新落盘文件（不留孤儿 zip）", async () => {
    const sha = shaOf(pkgBytes);
    svc.update.mockRejectedValue(new Error("db down"));
    await expect(
      controller.promoteCandidatePackage({ packageId: PACKAGE_ID }, ADMIN),
    ).rejects.toThrow("db down");
    expect(fs.existsSync(landedPath(sha))).toBe(false);
    // 源包同样不受影响
    expect(fs.existsSync(pkgFile)).toBe(true);
  });

  it("RBAC：@Roles(ADMIN) 且 RolesGuard 拒绝普通用户", () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        ApplicationController.prototype.promoteCandidatePackage,
      ),
    ).toEqual([UserRole.ADMIN]);

    const guard = new RolesGuard(new Reflector());
    const ctx = (role: UserRole): ExecutionContext =>
      ({
        getHandler: () =>
          ApplicationController.prototype.promoteCandidatePackage,
        getClass: () => ApplicationController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as unknown as ExecutionContext;
    expect(guard.canActivate(ctx(UserRole.USER))).toBe(false);
    expect(guard.canActivate(ctx(UserRole.ADMIN))).toBe(true);
  });
});
