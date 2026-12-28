/**
 * 自服务 IM 通道配对码（ImPairingService）+ 即时撤销（ImIdentityService.revokeBinding）
 * + Intake 未绑定自助配对引导 + 迁移 1790000000417 对称性单测（内存替身级）。
 */
jest.mock("@nestjs/common", () => {
  const noop =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  class Logger {
    log(_m?: unknown): void {}
    warn(_m?: unknown): void {}
    error(_m?: unknown): void {}
  }
  return {
    Injectable: noop,
    Optional: noop,
    Logger,
  };
});

jest.mock("@nestjs/config", () => ({ ConfigService: class ConfigService {} }));
jest.mock("@nestjs/typeorm", () => ({
  InjectRepository: () => () => undefined,
  InjectDataSource: () => () => undefined,
}));

jest.mock("typeorm", () => {
  const deco =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  return {
    Column: deco,
    CreateDateColumn: deco,
    Entity: deco,
    Index: deco,
    PrimaryGeneratedColumn: deco,
    UpdateDateColumn: deco,
    MoreThan: (val: unknown) => ({ _type: "moreThan", _value: val }),
    DataSource: class {},
    Repository: class {},
  };
});

jest.mock("../../../common/errors/app-error", () => ({
  AppError: class AppError extends Error {
    errorCode: string;
    params: unknown;
    constructor(code: string, params?: unknown) {
      super(code);
      this.errorCode = code;
      this.params = params;
    }
  },
}));

jest.mock("../../audit/audit.service", () => ({
  AuditService: class AuditService {},
}));
jest.mock("../../users/users.service", () => ({
  UsersService: class UsersService {},
}));
jest.mock("../../project/project-access.service", () => ({
  ProjectAccessService: class {},
}));
jest.mock("../channel-inbound-router.service", () => ({
  ChannelInboundRouterService: class {},
}));

import { AddImPairingRequests1790000000417 } from "../../../migrations/1790000000417-AddImPairingRequests";
import { ImIdentity } from "../entities/im-identity.entity";
import {
  ImPairingRequest,
  type ImPairingPlatform,
  type ImPairingStatus,
} from "../entities/im-pairing-request.entity";
import {
  ImIdentityService,
  IM_IDENTITY_REVOKE_ACTION,
} from "../im-identity.service";
import { ImIntakeService } from "../im-intake.service";
import {
  IM_PAIRING_APPROVE_ACTION,
  IM_PAIRING_DENY_ACTION,
  ImPairingService,
  PAIRING_CODE_ALPHABET,
  PAIRING_TTL_MS,
  generatePairingCode,
  normalizePairingCode,
} from "../im-pairing.service";

