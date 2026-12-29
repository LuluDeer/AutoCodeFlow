import "reflect-metadata";

import { BadRequestException } from "@nestjs/common";
import {
  FindOperator,
  type DataSource,
  type EntityManager,
  type QueryRunner,
  type Repository,
} from "typeorm";

import type {
  ApiKeyUser,
  AuthUser,
} from "../../../common/interfaces/auth-user.interface";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type { Employee } from "../../employee/entities/employee.entity";
import type { EmployeeGrant } from "../../employee/entities/employee-grant.entity";
import type { WorkItemService } from "../../employee/objects/work-item.service";
import { UserRole, User } from "../../users/entities/user.entity";
import type {
  ProjectMember,
  ProjectRole,
} from "../../project/entities/project-member.entity";
import { EmployeeDelegationService } from "../../employee-delegation/delegation.service";
import { RoundtableDelegationLinkService } from "../../employee-delegation/roundtable-delegation-link.service";
import { EmployeeDelegation } from "../../employee-delegation/entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "../../employee-delegation/entities/employee-delegation-event.entity";
import type { RoundtableMinutes } from "../entities/roundtable-room.entity";
import { RoundtableRoom } from "../entities/roundtable-room.entity";
import { RoundtableParticipant } from "../entities/roundtable-participant.entity";
import { RoundtableTurn } from "../entities/roundtable-turn.entity";
import { RoundtableService } from "../roundtable.service";
import { AddRoundtableDelegationLinks1790000000455 } from "../../../migrations/1790000000455-AddRoundtableDelegationLinks";

/**
 * W59 圆桌决议 actionItem → 待受理委派闭环（内存替身，非真实 PG）。
 *
 * 覆盖：
 *  - 幂等：同一 (projectId, roomId, actionItemId) 重复点击返回同一委派 ID；
 *  - 并发唯一索引仲裁（23505）后回读胜者并幂等返回；
 *  - 无 ownerEmployeeId / 未知行动项 / conclusionId 不匹配 / 房间未结案 → 拒绝；
 *  - 跨项目越权 / 项目 viewer / 非成员 → 404 或 403；
 *  - 生成 pending 委派且保留人工受理闸（不直接 accepted）；
 *  - 圆桌详情回填 actionItemDelegations（徽标 / 双端互跳数据）。
 */

const ROOM_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ROOM_ID = "11111111-1111-4111-8111-111111111112";
const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EMP_SRE = "aaaa1111-1111-4111-8111-111111111111";
const EMP_DBA = "bbbb1111-1111-4111-8111-111111111111";
const EMP_QA = "cccc1111-1111-4111-8111-111111111111";
const TURN_ID = "dddd1111-1111-4111-8111-111111111111";
const CONCLUSION_ID = "a".repeat(64);

const ALICE: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};
const API_KEY: ApiKeyUser = {
  type: "apiKey",
  userId: ALICE.id,
  keyPrefix: "acf_w59",
  apiKeyId: 1,
  scope: "trigger",
};

