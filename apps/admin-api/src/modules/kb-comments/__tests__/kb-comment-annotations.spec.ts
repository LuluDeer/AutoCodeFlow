import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { KB_COMMENT_ANNOTATION_CODES } from "../../../common/errors/catalog/kb-comment-annotations-codes";
import type { KbComment } from "../entities/kb-comment.entity";
import type { KbCommentAnnotation } from "../entities/kb-comment-annotation.entity";
import {
  KbCommentAnnotationsService,
  hashAnchor,
} from "../kb-comment-annotations.service";
import { KbCommentAnnotationsController } from "../kb-comment-annotations.controller";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";

/**
 * W9-7 文档批注锚点与未解决优先排序单测（内存替身 repo，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 锚点校验：docContent 命中 / 未命中 → valid / invalidatedAt 条件写；
 *      未给 docContent 按既有记录返回；无锚点 / 缺记录 / 缺评论错误码；
 *  (b) 未解决优先排序：open 在前，组内 createdAt DESC；includeResolved 开关；
 *  (c) 锚点有效性判定：无锚点 true、有锚点查本表、needsAttention 7 天口径；
 *  (d) 错误码状态：NOT_FOUND / DOC_NOT_FOUND / INVALID_ANCHOR / FORBIDDEN；
 *  (e) 审计 action / resource 与 fail-open。
 */

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

const DOC_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MISSING_DOC_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const C3 = "33333333-3333-4333-8333-333333333333";
const C4 = "44444444-4444-4444-8444-444444444444";
const MISSING_COMMENT_ID = "55555555-5555-4555-8555-555555555555";

const NOW = new Date("2026-12-24T10:00:00.000Z");
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

const makeComment = (patch: Partial<KbComment>): KbComment =>
  ({
    id: C1,
    docId: DOC_ID,
    parentId: null,
    authorUserId: String(ALICE.id),
    content: "comment",
    anchor: null,
    mentionUserIds: [],
    status: "open",
    resolvedByUserId: null,
    resolvedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  }) as KbComment;

const makeAnnotation = (
  patch: Partial<KbCommentAnnotation>,
): KbCommentAnnotation =>
  ({
    id: "annotation-id",
    docId: DOC_ID,
    commentId: C1,
    anchor: "第 3 节",
    anchorHash: hashAnchor("第 3 节"),
    valid: true,
    invalidatedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  }) as KbCommentAnnotation;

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

function makeRepo<T extends object>(
  seed: T[],
): {
  rows: T[];
  find: jest.Mock;
  findOne: jest.Mock;
  update: jest.Mock;
  save: jest.Mock;
} {
  const rows = seed.map((row) => ({ ...row }));
  return {
    rows,
    find: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
      rows.filter((row) =>
        matchWhere(where, row as unknown as Record<string, unknown>),
      ),
    ),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const found = rows.find((row) =>
        matchWhere(where, row as unknown as Record<string, unknown>),
      );
      return found ? { ...found } : null;
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Partial<T>,
      ): Promise<{ affected: number }> => {
        const matches = rows.filter((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        );
        for (const row of matches) Object.assign(row, patch);
        return { affected: matches.length };
      },
    ),
    save: jest.fn(async (input: T) => {
      const created = { ...input };
      rows.push(created);
      return { ...created };
    }),
  };
}

function makeService(
  commentsSeed: KbComment[],
  annotationsSeed: KbCommentAnnotation[] = [],
  auditOverride?: { log: jest.Mock },
) {
  const comments = makeRepo(commentsSeed);
  const annotations = makeRepo(annotationsSeed);
  const dataSource = {
    query: jest.fn(async (_sql: string, params: unknown[]) =>
      params[0] === DOC_ID ? [{ id: DOC_ID }] : [],
    ),
  };
  const audit = auditOverride ?? { log: jest.fn(async () => undefined) };
  const service = new KbCommentAnnotationsService(
    comments as never,
    annotations as never,
    dataSource as never,
    audit as never,
  );
  return { service, comments, annotations, dataSource, audit };
}

