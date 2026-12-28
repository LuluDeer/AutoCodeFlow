/**
 * W39-3（r75 P0-3）· 按来源遗忘的摄入接线（第 2 级：内存替身）。
 *
 * 覆盖面：
 *  ① 闸门本身：`isSessionIngestExcluded` 命中/未命中/非 uuid/空串/DB 异常 fail-open；
 *  ② `rememberFact`：已排除会话 → **0 条 memory 行 + 0 条 origin 行** + 一条
 *    `skipped: true` 审计 + 拒绝（不是静默成功）；未排除 → 正常落库 + 血缘；
 *  ③ 幂等：同键二次调用不新增 memory 也不新增 origin；
 *  ④ episode 提炼侧（第二个 origin 写者）：未排除 → episode 落库 + `work_item`
 *    来源行；已排除 → episode 服务一次都不调（0 写）+ 审计；无归属会话 → 只 warn；
 *  ⑤ 两种 origin 写者（`remember` / `work_item`）落在同一张血缘表。
 */
import type { AuditService } from "../../../audit/audit.service";
import type { MemoryEpisodeService } from "../../episode.service";
import { MemoryEpisodeListener } from "../../episode.listener";
import { RememberFactService } from "../../remember-fact.service";
import {
  MEMORY_ID_BY_SOURCE_SQL,
  MEMORY_INGEST_EXCLUSION_LOOKUP_SQL,
  MEMORY_ORIGIN_INSERT_SQL,
  WORK_ITEM_SESSION_LOOKUP_SQL,
  isSessionIngestExcluded,
  normalizeExclusionSessionId,
  writeMemoryOrigin,
} from "../memory-ingest-gate";

const EMP = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const STEP = "33333333-3333-4333-8333-333333333333";
const WORK_ITEM = "44444444-4444-4444-8444-444444444444";
const MEM = "55555555-5555-4555-8555-555555555555";
const EPISODE_MEM = "66666666-6666-4666-8666-666666666666";

type Kind =
  | "gate"
  | "employee"
  | "grant"
  | "dedup"
  | "thread"
  | "insert"
  | "origin"
  | "workItemSession"
  | "memoryById";

interface Call {
  kind: Kind;
  sql: string;
  params: unknown[];
}

/** 只按被测语句的字面形态分类；未知 SQL 直接抛（不许静默吞参数）。 */
function classify(sql: string): Kind {
  if (sql.includes('INSERT INTO "memory_origins"')) return "origin";
  if (sql.includes('FROM "memory_ingest_exclusions"')) return "gate";
  if (sql.includes('FROM "work_item"')) return "workItemSession";
  if (sql.includes('INSERT INTO "memory"')) return "insert";
  if (/FROM "employee_grant"/.test(sql)) return "grant";
  if (/FROM "employee"/.test(sql)) return "employee";
  if (/FROM "agent_thread"/.test(sql)) return "thread";
  if (/SELECT "id" FROM "memory"/.test(sql)) return "memoryById";
  if (/FROM "memory"/.test(sql)) return "dedup";
  throw new Error(`unexpected SQL: ${sql.slice(0, 70)}`);
}

interface FakeDbOptions {
  excludedSessions?: string[];
  dedupRows?: unknown[];
  workItemSession?: string | null;
  episodeMemoryId?: string | null;
  failOrigin?: boolean;
  gateError?: Error;
}

