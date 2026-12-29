import { randomUUID } from "node:crypto";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDeliveryService } from "../employee-delivery.service";

/**
 * Wave 64 · 交付回执降级与幂等重放（S2）。
 *
 * 覆盖：群回执失败不再假成功（notice_status=failed + 原因）、成功置 sent、
 * 失败可重放且重放幂等（同一 delivery 只产生 1 条群消息）、非属主 404、
 * 无群通道来源拒绝重放、自动回推失败只落库不外抛。
 */

const EMP1 = "11111111-1111-4111-8111-111111111111";
const EMP2 = "22222222-2222-4222-8222-222222222222";
const DELEGATION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MESSAGE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const WORK_ITEM_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const CHARLIE: AuthUser = {
  id: 4,
  username: "charlie",
  email: "charlie@x",
  role: UserRole.USER,
  isActive: true,
};

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown> | undefined,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    const maybe = value as { type?: string; value?: unknown };
    if (
      maybe &&
      typeof maybe === "object" &&
      maybe.type === "in" &&
      Array.isArray(maybe.value)
    ) {
      return maybe.value.includes(row[key]);
    }
    if (maybe && typeof maybe === "object" && maybe.type === "isNull") {
      return row[key] === null || row[key] === undefined;
    }
    return row[key] === value;
  });
}

function makeRepo<T extends Record<string, any>>(seed: T[] = []) {
  const rows: T[] = seed.map((r) => ({ ...r }));
  const repo: any = {
    rows,
    find: jest.fn(async ({ where }: any = {}) =>
      rows.filter((r) => matchesWhere(r, where)).map((r) => ({ ...r })),
    ),
    findOne: jest.fn(async ({ where }: any = {}) => {
      const found = rows.find((r) => matchesWhere(r, where));
      return found ? { ...found } : null;
    }),
    insert: jest.fn(async (entity: any) => {
      rows.push({ ...entity });
      return { identifiers: [{ id: entity.id }] };
    }),
    update: jest.fn(async (criteria: any, patch: any) => {
      const matched = rows.filter((r) => matchesWhere(r, criteria));
      for (const r of matched) Object.assign(r, patch);
      return { affected: matched.length };
    }),
    save: jest.fn(async (entity: any) => {
      const now = new Date();
      if (!entity.id) entity.id = randomUUID();
      if (!entity.createdAt) entity.createdAt = now;
      if (!entity.updatedAt) entity.updatedAt = now;
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) rows[idx] = { ...entity };
      else rows.push({ ...entity });
      return { ...entity };
    }),
  };
  return repo;
}

function delegationRow(
  overrides: Record<string, unknown> = {},
): Record<string, any> {
  return {
    id: DELEGATION_ID,
    fromEmployeeId: EMP1,
    toEmployeeId: EMP2,
    fromUserId: 2,
    title: "发布检查",
    handoffNote: "handoff",
    expectedOutcome: "交付清单",
    status: "completed",
    workItemId: WORK_ITEM_ID,
    deliverableIds: ["dist/a.zip", "dist/b.zip"],
    structuredContext: null,
    version: 3,
    ...overrides,
  };
}

function setup(options?: {
  delegations?: Record<string, any>[];
  grants?: Record<string, any>[];
  groupChat?: { postSystemNotice: jest.Mock } | null;
  audit?: { log: jest.Mock } | null;
  replies?: Record<string, any>[];
}) {
  const replies = makeRepo<any>(options?.replies ?? []);
  const delegations = makeRepo<any>(options?.delegations ?? [delegationRow()]);
  const grants = makeRepo<any>(options?.grants ?? []);
  const groupChat =
    options?.groupChat === undefined
      ? { postSystemNotice: jest.fn(async () => ({ id: MESSAGE_ID })) }
      : options.groupChat;
  const audit =
    options?.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : options.audit;
  const service = new EmployeeDeliveryService(
    replies,
    delegations,
    grants,
    groupChat as any,
    audit as any,
  );
  return { service, replies, delegations, grants, groupChat, audit };
}

const CHAT_DTO = {
  delegationId: DELEGATION_ID,
  sourceKind: "chat_group" as const,
  sourceRef: GROUP_ID,
  sourceMemberKey: "user:2",
};

