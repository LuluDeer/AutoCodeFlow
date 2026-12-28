/**
 * 员工归档停机（offboarding）切片单测：假仓储 + 假 DataSource，不连真库。
 *
 * 覆盖：
 *  - onArchive 六步副作用各一次（章程停用 / 请示转人工 / 委派取消且正文保留 /
 *    工作项迁 blocked / 租约置过期 / 授权撤销）；
 *  - 幂等：跑两次，第二次全 0，且 append-only 事件不翻倍；
 *  - 员工不存在 → 既有 EMPLOYEE_NOT_FOUND；
 *  - checklist 每个数字与假仓储行数逐一对齐，且与 onArchive 的六步计数相等
 *    （「盘点说什么、停机就改什么」）；
 *  - 归档员工不出现在 scanDueCharters 的扫描结果里（防御性双保险）；
 *  - 状态查询失败时回退到只看 charter.enabled（不静默停整轮）；
 *  - OPEN_WORK_ITEM_STATES 与状态机终态互补的不变量。
 *
 * **验收级别：单测 / 内存替身**。这里证明的是分支逻辑成立，不证明 PG 上的
 * 条件写命中数、事务回滚与索引行为。
 */
import { FindOperator } from "typeorm";

import { isTerminalWorkItemState } from "../../objects/work-item-state-machine";
import type { WorkItemState } from "../../objects/entities/work-item.entity";
import { EmployeeDutyCharter } from "../../../employee-duty/entities/employee-duty-charter.entity";
import { EmployeeDutyRunnerService } from "../../../employee-duty/employee-duty-runner.service";
import { EmployeeDelegation } from "../../../employee-delegation/entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "../../../employee-delegation/entities/employee-delegation-event.entity";
import { EmployeeDecision } from "../../entities/employee-decision.entity";
import { EmployeeGrant } from "../../entities/employee-grant.entity";
import { Employee } from "../../entities/employee.entity";
import { EmployeeService } from "../../employee.service";
import { WorkItem } from "../../objects/entities/work-item.entity";
import { EmployeeQuotaLayer } from "../../quota-layers/entities/employee-quota-layer.entity";
import {
  DELEGATION_ARCHIVE_CANCEL_REASON,
  EMPLOYEE_ARCHIVED_REASON,
  EMPLOYEE_OFFBOARD_AUDIT_ACTION,
  EmployeeOffboardingService,
  OPEN_WORK_ITEM_STATES,
  WORK_ITEM_HANDOFF_REQUIRED_ACTION,
  WORK_ITEM_STATES_TO_BLOCK,
} from "../employee-offboarding.service";

const NOW = new Date("2026-12-26T00:00:00.000Z");

type Row = Record<string, any>;

/** 只把本切片用到的 FindOperator 分支实现出来：IN / IS NULL / NOT。 */
function matchCond(actual: unknown, cond: unknown): boolean {
  if (!(cond instanceof FindOperator)) return actual === cond;
  const value = cond.value as unknown;
  if (cond.type === "in") return (value as unknown[]).includes(actual);
  if (cond.type === "isNull") return actual === null || actual === undefined;
  // Not(IsNull()) 是「操作符套操作符」：内层自己再判一次。
  if (cond.type === "not") return !matchCond(actual, value);
  throw new Error("fake repository 未实现操作符: " + cond.type);
}

function matchWhere(row: Row, where: Row | Row[]): boolean {
  const clauses: Row[] = Array.isArray(where) ? where : [where];
  return clauses.some((clause) =>
    Object.entries(clause).every(([key, cond]) => matchCond(row[key], cond)),
  );
}