function makeDb(options: FakeDbOptions = {}) {
  const calls: Call[] = [];
  // 去重读要能看到「上一次写进去的行」，否则第二次调用永远命中不了幂等分支。
  const inserted: unknown[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const kind = classify(sql);
    calls.push({ kind, sql, params });
    switch (kind) {
      case "gate":
        if (options.gateError) throw options.gateError;
        return (options.excludedSessions ?? []).includes(String(params[0]))
          ? [{ "?column?": 1 }]
          : [];
      case "employee":
        return [{ id: EMP }];
      case "grant":
        return [{ "?column?": 1 }];
      case "dedup":
        return options.dedupRows ?? [...inserted];
      case "thread":
        return [{ id: STEP }];
      case "insert": {
        const row = {
          id: MEM,
          employeeId: EMP,
          scope: "private",
          kind: "fact",
          content: "结账日固定在每月 5 号",
          createdAt: new Date("2026-12-26T00:00:00Z"),
        };
        inserted.push(row);
        return [row];
      }
      case "origin":
        if (options.failOrigin) throw new Error("memory_origins missing");
        return [];
      case "workItemSession":
        return [
          {
            sessionId:
              options.workItemSession === undefined
                ? SESSION
                : options.workItemSession,
          },
        ];
      case "memoryById": {
        const id =
          options.episodeMemoryId === undefined
            ? EPISODE_MEM
            : options.episodeMemoryId;
        return id ? [{ id }] : [];
      }
    }
  });
  return {
    query,
    calls,
    callsOf: (kind: Kind) => calls.filter((call) => call.kind === kind),
  };
}

function makeRememberService(
  db: ReturnType<typeof makeDb>,
  audit: AuditService | null = null,
): RememberFactService {
  const repo = { manager: { query: db.query } } as never;
  return new RememberFactService(repo, audit);
}

function makeAudit() {
  const log = jest.fn().mockResolvedValue(undefined);
  return { log, service: { log } as unknown as AuditService };
}

function makeListener(
  db: ReturnType<typeof makeDb>,
  episode: { recordWorkItemEpisode: jest.Mock },
  audit: AuditService | null = null,
) {
  const handlers: Array<(payload: unknown) => void> = [];
  const bus = {
    on: jest.fn((_event: string, handler: (payload: unknown) => void) => {
      handlers.push(handler);
    }),
  };
  const listener = new MemoryEpisodeListener(
    episode as unknown as MemoryEpisodeService,
    bus as never,
    { manager: { query: db.query } } as never,
    audit,
  );
  listener.onModuleInit();
  return { listener, handlers };
}

function baseInput() {
  return {
    employeeId: EMP,
    ownerUserId: 7,
    scope: "private" as const,
    kind: "fact" as const,
    text: "结账日固定在每月 5 号",
    sourceSessionId: SESSION,
    sourceStepId: STEP,
  };
}

function terminalPayload() {
  return {
    workItemId: WORK_ITEM,
    employeeId: EMP,
    state: "done",
    occurredAt: "2026-12-26T00:00:00.000Z",
  };
}

/** 让 `void this.recordWithProvenance(...)` 这类不返回 promise 的接线跑完。 */
async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

async function caught(promise: Promise<unknown>): Promise<{
  errorCode?: string;
  message?: string;
}> {
  try {
    await promise;
  } catch (err: unknown) {
    return err as { errorCode?: string; message?: string };
  }
  throw new Error("expected the promise to reject");
}

describe("摄入闸门 · isSessionIngestExcluded（原始 SQL 口径）", () => {
  it("命中排除表 → true；未命中 → false", async () => {
    const db = makeDb({ excludedSessions: [SESSION] });
    await expect(
      isSessionIngestExcluded({ query: db.query }, SESSION),
    ).resolves.toBe(true);
    await expect(
      isSessionIngestExcluded({ query: db.query }, WORK_ITEM),
    ).resolves.toBe(false);
    expect(db.callsOf("gate")[0].params).toEqual([SESSION]);
  });

  it("空串 / 非 uuid 一律 false，且一条 SQL 都不发", async () => {
    const db = makeDb({ excludedSessions: [SESSION] });
    const handle = { query: db.query };
    await expect(isSessionIngestExcluded(handle, "")).resolves.toBe(false);
    await expect(isSessionIngestExcluded(handle, "  ")).resolves.toBe(false);
    await expect(isSessionIngestExcluded(handle, "not-a-uuid")).resolves.toBe(
      false,
    );
    await expect(isSessionIngestExcluded(handle, undefined)).resolves.toBe(
      false,
    );
    expect(db.callsOf("gate")).toHaveLength(0);
  });

  it("排除表读不到（DB 异常）→ fail-open false + warn，不向上抛", async () => {
    const db = makeDb({ gateError: new Error("relation does not exist") });
    const logger = { warn: jest.fn() };
    await expect(
      isSessionIngestExcluded({ query: db.query }, SESSION, logger),
    ).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0][0])).toContain("fail-open");
  });

  it("sessionId 归一：trim 后仍是 uuid 才算候选", () => {
    expect(normalizeExclusionSessionId(` ${SESSION} `)).toBe(SESSION);
    expect(normalizeExclusionSessionId("abc")).toBe("");
    expect(normalizeExclusionSessionId(null)).toBe("");
  });
});

