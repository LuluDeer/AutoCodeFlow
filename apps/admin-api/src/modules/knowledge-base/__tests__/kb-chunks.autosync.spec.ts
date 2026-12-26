/**
 * W39-2 / r75 P0-2 · 知识分块自动维护单测（第 2 级：内存替身）。
 *
 * 钉住的是「写面一落库，派生索引就跟上」这条链路，以及它的失败语义：
 *  ① 新建文档后即有分块（否则 kb_search 永远搜不到新文档 —— 原缺陷形态）；
 *  ② 编辑正文后分块内容换成新文本（原缺陷：分块还是旧文本）；
 *  ③ 正文逐字未变 ⇒ 不重写（chunk id 稳定，引用卡片不被无谓替换）；
 *  ④ 归档后分块清空（不留孤儿行）；
 *  ⑤ 分块重建抛错 ⇒ **主写入仍成功**，状态记为 failed 进既有审计；
 *  ⑥ rebuildChunks 对外仍做 owner/ADMIN 校验，内部方法不做校验。
 *
 * 替身是**有状态的**：假 DataSource 里真的维护一张 kb_doc_chunks 内存表，
 * 所以断言的是「写完以后表里是什么」（副作用），不是「调用了哪个 mock」。
 */
import type { DataSource, Repository, SelectQueryBuilder } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { KbRetrievalService } from "../../kb-retrieval/kb-retrieval.service";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { KbDoc } from "../entities/kb-doc.entity";
import { KbDocVersion } from "../entities/kb-doc-version.entity";
import { KbDocService } from "../kb-doc.service";

const DOC_ID = "doc-11111111-1111-4111-8111-111111111111";
const OWNER = 11;
const OTHER = 22;

interface ChunkRow {
  id: string;
  docId: string;
  ordinal: number;
  text: string;
  startOffset: number;
  endOffset: number;
}

function makeDoc(over: Partial<KbDoc> = {}): KbDoc {
  return {
    id: DOC_ID,
    title: "考勤口径",
    content: "正文",
    folder: "",
    tags: [],
    visibility: "private",
    sensitivity: null,
    projectId: null,
    aclUserIds: [],
    ownerUserId: OWNER,
    version: 1,
    updatedByUserId: OWNER,
    createdAt: new Date("2026-12-24"),
    updatedAt: new Date("2026-12-24"),
    reviewedAt: null,
    archivedAt: null,
    ...over,
  };
}

function authUser(id: number, role: UserRole): AuthUser {
  return {
    id,
    username: `u${id}`,
    email: `u${id}@example.com`,
    role,
    isActive: true,
  };
}

/** 单条 UPDATE ... RETURNING 的 QueryBuilder 替身。 */
function updateBuilder(affected: number): SelectQueryBuilder<KbDoc> {
  const qb = {
    update: jest.fn(() => qb),
    set: jest.fn(() => qb),
    where: jest.fn(() => qb),
    returning: jest.fn(() => qb),
    execute: jest.fn(async () => ({ affected })),
  };
  return qb as unknown as SelectQueryBuilder<KbDoc>;
}

interface Harness {
  service: KbDocService;
  retrieval: KbRetrievalService;
  repo: {
    findOne: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
    manager: { query: jest.Mock };
    createQueryBuilder: jest.Mock;
  };
  auditLog: jest.Mock;
  /** 内存表里该文档当前的分块（按 ordinal 升序，模拟 ORDER BY）。 */
  rows(docId?: string): ChunkRow[];
  /** 预置一批旧分块（模拟「改之前库里已有旧文本」）。 */
  seedChunks(docId: string, texts: string[]): void;
  /** 放一份 kb_docs 行进去（检索侧 loadDocRow 走 dataSource 查询）。 */
  seedDoc(row: KbDoc): void;
  /** 让分块表的读/写抛错（验证 fail-open）。 */
  failChunkWrites(on: boolean): void;
  /** 删分块语句被执行了几次（验证「内容未变不重写」）。 */
  deleteCount(): number;
}

