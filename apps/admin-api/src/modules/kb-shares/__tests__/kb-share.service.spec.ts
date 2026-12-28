/**
 * W16-7 知识库外部分享轻量冒烟（单测/内存替身级）。
 *
 * 只验证状态机与快照/哈希/审计不变量；真 PG 唯一索引与迁移 DDL 不在本层覆盖。
 * 分片未由 lead 接线前，测试内临时把 KB_SHARE_CODES 挂进 ERROR_CATALOG，
 * 使 AppError 在独立 spec 中也能解析 status；接线后 Object.assign 为幂等。
 */
import { createHash } from "node:crypto";

import { HttpException } from "@nestjs/common";

import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";
import { KB_SHARE_CODES } from "../../../common/errors/catalog/kb-share-codes";
import { AppError } from "../../../common/errors/app-error";
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { KbDoc } from "../../knowledge-base/entities/kb-doc.entity";
import { KbShareLink } from "../entities/kb-share-link.entity";
import { KbShareService } from "../kb-share.service";

Object.assign(ERROR_CATALOG, KB_SHARE_CODES);

const DOC_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-25T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const OWNER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const OTHER: AuthUser = { ...OWNER, id: 99, username: "bob" };
const ADMIN: AuthUser = {
  ...OWNER,
  id: 1,
  username: "root",
  role: UserRole.ADMIN,
};

function matches(value: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object" && "type" in expected) {
    const op = expected as { type: string; value?: unknown };
    if (op.type === "isNull") return value === null || value === undefined;
    if (op.type === "not") return !matches(value, op.value);
    if (op.type === "moreThan") {
      return (
        !!value &&
        new Date(value as string).getTime() >
          new Date(op.value as string).getTime()
      );
    }
  }
  return value === expected;
}

function harness(over: { doc?: Partial<KbDoc> | null } = {}) {
  const doc: KbDoc = {
    id: DOC_ID,
    title: "发布手册",
    content: "正文 v1",
    folder: "",
    tags: [],
    visibility: "authenticated",
    sensitivity: null,
    projectId: null,
    aclUserIds: [],
    ownerUserId: OWNER.id,
    version: 1,
    updatedByUserId: null,
    createdAt: NOW,
    updatedAt: NOW,
    reviewedAt: null,
    archivedAt: null,
    ...(over.doc ?? {}),
  };
  const docs = {
    findOne: async () => (over.doc === null ? null : doc),
  };
  const rows: KbShareLink[] = [];
  const links = {
    create: (input: Partial<KbShareLink>) => ({ ...input }) as KbShareLink,
    insert: async (row: KbShareLink) => {
      rows.push({ ...row });
    },
    createQueryBuilder: () => {
      const params: Record<string, unknown> = {};
      const qb = {
        addSelect: () => qb,
        where: (_sql: string, p: Record<string, unknown>) => {
          Object.assign(params, p);
          return qb;
        },
        getOne: async () =>
          rows.find((r) => r.tokenHash === params.tokenHash) ?? null,
      };
      return qb;
    },
    findOne: async ({ where }: { where: Record<string, unknown> }) =>
      rows.find((r) =>
        Object.entries(where).every(([k, v]) =>
          matches(r[k as keyof KbShareLink], v),
        ),
      ) ?? null,
    findAndCount: async ({
      where,
      skip,
      take,
    }: {
      where?: Record<string, unknown>;
      skip?: number;
      take?: number;
    }) => {
      const found = rows.filter((r) =>
        Object.entries(where ?? {}).every(([k, v]) =>
          matches(r[k as keyof KbShareLink], v),
        ),
      );
      return [
        found.slice(skip ?? 0, (skip ?? 0) + (take ?? found.length)),
        found.length,
      ];
    },
    update: async (
      where: Record<string, unknown>,
      patch: Partial<KbShareLink>,
    ) => {
      const predicateWhere = Object.fromEntries(
        Object.entries(where).filter(([k]) => k !== "id"),
      );
      const idx = rows.findIndex(
        (r) =>
          r.id === where.id &&
          Object.entries(predicateWhere).every(([k, v]) =>
            matches(r[k as keyof KbShareLink], v),
          ),
      );
      if (idx < 0) return { affected: 0 };
      rows[idx] = { ...rows[idx], ...patch };
      return { affected: 1 };
    },
    delete: async ({ id }: { id: string }) => {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx < 0) return { affected: 0 };
      rows.splice(idx, 1);
      return { affected: 1 };
    },
  };
  const auditLogs: Array<Record<string, unknown>> = [];
  const audit = {
    log: async (payload: Record<string, unknown>) => {
      auditLogs.push(payload);
    },
  };
  const service = new KbShareService(
    links as never,
    docs as never,
    audit as never,
  );
  return { service, rows, auditLogs, doc };
}

async function expectCode(
  promise: Promise<unknown>,
  code: string,
  status: number,
) {
  try {
    await promise;
    throw new Error(`expected AppError ${code}`);
  } catch (err) {
    expect(err).toBeInstanceOf(HttpException);
    expect((err as AppError).getStatus()).toBe(status);
    expect((err as AppError & { errorCode: string }).errorCode).toBe(
      code as ErrorCode,
    );
  }
}

