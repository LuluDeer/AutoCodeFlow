import { randomUUID } from "crypto";
import type { QueryRunner, Repository } from "typeorm";

import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddSessionPinnedArtifacts1790000000416 } from "../../../migrations/1790000000416-AddSessionPinnedArtifacts";
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import type { AuditService } from "../../audit/audit.service";
import type { CreateKbDocDto } from "../../knowledge-base/dto/kb-doc.dto";
import type {
  KbDocRow,
  KbDocService,
} from "../../knowledge-base/kb-doc.service";
import {
  TaskCodeSource,
  TaskRuntime,
  TaskStatus,
  TaskTriggerType,
} from "../../task/entities/task.entity";
import { UserRole } from "../../users/entities/user.entity";
import { SESSION_WORKSPACE_MAX_REVISIONS } from "../dto/session-workspace.dto";
import type { SessionWorkspaceItem } from "../entities/session-workspace-item.entity";
import { computeUnifiedLineDiff } from "../session-workspace-diff.util";
import { SessionWorkspaceService } from "../session-workspace.service";

interface SessionStub {
  id: string;
  title: string | null;
  kind: string;
  createdBy: string | null;
  assignedToUserId: number | null;
}

const SESSION_A_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_B_ID = "22222222-2222-4222-8222-222222222222";
const MISSING_SESSION_ID = "99999999-9999-4999-8999-999999999999";

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ASSIGNEE_USER: AuthUser = {
  id: 303,
  username: "carol",
  email: "carol@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeHarness(options?: { withKbService?: boolean }) {
  const itemRows = new Map<string, SessionWorkspaceItem>();
  const sessionRows = new Map<string, SessionStub>([
    [
      SESSION_A_ID,
      {
        id: SESSION_A_ID,
        title: "支付网关超时 RCA 排障",
        kind: "ops_watch",
        createdBy: "user:alice",
        assignedToUserId: ASSIGNEE_USER.id,
      },
    ],
    [
      SESSION_B_ID,
      {
        id: SESSION_B_ID,
        title: "Bob 私有会话",
        kind: "ops_watch",
        createdBy: "user:bob",
        assignedToUserId: null,
      },
    ],
  ]);

  let clock = Date.parse("2026-12-26T10:00:00.000Z");
  const nextDate = () => {
    clock += 1000;
    return new Date(clock);
  };

  const matchIn = (value: string, cond: unknown): boolean => {
    if (typeof cond === "string") return value === cond;
    if (
      cond &&
      typeof cond === "object" &&
      "_value" in (cond as Record<string, unknown>) &&
      Array.isArray((cond as { _value: unknown[] })._value)
    ) {
      return (cond as { _value: string[] })._value.includes(value);
    }
    return false;
  };

  const clone = <T>(val: T): T => structuredClone(val);

  const itemsRepo = {
    create: jest.fn((partial: Partial<SessionWorkspaceItem>) => ({
      id: randomUUID(),
      createdAt: nextDate(),
      updatedAt: nextDate(),
      ...partial,
    })),
    save: jest.fn(async (entity: SessionWorkspaceItem) => {
      const now = nextDate();
      const saved: SessionWorkspaceItem = {
        ...clone(entity),
        id: entity.id || randomUUID(),
        createdAt: entity.createdAt ?? now,
        updatedAt: now,
      };
      itemRows.set(saved.id, clone(saved));
      return clone(saved);
    }),
    find: jest.fn(
      async (opts?: { where?: { sessionId?: string; id?: unknown } }) => {
        const where = opts?.where;
        return [...itemRows.values()]
          .filter((row) => {
            if (where?.sessionId && row.sessionId !== where.sessionId) {
              return false;
            }
            if (where?.id !== undefined && !matchIn(row.id, where.id)) {
              return false;
            }
            return true;
          })
          .map((row) => clone(row));
      },
    ),
    findOne: jest.fn(
      async (opts?: { where?: { id?: string; sessionId?: string } }) => {
        const where = opts?.where;
        if (!where) return null;
        for (const row of itemRows.values()) {
          if (where.id && row.id !== where.id) continue;
          if (where.sessionId && row.sessionId !== where.sessionId) continue;
          return clone(row);
        }
        return null;
      },
    ),
    count: jest.fn(async (opts?: { where?: { sessionId?: string } }) => {
      const sid = opts?.where?.sessionId;
      let n = 0;
      for (const row of itemRows.values()) {
        if (!sid || row.sessionId === sid) n += 1;
      }
      return n;
    }),
    delete: jest.fn(async (criteria: { id?: string; sessionId?: string }) => {
      for (const [key, row] of itemRows.entries()) {
        if (criteria.id && row.id !== criteria.id) continue;
        if (criteria.sessionId && row.sessionId !== criteria.sessionId) {
          continue;
        }
        itemRows.delete(key);
      }
      return { affected: 1 };
    }),
    createQueryBuilder: jest.fn(() => {
      let patch: Partial<SessionWorkspaceItem> = {};
      let params: {
        id?: string;
        sessionId?: string;
        prevVersion?: number;
      } = {};
      const qb = {
        update: jest.fn(() => qb),
        set: jest.fn((p: Partial<SessionWorkspaceItem>) => {
          patch = p;
          return qb;
        }),
        where: jest.fn(
          (
            _clause: string,
            p: { id?: string; sessionId?: string; prevVersion?: number },
          ) => {
            params = p;
            return qb;
          },
        ),
        execute: jest.fn(async () => {
          const existing = params.id ? itemRows.get(params.id) : undefined;
          if (
            !existing ||
            (params.sessionId && existing.sessionId !== params.sessionId) ||
            (params.prevVersion !== undefined &&
              existing.version !== params.prevVersion)
          ) {
            return { affected: 0 };
          }
          const updated: SessionWorkspaceItem = {
            ...clone(existing),
            ...clone(patch),
            updatedAt: patch.updatedAt ?? nextDate(),
          };
          itemRows.set(existing.id, clone(updated));
          return { affected: 1 };
        }),
      };
      return qb;
    }),
  } as unknown as Repository<SessionWorkspaceItem>;

  const sessionsRepo = {
    findOne: jest.fn(async (opts?: { where?: { id?: string } }) => {
      const id = opts?.where?.id;
      return id ? (sessionRows.get(id) ?? null) : null;
    }),
  } as unknown as Repository<AgentSession>;

  const createdKbDocs: Array<{ dto: CreateKbDocDto; doc: KbDocRow }> = [];
  const kbDocService =
    options?.withKbService === false
      ? null
      : ({
          create: jest.fn(async (dto: CreateKbDocDto, user: { id: number }) => {
            const doc = {
              id: randomUUID(),
              title: dto.title,
              content: dto.content,
              folder: dto.folder ?? "",
              tags: dto.tags ?? [],
              visibility: dto.visibility,
              sensitivity: dto.sensitivity ?? null,
              projectId: dto.projectId ?? null,
              aclUserIds: [],
              ownerUserId: user.id,
              version: 1,
              updatedByUserId: user.id,
              archivedAt: null,
              createdAt: nextDate(),
              updatedAt: nextDate(),
            } as unknown as KbDocRow;
            createdKbDocs.push({ dto, doc });
            return doc;
          }),
        } as unknown as KbDocService);

  const auditEvents: Array<Record<string, unknown>> = [];
  const auditService = {
    log: jest.fn(async (payload: Record<string, unknown>) => {
      auditEvents.push(payload);
    }),
  } as unknown as AuditService;

  const service = new SessionWorkspaceService(
    itemsRepo,
    sessionsRepo,
    kbDocService,
    auditService,
  );

  return { service, itemRows, createdKbDocs, auditEvents, kbDocService };
}