function makeHarness(audit: AuditService | null = null): Harness {
  const chunkTable = new Map<string, ChunkRow[]>();
  const docRows = new Map<string, KbDoc>();
  let failWrites = false;
  let deletes = 0;

  /** 同一个假 DataSource 同时服务 kb_docs 读与 kb_doc_chunks 读写。 */
  const exec = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<unknown> => {
    // 检索侧按 docId 读文档（rebuildChunks* 的 loadDocRow）。
    if (sql.includes('FROM "kb_docs"')) {
      const row = docRows.get(String(params[0]));
      return row ? [row] : [];
    }
    if (failWrites) throw new Error("chunk table unavailable");
    if (sql.startsWith('DELETE FROM "kb_doc_chunks"')) {
      deletes += 1;
      chunkTable.delete(String(params[0]));
      return [];
    }
    if (sql.includes('FROM "kb_doc_chunks"')) {
      return (chunkTable.get(String(params[0])) ?? []).map((row) => ({
        ordinal: row.ordinal,
        text: row.text,
      }));
    }
    if (sql.startsWith('INSERT INTO "kb_doc_chunks"')) {
      const [id, docId, ordinal, text, startOffset, endOffset] = params as [
        string,
        string,
        number,
        string,
        number,
        number,
      ];
      const list = chunkTable.get(docId) ?? [];
      list.push({ id, docId, ordinal, text, startOffset, endOffset });
      chunkTable.set(docId, list);
      return [];
    }
    throw new Error(`unexpected sql: ${sql.slice(0, 48)}`);
  };

  const repo = {
    findOne: jest.fn(async (): Promise<KbDoc | null> => null),
    save: jest.fn(
      async (row: Partial<KbDoc>) =>
        ({ ...row, id: row.id ?? DOC_ID }) as KbDoc,
    ),
    create: jest.fn((row: Partial<KbDoc>) => row as KbDoc),
    manager: { query: jest.fn(async () => []) },
    createQueryBuilder: jest.fn(),
  };
  const versionRepo = {
    findOne: jest.fn(async () => null),
    find: jest.fn(async () => []),
    save: jest.fn(async (row: unknown) => row),
    create: jest.fn((row: unknown) => row),
  };
  const em = {
    getRepository: jest.fn((entity: unknown) =>
      entity === KbDoc ? repo : versionRepo,
    ),
    query: exec,
  };
  const dataSource = {
    query: exec,
    transaction: jest.fn(async (cb: (e: typeof em) => unknown) => cb(em)),
  };

  const service = new KbDocService(
    repo as unknown as Repository<KbDoc>,
    versionRepo as unknown as Repository<KbDocVersion>,
    dataSource as unknown as DataSource,
    audit,
  );
  // 分块写不依赖注入的仓储：检索侧用同一个 DataSource 就命中同一张内存表
  // （真实装配里是同一个连接池）。
  const retrieval = new KbRetrievalService(
    {} as never,
    dataSource as unknown as DataSource,
    null,
  );

  const auditLog =
    (audit as unknown as { log: jest.Mock } | null)?.log ?? jest.fn();

  return {
    service,
    retrieval,
    repo,
    auditLog,
    rows(docId: string = DOC_ID): ChunkRow[] {
      return [...(chunkTable.get(docId) ?? [])].sort(
        (a, b) => a.ordinal - b.ordinal,
      );
    },
    seedChunks(docId: string, texts: string[]): void {
      chunkTable.set(
        docId,
        texts.map((text, index) => ({
          id: `seed-${index + 1}`,
          docId,
          ordinal: index + 1,
          text,
          startOffset: 0,
          endOffset: text.length,
        })),
      );
    },
    seedDoc(row: KbDoc): void {
      docRows.set(row.id, row);
    },
    failChunkWrites(on: boolean): void {
      failWrites = on;
    },
    deleteCount(): number {
      return deletes;
    },
  };
}

