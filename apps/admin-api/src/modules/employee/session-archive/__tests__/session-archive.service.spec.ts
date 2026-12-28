import { randomUUID } from "node:crypto";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { RequestMethod } from "@nestjs/common";
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { validate } from "class-validator";
import { QueryFailedError } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentSession } from "../../../agent/entities/agent-session.entity";
import { AgentThread } from "../../entities/agent-thread.entity";
import { Employee } from "../../entities/employee.entity";
import { EmployeeSessionArchive } from "../entities/employee-session-archive.entity";
import {
  CreateEmployeeSessionArchiveDto,
  EmployeeSessionArchiveDto,
} from "../dto/session-archive.dto";
import { SessionArchiveController } from "../session-archive.controller";
import { SessionArchiveService } from "../session-archive.service";

const OWNER: AuthUser = {
  id: 101,
  username: "owner",
  email: "owner@local",
  role: UserRole.USER,
  isActive: true,
};
const OTHER: AuthUser = { ...OWNER, id: 202, username: "other" };
const ADMIN: AuthUser = {
  ...OWNER,
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
};

const THREAD_ID = randomUUID();
const EMPLOYEE_ID = randomUUID();
const SESSION_ID = randomUUID();
const CLONE_ID = randomUUID();
const CREATED_AT = new Date("2026-12-14T02:03:04.000Z");

const THREAD = {
  id: THREAD_ID,
  employeeId: EMPLOYEE_ID,
  cloneId: CLONE_ID,
  userId: OWNER.id,
  sessionId: SESSION_ID,
  status: "closed",
  createdAt: CREATED_AT,
} as unknown as AgentThread;
const EMPLOYEE = { id: EMPLOYEE_ID, name: "财务小美" } as Employee;
const SESSION = { id: SESSION_ID, title: "月度报表核对" } as AgentSession;

const ARCHIVES = {
  create: jest.fn((input: Partial<EmployeeSessionArchive>) => ({
    id: randomUUID(),
    archivedAt: new Date("2026-12-14T03:00:00.000Z"),
    createdAt: new Date("2026-12-14T03:00:00.000Z"),
    ...input,
  })),
  save: jest.fn(async (row: EmployeeSessionArchive) => row),
  findAndCount: jest.fn(
    async () => [[], 0] as [EmployeeSessionArchive[], number],
  ),
  findOne: jest.fn(
    async (_opts?: { where?: { id?: string } }) =>
      null as EmployeeSessionArchive | null,
  ),
  delete: jest.fn(
    async (_criteria?: { id?: string; userId?: number }) =>
      ({ affected: 1 }) as { affected?: number },
  ),
};
const THREADS = { findOne: jest.fn(async () => THREAD as AgentThread | null) };
const EMPLOYEES = { findOne: jest.fn(async () => EMPLOYEE as Employee | null) };
const SESSIONS = {
  findOne: jest.fn(async () => SESSION as AgentSession | null),
};

