// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1024 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import {
  KB_BATCH_MAX_DECODED_BYTES,
  KB_BATCH_MAX_FILES,
  KB_BATCH_MAX_REINDEX_LIMIT,
  KbBatchUploadFileDto,
  KbBatchUploadRequestDto,
  KbFolderTreeQueryDto,
} from "../dto/kb-batch.dto";
import { KbBatchController } from "../kb-batch.controller";
import { KbBatchService } from "../kb-batch.service";
import {
  buildKbFolderTree,
  decodeStrictBatchBase64,
  deriveDocTitle,
  extractBatchFileContent,
  sanitizeKbFolderPath,
} from "../kb-batch.util";

// ── Minimal Stored-ZIP Builder for Real Extractor Tests (Zero Deps) ────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(
  entries: ReadonlyArray<{ name: string; content: string | Buffer }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8");
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildMinimalDocx(paragraphs: string[]): Buffer {
  const bodyXml = paragraphs
    .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
    .join("");
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${bodyXml}</w:body></w:document>`;
  return buildStoredZip([{ name: "word/document.xml", content: documentXml }]);
}

function buildMinimalPdf(text: string): Buffer {
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const pdf =
    `%PDF-1.4\n` +
    `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
    `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
    `3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n` +
    `4 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n` +
    `%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

// ── Test Users & Mock Harness ──────────────────────────────────────────────

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const PROJECT_UUID = "11111111-1111-4111-8111-111111111111";

interface QueryCall {
  sql: string;
  params: unknown[];
}

function makeMockDataSource(
  handler: (sql: string, params: unknown[]) => unknown | Promise<unknown>,
) {
  const calls: QueryCall[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return handler(sql, params);
  });
  const transaction = jest.fn(
    async (cb: (em: { query: typeof query }) => Promise<unknown>) =>
      cb({ query }),
  );
  const dataSource = { query, transaction } as unknown as DataSource;
  return { dataSource, query, transaction, calls };
}

function makeMockAudit() {
  const payloads: AuditLogPayload[] = [];
  const log = jest.fn(async (payload: AuditLogPayload) => {
    payloads.push(payload);
  });
  return {
    audit: { log } as unknown as AuditService,
    log,
    payloads,
  };
}

// ── Pure Helper Tests ──────────────────────────────────────────────────────

