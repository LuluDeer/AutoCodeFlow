import { ConfigService } from "@nestjs/config";
import type { ModuleRef } from "@nestjs/core";
import type { DataSource, FindOperator, Repository } from "typeorm";
import { ErrorCode as E } from "../../../common/errors/error-codes";
import type { AuditService } from "../../audit/audit.service";
import type { EmployeeGrant } from "../../employee/entities/employee-grant.entity";
import type { Employee } from "../../employee/entities/employee.entity";
import type { WorkItemService } from "../../employee/objects/work-item.service";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDelegationService } from "../delegation.service";
import { EmployeeDelegation as Row } from "../entities/employee-delegation.entity";
import { EmployeeDelegationEvent as Event } from "../entities/employee-delegation-event.entity";

const user = { id: 7, username: "lee", role: UserRole.USER };
const actor = { ...user, email: "a@x", isActive: true };
const dto = {
  fromEmployeeId: "spoofed",
  toEmployeeId: "B",
  title: " 核对 ",
  handoffNote: "单".repeat(2050),
  dueAt: "2032-01-01T00:00:00.000Z",
};
const invalid = { errorCode: E.DELEGATION_INVALID_STATE };
type Guard = Pick<Row, "id"> &
  Partial<Pick<Row, "status" | "version">> & {
    dispatchStatus?: FindOperator<Row["dispatchStatus"][]>;
  };
type Patch = Partial<Omit<Row, "version">> & { version?: () => string };
type Log = AuditService["log"];

function fixture() {
  const events: Event[] = [];
  const grants = ["A", "B"].map((employeeId) => ({
    employeeId,
    expiryAt: null as Date | null,
  }));
  const account = jest.fn(async () => actor);
  const log = jest.fn<ReturnType<Log>, Parameters<Log>>();
  const create = jest.fn(async () => ({ row: { id: "work" } }));
  const run = { id: "run", nodeRuns: [{ id: "root" }] };
  const startRun = jest.fn(async () => run);
  const graph = { getGraph: async () => ({ version: 2 }), startRun };
  const andWhere = jest.fn().mockReturnThis();
  const chain = jest.fn().mockReturnThis();
  const aggregate = {
    clone: chain,
    select: chain,
    addSelect: chain,
    groupBy: chain,
  };
  const paging = {
    orderBy: chain,
    addOrderBy: chain,
    skip: chain,
    take: chain,
  };
  const qb = {
    andWhere,
    ...aggregate,
    ...paging,
    getManyAndCount: async () => [[], 0],
    getRawMany: async () => [],
  };
  // 每例只有一张委派单，读取返回快照，保留状态和版本的条件写语义。
  const row = new Row();
  const update = jest.fn(async (guard: Guard, { version, ...patch }: Patch) => {
    const { id, status, dispatchStatus } = guard;
    if (
      id !== row.id ||
      (status && status !== row.status) ||
      (guard.version && guard.version !== row.version) ||
      (dispatchStatus && !dispatchStatus.value.includes(row.dispatchStatus))
    )
      return { affected: 0 };
    Object.assign(row, patch);
    if (version) row.version++;
    return { affected: 1 };
  });
  const repo = {
    createQueryBuilder: () => qb,
    update,
    create: (value: Partial<Row>) => Object.assign(new Row(), value),
    save: async (value: Row) => Object.assign(row, value),
    count: async () => 0,
    findOne: async ({ where }: { where: Pick<Row, "id"> }) =>
      where.id === row.id ? { ...row } : null,
  };
  const eventRepo = {
    create: (value: Partial<Event>) => Object.assign(new Event(), value),
    save: async (event: Event) => events.push(event),
    find: async () => events,
  };
  const manager = {
    getRepository: (type: typeof Row | typeof Event) =>
      type === Row ? repo : eventRepo,
  };
  const db = {
    getRepository: () => ({ findOne: account, find: async () => [actor] }),
    transaction: (fn: (m: typeof manager) => Promise<void>) => fn(manager),
  };
  const employees = ["A", "B"].map((id) => ({ id, status: "published" }));
  const findOne = async ({ where }: { where: Pick<Employee, "id"> }) =>
    employees.find((e) => e.id === where.id);
  const staff = { findOne, find: async () => employees };
  const config = { delegation: { defaultGraphId: "graph", backlogLimit: 10 } };
  const svc = new EmployeeDelegationService(
    repo as unknown as Repository<Row>,
    eventRepo as unknown as Repository<Event>,
    staff as unknown as Repository<Employee>,
    { find: async () => grants } as unknown as Repository<EmployeeGrant>,
    { create } as unknown as WorkItemService,
    { log } as unknown as AuditService,
    db as unknown as DataSource,
    new ConfigService(config),
    { get: () => graph } as unknown as ModuleRef,
  );
  const propose = (employeeId = " A ", actorUserId = 7) =>
    svc.proposeAsEmployee(dto, { employeeId, actorUserId });
  const mocks = { create, startRun, update, andWhere, log, account };
  return { svc, propose, grants, row, events, ...mocks };
}

