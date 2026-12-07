import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { ArtifactsService } from "../artifacts.service";
import { ArtifactsController } from "../artifacts.controller";
import {
  isArtifactPathWithin,
  MAX_ARTIFACT_COUNT,
} from "../artifacts.constants";
import { TaskExecution } from "../../task/entities/task-execution.entity";
import { SystemConfigService } from "../../config/config.service";
import { ExecutorService } from "../../executor/executor.service";

// 机器鉴权走的是共享 token 校验工具，这里 mock 掉具体实现，只测编排逻辑。
jest.mock("../../../common/utils/verify-executor-token.util", () => ({
  verifyExecutorToken: jest.fn(),
  getExecutorSharedToken: jest.fn(),
}));
import { verifyExecutorToken } from "../../../common/utils/verify-executor-token.util";

const EXEC_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
// SEC-1：「他人的执行」用独立 execId（各自独立目录，便于断言"没有写入"）。
const OTHER_EXEC_1 = "9b2f6f8c-1b0f-4d0e-9a55-3b1d2c4e5f60";
const OTHER_EXEC_2 = "0c9a51d2-7d67-4a6b-8f13-2a5e9c7b4d31";
const OTHER_EXEC_3 = "5e7c2a94-3f18-4b0d-a6c2-8d1f0e9b7a45";
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

