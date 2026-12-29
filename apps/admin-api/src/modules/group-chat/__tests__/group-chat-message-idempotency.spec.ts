import { randomUUID } from "node:crypto";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { Employee } from "../../employee/entities/employee.entity";
import { GroupChatService } from "../group-chat.service";

/**
 * Wave 64 / R79 S1：群聊消息幂等键（clientMessageId）。
 *
 * 语义：同一 (group, sender, clientMessageId) 重试只落一行、只唤醒/回帖一次；
 * 不同键或缺失键保持既有行为（每次都是新消息）。
 */

const EMP1 = "11111111-1111-4111-8111-111111111111";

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

function setup(options?: { ai?: { chatMultimodal: jest.Mock } | null }) {
  const users = makeRepo([
    { id: 1, username: "admin" },
    { id: 2, username: "alice" },
    { id: 3, username: "bob" },
  ]);
  const employees = makeRepo<Partial<Employee> & Record<string, any>>([
    { id: EMP1, name: "SRE", title: "SRE", status: "published" },
  ]);
  const groups = makeRepo<any>();
  const members = makeRepo<any>();
  const messages = makeRepo<any>();
  const audit = { log: jest.fn(async () => undefined) };
  const ai = options?.ai === undefined ? null : options.ai;
  const service = new GroupChatService(
    groups,
    members,
    messages,
    employees as any,
    users as any,
    audit as any,
    ai as any,
    null as any,
  );
  return { service, messages, ai, users, employees, groups, members, audit };
}

async function seedGroup(service: GroupChatService): Promise<string> {
  const detail = await service.createGroup(ALICE, {
    name: "Release War Room",
    memberUserIds: [3],
    memberEmployeeIds: [EMP1],
  } as any);
  return detail.id;
}

