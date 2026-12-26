/**
 * Wave 24 / w24-dir-backend · C6 目录级本地授权：票据 scope 单测（第 2 级：内存替身）。
 *
 * 覆盖：旧两参 create（无 body）缺省 scope='file'；显式 'directory' 落库；
 * 非法 scope 在开事务前按既有 VALIDATION_FAILED_NO_DETAIL（400）拒绝、不静默折回 file。
 * 事务/锁/审计路径沿用既有实现，本文件只替换仓储与授权判定。
 */
import { QueryFailedError, type DataSource } from "typeorm";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { RefreshToken } from "../../auth/entities/refresh-token.entity";
import { Node } from "../../node/entities/node.entity";
import { hashMachineToken } from "../../node/node.service";
import { User } from "../../users/entities/user.entity";
import { AuditAction } from "../entities/audit-action.entity";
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
const USER = Object.assign(new User(), {
  id: 42,
  sid: "11111111-1111-4111-8111-111111111111",
  sessionVersion: 3,
}) satisfies AuthUser;

const TOKEN = "test-device";
const args = ["ticket-1", USER, "node", TOKEN] as const;
const denied = { errorCode: "EMPLOYEE_LOCAL_FILE_DENIED" };
const conflict = { errorCode: "EMPLOYEE_LOCAL_FILE_STATE_CONFLICT" };