describe("SessionArchiveService（单测 / 内存替身）", () => {
  let service: SessionArchiveService;

  beforeEach(async () => {
    jest.clearAllMocks();
    THREADS.findOne.mockResolvedValue(THREAD);
    EMPLOYEES.findOne.mockResolvedValue(EMPLOYEE);
    SESSIONS.findOne.mockResolvedValue(SESSION);
    ARCHIVES.save.mockImplementation(
      async (row: EmployeeSessionArchive) => row,
    );
    ARCHIVES.delete.mockResolvedValue({ affected: 1 });

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        SessionArchiveService,
        {
          provide: getRepositoryToken(EmployeeSessionArchive),
          useValue: ARCHIVES,
        },
        { provide: getRepositoryToken(AgentThread), useValue: THREADS },
        { provide: getRepositoryToken(Employee), useValue: EMPLOYEES },
        { provide: getRepositoryToken(AgentSession), useValue: SESSIONS },
      ],
    }).compile();
    service = moduleRef.get(SessionArchiveService);
  });

  it("owner 归档成功：确定性摘要含员工名 / 状态 / 线程创建时间 / 会话标题", async () => {
    const result = await service.create({ threadId: THREAD_ID }, OWNER);

    expect(result.threadId).toBe(THREAD_ID);
    expect(result.employeeId).toBe(EMPLOYEE_ID);
    expect(result.cloneId).toBe(CLONE_ID);
    expect(result.userId).toBe(OWNER.id);
    expect(result.sessionId).toBe(SESSION_ID);
    expect(result.summary).toContain("财务小美");
    expect(result.summary).toContain("closed");
    expect(result.summary).toContain(CREATED_AT.toISOString());
    expect(result.summary).toContain("月度报表核对");
    // 不调 LLM：只查了三个已落库实体，没有任何外部调用。
    expect(SESSIONS.findOne).toHaveBeenCalledTimes(1);
  });

  it("ADMIN 可归档他人线程（跳过 user_id 校验），属主字段仍取线程原值", async () => {
    const result = await service.create({ threadId: THREAD_ID }, ADMIN);
    expect(result.userId).toBe(OWNER.id);
    expect(result.threadId).toBe(THREAD_ID);
  });

  it("他人线程与不存在的线程统一 404（不泄露存在性差异）", async () => {
    await expect(
      service.create({ threadId: THREAD_ID }, OTHER),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
      params: { archiveId: THREAD_ID },
    });
    expect(THREADS.findOne).toHaveBeenCalledTimes(1);

    THREADS.findOne.mockResolvedValueOnce(null);
    await expect(
      service.create({ threadId: THREAD_ID }, OWNER),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
    });
    expect(ARCHIVES.save).not.toHaveBeenCalled();
  });

  it("显式 summary 原样落库（不生成确定性摘要）", async () => {
    const explicit = "人工复核摘要：已与财务确认";
    const result = await service.create(
      { threadId: THREAD_ID, summary: explicit },
      OWNER,
    );
    expect(result.summary).toBe(explicit);
    expect(SESSIONS.findOne).not.toHaveBeenCalled();
  });

  it("同一线程重复归档：23505 → 409 EMPLOYEE_SESSION_ALREADY_ARCHIVED", async () => {
    ARCHIVES.save.mockRejectedValueOnce(
      new QueryFailedError("INSERT", [], { code: "23505" } as any),
    );
    await expect(
      service.create({ threadId: THREAD_ID }, OWNER),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_SESSION_ALREADY_ARCHIVED,
      params: { threadId: THREAD_ID },
    });
  });

  it("非 23505 的数据库错误原样抛出（不误翻译成业务冲突）", async () => {
    const boom = new QueryFailedError("INSERT", [], { code: "23514" } as any);
    ARCHIVES.save.mockRejectedValueOnce(boom);
    await expect(service.create({ threadId: THREAD_ID }, OWNER)).rejects.toBe(
      boom,
    );
  });

  it("无 sessionId 的线程不可归档（session_id NOT NULL）", async () => {
    THREADS.findOne.mockResolvedValueOnce({ ...THREAD, sessionId: null });
    await expect(
      service.create({ threadId: THREAD_ID }, OWNER),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
    });
  });

  it("列表：普通用户恒按自己的 userId 过滤，排序稳定为 createdAt/id DESC", async () => {
    await service.list({ page: 2, pageSize: 5 }, OWNER);
    expect(ARCHIVES.findAndCount).toHaveBeenCalledWith({
      where: { userId: OWNER.id },
      order: { createdAt: "DESC", id: "DESC" },
      skip: 5,
      take: 5,
    });
  });

  it("列表：ADMIN 可全量，employeeId 过滤与分页参数透传", async () => {
    ARCHIVES.findAndCount.mockResolvedValueOnce([[], 0]);
    await service.list(
      { page: 1, pageSize: 10, employeeId: EMPLOYEE_ID },
      ADMIN,
    );
    expect(ARCHIVES.findAndCount).toHaveBeenCalledWith({
      where: { employeeId: EMPLOYEE_ID },
      order: { createdAt: "DESC", id: "DESC" },
      skip: 0,
      take: 10,
    });
  });

  it("详情：owner / ADMIN 可读，他人 404", async () => {
    const row = {
      id: randomUUID(),
      employeeId: EMPLOYEE_ID,
      cloneId: CLONE_ID,
      userId: OWNER.id,
      sessionId: SESSION_ID,
      threadId: THREAD_ID,
      summary: "x",
      archivedAt: new Date(),
      createdAt: new Date(),
    } as EmployeeSessionArchive;
    ARCHIVES.findOne.mockResolvedValueOnce(row);
    expect((await service.findOne(row.id, OWNER)).id).toBe(row.id);

    ARCHIVES.findOne.mockResolvedValueOnce(null);
    await expect(service.findOne(row.id, OWNER)).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
    });
    expect(ARCHIVES.findOne).toHaveBeenCalledTimes(2);

    ARCHIVES.findOne.mockResolvedValueOnce(row);
    expect((await service.findOne(row.id, ADMIN)).id).toBe(row.id);

    ARCHIVES.findOne.mockResolvedValueOnce(row);
    await expect(service.findOne(row.id, OTHER)).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
    });
  });

  describe("remove（取消归档：删除归档记录，线程回到未归档）", () => {
    function archiveRow(overrides: Partial<EmployeeSessionArchive> = {}) {
      return {
        id: randomUUID(),
        employeeId: EMPLOYEE_ID,
        cloneId: CLONE_ID,
        userId: OWNER.id,
        sessionId: SESSION_ID,
        threadId: THREAD_ID,
        summary: "人工复核摘要：已与财务确认",
        archivedAt: new Date("2026-12-14T03:00:00.000Z"),
        createdAt: new Date("2026-12-14T03:00:00.000Z"),
        ...overrides,
      } as EmployeeSessionArchive;
    }

    it("本人删除成功：按 id + userId 条件删除，返回被删 DTO（快照）", async () => {
      const row = archiveRow();
      ARCHIVES.findOne.mockResolvedValueOnce(row);

      const deleted = await service.remove(row.id, OWNER);

      expect(ARCHIVES.findOne).toHaveBeenCalledWith({ where: { id: row.id } });
      expect(ARCHIVES.delete).toHaveBeenCalledTimes(1);
      expect(ARCHIVES.delete).toHaveBeenCalledWith({
        id: row.id,
        userId: OWNER.id,
      });
      expect(deleted).toEqual({
        id: row.id,
        employeeId: EMPLOYEE_ID,
        cloneId: CLONE_ID,
        userId: OWNER.id,
        sessionId: SESSION_ID,
        threadId: THREAD_ID,
        summary: row.summary,
        archivedAt: "2026-12-14T03:00:00.000Z",
        createdAt: "2026-12-14T03:00:00.000Z",
      });
      expect(THREADS.findOne).not.toHaveBeenCalled();
      expect(ARCHIVES.save).not.toHaveBeenCalled();
    });

    it("他人删除 404（与不存在同形同码同参数），且不发 delete", async () => {
      const row = archiveRow();
      ARCHIVES.findOne.mockResolvedValueOnce(row);
      const otherErr = await service.remove(row.id, OTHER).catch((e) => e);
      expect(otherErr).toMatchObject({
        errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
        params: { archiveId: row.id },
      });
      expect(otherErr.getStatus()).toBe(404);

      ARCHIVES.findOne.mockResolvedValueOnce(null);
      const missingErr = await service.remove(row.id, OWNER).catch((e) => e);
      expect(missingErr).toMatchObject({
        errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
        params: { archiveId: row.id },
      });
      expect(missingErr.getStatus()).toBe(404);
      // 同形：errorCode / status / params 完全一致（仅 message 内 archiveId 相同，也一致）
      expect(otherErr.message).toBe(missingErr.message);
      expect(ARCHIVES.delete).not.toHaveBeenCalled();
    });

    it("ADMIN 可删除他人归档（越过 userId 约束，delete 条件不带 userId）", async () => {
      const row = archiveRow({ userId: OTHER.id });
      ARCHIVES.findOne.mockResolvedValueOnce(row);

      const deleted = await service.remove(row.id, ADMIN);

      expect(deleted.id).toBe(row.id);
      expect(deleted.userId).toBe(OTHER.id);
      expect(ARCHIVES.delete).toHaveBeenCalledWith({ id: row.id });
    });

    it("重复删除 404：第二次 findOne 已为 null → 同形 404，不再 delete", async () => {
      const row = archiveRow();
      ARCHIVES.findOne.mockResolvedValueOnce(row);
      await expect(service.remove(row.id, OWNER)).resolves.toMatchObject({
        id: row.id,
      });
      expect(ARCHIVES.delete).toHaveBeenCalledTimes(1);

      ARCHIVES.findOne.mockResolvedValueOnce(null);
      await expect(service.remove(row.id, OWNER)).rejects.toMatchObject({
        errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
        params: { archiveId: row.id },
      });
      expect(ARCHIVES.delete).toHaveBeenCalledTimes(1);
    });

    it("并发窗口：findOne 命中但条件 delete affected=0 → 同形 404", async () => {
      const row = archiveRow();
      ARCHIVES.findOne.mockResolvedValueOnce(row);
      ARCHIVES.delete.mockResolvedValueOnce({ affected: 0 });

      await expect(service.remove(row.id, OWNER)).rejects.toMatchObject({
        errorCode: ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND,
        params: { archiveId: row.id },
      });
    });

    it("删除后可重新归档同一线程：删除释放唯一约束，create 再次成功且新行 id 不同", async () => {
      // 内存替身：以 Map 模拟 employee_session_archive（threadId 唯一）。
      const table = new Map<string, EmployeeSessionArchive>();
      const byThread = new Map<string, string>();
      ARCHIVES.save.mockImplementation(async (row: EmployeeSessionArchive) => {
        if (byThread.has(row.threadId)) {
          throw new QueryFailedError("INSERT", [], { code: "23505" } as any);
        }
        table.set(row.id, row);
        byThread.set(row.threadId, row.id);
        return row;
      });
      ARCHIVES.findOne.mockImplementation(
        async (opts?: { where?: { id?: string } }) =>
          table.get(opts?.where?.id ?? "") ?? null,
      );
      ARCHIVES.delete.mockImplementation(
        async (criteria: { id?: string; userId?: number }) => {
          const target = table.get(criteria.id ?? "");
          if (
            !target ||
            (criteria.userId !== undefined && target.userId !== criteria.userId)
          ) {
            return { affected: 0 };
          }
          table.delete(target.id);
          byThread.delete(target.threadId);
          return { affected: 1 };
        },
      );

      const first = await service.create({ threadId: THREAD_ID }, OWNER);
      await expect(
        service.create({ threadId: THREAD_ID }, OWNER),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.EMPLOYEE_SESSION_ALREADY_ARCHIVED,
      });

      const removed = await service.remove(first.id, OWNER);
      expect(removed.id).toBe(first.id);
      expect(table.size).toBe(0);
      expect(byThread.has(THREAD_ID)).toBe(false);

      const second = await service.create(
        { threadId: THREAD_ID, summary: "重新归档" },
        OWNER,
      );
      expect(second.id).not.toBe(first.id);
      expect(second.threadId).toBe(THREAD_ID);
      expect(second.summary).toBe("重新归档");
      expect(table.size).toBe(1);
      expect(byThread.get(THREAD_ID)).toBe(second.id);
    });
  });

  it("Controller：DELETE :id、HTTP 200、沿用类级 ADMIN/USER、Swagger 摘要与 DTO 响应", () => {
    const handler = SessionArchiveController.prototype.remove;
    expect(Reflect.getMetadata(PATH_METADATA, SessionArchiveController)).toBe(
      "employee-session-archives",
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(":id");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.DELETE,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, SessionArchiveController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    const operation = Reflect.getMetadata("swagger/apiOperation", handler);
    expect(operation.summary).toBe(
      "取消归档（删除归档记录，线程恢复为未归档）",
    );
    const responses = Reflect.getMetadata("swagger/apiResponse", handler);
    expect(responses["200"]).toEqual(
      expect.objectContaining({ type: EmployeeSessionArchiveDto }),
    );
  });

  it("Controller.remove 直接委托 service.remove(id, user)", async () => {
    const dto = { id: randomUUID() } as EmployeeSessionArchiveDto;
    const serviceMock = {
      remove: jest.fn(async () => dto),
    } as unknown as SessionArchiveService;
    const controller = new SessionArchiveController(serviceMock);
    const user = OWNER;
    await expect(controller.remove(dto.id, user)).resolves.toBe(dto);
    expect((serviceMock.remove as unknown as jest.Mock).mock.calls[0]).toEqual([
      dto.id,
      user,
    ]);
  });

  it("DTO：summary 上限 4000、threadId 必须是 UUID 形状", async () => {
    const long = Object.assign(new CreateEmployeeSessionArchiveDto(), {
      threadId: THREAD_ID,
      summary: "x".repeat(4001),
    });
    expect((await validate(long)).some((e) => e.property === "summary")).toBe(
      true,
    );

    const badId = Object.assign(new CreateEmployeeSessionArchiveDto(), {
      threadId: "not-a-uuid",
    });
    expect((await validate(badId)).some((e) => e.property === "threadId")).toBe(
      true,
    );

    const ok = Object.assign(new CreateEmployeeSessionArchiveDto(), {
      threadId: randomUUID(),
      summary: "x".repeat(4000),
    });
    expect(await validate(ok)).toEqual([]);
  });
});
