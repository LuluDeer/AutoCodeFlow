/**
 * W17-10 · W16-4 审批双人复核 / 会签 —— 真实 PG 进程内业务断言（AGENTS §4.4 第 3 级）。
 *
 * 真 PG（autoflow_w17_verify，286 条迁移）+ 真 Nest DI 的 ApprovalCenterService +
 * 真 AgentApprovalsService + 真 AuditService。逐条核对数据库副作用：
 *   - 首票后 agent_approvals.status 仍 pending、cosignStatus=pending_second、无 granted；
 *   - 同人重复 → APPROVAL_COSIGN_DUPLICATE（码表 409）；
 *   - 第二票后 status=granted、cosignStatus=complete、agent_approval_decisions 恰 2 行；
 *   - reject 路径 → status=denied、decision 行 reject。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ApprovalCenterService } from "../approval-center.service";
import { AgentApprovalsService } from "../../agent/runtime/agent-approvals.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AgentApproval } from "../../agent/entities/agent-approval.entity";
import { AgentApprovalDecision } from "../entities/agent-approval-decision.entity";
import { ApprovalSlaRule } from "../entities/approval-sla-rule.entity";
import { AuditLog } from "../../audit/entities/audit-log.entity";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { APPROVAL_COSIGN_CODES } from "../../../common/errors/catalog/approval-cosign-codes";

function readEnvFile(rel: string): Record<string, string> {
  try {
    const file = path.resolve(__dirname, rel);
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const ADMIN_API_ENV = readEnvFile("../../../../.env");
const ROOT_ENV = readEnvFile("../../../../../../.env");

function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return ADMIN_API_ENV.DB_PASSWORD ?? ROOT_ENV.DB_PASSWORD ?? fromProcess ?? "";
}

function dbHost(): string {
  const raw = process.env.DB_HOST ?? ADMIN_API_ENV.DB_HOST ?? ROOT_ENV.DB_HOST;
  if (!raw || raw === "postgres" || raw === "localhost") return "127.0.0.1";
  return raw;
}

const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? ADMIN_API_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? ADMIN_API_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: process.env.DB_DATABASE ?? "autoflow_w17_verify",
};

const HAS_DB = Boolean(
  process.env.DB_HOST ?? ADMIN_API_ENV.DB_HOST ?? ROOT_ENV.DB_HOST,
);
const describeWithPg = HAS_DB ? describe : describe.skip;

jest.setTimeout(120_000);
const RUN = randomUUID().replace(/-/g, "").slice(0, 10);
const PREFIX = `w17cosign_${RUN}_`;

function actor(id: number, name: string): AuthUser {
  return {
    id,
    username: `${PREFIX}${name}`,
    email: `${PREFIX}${name}@w17.local`,
    role: UserRole.ADMIN,
    isActive: true,
  };
}
const ADMIN_A = actor(94401, "approver_a");
const ADMIN_B = actor(94402, "approver_b");

let moduleRef: TestingModule;
let ds: DataSource;
let svc: ApprovalCenterService;

/** AgentSessionService 读桩：本 spec 只验会签落库，不验会话恢复链路。 */
const sessionStub = {
  findById: jest.fn(async () => null),
  settleToolCallByApprovalId: jest.fn(async () => 0),
  listToolCalls: jest.fn(async () => []),
  findEventSeqByRef: jest.fn(async () => null),
  tryAppendEvent: jest.fn(async () => undefined),
};

async function insertApproval(
  key: string,
  opts: {
    requiredApprovers?: number;
    cosignStatus?: string;
    status?: string;
  } = {},
): Promise<void> {
  await ds.query(
    `INSERT INTO "agent_approvals"
       ("approvalKey","sessionId","toolName","reason","status","requiredApprovers","cosignStatus")
     VALUES ($1,$2,'update_task','w17 cosign acceptance',$3,$4,$5)`,
    [
      key,
      randomUUID(),
      opts.status ?? "pending",
      opts.requiredApprovers ?? 2,
      opts.cosignStatus ?? "none",
    ],
  );
}

