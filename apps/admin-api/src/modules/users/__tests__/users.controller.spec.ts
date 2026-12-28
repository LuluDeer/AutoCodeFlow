import { Test, TestingModule } from "@nestjs/testing";
import {
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from "@nestjs/common";
import { PATH_METADATA, HTTP_CODE_METADATA } from "@nestjs/common/constants";
import { HEADERS_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import bcrypt from "bcrypt";
import { UsersController } from "../users.controller";
import { UsersService } from "../users.service";
import { UserOffboardingService } from "../user-offboarding.service";
import { UserImportService } from "../user-import.service";
import { UserLocalFileAccessService } from "../user-local-file-access.service";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../entities/user.entity";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { RolesGuard } from "../../../common/guards/roles.guard";

const mockUsersService = () => ({
  create: jest.fn(),
  findAll: jest.fn(),
  findById: jest.fn(),
  findByIdOrNull: jest.fn(),
  findByIdRaw: jest.fn(),
  findByUsername: jest.fn(),
  findByEmail: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
  recordLoginFailure: jest.fn(),
  resetLoginFailure: jest.fn(),
});

const mockAuditService = () => ({
  log: jest.fn().mockResolvedValue(undefined),
});

const mockOffboardingService = () => ({
  offboard: jest.fn(),
});

const mockImportService = () => ({
  importUsers: jest.fn(),
});

const mockLocalFileAccessService = () => ({
  listForUser: jest.fn(),
});

const adminUser: AuthUser = {
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
} as AuthUser;
const normalUser: AuthUser = {
  id: 2,
  username: "bob",
  role: UserRole.USER,
} as AuthUser;
const mockReq = { ip: "127.0.0.1" } as any;

describe("UsersController", () => {
  let controller: UsersController;
  let usersSvc: ReturnType<typeof mockUsersService>;
  let auditSvc: ReturnType<typeof mockAuditService>;
  let offboardingSvc: ReturnType<typeof mockOffboardingService>;
  let importSvc: ReturnType<typeof mockImportService>;
  let localFileAccessSvc: ReturnType<typeof mockLocalFileAccessService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useFactory: mockUsersService },
        { provide: AuditService, useFactory: mockAuditService },
        {
          provide: UserOffboardingService,
          useFactory: mockOffboardingService,
        },
        { provide: UserImportService, useFactory: mockImportService },
        {
          provide: UserLocalFileAccessService,
          useFactory: mockLocalFileAccessService,
        },
      ],
    }).compile();

    controller = module.get(UsersController);
    usersSvc = module.get(UsersService);
    auditSvc = module.get(AuditService);
    offboardingSvc = module.get(UserOffboardingService);
    importSvc = module.get(UserImportService);
    localFileAccessSvc = module.get(UserLocalFileAccessService);
  });

  afterEach(() => jest.clearAllMocks());

  describe("create", () => {
    it("should create user and log audit", async () => {
      const dto = {
        username: "newuser",
        password: "pass",
        role: UserRole.USER,
      } as any;
      const created = { id: 10, username: "newuser" };
      usersSvc.create.mockResolvedValue(created);

      const result = await controller.create(dto, adminUser, mockReq);

      expect(usersSvc.create).toHaveBeenCalledWith(dto);
      expect(auditSvc.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "user.create",
          resource: "user",
          resourceId: "10",
        }),
      );
      expect(result).toEqual(created);
    });
  });

  describe("findAll", () => {
    it("should delegate to usersService.findAll", () => {
      const pagination = { page: 1, pageSize: 10 } as any;
      usersSvc.findAll.mockResolvedValue({ data: [], total: 0 });
      controller.findAll(pagination);
      expect(usersSvc.findAll).toHaveBeenCalledWith(pagination);
    });
  });

  describe("findOne", () => {
    it("admin can fetch any user by id", async () => {
      usersSvc.findByIdOrNull.mockResolvedValue({ id: 5 } as any);
      await controller.findOne(5, adminUser);
      expect(usersSvc.findByIdOrNull).toHaveBeenCalledWith(5);
    });
    it("non-admin can fetch their own profile", async () => {
      usersSvc.findByIdOrNull.mockResolvedValue({ id: 1 } as any);
      const self = { id: 1, role: "viewer" };
      await controller.findOne(1, self as any);
      expect(usersSvc.findByIdOrNull).toHaveBeenCalledWith(1);
    });
    it("non-admin cannot fetch another user", async () => {
      const self = { id: 1, role: "viewer" };
      await expect(controller.findOne(5, self as any)).rejects.toThrow();
    });
    it("returns ForbiddenException when user is missing (H-3)", async () => {
      usersSvc.findByIdOrNull.mockResolvedValue(null);
      await expect(controller.findOne(5, adminUser)).rejects.toThrow();
    });
  });

  describe("localFileAccess (W43-H)", () => {
    it("admin can fetch another user's local file access", async () => {
      usersSvc.findByIdOrNull.mockResolvedValue({ id: 5 } as any);
      localFileAccessSvc.listForUser.mockResolvedValue({
        userId: 5,
        items: [],
      });
      await controller.localFileAccess(5, adminUser);
      expect(localFileAccessSvc.listForUser).toHaveBeenCalledWith(5);
    });

    it("non-admin can fetch their own local file access", async () => {
      usersSvc.findByIdOrNull.mockResolvedValue({ id: 2 } as any);
      localFileAccessSvc.listForUser.mockResolvedValue({
        userId: 2,
        items: [],
      });
      await controller.localFileAccess(2, normalUser);
      expect(localFileAccessSvc.listForUser).toHaveBeenCalledWith(2);
    });

    it("non-admin cannot fetch another user's local file access", async () => {
      await expect(controller.localFileAccess(5, normalUser)).rejects.toThrow();
      expect(localFileAccessSvc.listForUser).not.toHaveBeenCalled();
    });

    it("returns ForbiddenException when target user is missing (H-3)", async () => {
      usersSvc.findByIdOrNull.mockResolvedValue(null);
      await expect(controller.localFileAccess(5, adminUser)).rejects.toThrow();
      expect(localFileAccessSvc.listForUser).not.toHaveBeenCalled();
    });
  });

  describe("update", () => {
    it("admin can update any user", async () => {
      usersSvc.update.mockResolvedValue({ id: 99 });
      await controller.update(99, { username: "x" } as any, adminUser, mockReq);
      expect(usersSvc.update).toHaveBeenCalledWith(99, expect.any(Object));
      expect(auditSvc.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "user.update", resourceId: "99" }),
      );
    });

    it("non-admin can update own account", async () => {
      usersSvc.update.mockResolvedValue({ id: 2 });
      await controller.update(
        2,
        { username: "new" } as any,
        normalUser,
        mockReq,
      );
      expect(usersSvc.update).toHaveBeenCalled();
    });

    it("non-admin cannot self-update to an occupied username (E-P2-S4)", async () => {
      // 旧实现：自改 username 撞 DB 唯一索引 → 裸 500；现前置校验 → 409。
      usersSvc.findByUsername.mockResolvedValue({ id: 99, username: "taken" });
      await expect(
        controller.update(2, { username: "taken" } as any, normalUser, mockReq),
      ).rejects.toThrow(ConflictException);
      expect(usersSvc.update).not.toHaveBeenCalled();
    });

    it("non-admin self-update to own current username is allowed (E-P2-S4)", async () => {
      // findByUsername 命中的是自己 → existing.id === id → 放行。
      usersSvc.findByUsername.mockResolvedValue({ id: 2, username: "bob" });
      usersSvc.update.mockResolvedValue({ id: 2 });
      await controller.update(
        2,
        { username: "bob" } as any,
        normalUser,
        mockReq,
      );
      expect(usersSvc.update).toHaveBeenCalled();
    });

    // ─── A-7（R3-A 审计）: 自改 email 唯一性预检（与 username 同形态）──────
    it("non-admin cannot self-update to an occupied email (A-7)", async () => {
      // 旧实现：自改 email 撞 user.email 唯一索引（23505）→ 裸 500；现前置校验 → 409。
      usersSvc.findByEmail.mockResolvedValue({ id: 99, email: "taken@x.io" });
      await expect(
        controller.update(
          2,
          { email: "taken@x.io" } as any,
          normalUser,
          mockReq,
        ),
      ).rejects.toThrow(ConflictException);
      expect(usersSvc.findByEmail).toHaveBeenCalledWith("taken@x.io");
      expect(usersSvc.update).not.toHaveBeenCalled();
    });

    it("non-admin self-update to own current email is allowed (A-7)", async () => {
      // findByEmail 命中的是自己 → existing.id === id → 放行。
      usersSvc.findByEmail.mockResolvedValue({ id: 2, email: "bob@x.io" });
      usersSvc.update.mockResolvedValue({ id: 2 });
      await controller.update(
        2,
        { email: "bob@x.io" } as any,
        normalUser,
        mockReq,
      );
      expect(usersSvc.update).toHaveBeenCalled();
    });

    it("admin updating a user is not subject to the email self-check (A-7)", async () => {
      usersSvc.update.mockResolvedValue({ id: 5 });
      await controller.update(
        5,
        { email: "x@x.io" } as any,
        adminUser,
        mockReq,
      );
      expect(usersSvc.findByEmail).not.toHaveBeenCalled();
    });

    it("admin updating a user is not subject to self-check (E-P2-S4)", async () => {
      // admin 分支不做自改 username 唯一性前置校验（仍由服务层/DB 约束兜底）。
      usersSvc.update.mockResolvedValue({ id: 5 });
      await controller.update(5, { username: "x" } as any, adminUser, mockReq);
      expect(usersSvc.findByUsername).not.toHaveBeenCalled();
    });

    it("non-admin cannot update another user", async () => {
      await expect(
        controller.update(99, { username: "x" } as any, normalUser, mockReq),
      ).rejects.toThrow(ForbiddenException);
      expect(usersSvc.update).not.toHaveBeenCalled();
    });

    it("non-admin cannot change own role", async () => {
      await expect(
        controller.update(
          2,
          { role: UserRole.ADMIN } as any,
          normalUser,
          mockReq,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    // R32-A5（轴3）钉子：守卫是「dto.role 出现即拒」，不是「按档位比较」。
    // 这条区别是提权链的关键：若改成「只在 role 高于自己时拒」，那么
    // role='user' 可以通过，任何后续把 rank 比较写错（或新增第四档角色）的
    // 改动都会把「改自己角色」这个入口重新打开。出现即拒没有这个面。
    it("non-admin 连 role='user'（自己当前档位）都不许带（出现即拒，不比较档位）", async () => {
      await expect(
        controller.update(
          2,
          { role: UserRole.USER } as any,
          normalUser,
          mockReq,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(usersSvc.update).not.toHaveBeenCalled();
    });

    it("non-admin must supply currentPassword when changing password", async () => {
      await expect(
        controller.update(
          2,
          { password: "newpass" } as any,
          normalUser,
          mockReq,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it("non-admin rejected when currentPassword is wrong", async () => {
      const rawUser = { id: 2, password: await bcrypt.hash("correct", 10) };
      usersSvc.findByIdRaw.mockResolvedValue(rawUser);
      await expect(
        controller.update(
          2,
          { password: "newpass", currentPassword: "wrong" } as any,
          normalUser,
          mockReq,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it("non-admin succeeds when currentPassword matches", async () => {
      const rawUser = { id: 2, password: await bcrypt.hash("correct", 10) };
      usersSvc.findByIdRaw.mockResolvedValue(rawUser);
      usersSvc.update.mockResolvedValue({ id: 2 });
      await controller.update(
        2,
        { password: "newpass", currentPassword: "correct" } as any,
        normalUser,
        mockReq,
      );
      expect(usersSvc.update).toHaveBeenCalled();
    });

    // ─── P1-1（2026-10-25 审计）：isActive 写面纪律 ────────────────────────
    it("non-admin cannot toggle own isActive（启用/禁用是 ADMIN-only 治理动作）", async () => {
      await expect(
        controller.update(2, { isActive: false } as any, normalUser, mockReq),
      ).rejects.toThrow(ForbiddenException);
      expect(usersSvc.update).not.toHaveBeenCalled();
    });

    it("admin cannot disable self（避免全站失去已知可登录的管理主体）", async () => {
      await expect(
        controller.update(1, { isActive: false } as any, adminUser, mockReq),
      ).rejects.toThrow(BadRequestException);
      expect(usersSvc.update).not.toHaveBeenCalled();
    });

    it("admin can disable another user（放行进 service，禁用即止血）", async () => {
      usersSvc.update.mockResolvedValue({ id: 5, isActive: false });
      await controller.update(
        5,
        { isActive: false } as any,
        adminUser,
        mockReq,
      );
      expect(usersSvc.update).toHaveBeenCalledWith(5, { isActive: false });
    });

    it("admin enabling self is allowed（enable 不是止血方向，无自伤面）", async () => {
      usersSvc.update.mockResolvedValue({ id: 1, isActive: true });
      await controller.update(1, { isActive: true } as any, adminUser, mockReq);
      expect(usersSvc.update).toHaveBeenCalledWith(1, { isActive: true });
    });
  });

  describe("remove", () => {
    it("admin can delete user and log audit", async () => {
      usersSvc.remove.mockResolvedValue(undefined);
      await controller.remove(5, adminUser, mockReq);
      // R-14: 发起者 id 必须透传（服务层据此拒绝自删并保护最后一名管理员）。
      expect(usersSvc.remove).toHaveBeenCalledWith(5, adminUser.id);
      expect(auditSvc.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "user.delete", resourceId: "5" }),
      );
    });
  });

  describe("offboard (R346)", () => {
    it("registers POST /users/:id/offboard as a 200 response route", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, UsersController.prototype.offboard),
      ).toBe(":id/offboard");
      // Nest 的 POST 默认 201；离职是同步完成的管理动作，契约要求 200。
      expect(
        Reflect.getMetadata(
          HTTP_CODE_METADATA,
          UsersController.prototype.offboard,
        ),
      ).toBe(200);
    });

    it("is ADMIN-only via @Roles metadata", () => {
      expect(
        Reflect.getMetadata(ROLES_KEY, UsersController.prototype.offboard),
      ).toEqual([UserRole.ADMIN]);
    });

    it("denies a non-admin in RolesGuard before any service call", () => {
      const guard = new RolesGuard(new Reflector());
      const context = {
        getHandler: () => UsersController.prototype.offboard,
        getClass: () => UsersController,
        switchToHttp: () => ({ getRequest: () => ({ user: normalUser }) }),
      } as any;

      expect(guard.canActivate(context)).toBe(false);
      expect(offboardingSvc.offboard).not.toHaveBeenCalled();
      expect(auditSvc.log).not.toHaveBeenCalled();
    });

    it("passes id, actor and dto through to the offboarding service", async () => {
      const response = {
        userId: 5,
        deactivated: true,
        grantsRevoked: 2,
        nodesOrphaned: 1,
        threadsClosed: 3,
      };
      const dto = { reason: "组织调整" };
      offboardingSvc.offboard.mockResolvedValue(response);

      await expect(controller.offboard(5, dto, adminUser)).resolves.toBe(
        response,
      );
      expect(offboardingSvc.offboard).toHaveBeenCalledWith(5, adminUser, dto);
    });
  });

  describe("importUsers (R348)", () => {
    it("registers POST /users/import as ADMIN-only with Cache-Control: no-store", () => {
      expect(
        Reflect.getMetadata(
          PATH_METADATA,
          UsersController.prototype.importUsers,
        ),
      ).toBe("import");
      expect(
        Reflect.getMetadata(ROLES_KEY, UsersController.prototype.importUsers),
      ).toEqual([UserRole.ADMIN]);
      expect(
        Reflect.getMetadata(
          HEADERS_METADATA,
          UsersController.prototype.importUsers,
        ),
      ).toEqual([{ name: "Cache-Control", value: "no-store" }]);
    });

    it("denies a non-admin in RolesGuard before any service call", () => {
      const guard = new RolesGuard(new Reflector());
      const context = {
        getHandler: () => UsersController.prototype.importUsers,
        getClass: () => UsersController,
        switchToHttp: () => ({ getRequest: () => ({ user: normalUser }) }),
      } as any;

      expect(guard.canActivate(context)).toBe(false);
      expect(importSvc.importUsers).not.toHaveBeenCalled();
    });

    it("passes rows and actor through to UserImportService", async () => {
      const response = { count: 1, users: [] };
      const dto = {
        users: [{ username: "alice", email: "alice@example.com" }],
      };
      importSvc.importUsers.mockResolvedValue(response);

      await expect(controller.importUsers(dto as any, adminUser)).resolves.toBe(
        response,
      );
      expect(importSvc.importUsers).toHaveBeenCalledWith(dto.users, adminUser);
    });
  });
});
