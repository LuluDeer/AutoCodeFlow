import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { KbCommentsService } from "../kb-comments.service";
import { KbCommentsError } from "../kb-comments.errors";
import { ListKbCommentsQueryDto } from "../dto/list-kb-comments-query.dto";
import type { KbComment } from "../entities/kb-comment.entity";

/**
 * W7-7 知识库文档评论与批注服务单测（假仓储 + 假 DataSource，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 创建评论：文档存在性校验、mention 去重、审计；
 *  (b) 回复：一层回复成功；父评论跨文档 / 不存在 → PARENT_MISMATCH；
 *      回复一条回复 → DEPTH_EXCEEDED；
 *  (c) 列表：docId / status / mine 过滤、倒序分页、replyCount；
 *  (d) 编辑：作者 / 管理员可改，非作者 403，已解决 409，空内容 400；
 *  (e) 删除：事务删除评论及直接回复；非作者 403；管理员可删；
 *  (f) 解决 / 重开：条件写状态机、权限与重复操作 409；
 *  (g) 统计：total / open / resolved / participants；
 *  (h) 审计失败 fail-open、mention 上限兜底。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const DOC_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_DOC_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MISSING_DOC_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const COMMENT_ID = "11111111-1111-4111-8111-111111111111";
const REPLY_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_COMMENT_ID = "33333333-3333-4333-8333-333333333333";
const MISSING_COMMENT_ID = "44444444-4444-4444-8444-444444444444";

const BASE_DATE = new Date("2026-12-24T10:00:00.000Z");

const makeRow = (patch: Partial<KbComment> = {}): KbComment =>
  ({
    id: COMMENT_ID,
    docId: DOC_ID,
    parentId: null,
    authorUserId: String(ALICE.id),
    content: "评论内容",
    anchor: null,
    mentionUserIds: [],
    status: "open",
    resolvedByUserId: null,
    resolvedAt: null,
    createdAt: BASE_DATE,
    updatedAt: BASE_DATE,
    ...patch,
  }) as KbComment;

const cloneRow = (row: KbComment): KbComment => ({
  ...row,
  mentionUserIds: [...(row.mentionUserIds ?? [])],
});

const matchValue = (whereVal: unknown, rowVal: unknown): boolean => {
  if (whereVal instanceof FindOperator) {
    if (whereVal.type === "in") {
      return (whereVal.value as unknown[]).includes(rowVal);
    }
    return rowVal === whereVal.value;
  }
  return rowVal === whereVal;
};

const matchWhere = (
  where: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
): boolean =>
  Object.keys(where ?? {}).every((key) =>
    where?.[key] === undefined ? true : matchValue(where[key], row[key]),
  );

function makeRepo(seed: KbComment[] = []) {
  const rows: KbComment[] = seed.map(cloneRow);
  return {
    rows,
    create: jest.fn((input: Partial<KbComment>) => ({
      ...makeRow(),
      ...input,
      mentionUserIds: [...(input.mentionUserIds ?? [])],
    })),
    insert: jest.fn(async (row: KbComment) => {
      rows.push(cloneRow(row));
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const found = rows.find((row) =>
        matchWhere(where, row as unknown as Record<string, unknown>),
      );
      return found ? cloneRow(found) : null;
    }),
    findOneOrFail: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        const found = rows.find((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        );
        if (!found) throw new Error("not found");
        return cloneRow(found);
      },
    ),
    find: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
        select?: unknown;
      }) =>
        rows
          .filter((row) =>
            matchWhere(where, row as unknown as Record<string, unknown>),
          )
          .map(cloneRow),
    ),
    findAndCount: jest.fn(
      async ({
        where,
        skip,
        take,
      }: {
        where?: Record<string, unknown>;
        order?: unknown;
        skip?: number;
        take?: number;
      }) => {
        const matched = rows
          .filter((row) =>
            matchWhere(where, row as unknown as Record<string, unknown>),
          )
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              b.id.localeCompare(a.id),
          );
        const start = skip ?? 0;
        const paged =
          take === undefined
            ? matched.slice(start)
            : matched.slice(start, start + take);
        return [paged.map(cloneRow), matched.length] as const;
      },
    ),
    update: jest.fn(
      async (where: Record<string, unknown>, patch: Partial<KbComment>) => {
        let affected = 0;
        for (const row of rows) {
          if (!matchWhere(where, row as unknown as Record<string, unknown>)) {
            continue;
          }
          Object.assign(row, patch);
          affected += 1;
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchWhere(where, rows[i] as unknown as Record<string, unknown>)) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
}

function makeDataSource(
  repo: ReturnType<typeof makeRepo>,
  docs = new Set<string>([DOC_ID, OTHER_DOC_ID]),
) {
  return {
    query: jest.fn(async (_sql: string, params: unknown[]) => {
      const docId = String(params[0]);
      return docs.has(docId) ? [{ id: docId }] : [];
    }),
    transaction: jest.fn(async (cb: (manager: unknown) => Promise<unknown>) => {
      const snapshot = repo.rows.map(cloneRow);
      const manager = { getRepository: () => repo };
      try {
        return await cb(manager);
      } catch (err) {
        repo.rows.length = 0;
        repo.rows.push(...snapshot);
        throw err;
      }
    }),
  };
}

const makeAudit = () => ({ log: jest.fn(async () => undefined) });

function build(
  opts: {
    rows?: KbComment[];
    docs?: Set<string>;
    audit?: { log: jest.Mock } | null;
  } = {},
) {
  const repo = makeRepo(opts.rows ?? []);
  const dataSource = makeDataSource(repo, opts.docs);
  const audit = opts.audit === undefined ? makeAudit() : opts.audit;
  const service = new KbCommentsService(
    repo as never,
    dataSource as never,
    audit as never,
  );
  return { service, repo, dataSource, audit };
}

const query = (patch: Partial<ListKbCommentsQueryDto>) =>
  Object.assign(new ListKbCommentsQueryDto(), patch);

/** 断言抛出的稳定码与 HTTP 状态（HttpException 用 getStatus 取码）。 */
async function expectError(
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

describe("KbCommentsService", () => {
  it("创建评论：校验文档存在、去重 mention 并写审计", async () => {
    const { service, repo, dataSource, audit } = build();

    const view = await service.create(ALICE, {
      docId: DOC_ID,
      content: "  请补充示例  ",
      anchor: " 第 3 节 ",
      mentionUserIds: ["3", "3", " 4 ", ""],
    });

    expect(view).toMatchObject({
      docId: DOC_ID,
      parentId: null,
      authorUserId: String(ALICE.id),
      content: "请补充示例",
      anchor: "第 3 节",
      mentionUserIds: ["3", "4"],
      status: "open",
      resolvedByUserId: null,
      resolvedAt: null,
    });
    expect(repo.rows).toHaveLength(1);
    expect(dataSource.query).toHaveBeenCalledWith(
      'SELECT "id" FROM "kb_docs" WHERE "id" = $1',
      [DOC_ID],
    );
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_comment.create",
        resource: "kb_comment",
        resourceId: view.id,
        userId: ALICE.id,
      }),
    );
  });

  it("创建评论：文档不存在返回 404 DOC_NOT_FOUND", async () => {
    const { service, repo } = build();

    await expectError(
      service.create(ALICE, { docId: MISSING_DOC_ID, content: "x" }),
      "KB_COMMENT_DOC_NOT_FOUND",
      404,
    );
    expect(repo.rows).toHaveLength(0);
  });

  it("回复：一层回复成功；跨文档 / 不存在 / 回复的回复分别报错", async () => {
    const { service } = build({
      rows: [
        makeRow({ id: COMMENT_ID, docId: DOC_ID }),
        makeRow({
          id: REPLY_ID,
          docId: DOC_ID,
          parentId: COMMENT_ID,
          authorUserId: String(BOB.id),
        }),
        makeRow({
          id: OTHER_COMMENT_ID,
          docId: OTHER_DOC_ID,
          authorUserId: String(BOB.id),
        }),
      ],
    });

    const reply = await service.create(ALICE, {
      docId: DOC_ID,
      parentId: COMMENT_ID,
      content: "一层回复",
    });
    expect(reply.parentId).toBe(COMMENT_ID);
    expect(reply.status).toBe("open");

    await expectError(
      service.create(ALICE, {
        docId: DOC_ID,
        parentId: OTHER_COMMENT_ID,
        content: "跨文档回复",
      }),
      "KB_COMMENT_PARENT_MISMATCH",
      400,
    );

    await expectError(
      service.create(ALICE, {
        docId: DOC_ID,
        parentId: MISSING_COMMENT_ID,
        content: "父评论不存在",
      }),
      "KB_COMMENT_PARENT_MISMATCH",
      400,
    );

    await expectError(
      service.create(ALICE, {
        docId: DOC_ID,
        parentId: REPLY_ID,
        content: "二层回复",
      }),
      "KB_COMMENT_DEPTH_EXCEEDED",
      400,
    );
  });

  it("列表：docId / status / mine 过滤、倒序分页并带 replyCount", async () => {
    const rows = [
      makeRow({
        id: COMMENT_ID,
        docId: DOC_ID,
        authorUserId: String(ALICE.id),
        createdAt: new Date("2026-12-24T10:00:00.000Z"),
      }),
      makeRow({
        id: OTHER_COMMENT_ID,
        docId: DOC_ID,
        authorUserId: String(BOB.id),
        status: "resolved",
        createdAt: new Date("2026-12-24T11:00:00.000Z"),
      }),
      makeRow({
        id: REPLY_ID,
        docId: DOC_ID,
        parentId: COMMENT_ID,
        authorUserId: String(BOB.id),
        createdAt: new Date("2026-12-24T12:00:00.000Z"),
      }),
      makeRow({
        id: "55555555-5555-4555-8555-555555555555",
        docId: OTHER_DOC_ID,
        authorUserId: String(BOB.id),
        createdAt: new Date("2026-12-24T13:00:00.000Z"),
      }),
    ];
    const { service } = build({ rows });

    const first = await service.list(
      ALICE,
      query({ docId: DOC_ID, page: 1, pageSize: 2 }),
    );
    expect(first.total).toBe(3);
    expect(first.totalPages).toBe(2);
    expect(first.items.map((item) => item.id)).toEqual([
      REPLY_ID,
      OTHER_COMMENT_ID,
    ]);
    expect(first.items[0].replyCount).toBe(0);

    const second = await service.list(
      ALICE,
      query({ docId: DOC_ID, page: 2, pageSize: 2 }),
    );
    expect(second.items.map((item) => item.id)).toEqual([COMMENT_ID]);
    expect(second.items[0].replyCount).toBe(1);

    const resolved = await service.list(
      ALICE,
      query({ docId: DOC_ID, status: "resolved" }),
    );
    expect(resolved.items.map((item) => item.id)).toEqual([OTHER_COMMENT_ID]);

    const mine = await service.list(ALICE, query({ mine: true }));
    expect(mine.items.map((item) => item.id)).toEqual([COMMENT_ID]);

    await expectError(
      service.list(ALICE, query({ docId: MISSING_DOC_ID })),
      "KB_COMMENT_DOC_NOT_FOUND",
      404,
    );
  });

  it("详情：存在返回视图，不存在 404", async () => {
    const { service } = build({ rows: [makeRow()] });

    const view = await service.get(COMMENT_ID);
    expect(view.id).toBe(COMMENT_ID);

    await expectError(
      service.get(MISSING_COMMENT_ID),
      "KB_COMMENT_NOT_FOUND",
      404,
    );
  });

  it("编辑：作者与管理员可改；非作者 403；已解决 409；空内容 400", async () => {
    const { service, audit } = build({
      rows: [
        makeRow({ id: COMMENT_ID, authorUserId: String(ALICE.id) }),
        makeRow({
          id: OTHER_COMMENT_ID,
          authorUserId: String(ALICE.id),
          status: "resolved",
          resolvedByUserId: String(BOB.id),
          resolvedAt: BASE_DATE,
        }),
      ],
    });

    const updated = await service.update(ALICE, COMMENT_ID, {
      content: "  新内容  ",
      anchor: " 新锚点 ",
    });
    expect(updated.content).toBe("新内容");
    expect(updated.anchor).toBe("新锚点");
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_comment.update",
        resource: "kb_comment",
        resourceId: COMMENT_ID,
      }),
    );

    const cleared = await service.update(ALICE, COMMENT_ID, { anchor: null });
    expect(cleared.anchor).toBeNull();

    await expect(
      service.update(ADMIN, COMMENT_ID, { content: "管理员改" }),
    ).resolves.toMatchObject({ content: "管理员改" });

    await expectError(
      service.update(BOB, COMMENT_ID, { content: "越权" }),
      "KB_COMMENT_FORBIDDEN",
      403,
    );

    await expectError(
      service.update(ALICE, OTHER_COMMENT_ID, { content: "已解决不可改" }),
      "KB_COMMENT_INVALID_STATE",
      409,
    );

    await expectError(
      service.update(ALICE, COMMENT_ID, { content: "   " }),
      "INVALID_VALUE_FORMAT",
      400,
    );
  });

  it("删除：事务删除评论及其直接回复；非作者 403；管理员可删", async () => {
    const { service, repo, dataSource, audit } = build({
      rows: [
        makeRow({ id: COMMENT_ID, authorUserId: String(ALICE.id) }),
        makeRow({
          id: REPLY_ID,
          parentId: COMMENT_ID,
          authorUserId: String(BOB.id),
        }),
        makeRow({
          id: OTHER_COMMENT_ID,
          authorUserId: String(ALICE.id),
          createdAt: new Date("2026-12-24T11:00:00.000Z"),
        }),
      ],
    });

    await service.remove(ALICE, COMMENT_ID);
    expect(repo.rows.map((row) => row.id)).toEqual([OTHER_COMMENT_ID]);
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_comment.delete",
        resource: "kb_comment",
        resourceId: COMMENT_ID,
      }),
    );

    await expectError(
      service.remove(BOB, OTHER_COMMENT_ID),
      "KB_COMMENT_FORBIDDEN",
      403,
    );
    expect(repo.rows.map((row) => row.id)).toEqual([OTHER_COMMENT_ID]);

    await service.remove(ADMIN, OTHER_COMMENT_ID);
    expect(repo.rows).toHaveLength(0);
  });

  it("解决 / 重开：条件写状态机、权限与重复操作 409", async () => {
    const { service, audit } = build({
      rows: [
        makeRow({ id: COMMENT_ID, authorUserId: String(ALICE.id) }),
        makeRow({
          id: OTHER_COMMENT_ID,
          authorUserId: String(ALICE.id),
          status: "resolved",
          resolvedByUserId: String(BOB.id),
          resolvedAt: BASE_DATE,
        }),
      ],
    });

    const resolved = await service.resolve(ALICE, COMMENT_ID);
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolvedByUserId).toBe(String(ALICE.id));
    expect(resolved.resolvedAt).toBeInstanceOf(Date);
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_comment.resolve",
        resource: "kb_comment",
        resourceId: COMMENT_ID,
      }),
    );

    await expectError(
      service.resolve(ALICE, COMMENT_ID),
      "KB_COMMENT_INVALID_STATE",
      409,
    );

    const reopened = await service.reopen(ALICE, COMMENT_ID);
    expect(reopened.status).toBe("open");
    expect(reopened.resolvedByUserId).toBeNull();
    expect(reopened.resolvedAt).toBeNull();
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_comment.reopen",
        resource: "kb_comment",
        resourceId: COMMENT_ID,
      }),
    );

    await expectError(
      service.reopen(ALICE, COMMENT_ID),
      "KB_COMMENT_INVALID_STATE",
      409,
    );

    await expectError(
      service.resolve(BOB, COMMENT_ID),
      "KB_COMMENT_FORBIDDEN",
      403,
    );
    await expectError(
      service.reopen(BOB, OTHER_COMMENT_ID),
      "KB_COMMENT_FORBIDDEN",
      403,
    );
  });

  it("统计：total / open / resolved / participants；文档不存在 404", async () => {
    const { service } = build({
      rows: [
        makeRow({ id: COMMENT_ID, authorUserId: String(ALICE.id) }),
        makeRow({
          id: REPLY_ID,
          parentId: COMMENT_ID,
          authorUserId: String(BOB.id),
        }),
        makeRow({
          id: OTHER_COMMENT_ID,
          authorUserId: String(BOB.id),
          status: "resolved",
          resolvedByUserId: String(ALICE.id),
          resolvedAt: BASE_DATE,
        }),
        makeRow({
          id: "55555555-5555-4555-8555-555555555555",
          authorUserId: String(ALICE.id),
          status: "resolved",
          resolvedByUserId: String(ALICE.id),
          resolvedAt: BASE_DATE,
        }),
        makeRow({
          id: "66666666-6666-4666-8666-666666666666",
          docId: OTHER_DOC_ID,
          authorUserId: String(BOB.id),
        }),
      ],
    });

    await expect(service.summary(DOC_ID)).resolves.toEqual({
      total: 4,
      open: 2,
      resolved: 2,
      participants: 2,
    });

    await expectError(
      service.summary(MISSING_DOC_ID),
      "KB_COMMENT_DOC_NOT_FOUND",
      404,
    );
  });

  it("审计失败 fail-open；审计缺席不阻断；mention 超过 20 个 400", async () => {
    const failingAudit = {
      log: jest.fn(async () => {
        throw new Error("audit boom");
      }),
    };
    const first = build({ audit: failingAudit });
    await expect(
      first.service.create(ALICE, { docId: DOC_ID, content: "仍成功" }),
    ).resolves.toMatchObject({ content: "仍成功" });
    expect(failingAudit.log).toHaveBeenCalled();

    const noAudit = build({ audit: null });
    await expect(
      noAudit.service.create(ALICE, { docId: DOC_ID, content: "无审计" }),
    ).resolves.toMatchObject({ content: "无审计" });

    const tooMany = Array.from({ length: 21 }, (_, index) => String(index + 1));
    await expectError(
      noAudit.service.create(ALICE, {
        docId: DOC_ID,
        content: "太多提及",
        mentionUserIds: tooMany,
      }),
      "INVALID_VALUE_FORMAT",
      400,
    );
  });

  it("错误类保留稳定 errorCode 与中文兜底文案", () => {
    const err = new KbCommentsError("KB_COMMENT_NOT_FOUND", { id: COMMENT_ID });
    expect(err.errorCode).toBe("KB_COMMENT_NOT_FOUND");
    expect(err.getStatus()).toBe(404);
    expect(err.params).toEqual({ id: COMMENT_ID });
  });
});