function matchWhere<T extends Record<string, unknown>>(
  row: T,
  where: Record<string, unknown> | undefined,
): boolean {
  if (!where) return true;
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    const actual = row[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "in") {
        if (!(expected.value as unknown[]).includes(actual)) return false;
        continue;
      }
      if (expected.type === "equal") {
        if (actual !== expected.value) return false;
        continue;
      }
      return false;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function makeRepo<T extends { id?: unknown }>(
  initial: T[] = [],
  hooks: { onSave?: (row: T) => void } = {},
) {
  const rows: T[] = initial.map((r) => ({ ...r }));
  const repo = {
    rows,
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (row: T) => {
      hooks.onSave?.(row);
      const existing = rows.findIndex((r) => r.id === row.id);
      if (existing >= 0) rows[existing] = { ...row };
      else rows.push({ ...row });
      return row;
    }),
    insert: jest.fn(async (row: T) => {
      rows.push({ ...row });
      return { identifiers: [{ id: row.id }] };
    }),
    find: jest.fn(async (options?: { where?: Record<string, unknown> }) =>
      rows
        .filter((r) => matchWhere(r as Record<string, unknown>, options?.where))
        .map((r) => ({ ...r })),
    ),
    findOne: jest.fn(
      async (options: { where?: Record<string, unknown> }) =>
        rows.find((r) =>
          matchWhere(r as Record<string, unknown>, options?.where),
        ) ?? null,
    ),
    update: jest.fn(
      async (criteria: Record<string, unknown>, patch: Partial<T>) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchWhere(rows[i] as Record<string, unknown>, criteria)) {
            rows[i] = { ...rows[i], ...patch };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    count: jest.fn(
      async (options?: { where?: Record<string, unknown> }) =>
        rows.filter((r) =>
          matchWhere(r as Record<string, unknown>, options?.where),
        ).length,
    ),
  };
  return repo;
}

interface HarnessOptions {
  roomStatus?: "active" | "concluded" | "archived";
  actionItems?: RoundtableMinutes["actionItems"];
  participants?: Array<{ employeeId: string; sortOrder: number }>;
  memberships?: Array<{ projectId: string; userId: number; role: ProjectRole }>;
  grants?: Array<{ employeeId: string; userId: number }>;
  existingDelegation?: Partial<EmployeeDelegation> & { id: string };
  duplicateOnSave?: boolean;
  skipIdempotencyPrecheckOnce?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
  const actionItems: RoundtableMinutes["actionItems"] = opts.actionItems ?? [
    {
      id: "act-1",
      title: "Patch payment retry storm with idempotent ledger",
      ownerEmployeeId: EMP_DBA,
      ownerLabel: "DBA",
      priority: "high",
      sourceTurnId: TURN_ID,
    },
    {
      id: "act-2",
      title: "Unowned follow-up",
      ownerEmployeeId: null,
      ownerLabel: "Unassigned",
      priority: "medium",
      sourceTurnId: null,
    },
  ];
  const now = new Date("2026-12-29T10:00:00.000Z");
  const minutes: RoundtableMinutes = {
    schemaVersion: "roundtable-minutes.v1",
    roomId: ROOM_ID,
    title: "Payment retry storm review",
    topic: "Retry storm remediation",
    moderatorMode: "debate",
    roundsCompleted: 3,
    generatedAt: now.toISOString(),
    summary: "Consensus reached",
    consensus: ["Add idempotency keys"],
    dissents: [],
    risks: [],
    actionItems,
    participantStats: [],
    markdown: "# minutes",
    contentSha256: CONCLUSION_ID,
    scrubbed: true,
  };
  const roomStatus = opts.roomStatus ?? "concluded";
  const roomRow = {
    id: ROOM_ID,
    projectId: PROJECT_A,
    title: minutes.title,
    topic: minutes.topic,
    moderatorMode: "debate",
    maxRounds: 6,
    currentRound: 3,
    status: roomStatus,
    minutesJson: roomStatus === "active" ? null : minutes,
    minutesSha256: roomStatus === "active" ? null : CONCLUSION_ID,
    createdBy: ALICE.id,
    concludedAt: roomStatus === "active" ? null : now,
    createdAt: now,
    updatedAt: now,
  } as unknown as RoundtableRoom;

  const roomRepo = makeRepo<RoundtableRoom>([roomRow]);
  const participantRepo = makeRepo<RoundtableParticipant>(
    (
      opts.participants ?? [
        { employeeId: EMP_SRE, sortOrder: 0 },
        { employeeId: EMP_DBA, sortOrder: 1 },
        { employeeId: EMP_QA, sortOrder: 2 },
      ]
    ).map((p) => ({
      id: `${ROOM_ID}-${p.employeeId}`,
      roomId: ROOM_ID,
      employeeId: p.employeeId,
      roleLabel: "seat",
      displayName: p.employeeId,
      dispatchStatus: "idle",
      lastLatencyMs: null,
      turnCount: 1,
      sortOrder: p.sortOrder,
      createdAt: now,
    })) as RoundtableParticipant[],
  );
  const turnRepo = makeRepo<RoundtableTurn>([]);
  const membershipRows = (opts.memberships ?? []).map((m) => ({
    id: `pm-${m.projectId}-${m.userId}`,
    projectId: m.projectId,
    userId: m.userId,
    role: m.role,
    createdAt: now,
  })) as ProjectMember[];
  const projectMemberRepo = makeRepo<ProjectMember & { id?: string }>(
    membershipRows,
  );

  const employees = [
    {
      id: EMP_SRE,
      name: "SRE Lead",
      status: "published",
      projectId: PROJECT_A,
    },
    { id: EMP_DBA, name: "DBA", status: "published", projectId: PROJECT_A },
    { id: EMP_QA, name: "QA", status: "published", projectId: PROJECT_A },
  ];
  const employeeRepo = makeRepo<Employee & { id?: string }>(
    employees as unknown as (Employee & { id?: string })[],
  ) as ReturnType<typeof makeRepo<Employee & { id?: string }>> & {
    manager?: unknown;
  };

  const grants = (opts.grants ?? []).map((g) => ({
    id: `grant-${g.employeeId}-${g.userId}`,
    employeeId: g.employeeId,
    userId: g.userId,
    principalKind: "user",
    status: "active",
    expiryAt: null,
  }));
  const grantRepo = makeRepo<Record<string, unknown> & { id?: string }>(grants);

  const delegationRows: EmployeeDelegation[] = [];
  if (opts.existingDelegation) {
    const base: Partial<EmployeeDelegation> = {
      fromEmployeeId: EMP_SRE,
      toEmployeeId: EMP_DBA,
      fromUserId: ALICE.id,
      title: "Existing",
      handoffNote: "existing",
      expectedOutcome: null,
      status: "pending",
      workItemId: null,
      decidedByUserId: null,
      decidedAt: null,
      rejectReason: null,
      returnReason: null,
      dueAt: null,
      rootId: opts.existingDelegation.id,
      depth: 1,
      parentDelegationId: null,
      dispatchStatus: "pending_dispatch",
      orchestrationRunId: null,
      nodeRunId: null,
      dispatchedAt: null,
      dispatchLastError: null,
      deliverableIds: [],
      structuredContext: {},
      sourceSessionId: ROOM_ID,
      savedGraphId: null,
      roundtableProjectId: PROJECT_A,
      roundtableRoomId: ROOM_ID,
      roundtableTurnId: TURN_ID,
      roundtableActionItemId: "act-1",
      version: 1,
      createdAt: now,
      updatedAt: now,
      ...opts.existingDelegation,
    };
    delegationRows.push({
      ...base,
    } as EmployeeDelegation);
  }
  const delegationRepo = makeRepo<EmployeeDelegation>(delegationRows, {
    onSave: (row) => {
      if (!opts.duplicateOnSave) return;
      const duplicate = delegationRepo.rows.some(
        (r) =>
          r.id !== row.id &&
          r.roundtableRoomId === row.roundtableRoomId &&
          r.roundtableActionItemId === row.roundtableActionItemId,
      );
      if (duplicate) {
        throw Object.assign(
          new Error("duplicate key value violates unique constraint"),
          {
            code: "23505",
            constraint: "uq_employee_delegations_roundtable_action_item",
          },
        );
      }
    },
  });
  if (opts.skipIdempotencyPrecheckOnce) {
    const originalFindOne = delegationRepo.findOne;
    let skipped = false;
    delegationRepo.findOne = jest.fn(
      async (options: { where?: Record<string, unknown> }) => {
        const where = options?.where ?? {};
        if (
          !skipped &&
          typeof where.roundtableRoomId === "string" &&
          typeof where.roundtableActionItemId === "string"
        ) {
          skipped = true;
          return null;
        }
        return originalFindOne(options);
      },
    );
  }

  const eventRepo = makeRepo<EmployeeDelegationEvent>([]);
  const userRepo = makeRepo<User>([
    { id: ALICE.id, username: ALICE.username } as User,
    { id: BOB.id, username: BOB.username } as User,
    { id: ADMIN.id, username: ADMIN.username } as User,
  ]);
  const workItems = {
    create: jest.fn(async () => ({ deduped: false, row: { id: "wi-1" } })),
  } as unknown as WorkItemService;
  const auditLogs: AuditLogPayload[] = [];
  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const manager = {
    getRepository: (entity: unknown) => {
      const name =
        typeof entity === "function" ? (entity as { name?: string }).name : "";
      if (name === "EmployeeDelegationEvent") return eventRepo;
      return delegationRepo;
    },
  } as unknown as EntityManager;
  const dataSource = {
    getRepository: (entity: unknown) => {
      const name =
        typeof entity === "function" ? (entity as { name?: string }).name : "";
      return name === "User" ? userRepo : delegationRepo;
    },
    transaction: jest.fn(async (cb: (m: EntityManager) => Promise<unknown>) => {
      const snapshot = delegationRepo.rows.map((r) => ({ ...r }));
      try {
        return await cb(manager);
      } catch (err) {
        delegationRepo.rows.splice(0, delegationRepo.rows.length, ...snapshot);
        throw err;
      }
    }),
  } as unknown as DataSource;

  const delegationService = new EmployeeDelegationService(
    delegationRepo as unknown as Repository<EmployeeDelegation>,
    eventRepo as unknown as Repository<EmployeeDelegationEvent>,
    employeeRepo as unknown as Repository<Employee>,
    grantRepo as unknown as Repository<EmployeeGrant>,
    workItems,
    audit,
    dataSource,
    null,
    undefined,
  );

  const service = new RoundtableService(
    roomRepo as unknown as Repository<RoundtableRoom>,
    participantRepo as unknown as Repository<RoundtableParticipant>,
    turnRepo as unknown as Repository<RoundtableTurn>,
    projectMemberRepo as unknown as Repository<ProjectMember>,
    employeeRepo as unknown as Repository<Employee>,
    audit,
    null,
    delegationService,
    new RoundtableDelegationLinkService(
      delegationRepo as unknown as Repository<EmployeeDelegation>,
    ),
  );

  return {
    service,
    delegationService,
    roomRepo,
    participantRepo,
    delegationRepo,
    eventRepo,
    employeeRepo,
    auditLogs,
  };
}

describe("W59 roundtable action item → pending delegation", () => {
  it("creates a pending delegation with roundtable provenance, source session, deliverable and structured context", async () => {
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });

    const res = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );

    expect(res).toMatchObject({
      roomId: ROOM_ID,
      actionItemId: "act-1",
      conclusionId: CONCLUSION_ID,
      projectId: PROJECT_A,
      alreadyDelegated: false,
      delegationStatus: "pending",
    });
    expect(h.delegationRepo.rows).toHaveLength(1);
    const row = h.delegationRepo.rows[0];
    expect(row).toMatchObject({
      id: res.delegationId,
      fromEmployeeId: EMP_SRE,
      toEmployeeId: EMP_DBA,
      fromUserId: ALICE.id,
      status: "pending",
      rootId: res.delegationId,
      depth: 1,
      sourceSessionId: ROOM_ID,
      roundtableProjectId: PROJECT_A,
      roundtableRoomId: ROOM_ID,
      roundtableTurnId: TURN_ID,
      roundtableActionItemId: "act-1",
    });
    expect(row.deliverableIds).toEqual([`roundtable:${ROOM_ID}:act-1`]);
    expect(row.structuredContext).toMatchObject({
      source: "roundtable",
      roomId: ROOM_ID,
      projectId: PROJECT_A,
      conclusionId: CONCLUSION_ID,
      actionItemId: "act-1",
      ownerEmployeeId: EMP_DBA,
      sourceTurnId: TURN_ID,
    });
    // 人工受理闸保留：生成的是 pending，不是 accepted/completed。
    expect(row.status).toBe("pending");
    expect(h.eventRepo.rows.map((e) => e.action)).toEqual(["propose"]);

    const actions = h.auditLogs.map((l) => l.action);
    expect(actions).toContain("roundtable.delegate_action_item");
    expect(actions).toContain("employee-delegation.propose");
    const delegateAudit = h.auditLogs.find(
      (l) => l.action === "roundtable.delegate_action_item",
    );
    expect(delegateAudit?.detail).toMatchObject({
      roomId: ROOM_ID,
      actionItemId: "act-1",
      delegationId: res.delegationId,
      alreadyDelegated: false,
    });

    const detail = await h.service.getRoomDetail(ALICE, ROOM_ID);
    expect(detail.actionItemDelegations).toEqual([
      {
        actionItemId: "act-1",
        delegationId: res.delegationId,
        status: "pending",
        projectId: PROJECT_A,
        turnId: TURN_ID,
      },
    ]);
  });

  it("is idempotent: repeated clicks return the same delegation id; accepted status is preserved", async () => {
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });
    const first = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    const second = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    expect(second.delegationId).toBe(first.delegationId);
    expect(second.alreadyDelegated).toBe(true);
    expect(second.delegationStatus).toBe("pending");
    expect(h.delegationRepo.rows).toHaveLength(1);

    // 受理后再次点击仍返回同一单（不新建第二张 pending，不重置状态机）。
    await h.delegationService.accept(first.delegationId, ADMIN);
    const third = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    expect(third.delegationId).toBe(first.delegationId);
    expect(third.delegationStatus).toBe("accepted");
    expect(h.delegationRepo.rows).toHaveLength(1);
  });

  it("returns the winner row when a concurrent insert loses the unique-index race (23505)", async () => {
    const existingId = "eeee1111-1111-4111-8111-111111111111";
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
      existingDelegation: { id: existingId, status: "pending" },
      duplicateOnSave: true,
      skipIdempotencyPrecheckOnce: true,
    });
    const res = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    expect(res.delegationId).toBe(existingId);
    expect(res.alreadyDelegated).toBe(true);
    expect(h.delegationRepo.rows).toHaveLength(1);
  });

  it("rejects an action item without ownerEmployeeId", async () => {
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });
    await expect(
      h.service.delegateActionItem(ALICE, ROOM_ID, CONCLUSION_ID, "act-2"),
    ).rejects.toMatchObject({
      errorCode: "STATUS_BAD_REQUEST",
    });
    expect(h.delegationRepo.rows).toHaveLength(0);
    expect(
      h.auditLogs.some((l) => l.action === "roundtable.delegate_action_item"),
    ).toBe(false);
  });

  it("rejects unknown action item / malformed conclusionId / active room / sha mismatch", async () => {
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });
    await expect(
      h.service.delegateActionItem(ALICE, ROOM_ID, CONCLUSION_ID, "act-99"),
    ).rejects.toMatchObject({ errorCode: "STATUS_NOT_FOUND" });
    await expect(
      h.service.delegateActionItem(ALICE, ROOM_ID, "not-a-sha", "act-1"),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
    await expect(
      h.service.delegateActionItem(ALICE, ROOM_ID, "b".repeat(64), "act-1"),
    ).rejects.toMatchObject({ errorCode: "STATUS_CONFLICT" });

    const active = createHarness({
      roomStatus: "active",
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });
    await expect(
      active.service.delegateActionItem(ALICE, ROOM_ID, CONCLUSION_ID, "act-1"),
    ).rejects.toMatchObject({ errorCode: "STATUS_CONFLICT" });
  });

  it("enforces visibility and project write role (404 non-member, 403 viewer, 403 non-creator without project)", async () => {
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: BOB.id }],
    });
    // 非成员 / 非创建者：房间不可见 → 404（不泄露存在性）
    await expect(
      h.service.delegateActionItem(BOB, ROOM_ID, CONCLUSION_ID, "act-1"),
    ).rejects.toMatchObject({ errorCode: "STATUS_NOT_FOUND" });

    // 项目 viewer：可见但无写权 → 403
    const viewer = createHarness({
      memberships: [{ projectId: PROJECT_A, userId: BOB.id, role: "viewer" }],
      grants: [{ employeeId: EMP_SRE, userId: BOB.id }],
    });
    await expect(
      viewer.service.delegateActionItem(BOB, ROOM_ID, CONCLUSION_ID, "act-1"),
    ).rejects.toMatchObject({ errorCode: "STATUS_FORBIDDEN" });

    // 跨项目 editor（PROJECT_B）不因别的项目身份获得 PROJECT_A 房间写权 → 404
    const crossProject = createHarness({
      memberships: [{ projectId: PROJECT_B, userId: BOB.id, role: "editor" }],
      grants: [{ employeeId: EMP_SRE, userId: BOB.id }],
    });
    await expect(
      crossProject.service.delegateActionItem(
        BOB,
        ROOM_ID,
        CONCLUSION_ID,
        "act-1",
      ),
    ).rejects.toMatchObject({ errorCode: "STATUS_NOT_FOUND" });

    // 同项目 editor 可以代为发起（fromEmployeeId 默认首位非 owner 座席）
    const editor = createHarness({
      memberships: [{ projectId: PROJECT_A, userId: BOB.id, role: "editor" }],
      grants: [{ employeeId: EMP_SRE, userId: BOB.id }],
    });
    const res = await editor.service.delegateActionItem(
      BOB,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    expect(res.delegationStatus).toBe("pending");
    expect(editor.delegationRepo.rows[0].fromUserId).toBe(BOB.id);
  });

  it("honors explicit fromEmployeeId only when seated and not the owner", async () => {
    const h = createHarness({
      grants: [
        { employeeId: EMP_SRE, userId: ALICE.id },
        { employeeId: EMP_QA, userId: ALICE.id },
      ],
    });
    await expect(
      h.service.delegateActionItem(ALICE, ROOM_ID, CONCLUSION_ID, "act-1", {
        fromEmployeeId: EMP_QA,
      }),
    ).resolves.toMatchObject({ delegationStatus: "pending" });
    expect(h.delegationRepo.rows[0].fromEmployeeId).toBe(EMP_QA);

    await expect(
      h.service.delegateActionItem(ALICE, ROOM_ID, CONCLUSION_ID, "act-1", {
        fromEmployeeId: TURN_ID,
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
    await expect(
      h.service.delegateActionItem(ALICE, ROOM_ID, CONCLUSION_ID, "act-1", {
        fromEmployeeId: EMP_DBA,
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
  });

  it("rejects machine principals (API keys) on the delegation write path", async () => {
    const h = createHarness();
    await expect(
      h.service.delegateActionItem(API_KEY, ROOM_ID, CONCLUSION_ID, "act-1"),
    ).rejects.toMatchObject({ errorCode: "STATUS_FORBIDDEN" });
    expect(h.delegationRepo.rows).toHaveLength(0);
  });

  it("returns the same delegation id for another room-scoped duplicate attempt after archive", async () => {
    const h = createHarness({
      roomStatus: "archived",
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });
    const first = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    const second = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    expect(second.delegationId).toBe(first.delegationId);
    expect(h.delegationRepo.rows).toHaveLength(1);

    // 另一间房间（无 minutes）仍被拒绝，不会越界复用
    await expect(
      h.service.delegateActionItem(
        ADMIN,
        OTHER_ROOM_ID,
        CONCLUSION_ID,
        "act-1",
      ),
    ).rejects.toMatchObject({ errorCode: "STATUS_NOT_FOUND" });
  });

  it("surfaces delegation links on the minutes read path", async () => {
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });
    const res = await h.service.delegateActionItem(
      ALICE,
      ROOM_ID,
      CONCLUSION_ID,
      "act-1",
    );
    const minutes = await h.service.getMinutes(ALICE, ROOM_ID);
    expect(minutes.actionItemDelegations).toEqual([
      {
        actionItemId: "act-1",
        delegationId: res.delegationId,
        status: "pending",
        projectId: PROJECT_A,
        turnId: TURN_ID,
      },
    ]);
  });

  it("does not wake or delegate unowned items and leaves AppError shape stable", async () => {
    const h = createHarness({
      grants: [{ employeeId: EMP_SRE, userId: ALICE.id }],
    });
    try {
      await h.service.delegateActionItem(
        ALICE,
        ROOM_ID,
        CONCLUSION_ID,
        "act-2",
      );
      throw new Error("expected rejection");
    } catch (err: unknown) {
      // AppError 按状态码重挂原型（instanceof 可能是 Nest 内置异常），以 errorCode 为准。
      expect((err as { errorCode?: string }).errorCode).toBe(
        "STATUS_BAD_REQUEST",
      );
      expect(err).toBeInstanceOf(BadRequestException);
    }
  });
});

describe("Migration 455 — roundtable delegation links", () => {
  it("declares symmetric idempotent up()/down() with nullable columns, FKs and unique idempotency index", async () => {
    const migration = new AddRoundtableDelegationLinks1790000000455();
    expect(migration.name).toBe("AddRoundtableDelegationLinks1790000000455");

    const upSqls: string[] = [];
    const downSqls: string[] = [];
    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upSqls.push(sql);
      }),
    } as unknown as QueryRunner;
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downSqls.push(sql);
      }),
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const up = upSqls.join("\n");
    const down = downSqls.join("\n");
    for (const col of [
      "roundtable_project_id",
      "roundtable_room_id",
      "roundtable_turn_id",
      "roundtable_action_item_id",
    ]) {
      expect(up).toContain(`ADD COLUMN IF NOT EXISTS "${col}"`);
      expect(down).toContain(`DROP COLUMN IF EXISTS "${col}"`);
    }
    for (const col of [
      "roundtable_project_id",
      "roundtable_room_id",
      "roundtable_turn_id",
    ]) {
      expect(up).toContain(`"${col}" uuid NULL`);
    }
    expect(up).toContain(`"roundtable_action_item_id" varchar(64) NULL`);
    expect(up).not.toContain(`uuid NOT NULL`);
    expect(up).toContain("fk_employee_delegations_roundtable_project");
    expect(up).toContain("fk_employee_delegations_roundtable_room");
    expect(up).toContain("fk_employee_delegations_roundtable_turn");
    expect(up).toContain(`REFERENCES "projects"("id") ON DELETE SET NULL`);
    expect(up).toContain(
      `REFERENCES "roundtable_rooms"("id") ON DELETE SET NULL`,
    );
    expect(up).toContain(
      `REFERENCES "roundtable_turns"("id") ON DELETE SET NULL`,
    );
    expect(up).toContain(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_delegations_roundtable_action_item"`,
    );
    expect(up).toContain(`NULLS NOT DISTINCT`);
    expect(up).toContain(`"roundtable_project_id"`);
    expect(up).toContain(`"roundtable_room_id"`);
    expect(up).toContain(`"roundtable_action_item_id"`);
    expect(up).toContain(`idx_employee_delegations_roundtable_project_room`);
    expect(up).toContain(`idx_employee_delegations_roundtable_turn`);
    expect(up).not.toContain("CONCURRENTLY");
    expect(down).not.toContain("CONCURRENTLY");
    expect(down).toContain(
      `DROP INDEX IF EXISTS "uq_employee_delegations_roundtable_action_item"`,
    );
    expect(down).toContain(
      `DROP INDEX IF EXISTS "idx_employee_delegations_roundtable_turn"`,
    );
    expect(down).toContain(
      `DROP INDEX IF EXISTS "idx_employee_delegations_roundtable_project_room"`,
    );
    expect(down).toContain(
      `DROP CONSTRAINT IF EXISTS "fk_employee_delegations_roundtable_turn"`,
    );
    expect(down).toContain(
      `DROP CONSTRAINT IF EXISTS "fk_employee_delegations_roundtable_room"`,
    );
    expect(down).toContain(
      `DROP CONSTRAINT IF EXISTS "fk_employee_delegations_roundtable_project"`,
    );
    // down 顺序：先索引、再约束、最后列（与 up 相反）。
    const downJoined = downSqls.join("\n");
    expect(downJoined.indexOf("DROP INDEX")).toBeLessThan(
      downJoined.indexOf("DROP CONSTRAINT"),
    );
    expect(downJoined.indexOf("DROP CONSTRAINT")).toBeLessThan(
      downJoined.indexOf("DROP COLUMN"),
    );
  });
});
