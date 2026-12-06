/**
 * APPROVAL-PG-CONCURRENCY · 真 PG 进程内集成（验收级别：第 3 级「真实进程内集成」）。
 *
 * 上轮 `audit-approval-idempotency` 的结论停在「单测/内存替身 + 静态源码」：
 * `decide` 的条件 UPDATE（WHERE status='pending'）、`request` 的唯一约束
 * （UQ_agent_approvals_approvalKey）、`consume` 的谓词钉 granted 都是**推断**。
 * 本 spec 用真 PG + 真 TypeORM Repository + 真 `AgentApprovalsService`，在独立
 * schema 里用 Promise.all 并发把三条路径的**引擎行为实测**出来：
 *
 *  1. 同键两次并发 decide(approve) ⇒ 恰好一个 affected=1、一个 affected=0 ⇒
 *     后者抛 409 `AGENT_APPROVAL_ALREADY_DECIDED`；库里该键只有一行 status=granted。
 *  2. 同键两次并发 request ⇒ 真 23505 被唯一约束挡住，request 收敛为既有行；
 *     附裸 INSERT 反证：同键再插必 23505，且夹具 schema 里确有生产同名的唯一索引。
 *  3. 同键两次并发 consume（谓词钉 granted + 指纹）⇒ 恰好一个领取成功，
 *     库里 status=consumed 且 consumedAt 非空。
 *
 * 夹具复用 `batch-write-real-pg.helpers` 的独立 schema（r8pg_<run>）：LIKE 复制
 * `agent_approvals` DDL + 逐字回放 pg_indexes，DataSource 的 search_path 指向夹具
 * schema；afterAll 一把 DROP SCHEMA，不碰 public。不启 Nest/Redis，故属第 3 级
 * 而非第 4 级（浏览器/真机）。
 *
 * Run via:
 *   cd apps/admin-api && NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
 *     npx jest --runInBand --config ./test/jest-e2e.json test/approval-concurrency.e2e-spec.ts
 */
import { createHash, randomUUID } from "node:crypto";
import { AgentApproval } from "../src/modules/agent/entities/agent-approval.entity";
import { AgentApprovalsService } from "../src/modules/agent/runtime/agent-approvals.service";
import {
  SCHEMA,
  db,
  setupFixtureDb,
  teardownFixtureDb,
} from "./batch-write-real-pg.helpers";

/** 与 helper 的 180s 对齐（helper 在模块加载时已设置，这里只是显式声明）。 */
jest.setTimeout(180_000);

type Settled<T> = { ok: true; value: T } | { ok: false; reason: unknown };

/** 用 Promise.all 制造真并发，同时保留每路的成功/失败结果（不用 allSettled 以免 lib 依赖）。 */
function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  return p.then(
    (value) => ({ ok: true as const, value }),
    (reason) => ({ ok: false as const, reason }),
  );
}

/** 只断言业务码与 HTTP 状态：AppError 为 409 会改写原型，不能用 instanceof AppError。 */
function errorCodeOf(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { errorCode?: unknown };
  return typeof e.errorCode === "string" ? e.errorCode : undefined;
}
function httpStatusOf(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { getStatus?: () => unknown };
  if (typeof e.getStatus !== "function") return undefined;
  const n = Number(e.getStatus.call(err));
  return Number.isFinite(n) ? n : undefined;
}
/** PG 错误码：TypeORM 已拷到顶层，仍兼容 driverError 兜底。 */
function pgCodeOf(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { code?: unknown; driverError?: { code?: unknown } };
  if (typeof e.code === "string") return e.code;
  if (typeof e.driverError?.code === "string") return e.driverError.code;
  return undefined;
}

interface ApprovalRow {
  id: string;
  approvalKey: string;
  status: string;
  scope: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  consumedAt: Date | null;
  policyFingerprint: string | null;
}

/** 必须走 raw SQL：按 approvalKey 定位并绕开任何 Repository 层的隐式过滤。 */
async function readRows(approvalKey: string): Promise<ApprovalRow[]> {
  return db.query(
    `SELECT id, "approvalKey", status, scope, "decidedBy", "decidedAt",
            "consumedAt", "policyFingerprint"
       FROM "${SCHEMA}"."agent_approvals" WHERE "approvalKey" = $1`,
    [approvalKey],
  );
}

const FP = `fp-${createHash("sha256")
  .update("approval-concurrency")
  .digest("hex")
  .slice(0, 16)}`;