describe("SessionWorkspaceService", () => {
  it("enforces strict session ownership and handover read-only isolation", async () => {
    const { service } = makeHarness();

    // Owner creates item inside ownership scope
    let asserted = false;
    const created = await runOwnershipScope(async () => {
      const res = await service.create(
        SESSION_A_ID,
        {
          title: "Incident RCA Draft",
          artifactType: "markdown",
          content: "# Root Cause\nConnection pool saturation.",
        },
        OWNER_USER,
      );
      asserted = hasOwnershipAssertion("session_workspace", "write");
      return res;
    });
    expect(asserted).toBe(true);
    expect(created.version).toBe(1);
    expect(created.revisions).toHaveLength(1);

    // Non-owner user gets 404 AGENT_SESSION_NOT_FOUND on both read and write
    await expect(
      service.list(SESSION_A_ID, {}, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      service.update(SESSION_A_ID, created.id, { title: "Hijack" }, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // Handover assignee can read list/detail/diff, but cannot mutate
    const assigneeList = await service.list(SESSION_A_ID, {}, ASSIGNEE_USER);
    expect(assigneeList.total).toBe(1);
    const assigneeDetail = await service.getOne(
      SESSION_A_ID,
      created.id,
      ASSIGNEE_USER,
    );
    expect(assigneeDetail.id).toBe(created.id);
    await expect(
      service.update(
        SESSION_A_ID,
        created.id,
        { content: "unauthorized edit" },
        ASSIGNEE_USER,
      ),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // ADMIN can read and write any session
    const adminUpdated = await service.update(
      SESSION_A_ID,
      created.id,
      { content: "# Root Cause\nVerified by SRE.", changeNote: "Admin review" },
      ADMIN_USER,
    );
    expect(adminUpdated.version).toBe(2);

    // Cross-session isolation: Session B owner cannot read Session A's item via Session B URL
    await expect(
      service.getOne(SESSION_B_ID, created.id, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "SESSION_WORKSPACE_ITEM_NOT_FOUND" });

    // Missing session returns 404 AGENT_SESSION_NOT_FOUND
    await expect(
      service.list(MISSING_SESSION_ID, {}, ADMIN_USER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
  });

  it("versions updates immutably, caps history at 20 revisions, enforces optimistic lock, and restores prior revisions", async () => {
    const { service } = makeHarness();

    const item = await service.create(
      SESSION_A_ID,
      {
        title: "Deployment Checklist",
        artifactType: "checklist",
        content: "- [x] Backup DB\n- [ ] Run migration\n- [ ] Smoke check",
        tags: ["deploy", "prod"],
      },
      OWNER_USER,
    );
    expect(item.metadata.checklist).toEqual({
      totalItems: 3,
      checkedItems: 1,
      uncheckedItems: 2,
    });

    // Optimistic version mismatch returns 409
    await expect(
      service.update(
        SESSION_A_ID,
        item.id,
        { content: "stale write", expectedVersion: 99 },
        OWNER_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "SESSION_WORKSPACE_VERSION_CONFLICT",
    });

    // Perform 24 updates -> latest version is 25, retained window is v6..v25 (20 revisions)
    let latest = item;
    for (let i = 2; i <= 25; i += 1) {
      latest = await service.update(
        SESSION_A_ID,
        item.id,
        {
          content: `- [x] Backup DB\n- [x] Step ${i}\n- [ ] Smoke check`,
          changeNote: `Edit #${i}`,
          expectedVersion: latest.version,
        },
        OWNER_USER,
      );
    }

    expect(latest.version).toBe(25);
    expect(latest.revisions).toHaveLength(SESSION_WORKSPACE_MAX_REVISIONS);
    expect(latest.availableVersions[0]).toBe(6);
    expect(latest.availableVersions[latest.availableVersions.length - 1]).toBe(
      25,
    );

    // Pruned version (v1) cannot be restored -> 404
    await expect(
      service.restore(SESSION_A_ID, item.id, 1, {}, OWNER_USER),
    ).rejects.toMatchObject({
      errorCode: "SESSION_WORKSPACE_VERSION_NOT_FOUND",
    });

    // Restore retained v10 -> creates v26 with restoredFromVersion=10, window slides to v7..v26
    let restoreAsserted = false;
    const restored = await runOwnershipScope(async () => {
      const res = await service.restore(
        SESSION_A_ID,
        item.id,
        10,
        { changeNote: "Rollback to verified v10" },
        OWNER_USER,
      );
      restoreAsserted = hasOwnershipAssertion("session_workspace", "write");
      return res;
    });
    expect(restoreAsserted).toBe(true);
    expect(restored.version).toBe(26);
    expect(restored.content).toContain("Step 10");
    expect(restored.revisions).toHaveLength(SESSION_WORKSPACE_MAX_REVISIONS);
    const newestSnapshot = restored.revisions[restored.revisions.length - 1];
    expect(newestSnapshot.version).toBe(26);
    expect(newestSnapshot.restoredFromVersion).toBe(10);
    expect(newestSnapshot.changeNote).toBe("Rollback to verified v10");
  });

  it("computes accurate line-by-line unified diff stats and hunks between revisions", async () => {
    const { service } = makeHarness();

    const item = await service.create(
      SESSION_A_ID,
      {
        title: "Orders Slow Query",
        artifactType: "code",
        language: "sql",
        content: [
          "SELECT id, status, created_at",
          "FROM orders",
          "WHERE status = 'pending'",
          "ORDER BY created_at DESC;",
        ].join("\n"),
      },
      OWNER_USER,
    );

    await service.update(
      SESSION_A_ID,
      item.id,
      {
        title: "Orders Slow Query (Indexed)",
        content: [
          "SELECT id, status, created_at",
          "FROM orders",
          "WHERE status = 'pending'",
          "  AND created_at >= NOW() - INTERVAL '7 days'",
          "ORDER BY created_at DESC",
          "LIMIT 100;",
        ].join("\n"),
      },
      OWNER_USER,
    );

    const diff = await service.diff(
      SESSION_A_ID,
      item.id,
      { from: 1, to: 2, contextLines: 2 },
      OWNER_USER,
    );

    expect(diff.fromVersion).toBe(1);
    expect(diff.toVersion).toBe(2);
    expect(diff.titleChanged).toBe(true);
    expect(diff.stats.additions).toBe(3);
    expect(diff.stats.deletions).toBe(1);
    expect(diff.stats.unchanged).toBe(3);
    expect(diff.stats.hunkCount).toBe(1);
    expect(diff.hunks[0].header).toContain("@@");
    expect(diff.unifiedDiff).toContain("+LIMIT 100;");
    expect(diff.unifiedDiff).toContain("-ORDER BY created_at DESC;");

    // Direct utility check on identical texts produces empty hunks
    const noopDiff = computeUnifiedLineDiff("line1\nline2", "line1\nline2");
    expect(noopDiff.stats.totalChanges).toBe(0);
    expect(noopDiff.hunks).toEqual([]);
    expect(noopDiff.unifiedDiff).toBe("");
  });

  it("pins, unpins, and reorders artifacts without bumping content version", async () => {
    const { service } = makeHarness();

    const a = await service.create(
      SESSION_A_ID,
      {
        title: "Architecture Diagram",
        artifactType: "mermaid",
        content: "flowchart LR\n  A-->B",
      },
      OWNER_USER,
    );
    const b = await service.create(
      SESSION_A_ID,
      {
        title: "Export Dataset",
        artifactType: "csv",
        content: "id,latency_ms\n1,42\n2,88",
      },
      OWNER_USER,
    );
    const c = await service.create(
      SESSION_A_ID,
      {
        title: "Preview Widget",
        artifactType: "html_preview",
        content: "<div><script>alert(1)</script></div>",
      },
      OWNER_USER,
    );

    expect(a.metadata.mermaid?.diagramType).toBe("flowchart");
    expect(b.metadata.csv).toEqual({
      rowCount: 2,
      columnCount: 2,
      headers: ["id", "latency_ms"],
    });
    expect(c.metadata.htmlPreview).toEqual({
      sandboxRecommended: true,
      hasScriptTag: true,
      hasInlineEventHandler: false,
    });

    const pinnedB = await service.pin(
      SESSION_A_ID,
      b.id,
      { pinned: true, pinOrder: 0 },
      OWNER_USER,
    );
    expect(pinnedB.pinned).toBe(true);
    expect(pinnedB.pinnedAt).not.toBeNull();
    expect(pinnedB.version).toBe(1); // Pin does not pollute version history

    const pinnedA = await service.pin(
      SESSION_A_ID,
      a.id,
      { pinned: true, pinOrder: 1 },
      OWNER_USER,
    );
    expect(pinnedA.pinned).toBe(true);

    const listed1 = await service.list(SESSION_A_ID, {}, OWNER_USER);
    expect(listed1.pinnedCount).toBe(2);
    expect(listed1.items.map((x) => x.id)).toEqual([b.id, a.id, c.id]);

    // Reorder A before B
    const reordered = await service.reorder(
      SESSION_A_ID,
      { itemIds: [a.id, b.id, c.id] },
      OWNER_USER,
    );
    expect(reordered.items.map((x) => x.id)).toEqual([a.id, b.id, c.id]);
    expect(reordered.items[0].version).toBe(1);

    // Delete item C
    const del = await service.remove(SESSION_A_ID, c.id, OWNER_USER);
    expect(del).toEqual({ deleted: true, id: c.id, sessionId: SESSION_A_ID });
    const afterDel = await service.list(SESSION_A_ID, {}, OWNER_USER);
    expect(afterDel.total).toBe(2);
  });

  it("promotes artifacts directly to Knowledge Base draft and generates provenance-linked SOP / Task prefills", async () => {
    const { service, createdKbDocs } = makeHarness({ withKbService: true });

    const rca = await service.create(
      SESSION_A_ID,
      {
        title: "Redis Cluster Failover Runbook",
        artifactType: "checklist",
        content:
          "- [x] Check sentinel quorum\n- [ ] Promote replica\n- [ ] Verify client reconnect",
        summary: "Standard runbook distilled from incident triage",
        tags: ["redis", "runbook"],
        sourceStepSeq: 14,
      },
      OWNER_USER,
    );

    // 1. KB dryRun returns ready-to-save payload without creating doc
    const kbDryRun = await service.promote(
      SESSION_A_ID,
      rca.id,
      { target: "kb_doc", dryRun: true, folder: "sre/runbooks" },
      OWNER_USER,
    );
    expect(kbDryRun.created).toBe(false);
    expect(kbDryRun.mode).toBe("prefill");
    expect(createdKbDocs).toHaveLength(0);
    expect(kbDryRun.provenance.sessionId).toBe(SESSION_A_ID);
    expect(kbDryRun.provenance.itemId).toBe(rca.id);
    expect(kbDryRun.provenance.sourceStepSeq).toBe(14);
    expect(String(kbDryRun.payload.content)).toContain(SESSION_A_ID);

    // 2. KB direct promote persists real KB doc draft via KbDocService & logs provenance on workspace item
    const kbCreated = await service.promote(
      SESSION_A_ID,
      rca.id,
      { target: "kb_doc", folder: "sre/runbooks", visibility: "private" },
      OWNER_USER,
    );
    expect(kbCreated.created).toBe(true);
    expect(kbCreated.mode).toBe("created");
    expect(kbCreated.assetId).toBeTruthy();
    expect(kbCreated.assetUrl).toContain(kbCreated.assetId!);
    expect(createdKbDocs).toHaveLength(1);
    expect(createdKbDocs[0].dto.folder).toBe("sre/runbooks");
    expect(createdKbDocs[0].dto.visibility).toBe("private");

    // 3. SOP draft prefill extracts steps & embeds provenance in front-matter
    const sopRes = await service.promote(
      SESSION_A_ID,
      rca.id,
      { target: "sop_draft" },
      OWNER_USER,
    );
    expect(sopRes.mode).toBe("prefill");
    expect(sopRes.targetEndpoint).toBe("POST /api/sops");
    expect(sopRes.payload.slug).toMatch(/^[a-z0-9][a-z0-9-]{0,127}$/);
    expect(String(sopRes.payload.frontMatterYaml)).toContain(
      `source_session_id: ${SESSION_A_ID}`,
    );
    expect(String(sopRes.payload.frontMatterYaml)).toContain(
      `source_workspace_item_id: ${rca.id}`,
    );
    expect(sopRes.payload.extractedSteps).toEqual([
      "Check sentinel quorum",
      "Promote replica",
      "Verify client reconnect",
    ]);

    // 4. Task draft prefill from Python code artifact infers runtime=python and defaults to paused+manual
    const pyScript = await service.create(
      SESSION_A_ID,
      {
        title: "Prune Stale Cache Keys",
        artifactType: "code",
        language: "python",
        content: "import redis\nprint('pruning...')\n",
      },
      OWNER_USER,
    );
    const taskRes = await service.promote(
      SESSION_A_ID,
      pyScript.id,
      { target: "task_draft" },
      OWNER_USER,
    );
    expect(taskRes.targetEndpoint).toBe("POST /api/tasks");
    expect(taskRes.payload.status).toBe(TaskStatus.PAUSED);
    expect(taskRes.payload.triggerType).toBe(TaskTriggerType.MANUAL);
    expect(taskRes.payload.runtime).toBe(TaskRuntime.PYTHON);
    expect(taskRes.payload.codeSource).toBe(TaskCodeSource.GLUE);
    expect(taskRes.payload.glueSource).toBe(
      "import redis\nprint('pruning...')\n",
    );
    expect(String(taskRes.payload.glueRemark)).toContain(SESSION_A_ID);
    expect(String(taskRes.payload.glueRemark)).toContain(pyScript.id);

    // Provenance records are stored back on the item
    const refreshedRca = await service.getOne(SESSION_A_ID, rca.id, OWNER_USER);
    expect(refreshedRca.promotedAssets).toHaveLength(2);
    expect(refreshedRca.promotedAssets[0].target).toBe("kb_doc");
    expect(refreshedRca.promotedAssets[0].assetId).toBe(kbCreated.assetId);
    expect(refreshedRca.promotedAssets[1].target).toBe("sop_draft");
  });

  it("throws SESSION_WORKSPACE_VERSION_CONFLICT on concurrent update() and restore() races via atomic conditional UPDATE", async () => {
    const { service, itemRows } = makeHarness();

    const created = await service.create(
      SESSION_A_ID,
      {
        title: "Incident Plan",
        artifactType: "markdown",
        content: "v1 body",
      },
      OWNER_USER,
    );

    const v2 = await service.update(
      SESSION_A_ID,
      created.id,
      { content: "v2 body" },
      OWNER_USER,
    );
    expect(v2.version).toBe(2);

    // Simulate concurrent writer bumping version between findOne and conditional UPDATE during update()
    const origFindOne = service["items"].findOne as jest.Mock;
    origFindOne.mockImplementationOnce(async () => {
      const stale = structuredClone(itemRows.get(created.id)!);
      // Concurrent writer commits v3 right after stale read
      const current = itemRows.get(created.id)!;
      itemRows.set(created.id, {
        ...current,
        version: 3,
        content: "v3 concurrent winner",
      });
      return stale;
    });

    await expect(
      service.update(
        SESSION_A_ID,
        created.id,
        { content: "stale v2->v3 overwrite attempt" },
        OWNER_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "SESSION_WORKSPACE_VERSION_CONFLICT",
    });
    // Concurrent winner must remain intact
    expect(itemRows.get(created.id)?.version).toBe(3);
    expect(itemRows.get(created.id)?.content).toBe("v3 concurrent winner");

    // Simulate concurrent writer bumping version between findOne and conditional UPDATE during restore()
    origFindOne.mockImplementationOnce(async () => {
      const stale = structuredClone(itemRows.get(created.id)!);
      const current = itemRows.get(created.id)!;
      itemRows.set(created.id, {
        ...current,
        version: 4,
        content: "v4 concurrent winner",
      });
      return stale;
    });

    await expect(
      service.restore(SESSION_A_ID, created.id, 1, {}, OWNER_USER),
    ).rejects.toMatchObject({
      errorCode: "SESSION_WORKSPACE_VERSION_CONFLICT",
    });
    expect(itemRows.get(created.id)?.version).toBe(4);
    expect(itemRows.get(created.id)?.content).toBe("v4 concurrent winner");
  });

  it("migration AddSessionPinnedArtifacts1790000000416 has symmetrical idempotent up/down DDL", async () => {
    const migration = new AddSessionPinnedArtifacts1790000000416();
    expect(migration.name).toBe("AddSessionPinnedArtifacts1790000000416");
    expect(migration.name.endsWith("1790000000416")).toBe(true);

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

    expect(upSql).toHaveLength(4);
    expect(upSql[0]).toContain(
      'CREATE TABLE IF NOT EXISTS "session_workspace_items"',
    );
    expect(upSql[1]).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_session_workspace_items_session_pin_order"',
    );
    expect(upSql[2]).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_session_workspace_items_session_type"',
    );
    expect(upSql[3]).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_session_workspace_items_owner_updated"',
    );

    expect(downSql).toHaveLength(4);
    expect(downSql[0]).toContain(
      'DROP INDEX IF EXISTS "idx_session_workspace_items_owner_updated"',
    );
    expect(downSql[1]).toContain(
      'DROP INDEX IF EXISTS "idx_session_workspace_items_session_type"',
    );
    expect(downSql[2]).toContain(
      'DROP INDEX IF EXISTS "idx_session_workspace_items_session_pin_order"',
    );
    expect(downSql[3]).toContain(
      'DROP TABLE IF EXISTS "session_workspace_items"',
    );
  });
});