describe("EmployeeDeliveryService notice degrade + replay (Wave 64)", () => {
  it("records failed (never sent) when the group notice throws", async () => {
    const groupChat = {
      postSystemNotice: jest.fn(async () => {
        throw new Error("group chat down");
      }),
    };
    const { service, replies } = setup({ groupChat });

    const res = await service.create(ALICE, CHAT_DTO);

    expect(res.messageId).toBeNull();
    expect(res.reply.noticeStatus).toBe("failed");
    expect(res.reply.noticeError).toContain("group chat down");
    expect(res.reply.replyMessageId).toBeNull();
    expect(replies.rows).toHaveLength(1);
    expect(replies.rows[0].noticeStatus).toBe("failed");
    expect(replies.rows[0].noticeStatus).not.toBe("sent");
    expect(replies.rows[0].noticeAttemptedAt).toBeInstanceOf(Date);
  });

  it("marks sent and backfills the message id on the happy path", async () => {
    const { service, replies } = setup();

    const res = await service.create(ALICE, CHAT_DTO);

    expect(res.messageId).toBe(MESSAGE_ID);
    expect(res.reply.noticeStatus).toBe("sent");
    expect(res.reply.noticeError).toBeNull();
    expect(res.reply.replyMessageId).toBe(MESSAGE_ID);
    expect(replies.rows[0].noticeStatus).toBe("sent");
  });

  it("replays a failed notice once and never posts a second message", async () => {
    const post = jest
      .fn()
      .mockRejectedValueOnce(new Error("temporary outage"))
      .mockResolvedValue({ id: MESSAGE_ID });
    const { service, replies } = setup({
      groupChat: { postSystemNotice: post },
    });

    const created = await service.create(ALICE, CHAT_DTO);
    expect(created.reply.noticeStatus).toBe("failed");

    const first = await service.replayNotice(ALICE, created.reply.id);
    expect(first.duplicated).toBe(false);
    expect(first.messageId).toBe(MESSAGE_ID);
    expect(first.reply.noticeStatus).toBe("sent");

    const second = await service.replayNotice(ALICE, created.reply.id);
    expect(second.duplicated).toBe(true);
    expect(second.messageId).toBe(MESSAGE_ID);

    // create 1 次（失败）+ 第一次重放 1 次 = 2；第二次重放不再发。
    expect(post).toHaveBeenCalledTimes(2);
    expect(replies.rows).toHaveLength(1);
  });

  it("keeps the row failed when the replay attempt fails again", async () => {
    const post = jest.fn(async () => {
      throw new Error("still down");
    });
    const { service } = setup({ groupChat: { postSystemNotice: post } });
    const created = await service.create(ALICE, CHAT_DTO);

    const replay = await service.replayNotice(ALICE, created.reply.id);
    expect(replay.duplicated).toBe(false);
    expect(replay.reply.noticeStatus).toBe("failed");
    expect(replay.reply.noticeError).toContain("still down");
  });

  it("hides deliveries the caller cannot see behind a 404-shaped error", async () => {
    const { service } = setup();
    const created = await service.create(ALICE, CHAT_DTO);

    await expect(
      service.replayNotice(CHARLIE, created.reply.id),
    ).rejects.toMatchObject({ errorCode: "STATUS_NOT_FOUND" });
  });

  it("rejects replay for a source without a group notice channel", async () => {
    const { service } = setup();
    const created = await service.create(ALICE, {
      delegationId: DELEGATION_ID,
      sourceKind: "employee_session",
      sourceRef: "session-123",
    });

    await expect(
      service.replayNotice(ALICE, created.reply.id),
    ).rejects.toMatchObject({ errorCode: "STATUS_CONFLICT" });
  });

  it("auto-reply records a failed notice without throwing (fail-open)", async () => {
    const groupChat = {
      postSystemNotice: jest.fn(async () => {
        throw new Error("group chat down");
      }),
    };
    const { service, replies } = setup({
      groupChat,
      delegations: [
        delegationRow({
          structuredContext: {
            deliverySource: { sourceKind: "chat_group", sourceRef: GROUP_ID },
          },
        }),
      ],
    });

    await expect(
      service.autoReplyForDelegation(DELEGATION_ID),
    ).resolves.toBeUndefined();
    expect(replies.rows).toHaveLength(1);
    expect(replies.rows[0].noticeStatus).toBe("failed");
    expect(replies.rows[0].noticeError).toContain("group chat down");
  });

  it("records a failed notice when the group chat service is absent", async () => {
    const { service } = setup({ groupChat: null });
    const res = await service.create(ALICE, CHAT_DTO);
    expect(res.reply.noticeStatus).toBe("failed");
    expect(res.reply.noticeError).toContain("unavailable");
  });
});