describe("员工委派闭环", () => {
  it("以会话员工发起，重试派发后不重复建工作项或运行，完成时留痕", async () => {
    const { svc, propose, create, startRun, log, row } = fixture();
    const { id, fromEmployeeId, fromUserId } = await propose();
    expect([fromEmployeeId, fromUserId]).toEqual(["A", actor.id]);
    await expect(svc.dispatch(id, actor)).rejects.toMatchObject(invalid);
    startRun.mockRejectedValueOnce(new Error("x".repeat(501)));
    expect(await svc.accept(id, actor)).toMatchObject({
      status: "accepted",
      dispatchStatus: "dispatch_failed",
      dispatchLastError: "x".repeat(499) + "…",
    });
    expect(await svc.dispatch(id, actor)).toMatchObject({
      dispatchStatus: "dispatched",
      orchestrationRunId: "run",
      nodeRunId: "root",
      dispatchLastError: null,
    });
    await svc.dispatch(id, actor);
    expect(create).toHaveBeenCalledTimes(1);
    expect(startRun).toHaveBeenCalledTimes(2);
    expect(startRun).toHaveBeenLastCalledWith("graph", {
      graphVersion: 2,
      rootWorkItemId: "work",
      idempotencyKey: `delegation:${id}`,
      contextSnapshot: expect.objectContaining({
        chainRootId: id,
        handoffNote: "单".repeat(2047) + "…",
        expectedOutcome: null,
      }),
    });
    const { events } = await svc.complete(id, actor, " 核对完毕 ");
    expect(row).toMatchObject({ status: "completed", version: 3 });
    expect(row.handoffNote).toBe(dto.handoffNote);
    expect(events[2]).toMatchObject({ action: "complete", note: "核对完毕" });
    expect(log.mock.calls[log.mock.calls.length - 1][0]).toMatchObject({
      action: "employee-delegation.complete",
      resourceId: id,
      detail: { note: "核对完毕" },
    });
    const repeat = svc.complete(id, actor, undefined);
    await expect(repeat).rejects.toMatchObject(invalid);
  });

  it("主体缺失、账号异常或授权到期均不写入委派和事件", async () => {
    const { propose, account, grants, row, events, log } = fixture();
    const denied = { errorCode: E.INVALID_CREDENTIALS };
    await expect(propose(" ")).rejects.toMatchObject({
      errorCode: E.VALIDATION_FAILED,
    });
    await expect(propose("A", 0)).rejects.toMatchObject(denied);
    expect(account).not.toHaveBeenCalled();
    account.mockResolvedValueOnce({ ...actor, isActive: false });
    await expect(propose()).rejects.toMatchObject(denied);
    grants[0].expiryAt = new Date(0);
    await expect(propose()).rejects.toMatchObject({
      errorCode: E.DELEGATION_FORBIDDEN,
    });
    expect(row.id).toBeUndefined();
    expect(events).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
  });

  it("发起人失去授权不能完成；恢复授权后 CAS 失败不留成功事件", async () => {
    const { svc, propose, grants, update, events, log } = fixture();
    const { id } = await propose();
    await svc.accept(id, actor);
    grants.length = 0;
    const complete = () => svc.complete(id, actor, undefined);
    await expect(complete()).rejects.toMatchObject({
      errorCode: E.DELEGATION_FORBIDDEN,
    });
    grants.push({ employeeId: "B", expiryAt: null });
    update.mockResolvedValueOnce({ affected: 0 });
    await expect(complete()).rejects.toMatchObject(invalid);
    expect(update).toHaveBeenLastCalledWith(
      { id, status: "accepted", version: 2 },
      expect.objectContaining({ status: "completed" }),
    );
    expect(events).toHaveLength(2);
    expect(log).toHaveBeenCalledTimes(3);
  });

  it("收件箱排除过期授权，发件箱在授权清空后仅保留本人发起的委派", async () => {
    const { svc, grants, andWhere } = fixture();
    grants[0].expiryAt = new Date(0);
    const page = { page: 1, pageSize: 20 };
    const filter = { ...page, fromEmployeeId: "A", toEmployeeId: "B" };
    await svc.list({ ...filter, box: "received", status: "accepted" }, actor);
    expect(andWhere).toHaveBeenLastCalledWith(
      "d.toEmployeeId IN (:...granted)",
      { granted: ["B"] },
    );
    grants.length = 0;
    await svc.list({ ...page, box: "sent" }, actor);
    expect(andWhere).toHaveBeenLastCalledWith("d.fromUserId = :userId", {
      userId: actor.id,
    });
  });
});