function makeFakeRepo(store: Row[]) {
  const updates: Array<{ where: Row; patch: Row }> = [];
  const inserts: Row[] = [];
  return {
    store,
    updates,
    inserts,
    async find(options: { where?: Row | Row[] } = {}): Promise<Row[]> {
      return store.filter((row) =>
        options.where ? matchWhere(row, options.where) : true,
      );
    },
    async findOne(options: { where?: Row | Row[] } = {}): Promise<Row | null> {
      return (
        store.find((row) =>
          options.where ? matchWhere(row, options.where) : true,
        ) ?? null
      );
    },
    async count(options: { where?: Row | Row[] } = {}): Promise<number> {
      return store.filter((row) =>
        options.where ? matchWhere(row, options.where) : true,
      ).length;
    },
    async update(where: Row, patch: Row) {
      updates.push({ where, patch });
      let affected = 0;
      for (const row of store) {
        if (!matchWhere(row, where)) continue;
        for (const [key, value] of Object.entries(patch)) {
          // SQL 表达式（version: () => "version + 1"）不进内存行：这里只验证
          // 条件写带了「版本自增」这个 patch 字段（见下面的断言）。
          if (typeof value === "function") continue;
          row[key] = value;
        }
        affected += 1;
      }
      return { affected };
    },
    async insert(values: Row) {
      inserts.push(values);
      store.push({ ...values });
      return { identifiers: [{ id: "event-" + store.length }] };
    },
  };
}

interface Seed {
  employees?: Row[];
  charters?: Row[];
  decisions?: Row[];
  delegations?: Row[];
  events?: Row[];
  workItems?: Row[];
  grants?: Row[];
  quotaLayers?: Row[];
  memories?: Row[];
  leaseCount?: number;
  /** ⑤ 置过期能命中的租约 id（第一次 onArchive 消费掉，第二次就是 0 行）。 */
  liveLeaseIds?: string[];
}

function makeHarness(seed: Seed = {}) {
  const repos = new Map<unknown, ReturnType<typeof makeFakeRepo>>([
    [Employee, makeFakeRepo(seed.employees ?? [])],
    [EmployeeDutyCharter, makeFakeRepo(seed.charters ?? [])],
    [EmployeeDecision, makeFakeRepo(seed.decisions ?? [])],
    [EmployeeDelegation, makeFakeRepo(seed.delegations ?? [])],
    [EmployeeDelegationEvent, makeFakeRepo(seed.events ?? [])],
    [WorkItem, makeFakeRepo(seed.workItems ?? [])],
    [EmployeeGrant, makeFakeRepo(seed.grants ?? [])],
    [EmployeeQuotaLayer, makeFakeRepo(seed.quotaLayers ?? [])],
  ]);
  const repoOf = (entity: unknown) => {
    const repo = repos.get(entity);
    if (!repo) throw new Error("fake DataSource 没有登记该实体");
    return repo;
  };
  // 租约那张表走 raw SQL（与生产同一套 join 口径），所以这里按 SQL 分派：
  // UPDATE … RETURNING 回「本轮命中行」并把它们标成已过期；COUNT 回当前有效数。
  // ⑦ 记忆归档同样走 raw SQL：按种子里归属本员工、active 的 role/team 记忆返回。
  const liveLeaseIds = [...(seed.liveLeaseIds ?? [])];
  const memoryRows = (seed.memories ?? []).filter(
    (row) =>
      row.employeeId === EMP &&
      row.status === "active" &&
      ["role", "team"].includes(row.scope),
  );
  const query = jest.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('"memory"')) {
      return memoryRows.map((row) => ({ id: row.id }));
    }
    if (sql.trimStart().toUpperCase().startsWith("UPDATE")) {
      const rows = liveLeaseIds.map((id) => ({ id }));
      liveLeaseIds.length = 0;
      return rows;
    }
    return [{ n: seed.leaseCount ?? 0 }];
  });
  const dataSource = {
    getRepository: (entity: unknown) => repoOf(entity),
    query,
    transaction: async (cb: (manager: unknown) => Promise<unknown>) =>
      cb({
        getRepository: (entity: unknown) => repoOf(entity),
        query,
      }),
  };
  return { dataSource, repoOf, query, liveLeaseIds };
}

/** 交接痕迹的假审计（真实现落 audit_logs，这里只验「写了什么」）。 */
function makeAudit() {
  return { log: jest.fn(async (_payload: Row) => undefined) };
}

function makeService(seed: Seed = {}, withAudit = true) {
  const harness = makeHarness(seed);
  const audit = makeAudit();
  const service = new EmployeeOffboardingService(
    harness.dataSource as never,
    withAudit ? (audit as never) : null,
  );
  return { service, audit, ...harness };
}

const EMP = "e0000000-0000-4000-8000-000000000001";

