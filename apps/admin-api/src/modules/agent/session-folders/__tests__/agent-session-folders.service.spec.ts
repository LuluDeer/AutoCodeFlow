import { BadRequestException, NotFoundException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "crypto";
import type {
  FindManyOptions,
  FindOneOptions,
  QueryRunner,
  Repository,
} from "typeorm";

import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { ExtendSessionFolderContext1790000000422 } from "../../../../migrations/1790000000422-ExtendSessionFolderContext";
import type { AuditService } from "../../../audit/audit.service";
import type { ProjectMember } from "../../../project/entities/project-member.entity";
import {
  DEFAULT_PROJECT_ID,
  type Project,
} from "../../../project/project.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import {
  AgentSessionFoldersService,
  MAX_PRIVATE_FOLDERS_PER_USER,
  SESSION_FOLDERS_WRITE_GUARD_RESOURCE,
} from "../agent-session-folders.service";
import { CreateAgentSessionFolderDto } from "../dto/create-agent-session-folder.dto";
import { UpdateAgentSessionFolderContextDto } from "../dto/session-folder-context.dto";
import { UpdateAgentSessionFolderDto } from "../dto/update-agent-session-folder.dto";
import {
  SESSION_FOLDER_MAX_BOUND_KB_DOCS,
  SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH,
  type AgentSessionFolder,
} from "../entities/agent-session-folder.entity";
import type { AgentSessionFolderItem } from "../entities/agent-session-folder-item.entity";

const ALICE: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@local",
  role: UserRole.USER,
  isActive: true,
};

const BOB: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@local",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 1,
  username: "root",
  email: "root@local",
  role: UserRole.ADMIN,
  isActive: true,
};

const PROJ_ALPHA = "11111111-1111-4111-8111-111111111111";
const SESS_ALICE_1 = "aaaa0000-0000-4000-8000-000000000001";
const SESS_ALICE_2 = "aaaa0000-0000-4000-8000-000000000002";
const SESS_BOB_1 = "bbbb0000-0000-4000-8000-000000000001";
const SESS_SHARED_TO_BOB = "cccc0000-0000-4000-8000-000000000001";
const KB_DOC_1 = "dddd0000-0000-4000-8000-000000000001";
const KB_DOC_2 = "dddd0000-0000-4000-8000-000000000002";
const EMP_OPS_1 = "eeee0000-0000-4000-8000-000000000001";
const EXEC_PROD_1 = "ffff0000-0000-4000-8000-000000000001";

function matchValue(actual: unknown, expected: unknown): boolean {
  if (
    expected &&
    typeof expected === "object" &&
    "_type" in expected &&
    (expected as { _type?: string })._type === "in"
  ) {
    const arr = (expected as { _value?: unknown[] })._value ?? [];
    return arr.includes(actual);
  }
  return actual === expected;
}

function matchWhere<T extends object>(
  row: T,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) =>
    matchValue((row as Record<string, unknown>)[k], v),
  );
}

