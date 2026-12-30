import { randomUUID } from "node:crypto";

import type {
  AuthUser,
  RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { Employee } from "../../employee/entities/employee.entity";
import { GroupChatService } from "../group-chat.service";

/**
 * Wave 62 群聊 MVP 服务单测（内存替身，不接真 PG / Nest）。
 *
 * 覆盖：建群/成员校验、可见性列表、消息发送 + 唤醒 + 员工回帖（离线兜底 / AI）、
 * notice 不唤醒、预览==唤醒、读游标单调、成员档位更新、转待受理委派、归档只读。
 */

const EMP1 = "11111111-1111-4111-8111-111111111111";
const EMP2 = "22222222-2222-4222-8222-222222222222";
const EMP_ARCHIVED = "33333333-3333-4333-8333-333333333333";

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
  return Object.entries(where).every(
    ([key, value]) => value === undefined || row[key] === value,
  );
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
    save: jest.fn(async (entity: any) => {
      const now = new Date();
      if (!entity.id) entity.id = randomUUID();
      if (!entity.createdAt) entity.createdAt = now;
      if (!entity.updatedAt) entity.updatedAt = now;
      if (!entity.joinedAt) entity.joinedAt = now;
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) rows[idx] = { ...entity };
      else rows.push({ ...entity });
      return { ...entity };
    }),
  };
  return repo;
}

function setup(options?: {
  ai?: { chatMultimodal: jest.Mock } | null;
  audit?: { log: jest.Mock } | null;
}) {
  const users = makeRepo([
    { id: 1, username: "admin" },
    { id: 2, username: "alice" },
    { id: 3, username: "bob" },
    { id: 4, username: "charlie" },
  ]);
  const employees = makeRepo<Partial<Employee> & Record<string, any>>([
    { id: EMP1, name: "SRE", title: "SRE", status: "published" },
    { id: EMP2, name: "QA", title: null, status: "published" },
    { id: EMP_ARCHIVED, name: "Old", title: null, status: "archived" },
  ]);
  const groups = makeRepo<any>();
  const members = makeRepo<any>();
  const messages = makeRepo<any>();
  const audit =
    options?.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : options.audit;
  const ai = options?.ai === undefined ? null : options.ai;
  const delegations = {
    propose: jest.fn(async (dto: any, _user?: any, _options?: any) => ({
      id: "99999999-9999-4999-8999-999999999999",
      status: "pending",
      ...dto,
    })),
  };
  const service = new GroupChatService(
    groups,
    members,
    messages,
    employees as any,
    users as any,
    audit as any,
    ai as any,
    delegations as any,
  );
  return {
    service,
    groups,
    members,
    messages,
    employees,
    users,
    audit,
    ai,
    delegations,
  };
}

async function createGroupWith(
  service: GroupChatService,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const detail = await service.createGroup(ALICE, {
    name: "Release War Room",
    description: "release coordination",
    memberUserIds: [3],
    memberEmployeeIds: [EMP1],
    ...extra,
  } as any);
  return detail.id;
}

