import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ComplianceChecksService } from "../compliance-checks.service";
import { ComplianceCheckTemplate } from "../entities/compliance-check-template.entity";
import { ComplianceCheckRun } from "../entities/compliance-check-run.entity";
import { ComplianceCheckResult } from "../entities/compliance-check-result.entity";
import type { ComplianceCheckTemplateItem } from "../entities/compliance-check-template.entity";
import type { ComplianceCheckSeverity } from "../compliance-checks.constants";

/**
 * W7-9 合规巡检服务单测（内存替身 repo + 假 DataSource 事务，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 模板 CRUD：创建归一化 / 重名 409 / 非法 items 400 / 列表可见性 / 更新 / 删除；
 *  (b) 发起巡检：校验模板存在且启用，按 items 快照生成结果行与 templateName 快照；
 *  (c) 填写结果：更新 passed/note/evidence/checkedBy*、重算聚合计数；
 *  (d) 全部填写后自动完成；终态再次填写 409；手动 complete 与重复完成 409；
 *  (e) 权限：非 ADMIN 写模板 403；非发起人读运行 404 / 写运行 403；
 *  (f) 结果项不属于运行 404；模板统计 passRate 与最近 20 条；
 *  (g) 审计 action / resource 与 fail-open。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const baseDate = new Date("2026-12-24T10:00:00Z");
const laterDate = new Date("2026-12-24T11:00:00Z");

type AnyRow = Record<string, unknown>;
const asRow = (value: object): AnyRow => value as AnyRow;

function matchesWhere(where: unknown, row: object): boolean {
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhere(clause, row));
  }
  if (!where || typeof where !== "object") return true;
  const record = asRow(row);
  return Object.entries(where as AnyRow).every(
    ([key, value]) => record[key] === value,
  );
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function sortRows<T extends object>(
  rows: T[],
  order?: Record<string, "ASC" | "DESC">,
): T[] {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of entries) {
      const cmp = compareValues(asRow(a)[key], asRow(b)[key]);
      if (cmp !== 0) return direction === "ASC" ? cmp : -cmp;
    }
    return 0;
  });
}

interface FindOpts {
  where?: unknown;
  order?: Record<string, "ASC" | "DESC">;
  skip?: number;
  take?: number;
  lock?: unknown;
}

function makeRepo<T extends object>(rows: T[], prefix: string) {
  let seq = rows.length;
  const nextId = () => `${prefix}-${++seq}`;
  const filtered = (where?: unknown) =>
    rows.filter((row) => matchesWhere(where, row));

  return {
    rows,
    create: jest.fn((entity: object) => ({ ...entity })),
    insert: jest.fn(async (input: object | object[]) => {
      const list = Array.isArray(input) ? input : [input];
      const identifiers: Array<{ id: string }> = [];
      for (const entity of list) {
        const record = asRow(entity);
        const id = record.id ? String(record.id) : nextId();
        const row = {
          ...entity,
          id,
          createdAt: record.createdAt ?? new Date(),
          updatedAt: record.updatedAt ?? new Date(),
        };
        rows.push(row as unknown as T);
        identifiers.push({ id });
      }
      return { identifiers };
    }),
    find: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      const skip = opts.skip ?? 0;
      const take = opts.take ?? matched.length;
      return matched.slice(skip, skip + take);
    }),
    findOne: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      return matched[0] ?? null;
    }),
    findOneOrFail: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      if (!matched[0]) throw new Error("not found");
      return matched[0];
    }),
    findAndCount: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      const skip = opts.skip ?? 0;
      const take = opts.take ?? matched.length;
      return [matched.slice(skip, skip + take), matched.length] as const;
    }),
    count: jest.fn(async (opts: FindOpts = {}) => filtered(opts.where).length),
    update: jest.fn(async (criteria: object, patch: object) => {
      let affected = 0;
      for (const row of rows) {
        if (!matchesWhere(criteria, row)) continue;
        Object.assign(asRow(row), patch, { updatedAt: new Date() });
        affected += 1;
      }
      return { affected };
    }),
    delete: jest.fn(async (criteria: object) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (!matchesWhere(criteria, rows[i])) continue;
        rows.splice(i, 1);
        affected += 1;
      }
      return { affected };
    }),
  };
}

function item(
  key: string,
  severity: ComplianceCheckSeverity = "medium",
): ComplianceCheckTemplateItem {
  return {
    key,
    title: `检查项 ${key}`,
    description: `说明 ${key}`,
    severity,
  };
}

function seedTemplate(
  overrides: Partial<ComplianceCheckTemplate> = {},
): ComplianceCheckTemplate {
  return {
    id: "tpl-1",
    name: "安全基线巡检",
    description: "季度安全基线",
    category: "security",
    items: [item("mfa", "high"), item("logs", "medium")],
    enabled: true,
    createdByUserId: String(ADMIN.id),
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedRun(
  overrides: Partial<ComplianceCheckRun> = {},
): ComplianceCheckRun {
  return {
    id: "run-1",
    templateId: "tpl-1",
    templateName: "安全基线巡检",
    status: "in_progress",
    totalItems: 2,
    passedItems: 0,
    failedItems: 0,
    startedByUserId: String(ALICE.id),
    startedAt: baseDate,
    completedAt: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedResult(
  overrides: Partial<ComplianceCheckResult> = {},
): ComplianceCheckResult {
  return {
    id: "res-1",
    runId: "run-1",
    itemKey: "mfa",
    title: "检查项 mfa",
    description: "说明 mfa",
    severity: "high",
    passed: null,
    note: null,
    evidence: null,
    checkedByUserId: null,
    checkedAt: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function makeService(
  opts: {
    templates?: ComplianceCheckTemplate[];
    runs?: ComplianceCheckRun[];
    results?: ComplianceCheckResult[];
    audit?: { log: jest.Mock } | null;
  } = {},
) {
  const templatesRepo = makeRepo(opts.templates ?? [], "tpl");
  const runsRepo = makeRepo(opts.runs ?? [], "run");
  const resultsRepo = makeRepo(opts.results ?? [], "res");
  const audit =
    opts.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : opts.audit;
  const dataSource = {
    transaction: async (cb: (manager: unknown) => Promise<unknown>) =>
      cb({
        getRepository: (entity: unknown) => {
          if (entity === ComplianceCheckTemplate) return templatesRepo;
          if (entity === ComplianceCheckRun) return runsRepo;
          if (entity === ComplianceCheckResult) return resultsRepo;
          throw new Error("unknown repository");
        },
      }),
  };
  const service = new ComplianceChecksService(
    templatesRepo as never,
    runsRepo as never,
    resultsRepo as never,
    dataSource as never,
    audit as never,
  );
  return { service, templatesRepo, runsRepo, resultsRepo, audit };
}

async function expectError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as { errorCode?: string; getStatus?: () => number } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
}

describe("ComplianceChecksService", () => {
  describe("模板 CRUD 与校验", () => {
    it("创建模板：归一化字段、写入审计；列表按可见性过滤", async () => {
      const { service, audit } = makeService();
      const created = await service.createTemplate(ADMIN, {
        name: "  安全基线  ",
        description: "   ",
        category: " security ",
        items: [
          {
            key: " mfa ",
            title: " 开启 MFA ",
            description: " ",
            severity: "high",
          },
        ],
      });
      expect(created.name).toBe("安全基线");
      expect(created.description).toBeNull();
      expect(created.category).toBe("security");
      expect(created.enabled).toBe(true);
      expect(created.items).toEqual([
        { key: "mfa", title: "开启 MFA", description: null, severity: "high" },
      ]);
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "compliance_check.template_create",
          resource: "compliance_check",
          resourceId: created.id,
        }),
      );

      const disabled = await service.createTemplate(ADMIN, {
        name: "停用模板",
        enabled: false,
        items: [item("k")],
      });

      const aliceList = await service.listTemplates(ALICE, {});
      expect(aliceList.items.map((row) => row.id)).not.toContain(disabled.id);
      expect(aliceList.items.map((row) => row.id)).toContain(created.id);

      const adminDefault = await service.listTemplates(ADMIN, {});
      expect(adminDefault.items.map((row) => row.id)).not.toContain(
        disabled.id,
      );

      const adminAll = await service.listTemplates(ADMIN, {
        includeDisabled: true,
      });
      expect(adminAll.items.map((row) => row.id)).toContain(disabled.id);

      await expectError(
        service.getTemplate(ALICE, disabled.id),
        "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND",
        404,
      );
      await expect(
        service.getTemplate(ADMIN, disabled.id),
      ).resolves.toMatchObject({ id: disabled.id, enabled: false });
    });

    it("模板非法：空数组 / 重复 key / 非法 severity → 400 INVALID_TEMPLATE", async () => {
      const { service } = makeService();
      await expectError(
        service.createTemplate(ADMIN, { name: "空", items: [] }),
        "COMPLIANCE_CHECK_INVALID_TEMPLATE",
        400,
      );
      await expectError(
        service.createTemplate(ADMIN, {
          name: "重复 key",
          items: [item("mfa"), item(" mfa ")],
        }),
        "COMPLIANCE_CHECK_INVALID_TEMPLATE",
        400,
      );
      await expectError(
        service.createTemplate(ADMIN, {
          name: "非法级别",
          items: [{ key: "mfa", title: "MFA", severity: "critical" }],
        }),
        "COMPLIANCE_CHECK_INVALID_TEMPLATE",
        400,
      );
    });

    it("重名模板 409；更新 / 删除模板与历史运行快照保留", async () => {
      const { service, runsRepo } = makeService({
        templates: [
          seedTemplate(),
          seedTemplate({ id: "tpl-2", name: "另一个模板" }),
        ],
        runs: [
          seedRun({
            id: "run-hist",
            templateName: "安全基线巡检",
            status: "completed",
            passedItems: 2,
            totalItems: 2,
            completedAt: laterDate,
          }),
        ],
      });

      await expectError(
        service.createTemplate(ADMIN, {
          name: "安全基线巡检",
          items: [item("x")],
        }),
        "COMPLIANCE_CHECK_DUPLICATE_TEMPLATE",
        409,
      );

      await expectError(
        service.updateTemplate(ADMIN, "tpl-1", {
          name: "另一个模板",
          items: [item("new-key", "low")],
        }),
        "COMPLIANCE_CHECK_DUPLICATE_TEMPLATE",
        409,
      );

      const updated = await service.updateTemplate(ADMIN, "tpl-1", {
        name: "安全基线巡检 2",
        description: "",
        category: null,
        enabled: false,
        items: [item("only", "low")],
      });
      expect(updated.name).toBe("安全基线巡检 2");
      expect(updated.description).toBeNull();
      expect(updated.category).toBeNull();
      expect(updated.enabled).toBe(false);
      expect(updated.items).toHaveLength(1);

      await service.removeTemplate(ADMIN, "tpl-1");
      expect(
        runsRepo.rows.find((row) => row.id === "run-hist")?.templateName,
      ).toBe("安全基线巡检");
      const hist = await service.getRun(ALICE, "run-hist");
      expect(hist.templateName).toBe("安全基线巡检");
    });

    it("非 ADMIN 写模板 → 403 FORBIDDEN", async () => {
      const { service } = makeService({ templates: [seedTemplate()] });
      await expectError(
        service.createTemplate(ALICE, { name: "x", items: [item("a")] }),
        "COMPLIANCE_CHECK_FORBIDDEN",
        403,
      );
      await expectError(
        service.updateTemplate(ALICE, "tpl-1", { name: "y" }),
        "COMPLIANCE_CHECK_FORBIDDEN",
        403,
      );
      await expectError(
        service.removeTemplate(ALICE, "tpl-1"),
        "COMPLIANCE_CHECK_FORBIDDEN",
        403,
      );
    });
  });

  describe("发起巡检与结果快照", () => {
    it("按模板 items 快照生成结果行（templateName 快照 / totalItems / passed 初始 null）", async () => {
      const { service, resultsRepo, audit } = makeService({
        templates: [seedTemplate()],
      });

      const run = await service.startRun(ALICE, { templateId: "tpl-1" });
      expect(run.status).toBe("in_progress");
      expect(run.templateId).toBe("tpl-1");
      expect(run.templateName).toBe("安全基线巡检");
      expect(run.totalItems).toBe(2);
      expect(run.passedItems).toBe(0);
      expect(run.failedItems).toBe(0);
      expect(run.startedByUserId).toBe(String(ALICE.id));
      expect(run.results).toHaveLength(2);
      expect(run.results.map((row) => row.itemKey)).toEqual(["logs", "mfa"]);
      for (const row of run.results) {
        expect(row.passed).toBeNull();
        expect(row.checkedByUserId).toBeNull();
        expect(row.checkedAt).toBeNull();
      }
      expect(resultsRepo.rows).toHaveLength(2);
      expect(audit?.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "compliance_check.run_start",
          resource: "compliance_check",
          resourceId: run.id,
        }),
      );
    });

    it("模板不存在 404；模板停用 409；非法模板内容 400", async () => {
      const { service } = makeService({
        templates: [
          seedTemplate({ id: "tpl-off", enabled: false }),
          seedTemplate({ id: "tpl-bad", items: [] }),
        ],
      });
      await expectError(
        service.startRun(ALICE, { templateId: "missing" }),
        "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND",
        404,
      );
      await expectError(
        service.startRun(ALICE, { templateId: "tpl-off" }),
        "COMPLIANCE_CHECK_TEMPLATE_DISABLED",
        409,
      );
      await expectError(
        service.startRun(ALICE, { templateId: "tpl-bad" }),
        "COMPLIANCE_CHECK_INVALID_TEMPLATE",
        400,
      );
    });
  });

  describe("填写结果、自动完成与聚合", () => {
    it("逐项填写重算计数，全部填写后自动完成并落 completedAt；终态再写 409", async () => {
      const { service, audit } = makeService({ templates: [seedTemplate()] });
      const started = await service.startRun(ALICE, { templateId: "tpl-1" });
      const [logs, mfa] = started.results;

      const afterFirst = await service.patchResult(ALICE, started.id, logs.id, {
        passed: true,
        note: "  已核对  ",
        evidence: " https://evidence/logs ",
      });
      expect(afterFirst.status).toBe("in_progress");
      expect(afterFirst.passedItems).toBe(1);
      expect(afterFirst.failedItems).toBe(0);
      expect(afterFirst.completedAt).toBeNull();
      const logsRow = afterFirst.results.find((row) => row.id === logs.id);
      expect(logsRow).toMatchObject({
        passed: true,
        note: "已核对",
        evidence: "https://evidence/logs",
        checkedByUserId: String(ALICE.id),
      });
      expect(logsRow?.checkedAt).not.toBeNull();

      // 只传 passed 时保留已有 note / evidence（缺省 = 保留原值）。
      const again = await service.patchResult(ALICE, started.id, logs.id, {
        passed: true,
      });
      expect(again.results.find((row) => row.id === logs.id)?.note).toBe(
        "已核对",
      );

      const afterSecond = await service.patchResult(ALICE, started.id, mfa.id, {
        passed: false,
      });
      expect(afterSecond.status).toBe("completed");
      expect(afterSecond.passedItems).toBe(1);
      expect(afterSecond.failedItems).toBe(1);
      expect(afterSecond.totalItems).toBe(2);
      expect(afterSecond.completedAt).not.toBeNull();

      await expectError(
        service.patchResult(ALICE, started.id, mfa.id, { passed: true }),
        "COMPLIANCE_CHECK_INVALID_STATE",
        409,
      );

      const actions = (audit?.log.mock.calls ?? []).map(
        (call) => (call[0] as { action: string }).action,
      );
      expect(actions).toContain("compliance_check.result_update");
      expect(actions).toContain("compliance_check.run_complete");
    });

    it("结果项不属于运行 404；非发起人写 403、读 404；ADMIN 可读写", async () => {
      const { service } = makeService({
        templates: [seedTemplate()],
        runs: [seedRun()],
        results: [
          seedResult({ id: "res-1", runId: "run-1", itemKey: "mfa" }),
          seedResult({ id: "res-other", runId: "run-2", itemKey: "mfa" }),
        ],
      });

      await expectError(
        service.patchResult(ALICE, "run-1", "res-other", { passed: true }),
        "COMPLIANCE_CHECK_RESULT_NOT_FOUND",
        404,
      );
      await expectError(
        service.patchResult(BOB, "run-1", "res-1", { passed: true }),
        "COMPLIANCE_CHECK_FORBIDDEN",
        403,
      );
      await expectError(
        service.getRun(BOB, "run-1"),
        "COMPLIANCE_CHECK_RUN_NOT_FOUND",
        404,
      );
      await expect(service.getRun(ADMIN, "run-1")).resolves.toMatchObject({
        id: "run-1",
      });
      await expect(
        service.patchResult(ADMIN, "run-1", "res-1", { passed: true }),
      ).resolves.toMatchObject({ passedItems: 1 });
    });

    it("手动 complete：未全部填写 409；全部填写后完成；重复完成 409；非发起人 403", async () => {
      const { service } = makeService({
        templates: [seedTemplate()],
        runs: [seedRun({ id: "run-open" }), seedRun({ id: "run-ready" })],
        results: [
          seedResult({
            id: "open-1",
            runId: "run-open",
            itemKey: "mfa",
            passed: null,
          }),
          seedResult({
            id: "ready-1",
            runId: "run-ready",
            itemKey: "mfa",
            passed: true,
          }),
          seedResult({
            id: "ready-2",
            runId: "run-ready",
            itemKey: "logs",
            passed: false,
          }),
        ],
      });

      await expectError(
        service.completeRun(ALICE, "run-open"),
        "COMPLIANCE_CHECK_INVALID_STATE",
        409,
      );
      await expectError(
        service.completeRun(BOB, "run-ready"),
        "COMPLIANCE_CHECK_FORBIDDEN",
        403,
      );
      await expectError(
        service.completeRun(ALICE, "missing"),
        "COMPLIANCE_CHECK_RUN_NOT_FOUND",
        404,
      );

      const done = await service.completeRun(ALICE, "run-ready");
      expect(done.status).toBe("completed");
      expect(done.passedItems).toBe(1);
      expect(done.failedItems).toBe(1);
      expect(done.totalItems).toBe(2);
      expect(done.completedAt).not.toBeNull();

      await expectError(
        service.completeRun(ALICE, "run-ready"),
        "COMPLIANCE_CHECK_INVALID_STATE",
        409,
      );
    });
  });

  describe("运行列表与模板统计", () => {
    it("运行列表：普通用户只看自己发起的；ADMIN 看全部；分页与过滤", async () => {
      const runs: ComplianceCheckRun[] = [
        seedRun({ id: "run-a", startedByUserId: String(ALICE.id) }),
        seedRun({
          id: "run-b",
          startedByUserId: String(BOB.id),
          status: "completed",
          passedItems: 2,
          totalItems: 2,
          completedAt: laterDate,
          createdAt: laterDate,
        }),
      ];
      const { service } = makeService({ runs });

      const alicePage = await service.listRuns(ALICE, {
        page: 1,
        pageSize: 20,
      });
      expect(alicePage.items.map((row) => row.id)).toEqual(["run-a"]);
      expect(alicePage.total).toBe(1);

      const adminPage = await service.listRuns(ADMIN, {
        page: 1,
        pageSize: 20,
      });
      expect(adminPage.items.map((row) => row.id)).toEqual(["run-b", "run-a"]);
      expect(adminPage.total).toBe(2);

      const filtered = await service.listRuns(ADMIN, {
        status: "completed",
        templateId: "tpl-1",
      });
      expect(filtered.items.map((row) => row.id)).toEqual(["run-b"]);
    });

    it("模板统计：累计数、最近 20 条 completed、passRate 保留 2 位与最近一次运行", async () => {
      const runs: ComplianceCheckRun[] = [];
      for (let i = 0; i < 22; i += 1) {
        const completedAt = new Date(baseDate.getTime() + i * 60000);
        runs.push(
          seedRun({
            id: `run-done-${i}`,
            status: "completed",
            totalItems: 3,
            passedItems: i === 21 ? 2 : 3,
            failedItems: i === 21 ? 1 : 0,
            completedAt,
            createdAt: completedAt,
          }),
        );
      }
      runs.push(
        seedRun({
          id: "run-latest-open",
          status: "in_progress",
          totalItems: 2,
          passedItems: 1,
          failedItems: 0,
          startedAt: laterDate,
          createdAt: laterDate,
        }),
      );
      const { service } = makeService({
        templates: [seedTemplate()],
        runs,
      });

      const stats = await service.getTemplateStats(ALICE, "tpl-1");
      expect(stats.templateId).toBe("tpl-1");
      expect(stats.totalRuns).toBe(23);
      expect(stats.completedRuns).toBe(22);
      expect(stats.recentRuns).toHaveLength(20);
      expect(stats.recentRuns[0].runId).toBe("run-done-21");
      expect(stats.recentRuns[0].passRate).toBe(66.67);
      expect(stats.recentRuns[1].runId).toBe("run-done-20");
      expect(stats.lastRun?.runId).toBe("run-latest-open");
      expect(stats.lastRun?.status).toBe("in_progress");
      expect(stats.lastRun?.passRate).toBe(50);
    });

    it("统计对非管理员隐藏停用模板（与不存在同形 404）", async () => {
      const { service } = makeService({
        templates: [seedTemplate({ enabled: false })],
      });
      await expectError(
        service.getTemplateStats(ALICE, "tpl-1"),
        "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND",
        404,
      );
    });
  });

  it("审计失败 fail-open：业务仍成功", async () => {
    const failingAudit = {
      log: jest.fn(async () => {
        throw new Error("audit boom");
      }),
    };
    const { service } = makeService({ audit: failingAudit });
    const created = await service.createTemplate(ADMIN, {
      name: "审计失败不阻断",
      items: [item("a")],
    });
    expect(created.name).toBe("审计失败不阻断");
    expect(failingAudit.log).toHaveBeenCalled();
  });
});