describe("摄入闸门 · 血缘写入与检索侧谓词", () => {
  it("writeMemoryOrigin 写失败只 warn（fail-open），返回 false", async () => {
    const db = makeDb({ failOrigin: true });
    const logger = { warn: jest.fn() };
    await expect(
      writeMemoryOrigin(
        { query: db.query },
        { memoryId: MEM, sessionId: SESSION, sourceType: "remember" },
        logger,
      ),
    ).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(db.callsOf("origin")[0].params).toEqual([
      MEM,
      SESSION,
      "remember",
      null,
    ]);
  });

  it("血缘 INSERT 自身幂等（五元组 WHERE NOT EXISTS），不靠唯一索引", () => {
    expect(MEMORY_ORIGIN_INSERT_SQL).toContain("WHERE NOT EXISTS");
    expect(MEMORY_ORIGIN_INSERT_SQL).toContain(
      '"sourceId" IS NOT DISTINCT FROM $4::varchar',
    );
    expect(MEMORY_ORIGIN_INSERT_SQL).toContain('"memoryId" = $1::uuid');
    // 参数显式 ::类型 —— 否则 PG 在 INSERT…SELECT 的目标列与子查询比较两处推断
    // 冲突时直接报 inconsistent types deduced for parameter（实测踩过）。
    expect(MEMORY_ORIGIN_INSERT_SQL).toContain(
      "SELECT $1::uuid, $2::uuid, NULL::integer, $3::varchar, $4::varchar",
    );
  });

  it("三个语句常量都指向迁移 360/368 的真实列名", () => {
    expect(MEMORY_INGEST_EXCLUSION_LOOKUP_SQL).toContain('"sessionId" = $1');
    expect(MEMORY_ID_BY_SOURCE_SQL).toContain('"source_type" = $1');
    expect(MEMORY_ID_BY_SOURCE_SQL).toContain('"kind" = $3');
    expect(WORK_ITEM_SESSION_LOOKUP_SQL).toContain('"executed_by_session_id"');
  });
});

describe("rememberFact · 已排除会话的摄入被跳过（0 写）", () => {
  it("命中排除表：不写 memory、不写 origin，只落 skipped 审计并拒绝", async () => {
    const db = makeDb({ excludedSessions: [SESSION] });
    const audit = makeAudit();
    const service = makeRememberService(db, audit.service);

    const error = await caught(service.rememberFact(baseInput()));

    expect(error.errorCode).toBe("MEMORY_PROVENANCE_INVALID_INPUT");
    expect(String(error.message)).toContain("按源遗忘");
    expect(db.callsOf("insert")).toHaveLength(0);
    expect(db.callsOf("origin")).toHaveLength(0);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      action: "employee.memory.remember",
      detail: {
        skipped: true,
        reason: "source_session_excluded",
        sourceSessionId: SESSION,
      },
    });
  });

  it("闸门在入参校验之后：非法入参仍是 400 且不发闸门查询", async () => {
    const db = makeDb({ excludedSessions: [SESSION] });
    const service = makeRememberService(db);
    const error = await caught(
      service.rememberFact({ ...baseInput(), text: "   " }),
    );
    expect(error.errorCode).toBe("VALIDATION_FAILED");
    expect(db.callsOf("gate")).toHaveLength(0);
  });
});

