/**
 * W44-11（r78 K2）：能力 / 技能包安装版本历史、字段级 diff 与一键回滚单测。
 *
 * 验收级别：单测 / 内存替身（假仓储按 PG 唯一约束 `(installation_id, revision_no)` 与
 * ADR-026 条件 UPDATE 语义实现）。
 */
jest.mock("@nestjs/common", () => {
  const noop =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  class LoggerStub {
    constructor(..._args: unknown[]) {
      void _args;
    }
    warn(..._args: unknown[]): void {
      void _args;
    }
    log(..._args: unknown[]): void {
      void _args;
    }
  }
  return {
    Injectable: noop,
    Optional: noop,
    Inject: noop,
    Logger: LoggerStub,
  };
});

jest.mock("@nestjs/typeorm", () => ({
  InjectRepository: () => () => undefined,
}));

jest.mock("typeorm", () => {
  const deco =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  return {
    Entity: deco,
    Column: deco,
    CreateDateColumn: deco,
    UpdateDateColumn: deco,
    PrimaryGeneratedColumn: deco,
    ManyToOne: deco,
    OneToMany: deco,
    JoinColumn: deco,
    Index: deco,
    In: (values: unknown[]) => ({ __op: "in", values }),
    IsNull: () => ({ __op: "isNull" }),
  };
});