describe("KbDocService · 分块自动维护", () => {
  it("新建文档：落库后立即生成分块（新文档不再是检索黑洞）", async () => {
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const h = makeHarness({ log: auditLog } as unknown as AuditService);

    const created = await h.service.create(
      {
        title: "考勤口径",
        content: "第一段\n\n第二段",
        folder: "",
        visibility: "authenticated",
      },
      { id: OWNER, username: "owner", role: UserRole.USER },
    );

    expect(h.rows(created.id).map((row) => row.text)).toEqual([
      "第一段",
      "第二段",
    ]);
    expect(h.rows(created.id).map((row) => row.ordinal)).toEqual([1, 2]);
    expect(h.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb-doc.create",
        detail: expect.objectContaining({ chunkSync: "synced" }),
      }),
    );
  });

  it("编辑正文：分块换成新文本（旧文本不再被引用）", async () => {
    const h = makeHarness();
    h.seedChunks(DOC_ID, ["旧正文"]);
    h.repo.createQueryBuilder.mockReturnValue(updateBuilder(1));
    h.repo.findOne
      .mockResolvedValueOnce(makeDoc({ version: 1, content: "旧正文" }))
      .mockResolvedValueOnce(
        makeDoc({ version: 2, content: "新正文\n\n补充" }),
      );

    const updated = await h.service.update(
      DOC_ID,
      { version: 1, content: "新正文\n\n补充" },
      { id: OWNER, username: "owner", role: UserRole.USER },
    );

    expect(updated.version).toBe(2);
    expect(h.rows().map((row) => row.text)).toEqual(["新正文", "补充"]);
  });

  it("正文逐字未变：不重写分块（chunk id 与 ordinal 稳定，无 DELETE）", async () => {
    const h = makeHarness();
    h.seedChunks(DOC_ID, ["同一段正文"]);
    const before = h.rows(DOC_ID);
    h.repo.createQueryBuilder.mockReturnValue(updateBuilder(1));
    h.repo.findOne
      .mockResolvedValueOnce(makeDoc({ version: 1, content: "同一段正文" }))
      .mockResolvedValueOnce(
        makeDoc({ version: 2, title: "只改了标题", content: "同一段正文" }),
      );

    await h.service.update(
      DOC_ID,
      { version: 1, title: "只改了标题" },
      { id: OWNER, username: "owner", role: UserRole.USER },
    );

    expect(h.rows(DOC_ID)).toEqual(before);
    expect(h.deleteCount()).toBe(0);
  });

  it("归档：分块清空，不留孤儿行", async () => {
    const h = makeHarness();
    h.seedChunks(DOC_ID, ["会被归档的正文"]);
    h.repo.createQueryBuilder.mockReturnValue(updateBuilder(1));
    h.repo.findOne
      .mockResolvedValueOnce(makeDoc())
      .mockResolvedValueOnce(makeDoc({ archivedAt: new Date("2026-12-25") }));

    await h.service.archive(DOC_ID, {
      id: OWNER,
      username: "owner",
      role: UserRole.USER,
    });

    expect(h.rows(DOC_ID)).toEqual([]);
    expect(h.deleteCount()).toBe(1);
  });

  it("分块重建抛错：主写入仍成功，状态 = failed 写进既有审计", async () => {
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const h = makeHarness({ log: auditLog } as unknown as AuditService);
    h.failChunkWrites(true);

    const created = await h.service.create(
      {
        title: "分块写不进去的文档",
        content: "正文照样要落库",
        folder: "",
        visibility: "authenticated",
      },
      { id: OWNER, username: "owner", role: UserRole.USER },
    );

    // 主写入没有被回滚、也没有抛出去
    expect(created.id).toBe(DOC_ID);
    expect(created.content).toBe("正文照样要落库");
    expect(h.rows(created.id)).toEqual([]);
    // 失败状态可被反查（不新增响应字段，复用既有审计 detail）
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb-doc.create",
        resourceId: DOC_ID,
        detail: expect.objectContaining({ chunkSync: "failed" }),
      }),
    );
  });

  it("归档时分块清空失败：归档本身仍然成功", async () => {
    const h = makeHarness();
    h.seedChunks(DOC_ID, ["旧正文"]);
    h.failChunkWrites(true);
    h.repo.createQueryBuilder.mockReturnValue(updateBuilder(1));
    h.repo.findOne
      .mockResolvedValueOnce(makeDoc())
      .mockResolvedValueOnce(makeDoc({ archivedAt: new Date("2026-12-25") }));

    const archived = await h.service.archive(DOC_ID, {
      id: OWNER,
      username: "owner",
      role: UserRole.USER,
    });

    expect(archived.archivedAt).toBeInstanceOf(Date);
  });
});

