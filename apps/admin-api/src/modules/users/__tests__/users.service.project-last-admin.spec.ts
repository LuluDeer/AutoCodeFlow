import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { getRepositoryToken } from "@nestjs/typeorm";
import { UsersService } from "../users.service";
import { User, UserRole } from "../entities/user.entity";
import { RefreshToken } from "../../auth/entities/refresh-token.entity";
import { ProjectMember } from "../../project/entities/project-member.entity";
// R32-A5: 删用户同事务回收 api_keys 行（凭据卫生）。
import { ApiKey } from "../../api-keys/entities/api-key.entity";
// Phase 1 4b: 删用户前把 personal 节点转 orphaned（避免 FK SET NULL 撞 CHECK）。
import { Node } from "../../node/entities/node.entity";
import bcrypt from "bcrypt";

jest.mock("bcrypt");

const makeRepo = (overrides: Partial<Record<string, jest.Mock>> = {}) => ({
  findOne: jest.fn(),
  findAndCount: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  count: jest.fn().mockResolvedValue(1),
  create: jest.fn((d: any) => d),
  save: jest.fn((e: any) => Promise.resolve(e)),
  delete: jest.fn().mockResolvedValue({ affected: 0 }),
  remove: jest.fn(),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  increment: jest.fn().mockResolvedValue({ affected: 1, generatedMaps: [] }),
  createQueryBuilder: jest.fn(),
  // R-14: remove() 经 manager.transaction 拿 User/RefreshToken 仓储。
  manager: { transaction: jest.fn(), getRepository: jest.fn() },
  ...overrides,
});