describe("GroupChatService message idempotency (Wave 64 / R79 S1)", () => {
  it("same clientMessageId twice -> one row, one employee reply, second marked duplicated", async () => {
    const { service, messages } = setup();
    const groupId = await seedGroup(service);
    const key = randomUUID();

    const first = await service.postMessage(ALICE, groupId, {
      content: "please check",
      clientMessageId: key,
    } as any);
    const second = await service.postMessage(ALICE, groupId, {
      content: "please check",
      clientMessageId: key,
    } as any);

    const humanRows = messages.rows.filter(
      (m: any) => m.senderType === "human",
    );
    const employeeRows = messages.rows.filter(
      (m: any) => m.senderType === "employee",
    );
    expect(humanRows).toHaveLength(1);
    expect(employeeRows).toHaveLength(1);
    expect(first.duplicated).toBe(false);
    expect(second.duplicated).toBe(true);
    expect(second.message.id).toBe(first.message.id);
    // 进程内重放原样回放首次响应（客户端 merge 幂等），但不再产生第二行/第二次回帖。
    expect(second.replies.map((r: any) => r.id)).toEqual(
      first.replies.map((r: any) => r.id),
    );
    expect(second.wakeMemberKeys).toEqual(first.wakeMemberKeys);
  });

  it("different clientMessageId twice -> two rows", async () => {
    const { service, messages } = setup();
    const groupId = await seedGroup(service);

    await service.postMessage(ALICE, groupId, {
      content: "first",
      clientMessageId: randomUUID(),
    } as any);
    await service.postMessage(ALICE, groupId, {
      content: "second",
      clientMessageId: randomUUID(),
    } as any);

    expect(
      messages.rows.filter((m: any) => m.senderType === "human"),
    ).toHaveLength(2);
  });

  it("absent clientMessageId keeps legacy behaviour (two sends -> two rows)", async () => {
    const { service, messages } = setup();
    const groupId = await seedGroup(service);

    const a = await service.postMessage(ALICE, groupId, {
      content: "legacy",
    } as any);
    const b = await service.postMessage(ALICE, groupId, {
      content: "legacy",
    } as any);

    expect(
      messages.rows.filter((m: any) => m.senderType === "human"),
    ).toHaveLength(2);
    expect(a.duplicated).toBe(false);
    expect(b.duplicated).toBe(false);
  });

  it("concurrent sends with the same key collapse to one row and one wake", async () => {
    const { service, messages } = setup();
    const groupId = await seedGroup(service);
    const key = randomUUID();

    const [a, b] = await Promise.all([
      service.postMessage(ALICE, groupId, {
        content: "race",
        clientMessageId: key,
      } as any),
      service.postMessage(ALICE, groupId, {
        content: "race",
        clientMessageId: key,
      } as any),
    ]);

    expect(
      messages.rows.filter((m: any) => m.senderType === "human"),
    ).toHaveLength(1);
    expect(
      messages.rows.filter((m: any) => m.senderType === "employee"),
    ).toHaveLength(1);
    expect([a.duplicated, b.duplicated].sort()).toEqual([false, true]);
    expect(a.message.id).toBe(b.message.id);
  });

  it("different senders may reuse the same clientMessageId in one group", async () => {
    const { service, messages } = setup();
    const groupId = await seedGroup(service);
    const key = randomUUID();

    await service.postMessage(ALICE, groupId, {
      content: "a",
      clientMessageId: key,
    } as any);
    await service.postMessage(BOB, groupId, {
      content: "b",
      clientMessageId: key,
    } as any);

    expect(
      messages.rows.filter((m: any) => m.senderType === "human"),
    ).toHaveLength(2);
  });

  it("process restart readback reconstructs replies from DB (R82-X3)", async () => {
    const { service, messages, users, employees, groups, members, audit } =
      setup();
    const groupId = await seedGroup(service);
    const key = randomUUID();

    const first = await service.postMessage(ALICE, groupId, {
      content: "please check",
      clientMessageId: key,
    } as any);

    // 模拟进程重启：同一份 DB（repo）上的新服务实例，进程内幂等 Map 为空。
    const restarted = new GroupChatService(
      groups as any,
      members as any,
      messages as any,
      employees as any,
      users as any,
      audit as any,
      null as any,
      null as any,
    );
    const replay = await restarted.postMessage(ALICE, groupId, {
      content: "please check",
      clientMessageId: key,
    } as any);

    expect(replay.duplicated).toBe(true);
    expect(replay.message.id).toBe(first.message.id);
    expect(first.replies.length).toBeGreaterThan(0);
    expect(replay.replies.map((r: any) => r.id)).toEqual(
      first.replies.map((r: any) => r.id),
    );
    expect(replay.repliesOmitted).toBeUndefined();
  });

  it("DB readback with no stored replies marks repliesOmitted (R82-X3)", async () => {
    const { service, messages, users, employees, groups, members, audit } =
      setup();
    // 只有人类成员（不唤醒员工）→ 库里确实没有回帖。
    const detail = await service.createGroup(ALICE, {
      name: "Human Only Room",
      memberUserIds: [3],
      memberEmployeeIds: [],
    } as any);
    const key = randomUUID();

    await service.postMessage(ALICE, detail.id, {
      content: "no employees here",
      clientMessageId: key,
    } as any);

    const restarted = new GroupChatService(
      groups as any,
      members as any,
      messages as any,
      employees as any,
      users as any,
      audit as any,
      null as any,
      null as any,
    );
    const replay = await restarted.postMessage(ALICE, detail.id, {
      content: "no employees here",
      clientMessageId: key,
    } as any);

    expect(replay.duplicated).toBe(true);
    expect(replay.replies).toEqual([]);
    // 空数组不等于「没有回帖」——必须显式标出回读未确认完整。
    expect(replay.repliesOmitted).toBe(true);
  });

  it("DB readback replies query failure still returns 200 with repliesOmitted (R82-X3)", async () => {
    const { service, messages, users, employees, groups, members, audit } =
      setup();
    const groupId = await seedGroup(service);
    const key = randomUUID();

    await service.postMessage(ALICE, groupId, {
      content: "please check",
      clientMessageId: key,
    } as any);

    const originalFind = messages.find;
    messages.find = jest.fn(async (args: any) => {
      if (args && args.where && args.where.replyToMessageId) {
        throw new Error("simulated reply readback outage");
      }
      return originalFind(args);
    });

    const restarted = new GroupChatService(
      groups as any,
      members as any,
      messages as any,
      employees as any,
      users as any,
      audit as any,
      null as any,
      null as any,
    );
    const replay = await restarted.postMessage(ALICE, groupId, {
      content: "please check",
      clientMessageId: key,
    } as any);

    expect(replay.duplicated).toBe(true);
    expect(replay.replies).toEqual([]);
    expect(replay.repliesOmitted).toBe(true);
  });
});