describe("GroupChatService (Wave 62)", () => {
  it("creates a group with creator + human/employee members and audits once", async () => {
    const { service, audit } = setup();
    const detail = await service.createGroup(ALICE, {
      name: "  Release  ",
      description: "d",
      memberUserIds: [3],
      memberEmployeeIds: [EMP1],
    });
    expect(detail.name).toBe("Release");
    expect(detail.members).toHaveLength(3);
    const keys = detail.members.map((m) => m.memberKey).sort();
    expect(keys).toEqual(["employee:" + EMP1, "user:2", "user:3"].sort());
    const emp = detail.members.find((m) => m.memberKey === "employee:" + EMP1);
    expect(emp).toMatchObject({
      memberType: "employee",
      displayName: "SRE",
      roleLabel: "SRE",
      listenMode: "active",
      notificationLevel: "all",
      active: true,
    });
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      action: "chat_group.create",
      resource: "chat_group",
      resourceId: detail.id,
    });
  });

  it("rejects archived employees and unknown users at creation", async () => {
    const { service } = setup();
    await expect(
      service.createGroup(ALICE, {
        name: "x",
        memberEmployeeIds: [EMP_ARCHIVED],
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
    await expect(
      service.createGroup(ALICE, { name: "x", memberUserIds: [999] }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
  });

  it("keeps audit fail-open when the audit write throws", async () => {
    const audit = {
      log: jest.fn(async () => {
        throw new Error("audit down");
      }),
    };
    const { service } = setup({ audit });
    const detail = await service.createGroup(ALICE, { name: "audit-down" });
    expect(detail.id).toBeTruthy();
  });

  it("lists only visible groups and hides them from non-members", async () => {
    const { service } = setup();
    await createGroupWith(service);
    expect((await service.listGroups(ALICE)).items).toHaveLength(1);
    expect((await service.listGroups(BOB)).items).toHaveLength(1);
    expect((await service.listGroups(CHARLIE)).items).toHaveLength(0);
    expect((await service.listGroups(ADMIN)).items).toHaveLength(1);
  });

  it("posts a message, wakes the active employee and stores an offline fallback reply", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    const res = await service.postMessage(ALICE, groupId, {
      content: "please check",
    });
    expect(res.message).toMatchObject({
      seq: 1,
      senderType: "human",
      senderKey: "user:2",
      senderLabel: "alice",
      content: "please check",
      mode: "request",
    });
    // 唤醒集 = active 人类成员 bob + active 员工 EMP1（按花名册顺序）
    expect(res.wakeMemberKeys).toEqual(["user:3", "employee:" + EMP1]);
    expect(res.replies).toHaveLength(1);
    expect(res.replies[0]).toMatchObject({
      seq: 2,
      senderType: "employee",
      senderKey: "employee:" + EMP1,
      senderLabel: "SRE",
      replyToMessageId: res.message.id,
    });
    expect(res.replies[0].content).toContain("离线兜底");
  });

  it("uses the AI reply content when the model returns JSON", async () => {
    const ai = {
      chatMultimodal: jest.fn(async () => ({
        content: JSON.stringify({ content: "On it, checking now." }),
      })),
    };
    const { service } = setup({ ai });
    const groupId = await createGroupWith(service);
    const res = await service.postMessage(ALICE, groupId, {
      content: "status?",
    });
    expect(ai.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(res.replies[0].content).toBe("On it, checking now.");
  });

  it("falls back to the deterministic reply when the AI call throws", async () => {
    const ai = {
      chatMultimodal: jest.fn(async () => {
        throw new Error("provider down");
      }),
    };
    const { service } = setup({ ai });
    const groupId = await createGroupWith(service);
    const res = await service.postMessage(ALICE, groupId, {
      content: "status?",
    });
    expect(res.replies[0].content).toContain("离线兜底");
  });

  it("notice mode never wakes anyone and creates no replies", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    const res = await service.postMessage(ALICE, groupId, {
      content: "system notice",
      mode: "notice",
    });
    expect(res.message.mode).toBe("notice");
    expect(res.wakeMemberKeys).toEqual([]);
    expect(res.replies).toEqual([]);
  });

  it("wakes a passive employee only when explicitly mentioned", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    await service.addMember(ALICE, groupId, {
      memberType: "employee",
      memberRef: EMP2,
      listenMode: "passive",
    } as any);
    const plain = await service.postMessage(ALICE, groupId, {
      content: "plain",
    });
    expect(plain.wakeMemberKeys).toEqual(["user:3", "employee:" + EMP1]);
    const mentioned = await service.postMessage(ALICE, groupId, {
      content: "hey QA",
      mentionedMemberKeys: ["employee:" + EMP2],
    });
    expect(mentioned.wakeMemberKeys).toContain("employee:" + EMP2);
    expect(mentioned.replies.map((r) => r.senderKey)).toContain(
      "employee:" + EMP2,
    );
  });

  it("preview recipients equals the actual wake set for the same draft", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    const preview = await service.previewRecipients(ALICE, groupId, {
      mentionedMemberKeys: ["employee:" + EMP1],
      important: true,
    });
    const posted = await service.postMessage(ALICE, groupId, {
      content: "preview check",
      mentionedMemberKeys: ["employee:" + EMP1],
      important: true,
    });
    expect(preview.recipientIds).toEqual(posted.wakeMemberKeys);
  });

  it("preview reports unknown member keys instead of rejecting the draft", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    const preview = await service.previewRecipients(ALICE, groupId, {
      mentionedMemberKeys: ["employee:" + EMP2],
    });
    expect(preview.incomplete).toBe(true);
    expect(preview.unknownMemberKeys).toEqual(["employee:" + EMP2]);
  });

  it("rejects unknown member keys and unknown reply targets", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    await expect(
      service.postMessage(ALICE, groupId, {
        content: "x",
        mentionedMemberKeys: ["employee:" + EMP2],
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
    await expect(
      service.postMessage(ALICE, groupId, {
        content: "x",
        replyToMessageId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
  });

  it("rejects non-member posters and archived groups", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    await expect(
      service.postMessage(CHARLIE, groupId, { content: "hi" }),
    ).rejects.toMatchObject({ errorCode: "STATUS_NOT_FOUND" });
    await service.archiveGroup(ALICE, groupId);
    await expect(
      service.postMessage(ALICE, groupId, { content: "hi" }),
    ).rejects.toMatchObject({ errorCode: "STATUS_CONFLICT" });
  });

  it("hides whisper messages from non-recipients and supports keyword search", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    await service.postMessage(ALICE, groupId, {
      content: "secret whisper",
      whisperToMemberKeys: ["employee:" + EMP1],
    });
    await service.postMessage(ALICE, groupId, { content: "public note" });
    const forAlice = await service.listMessages(ALICE, groupId, {});
    expect(forAlice.items.map((m) => m.content)).toContain("secret whisper");
    const forBob = await service.listMessages(BOB, groupId, {});
    expect(forBob.items.map((m) => m.content)).not.toContain("secret whisper");
    const searched = await service.listMessages(BOB, groupId, { q: "PUBLIC" });
    expect(searched.items.map((m) => m.content)).toEqual(["public note"]);
  });

  it("tracks unread counts and advances the read cursor monotonically", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    await service.postMessage(ALICE, groupId, { content: "hello" });
    const initial = await service.getReadCursor(BOB, groupId);
    expect(initial).toMatchObject({ lastReadSeq: 0, unreadCount: 2 });
    const acked = await service.ackReadCursor(BOB, groupId, { seq: 1 });
    expect(acked).toMatchObject({ lastReadSeq: 1, unreadCount: 1 });
    const regressed = await service.ackReadCursor(BOB, groupId, { seq: 0 });
    expect(regressed.lastReadSeq).toBe(1);
    const done = await service.ackReadCursor(BOB, groupId, { seq: 99 });
    expect(done).toMatchObject({ lastReadSeq: 99, unreadCount: 0 });
  });

  it("updates seat listening settings and soft-removes members", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service);
    const updated = await service.updateMember(
      ALICE,
      groupId,
      "employee:" + EMP1,
      {
        listenMode: "passive",
        notificationLevel: "important",
      },
    );
    expect(updated).toMatchObject({
      memberKey: "employee:" + EMP1,
      listenMode: "passive",
      notificationLevel: "important",
      active: true,
    });
    const removed = await service.removeMember(
      ALICE,
      groupId,
      "employee:" + EMP1,
    );
    expect(removed).toEqual({ ok: true });
    const detail = await service.getGroupDetail(ALICE, groupId);
    expect(
      detail.members.find((m) => m.memberKey === "employee:" + EMP1)?.active,
    ).toBe(false);
    const plain = await service.postMessage(ALICE, groupId, {
      content: "after leave",
    });
    // 仅剩 active 人类成员 bob 被唤醒（被移除的员工不再唤醒）
    expect(plain.wakeMemberKeys).toEqual(["user:3"]);
  });

  it("converts a message into a pending delegation between active group employees", async () => {
    const { service, delegations } = setup();
    const groupId = await createGroupWith(service, {
      memberEmployeeIds: [EMP1, EMP2],
    });
    const posted = await service.postMessage(ALICE, groupId, {
      content: "please hand over the release checklist",
    });
    const res = await service.delegateMessage(
      ALICE,
      groupId,
      posted.message.id,
      {
        fromEmployeeId: EMP1,
        toEmployeeId: EMP2,
      },
    );
    expect(res).toEqual({
      delegationId: "99999999-9999-4999-8999-999999999999",
      status: "pending",
    });
    expect(delegations.propose).toHaveBeenCalledTimes(1);
    const [dto, actor] = delegations.propose.mock.calls[0];
    expect(actor).toBe(ALICE);
    expect(dto).toMatchObject({
      fromEmployeeId: EMP1,
      toEmployeeId: EMP2,
      title: "please hand over the release checklist",
    });
    expect(dto.handoffNote).toContain("Release War Room");
    await expect(
      service.delegateMessage(ALICE, groupId, posted.message.id, {
        fromEmployeeId: EMP1,
        toEmployeeId: EMP1,
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
    await expect(
      service.delegateMessage(ALICE, groupId, posted.message.id, {
        fromEmployeeId: EMP1,
        toEmployeeId: EMP_ARCHIVED,
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_BAD_REQUEST" });
  });

  it("rejects API keys for message delegation", async () => {
    const { service } = setup();
    const groupId = await createGroupWith(service, {
      memberEmployeeIds: [EMP1, EMP2],
    });
    const posted = await service.postMessage(ALICE, groupId, { content: "x" });
    const apiKeyUser = {
      type: "apiKey",
      userId: 2,
      keyPrefix: "acf",
      apiKeyId: 9,
      scope: "full",
    } as unknown as RequestUser;
    await expect(
      service.delegateMessage(apiKeyUser, groupId, posted.message.id, {
        fromEmployeeId: EMP1,
        toEmployeeId: EMP2,
      }),
    ).rejects.toMatchObject({ errorCode: "STATUS_FORBIDDEN" });
  });
});
