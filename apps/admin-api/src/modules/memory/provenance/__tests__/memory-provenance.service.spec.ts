import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { MemoryIngestExclusion } from "../entities/memory-ingest-exclusion.entity";
import type { MemoryOrigin } from "../entities/memory-origin.entity";
import { MemoryProvenanceService } from "../memory-provenance.service";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const M1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const M3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

type Where = Record<string, unknown>;

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (
    expected !== null &&
    typeof expected === "object" &&
    "_type" in (expected as object)
  ) {
    const op = expected as { _type?: string; _value?: unknown };
    if (op._type === "in") return (op._value as unknown[]).includes(actual);
    if (op._type === "not") return !matchesValue(actual, op._value);
  }
  return actual === expected;
}

function matches(row: object, where: Where | undefined): boolean {
  return Object.entries(where ?? {}).every(([key, value]) =>
    matchesValue((row as Record<string, unknown>)[key], value),
  );
}

class FakeOriginRepository {
  rows: MemoryOrigin[] = [];
  private next = 1;

  create(values: Partial<MemoryOrigin>): MemoryOrigin {
    const row = {
      id: `origin-${this.next++}`,
      memoryId: "",
      sessionId: "",
      messageSeq: null,
      sourceType: "message",
      sourceId: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      ...values,
    } as MemoryOrigin;
    return row;
  }

  async save(row: MemoryOrigin): Promise<MemoryOrigin> {
    if (!this.rows.includes(row)) this.rows.push(row);
    return row;
  }

  async find(options?: { where?: Where }): Promise<MemoryOrigin[]> {
    return this.rows.filter((row) => matches(row, options?.where));
  }
}

class FakeExclusionRepository {
  rows: MemoryIngestExclusion[] = [];
  private next = 1;

  /**
   * `isExcluded` 自 W39-3 起委派给摄入侧共用闸门（`isSessionIngestExcluded`，
   * 走 `manager.query`）。替身按同一条谓词应答，未知 SQL 照旧抛错。
   */
  manager = {
    query: async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
      if (!sql.includes('"memory_ingest_exclusions"')) {
        throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
      }
      return this.rows
        .filter((row) => row.sessionId === params[0])
        .map(() => ({ "?column?": 1 }));
    },
  };

  create(values: Partial<MemoryIngestExclusion>): MemoryIngestExclusion {
    return {
      id: `exclusion-${this.next++}`,
      sessionId: "",
      reason: null,
      createdBy: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      ...values,
    } as MemoryIngestExclusion;
  }

  async save(row: MemoryIngestExclusion): Promise<MemoryIngestExclusion> {
    this.rows.push(row);
    return row;
  }

  async findOne(options?: {
    where?: Where;
  }): Promise<MemoryIngestExclusion | null> {
    return this.rows.find((row) => matches(row, options?.where)) ?? null;
  }

  async find(): Promise<MemoryIngestExclusion[]> {
    return [...this.rows];
  }
}

class FakeMemoryRepository {
  rows: Array<{ id: string; status: string }> = [];
  updateCalls: Array<{ criteria: unknown; patch: unknown }> = [];

  seed(id: string, status = "active"): void {
    this.rows.push({ id, status });
  }

  async update(
    criteria: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    this.updateCalls.push({ criteria, patch });
    let affected = 0;
    for (const row of this.rows) {
      if (matches(row, criteria)) {
        Object.assign(row, patch);
        affected += 1;
      }
    }
    return { affected };
  }
}

function setup() {
  const origins = new FakeOriginRepository();
  const exclusions = new FakeExclusionRepository();
  const memories = new FakeMemoryRepository();
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const service = new MemoryProvenanceService(
    origins as never,
    exclusions as never,
    memories as never,
    audit as never,
  );
  return { origins, exclusions, memories, audit, service };
}

function seedOrigin(
  origins: FakeOriginRepository,
  memoryId: string,
  sessionId: string,
  messageSeq: number | null = 1,
): MemoryOrigin {
  const row = origins.create({
    memoryId,
    sessionId,
    messageSeq,
    sourceType: "message",
    sourceId: `msg-${messageSeq ?? "x"}`,
  });
  origins.rows.push(row);
  return row;
}

describe("MemoryProvenanceService · recordOrigin / listOrigins", () => {
  it("recordOrigin 写入 origin row（字段齐全）", async () => {
    const { origins, service } = setup();
    const view = await service.recordOrigin(M1, {
      sessionId: S1,
      messageSeq: 7,
      sourceType: "message",
      sourceId: "msg-7",
    });
    expect(view).toMatchObject({
      memoryId: M1,
      sessionId: S1,
      messageSeq: 7,
      sourceType: "message",
      sourceId: "msg-7",
    });
    expect(view.id).toBeTruthy();
    expect(view.createdAt).toBeInstanceOf(Date);
    expect(origins.rows).toHaveLength(1);
  });

  it("recordOrigin 同五元组幂等（不重复插），不同来源各自成行", async () => {
    const { origins, service } = setup();
    const first = await service.recordOrigin(M1, {
      sessionId: S1,
      messageSeq: 7,
      sourceType: "message",
    });
    const again = await service.recordOrigin(M1, {
      sessionId: S1,
      messageSeq: 7,
      sourceType: "message",
    });
    expect(again.id).toBe(first.id);
    expect(origins.rows).toHaveLength(1);

    await service.recordOrigin(M1, {
      sessionId: S2,
      messageSeq: 7,
      sourceType: "message",
    });
    expect(origins.rows).toHaveLength(2);
  });

  it("listOrigins 只返回该 memoryId 的 origin 并规范排序", async () => {
    const { origins, service } = setup();
    seedOrigin(origins, M2, S1, 1);
    seedOrigin(origins, M1, S2, 2);
    seedOrigin(origins, M1, S1, 1);

    const list = await service.listOrigins(M1);
    expect(
      list.map((r) => `${r.memoryId}/${r.sessionId}/${r.messageSeq}`),
    ).toEqual([`${M1}/${S1}/1`, `${M1}/${S2}/2`]);
  });
});

