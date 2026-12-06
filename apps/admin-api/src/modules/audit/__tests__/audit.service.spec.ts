import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AuditService } from "../audit.service";
import { AuditLog } from "../entities/audit-log.entity";

/**
 * R6：`findAll` / `findAllByKeyset` 现在都是
 * `const countQb = qb.clone()` + `Promise.all([qb.getMany(), countQb.getCount()])`
 * （改造前分别走 `getManyAndCount()` 与 `count → getMany` 的串行链）。故桩要提供：
 *
 *   · `getMany()` —— 页查询；`getCount()` —— COUNT；
 *   · `clone()` —— 返回**独立**的 count 侧实例。真 typeorm 的 clone 给的是独立的
 *     expressionMap，桩若返回 `this`，那"count 侧不带分页谓词"就成了桩替生产
 *     实现的事实（ADR-008 的 mock 比生产更正确）。
 *   · `getManyAndCount` —— 留作**哨兵**：R6 之后生产不再调用它，一旦被调用说明
 *     串行的老路又回来了（下方 `findAll 不再走串行的 getManyAndCount` 会红）。
 */
const makeQb = (rows: any[] = [], total = 0): any => {
  const qb: any = {
    orderBy: jest.fn().mockReturnThis(),
    // A-8: findAll/exportCsv 补 id 次级排序键
    addOrderBy: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(rows),
    getCount: jest.fn().mockResolvedValue(total),
    getManyAndCount: jest.fn().mockResolvedValue([rows, total]),
    clone: jest.fn(() => makeQb(rows, total)),
  };
  return qb;
};

const makeRepo = () => ({
  create: jest.fn((d: any) => d),
  save: jest.fn((e: any) => Promise.resolve(e)),
  find: jest.fn(),
  delete: jest.fn().mockResolvedValue({ affected: 0 }),
  createQueryBuilder: jest.fn(() => makeQb()),
});