describe("kb-batch.util — Folder Tree & Extraction Helpers", () => {
  describe("sanitizeKbFolderPath & buildKbFolderTree", () => {
    it("normalizes slashes, trims segments, and strips path traversal safely", () => {
      expect(sanitizeKbFolderPath("/ops/runbooks/redis/")).toBe(
        "ops/runbooks/redis",
      );
      expect(sanitizeKbFolderPath("ops\\\\runbooks///redis")).toBe(
        "ops/runbooks/redis",
      );
      expect(sanitizeKbFolderPath("../../security/policies")).toBe(
        "security/policies",
      );
      expect(sanitizeKbFolderPath("ops/runbooks/../redis/./v2")).toBe(
        "ops/redis/v2",
      );
      expect(sanitizeKbFolderPath("C:\\ops\\runbooks")).toBe("ops/runbooks");
      expect(sanitizeKbFolderPath("../../../")).toBe("");
      expect(sanitizeKbFolderPath("   ")).toBe("");
      expect(sanitizeKbFolderPath(null)).toBe("");
    });

    it("builds a sorted nested folder tree with exact docCount and rolled-up totalDocCount", () => {
      const tree = buildKbFolderTree([
        { folderPath: "ops/runbooks/redis" },
        { folderPath: "ops/runbooks/redis" },
        { folderPath: "ops/runbooks/postgres" },
        { folderPath: "ops" },
        { category: "security/policies" },
        { folder: "../../security/policies" },
        { folderPath: "" },
        { folderPath: "   " },
      ]);

      expect(tree.totalDocs).toBe(8);
      expect(tree.rootDocCount).toBe(2);
      expect(tree.folderCount).toBe(6);
      expect(tree.nodes.map((n) => n.name)).toEqual(["ops", "security"]);

      const ops = tree.nodes[0];
      expect(ops.path).toBe("ops");
      expect(ops.docCount).toBe(1);
      expect(ops.totalDocCount).toBe(4);
      expect(ops.children).toHaveLength(1);

      const runbooks = ops.children[0];
      expect(runbooks.path).toBe("ops/runbooks");
      expect(runbooks.docCount).toBe(0);
      expect(runbooks.totalDocCount).toBe(3);
      expect(runbooks.children.map((c) => c.name)).toEqual([
        "postgres",
        "redis",
      ]);
      expect(runbooks.children[0]).toMatchObject({
        path: "ops/runbooks/postgres",
        docCount: 1,
        totalDocCount: 1,
      });
      expect(runbooks.children[1]).toMatchObject({
        path: "ops/runbooks/redis",
        docCount: 2,
        totalDocCount: 2,
      });

      const security = tree.nodes[1];
      expect(security.docCount).toBe(0);
      expect(security.totalDocCount).toBe(2);
      expect(security.children[0]).toMatchObject({
        path: "security/policies",
        docCount: 2,
        totalDocCount: 2,
      });
    });

    it("supports weighted aggregated rows from SQL GROUP BY", () => {
      const tree = buildKbFolderTree([
        { folder: "infra/k8s", count: 5 },
        { folder: "infra", count: 3 },
        { folder: "", count: 4 },
      ]);
      expect(tree.totalDocs).toBe(12);
      expect(tree.rootDocCount).toBe(4);
      expect(tree.nodes[0]).toMatchObject({
        path: "infra",
        docCount: 3,
        totalDocCount: 8,
      });
      expect(tree.nodes[0].children[0]).toMatchObject({
        path: "infra/k8s",
        docCount: 5,
        totalDocCount: 5,
      });
    });
  });

  describe("extractBatchFileContent", () => {
    it("extracts UTF-8 Markdown, scrubs secrets via sanitizeSecrets, and splits clean chunks", () => {
      const md =
        "# Redis Failover Runbook\n\n" +
        "Step 1: Verify sentinel quorum with Authorization: Bearer super-secret-jwt-token-value-1234567890.\n\n" +
        "Step 2: Promote replica and verify health.";

      const res = extractBatchFileContent({
        filename: "redis-failover.md",
        mimeType: "text/markdown",
        contentText: md,
      });

      expect(res.ok).toBe(true);
      if ("error" in res) return;
      expect(res.format).toBe("markdown");
      expect(res.redacted).toBe(true);
      expect(res.content).not.toContain(
        "super-secret-jwt-token-value-1234567890",
      );
      expect(res.content).toContain("[REDACTED]");
      expect(res.chunks.length).toBe(3);
      for (const chunk of res.chunks) {
        expect(res.content.slice(chunk.startOffset, chunk.endOffset)).toBe(
          chunk.text,
        );
      }
      expect(res.warnings.some((w) => /redacted/i.test(w))).toBe(true);
    });

    it("extracts real DOCX binary via base64 using attachment-extractor.util.ts", () => {
      const docxBuf = buildMinimalDocx([
        "Incident Response Checklist",
        "Check dashboards and notify on-call engineer.",
      ]);

      const res = extractBatchFileContent({
        filename: "incident-checklist.docx",
        contentBase64: docxBuf.toString("base64"),
      });

      expect(res.ok).toBe(true);
      if ("error" in res) return;
      expect(res.format).toBe("docx");
      expect(res.content).toContain("Incident Response Checklist");
      expect(res.content).toContain("notify on-call engineer");
      expect(res.chunkCount).toBeGreaterThanOrEqual(1);
    });

    it("extracts real PDF binary via base64 using attachment-extractor.util.ts", () => {
      const pdfBuf = buildMinimalPdf("AutoCodeFlow Security Policy 2026");

      const res = extractBatchFileContent({
        filename: "security-policy.pdf",
        contentBase64: `data:application/pdf;base64,${pdfBuf.toString("base64")}`,
      });

      expect(res.ok).toBe(true);
      if ("error" in res) return;
      expect(res.format).toBe("pdf");
      expect(res.content).toContain("AutoCodeFlow Security Policy 2026");
      expect(res.chunkCount).toBe(1);
    });

    it("extracts CSV content with structured preview", () => {
      const res = extractBatchFileContent({
        filename: "services.csv",
        contentText: "service,owner,tier\nredis,ops,p0\nsearch,platform,p1\n",
      });

      expect(res.ok).toBe(true);
      if ("error" in res) return;
      expect(res.format).toBe("csv");
      expect(res.content).toContain("redis");
      expect(res.content).toContain("platform");
    });

    it("rejects zip-slip archive via attachment-extractor security guard", () => {
      const maliciousZip = buildStoredZip([
        { name: "../../etc/passwd", content: "root:x:0:0" },
      ]);

      const res = extractBatchFileContent({
        filename: "evil.docx",
        contentBase64: maliciousZip.toString("base64"),
      });

      expect(res.ok).toBe(false);
      if (!("error" in res)) return;
      expect(res.securityReason).toBe("zip_slip");
      expect(res.error).toMatch(/Security guard rejected/i);
    });

    it("rejects corrupt DOCX/PDF files instead of storing fallback error banners", () => {
      const corruptDocx = extractBatchFileContent({
        filename: "broken.docx",
        contentBase64: Buffer.from("not-a-valid-zip-payload").toString(
          "base64",
        ),
      });
      expect(corruptDocx.ok).toBe(false);

      const corruptPdf = extractBatchFileContent({
        filename: "broken.pdf",
        contentBase64: Buffer.from("not-a-pdf").toString("base64"),
      });
      expect(corruptPdf.ok).toBe(false);
    });

    it("enforces <= 5 MiB decoded payload limit and rejects malformed base64", () => {
      const oversizedBase64 = "A".repeat(
        Math.ceil(((KB_BATCH_MAX_DECODED_BYTES + 64) * 4) / 3 / 4) * 4,
      );
      const decoded = decodeStrictBatchBase64(oversizedBase64);
      expect(decoded.ok).toBe(false);
      if ("error" in decoded) {
        expect(decoded.error).toMatch(/5 MiB/i);
      }

      const malformed = extractBatchFileContent({
        filename: "bad.txt",
        contentBase64: "!!!not-base64!!!",
      });
      expect(malformed.ok).toBe(false);
    });

    it("rejects unsupported binary blobs and derives clean titles", () => {
      const pngRes = extractBatchFileContent({
        filename: "logo.png",
        contentBase64: Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x00, 0x01,
        ]).toString("base64"),
      });
      expect(pngRes.ok).toBe(false);

      expect(deriveDocTitle("../../ops/redis-runbook.md")).toBe(
        "redis-runbook",
      );
      expect(deriveDocTitle("doc.pdf", "  Custom Title  ")).toBe(
        "Custom Title",
      );
    });
  });
});