describe("MemoryProvenanceService · forgetBySession dry-run", () => {
  it("dryRun 只预览：返回命中数与 memoryIds，不 update / 不写 exclusion", async () => {
    const { origins, exclusions, memories, audit, service } = setup();
    seedOrigin(origins, M1, S1, 1);
    seedOrigin(origins, M1, S1, 2);
    seedOrigin(origins, M2, S1, 1);
    seedOrigin(origins, M3, S2, 1);
    memories.seed(M1);
    memories.seed(M2);
    memories.seed(M3);

    const result = await service.forgetBySession(
      S1,
      { dryRun: true, reason: "测试预览" },
      ADMIN,
    );

    expect(result).toEqual({
      dryRun: true,
      matchedOrigins: 3,
      memoryIds: [M1, M2].sort(),
      forgotten: 0,
      excluded: false,
    });
    expect(memories.updateCalls).toHaveLength(0);
    expect(memories.rows.every((r) => r.status === "active")).toBe(true);
    expect(exclusions.rows).toHaveLength(0);
    expect(audit.log).not.toHaveBeenCalled();
    await expect(service.isExcluded(S1)).resolves.toBe(false);
  });
});

describe("MemoryProvenanceService · forgetBySession 真删与幂等", () => {
  it("非 dry 把命中 memory 置 archived、写唯一 exclusion，isExcluded 变 true", async () => {
    const { origins, exclusions, memories, audit, service } = setup();
    seedOrigin(origins, M1, S1, 1);
    seedOrigin(origins, M2, S1, 2);
    seedOrigin(origins, M3, S2, 1);
    memories.seed(M1);
    memories.seed(M2);
    memories.seed(M3);

    const result = await service.forgetBySession(
      S1,
      { reason: "合规要求" },
      ADMIN,
    );

    expect(result).toEqual({
      dryRun: false,
      matchedOrigins: 2,
      memoryIds: [M1, M2].sort(),
      forgotten: 2,
      excluded: true,
    });
    expect(memories.rows.find((r) => r.id === M1)?.status).toBe("archived");
    expect(memories.rows.find((r) => r.id === M2)?.status).toBe("archived");
    expect(memories.rows.find((r) => r.id === M3)?.status).toBe("active");
    expect(exclusions.rows).toHaveLength(1);
    expect(exclusions.rows[0]).toMatchObject({
      sessionId: S1,
      reason: "合规要求",
      createdBy: "user:admin",
    });
    await expect(service.isExcluded(S1)).resolves.toBe(true);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it("再次调用幂等：不再 update、不再插 exclusion、forgotten=0", async () => {
    const { origins, exclusions, memories, service } = setup();
    seedOrigin(origins, M1, S1, 1);
    memories.seed(M1);

    const first = await service.forgetBySession(S1, {}, ADMIN);
    expect(first.forgotten).toBe(1);
    const callsAfterFirst = memories.updateCalls.length;

    const second = await service.forgetBySession(S1, {}, ADMIN);
    expect(second).toEqual({
      dryRun: false,
      matchedOrigins: 1,
      memoryIds: [M1],
      forgotten: 0,
      excluded: true,
    });
    expect(memories.updateCalls.length).toBe(callsAfterFirst);
    expect(exclusions.rows).toHaveLength(1);
    await expect(service.isExcluded(S1)).resolves.toBe(true);
  });

  it("listExclusions 返回已排除会话的视图（字段齐全）", async () => {
    const { origins, memories, service } = setup();
    seedOrigin(origins, M1, S1, 1);
    memories.seed(M1);
    await service.forgetBySession(S1, { reason: "原因" }, ADMIN);

    const rows = await service.listExclusions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sessionId: S1,
      reason: "原因",
      createdBy: "user:admin",
    });
  });

  it("入参不合法时抛内存来源错误码", async () => {
    const { service } = setup();
    await expect(
      service.recordOrigin(M1, { sessionId: "", sourceType: "message" }),
    ).rejects.toMatchObject({ errorCode: "MEMORY_PROVENANCE_INVALID_INPUT" });
    await expect(
      service.recordOrigin(M1, {
        sessionId: S1,
        sourceType: "x".repeat(33),
      }),
    ).rejects.toMatchObject({ errorCode: "MEMORY_PROVENANCE_INVALID_INPUT" });
  });
});
