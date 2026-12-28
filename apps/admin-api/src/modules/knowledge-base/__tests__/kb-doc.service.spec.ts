/**
 * R40-S4 KB Docs 服务单测（第 2 级：内存替身）。
 *
 * 覆盖面：
 *  ① private 文档：非 owner / 非 ACL / 非成员 用户读不到（统一 404，防枚举）；
 *  ② ACL 内用户可读；
 *  ③ visibility=project 且非项目成员 → 403 KB_DOC_NOT_PROJECT_MEMBER；
 *  ④ 乐观锁 version 不匹配 → 409 KB_DOC_VERSION_CONFLICT；
 *  ⑤ 创建成功在事务内写 version=1 快照；
 *  ⑥ 纯函数：标签 / ACL 归一、LIKE 元字符转义。
 */
import { Brackets } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { KbDoc, normalizeKbDocSensitivity } from "../entities/kb-doc.entity";
import { KbDocVersion } from "../entities/kb-doc-version.entity";
import { KbDocService, escapeLikePattern } from "../kb-doc.service";
import { normalizeAcl, normalizeTags } from "../kb-doc.service";

const OWNER = 11;
const OTHER = 22;
const ADMIN = 33;

function makeDoc(over: Partial<KbDoc> = {}): KbDoc {
  return {
    id: "doc-11111111-1111-4111-8111-111111111111",
    title: "考勤口径",
    content: "正文",
    folder: "人事/考勤",
    tags: ["考勤"],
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

interface MockRepo {
  findOne: jest.Mock;
  save: jest.Mock;
  create: jest.Mock;
  manager: { query: jest.Mock };
  createQueryBuilder: jest.Mock;
}

function makeRepo(): MockRepo {
  return {
    findOne: jest.fn(),
    save: jest.fn(async (x) => x),
    create: jest.fn((x) => x),
    manager: { query: jest.fn() },
    createQueryBuilder: jest.fn(),
  };
}

function makeService(audit: AuditService | null = null) {
  const repo = makeRepo();
  const versionRepo = makeRepo();
  const em = {
    getRepository: jest.fn((entity: unknown) =>
      entity === KbDoc ? repo : versionRepo,
    ),
    // 分块自动维护（W39-2）走原生 SQL：替身给一个空的 kb_doc_chunks，
    // 让这些用例继续只断言文档侧副作用，不落 fail-open 分支。
    query: jest.fn(async () => []),
  };
  const dataSource = {
    transaction: jest.fn(async (cb: (e: typeof em) => unknown) => cb(em)),
    query: jest.fn(async () => []),
  };
  const service = new KbDocService(
    repo as unknown as ConstructorParameters<typeof KbDocService>[0],
    versionRepo as unknown as ConstructorParameters<typeof KbDocService>[1],
    dataSource as unknown as ConstructorParameters<typeof KbDocService>[2],
    audit,
  );
  return { service, repo, versionRepo, em, dataSource };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: ErrorCode,
  status: number,
): Promise<AppError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  const appError = caught as AppError;
  expect(appError.errorCode).toBe(code);
  expect(appError.getStatus()).toBe(status);
  return appError;
}

describe("KbDocService · 读面可见性", () => {
  it("private 文档：非 owner / 非 ACL 用户读不到 → 404（不区分不存在与无权）", async () => {
    const { service, repo } = makeRepoBound();
    repo.findOne.mockResolvedValueOnce(makeDoc());
    repo.manager.query.mockResolvedValueOnce([]); // 非成员项目集为空

    await expectAppError(
      service.getById("doc-11111111-1111-4111-8111-111111111111", {
        id: OTHER,
        role: UserRole.USER,
      }),
      ErrorCode.KB_DOC_NOT_FOUND,
      404,
    );
  });

  it("ACL 内用户可读同一 private 文档", async () => {
    const { service, repo } = makeRepoBound();
    repo.findOne.mockResolvedValueOnce(makeDoc({ aclUserIds: [OTHER] }));
    repo.manager.query.mockResolvedValueOnce([]);

    const doc = await service.getById(
      "doc-11111111-1111-4111-8111-111111111111",
      { id: OTHER, role: UserRole.USER },
    );
    expect(doc.ownerUserId).toBe(OWNER);
  });

  it("project 文档：非项目成员不可见 → 404", async () => {
    const { service, repo } = makeRepoBound();
    repo.findOne.mockResolvedValueOnce(
      makeDoc({ visibility: "project", projectId: "proj-1" }),
    );
    repo.manager.query.mockResolvedValueOnce(["proj-999"]);

    await expectAppError(
      service.getById("doc-11111111-1111-4111-8111-111111111111", {
        id: OTHER,
        role: UserRole.USER,
      }),
      ErrorCode.KB_DOC_NOT_FOUND,
      404,
    );
  });

  it("ADMIN 可读 private 文档（跳过成员 / ACL 判定）", async () => {
    const { service, repo } = makeRepoBound();
    repo.findOne.mockResolvedValueOnce(makeDoc());

    const doc = await service.getById(
      "doc-11111111-1111-4111-8111-111111111111",
      { id: ADMIN, role: UserRole.ADMIN },
    );
    expect(doc.id).toBeTruthy();
  });
});

describe("KbDocService · 写面授权与乐观锁", () => {
  it("创建 project 可见文档：非项目成员 → 403，且不落库", async () => {
    const { service, repo, dataSource } = makeRepoBound();
    repo.manager.query.mockResolvedValueOnce([]); // project_members 无命中

    await expectAppError(
      service.create(
        {
          title: "制度",
          content: "正文",
          visibility: "project",
          projectId: "proj-1",
        },
        { id: OTHER, role: UserRole.USER },
      ),
      ErrorCode.KB_DOC_NOT_PROJECT_MEMBER,
      403,
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it("编辑：乐观锁 version 不匹配 → 409 KB_DOC_VERSION_CONFLICT", async () => {
    const { service, repo } = makeRepoBound();
    repo.findOne.mockResolvedValueOnce(makeDoc({ version: 3 }));
    repo.manager.query.mockResolvedValueOnce([]);

    const qb = {
      update: jest.fn(() => qb),
      set: jest.fn(() => qb),
      where: jest.fn(() => qb),
      returning: jest.fn(() => qb),
      execute: jest.fn(async () => ({ affected: 0 })),
    };
    repo.createQueryBuilder.mockReturnValue(qb);

    await expectAppError(
      service.update(
        "doc-11111111-1111-4111-8111-111111111111",
        { version: 2, title: "改后标题" },
        { id: OWNER, role: UserRole.USER },
      ),
      ErrorCode.KB_DOC_VERSION_CONFLICT,
      409,
    );
    expect(qb.execute).toHaveBeenCalledTimes(1);
  });

  it("sensitivity：缺省落 NULL（读面按 internal），显式传入按值落库", async () => {
    // 缺省：DTO 不带 sensitivity ⇒ 不替调用方猜档位，落 NULL。
    const a = makeRepoBound();
    await a.service.create(
      { title: "考勤口径", content: "正文", visibility: "authenticated" },
      { id: OWNER, role: UserRole.USER },
    );
    expect(a.repo.create.mock.calls[0][0]).toMatchObject({ sensitivity: null });

    // 显式：confidential 原样落到实体（分享闸与检索前缀都读这一列）。
    const b = makeRepoBound();
    await b.service.create(
      {
        title: "并购尽调",
        content: "正文",
        visibility: "private",
        sensitivity: "confidential",
      },
      { id: OWNER, role: UserRole.USER },
    );
    expect(b.repo.create.mock.calls[0][0]).toMatchObject({
      sensitivity: "confidential",
    });
  });

  it("创建成功：事务内写 version=1 文档行 + version=1 快照", async () => {
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const { service, repo, versionRepo, em } = makeRepoBound({
      log: auditLog,
    } as unknown as AuditService);

    const created = await service.create(
      {
        title: "新文档",
        content: "正文内容",
        folder: "人事",
        tags: ["A", " A "],
        visibility: "authenticated",
      },
      { id: OWNER, username: "owner", role: UserRole.USER },
    );

    expect(em.getRepository).toHaveBeenCalledWith(KbDoc);
    expect(em.getRepository).toHaveBeenCalledWith(KbDocVersion);
    const versionCreate = versionRepo.create.mock.calls[0][0];
    expect(versionCreate).toMatchObject({ version: 1, docId: created.id });
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(versionRepo.save).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb-doc.create",
        resourceId: created.id,
      }),
    );
  });
});

describe("纯函数", () => {
  it("normalizeTags：去空白、去重、丢空串", () => {
    expect(normalizeTags(["A", " A ", "", "B", "A"])).toEqual(["A", "B"]);
    expect(normalizeTags(undefined)).toEqual([]);
  });

  it("normalizeAcl：正整数、去重", () => {
    expect(normalizeAcl([3, 3, 0, -1, 7])).toEqual([3, 7]);
    expect(normalizeAcl(undefined)).toEqual([]);
  });

  it("normalizeKbDocSensitivity：NULL / undefined ⇒ internal，已标注原样", () => {
    expect(normalizeKbDocSensitivity(null)).toBe("internal");
    expect(normalizeKbDocSensitivity(undefined)).toBe("internal");
    expect(normalizeKbDocSensitivity("public")).toBe("public");
    expect(normalizeKbDocSensitivity("confidential")).toBe("confidential");
  });

  it("escapeLikePattern：转义反斜杠 / % / _", () => {
    expect(escapeLikePattern("100%_x")).toBe("100\\%\\_x");
    expect(escapeLikePattern("a\\b")).toBe("a\\\\b");
  });
});

describe("KbDocService · 导出取数可见性", () => {
  function makeQb(rows: KbDoc[]) {
    const qb = {
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      orderBy: jest.fn(() => qb),
      addOrderBy: jest.fn(() => qb),
      getMany: jest.fn(async () => rows),
    };
    return qb;
  }

  it("非 ADMIN：先查项目成员集，再追加可见性谓词（谓词进 SQL，不先召回内存过滤）", async () => {
    const { service, repo } = makeRepoBound();
    repo.manager.query.mockResolvedValueOnce(["proj-1"]);
    const qb = makeQb([makeDoc({ ownerUserId: OWNER })]);
    repo.createQueryBuilder.mockReturnValueOnce(qb);

    const rows = await service.exportDocs({ id: OTHER, role: UserRole.USER });

    expect(repo.manager.query).toHaveBeenCalledWith(
      expect.stringContaining("project_members"),
      [OTHER],
    );
    expect(qb.where).toHaveBeenCalledWith("doc.archivedAt IS NULL");
    expect(qb.andWhere).toHaveBeenCalledWith(expect.any(Brackets));
    expect(qb.getMany).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
  });

  it("ADMIN：不查成员集，不追加可见性谓词", async () => {
    const { service, repo } = makeRepoBound();
    const qb = makeQb([makeDoc()]);
    repo.createQueryBuilder.mockReturnValueOnce(qb);

    await service.exportDocs({ id: ADMIN, role: UserRole.ADMIN });
    expect(repo.manager.query).not.toHaveBeenCalled();
    expect(qb.andWhere).not.toHaveBeenCalled();
  });

  it("projectId 收窄：trim 空白后追加项目等值过滤", async () => {
    const { service, repo } = makeRepoBound();
    repo.manager.query.mockResolvedValueOnce([]);
    const qb = makeQb([makeDoc()]);
    repo.createQueryBuilder.mockReturnValueOnce(qb);

    await service.exportDocs({ id: OWNER, role: UserRole.USER }, "  proj-1 ");
    expect(qb.andWhere).toHaveBeenCalledWith("doc.projectId = :projectId", {
      projectId: "proj-1",
    });
  });
});

// 本地别名：保持上面 makeRepoBound 引用一致（避免每个用例重复拼装）。
function makeRepoBound(audit?: AuditService | null) {
  return makeService(audit ?? null);
}
