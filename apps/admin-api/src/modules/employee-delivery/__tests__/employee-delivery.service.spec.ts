import { randomUUID } from "node:crypto";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDeliveryService } from "../employee-delivery.service";

/**
 * Wave 63 · 交付回推服务单测（内存替身，不接真 PG / Nest）。
 *
 * 覆盖：人工回推（chat_group 写群 system 消息 + 回填 messageId）、幂等去重、
 * 委派未完成 409、不可见 404、employee_session 不写群消息、自动回推（有/无
 * deliverySource、幂等、fail-open）、列表可见性过滤。
 */

const EMP1 = "11111111-1111-4111-8111-111111111111";
const EMP2 = "22222222-2222-4222-8222-222222222222";
const DELEGATION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_DELEGATION_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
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
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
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
    find: jest.fn(async ({ where, order, take }: any = {}) => {
      let out = rows.filter((r) => matchesWhere(r, where));
      if (order) {
        const keys = Object.keys(order);
        out = [...out].sort((a, b) => {
          for (const key of keys) {
            const dir = order[key] === "DESC" ? -1 : 1;
            const av = a[key] instanceof Date ? a[key].getTime() : a[key];
            const bv = b[key] instanceof Date ? b[key].getTime() : b[key];
            if (av === bv) continue;
            return av < bv ? -dir : dir;
          }
          return 0;
        });
      }
      if (typeof take === "number") out = out.slice(0, take);
      return out.map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async ({ where }: any = {}) => {
      const found = rows.find((r) => matchesWhere(r, where));
      return found ? { ...found } : null;
    }),
    create: jest.fn((input: any) => ({ ...input })),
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

describe("EmployeeDeliveryService (Wave 63)", () => {
  it("creates a chat_group delivery reply, posts a system notice and backfills replyMessageId", async () => {
    const { service, replies, groupChat, audit } = setup();
    const res = await service.create(ALICE, {
      delegationId: DELEGATION_ID,
      sourceKind: "chat_group",
      sourceRef: GROUP_ID,
      sourceMemberKey: "user:2",
      summary: "已全部完成",
    });
    expect(res.duplicated).toBe(false);
    expect(res.messageId).toBe(MESSAGE_ID);
    expect(res.reply).toMatchObject({
      delegationId: DELEGATION_ID,
      workItemId: WORK_ITEM_ID,
      sourceKind: "chat_group",
      sourceRef: GROUP_ID,
      sourceMemberKey: "user:2",
      requestedByUserId: 2,
      replyMessageId: MESSAGE_ID,
      deliveryStatus: "delivered",
      title: "发布检查",
      summary: "已全部完成",
      deliverableIds: ["dist/a.zip", "dist/b.zip"],
    });
    expect(replies.rows).toHaveLength(1);
    expect(groupChat!.postSystemNotice).toHaveBeenCalledTimes(1);
    const [groupId, input] = groupChat!.postSystemNotice.mock.calls[0];
    expect(groupId).toBe(GROUP_ID);
    expect(input.mentionedMemberKeys).toEqual(["user:2"]);
    expect(input.content).toContain("发布检查");
    expect(input.content).toContain("已全部完成");
    expect(input.content).toContain("产物 2 件");
    expect(audit!.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee_delivery.reply",
        resource: "employee_delivery",
        result: "success",
      }),
    );
  });

  it("returns duplicated=true without a second group message on repeat", async () => {
    const { service, replies, groupChat } = setup();
    const dto = {
      delegationId: DELEGATION_ID,
      sourceKind: "chat_group" as const,
      sourceRef: GROUP_ID,
      sourceMemberKey: "user:2",
    };
    const first = await service.create(ALICE, dto);
    const second = await service.create(ALICE, dto);
    expect(first.duplicated).toBe(false);
    expect(second.duplicated).toBe(true);
    expect(second.messageId).toBe(MESSAGE_ID);
    expect(second.reply.id).toBe(first.reply.id);
    expect(replies.rows).toHaveLength(1);
    expect(groupChat!.postSystemNotice).toHaveBeenCalledTimes(1);
  });

  it("rejects a delegation that is not completed yet", async () => {
    const { service, groupChat } = setup({
      delegations: [delegationRow({ status: "accepted" })],
    });
    await expect(
      service.create(ALICE, {
        delegationId: DELEGATION_ID,
        sourceKind: "chat_group",
        sourceRef: GROUP_ID,
      }),
    ).rejects.toMatchObject({ errorCode: "DELEGATION_INVALID_STATE" });
    expect(groupChat!.postSystemNotice).not.toHaveBeenCalled();
  });

  it("hides delegations the caller cannot see (404-shaped)", async () => {
    const { service, groupChat } = setup();
    await expect(
      service.create(CHARLIE, {
        delegationId: DELEGATION_ID,
        sourceKind: "chat_group",
        sourceRef: GROUP_ID,
      }),
    ).rejects.toMatchObject({ errorCode: "DELEGATION_NOT_FOUND" });
    expect(groupChat!.postSystemNotice).not.toHaveBeenCalled();
  });

  it("rejects a non-uuid chat_group sourceRef before touching the group", async () => {
    const { service, groupChat } = setup();
    await expect(
      service.create(ALICE, {
        delegationId: DELEGATION_ID,
        sourceKind: "chat_group",
        sourceRef: "not-a-uuid",
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
    expect(groupChat!.postSystemNotice).not.toHaveBeenCalled();
  });

  it("records employee_session replies without posting a group notice", async () => {
    const { service, groupChat } = setup();
    const res = await service.create(ALICE, {
      delegationId: DELEGATION_ID,
      sourceKind: "employee_session",
      sourceRef: "session-123",
    });
    expect(res.duplicated).toBe(false);
    expect(res.messageId).toBeNull();
    expect(res.reply.replyMessageId).toBeNull();
    expect(groupChat!.postSystemNotice).not.toHaveBeenCalled();
  });

  it("auto-replies once from structuredContext.deliverySource on completion", async () => {
    const { service, replies, groupChat, audit } = setup({
      delegations: [
        delegationRow({
          structuredContext: {
            deliverySource: {
              sourceKind: "chat_group",
              sourceRef: GROUP_ID,
              sourceMemberKey: "user:2",
              sourceMessageId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
            },
          },
        }),
      ],
    });
    await service.autoReplyForDelegation(DELEGATION_ID);
    expect(replies.rows).toHaveLength(1);
    expect(replies.rows[0]).toMatchObject({
      delegationId: DELEGATION_ID,
      sourceKind: "chat_group",
      sourceRef: GROUP_ID,
      sourceMemberKey: "user:2",
      requestedByUserId: null,
      replyMessageId: MESSAGE_ID,
      summary: "交付清单",
    });
    expect(groupChat!.postSystemNotice).toHaveBeenCalledTimes(1);
    expect(audit!.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee_delivery.reply",
        detail: expect.objectContaining({ auto: true }),
      }),
    );
    await service.autoReplyForDelegation(DELEGATION_ID);
    expect(replies.rows).toHaveLength(1);
    expect(groupChat!.postSystemNotice).toHaveBeenCalledTimes(1);
  });

  it("auto-reply is a silent no-op when deliverySource is missing or malformed", async () => {
    const { service, replies, groupChat } = setup({
      delegations: [
        delegationRow({
          structuredContext: {
            deliverySource: { sourceKind: "bogus", sourceRef: "x" },
          },
        }),
      ],
    });
    await service.autoReplyForDelegation(DELEGATION_ID);
    expect(replies.rows).toHaveLength(0);
    expect(groupChat!.postSystemNotice).not.toHaveBeenCalled();
  });

  it("auto-reply stays fail-open when the group notice throws", async () => {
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
    expect(replies.rows[0].replyMessageId).toBeNull();
  });

  it("lists only replies of delegations visible to the caller", async () => {
    const { service } = setup({
      delegations: [
        delegationRow(),
        delegationRow({
          id: OTHER_DELEGATION_ID,
          fromUserId: 9,
          fromEmployeeId: "99999999-9999-4999-8999-999999999999",
          toEmployeeId: "88888888-8888-4888-8888-888888888888",
        }),
      ],
      replies: [
        {
          id: "11111111-aaaa-4aaa-8aaa-111111111111",
          delegationId: DELEGATION_ID,
          workItemId: null,
          sourceKind: "chat_group",
          sourceRef: GROUP_ID,
          sourceMemberKey: null,
          requestedByUserId: 2,
          replyMessageId: null,
          deliveryStatus: "delivered",
          title: "A",
          summary: null,
          deliverableIds: [],
          createdAt: new Date("2026-12-29T10:00:00Z"),
          updatedAt: new Date("2026-12-29T10:00:00Z"),
        },
        {
          id: "22222222-aaaa-4aaa-8aaa-222222222222",
          delegationId: OTHER_DELEGATION_ID,
          workItemId: null,
          sourceKind: "chat_group",
          sourceRef: GROUP_ID,
          sourceMemberKey: null,
          requestedByUserId: 9,
          replyMessageId: null,
          deliveryStatus: "delivered",
          title: "B",
          summary: null,
          deliverableIds: [],
          createdAt: new Date("2026-12-29T11:00:00Z"),
          updatedAt: new Date("2026-12-29T11:00:00Z"),
        },
      ],
    });
    const aliceList = await service.list(ALICE, {} as any);
    expect(aliceList.items.map((i) => i.title)).toEqual(["A"]);
    const adminList = await service.list(ADMIN, {} as any);
    expect(adminList.items.map((i) => i.title)).toEqual(["B", "A"]);
    const filtered = await service.list(ADMIN, {
      delegationId: OTHER_DELEGATION_ID,
    } as any);
    expect(filtered.items.map((i) => i.title)).toEqual(["B"]);
  });

  it("grants visibility to users holding an active grant on either employee", async () => {
    const { service, groupChat } = setup({
      grants: [
        {
          id: "g1",
          userId: 4,
          employeeId: EMP2,
          principalKind: "user",
          status: "active",
          expiryAt: null,
        },
      ],
    });
    const res = await service.create(CHARLIE, {
      delegationId: DELEGATION_ID,
      sourceKind: "chat_group",
      sourceRef: GROUP_ID,
    });
    expect(res.duplicated).toBe(false);
    expect(groupChat!.postSystemNotice).toHaveBeenCalledTimes(1);
  });
});