// R33-C1：项目最后一名有效 admin 不变式（删除用户 / PATCH 停用旁路）。
// 从 users.service.spec.ts 拆出：共享同一套最小 UsersService 夹具，断言逐条保留。
describe("UsersService — R33-C1 project last active admin guard", () => {
  let service: UsersService;
  let repo: ReturnType<typeof makeRepo>;
  let refreshRepo: ReturnType<typeof makeRepo>;
  let memberRepo: ReturnType<typeof makeRepo>;
  let apiKeyRepo: ReturnType<typeof makeRepo>;
  let nodeRepo: ReturnType<typeof makeRepo>;
  let configService: { get: jest.Mock };

  beforeEach(async () => {
    repo = makeRepo();
    refreshRepo = makeRepo();
    memberRepo = makeRepo();
    apiKeyRepo = makeRepo();
    nodeRepo = makeRepo();
    // R-14/A-8/R32-A5/Phase 1 4b: 事务桩——把事务内 getRepository 映射到
    // User/RefreshToken/ProjectMember/ApiKey/Node 五个 mock。
    repo.manager.transaction.mockImplementation(async (cb: any) =>
      cb({
        getRepository: (entity: unknown) =>
          entity === RefreshToken
            ? refreshRepo
            : entity === ProjectMember
              ? memberRepo
              : entity === ApiKey
                ? apiKeyRepo
                : entity === Node
                  ? nodeRepo
                  : repo,
      }),
    );
    configService = { get: jest.fn().mockReturnValue(undefined) };
    (bcrypt.hash as jest.Mock).mockResolvedValue("hashed-password");
    const module = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: repo },
        { provide: getRepositoryToken(RefreshToken), useValue: refreshRepo },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();
    service = module.get(UsersService);
  });

  // ─── R33-C1：项目「最后一名有效 admin」不变式 —— 删除用户 / PATCH 停用旁路。
  describe("R33-C1 project last active admin guard", () => {
    const lockQb = (
      admins: Array<{ projectId: string; userId: number; role?: string }>,
    ) => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(admins),
    });
    const projectAdmin = (userId: number, projectId = "p1") => ({
      projectId,
      userId,
      role: "admin",
    });

    describe("remove", () => {
      it("唯一有效 admin → 409 PROJECT_LAST_ADMIN，且凭据/成员/节点/用户行零写入", async () => {
        repo.findOne.mockResolvedValue({
          id: 5,
          username: "padmin",
          role: UserRole.USER,
          isActive: true,
        });
        memberRepo.find.mockResolvedValue([projectAdmin(5)]);
        const qb = lockQb([projectAdmin(5)]);
        memberRepo.createQueryBuilder.mockReturnValue(qb);
        repo.find.mockResolvedValue([{ id: 5, isActive: true }]);

        const err = await service.remove(5, 1).catch((e) => e);

        expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
        expect(err.getStatus()).toBe(409);
        expect(err.params).toEqual({ userId: 5, projectId: "p1" });
        expect(qb.setLock).toHaveBeenCalledWith("pessimistic_write");
        expect(qb.where).toHaveBeenCalledWith("m.projectId = :projectId", {
          projectId: "p1",
        });
        expect(qb.andWhere).toHaveBeenCalledWith("m.role = :role", {
          role: "admin",
        });
        expect(qb.orderBy).toHaveBeenCalledWith("m.id", "ASC");
        expect(memberRepo.delete).not.toHaveBeenCalled();
        expect(refreshRepo.delete).not.toHaveBeenCalled();
        expect(apiKeyRepo.delete).not.toHaveBeenCalled();
        expect(nodeRepo.update).not.toHaveBeenCalled();
        expect(repo.remove).not.toHaveBeenCalled();
      });

      it("还有另一名活跃 admin → 允许删除并清理成员行", async () => {
        repo.findOne.mockResolvedValue({
          id: 5,
          username: "padmin",
          role: UserRole.USER,
          isActive: true,
        });
        memberRepo.find.mockResolvedValue([projectAdmin(5)]);
        memberRepo.createQueryBuilder.mockReturnValue(
          lockQb([projectAdmin(5), projectAdmin(6)]),
        );
        repo.find.mockResolvedValue([
          { id: 5, isActive: true },
          { id: 6, isActive: true },
        ]);

        await expect(service.remove(5, 1)).resolves.toEqual({
          deleted: true,
        });
        expect(memberRepo.delete).toHaveBeenCalledWith({ userId: 5 });
        expect(repo.remove).toHaveBeenCalled();
      });

      it("另一名 admin 已停用（不算有效 admin）→ 409", async () => {
        repo.findOne.mockResolvedValue({
          id: 5,
          username: "padmin",
          role: UserRole.USER,
          isActive: true,
        });
        memberRepo.find.mockResolvedValue([projectAdmin(5)]);
        memberRepo.createQueryBuilder.mockReturnValue(
          lockQb([projectAdmin(5), projectAdmin(6)]),
        );
        // users.find({isActive:true}) 只返回 5：6 的 admin 成员行还在但已停用。
        repo.find.mockResolvedValue([{ id: 5, isActive: true }]);

        const err = await service.remove(5, 1).catch((e) => e);
        expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
        expect(repo.remove).not.toHaveBeenCalled();
      });

      it("普通成员（非 admin）删除不受影响，不锁项目 admin 行", async () => {
        repo.findOne.mockResolvedValue({
          id: 5,
          username: "member",
          role: UserRole.USER,
          isActive: true,
        });
        memberRepo.find.mockResolvedValue([]);

        await expect(service.remove(5, 1)).resolves.toEqual({
          deleted: true,
        });
        expect(memberRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(memberRepo.delete).toHaveBeenCalledWith({ userId: 5 });
      });

      it("目标已停用（非有效 admin）→ 放行，不查项目 admin", async () => {
        repo.findOne.mockResolvedValue({
          id: 5,
          username: "disabled",
          role: UserRole.USER,
          isActive: false,
        });

        await expect(service.remove(5, 1)).resolves.toEqual({
          deleted: true,
        });
        expect(memberRepo.find).not.toHaveBeenCalled();
      });

      it("锁前读到 isActive:false、锁后读到 true（并发启用）→ 仍按有效 admin 守卫并 409", async () => {
        repo.findOne
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: false,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          });
        memberRepo.find.mockResolvedValue([projectAdmin(5)]);
        memberRepo.createQueryBuilder.mockReturnValue(
          lockQb([projectAdmin(5)]),
        );
        repo.find.mockResolvedValue([{ id: 5, isActive: true }]);

        const err = await service.remove(5, 1).catch((e) => e);

        expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
        expect(err.getStatus()).toBe(409);
        expect(repo.remove).not.toHaveBeenCalled();
        expect(memberRepo.delete).not.toHaveBeenCalled();
      });
    });

    describe("update — isActive:false", () => {
      it("停用某项目唯一有效 admin → 409 PROJECT_LAST_ADMIN，且不写库、不 bump", async () => {
        repo.findOne
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          });
        memberRepo.find.mockResolvedValue([projectAdmin(5)]);
        const qb = lockQb([projectAdmin(5)]);
        memberRepo.createQueryBuilder.mockReturnValue(qb);
        repo.find.mockResolvedValue([{ id: 5, isActive: true }]);

        const err = await service
          .update(5, { isActive: false } as any)
          .catch((e) => e);

        expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
        expect(err.getStatus()).toBe(409);
        expect(qb.setLock).toHaveBeenCalledWith("pessimistic_write");
        expect(repo.update).not.toHaveBeenCalled();
        expect(repo.increment).not.toHaveBeenCalled();
      });

      it("还有另一名活跃 admin → 允许停用并 bump sessionVersion", async () => {
        repo.findOne
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: false,
          });
        memberRepo.find.mockResolvedValue([projectAdmin(5)]);
        memberRepo.createQueryBuilder.mockReturnValue(
          lockQb([projectAdmin(5), projectAdmin(6)]),
        );
        repo.find.mockResolvedValue([
          { id: 5, isActive: true },
          { id: 6, isActive: true },
        ]);

        await expect(
          service.update(5, { isActive: false } as any),
        ).resolves.toMatchObject({ isActive: false });
        expect(repo.update).toHaveBeenCalledWith(
          { id: 5 },
          { isActive: false },
        );
        expect(repo.increment).toHaveBeenCalledWith(
          { id: 5 },
          "sessionVersion",
          1,
        );
      });

      it("普通成员停用不受影响（不查项目 admin 行）", async () => {
        repo.findOne
          .mockResolvedValueOnce({
            id: 5,
            username: "bob",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "bob",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "bob",
            role: UserRole.USER,
            isActive: true,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "bob",
            role: UserRole.USER,
            isActive: false,
          });
        memberRepo.find.mockResolvedValue([]);

        await expect(
          service.update(5, { isActive: false } as any),
        ).resolves.toMatchObject({ isActive: false });
        expect(memberRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(repo.update).toHaveBeenCalledWith(
          { id: 5 },
          { isActive: false },
        );
      });

      it("锁前读到 isActive:false、锁后读到 true（并发启用）→ 仍按有效 admin 守卫并 409", async () => {
        repo.findOne
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: false,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: false,
          })
          .mockResolvedValueOnce({
            id: 5,
            username: "padmin",
            role: UserRole.USER,
            isActive: true,
          });
        memberRepo.find.mockResolvedValue([projectAdmin(5)]);
        memberRepo.createQueryBuilder.mockReturnValue(
          lockQb([projectAdmin(5)]),
        );
        repo.find.mockResolvedValue([{ id: 5, isActive: true }]);

        const err = await service
          .update(5, { isActive: false } as any)
          .catch((e) => e);

        expect(err.errorCode).toBe("PROJECT_LAST_ADMIN");
        expect(err.getStatus()).toBe(409);
        expect(repo.update).not.toHaveBeenCalled();
        expect(repo.increment).not.toHaveBeenCalled();
      });
    });
  });
});