describe("AuditService", () => {
  let service: AuditService;
  let repo: ReturnType<typeof makeRepo>;
  // NETOPT-8④: retention 清理走 DataSource.transaction（bypass 事务）——
  // 提出引用以便 capped 双闸用例直接操纵每批返回值。
  let dataSource: { transaction: jest.Mock };

  beforeEach(async () => {
    repo = makeRepo();
    dataSource = { transaction: jest.fn() };
    const module = await Test.createTestingModule({
      providers: [
        AuditService,
        { provide: getRepositoryToken(AuditLog), useValue: repo },
        // SEC-10: AuditService 新增 DataSource 依赖（retention 清理的
        // append-only bypass 事务）——本套件不触发清理路径，给桩即可。
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    service = module.get(AuditService);
  });

  describe("findAll", () => {
    it("returns paginated results", async () => {
      repo.find.mockResolvedValue([]);
      // createQueryBuilder is used internally; mock it
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      const result = await service.findAll({ page: 1, pageSize: 10 });
      expect(result).toEqual({ data: [], total: 0 });
      expect(qbMock.getMany).toHaveBeenCalled();
      expect(qbMock.clone).toHaveBeenCalled();
      const countQb = qbMock.clone.mock.results[0].value;
      expect(countQb.getCount).toHaveBeenCalled();
    });

    // PAGINATION-BOUNDS：DTO 的 @Min/@Max 只守 HTTP 入口；agent 工具
    // list_audit_logs 等内部调用直调 findAll。反证：修复前 page=0/-5 会让
    // OFFSET 变负、NaN 会穿透 Math.min 直达 skip/take。
    it("PAGINATION-BOUNDS: page=0/-5/NaN ⇒ skip 0；pageSize 负数/NaN 双向钳制", async () => {
      for (const bad of [0, -5, Number.NaN]) {
        const qbMock = makeQb();
        (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);
        await service.findAll({ page: bad, pageSize: 10 });
        expect(qbMock.skip).toHaveBeenCalledWith(0);
        expect(qbMock.take).toHaveBeenCalledWith(10);
      }
      for (const [bad, expected] of [
        [0, 1],
        [-3, 1],
        [Number.NaN, 20],
      ] as const) {
        const qbMock = makeQb();
        (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);
        await service.findAll({ pageSize: bad });
        expect(qbMock.take).toHaveBeenCalledWith(expected);
      }
    });

    it("PAGINATION-BOUNDS: 超大 page/pageSize 封顶 10000/100", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);
      await service.findAll({ page: 1e9, pageSize: 1e9 });
      expect(qbMock.skip).toHaveBeenCalledWith((10000 - 1) * 100);
      expect(qbMock.take).toHaveBeenCalledWith(100);
    });

    // R6：OFFSET 分支的两条查询必须**并行**，且 count 侧不带分页谓词。
    it("R6: count 与页查询并行（改造前 getManyAndCount 串行）", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ page: 2, pageSize: 10 });

      // 串行老路（getManyAndCount）不再出现
      expect(qbMock.getManyAndCount).not.toHaveBeenCalled();
      // 快照必须在 skip/take **之前**取：count 侧实例上从未设置过分页
      const countQb = qbMock.clone.mock.results[0].value;
      expect(countQb.skip).not.toHaveBeenCalled();
      expect(countQb.take).not.toHaveBeenCalled();
      // 页查询侧照旧分页
      expect(qbMock.skip).toHaveBeenCalledWith(10);
      expect(qbMock.take).toHaveBeenCalledWith(10);
    });

    // R6 时序断言：两个 promise 必须**同时处于 pending**。用 deferred 桩证伪
    // "先 await 页查询再发 COUNT"（串行）——串行时 getCount 在 getMany 落定
    // 之后才被调用，本用例的 `countStartedWhileRowQueryPending` 会是 false。
    it("R6 时序：getMany 与 getCount 同时在途（不是 count→rows 的串行链）", async () => {
      let releaseRows: (v: any[]) => void = () => {};
      let releaseCount: (v: number) => void = () => {};
      const rowsPromise = new Promise<any[]>((res) => {
        releaseRows = res;
      });
      const countPromise = new Promise<number>((res) => {
        releaseCount = res;
      });
      // 观测点：getCount 被调用那一刻，页查询是否还没落定
      const observed: { countCalledWhileRowsPending: boolean } = {
        countCalledWhileRowsPending: false,
      };
      let rowsPending = true;
      const countQb = {
        getCount: jest.fn(() => {
          observed.countCalledWhileRowsPending = rowsPending;
          return countPromise;
        }),
      };
      const qbMock: any = {
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        clone: jest.fn(() => countQb),
        getMany: jest.fn(() => {
          releaseRows([]); // 立即落定，用于后面的"落定后 pending 结束"判定
          return rowsPromise.then((v) => {
            rowsPending = false;
            return v;
          });
        }),
      };
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      const pending = service.findAll({ page: 1, pageSize: 5 });
      // count 未落定 → findAll 整体必然还是 pending
      let settled = false;
      pending.then(
        () => (settled = true),
        () => (settled = true),
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toBe(false);
      // getMany 已落定、count 仍挂着，两者确实同时在途过
      expect(observed.countCalledWhileRowsPending).toBe(true);
      releaseCount(0);
      await expect(pending).resolves.toEqual({ data: [], total: 0 });
    });

    // ─── R6 验收 a：action 走等值快路径（参数里**不得**出现 `%`）──────────
    //
    // 值域来自 `GET /audit/actions`（有限枚举），UI 提交的是精确动作名。等值
    // 匹配才能吃到 `idx_audit_logs_action` / `idx_audit_logs_action_created_at`
    // 这两条 btree；一旦参数里带 `%`（前导通配），btree 立刻失效、退化为
    // Seq Scan。反证方式（见本文件末尾的源码守卫 + 实测记录）：把下发改回
    // `ILIKE '%…%'`，本用例立即变红。
    it("R6: action 走等值匹配（SQL 参数不含 %）", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ action: "login" });

      expect(qbMock.andWhere).toHaveBeenCalledWith("log.action = :action", {
        action: "login",
      });
      const [sql, params] = qbMock.andWhere.mock.calls[0];
      expect(sql).not.toContain("ILIKE");
      expect(params.action).not.toContain("%");
    });

    it("R6: action 的 trim / 100 字符截断仍然生效（等值也要防 DoS）", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ action: `  ${"a".repeat(500)}  ` });
      expect(qbMock.andWhere).toHaveBeenCalledWith("log.action = :action", {
        action: "a".repeat(100),
      });
    });

    // 显式模糊（`actionLike`）：子串检索这条能力仍然保留，只是不再让每个
    // 下拉选值替它付账（本列没有 trigram 索引，`%x%` 注定 Seq Scan）。
    it("R6: actionLike 才走 ILIKE，且 LIKE 元字符仍被转义", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ actionLike: "task" });
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        "log.action ILIKE :actionLike",
        { actionLike: "%task%" },
      );

      const qbMock2 = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock2);
      await service.findAll({ actionLike: "a_b%c" });
      expect(qbMock2.andWhere).toHaveBeenCalledWith(
        "log.action ILIKE :actionLike",
        { actionLike: "%a\\_b\\%c%" },
      );
    });

    it("R6: action 与 actionLike 同时出现时 actionLike 优先（模糊是更强的显式意图）", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ action: "task.create", actionLike: "task" });
      const sqls = qbMock.andWhere.mock.calls.map((c: any[]) => c[0]);
      expect(sqls).toEqual(["log.action ILIKE :actionLike"]);
    });

    it("applies userId filter", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ userId: 42 });
      expect(qbMock.andWhere).toHaveBeenCalledWith("log.userId = :userId", {
        userId: 42,
      });
    });

    // R4 P1-2: username / startTime / endTime filters (audit page search bar)
    it("applies username fuzzy filter", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ username: "admin" });
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        "log.username ILIKE :username",
        { username: "%admin%" },
      );
    });

    it("applies startTime/endTime range filter", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      const start = "2026-01-01T00:00:00.000Z";
      const end = "2026-01-31T23:59:59.000Z";
      await service.findAll({ startTime: start, endTime: end });
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        "log.createdAt >= :startTime",
        { startTime: new Date(start) },
      );
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        "log.createdAt <= :endTime",
        { endTime: new Date(end) },
      );
    });

    // 反证：修复前 startTime>endTime 生成 `>= late AND <= early` 永假谓词，
    // findAll 静默回空页——用户会把「时间写反」误读成「这段没有审计日志」。
    it("startTime>endTime → 400 VALIDATION_FAILED，不查库（反证：修复前静默空结果）", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      const err = await service
        .findAll({
          startTime: "2026-02-15T00:00:00.000Z",
          endTime: "2026-02-01T00:00:00.000Z",
        })
        .catch((e: unknown) => e);
      expect((err as { errorCode: string }).errorCode).toBe(
        "VALIDATION_FAILED",
      );
      expect((err as { getStatus(): number }).getStatus()).toBe(400);
      // QueryBuilder 在共享装配之前构造，但任何真实查询都不得发起。
      expect(qbMock.getMany).not.toHaveBeenCalled();
      expect(qbMock.clone).not.toHaveBeenCalled();
    });

    it("startTime==endTime（闭区间同一时刻）仍合法，不误报 400", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);
      const instant = "2026-02-01T00:00:00.000Z";
      await expect(
        service.findAll({ startTime: instant, endTime: instant }),
      ).resolves.toBeDefined();
    });

    it("does not add username/time filters when absent", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({});
      expect(qbMock.andWhere).not.toHaveBeenCalled();
    });

    // API-09（本轮体验审查）：这两条原断言「含特殊字符的 action 一律 400」。
    // 那条白名单被**有意**放宽了，理由如下（安全性反而更强，不是削弱）：
    //   · 注入风险从来不由白名单承担——`action` 一直是**绑定参数**，值从不拼进
    //     SQL。旧白名单对安全没有增量，只是"看起来更安全"。
    //   · 它只剩副作用：用户想按中文、`:`、`/` 这类正常词搜索时直接吃 400 +
    //     英文技术报错，而期待的是"没有匹配"或结果列表。
    //   · 真正需要处理的是 LIKE **元字符**（`%` / `_`）——旧实现把这个漏了：
    //     `username` 分支根本没白名单，搜 `zhang_san` 会命中 `zhangXsan`。
    // R6 之后 action 走**等值**（见上方 R6 用例）：等值比较里 `%`/`_` 本来就是
    // 字面量，无需转义；转义只保留在 `actionLike` 与 `username` 两条 ILIKE 上。
    it("API-09: action 含特殊字符时不再 400，按字面量等值绑定", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ action: "inject'xss" });

      // 值仍然走绑定参数（无字符串拼接），且原文按字面量传入
      expect(qbMock.andWhere).toHaveBeenCalledWith("log.action = :action", {
        action: "inject'xss",
      });
    });

    it("API-09: action 里的 `%`/`_` 在等值路径下就是字面量（无需转义）", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ action: "100%_done" });

      expect(qbMock.andWhere).toHaveBeenCalledWith("log.action = :action", {
        action: "100%_done",
      });
    });

    it("caps pageSize at 100", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ pageSize: 9999 });
      expect(qbMock.take).toHaveBeenCalledWith(100);
    });

    // AUTH-05: (resource, resourceId) pair filter — scoped-down replacement
    // for the planned per-Project dimension (no Project entity exists yet).
    it("AUTH-05: applies exact resourceId filter", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ resourceId: "task-abc-123" });
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        "log.resourceId = :resourceId",
        {
          resourceId: "task-abc-123",
        },
      );
    });

    it("AUTH-05: applies resource + resourceId as a combined pair filter", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ resource: "executor", resourceId: "e-1" });
      expect(qbMock.andWhere).toHaveBeenCalledWith("log.resource = :resource", {
        resource: "executor",
      });
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        "log.resourceId = :resourceId",
        {
          resourceId: "e-1",
        },
      );
    });

    it("AUTH-05: caps an oversized resourceId needle at 100 chars", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ resourceId: "x".repeat(500) });
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        "log.resourceId = :resourceId",
        {
          resourceId: "x".repeat(100),
        },
      );
    });

    // result 筛选：绑定参数过滤（DTO IsIn 白名单兜非法值），findAll/exportCsv
    // 共用 applyExtraFilters，一处实现两路同滤。
    it("applies result filter as a bound equality", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ result: "failure" });
      expect(qbMock.andWhere).toHaveBeenCalledWith("log.result = :result", {
        result: "failure",
      });
    });

    it("does not add a result filter when absent", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({ username: "admin" });
      const calls = qbMock.andWhere.mock.calls.map((c) => c[0]);
      expect(calls).not.toContain("log.result = :result");
    });
  });

  describe("exportCsv", () => {
    const makeExportQb = (rows: any[] = []) => ({
      orderBy: jest.fn().mockReturnThis(),
      // A-8: exportCsv 同样补 id 次级排序键
      addOrderBy: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rows),
    });

    it("returns CSV header even when no rows", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const csv = await service.exportCsv({});
      expect(csv).toContain("id,");
      expect(csv).toContain("action");
      expect(csv).toContain("username");
    });

    // 反证：startTime>endTime 在 exportCsv 路径同样 400（共享 applyAuditFilters），
    // 修复前会导出一个只有表头的「空 CSV」，运维会误以为该时段无审计记录。
    it("startTime>endTime → 400 VALIDATION_FAILED，导出路径同样拒绝", async () => {
      const qb = makeExportQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const err = await service
        .exportCsv({
          startTime: "2026-02-15T00:00:00.000Z",
          endTime: "2026-02-01T00:00:00.000Z",
        })
        .catch((e: unknown) => e);
      expect((err as { errorCode: string }).errorCode).toBe(
        "VALIDATION_FAILED",
      );
      expect(qb.getRawMany).not.toHaveBeenCalled();
    });

    it("serializes a log row correctly", async () => {
      const row = {
        id: "abc",
        userId: 1,
        username: "admin",
        action: "task.create",
        resource: "task",
        resourceId: "t-1",
        ip: "127.0.0.1",
        result: "success",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      };
      const qb = makeExportQb([row]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const csv = await service.exportCsv({});
      expect(csv).toContain("task.create");
      expect(csv).toContain("admin");
      expect(csv).toContain("2024-01-01");
    });

    it("escapes values containing commas", async () => {
      const row = {
        id: "1",
        userId: 1,
        username: "admin,evil",
        action: "test",
        resource: "task",
        resourceId: "t-1",
        ip: "127.0.0.1",
        result: "success",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      };
      const qb = makeExportQb([row]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const csv = await service.exportCsv({});
      expect(csv).toContain('"admin,evil"');
    });

    // S8: cells starting with = + - @ tab CR are interpreted as formulas by
    // Excel/Sheets when the CSV is opened — each must be neutralized with a
    // leading apostrophe.
    it.each([
      ["username", "=cmd()"],
      ["action", "+task.create"],
      ["resource", "@ATTACK"],
      ["resourceId", "-task-1"],
      ["result", "\tsuccess"],
      ["ip", "\r127.0.0.1"],
    ])(
      "S8: neutralizes a %s cell starting with a formula character",
      async (field, value) => {
        const row = {
          id: "1",
          userId: 1,
          username: "admin",
          action: "task.create",
          resource: "task",
          resourceId: "t-1",
          ip: "127.0.0.1",
          result: "success",
          createdAt: new Date("2024-01-01T00:00:00.000Z"),
          [field]: value,
        };
        const qb = makeExportQb([row]);
        (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
        const csv = await service.exportCsv({});
        expect(csv).toContain(`'${value}`);
        // the raw, un-prefixed payload must not appear at a cell start
        expect(csv).not.toContain(`,${value}`);
      },
    );

    it("S8: a combined formula payload is still RFC4180-quoted on top of the prefix", async () => {
      const row = {
        id: "1",
        userId: 1,
        username: "=cmd(),'x",
        action: "test",
        resource: "task",
        resourceId: "t-1",
        ip: "127.0.0.1",
        result: "success",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      };
      const qb = makeExportQb([row]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const csv = await service.exportCsv({});
      expect(csv).toContain("\"'=cmd(),'x\"");
    });

    it("S8: leaves benign cells untouched", async () => {
      const row = {
        id: "1",
        userId: 1,
        username: "admin",
        action: "task.create",
        resource: "task",
        resourceId: "t-1",
        ip: "127.0.0.1",
        result: "success",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      };
      const qb = makeExportQb([row]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const csv = await service.exportCsv({});
      expect(csv).toContain("admin");
      expect(csv).toContain("task.create");
    });

    // API-09：exportCsv 与 findAll 共用同一过滤判据（R4 P1-2 的 parity 要求）。
    // R6 之后 action 在**三条路径**上都是等值（`log.action = :action`），故这两条
    // 断言的形态一并从 ILIKE 改为等值——单一真值源的回归防护本身不变。
    it("API-09: exportCsv 与 findAll 同款——特殊字符不再 400，按字面量等值绑定", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await service.exportCsv({ action: "bad<script>" });
      expect(qb.andWhere).toHaveBeenCalledWith("log.action = :action", {
        action: "bad<script>",
      });
    });

    it("R6: exportCsv 的 actionLike 分支同样转义 LIKE 元字符", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await service.exportCsv({ actionLike: "a_b%c" });
      expect(qb.andWhere).toHaveBeenCalledWith("log.action ILIKE :actionLike", {
        actionLike: "%a\\_b\\%c%",
      });
    });

    it("caps export at 10000 rows via limit()", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await service.exportCsv({});
      expect(qb.limit).toHaveBeenCalledWith(10_000);
    });

    it("applies action filter via andWhere", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await service.exportCsv({ action: "task.create" });
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("action"),
        expect.objectContaining({
          action: expect.stringContaining("task.create"),
        }),
      );
    });

    // AUTH-05: the CSV export must honour the identical filter set as the
    // list endpoint (R4 P1-2 parity extended with the resourceId pair).
    it("AUTH-05: exportCsv applies the same resource/resourceId pair filter", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await service.exportCsv({ resource: "executor", resourceId: "e-9" });
      expect(qb.andWhere).toHaveBeenCalledWith("log.resource = :resource", {
        resource: "executor",
      });
      expect(qb.andWhere).toHaveBeenCalledWith("log.resourceId = :resourceId", {
        resourceId: "e-9",
      });
    });

    it("AUTH-05: exportCsv caps an oversized resourceId needle at 100 chars", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await service.exportCsv({ resourceId: "y".repeat(300) });
      expect(qb.andWhere).toHaveBeenCalledWith("log.resourceId = :resourceId", {
        resourceId: "y".repeat(100),
      });
    });

    it("applies the same result filter as the list endpoint", async () => {
      const qb = makeExportQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await service.exportCsv({ result: "failure" });
      expect(qb.andWhere).toHaveBeenCalledWith("log.result = :result", {
        result: "failure",
      });
    });
  });

  describe("log", () => {
    it("should save an audit log entry", async () => {
      await service.log({
        userId: 1,
        username: "admin",
        action: "task.create",
        resource: "task",
        resourceId: "task-1",
        ip: "127.0.0.1",
      });

      expect(repo.create).toHaveBeenCalled();
      expect(repo.save).toHaveBeenCalled();
    });

    it("should default result to success", async () => {
      await service.log({ action: "test" });
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ result: "success" }),
      );
    });

    it("should accept failure result", async () => {
      await service.log({ action: "test", result: "failure" });
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ result: "failure" }),
      );
    });
  });

  // NETOPT-8④: LOG-RETENTION-01 双闸回移植——retentionDelete 的
  // `do..while(batchDeleted>=5000)` 在 affected 恒返满批时永不终止
  // （log-retention-cleanup 已实测 OOM 挂死）。未修复时本用例在无界循环上
  // 超时转红。
  describe("cleanupOldAuditLogs (NETOPT-8④ capped)", () => {
    it("affected 恒返满批也在轮数上限处终止并 warn（不挂死）", async () => {
      const { LOG_RETENTION_MAX_DELETE_ROUNDS } =
        await import("../../../common/utils/capped-batched-delete.util");
      const { Logger } = await import("@nestjs/common");
      // 每批 bypass 事务恒返满批 5000
      dataSource.transaction.mockResolvedValue(5000);
      const warnSpy = jest.spyOn(Logger.prototype, "warn");
      const logSpy = jest.spyOn(Logger.prototype, "log");
      try {
        await service.cleanupOldAuditLogs();
        expect(dataSource.transaction).toHaveBeenCalledTimes(
          LOG_RETENTION_MAX_DELETE_ROUNDS,
        );
        const warned = warnSpy.mock.calls.some((c) =>
          String(c[0]).includes("轮数上限"),
        );
        expect(warned).toBe(true);
        // 完成日志如实报告达上限后的已删总数（5000 × 200）
        expect(
          logSpy.mock.calls.some((c) =>
            String(c[0]).includes(
              `removed ${5000 * LOG_RETENTION_MAX_DELETE_ROUNDS}`,
            ),
          ),
        ).toBe(true);
      } finally {
        warnSpy.mockRestore();
        logSpy.mockRestore();
      }
    });

    it("non-leader skips the retention sweep", async () => {
      (service as unknown as { leaderGate: { isLeader: boolean } }).leaderGate =
        { isLeader: false };
      await service.cleanupOldAuditLogs();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  // ─── A-8: 排序确定性——同事务批量写 createdAt 碰撞时补 id 次级键， ───
  // ─── 防止翻页重复/丢行（findAll 与 exportCsv 两条路径同改）。      ───
  describe("A-8 排序次级键", () => {
    // 本地 helper（exportCsv describe 内的同名 helper 作用域不覆盖本组）
    const makeExportQbLocal = () => ({
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([]),
    });

    it("findAll 按 createdAt DESC + id DESC 双键排序", async () => {
      const qbMock = makeQb();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qbMock);

      await service.findAll({});
      expect(qbMock.orderBy).toHaveBeenCalledWith("log.createdAt", "DESC");
      expect(qbMock.addOrderBy).toHaveBeenCalledWith("log.id", "DESC");
    });

    it("exportCsv 按 createdAt DESC + id DESC 双键排序", async () => {
      const qb = makeExportQbLocal();
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);

      await service.exportCsv({});
      expect(qb.orderBy).toHaveBeenCalledWith("log.createdAt", "DESC");
      expect(qb.addOrderBy).toHaveBeenCalledWith("log.id", "DESC");
    });
  });

  // ─── A-9: CSV 导出达 10 000 行上限时在末尾追加截断注释行（有痕截断）。───
  describe("A-9 CSV 截断有痕", () => {
    const makeExportQb = (rows: any[]) => ({
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rows),
    });
    const capRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: String(i),
        userId: 1,
        username: "admin",
        action: "task.create",
        resource: "task",
        resourceId: "t-1",
        result: "success",
        ip: "127.0.0.1",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      }));

    it("达上限（10000 行）时导出末尾出现截断注释行", async () => {
      const qb = makeExportQb(capRows(10_000));
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const csv = await service.exportCsv({});
      const lines = csv.split("\n");
      expect(lines[lines.length - 1]).toBe("# truncated at 10000 rows");
      // 注释行是纯文本（无逗号），不会被 RFC4180 引号包裹
      expect(lines[lines.length - 1]).not.toContain('"');
    });

    it("未达上限（<10000 行）时无截断注释行", async () => {
      const qb = makeExportQb(capRows(9_999));
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      const csv = await service.exportCsv({});
      expect(csv).not.toContain("# truncated at");
      expect(csv.split("\n")).toHaveLength(10_000); // header + 9999
    });
  });

  // ─── R67-A1: GET /audit/actions 的数据源（去重动作清单）─────────────────────
  // 关键纪律：去重与排序必须**留在 DB**（audit_logs 只增、表可以很大）。
  describe("R67-A1 listDistinctActions", () => {
    const makeDistinctQb = (rows: unknown[]) => ({
      select: jest.fn().mockReturnThis(),
      distinct: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rows),
    });

    it("DISTINCT 与 ORDER BY 都下推给 SQL（不把全表搬进内存）", async () => {
      const qb = makeDistinctQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);

      await service.listDistinctActions();

      expect(qb.select).toHaveBeenCalledWith("log.action", "action");
      // 去重在 DB 侧：显式 distinct(true)，而不是 JS 里 new Set()
      expect(qb.distinct).toHaveBeenCalledWith(true);
      // 字母序也由 SQL 给（前端下拉照序渲染，不再自己排）
      expect(qb.orderBy).toHaveBeenCalledWith("log.action", "ASC");
      // 反证：一旦退化成"find 全表 + Set"，这两条立刻红
      expect(repo.find).not.toHaveBeenCalled();
      expect(qb.getRawMany).toHaveBeenCalledTimes(1);
    });

    it("把 raw 行映射成 string[]，并丢弃 null / 空串 / 缺键行", async () => {
      const qb = makeDistinctQb([
        { action: "auth.login" },
        { action: "task.create" },
        { action: null },
        { action: "" },
        {},
      ]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);

      // 脏行不能让前端下拉崩掉（选项 label 取不到值时的渲染事故）
      await expect(service.listDistinctActions()).resolves.toEqual([
        "auth.login",
        "task.create",
      ]);
    });

    it("空库返回空数组（不是 null / undefined）", async () => {
      const qb = makeDistinctQb([]);
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      await expect(service.listDistinctActions()).resolves.toEqual([]);
    });
  });
});
