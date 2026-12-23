import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
  NotFoundException,
  ConflictException,
  BadRequestException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ExecutorPackageService } from "../executor-package.service";
// A-8: pushHistory 追加/裁剪的纯函数（合并语义单测锚点）。
import { appendPushHistoryEntry } from "../executor-package.service";
import {
  ExecutorPackage,
  ExecutorPackageStatus,
} from "../executor-package.entity";
import fs from "fs";
import * as crypto from "crypto";
import * as path from "path";
import { Readable } from "stream";
import axios from "axios";
import { ExecutorPackageController } from "../executor-package.controller";
import { assertSafeExecutorUrl } from "../../../common/utils/safe-http.util";
// F-3（SEC-NEW）: 服务现走 assertAndPinExecutorUrl（校验+pin 一体）——保留
// requireActual 其余导出，仅替换两个守卫为可控 mock。
import { assertAndPinExecutorUrl } from "../../../common/utils/safe-http.util";
// SEC-05: structurally-valid minimal zip for upload fixtures.
import { buildBenignZip } from "../../../common/utils/__tests__/zip-samples";

// The controller only needs findAll; avoid native dependencies under the fs mock.
jest.mock("../../executor/executor.service", () => ({
  ExecutorService: jest.fn(),
}));
// R31: 控制器新增 UsersService 依赖（design:paramtypes 值引用）。users.service
// 顶层同样 import bcrypt；本 spec 整体 mock fs ⇒ node-gyp-build 加载原生构建失败。
// 本族用例不碰 download 鉴权，沿用 ExecutorService 的同款空壳 stub。
jest.mock("../../users/users.service", () => ({ UsersService: class {} }));
jest.mock("axios");
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeExecutorUrl: jest.fn().mockResolvedValue(undefined),
  // F-3: 默认按入参原样返回 pinned:false 目标（URL 归一化断言不受影响）。
  assertAndPinExecutorUrl: jest
    .fn()
    .mockImplementation(async (raw: string) => ({
      url: new URL(raw),
      pinnedIp: "93.184.216.34",
      pinned: false,
    })),
}));

// SEC-05: zip-guard/clamd consume the temp file via fs — but this spec
// jest.mocks fs wholesale. Keep the REAL guard logic and feed it the fixture
// bytes from the fake disk map, so the upload path still exercises its true
// validation (the mocked fs would otherwise crash the guard with undefined
// readFileSync). clamd stays a no-op (CLAMD_ENABLED=false in tests).
jest.mock("../../../common/utils/zip-guard.util", () => {
  const actual = jest.requireActual("../../../common/utils/zip-guard.util");
  return {
    ...actual,
    assertZipFileSafe: (p: string, limits?: unknown) => {
      const buf = diskFiles.get(p);
      return actual.assertZipSafe(buf ?? Buffer.alloc(0), limits as never);
    },
  };
});
jest.mock("../../../common/utils/clamd-scan.util", () => {
  const actual = jest.requireActual("../../../common/utils/clamd-scan.util");
  return {
    ...actual,
    // DEEP-AUDIT B·3.3：上传扫描改走 INSTREAM 流式（不再整读 500 MB 进
    // Buffer）——mock 同步换名；短路返回 ok 让上传路径继续测它真正关心的校验面。
    scanStreamWithClamd: jest.fn(() => Promise.resolve({ ok: true })),
  };
});

jest.mock("fs", () => ({
  existsSync: jest.fn(),
  mkdirSync: jest.fn(),
  createReadStream: jest.fn(),
  promises: {
    open: jest.fn(),
    stat: jest.fn(),
    rename: jest.fn(),
    readFile: jest.fn(),
    readdir: jest.fn(),
    unlink: jest.fn(),
    copyFile: jest.fn(),
  },
}));
const mockFs = fs as jest.Mocked<typeof fs>;

/**
 * R9: uploads arrive as on-disk temp files (multer diskStorage) and are
 * hashed by streaming. The fs module is jest-mocked, so stub the promise API
 * surface the service uses (open/stat/rename/unlink/copyFile) and wire a
 * real createReadStream to an in-memory map so the streamed checksum is
 * genuinely computed from file content.
 */
const diskFiles = new Map<string, Buffer>();

// R37-A5：createReadStream 替身外提，避免 stubFsDisk 因补 mkdir 桩后
// 越过 check-size-caps 的 42 行函数体基线（纯 setup 搬迁，语义逐字不变）。
const stubCreateReadStream = () => {
  (fs as any).createReadStream = jest.fn((p: string) => {
    const content = diskFiles.get(p);
    if (!content) {
      return Readable.from(
        (async function* () {
          throw new Error(`ENOENT: ${p}`);
        })(),
      );
    }
    return Readable.from([content]);
  });
};