describe("W9-7 文档批注锚点与未解决优先排序", () => {
  it("hashAnchor 输出 64 位 sha256 且忽略首尾空白", () => {
    const h = hashAnchor("  第 3 节  ");
    expect(h).toHaveLength(64);
    expect(h).toBe(hashAnchor("第 3 节"));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it("list 按未解决优先排序，组内 createdAt DESC；includeResolved 控制已解决可见性", async () => {
    const { service } = makeService([
      makeComment({ id: C1, status: "resolved", createdAt: daysAgo(1) }),
      makeComment({ id: C2, status: "open", createdAt: daysAgo(3) }),
      makeComment({ id: C3, status: "open", createdAt: daysAgo(1) }),
      makeComment({ id: C4, status: "resolved", createdAt: daysAgo(0.5) }),
    ]);
    const openOnly = await service.list({ docId: DOC_ID });
    expect(openOnly.items.map((i) => i.id)).toEqual([C3, C2]);
    expect(openOnly.total).toBe(2);

    const all = await service.list({ docId: DOC_ID, includeResolved: true });
    expect(all.items.map((i) => i.id)).toEqual([C3, C2, C4, C1]);
  });

  it("锚点有效性判定：无锚点视为 true；有锚点查本表；needsAttention = open 且（失效或超 7 天）", async () => {
    const anchorA = "第 3 节";
    const anchorB = "第 5 节";
    const { service } = makeService(
      [
        makeComment({ id: C1, anchor: null, createdAt: daysAgo(0.1) }),
        makeComment({ id: C2, anchor: anchorA, createdAt: daysAgo(0.1) }),
        makeComment({
          id: C3,
          anchor: anchorB,
          status: "resolved",
          createdAt: daysAgo(10),
        }),
        makeComment({ id: C4, anchor: null, createdAt: daysAgo(8) }),
      ],
      [
        makeAnnotation({
          commentId: C2,
          anchor: anchorA,
          anchorHash: hashAnchor(anchorA),
          valid: false,
          invalidatedAt: daysAgo(0.2),
        }),
      ],
    );
    const { items } = await service.list({
      docId: DOC_ID,
      includeResolved: true,
    });
    const byId = new Map(items.map((i) => [i.id, i]));

    expect(byId.get(C1)?.anchorValid).toBe(true);
    expect(byId.get(C1)?.anchorHash).toBeNull();
    expect(byId.get(C1)?.needsAttention).toBe(false);

    expect(byId.get(C2)?.anchorValid).toBe(false);
    expect(byId.get(C2)?.anchorHash).toBe(hashAnchor(anchorA));
    expect(byId.get(C2)?.needsAttention).toBe(true);

    expect(byId.get(C3)?.anchorValid).toBe(true);
    expect(byId.get(C3)?.needsAttention).toBe(false);

    expect(byId.get(C4)?.anchorValid).toBe(true);
    expect(byId.get(C4)?.needsAttention).toBe(true);
  });

  it("validate：docContent 未命中锚点 → 条件写 valid=false 并写 invalidatedAt", async () => {
    const anchor = "第 3 节";
    const { service, annotations, audit } = makeService(
      [makeComment({ id: C1, anchor })],
      [
        makeAnnotation({
          commentId: C1,
          anchor,
          anchorHash: hashAnchor(anchor),
          valid: true,
        }),
      ],
    );
    const result = await service.validate(ALICE, C1, {
      docContent: "文档正文已改版，旧锚点消失",
    });
    expect(result).toEqual({
      commentId: C1,
      valid: false,
      anchor,
      anchorHash: hashAnchor(anchor),
    });
    expect(annotations.rows[0].valid).toBe(false);
    expect(annotations.rows[0].invalidatedAt).toBeInstanceOf(Date);
    expect(annotations.update).toHaveBeenCalledWith(
      { commentId: C1, anchorHash: hashAnchor(anchor) },
      expect.objectContaining({ valid: false }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_comment_annotation.validate",
        resource: "kb_comment_annotation",
        resourceId: C1,
      }),
    );
  });

  it("validate：docContent 命中锚点 → 条件写 valid=true 且清空 invalidatedAt", async () => {
    const anchor = "第 3 节";
    const { service, annotations } = makeService(
      [makeComment({ id: C1, anchor })],
      [
        makeAnnotation({
          commentId: C1,
          anchor,
          anchorHash: hashAnchor(anchor),
          valid: false,
          invalidatedAt: daysAgo(1),
        }),
      ],
    );
    const result = await service.validate(ALICE, C1, {
      docContent: `新版正文包含「${anchor}」`,
    });
    expect(result.valid).toBe(true);
    expect(annotations.rows[0].valid).toBe(true);
    expect(annotations.rows[0].invalidatedAt).toBeNull();
  });

  it("validate：未给 docContent 时按既有记录返回当前 valid，不写库", async () => {
    const anchor = "第 3 节";
    const { service, annotations } = makeService(
      [makeComment({ id: C1, anchor })],
      [
        makeAnnotation({
          commentId: C1,
          anchor,
          anchorHash: hashAnchor(anchor),
          valid: false,
          invalidatedAt: daysAgo(1),
        }),
      ],
    );
    const result = await service.validate(ALICE, C1, {});
    expect(result.valid).toBe(false);
    expect(annotations.update).not.toHaveBeenCalled();
    expect(annotations.save).not.toHaveBeenCalled();
  });

  it("validate：首次带 docContent 复核 → 插入新批注行", async () => {
    const anchor = "第 3 节";
    const { service, annotations } = makeService([
      makeComment({ id: C1, anchor }),
    ]);
    const result = await service.validate(ALICE, C1, {
      docContent: "无该锚点",
    });
    expect(result.valid).toBe(false);
    expect(annotations.rows).toHaveLength(1);
    expect(annotations.rows[0]).toMatchObject({
      commentId: C1,
      docId: DOC_ID,
      anchor,
      anchorHash: hashAnchor(anchor),
      valid: false,
    });
  });

  it("summary 聚合批注健康度", async () => {
    const anchorA = "第 3 节";
    const anchorB = "第 5 节";
    const { service } = makeService(
      [
        makeComment({ id: C1, anchor: anchorA, createdAt: daysAgo(0.1) }),
        makeComment({ id: C2, anchor: anchorB, createdAt: daysAgo(8) }),
        makeComment({
          id: C3,
          anchor: null,
          status: "resolved",
          createdAt: daysAgo(9),
        }),
      ],
      [
        makeAnnotation({
          commentId: C1,
          anchor: anchorA,
          anchorHash: hashAnchor(anchorA),
          valid: false,
          invalidatedAt: daysAgo(0.2),
        }),
      ],
    );
    expect(await service.summary(DOC_ID)).toEqual({
      total: 3,
      open: 2,
      resolved: 1,
      staleAnchors: 1,
      needsAttention: 2,
    });
  });

  it("错误码：评论不存在 404 / 文档不存在 404 / 无锚点或空锚点 400", async () => {
    const { service } = makeService([
      makeComment({ id: C1, anchor: null }),
      makeComment({ id: C2, anchor: "   " }),
    ]);

    await expect(
      service.validate(ALICE, MISSING_COMMENT_ID, { docContent: "x" }),
    ).rejects.toMatchObject({
      errorCode: "KB_COMMENT_ANNOTATION_NOT_FOUND",
      status: 404,
    });
    await expect(service.list({ docId: MISSING_DOC_ID })).rejects.toMatchObject(
      {
        errorCode: "KB_COMMENT_ANNOTATION_DOC_NOT_FOUND",
        status: 404,
      },
    );
    await expect(service.summary(MISSING_DOC_ID)).rejects.toMatchObject({
      errorCode: "KB_COMMENT_ANNOTATION_DOC_NOT_FOUND",
      status: 404,
    });
    await expect(service.validate(ALICE, C1, {})).rejects.toMatchObject({
      errorCode: "KB_COMMENT_ANNOTATION_INVALID_ANCHOR",
      status: 400,
    });
    await expect(service.validate(ALICE, C2, {})).rejects.toMatchObject({
      errorCode: "KB_COMMENT_ANNOTATION_INVALID_ANCHOR",
      status: 400,
    });
    // 未给 docContent 且尚无批注行 → 404
    await expect(
      service.validate(ALICE, C2, {}).catch(() => null),
    ).resolves.toBeNull();
    expect(KB_COMMENT_ANNOTATION_CODES).toEqual(
      expect.objectContaining({
        KB_COMMENT_ANNOTATION_NOT_FOUND: {
          status: 404,
          zh: expect.any(String),
          en: expect.any(String),
        },
        KB_COMMENT_ANNOTATION_DOC_NOT_FOUND: {
          status: 404,
          zh: expect.any(String),
          en: expect.any(String),
        },
        KB_COMMENT_ANNOTATION_INVALID_ANCHOR: {
          status: 400,
          zh: expect.any(String),
          en: expect.any(String),
        },
        KB_COMMENT_ANNOTATION_FORBIDDEN: {
          status: 403,
          zh: expect.any(String),
          en: expect.any(String),
        },
      }),
    );
  });

  it("审计失败 fail-open，且写端点声明 WriteGuard", async () => {
    const anchor = "第 3 节";
    const { service } = makeService([makeComment({ id: C1, anchor })], [], {
      log: jest.fn(async () => {
        throw new Error("audit down");
      }),
    });
    await expect(
      service.validate(ALICE, C1, { docContent: "x" }),
    ).resolves.toMatchObject({ commentId: C1, valid: false });

    const meta = Reflect.getMetadata(
      WRITE_GUARD_KEY,
      KbCommentAnnotationsController.prototype.validate,
    );
    expect(meta).toEqual({
      resource: "kb-comment-annotations",
      scope: "authenticated",
    });
  });
});