describe("rememberFact · 未排除会话正常写 + 血缘", () => {
  it("落一条 memory 行与一条 remember origin（来源会话 + 步骤）", async () => {
    const db = makeDb();
    const audit = makeAudit();
    const service = makeRememberService(db, audit.service);

    const result = await service.rememberFact(baseInput());

    expect(result).toMatchObject({ id: MEM, duplicate: false });
    expect(db.callsOf("insert")).toHaveLength(1);
    expect(db.callsOf("origin")).toHaveLength(1);
    expect(db.callsOf("origin")[0].params).toEqual([
      MEM,
      SESSION,
      "remember",
      STEP,
    ]);
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      detail: { duplicate: false, sourceSessionId: SESSION },
    });
  });

  it("幂等：同键二次调用 0 条新 memory、0 条新 origin", async () => {
    const db = makeDb();
    const service = makeRememberService(db);

    await service.rememberFact(baseInput());
    const second = await service.rememberFact(baseInput());

    expect(second).toMatchObject({ id: MEM, duplicate: true });
    expect(db.callsOf("insert")).toHaveLength(1);
    expect(db.callsOf("origin")).toHaveLength(1);
  });
});

describe("episode 提炼 · 第二个 origin 写者", () => {
  it("未排除：episode 落库 + 写 work_item 来源行", async () => {
    const db = makeDb();
    const episode = {
      recordWorkItemEpisode: jest.fn().mockResolvedValue(undefined),
    };
    const audit = makeAudit();
    const { handlers } = makeListener(db, episode, audit.service);

    handlers[0](terminalPayload());
    await flush();

    expect(episode.recordWorkItemEpisode).toHaveBeenCalledTimes(1);
    expect(db.callsOf("origin")).toHaveLength(1);
    expect(db.callsOf("origin")[0].params).toEqual([
      EPISODE_MEM,
      SESSION,
      "work_item",
      WORK_ITEM,
    ]);
    expect(db.callsOf("workItemSession")[0].params).toEqual([WORK_ITEM]);
    expect(db.callsOf("memoryById")[0].params).toEqual([
      "work_item",
      WORK_ITEM,
      "episode",
    ]);
  });

  it("已排除：episode 服务一次都不调（0 写 memory、0 写血缘）+ skipped 审计", async () => {
    const db = makeDb({ excludedSessions: [SESSION] });
    const episode = {
      recordWorkItemEpisode: jest.fn().mockResolvedValue(undefined),
    };
    const audit = makeAudit();
    const { handlers } = makeListener(db, episode, audit.service);

    handlers[0](terminalPayload());
    await flush();

    expect(episode.recordWorkItemEpisode).not.toHaveBeenCalled();
    expect(db.callsOf("insert")).toHaveLength(0);
    expect(db.callsOf("origin")).toHaveLength(0);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      action: "employee.memory.episode",
      detail: {
        skipped: true,
        reason: "source_session_excluded",
        workItemId: WORK_ITEM,
        sourceSessionId: SESSION,
      },
    });
  });

  it("无归属会话：episode 照常写，但不写血缘（sessionId 是 NOT NULL uuid）", async () => {
    const db = makeDb({ workItemSession: null });
    const episode = {
      recordWorkItemEpisode: jest.fn().mockResolvedValue(undefined),
    };
    const { handlers } = makeListener(db, episode);

    handlers[0](terminalPayload());
    await flush();

    expect(episode.recordWorkItemEpisode).toHaveBeenCalledTimes(1);
    expect(db.callsOf("origin")).toHaveLength(0);
  });

  it("两种写者的 origin 落在同一张血缘表（remember / work_item）", async () => {
    const db = makeDb();
    const remember = makeRememberService(db);
    await remember.rememberFact(baseInput());

    const episode = {
      recordWorkItemEpisode: jest.fn().mockResolvedValue(undefined),
    };
    const { handlers } = makeListener(db, episode);
    handlers[0](terminalPayload());
    await flush();

    const sourceTypes = db.callsOf("origin").map((call) => call.params[2]);
    expect(sourceTypes).toEqual(["remember", "work_item"]);
  });
});