function setup() {
  const ticket = new EmployeeLocalFileAccess();
  const ticketRepo = {
    create: jest.fn((value: Partial<EmployeeLocalFileAccess>) => value),
    save: jest.fn(async (value: Partial<EmployeeLocalFileAccess>) =>
      Object.assign(ticket, value, { id: args[0] }),
    ),
    findOne: jest.fn(async () => ticket),
    update: jest.fn(
      async (
        where: Pick<EmployeeLocalFileAccess, "id" | "state">,
        patch: Partial<EmployeeLocalFileAccess>,
      ) => {
        if (where.id !== ticket.id || where.state !== ticket.state)
          return { affected: 0 };
        Object.assign(ticket, patch);
        return { affected: 1 };
      },
    ),
  };
  const node: Partial<Node> = {
    id: args[2],
    machineTokenHash: hashMachineToken(TOKEN),
  };
  const builder = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    setOnLocked: jest.fn().mockReturnThis(),
    getOne: jest.fn(async (): Promise<Partial<Node> | null> => node),
  };
  const insert = jest.fn<Promise<void>, [Partial<AuditAction>]>();
  const query = jest
    .fn<Promise<Partial<AuditAction>[]>, [string, unknown[]]>()
    .mockResolvedValue([]);
  const login = jest.fn(async (): Promise<Partial<RefreshToken> | null> => ({
    id: 7,
    expiresAt: new Date(NOW.getTime() + 3600000),
  }));
  const manager = {
    query: jest.fn().mockResolvedValue([{ now: NOW }]),
    getRepository: jest.fn((entity: unknown) => {
      if (entity === Node) return { createQueryBuilder: () => builder };
      if (entity === AuditAction) return { insert };
      if (entity === User) {
        return {
          findOne: jest
            .fn()
            .mockResolvedValue({ id: USER.id, sessionVersion: 3 }),
        };
      }
      if (entity === RefreshToken) return { findOne: login };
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
    query,
    getRepository: manager.getRepository,
  } as unknown as DataSource);
  authorize.mockResolvedValue({
    employeeId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    employeeName: "员工",
    threadId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    grantId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    personaPrompt: null,
    grantExpiry: new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
  });
  const db = { transaction, ticketRepo, ticket, insert, query, builder, login };
  return { service, ...db };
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

describe("EmployeeLocalFileAccessService 票据生命周期", () => {
  async function created() {
    const f = setup();
    await f.service.create(SESSION_ID, USER);
    return f;
  }

  it("会话版本变更后不再绑定旧票据", async () => {
    const { service, ticket, ticketRepo } = await created();
    ticket.sessionVersion--;
    await expect(service.bind(...args)).rejects.toMatchObject(denied);
    expect(ticketRepo.update).not.toHaveBeenCalled();
  });

  it.each(["approve", "deny"] as const)(
    "绑定后 %s，只有批准可消费一次",
    async (decision) => {
      const { service, ticket, insert, ticketRepo, query, builder } =
        await created();
      const session = { sessionId: SESSION_ID, employeeName: "员工" };
      await expect(service.bind(...args)).resolves.toEqual(session);
      expect(builder.where).toHaveBeenCalledWith(expect.any(String), {
        nodeId: args[2],
        userId: USER.id,
        profile: "personal",
        status: "online",
      });
      expect(ticket).toMatchObject({
        state: "bound",
        consoleSid: USER.sid,
        nodeId: args[2],
        nodeTokenHash: hashMachineToken(TOKEN),
      });
      const approved = decision === "approve";
      const state = approved ? "approved" : "denied";
      const result = await service.decide(...args, decision);
      expect(result).toEqual({ state });
      expect(ticket.state).toBe(state);
      const { employeeId, threadId, nodeId } = ticket;
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId,
          threadId,
          nodeId,
          principalId: "user:42",
          capabilityId: "local.file.read",
          decision: approved ? "allow" : "deny",
          reasonCode: approved ? "LOCAL_FILE_APPROVED" : "LOCAL_FILE_DENIED",
        }),
      );
      if (approved) {
        await expect(service.consumeForUse(...args)).resolves.toEqual({
          employeeId,
          threadId,
          ...session,
          personaPrompt: null,
        });
        expect(ticket.state).toBe("consumed");
      }
      await expect(service.consumeForUse(...args)).rejects.toMatchObject(
        conflict,
      );
      expect(ticketRepo.update).toHaveBeenCalledTimes(approved ? 3 : 2);
      expect(insert).toHaveBeenCalledTimes(1);
      expect(query).not.toHaveBeenCalled();
    },
  );

  it("仅确认归属不匹配时追加拒绝审计，不推进票据", async () => {
    const { service, ticket, insert, query, builder } = await created();
    builder.getOne.mockResolvedValue(null);
    await expect(service.bind(...args)).rejects.toMatchObject(denied);
    expect(insert).not.toHaveBeenCalled();
    const { employeeId, threadId } = ticket;
    const row = { nodeId: args[2], employeeId, threadId };
    query.mockResolvedValue([row]);
    await expect(service.bind(...args)).rejects.toMatchObject(denied);
    expect(query.mock.calls[1][1]).toEqual([ticket.id, USER.id, row.nodeId]);
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        ...row,
        decision: "deny",
        reasonCode: "NODE_OWNER_MISMATCH",
      }),
    );
    expect(ticket.state).toBe("created");
  });

  it("数据库时间到期或条件更新未命中，不写审批审计", async () => {
    const { service, ticket, insert, ticketRepo } = await created();
    await service.bind(...args);
    const approve = () => service.decide(...args, "approve");
    ticketRepo.update.mockResolvedValueOnce({ affected: 0 });
    await expect(approve()).rejects.toMatchObject(conflict);
    ticket.expiresAt = NOW;
    await expect(approve()).rejects.toMatchObject(conflict);
    expect(ticketRepo.update).toHaveBeenCalledTimes(2);
    expect(insert).not.toHaveBeenCalled();
  });

  it.each([null, { expiresAt: NOW }])(
    "登录已失效或到期时拒绝签发：%j",
    async (row) => {
      const { service, login, ticketRepo } = setup();
      login.mockResolvedValueOnce(row);
      const result = service.create(SESSION_ID, USER);
      await expect(result).rejects.toMatchObject(denied);
      expect(ticketRepo.save).not.toHaveBeenCalled();
    },
  );

  it("只把锁竞争翻译成状态冲突，其余数据库错误原样传播", async () => {
    const { service, transaction } = setup();
    const failure = (code: string) =>
      new QueryFailedError("SELECT", [], Object.assign(new Error(), { code }));
    const other = failure("08006");
    transaction
      .mockRejectedValueOnce(failure("55P03"))
      .mockRejectedValueOnce(other);
    await expect(service.create(SESSION_ID, USER)).rejects.toMatchObject(
      conflict,
    );
    await expect(service.create(SESSION_ID, USER)).rejects.toBe(other);
  });
});
