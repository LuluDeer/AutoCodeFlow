import { BadRequestException, ValidationPipe } from "@nestjs/common";
import * as bcrypt from "bcrypt";
import {
  UserImportService,
  generateInitialPassword,
} from "../user-import.service";
import { ImportUsersDto } from "../dto/import-users.dto";
import { UserRole } from "../entities/user.entity";

type MockRepo = {
  find: jest.Mock;
  insert: jest.Mock;
};

type MockDataSource = {
  getRepository: jest.Mock;
  transaction: jest.Mock;
};

const actor = { id: 1, username: "admin" } as const;

function makeRepo(): MockRepo {
  return { find: jest.fn(), insert: jest.fn() };
}

function makeDataSource(repo: MockRepo): MockDataSource {
  return {
    getRepository: jest.fn(() => repo),
    transaction: jest.fn(async (cb: (manager: any) => unknown) =>
      cb({ getRepository: jest.fn(() => repo) }),
    ),
  };
}

function insertResult(id: number) {
  return { identifiers: [{ id }], generatedMaps: [{ id }], raw: [] };
}

function uniqueViolation() {
  return Object.assign(
    new Error("duplicate key value violates unique constraint"),
    {
      code: "23505",
    },
  );
}

describe("UserImportService", () => {
  let repo: MockRepo;
  let dataSource: MockDataSource;
  let audit: { log: jest.Mock };
  let service: UserImportService;

  beforeEach(() => {
    repo = makeRepo();
    dataSource = makeDataSource(repo);
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    service = new UserImportService(dataSource as any, audit as any);
  });

  afterEach(() => jest.restoreAllMocks());

  it("imports two rows in one transaction with role=user and 16-char strong passwords", async () => {
    repo.find.mockResolvedValue([]);
    repo.insert
      .mockResolvedValueOnce(insertResult(101))
      .mockResolvedValueOnce(insertResult(102));

    const result = await service.importUsers(
      [
        { username: "alice", email: "alice@example.com" },
        { username: "bob", email: "bob@example.com" },
      ],
      actor,
    );

    expect(result.count).toBe(2);
    expect(result.users).toEqual([
      {
        id: 101,
        username: "alice",
        email: "alice@example.com",
        initialPassword: expect.any(String),
      },
      {
        id: 102,
        username: "bob",
        email: "bob@example.com",
        initialPassword: expect.any(String),
      },
    ]);
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(repo.insert).toHaveBeenCalledTimes(2);

    for (const imported of result.users) {
      expect(imported.initialPassword).toHaveLength(16);
      expect(imported.initialPassword).toMatch(/[A-Z]/);
      expect(imported.initialPassword).toMatch(/[a-z]/);
      expect(imported.initialPassword).toMatch(/[0-9]/);
      expect(imported.initialPassword).toMatch(/[!@#$%^&*]/);
    }
    expect(new Set(result.users.map((user) => user.initialPassword)).size).toBe(
      2,
    );

    for (let i = 0; i < 2; i += 1) {
      const inserted = repo.insert.mock.calls[i][0];
      expect(inserted).toMatchObject({
        username: ["alice", "bob"][i],
        email: [`alice@example.com`, `bob@example.com`][i],
        role: UserRole.USER,
        isActive: true,
      });
      // 入库的是 bcrypt(12) 哈希，且可与响应里的明文口令对上。
      expect(inserted.password).toMatch(/^\$2[aby]\$12\$/);
      await expect(
        bcrypt.compare(result.users[i].initialPassword, inserted.password),
      ).resolves.toBe(true);
      expect(inserted.password).not.toBe(result.users[i].initialPassword);
    }
  });

  it("generates every password with all four character classes", () => {
    for (let i = 0; i < 100; i += 1) {
      const password = generateInitialPassword();
      expect(password).toHaveLength(16);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[0-9]/);
      expect(password).toMatch(/[!@#$%^&*]/);
    }
  });

  it("trims username/email before persistence", async () => {
    repo.find.mockResolvedValue([]);
    repo.insert.mockResolvedValueOnce(insertResult(7));

    await service.importUsers(
      [{ username: "  alice  ", email: "  alice@example.com  " }],
      actor,
    );

    expect(repo.insert.mock.calls[0][0]).toMatchObject({
      username: "alice",
      email: "alice@example.com",
    });
  });

  it("rejects duplicate username/email within the batch with 409 and zero DB access", async () => {
    await expect(
      service.importUsers(
        [
          { username: "dup", email: "a@example.com" },
          { username: "dup", email: "b@example.com" },
          { username: "carol", email: "b@example.com" },
        ],
        actor,
      ),
    ).rejects.toMatchObject({
      errorCode: "USER_IMPORT_CONFLICT",
      params: expect.objectContaining({
        usernames: ["dup"],
        emails: ["b@example.com"],
      }),
    });

    expect(repo.find).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("rejects an existing username in the DB with 409 and no transaction", async () => {
    repo.find.mockResolvedValue([
      { username: "alice", email: "other@example.com" },
    ]);

    await expect(
      service.importUsers(
        [
          { username: "alice", email: "alice@example.com" },
          { username: "bob", email: "bob@example.com" },
        ],
        actor,
      ),
    ).rejects.toMatchObject({
      errorCode: "USER_IMPORT_CONFLICT",
      params: expect.objectContaining({
        usernames: ["alice"],
        emails: [],
      }),
    });

    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("rejects an existing email in the DB with 409 and no transaction", async () => {
    repo.find.mockResolvedValue([
      { username: "somebody", email: "bob@example.com" },
    ]);

    await expect(
      service.importUsers(
        [
          { username: "alice", email: "alice@example.com" },
          { username: "bob", email: "bob@example.com" },
        ],
        actor,
      ),
    ).rejects.toMatchObject({
      errorCode: "USER_IMPORT_CONFLICT",
      params: expect.objectContaining({
        usernames: [],
        emails: ["bob@example.com"],
      }),
    });

    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("translates a 23505 during insert to 409 USER_IMPORT_CONFLICT and skips audit", async () => {
    repo.find.mockResolvedValue([]);
    repo.insert
      .mockResolvedValueOnce(insertResult(1))
      .mockRejectedValueOnce(uniqueViolation());

    await expect(
      service.importUsers(
        [
          { username: "alice", email: "alice@example.com" },
          { username: "bob", email: "bob@example.com" },
        ],
        actor,
      ),
    ).rejects.toMatchObject({ errorCode: "USER_IMPORT_CONFLICT" });

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("writes user.import audit without any password/hash material", async () => {
    repo.find.mockResolvedValue([]);
    repo.insert
      .mockResolvedValueOnce(insertResult(11))
      .mockResolvedValueOnce(insertResult(12));

    const result = await service.importUsers(
      [
        { username: "alice", email: "alice@example.com" },
        { username: "bob", email: "bob@example.com" },
      ],
      actor,
    );

    expect(audit.log).toHaveBeenCalledWith({
      userId: 1,
      username: "admin",
      action: "user.import",
      resource: "user",
      resourceId: "batch",
      detail: {
        count: 2,
        userIds: [11, 12],
        usernames: ["alice", "bob"],
      },
    });
    const serialized = JSON.stringify(audit.log.mock.calls[0][0]);
    expect(serialized).not.toContain("initialPassword");
    expect(serialized).not.toContain("password");
    for (const imported of result.users) {
      expect(serialized).not.toContain(imported.initialPassword);
    }
    // 审计发生在事务提交之后。
    expect(dataSource.transaction.mock.invocationCallOrder[0]).toBeLessThan(
      audit.log.mock.invocationCallOrder[0],
    );
  });

  it("keeps the import result when the post-commit audit write fails", async () => {
    repo.find.mockResolvedValue([]);
    repo.insert
      .mockResolvedValueOnce(insertResult(21))
      .mockResolvedValueOnce(insertResult(22));
    const warnSpy = jest
      .spyOn((service as any).logger, "warn")
      .mockImplementation(() => undefined);
    audit.log.mockRejectedValue(new Error("audit db down"));

    const result = await service.importUsers(
      [
        { username: "alice", email: "alice@example.com" },
        { username: "bob", email: "bob@example.com" },
      ],
      actor,
    );

    expect(result.count).toBe(2);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Audit write failed for user.import"),
    );
  });

  describe("ImportUsersDto validation (global ValidationPipe semantics)", () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const metadata = { type: "body" as const, metatype: ImportUsersDto };

    it("accepts 1 row and 50 rows", async () => {
      const one = await pipe.transform(
        { users: [{ username: "alice", email: "alice@example.com" }] },
        metadata,
      );
      expect((one as ImportUsersDto).users).toHaveLength(1);

      const fifty = await pipe.transform(
        {
          users: Array.from({ length: 50 }, (_, i) => ({
            username: `user${i}`,
            email: `user${i}@example.com`,
          })),
        },
        metadata,
      );
      expect((fifty as ImportUsersDto).users).toHaveLength(50);
    });

    it("rejects 51 rows with 400 (VALIDATION_FAILED by the global filter)", async () => {
      await expect(
        pipe.transform(
          {
            users: Array.from({ length: 51 }, (_, i) => ({
              username: `user${i}`,
              email: `user${i}@example.com`,
            })),
          },
          metadata,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("trims nested username/email before validating", async () => {
      const parsed = await pipe.transform(
        {
          users: [{ username: "  alice  ", email: "  alice@example.com  " }],
        },
        metadata,
      );
      expect((parsed as ImportUsersDto).users[0]).toEqual({
        username: "alice",
        email: "alice@example.com",
      });
    });

    it("rejects nested rows with a short username or invalid email", async () => {
      await expect(
        pipe.transform(
          { users: [{ username: "ab", email: "not-an-email" }] },
          metadata,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