describe("EmployeeOffboardingService.onArchive 三步停机", () => {
  it("章程停用 / 请示转人工 / 委派取消各一次，交接正文原样保留", async () => {
    const { service, repoOf } = makeService({
      employees: [{ id: EMP, status: "archived" }],
      charters: [
        { id: "c-open", employeeId: EMP, enabled: true, version: 3 },
        { id: "c-off", employeeId: EMP, enabled: false, version: 1 },
        { id: "c-other", employeeId: "other", enabled: true, version: 1 },
      ],
      decisions: [
        {
          id: "d-open",
          employeeId: EMP,
          status: "proposed",
          needsHuman: false,
        },
        {
          id: "d-human",
          employeeId: EMP,
          status: "proposed",
          needsHuman: true,
        },
        { id: "d-done", employeeId: EMP, status: "decided", needsHuman: false },
      ],
      delegations: [
        {
          id: "dl-out",
          fromEmployeeId: EMP,
          toEmployeeId: "other",
          status: "pending",
          version: 2,
          handoffNote: "把季度对账交给对方，口径见附件",
          rejectReason: null,
        },
        {
          id: "dl-in",
          fromEmployeeId: "other",
          toEmployeeId: EMP,
          status: "accepted",
          version: 5,
          handoffNote: "接手的月度报表收尾",
          rejectReason: null,
        },
        {
          id: "dl-done",
          fromEmployeeId: EMP,
          toEmployeeId: "other",
          status: "completed",
          version: 9,
          handoffNote: "已交付",
          rejectReason: null,
        },
      ],
    });

    const result = await service.onArchive(EMP, NOW);

    expect(result).toMatchObject({
      employeeId: EMP,
      archivedAt: NOW.toISOString(),
      chartersDisabled: 1,
      decisionsMarkedNeedsHuman: 1,
      delegationsCancelled: 2,
      delegationEventsAppended: 2,
    });

    // ① 章程：只有 enabled=true 那一行被关，version 走 SQL 自增表达式。
    const charters = repoOf(EmployeeDutyCharter);
    expect(charters.store.find((r) => r.id === "c-open")!.enabled).toBe(false);
    expect(charters.store.find((r) => r.id === "c-other")!.enabled).toBe(true);
    expect(typeof charters.updates[0].patch.version).toBe("function");

    // ② 请示：只把 needs_human=false 的 proposed 翻成 true。
    const decisions = repoOf(EmployeeDecision).store;
    expect(decisions.find((r) => r.id === "d-open")!.needsHuman).toBe(true);
    expect(decisions.find((r) => r.id === "d-done")!.needsHuman).toBe(false);

    // ③ 委派：双向计入，正文不清空，原因写既有 reason 列。
    const delegations = repoOf(EmployeeDelegation).store;
    const out = delegations.find((r) => r.id === "dl-out")!;
    const inbound = delegations.find((r) => r.id === "dl-in")!;
    expect(out.status).toBe("cancelled");
    expect(inbound.status).toBe("cancelled");
    expect(out.handoffNote).toBe("把季度对账交给对方，口径见附件");
    expect(inbound.handoffNote).toBe("接手的月度报表收尾");
    expect(out.rejectReason).toBe(DELEGATION_ARCHIVE_CANCEL_REASON);
    expect(delegations.find((r) => r.id === "dl-done")!.status).toBe(
      "completed",
    );

    // 事件与被取消的两行一一对应，动作与说明固定。
    const events = repoOf(EmployeeDelegationEvent).store;
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.delegationId).sort()).toEqual([
      "dl-in",
      "dl-out",
    ]);
    expect(events.every((e) => e.action === "cancel")).toBe(true);
    expect(
      events.every((e) => e.note === DELEGATION_ARCHIVE_CANCEL_REASON),
    ).toBe(true);
  });

  it("重复归档幂等：第二次全 0，事件不翻倍", async () => {
    const { service, repoOf } = makeService({
      employees: [{ id: EMP, status: "published" }],
      charters: [{ id: "c-open", employeeId: EMP, enabled: true, version: 1 }],
      decisions: [
        {
          id: "d-open",
          employeeId: EMP,
          status: "proposed",
          needsHuman: false,
        },
      ],
      delegations: [
        {
          id: "dl-out",
          fromEmployeeId: EMP,
          toEmployeeId: "other",
          status: "pending",
          version: 1,
          handoffNote: "交接正文",
          rejectReason: null,
        },
      ],
    });

    const first = await service.onArchive(EMP, NOW);
    const second = await service.onArchive(EMP, NOW);

    expect(first).toMatchObject({
      chartersDisabled: 1,
      decisionsMarkedNeedsHuman: 1,
      delegationsCancelled: 1,
      delegationEventsAppended: 1,
    });
    expect(second).toMatchObject({
      chartersDisabled: 0,
      decisionsMarkedNeedsHuman: 0,
      delegationsCancelled: 0,
      delegationEventsAppended: 0,
    });
    expect(repoOf(EmployeeDelegationEvent).store).toHaveLength(1);
    expect(repoOf(EmployeeDelegation).store[0].status).toBe("cancelled");
  });

  it("员工不存在 → 既有 EMPLOYEE_NOT_FOUND（不给假成功回执）", async () => {
    const { service } = makeService({ employees: [] });
    await expect(service.onArchive(EMP, NOW)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
  });
});

