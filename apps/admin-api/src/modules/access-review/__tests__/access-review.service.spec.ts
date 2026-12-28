import { FindOperator } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { EmployeeGrant } from "../../employee/entities/employee-grant.entity";
import { UserRole } from "../../users/entities/user.entity";
import { AccessReviewService } from "../access-review.service";
import {
  AccessReviewCampaign,
  type AccessReviewCampaignStatus,
} from "../entities/access-review-campaign.entity";
import { AccessReviewItem } from "../entities/access-review-item.entity";
/**
 * W15-1 授权复核服务单测（内存替身 repo + 内存 DataSource，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (1) 创建（trim、draft、创建人快照、审计）与 ADMIN 门控；
 *  (2) 列表分页 / status 过滤 / createdAt 倒序；
 *  (3) 详情（活动 + 快照项 + 全量 itemCounts）与 404；
 *  (4) 启动快照：只复制 active 授权，身份/收窄/边界/到期时间逐列快照，审计；
 *  (5) 空范围 409 且事务回滚保持 draft；
 *  (6) 重复启动 409；
 *  (7) keep 裁决：条件写 pending→keep、不触碰授权、重复裁决 409；
 *  (8) revoke 成功：同事务撤销 employee_grant + 双审计；
 *  (9) revoke 冲突（授权已非 active）409，复核项保持 pending；
 *  (10) 完成（允许 pending，返回计数）与取消（draft/active 可取消，completed 409）；
 *  (11) 审计 fail-open：审计抛错不改变业务成功语义；
 *  (12) 复核项不属于该活动 / 活动不存在 → 404。
 *
 * 边界（如实）：事务替身用「回调抛错则还原三张表的行快照」模拟回滚；真实 PG 的
 * 锁、隔离级别、ON CONFLICT 语义由迁移 320 + 真栈验证覆盖，本文件不外推。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const REGULAR: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

const CAMPAIGN_ID = "11111111-1111-4111-8111-111111111111";
const CAMPAIGN_2 = "22222222-2222-4222-8222-222222222222";
const CAMPAIGN_3 = "33333333-3333-4333-8333-333333333333";
const ITEM_ID = "44444444-4444-4444-8444-444444444444";
const ITEM_2 = "55555555-5555-4555-8555-555555555555";
const GRANT_ID = "66666666-6666-4666-8666-666666666666";
const GRANT_2 = "77777777-7777-4777-8777-777777777777";
const GRANT_3 = "88888888-8888-4888-8888-888888888888";
const EMPLOYEE_ID = "99999999-9999-4999-8999-999999999999";
const EMPLOYEE_2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EMPLOYEE_3 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const baseDate = new Date("2026-12-25T09:00:00Z");

interface GrantRow {
  id: string;
  employeeId: string;
  userId: number | null;
  status: "active" | "revoked" | "expired";
  capabilitySubset?: string[];
  scopeJson?: Record<string, unknown>;
  expiryAt?: Date | null;
  revokedAt?: Date | null;
  updatedAt?: Date;
}

function seedCampaign(
  overrides: Partial<AccessReviewCampaign> = {},
): AccessReviewCampaign {
  return {
    id: CAMPAIGN_ID,
    name: "2026 Q4 数字员工授权复核",
    description: null,
    status: "draft",
    dueAt: null,
    createdByUserId: ADMIN.id,
    createdByUsername: ADMIN.username,
    startedAt: null,
    completedAt: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedItem(overrides: Partial<AccessReviewItem> = {}): AccessReviewItem {
  return {
    id: ITEM_ID,
    campaignId: CAMPAIGN_ID,
    grantId: GRANT_ID,
    employeeId: EMPLOYEE_ID,
    employeeName: "财务小美",
    userId: 2,
    userName: "alice",
    capabilitySubset: ["finance.read"],
    scopeJson: { projects: ["p1"] },
    expiryAt: null,
    decision: "pending",
    decidedByUserId: null,
    decidedByUsername: null,
    decidedAt: null,
    note: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedGrant(overrides: Partial<GrantRow> = {}): GrantRow {
  return {
    id: GRANT_ID,
    employeeId: EMPLOYEE_ID,
    userId: 2,
    status: "active",
    capabilitySubset: [],
    scopeJson: {},
    expiryAt: null,
    revokedAt: null,
    updatedAt: baseDate,
    ...overrides,
  };
}

function matches(
  where: Record<string, unknown>,
  row: Record<string, any>,
): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (value instanceof FindOperator) {
      if (value.type === "in") {
        return (value.value as unknown[]).includes(row[key]);
      }
      throw new Error(`unsupported FindOperator in test double: ${value.type}`);
    }
    return row[key] === value;
  });
}

function sortRows(
  rows: Array<Record<string, any>>,
  order?: Record<string, "ASC" | "DESC">,
): Array<Record<string, any>> {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of entries) {
      const av = a[key];
      const bv = b[key];
      if (av === bv) continue;
      const cmp = av > bv ? 1 : -1;
      return direction === "DESC" ? -cmp : cmp;
    }
    return 0;
  });
}

function makeRepo<T extends { id: string }>(source: T[]) {
  const rows = source.map((row) => ({ ...row }));
  const repo: any = {
    rows,
    findOne: jest.fn(async ({ where }: any) => {
      const found = rows.find((row) => matches(where, row as any));
      return found ? { ...found } : null;
    }),
    find: jest.fn(async ({ where, order, take }: any = {}) => {
      const matched = rows.filter((row) => matches(where ?? {}, row as any));
      const sorted = sortRows(matched, order);
      const capped = take === undefined ? sorted : sorted.slice(0, take);
      return capped.map((row) => ({ ...row }));
    }),
    findAndCount: jest.fn(async ({ where, order, skip, take }: any = {}) => {
      const matched = rows.filter((row) => matches(where ?? {}, row as any));
      const sorted = sortRows(matched, order);
      const start = skip ?? 0;
      const end = take === undefined ? sorted.length : start + take;
      const page = sorted.slice(start, end).map((row) => ({ ...row }));
      return [page, matched.length] as const;
    }),
    create: jest.fn((row: T) => ({ ...row })),
    insert: jest.fn(async (row: T) => {
      rows.push({ ...row });
      return { identifiers: [{ id: row.id }] };
    }),
    update: jest.fn(async (where: any, patch: Record<string, any>) => {
      let affected = 0;
      for (const row of rows) {
        if (!matches(where, row as any)) continue;
        Object.assign(row, patch);
        affected += 1;
      }
      return { affected };
    }),
  };
  return repo;
}

interface HarnessSeed {
  campaigns?: AccessReviewCampaign[];
  items?: AccessReviewItem[];
  grants?: GrantRow[];
  employees?: Array<{ id: string; name: string }>;
  users?: Array<{ id: number; username: string }>;
}

function makeHarness(seed: HarnessSeed = {}) {
  const campaignRepo = makeRepo<AccessReviewCampaign>(seed.campaigns ?? []);
  const itemRepo = makeRepo<AccessReviewItem>(seed.items ?? []);
  const grantRepo = makeRepo<GrantRow>(seed.grants ?? []);
  const employees = seed.employees ?? [];
  const users = seed.users ?? [];

  // 模拟 `ACCESS_REVIEW_SNAPSHOT_SQL` 与 `ACCESS_REVIEW_COUNTS_SQL` 两条原生 SQL。
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    if (sql.includes('INSERT INTO "access_review_items"')) {
      const campaignId = params[0] as string;
      const inserted: Array<{ id: string }> = [];
      for (const grant of grantRepo.rows as GrantRow[]) {
        if (grant.status !== "active") continue;
        if (
          (itemRepo.rows as AccessReviewItem[]).some(
            (item) =>
              item.campaignId === campaignId && item.grantId === grant.id,
          )
        ) {
          continue;
        }
        const employee = employees.find((e) => e.id === grant.employeeId);
        if (!employee) continue;
        const user = users.find((u) => u.id === grant.userId);
        const row: AccessReviewItem = seedItem({
          id: `snapshot-${inserted.length + 1}`,
          campaignId,
          grantId: grant.id,
          employeeId: grant.employeeId,
          employeeName: employee.name,
          userId: grant.userId ?? null,
          userName: user?.username ?? null,
          capabilitySubset: grant.capabilitySubset ?? [],
          scopeJson: grant.scopeJson ?? {},
          expiryAt: grant.expiryAt ?? null,
        });
        (itemRepo.rows as AccessReviewItem[]).push(row);
        inserted.push({ id: row.id });
      }
      return inserted;
    }
    if (sql.includes('GROUP BY "campaignId", "decision"')) {
      const ids = (params[0] as string[]) ?? [];
      const grouped = new Map<string, Map<string, number>>();
      for (const item of itemRepo.rows as AccessReviewItem[]) {
        if (!ids.includes(item.campaignId)) continue;
        const byDecision = grouped.get(item.campaignId) ?? new Map();
        byDecision.set(item.decision, (byDecision.get(item.decision) ?? 0) + 1);
        grouped.set(item.campaignId, byDecision);
      }
      const out: Array<{
        campaignId: string;
        decision: string;
        count: number;
      }> = [];
      for (const [campaignId, byDecision] of grouped) {
        for (const [decision, count] of byDecision) {
          out.push({ campaignId, decision, count });
        }
      }
      return out;
    }
    if (sql.includes('GROUP BY "decision"')) {
      const campaignId = params[0] as string;
      const byDecision = new Map<string, number>();
      for (const item of itemRepo.rows as AccessReviewItem[]) {
        if (item.campaignId !== campaignId) continue;
        byDecision.set(item.decision, (byDecision.get(item.decision) ?? 0) + 1);
      }
      return [...byDecision.entries()].map(([decision, count]) => ({
        decision,
        count,
      }));
    }
    throw new Error(`unexpected SQL in test double: ${sql.slice(0, 80)}`);
  });

  const manager = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === AccessReviewCampaign) return campaignRepo;
      if (entity === AccessReviewItem) return itemRepo;
      if (entity === EmployeeGrant) return grantRepo;
      throw new Error("unexpected entity in test manager");
    }),
    query,
  };

  const restore = (target: any[], snapshot: any[]) => {
    target.splice(0, target.length, ...snapshot);
  };

  const dataSource = {
    query,
    transaction: jest.fn(
      async (work: (m: typeof manager) => Promise<unknown>) => {
        // 行级浅快照：回调抛错时还原，等价于事务回滚（真实隔离/锁不在此模拟）。
        const snapshot = {
          campaigns: campaignRepo.rows.map((row: any) => ({ ...row })),
          items: itemRepo.rows.map((row: any) => ({ ...row })),
          grants: grantRepo.rows.map((row: any) => ({ ...row })),
        };
        try {
          return await work(manager);
        } catch (err) {
          restore(campaignRepo.rows, snapshot.campaigns);
          restore(itemRepo.rows, snapshot.items);
          restore(grantRepo.rows, snapshot.grants);
          throw err;
        }
      },
    ),
  };

  const audit = { log: jest.fn(async () => undefined) };
  const service = new AccessReviewService(
    campaignRepo as never,
    itemRepo as never,
    dataSource as never,
    audit as never,
  );

  return { service, campaignRepo, itemRepo, grantRepo, dataSource, audit };
}

async function expectAccessError(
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

function campaignRow(
  repo: ReturnType<typeof makeHarness>["campaignRepo"],
  id = CAMPAIGN_ID,
): AccessReviewCampaign {
  return (repo.rows as AccessReviewCampaign[]).find((row) => row.id === id)!;
}

function itemRow(
  repo: ReturnType<typeof makeHarness>["itemRepo"],
  id = ITEM_ID,
): AccessReviewItem {
  return (repo.rows as AccessReviewItem[]).find((row) => row.id === id)!;
}

describe("AccessReviewService", () => {
  it("创建：trim 名称/描述、落 draft 并快照创建人；非 ADMIN 403 且不落库", async () => {
    const { service, campaignRepo, audit } = makeHarness();

    const created = await service.create(ADMIN, {
      name: "  2026 Q4 数字员工授权复核  ",
      description: "  季度复核  ",
      dueAt: "2027-01-31T00:00:00.000Z",
    });

    expect(created).toMatchObject({
      name: "2026 Q4 数字员工授权复核",
      description: "季度复核",
      status: "draft",
      createdByUserId: ADMIN.id,
      createdByUsername: ADMIN.username,
      startedAt: null,
      completedAt: null,
    });
    expect(created.dueAt?.toISOString()).toBe("2027-01-31T00:00:00.000Z");
    expect(created.itemCounts).toEqual({
      total: 0,
      pending: 0,
      keep: 0,
      revoke: 0,
    });
    expect(campaignRepo.rows).toHaveLength(1);
    expect(campaignRow(campaignRepo, created.id).status).toBe("draft");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "access_review.create",
        resource: "access_review",
        resourceId: created.id,
        userId: ADMIN.id,
      }),
    );

    await expectAccessError(
      service.create(REGULAR, { name: "越权创建" }),
      "ACCESS_REVIEW_FORBIDDEN",
      403,
    );
    expect(campaignRepo.rows).toHaveLength(1);
  });

  it("列表：status 过滤 + createdAt DESC 分页，回显 total/page/totalPages", async () => {
    const { service } = makeHarness({
      campaigns: [
        seedCampaign({
          id: CAMPAIGN_ID,
          status: "active",
          createdAt: new Date("2026-12-20T00:00:00Z"),
        }),
        seedCampaign({
          id: CAMPAIGN_2,
          status: "active",
          createdAt: new Date("2026-12-22T00:00:00Z"),
        }),
        seedCampaign({
          id: CAMPAIGN_3,
          status: "draft",
          createdAt: new Date("2026-12-24T00:00:00Z"),
        }),
      ],
      items: [
        seedItem({ id: ITEM_ID, campaignId: CAMPAIGN_2, decision: "pending" }),
        seedItem({
          id: ITEM_2,
          campaignId: CAMPAIGN_2,
          grantId: GRANT_2,
          decision: "keep",
        }),
        seedItem({
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          campaignId: CAMPAIGN_3,
          grantId: GRANT_3,
          decision: "revoke",
        }),
      ],
    });

    const filtered = await service.list({
      page: 1,
      pageSize: 1,
      status: "active" as AccessReviewCampaignStatus,
    });
    expect(filtered.total).toBe(2);
    expect(filtered.totalPages).toBe(2);
    expect(filtered.items.map((row) => row.id)).toEqual([CAMPAIGN_2]);
    // 列表行带整页批量计数（一次 GROUP BY，非 N+1）。
    expect(filtered.items[0].itemCounts).toEqual({
      total: 2,
      pending: 1,
      keep: 1,
      revoke: 0,
    });

    const all = await service.list({ page: 2, pageSize: 2 });
    expect(all.total).toBe(3);
    expect(all.items.map((row) => row.id)).toEqual([CAMPAIGN_ID]);
    expect(all.items[0].itemCounts).toEqual({
      total: 0,
      pending: 0,
      keep: 0,
      revoke: 0,
    });
  });

  it("详情：活动 + 快照项按 employeeName 升序 + 全量 itemCounts；不存在 404", async () => {
    const { service } = makeHarness({
      campaigns: [seedCampaign({ status: "active" })],
      items: [
        seedItem({
          id: ITEM_2,
          grantId: GRANT_2,
          employeeName: "研发小强",
          decision: "keep",
        }),
        seedItem({
          id: ITEM_ID,
          employeeName: "财务小美",
          decision: "pending",
        }),
      ],
    });

    const detail = await service.detail(CAMPAIGN_ID);
    expect(detail.campaign.id).toBe(CAMPAIGN_ID);
    expect(detail.items.map((row) => row.employeeName)).toEqual([
      "研发小强",
      "财务小美",
    ]);
    expect(detail.campaign.itemCounts).toEqual({
      total: 2,
      pending: 1,
      keep: 1,
      revoke: 0,
    });

    await expectAccessError(
      service.detail(CAMPAIGN_2),
      "ACCESS_REVIEW_NOT_FOUND",
      404,
    );
  });

  it("启动：draft→active 并只快照 active 授权（身份/收窄/边界/到期时间逐列复制）", async () => {
    const expiryAt = new Date("2027-06-30T00:00:00Z");
    const { service, campaignRepo, itemRepo, grantRepo, audit } = makeHarness({
      campaigns: [seedCampaign({ status: "draft" })],
      grants: [
        seedGrant({
          id: GRANT_ID,
          employeeId: EMPLOYEE_ID,
          userId: 2,
          capabilitySubset: ["finance.read"],
          scopeJson: { projects: ["p1"] },
          expiryAt,
        }),
        seedGrant({
          id: GRANT_2,
          employeeId: EMPLOYEE_2,
          userId: 3,
          status: "revoked",
        }),
        seedGrant({
          id: GRANT_3,
          employeeId: EMPLOYEE_3,
          userId: null,
        }),
      ],
      employees: [
        { id: EMPLOYEE_ID, name: "财务小美" },
        { id: EMPLOYEE_2, name: "已撤销员工" },
        { id: EMPLOYEE_3, name: "系统岗" },
      ],
      users: [
        { id: 2, username: "alice" },
        { id: 3, username: "bob" },
      ],
    });

    const result = await service.start(ADMIN, CAMPAIGN_ID);

    expect(result.campaign.status).toBe("active");
    expect(result.campaign.startedAt).toBeInstanceOf(Date);
    expect(result.campaign.itemCounts).toEqual(result.counts);
    expect(result.counts).toEqual({
      total: 2,
      pending: 2,
      keep: 0,
      revoke: 0,
    });

    const rows = itemRepo.rows as AccessReviewItem[];
    expect(rows.map((row) => row.grantId).sort()).toEqual(
      [GRANT_ID, GRANT_3].sort(),
    );
    const primary = rows.find((row) => row.grantId === GRANT_ID)!;
    expect(primary).toMatchObject({
      campaignId: CAMPAIGN_ID,
      employeeId: EMPLOYEE_ID,
      employeeName: "财务小美",
      userId: 2,
      userName: "alice",
      capabilitySubset: ["finance.read"],
      scopeJson: { projects: ["p1"] },
      decision: "pending",
    });
    expect(primary.expiryAt?.toISOString()).toBe(expiryAt.toISOString());
    const systemRow = rows.find((row) => row.grantId === GRANT_3)!;
    expect(systemRow.userId).toBeNull();
    expect(systemRow.userName).toBeNull();

    // 快照不修改源授权。
    expect(
      (grantRepo.rows as GrantRow[]).find((row) => row.id === GRANT_ID)?.status,
    ).toBe("active");
    expect(campaignRow(campaignRepo).status).toBe("active");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "access_review.start",
        resourceId: CAMPAIGN_ID,
        detail: { itemCount: 2 },
      }),
    );
  });

  it("启动空范围：ACCESS_REVIEW_EMPTY_SCOPE 409，事务回滚保持 draft 且不写审计", async () => {
    const { service, campaignRepo, itemRepo, audit } = makeHarness({
      campaigns: [seedCampaign({ status: "draft" })],
      grants: [seedGrant({ status: "revoked" })],
      employees: [{ id: EMPLOYEE_ID, name: "财务小美" }],
      users: [{ id: 2, username: "alice" }],
    });

    await expectAccessError(
      service.start(ADMIN, CAMPAIGN_ID),
      "ACCESS_REVIEW_EMPTY_SCOPE",
      409,
    );
    expect(campaignRow(campaignRepo).status).toBe("draft");
    expect(campaignRow(campaignRepo).startedAt).toBeNull();
    expect(itemRepo.rows).toHaveLength(0);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("重复启动：非 draft 一律 ACCESS_REVIEW_INVALID_STATE 409", async () => {
    for (const status of [
      "active",
      "completed",
      "cancelled",
    ] as AccessReviewCampaignStatus[]) {
      const { service, audit } = makeHarness({
        campaigns: [seedCampaign({ status })],
      });
      await expectAccessError(
        service.start(ADMIN, CAMPAIGN_ID),
        "ACCESS_REVIEW_INVALID_STATE",
        409,
      );
      expect(audit.log).not.toHaveBeenCalled();
    }
  });

  it("keep 裁决：pending→keep 条件写、不触碰授权、重复裁决 409", async () => {
    const { service, itemRepo, grantRepo, audit } = makeHarness({
      campaigns: [seedCampaign({ status: "active" })],
      items: [seedItem({ decision: "pending" })],
      grants: [seedGrant({ status: "active" })],
      employees: [{ id: EMPLOYEE_ID, name: "财务小美" }],
      users: [{ id: 2, username: "alice" }],
    });

    const result = await service.decide(ADMIN, CAMPAIGN_ID, ITEM_ID, {
      decision: "keep",
      note: "  业务仍需要  ",
    });

    expect(result.item).toMatchObject({
      id: ITEM_ID,
      decision: "keep",
      decidedByUserId: ADMIN.id,
      decidedByUsername: ADMIN.username,
      note: "业务仍需要",
    });
    expect(result.item.decidedAt).toBeInstanceOf(Date);
    expect(result.counts).toEqual({
      total: 1,
      pending: 0,
      keep: 1,
      revoke: 0,
    });
    const grant = (grantRepo.rows as GrantRow[]).find(
      (row) => row.id === GRANT_ID,
    )!;
    expect(grant.status).toBe("active");
    expect(grant.revokedAt ?? null).toBeNull();
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "access_review.item_decided",
        resource: "access_review",
        resourceId: CAMPAIGN_ID,
        detail: expect.objectContaining({ decision: "keep", itemId: ITEM_ID }),
      }),
    );

    await expectAccessError(
      service.decide(ADMIN, CAMPAIGN_ID, ITEM_ID, { decision: "keep" }),
      "ACCESS_REVIEW_INVALID_STATE",
      409,
    );
    expect(itemRow(itemRepo).decision).toBe("keep");
  });

  it("revoke 成功：同事务撤销授权（写 revokedAt）并写 item_decided + employee.grant.revoke", async () => {
    const { service, itemRepo, grantRepo, audit } = makeHarness({
      campaigns: [seedCampaign({ status: "active" })],
      items: [seedItem({ decision: "pending" })],
      grants: [seedGrant({ status: "active" })],
      employees: [{ id: EMPLOYEE_ID, name: "财务小美" }],
      users: [{ id: 2, username: "alice" }],
    });

    const result = await service.decide(ADMIN, CAMPAIGN_ID, ITEM_ID, {
      decision: "revoke",
    });

    expect(result.item.decision).toBe("revoke");
    expect(result.counts).toEqual({
      total: 1,
      pending: 0,
      keep: 0,
      revoke: 1,
    });
    const grant = (grantRepo.rows as GrantRow[]).find(
      (row) => row.id === GRANT_ID,
    )!;
    expect(grant.status).toBe("revoked");
    expect(grant.revokedAt).toBeInstanceOf(Date);
    expect(grant.revokedAt).toBe(result.item.decidedAt);
    expect(itemRow(itemRepo).decision).toBe("revoke");

    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "access_review.item_decided",
        detail: expect.objectContaining({
          decision: "revoke",
          grantId: GRANT_ID,
        }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.grant.revoke",
        resource: "employee",
        resourceId: GRANT_ID,
        detail: {
          employeeId: EMPLOYEE_ID,
          userId: 2,
          status: "revoked",
        },
      }),
    );
    expect(audit.log).toHaveBeenCalledTimes(2);
  });

  it("revoke 冲突：目标授权已非 active → ACCESS_REVIEW_GRANT_NOT_ACTIVE 409，复核项保持 pending", async () => {
    const { service, itemRepo, audit } = makeHarness({
      campaigns: [seedCampaign({ status: "active" })],
      items: [seedItem({ decision: "pending" })],
      grants: [
        seedGrant({
          status: "revoked",
          revokedAt: new Date("2026-12-01T00:00:00Z"),
        }),
      ],
      employees: [{ id: EMPLOYEE_ID, name: "财务小美" }],
      users: [{ id: 2, username: "alice" }],
    });

    await expectAccessError(
      service.decide(ADMIN, CAMPAIGN_ID, ITEM_ID, { decision: "revoke" }),
      "ACCESS_REVIEW_GRANT_NOT_ACTIVE",
      409,
    );
    expect(itemRow(itemRepo).decision).toBe("pending");
    expect(itemRow(itemRepo).decidedAt).toBeNull();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("完成：active→completed 允许 pending 并返回计数；重复完成 409", async () => {
    const { service, campaignRepo, audit } = makeHarness({
      campaigns: [seedCampaign({ status: "active" })],
      items: [
        seedItem({ id: ITEM_ID, decision: "pending" }),
        seedItem({ id: ITEM_2, grantId: GRANT_2, decision: "keep" }),
      ],
    });

    const result = await service.complete(ADMIN, CAMPAIGN_ID);
    expect(result.campaign.status).toBe("completed");
    expect(result.campaign.completedAt).toBeInstanceOf(Date);
    expect(result.campaign.itemCounts).toEqual({
      total: 2,
      pending: 1,
      keep: 1,
      revoke: 0,
    });
    expect(result.pendingCount).toBe(1);
    expect(campaignRow(campaignRepo).status).toBe("completed");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "access_review.complete",
        resourceId: CAMPAIGN_ID,
        detail: { pendingCount: 1 },
      }),
    );

    await expectAccessError(
      service.complete(ADMIN, CAMPAIGN_ID),
      "ACCESS_REVIEW_INVALID_STATE",
      409,
    );
  });

  it("取消：draft / active 可取消；completed 409；非 ADMIN 403", async () => {
    for (const status of ["draft", "active"] as AccessReviewCampaignStatus[]) {
      const { service, campaignRepo, audit } = makeHarness({
        campaigns: [seedCampaign({ status })],
      });
      const cancelled = await service.cancel(ADMIN, CAMPAIGN_ID);
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.itemCounts).toEqual({
        total: 0,
        pending: 0,
        keep: 0,
        revoke: 0,
      });
      expect(campaignRow(campaignRepo).status).toBe("cancelled");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "access_review.cancel",
          resourceId: CAMPAIGN_ID,
          detail: { previousStatus: status },
        }),
      );
    }

    const completed = makeHarness({
      campaigns: [seedCampaign({ status: "completed" })],
    });
    await expectAccessError(
      completed.service.cancel(ADMIN, CAMPAIGN_ID),
      "ACCESS_REVIEW_INVALID_STATE",
      409,
    );

    const denied = makeHarness({
      campaigns: [seedCampaign({ status: "draft" })],
    });
    await expectAccessError(
      denied.service.cancel(REGULAR, CAMPAIGN_ID),
      "ACCESS_REVIEW_FORBIDDEN",
      403,
    );
    expect(campaignRow(denied.campaignRepo).status).toBe("draft");
  });

  it("审计 fail-open：审计抛错不改变 create / revoke 的业务成功语义", async () => {
    const { service, grantRepo, audit } = makeHarness({
      campaigns: [seedCampaign({ status: "active" })],
      items: [seedItem({ decision: "pending" })],
      grants: [seedGrant({ status: "active" })],
      employees: [{ id: EMPLOYEE_ID, name: "财务小美" }],
      users: [{ id: 2, username: "alice" }],
    });
    audit.log.mockRejectedValue(new Error("audit down"));

    const created = await service.create(ADMIN, { name: "审计故障下的创建" });
    expect(created.status).toBe("draft");

    const result = await service.decide(ADMIN, CAMPAIGN_ID, ITEM_ID, {
      decision: "revoke",
    });
    expect(result.item.decision).toBe("revoke");
    expect(
      (grantRepo.rows as GrantRow[]).find((row) => row.id === GRANT_ID)?.status,
    ).toBe("revoked");
  });

  it("定位失败：活动不存在 / 复核项不属于该活动 → 404", async () => {
    const missing = makeHarness();
    await expectAccessError(
      missing.service.decide(ADMIN, CAMPAIGN_ID, ITEM_ID, { decision: "keep" }),
      "ACCESS_REVIEW_NOT_FOUND",
      404,
    );
    await expectAccessError(
      missing.service.complete(ADMIN, CAMPAIGN_ID),
      "ACCESS_REVIEW_NOT_FOUND",
      404,
    );
    await expectAccessError(
      missing.service.cancel(ADMIN, CAMPAIGN_ID),
      "ACCESS_REVIEW_NOT_FOUND",
      404,
    );

    const otherCampaign = makeHarness({
      campaigns: [seedCampaign({ status: "active" })],
      items: [seedItem({ id: ITEM_ID, campaignId: CAMPAIGN_2 })],
    });
    await expectAccessError(
      otherCampaign.service.decide(ADMIN, CAMPAIGN_ID, ITEM_ID, {
        decision: "keep",
      }),
      "ACCESS_REVIEW_ITEM_NOT_FOUND",
      404,
    );
  });
});
