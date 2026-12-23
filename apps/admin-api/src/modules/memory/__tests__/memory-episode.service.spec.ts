/**
 * R40-S3 · 私人记忆编辑 + 情景记忆幂等沉淀 + 经验条目授权/检索（第 2 级：内存替身）。
 *
 * 覆盖面：
 * ① updatePrivate：0 行（不存在 / 别人的 / 非 private）统一 404；成功路径返回行并落审计；
 *    空 patch → 400 零查库；WHERE 谓词必须同时含 id + owner_user_id + scope='private'。
 * ② recordWorkItemEpisode：非终态不落库；已有 episode 幂等跳过；工作项已清理不落库；
 *    DB 异常 fail-open 不向上抛；成功 INSERT 列形态与 outcome 映射。
 * ③ 经验条目：无 active grant → 403；ADMIN 检索 q 转义 + 分页边界；沉淀成功 INSERT 形态。
 */
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuditService } from "../../audit/audit.service";
import { MemoryEpisodeService } from "../episode.service";
import { MemoryService } from "../memory.service";

const EMP = "11111111-1111-4111-8111-111111111111";
const OWNER = 7;
const OTHER = 8;
const MEM = "22222222-2222-4222-8222-222222222222";
const WORK_ITEM = "33333333-3333-4333-8333-333333333333";

function makeMemoryService(withAudit = true) {
  const query = jest.fn();
  const repo = { manager: { query } } as never;
  const auditLog = jest.fn().mockResolvedValue(undefined);
  const audit = (withAudit
    ? { log: auditLog }
    : null) as unknown as AuditService | null;
  return { service: new MemoryService(repo, audit), query, auditLog };
}

function makeEpisodeService() {
  const query = jest.fn();
  const repo = { manager: { query } } as never;
  const auditLog = jest.fn().mockResolvedValue(undefined);
  const audit = { log: auditLog } as unknown as AuditService;
  return { service: new MemoryEpisodeService(repo, audit), query, auditLog };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: ErrorCode,
  status: number,
): Promise<AppError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  // AppError 构造器会把原型挂到对应 Nest 内置异常上（保住既有 instanceof
  // 断言），故这里不断言 `instanceof AppError`，只断言稳定业务码 + HTTP 状态。
  expect(caught).toBeInstanceOf(Error);
  const appError = caught as AppError;
  expect(appError.errorCode).toBe(code);
  expect(appError.getStatus()).toBe(status);
  return appError;
}