function requestInput(approvalKey: string, policyFingerprint = FP) {
  return {
    approvalKey,
    sessionId: randomUUID(), // uuid 列：必须是真 UUID
    toolName: "concurrency_probe", // 不在会话级白名单 ⇒ decide 不派生额外行
    reason: "真 PG 并发验收夹具",
    argsDigest: createHash("sha256").update(approvalKey).digest("hex"),
    preview: null,
    policyFingerprint,
  };
}

describe("Agent approvals · real PG concurrency (approvalKey)", () => {
  let service: AgentApprovalsService;

  beforeAll(async () => {
    await setupFixtureDb();
    service = new AgentApprovalsService(db.getRepository(AgentApproval));
  });

  afterAll(async () => {
    await teardownFixtureDb();
  });

  it("同键两次并发 decide(approve)：恰好一个成功、一个 409，库里唯一一行 granted", async () => {
    const key = `apr-cd-${randomUUID()}`;
    await service.request(requestInput(key));

    const [a, b] = await Promise.all([
      settle(service.decide(key, "granted", "admin-a")),
      settle(service.decide(key, "granted", "admin-b")),
    ]);
    const winners = [a, b].filter(
      (r): r is { ok: true; value: AgentApproval } => r.ok,
    );
    const losers = [a, b].filter(
      (r): r is { ok: false; reason: unknown } => !r.ok,
    );

    // 条件 UPDATE WHERE status='pending' 的 CAS：真 PG 下只能有一个 affected=1。
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(errorCodeOf(losers[0].reason)).toBe(
      "AGENT_APPROVAL_ALREADY_DECIDED",
    );
    expect(httpStatusOf(losers[0].reason)).toBe(409);
    expect(winners[0].value.status).toBe("granted");

    const rows = await readRows(key);
    expect(rows).toHaveLength(1); // 不是两行、不是零行
    expect(rows[0].status).toBe("granted");
    expect(rows[0].decidedBy).toBe(winners[0].value.decidedBy);
    expect(rows[0].decidedBy).toMatch(/^admin-[ab]$/);
    expect(rows[0].decidedAt).not.toBeNull();
  });

  it("同键两次并发 request：唯一约束收敛为一行，裸 INSERT 实测 23505", async () => {
    const key = `apr-cr-${randomUUID()}`;
    const input = requestInput(key);

    // 两条独立语句真并发；request 内部把 23505 归因后返回既有行 ⇒ 两路都成功。
    const [a, b] = await Promise.all([
      settle(service.request(input)),
      settle(service.request(input)),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    const rows = await readRows(key);
    expect(rows).toHaveLength(1);
    if (a.ok && b.ok) {
      expect(a.value.id).toBe(b.value.id); // 同一行，不是两张单
      expect(a.value.id).toBe(rows[0].id);
    }
    expect(rows[0].status).toBe("pending");
    expect(rows[0].scope).toBe("once");

    // 反证 1：夹具 schema 里确有生产同名的唯一索引（不是被 LIKE 漏掉）。
    const idx = await db.query(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = $1 AND tablename = 'agent_approvals'
          AND indexname = 'UQ_agent_approvals_approvalKey'`,
      [SCHEMA],
    );
    expect(idx).toHaveLength(1);

    // 反证 2：同键再插一条，真 PG 必须抛 23505（唯一约束是唯一防线）。
    const dupErr = await db
      .getRepository(AgentApproval)
      .insert({ ...input, scope: "once", status: "pending" })
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(pgCodeOf(dupErr)).toBe("23505");
    expect(await readRows(key)).toHaveLength(1);
  });

  it("同键两次并发 consume（谓词钉 granted + 指纹）：恰好一个领取成功", async () => {
    const key = `apr-cc-${randomUUID()}`;
    await service.request(requestInput(key));
    await service.decide(key, "granted", "admin-grant");

    const [a, b] = await Promise.all([
      settle(service.consume(key, FP)),
      settle(service.consume(key, FP)),
    ]);
    const taken = [a, b].filter((r) => r.ok && r.value === true);
    const refused = [a, b].filter((r) => r.ok && r.value === false);

    // status='granted' + 指纹相等的谓词 ⇒ 第二次 affected=0，返回 false（不是抛错）。
    expect(taken).toHaveLength(1);
    expect(refused).toHaveLength(1);

    const rows = await readRows(key);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("consumed");
    expect(rows[0].consumedAt).not.toBeNull();
    expect(rows[0].policyFingerprint).toBe(FP);
  });
});
