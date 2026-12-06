import { ExecutionRead } from "../execution-read.collaborator";

/**
 * PAGINATION-BOUNDS 反证（**内存替身级别**）：`ExecutionRead` 的 OFFSET 分支
 * 此前直接用 `p.page / p.pageSize`。HTTP 入口有 DTO 的 @Min/@Max，但 agent
 * 工具 `list_executions` 直调 service（不经 ValidationPipe），page=0/-5/NaN
 * 会让 `skip=(page-1)*pageSize` 为负或 NaN。本 spec 只钉钳制语义，不代表
 * 真实 PG 持久化 / Nest DI 集成。
 *
 * 独立成文件而不是塞进 `execution-read.collaborator.spec.ts`：后者已接近
 * `check-size-caps` 的 900 非注释行上限，新增用例会破顶（基线不可新增条目）。
 */
function makeQb() {
  const qb: Record<string, jest.Mock> = {
    select: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  return qb;
}

function makeRead() {
  const qb = makeQb();
  const execRepo = {
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
    createQueryBuilder: jest.fn(() => qb),
    // 列投影按实体元数据运行时派生（同 execution-read.collaborator.spec 的替身）。
    metadata: { columns: [{ propertyName: "id" }, { propertyName: "status" }] },
  };
  const taskRepo = { find: jest.fn().mockResolvedValue([]) };
  const read = new ExecutionRead({
    execRepo,
    taskRepo,
    reportRepo: null,
  } as never);
  return { read, qb, execRepo };
}

describe("PAGINATION-BOUNDS · ExecutionRead OFFSET 分页钳制（内存替身）", () => {
  it("getExecutions: page=0/-5/NaN ⇒ skip 0；pageSize=0/负数 ⇒ 1，NaN ⇒ 20", async () => {
    const { read, execRepo } = makeRead();
    for (const bad of [0, -5, Number.NaN]) {
      execRepo.findAndCount.mockClear();
      await read.getExecutions("task-1", { page: bad, pageSize: 10 });
      const opts = execRepo.findAndCount.mock.calls[0][0] as {
        skip: number;
        take: number;
      };
      expect(opts.skip).toBe(0);
      expect(opts.take).toBe(10);
    }
    for (const [bad, expected] of [
      [0, 1],
      [-3, 1],
      [Number.NaN, 20],
    ] as const) {
      execRepo.findAndCount.mockClear();
      await read.getExecutions("task-1", { page: 1, pageSize: bad });
      const opts = execRepo.findAndCount.mock.calls[0][0] as { take: number };
      expect(opts.take).toBe(expected);
    }
  });

  it("getExecutions: 正常 page=2 仍 skip=(2-1)*pageSize（防过度钳制）", async () => {
    const { read, execRepo } = makeRead();
    await read.getExecutions("task-1", { page: 2, pageSize: 10 });
    const opts = execRepo.findAndCount.mock.calls[0][0] as {
      skip: number;
      take: number;
    };
    expect(opts.skip).toBe(10);
    expect(opts.take).toBe(10);
  });

  it("getAllExecutions: page=0/-5/NaN ⇒ skip 0；page=2 仍正确", async () => {
    const { read, qb } = makeRead();
    for (const bad of [0, -5, Number.NaN]) {
      qb.skip.mockClear();
      qb.take.mockClear();
      await read.getAllExecutions({ page: bad, pageSize: 10 });
      expect(qb.skip).toHaveBeenCalledWith(0);
      expect(qb.take).toHaveBeenCalledWith(10);
    }
    qb.skip.mockClear();
    qb.take.mockClear();
    await read.getAllExecutions({ page: 2, pageSize: 10 });
    expect(qb.skip).toHaveBeenCalledWith(10);
    expect(qb.take).toHaveBeenCalledWith(10);
  });
});
