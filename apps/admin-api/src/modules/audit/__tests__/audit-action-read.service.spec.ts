import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { AuditActionReadService } from "../audit-action-read.service";
import { AuditAction } from "../../employee/entities/audit-action.entity";

/**
 * 与 audit.service.spec 同款的查询构造器桩：
 *   · `getMany()` / `getCount()` —— 页查询与 COUNT；
 *   · `clone()` —— **独立**的 count 侧实例（真 typeorm 的 clone 给独立
 *     expressionMap；桩若返回 this，“count 侧不带分页”就成了桩替生产实现）；
 *   · `getManyAndCount` —— 哨兵：本服务刻意不用串行双往返，一旦被调用即红。
 */
const makeQb = (rows: any[] = [], total = 0): any => ({
  orderBy: jest.fn().mockReturnThis(),
  addOrderBy: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  take: jest.fn().mockReturnThis(),
  getMany: jest.fn().mockResolvedValue(rows),
  getCount: jest.fn().mockResolvedValue(total),
  getManyAndCount: jest.fn().mockResolvedValue([rows, total]),
  clone: jest.fn(() => makeQb(rows, total)),
});

const makeRepo = () => ({
  createQueryBuilder: jest.fn(() => makeQb()),
});

const UUID_A = "11111111-1111-4111-8111-111111111111";