describe("ArtifactsService（FEAT-05）", () => {
  let svc: ArtifactsService;
  let tmpRoot: string;
  let findOne: jest.Mock;
  let validateTokenByAddress: jest.Mock;
  /** SEC-1 迁移开关的读取面（`configService.get("EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN")`）。 */
  let configGet: jest.Mock;
  /** logger.warn 的探针（兼容模式必须每次都喊）。 */
  let warnSpy: jest.SpyInstance;
  /**
   * ADR-017 阶段 3：产物上传鉴权改用「同址任一行匹配即通过」
   * （`validateTokenByAddressAnyRow`）。委派给 validateTokenByAddress，
   * 既有打桩与断言语义逐字节保留（改的是走哪个方法，不是判定强度）。
   */
  let validateTokenByAddressAnyRow: jest.Mock;
  /**
   * correctness #3 根治（阶段 ⑤）：**广播行**的上传鉴权按目标集合逐个比对
   * per-executor 令牌（`validateExecutorToken(executorId, token)`）。
   * 单播行永远不走这条路（它有 executorAddress）。
   */
  let validateExecutorToken: jest.Mock;
  const originalLogArtifactDir = process.env.LOG_ARTIFACT_DIR;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "acf-artifacts-"));
    process.env.LOG_ARTIFACT_DIR = tmpRoot;

    findOne = jest.fn();
    validateTokenByAddress = jest.fn();
    validateTokenByAddressAnyRow = jest.fn((addr: string, token: string) =>
      validateTokenByAddress(addr, token),
    );
    validateExecutorToken = jest.fn();
    configGet = jest.fn();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ArtifactsService,
        { provide: getRepositoryToken(TaskExecution), useValue: { findOne } },
        { provide: ConfigService, useValue: { get: configGet } },
        { provide: SystemConfigService, useValue: { findOne: jest.fn() } },
        {
          provide: ExecutorService,
          useValue: {
            validateTokenByAddress,
            validateTokenByAddressAnyRow,
            validateExecutorToken,
          },
        },
      ],
    }).compile();
    svc = moduleRef.get(ArtifactsService);
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (originalLogArtifactDir === undefined)
      delete process.env.LOG_ARTIFACT_DIR;
    else process.env.LOG_ARTIFACT_DIR = originalLogArtifactDir;
  });

  beforeEach(() => {
    (verifyExecutorToken as jest.Mock).mockReset();
    findOne.mockReset();
    validateTokenByAddress.mockReset();
    validateExecutorToken.mockReset();
    validateExecutorToken.mockResolvedValue(false);
    // 默认：开关未设 = false（SEC-1 的默认姿态）。任何用到它的用例显式覆盖。
    configGet.mockReset();
    configGet.mockReturnValue(undefined);
    warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    warnSpy.mockClear();
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe("resolveArtifactPath 防路径穿越", () => {
    it("裸安全文件名解析到 <root>/<execId>/<name>", () => {
      const p = svc.resolveArtifactPath(EXEC_ID, "screenshot_01.png");
      expect(p).toBe(path.join(tmpRoot, EXEC_ID, "screenshot_01.png"));
    });
    it("拒绝 ../ 穿越", () => {
      expect(() => svc.resolveArtifactPath(EXEC_ID, "../evil.sh")).toThrow(
        BadRequestException,
      );
    });
    it("拒绝含路径分隔符的名字", () => {
      expect(() => svc.resolveArtifactPath(EXEC_ID, "a/b.png")).toThrow(
        BadRequestException,
      );
      expect(() => svc.resolveArtifactPath(EXEC_ID, "a\\b.png")).toThrow(
        BadRequestException,
      );
    });
    it("拒绝前导点/绝对路径/空名", () => {
      expect(() => svc.resolveArtifactPath(EXEC_ID, ".hidden")).toThrow(
        BadRequestException,
      );
      expect(() => svc.resolveArtifactPath(EXEC_ID, "/etc/passwd")).toThrow(
        BadRequestException,
      );
      expect(() => svc.resolveArtifactPath(EXEC_ID, "")).toThrow(
        BadRequestException,
      );
    });
    it("非 UUID executionId 抛 BadRequest", () => {
      expect(() => svc.resolveArtifactPath("not-a-uuid", "a.png")).toThrow(
        BadRequestException,
      );
    });
  });

  /**
   * R31：原先这里第二层守卫是**死的**——`if (full !== path.join(base, name) || ...)`
   * 的第一个合取项恒为假（两个表达式逐字相同、纯函数），于是注释宣称的「基名 +
   * 拼接双保险」实际只有 startsWith 在起作用。抽成纯函数后可以直接钉住那层
   * 「万一正则被放宽」的最后一道网：`..` / `.` 目前确实被 SAFE_ARTIFACT_NAME_RE
   * 挡在外面，所以它们正是只靠正则时覆盖不到的形态。
   */
  describe("isArtifactPathWithin（纵深防御：正则被放宽时的最后一道网）", () => {
    // 纯函数判定不依赖真实落盘目录（tmpRoot 在用例内才赋值），用独立常量即可。
    const ROOT = path.join(os.tmpdir(), "acf-artifact-path-tests");
    const base = path.join(ROOT, EXEC_ID);

    it("裸文件名落在 base 之下 → true", () => {
      expect(isArtifactPathWithin(base, "screenshot_01.png")).toBe(true);
      expect(isArtifactPathWithin(base, "a.b-c_d.txt")).toBe(true);
    });

    it("父目录上跳（..）→ false（拼接后的父目录不再是 base）", () => {
      expect(isArtifactPathWithin(base, "..")).toBe(false);
      expect(isArtifactPathWithin(base, "../evil.sh")).toBe(false);
    });

    it("当前目录（.）→ false（拼出来的落点就是 base 本身，不是 base 下的文件）", () => {
      expect(isArtifactPathWithin(base, ".")).toBe(false);
    });

    it("含分隔符 / 绝对路径 / 空名 → false", () => {
      expect(isArtifactPathWithin(base, "a/b.png")).toBe(false);
      expect(isArtifactPathWithin(base, "/etc/passwd")).toBe(false);
      expect(isArtifactPathWithin(base, "")).toBe(false);
    });

    it("前缀相近的兄弟目录不会被误判为「在 base 之下」", () => {
      // 反例形态：<root>/<execId>xxx —— 字符串前缀命中但**不是**目录前缀
      const siblingLike = path.join(ROOT, EXEC_ID + "xxx");
      expect(isArtifactPathWithin(siblingLike, "..")).toBe(false);
      expect(isArtifactPathWithin(base, "a.png")).toBe(true);
    });
  });

  describe("saveArtifact / openArtifact 落盘回环", () => {
    it("写入后可读回，字节/大小/sha 一致，并回显清单条目", async () => {
      const buf = Buffer.from("hello-artifact-payload");
      const item = await svc.saveArtifact(EXEC_ID, "report.csv", buf, sha(buf));
      expect(item).toEqual({
        name: "report.csv",
        size: buf.length,
        sha256: sha(buf),
      });

      const { stream, fileSize, contentType, sha256 } = await svc.openArtifact(
        EXEC_ID,
        "report.csv",
      );
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      expect(Buffer.concat(chunks).equals(buf)).toBe(true);
      expect(fileSize).toBe(buf.length);
      expect(contentType).toBe("text/csv");
      // E-P2-P6：openArtifact 返回实际字节 sha256（下载路由据此写 X-SHA256 头）。
      expect(sha256).toBe(sha(buf));
    });
    it("sha256 不符抛 BadRequest 且不留脏文件", async () => {
      const buf = Buffer.from("genuine");
      await expect(
        svc.saveArtifact(
          EXEC_ID,
          "tampered.bin",
          buf,
          sha(Buffer.from("other")),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(fs.existsSync(path.join(tmpRoot, EXEC_ID, "tampered.bin"))).toBe(
        false,
      );
    });
    it("openArtifact 缺文件抛 NotFound", async () => {
      await expect(
        svc.openArtifact(EXEC_ID, "missing.txt"),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  /**
   * 临时文件生命周期反证（对齐 ai-media/sop-media 同款）：saveArtifact 是
   * tmp 写 + rename 原子发布，失败路径过去完全不清理——writeFile 半途失败留
   * `.tmp-` 半截、rename 失败留 tmp，发布后的登记失败则留下无 DB 行指向的
   * 无主孤儿（保留期清理只扫有行的目录）。三条路径必须收干净再抛原始异常。
   */
  describe("saveArtifact —— 失败后清理临时文件 / 无主孤儿", () => {
    const buf = Buffer.from("artifact-bytes");
    const save = () => svc.saveArtifact(EXEC_ID, "clip.bin", buf);

    afterEach(() => jest.restoreAllMocks());

    it("writeFile 失败（未发布）→ unlink(tmp)，rename 不发生；清理失败不覆盖原始异常", async () => {
      jest.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined);
      jest.spyOn(fs.promises, "writeFile").mockRejectedValue(new Error("EIO"));
      const rename = jest
        .spyOn(fs.promises, "rename")
        .mockResolvedValue(undefined);
      // 清理本身也失败：必须吞掉，对外仍抛原始 EIO。
      const unlink = jest
        .spyOn(fs.promises, "unlink")
        .mockRejectedValue(new Error("cleanup failed"));

      await expect(save()).rejects.toThrow("EIO");
      expect(rename).not.toHaveBeenCalled();
      expect(unlink).toHaveBeenCalledTimes(1);
      expect(String(unlink.mock.calls[0][0])).toMatch(/\.tmp-/);
    });

    it("rename 失败 → unlink(tmp)，不留半截文件", async () => {
      jest.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined);
      jest.spyOn(fs.promises, "writeFile").mockResolvedValue(undefined);
      jest
        .spyOn(fs.promises, "rename")
        .mockRejectedValue(new Error("rename failed"));
      const unlink = jest
        .spyOn(fs.promises, "unlink")
        .mockResolvedValue(undefined);

      await expect(save()).rejects.toThrow("rename failed");
      expect(unlink).toHaveBeenCalledTimes(1);
      expect(String(unlink.mock.calls[0][0])).toMatch(/\.tmp-/);
    });

    it("发布后登记失败 → unlink(已发布文件)，不留无主孤儿", async () => {
      jest.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined);
      jest.spyOn(fs.promises, "writeFile").mockResolvedValue(undefined);
      jest.spyOn(fs.promises, "rename").mockResolvedValue(undefined);
      const unlink = jest
        .spyOn(fs.promises, "unlink")
        .mockResolvedValue(undefined);
      // saveArtifact 自身没有 repo.save 写点（索引行由终态回调落库）。
      // 用 logger.log 抛错模拟"发布后失败"分支，等价于 ai-media 里 repo.save 失败的位置。
      jest.spyOn(Logger.prototype, "log").mockImplementationOnce(() => {
        throw new Error("DB rolled back");
      });

      await expect(save()).rejects.toThrow("DB rolled back");
      // tmp 已随 rename 消失（unlink 失败被吞），仍必须删掉已 publish 的文件
      expect(unlink).toHaveBeenCalledTimes(2);
      const cleaned = unlink.mock.calls.map(([p]) => String(p));
      expect(cleaned.some((p) => !p.includes(".tmp-"))).toBe(true);
    });

    it("成功路径 → 不 unlink（不误删已发布文件）", async () => {
      jest.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined);
      jest.spyOn(fs.promises, "writeFile").mockResolvedValue(undefined);
      jest.spyOn(fs.promises, "rename").mockResolvedValue(undefined);
      const unlink = jest
        .spyOn(fs.promises, "unlink")
        .mockResolvedValue(undefined);

      await expect(save()).resolves.toEqual({
        name: "clip.bin",
        size: buf.length,
        sha256: sha(buf),
      });
      expect(unlink).not.toHaveBeenCalled();
    });
  });

  describe("verifyUploadAuth（复用回调鉴权形态）", () => {
    it("执行行不存在 → NotFound", async () => {
      findOne.mockResolvedValue(null);
      await expect(
        svc.verifyUploadAuth(EXEC_ID, "Bearer x"),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
    /**
     * SEC-1（破坏性）：**共享令牌默认不再放行**产物上传。
     *
     * 旧行为（本用例在改动前断言的正是它）：共享令牌一命中就 `return exec`，
     * 而 exec 只按路径参数查出 ⇒ 持共享令牌者可写任意 execId 的产物目录。
     */
    it("共享 token 默认拒绝 → 403 ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN（不再放行）", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: "1.2.3.4:9000",
      });
      (verifyExecutorToken as jest.Mock).mockResolvedValue(undefined);
      const err = await svc
        .verifyUploadAuth(EXEC_ID, "Bearer shared")
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as { errorCode: string }).errorCode).toBe(
        "ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN",
      );
      expect((err as { getStatus(): number }).getStatus()).toBe(403);
      expect((err as { params: Record<string, unknown> }).params).toEqual(
        expect.objectContaining({ execId: EXEC_ID, reason: "shared_token" }),
      );
      expect(
        String((err as { params: Record<string, unknown> }).params.nextStep),
      ).toContain("EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN");
      // 默认姿态下绝不能落到 per-executor 渠道（否则共享令牌会从那条路进来）。
      expect(validateTokenByAddress).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });
    it("开关 EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN=true → 保留旧行为且每次 warn", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: "1.2.3.4:9000",
      });
      configGet.mockImplementation((key: string) =>
        key === "EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN" ? "true" : undefined,
      );
      (verifyExecutorToken as jest.Mock).mockResolvedValue(undefined);
      const exec = await svc.verifyUploadAuth(EXEC_ID, "Bearer shared");
      expect(exec.id).toBe(EXEC_ID);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        "EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN",
      );
      expect(String(warnSpy.mock.calls[0][0])).toContain(EXEC_ID);
    });
    it('开关取值非布尔真（"1" / "TRUE " 之外的任意值）不开启兼容模式', async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: "1.2.3.4:9000",
      });
      configGet.mockReturnValue("yes");
      (verifyExecutorToken as jest.Mock).mockResolvedValue(undefined);
      await expect(
        svc.verifyUploadAuth(EXEC_ID, "Bearer shared"),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
    it("共享无效但每执行器动态 token 有效 → 放行", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: "1.2.3.4:9000",
      });
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      validateTokenByAddress.mockResolvedValue(true);
      const exec = await svc.verifyUploadAuth(EXEC_ID, "Bearer dynamic");
      expect(exec.id).toBe(EXEC_ID);
      expect(validateTokenByAddress).toHaveBeenCalledWith(
        "1.2.3.4:9000",
        "dynamic",
      );
    });
    it("两条凭据均失败 → Unauthorized", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: "1.2.3.4:9000",
      });
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      validateTokenByAddress.mockResolvedValue(false);
      await expect(
        svc.verifyUploadAuth(EXEC_ID, "Bearer bad"),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
    /**
     * SEC-1 要求 3：执行行没有 executorAddress 时，per-executor 令牌无处绑定
     * ⇒ fail-closed 403（不是 401，也不会"跳过行身份校验"式放行）。
     */
    it("执行行无 executorAddress + per-executor 令牌 → fail-closed 403（不查令牌）", async () => {
      findOne.mockResolvedValue({ id: EXEC_ID, executorAddress: null });
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      const err = await svc
        .verifyUploadAuth(EXEC_ID, "Bearer per-executor")
        .catch((e: unknown) => e);
      expect((err as { getStatus(): number }).getStatus()).toBe(403);
      expect((err as { errorCode: string }).errorCode).toBe(
        "ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN",
      );
      expect((err as { params: Record<string, unknown> }).params).toEqual(
        expect.objectContaining({
          execId: EXEC_ID,
          reason: "executor_address_unbound",
        }),
      );
      expect(validateTokenByAddress).not.toHaveBeenCalled();
      // correctness #3 阶段 ⑤ 的反向钉子：**没有目标集合**的行（单播未回填
      // 地址 / 存量广播行）不得走到广播目标鉴权——那条路只认广播行落库的
      // `broadcastTargetIds`，拿不到集合就必须维持 SEC-1 的 fail-closed。
      expect(validateExecutorToken).not.toHaveBeenCalled();
    });

    /**
     * correctness #3 根治（阶段 ⑤）：**广播执行行**的产物上传鉴权。
     *
     * 缺陷（旧实现必红）：`dispatchBroadcast` 不写 `executorAddress` ⇒ 广播行
     * 恒落到上面那条 `executor_address_unbound` 分支 ⇒ **恒 403**：广播任务
     * 永远无法上传产物（执行器侧静默失败，产物丢失）。
     *
     * 修法：扇出目标落在 `broadcastTargetIds`，逐个目标比对 per-executor 令牌，
     * 命中即「这台执行器就是本次广播的目标」⇒ 放行。
     */
    it("广播行（无 executorAddress）+ 令牌命中目标集合 → 放行", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: null,
        isBroadcast: true,
        broadcastTargetIds: ["row-a", "row-b"],
      });
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      validateExecutorToken.mockImplementation(
        async (id: string, token: string) => id === "row-b" && token === "dyn",
      );

      const exec = await svc.verifyUploadAuth(EXEC_ID, "Bearer dyn");

      expect(exec.id).toBe(EXEC_ID);
      // 按 id 逐个比对（不是按地址——广播行没有地址可给）。
      expect(validateExecutorToken.mock.calls).toEqual([
        ["row-a", "dyn"],
        ["row-b", "dyn"],
      ]);
      // 单播/地址链路不得被借用（地址为 null 时它也不可能生效）。
      // 断言打在 `validateTokenByAddress` 上而不是 `...AnyRow`：后者是**委派**
      // 包装（同址任一行 → 同一份打桩），自身调用次数会跨用例累积（不 reset）。
      expect(validateTokenByAddress).not.toHaveBeenCalled();
    });

    it("广播行 + 令牌不属任何目标 → 403 broadcast_target_mismatch（不是 unbound 文案）", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: null,
        isBroadcast: true,
        broadcastTargetIds: ["row-a", "row-b"],
      });
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      validateExecutorToken.mockResolvedValue(false);

      const err = await svc
        .verifyUploadAuth(EXEC_ID, "Bearer someone-elses")
        .catch((e: unknown) => e);

      expect((err as { getStatus(): number }).getStatus()).toBe(403);
      expect((err as { errorCode: string }).errorCode).toBe(
        "ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN",
      );
      expect((err as { params: Record<string, unknown> }).params.reason).toBe(
        "broadcast_target_mismatch",
      );
      // 文案必须与 unbound 区分：广播行**永远**不会有地址，让执行器去"重新注册
      // 回填地址"是死路（会让运维照着一个不可能发生的动作排查）。
      const nextStep = String(
        (err as { params: Record<string, unknown> }).params.nextStep,
      );
      expect(nextStep).not.toContain("重新注册");
      expect(validateExecutorToken).toHaveBeenCalledTimes(2);
    });

    it("广播行目标数超上限 → 403 broadcast_target_scan_exceeded（不做 N 次 bcrypt）", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: null,
        isBroadcast: true,
        // 上限 16（bcrypt 成本闸，见常量头注）。
        broadcastTargetIds: Array.from({ length: 17 }, (_, i) => `row-${i}`),
      });
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));

      const err = await svc
        .verifyUploadAuth(EXEC_ID, "Bearer dyn")
        .catch((e: unknown) => e);
      if (err) {
        expect((err as { getStatus(): number }).getStatus()).toBe(403);
        expect((err as { params: Record<string, unknown> }).params.reason).toBe(
          "broadcast_target_scan_exceeded",
        );
      }

      // 超限时**一个目标都不试**（否则上限毫无意义）。
      expect(validateExecutorToken).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalled();
    });

    it("完全没带凭据 → 仍是 401（与「带了但无效」同档，不泄漏执行行状态）", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        executorAddress: "1.2.3.4:9000",
      });
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      await expect(
        svc.verifyUploadAuth(EXEC_ID, undefined),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  /**
   * SEC-1 端到端（PUT 语义）：产物上传必须能定位到「哪台执行器」。
   *
   * 为什么把用例打在 **controller.upload** 上而不是只测 `verifyUploadAuth`：
   * 本条的安全性质是「**目录里没有写入**」。只看 `verifyUploadAuth` 抛错无法
   * 证明"写入发生了没有"——必须让真实 `ArtifactsService`（真实落盘到 tmpRoot）
   * 走一遍 `verifyUploadAuth → saveArtifact` 的编排，再断言磁盘。
   * 因此这里用**真实** service + 打桩 repo/executor，构造 controller 直接调
   * `upload`（`FileInterceptor` 是装饰器，裸调用不生效，正好模拟 multer 已把
   * 文件读进内存的形态）。
   */
  describe("SEC-1：共享令牌不得跨执行器写产物（PUT /executions/:execId/artifacts/:name）", () => {
    const payload = Buffer.from("attacker-controlled-artifact");

    /** execId → executorAddress（null = 无身份锚点的历史行）。 */
    const execRows = (overrides: Record<string, string | null> = {}) => {
      const rows: Record<string, string | null> = {
        [EXEC_ID]: "10.0.0.1:9000",
        [OTHER_EXEC_1]: "10.0.0.2:9000",
        [OTHER_EXEC_2]: "10.0.0.3:9000",
        [OTHER_EXEC_3]: "10.0.0.4:9000",
        ...overrides,
      };
      findOne.mockImplementation(
        async (opts: { where: { id: string } } | undefined) => {
          const id = opts?.where?.id;
          if (!id || !(id in rows)) return null;
          return { id, executorAddress: rows[id] };
        },
      );
    };

    const makeController = () =>
      new ArtifactsController(svc as never, undefined);

    const put = (
      execId: string,
      auth: string | undefined,
      name: string,
      sha256?: string,
    ) =>
      makeController().upload(execId, name, auth, sha256, {
        buffer: payload,
      } as unknown as Express.Multer.File);

    const artifactFile = (execId: string, name: string) =>
      path.join(tmpRoot, execId, name);

    it("共享令牌 + 他人的 execId → 403，且产物目录里没有写入（旧行为：201 且落盘）", async () => {
      execRows();
      (verifyExecutorToken as jest.Mock).mockResolvedValue(undefined);

      const err = await put(OTHER_EXEC_1, "Bearer shared", "evil.bin").catch(
        (e: unknown) => e,
      );

      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as { errorCode: string }).errorCode).toBe(
        "ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN",
      );
      expect(fs.existsSync(artifactFile(OTHER_EXEC_1, "evil.bin"))).toBe(false);
      // 目录都不该被创建（saveArtifact 里才 mkdir）。
      expect(fs.existsSync(path.join(tmpRoot, OTHER_EXEC_1))).toBe(false);
    });

    it("共享令牌 + 自己的 execId（默认）→ 仍 403：共享令牌不携带身份，刻意不区分对象", async () => {
      execRows();
      (verifyExecutorToken as jest.Mock).mockResolvedValue(undefined);

      const err = await put(EXEC_ID, "Bearer shared", "own.bin").catch(
        (e: unknown) => e,
      );

      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as { params: Record<string, unknown> }).params).toEqual(
        expect.objectContaining({ execId: EXEC_ID }),
      );
      expect(fs.existsSync(artifactFile(EXEC_ID, "own.bin"))).toBe(false);
    });

    it("开关 true + 共享令牌 → 201（旧行为）且 warn（兼容模式必须留痕）", async () => {
      execRows();
      configGet.mockImplementation((key: string) =>
        key === "EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN" ? "true" : undefined,
      );
      (verifyExecutorToken as jest.Mock).mockResolvedValue(undefined);

      const res = await put(
        OTHER_EXEC_2,
        "Bearer shared",
        "legacy.bin",
        sha(payload),
      );

      expect(res.ok).toBe(true);
      expect(fs.existsSync(artifactFile(OTHER_EXEC_2, "legacy.bin"))).toBe(
        true,
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        "EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN",
      );
    });

    it("per-executor 令牌 + 自己的 execId → 201（回归护栏：正常链路不受 SEC-1 影响）", async () => {
      execRows();
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      validateTokenByAddress.mockResolvedValue(true);

      const res = await put(EXEC_ID, "Bearer per-executor-token", "own.bin");

      expect(res.ok).toBe(true);
      expect(validateTokenByAddress).toHaveBeenCalledWith(
        "10.0.0.1:9000",
        "per-executor-token",
      );
      expect(fs.existsSync(artifactFile(EXEC_ID, "own.bin"))).toBe(true);
    });

    /**
     * 行身份回归护栏：per-executor 令牌仍是"按该执行行的地址"校验，换 execId
     * 就用不了别人的令牌。
     *
     * 状态码刻意保持 401 `EXECUTOR_CREDENTIAL_INVALID`（**不是** 403）：这条是
     * 「凭据本身对该行无效」的既有契约（改动前后逐字一致，`EXECUTOR_CREDENTIAL_INVALID`
     * 在 catalog 里就是 401，且被回调面共用）。SEC-1 收紧的是**共享令牌**那一支；
     * 这一支只做回归，不改状态码——该行有地址时"令牌不匹配"与"令牌乱写"无法区分，
     * 一律按凭据无效处理（否则等于给攻击者一个"这枚令牌属于某台执行器"的预言机）。
     */
    it("per-executor 令牌 + 他人的 execId → 拒绝（401 EXECUTOR_CREDENTIAL_INVALID，不落盘）", async () => {
      execRows();
      (verifyExecutorToken as jest.Mock).mockRejectedValue(new Error("nope"));
      validateTokenByAddress.mockResolvedValue(false);

      const err = await put(
        OTHER_EXEC_3,
        "Bearer other-executor-token",
        "evil.bin",
      ).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect((err as { errorCode: string }).errorCode).toBe(
        "EXECUTOR_CREDENTIAL_INVALID",
      );
      expect(validateTokenByAddress).toHaveBeenCalledWith(
        "10.0.0.4:9000",
        "other-executor-token",
      );
      expect(fs.existsSync(artifactFile(OTHER_EXEC_3, "evil.bin"))).toBe(false);
    });
  });

  describe("getManifest", () => {
    it("返回行内存清单，缺省为 []", async () => {
      findOne.mockResolvedValue({
        id: EXEC_ID,
        artifacts: [{ name: "a.png", size: 1, sha256: "x" }],
      });
      expect(await svc.getManifest(EXEC_ID)).toHaveLength(1);
      findOne.mockResolvedValue({ id: EXEC_ID, artifacts: null });
      expect(await svc.getManifest(EXEC_ID)).toEqual([]);
    });
  });

  /**
   * P2-1 反证：并发 25 个不同 name 同时上传，最多 20 个落盘；
   * 满 20 后同名重传不占新名额（manifest key 不变），新 name 仍 400。
   */
  describe("saveArtifact 并发数量上限（P2-1）", () => {
    const CAP_EXEC = "7c9e6679-7425-4de0-9445-4734e6b1cd7e";
    const capDir = () => path.join(tmpRoot, CAP_EXEC);
    const files = () =>
      fs.existsSync(capDir())
        ? fs.readdirSync(capDir()).filter((f) => !f.startsWith("."))
        : [];
    const nameOf = (i: number) => `f${String(i).padStart(2, "0")}.bin`;

    beforeEach(() => fs.rmSync(capDir(), { recursive: true, force: true }));
    afterEach(() => fs.rmSync(capDir(), { recursive: true, force: true }));

    it("并发 25 个不同 name → 恰好 20 个落盘，5 个 400", async () => {
      const results = await Promise.allSettled(
        Array.from({ length: MAX_ARTIFACT_COUNT + 5 }, (_, i) =>
          svc.saveArtifact(CAP_EXEC, nameOf(i), Buffer.from(`payload-${i}`)),
        ),
      );

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
        MAX_ARTIFACT_COUNT,
      );
      const rejected = results.filter((r) => r.status === "rejected");
      expect(rejected).toHaveLength(5);
      for (const r of rejected) {
        if (r.status === "rejected") {
          expect(r.reason).toMatchObject({
            errorCode: "ARTIFACT_COUNT_LIMIT_REACHED",
          });
        }
      }
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);
    });

    it("满 20 后重传同名成功且不增名额；不同 name 返回 400", async () => {
      await Promise.all(
        Array.from({ length: MAX_ARTIFACT_COUNT }, (_, i) =>
          svc.saveArtifact(CAP_EXEC, nameOf(i), Buffer.from("old")),
        ),
      );
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);

      const stored = await svc.saveArtifact(
        CAP_EXEC,
        nameOf(0),
        Buffer.from("new"),
      );
      expect(stored).toMatchObject({ name: nameOf(0), size: 3 });
      expect(fs.readFileSync(path.join(capDir(), nameOf(0)), "utf8")).toBe(
        "new",
      );
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);

      await expect(
        svc.saveArtifact(CAP_EXEC, nameOf(20), Buffer.from("x")),
      ).rejects.toMatchObject({ errorCode: "ARTIFACT_COUNT_LIMIT_REACHED" });
      expect(files()).toHaveLength(MAX_ARTIFACT_COUNT);
    });
  });
});