async function getApproval(key: string): Promise<any> {
  const rows = await ds.query(
    `SELECT "status","cosignStatus","decidedBy","decidedAt","requiredApprovers"
       FROM "agent_approvals" WHERE "approvalKey" = $1`,
    [key],
  );
  return rows[0];
}

async function getDecisions(key: string): Promise<any[]> {
  return ds.query(
    `SELECT "userId","username","decision","note" FROM "agent_approval_decisions"
      WHERE "approvalKey" = $1 ORDER BY "createdAt" ASC, "id" ASC`,
    [key],
  );
}

async function countAudit(action: string, resourceId: string): Promise<number> {
  const rows = await ds.query(
    `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = $1 AND "resourceId" = $2`,
    [action, resourceId],
  );
  return Number(rows[0]?.n ?? 0);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [
          AgentApproval,
          AgentApprovalDecision,
          ApprovalSlaRule,
          AuditLog,
        ],
        synchronize: false,
        retryAttempts: 1,
      }),
      TypeOrmModule.forFeature([
        AgentApproval,
        AgentApprovalDecision,
        ApprovalSlaRule,
        AuditLog,
      ]),
    ],
    providers: [
      ApprovalCenterService,
      AgentApprovalsService,
      AuditService,
      { provide: AgentSessionService, useValue: sessionStub },
    ],
  }).compile();
  ds = moduleRef.get(DataSource);
  svc = moduleRef.get(ApprovalCenterService);

  await ds.query(
    `DELETE FROM "agent_approval_decisions" WHERE "approvalKey" LIKE $1`,
    [`${PREFIX}%`],
  );
  await ds.query(`DELETE FROM "agent_approvals" WHERE "approvalKey" LIKE $1`, [
    `${PREFIX}%`,
  ]);
});

afterAll(async () => {
  if (!HAS_DB) return;
  await ds.query(
    `DELETE FROM "agent_approval_decisions" WHERE "approvalKey" LIKE $1`,
    [`${PREFIX}%`],
  );
  await ds.query(`DELETE FROM "agent_approvals" WHERE "approvalKey" LIKE $1`, [
    `${PREFIX}%`,
  ]);
  await moduleRef?.close().catch(() => undefined);
});

