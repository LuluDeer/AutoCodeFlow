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

// Chainable QueryBuilder stub for the conditional-UPDATE methods
// (recordLoginFailure / clearExpiredLock).
const makeQb = (executeResults: any[] = []) => {
  const qb: any = {};
  for (const m of ["update", "set", "where", "andWhere", "returning"]) {
    qb[m] = jest.fn().mockReturnValue(qb);
  }
  qb.execute = jest.fn();
  executeResults.forEach((r) => qb.execute.mockResolvedValueOnce(r));
  return qb;
};

describe("UsersService", () => {
  let service: UsersService;
  let repo: ReturnType<typeof makeRepo>;
  let refreshRepo: ReturnType<typeof makeRepo>;
  // A-8: 删用户事务内的 project_members 清理桩。
  let memberRepo: ReturnType<typeof makeRepo>;
  // R32-A5: 删用户事务内的 api_keys 清理桩。
  let apiKeyRepo: ReturnType<typeof makeRepo>;
  // Phase 1 4b: 删用户事务内的 node orphan 桩（manager.getRepository(Node)）。
  let nodeRepo: ReturnType<typeof makeRepo>;
  // ARCH-27: initialAdmin 配置经 ConfigService 读取 —— spec 注入桩实现。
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

  describe("create", () => {
    it("should create a user with hashed password", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.save.mockResolvedValue({
        id: 1,
        username: "test",
        password: "hashed-password",
      });

      const result = await service.create({
        username: "test",
        email: "test@example.com",
        password: "PlainPass1!",
      });

      expect(bcrypt.hash).toHaveBeenCalledWith("PlainPass1!", 12);
      expect(result.password).toBe("hashed-password");
    });

    it("should throw ConflictException when user exists", async () => {
      repo.findOne.mockResolvedValue({ id: 1, username: "test" });
      await expect(
        service.create({
          username: "test",
          email: "test@example.com",
          password: "StrongPass1!",
        }),
      ).rejects.toThrow("用户名或邮箱已存在");
    });
  });

  describe("findAll", () => {
    it("should return paginated users", async () => {
      repo.findAndCount.mockResolvedValue([[{ id: 1, username: "test" }], 1]);
      const result = await service.findAll({ page: 1, pageSize: 10 });
      // R-21（DEFERRED-CROSS-SCOPE）: 双键保留，此处断言 canonical items
      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
    });
  });

  // ARCH-27: admin 种子账号配置经 ConfigService 读取（initialAdmin 节），
  // 不再直读 process.env —— 用桩 ConfigService 断言 seed 行为。
  describe("onModuleInit — initial admin seed (ARCH-27)", () => {
    it("seeds the admin user from initialAdmin config when the table is empty", async () => {
      repo.count.mockResolvedValue(0);
      configService.get.mockImplementation((key: string) => {
        if (key === "initialAdmin.password") return "SeedPass1!";
        if (key === "initialAdmin.email") return "seed-admin@example.com";
        return undefined;
      });

      await service.onModuleInit();

      expect(bcrypt.hash).toHaveBeenCalledWith("SeedPass1!", 12);
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          username: "admin",
          email: "seed-admin@example.com",
          role: UserRole.ADMIN,
          isActive: true,
        }),
      );
      expect(repo.save).toHaveBeenCalledTimes(1);
    });

    it("falls back to the default seed email when initialAdmin.email is unset", async () => {
      repo.count.mockResolvedValue(0);
      configService.get.mockImplementation((key: string) =>
        key === "initialAdmin.password" ? "SeedPass1!" : undefined,
      );

      await service.onModuleInit();

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ email: "admin@autoflow.local" }),
      );
    });

    it("skips seeding when initialAdmin.password is not configured", async () => {
      repo.count.mockResolvedValue(0);
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      await service.onModuleInit();

      expect(repo.create).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("INITIAL_ADMIN_PASSWORD not set"),
      );
      warnSpy.mockRestore();
    });

    it("does nothing when users already exist", async () => {
      repo.count.mockResolvedValue(1);

      await service.onModuleInit();

      expect(configService.get).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    // ARCH-31: 空库 + 多实例同时引导 → 两个实例都看到 count=0，唯一索引只放行
    // 一个赢家。此前输家直接抛出 23505 并中断进程启动（第二个副本起不来）。
    it("seed race (ARCH-31): 输家遇到 23505 时核对已有用户后跳过，不中断启动", async () => {
      repo.count
        .mockResolvedValueOnce(0) // 启动检查：表空
        .mockResolvedValueOnce(1); // 冲突后复核：另一个实例已种下
      configService.get.mockImplementation((key: string) =>
        key === "initialAdmin.password" ? "SeedPass1!" : undefined,
      );
      repo.save.mockRejectedValueOnce(
        Object.assign(
          new Error("duplicate key value violates unique constraint"),
          {
            code: "23505",
          },
        ),
      );
      const logSpy = jest
        .spyOn((service as any).logger, "log")
        .mockImplementation(() => {});

      await expect(service.onModuleInit()).resolves.toBeUndefined();

      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining("another instance already seeded"),
      );
      logSpy.mockRestore();
    });

    it("seed race (ARCH-31): 非唯一冲突的异常照旧上抛（不吞真实故障）", async () => {
      repo.count.mockResolvedValue(0);
      configService.get.mockImplementation((key: string) =>
        key === "initialAdmin.password" ? "SeedPass1!" : undefined,
      );
      repo.save.mockRejectedValueOnce(new Error("connection reset"));

      await expect(service.onModuleInit()).rejects.toThrow("connection reset");
    });
  });

  // R19: currentPassword is a verification-only field consumed by the
  // controller; Object.assign would graft it onto the entity and save()
  // echoes it back in the response.
  // R-14 对称缺口（本轮审计）：remove() 一直有「最后一名管理员」守卫，
  // update() 没有 —— PATCH /users/:id {role:'user'} 可直接降级唯一管理员，
  // 平台再无全量放行主体（ADR-013），只能直连 DB 修复。
  describe("update — last-admin demotion guard (R-14 symmetry)", () => {
    const adminQb = (admins: Array<{ id: number }>) => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(admins),
    });

    it("refuses to demote the last administrator (locked count)", async () => {
      // 事务内 findOne 返回唯一管理员
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      const qb = adminQb([{ id: 1 }]);
      repo.createQueryBuilder.mockReturnValue(qb);

      await expect(
        service.update(1, { role: UserRole.USER } as any),
      ).rejects.toThrow("不能降级最后一个管理员");
      expect(qb.setLock).toHaveBeenCalledWith("pessimistic_write");
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("allows demoting an admin when another admin remains", async () => {
      // R32-C3: 写面改为列级 UPDATE + 写后重读。用「行对象」当库：findOne 返回
      // 行副本、update 把 patch 合并进行里——于是断言的是「只写了 role 这一列」
      // 与「响应取自写后的行」，比旧断言「save 被调用过」更强（旧断言连"写了哪
      // 些列"都不管，正是本缺陷能溜过去的原因）。
      const row: any = { id: 1, username: "admin", role: UserRole.ADMIN };
      repo.findOne.mockImplementation(async () => ({ ...row }));
      repo.update.mockImplementation(async (_c: any, patch: any) => {
        Object.assign(row, patch);
        return { affected: 1 };
      });
      const qb = adminQb([{ id: 1 }, { id: 2 }]);
      repo.createQueryBuilder.mockReturnValue(qb);

      const result = await service.update(1, { role: UserRole.USER } as any);
      expect(repo.update).toHaveBeenCalledWith(
        { id: 1 },
        { role: UserRole.USER },
      );
      expect((result as any).role).toBe(UserRole.USER);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("does not take the lock path for non-role updates", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      await service.update(1, { email: "a@b.c" } as any);
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
      // R32-C3: 写入面是列级 patch（只含 email），不是整行 save
      expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { email: "a@b.c" });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("does not take the lock path when re-setting role to ADMIN (no-op demotion)", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      await service.update(1, { role: UserRole.ADMIN } as any);
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenCalledWith(
        { id: 1 },
        { role: UserRole.ADMIN },
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    /**
     * DEADLOCK-01（审计 P2，2026-10-17）：降级管理员 + 同时改密。
     *
     * 缺陷现场：事务已持有目标行写锁，而 `await this.bumpSessionVersion(id)`
     * 走 this.usersRepository（连接池里的**另一条**连接）去 UPDATE 同一行 →
     * 外部 UPDATE 等事务提交，事务又在 await 它 → 互等。单连接池下是确定性
     * 死锁，请求挂到连接超时。
     *
     * 断言：改密路径的 sessionVersion 自增必须落在**事务内的仓储**上。
     */
    it("DEADLOCK-01：降级 + 改密时 sessionVersion 自增走事务内仓储（不跨连接死锁）", async () => {
      // update() 先经 this.usersRepository 做一次 findById 预检（事务外）。
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      // 事务内 User 仓储换成独立桩，才能证明改密用的是哪一个。
      const txRepo = makeRepo();
      txRepo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      txRepo.createQueryBuilder.mockReturnValue(
        adminQb([{ id: 1 }, { id: 2 }]),
      );
      repo.manager.transaction.mockImplementation(async (cb: any) =>
        cb({
          getRepository: (entity: unknown) =>
            entity === RefreshToken
              ? refreshRepo
              : entity === ProjectMember
                ? memberRepo
                : txRepo,
        }),
      );

      await service.update(1, {
        role: UserRole.USER,
        password: "NewPassw0rd!",
      } as any);

      // 关键：事务内仓储收到 increment，外部仓储一次都没有
      expect(txRepo.increment).toHaveBeenCalledWith(
        { id: 1 },
        "sessionVersion",
        1,
      );
      expect(repo.increment).not.toHaveBeenCalled();
    });

    it("does not take the lock path when promoting a plain user", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });
      await service.update(5, { role: UserRole.ADMIN } as any);
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenCalledWith(
        { id: 5 },
        { role: UserRole.ADMIN },
      );
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe("update (R19)", () => {
    it("strips currentPassword before persisting and echoing", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "u",
        password: "hashed",
        role: "user",
      });
      const dto: any = {
        email: "new@example.com",
        currentPassword: "plaintext-pw",
      };
      const result = await service.update(1, dto);

      expect(dto.currentPassword).toBeUndefined();
      // R32-C3: 写面是列级 patch——toEqual 证明「只写 email 一列、且
      // currentPassword 不在 patch 里」，比旧断言在整行实体上看单个字段更强。
      const [, patch] = repo.update.mock.calls[0];
      expect(patch).toEqual({ email: "new@example.com" });
      expect((result as any).currentPassword).toBeUndefined();
    });

    it("still hashes a supplied password", async () => {
      repo.findOne.mockResolvedValue({ id: 1, username: "u", password: "old" });
      await service.update(1, { password: "PlainPass1!" } as any);
      expect(bcrypt.hash).toHaveBeenCalledWith("PlainPass1!", 12);
      // R32-C3: 哈希结果只进 password 列（列级 patch 的逐键断言）
      expect(repo.update).toHaveBeenCalledWith(
        { id: 1 },
        { password: "hashed-password" },
      );
    });
  });

  // R32-A5（轴4）：username/email 唯一性**竞态**（预检与 save 非原子）。
  //
  // 缺陷现场：controller 的唯一性预检（users.controller.ts:143-159）只覆盖
  // 「非 admin 自改」，且预检与 save 之间存在 TOCTOU 窗口——两个请求同时把
  // 名字改成同一个值时两者都通过预检，输家的写入（R32-C3 起是列级 UPDATE）撞
  // user.username / user.email 唯一索引抛 PG 23505。此前该错误一路穿到全局 filter
  // （http-exception.filter.ts:114-118）落成笼统的 RESOURCE_EXISTS「资源已存在」：
  // 状态码仍是 409、不 500，但**用户不知道撞的是哪个字段**，而同一字段的另一条
  // 路径（预检命中）给的是点名 409 USERNAME_TAKEN / EMAIL_TAKEN。同一个失败
  // 语义有两种码 = 缺陷。admin 改他人账号更是完全没有预检，唯一兜底就是这里。
  describe("update — 唯一性竞态 23505 兜底（R32-A5）", () => {
    const uniqueViolation = () =>
      Object.assign(
        new Error("duplicate key value violates unique constraint"),
        {
          code: "23505",
        },
      );

    it("UPDATE 撞 username 唯一索引 → 409 USERNAME_TAKEN（不落成笼统 RESOURCE_EXISTS）", async () => {
      repo.findOne
        .mockResolvedValueOnce({
          id: 5,
          username: "old",
          password: "hashed",
          role: UserRole.USER,
        })
        // 归因重读：该 username 已被**他人**占用（并发赢家已落库）
        .mockResolvedValueOnce({
          id: 9,
          username: "racer",
          email: "other@x.io",
        });
      // R32-C3: 写入原语是列级 UPDATE —— 23505 从它抛出，兜底路径不变
      repo.update.mockRejectedValueOnce(uniqueViolation());

      await expect(
        service.update(5, { username: "racer" } as any),
      ).rejects.toMatchObject({ errorCode: "USERNAME_TAKEN" });
    });

    it("UPDATE 撞 email 唯一索引 → 409 EMAIL_TAKEN", async () => {
      repo.findOne
        .mockResolvedValueOnce({
          id: 5,
          username: "old",
          password: "hashed",
          role: UserRole.USER,
        })
        .mockResolvedValueOnce({
          id: 9,
          username: "racer",
          email: "taken@x.io",
        });
      // R32-C3: 写入原语是列级 UPDATE —— 23505 从它抛出，兜底路径不变
      repo.update.mockRejectedValueOnce(uniqueViolation());

      await expect(
        service.update(5, { email: "taken@x.io" } as any),
      ).rejects.toMatchObject({ errorCode: "EMAIL_TAKEN" });
    });

    it("重读无法归因（对手已删/已回滚）→ 回落 USER_EXISTS，绝不冒充成功", async () => {
      repo.findOne
        .mockResolvedValueOnce({
          id: 5,
          username: "old",
          password: "hashed",
          role: UserRole.USER,
        })
        .mockResolvedValueOnce(null);
      // R32-C3: 写入原语是列级 UPDATE —— 23505 从它抛出，兜底路径不变
      repo.update.mockRejectedValueOnce(uniqueViolation());

      await expect(
        service.update(5, { username: "racer" } as any),
      ).rejects.toMatchObject({ errorCode: "USER_EXISTS" });
    });

    it("重读命中的是自己（同一行）→ 不误报占用，回落 USER_EXISTS", async () => {
      repo.findOne
        .mockResolvedValueOnce({
          id: 5,
          username: "old",
          password: "hashed",
          role: UserRole.USER,
        })
        .mockResolvedValueOnce({ id: 5, username: "racer" });
      // R32-C3: 写入原语是列级 UPDATE —— 23505 从它抛出，兜底路径不变
      repo.update.mockRejectedValueOnce(uniqueViolation());

      await expect(
        service.update(5, { username: "racer" } as any),
      ).rejects.toMatchObject({ errorCode: "USER_EXISTS" });
    });
  });

  // WIKI-AUTH-REVOC: 改密成功后原子 bump 会话版本——该用户所有在途 access
  // token 的 ver 快照失配即 401（含管理员重置他人密码的场景）。
  describe("update — sessionVersion bump (WIKI-AUTH-REVOC)", () => {
    it("带 password 改密成功后原子 bump sessionVersion", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "u",
        password: "old",
        sessionVersion: 2,
      });
      await service.update(1, { password: "PlainPass1!" } as any);
      expect(repo.increment).toHaveBeenCalledWith(
        { id: 1 },
        "sessionVersion",
        1,
      );
    });

    it("不带 password 的更新不 bump", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "u",
        password: "old",
        sessionVersion: 2,
      });
      await service.update(1, { email: "new@example.com" } as any);
      expect(repo.increment).not.toHaveBeenCalled();
    });

    it("写入失败（改密未生效）不 bump，不误伤在途会话", async () => {
      repo.findOne.mockResolvedValue({ id: 1, username: "u", password: "old" });
      repo.update.mockRejectedValueOnce(new Error("db down"));
      await expect(
        service.update(1, { password: "PlainPass1!" } as any),
      ).rejects.toThrow("db down");
      expect(repo.increment).not.toHaveBeenCalled();
    });
  });

  // ─── R32-C3: update 的列级写入语义（整行回写 → 并发安全列被静默回滚）──────
  /**
   * 缺陷现场（R32-C3 / L2）：update() 先 findById 读**整行快照**，随后做 bcrypt
   * （12 轮，毫秒级窗口）与唯一性/降级判定，最后 `save(user)`。TypeORM 的 save
   * 会按 id 重读库中行逐列 diff（persistence/SubjectChangedColumnsComputer），
   * 内存实体里的**陈旧快照值**与并发写入后的新值不同 → 被判成"脏列" → 按旧值
   * 写回。于是并发发生的
   *   · sessionVersion +1（logout / 改密）→ 回滚 ⇒ 已吊销 access token 复活；
   *   · isActive=false（管理员禁用）→ 回滚 ⇒ 禁用失效；
   *   · password 轮换 → 回滚 ⇒ 改密被撤销。
   * 修复：只写本次 dto 真正要改的列（列级 UPDATE），并发列不进 SQL。
   */
  describe("update — 列级写入不回滚并发安全列（R32-C3）", () => {
    let dbRow: Record<string, any>;
    let concurrentApplied: boolean;

    beforeEach(() => {
      dbRow = {
        id: 1,
        username: "alice",
        email: "alice@example.com",
        password: "hash-original",
        role: "user",
        isActive: true,
        loginFailCount: 0,
        lockedUntil: null,
        totpSecret: null,
        totpEnabled: false,
        sessionVersion: 4,
        lastTotpCounter: null,
        oidcSub: null,
      };
      concurrentApplied = false;
      // 快照读：返回整行副本，并在**第一次**读之后立刻插入并发写入——等价于
      // 另一条路径在「本请求读快照」与「本请求落库」之间提交。
      repo.findOne.mockImplementation(async () => {
        const snapshot = { ...dbRow };
        if (!concurrentApplied) {
          concurrentApplied = true;
          dbRow.sessionVersion += 1; // logout / 改密 bump
          dbRow.isActive = false; // 管理员禁用
          dbRow.password = "hash-rotated"; // 并发改密
        }
        return snapshot;
      });
      // TypeORM save 的等价物：按 id 重读库中行 → 逐列 diff → 写回有差异的列。
      repo.save.mockImplementation(async (entity: any) => {
        for (const col of Object.keys(entity)) {
          if (!(col in dbRow)) continue;
          if (dbRow[col] !== entity[col]) dbRow[col] = entity[col];
        }
        return entity;
      });
      // 列级 UPDATE 的等价物：只合并 patch 里出现的列。
      repo.update.mockImplementation(async (_criteria: any, patch: any) => {
        Object.assign(dbRow, patch);
        return { affected: 1 };
      });
      repo.increment.mockImplementation(
        async (_criteria: any, col: string, amount: number) => {
          dbRow[col] += amount;
          return { affected: 1, generatedMaps: [] };
        },
      );
    });

    it("改名不得回滚并发的 sessionVersion / 禁用状态 / 密码", async () => {
      await service.update(1, { username: "alice2" } as any);

      expect(dbRow.username).toBe("alice2"); // 目标列生效
      expect(dbRow.sessionVersion).toBe(5); // 并发 bump 未被回滚（令牌不复活）
      expect(dbRow.isActive).toBe(false); // 并发禁用未被撤销
      expect(dbRow.password).toBe("hash-rotated"); // 并发改密未被撤销
    });

    it("只写 dto 里出现的列（没有整行回写）", async () => {
      await service.update(1, { username: "alice2" } as any);

      expect(repo.save).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenCalledTimes(1);
      expect(Object.keys(repo.update.mock.calls[0][1])).toEqual(["username"]);
    });

    it("改密：只写 password 一列，sessionVersion 在并发 bump 之上继续 +1", async () => {
      await service.update(1, { password: "PlainPass1!" } as any);

      expect(Object.keys(repo.update.mock.calls[0][1])).toEqual(["password"]);
      expect(dbRow.password).toBe("hashed-password");
      expect(dbRow.sessionVersion).toBe(6); // 并发 bump 到 5，本请求再 +1
      expect(dbRow.isActive).toBe(false);
    });
  });

  // R32-C3: 列级 UPDATE 的自然产物——写面不再"找不到行就 INSERT"（旧 save 会把
  // 已被并发删除的行复活）。行在写入与写后重读之间消失 → 诚实 404。
  describe("update — 行在写入前后被并发删除（R32-C3）", () => {
    it("写入后重读不到行 → 404 USER_ID_NOT_FOUND，不冒充成功", async () => {
      repo.findOne
        .mockResolvedValueOnce({ id: 1, username: "u", role: "user" })
        .mockResolvedValueOnce(null);

      await expect(
        service.update(1, { username: "u2" } as any),
      ).rejects.toThrow("用户 #1 不存在");
      expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { username: "u2" });
    });
  });

  describe("bumpSessionVersion (WIKI-AUTH-REVOC)", () => {
    it("原子自增（repo.increment 单条 UPDATE，无读改写）", async () => {
      await service.bumpSessionVersion(7);
      expect(repo.increment).toHaveBeenCalledWith(
        { id: 7 },
        "sessionVersion",
        1,
      );
    });
  });

  // R10: expired lockouts must be cleared atomically so the next failure
  // starts a fresh window instead of instantly re-tripping the threshold.
  describe("clearExpiredLock (R10)", () => {
    it("issues a conditional UPDATE resetting counter and lock", async () => {
      const qb = makeQb([{ affected: 1 }]);
      repo.createQueryBuilder.mockReturnValue(qb);

      await expect(service.clearExpiredLock(7)).resolves.toBe(true);

      expect(qb.set).toHaveBeenCalledWith({
        loginFailCount: 0,
        lockedUntil: null,
      });
      expect(qb.where).toHaveBeenCalledWith("id = :id", { id: 7 });
      const [cond, params] = qb.andWhere.mock.calls[0];
      expect(cond).toContain("lockedUntil IS NOT NULL");
      expect(cond).toContain("lockedUntil < :now");
      expect(params.now).toBeInstanceOf(Date);
    });

    it("returns false when nothing matched (lock still active or already cleared)", async () => {
      const qb = makeQb([{ affected: 0 }]);
      repo.createQueryBuilder.mockReturnValue(qb);
      await expect(service.clearExpiredLock(7)).resolves.toBe(false);
    });
  });

  describe("recordLoginFailure (R10 semantics)", () => {
    it("first failure after an expired-lock reset does NOT re-lock (1 < maxFail)", async () => {
      // clearExpiredLock already zeroed the counter, so the increment lands
      // on 1 — below the threshold, no second (lockedUntil) UPDATE is issued.
      const qb = makeQb([{ raw: [{ loginFailCount: 1 }] }]);
      repo.createQueryBuilder.mockReturnValue(qb);

      await service.recordLoginFailure(7, { maxFail: 5, lockMinutes: 15 });

      expect(qb.execute).toHaveBeenCalledTimes(1);
      expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it("crossing the threshold sets lockedUntil with the expired-only guard", async () => {
      const qb1 = makeQb([{ raw: [{ loginFailCount: 5 }] }]);
      const qb2 = makeQb([{ affected: 1 }]);
      repo.createQueryBuilder.mockReturnValueOnce(qb1).mockReturnValueOnce(qb2);

      await service.recordLoginFailure(7, { maxFail: 5, lockMinutes: 15 });

      expect(qb2.set).toHaveBeenCalledWith({ lockedUntil: expect.any(Date) });
      expect(qb2.andWhere).toHaveBeenCalledWith(
        "(lockedUntil IS NULL OR lockedUntil < :now)",
        { now: expect.any(Date) },
      );
    });
  });

  // R-14（DEEP_REVIEW 0ef3bbe）：删除用户三重守卫 + 凭据回收。
  describe("remove (R-14)", () => {
    const adminQb = (admins: Array<{ id: number }>) => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(admins),
    });

    it("refuses self-deletion before opening a transaction", async () => {
      await expect(service.remove(1, 1)).rejects.toThrow("不能删除自己的账号");
      expect(repo.manager.transaction).not.toHaveBeenCalled();
      expect(repo.remove).not.toHaveBeenCalled();
    });

    it("deletes a non-admin user and reclaims their refresh tokens", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });

      await expect(service.remove(5, 1)).resolves.toEqual({ deleted: true });

      // 非管理员不查管理员集合（省一次带锁查询）
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
      expect(refreshRepo.delete).toHaveBeenCalledWith({ userId: 5 });
      // A-8: project_members 行同事务清理（该列无 FK，残留即幽灵成员）
      expect(memberRepo.delete).toHaveBeenCalledWith({ userId: 5 });
      expect(repo.remove).toHaveBeenCalled();
    });

    it("A-8: member rows are removed inside the same transaction as the user row", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });
      const order: string[] = [];
      refreshRepo.delete.mockImplementation(async () => {
        order.push("refresh");
        return { affected: 1 };
      });
      memberRepo.delete.mockImplementation(async () => {
        order.push("members");
        return { affected: 2 };
      });
      repo.remove.mockImplementation(async () => {
        order.push("user");
        return { id: 5 };
      });

      await expect(service.remove(5, 1)).resolves.toEqual({ deleted: true });

      // 三段写都在同一事务回调里完成；用户行删除收尾
      expect(order).toEqual(["refresh", "members", "user"]);
      expect(memberRepo.delete).toHaveBeenCalledTimes(1);
    });

    // R32-A5（轴1）：被删用户的 API Key 行是**孤儿**——api_keys.userId 无 FK，
    // 而 remove() 此前只回收 refresh_tokens（:313）与 project_members（:318）。
    // 认证面已被 R32-A4 的属主闸兜住（api-keys.service.ts:215-218：
    // findByIdOrNull + isActive → owner_inactive → 401），所以这不构成"删了还能用"，
    // 但残留的**长期有效凭据行**没有回收点：审计面看不到"哪些 key 属于已删账号"，
    // 且与 refresh_tokens「不把孤儿令牌留在库里」的既定卫生口径不一致。
    // 与 A-8 同姿：清行与删用户同一事务，失败一并回滚，不留半清理状态。
    it("R32-A5: api_key rows are reclaimed inside the same transaction as the user row", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });

      await expect(service.remove(5, 1)).resolves.toEqual({ deleted: true });

      expect(apiKeyRepo.delete).toHaveBeenCalledWith({ userId: 5 });
    });

    it("R32-A5: api_key cleanup happens before the user row is removed (FK-free table, order matters)", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });
      const order: string[] = [];
      apiKeyRepo.delete.mockImplementation(async () => {
        order.push("apikeys");
        return { affected: 2 };
      });
      repo.remove.mockImplementation(async () => {
        order.push("user");
        return { id: 5 };
      });

      await service.remove(5, 1);

      expect(order).toEqual(["apikeys", "user"]);
    });

    // Phase 1 4b（节点生命周期）：删用户前必须先把 personal online/offline
    // 节点置 orphaned（迁移 214 允许 personal+orphaned+owner NULL）。
    it("Phase 1 4b: personal online/offline nodes are orphaned before the user row is removed", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });
      const order: string[] = [];
      nodeRepo.update.mockImplementation(async () => {
        order.push("nodes");
        return { affected: 1 };
      });
      repo.remove.mockImplementation(async () => {
        order.push("user");
        return { id: 5 };
      });

      await expect(service.remove(5, 1)).resolves.toEqual({ deleted: true });

      expect(nodeRepo.update).toHaveBeenCalledTimes(1);
      const [where, patch] = nodeRepo.update.mock.calls[0] as any[];
      expect(where).toMatchObject({
        ownerUserId: 5,
        capabilityProfile: "personal",
      });
      expect(where.status.type).toBe("in");
      expect(where.status.value).toEqual(["online", "offline"]);
      expect(patch.status).toBe("orphaned");
      expect(patch.updatedAt).toBeInstanceOf(Date);
      // 不 flip capability_profile：personal 语义必须保留（迁移 214 放宽 CHECK）。
      expect(patch).not.toHaveProperty("capabilityProfile");
      // 节点必须在用户行之前处理。
      expect(order).toEqual(["nodes", "user"]);
    });

    it("Phase 1 4b: revoked/orphaned personal nodes are left untouched (terminal states already satisfy the relaxed CHECK)", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });

      await expect(service.remove(5, 1)).resolves.toEqual({ deleted: true });

      // 只有一条 pre-delete 写，且谓词只覆盖 online/offline；
      // orphaned/revoked 不写状态、不写 profile（FK SET NULL 后仍合法）。
      expect(nodeRepo.update).toHaveBeenCalledTimes(1);
      const [where] = nodeRepo.update.mock.calls[0] as any[];
      expect(where.status.value).toEqual(["online", "offline"]);
      expect(where.status.value).not.toContain("revoked");
      expect(where.status.value).not.toContain("orphaned");
    });

    it("Phase 1 4b: user without nodes is unaffected (update hits 0 rows)", async () => {
      repo.findOne.mockResolvedValue({
        id: 5,
        username: "bob",
        role: UserRole.USER,
      });
      nodeRepo.update.mockResolvedValue({ affected: 0 });

      await expect(service.remove(5, 1)).resolves.toEqual({ deleted: true });
      expect(nodeRepo.update).toHaveBeenCalledTimes(1);
      expect(repo.remove).toHaveBeenCalled();
    });

    it("refuses to delete the last administrator (locked count)", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      const qb = adminQb([{ id: 1 }]);
      repo.createQueryBuilder.mockReturnValue(qb);

      await expect(service.remove(1, 9)).rejects.toThrow(
        "不能删除最后一个管理员",
      );
      expect(qb.setLock).toHaveBeenCalledWith("pessimistic_write");
      expect(refreshRepo.delete).not.toHaveBeenCalled();
      expect(repo.remove).not.toHaveBeenCalled();
    });

    it("allows deleting an admin when another admin remains, reclaiming tokens", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      const qb = adminQb([{ id: 1 }, { id: 2 }]);
      repo.createQueryBuilder.mockReturnValue(qb);

      await expect(service.remove(1, 9)).resolves.toEqual({ deleted: true });
      expect(refreshRepo.delete).toHaveBeenCalledWith({ userId: 1 });
      expect(repo.remove).toHaveBeenCalled();
    });

    it("throws NotFound when the target row vanished", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.remove(42, 1)).rejects.toThrow("用户 #42 不存在");
      expect(repo.remove).not.toHaveBeenCalled();
    });

    // ─── NETOPT-5⑤: TOTP 重放防护——原子消费 counter ──────────────────────
    describe("consumeTotpCounter (NETOPT-5⑤)", () => {
      it("consumes via a single conditional UPDATE (NULL-or-older gate, no read-modify-write)", async () => {
        const qb = makeQb([{ affected: 1 }]);
        repo.createQueryBuilder.mockReturnValue(qb);

        const ok = await service.consumeTotpCounter(1, 60_000_001);

        expect(ok).toBe(true);
        expect(qb.update).toHaveBeenCalled();
        expect(qb.set).toHaveBeenCalledWith({ lastTotpCounter: 60_000_001 });
        // 条件形态：NULL（首次占位）或更小 counter 才放行
        const whereSql = [
          JSON.stringify(qb.where.mock.calls[0]),
          JSON.stringify(qb.andWhere.mock.calls.map((c: unknown[]) => c[0])),
        ].join(" ");
        expect(whereSql).toContain("lastTotpCounter IS NULL");
        expect(whereSql).toContain("lastTotpCounter < :matched");
      });

      it("returns false when the counter was already consumed (affected=0)", async () => {
        const qb = makeQb([{ affected: 0 }]);
        repo.createQueryBuilder.mockReturnValue(qb);
        expect(await service.consumeTotpCounter(1, 60_000_001)).toBe(false);
      });
    });

    it("still enforces the last-admin guard when no acting user is passed", async () => {
      // 内部调用（actingUserId 缺省）跳过自删判定，但最后管理员守卫不放松。
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
      });
      repo.createQueryBuilder.mockReturnValue(adminQb([{ id: 1 }]));
      await expect(service.remove(1)).rejects.toThrow("不能删除最后一个管理员");
    });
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

  // ─── P1-1（2026-10-25 审计）：isActive 写面 —— 此前全仓零写路，禁用账号
  // 的「立即止血」不可达。本 describe 钉三件事：patch 放行该列、禁用即
  // bump（在途 JWT 401）、enable 不 bump。API-Key 面不建新机制（per-request
  // owner_inactive 闸已在 api-keys.service.authenticate）。
  describe("update — isActive 写面（P1-1）", () => {
    it("禁用（isActive:false）进入列级 patch，且 bump sessionVersion（在途 JWT 即刻 401）", async () => {
      repo.findOne
        .mockResolvedValueOnce({
          id: 5,
          username: "bob",
          role: "user",
          isActive: true,
        })
        .mockResolvedValueOnce({
          id: 5,
          username: "bob",
          role: "user",
          isActive: true,
        })
        .mockResolvedValueOnce({
          id: 5,
          username: "bob",
          role: "user",
          isActive: true,
        })
        .mockResolvedValueOnce({
          id: 5,
          username: "bob",
          role: "user",
          isActive: false,
        });
      await service.update(5, { isActive: false } as any);

      // 列级 UPDATE 只带 isActive 一列（R32-C3 语义不因新列破坏）
      expect(repo.update).toHaveBeenCalledWith({ id: 5 }, { isActive: false });
      expect(repo.increment).toHaveBeenCalledWith(
        { id: 5 },
        "sessionVersion",
        1,
      );
    });

    it("启用（isActive:true）不 bump——恢复访问无需杀会话", async () => {
      repo.findOne
        .mockResolvedValueOnce({ id: 5, username: "bob", role: "user" })
        .mockResolvedValueOnce({ id: 5, username: "bob", isActive: true });
      await service.update(5, { isActive: true } as any);

      expect(repo.update).toHaveBeenCalledWith({ id: 5 }, { isActive: true });
      expect(repo.increment).not.toHaveBeenCalled();
    });

    it("降级管理员 + 同时禁用：事务路径内 increment（DEADLOCK-01 语义不变）", async () => {
      repo.findOne.mockResolvedValue({
        id: 1,
        username: "admin",
        role: UserRole.ADMIN,
        isActive: true,
      });
      const txRepo = {
        ...makeRepo(),
        findOne: jest
          .fn()
          .mockResolvedValueOnce({ id: 1, role: UserRole.ADMIN })
          .mockResolvedValueOnce({
            id: 1,
            role: UserRole.USER,
            isActive: false,
          }),
        createQueryBuilder: jest.fn().mockReturnValue({
          setLock: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 1 }, { id: 2 }]),
        }),
      };
      repo.manager.transaction.mockImplementation(async (cb: any) =>
        cb({ getRepository: () => txRepo }),
      );

      await service.update(1, {
        role: UserRole.USER,
        isActive: false,
      } as any);

      // 事务内的 increment（txRepo），不是连接池侧的 repo.increment
      expect(txRepo.update).toHaveBeenCalledWith(
        { id: 1 },
        { role: UserRole.USER, isActive: false },
      );
      expect(txRepo.increment).toHaveBeenCalledWith(
        { id: 1 },
        "sessionVersion",
        1,
      );
      expect(repo.increment).not.toHaveBeenCalled();
    });
  });

  // ─── P3-3（2026-10-25 审计）：create 唯一性竞态 23505 归因 —— update 路径
  // R32-A5 起有 classifyUniqueConflict，create 此前没有（预检与落库之间的
  // TOCTOU 输家冒成笼统 RESOURCE_EXISTS）。套用同一份归因。
  describe("create — 唯一性竞态 23505 兜底（P3-3）", () => {
    const dupErr = () =>
      Object.assign(new Error("duplicate key"), { code: "23505" });

    it("撞 username 唯一索引 → 409 USERNAME_TAKEN", async () => {
      repo.findOne.mockResolvedValue(null); // 预检通过（竞态窗口）
      repo.findOne.mockImplementation(async ({ where }: any) =>
        where?.username === "bob" ? { id: 9, username: "bob" } : null,
      );
      repo.save.mockRejectedValueOnce(dupErr());

      await expect(
        service.create({
          username: "bob",
          email: "bob@example.com",
          password: "Str0ng!Pass",
        }),
      ).rejects.toThrow("用户名已被占用");
    });

    it("撞 email 唯一索引 → 409 EMAIL_TAKEN", async () => {
      repo.findOne.mockImplementation(async ({ where }: any) =>
        where?.email === "taken@example.com" ? { id: 9 } : null,
      );
      repo.save.mockRejectedValueOnce(dupErr());

      await expect(
        service.create({
          username: "carol",
          email: "taken@example.com",
          password: "Str0ng!Pass",
        }),
      ).rejects.toThrow("邮箱已被占用");
    });

    it("重读无法归因 → 回落 USER_EXISTS（绝不冒充成功）", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.save.mockRejectedValueOnce(dupErr());

      await expect(
        service.create({
          username: "dave",
          email: "dave@example.com",
          password: "Str0ng!Pass",
        }),
      ).rejects.toThrow("用户名或邮箱已存在");
    });

    it("非 23505 的异常原样上抛（不吞真实故障）", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.save.mockRejectedValueOnce(new Error("connection reset"));

      await expect(
        service.create({
          username: "erin",
          email: "erin@example.com",
          password: "Str0ng!Pass",
        }),
      ).rejects.toThrow("connection reset");
    });
  });
});
