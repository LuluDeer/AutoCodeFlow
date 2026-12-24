import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource, ObjectLiteral } from "typeorm";
import { AuditService } from "../audit.service";
import { AuditLog } from "../entities/audit-log.entity";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SRC = (p: string) => readFileSync(p, "utf8");

/**
 * 跨平台递归收集 .ts 源文件（替代 `grep -rn --include`——后者依赖 POSIX shell，
 * Windows 本机无 grep 会让该静态扫描假红；与 write-guard-coverage.spec.ts 同款遍历）。
 */
function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      collectTsFiles(full, out);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/**
 * SEC-10: append-only 旁路封堵断言。
 *
 * 迁移 1790000000006 给 audit_logs 挂了 BEFORE UPDATE OR DELETE 触发器
 * （RAISE EXCEPTION，P0001）。应用层的纵深要求：
 *  1. AuditService 公开 API 只暴露 log（INSERT）与查询面——无任何 UPDATE/
 *     DELETE audit 行的方法（唯一 DELETE 是 retention 清理，且必须走 bypass
 *     事务）；
 *  2. 全仓库消费方（auth/task/executor/api-keys/application/users 等）只调
 *     auditService.log / findAll / exportCsv——本 spec 以源码静态扫描兜底；
 *  3. cleanupOldAuditLogs（Q7 retention）经
 *     `SET LOCAL app.bypass_audit_guard = 'on'` 的单个事务执行，绕过面收敛
 *     到这一处（真机行为已由 scripts/audit-verify.mjs 连库验证）。
 */