describe("MemoryService · updatePrivate（R40-S3）", () => {
  it("0 行：不存在 / 别人的 / 非 private 统一 404，不落审计", async () => {
    const { service, query, auditLog } = makeMemoryService();
    query.mockResolvedValueOnce([]);

    await expectAppError(
      service.updatePrivate(MEM, OWNER, { content: "新内容" }),
      ErrorCode.MEMORY_EPISODE_NOT_FOUND,
      404,
    );
    expect(query).toHaveBeenCalledTimes(1);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toMatch(
      /WHERE "id" = \$1 AND "owner_user_id" = \$2 AND "scope" = 'private'/,
    );
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("成功：返回更新行，审计 action=employee.memory.update，tags 归一化进 INSERT/UPDATE", async () => {
    const { service, query, auditLog } = makeMemoryService();
    query.mockResolvedValueOnce([
      {
        id: MEM,
        employeeId: EMP,
        scope: "private",
        content: "新内容",
        sensitivity: "internal",
        tags: "a, b",
        kind: "fact",
        outcome: null,
        createdAt: new Date("2026-12-24"),
        updatedAt: new Date("2026-12-24"),
      },
    ]);

    const row = await service.updatePrivate(
      MEM,
      OWNER,
      { content: "  新内容  ", tags: " a , b " },
      { id: OWNER },
    );

    expect(row.id).toBe(MEM);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('"content" = $3');
    expect(sql).toContain('"tags" = $4');
    expect(query.mock.calls[0][1]).toEqual([MEM, OWNER, "新内容", "a,b"]);
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog.mock.calls[0][0]).toMatchObject({
      action: "employee.memory.update",
      resourceId: EMP,
    });
  });

  it("空 patch：400 VALIDATION_FAILED，零查库", async () => {
    const { service, query } = makeMemoryService();
    await expectAppError(
      service.updatePrivate(MEM, OWNER, {}),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(query).not.toHaveBeenCalled();
  });
});

describe("MemoryEpisodeService · 终态情景记忆幂等沉淀", () => {
  it("非终态（running/assigned 等）不落任何库", async () => {
    const { service, query } = makeEpisodeService();
    await service.recordWorkItemEpisode({
      workItemId: WORK_ITEM,
      employeeId: EMP,
      state: "running",
      occurredAt: new Date().toISOString(),
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("已有 episode：幂等跳过，不再 INSERT", async () => {
    const { service, query } = makeEpisodeService();
    query.mockResolvedValueOnce([{ 1: 1 }]); // 去重命中

    await service.recordWorkItemEpisode({
      workItemId: WORK_ITEM,
      employeeId: EMP,
      state: "done",
      occurredAt: new Date().toISOString(),
    });

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(
      /kind" = 'episode' AND "source_type" = 'work_item'/,
    );
  });

  it("工作项已被级联清理：不补记", async () => {
    const { service, query } = makeEpisodeService();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await service.recordWorkItemEpisode({
      workItemId: WORK_ITEM,
      employeeId: EMP,
      state: "failed",
      occurredAt: new Date().toISOString(),
    });

    expect(query).toHaveBeenCalledTimes(2); // 去重 + 工作项查询，无 INSERT
  });

  it("DB 抛异常：fail-open，不向上抛出", async () => {
    const { service, query } = makeEpisodeService();
    query.mockRejectedValue(new Error("boom"));

    await expect(
      service.recordWorkItemEpisode({
        workItemId: WORK_ITEM,
        employeeId: EMP,
        state: "done",
        occurredAt: new Date().toISOString(),
      }),
    ).resolves.toBeUndefined();
  });

  it("成功：done→succeeded，INSERT 列形态固定 scope='task'、kind='episode'", async () => {
    const { service, query, auditLog } = makeEpisodeService();
    query
      .mockResolvedValueOnce([]) // 无已有 episode
      .mockResolvedValueOnce([
        { id: WORK_ITEM, employeeId: EMP, name: "客户 A 续约" },
      ])
      .mockResolvedValueOnce([
        {
          id: "ep-1",
          employeeId: EMP,
          content: "【工作项】客户 A 续约（done）",
          outcome: "succeeded",
          tags: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

    await service.recordWorkItemEpisode({
      workItemId: WORK_ITEM,
      employeeId: EMP,
      state: "done",
      occurredAt: new Date().toISOString(),
    });

    const insert = query.mock.calls[2];
    expect(insert[0]).toMatch(/'episode'/);
    expect(insert[1]).toEqual([
      EMP,
      "【工作项】客户 A 续约（done）",
      "succeeded",
      WORK_ITEM,
    ]);
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog.mock.calls[0][0].action).toBe("employee.memory.episode");
  });
});

describe("MemoryEpisodeService · 经验条目", () => {
  it("无 active grant（非 ADMIN）：403 MEMORY_EXPERIENCE_FORBIDDEN，不查记忆表", async () => {
    const { service, query } = makeEpisodeService();
    query.mockResolvedValueOnce([]);

    await expectAppError(
      service.listExperiences(EMP, OTHER, false, {}, 1, 20),
      ErrorCode.MEMORY_EXPERIENCE_FORBIDDEN,
      403,
    );
    expect(query).toHaveBeenCalledTimes(1); // 仅 grant 查询
  });

  it("ADMIN 检索：q 的 % _ \\ 转义，page/pageSize 钳制后进 LIMIT/OFFSET", async () => {
    const { service, query } = makeEpisodeService();
    query
      .mockResolvedValueOnce([
        {
          id: "ex-1",
          employeeId: EMP,
          content: "x",
          outcome: null,
          tags: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ])
      .mockResolvedValueOnce([{ total: 1 }]);

    const page = await service.listExperiences(
      EMP,
      OWNER,
      true,
      { q: "  50%_a\\b  " },
      3,
      500,
    );

    expect(query).toHaveBeenCalledTimes(2);
    // ADMIN 跳过 grant 查询：calls[0] = 列表查询，calls[1] = count 查询。
    const listParams = query.mock.calls[0][1];
    expect(listParams).toEqual([EMP, "50\\%\\_a\\\\b", 100, 200]);
    expect(page.pageSize).toBe(100);
    expect(page.total).toBe(1);
  });

  it("沉淀经验：无 grant → 403；成功 INSERT scope='role'、kind='experience'", async () => {
    const { service, query } = makeEpisodeService();
    // 先查 employee 存在，再查 grant：grant 为空 → 403。
    query
      .mockResolvedValueOnce([{ id: EMP }]) // employee 存在
      .mockResolvedValueOnce([]); // 无 grant

    await expectAppError(
      service.createExperience(
        { employeeId: EMP, content: "x" },
        { id: OTHER, role: "user" },
      ),
      ErrorCode.MEMORY_EXPERIENCE_FORBIDDEN,
      403,
    );

    query.mockReset();
    query
      .mockResolvedValueOnce([{ id: EMP }]) // employee 存在
      .mockResolvedValueOnce([{ 1: 1 }]) // grant
      .mockResolvedValueOnce([
        {
          id: "ex-2",
          employeeId: EMP,
          content: "教训",
          outcome: "failed",
          tags: "续约",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

    const row = await service.createExperience(
      { employeeId: EMP, content: "  教训  ", tags: "续约", outcome: "failed" },
      { id: OWNER, role: "user" },
    );
    expect(row.id).toBe("ex-2");
    const insert = query.mock.calls[2];
    expect(insert[0]).toMatch(/'experience'/);
    expect(insert[1]).toEqual([EMP, "教训", "failed", "续约"]);
  });
});