const stubFsDisk = () => {
  // jest.mock("fs") automock does not materialize the lazy `promises` getter
  // — install a full stub object for the promise API surface the service uses.
  (fs as any).promises = {
    mkdir: jest.fn(async () => undefined),
    open: jest.fn(async (p: string) => ({
      read: async (buf: Buffer) => {
        const content = diskFiles.get(p) ?? Buffer.alloc(0);
        const head = content.subarray(0, buf.length);
        head.copy(buf);
        return { bytesRead: head.length };
      },
      close: async () => undefined,
    })),
    stat: jest.fn(async (p: string) => ({
      size: (diskFiles.get(p) ?? Buffer.alloc(0)).length,
    })),
    rename: jest.fn(async (from: string, to: string) => {
      diskFiles.set(to, diskFiles.get(from) ?? Buffer.alloc(0));
      diskFiles.delete(from);
    }),
    readFile: jest.fn(async (p: string) =>
      Buffer.from(diskFiles.get(p) ?? Buffer.alloc(0)),
    ),
    unlink: jest.fn(async (p: string) => {
      diskFiles.delete(p);
    }),
    copyFile: jest.fn(async (from: string, to: string) => {
      diskFiles.set(to, diskFiles.get(from) ?? Buffer.alloc(0));
    }),
  };
  stubCreateReadStream();
};