describe("AuditService — SEC-10 append-only 旁路封堵", () => {
  /** 源码静态扫描：AuditService 本体 + 全仓库消费方，不得出现 bypass 事务之外的 audit 行写删。 */

  it("AuditService 公开方法面 = { log, findAll, exportCsv, cleanupOldAuditLogs }，无任何其他写删入口", () => {
    const publicMethods = Object.getOwnPropertyNames(
      AuditService.prototype,
    ).filter((m) => m !== "constructor");
    // 白名单 = 公开 API + 私有助手（TS private 在运行时仍是原型属性）；
    // 白名单外出现新方法即审计缺口。
    //
    // §2.1 游标分页（GET /audit keyset 分支）新增了两个**纯读**助手，已逐个核对：
    //   · findAllByKeyset   —— 只 createQueryBuilder().getMany()/getCount()，
    //                          无 create/save/update/delete/softRemove；
    //   · applyAuditFilters —— 只向已存在的 QB 追加 andWhere，不执行任何语句。
    // 二者都不新增写删入口，故按本用例的判据（"有无其他写删入口"）合法。
    //
    // `applyExtraFilters` 已随本次收口**删除**（它只装了 8 个过滤器中的 4 个，
    // 另 4 个在 findAll/exportCsv 里各抄一份——真实漂移源），合并进
    // `applyAuditFilters`。故它从白名单移除：proto 上不再有该方法，
    // 保留它会让"已删除的方法又被加回来"不被发现。
    //
    // R67-A1（GET /audit/actions 的数据源）新增 listDistinctActions，已核对为**纯读**：
    // 只 createQueryBuilder().select().distinct(true).orderBy().getRawMany()，不写不删
    // （下面第二个用例把这一点从注释承诺变成断言）。它是审计页 action 下拉的数据源，
    // 与 findAll/exportCsv 同级，不属于"新的写删入口"。
    // task-33（Round 8）：新增**批量 INSERT 入口** logBatch。这是本 spec 建立以来
    // 第一次扩白名单，故把「为什么这次扩白名单不是放松守卫」写在这里：
    //
    //   白名单守的是「**有没有第二个写/删入口**」，不是"方法个数越少越好"。
    //   logBatch 通过这条判据的依据是它**没有引入新的可写面**：
    //     · 只 `repo.insert`（INSERT）——无 update/delete/softRemove/restore；
    //     · 不碰 `app.bypass_audit_guard`（bypass 仍只属于 retentionDelete）；
    //     · 写入行与 log **逐列同构**（同一 AuditLogPayload、同一 result 默认值），
    //       不新增任何可写列 ⇒ 不扩大可篡改面。
    //   这三条都不靠注释承诺：下面 `logBatch 只有 INSERT 能力` 那条用例把
    //   ①②③ 从源码逐条断言成可判定的判据（含反证：给它加 UPDATE 能力即红）。
    //
    //   createEntries 是 log/logBatch **共用**的建行助手（纯 `repo.create`，
    //   不落库、不发语句）——抽出来是为了让两个入口的 `result` 默认值只有一份，
    //   否则"逐条与批量结果不一致"会成为下一个静默漂移源。
    const allowed = [
      "log",
      "logBatch",
      "createEntries",
      "findAll",
      "exportCsv",
      "cleanupOldAuditLogs",
      "retentionDelete",
      "findAllByKeyset",
      "applyAuditFilters",
      "listDistinctActions",
      // R302：会话内撤销历史只读面（QueryBuilder + getMany，无写删入口）。
      "listAgentSessionGrantRevocations",
      // W11-4（参考库候选 #7）：单资源归属校验 + 按 (resource, resourceId) 精确过滤
      // 的受控只读面。前者只查归属表（Task/TaskExecution/ProjectMember/
      // EmployeeGrant），后者只 createQueryBuilder().getMany()/getCount() 读
      // audit_logs；二者均无 create/save/update/delete/softRemove/restore，
      // 不碰 bypass 事务，故按本用例判据（"有无其他写删入口"）合法。
      "assertCanReadResourceAudit",
      "findByResource",
    ];
    const unexpected = publicMethods.filter((m) => !allowed.includes(m));
    expect(unexpected).toEqual([]);
  });

  it("§2.1 新增助手确实是纯读面（源码级：不含任何写删动词）", () => {
    const src = SRC(join(__dirname, "../audit.service.ts"));
    // 切出 findAllByKeyset 与 applyAuditFilters 两个方法的源码段（到下一个
    // 顶层方法注释/方法定义为止），断言其中不出现写删调用——把"新增的方法是
    // 读面"从注释承诺变成可判定的断言。
    const sliceFrom = (marker: string): string => {
      const start = src.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      // 到下一次"  private async " / "  private " / 类的收尾 "}" 为止
      const rest = src.slice(start + marker.length);
      const end = rest.search(/\n {2}(?:private |async |public |@)/);
      return end === -1 ? rest : rest.slice(0, end);
    };
    for (const marker of [
      "private async findAllByKeyset",
      "private applyAuditFilters",
      // R67-A1: 动作清单（GET /audit/actions）也必须是纯读面——它被审计页首屏
      // 调用，一旦混进写删调用，等于把"只读清单"变成第二个写入口。
      "async listDistinctActions",
      // R302: 撤销历史读面同样必须是纯读（不得借审计服务写删审计行）。
      "async listAgentSessionGrantRevocations",
      // W11-4: 单资源读面同样不得混入写删调用或 bypass 事务。
      "async assertCanReadResourceAudit",
      "async findByResource",
    ]) {
      const body = sliceFrom(marker);
      expect(body).not.toMatch(
        /\.(create|save|update|delete|softRemove|restore)\(/,
      );
      expect(body).not.toContain("AUDIT_GUARD_BYPASS_SQL");
    }
  });

  it("AuditService 源码：唯一 repo.delete 调用点在 retentionDelete 内（bypass 事务包裹）", () => {
    const src = SRC(join(__dirname, "../audit.service.ts"));
    // 1) repo.save 只出现在 log()（INSERT 入口）
    const saveCalls = src.match(/this\.repo\.save\(/g)?.length ?? 0;
    expect(saveCalls).toBe(1);
    // 2) 直接 repo.delete 调用点应为 0——清理走 dataSource.transaction + em.getRepository
    expect(src.match(/this\.repo\.delete\(/g) ?? []).toEqual([]);
    // 3) 可执行 SQL 常量（反引号内）只出现一次；注释中的提法不算写点
    const codeNoComments = src
      .split("\n")
      .filter(
        (l) =>
          !l.trim().startsWith("*") &&
          !l.trim().startsWith("//") &&
          !l.trim().startsWith("/*"),
      )
      .join("\n");
    const bypassCount =
      codeNoComments.match(/app\.bypass_audit_guard = 'on'/g) ?? [];
    expect(bypassCount).toHaveLength(1);
    // bypass 常量定义先于 retentionDelete 使用点
    expect(codeNoComments.indexOf("AUDIT_GUARD_BYPASS_SQL")).toBeLessThan(
      codeNoComments.indexOf("private async retentionDelete"),
    );
  });

  it("全仓库消费方静态扫描：除 audit 模块外，无人对 AuditLog/AuditService 调 update/delete/restore", () => {
    const modulesRoot = resolve(__dirname, "../../..");
    // 等价于 `grep -rn --include="*.ts" -l AuditService src/modules
    //   | grep -v modules/audit/ | grep -v spec`，但用 Node 遍历，跨平台无 shell 依赖。
    const consumers = collectTsFiles(modulesRoot)
      .map((f) => ({ file: f, norm: f.replace(/\\/g, "/") }))
      .filter(
        ({ norm }) =>
          !norm.includes("modules/audit/") && !norm.includes("spec"),
      )
      .filter(({ file }) => SRC(file).includes("AuditService"))
      .map(({ file }) => file);
    expect(consumers.length).toBeGreaterThan(5); // auth/task/executor/api-keys/application/users 等确有消费
    const offenders = consumers.filter((f) => {
      const content = SRC(f);
      // 消费方只允许 log/findAll/exportCsv 形态；出现 update(/delete(/save( 作用于 audit 服务即违规
      return (
        /auditService\.(update|delete|save|restore|softRemove)\(/i.test(
          content,
        ) || /audit\.(update|delete|save)\(/i.test(content)
      );
    });
    expect(offenders).toEqual([]);
  });

  it("cleanupOldAuditLogs 走 bypass 事务（em.getRepository(AuditLog).delete，SET LOCAL 先行）", async () => {
    const calls: string[] = [];
    const emQuery = jest.fn(async (sql: string) => {
      calls.push(sql);
      return [];
    });
    // NETOPT-1②: 分批改造后每批先取 victim id，再在 bypass 事务内按 id 删除
    const emFind = jest
      .fn()
      .mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
    const emDelete = jest.fn(async () => ({ affected: 3 }));
    const emRepo = { find: emFind, delete: emDelete };
    const em = {
      query: emQuery,
      getRepository: jest.fn(() => emRepo),
    } as unknown as ObjectLiteral & { query: typeof emQuery };
    const dataSource = {
      transaction: jest.fn(async (cb: (em: unknown) => Promise<number>) =>
        cb(em),
      ),
    } as unknown as DataSource;

    const module = await Test.createTestingModule({
      providers: [
        AuditService,
        { provide: getRepositoryToken(AuditLog), useValue: {} },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    const service = module.get(AuditService);

    await service.cleanupOldAuditLogs();
    expect(dataSource.transaction).toHaveBeenCalledTimes(1); // 单批 3 < 5000 即停
    // 顺序：先 SET LOCAL bypass，再取 victim，最后 delete
    expect(emQuery).toHaveBeenCalledWith(
      expect.stringContaining("SET LOCAL app.bypass_audit_guard = 'on'"),
    );
    expect(emFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ createdAt: expect.anything() }),
        take: 5000,
      }),
    );
    expect(emDelete).toHaveBeenCalledWith({ id: expect.anything() });
    // delete 发生在 SET LOCAL 之后
    expect(emQuery.mock.invocationCallOrder[0]).toBeLessThan(
      emDelete.mock.invocationCallOrder[0],
    );
  });

  it("NETOPT-1②: 单批满批 → 循环下一批（每批一个 bypass 事务），不足批大小即停", async () => {
    const emQuery = jest.fn(async () => []);
    const emFind = jest
      .fn()
      .mockResolvedValueOnce(
        Array.from({ length: 5000 }, (_, i) => ({ id: i + 1 })),
      )
      .mockResolvedValueOnce([{ id: 9999 }]);
    const emDelete = jest
      .fn()
      .mockResolvedValueOnce({ affected: 5000 })
      .mockResolvedValueOnce({ affected: 1 });
    const emRepo = { find: emFind, delete: emDelete };
    const em = {
      query: emQuery,
      getRepository: jest.fn(() => emRepo),
    } as unknown as ObjectLiteral;
    const dataSource = {
      transaction: jest.fn(async (cb: (em: unknown) => Promise<number>) =>
        cb(em),
      ),
    } as unknown as DataSource;

    const module = await Test.createTestingModule({
      providers: [
        AuditService,
        { provide: getRepositoryToken(AuditLog), useValue: {} },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    const service = module.get(AuditService);

    const total = await (service as any).retentionDelete(new Date());
    expect(total).toBe(5001);
    // 满批 → 第二批；第二批 1 < 5000 → 停
    expect(dataSource.transaction).toHaveBeenCalledTimes(2);
    expect(emFind).toHaveBeenCalledTimes(2);
    expect(emDelete).toHaveBeenCalledTimes(2);
  });

  it("log() 仍是 INSERT 唯一入口（repo.create + repo.save，行为不变）", async () => {
    const repo = {
      create: jest.fn((d: unknown) => d),
      save: jest.fn(async (e: unknown) => e),
      createQueryBuilder: jest.fn(),
    };
    const module = await Test.createTestingModule({
      providers: [
        AuditService,
        { provide: getRepositoryToken(AuditLog), useValue: repo },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
      ],
    }).compile();
    const service = module.get(AuditService);

    await service.log({ action: "auth.login", username: "u1" });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.login", result: "success" }),
    );
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("retentionDelete 在无 bypass 场景外的 repo 使用保持只读查询面（findAll/exportCsv 用 QB，不写）", async () => {
    // 查询面（findAll/exportCsv）经 createQueryBuilder——从不出 UPDATE/DELETE SQL
    const serviceProtoSrc = SRC(join(__dirname, "../audit.service.ts"));
    expect(serviceProtoSrc).not.toContain(".update(");
    expect(serviceProtoSrc.match(/\.delete\(/g) ?? []).toHaveLength(1); // 仅 retentionDelete 的 em.getRepository(...).delete
    expect(serviceProtoSrc).not.toContain(".softRemove(");
    expect(serviceProtoSrc).not.toContain(".restore(");
  });

  /**
   * task-33：`logBatch` 的**能力边界**——把上面白名单注释里的三条承诺
   * 变成可判定的断言。这条是本 spec 的**反证位**：给 logBatch 加一条 UPDATE
   * 能力（或让它碰 bypass），下面立即红。
   */
  it("task-33: logBatch 只有 INSERT 能力（无 UPDATE/DELETE、不碰 bypass、不新增可写列）", () => {
    const src = SRC(join(__dirname, "../audit.service.ts"));
    const sliceFrom = (marker: string): string => {
      const start = src.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      const rest = src.slice(start + marker.length);
      const end = rest.search(/\n {2}(?:private |async |public |@)/);
      return end === -1 ? rest : rest.slice(0, end);
    };
    for (const marker of ["async logBatch", "private createEntries"]) {
      const body = sliceFrom(marker);
      // ① 不含任何写删动词（update/delete/softRemove/restore/save）
      expect(body).not.toMatch(/\.(update|delete|softRemove|restore|save)\(/);
      // ② 不碰 append-only bypass（唯一放行点仍属 retentionDelete）
      expect(body).not.toContain("AUDIT_GUARD_BYPASS_SQL");
      expect(body).not.toContain("app.bypass_audit_guard");
      // ③ 落库只经 repo.insert
      if (marker === "async logBatch") {
        expect(body).toContain("this.repo.insert(");
      }
    }
  });

  /**
   * task-33：批量入口的**行为契约**。W=0/1/300 三档 + 部分失败。
   *
   * 假 repo 只提供 `create`（数组直通）与 `insert`，并**计数 insert 的调用次数**
   * ——这是"批量真的批量了"的唯一证据（逐条 save 也能把行写进去，语句数才是差别）。
   */
  describe("task-33 · logBatch 批量契约", () => {
    const makeBatchRepo = () => {
      const inserted: any[][] = [];
      return {
        inserted,
        create: jest.fn((d: unknown) =>
          Array.isArray(d) ? d.map((x) => ({ ...(x as object) })) : d,
        ),
        insert: jest.fn(async (rows: any[]) => {
          inserted.push(rows);
          return { identifiers: rows.map((_, i) => ({ id: i + 1 })) };
        }),
        save: jest.fn(),
      };
    };

    const makeService = async (repo: ReturnType<typeof makeBatchRepo>) => {
      const module = await Test.createTestingModule({
        providers: [
          AuditService,
          { provide: getRepositoryToken(AuditLog), useValue: repo },
          { provide: DataSource, useValue: { transaction: jest.fn() } },
        ],
      }).compile();
      return module.get(AuditService);
    };

    const payloads = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        action: "sop.timeout.unclaimed",
        resource: "sop_assignment",
        resourceId: `as-${i}`,
      }));

    it("W=0：不发任何语句，返回 { written: 0, failures: [] }", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      await expect(service.logBatch([])).resolves.toEqual({
        written: 0,
        failures: [],
      });
      expect(repo.insert).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("W=1：一条多行 INSERT，result 默认 success（与 log 逐列同构）", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      const result = await service.logBatch(payloads(1));
      expect(result).toEqual({ written: 1, failures: [] });
      expect(repo.insert).toHaveBeenCalledTimes(1);
      const rows = repo.insert.mock.calls[0][0];
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: "sop.timeout.unclaimed",
        resourceId: "as-0",
        result: "success",
      });
    });

    it("W=300：仍是 1 条语句（< 500 分块上限），300 行同批落库", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      const result = await service.logBatch(payloads(300));
      expect(result.written).toBe(300);
      expect(result.failures).toEqual([]);
      // 关键量化断言：300 条 = 1 次 insert（逐条 save 是 300 次）
      expect(repo.insert).toHaveBeenCalledTimes(1);
      expect(repo.insert.mock.calls[0][0]).toHaveLength(300);
    });

    it("W=1200：按 500 分块 = 3 条语句（500/500/200）", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      const result = await service.logBatch(payloads(1200));
      expect(result.written).toBe(1200);
      expect(repo.insert).toHaveBeenCalledTimes(3);
      expect(repo.insert.mock.calls.map((c: any[]) => c[0].length)).toEqual([
        500, 500, 200,
      ]);
    });

    it("部分失败：整块失败 → 逐条回退，坏行不吞掉同块好行（下标精确回指）", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      // 第 1 次调用（整块 3 行）失败；随后逐条：第 2 条坏，另两条成功
      let call = 0;
      repo.insert.mockImplementation(async (rows: any[]) => {
        call += 1;
        if (call === 1) throw new Error("batch insert failed");
        if (rows.length === 1 && rows[0].resourceId === "as-1") {
          throw new Error("row 1 is bad");
        }
        repo.inserted.push(rows);
        return { identifiers: [] };
      });

      const result = await service.logBatch(payloads(3));

      expect(result.written).toBe(2);
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0].index).toBe(1);
      expect(result.failures[0].payload.resourceId).toBe("as-1");
      // 恒等式：written + failures === 入参条数（不许静默丢行）
      expect(result.written + result.failures.length).toBe(3);
      // 落库集合 = 除坏行外的全部（逐条回退真的补上了）
      expect(repo.inserted.flat().map((r) => r.resourceId)).toEqual([
        "as-0",
        "as-2",
      ]);
    });

    it("部分失败不 reject（契约：批量用返回值表达失败，不用异常）", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      repo.insert.mockRejectedValue(new Error("db down"));
      await expect(service.logBatch(payloads(2))).resolves.toMatchObject({
        written: 0,
      });
    });

    it("失败条目必须 logger.error 留痕（静默吞掉 = 审计形同虚设）", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      repo.insert.mockRejectedValue(new Error("db down"));
      const spy = jest
        .spyOn((service as any).logger, "error")
        .mockImplementation(() => undefined);
      const result = await service.logBatch(payloads(2));
      expect(result.failures).toHaveLength(2);
      // 1 条块级失败（"批量路径坏了"）+ 2 条逐条失败（"这两行没落库"）
      expect(spy).toHaveBeenCalledTimes(3);
      const lines = spy.mock.calls.map((c: any[]) => String(c[0]));
      expect(lines.filter((l) => l.includes("chunk failed"))).toHaveLength(1);
      const perRow = lines.filter((l) =>
        l.includes("audit batch write failed"),
      );
      expect(perRow).toHaveLength(2);
      expect(perRow[0]).toContain("action=sop.timeout.unclaimed");
      spy.mockRestore();
    });

    it("log 与 logBatch 的行**逐列同构**（同一 payload → 同一 result 默认值）", async () => {
      const repo = makeBatchRepo();
      const service = await makeService(repo);
      const one = {
        action: "executor.cleanup_skipped",
        resource: "executor",
        resourceId: "exec-1",
        detail: { pinnedTasks: 2 },
      };
      await service.logBatch([one]);
      await service.log({ ...one });
      const viaBatch = repo.insert.mock.calls[0][0][0];
      const viaLog = repo.create.mock.calls[1][0];
      expect(viaBatch).toEqual(viaLog);
    });
  });
});
