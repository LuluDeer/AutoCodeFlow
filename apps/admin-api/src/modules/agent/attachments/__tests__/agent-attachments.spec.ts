import { createHash } from "node:crypto";
import type { Repository } from "typeorm";

import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddAgentSessionAttachments1790000000385 } from "../../../../migrations/1790000000385-AddAgentSessionAttachments";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_FILES_PER_SESSION,
  ATTACHMENT_MAX_SESSION_TOTAL_BYTES,
  ATTACHMENT_WRITE_GUARD_RESOURCE,
} from "../agent-attachments.constants";
import { redactAttachmentText } from "../agent-attachments.redactor";
import { AgentAttachmentsService } from "../agent-attachments.service";
import type { AgentSessionAttachment } from "../entities/agent-session-attachment.entity";
import {
  LIST_ATTACHMENTS_TOOL_NAME,
  READ_ATTACHMENT_TOOL_NAME,
  READ_ATTACHMENT_TOOL_SPECS,
  ReadAttachmentToolHandler,
  executeListAttachmentsTool,
  executeReadAttachmentTool,
} from "../read-attachment.tool-handler";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const ATT_ID_1 = "22222222-2222-4222-8222-222222222222";
const ATT_ID_2 = "33333333-3333-4333-8333-333333333333";

const OWNER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ASSIGNEE: AuthUser = {
  id: 102,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const STRANGER: AuthUser = {
  id: 103,
  username: "eve",
  email: "eve@example.com",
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

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: ASSIGNEE.id,
    kind: "employee_chat",
    status: "running",
    ...overrides,
  } as AgentSession;
}

function makeInMemoryService(session: AgentSession = makeSession()) {
  const store = new Map<string, AgentSessionAttachment>();
  let idCounter = 0;

  const repo = {
    create: jest.fn((data: Partial<AgentSessionAttachment>) => ({
      ...data,
    })),
    save: jest.fn(async (entity: Partial<AgentSessionAttachment>) => {
      const id =
        entity.id ??
        (idCounter++ === 0
          ? ATT_ID_1
          : `44444444-4444-4444-8444-${String(idCounter).padStart(12, "0")}`);
      const row = {
        ...entity,
        id,
        createdAt: entity.createdAt ?? new Date("2026-12-26T18:00:00.000Z"),
      } as AgentSessionAttachment;
      store.set(id, row);
      return row;
    }),
    findOne: jest.fn(
      async (opts: { where: { id: string; sessionId: string } }) => {
        const row = store.get(opts.where.id);
        if (!row || row.sessionId !== opts.where.sessionId) return null;
        return row;
      },
    ),
    delete: jest.fn(async (where: { id: string; sessionId: string }) => {
      const row = store.get(where.id);
      if (!row || row.sessionId !== where.sessionId) {
        return { affected: 0 };
      }
      store.delete(where.id);
      return { affected: 1 };
    }),
    createQueryBuilder: jest.fn(() => {
      let targetSessionId = "";
      const qb = {
        select: jest.fn(() => qb),
        addSelect: jest.fn(() => qb),
        where: jest.fn((_sql: string, params: { sessionId: string }) => {
          targetSessionId = params.sessionId;
          return qb;
        }),
        orderBy: jest.fn(() => qb),
        limit: jest.fn(() => qb),
        getRawOne: jest.fn(async () => {
          const rows = [...store.values()].filter(
            (r) => r.sessionId === targetSessionId,
          );
          return {
            cnt: String(rows.length),
            totalBytes: String(rows.reduce((acc, r) => acc + r.sizeBytes, 0)),
          };
        }),
        getRawMany: jest.fn(async () => {
          return [...store.values()]
            .filter((r) => r.sessionId === targetSessionId)
            .map((r) => ({
              id: r.id,
              sessionId: r.sessionId,
              ownerUserId: r.ownerUserId,
              filename: r.filename,
              mimeType: r.mimeType,
              kind: r.kind,
              sizeBytes: r.sizeBytes,
              sha256: r.sha256,
              redacted: r.redacted,
              metadata: r.metadata,
              createdAt: r.createdAt,
              textLength: r.textContent ? r.textContent.length : 0,
              hasStorageRef: r.storageRef !== null && r.storageRef.length > 0,
            }));
        }),
      };
      return qb;
    }),
  };

  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (id !== session.id) {
        throw new Error(`Unexpected session ${id}`);
      }
      return session;
    }),
  } as unknown as AgentSessionService;

  const service = new AgentAttachmentsService(
    repo as unknown as Repository<AgentSessionAttachment>,
    sessions,
  );
  return { service, repo, store };
}

