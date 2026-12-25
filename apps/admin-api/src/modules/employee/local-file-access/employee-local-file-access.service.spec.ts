/**
 * Wave 24 / w24-dir-backend · C6 目录级本地授权：票据 scope 单测（第 2 级：内存替身）。
 *
 * 覆盖：旧两参 create（无 body）缺省 scope='file'；显式 'directory' 落库；
 * 非法 scope 在开事务前按既有 VALIDATION_FAILED_NO_DETAIL（400）拒绝、不静默折回 file。
 * 事务/锁/审计路径沿用既有实现，本文件只替换仓储与授权判定。
 */
import type { DataSource } from "typeorm";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { RefreshToken } from "../../auth/entities/refresh-token.entity";
import { User } from "../../users/entities/user.entity";
import { EmployeeLocalFileAccess } from "./employee-local-file-access.entity";
import { authorizeLocalFileSession } from "./employee-local-file-access-policy";
import { EmployeeLocalFileAccessService } from "./employee-local-file-access.service";

jest.mock("./employee-local-file-access-policy", () => ({
  LOCAL_FILE_CAPABILITY: "local.file.read",
  LOCAL_FILE_READ_LOCK: { mode: "pessimistic_read", onLocked: "nowait" },
  authorizeLocalFileSession: jest.fn(),
}));

const authorize = authorizeLocalFileSession as jest.MockedFunction<
  typeof authorizeLocalFileSession
>;

const NOW = new Date("2026-12-25T10:00:00.000Z");
const SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";
const USER = {
  id: 42,
  sid: "11111111-1111-4111-8111-111111111111",
  sessionVersion: 3,
} as unknown as AuthUser;

function setup() {
  const ticketRepo = {
    create: jest.fn((value: Record<string, unknown>) => value),
    save: jest.fn(async (value: Record<string, unknown>) => ({
      ...value,
      id: "ticket-1",
    })),
  };
  const manager = {
    query: jest.fn().mockResolvedValue([{ now: NOW }]),
    getRepository: jest.fn((entity: unknown) => {
      if (entity === User) {
        return {
          findOne: jest
            .fn()
            .mockResolvedValue({ id: USER.id, sessionVersion: 3 }),
        };
      }
      if (entity === RefreshToken) {
        return {
          findOne: jest.fn().mockResolvedValue({
            id: 7,
            expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
          }),
        };
      }
      if (entity === EmployeeLocalFileAccess) return ticketRepo;
      throw new Error("unexpected repository in local-file-access create");
    }),
  };
  const transaction = jest.fn(
    async (fn: (entityManager: typeof manager) => Promise<unknown>) =>
      fn(manager),
  );
  const service = new EmployeeLocalFileAccessService({
    transaction,
  } as unknown as DataSource);
  authorize.mockResolvedValue({
    employeeId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    employeeName: "员工",
    threadId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    grantId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    personaPrompt: null,
    grantExpiry: new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
  });
  return { service, ticketRepo, transaction };
}

describe("EmployeeLocalFileAccessService.create scope", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("旧两参调用（无 body）仍工作，缺省 scope 落 file", async () => {
    const { service, ticketRepo, transaction } = setup();
    await expect(service.create(SESSION_ID, USER)).resolves.toEqual({
      requestId: "ticket-1",
      expiresAt: new Date(NOW.getTime() + 5 * 60 * 1000).toISOString(),
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(ticketRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ state: "created", scope: "file" }),
    );
    expect(ticketRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "file" }),
    );
  });

  it("显式 scope='directory' 落库", async () => {
    const { service, ticketRepo } = setup();
    await service.create(SESSION_ID, USER, "directory");
    expect(ticketRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "directory" }),
    );
    expect(ticketRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "directory" }),
    );
  });

  it("非法 scope 在开事务前被拒（400 VALIDATION_FAILED_NO_DETAIL，不折回 file）", async () => {
    const { service, ticketRepo, transaction } = setup();
    const error = await service
      .create(SESSION_ID, USER, "folder" as never)
      .catch((err: unknown) => err);
    expect(error).toMatchObject({
      errorCode: "VALIDATION_FAILED_NO_DETAIL",
    });
    expect((error as { getStatus: () => number }).getStatus()).toBe(400);
    expect(transaction).not.toHaveBeenCalled();
    expect(ticketRepo.create).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });
});
