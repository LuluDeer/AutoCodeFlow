import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { ConfigService } from "@nestjs/config";
import {
  ExecutorPackageService,
  isPathInsideUploadRoot,
} from "../executor-package.service";
import { ExecutorPackageType } from "../executor-package.entity";
import { buildBenignZip } from "../../../common/utils/__tests__/zip-samples";

// Node 22 的 node:crypto 命名空间属性不可 spyOn，改用可配置的模块替身
// （其余导出直通真实实现，校验和与 zip 计算仍走真码）。
jest.mock("crypto", () => {
  const actual = jest.requireActual("crypto");
  return { ...actual, randomUUID: jest.fn(actual.randomUUID) };
});

/**
 * R37-A5 回归反证（真实 tmp FS + 假仓储）：
 *
 * 旧实现 basename = sanitize(name) + version + checksum前8，
 * `safe("foo.bar") === safe("foo_bar") === "foo_bar"`，同内容两包共享 filePath；
 * 覆盖式 rename 让删 A 把 B 的文件 unlink 掉 → B 下载/推送 404。
 * 现每个上传落入独立的随机目录，并在 rename 前以 'wx' 排他占位拒绝覆盖。
 */
describe("R37-A5 · executor-package 落盘路径唯一性", () => {
  const uploadDir = path.join(process.cwd(), "uploads", "executor-packages");
  const tmpDir = path.join(uploadDir, "upload-tmp");
  const createdPaths: string[] = [];

  const zipBytes = buildBenignZip();
  const checksum = crypto.createHash("sha256").update(zipBytes).digest("hex");

  const makeTmpUpload = (): Express.Multer.File => {
    const p = path.join(tmpDir, `${crypto.randomUUID()}.zip`);
    fs.writeFileSync(p, zipBytes);
    createdPaths.push(p);
    return {
      path: p,
      originalname: "runner.zip",
      mimetype: "application/zip",
      size: zipBytes.length,
      fieldname: "file",
      encoding: "7bit",
      destination: "",
      filename: "",
      buffer: zipBytes,
      stream: null as any,
    };
  };

  const makeHarness = () => {
    const rows = new Map<string, any>();
    let seq = 0;
    const repo: any = {
      findOne: jest.fn(async ({ where }: any) =>
        where?.id ? (rows.get(where.id) ?? null) : null,
      ),
      create: jest.fn((dto: any) => ({ ...dto, id: `pkg-${++seq}` })),
      save: jest.fn(async (row: any) => {
        rows.set(row.id, row);
        return row;
      }),
      remove: jest.fn(async (row: any) => {
        rows.delete(row.id);
        return row;
      }),
    };
    const config = {
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as ConfigService;
    const service = new ExecutorPackageService(repo, config, null);
    return { service, repo, rows };
  };

  const readStreamBytes = async (stream: fs.ReadStream): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  };

  afterAll(() => {
    for (const p of createdPaths) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {
        /* best-effort 清理测试产物 */
      }
    }
  });

  it("foo.bar 与 foo_bar 同内容上传：filePath 不同、删 A 后 B 下载仍可读", async () => {
    expect("foo.bar".replace(/[^a-zA-Z0-9_-]/g, "_")).toBe(
      "foo_bar".replace(/[^a-zA-Z0-9_-]/g, "_"),
    );
    const { service, rows } = makeHarness();

    const a = await service.create(
      {
        name: "foo.bar",
        version: "1.0.0",
        type: ExecutorPackageType.UNIVERSAL,
      },
      makeTmpUpload(),
      "admin",
    );
    const b = await service.create(
      {
        name: "foo_bar",
        version: "1.0.0",
        type: ExecutorPackageType.UNIVERSAL,
      },
      makeTmpUpload(),
      "admin",
    );
    createdPaths.push(path.dirname(a.filePath), path.dirname(b.filePath));

    expect(a.checksum).toBe(checksum);
    expect(b.checksum).toBe(checksum);
    expect(a.filename).toBe(b.filename); // basename 形态保持兼容
    expect(a.filePath).not.toBe(b.filePath);
    expect(isPathInsideUploadRoot(a.filePath)).toBe(true);
    expect(isPathInsideUploadRoot(b.filePath)).toBe(true);
    expect(fs.readFileSync(a.filePath)).toEqual(zipBytes);
    expect(fs.readFileSync(b.filePath)).toEqual(zipBytes);

    // manifest/push 契约：两行的 downloadUrl 由 id 定位、checksum 相同，
    // 下载与删除均以行中 filePath 为准，故删 A 不影响 B。
    const openedBefore = await service.openPackageFile(b.id);
    expect(openedBefore.pkg.checksum).toBe(checksum);
    expect(await readStreamBytes(openedBefore.stream)).toEqual(zipBytes);

    await service.remove(a.id);
    expect(rows.has(a.id)).toBe(false);
    expect(fs.existsSync(a.filePath)).toBe(false);

    const openedAfter = await service.openPackageFile(b.id);
    expect(openedAfter.pkg.id).toBe(b.id);
    expect(openedAfter.pkg.checksum).toBe(checksum);
    expect(openedAfter.fileSize).toBe(zipBytes.length);
    expect(await readStreamBytes(openedAfter.stream)).toEqual(zipBytes);
    expect(fs.existsSync(b.filePath)).toBe(true);
  });

  it("目标路径已存在时 'wx' 排他占位拒绝覆盖（409），既有文件字节不变", async () => {
    const fixedDir = crypto.randomUUID();
    const file = makeTmpUpload();
    const uuidMock = crypto.randomUUID as unknown as jest.Mock;
    uuidMock.mockReturnValueOnce(fixedDir);
    try {
      const { service } = makeHarness();
      const sentinel = Buffer.from("already-existing-active-package");
      const targetPath = path.join(
        uploadDir,
        fixedDir,
        `foo_bar-1.0.0-${checksum.slice(0, 8)}.zip`,
      );
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, sentinel);
      createdPaths.push(path.dirname(targetPath));

      await expect(
        service.create(
          {
            name: "foo.bar",
            version: "1.0.0",
            type: ExecutorPackageType.UNIVERSAL,
          },
          file,
          "admin",
        ),
      ).rejects.toMatchObject({ errorCode: "EXECUTOR_PACKAGE_EXISTS" });
      expect(fs.readFileSync(targetPath)).toEqual(sentinel);
    } finally {
      uuidMock.mockClear();
    }
  });
});