describe("AgentAttachments (W44-6)", () => {
  describe("redactAttachmentText", () => {
    it("redacts API keys, Bearer tokens, PEM private keys, and DB URLs while keeping structure", () => {
      const sample = [
        "date,amount,note",
        "2026-12-01,100,Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload",
        "key=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
        "acf=acf_0123456789abcdef0123456789",
        "dsn=postgresql://admin:superSecretPass99@db.internal:5432/prod",
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtoken\n-----END RSA PRIVATE KEY-----",
      ].join("\n");

      const res = redactAttachmentText(sample);
      expect(res.redacted).toBe(true);
      expect(res.text).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
      expect(res.text).not.toContain(
        "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      );
      expect(res.text).not.toContain("acf_0123456789abcdef0123456789");
      expect(res.text).not.toContain("superSecretPass99");
      expect(res.text).not.toContain("MIIEpAIBAAKCAQEAtoken");
      expect(res.text).toContain("[REDACTED_PRIVATE_KEY]");
      expect(res.text).toContain("date,amount,note");
      expect(res.matchedRules.length).toBeGreaterThanOrEqual(4);

      // Idempotent on already-redacted text
      const second = redactAttachmentText(res.text);
      expect(second.redacted).toBe(false);
      expect(second.text).toBe(res.text);
    });

    it("leaves clean CSV/JSON untouched with redacted=false", () => {
      const csv = "region,revenue,orders\nEast,125000,42\nWest,98000,31\n";
      const res = redactAttachmentText(csv);
      expect(res.redacted).toBe(false);
      expect(res.text).toBe(csv);
      expect(res.matchedRules).toEqual([]);
    });

    it("completes in < 100ms on pathological ReDoS input while still redacting kv_secret_assignment", () => {
      const pathological = "a".repeat(500_000) + "!";
      const t0 = performance.now();
      const res = redactAttachmentText(pathological);
      const elapsedMs = performance.now() - t0;

      expect(res.redacted).toBe(false);
      expect(elapsedMs).toBeLessThan(100);

      const kv = redactAttachmentText(
        '{"my_service_api_key":"super_secret_123456","db_password":"top_secret_987654"}',
      );
      expect(kv.redacted).toBe(true);
      expect(kv.matchedRules).toContain("kv_secret_assignment");
      expect(kv.text).not.toContain("super_secret_123456");
      expect(kv.text).not.toContain("top_secret_987654");
    });
  });

  describe("AgentAttachmentsService", () => {
    it("uploads text attachment with redaction, SHA-256, and WriteGuard ownership assertion", async () => {
      const { service } = makeInMemoryService();
      let recorded = false;

      const meta = await runOwnershipScope(async () => {
        const created = await service.upload(
          SESSION_ID,
          {
            filename: "../reports/q4-report.csv",
            content:
              "col,val\ntoken,Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
          },
          OWNER,
        );
        recorded = hasOwnershipAssertion(
          ATTACHMENT_WRITE_GUARD_RESOURCE,
          "write",
        );
        return created;
      });

      expect(recorded).toBe(true);
      expect(meta.filename).toBe("q4-report.csv");
      expect(meta.mimeType).toBe("text/csv");
      expect(meta.kind).toBe("text");
      expect(meta.ownerUserId).toBe(OWNER.id);
      expect(meta.redacted).toBe(true);
      expect(meta.hasText).toBe(true);
      expect(meta.hasPreview).toBe(true);

      const detail = await service.getOne(SESSION_ID, meta.id, OWNER);
      expect(detail.textContent).toContain("Bearer [REDACTED]");
      expect(detail.dataUrl).toBeNull();
      expect(meta.sha256).toBe(
        createHash("sha256")
          .update(Buffer.from(detail.textContent!, "utf8"))
          .digest("hex"),
      );
    });

    it("uploads PNG screenshot via dataUrl and supports preview + binary download", async () => {
      const { service } = makeInMemoryService();
      const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]);
      const dataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;

      const meta = await service.upload(
        SESSION_ID,
        { filename: "dashboard.png", dataUrl },
        OWNER,
      );
      expect(meta.kind).toBe("image");
      expect(meta.mimeType).toBe("image/png");
      expect(meta.hasText).toBe(false);
      expect(meta.hasPreview).toBe(true);

      const detail = await service.getOne(SESSION_ID, meta.id, OWNER);
      expect(detail.dataUrl).toBe(dataUrl);
      expect(detail.textContent).toBeNull();

      const download = await service.getDownloadPayload(
        SESSION_ID,
        meta.id,
        OWNER,
      );
      expect(download.buffer.equals(pngBytes)).toBe(true);
      expect(download.mimeType).toBe("image/png");
    });

    it("enforces ownership: non-owner gets 404, handover assignee can read only, ADMIN can read/write", async () => {
      const { service } = makeInMemoryService();
      const meta = await service.upload(
        SESSION_ID,
        { filename: "notes.md", content: "# Hello" },
        OWNER,
      );

      // Stranger gets 404 on read and write
      await expect(
        service.listForSession(SESSION_ID, STRANGER),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        service.getOne(SESSION_ID, meta.id, STRANGER),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        service.upload(
          SESSION_ID,
          { filename: "x.txt", content: "hi" },
          STRANGER,
        ),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        service.remove(SESSION_ID, meta.id, STRANGER),
      ).rejects.toMatchObject({ status: 404 });

      // Handover assignee can read, cannot upload or delete
      const list = await service.listForSession(SESSION_ID, ASSIGNEE);
      expect(list.items).toHaveLength(1);
      await expect(
        service.remove(SESSION_ID, meta.id, ASSIGNEE),
      ).rejects.toMatchObject({ status: 404 });

      // ADMIN can delete
      const deleted = await service.remove(SESSION_ID, meta.id, ADMIN);
      expect(deleted).toEqual({
        deleted: true,
        id: meta.id,
        sessionId: SESSION_ID,
      });
    });

    it("enforces file size (5MB), blocked MIME (SVG), count (20), and total size (20MB) quotas", async () => {
      const { service, store } = makeInMemoryService();

      await expect(
        service.upload(
          SESSION_ID,
          {
            filename: "huge.txt",
            content: "a".repeat(ATTACHMENT_MAX_FILE_BYTES + 1),
          },
          OWNER,
        ),
      ).rejects.toMatchObject({ status: 413 });

      await expect(
        service.upload(
          SESSION_ID,
          {
            filename: "xss.svg",
            mimeType: "image/svg+xml",
            content: "<svg></svg>",
          },
          OWNER,
        ),
      ).rejects.toMatchObject({ status: 415 });

      // Seed 19MB already stored
      store.set(ATT_ID_2, {
        id: ATT_ID_2,
        sessionId: SESSION_ID,
        ownerUserId: OWNER.id,
        filename: "big.bin",
        mimeType: "application/octet-stream",
        kind: "binary",
        sizeBytes: ATTACHMENT_MAX_SESSION_TOTAL_BYTES - 10,
        sha256: "0".repeat(64),
        textContent: null,
        storageRef: "data:application/octet-stream;base64,AA==",
        redacted: false,
        metadata: {},
        createdAt: new Date(),
      });

      await expect(
        service.upload(
          SESSION_ID,
          { filename: "overflow.txt", content: "01234567890" },
          OWNER,
        ),
      ).rejects.toMatchObject({ status: 413 });

      // Seed 20 small rows to hit count quota
      store.clear();
      for (let i = 0; i < ATTACHMENT_MAX_FILES_PER_SESSION; i++) {
        store.set(`id-${i}`, {
          id: `id-${i}`,
          sessionId: SESSION_ID,
          ownerUserId: OWNER.id,
          filename: `f-${i}.txt`,
          mimeType: "text/plain",
          kind: "text",
          sizeBytes: 10,
          sha256: "0".repeat(64),
          textContent: "0123456789",
          storageRef: null,
          redacted: false,
          metadata: {},
          createdAt: new Date(),
        });
      }

      await expect(
        service.upload(
          SESSION_ID,
          { filename: "21st.txt", content: "hi" },
          OWNER,
        ),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("supports paginated readForTool and returns readable=false for images", async () => {
      const { service } = makeInMemoryService();
      const body = "A".repeat(250);
      const textMeta = await service.upload(
        SESSION_ID,
        { filename: "long.log", content: body },
        OWNER,
      );
      const imgMeta = await service.upload(
        SESSION_ID,
        {
          filename: "shot.png",
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        },
        OWNER,
      );

      const page1 = await service.readForTool(SESSION_ID, textMeta.id, {
        offset: 0,
        maxChars: 100,
      });
      expect(page1.found).toBe(true);
      expect(page1.readable).toBe(true);
      expect(page1.length).toBe(100);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextOffset).toBe(100);

      const page3 = await service.readForTool(SESSION_ID, textMeta.id, {
        offset: 200,
        maxChars: 100,
      });
      expect(page3.length).toBe(50);
      expect(page3.hasMore).toBe(false);
      expect(page3.nextOffset).toBeNull();

      const imgRead = await service.readForTool(SESSION_ID, imgMeta.id);
      expect(imgRead.found).toBe(true);
      expect(imgRead.readable).toBe(false);
      expect(imgRead.content).toBeNull();
      expect(imgRead.note).toContain("shot.png");

      const missing = await service.readForTool(SESSION_ID, ATT_ID_2);
      expect(missing.found).toBe(false);
    });
  });

  describe("ReadAttachmentToolHandler & specs", () => {
    it("exports read-tier specs and rejects injected sessionId argument", async () => {
      expect(READ_ATTACHMENT_TOOL_SPECS.map((s) => s.name)).toEqual([
        LIST_ATTACHMENTS_TOOL_NAME,
        READ_ATTACHMENT_TOOL_NAME,
      ]);
      for (const spec of READ_ATTACHMENT_TOOL_SPECS) {
        expect(spec.tier).toBe("read");
        expect(spec.effectBound).toBe("call");
        expect(spec.resourceKind).toBe("none");
      }

      const { service } = makeInMemoryService();
      const meta = await service.upload(
        SESSION_ID,
        { filename: "data.json", content: '{"ok":true}' },
        OWNER,
      );
      const handler = new ReadAttachmentToolHandler(service);

      await expect(
        executeListAttachmentsTool(
          { sessionId: "other-session" },
          { sessionId: SESSION_ID, resolveService: () => service },
        ),
      ).rejects.toThrow(/不接受参数 sessionId/);

      await expect(
        executeReadAttachmentTool(
          { attachmentId: "not-a-uuid" },
          { sessionId: SESSION_ID, resolveService: () => service },
        ),
      ).rejects.toThrow(/attachmentId/);

      const listed = await handler.handleListAttachments(
        {},
        { sessionId: SESSION_ID },
      );
      expect(listed.totalCount).toBe(1);
      expect(listed.items[0].id).toBe(meta.id);

      const read = await handler.handleReadAttachment(
        { attachmentId: meta.id, offset: 0, maxChars: 100 },
        { sessionId: SESSION_ID },
      );
      expect(read.found).toBe(true);
      expect(read.content).toBe('{"ok":true}');
    });
  });

  describe("Migration 1790000000385", () => {
    it("has valid class name and idempotent up/down DDL", async () => {
      const m = new AddAgentSessionAttachments1790000000385();
      expect(m.name).toBe("AddAgentSessionAttachments1790000000385");

      const upSql: string[] = [];
      const downSql: string[] = [];
      await m.up({
        query: async (sql: string) => {
          upSql.push(sql);
        },
      } as never);
      await m.down({
        query: async (sql: string) => {
          downSql.push(sql);
        },
      } as never);

      expect(upSql.length).toBeGreaterThanOrEqual(3);
      expect(upSql.every((s) => /IF NOT EXISTS/i.test(s))).toBe(true);
      expect(downSql.length).toBeGreaterThanOrEqual(3);
      expect(downSql.every((s) => /IF EXISTS/i.test(s))).toBe(true);
    });
  });
});
