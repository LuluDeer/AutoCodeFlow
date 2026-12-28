import { deflateRawSync, deflateSync } from "node:zlib";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentAttachmentsService } from "../agent-attachments.service";
import {
  PDF_MAX_CMAP_ENTRIES,
  ZipSecurityError,
  extractAttachmentDocument,
  extractPdfDocument,
  extractStructuredCsv,
  extractXlsxDocument,
  filterAttachmentTextByQuery,
  parsePdfToUnicodeCMap,
  parseSafeZip,
} from "../attachment-extractor.util";
import type { AgentSessionAttachment } from "../entities/agent-session-attachment.entity";
import {
  READ_ATTACHMENT_TOOL_SPEC,
  ReadAttachmentToolHandler,
  executeReadAttachmentTool,
} from "../read-attachment.tool-handler";

// ── 最小真实 ZIP / PDF 构造辅助（零外部依赖，用于单测生成真实二进制样本）────

interface ZipFixtureEntry {
  name: string;
  content: Buffer | string;
  method?: 0 | 8;
  /** 可选伪造 Central Directory 的 uncompressedSize（用于测试防欺骗解压炸弹）。 */
  spoofUncompressedSize?: number;
}

function buildZipBuffer(entries: ZipFixtureEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const rawBuf = Buffer.isBuffer(item.content)
      ? item.content
      : Buffer.from(item.content, "utf8");
    const method = item.method ?? 8;
    const compBuf = method === 8 ? deflateRawSync(rawBuf) : rawBuf;
    const declaredUncompressed = item.spoofUncompressedSize ?? rawBuf.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(0, 14); // crc32 (reader does not require crc verification)
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(declaredUncompressed, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(0, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(declaredUncompressed, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildMinimalPdf(
  streams: Array<{ dict: string; body: Buffer }>,
  extraObjects = "",
): Buffer {
  const parts: Buffer[] = [
    Buffer.from(
      "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
        "2 0 obj\n<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>\nendobj\n" +
        "3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n" +
        "4 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n" +
        extraObjects,
      "latin1",
    ),
  ];

  let objNum = 5;
  for (const s of streams) {
    parts.push(
      Buffer.from(
        `${objNum} 0 obj\n<< ${s.dict} /Length ${s.body.length} >>\nstream\n`,
        "latin1",
      ),
      s.body,
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    );
    objNum++;
  }
  parts.push(Buffer.from("%%EOF\n", "latin1"));
  return Buffer.concat(parts);
}

function buildSampleDocx(): Buffer {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Vendor SLA Contract &amp; Indemnity</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Payment terms: Net 30 days &#x2014; late penalty 0.05% per day.</w:t></w:r>
      <w:del><w:r><w:delText>DELETED DRAFT CLAUSE</w:delText></w:r></w:del>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Milestone</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Amount (USD)</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Phase 1 Delivery</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>45,000</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:r><w:t>Webhook key: sk-proj-abcdefghijklmnopqrstuvwxyz123456</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

  const headerXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>CONFIDENTIAL &lt;2026&gt;</w:t></w:r></w:p>
</w:hdr>`;

  return buildZipBuffer([
    { name: "word/document.xml", content: documentXml },
    { name: "word/header1.xml", content: headerXml },
  ]);
}

function buildSampleXlsx(): Buffer {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Q4 Reconcile" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>
</Relationships>`;

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">
  <si><t>Department</t></si>
  <si><t>Budget</t></si>
  <si><r><t>Cloud </t></r><r><t>Infra</t></r></si>
  <si><t>InvoiceId</t></si>
  <si><t>Status</t></si>
  <si><t>Settled</t></si>
</sst>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="inlineStr"><is><t>Approved</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>2</v></c>
      <c r="B2"><v>128500</v></c>
      <c r="C2" t="b"><v>1</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>3</v></c>
      <c r="B1" t="s"><v>4</v></c>
      <c r="D1" t="inlineStr"><is><t>Note</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>INV-2026-991</t></is></c>
      <c r="B2" t="s"><v>5</v></c>
      <c r="D2" t="inlineStr"><is><t>dsn=postgresql://finance:TopSecretPass88@pg.internal:5432/ledger</t></is></c>
    </row>
  </sheetData>
</worksheet>`;

  return buildZipBuffer([
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: relsXml },
    { name: "xl/sharedStrings.xml", content: sharedStringsXml },
    { name: "xl/worksheets/sheet1.xml", content: sheet1Xml },
    { name: "xl/worksheets/sheet2.xml", content: sheet2Xml },
  ]);
}

function buildSamplePptx(): Buffer {
  const slide1 = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Q4 Incident Postmortem</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Root cause: Redis connection pool exhaustion.</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;

  const slide2 = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Action Items</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:p><a:r><a:t>Rotate token acf_0123456789abcdef0123456789 immediately</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;

  const slide10 = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Appendix Timeline</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;

  const notes1 = `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Emphasize MTTR dropped from 42m to 9m.</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:notes>`;

  // 故意乱序打包，验证数值页码排序 1 -> 2 -> 10
  return buildZipBuffer([
    { name: "ppt/slides/slide10.xml", content: slide10 },
    { name: "ppt/slides/slide1.xml", content: slide1 },
    { name: "ppt/slides/slide2.xml", content: slide2 },
    { name: "ppt/notesSlides/notesSlide1.xml", content: notes1 },
  ]);
}

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OWNER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

function makeInMemoryService() {
  const store = new Map<string, AgentSessionAttachment>();
  let seq = 0;

  const repo = {
    create: jest.fn((data: Partial<AgentSessionAttachment>) => ({ ...data })),
    save: jest.fn(async (entity: Partial<AgentSessionAttachment>) => {
      seq++;
      const id =
        entity.id ?? `55555555-5555-4555-8555-${String(seq).padStart(12, "0")}`;
      const row = {
        ...entity,
        id,
        createdAt: new Date("2026-12-26T20:00:00.000Z"),
      } as AgentSessionAttachment;
      store.set(id, row);
      return row;
    }),
    findOne: jest.fn(
      async (opts: { where: { id: string; sessionId: string } }) => {
        const row = store.get(opts.where.id);
        return row && row.sessionId === opts.where.sessionId ? row : null;
      },
    ),
    delete: jest.fn(async () => ({ affected: 1 })),
    createQueryBuilder: jest.fn(() => {
      let sid = "";
      const qb = {
        select: jest.fn(() => qb),
        addSelect: jest.fn(() => qb),
        where: jest.fn((_sql: string, params: { sessionId: string }) => {
          sid = params.sessionId;
          return qb;
        }),
        orderBy: jest.fn(() => qb),
        limit: jest.fn(() => qb),
        getRawOne: jest.fn(async () => {
          const rows = [...store.values()].filter((r) => r.sessionId === sid);
          return {
            cnt: String(rows.length),
            totalBytes: String(rows.reduce((sum, r) => sum + r.sizeBytes, 0)),
          };
        }),
        getRawMany: jest.fn(async () =>
          [...store.values()]
            .filter((r) => r.sessionId === sid)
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
            })),
        ),
      };
      return qb;
    }),
  };

  const session = {
    id: SESSION_ID,
    createdBy: "user:alice",
    kind: "employee_chat",
    status: "running",
  } as AgentSession;

  const sessions = {
    requireById: jest.fn(async () => session),
  } as unknown as AgentSessionService;

  const service = new AgentAttachmentsService(
    repo as unknown as Repository<AgentSessionAttachment>,
    sessions,
  );
  return { service, store };
}

describe("Attachment Multi-Format Extractor (Zero-Dep, Zip-Bomb-Safe)", () => {
  describe("Safe ZIP reader & security guards", () => {
    it("inflates stored (0) and deflate (8) entries safely", () => {
      const zip = buildZipBuffer([
        { name: "docs/readme.txt", content: "stored hello", method: 0 },
        { name: "logs/app.log", content: "deflated error line 42", method: 8 },
      ]);
      const archive = parseSafeZip(zip);
      expect(archive.entries).toHaveLength(2);
      expect(archive.readEntryText(archive.getEntry("docs/readme.txt")!)).toBe(
        "stored hello",
      );
      expect(archive.readEntryText(archive.getEntry("logs/app.log")!)).toBe(
        "deflated error line 42",
      );
    });

    it("rejects zip-slip path traversal and absolute paths", () => {
      for (const badPath of [
        "../etc/passwd",
        "nested/../../secret.env",
        "/etc/shadow",
        "C:\\Windows\\win.ini",
        "a\\..\\..\\evil.txt",
      ]) {
        const zip = buildZipBuffer([
          { name: badPath, content: "x", method: 0 },
        ]);
        expect(() => parseSafeZip(zip)).toThrow(ZipSecurityError);
        try {
          parseSafeZip(zip);
        } catch (err) {
          expect((err as ZipSecurityError).reason).toBe("zip_slip");
        }
      }
    });

    it("rejects archives exceeding max entries (200)", () => {
      const entries: ZipFixtureEntry[] = [];
      for (let i = 0; i < 201; i++) {
        entries.push({ name: `f_${i}.txt`, content: "a", method: 0 });
      }
      const zip = buildZipBuffer(entries);
      expect(() => parseSafeZip(zip)).toThrow(ZipSecurityError);
      try {
        parseSafeZip(zip);
      } catch (err) {
        expect((err as ZipSecurityError).reason).toBe("zip_max_entries");
      }
    });

    it("rejects declared zip-bomb compression ratio (> 100x) and spoofed-header deflate bomb", () => {
      // 200 KB 全零在 deflate 下仅约 ~220 字节，压缩比 ~900x >> 100x
      const zeros = Buffer.alloc(200 * 1024, 0x41);

      // 1) 真实头部声明 > 100x 压缩比 -> CD 扫描即拦
      const declaredBomb = buildZipBuffer([
        { name: "bomb.txt", content: zeros, method: 8 },
      ]);
      try {
        parseSafeZip(declaredBomb);
        fail("expected declared zip-bomb to throw");
      } catch (err) {
        expect(err).toBeInstanceOf(ZipSecurityError);
        expect((err as ZipSecurityError).reason).toBe("zip_bomb_ratio");
      }

      // 2) 伪造 CD uncompressedSize=100 试图绕过头部检查 -> inflateRawSync maxOutputLength 拦截
      const spoofedBomb = buildZipBuffer([
        {
          name: "spoofed.txt",
          content: zeros,
          method: 8,
          spoofUncompressedSize: 100,
        },
      ]);
      const archive = parseSafeZip(spoofedBomb);
      try {
        archive.readEntryBuffer(archive.entries[0]);
        fail("expected spoofed-header zip-bomb to throw during inflate");
      } catch (err) {
        expect(err).toBeInstanceOf(ZipSecurityError);
        expect((err as ZipSecurityError).reason).toBe("zip_bomb_ratio");
      }
    });

    it("rejects archives exceeding total uncompressed byte limit (10 MB)", () => {
      // 使用自定义小配额验证总大小拦截，避免单测分配超大内存
      const zip = buildZipBuffer([
        { name: "part1.txt", content: "A".repeat(600), method: 0 },
        { name: "part2.txt", content: "B".repeat(600), method: 0 },
      ]);
      try {
        parseSafeZip(zip, { maxTotalUncompressedBytes: 1000 });
        fail("expected total uncompressed size limit to throw");
      } catch (err) {
        expect(err).toBeInstanceOf(ZipSecurityError);
        expect((err as ZipSecurityError).reason).toBe("zip_bomb_total_size");
      }
    });
  });

  describe("DOCX / XLSX / PPTX / ZIP / PDF / CSV extractors", () => {
    it("extracts DOCX headings, header, Markdown tables, XML entities, skips tracked deletions, and scrubs secrets", () => {
      const docx = buildSampleDocx();
      const res = extractAttachmentDocument(docx, {
        filename: "vendor-contract.docx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });

      expect(res.meta?.format).toBe("docx");
      expect(res.meta?.status).toBe("extracted");
      expect(res.redacted).toBe(true);
      expect(res.redactedRules).toContain("openai_api_key");
      expect(res.text).toContain("# Vendor SLA Contract & Indemnity");
      expect(res.text).toContain("CONFIDENTIAL <2026>");
      expect(res.text).toContain("Net 30 days — late penalty 0.05% per day.");
      expect(res.text).not.toContain("DELETED DRAFT CLAUSE");
      expect(res.text).toContain("| Milestone | Amount (USD) |");
      expect(res.text).toContain("| Phase 1 Delivery | 45,000 |");
      expect(res.text).toContain("[REDACTED_API_KEY]");
      expect(res.text).not.toContain(
        "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      );
    });

    it("extracts XLSX sheet manifest + GFM tables, supports sheetName selection, and scrubs secrets", () => {
      const xlsx = buildSampleXlsx();
      const all = extractAttachmentDocument(xlsx, {
        filename: "finance-2026.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });

      expect(all.meta?.format).toBe("xlsx");
      expect(all.meta?.status).toBe("extracted");
      expect(all.meta?.sheetCount).toBe(2);
      expect(all.meta?.sheets?.map((s) => s.name)).toEqual([
        "Summary",
        "Q4 Reconcile",
      ]);
      expect(all.redacted).toBe(true);
      expect(all.redactedRules).toContain("url_credentials");
      expect(all.text).toContain("# Workbook Manifest (2 sheets)");
      expect(all.text).toContain("| Cloud Infra | 128500 | TRUE |");
      expect(all.text).toContain("INV-2026-991");
      expect(all.text).not.toContain("TopSecretPass88");
      expect(all.text).toContain("postgresql://finance:[REDACTED]@pg.internal");

      // 按 sheetName 大小写不敏感定向提取单个工作表
      const single = extractXlsxDocument(xlsx, { sheetName: "q4 reconcile" });
      expect(single.meta?.selectedSheet).toBe("Q4 Reconcile");
      expect(single.text).toContain("## Sheet: Q4 Reconcile");
      expect(single.text).not.toContain("## Sheet: Summary");
      expect(single.text).not.toContain("TopSecretPass88");
    });

    it("extracts PPTX slides in numeric order with titles, speaker notes, and redaction", () => {
      const pptx = buildSamplePptx();
      const res = extractAttachmentDocument(pptx, {
        filename: "q4-postmortem.pptx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      });

      expect(res.meta?.format).toBe("pptx");
      expect(res.meta?.slideCount).toBe(3);
      expect(res.redacted).toBe(true);
      expect(res.text).toContain("## Slide 1: Q4 Incident Postmortem");
      expect(res.text).toContain("Emphasize MTTR dropped from 42m to 9m.");
      expect(res.text).toContain("## Slide 2: Action Items");
      expect(res.text).toContain("[REDACTED_API_KEY]");
      expect(res.text).not.toContain("acf_0123456789abcdef0123456789");
      // 确认 slide 1 < slide 2 < slide 10 顺序
      const idx1 = res.text!.indexOf("## Slide 1:");
      const idx2 = res.text!.indexOf("## Slide 2:");
      const idx10 = res.text!.indexOf("## Slide 10:");
      expect(idx1).toBeGreaterThanOrEqual(0);
      expect(idx2).toBeGreaterThan(idx1);
      expect(idx10).toBeGreaterThan(idx2);
    });

    it("extracts ZIP bundle manifest + bounded text excerpts while skipping binaries and redacting secrets", () => {
      const zip = buildZipBuffer([
        {
          name: "logs/gateway.log",
          content:
            "2026-12-26 ERROR upstream 502\nAuthorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload",
        },
        {
          name: "config/meta.json",
          content: '{"service":"billing","region":"cn-east"}',
        },
        {
          name: "assets/logo.png",
          content: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 1]),
          method: 0,
        },
      ]);

      const res = extractAttachmentDocument(zip, {
        filename: "incident-bundle.zip",
        mimeType: "application/zip",
      });

      expect(res.meta?.format).toBe("zip");
      expect(res.meta?.status).toBe("extracted");
      expect(res.meta?.entryCount).toBe(3);
      expect(res.meta?.extractedEntryCount).toBe(2);
      expect(res.redacted).toBe(true);
      expect(res.text).toContain("# ZIP Archive Manifest (3 files");
      expect(res.text).toContain("### File: logs/gateway.log");
      expect(res.text).toContain("upstream 502");
      expect(res.text).toContain("Bearer [REDACTED]");
      expect(res.text).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
      expect(res.text).toContain("### File: config/meta.json");
      expect(res.text).not.toContain("### File: assets/logo.png");
    });

    it("extracts uncompressed & FlateDecode PDF text streams and handles encrypted/scanned/bomb fallback", () => {
      const rawContent = Buffer.from(
        "BT /F1 12 Tf (Quarterly Revenue \\(2026\\): $1.2M) Tj T* [(Net ) -180 (Margin 28%)] TJ ET",
        "latin1",
      );
      const flateContent = deflateSync(
        Buffer.from(
          "BT /F1 12 Tf (API Key: sk-proj-abcdefghijklmnopqrstuvwxyz987654) Tj T* <FEFF4E2D65875408540C> Tj ET",
          "latin1",
        ),
      );
      const pdf = buildMinimalPdf([
        { dict: "", body: rawContent },
        { dict: "/Filter /FlateDecode", body: flateContent },
      ]);

      const extracted = extractPdfDocument(pdf);
      expect(extracted.meta?.status).toBe("extracted");
      expect(extracted.meta?.pageCount).toBe(2);
      expect(extracted.redacted).toBe(true);
      expect(extracted.text).toContain("Quarterly Revenue (2026): $1.2M");
      expect(extracted.text).toContain("Net Margin 28%");
      expect(extracted.text).toContain("中文合同");
      expect(extracted.text).toContain("[REDACTED_API_KEY]");
      expect(extracted.text).not.toContain(
        "sk-proj-abcdefghijklmnopqrstuvwxyz987654",
      );

      // 加密 PDF 降级
      const encryptedPdf = buildMinimalPdf(
        [],
        "9 0 obj\n<< /Filter /Standard /V 2 >>\nendobj\ntrailer << /Encrypt 9 0 R >>\n",
      );
      const encRes = extractPdfDocument(encryptedPdf);
      expect(encRes.meta?.status).toBe("fallback");
      expect(encRes.meta?.encrypted).toBe(true);
      expect(encRes.text).toContain("encrypted PDF");

      // 纯扫描图片 PDF 降级
      const scannedPdf = buildMinimalPdf([
        {
          dict: "/Subtype /Image /Width 100 /Height 100",
          body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
        },
      ]);
      const scanRes = extractPdfDocument(scannedPdf);
      expect(scanRes.meta?.status).toBe("fallback");
      expect(scanRes.meta?.scannedOrImageOnly).toBe(true);
      expect(scanRes.text).toContain("binary/scanned PDF");

      // FlateDecode 压缩炸弹安全拦断
      const pdfBombStream = deflateSync(Buffer.alloc(300 * 1024, 0x20));
      const bombPdf = buildMinimalPdf([
        { dict: "/Filter /FlateDecode", body: pdfBombStream },
      ]);
      const bombRes = extractPdfDocument(bombPdf);
      expect(bombRes.meta?.status).toBe("rejected_security");
      expect(bombRes.meta?.securityReason).toBe("pdf_bomb");
    });

    it("caps ToUnicode CMap entries at PDF_MAX_CMAP_ENTRIES across bfchar and bfrange", () => {
      const ranges: string[] = [];
      // 140 blocks x 513 entries = 71,820 > 65,536
      for (let block = 0; block < 140; block += 1) {
        const start = block * 513;
        const end = start + 512;
        ranges.push(
          `<${start.toString(16).padStart(6, "0")}> <${end.toString(16).padStart(6, "0")}> <0041>`,
        );
      }
      const cmap = [
        "2 beginbfchar",
        "<000001> <0041>",
        "<000002> <0042>",
        "endbfchar",
        "140 beginbfrange",
        ...ranges,
        "endbfrange",
      ].join("\n");

      const targetMap = new Map<string, string>();
      parsePdfToUnicodeCMap(cmap, targetMap);
      expect(targetMap.size).toBe(PDF_MAX_CMAP_ENTRIES);
      const overflowRangeKey = (139 * 513)
        .toString(16)
        .toUpperCase()
        .padStart(6, "0");
      expect(targetMap.has(overflowRangeKey)).toBe(false);

      // Subsequent bfchar / bfrange calls must also stop immediately once capped
      parsePdfToUnicodeCMap(
        "1 beginbfchar\n<FFFFFF> <005A>\nendbfchar",
        targetMap,
      );
      expect(targetMap.size).toBe(PDF_MAX_CMAP_ENTRIES);
      expect(targetMap.has("FFFFFF")).toBe(false);
    });

    it("parses RFC-4180 CSV with quoted commas and escaped quotes", () => {
      const csv =
        'vendor,amount,notes\n"Acme, Inc.",12500,"Includes ""Q4"" rebate"\nBeta Co,8900,Standard\n';
      const parsed = extractStructuredCsv(csv, { filename: "ap.csv" });
      expect(parsed.delimiter).toBe(",");
      expect(parsed.headers).toEqual(["vendor", "amount", "notes"]);
      expect(parsed.rowCount).toBe(2);
      expect(parsed.columnCount).toBe(3);
      expect(parsed.previewMarkdown).toContain("| Acme, Inc. | 12500 |");
    });
  });

  describe("Query-focused excerpt filtering & end-to-end service/tool integration", () => {
    it("filters large extracted text by keywords with section heading and pagination", () => {
      const bigDoc = [
        "# Master Service Agreement",
        "Line 2 intro",
        "Line 3 scope",
        "Line 4 delivery",
        "## Section 2: Financial Terms",
        "Line 6 billing cycle",
        "Line 7 Late payment indemnity cap is 150% of annual fee.",
        "Line 8 dispute window 15 days",
        "Line 9 governing law",
        "## Section 3: Appendix",
        "Line 11 glossary",
      ].join("\n");

      const hit = filterAttachmentTextByQuery(bigDoc, "indemnity annual", {
        maxChars: 500,
      });
      expect(hit.matchCount).toBe(1);
      expect(hit.matchedLineCount).toBe(1);
      expect(hit.content).toContain("## Section 2: Financial Terms");
      expect(hit.content).toContain("Late payment indemnity cap is 150%");
      expect(hit.content).not.toContain("Line 11 glossary");

      const miss = filterAttachmentTextByQuery(bigDoc, "nonexistent_term_xyz", {
        maxChars: 500,
      });
      expect(miss.matchCount).toBe(0);
      expect(miss.content).toBe("");
    });

    it("uploads DOCX/XLSX/ZIP via AgentAttachmentsService, preserves binary download, and serves query/sheetName in read_attachment", async () => {
      const { service } = makeInMemoryService();
      const handler = new ReadAttachmentToolHandler(service);

      // Tool schema exposes query & sheetName
      const props = (
        READ_ATTACHMENT_TOOL_SPEC.parameters as {
          properties: Record<string, unknown>;
        }
      ).properties;
      expect(props).toHaveProperty("query");
      expect(props).toHaveProperty("sheetName");

      const docxBytes = buildSampleDocx();
      const docxMeta = await service.upload(
        SESSION_ID,
        {
          filename: "vendor-sla.docx",
          base64: docxBytes.toString("base64"),
        },
        OWNER,
      );
      expect(docxMeta.kind).toBe("document");
      expect(docxMeta.hasText).toBe(true);
      expect(docxMeta.hasPreview).toBe(true);
      expect(docxMeta.redacted).toBe(true);
      expect(docxMeta.metadata.extraction).toMatchObject({
        format: "docx",
        status: "extracted",
      });

      // 下载必须还原原始二进制 DOCX，而非提取后的 Markdown
      const dl = await service.getDownloadPayload(
        SESSION_ID,
        docxMeta.id,
        OWNER,
      );
      expect(dl.buffer.equals(docxBytes)).toBe(true);

      // read_attachment 按 query 精准检索条款
      const queryRead = await handler.handleReadAttachment(
        { attachmentId: docxMeta.id, query: "penalty" },
        { sessionId: SESSION_ID },
      );
      expect(queryRead.readable).toBe(true);
      expect(queryRead.query).toBe("penalty");
      expect(queryRead.matchCount).toBe(1);
      expect(queryRead.content).toContain("late penalty 0.05% per day");
      expect(queryRead.content).not.toContain(
        "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      );

      // 上传 XLSX 并按 sheetName 定向回读
      const xlsxBytes = buildSampleXlsx();
      const xlsxMeta = await service.upload(
        SESSION_ID,
        {
          filename: "reconcile.xlsx",
          base64: xlsxBytes.toString("base64"),
        },
        OWNER,
      );
      expect(xlsxMeta.hasText).toBe(true);
      expect(xlsxMeta.metadata.extraction).toMatchObject({
        format: "xlsx",
        sheetCount: 2,
      });

      const sheetRead = await handler.handleReadAttachment(
        {
          attachmentId: xlsxMeta.id,
          sheetName: "Q4 Reconcile",
          query: "INV-2026-991",
        },
        { sessionId: SESSION_ID },
      );
      expect(sheetRead.readable).toBe(true);
      expect(sheetRead.sheetName).toBe("Q4 Reconcile");
      expect(sheetRead.content).toContain("INV-2026-991");
      expect(sheetRead.content).not.toContain("TopSecretPass88");

      // 上传带 zip-slip 的恶意 ZIP 不崩 500，标记 rejected_security 且 read_attachment 返回可读拦截说明
      const evilZip = buildZipBuffer([
        { name: "../../etc/passwd", content: "root:x:0:0", method: 0 },
      ]);
      const evilMeta = await service.upload(
        SESSION_ID,
        {
          filename: "evil.zip",
          mimeType: "application/zip",
          base64: evilZip.toString("base64"),
        },
        OWNER,
      );
      expect(evilMeta.hasText).toBe(false);
      expect(evilMeta.metadata.extraction).toMatchObject({
        format: "zip",
        status: "rejected_security",
        securityReason: "zip_slip",
      });

      const evilRead = await handler.handleReadAttachment(
        { attachmentId: evilMeta.id },
        { sessionId: SESSION_ID },
      );
      expect(evilRead.readable).toBe(false);
      expect(evilRead.note).toContain("security guard");
      expect(evilRead.note).toContain("zip_slip");

      // 工具参数校验：空 query / 未知参数被拒绝
      await expect(
        executeReadAttachmentTool(
          { attachmentId: docxMeta.id, query: "   " },
          { sessionId: SESSION_ID, resolveService: () => service },
        ),
      ).rejects.toThrow(/query/);

      await expect(
        executeReadAttachmentTool(
          { attachmentId: docxMeta.id, sheetName: "" },
          { sessionId: SESSION_ID, resolveService: () => service },
        ),
      ).rejects.toThrow(/sheetName/);
    });
  });
});