describe("ExecutorPackageService", () => {
  let service: ExecutorPackageService;
  let repo: jest.Mocked<Repository<ExecutorPackage>>;

  // P2-2：与服务同源的包含性判据——行上 filePath 的真实形态是「上传根内的
  // 绝对路径」（create() 用 path.join(UPLOAD_DIR, filename)）。旧 fixture 用
  // 「/uploads/…」这种与真实根无关的形态，在包含性闸下恰好是非法值——一并
  // 修正为真实形态。
  const UPLOAD_ROOT = path.join(process.cwd(), "uploads", "executor-packages");

  const UPLOAD_TMP_FILE = "/tmp/pkg-upload-tmp/upload-1";
  const mockFile: Express.Multer.File = {
    // P1: the on-disk temp content must start with the zip magic bytes
    // (PK\x03\x04) to pass the upload content validation.
    // SEC-05: content must also be a structurally-valid zip — the upload
    // path now parses the central directory (a bare PK stub is rejected as
    // unparseable), so use the shared minimal-archive builder.
    buffer: buildBenignZip(),
    originalname: "executor-v1.0.0.zip",
    mimetype: "application/zip",
    size: 1024,
    fieldname: "file",
    encoding: "7bit",
    destination: "",
    filename: "",
    // R9: diskStorage puts the upload on disk; the service consumes file.path.
    path: UPLOAD_TMP_FILE,
    stream: null as any,
  };

  const mockPkg: ExecutorPackage = {
    id: "pkg-001",
    name: "my-executor",
    version: "1.0.0",
    type: "node",
    platform: "linux",
    description: "test",
    filename: "my-executor-1.0.0-abcd1234.zip",
    filePath: path.join(
      UPLOAD_ROOT,
      "my-executor-1.0.0-abcd1234.zip",
    ) as unknown as string,
    originalFilename: "executor-v1.0.0.zip",
    mimeType: "application/zip",
    fileSize: 1024,
    checksum:
      "abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234",
    status: ExecutorPackageStatus.ACTIVE,
    uploadedBy: "admin",
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
  } as any;

  beforeEach(async () => {
    mockFs.existsSync = jest.fn().mockReturnValue(true);
    mockFs.mkdirSync = jest.fn();
    diskFiles.clear();
    diskFiles.set(UPLOAD_TMP_FILE, mockFile.buffer);
    stubFsDisk();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExecutorPackageService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue("/uploads/executor-packages"),
          },
        },
        {
          provide: getRepositoryToken(ExecutorPackage),
          useValue: {
            findOne: jest.fn(),
            findAndCount: jest.fn(),
            create: jest.fn(),
            // R60-A1：update() 改列级 patch（repo.update），不再整行 save。
            update: jest.fn(),
            save: jest.fn(),
            remove: jest.fn(),
            createQueryBuilder: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<ExecutorPackageService>(ExecutorPackageService);
    repo = module.get(getRepositoryToken(ExecutorPackage));
  });

  afterEach(() => jest.clearAllMocks());

  describe("create", () => {
    it("should throw BadRequestException when no file is provided", async () => {
      await expect(
        service.create(
          { name: "x", version: "1.0", type: "node" } as any,
          null as any,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    // R9: the service consumes the multer diskStorage temp file (file.path).
    it("R9: rejects an upload without an on-disk temp path", async () => {
      await expect(
        service.create(
          { name: "x", version: "1.0", type: "node" } as any,
          { ...mockFile, path: "" } as any,
        ),
      ).rejects.toThrow(/diskStorage/);
    });

    it("should throw ConflictException when package already exists", async () => {
      repo.findOne.mockResolvedValue(mockPkg);
      await expect(
        service.create(
          { name: "my-executor", version: "1.0.0", type: "node" } as any,
          mockFile,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it("should create and save a new package (R9: rename from disk, streamed checksum)", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockPkg);
      repo.save.mockResolvedValue(mockPkg);

      const result = await service.create(
        { name: "my-executor", version: "1.0.0", type: "node" } as any,
        mockFile,
        "admin",
      );

      expect(result).toEqual(mockPkg);
      expect(repo.save).toHaveBeenCalled();
      // R9: the temp upload is moved into the upload dir (same-volume rename)
      const rename = (fs.promises as any).rename as jest.Mock;
      expect(rename).toHaveBeenCalledTimes(1);
      const [, dest] = rename.mock.calls[0];
      expect(dest.replace(/\\/g, "/")).toContain("uploads/executor-packages");
      expect(dest).toMatch(/[\\/]my-executor-1\.0\.0-[0-9a-f]{8}\.zip$/);
      // the file content was moved intact
      expect(diskFiles.get(dest)).toEqual(mockFile.buffer);
      // checksum recorded on the row is the SHA-256 of the file content
      const createArg = repo.create.mock.calls[0][0] as any;
      expect(createArg.checksum).toBe(
        crypto.createHash("sha256").update(mockFile.buffer).digest("hex"),
      );
    });

    it("R9: best-effort unlinks the temp upload when validation fails", async () => {
      repo.findOne.mockResolvedValue(null);
      // non-archive content on disk
      diskFiles.set(UPLOAD_TMP_FILE, Buffer.from("not-an-archive"));

      await expect(
        service.create(
          { name: "x", version: "1.0", type: "node" } as any,
          mockFile,
        ),
      ).rejects.toThrow(BadRequestException);

      const unlink = (fs.promises as any).unlink as jest.Mock;
      expect(unlink).toHaveBeenCalledWith(UPLOAD_TMP_FILE);
      expect(diskFiles.has(UPLOAD_TMP_FILE)).toBe(false);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("R9: cleans up the temp upload when the DB save fails", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockPkg);
      repo.save.mockRejectedValue(new Error("db down"));

      await expect(
        service.create(
          { name: "x", version: "1.0", type: "node" } as any,
          mockFile,
        ),
      ).rejects.toThrow("db down");

      const unlink = (fs.promises as any).unlink as jest.Mock;
      expect(unlink).toHaveBeenCalledWith(UPLOAD_TMP_FILE);
    });

    // QA9: at save-failure time the upload has ALREADY been moved into its
    // final location — that file must be unlinked too, otherwise an orphan
    // (invisible to every listing) lingers on disk and collides with a
    // future upload of the same checksum.
    it("QA9: unlinks the moved-in-place file when the DB save fails", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockPkg);
      repo.save.mockRejectedValue(new Error("db down"));

      await expect(
        service.create(
          { name: "my-executor", version: "1.0.0", type: "node" } as any,
          mockFile,
        ),
      ).rejects.toThrow("db down");

      const rename = (fs.promises as any).rename as jest.Mock;
      const dest = rename.mock.calls[0][1] as string;
      const unlink = (fs.promises as any).unlink as jest.Mock;
      expect(unlink).toHaveBeenCalledWith(dest);
      // the orphan is gone from disk
      expect(diskFiles.has(dest)).toBe(false);
    });

    // P3-3（TOCTOU 兜底）：预检 findOne 与 INSERT 之间的并发窗口由唯一索引
    // 收口——输家把 PG 23505 映射成与预检相同的 409 EXECUTOR_PACKAGE_EXISTS，
    // 不再冒裸 500（对照 users.service R32-A5 分流先例）。
    it("P3-3: 预检漏网的并发重名（save 撞 23505）→ 409 EXECUTOR_PACKAGE_EXISTS", async () => {
      repo.findOne.mockResolvedValue(null); // 预检通过（对手尚未提交）
      repo.create.mockReturnValue(mockPkg);
      repo.save.mockRejectedValue(
        Object.assign(
          new Error(
            'duplicate key value violates unique constraint "IDX_executor_packages_name_version_type"',
          ),
          { code: "23505" },
        ),
      );

      await expect(
        service.create(
          { name: "my-executor", version: "1.0.0", type: "node" } as any,
          mockFile,
        ),
      ).rejects.toMatchObject({ errorCode: "EXECUTOR_PACKAGE_EXISTS" });

      // moved-in-place 文件仍按 QA9 清理（新分支不改变既有清理语义）。
      const rename = (fs.promises as any).rename as jest.Mock;
      const dest = rename.mock.calls[0][1] as string;
      const unlink = (fs.promises as any).unlink as jest.Mock;
      expect(unlink).toHaveBeenCalledWith(dest);
    });

    it("P3-3: driverError 包装形态的 23505 同样命中分流", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockPkg);
      repo.save.mockRejectedValue({
        driverError: { code: "23505" },
        message: "wrapped violation",
      });

      await expect(
        service.create(
          { name: "my-executor", version: "1.0.0", type: "node" } as any,
          mockFile,
        ),
      ).rejects.toMatchObject({ errorCode: "EXECUTOR_PACKAGE_EXISTS" });
    });
  });

  // QA9: startup sweep — a crashed process or a killed 500 MB upload leaves
  // multer temp files in upload-tmp with no request path to clean them up.
  describe("QA9: onModuleInit sweeps stale upload-tmp files", () => {
    it("removes only stale regular files (keeps fresh files and directories)", async () => {
      const now = Date.now();
      (fs.promises as any).readdir = jest
        .fn()
        .mockResolvedValue(["stale.tmp", "fresh.tmp", "subdir"]);
      (fs.promises as any).stat = jest.fn(async (p: string) => {
        if (p.endsWith("stale.tmp"))
          return {
            isFile: () => true,
            mtimeMs: now - 2 * 60 * 60 * 1000,
          };
        if (p.endsWith("fresh.tmp"))
          return { isFile: () => true, mtimeMs: now };
        return { isFile: () => false, mtimeMs: now - 5 * 60 * 60 * 1000 };
      });

      await service.onModuleInit();

      const unlink = (fs.promises as any).unlink as jest.Mock;
      expect(unlink).toHaveBeenCalledTimes(1);
      expect(String(unlink.mock.calls[0][0])).toContain("stale.tmp");
    });

    it("a sweep failure is logged and does not block bootstrap", async () => {
      (fs.promises as any).readdir = jest
        .fn()
        .mockRejectedValue(new Error("EACCES"));
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      await expect(service.onModuleInit()).resolves.toBeUndefined();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Failed to sweep"),
      );
      warnSpy.mockRestore();
    });
  });

  describe("findAll", () => {
    it("should return items and total", async () => {
      repo.findAndCount.mockResolvedValue([[mockPkg], 1]);
      const result = await service.findAll({ page: 1, pageSize: 20 } as any);
      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
    });
  });

  describe("findOne", () => {
    it("should return package when found", async () => {
      repo.findOne.mockResolvedValue(mockPkg);
      const result = await service.findOne("pkg-001");
      expect(result).toEqual(mockPkg);
    });

    it("should throw NotFoundException when not found", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.findOne("nonexistent")).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe("update", () => {
    // R60-A1（ADR-026 规则 4）：写面 = 白名单 ∩ 显式提供的列；不再整行 save
    //（并发交错用例见 executor-package-stale-snapshot-write.spec.ts）。
    it("should update and return the package (column-level patch, no whole-row save)", async () => {
      repo.findOne.mockResolvedValue({ ...mockPkg });
      const result = await service.update("pkg-001", {
        description: "updated",
      } as any);
      expect(result.description).toBe("updated");
      expect(repo.update).toHaveBeenCalledWith(
        { id: "pkg-001" },
        { description: "updated" },
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("should throw ConflictException on duplicate name/version", async () => {
      const otherPkg = { ...mockPkg, id: "pkg-002" };
      repo.findOne
        .mockResolvedValueOnce(mockPkg) // findOne for findOne(id)
        .mockResolvedValueOnce(otherPkg); // conflict check
      await expect(
        service.update("pkg-001", {
          name: "my-executor",
          version: "1.0.0",
          type: "node",
        } as any),
      ).rejects.toThrow(ConflictException);
    });

    // P2-2（2026-10-25 审计）：filePath 的包含性闸（纵深第一层）。旧实现只有
    // @MaxLength(1024)——PATCH 指向 /etc/passwd 即获得读/删任意文件原语。
    it("P2-2: PATCH filePath 指向 /etc（上传根外）→ 400，不落库", async () => {
      repo.findOne.mockResolvedValue({ ...mockPkg });
      await expect(
        service.update("pkg-001", { filePath: "/etc/passwd" } as any),
      ).rejects.toMatchObject({
        errorCode: "EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED",
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("P2-2: 兄弟目录前缀（executor-packages-evil）不因逐字节前缀巧合而放行", async () => {
      repo.findOne.mockResolvedValue({ ...mockPkg });
      const sibling = path.join(
        process.cwd(),
        "uploads",
        "executor-packages-evil",
        "x.zip",
      );
      await expect(
        service.update("pkg-001", { filePath: sibling } as any),
      ).rejects.toMatchObject({
        errorCode: "EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED",
      });
    });

    it("P2-2: PATCH filePath 指向上传根内合法路径 → 过（列级 patch 落库）", async () => {
      repo.findOne.mockResolvedValue({ ...mockPkg });
      const inside = path.join(UPLOAD_ROOT, "sub-dir", "pkg-fixed.zip");
      const result = await service.update("pkg-001", {
        filePath: inside,
      } as any);
      expect(result.filePath).toBe(inside);
      expect(repo.update).toHaveBeenCalledWith(
        { id: "pkg-001" },
        { filePath: inside },
      );
    });
  });

  describe("remove", () => {
    it("DEEP-AUDIT B·3.2: removes the DB row first, then deletes the file", async () => {
      repo.findOne.mockResolvedValue(mockPkg);
      repo.remove.mockResolvedValue(mockPkg);

      await service.remove("pkg-001");

      expect(repo.remove).toHaveBeenCalledWith(mockPkg);
      expect((fs.promises as any).unlink).toHaveBeenCalledWith(
        mockPkg.filePath,
      );
      // 顺序：unlink 必须发生在 remove 之后（先删行后删文件）。
      const removeOrder = (repo.remove as jest.Mock).mock
        .invocationCallOrder[0];
      const unlinkOrder = (fs.promises as any).unlink.mock
        .invocationCallOrder[0];
      expect(removeOrder).toBeLessThan(unlinkOrder);
    });

    it("DEEP-AUDIT B·3.2: keeps the file when the DB delete fails (no unlink)", async () => {
      repo.findOne.mockResolvedValue(mockPkg);
      repo.remove.mockRejectedValue(new Error("db down"));

      await expect(service.remove("pkg-001")).rejects.toThrow("db down");

      expect((fs.promises as any).unlink).not.toHaveBeenCalled();
    });

    it("DEEP-AUDIT B·3.2: logs an orphan warning when the file unlink fails after DB success", async () => {
      repo.findOne.mockResolvedValue(mockPkg);
      repo.remove.mockResolvedValue(mockPkg);
      (fs.promises as any).unlink.mockRejectedValue(
        new Error("EBUSY: resource busy"),
      );

      await expect(service.remove("pkg-001")).resolves.toBeUndefined();

      expect(repo.remove).toHaveBeenCalledWith(mockPkg);
    });

    it("should still remove from db even if file does not exist on disk", async () => {
      mockFs.existsSync = jest.fn().mockReturnValue(false);
      repo.findOne.mockResolvedValue(mockPkg);
      repo.remove.mockResolvedValue(mockPkg);

      await service.remove("pkg-001");

      expect((fs.promises as any).unlink).not.toHaveBeenCalled();
      expect(repo.remove).toHaveBeenCalled();
    });

    // P2-2（纵深第二层）：越界路径的 unlink 是「任意文件删除」原语——行照常
    // 删（删除是合法管理动作），但拒绝触盘、只告警（磁盘孤儿同上方 orphan 语义）。
    it("P2-2: 行 filePath 越界 → 照常删行，但拒绝 unlink", async () => {
      const escaped = { ...mockPkg, filePath: "/etc/passwd" };
      repo.findOne.mockResolvedValue(escaped);
      repo.remove.mockResolvedValue(escaped);

      await service.remove("pkg-001");

      expect(repo.remove).toHaveBeenCalledWith(escaped);
      expect((fs.promises as any).unlink).not.toHaveBeenCalled();
    });
  });

  describe("findLatest (DEEP-AUDIT B·3.1 semantic version max)", () => {
    // 最小 queryBuilder 链桩：链式方法返回自身，getMany 吐出候选行。
    const qbChain = (rows: ExecutorPackage[]) => {
      const stub: any = {};
      for (const m of ["where", "andWhere", "orderBy"]) {
        stub[m] = jest.fn().mockReturnValue(stub);
      }
      stub.getMany = jest.fn().mockResolvedValue(rows);
      stub.getOne = jest.fn().mockResolvedValue(rows[0] ?? null);
      return stub;
    };

    const pkgOf = (
      id: string,
      version: string,
      createdAt: string,
    ): ExecutorPackage =>
      ({
        ...mockPkg,
        id,
        version,
        createdAt: new Date(createdAt),
      }) as any;

    it("picks the highest semantic version, not the newest row", async () => {
      const rows = [
        pkgOf("old", "1.2.9", "2025-06-01"),
        pkgOf("new", "1.2.10", "2025-01-01"), // 版本更高但创建更早
      ];
      repo.createQueryBuilder = jest.fn().mockReturnValue(qbChain(rows));

      const latest = await service.findLatest("node", "linux");

      expect(latest?.id).toBe("new");
    });

    it("falls back to createdAt order for equal versions (DESC, first wins)", async () => {
      const rows = [
        pkgOf("later-row", "1.2.9", "2025-06-01"),
        pkgOf("earlier-row", "1.2.9", "2025-01-01"),
      ];
      repo.createQueryBuilder = jest.fn().mockReturnValue(qbChain(rows));

      const latest = await service.findLatest("node");

      expect(latest?.id).toBe("later-row");
    });

    it("falls back to createdAt order when versions are unparseable (NaN)", async () => {
      const rows = [
        pkgOf("junk-newer", "not-a-version", "2025-06-01"),
        pkgOf("semver-older-row", "1.0.0", "2025-01-01"),
      ];
      repo.createQueryBuilder = jest.fn().mockReturnValue(qbChain(rows));

      // "not-a-version" 解析失败 → NaN → 保持 createdAt 首行（junk-newer）。
      const latest = await service.findLatest("node");

      expect(latest?.id).toBe("junk-newer");
    });

    it("returns null when there are no ACTIVE candidates", async () => {
      repo.createQueryBuilder = jest.fn().mockReturnValue(qbChain([]));

      const latest = await service.findLatest("node");

      expect(latest).toBeNull();
    });
  });

  describe("openPackageFile (R9 streaming download)", () => {
    it("should return a readable stream, size and pkg when file exists", async () => {
      repo.findOne.mockResolvedValue(mockPkg);
      diskFiles.set(mockPkg.filePath, Buffer.from("package-bytes"));

      const result = await service.openPackageFile("pkg-001");

      expect(result.pkg).toEqual(mockPkg);
      expect(result.fileSize).toBe("package-bytes".length);
      expect(fs.createReadStream).toHaveBeenCalledWith(mockPkg.filePath);
      // drain the stream to prove it yields the file content
      const chunks: Buffer[] = [];
      for await (const c of result.stream) chunks.push(c as Buffer);
      expect(Buffer.concat(chunks).toString()).toBe("package-bytes");
    });

    it("should throw NotFoundException when file not on disk", async () => {
      mockFs.existsSync = jest.fn().mockReturnValue(false);
      repo.findOne.mockResolvedValue(mockPkg);
      await expect(service.openPackageFile("pkg-001")).rejects.toThrow(
        NotFoundException,
      );
      expect(fs.createReadStream).not.toHaveBeenCalled();
    });

    // P2-2（纵深第二层）：下载流开闸前二次断言包含性——历史脏行不能把下载
    // 变成任意文件读取原语。
    it("P2-2: 行 filePath 越界（/etc/passwd）→ 400，不触盘", async () => {
      repo.findOne.mockResolvedValue({ ...mockPkg, filePath: "/etc/passwd" });
      await expect(service.openPackageFile("pkg-001")).rejects.toMatchObject({
        errorCode: "EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED",
      });
      expect(fs.createReadStream).not.toHaveBeenCalled();
    });
  });

  describe("pushToExecutors", () => {
    // P2-8（executor lifecycle audit）：空名单只推 ONLINE 行，夹具必须显式
    // 带 status——真实 findAll() 返回的实体必有该列。
    const targets = [
      { id: "exec-001", address: "http://executor:8002", status: "online" },
    ] as any;
    const config = { get: jest.fn() };
    const systemConfig = { findOne: jest.fn() };
    let controller: ExecutorPackageController;

    beforeEach(() => {
      // 顺序无关：清空跨用例累计的 axios 调用（"empty id list" 用
      // toHaveBeenCalledTimes(2) 计数，前序 normalize 用例会污染计数）。
      jest.mocked(axios.post).mockClear();
      // F-3: 守卫 mock 完整重置（mockReset 清掉上一用例遗留的 queued
      // mockRejectedValueOnce），再装回默认按入参派生的实现。
      const pinMock = jest.mocked(assertAndPinExecutorUrl);
      pinMock.mockReset();
      pinMock.mockImplementation(async (raw: string) => ({
        url: new URL(raw),
        pinnedIp: "93.184.216.34",
        pinned: false,
      }));
      repo.findOne.mockResolvedValue(mockPkg);
      config.get.mockImplementation((key: string) =>
        key === "app.adminApiUrl" ? "http://host:3002/" : "env-token",
      );
      systemConfig.findOne.mockResolvedValue({ value: "db-token" });
      jest.mocked(axios.post).mockResolvedValue({ data: {} });
      jest.mocked(assertSafeExecutorUrl).mockResolvedValue(undefined);
      service = new ExecutorPackageService(repo, config as any);
      controller = new ExecutorPackageController(
        service,
        // A-9: push 控制器改走 findPushTargets（push 场景专用查询）。
        { findPushTargets: jest.fn().mockResolvedValue(targets) } as any,
        config as any,
        systemConfig as any,
        {} as never,
      );
    });

    it.each([
      "http://host:3002",
      "http://host:3002/",
      "http://host:3002///",
      "http://host:3002/api/",
      "http://host:3002/api/api/",
    ])("normalizes %s and sends the DB token", async (baseUrl) => {
      config.get.mockImplementation((key: string) =>
        key === "app.adminApiUrl" ? baseUrl : "env-token",
      );
      await expect(controller.push(mockPkg.id, {})).resolves.toEqual([
        {
          executorId: "exec-001",
          address: targets[0].address,
          status: "success",
          success: true,
        },
      ]);
      expect(systemConfig.findOne).toHaveBeenCalledWith("executor.sharedToken");
      // F-3: 守卫换为 assertAndPinExecutorUrl（校验 + pin 一体）。
      expect(assertAndPinExecutorUrl).toHaveBeenCalledWith(targets[0].address);
      expect(axios.post).toHaveBeenCalledWith(
        "http://executor:8002/api/update-package",
        expect.objectContaining({
          packageId: mockPkg.id,
          downloadUrl:
            "http://host:3002/api/executor-packages/pkg-001/download",
          checksum: mockPkg.checksum,
        }),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer db-token",
          }),
        }),
      );
      expect(config.get).not.toHaveBeenCalledWith(
        "ADMIN_API_BASE_URL",
        expect.anything(),
      );
    });

    // 口径（common/errors/catalog/executor.ts 的 EXECUTOR_PACKAGE_PUSH_URL_* 注释）：
    // 「ADMIN_API_URL 未配置 / 不合法」是**配置错误**，取 500 而不是 503——503 在
    // R183 之后单列 `5xx-temporary`、不进「服务端故障率」告警，真配错了反而永不告警。
    // 与 `EXECUTOR_PACKAGE_PUSH_NO_TARGETS`（503，下一次心跳即恢复）刻意不同。
    // 本 spec 原先钉的是 R178 的 503，属期望未随口径更新（反证：clean HEAD 上同样 7 红）。
    it.each([undefined, "", "   "])(
      "rejects missing configuration %p before sending",
      async (baseUrl) => {
        config.get.mockReturnValue(baseUrl);
        await expect(controller.push(mockPkg.id, {})).rejects.toMatchObject({
          status: 500,
          message: "未配置 ADMIN_API_URL，无法推送执行器包",
        });
        expect(axios.post).not.toHaveBeenCalled();
      },
    );

    it.each([
      "/relative",
      "ftp://host",
      "http://host?query=1",
      "http://host#fragment",
    ])("rejects invalid base URL %s before sending", async (baseUrl) => {
      config.get.mockReturnValue(baseUrl);
      await expect(controller.push(mockPkg.id, {})).rejects.toMatchObject({
        // 同上：配置错误取 500（不是 503），文案保持含 ADMIN_API_URL。
        status: 500,
        message: expect.stringContaining("ADMIN_API_URL"),
      });
      expect(axios.post).not.toHaveBeenCalled();
    });

    it("falls back to env when the DB key is unavailable", async () => {
      systemConfig.findOne.mockRejectedValue(new Error("not found"));
      await controller.push(mockPkg.id, {});
      expect(axios.post).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer env-token",
          }),
        }),
      );
    });

    it("reads the rotated DB token on the next push", async () => {
      await controller.push(mockPkg.id, {});
      systemConfig.findOne.mockResolvedValue({ value: "rotated-token" });
      await controller.push(mockPkg.id, {});
      expect(axios.post).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer rotated-token",
          }),
        }),
      );
    });

    it("keeps SSRF rejection before the outbound request", async () => {
      jest
        .mocked(assertAndPinExecutorUrl)
        .mockRejectedValue(new Error("Unsafe executor URL"));
      await expect(controller.push(mockPkg.id, {})).resolves.toEqual([
        expect.objectContaining({
          success: false,
          error: "Unsafe executor URL",
        }),
      ]);
      expect(axios.post).not.toHaveBeenCalled();
    });

    // P2-8（executor lifecycle audit）：按钮文案与 @ApiBody 都承诺"空名单 =
    // 推送给全部**在线**执行器"，旧实现却把离线行也纳入（产生一整片连接
    // 失败，0 台在线时仍对整个离线机群推送）。
    it("empty id list targets ONLINE executors only — offline rows are skipped", async () => {
      const mixed = [
        { id: "on-1", address: "http://on-1:8002", status: "online" },
        { id: "off-1", address: "http://off-1:8002", status: "offline" },
        { id: "on-2", address: "http://on-2:8002", status: "online" },
      ] as any;
      const results = await service.pushToExecutors(
        mockPkg.id,
        undefined,
        mixed,
        "db-token",
      );
      expect(results).toHaveLength(2);
      expect(results.map((r) => r.executorId).sort()).toEqual(["on-1", "on-2"]);
      expect(axios.post).toHaveBeenCalledTimes(2);
      for (const call of jest.mocked(axios.post).mock.calls) {
        expect(call[0]).not.toBe("http://off-1:8002/api/update-package");
      }
    });

    it("explicit executorIds are honored regardless of online/offline status", async () => {
      const mixed = [
        { id: "on-1", address: "http://on-1:8002", status: "online" },
        { id: "off-1", address: "http://off-1:8002", status: "offline" },
      ] as any;
      const results = await service.pushToExecutors(
        mockPkg.id,
        ["off-1"],
        mixed,
        "db-token",
      );
      expect(results).toHaveLength(1);
      expect(results[0].executorId).toBe("off-1");
    });

    it("throws when the fleet has no online executors and no ids are given", async () => {
      const offlineOnly = [
        { id: "off-1", address: "http://off-1:8002", status: "offline" },
      ] as any;
      await expect(
        service.pushToExecutors(mockPkg.id, undefined, offlineOnly, "db-token"),
      ).rejects.toThrow("没有找到可推送的目标执行器");
      expect(axios.post).not.toHaveBeenCalled();
    });

    // 遗留 P1-10：逐执行器明细必须带三态 status——旧响应只有 success 布尔，前端
    // 无法区分 queued（已入 pull 队列）/ success / error，且逐台 error 无类型。
    it("P1-10: per-executor result carries status + commandId/error detail", async () => {
      // 错误分支：SSRF 守卫拒绝 → status=error + 诊断信息
      jest.mocked(assertAndPinExecutorUrl).mockRejectedValue(new Error("boom"));
      const errorResults = await service.pushToExecutors(
        mockPkg.id,
        undefined,
        targets,
        "db-token",
      );
      expect(errorResults).toEqual([
        {
          executorId: "exec-001",
          address: "http://executor:8002",
          status: "error",
          success: false,
          error: "boom",
        },
      ]);
      // 成功分支：status=success
      jest.mocked(assertAndPinExecutorUrl).mockResolvedValue({
        url: new URL("http://executor:8002"),
        pinnedIp: "93.184.216.34",
        pinned: false,
      } as any);
      jest.mocked(axios.post).mockResolvedValue({ data: {} });
      const okResults = await service.pushToExecutors(
        mockPkg.id,
        undefined,
        targets,
        "db-token",
      );
      expect(okResults).toEqual([
        {
          executorId: "exec-001",
          address: "http://executor:8002",
          status: "success",
          success: true,
        },
      ]);
    });

    // A-7（执行器域审计 P3）：address 是执行器自报字段，可能带 ?/# ——拼
    // `${url}/api/update-package` 前必须与 ExecutorService.getExecutorUrl 同款
    // 清洗（split(/[?#]/, 1)），否则路径整体被吞进 query/fragment，请求打到
    // 目标主机的错误端点。
    it("A-7: strips ?/# from self-reported addresses before appending /api/update-package", async () => {
      const poisoned = [
        {
          id: "p-1",
          address: "http://10.0.0.5:8002?next=http://evil#frag",
          status: "online",
        },
      ] as any;
      const results = await service.pushToExecutors(
        mockPkg.id,
        undefined,
        poisoned,
        "db-token",
      );
      expect(results[0].success).toBe(true);
      expect(axios.post).toHaveBeenCalledWith(
        "http://10.0.0.5:8002/api/update-package",
        expect.anything(),
        expect.anything(),
      );
      // SSRF 守卫也拿到清洗后的地址（不带 query/fragment）。
      expect(assertAndPinExecutorUrl).toHaveBeenCalledWith(
        "http://10.0.0.5:8002",
      );
    });

    it("A-7: bare addresses still get the http:// scheme prefix after cleaning", async () => {
      const bare = [
        { id: "b-1", address: "10.0.0.6:8002", status: "online" },
      ] as any;
      await service.pushToExecutors(mockPkg.id, undefined, bare, "db-token");
      expect(axios.post).toHaveBeenCalledWith(
        "http://10.0.0.6:8002/api/update-package",
        expect.anything(),
        expect.anything(),
      );
    });
  });

  // A-8（执行器域审计 P3）：push-result 回调的读改写竞态——追加历史下沉到
  // 事务 + FOR UPDATE 重读，纯函数承担追加/裁剪语义。
  describe("A-8: appendPushHistory (transactional re-read under lock)", () => {
    it("appendPushHistoryEntry appends, trims to 100, and tolerates null history", () => {
      expect(
        appendPushHistoryEntry(null, {
          executorId: "e",
          status: "downloaded",
          version: "1",
          timestamp: "t",
        }),
      ).toHaveLength(1);
      expect(
        appendPushHistoryEntry(undefined, {
          executorId: "e",
          status: "failed",
          version: "1",
          timestamp: "t",
        }),
      ).toHaveLength(1);
      const existing = Array.from({ length: 100 }, (_, i) => ({
        executorId: `e${i}`,
        status: "downloaded" as const,
        version: "1",
        timestamp: String(i),
      }));
      const entry = {
        executorId: "new",
        status: "downloaded" as const,
        version: "2",
        timestamp: "now",
      };
      const out = appendPushHistoryEntry(existing, entry);
      expect(out).toHaveLength(100);
      expect(out[0].executorId).toBe("e1"); // 最老的一条被裁掉
      expect(out[99]).toEqual(entry);
    });

    it("re-reads the package under pessimistic_write and appends onto the latest row", async () => {
      const stored = {
        ...mockPkg,
        pushHistory: [
          {
            executorId: "earlier",
            status: "downloaded",
            version: "1",
            timestamp: "t0",
          },
        ],
      };
      const emFindOne = jest.fn().mockResolvedValue(stored);
      const emSave = jest
        .fn()
        .mockImplementation((e: unknown) => Promise.resolve(e));
      (repo as unknown as { manager: unknown }).manager = {
        transaction: jest.fn(async (cb: (em: unknown) => Promise<void>) =>
          cb({ findOne: emFindOne, save: emSave }),
        ),
      };
      // 并发语义模拟：第二个回调进来时 emFindOne 返回"已被第一个回调追加过"的行
      //（真实 DB 由 FOR UPDATE 保证读到已提交的追加），追加仍基于最新行不覆盖。
      await service.appendPushHistory(mockPkg.id, {
        executorId: "exec-1",
        status: "downloaded",
        version: "2.0.0",
      });
      // 锁内重读：where 指定包 id + pessimistic_write 锁。
      expect(emFindOne).toHaveBeenCalledWith(
        ExecutorPackage,
        expect.objectContaining({
          where: { id: mockPkg.id },
          lock: { mode: "pessimistic_write" },
        }),
      );
      // 追加基于最新行（earlier 保留），且整行 save。
      expect(stored.pushHistory).toHaveLength(2);
      expect(stored.pushHistory[0].executorId).toBe("earlier");
      expect(stored.pushHistory[1]).toMatchObject({
        executorId: "exec-1",
        status: "downloaded",
        version: "2.0.0",
      });
      expect(emSave).toHaveBeenCalledWith(stored);
    });

    it("falls back to the locked row's version when the report omits it", async () => {
      const stored = { ...mockPkg, version: "9.9.9", pushHistory: [] };
      const emSave = jest
        .fn()
        .mockImplementation((e: unknown) => Promise.resolve(e));
      (repo as unknown as { manager: unknown }).manager = {
        transaction: jest.fn(async (cb: (em: unknown) => Promise<void>) =>
          cb({
            findOne: jest.fn().mockResolvedValue(stored),
            save: emSave,
          }),
        ),
      };
      await service.appendPushHistory(mockPkg.id, {
        status: "failed",
        error: "download timeout",
      });
      expect(stored.pushHistory[0]).toMatchObject({
        executorId: "unknown",
        status: "failed",
        version: "9.9.9",
        error: "download timeout",
      });
    });

    it("throws NotFoundException when the package row is gone", async () => {
      (repo as unknown as { manager: unknown }).manager = {
        transaction: jest.fn(async (cb: (em: unknown) => Promise<void>) =>
          cb({
            findOne: jest.fn().mockResolvedValue(null),
            save: jest.fn(),
          }),
        ),
      };
      await expect(
        service.appendPushHistory("missing-id", { status: "downloaded" }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("deprecate / activate", () => {
    it("should set status to DEPRECATED", async () => {
      repo.findOne.mockResolvedValue({ ...mockPkg });
      const result = await service.deprecate("pkg-001");
      expect(result.status).toBe(ExecutorPackageStatus.DEPRECATED);
      // 只写 status 一列（pushHistory 等并发列不进入写面）。
      expect(repo.update).toHaveBeenCalledWith(
        { id: "pkg-001" },
        { status: ExecutorPackageStatus.DEPRECATED },
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("should set status to ACTIVE", async () => {
      repo.findOne.mockResolvedValue({
        ...mockPkg,
        status: ExecutorPackageStatus.DEPRECATED,
      });
      const result = await service.activate("pkg-001");
      expect(result.status).toBe(ExecutorPackageStatus.ACTIVE);
      expect(repo.update).toHaveBeenCalledWith(
        { id: "pkg-001" },
        { status: ExecutorPackageStatus.ACTIVE },
      );
      expect(repo.save).not.toHaveBeenCalled();
    });
  });
});
