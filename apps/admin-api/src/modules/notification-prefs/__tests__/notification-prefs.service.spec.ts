import { NotificationPrefsService } from "../notification-prefs.service";
import { NotificationUserPrefs } from "../entities/notification-user-prefs.entity";
import { NotificationDeferredItem } from "../entities/notification-deferred-item.entity";

const ALICE = 2;

interface FakePrefsRepo {
  rows: NotificationUserPrefs[];
  create: (data: Partial<NotificationUserPrefs>) => NotificationUserPrefs;
  save: (row: NotificationUserPrefs) => Promise<NotificationUserPrefs>;
  findOne: (opts: {
    where: { userId?: number; id?: string };
  }) => Promise<NotificationUserPrefs | null>;
  find: (opts: {
    where: { digestEnabled?: boolean };
  }) => Promise<NotificationUserPrefs[]>;
  update: (
    where: { userId?: number; id?: string },
    patch: Partial<NotificationUserPrefs>,
  ) => Promise<void>;
  createQueryBuilder: () => ClaimChain;
}

interface ClaimChain {
  update: () => ClaimChain;
  set: () => ClaimChain;
  where: () => ClaimChain;
  andWhere: () => ClaimChain;
  execute: () => Promise<{ affected: number }>;
}

function makePrefsRepo() {
  const repo: FakePrefsRepo = {
    rows: [],
    create: (data) => ({ ...data }) as NotificationUserPrefs,
    async save(row) {
      const idx = repo.rows.findIndex((r) => r.id === row.id);
      if (idx >= 0) repo.rows[idx] = row;
      else repo.rows.push(row);
      return row;
    },
    async findOne({ where }) {
      return (
        repo.rows.find((r) => r.userId === where.userId || r.id === where.id) ??
        null
      );
    },
    async find({ where }) {
      return repo.rows.filter((r) =>
        where.digestEnabled === undefined
          ? true
          : r.digestEnabled === where.digestEnabled,
      );
    },
    async update({ userId, id }, patch) {
      for (const r of repo.rows) {
        if (
          (userId !== undefined && r.userId === userId) ||
          (id !== undefined && r.id === id)
        ) {
          Object.assign(r, patch);
        }
      }
    },
    createQueryBuilder() {
      const chain: ClaimChain = {
        update: () => chain,
        set: () => chain,
        where: () => chain,
        andWhere: () => chain,
        async execute() {
          const target = repo.rows.find((r) => r.lastDigestAt === null);
          if (target) target.lastDigestAt = new Date();
          return { affected: target ? 1 : 0 };
        },
      };
      return chain;
    },
  };
  return repo;
}

interface FakeDeferredRepo {
  rows: NotificationDeferredItem[];
  create: (data: Partial<NotificationDeferredItem>) => NotificationDeferredItem;
  save: (row: NotificationDeferredItem) => Promise<NotificationDeferredItem>;
  find: (opts: {
    where: { userId: number; digestedAt: null };
  }) => Promise<NotificationDeferredItem[]>;
  update: (
    where: { userId: number; digestedAt: null },
    patch: { digestedAt: Date },
  ) => Promise<void>;
}

function makeDeferredRepo() {
  const repo: FakeDeferredRepo = {
    rows: [],
    create: (data) => ({ ...data }) as NotificationDeferredItem,
    async save(row) {
      repo.rows.push(row);
      return row;
    },
    async find({ where }) {
      return repo.rows.filter(
        (r) => r.userId === where.userId && r.digestedAt === null,
      );
    },
    async update({ userId }, { digestedAt }) {
      for (const r of repo.rows) {
        if (r.userId === userId && r.digestedAt === null)
          r.digestedAt = digestedAt;
      }
    },
  };
  return repo;
}

function makeService(
  prefsRepo: FakePrefsRepo,
  deferredRepo: FakeDeferredRepo,
  notifier?: { create: jest.Mock },
) {
  const moduleRef = notifier ? { get: () => notifier } : null;
  return new NotificationPrefsService(
    prefsRepo as never,
    deferredRepo as never,
    null,
    moduleRef as never,
  );
}

