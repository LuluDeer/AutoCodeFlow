import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { validateRegisterIdentityFields } from "../executor-register-validate.util";
import { ExecutorService } from "../executor.service";
import { ExecutorController } from "../executor.controller";
import { ExecutorUpdateDto } from "../dto/executor-update.dto";
import { UserRole } from "../../users/entities/user.entity";

/**
 * R37-A4 回归反证：PATCH /api/executors/:id 元数据闸与 register 同口径。
 *
 * 覆盖两层：
 *   ① class DTO + 真实全局同参 ValidationPipe（whitelist/forbidNonWhitelisted）
 *      ——内联 TS 类型时这层完全失效；
 *   ② service.update 复用 validateRegisterIdentityFields
 *      ——simple-array 逗号注入 / 非数组 / 控制字符 / 字节上限 400 且零写入。
 */
describe("R37-A4 · PATCH 执行器元数据与 register 同口径", () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  const transform = (body: unknown): Promise<ExecutorUpdateDto> =>
    pipe.transform(body, {
      type: "body",
      metatype: ExecutorUpdateDto,
    }) as Promise<ExecutorUpdateDto>;

  const makeRepo = () => ({
    findOne: jest.fn(),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    save: jest.fn(),
  });

  const makeSvc = (repo: ReturnType<typeof makeRepo>): ExecutorService => {
    const svc = Object.create(ExecutorService.prototype) as ExecutorService;
    (svc as any).repo = repo;
    return svc;
  };

  describe("DTO：全局 ValidationPipe whitelist / forbidNonWhitelisted", () => {
    it("接受四个白名单字段与显式 null 清空", async () => {
      const dto = await transform({
        groupName: "prod",
        tags: ["node", "gpu"],
        description: "edge worker",
        maxConcurrentTasks: 8,
      });
      expect(dto).toEqual({
        groupName: "prod",
        tags: ["node", "gpu"],
        description: "edge worker",
        maxConcurrentTasks: 8,
      });
      expect(
        await transform({
          tags: null,
          groupName: null,
          maxConcurrentTasks: null,
        }),
      ).toEqual({
        tags: null,
        groupName: null,
        maxConcurrentTasks: null,
      });
    });

    it("接受 ownerNote 备注与显式 null 清空（W43-F）", async () => {
      const dto = await transform({ ownerNote: "edge node" });
      expect(dto).toEqual({ ownerNote: "edge node" });
      const cleared = await transform({ ownerNote: null });
      expect(cleared).toEqual({ ownerNote: null });
    });

    it("拒绝超 1000 字符的 ownerNote → 400", async () => {
      await expect(transform({ ownerNote: "x".repeat(1001) })).rejects.toThrow(
        BadRequestException,
      );
    });

    it("拒绝非白名单实体列（tokenHash / version / status）→ 400", async () => {
      for (const extra of [
        { tokenHash: "$2b$12$attacker" },
        { version: 99 },
        { status: "offline" },
      ]) {
        await expect(
          transform({ groupName: "prod", ...extra }),
        ).rejects.toThrow(BadRequestException);
      }
    });

    it("拒绝非数组 tags（simple-array 契约）与非整数容量 → 400", async () => {
      for (const body of [
        { tags: "safe,evil,tag" },
        { tags: [123] },
        { maxConcurrentTasks: 0 },
        { maxConcurrentTasks: 10_001 },
        { maxConcurrentTasks: 1.5 },
      ]) {
        await expect(transform(body)).rejects.toThrow(BadRequestException);
      }
    });
  });

  describe("service.update：复用 validateRegisterIdentityFields，非法零写入", () => {
    const invalidCases: Array<{
      name: string;
      patch: Record<string, unknown>;
      field: string;
    }> = [
      {
        name: "tags 元素含逗号（simple-array 劈裂注入额外标签）",
        patch: { tags: ["safe", "evil,tag"] },
        field: "tags",
      },
      {
        name: "tags 为非数组字符串",
        patch: { tags: "a,b" },
        field: "tags",
      },
      {
        name: "tags 超 64 项",
        patch: { tags: Array.from({ length: 65 }, (_, i) => `t${i}`) },
        field: "tags",
      },
      {
        name: "tags 单元素超 64 字节",
        patch: { tags: ["x".repeat(65)] },
        field: "tags",
      },
      {
        name: "tags 空元素",
        patch: { tags: ["  "] },
        field: "tags",
      },
      {
        name: "groupName 超 255 字节（PG 22001 裸 500 源头）",
        patch: { groupName: "g".repeat(256) },
        field: "groupName",
      },
      {
        name: "groupName 含控制字符或引号",
        patch: { groupName: "prod\n\x1b[31m" },
        field: "groupName",
      },
      {
        name: "groupName 为空白",
        patch: { groupName: "   " },
        field: "groupName",
      },
      {
        name: "description 超 300 字节",
        patch: { description: "d".repeat(301) },
        field: "description",
      },
    ];

    it.each(invalidCases)(
      "$name → 400 EXECUTOR_REGISTER_FIELD_INVALID，零 DB 读/写",
      async ({ patch, field }) => {
        expect(validateRegisterIdentityFields(patch as never)).toMatchObject({
          field,
        });
        const repo = makeRepo();
        repo.findOne.mockResolvedValue({ id: "e1", tags: ["old"] });
        const svc = makeSvc(repo);

        await expect(svc.update("e1", patch as never)).rejects.toMatchObject({
          errorCode: "EXECUTOR_REGISTER_FIELD_INVALID",
          params: { field },
        });
        expect(repo.findOne).not.toHaveBeenCalled();
        expect(repo.update).not.toHaveBeenCalled();
        expect(repo.save).not.toHaveBeenCalled();
      },
    );

    it("合法元数据仍按列级 patch 落库，且显式 null 清空语义保留", async () => {
      const repo = makeRepo();
      const row = {
        id: "e1",
        groupName: "old",
        tags: ["old"],
        description: "old",
      };
      repo.findOne.mockResolvedValue(row);
      const svc = makeSvc(repo);

      await expect(
        svc.update("e1", { tags: ["safe", "ok"], groupName: null }),
      ).resolves.toMatchObject({ tags: ["safe", "ok"], groupName: null });
      expect(repo.update).toHaveBeenCalledWith(
        { id: "e1" },
        { tags: ["safe", "ok"], groupName: null },
      );
    });
  });

  describe("ValidationPipe → Controller → Service 全链路反证", () => {
    it("含逗号 tags 的 PATCH 在管道+服务闸下 400，且不触库", async () => {
      const repo = makeRepo();
      // controller 为鉴权读一次行；随后 service.update 的元数据闸先于任何写。
      repo.findOne.mockResolvedValue({ id: "e1", projectId: null });
      const svc = makeSvc(repo);
      const controller = new ExecutorController(
        svc as any,
        {} as any,
        {} as any,
      );
      const user = { id: "u1", username: "admin", role: UserRole.ADMIN } as any;

      const dto = await transform({
        tags: ["safe", "evil,tag"], // DTO 只管数组类型；逗号由 service 同源闸拒
      });
      await expect(controller.update("e1", user, dto)).rejects.toMatchObject({
        errorCode: "EXECUTOR_REGISTER_FIELD_INVALID",
        params: { field: "tags" },
      });
      expect(repo.findOne).toHaveBeenCalledTimes(1);
      expect(repo.update).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("管道先拒非白名单键，controller/service 均不被调用", async () => {
      const repo = makeRepo();
      const svc = makeSvc(repo);
      const updateSpy = jest.spyOn(svc, "update");
      const controller = new ExecutorController(
        svc as any,
        {} as any,
        {} as any,
      );

      await expect(
        transform({ tags: ["safe"], tokenHash: "$2b$12$evil" }),
      ).rejects.toThrow(BadRequestException);
      expect(updateSpy).not.toHaveBeenCalled();
      expect(controller.update).toBeDefined();
      expect(repo.update).not.toHaveBeenCalled();
    });
  });
});