describe("EmployeeOffboardingService.checklist 只读盘点", () => {
  it("盘点数字与假仓储行数逐一对应，且不产生任何写", async () => {
    const { service, repoOf } = makeService({
      employees: [{ id: EMP, status: "published" }],
      workItems: [
        { id: "w1", employeeId: EMP, state: "created" },
        { id: "w2", employeeId: EMP, state: "running" },
        { id: "w3", employeeId: EMP, state: "done" },
        { id: "w4", employeeId: EMP, state: "cancelled" },
        { id: "w5", employeeId: "other", state: "running" },
      ],
      delegations: [
        {
          id: "dl1",
          fromEmployeeId: EMP,
          toEmployeeId: "x",
          status: "pending",
        },
        {
          id: "dl2",
          fromEmployeeId: "x",
          toEmployeeId: EMP,
          status: "accepted",
        },
        {
          id: "dl3",
          fromEmployeeId: EMP,
          toEmployeeId: "x",
          status: "cancelled",
        },
      ],
      decisions: [
        { id: "d1", employeeId: EMP, status: "proposed" },
        { id: "d2", employeeId: EMP, status: "applied" },
      ],
      charters: [
        { id: "c1", employeeId: EMP, enabled: true },
        { id: "c2", employeeId: EMP, enabled: false },
      ],
      grants: [
        { id: "g1", employeeId: EMP, status: "active", parentGrantId: null },
        { id: "g2", employeeId: EMP, status: "revoked", parentGrantId: null },
        {
          id: "g3",
          employeeId: "other",
          status: "active",
          parentGrantId: null,
        },
      ],
      quotaLayers: [
        // scope_id 是 varchar：employee 层存小写 uuid。
        { id: "q1", scope: "employee", scopeId: EMP },
        { id: "q2", scope: "node", scopeId: EMP },
        { id: "q3", scope: "user", scopeId: "42" },
      ],
      leaseCount: 3,
    });

    const checklist = await service.checklist(EMP, NOW);

    expect(checklist).toEqual({
      employeeId: EMP,
      status: "published",
      openWorkItems: 2, // created + running（done / cancelled 是终态）
      openDelegations: 2, // pending（委派方）+ accepted（接收方）
      pendingDecisions: 1,
      enabledCharters: 1,
      activeGrants: 1, // 只算 active 且属于本员工
      liveLeases: 3,
      quotaLayers: 1, // 只认 scope=employee 那一层（node / user 层归不到员工）
      activeLeases: 3,
    });
    // 只读：会被 onArchive 写的表一行都没动。
    expect(repoOf(EmployeeDelegation).updates).toHaveLength(0);
    expect(repoOf(EmployeeDutyCharter).updates).toHaveLength(0);
    expect(repoOf(EmployeeDecision).updates).toHaveLength(0);
    expect(repoOf(EmployeeDelegationEvent).inserts).toHaveLength(0);
    expect(repoOf(WorkItem).updates).toHaveLength(0);
    expect(repoOf(EmployeeGrant).updates).toHaveLength(0);
    expect(repoOf(EmployeeQuotaLayer).updates).toHaveLength(0);
  });

  it("员工不存在 → 既有 EMPLOYEE_NOT_FOUND", async () => {
    const { service } = makeService({ employees: [] });
    await expect(service.checklist(EMP, NOW)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
  });
});

describe("EmployeeOffboardingService.onArchive ④⑤⑥ 三张表的停机", () => {
  const SLA_LATER = new Date("2026-12-27T00:00:00.000Z");

  /** 三张表各留残留：2 个工作项 / 2 条租约 / 2 条授权（1 根 1 子）。 */
  function seedResidue(): Seed {
    return {
      employees: [{ id: EMP, status: "published" }],
      workItems: [
        { id: "w-running", employeeId: EMP, state: "running", slaAt: null },
        {
          id: "w-assigned",
          employeeId: EMP,
          state: "assigned",
          slaAt: SLA_LATER,
        },
        { id: "w-blocked", employeeId: EMP, state: "blocked", slaAt: NOW },
        { id: "w-done", employeeId: EMP, state: "done", slaAt: null },
        { id: "w-other", employeeId: "other", state: "running", slaAt: null },
      ],
      grants: [
        {
          id: "g-root",
          employeeId: EMP,
          status: "active",
          parentGrantId: null,
        },
        {
          id: "g-child",
          employeeId: EMP,
          status: "active",
          parentGrantId: "g-root",
        },
        {
          id: "g-revoked",
          employeeId: EMP,
          status: "revoked",
          parentGrantId: null,
          revokedAt: SLA_LATER,
        },
        {
          id: "g-other",
          employeeId: "other",
          status: "active",
          parentGrantId: null,
        },
      ],
      liveLeaseIds: ["lease-1", "lease-2"],
      leaseCount: 2,
    };
  }

  it("工作项迁 blocked（带 sla_at）、租约置过期、授权撤销，交接事件逐条写", async () => {
    const { service, repoOf, query, audit } = makeService(seedResidue());

    const result = await service.onArchive(EMP, NOW);

    expect(result).toMatchObject({
      workItemsBlocked: 2,
      leasesReleased: 2,
      grantsRevoked: 2,
    });

    // ④ 工作项：只有非终态且非 blocked 的两行被迁；没有 SLA 的行补上停机时刻
    // （迁移 233 的 CHECK 要求 blocked 必须带 sla_at），已有 SLA 的行保持原值。
    const items = repoOf(WorkItem).store;
    expect(items.find((r) => r.id === "w-running")).toMatchObject({
      state: "blocked",
      slaAt: NOW,
    });
    expect(items.find((r) => r.id === "w-assigned")).toMatchObject({
      state: "blocked",
      slaAt: SLA_LATER,
    });
    expect(items.find((r) => r.id === "w-blocked")!.state).toBe("blocked");
    expect(items.find((r) => r.id === "w-done")!.state).toBe("done");
    expect(items.find((r) => r.id === "w-other")!.state).toBe("running");

    // ⑤ 租约：走 raw SQL（与盘点同一条 join 口径），参数是员工 id + 本次停机时刻。
    const expireCall = query.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE "resource_lease"'),
    );
    expect(expireCall).toBeDefined();
    expect(expireCall![1]).toEqual([EMP, NOW]);

    // ⑥ 授权：两趟写，先撤带父行的子行再撤根行（收窄触发器要求父行仍 active）。
    const grants = repoOf(EmployeeGrant).store;
    expect(grants.find((r) => r.id === "g-root")).toMatchObject({
      status: "revoked",
      revokedAt: NOW,
    });
    expect(grants.find((r) => r.id === "g-child")).toMatchObject({
      status: "revoked",
      revokedAt: NOW,
    });
    expect(grants.find((r) => r.id === "g-revoked")).toMatchObject({
      status: "revoked",
      revokedAt: SLA_LATER,
    });
    expect(grants.find((r) => r.id === "g-other")).toMatchObject({
      status: "active",
    });
    const grantUpdates = repoOf(EmployeeGrant).updates;
    expect(grantUpdates).toHaveLength(2);
    expect(grantUpdates[0].where.parentGrantId).toBeInstanceOf(FindOperator);
    expect(
      (grantUpdates[0].where.parentGrantId as FindOperator<unknown>).type,
    ).toBe("not");
    expect(
      (grantUpdates[1].where.parentGrantId as FindOperator<unknown>).type,
    ).toBe("isNull");

    // 交接痕迹：逐条 handoff_required（fromState 必须是真的那一格）+ 一条汇总。
    const logged = audit.log.mock.calls.map(([payload]) => payload);
    const handoffs = logged.filter(
      (entry) => entry.action === WORK_ITEM_HANDOFF_REQUIRED_ACTION,
    );
    expect(handoffs.map((entry) => entry.resourceId).sort()).toEqual([
      "w-assigned",
      "w-running",
    ]);
    expect(
      handoffs.every(
        (entry) =>
          entry.resource === "work_item" &&
          entry.detail?.toState === "blocked" &&
          entry.detail?.reason === EMPLOYEE_ARCHIVED_REASON,
      ),
    ).toBe(true);
    expect(
      handoffs.find((entry) => entry.resourceId === "w-assigned")!.detail
        ?.fromState,
    ).toBe("assigned");

    const summaries = logged.filter(
      (entry) => entry.action === EMPLOYEE_OFFBOARD_AUDIT_ACTION,
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0].detail).toMatchObject({
      reason: EMPLOYEE_ARCHIVED_REASON,
      workItemsBlocked: 2,
      leasesReleased: 2,
      grantsRevoked: 2,
    });
  });

  it("⑦ 归档该员工 active 的 role/team 共享记忆，回执与审计带 memoriesArchived", async () => {
    const { service, query, audit } = makeService({
      employees: [{ id: EMP, status: "published" }],
      memories: [
        { id: "m-role", employeeId: EMP, scope: "role", status: "active" },
        { id: "m-team", employeeId: EMP, scope: "team", status: "active" },
        // private / task 归属使用者，不在停机归档范围；已归档与其它员工记忆不命中。
        {
          id: "m-private",
          employeeId: EMP,
          scope: "private",
          status: "active",
        },
        {
          id: "m-archived",
          employeeId: EMP,
          scope: "role",
          status: "archived",
        },
        { id: "m-other", employeeId: "other", scope: "role", status: "active" },
      ],
    });

    const result = await service.onArchive(EMP, NOW);

    expect(result.memoriesArchived).toBe(2);
    const memSql = query.mock.calls
      .map(([sql]) => sql as string)
      .find((sql) => sql.includes('"memory"'));
    expect(memSql).toBeTruthy();
    expect(memSql).toContain("'role'");
    expect(memSql).toContain("'team'");

    const summaries = audit.log.mock.calls
      .map(([payload]) => payload)
      .filter((entry) => entry.action === EMPLOYEE_OFFBOARD_AUDIT_ACTION);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].detail).toMatchObject({ memoriesArchived: 2 });
  });

  it("无残留时零写：三张表一行不动，审计一行不写", async () => {
    const { service, repoOf, audit } = makeService({
      employees: [{ id: EMP, status: "archived" }],
      workItems: [{ id: "w-done", employeeId: EMP, state: "done" }],
      grants: [
        {
          id: "g-revoked",
          employeeId: EMP,
          status: "revoked",
          parentGrantId: null,
          revokedAt: NOW,
        },
      ],
      quotaLayers: [{ id: "q1", scope: "employee", scopeId: EMP }],
      leaseCount: 0,
    });

    const result = await service.onArchive(EMP, NOW);

    expect(result).toMatchObject({
      chartersDisabled: 0,
      decisionsMarkedNeedsHuman: 0,
      delegationsCancelled: 0,
      delegationEventsAppended: 0,
      workItemsBlocked: 0,
      leasesReleased: 0,
      grantsRevoked: 0,
    });
    expect(repoOf(WorkItem).updates).toHaveLength(0);
    expect(repoOf(EmployeeGrant).store[0]).toMatchObject({
      status: "revoked",
      revokedAt: NOW,
    });
    // 配额层停机不清（只报数提醒人工清理），所以这里一行都不该被碰。
    expect(repoOf(EmployeeQuotaLayer).updates).toHaveLength(0);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("幂等：跑两次，第二次三个数字全 0 且不追加交接事件", async () => {
    const { service, repoOf, audit } = makeService(seedResidue());

    const first = await service.onArchive(EMP, NOW);
    const loggedAfterFirst = audit.log.mock.calls.length;
    const itemsAfterFirst = JSON.stringify(repoOf(WorkItem).store);

    const second = await service.onArchive(EMP, NOW);

    expect(first).toMatchObject({
      workItemsBlocked: 2,
      leasesReleased: 2,
      grantsRevoked: 2,
    });
    expect(second).toMatchObject({
      chartersDisabled: 0,
      decisionsMarkedNeedsHuman: 0,
      delegationsCancelled: 0,
      delegationEventsAppended: 0,
      workItemsBlocked: 0,
      leasesReleased: 0,
      grantsRevoked: 0,
    });
    expect(JSON.stringify(repoOf(WorkItem).store)).toBe(itemsAfterFirst);
    expect(audit.log.mock.calls.length).toBe(loggedAfterFirst);
    expect(
      repoOf(EmployeeGrant).store.find((r) => r.id === "g-root")!.revokedAt,
    ).toBe(NOW);
  });

  it("checklist 与六步一一对应：盘点的数 == 停机真的改到的行数", async () => {
    const seed: Seed = {
      employees: [{ id: EMP, status: "published" }],
      charters: [{ id: "c1", employeeId: EMP, enabled: true }],
      decisions: [
        { id: "d1", employeeId: EMP, status: "proposed", needsHuman: false },
      ],
      delegations: [
        {
          id: "dl1",
          fromEmployeeId: EMP,
          toEmployeeId: "other",
          status: "pending",
          version: 1,
          handoffNote: "交接正文",
          rejectReason: null,
        },
      ],
      workItems: [
        { id: "w1", employeeId: EMP, state: "running", slaAt: null },
        { id: "w2", employeeId: EMP, state: "assigned", slaAt: null },
      ],
      grants: [
        { id: "g1", employeeId: EMP, status: "active", parentGrantId: null },
      ],
      quotaLayers: [{ id: "q1", scope: "employee", scopeId: EMP }],
      liveLeaseIds: ["l1", "l2"],
      leaseCount: 2,
    };
    const { service, repoOf } = makeService(seed);

    const checklist = await service.checklist(EMP, NOW);
    const result = await service.onArchive(EMP, NOW);

    expect(checklist.openWorkItems).toBe(result.workItemsBlocked);
    expect(checklist.openDelegations).toBe(result.delegationsCancelled);
    expect(checklist.pendingDecisions).toBe(result.decisionsMarkedNeedsHuman);
    expect(checklist.enabledCharters).toBe(result.chartersDisabled);
    expect(checklist.liveLeases).toBe(result.leasesReleased);
    expect(checklist.activeGrants).toBe(result.grantsRevoked);
    // 唯一没有对应步骤的一项：配额层停机不删，只报数。
    expect(checklist.quotaLayers).toBe(1);
    expect(repoOf(EmployeeQuotaLayer).store).toHaveLength(1);
  });

  it("审计写失败不回灌主链（停机照常生效）", async () => {
    const harness = makeHarness(seedResidue());
    const audit = {
      log: jest.fn(async () => {
        throw new Error("audit_logs down");
      }),
    };
    const service = new EmployeeOffboardingService(
      harness.dataSource as never,
      audit as never,
    );

    const result = await service.onArchive(EMP, NOW);

    expect(result).toMatchObject({
      workItemsBlocked: 2,
      leasesReleased: 2,
      grantsRevoked: 2,
    });
    expect(
      harness.repoOf(WorkItem).store.find((r) => r.id === "w-running")!.state,
    ).toBe("blocked");
    expect(audit.log).toHaveBeenCalled();
  });
});