describe("AuditActionReadService", () => {
  let service: AuditActionReadService;
  let repo: ReturnType<typeof makeRepo>;

  beforeEach(async () => {
    repo = makeRepo();
    const module = await Test.createTestingModule({
      providers: [
        AuditActionReadService,
        { provide: getRepositoryToken(AuditAction), useValue: repo },
      ],
    }).compile();
    service = module.get(AuditActionReadService);
  });

  const stubQb = (rows: any[] = [], total = 0): any => {
    const qb = makeQb(rows, total);
    (repo as any).createQueryBuilder = jest.fn(() => qb);
    return qb;
  };

  it("默认分页 page=1/pageSize=50，排序 createdAt DESC, id DESC", async () => {
    const qb = stubQb();

    const result = await service.findAll({});

    expect(result).toEqual({ data: [], total: 0, page: 1, pageSize: 50 });
    expect(qb.orderBy).toHaveBeenCalledWith("action.createdAt", "DESC");
    expect(qb.addOrderBy).toHaveBeenCalledWith("action.id", "DESC");
    expect(qb.skip).toHaveBeenCalledWith(0);
    expect(qb.take).toHaveBeenCalledWith(50);
  });

  it("page/pageSize 透传：page=3,pageSize=25 ⇒ skip=50 / take=25，并回显钳制值", async () => {
    const qb = stubQb();

    const result = await service.findAll({ page: 3, pageSize: 25 });

    expect(qb.skip).toHaveBeenCalledWith(50);
    expect(qb.take).toHaveBeenCalledWith(25);
    expect(result.page).toBe(3);
    expect(result.pageSize).toBe(25);
  });

  it("过滤组合：employeeId / principalId / capabilityId / decision / reasonCode / 时间窗全部进入 WHERE（绑定参数）", async () => {
    const qb = stubQb();

    await service.findAll({
      page: 1,
      pageSize: 20,
      employeeId: UUID_A,
      principalId: " user:7 ",
      capabilityId: " notify.send ",
      decision: "deny",
      reasonCode: " NO_GRANT ",
      startTime: "2026-01-01T00:00:00.000Z",
      endTime: "2026-01-02T00:00:00.000Z",
    });

    const calls = qb.andWhere.mock.calls as Array<[string, any]>;
    expect(calls.map(([sql]) => sql)).toEqual([
      "action.employeeId = :employeeId",
      "action.principalId = :principalId",
      "action.capabilityId = :capabilityId",
      "action.decision = :decision",
      "action.reasonCode = :reasonCode",
      "action.createdAt >= :startTime",
      "action.createdAt <= :endTime",
    ]);
    expect(calls[0][1]).toEqual({ employeeId: UUID_A });
    // 字符串过滤值 trim + 截断（DTO 已限长，服务层兜内部调用方）。
    expect(calls[1][1]).toEqual({ principalId: "user:7" });
    expect(calls[2][1]).toEqual({ capabilityId: "notify.send" });
    expect(calls[3][1]).toEqual({ decision: "deny" });
    expect(calls[4][1]).toEqual({ reasonCode: "NO_GRANT" });
    expect((calls[5][1].startTime as Date).toISOString()).toBe(
      "2026-01-01T00:00:00.000Z",
    );
    expect((calls[6][1].endTime as Date).toISOString()).toBe(
      "2026-01-02T00:00:00.000Z",
    );
  });

  it("空过滤条件 ⇒ 不产生任何 WHERE 谓词", async () => {
    const qb = stubQb();
    await service.findAll({ page: 1, pageSize: 50 });
    expect(qb.andWhere).not.toHaveBeenCalled();
  });

  it("空结果：rows=[]、total=0 ⇒ data 为空数组（不是 null/404）", async () => {
    stubQb([], 0);
    const result = await service.findAll({
      employeeId: UUID_A,
      principalId: "user:99",
    });
    expect(result).toEqual({ data: [], total: 0, page: 1, pageSize: 50 });
  });

  it("行投影：id 转字符串（bigint 不丢精度）、只返回契约字段、不泄漏 approvalId", async () => {
    const createdAt = new Date("2026-01-01T10:00:00.000Z");
    const row = {
      id: "9007199254740993",
      employeeId: UUID_A,
      principalId: "user:1",
      capabilityId: "notify.send",
      nodeId: "22222222-2222-4222-8222-222222222222",
      threadId: "33333333-3333-4333-8333-333333333333",
      argsHash: "a".repeat(64),
      decision: "allow",
      reasonCode: null,
      resultStatus: "success",
      approvalId: "44444444-4444-4444-8444-444444444444",
      createdAt,
    };
    stubQb([row], 1);

    const result = await service.findAll({ page: 1, pageSize: 50 });

    expect(result.total).toBe(1);
    expect(result.data).toEqual([
      {
        id: "9007199254740993",
        employeeId: UUID_A,
        principalId: "user:1",
        capabilityId: "notify.send",
        nodeId: "22222222-2222-4222-8222-222222222222",
        threadId: "33333333-3333-4333-8333-333333333333",
        argsHash: "a".repeat(64),
        decision: "allow",
        reasonCode: null,
        resultStatus: "success",
        createdAt,
      },
    ]);
    expect(result.data[0]).not.toHaveProperty("approvalId");
    expect(typeof result.data[0].id).toBe("string");
  });

  it("PAGINATION-BOUNDS：page 0/-5/NaN ⇒ 1；pageSize 0/-5/NaN ⇒ 1/1/50；999 ⇒ 200；page 1e9 ⇒ 10000", async () => {
    const badPages = [0, -5, Number.NaN];
    for (const bad of badPages) {
      const qb = stubQb();
      const result = await service.findAll({ page: bad, pageSize: 10 });
      expect(qb.skip).toHaveBeenCalledWith(0);
      expect(result.page).toBe(1);
    }

    const badSizes: Array<[number, number]> = [
      [0, 1],
      [-5, 1],
      [Number.NaN, 50],
    ];
    for (const [bad, expected] of badSizes) {
      const qb = stubQb();
      const result = await service.findAll({ pageSize: bad });
      expect(qb.take).toHaveBeenCalledWith(expected);
      expect(result.pageSize).toBe(expected);
    }

    const qb = stubQb();
    const capped = await service.findAll({ page: 1e9, pageSize: 999 });
    expect(capped.page).toBe(10000);
    expect(capped.pageSize).toBe(200);
    expect(qb.skip).toHaveBeenCalledWith((10000 - 1) * 200);
    expect(qb.take).toHaveBeenCalledWith(200);
  });

  it("COUNT 只跑一次，且与页查询并行；不使用串行的 getManyAndCount", async () => {
    const qb = stubQb([], 7);
    const result = await service.findAll({ page: 2, pageSize: 10 });

    expect(result.total).toBe(7);
    expect(qb.getMany).toHaveBeenCalledTimes(1);
    expect(qb.getManyAndCount).not.toHaveBeenCalled();
    const countQb = qb.clone.mock.results[0].value;
    expect(countQb.getCount).toHaveBeenCalledTimes(1);
    // clone 必须在分页前取：count 侧从未被 skip/take 污染。
    expect(qb.clone.mock.invocationCallOrder[0]).toBeLessThan(
      qb.skip.mock.invocationCallOrder[0],
    );
    expect(countQb.skip).not.toHaveBeenCalled();
    expect(countQb.take).not.toHaveBeenCalled();
  });

  it("startTime > endTime ⇒ VALIDATION_FAILED（fail-closed，不查库）", async () => {
    await expect(
      service.findAll({
        startTime: "2026-01-02T00:00:00.000Z",
        endTime: "2026-01-01T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
  });
});
