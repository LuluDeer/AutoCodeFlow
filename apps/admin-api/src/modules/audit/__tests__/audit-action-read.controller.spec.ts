import "reflect-metadata";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { PATH_METADATA } from "@nestjs/common/constants";
import { Test, TestingModule } from "@nestjs/testing";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { AuditActionReadController } from "../audit-action-read.controller";
import { AuditActionReadService } from "../audit-action-read.service";

const mockService = () => ({
  findAll: jest.fn(),
});

describe("AuditActionReadController", () => {
  let controller: AuditActionReadController;
  let svc: ReturnType<typeof mockService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuditActionReadController],
      providers: [{ provide: AuditActionReadService, useFactory: mockService }],
    }).compile();

    controller = module.get(AuditActionReadController);
    svc = module.get(AuditActionReadService);
  });

  afterEach(() => jest.clearAllMocks());

  describe("RBAC / 路由元数据", () => {
    it("findAll 仅 ADMIN（@Roles(UserRole.ADMIN)）", () => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        AuditActionReadController.prototype.findAll,
      );
      expect(roles).toEqual([UserRole.ADMIN]);
    });

    it("类级挂 JwtAuthGuard（与 AuditController 同形态）", () => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        AuditActionReadController,
      );
      expect(guards).toContain(JwtAuthGuard);
    });

    it("路由为 /audit-actions（GET 无子路径）", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, AuditActionReadController),
      ).toBe("audit-actions");
      expect(
        Reflect.getMetadata(
          PATH_METADATA,
          AuditActionReadController.prototype.findAll,
        ),
      ).toBe("/");
    });
  });

  it("透传全部过滤与分页参数给 service", async () => {
    const expected = { data: [], total: 0, page: 2, pageSize: 20 };
    svc.findAll.mockResolvedValue(expected);

    const result = await controller.findAll({
      page: 2,
      pageSize: 20,
      employeeId: "11111111-1111-4111-8111-111111111111",
      principalId: "user:7",
      capabilityId: "notify.send",
      decision: "deny",
      reasonCode: "NO_GRANT",
      startTime: "2026-01-01T00:00:00.000Z",
      endTime: "2026-01-02T00:00:00.000Z",
    } as any);

    expect(svc.findAll).toHaveBeenCalledWith({
      page: 2,
      pageSize: 20,
      employeeId: "11111111-1111-4111-8111-111111111111",
      principalId: "user:7",
      capabilityId: "notify.send",
      decision: "deny",
      reasonCode: "NO_GRANT",
      startTime: "2026-01-01T00:00:00.000Z",
      endTime: "2026-01-02T00:00:00.000Z",
    });
    expect(result).toBe(expected);
  });

  it("空结果原样返回（不包装成 404）", async () => {
    const expected = { data: [], total: 0, page: 1, pageSize: 50 };
    svc.findAll.mockResolvedValue(expected);

    await expect(controller.findAll({} as any)).resolves.toBe(expected);
    expect(svc.findAll).toHaveBeenCalledWith({
      page: undefined,
      pageSize: undefined,
      employeeId: undefined,
      principalId: undefined,
      capabilityId: undefined,
      decision: undefined,
      reasonCode: undefined,
      startTime: undefined,
      endTime: undefined,
    });
  });
});