function makePairingRepo() {
  const rows: ImPairingRequest[] = [];
  let seq = 1;

  const repo = {
    rows,
    create: jest.fn(
      (data: Partial<ImPairingRequest>) => ({ ...data }) as ImPairingRequest,
    ),
    save: jest.fn(async (row: ImPairingRequest) => {
      const now = new Date();
      const idx = rows.findIndex((r) =>
        row.id ? r.id === row.id : r.code === row.code,
      );
      if (idx >= 0) {
        rows[idx] = { ...rows[idx], ...row, updatedAt: now };
        return rows[idx];
      }
      if (rows.some((r) => r.code === row.code)) {
        const err = new Error("duplicate code") as Error & { code: string };
        err.code = "23505";
        throw err;
      }
      const saved: ImPairingRequest = {
        ...row,
        id:
          row.id ??
          `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
        createdAt: row.createdAt ?? now,
        updatedAt: now,
      };
      rows.push(saved);
      return saved;
    }),
    findOne: jest.fn(
      async (opts: {
        where: {
          code?: string;
          platform?: ImPairingPlatform;
          externalSenderId?: string;
          status?: ImPairingStatus;
          expiresAt?: { _type?: string; _value?: Date };
        };
      }) => {
        const w = opts.where;
        const matched = rows.filter((r) => {
          if (w.code !== undefined && r.code !== w.code) return false;
          if (w.platform !== undefined && r.platform !== w.platform)
            return false;
          if (
            w.externalSenderId !== undefined &&
            r.externalSenderId !== w.externalSenderId
          ) {
            return false;
          }
          if (w.status !== undefined && r.status !== w.status) return false;
          if (
            w.expiresAt &&
            w.expiresAt._type === "moreThan" &&
            w.expiresAt._value instanceof Date
          ) {
            if (!(r.expiresAt.getTime() > w.expiresAt._value.getTime())) {
              return false;
            }
          }
          return true;
        });
        return (
          matched.sort(
            (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
          )[0] ?? null
        );
      },
    ),
    findAndCount: jest.fn(
      async (opts: {
        where?: { status?: ImPairingStatus; platform?: ImPairingPlatform };
        take?: number;
      }) => {
        const w = opts.where ?? {};
        const filtered = rows
          .filter((r) => {
            if (w.status !== undefined && r.status !== w.status) return false;
            if (w.platform !== undefined && r.platform !== w.platform)
              return false;
            return true;
          })
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const limited =
          typeof opts.take === "number"
            ? filtered.slice(0, opts.take)
            : filtered;
        return [limited, filtered.length] as [ImPairingRequest[], number];
      },
    ),
    createQueryBuilder: jest.fn((alias?: string) => {
      if (alias) {
        let targetCode: string | undefined;
        return {
          setLock() {
            return this;
          },
          where(_sql: string, params: { code?: string }) {
            targetCode = params.code;
            return this;
          },
          getOne: async () => rows.find((r) => r.code === targetCode) ?? null,
        };
      }
      let pendingStatus = "pending";
      let now = new Date();
      let platform: string | undefined;
      let senderId: string | undefined;
      return {
        update() {
          return this;
        },
        set() {
          return this;
        },
        where(_sql: string, params: { pendingStatus?: string }) {
          if (params.pendingStatus) pendingStatus = params.pendingStatus;
          return this;
        },
        andWhere(
          _sql: string,
          params: { now?: Date; platform?: string; senderId?: string },
        ) {
          if (params.now) now = params.now;
          if (params.platform) platform = params.platform;
          if (params.senderId) senderId = params.senderId;
          return this;
        },
        execute: async () => {
          let affected = 0;
          for (const row of rows) {
            if (row.status !== pendingStatus) continue;
            if (row.expiresAt.getTime() > now.getTime()) continue;
            if (platform !== undefined && row.platform !== platform) continue;
            if (senderId !== undefined && row.externalSenderId !== senderId) {
              continue;
            }
            row.status = "expired";
            row.updatedAt = now;
            affected += 1;
          }
          return { affected };
        },
      };
    }),
  };
  return repo;
}

function makeIdentityRepo() {
  const rows: ImIdentity[] = [];
  let seq = 1;
  return {
    rows,
    findOne: jest.fn(
      async (opts: {
        where: { id?: string; platform?: string; imSenderId?: string };
      }) => {
        const w = opts.where;
        return (
          rows.find((r) => {
            if (w.id !== undefined && r.id !== w.id) return false;
            if (w.platform !== undefined && r.platform !== w.platform)
              return false;
            if (w.imSenderId !== undefined && r.imSenderId !== w.imSenderId) {
              return false;
            }
            return true;
          }) ?? null
        );
      },
    ),
    create: jest.fn((data: Partial<ImIdentity>) => ({ ...data }) as ImIdentity),
    save: jest.fn(async (row: ImIdentity) => {
      const now = new Date();
      const idx = rows.findIndex(
        (r) =>
          (row.id && r.id === row.id) ||
          (r.platform === row.platform && r.imSenderId === row.imSenderId),
      );
      if (idx >= 0) {
        rows[idx] = { ...rows[idx], ...row, updatedAt: now };
        return rows[idx];
      }
      const saved: ImIdentity = {
        ...row,
        id:
          row.id ??
          `11111111-1111-4111-8111-${String(seq++).padStart(12, "0")}`,
        createdAt: now,
        updatedAt: now,
      };
      rows.push(saved);
      return saved;
    }),
    delete: jest.fn(async (criteria: { id: string }) => {
      const idx = rows.findIndex((r) => r.id === criteria.id);
      if (idx >= 0) {
        rows.splice(idx, 1);
        return { affected: 1 };
      }
      return { affected: 0 };
    }),
    find: jest.fn(async () => rows),
  };
}

function makeHarness(overrides?: {
  user?: { id: number; isActive?: boolean } | null;
  withTransaction?: boolean;
}) {
  const pairingRepo = makePairingRepo();
  const identityRepo = makeIdentityRepo();
  const audit = { log: jest.fn(async () => undefined) };
  const users = {
    findByIdOrNull: jest.fn(async (id: number) =>
      overrides && Object.prototype.hasOwnProperty.call(overrides, "user")
        ? overrides.user
        : { id, isActive: true },
    ),
  };
  const config = { get: jest.fn(() => "") };

  const identitySvc = new ImIdentityService(
    identityRepo as never,
    users as never,
    config as never,
    audit as never,
  );

  const dataSource =
    overrides?.withTransaction === false
      ? undefined
      : {
          transaction: jest.fn(
            async <T>(cb: (manager: unknown) => Promise<T>): Promise<T> => {
              const manager = {
                getRepository: (entity: unknown) =>
                  entity === ImPairingRequest ? pairingRepo : identityRepo,
              };
              return cb(manager);
            },
          ),
        };

  const pairingSvc = new ImPairingService(
    pairingRepo as never,
    identitySvc,
    users as never,
    dataSource as never,
    audit as never,
  );

  return {
    pairingSvc,
    identitySvc,
    pairingRepo,
    identityRepo,
    users,
    audit,
    dataSource,
  };
}

describe("ImPairingService — 自服务配对码与即时撤销（单测/内存替身）", () => {
  it("generatePairingCode 仅产出无歧义字符集且符合 XXXX-XXXX 格式", () => {
    const allowed = new Set(PAIRING_CODE_ALPHABET.split(""));
    const seen = new Set<string>();
    for (let i = 0; i < 64; i += 1) {
      const code = generatePairingCode();
      expect(code).toMatch(
        /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/,
      );
      expect(code).not.toMatch(/[0O1I]/);
      for (const ch of code.replace("-", "")) {
        expect(allowed.has(ch)).toBe(true);
      }
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(60);
    expect(normalizePairingCode("  abcd2345 ")).toBe("ABCD-2345");
    expect(() => normalizePairingCode("0O1I-ABCD")).toThrow();
  });

  it("issueOrReusePairingCode：首次签发 10 分钟有效码，同发送方未过期时幂等复用防刷", async () => {
    const { pairingSvc, pairingRepo } = makeHarness();

    const first = await pairingSvc.issueOrReusePairingCode(
      "feishu",
      "ou_emp_01",
      "张三",
      "oc_fin",
    );
    expect(first.reused).toBe(false);
    expect(first.pairing.status).toBe("pending");
    expect(first.pairing.platform).toBe("feishu");
    expect(first.pairing.externalSenderId).toBe("ou_emp_01");
    expect(first.ttlSeconds).toBe(Math.ceil(PAIRING_TTL_MS / 1000));
    expect(first.replyText).toContain(first.pairing.code);

    const second = await pairingSvc.issueOrReusePairingCode(
      "feishu",
      "ou_emp_01",
      "张三（财务）",
      "oc_fin",
    );
    expect(second.reused).toBe(true);
    expect(second.pairing.id).toBe(first.pairing.id);
    expect(second.pairing.code).toBe(first.pairing.code);
    expect(second.pairing.senderDisplay).toBe("张三（财务）");
    expect(pairingRepo.rows).toHaveLength(1);
  });

  it("listPairings：自动将过期 pending 收敛为 expired 并支持状态过滤", async () => {
    const { pairingSvc, pairingRepo } = makeHarness();

    const active = await pairingSvc.issueOrReusePairingCode("slack", "U100");
    const stale = await pairingSvc.issueOrReusePairingCode("dingtalk", "D200");
    // 人工回拨过期时间模拟已过期
    pairingRepo.rows.find((r) => r.id === stale.pairing.id)!.expiresAt =
      new Date(Date.now() - 60_000);

    const pendingOnly = await pairingSvc.listPairings({ status: "pending" });
    expect(pendingOnly.expiredMarked).toBe(1);
    expect(pendingOnly.items).toHaveLength(1);
    expect(pendingOnly.items[0].id).toBe(active.pairing.id);

    const expiredOnly = await pairingSvc.listPairings({ status: "expired" });
    expect(expiredOnly.items).toHaveLength(1);
    expect(expiredOnly.items[0].id).toBe(stale.pairing.id);
  });

  it("approvePairing：事务原子写入 im_identities + 标记 approved + 写审计，且不可重复审批", async () => {
    const { pairingSvc, identityRepo, audit, dataSource } = makeHarness();
    const issued = await pairingSvc.issueOrReusePairingCode(
      "dingtalk",
      "dt_user_99",
      "李四",
      "cid_01",
    );

    // 支持无连字符小写输入规范化
    const compactCode = issued.pairing.code.replace("-", "").toLowerCase();
    const res = await pairingSvc.approvePairing(
      compactCode,
      {
        targetUserId: 42,
        projectId: "00000000-0000-0000-0000-000000000001",
        projectRole: "editor",
        note: "核验工号通过",
      },
      { id: 1, username: "admin" },
    );

    expect(dataSource?.transaction).toHaveBeenCalledTimes(1);
    expect(res.pairing.status).toBe("approved");
    expect(res.pairing.targetUserId).toBe(42);
    expect(res.pairing.reviewedByUserId).toBe(1);
    expect(res.pairing.reviewNote).toBe("核验工号通过");
    expect(res.binding).toMatchObject({
      platform: "dingtalk",
      imSenderId: "dt_user_99",
      platformUserId: 42,
      projectRole: "editor",
      verified: true,
      createdBy: "user:1",
    });
    expect(identityRepo.rows).toHaveLength(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: IM_PAIRING_APPROVE_ACTION,
        userId: 1,
        username: "admin",
        resource: "im_pairing",
        detail: expect.objectContaining({
          code: issued.pairing.code,
          targetUserId: 42,
          bindingId: res.binding.id,
        }),
      }),
    );

    // 二次审批同配对码被拒绝
    await expect(
      pairingSvc.approvePairing(issued.pairing.code, { targetUserId: 42 }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });

  it("approvePairing：已过期配对码拒绝审批并将状态持久化为 expired，不创建绑定", async () => {
    const { pairingSvc, pairingRepo, identityRepo } = makeHarness();
    const issued = await pairingSvc.issueOrReusePairingCode("wecom", "wx_01");
    pairingRepo.rows[0].expiresAt = new Date(Date.now() - 1000);

    await expect(
      pairingSvc.approvePairing(issued.pairing.code, { targetUserId: 42 }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });

    expect(pairingRepo.rows[0].status).toBe("expired");
    expect(identityRepo.rows).toHaveLength(0);
  });

  it("approvePairing：目标用户不存在或已停用均 fail-closed", async () => {
    const missing = makeHarness({ user: null });
    const issuedA = await missing.pairingSvc.issueOrReusePairingCode(
      "wecom",
      "wx_a",
    );
    await expect(
      missing.pairingSvc.approvePairing(issuedA.pairing.code, {
        targetUserId: 999,
      }),
    ).rejects.toMatchObject({ errorCode: "USER_ID_NOT_FOUND" });

    const disabled = makeHarness({ user: { id: 55, isActive: false } });
    const issuedB = await disabled.pairingSvc.issueOrReusePairingCode(
      "wecom",
      "wx_b",
    );
    await expect(
      disabled.pairingSvc.approvePairing(issuedB.pairing.code, {
        targetUserId: 55,
      }),
    ).rejects.toMatchObject({ errorCode: "ACCOUNT_DISABLED" });
  });

  it("denyPairing：标记 denied、记录备注与审计，且阻止后续审批", async () => {
    const { pairingSvc, audit } = makeHarness();
    const issued = await pairingSvc.issueOrReusePairingCode("slack", "U_EXT");

    const denied = await pairingSvc.denyPairing(
      issued.pairing.code,
      { note: "外部访客禁止入网" },
      { id: 2, username: "secadmin" },
    );

    expect(denied.status).toBe("denied");
    expect(denied.reviewedByUserId).toBe(2);
    expect(denied.reviewNote).toBe("外部访客禁止入网");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: IM_PAIRING_DENY_ACTION,
        userId: 2,
        resource: "im_pairing",
      }),
    );

    await expect(
      pairingSvc.approvePairing(issued.pairing.code, { targetUserId: 42 }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });

  it("ImIdentityService.revokeBinding：即时硬删绑定并落审计，不存在 ID 返 404 码", async () => {
    const { pairingSvc, identitySvc, identityRepo, audit } = makeHarness();
    const issued = await pairingSvc.issueOrReusePairingCode(
      "feishu",
      "ou_revoke",
    );
    const approved = await pairingSvc.approvePairing(
      issued.pairing.code,
      { targetUserId: 77 },
      { id: 1, username: "admin" },
    );

    const revoked = await identitySvc.revokeBinding(approved.binding.id, {
      id: 1,
      username: "admin",
    });

    expect(revoked).toEqual({
      revoked: true,
      id: approved.binding.id,
      platform: "feishu",
      imSenderId: "ou_revoke",
      platformUserId: 77,
    });
    expect(identityRepo.rows).toHaveLength(0);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: IM_IDENTITY_REVOKE_ACTION,
        resource: "im_identity",
        resourceId: approved.binding.id,
      }),
    );

    await expect(
      identitySvc.revokeBinding(approved.binding.id),
    ).rejects.toMatchObject({ errorCode: "RELATED_RESOURCE_NOT_FOUND" });
  });

  it("ImIntakeService 未绑定发送方入站 → 零 LLM 成本自动签发配对码并仍 fail-closed 拦截", async () => {
    const { pairingSvc, identitySvc } = makeHarness();
    const hasProjectRole = jest.fn();
    const intakeSvc = new ImIntakeService(
      identitySvc,
      { hasProjectRole } as never,
      undefined,
      pairingSvc,
    );

    const err = await intakeSvc
      .intake({
        platform: "feishu",
        imSenderId: "ou_new_employee",
        message: "帮我查本月财务报表",
        cadence: "monthly",
        chatId: "oc_group_1",
        senderDisplay: "王五",
      })
      .catch((e: unknown) => e);

    expect(err).toMatchObject({
      errorCode: "VALIDATION_FAILED",
      params: expect.objectContaining({
        pairingCode: expect.stringMatching(
          /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/,
        ),
        pairingReused: false,
      }),
    });
    expect(hasProjectRole).not.toHaveBeenCalled();
  });

  it("迁移 1790000000417：up/down 严格对称创建并清理全部索引与表", async () => {
    const migration = new AddImPairingRequests1790000000417();
    expect(migration.name).toBe("AddImPairingRequests1790000000417");

    const upSql: string[] = [];
    const downSql: string[] = [];
    await migration.up({
      query: async (sql: string) => {
        upSql.push(sql);
      },
    } as never);
    await migration.down({
      query: async (sql: string) => {
        downSql.push(sql);
      },
    } as never);

    const upJoined = upSql.join("\n");
    const downJoined = downSql.join("\n");
    expect(upJoined).toContain(
      'CREATE TABLE IF NOT EXISTS "im_pairing_requests"',
    );
    expect(upJoined).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_im_pairing_requests_code"',
    );
    expect(upJoined).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_im_pairing_requests_status_expires"',
    );
    expect(upJoined).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_im_pairing_requests_platform_sender"',
    );
    expect(downJoined).toContain(
      'DROP INDEX IF EXISTS "idx_im_pairing_requests_platform_sender"',
    );
    expect(downJoined).toContain(
      'DROP INDEX IF EXISTS "idx_im_pairing_requests_status_expires"',
    );
    expect(downJoined).toContain(
      'DROP INDEX IF EXISTS "uq_im_pairing_requests_code"',
    );
    expect(downJoined).toContain('DROP TABLE IF EXISTS "im_pairing_requests"');
  });
});
