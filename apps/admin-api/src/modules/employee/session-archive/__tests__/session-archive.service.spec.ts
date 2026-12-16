import { randomUUID } from "node:crypto";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { validate } from "class-validator";
import { QueryFailedError } from "typeorm";

import { ErrorCode } from "../../../../common/errors/error-codes";
import { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentSession } from "../../../agent/entities/agent-session.entity";
import { AgentThread } from "../../entities/agent-thread.entity";
import { Employee } from "../../entities/employee.entity";
import { EmployeeSessionArchive } from "../entities/employee-session-archive.entity";
import { CreateEmployeeSessionArchiveDto } from "../dto/session-archive.dto";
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
  findOne: jest.fn(async () => null as EmployeeSessionArchive | null),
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