function createHarness() {
  const folderRows: AgentSessionFolder[] = [];
  const itemRows: AgentSessionFolderItem[] = [];
  const sessionRows: Array<
    Pick<AgentSession, "id" | "createdBy" | "assignedToUserId">
  > = [
    { id: SESS_ALICE_1, createdBy: "user:alice", assignedToUserId: null },
    { id: SESS_ALICE_2, createdBy: "user:alice", assignedToUserId: null },
    { id: SESS_BOB_1, createdBy: "user:bob", assignedToUserId: null },
    {
      id: SESS_SHARED_TO_BOB,
      createdBy: "user:alice",
      assignedToUserId: BOB.id,
    },
  ];
  const projectRows: Array<Pick<Project, "id" | "name">> = [
    { id: DEFAULT_PROJECT_ID, name: "Default" },
    { id: PROJ_ALPHA, name: "Alpha" },
  ];
  const memberRows: Array<
    Pick<ProjectMember, "projectId" | "userId" | "role">
  > = [{ projectId: PROJ_ALPHA, userId: ALICE.id, role: "editor" }];

  let tick = 1_700_000_000_000;
  const nextDate = () => new Date((tick += 1000));

  const foldersRepo = {
    create: jest.fn((partial: Partial<AgentSessionFolder>) => ({
      id: partial.id ?? randomUUID(),
      ownerUserId: partial.ownerUserId!,
      projectId: partial.projectId ?? null,
      scope: partial.scope ?? "private",
      name: partial.name!,
      color: partial.color ?? null,
      icon: partial.icon ?? null,
      sortOrder: partial.sortOrder ?? 0,
      systemPromptOverride: partial.systemPromptOverride ?? null,
      boundKbDocIds: partial.boundKbDocIds ? [...partial.boundKbDocIds] : [],
      kbFolderPrefix: partial.kbFolderPrefix ?? null,
      defaultModelRef: partial.defaultModelRef ?? null,
      defaultEmployeeId: partial.defaultEmployeeId ?? null,
      defaultExecutorId: partial.defaultExecutorId ?? null,
      defaultWorkingDir: partial.defaultWorkingDir ?? null,
      memoryMode: partial.memoryMode ?? "inherit",
      createdAt: nextDate(),
      updatedAt: nextDate(),
    })),
    insert: jest.fn(async (entity: AgentSessionFolder) => {
      folderRows.push({ ...entity });
      return { identifiers: [{ id: entity.id }] };
    }),
    find: jest.fn(async (opts?: FindManyOptions<AgentSessionFolder>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return folderRows
        .filter((r) => matchWhere(r, where))
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async (opts?: FindOneOptions<AgentSessionFolder>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      const hit = folderRows.find((r) => matchWhere(r, where));
      return hit ? { ...hit } : null;
    }),
    findOneOrFail: jest.fn(
      async (opts?: FindOneOptions<AgentSessionFolder>) => {
        const where = opts?.where as Record<string, unknown> | undefined;
        const hit = folderRows.find((r) => matchWhere(r, where));
        if (!hit) throw new Error("not found");
        return { ...hit };
      },
    ),
    count: jest.fn(async (opts?: FindManyOptions<AgentSessionFolder>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return folderRows.filter((r) => matchWhere(r, where)).length;
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Partial<AgentSessionFolder>,
      ) => {
        let affected = 0;
        for (const row of folderRows) {
          if (matchWhere(row, criteria)) {
            Object.assign(row, patch, { updatedAt: nextDate() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = folderRows.length - 1; i >= 0; i -= 1) {
        if (matchWhere(folderRows[i], criteria)) {
          folderRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  } as unknown as Repository<AgentSessionFolder>;

  const itemsRepo = {
    create: jest.fn((partial: Partial<AgentSessionFolderItem>) => ({
      id: partial.id ?? randomUUID(),
      folderId: partial.folderId!,
      sessionId: partial.sessionId!,
      addedBy: partial.addedBy!,
      addedAt: nextDate(),
    })),
    insert: jest.fn(async (entity: AgentSessionFolderItem) => {
      const dup = itemRows.some(
        (r) =>
          r.folderId === entity.folderId && r.sessionId === entity.sessionId,
      );
      if (dup) {
        const err = Object.assign(new Error("duplicate"), { code: "23505" });
        throw err;
      }
      itemRows.push({ ...entity });
      return { identifiers: [{ id: entity.id }] };
    }),
    find: jest.fn(async (opts?: FindManyOptions<AgentSessionFolderItem>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return itemRows
        .filter((r) => matchWhere(r, where))
        .sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime())
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async (opts?: FindOneOptions<AgentSessionFolderItem>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      const hit = itemRows.find((r) => matchWhere(r, where));
      return hit ? { ...hit } : null;
    }),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = itemRows.length - 1; i >= 0; i -= 1) {
        if (matchWhere(itemRows[i], criteria)) {
          itemRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  } as unknown as Repository<AgentSessionFolderItem>;

  const sessionsRepo = {
    find: jest.fn(async (opts?: FindManyOptions<AgentSession>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return sessionRows.filter((r) => matchWhere(r, where));
    }),
    findOne: jest.fn(async (opts?: FindOneOptions<AgentSession>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return sessionRows.find((r) => matchWhere(r, where)) ?? null;
    }),
    delete: jest.fn(),
  } as unknown as Repository<AgentSession>;

  const projectsRepo = {
    findOne: jest.fn(async (opts?: FindOneOptions<Project>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return projectRows.find((r) => matchWhere(r, where)) ?? null;
    }),
  } as unknown as Repository<Project>;

  const membersRepo = {
    find: jest.fn(async (opts?: FindManyOptions<ProjectMember>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return memberRows.filter((r) => matchWhere(r, where));
    }),
    findOne: jest.fn(async (opts?: FindOneOptions<ProjectMember>) => {
      const where = opts?.where as Record<string, unknown> | undefined;
      return memberRows.find((r) => matchWhere(r, where)) ?? null;
    }),
  } as unknown as Repository<ProjectMember>;

  const auditLogs: Array<Record<string, unknown>> = [];
  const auditService = {
    log: jest.fn(async (entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    }),
  } as unknown as AuditService;

  const service = new AgentSessionFoldersService(
    foldersRepo,
    itemsRepo,
    sessionsRepo,
    projectsRepo,
    membersRepo,
    auditService,
  );

  return {
    service,
    folderRows,
    itemRows,
    sessionRows,
    sessionsRepo,
    auditLogs,
  };
}

describe("AgentSessionFoldersService (W44-7)", () => {
  it("lists own private + visible team folders with sessionCount, sessionIds, and sessionFolderMap while isolating unreadable sessions", async () => {
    const { service } = createHarness();

    const alicePrivate = await service.create(ALICE, {
      name: "Alice 私有排障",
      scope: "private",
      color: "#3b82f6",
      icon: "bug",
    });
    const workspaceTeam = await service.create(ALICE, {
      name: "团队巡检汇总",
      scope: "team",
      color: "emerald",
    });
    const alphaTeam = await service.create(ALICE, {
      name: "Alpha 项目共享",
      scope: "team",
      projectId: PROJ_ALPHA,
    });

    await service.addSessions(ALICE, workspaceTeam.id, {
      sessionIds: [SESS_ALICE_1, SESS_SHARED_TO_BOB],
    });
    await service.addSessions(ALICE, alicePrivate.id, {
      sessionIds: [SESS_ALICE_1],
    });

    // Alice sees all 3 folders and both sessions in workspaceTeam
    const aliceList = await service.list(ALICE);
    expect(aliceList.items.map((f) => f.id)).toEqual([
      alicePrivate.id,
      workspaceTeam.id,
      alphaTeam.id,
    ]);
    const wsForAlice = aliceList.items.find((f) => f.id === workspaceTeam.id)!;
    expect(wsForAlice.sessionCount).toBe(2);
    expect(wsForAlice.sessionIds).toEqual(
      expect.arrayContaining([SESS_ALICE_1, SESS_SHARED_TO_BOB]),
    );
    expect(aliceList.sessionFolderMap[SESS_ALICE_1]).toEqual([
      alicePrivate.id,
      workspaceTeam.id,
    ]);

    // Bob does NOT see Alice's private folder or Alpha project team folder;
    // in workspaceTeam, Bob only sees SESS_SHARED_TO_BOB (assigned to Bob), not Alice's private session.
    const bobList = await service.list(BOB);
    expect(bobList.items.map((f) => f.id)).toEqual([workspaceTeam.id]);
    expect(bobList.items[0].sessionCount).toBe(1);
    expect(bobList.items[0].sessionIds).toEqual([SESS_SHARED_TO_BOB]);
    expect(bobList.sessionFolderMap[SESS_ALICE_1]).toBeUndefined();
    expect(bobList.sessionFolderMap[SESS_SHARED_TO_BOB]).toEqual([
      workspaceTeam.id,
    ]);

    // Admin sees all team folders (including Alpha), but NOT Alice's private folder in sidebar list
    const adminList = await service.list(ADMIN);
    expect(adminList.items.map((f) => f.id)).toEqual([
      workspaceTeam.id,
      alphaTeam.id,
    ]);
  });

  it("enforces max 50 private folders per user", async () => {
    const { service } = createHarness();
    for (let i = 0; i < MAX_PRIVATE_FOLDERS_PER_USER; i += 1) {
      await service.create(ALICE, { name: `Folder ${i}` });
    }
    await expect(service.create(ALICE, { name: "Overflow" })).rejects.toThrow(
      BadRequestException,
    );

    // Team folder creation is not blocked by private limit
    const team = await service.create(ALICE, {
      name: "Shared Team Folder",
      scope: "team",
    });
    expect(team.scope).toBe("team");
  });

  it("enforces strict private isolation (404) and owner/ADMIN management on team folders with WriteGuard ownership assertion", async () => {
    const { service } = createHarness();
    const alicePrivate = await service.create(ALICE, { name: "Secret" });
    const teamFolder = await service.create(ALICE, {
      name: "Ops Shared",
      scope: "team",
    });

    // Other user & ADMIN both get isomorphic 404 on Alice's private folder
    await expect(
      service.update(BOB, alicePrivate.id, { name: "Hijack" }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.update(ADMIN, alicePrivate.id, { name: "AdminPeek" }),
    ).rejects.toThrow(NotFoundException);
    await expect(service.remove(BOB, alicePrivate.id)).rejects.toThrow(
      NotFoundException,
    );

    // Non-owner regular user gets 404 updating/deleting team folder
    await expect(
      service.update(BOB, teamFolder.id, { name: "Nope" }),
    ).rejects.toThrow(NotFoundException);
    await expect(service.remove(BOB, teamFolder.id)).rejects.toThrow(
      NotFoundException,
    );

    // ADMIN can update team folder and records WriteGuard ownership assertion
    let asserted = false;
    const updated = await runOwnershipScope(async () => {
      const res = await service.update(ADMIN, teamFolder.id, {
        name: "Ops Shared v2",
        color: "#22c55e",
        sortOrder: 5,
      });
      asserted = hasOwnershipAssertion(
        SESSION_FOLDERS_WRITE_GUARD_RESOURCE,
        "write",
      );
      return res;
    });
    expect(asserted).toBe(true);
    expect(updated.name).toBe("Ops Shared v2");
    expect(updated.color).toBe("#22c55e");
    expect(updated.sortOrder).toBe(5);
  });

  it("supports idempotent batch add, drag-and-drop moveFromFolderId, session removal, and never deletes sessions when deleting folders", async () => {
    const { service, sessionRows, sessionsRepo } = createHarness();
    const f1 = await service.create(ALICE, { name: "Inbox" });
    const f2 = await service.create(ALICE, { name: "Resolved" });

    // Batch add with duplicate in same payload -> deduplicated cleanly
    const r1 = await service.addSessions(ALICE, f1.id, {
      sessionIds: [SESS_ALICE_1, SESS_ALICE_2, SESS_ALICE_1],
    });
    expect(r1.addedCount).toBe(2);
    expect(r1.sessionCount).toBe(2);

    // Re-adding existing session is idempotent (addedCount = 0)
    const rDup = await service.addSessions(ALICE, f1.id, {
      sessionIds: [SESS_ALICE_1],
    });
    expect(rDup.addedCount).toBe(0);
    expect(rDup.sessionCount).toBe(2);

    // Cannot add Bob's private session (404 isomorphic)
    await expect(
      service.addSessions(ALICE, f1.id, { sessionIds: [SESS_BOB_1] }),
    ).rejects.toThrow(NotFoundException);

    // Drag-and-drop move SESS_ALICE_1 from f1 -> f2
    const rMove = await service.addSessions(ALICE, f2.id, {
      sessionIds: [SESS_ALICE_1],
      moveFromFolderId: f1.id,
    });
    expect(rMove.addedCount).toBe(1);
    expect(rMove.movedFromFolderId).toBe(f1.id);
    expect(rMove.removedFromSourceCount).toBe(1);
    expect(rMove.sessionIds).toEqual([SESS_ALICE_1]);

    // f1 now has only SESS_ALICE_2
    const afterMove = await service.list(ALICE);
    expect(afterMove.items.find((f) => f.id === f1.id)?.sessionIds).toEqual([
      SESS_ALICE_2,
    ]);

    // Remove single session from f1
    await service.removeSession(ALICE, f1.id, SESS_ALICE_2);
    const afterRemoveOne = await service.list(ALICE);
    expect(afterRemoveOne.items.find((f) => f.id === f1.id)?.sessionCount).toBe(
      0,
    );

    // Delete f2 -> removes folder & items, NEVER touches agent_sessions
    await service.remove(ALICE, f2.id);
    expect(sessionsRepo.delete).not.toHaveBeenCalled();
    expect(sessionRows).toHaveLength(4);
  });

  it("supports creating, updating, and clearing context-bearing workspace folder settings with hasContextOverrides tracking", async () => {
    const { service } = createHarness();

    const plain = await service.create(ALICE, { name: "Bare Folder" });
    expect(plain.hasContextOverrides).toBe(false);
    expect(plain.memoryMode).toBe("inherit");
    expect(plain.boundKbDocIds).toEqual([]);
    expect(plain.systemPromptOverride).toBeNull();

    const rich = await service.create(ALICE, {
      name: "Payment Gateway Ops",
      scope: "team",
      projectId: PROJ_ALPHA,
      systemPromptOverride: "  Always verify change ticket before rollback.  ",
      boundKbDocIds: [KB_DOC_1.toUpperCase(), KB_DOC_2, KB_DOC_1],
      kbFolderPrefix: " runbooks/payments/ ",
      defaultModelRef: " reasoning ",
      defaultEmployeeId: EMP_OPS_1.toUpperCase(),
      defaultExecutorId: EXEC_PROD_1,
      defaultWorkingDir: " /srv/repos/payments ",
      memoryMode: "folder_only",
    });

    expect(rich.hasContextOverrides).toBe(true);
    expect(rich.systemPromptOverride).toBe(
      "Always verify change ticket before rollback.",
    );
    expect(rich.boundKbDocIds).toEqual([KB_DOC_1, KB_DOC_2]);
    expect(rich.kbFolderPrefix).toBe("runbooks/payments/");
    expect(rich.defaultModelRef).toBe("reasoning");
    expect(rich.defaultEmployeeId).toBe(EMP_OPS_1);
    expect(rich.defaultExecutorId).toBe(EXEC_PROD_1);
    expect(rich.defaultWorkingDir).toBe("/srv/repos/payments");
    expect(rich.memoryMode).toBe("folder_only");

    // Clear all context fields back to bare defaults via update()
    const cleared = await service.update(ALICE, rich.id, {
      systemPromptOverride: "   ",
      boundKbDocIds: [],
      kbFolderPrefix: null,
      defaultModelRef: null,
      defaultEmployeeId: null,
      defaultExecutorId: null,
      defaultWorkingDir: null,
      memoryMode: "inherit",
    });
    expect(cleared.hasContextOverrides).toBe(false);
    expect(cleared.systemPromptOverride).toBeNull();
    expect(cleared.boundKbDocIds).toEqual([]);
    expect(cleared.memoryMode).toBe("inherit");
  });

  it("updates folder context via dedicated updateContext with WriteGuard ownership assertion and safe audit log", async () => {
    const { service, auditLogs } = createHarness();
    const privateFolder = await service.create(ALICE, { name: "SOC2 Audit" });
    const teamFolder = await service.create(ALICE, {
      name: "Shared Runbooks",
      scope: "team",
    });

    // Non-owner cannot patch context (isomorphic 404)
    await expect(
      service.updateContext(BOB, privateFolder.id, {
        memoryMode: "disabled",
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.updateContext(ADMIN, privateFolder.id, {
        memoryMode: "disabled",
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.updateContext(BOB, teamFolder.id, {
        memoryMode: "folder_only",
      }),
    ).rejects.toThrow(NotFoundException);

    // Owner updates private folder context and triggers ownership assertion + dedicated audit log
    const secretInstruction = "Strictly cite SOC2 CC6.1 evidence artifacts.";
    let asserted = false;
    const updated = await runOwnershipScope(async () => {
      const res = await service.updateContext(ALICE, privateFolder.id, {
        systemPromptOverride: secretInstruction,
        boundKbDocIds: [KB_DOC_1],
        kbFolderPrefix: "compliance/soc2",
        defaultModelRef: "balanced",
        memoryMode: "folder_only",
      });
      asserted = hasOwnershipAssertion(
        SESSION_FOLDERS_WRITE_GUARD_RESOURCE,
        "write",
      );
      return res;
    });

    expect(asserted).toBe(true);
    expect(updated.hasContextOverrides).toBe(true);
    expect(updated.memoryMode).toBe("folder_only");
    expect(updated.boundKbDocIds).toEqual([KB_DOC_1]);

    const contextAudit = auditLogs.find(
      (entry) => entry.action === "agent_session_folder.update_context",
    );
    expect(contextAudit).toBeDefined();
    expect(contextAudit?.resourceId).toBe(privateFolder.id);
    expect(contextAudit?.detail).toMatchObject({
      memoryMode: "folder_only",
      boundKbDocCount: 1,
      hasSystemPromptOverride: true,
      hasContextOverrides: true,
    });
    // Raw prompt text must not be dumped into audit details
    expect(JSON.stringify(contextAudit?.detail)).not.toContain(
      secretInstruction,
    );

    // ADMIN can update team folder context
    const teamUpdated = await service.updateContext(ADMIN, teamFolder.id, {
      defaultWorkingDir: "/opt/runbooks",
      memoryMode: "disabled",
    });
    expect(teamUpdated.defaultWorkingDir).toBe("/opt/runbooks");
    expect(teamUpdated.memoryMode).toBe("disabled");
  });

  it("resolves effective folder context with strict private and project-team visibility boundaries", async () => {
    const { service } = createHarness();

    const privateFolder = await service.create(ALICE, {
      name: "Alice Private Context",
      scope: "private",
      systemPromptOverride: "Private rule",
      boundKbDocIds: [KB_DOC_1],
      memoryMode: "folder_only",
    });
    const workspaceTeam = await service.create(ALICE, {
      name: "All-Hands Team Ops",
      scope: "team",
      defaultModelRef: "fast",
      memoryMode: "disabled",
    });
    const alphaTeam = await service.create(ALICE, {
      name: "Alpha Project Ops",
      scope: "team",
      projectId: PROJ_ALPHA,
      kbFolderPrefix: "projects/alpha/",
      defaultEmployeeId: EMP_OPS_1,
      defaultExecutorId: EXEC_PROD_1,
      defaultWorkingDir: "/srv/alpha",
    });

    // Private folder: owner succeeds; BOB and ADMIN get isomorphic 404
    const privSnap = await service.resolveFolderContextForSession(
      privateFolder.id,
      ALICE,
    );
    expect(privSnap).toEqual({
      folderId: privateFolder.id,
      folderName: "Alice Private Context",
      systemPromptOverride: "Private rule",
      boundKbDocIds: [KB_DOC_1],
      kbFolderPrefix: null,
      defaultModelRef: null,
      defaultEmployeeId: null,
      defaultExecutorId: null,
      defaultWorkingDir: null,
      memoryMode: "folder_only",
      hasContextOverrides: true,
    });
    // Defensively copied array: mutating returned array does not corrupt stored row
    privSnap.boundKbDocIds.push(KB_DOC_2);
    const privSnapAgain = await service.getEffectiveContext(
      ALICE,
      privateFolder.id,
    );
    expect(privSnapAgain.boundKbDocIds).toEqual([KB_DOC_1]);

    await expect(
      service.resolveFolderContextForSession(privateFolder.id, BOB),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.resolveFolderContextForSession(privateFolder.id, ADMIN),
    ).rejects.toThrow(NotFoundException);

    // Workspace-wide team folder: visible to BOB and ADMIN
    const bobWsSnap = await service.resolveFolderContextForSession(
      workspaceTeam.id,
      BOB,
    );
    expect(bobWsSnap.defaultModelRef).toBe("fast");
    expect(bobWsSnap.memoryMode).toBe("disabled");
    expect(bobWsSnap.hasContextOverrides).toBe(true);

    // Project-scoped team folder: visible to project member ALICE and ADMIN; 404 for non-member BOB
    const aliceAlphaSnap = await service.getEffectiveContext(
      ALICE,
      alphaTeam.id,
    );
    expect(aliceAlphaSnap.kbFolderPrefix).toBe("projects/alpha/");
    expect(aliceAlphaSnap.defaultEmployeeId).toBe(EMP_OPS_1);
    expect(aliceAlphaSnap.defaultExecutorId).toBe(EXEC_PROD_1);
    expect(aliceAlphaSnap.defaultWorkingDir).toBe("/srv/alpha");
    expect(aliceAlphaSnap.memoryMode).toBe("inherit");
    expect(aliceAlphaSnap.hasContextOverrides).toBe(true);

    const adminAlphaSnap = await service.resolveFolderContextForSession(
      alphaTeam.id,
      ADMIN,
    );
    expect(adminAlphaSnap.folderId).toBe(alphaTeam.id);

    await expect(
      service.resolveFolderContextForSession(alphaTeam.id, BOB),
    ).rejects.toThrow(NotFoundException);

    // Non-UUID folderId yields clean 404 rather than DB error
    await expect(
      service.resolveFolderContextForSession("not-a-uuid", ALICE),
    ).rejects.toThrow(NotFoundException);
  });

  it("rejects unsafe or out-of-bounds context inputs in service and class-validator DTOs", async () => {
    const { service } = createHarness();
    const folder = await service.create(ALICE, { name: "Guarded" });

    // Service-level guards
    await expect(
      service.updateContext(ALICE, folder.id, {
        systemPromptOverride: "x".repeat(
          SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH + 1,
        ),
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateContext(ALICE, folder.id, {
        systemPromptOverride: "bad\u0000prompt",
      }),
    ).rejects.toThrow(BadRequestException);

    const tooManyDocs = Array.from(
      { length: SESSION_FOLDER_MAX_BOUND_KB_DOCS + 1 },
      () => randomUUID(),
    );
    await expect(
      service.updateContext(ALICE, folder.id, { boundKbDocIds: tooManyDocs }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateContext(ALICE, folder.id, {
        kbFolderPrefix: "runbooks/../../etc",
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateContext(ALICE, folder.id, {
        defaultWorkingDir: "/srv/app/../../etc",
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateContext(ALICE, folder.id, {
        defaultModelRef: "bad model\nref",
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateContext(ALICE, folder.id, {
        memoryMode: "global_all" as never,
      }),
    ).rejects.toThrow(BadRequestException);

    // DTO class-validator checks
    const invalidCreate = plainToInstance(CreateAgentSessionFolderDto, {
      name: "Test",
      systemPromptOverride: "a".repeat(
        SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH + 1,
      ),
      boundKbDocIds: tooManyDocs,
      memoryMode: "invalid_mode",
      defaultEmployeeId: "not-uuid",
    });
    const createErrs = await validate(invalidCreate);
    const createProps = createErrs.map((e) => e.property);
    expect(createProps).toEqual(
      expect.arrayContaining([
        "systemPromptOverride",
        "boundKbDocIds",
        "memoryMode",
        "defaultEmployeeId",
      ]),
    );

    const invalidContextPatch = plainToInstance(
      UpdateAgentSessionFolderContextDto,
      {
        boundKbDocIds: ["not-a-uuid"],
        kbFolderPrefix: "k".repeat(201),
        defaultModelRef: "m".repeat(161),
        defaultWorkingDir: "w".repeat(513),
        memoryMode: "nope",
      },
    );
    const patchErrs = await validate(invalidContextPatch);
    expect(patchErrs.map((e) => e.property)).toEqual(
      expect.arrayContaining([
        "boundKbDocIds",
        "kbFolderPrefix",
        "defaultModelRef",
        "defaultWorkingDir",
        "memoryMode",
      ]),
    );

    const validUpdate = plainToInstance(UpdateAgentSessionFolderDto, {
      name: "Renamed",
      boundKbDocIds: [KB_DOC_1, KB_DOC_2],
      memoryMode: "folder_only",
      defaultEmployeeId: EMP_OPS_1,
      defaultExecutorId: EXEC_PROD_1,
    });
    expect(await validate(validUpdate)).toHaveLength(0);
  });

  it("migration ExtendSessionFolderContext1790000000422 has valid name and symmetrical up/down DDL", async () => {
    const migration = new ExtendSessionFolderContext1790000000422();
    expect(migration.name).toBe("ExtendSessionFolderContext1790000000422");

    const upSql: string[] = [];
    const downSql: string[] = [];
    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upSql.push(sql);
      }),
    } as unknown as QueryRunner;
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downSql.push(sql);
      }),
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const expectedColumns = [
      "system_prompt_override",
      "bound_kb_doc_ids",
      "kb_folder_prefix",
      "default_model_ref",
      "default_employee_id",
      "default_executor_id",
      "default_working_dir",
      "memory_mode",
    ];
    for (const col of expectedColumns) {
      expect(
        upSql.some((s) => s.includes(`ADD COLUMN IF NOT EXISTS "${col}"`)),
      ).toBe(true);
      expect(
        downSql.some((s) => s.includes(`DROP COLUMN IF EXISTS "${col}"`)),
      ).toBe(true);
    }
    expect(
      upSql.some((s) => s.includes("chk_agent_session_folders_memory_mode")),
    ).toBe(true);
    expect(
      downSql.some((s) =>
        s.includes(
          'DROP CONSTRAINT IF EXISTS "chk_agent_session_folders_memory_mode"',
        ),
      ),
    ).toBe(true);
  });
});