describe("KbRetrievalService · 校验与内部方法的分工", () => {
  it("rebuildChunks：非 owner 非 ADMIN ⇒ 403，且分块一行不写", async () => {
    const h = makeHarness();
    h.seedDoc(makeDoc({ content: "一段正文" }));

    let caught: unknown;
    try {
      await h.retrieval.rebuildChunks(authUser(OTHER, UserRole.USER), DOC_ID);
    } catch (err) {
      caught = err;
    }

    // AppError 在构造时按状态码把原型链挂到 Nest 内置异常上（见 app-error.ts），
    // 所以这里按 errorCode / getStatus 断言，不按 AppError 类断言。
    expect(caught).toBeInstanceOf(Error);
    expect(String((caught as { errorCode?: unknown }).errorCode)).toBe(
      "KB_RETRIEVAL_FORBIDDEN",
    );
    expect((caught as unknown as { getStatus: () => number }).getStatus()).toBe(
      403,
    );
    expect(h.rows(DOC_ID)).toEqual([]);
  });

  it("rebuildChunks：owner 通过校验后分块落库（对外行为不变）", async () => {
    const h = makeHarness();
    h.seedDoc(makeDoc({ content: "一段\n\n两段" }));

    const result = await h.retrieval.rebuildChunks(
      authUser(OWNER, UserRole.USER),
      DOC_ID,
    );

    expect(result.chunkCount).toBe(2);
    expect(h.rows(DOC_ID).map((row) => row.text)).toEqual(["一段", "两段"]);
  });

  it("rebuildChunksInternal：不做用户校验，直接按 docId 重写分块", async () => {
    const h = makeHarness();
    h.seedDoc(makeDoc({ content: "一段\n\n两段" }));

    const outcome = await h.retrieval.rebuildChunksInternal(DOC_ID);

    expect(outcome.chunkCount).toBe(2);
    expect(outcome.contentLength).toBe("一段\n\n两段".length);
    expect(outcome.written).toBe(true);
    expect(h.rows(DOC_ID).map((row) => row.text)).toEqual(["一段", "两段"]);
  });

  it("rebuildChunksInternal：原文未变 ⇒ written=false（不重写）", async () => {
    const h = makeHarness();
    h.seedDoc(makeDoc({ content: "同一段" }));
    await h.retrieval.rebuildChunksInternal(DOC_ID);
    const before = h.rows(DOC_ID);

    const outcome = await h.retrieval.rebuildChunksInternal(DOC_ID);

    expect(outcome.written).toBe(false);
    expect(h.rows(DOC_ID)).toEqual(before);
  });

  it("rebuildChunksInternal：文档已归档 ⇒ 404，且不写分块", async () => {
    const h = makeHarness();
    h.seedDoc(makeDoc({ archivedAt: new Date("2026-12-25") }));

    await expect(
      h.retrieval.rebuildChunksInternal(DOC_ID),
    ).rejects.toMatchObject({ errorCode: "KB_RETRIEVAL_NOT_FOUND" });
    expect(h.rows(DOC_ID)).toEqual([]);
  });
});