jest.mock("../../../common/errors/app-error", () => ({
  AppError: class AppError extends Error {
    errorCode: string;
    params?: unknown;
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

jest.mock("../../capability/capability.service", () => ({
  CapabilityService: class CapabilityService {},
}));

jest.mock("../../../common/dto/pagination.dto", () => ({
  paginate: <T>(list: T[], total: number, page: number, pageSize: number) => ({
    list,
    items: list,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  }),
}));

import { CapabilityInstallationService } from "../capability-installation.service";
import { CapabilityVersionHistoryService } from "../capability-version-history.service";
import type { InstallationActor, InstallScopePort } from "../install-scope";

type Row = Record<string, any>;

interface Op {
  __op: string;
  values?: unknown[];
}

const isOp = (value: unknown): value is Op =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Op).__op === "string";

function matchWhere(row: Row, where: unknown): boolean {
  if (where === undefined) return true;
  if (Array.isArray(where)) return where.some((one) => matchWhere(row, one));
  return Object.entries(where as Record<string, unknown>).every(
    ([column, cond]) => {
      if (!isOp(cond)) return row[column] === cond;
      if (cond.__op === "isNull")
        return row[column] === null || row[column] === undefined;
      if (cond.__op === "in") return (cond.values ?? []).includes(row[column]);
      throw new Error(`unsupported operator ${cond.__op}`);
    },
  );
}

function makeInstallRepo(seed: Row[] = []) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  let seq = rows.length;
  return {
    rows,
    findOne: jest.fn(
      async (args: { where: unknown }) =>
        rows.find((row) => matchWhere(row, args.where)) ?? null,
    ),
    create: jest.fn((input: Row) => ({
      id: `inst-${(seq += 1)}`,
      installedAt: new Date(Date.UTC(2026, 11, 26, 0, 0, seq)),
      configSnapshot: {},
      ...input,
    })),
    update: jest.fn(async (criteria: unknown, partial: Row) => {
      let affected = 0;
      rows.forEach((row, index) => {
        if (!matchWhere(row, criteria)) return;
        rows[index] = { ...row, ...partial };
        affected += 1;
      });
      return { affected };
    }),
    save: jest.fn(async (entity: Row) => {
      const idx = rows.findIndex((row) => row.id === entity.id);
      if (idx >= 0) rows[idx] = entity;
      else rows.push(entity);
      return entity;
    }),
  };
}

function makeRevisionRepo(seed: Row[] = []) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  let seq = rows.length;
  const sortRows = (list: Row[], order?: Record<string, "ASC" | "DESC">) => {
    const dir = order?.revisionNo === "DESC" ? -1 : 1;
    return [...list].sort((a, b) => (a.revisionNo - b.revisionNo) * dir);
  };
  return {
    rows,
    findOne: jest.fn(
      async (args: {
        where: unknown;
        order?: Record<string, "ASC" | "DESC">;
      }) => {
        const matched = rows.filter((row) => matchWhere(row, args.where));
        return sortRows(matched, args.order)[0] ?? null;
      },
    ),
    find: jest.fn(
      async (args: {
        where: unknown;
        order?: Record<string, "ASC" | "DESC">;
      }) => {
        const matched = rows.filter((row) => matchWhere(row, args.where));
        return sortRows(matched, args.order);
      },
    ),
    create: jest.fn((input: Row) => ({
      id: `rev-${(seq += 1)}`,
      createdAt: new Date(Date.UTC(2026, 11, 26, 1, 0, seq)),
      ...input,
    })),
    save: jest.fn(async (entity: Row) => {
      const duplicate = rows.some(
        (row) =>
          row.id !== entity.id &&
          row.installationId === entity.installationId &&
          row.revisionNo === entity.revisionNo,
      );
      if (duplicate) {
        const err = new Error("duplicate revision") as Error & {
          code: string;
          constraint: string;
        };
        err.code = "23505";
        err.constraint = "uq_capability_installation_revisions_inst_rev";
        throw err;
      }
      rows.push({ ...entity });
      return entity;
    }),
  };
}

const SELF: InstallationActor = {
  userId: 7,
  username: "alice",
  isAdmin: false,
  via: "jwt",
};

const OTHER_USER: InstallationActor = {
  userId: 99,
  username: "bob",
  isAdmin: false,
  via: "jwt",
};

const ADMIN: InstallationActor = {
  userId: 1,
  username: "root",
  isAdmin: true,
  via: "jwt",
};

function makeHarness(options?: {
  installSeed?: Row[];
  revisionSeed?: Row[];
  capVersion?: string;
  scope?: Partial<InstallScopePort>;
  audit?: { log: jest.Mock } | null;
}) {
  const cap = {
    id: "cap-1",
    key: "fetcher",
    label: "Fetcher",
    kind: "skill",
    version: options?.capVersion ?? "1.0.0",
    contentHash: "hash-v1",
    source: { type: "npm", ref: "acf-fetcher" },
    scope: { mode: "supervised", guidance: "L2" },
    visibility: "global",
  };
  const installRepo = makeInstallRepo(options?.installSeed);
  const revisionRepo = makeRevisionRepo(options?.revisionSeed);
  const scope: InstallScopePort = {
    canAccessProject: jest.fn(async () => false),
    findEmployee: jest.fn(async () => null),
    ...options?.scope,
  };
  const audit =
    options?.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : options.audit;

  const history = new CapabilityVersionHistoryService(
    revisionRepo as never,
    installRepo as never,
    scope,
    audit as never,
  );
  const capRepo = { find: jest.fn(async () => [cap]) };
  const capService = {
    findVisibleByKey: jest.fn(async () => cap),
    findOne: jest.fn(async () => cap),
  };
  const installer = new CapabilityInstallationService(
    installRepo as never,
    capRepo as never,
    capService as never,
    scope,
    audit as never,
    history,
  );
  return { cap, installRepo, revisionRepo, scope, audit, history, installer };
}

describe("CapabilityVersionHistoryService · 生命周期、对比与一键回滚", () => {
  it("安装 → 升级 → 配置更新自动写入单调修订历史，listRevisions 按倒序返回并脱敏敏感键", async () => {
    const { cap, installer, history, revisionRepo } = makeHarness();

    const installed = await installer.install(
      "fetcher",
      {
        scopeType: "user",
        configSnapshot: {
          timeoutMs: 3000,
          maxTokens: 2048,
          apiKey: "sk-live-secret-v1",
          nested: { dbPassword: "pw1", retries: 1 },
        },
        changeNote: "Initial install",
      },
      SELF,
    );

    // 模拟发布新版本 2.0.0 并升级
    cap.version = "2.0.0";
    cap.contentHash = "hash-v2";
    await installer.install(
      "fetcher",
      {
        scopeType: "user",
        configSnapshot: {
          timeoutMs: 8000,
          maxTokens: 4096,
          apiKey: "sk-live-secret-v2",
          nested: { dbPassword: "pw1", retries: 3 },
          region: "cn-east-1",
        },
        changeNote: "Upgrade to v2",
      },
      SELF,
    );

    // 同版本仅更新配置 → action = 'config_update'
    await installer.install(
      "fetcher",
      {
        scopeType: "user",
        configSnapshot: {
          timeoutMs: 10000,
          maxTokens: 4096,
          apiKey: "sk-live-secret-v2",
          nested: { dbPassword: "pw1", retries: 3 },
          region: "cn-east-1",
        },
        changeNote: "Tune timeout",
      },
      SELF,
    );

    // 同版本同配置再调一次 → 幂等，不增加新修订
    await installer.install("fetcher", { scopeType: "user" }, SELF);

    expect(revisionRepo.rows).toHaveLength(3);

    const list = await history.listRevisions(installed.id, SELF);
    expect(list.total).toBe(3);
    expect(list.currentVersion).toBe("2.0.0");
    expect(list.items.map((r) => [r.revisionNo, r.action, r.version])).toEqual([
      [3, "config_update", "2.0.0"],
      [2, "upgrade", "2.0.0"],
      [1, "install", "1.0.0"],
    ]);

    // 敏感键在读面脱敏，非敏感键（含 maxTokens）原样保留
    expect(list.items[2].configSnapshot).toEqual({
      timeoutMs: 3000,
      maxTokens: 2048,
      apiKey: "[REDACTED]",
      nested: { dbPassword: "[REDACTED]", retries: 1 },
    });
    expect(list.items[2].actorUserId).toBe("7");
  });

  it("diffRevisions 返回字段级新增/修改/删除，检测敏感值变化但绝不泄露原值", async () => {
    const { cap, installer, history } = makeHarness();

    const installed = await installer.install(
      "fetcher",
      {
        scopeType: "user",
        configSnapshot: {
          timeoutMs: 3000,
          legacyFlag: true,
          apiKey: "secret-old-value",
          unchangedSecret: "same-token-value",
          authHeader: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
          retry: { maxAttempts: 2 },
        },
      },
      SELF,
    );

    cap.version = "2.1.0";
    await installer.install(
      "fetcher",
      {
        scopeType: "user",
        configSnapshot: {
          timeoutMs: 6000,
          apiKey: "secret-new-value",
          unchangedSecret: "same-token-value",
          authHeader: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
          retry: { maxAttempts: 5 },
          webhookSecret: "whsec_abcdef123456",
          endpoint: "https://api.example.com",
        },
      },
      SELF,
    );

    const diff = await history.diffRevisions(installed.id, 1, 2, SELF);
    expect(diff.hasChanges).toBe(true);
    expect(diff.version).toEqual({ changed: true, from: "1.0.0", to: "2.1.0" });

    expect(diff.configDiff.added).toEqual([
      {
        path: "endpoint",
        value: "https://api.example.com",
        sensitive: false,
      },
      {
        path: "webhookSecret",
        value: "[REDACTED]",
        sensitive: true,
      },
    ]);

    expect(diff.configDiff.removed).toEqual([
      {
        path: "legacyFlag",
        value: true,
        sensitive: false,
      },
    ]);

    // unchangedSecret 值未变不入列；apiKey 值变化入列且前后值均脱敏
    expect(diff.configDiff.modified).toEqual([
      {
        path: "apiKey",
        before: "[REDACTED]",
        after: "[REDACTED]",
        sensitive: true,
      },
      {
        path: "retry.maxAttempts",
        before: 2,
        after: 5,
        sensitive: false,
      },
      {
        path: "timeoutMs",
        before: 3000,
        after: 6000,
        sensitive: false,
      },
    ]);

    expect(diff.summary).toEqual({
      versionChanged: true,
      addedCount: 2,
      modifiedCount: 3,
      removedCount: 1,
    });
  });

  it("rollbackToRevision 恢复安装行的真实 version 与 configSnapshot，追加 rollback 修订并写审计", async () => {
    const { cap, installer, history, installRepo, revisionRepo, audit } =
      makeHarness();

    const installed = await installer.install(
      "fetcher",
      {
        scopeType: "user",
        configSnapshot: { timeoutMs: 3000, apiKey: "real-v1-secret" },
      },
      SELF,
    );

    cap.version = "2.0.0";
    await installer.install(
      "fetcher",
      {
        scopeType: "user",
        configSnapshot: { timeoutMs: 9000, apiKey: "real-v2-secret" },
      },
      SELF,
    );

    audit!.log.mockClear();

    const result = await history.rollbackToRevision(
      installed.id,
      1,
      SELF,
      "v2 regression in production",
    );

    // 安装行已恢复到真实 v1 版本与未脱敏的真实配置快照
    expect(installRepo.rows[0].version).toBe("1.0.0");
    expect(installRepo.rows[0].configSnapshot).toEqual({
      timeoutMs: 3000,
      apiKey: "real-v1-secret",
    });

    // 新增一条 revision_no=3, action='rollback' 的修订
    expect(revisionRepo.rows).toHaveLength(3);
    expect(revisionRepo.rows[2]).toMatchObject({
      revisionNo: 3,
      version: "1.0.0",
      action: "rollback",
      actorUserId: "7",
    });
    expect(revisionRepo.rows[2].changeNote).toContain(
      "Rollback to revision #1 (1.0.0): v2 regression in production",
    );

    // 返回视图已脱敏
    expect(result.previousVersion).toBe("2.0.0");
    expect(result.version).toBe("1.0.0");
    expect(result.rolledBackToRevision).toBe(1);
    expect(result.configSnapshot).toEqual({
      timeoutMs: 3000,
      apiKey: "[REDACTED]",
    });
    expect(result.revision.action).toBe("rollback");
    expect(result.revision.revisionNo).toBe(3);

    // 审计日志已记录且不包含原始密钥
    expect(audit!.log).toHaveBeenCalledTimes(1);
    const auditPayload = audit!.log.mock.calls[0][0] as Row;
    expect(auditPayload).toMatchObject({
      userId: 7,
      username: "alice",
      action: "capability.installation.rollback",
      resource: "capability-installation",
      resourceId: installed.id,
    });
    expect(JSON.stringify(auditPayload)).not.toContain("real-v1-secret");
    expect(JSON.stringify(auditPayload)).not.toContain("real-v2-secret");
  });

  it("存量旧安装行首次升级时自动补基线修订 #1，随后追加 #2 upgrade", async () => {
    const { installer, history } = makeHarness({
      capVersion: "2.0.0",
      installSeed: [
        {
          id: "inst-legacy",
          capabilityId: "cap-1",
          version: "1.0.0",
          contentHash: "old-hash",
          scopeType: "user",
          scopeId: "7",
          installedBy: "user:7|alice",
          installedAt: new Date(Date.UTC(2026, 10, 1)),
          enabled: true,
          uninstalledAt: null,
          configSnapshot: { timeoutMs: 2000 },
        },
      ],
    });

    await installer.install(
      "fetcher",
      { scopeType: "user", configSnapshot: { timeoutMs: 5000 } },
      SELF,
    );

    const list = await history.listRevisions("inst-legacy", SELF);
    expect(list.items.map((r) => [r.revisionNo, r.action, r.version])).toEqual([
      [2, "upgrade", "2.0.0"],
      [1, "install", "1.0.0"],
    ]);

    const diff = await history.diffRevisions("inst-legacy", 1, 2, SELF);
    expect(diff.version).toEqual({ changed: true, from: "1.0.0", to: "2.0.0" });
    expect(diff.configDiff.modified).toEqual([
      { path: "timeoutMs", before: 2000, after: 5000, sensitive: false },
    ]);
  });

  it("作用域隔离与异常边界：跨用户 404、已卸载 409、不存在修订 404、审计失败 fail-open", async () => {
    const { cap, installer, history, installRepo, audit } = makeHarness();

    const installed = await installer.install(
      "fetcher",
      { scopeType: "user", configSnapshot: { mode: "a" } },
      SELF,
    );

    // 跨用户访问 list / diff / rollback 均 404 且零写入
    await expect(
      history.listRevisions(installed.id, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_INSTALL_SCOPE_DENIED" });
    await expect(
      history.diffRevisions(installed.id, 1, 1, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_INSTALL_SCOPE_DENIED" });
    await expect(
      history.rollbackToRevision(installed.id, 1, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_INSTALL_SCOPE_DENIED" });

    // ADMIN 可以跨用户读取修订历史
    const adminList = await history.listRevisions(installed.id, ADMIN);
    expect(adminList.total).toBe(1);

    // 不存在的修订号 → 404
    await expect(
      history.diffRevisions(installed.id, 1, 99, SELF),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_VERSION_NOT_FOUND" });
    await expect(
      history.rollbackToRevision(installed.id, 99, SELF),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_VERSION_NOT_FOUND" });

    // 审计写失败时回滚仍成功（fail-open）
    cap.version = "2.0.0";
    await installer.install(
      "fetcher",
      { scopeType: "user", configSnapshot: { mode: "b" } },
      SELF,
    );
    audit!.log.mockRejectedValueOnce(new Error("audit db down"));
    const rolled = await history.rollbackToRevision(installed.id, 1, SELF);
    expect(rolled.version).toBe("1.0.0");

    // 已卸载安装不可回滚 → 409
    installRepo.rows[0].uninstalledAt = new Date();
    await expect(
      history.rollbackToRevision(installed.id, 1, SELF),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_ROLLBACK_CONFLICT" });
  });
});