describe("KbShareService · 不可变快照与过期/撤销状态机", () => {
  it("创建：复制快照、只存 token 哈希、一次性返回完整 URL；公开读命中快照且审计只记 linkId", async () => {
    const h = harness();
    const created = await h.service.create(
      OWNER,
      DOC_ID,
      7,
      "https://acf.example",
    );
    expect(created.link.titleSnapshot).toBe("发布手册");
    expect(created.link.status).toBe("active");
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);
    expect(created.url).toBe(
      `https://acf.example/api/kb-shares/public/${created.token}`,
    );
    expect(h.rows[0].tokenHash).toBe(
      createHash("sha256").update(created.token, "utf8").digest("hex"),
    );

    // 源文档事后修改不得影响快照
    h.doc.title = "发布手册 v2";
    h.doc.content = "正文 v2";
    const read = await h.service.publicRead(created.token);
    expect(read).toMatchObject({ title: "发布手册", content: "正文 v1" });
    expect(h.auditLogs.map((l) => l.action)).toEqual([
      "kb_share.create",
      "kb_share.public_read",
    ]);
    expect(h.auditLogs[1].detail).toEqual({ linkId: created.link.id });
    expect(h.auditLogs[1].userId).toBeUndefined();
  });

  it("撤销/恢复/过期：统一 410 KB_SHARE_UNAVAILABLE，仅未过期可恢复", async () => {
    const h = harness();
    const created = await h.service.create(OWNER, DOC_ID, 7);
    await h.service.revoke(ADMIN, created.link.id);
    await expectCode(
      h.service.publicRead(created.token),
      "KB_SHARE_UNAVAILABLE",
      410,
    );

    const restored = await h.service.restore(ADMIN, created.link.id);
    expect(restored.status).toBe("active");
    expect(await h.service.publicRead(created.token)).toMatchObject({
      title: "发布手册",
    });

    h.rows[0].expiresAt = new Date(NOW.getTime() - DAY_MS);
    await expectCode(
      h.service.publicRead(created.token),
      "KB_SHARE_UNAVAILABLE",
      410,
    );
    await expectCode(
      h.service.updateTtl(OWNER, created.link.id, 7),
      "KB_SHARE_UNAVAILABLE",
      410,
    );
    await expectCode(
      h.service.restore(OWNER, created.link.id),
      "KB_SHARE_UNAVAILABLE",
      410,
    );
    await expectCode(
      h.service.publicRead("bad-token"),
      "KB_SHARE_NOT_FOUND",
      404,
    );
  });

  it("机密级文档禁止外部分享：403 + reason 明确，且不落分享行（不是建完再撤销）", async () => {
    const h = harness({ doc: { sensitivity: "confidential" } });

    let caught: unknown;
    try {
      await h.service.create(OWNER, DOC_ID, 7, "https://acf.example");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(HttpException);
    const appError = caught as AppError & { params: Record<string, unknown> };
    expect(appError.getStatus()).toBe(403);
    expect(appError.errorCode).toBe("KB_SHARE_FORBIDDEN");
    // 「为什么被拒」必须可判定：不是一句泛化 403。
    expect(appError.params).toMatchObject({
      reason: "KB_DOC_CONFIDENTIAL",
      docId: DOC_ID,
    });
    // 副作用层证据：零分享行、零审计（等价于「没发生」）。
    expect(h.rows).toHaveLength(0);
    expect(h.auditLogs).toHaveLength(0);

    // 反证：public / internal / 未标注（NULL）不受影响，照旧可分享。
    for (const sensitivity of ["public", "internal", null] as const) {
      const ok = harness({ doc: { sensitivity } });
      const created = await ok.service.create(OWNER, DOC_ID, 7);
      expect(created.link.status).toBe("active");
      expect(ok.rows).toHaveLength(1);
    }
  });

  it("TTL/归属/删除：总寿命封顶 90 天，非属主 403，列表仅本人，删除需属主", async () => {
    const h = harness();
    const created = await h.service.create(OWNER, DOC_ID, 7);
    await expectCode(
      h.service.create(OTHER, DOC_ID),
      "KB_SHARE_FORBIDDEN",
      403,
    );
    await expectCode(
      h.service.updateTtl(OTHER, created.link.id, 10),
      "KB_SHARE_FORBIDDEN",
      403,
    );
    await expectCode(
      h.service.create(OWNER, DOC_ID, 91),
      "KB_SHARE_INVALID_TTL",
      400,
    );

    // 把创建时间前移 80 天，patch ttl=30 时应被 createdAt+90d 封顶
    h.rows[0].createdAt = new Date(NOW.getTime() - 80 * DAY_MS);
    const updated = await h.service.updateTtl(OWNER, created.link.id, 30);
    expect(updated.expiresAt.getTime()).toBe(
      h.rows[0].createdAt.getTime() + 90 * DAY_MS,
    );

    expect((await h.service.list(OWNER, { page: 1, pageSize: 20 })).total).toBe(
      1,
    );
    expect((await h.service.list(OTHER, { page: 1, pageSize: 20 })).total).toBe(
      0,
    );
    expect((await h.service.list(ADMIN, { page: 1, pageSize: 20 })).total).toBe(
      1,
    );

    await expectCode(
      h.service.remove(OTHER, created.link.id),
      "KB_SHARE_FORBIDDEN",
      403,
    );
    await h.service.remove(OWNER, created.link.id);
    expect(h.rows).toHaveLength(0);
    expect(h.auditLogs.some((l) => l.action === "kb_share.delete")).toBe(true);
  });
});
