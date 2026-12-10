/**
 * P2-2（本轮）：`openArtifact` 的单次 open(fd) 快照。
 *
 * 旧行为：`existsSync` → `statSync(path)` → `hashFile(path)` →
 * `createResponseReadStream(path)` 四次按**路径**访问。产物发布是 tmp + rename，
 * 重传同名产物时路径会在任意两次访问之间被替换，于是 `fileSize` / `sha256` /
 * 实际字节流可能来自不同版本（Content-Length 与 X-SHA256 描述旧文件、客户端
 * 收到新文件）。
 *
 * 本 spec 钉住三件事：
 *  1. 只按路径 open **一次**，且不再调用 `fs.createReadStream`（路径二次打开面归零）；
 *  2. 路径在 open 之后被 rename 覆盖时，size / hash / 流仍来自同一版本（同一个 fd）；
 *  3. 任何失败都关闭句柄（fd 不泄漏），缺文件仍是 ARTIFACT_NOT_FOUND。
 *
 * 反证：把 `openArtifact` 退回「按路径 stat + createReadStream」实现后，
 * 「只 open 一次」「不再 createReadStream」两条断言立即变红（见报告）。
 */
// Node 26 的 fs 顶层函数是 lazy getter（不可 spyOn），故用「委托真实实现」的
// 局部 mock 来观测 createReadStream 调用次数（fs.promises.* 仍是真实对象）。
jest.mock("fs", () => {
  const actual = jest.requireActual("fs");
  return {
    ...actual,
    createReadStream: jest.fn(actual.createReadStream),
  };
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

const EXEC_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

const makeService = () =>
  new ArtifactsService(
    {} as unknown as Repository<TaskExecution>,
    null,
    { get: () => undefined } as unknown as ConfigService,
    {} as unknown as SystemConfigService,
    {} as unknown as ExecutorService,
  );

describe("ArtifactsService.openArtifact —— 单次 open(fd) 快照（P2-2）", () => {
  let svc: ArtifactsService;
  let tmpRoot: string;
  let warnSpy: jest.SpyInstance;
  const originalLogArtifactDir = process.env.LOG_ARTIFACT_DIR;

  const target = (name: string) => path.join(tmpRoot, EXEC_ID, name);

  const writeArtifactFile = (name: string, content: Buffer) => {
    fs.mkdirSync(path.join(tmpRoot, EXEC_ID), { recursive: true });
    fs.writeFileSync(target(name), content);
    return target(name);
  };

  const consume = async (stream: fs.ReadStream): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  };

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "acf-artifact-open-"));
    process.env.LOG_ARTIFACT_DIR = tmpRoot;
    svc = makeService();
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (originalLogArtifactDir === undefined) {
      delete process.env.LOG_ARTIFACT_DIR;
    } else {
      process.env.LOG_ARTIFACT_DIR = originalLogArtifactDir;
    }
  });

  beforeEach(() => {
    (fs.createReadStream as unknown as jest.Mock).mockClear();
    warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    warnSpy.mockRestore();
  });

  it("成功路径：size/hash/流同源；只 open 一次、不再按路径 createReadStream", async () => {
    const payload = Buffer.from("artifact-payload-v1");
    const full = writeArtifactFile("ok.bin", payload);

    const openSpy = jest.spyOn(fs.promises, "open");
    const createReadStreamMock = fs.createReadStream as unknown as jest.Mock;

    const { stream, fileSize, sha256 } = await svc.openArtifact(
      EXEC_ID,
      "ok.bin",
    );
    const body = await consume(stream);

    expect(fileSize).toBe(payload.length);
    expect(sha256).toBe(sha(payload));
    expect(body.equals(payload)).toBe(true);
    // 核心：一次 open + 零次按路径建流（旧实现这里是 0 次 open / 2 次 createReadStream）
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(full, "r");
    expect(createReadStreamMock).not.toHaveBeenCalled();

    // 流结束后 fd 已由流关闭（autoClose），不泄漏
    const handle = await openSpy.mock.results[0].value;
    expect((handle as fs.promises.FileHandle).fd).toBe(-1);
  });

  it("open 之后路径被 rename 覆盖：size/hash/流仍是同一版本（不串版本）", async () => {
    const oldPayload = Buffer.from("OLD-version-bytes");
    const newPayload = Buffer.from(
      "NEW-version-with-a-different-length-0123456789",
    );
    const full = writeArtifactFile("swap.bin", oldPayload);
    const replacement = path.join(tmpRoot, "replacement.bin");
    fs.writeFileSync(replacement, newPayload);

    const realOpen = fs.promises.open;
    const openSpy = jest
      .spyOn(fs.promises, "open")
      .mockImplementation(async (p: fs.PathLike, flags?: string | number) => {
        const handle = await realOpen(p, flags);
        // 模拟并发重传：句柄拿到后立刻 rename 覆盖路径（旧实现会在后续
        // 按路径的 hashFile / createReadStream 里读到新版本）
        fs.renameSync(replacement, full);
        return handle;
      });
    const createReadStreamMock = fs.createReadStream as unknown as jest.Mock;

    const { stream, fileSize, sha256 } = await svc.openArtifact(
      EXEC_ID,
      "swap.bin",
    );
    const body = await consume(stream);

    // 三者同源于 open 时那个 inode（旧版本）
    expect(fileSize).toBe(oldPayload.length);
    expect(sha256).toBe(sha(oldPayload));
    expect(body.equals(oldPayload)).toBe(true);
    // 路径确实已被替换成新版本——证明上面的断言不是「换文件没生效」
    expect(fs.readFileSync(full).equals(newPayload)).toBe(true);
    // 旧实现不会调用 fs.promises.open ⇒ 本断言在回退后必红
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(createReadStreamMock).not.toHaveBeenCalled();
  });

  it("返回后立即删除路径：流仍能读完（fd 已持有，不依赖路径二次 open）", async () => {
    const payload = Buffer.from("bytes-served-from-open-fd");
    const full = writeArtifactFile("deleted-after-open.bin", payload);

    const { stream, fileSize, sha256 } = await svc.openArtifact(
      EXEC_ID,
      "deleted-after-open.bin",
    );
    // 旧实现此时 createReadStream 的异步 open 还没完成，删除后必 ENOENT
    fs.rmSync(full);

    const body = await consume(stream);
    expect(body.equals(payload)).toBe(true);
    expect(fileSize).toBe(payload.length);
    expect(sha256).toBe(sha(payload));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("缺文件 → ARTIFACT_NOT_FOUND（404，不是 500）", async () => {
    await expect(
      svc.openArtifact(EXEC_ID, "missing.txt"),
    ).rejects.toMatchObject({ errorCode: "ARTIFACT_NOT_FOUND" });
  });

  it("EACCES/EPERM/ELOOP 与旧 existsSync 语义一致 → ARTIFACT_NOT_FOUND（而不是 500）", async () => {
    const openSpy = jest.spyOn(fs.promises, "open");
    for (const code of ["EACCES", "EPERM", "ELOOP"] as const) {
      openSpy.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      await expect(
        svc.openArtifact(EXEC_ID, "denied.bin"),
      ).rejects.toMatchObject({ errorCode: "ARTIFACT_NOT_FOUND" });
    }
  });

  it("非普通文件（目录）→ ARTIFACT_NOT_FOUND，且真实句柄被关闭（不泄漏 fd）", async () => {
    fs.mkdirSync(path.join(tmpRoot, EXEC_ID, "a-directory"), {
      recursive: true,
    });

    let captured: fs.promises.FileHandle | null = null;
    const realOpen = fs.promises.open;
    jest
      .spyOn(fs.promises, "open")
      .mockImplementation(async (p: fs.PathLike, flags?: string | number) => {
        captured = await realOpen(p, flags);
        return captured;
      });

    await expect(
      svc.openArtifact(EXEC_ID, "a-directory"),
    ).rejects.toMatchObject({ errorCode: "ARTIFACT_NOT_FOUND" });

    expect(captured).not.toBeNull();
    expect((captured as unknown as fs.promises.FileHandle).fd).toBe(-1);
  });

  it("stat 失败 → 关闭句柄后原样上抛（不泄漏 fd）", async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const createReadStream = jest.fn();
    const handle = {
      stat: jest.fn().mockRejectedValue(new Error("EIO: stat failed")),
      read: jest.fn(),
      createReadStream,
      close,
    };
    jest
      .spyOn(fs.promises, "open")
      .mockResolvedValue(handle as unknown as fs.promises.FileHandle);

    await expect(svc.openArtifact(EXEC_ID, "boom.bin")).rejects.toThrow(
      "EIO: stat failed",
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(createReadStream).not.toHaveBeenCalled();
  });

  it("读取中途失败 → 关闭句柄、不建流、原样上抛", async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const createReadStream = jest.fn();
    const handle = {
      stat: jest.fn().mockResolvedValue({ isFile: () => true, size: 3 }),
      read: jest.fn().mockRejectedValue(new Error("EIO: read failed")),
      createReadStream,
      close,
    };
    jest
      .spyOn(fs.promises, "open")
      .mockResolvedValue(handle as unknown as fs.promises.FileHandle);

    await expect(svc.openArtifact(EXEC_ID, "boom.bin")).rejects.toThrow(
      "EIO: read failed",
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(createReadStream).not.toHaveBeenCalled();
  });
});