describe("在办工作项状态集合的不变量", () => {
  it("OPEN_WORK_ITEM_STATES 正好是状态机里全部非终态", () => {
    const allStates: WorkItemState[] = [
      "created",
      "assigned",
      "running",
      "blocked",
      "escalated",
      "done",
      "failed",
      "cancelled",
    ];
    expect([...OPEN_WORK_ITEM_STATES].sort()).toEqual(
      allStates.filter((state) => !isTerminalWorkItemState(state)).sort(),
    );
  });

  it("停机源集合 = 在办集合去掉 blocked 自己", () => {
    expect([...WORK_ITEM_STATES_TO_BLOCK].sort()).toEqual(
      [...OPEN_WORK_ITEM_STATES].filter((state) => state !== "blocked").sort(),
    );
  });
});

describe("EmployeeDutyRunnerService.scanDueCharters 员工状态过滤", () => {
  function makeRunner(options: {
    charters: Row[];
    publishedEmployeeIds: string[];
    employeeLookupFails?: boolean;
  }) {
    const charterRepo = makeFakeRepo(options.charters);
    const employeeRepo = {
      async find(q: { where?: Row }) {
        if (options.employeeLookupFails) throw new Error("employee table down");
        const where = q.where ?? {};
        const ids = (
          (where.id as FindOperator<string[]> | undefined)?.value as
            string[] | undefined
        )?.map(String);
        return options.publishedEmployeeIds
          .filter((id) => !ids || ids.includes(id))
          .map((id) => ({ id }));
      },
    };
    const dataSource = {
      getRepository: (entity: unknown) =>
        entity === Employee ? employeeRepo : makeFakeRepo([]),
      query: jest.fn(async () => []),
    };
    const runner = new EmployeeDutyRunnerService(
      charterRepo as never,
      makeFakeRepo([]) as never,
      dataSource as never,
    );
    const runSpy = jest
      .spyOn(runner, "runCharter")
      .mockResolvedValue({ run: null, claimed: false });
    return { runner, runSpy };
  }

  const charters = [
    {
      id: "c-live",
      employeeId: "emp-live",
      enabled: true,
      lastRunAt: null,
      intervalMinutes: 30,
    },
    {
      id: "c-gone",
      employeeId: "emp-gone",
      enabled: true,
      lastRunAt: null,
      intervalMinutes: 30,
    },
    {
      id: "c-draft",
      employeeId: "emp-draft",
      enabled: true,
      lastRunAt: null,
      intervalMinutes: 30,
    },
  ];

  it("归档 / 草稿员工即使 charter 仍 enabled 也不被扫描", async () => {
    const { runner, runSpy } = makeRunner({
      charters,
      publishedEmployeeIds: ["emp-live"],
    });

    await runner.scanDueCharters(NOW);

    expect(runSpy.mock.calls.map((call) => call[0])).toEqual(["c-live"]);
  });

  it("员工状态查询失败 → 回退只看 charter.enabled，不静默停整轮", async () => {
    const { runner, runSpy } = makeRunner({
      charters,
      publishedEmployeeIds: [],
      employeeLookupFails: true,
    });

    await runner.scanDueCharters(NOW);

    expect(runSpy.mock.calls.map((call) => call[0])).toEqual([
      "c-live",
      "c-gone",
      "c-draft",
    ]);
  });
});