// ── Service Tests ──────────────────────────────────────────────────────────

describe("KbBatchService", () => {
  describe("getFolderTree", () => {
    it("returns full sorted folder tree for ADMIN without project_members lookup", async () => {
      const { dataSource, calls } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "kb_docs"')) {
          return [
            { folder: "ops/runbooks/redis", docCount: 3 },
            { folder: "security/policies", docCount: 2 },
            { folder: "", docCount: 1 },
          ];
        }
        return [];
      });

      const service = new KbBatchService(dataSource, null);
      const res = await service.getFolderTree(ADMIN_USER, {});

      expect(res.degraded).toBe(false);
      expect(res.totalDocs).toBe(6);
      expect(res.rootDocCount).toBe(1);
      expect(res.nodes.map((n) => n.name)).toEqual(["ops", "security"]);
      expect(calls).toHaveLength(1);
      expect(calls[0].sql).not.toContain("ownerUserId");
    });

    it("enforces RBAC visibility SQL for USER using project_members and aclUserIds", async () => {
      const { dataSource, calls } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "project_members"')) {
          return [{ projectId: PROJECT_UUID }];
        }
        if (sql.includes('FROM "kb_docs"')) {
          return [{ folder: "team/notes", docCount: 2 }];
        }
        return [];
      });

      const service = new KbBatchService(dataSource, null);
      const res = await service.getFolderTree(REGULAR_USER, {
        visibility: "project",
        projectId: PROJECT_UUID,
      });

      expect(res.degraded).toBe(false);
      expect(res.totalDocs).toBe(2);
      expect(calls).toHaveLength(2);
      expect(calls[0].sql).toContain('FROM "project_members"');
      expect(calls[0].params).toEqual([42]);
      expect(calls[1].sql).toContain("d.\"visibility\" = 'authenticated'");
      expect(calls[1].sql).toContain('d."ownerUserId" = $1');
      expect(calls[1].sql).toContain('d."aclUserIds" @> CAST($2 AS jsonb)');
      expect(calls[1].sql).toContain('d."projectId" = ANY($3::uuid[])');
      expect(calls[1].params).toEqual([
        42,
        "[42]",
        [PROJECT_UUID],
        "project",
        PROJECT_UUID,
      ]);
    });

    it("fails open with an empty clean tree when DB is unavailable", async () => {
      const { dataSource } = makeMockDataSource(() => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
      });

      const service = new KbBatchService(dataSource, null);
      const res = await service.getFolderTree(ADMIN_USER, {});

      expect(res.degraded).toBe(true);
      expect(res.nodes).toEqual([]);
      expect(res.totalDocs).toBe(0);
      expect(res.rootDocCount).toBe(0);
      expect(res.folderCount).toBe(0);
    });
  });

  describe("getIndexHealth", () => {
    it("computes index health metrics from parameterized SQL over kb_docs & kb_doc_chunks", async () => {
      const { dataSource, calls } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "kb_doc_chunks"')) {
          return [
            {
              totalDocs: 10,
              unchunkedDocs: 2,
              staleChunkDocs: 1,
              totalChunks: 35,
            },
          ];
        }
        return [];
      });

      const service = new KbBatchService(dataSource, null);
      const res = await service.getIndexHealth(ADMIN_USER, {
        folderPath: "ops/run_books",
      });

      expect(res).toMatchObject({
        totalDocs: 10,
        indexedDocs: 7,
        unchunkedDocs: 2,
        staleChunkDocs: 1,
        coveragePct: 70,
        totalChunks: 35,
        avgChunksPerDoc: 3.5,
        degraded: false,
      });
      expect(calls[0].params).toEqual(["ops/run_books", "ops/run\\_books/%"]);
    });

    it("returns coveragePct=100 for empty collection and degraded=true on DB error", async () => {
      const emptyMock = makeMockDataSource(() => [
        { totalDocs: 0, unchunkedDocs: 0, staleChunkDocs: 0, totalChunks: 0 },
      ]);
      const emptySvc = new KbBatchService(emptyMock.dataSource, null);
      const emptyRes = await emptySvc.getIndexHealth(ADMIN_USER, {});
      expect(emptyRes).toMatchObject({
        totalDocs: 0,
        indexedDocs: 0,
        coveragePct: 100,
        avgChunksPerDoc: 0,
        degraded: false,
      });

      const errMock = makeMockDataSource(() => {
        throw new Error('relation "kb_doc_chunks" does not exist');
      });
      const errSvc = new KbBatchService(errMock.dataSource, null);
      const errRes = await errSvc.getIndexHealth(ADMIN_USER, {});
      expect(errRes).toMatchObject({
        totalDocs: 0,
        indexedDocs: 0,
        unchunkedDocs: 0,
        staleChunkDocs: 0,
        coveragePct: 0,
        totalChunks: 0,
        avgChunksPerDoc: 0,
        degraded: true,
      });
    });
  });

  describe("uploadBatch", () => {
    it("ingests valid files, isolates corrupt files fail-open, creates docs + versions + chunks, and audits kb_batch.upload", async () => {
      const insertedDocs: unknown[][] = [];
      const insertedVersions: unknown[][] = [];
      const insertedChunks: unknown[][] = [];

      const { dataSource } = makeMockDataSource((sql, params) => {
        if (sql.includes('INSERT INTO "kb_docs"')) {
          insertedDocs.push(params);
          return [];
        }
        if (sql.includes('INSERT INTO "kb_doc_versions"')) {
          insertedVersions.push(params);
          return [];
        }
        if (sql.includes('SELECT "ordinal", "text" FROM "kb_doc_chunks"')) {
          return [];
        }
        if (sql.includes('DELETE FROM "kb_doc_chunks"')) {
          return [];
        }
        if (sql.includes('INSERT INTO "kb_doc_chunks"')) {
          insertedChunks.push(params);
          return [];
        }
        return [];
      });
      const { audit, payloads } = makeMockAudit();

      const service = new KbBatchService(dataSource, audit);
      const docxBuf = buildMinimalDocx([
        "Deployment Architecture",
        "All nodes communicate over mTLS.",
      ]);
      const zipSlipBuf = buildStoredZip([
        { name: "../escape.txt", content: "bad" },
      ]);

      const res = await service.uploadBatch(
        REGULAR_USER,
        [
          {
            filename: "ops-guide.md",
            folderPath: "../ops/runbooks/redis/",
            sensitivity: "confidential",
            contentText:
              "Paragraph one.\n\nParagraph two with token sk-proj-abcdefghijklmnopqrstuvwxyz123456.",
          },
          {
            filename: "corrupt.docx",
            contentBase64: Buffer.from("corrupt-data").toString("base64"),
          },
          {
            filename: "evil.docx",
            contentBase64: zipSlipBuf.toString("base64"),
          },
          {
            filename: "architecture.docx",
            contentBase64: docxBuf.toString("base64"),
          },
        ],
        {
          defaultFolderPath: "shared/docs",
          defaultVisibility: "authenticated",
          defaultTags: ["batch"],
        },
      );

      expect(res.totalFiles).toBe(4);
      expect(res.succeededCount).toBe(2);
      expect(res.failedCount).toBe(2);

      // Item 0: Markdown succeeded, secrets redacted, path normalized
      expect(res.items[0]).toMatchObject({
        filename: "ops-guide.md",
        title: "ops-guide",
        folderPath: "ops/runbooks/redis",
        status: "created",
        chunkCount: 2,
        redacted: true,
      });
      expect(res.items[0].docId).toBeDefined();

      // Item 1 & 2: Corrupt & zip-slip failed cleanly without aborting item 3
      expect(res.items[1]).toMatchObject({
        filename: "corrupt.docx",
        status: "failed",
        chunkCount: 0,
      });
      expect(res.items[2]).toMatchObject({
        filename: "evil.docx",
        status: "failed",
        chunkCount: 0,
      });
      expect(res.items[2].error).toMatch(/zip_slip/i);

      // Item 3: DOCX succeeded with default folder
      expect(res.items[3]).toMatchObject({
        filename: "architecture.docx",
        folderPath: "shared/docs",
        status: "created",
      });
      expect(res.items[3].chunkCount).toBeGreaterThanOrEqual(1);

      expect(insertedDocs).toHaveLength(2);
      expect(insertedVersions).toHaveLength(2);
      expect(insertedChunks.length).toBeGreaterThanOrEqual(3);
      // Verify secret was redacted before hitting kb_docs
      expect(String(insertedDocs[0][2])).not.toContain(
        "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      );
      expect(insertedDocs[0][3]).toBe("ops/runbooks/redis");
      expect(insertedDocs[0][6]).toBe("confidential");

      // Audit recorded with exact action literal
      expect(payloads).toHaveLength(1);
      expect(payloads[0]).toMatchObject({
        action: "kb_batch.upload",
        resource: "kb-batch",
        userId: 42,
        username: "alice",
        result: "success",
      });
    });

    it("enforces 1..10 file count limits and project membership checks", async () => {
      const { dataSource } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "project_members"')) {
          return [];
        }
        return [];
      });
      const service = new KbBatchService(dataSource, null);

      await expect(
        service.uploadBatch(REGULAR_USER, []),
      ).rejects.toBeInstanceOf(BadRequestException);

      const elevenFiles = Array.from(
        { length: KB_BATCH_MAX_FILES + 1 },
        (_, i) => ({
          filename: `doc-${i}.txt`,
          contentText: `content ${i}`,
        }),
      );
      await expect(
        service.uploadBatch(REGULAR_USER, elevenFiles),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Non-member uploading visibility=project fails only that file
      const res = await service.uploadBatch(REGULAR_USER, [
        {
          filename: "proj-doc.md",
          visibility: "project",
          projectId: PROJECT_UUID,
          contentText: "Project secret spec",
        },
      ]);
      expect(res.failedCount).toBe(1);
      expect(res.items[0].error).toMatch(/not a member/i);
    });

    it("rejects project viewer on project-scoped uploadBatch while allowing editor/admin and keeping viewer reads intact", async () => {
      const insertedDocs: unknown[][] = [];
      let currentRole: string | null = "viewer";

      const { dataSource } = makeMockDataSource((sql, params) => {
        if (sql.includes('SELECT "role" FROM "project_members"')) {
          return currentRole ? [{ role: currentRole }] : [];
        }
        if (sql.includes('SELECT "projectId" FROM "project_members"')) {
          return [{ projectId: DEFAULT_PROJECT_ID }];
        }
        if (sql.includes('AS "totalDocs"')) {
          return [
            {
              totalDocs: 1,
              unchunkedDocs: 0,
              staleChunkDocs: 0,
              totalChunks: 2,
            },
          ];
        }
        if (sql.includes('AS "docCount"')) {
          return [{ folder: "ops", docCount: 1 }];
        }
        if (sql.includes('INSERT INTO "kb_docs"')) {
          insertedDocs.push(params);
          return [];
        }
        return [];
      });

      const service = new KbBatchService(dataSource, null);

      // Viewer STILL succeeds on getFolderTree & getIndexHealth
      const tree = await service.getFolderTree(REGULAR_USER, {
        projectId: DEFAULT_PROJECT_ID,
      });
      expect(tree.degraded).toBe(false);
      expect(tree.totalDocs).toBe(1);

      const health = await service.getIndexHealth(REGULAR_USER, {});
      expect(health.degraded).toBe(false);
      expect(health.totalDocs).toBe(1);

      // Viewer CANNOT upload visibility=project docs (file-level or batch default)
      const viewerRes = await service.uploadBatch(
        REGULAR_USER,
        [
          {
            filename: "viewer-attempt.md",
            contentText: "Viewer trying to write to project KB",
          },
        ],
        {
          defaultVisibility: "project",
          defaultProjectId: DEFAULT_PROJECT_ID,
        },
      );
      expect(viewerRes.succeededCount).toBe(0);
      expect(viewerRes.failedCount).toBe(1);
      expect(viewerRes.items[0].error).toMatch(/editor\/admin/i);
      expect(insertedDocs).toHaveLength(0);

      // Editor CAN upload visibility=project docs
      currentRole = "editor";
      const editorRes = await service.uploadBatch(REGULAR_USER, [
        {
          filename: "editor-doc.md",
          visibility: "project",
          projectId: DEFAULT_PROJECT_ID,
          contentText: "Editor project KB note",
        },
      ]);
      expect(editorRes.succeededCount).toBe(1);
      expect(editorRes.failedCount).toBe(0);
      expect(insertedDocs).toHaveLength(1);

      // Project admin CAN upload visibility=project docs
      currentRole = "admin";
      const adminRes = await service.uploadBatch(REGULAR_USER, [
        {
          filename: "proj-admin-doc.md",
          visibility: "project",
          projectId: DEFAULT_PROJECT_ID,
          contentText: "Project admin KB note",
        },
      ]);
      expect(adminRes.succeededCount).toBe(1);
      expect(adminRes.failedCount).toBe(0);
      expect(insertedDocs).toHaveLength(2);
    });

    it("accepts DEFAULT_PROJECT_ID via @IsUuidShape across kb-batch DTOs and rejects malformed UUIDs", async () => {
      const validTreeQuery = plainToInstance(KbFolderTreeQueryDto, {
        projectId: DEFAULT_PROJECT_ID,
      });
      expect(await validate(validTreeQuery)).toEqual([]);

      const validFileDto = plainToInstance(KbBatchUploadFileDto, {
        filename: "runbook.md",
        visibility: "project",
        projectId: DEFAULT_PROJECT_ID,
        contentText: "hello",
      });
      expect(await validate(validFileDto)).toEqual([]);

      const validReqDto = plainToInstance(KbBatchUploadRequestDto, {
        defaultVisibility: "project",
        defaultProjectId: DEFAULT_PROJECT_ID,
        files: [
          {
            filename: "runbook.md",
            projectId: DEFAULT_PROJECT_ID,
            contentText: "hello",
          },
        ],
      });
      expect(await validate(validReqDto)).toEqual([]);

      const invalidReqDto = plainToInstance(KbBatchUploadRequestDto, {
        defaultProjectId: "not-a-uuid",
      });
      expect((await validate(invalidReqDto)).length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("reindexStale", () => {
    it("rejects non-ADMIN callers with ForbiddenException", async () => {
      const { dataSource } = makeMockDataSource(() => []);
      const service = new KbBatchService(dataSource, null);

      await expect(
        service.reindexStale(REGULAR_USER, { dryRun: true }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("supports dryRun=true with zero DB chunk writes and audits kb_batch.reindex_stale", async () => {
      const { dataSource, calls } = makeMockDataSource((sql) => {
        if (sql.includes('FROM "kb_docs" d')) {
          return [
            {
              id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              title: "Unchunked Guide",
              folder: "ops",
              content: "Para 1.\n\nPara 2.",
              reason: "unchunked",
            },
            {
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              title: "Stale Policy",
              folder: "security",
              content: "Single paragraph.",
              reason: "stale",
            },
          ];
        }
        return [];
      });
      const { audit, payloads } = makeMockAudit();
      const service = new KbBatchService(dataSource, audit);

      const res = await service.reindexStale(ADMIN_USER, {
        dryRun: true,
        limit: 999,
      });

      expect(res.dryRun).toBe(true);
      expect(res.limit).toBe(KB_BATCH_MAX_REINDEX_LIMIT);
      expect(res.candidateCount).toBe(2);
      expect(res.processedCount).toBe(0);
      expect(res.reindexedCount).toBe(0);
      expect(res.totalChunksWritten).toBe(0);
      expect(res.items).toEqual([
        {
          docId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          title: "Unchunked Guide",
          folderPath: "ops",
          reason: "unchunked",
          status: "would_reindex",
          chunkCount: 2,
        },
        {
          docId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          title: "Stale Policy",
          folderPath: "security",
          reason: "stale",
          status: "would_reindex",
          chunkCount: 1,
        },
      ]);
      // Only 1 SELECT query executed (zero writes)
      expect(calls).toHaveLength(1);
      expect(calls[0].params).toEqual([KB_BATCH_MAX_REINDEX_LIMIT]);

      expect(payloads).toHaveLength(1);
      expect(payloads[0]).toMatchObject({
        action: "kb_batch.reindex_stale",
        resource: "kb-batch",
        userId: 1,
      });
    });

    it("re-chunks unchunked docs, refreshes unchanged stale timestamps, and isolates per-doc errors", async () => {
      const insertedChunks: unknown[][] = [];
      const updatedTimestamps: unknown[][] = [];

      const { dataSource } = makeMockDataSource((sql, params) => {
        if (sql.includes('FROM "kb_docs" d')) {
          return [
            {
              id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              title: "Unchunked Doc",
              folder: "ops/redis",
              content: "First block.\n\nSecond block.",
              reason: "unchunked",
            },
            {
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              title: "Metadata-Edited Stale Doc",
              folder: "security",
              content: "Unchanged body.",
              reason: "stale",
            },
            {
              id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
              title: "Broken Doc",
              folder: "ops",
              content: "Will error during chunk write.",
              reason: "unchunked",
            },
          ];
        }
        if (sql.includes('SELECT "ordinal", "text" FROM "kb_doc_chunks"')) {
          if (params[0] === "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb") {
            return [{ ordinal: 1, text: "Unchanged body." }];
          }
          if (params[0] === "cccccccc-cccc-4ccc-8ccc-cccccccccccc") {
            throw new Error("disk I/O failure");
          }
          return [];
        }
        if (sql.includes('INSERT INTO "kb_doc_chunks"')) {
          insertedChunks.push(params);
          return [];
        }
        if (sql.includes('UPDATE "kb_doc_chunks" SET "createdAt" = NOW()')) {
          updatedTimestamps.push(params);
          return [];
        }
        return [];
      });
      const { audit, payloads } = makeMockAudit();
      const service = new KbBatchService(dataSource, audit);

      const res = await service.reindexStale(ADMIN_USER, {
        dryRun: false,
        limit: 10,
      });

      expect(res.dryRun).toBe(false);
      expect(res.candidateCount).toBe(3);
      expect(res.processedCount).toBe(3);
      expect(res.reindexedCount).toBe(1);
      expect(res.unchangedCount).toBe(1);
      expect(res.failedCount).toBe(1);
      expect(res.totalChunksWritten).toBe(2);
      expect(res.items[0].status).toBe("reindexed");
      expect(res.items[1].status).toBe("unchanged");
      expect(res.items[2].status).toBe("failed");
      expect(res.items[2].error).toContain("disk I/O failure");

      expect(insertedChunks).toHaveLength(2);
      expect(updatedTimestamps).toEqual([
        ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"],
      ]);
      expect(payloads).toHaveLength(1);
      expect(payloads[0].action).toBe("kb_batch.reindex_stale");
    });
  });
});

// ── Controller Metadata & Multipart/JSON Routing Tests ────────────────────

describe("KbBatchController", () => {
  it("declares exact route prefix, JwtAuthGuard, @Roles, HTTP 200 on POSTs, and NO @WriteGuard", () => {
    expect(Reflect.getMetadata(PATH_METADATA, KbBatchController)).toBe(
      "kb-batch",
    );
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      KbBatchController,
    ) as unknown[];
    expect(guards).toContain(JwtAuthGuard);

    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      KbBatchController,
    ) as UserRole[];
    expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

    const uploadHandler = KbBatchController.prototype.upload;
    const reindexHandler = KbBatchController.prototype.reindexStale;
    const treeHandler = KbBatchController.prototype.getFolderTree;
    const healthHandler = KbBatchController.prototype.getIndexHealth;

    expect(Reflect.getMetadata(HTTP_CODE_METADATA, uploadHandler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, reindexHandler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(ROLES_KEY, uploadHandler)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, reindexHandler)).toEqual([
      UserRole.ADMIN,
    ]);

    // Strictly NO @WriteGuard anywhere on class or handlers
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, KbBatchController),
    ).toBeUndefined();
    for (const handler of [
      treeHandler,
      healthHandler,
      uploadHandler,
      reindexHandler,
    ]) {
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
    }
  });

  it("delegates both JSON batch files and multipart Multer files to KbBatchService.uploadBatch", async () => {
    const uploadBatch = jest.fn(async () => ({
      totalFiles: 1,
      succeededCount: 1,
      failedCount: 0,
      items: [
        {
          filename: "note.md",
          docId: "doc-1",
          status: "created" as const,
          chunkCount: 1,
          charCount: 10,
          warnings: [],
        },
      ],
    }));
    const controller = new KbBatchController({
      uploadBatch,
    } as unknown as KbBatchService);

    // JSON batch path
    await controller.upload(
      {
        files: [{ filename: "note.md", contentText: "Hello KB" }],
        defaultFolderPath: "ops",
      },
      REGULAR_USER,
      undefined,
    );
    expect(uploadBatch).toHaveBeenLastCalledWith(
      REGULAR_USER,
      [{ filename: "note.md", contentText: "Hello KB" }],
      expect.objectContaining({ defaultFolderPath: "ops" }),
    );

    // Multipart path
    const fakeMulterFile = {
      originalname: "upload.txt",
      mimetype: "text/plain",
      buffer: Buffer.from("Multipart body", "utf8"),
    } as Express.Multer.File;

    await controller.upload(
      { defaultFolderPath: "imported", defaultSensitivity: "internal" },
      REGULAR_USER,
      [fakeMulterFile],
    );
    expect(uploadBatch).toHaveBeenLastCalledWith(
      REGULAR_USER,
      [
        {
          filename: "upload.txt",
          mimeType: "text/plain",
          buffer: fakeMulterFile.buffer,
        },
      ],
      expect.objectContaining({
        defaultFolderPath: "imported",
        defaultSensitivity: "internal",
      }),
    );
  });
});