describeWithPg("W17-10 真 PG：approval-cosign 审批会签", () => {
  const key1 = `${PREFIX}k1`;

  it("第一人批准：status 仍 pending、cosignStatus=pending_second、无 granted、decisions 1 行", async () => {
    await insertApproval(key1);
    const res = await svc.batchDecide(ADMIN_A, {
      decision: "approve",
      items: [{ source: "agent_approval", id: key1 }],
      reason: "w17 first approval note",
    } as any);

    expect(res.succeeded).toBe(1);
    expect(res.failed).toBe(0);
    expect(res.results[0]).toMatchObject({
      ok: true,
      pendingSecond: true,
      approvalProgress: { approved: 1, required: 2 },
    });

    const row = await getApproval(key1);
    expect(row.status).toBe("pending");
    expect(row.cosignStatus).toBe("pending_second");
    expect(row.decidedBy).toBeNull();
    expect(row.decidedAt).toBeNull();

    const decisions = await getDecisions(key1);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      userId: ADMIN_A.id,
      username: ADMIN_A.username,
      decision: "approve",
      note: "w17 first approval note",
    });
    expect(await countAudit("approval_center.cosign_first", key1)).toBe(1);
    expect(await countAudit("approval_center.cosign_complete", key1)).toBe(0);
  });

  it("同人重复批准 → APPROVAL_COSIGN_DUPLICATE（码表 409）且不重复落票", async () => {
    const res = await svc.batchDecide(ADMIN_A, {
      decision: "approve",
      items: [{ source: "agent_approval", id: key1 }],
    } as any);

    expect(res.succeeded).toBe(0);
    expect(res.results[0].ok).toBe(false);
    expect(res.results[0].errorCode).toBe("APPROVAL_COSIGN_DUPLICATE");
    expect(APPROVAL_COSIGN_CODES.APPROVAL_COSIGN_DUPLICATE.status).toBe(409);

    const decisions = await getDecisions(key1);
    expect(decisions).toHaveLength(1);
    const row = await getApproval(key1);
    expect(row.status).toBe("pending");
    expect(row.cosignStatus).toBe("pending_second");
  });

  it("第二人批准：status=granted、cosignStatus=complete、decisions 恰 2 行、detail 2/2", async () => {
    const res = await svc.batchDecide(ADMIN_B, {
      decision: "approve",
      items: [{ source: "agent_approval", id: key1 }],
    } as any);
    expect(res.succeeded).toBe(1);
    expect(res.results[0].ok).toBe(true);

    const row = await getApproval(key1);
    expect(row.status).toBe("granted");
    expect(row.cosignStatus).toBe("complete");
    expect(row.decidedBy).toBe(ADMIN_B.username);
    expect(row.decidedAt).not.toBeNull();

    const decisions = await getDecisions(key1);
    expect(decisions).toHaveLength(2);
    expect(decisions.map((d) => d.username)).toEqual([
      ADMIN_A.username,
      ADMIN_B.username,
    ]);
    expect(decisions.every((d) => d.decision === "approve")).toBe(true);
    expect(await countAudit("approval_center.cosign_complete", key1)).toBe(1);

    const detail = await svc.getCosignDetail(ADMIN_A, key1);
    expect(detail).toMatchObject({
      approvalKey: key1,
      status: "granted",
      cosignStatus: "complete",
      requiredApprovers: 2,
      approvedCount: 2,
      approvalProgress: { approved: 2, required: 2 },
      pendingSecond: false,
    });
    expect(detail.approvedBy).toEqual([ADMIN_A.username, ADMIN_B.username]);
    expect(detail.decisions).toHaveLength(2);
  });

  it("reject 路径：status=denied、decision 行 1 条 reject、cosignStatus 不变、审计 cosign_rejected", async () => {
    const key2 = `${PREFIX}k2`;
    await insertApproval(key2);
    const res = await svc.batchDecide(ADMIN_A, {
      decision: "deny",
      items: [{ source: "agent_approval", id: key2 }],
      reason: "w17 reject note",
    } as any);
    expect(res.succeeded).toBe(1);
    expect(res.results[0].ok).toBe(true);

    const row = await getApproval(key2);
    expect(row.status).toBe("denied");
    expect(row.decidedBy).toBe(ADMIN_A.username);
    expect(row.cosignStatus).toBe("none");
    expect(row.requiredApprovers).toBe(2);

    const decisions = await getDecisions(key2);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      userId: ADMIN_A.id,
      username: ADMIN_A.username,
      decision: "reject",
      note: "w17 reject note",
    });
    expect(await countAudit("approval_center.cosign_rejected", key2)).toBe(1);

    const after = await svc.batchDecide(ADMIN_B, {
      decision: "approve",
      items: [{ source: "agent_approval", id: key2 }],
    } as any);
    expect(after.results[0].ok).toBe(false);
    expect((await getDecisions(key2)).length).toBe(1);
  });

  it("requireCosign：ADMIN 设置 requiredApprovers=2 真写库并写 cosign_required 审计", async () => {
    const key3 = `${PREFIX}k3`;
    await insertApproval(key3, { requiredApprovers: 1, cosignStatus: "none" });
    const out = await svc.requireCosign(ADMIN_A, key3, {
      requiredApprovers: 2,
    } as any);
    expect(out).toEqual({
      approvalKey: key3,
      requiredApprovers: 2,
      cosignStatus: "none",
    });
    const row = await getApproval(key3);
    expect(row.requiredApprovers).toBe(2);
    expect(row.cosignStatus).toBe("none");
    expect(await countAudit("approval_center.cosign_required", key3)).toBe(1);
  });
});