describe("EmployeeService.archive 接线", () => {
  function makeEmployeeService(onArchive: jest.Mock | null): {
    service: EmployeeService;
    employee: Row;
  } {
    const employee: Row = { id: EMP, status: "published" };
    const repo = {
      async findOne() {
        return employee;
      },
      async update(_where: Row, patch: Row) {
        // 条件写（status Not archived）在假仓储里恒命中一次。
        Object.assign(employee, patch);
        return { affected: 1 };
      },
    };
    const triggerRepo = {
      async update() {
        return { affected: 1 };
      },
    };
    const service = new EmployeeService(
      repo as never,
      {} as never,
      triggerRepo as never,
      {} as never,
      null,
      onArchive ? ({ onArchive } as never) : null,
    );
    return { service, employee };
  }

  it("归档后调用停机（不是只改 status），并把员工 id 传下去", async () => {
    const onArchive = jest.fn().mockResolvedValue({
      employeeId: EMP,
      archivedAt: NOW.toISOString(),
      chartersDisabled: 1,
      decisionsMarkedNeedsHuman: 1,
      delegationsCancelled: 1,
      delegationEventsAppended: 1,
    });
    const { service, employee } = makeEmployeeService(onArchive);

    await service.archive(EMP, null);

    expect(employee.status).toBe("archived");
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onArchive).toHaveBeenCalledWith(EMP);
  });

  it("停机抛错不阻断归档主链（status 已落库，抛 500 会误导重试）", async () => {
    const onArchive = jest.fn().mockRejectedValue(new Error("pg down"));
    const { service, employee } = makeEmployeeService(onArchive);

    await expect(service.archive(EMP, null)).resolves.toMatchObject({
      status: "archived",
    });
    expect(employee.status).toBe("archived");
  });

  it("停机面未装配时降级：归档照常成功，不抛错", async () => {
    const { service, employee } = makeEmployeeService(null);

    await expect(service.archive(EMP, null)).resolves.toMatchObject({
      status: "archived",
    });
    expect(employee.status).toBe("archived");
  });
});