describe("NotificationPrefsService（W3-6）", () => {
  it("无记录读模型返回默认值；upsert 落库后回读", async () => {
    const prefsRepo = makePrefsRepo();
    const deferredRepo = makeDeferredRepo();
    const svc = makeService(prefsRepo, deferredRepo);

    const view = await svc.getPrefsView(ALICE);
    expect(view).toMatchObject({
      userId: ALICE,
      dndEnabled: false,
      allowCritical: true,
      digestEnabled: false,
      digestTime: "09:00",
      timezone: "Asia/Shanghai",
    });

    const updated = await svc.upsertPrefs(ALICE, {
      dndEnabled: true,
      dndStart: "22:00",
      dndEnd: "08:00",
      digestEnabled: true,
      digestTime: "08:30",
    });
    expect(updated).toMatchObject({
      dndEnabled: true,
      digestEnabled: true,
      digestTime: "08:30",
    });
    expect(prefsRepo.rows).toHaveLength(1);
  });

  it("局部补丁不覆盖未传字段；clearManualDnd 只清 dndUntil", async () => {
    const prefsRepo = makePrefsRepo();
    const deferredRepo = makeDeferredRepo();
    const svc = makeService(prefsRepo, deferredRepo);

    await svc.upsertPrefs(ALICE, {
      dndEnabled: true,
      dndUntil: new Date(Date.UTC(2026, 1, 1)).toISOString(),
    });
    await svc.upsertPrefs(ALICE, { digestEnabled: true });
    const row = prefsRepo.rows[0];
    expect(row.dndEnabled).toBe(true);
    expect(row.digestEnabled).toBe(true);
    expect(row.dndUntil).toBeInstanceOf(Date);

    const cleared = await svc.clearManualDnd(ALICE);
    expect(cleared.dndUntil).toBeNull();
    expect(cleared.dndEnabled).toBe(true);
  });

  it("无偏好记录 isPushAllowed 恒 true", async () => {
    const svc = makeService(makePrefsRepo(), makeDeferredRepo());
    expect(await svc.isPushAllowed(ALICE, "critical")).toBe(true);
  });

  it("摘要：到期聚合一条 digest，条目回写 digestedAt；重跑 0 新增", async () => {
    const prefsRepo = makePrefsRepo();
    const deferredRepo = makeDeferredRepo();
    await prefsRepo.save(
      prefsRepo.create({
        userId: ALICE,
        dndEnabled: false,
        dndStart: null,
        dndEnd: null,
        timezone: "Asia/Shanghai",
        dndUntil: null,
        allowCritical: true,
        digestEnabled: true,
        digestTime: "00:00",
        lastDigestAt: null,
      }),
    );
    deferredRepo.rows.push(
      deferredRepo.create({
        userId: ALICE,
        kind: "employee.grant.request.approved",
        payload: { requestId: "r1" },
        severity: "info",
        summary: "审批通过",
        digestedAt: null,
      }),
      deferredRepo.create({
        userId: ALICE,
        kind: "sla.alert.breached",
        payload: { runId: "r2" },
        severity: "warning",
        summary: "SLA 告警",
        digestedAt: null,
      }),
    );

    const notifier = { create: jest.fn(async () => ({})) };
    const svc = makeService(prefsRepo, deferredRepo, notifier);

    const first = await svc.processDigest(new Date(Date.UTC(2026, 0, 1, 1, 0)));
    expect(first.digested).toBe(1);
    expect(notifier.create).toHaveBeenCalledTimes(1);
    const call = (
      notifier.create.mock.calls as unknown as Array<
        Array<{
          kind: string;
          payload: {
            total: number;
            counts: { approval: number; alert: number };
          };
        }>
      >
    )[0][0];
    expect(call.kind).toBe("notification.digest");
    expect(call.payload.total).toBe(2);
    expect(call.payload.counts.approval).toBe(1);
    expect(call.payload.counts.alert).toBe(1);
    expect(deferredRepo.rows.every((r) => r.digestedAt !== null)).toBe(true);

    // 重跑：无待汇总条目 → 0 新增通知
    const second = await svc.processDigest(
      new Date(Date.UTC(2026, 0, 1, 1, 5)),
    );
    expect(second.digested).toBe(0);
    expect(notifier.create).toHaveBeenCalledTimes(1);
  });
});
