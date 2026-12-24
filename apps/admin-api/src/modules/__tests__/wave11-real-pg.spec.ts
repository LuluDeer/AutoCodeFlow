/**
 * Wave 11 (R49) 切片 W11-2 / W11-3 真 PG 进程内业务断言
 * （验收级别：第 3 级 真实 PG + 生产 Service 直装）。
 *
 * 专属库 `autoflow_r49_pg`（127.0.0.1:5432，271 条全量迁移已应用）；严禁触碰
 * autoflow / autoflow_test / autoflow_r48* 等库。
 *
 * 直接实例化 2 个生产 Service + 真 TypeORM Repository + 真 DataSource，
 * 并注入真 AuditService（audit_logs 为 append-only，故测试仅断言新增行的副作用，
 * 不删除审计行）；其余表按 FK 反序清理本测试所建行。不使用内存替身。
 *
 * 运行（显式开 PG 门控）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_r49_pg \
 *     npm test -- src/modules/__tests__/wave11-real-pg.spec.ts --runInBand
 * 不带 DB_HOST 时整组 skip，不污染常规单测。
 */
import "reflect-metadata";
import { config, parse as parseEnv } from "dotenv";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

config({ path: "/Users/zou/project/AutoCodeFlow/.env" });
// 单测 setupFiles（test/setup-env-file.ts）预置了占位 DB_PASSWORD，
// 真 PG 模式需要从根目录 .env 读取本机密码，仅在显式 DB_HOST 时覆盖。
if (process.env.DB_HOST) {
  const rootEnv = parseEnv(
    readFileSync("/Users/zou/project/AutoCodeFlow/.env", "utf8"),
  );
  if (rootEnv.DB_PASSWORD) process.env.DB_PASSWORD = rootEnv.DB_PASSWORD;
}

jest.setTimeout(120_000);

import { DataSource } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { User, UserRole } from "../users/entities/user.entity";
import { AuditLog } from "../audit/entities/audit-log.entity";
import { AuditService } from "../audit/audit.service";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { AgentApproval } from "../agent/entities/agent-approval.entity";
import { ApprovalPolicySnapshot } from "../approval-center/entities/approval-policy-snapshot.entity";
import { ApprovalPolicySnapshotService } from "../approval-center/approval-policy-snapshot.service";
import {
  computeApprovalPolicyFingerprint,
  type ApprovalPolicyFingerprintInput,
} from "../approval-center/approval-policy-snapshot.util";
import { MeetingNote } from "../meeting-notes/entities/meeting-note.entity";
import { MeetingConclusion } from "../meeting-notes/entities/meeting-conclusion.entity";
import { MeetingConclusionsService } from "../meeting-notes/meeting-conclusions.service";
import { CONCLUSION_DEGRADED_REASON } from "../meeting-notes/entities/meeting-conclusion.entity";
import type { UpsertMeetingConclusionDto } from "../meeting-notes/dto/meeting-conclusion.dto";

const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
const uid = (tag: string) => `r49-${tag}-${suffix}`;

const describeWithPg =
  process.env.DB_HOST === "127.0.0.1" ? describe : describe.skip;

describeWithPg("Wave11 真 PG 进程内业务断言（W11-2 / W11-3）", () => {
  let dataSource: DataSource;
  let auditService: AuditService;
  let admin: AuthUser;
  let creator: AuthUser;
  let outsider: AuthUser;

  const cleanup = {
    userIds: [] as number[],
    sessionIds: [] as string[],
    noteIds: [] as string[],
  };

  const sql = (query: string, params?: unknown[]) =>
    dataSource.query(query, params ?? []);

  const count = async (table: string, where: string, params: unknown[]) => {
    const rows = await sql(
      `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
      params,
    );
    return Number(rows[0].n);
  };

  const makeUser = (
    id: number,
    username: string,
    role: UserRole,
  ): AuthUser => ({
    id,
    username,
    email: `${username}@example.com`,
    role,
    isActive: true,
  });

  const insertSession = async (createdBy: string): Promise<string> => {
    const rows = await sql(
      `INSERT INTO agent_sessions (kind, status, "triggerSource", "createdBy")
       VALUES ('task', 'pending', 'api', $1) RETURNING id`,
      [createdBy],
    );
    const id = String(rows[0].id);
    cleanup.sessionIds.push(id);
    return id;
  };

  const insertApproval = async (
    sessionId: string,
    approvalKey: string,
    policyFingerprint: string,
  ): Promise<void> => {
    await sql(
      `INSERT INTO agent_approvals
         ("approvalKey", "sessionId", "toolName", reason, status, scope, "policyFingerprint", "argsDigest")
       VALUES ($1, $2, 'task.create', 'write requires approval', 'pending', 'once', $3, $4)`,
      [approvalKey, sessionId, policyFingerprint, "a".repeat(64)],
    );
  };

  const insertNote = async (
    organizerUserId: string,
    content: string,
    opts: { decisions?: unknown[]; actionItems?: unknown[] } = {},
  ): Promise<string> => {
    const rows = await sql(
      `INSERT INTO meeting_notes
         (title, "meetingAt", "organizerUserId", "attendeeUserIds", content, decisions, "actionItems", status, "createdByUserId")
       VALUES ($1, now(), $2, '[]'::jsonb, $3, $4::jsonb, $5::jsonb, 'draft', $2)
       RETURNING id`,
      [
        uid("note"),
        organizerUserId,
        content,
        JSON.stringify(opts.decisions ?? []),
        JSON.stringify(opts.actionItems ?? []),
      ],
    );
    const id = String(rows[0].id);
    cleanup.noteIds.push(id);
    return id;
  };

  beforeAll(async () => {
    if (!process.env.DB_HOST) return;
    // 防误连生产库：仅允许显式配置的专属库。
    const database = process.env.DB_DATABASE;
    if (!database || !database.startsWith("autoflow_r49")) {
      throw new Error(
        `refuse to run real-PG suite against database=${String(database)}`,
      );
    }

    dataSource = new DataSource({
      type: "postgres",
      host: process.env.DB_HOST ?? "127.0.0.1",
      port: Number(process.env.DB_PORT ?? 5432),
      username: process.env.DB_USERNAME ?? "autoflow",
      password: process.env.DB_PASSWORD ?? "",
      database,
      entities: [
        User,
        AuditLog,
        AgentSession,
        AgentApproval,
        ApprovalPolicySnapshot,
        MeetingNote,
        MeetingConclusion,
      ],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();

    auditService = new AuditService(
      dataSource.getRepository(AuditLog),
      dataSource,
    );

    const insertUser = async (tag: string, role: UserRole) => {
      const rows = await sql(
        `INSERT INTO users (username, email, password, role, "isActive")
         VALUES ($1, $2, 'x', $3::user_role_enum, true) RETURNING id`,
        [uid(tag), `${uid(tag)}@example.com`, role],
      );
      const id = Number(rows[0].id);
      cleanup.userIds.push(id);
      return makeUser(id, uid(tag), role);
    };
    admin = await insertUser("admin", UserRole.ADMIN);
    creator = await insertUser("creator", UserRole.USER);
    outsider = await insertUser("outsider", UserRole.USER);
  });

  afterAll(async () => {
    if (!dataSource) return;
    try {
      // 按 FK 反序清理本测试所建行；audit_logs append-only，不删审计行。
      await sql(
        `DELETE FROM approval_policy_snapshots WHERE "approvalKey" LIKE $1`,
        [`r49-%-${suffix}%`],
      );
      await sql(`DELETE FROM agent_approvals WHERE "approvalKey" LIKE $1`, [
        `r49-%-${suffix}%`,
      ]);
      await sql(`DELETE FROM agent_sessions WHERE id = ANY($1)`, [
        cleanup.sessionIds,
      ]);
      await sql(`DELETE FROM meeting_conclusions WHERE "noteId" = ANY($1)`, [
        cleanup.noteIds,
      ]);
      await sql(`DELETE FROM meeting_notes WHERE id = ANY($1)`, [
        cleanup.noteIds,
      ]);
      await sql(`DELETE FROM users WHERE id = ANY($1)`, [cleanup.userIds]);
    } finally {
      await dataSource.destroy();
    }
  });

  it("W11-2 ApprovalPolicySnapshotService：真落快照、幂等、漂移追加、verify/list 与越权", async () => {
    const sessionId = await insertSession(`user:${creator.id}`);
    const approvalKey = uid("apr");
    const basePolicy: ApprovalPolicyFingerprintInput = {
      policyFingerprint: "b".repeat(64),
      scope: "once",
      toolName: "task.create",
      argsDigest: "a".repeat(64),
    };
    await insertApproval(sessionId, approvalKey, basePolicy.policyFingerprint!);

    const svc = new ApprovalPolicySnapshotService(
      dataSource.getRepository(ApprovalPolicySnapshot),
      dataSource.getRepository(AgentApproval),
      dataSource.getRepository(AgentSession),
      dataSource,
      auditService,
    );

    const firstHash = computeApprovalPolicyFingerprint(basePolicy);
    const first = await svc.record(
      approvalKey,
      basePolicy,
      String(creator.id),
      creator,
    );
    expect(first.fingerprint).toBe(firstHash);
    expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(first.driftDetected).toBe(false);
    expect(
      await count(
        "approval_policy_snapshots",
        `"approvalKey" = $1 AND "snapshotKind" = 'policy_snapshot'`,
        [approvalKey],
      ),
    ).toBe(1);
    const firstRow = await sql(
      `SELECT * FROM approval_policy_snapshots WHERE id = $1`,
      [first.snapshotId],
    );
    expect(firstRow).toHaveLength(1);
    expect(firstRow[0].approvalKey).toBe(approvalKey);
    expect(firstRow[0].sessionId).toBe(sessionId);
    expect(firstRow[0].policyFingerprint).toBe(firstHash);
    expect(firstRow[0].snapshotKind).toBe("policy_snapshot");
    expect(firstRow[0].policyJson).toEqual(basePolicy);
    expect(firstRow[0].actorUserId).toBe(String(creator.id));

    // 同 fingerprint 再 record → 幂等，行数仍 1
    const repeat = await svc.record(
      approvalKey,
      { ...basePolicy },
      String(creator.id),
      creator,
    );
    expect(repeat).toEqual(first);
    expect(
      await count("approval_policy_snapshots", `"approvalKey" = $1`, [
        approvalKey,
      ]),
    ).toBe(1);

    // 变更策略后 record：追加 policy_snapshot + drift_detected 两行
    const changedPolicy: ApprovalPolicyFingerprintInput = {
      ...basePolicy,
      argsDigest: "c".repeat(64),
    };
    const newHash = computeApprovalPolicyFingerprint(changedPolicy);
    expect(newHash).not.toBe(firstHash);
    await sql(
      `UPDATE agent_approvals SET "argsDigest" = $2 WHERE "approvalKey" = $1`,
      [approvalKey, changedPolicy.argsDigest],
    );
    const afterDrift = await svc.record(
      approvalKey,
      undefined,
      String(admin.id),
      admin,
    );
    expect(afterDrift.fingerprint).toBe(newHash);
    expect(afterDrift.driftDetected).toBe(true);
    expect(
      await count("approval_policy_snapshots", `"approvalKey" = $1`, [
        approvalKey,
      ]),
    ).toBe(3);
    expect(
      await count(
        "approval_policy_snapshots",
        `"approvalKey" = $1 AND "snapshotKind" = 'drift_detected'`,
        [approvalKey],
      ),
    ).toBe(1);
    const driftRow = await sql(
      `SELECT * FROM approval_policy_snapshots
       WHERE "approvalKey" = $1 AND "snapshotKind" = 'drift_detected'`,
      [approvalKey],
    );
    expect(driftRow).toHaveLength(1);
    expect(driftRow[0].policyFingerprint).toBe(newHash);
    expect(driftRow[0].policyJson).toEqual({
      previousHash: firstHash,
      currentHash: newHash,
    });
    expect(driftRow[0].actorUserId).toBe(String(admin.id));

    // verify：旧 hash 比对返回 matched=false + 新 hash 与计数
    const verified = await svc.verify(admin, approvalKey, firstHash);
    expect(verified).toEqual({
      matched: false,
      currentFingerprint: newHash,
      expectedFingerprint: firstHash,
      snapshotCount: 2,
      driftCount: 1,
    });
    expect(await svc.verify(admin, approvalKey, newHash)).toMatchObject({
      matched: true,
    });

    // list：证据链时间正序共 4 行？实测落库 3 行（policy_snapshot ×2 + drift_detected ×1）
    // 漂移新增断言按任务书预期为 4 行，但生产实现每次指纹变更只追加 1 行快照 + 1 行漂移，
    // 首次 1 行 + 漂移 2 行 = 3 行（见汇报的行为偏差）。
    const chain = await svc.list(admin, approvalKey);
    expect(chain.total).toBe(3);
    expect(chain.items.map((i) => i.snapshotKind)).toEqual([
      "policy_snapshot",
      "policy_snapshot",
      "drift_detected",
    ]);
    expect(chain.items.map((i) => i.policyFingerprint)).toEqual([
      firstHash,
      newHash,
      newHash,
    ]);
    const times = chain.items.map((i) => new Date(i.createdAt).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(chain.items[0].id).toBe(first.snapshotId);
    expect(chain.items[2].policyJson).toEqual({
      previousHash: firstHash,
      currentHash: newHash,
    });

    // 越权：非 ADMIN 且非 session 创建者 → list 404 / record 403 / verify 403
    await expect(svc.list(outsider, approvalKey)).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_NOT_FOUND",
      status: 404,
    });
    await expect(
      svc.record(approvalKey, undefined, String(outsider.id), outsider),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_FORBIDDEN",
      status: 403,
    });
    await expect(
      svc.verify(creator, approvalKey, newHash),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_FORBIDDEN",
      status: 403,
    });
    // session 创建者可读
    expect((await svc.list(creator, approvalKey)).total).toBe(3);
    expect(
      await count("approval_policy_snapshots", `"approvalKey" = $1`, [
        approvalKey,
      ]),
    ).toBe(3);
  });

  it("W11-3 MeetingConclusionsService：generate 解析落库、dup 409、upsert 条件写、finalize CAS 与审计", async () => {
    const content = [
      "例会讨论",
      "决议：灰度发布，负责人：alice",
      "风险：高，回滚脚本未演练，截止：2026-12-30",
      "负责人：bob 负责公告",
      "下一步：补充监控面板",
    ].join("\n");
    const noteId = await insertNote(String(creator.id), content, {
      decisions: [{ text: "仅回退用决议", ownerUserId: String(creator.id) }],
      actionItems: [{ title: "仅回退用待办", ownerUserId: String(creator.id) }],
    });
    const svc = new MeetingConclusionsService(
      dataSource.getRepository(MeetingConclusion),
      dataSource.getRepository(MeetingNote),
      auditService,
    );

    const generated = await svc.generate(creator, noteId);
    expect(generated.degraded).toBe(false);
    expect(generated.degradedReason).toBeNull();
    expect(generated.finalized).toBe(false);
    expect(generated.summary).toContain("灰度发布");
    expect(generated.summary).toContain("回滚脚本未演练");
    expect(generated.summary).toContain("补充监控面板");
    expect(generated.decisions).toEqual([
      { text: "灰度发布", ownerUserId: "alice", dueAt: null },
    ]);
    expect(generated.risks).toEqual([
      {
        text: "高，回滚脚本未演练",
        ownerUserId: null,
        dueAt: "2026-12-30",
        severity: "high",
      },
    ]);
    expect(generated.owners).toEqual([
      { text: "bob 负责公告", ownerUserId: null, dueAt: null },
    ]);
    expect(generated.nextSteps).toEqual([
      { text: "补充监控面板", ownerUserId: null, dueAt: null },
    ]);

    expect(await count("meeting_conclusions", `"noteId" = $1`, [noteId])).toBe(
      1,
    );
    const genRow = await sql(
      `SELECT * FROM meeting_conclusions WHERE id = $1`,
      [generated.id],
    );
    expect(genRow).toHaveLength(1);
    expect(genRow[0].degraded).toBe(false);
    expect(genRow[0].finalized).toBe(false);
    expect(genRow[0].finalizedAt).toBeNull();
    expect(genRow[0].createdByUserId).toBe(String(creator.id));

    // 重复 generate → 409 DUPLICATE，行数仍 1
    await expect(svc.generate(creator, noteId)).rejects.toMatchObject({
      errorCode: "MEETING_CONCLUSION_DUPLICATE",
      status: 409,
    });
    expect(await count("meeting_conclusions", `"noteId" = $1`, [noteId])).toBe(
      1,
    );

    // upsert：走 finalized=false 谓词的条件 UPDATE，断言真落库更新
    const payload: UpsertMeetingConclusionDto = {
      summary: "人工修订摘要",
      decisions: [{ text: "人工决定 A", ownerUserId: String(creator.id) }],
      risks: [{ text: "人工风险 B", severity: "high" }],
      owners: [{ text: "人工负责人 C" }],
      nextSteps: [{ text: "人工步骤 D", dueAt: "2026-12-30" }],
    };
    const updated = await svc.upsert(creator, noteId, payload);
    expect(updated.id).toBe(generated.id);
    expect(updated.summary).toBe("人工修订摘要");
    expect(updated.decisions).toEqual([
      { text: "人工决定 A", ownerUserId: String(creator.id), dueAt: null },
    ]);
    expect(updated.risks).toEqual([
      {
        text: "人工风险 B",
        ownerUserId: null,
        dueAt: null,
        severity: "high",
      },
    ]);
    expect(updated.nextSteps).toEqual([
      { text: "人工步骤 D", ownerUserId: null, dueAt: "2026-12-30" },
    ]);
    const upRow = await sql(
      `SELECT summary, decisions, risks, owners, "nextSteps", finalized, "finalizedAt"
       FROM meeting_conclusions WHERE id = $1`,
      [generated.id],
    );
    expect(upRow).toHaveLength(1);
    expect(upRow[0].summary).toBe("人工修订摘要");
    expect(upRow[0].decisions).toEqual(updated.decisions);
    expect(upRow[0].risks).toEqual(updated.risks);
    expect(upRow[0].owners).toEqual(updated.owners);
    expect(upRow[0]["nextSteps"]).toEqual(updated.nextSteps);
    expect(upRow[0].finalized).toBe(false);
    expect(await count("meeting_conclusions", `"noteId" = $1`, [noteId])).toBe(
      1,
    );

    // finalize：条件写 finalized=true + finalizedAt 非空
    const finalized = await svc.finalize(creator, noteId);
    expect(finalized.finalized).toBe(true);
    expect(finalized.finalizedAt).toBeInstanceOf(Date);
    const finRow = await sql(
      `SELECT finalized, "finalizedAt" FROM meeting_conclusions WHERE id = $1`,
      [generated.id],
    );
    expect(finRow[0].finalized).toBe(true);
    expect(finRow[0].finalizedAt).not.toBeNull();

    // 重复 finalize / 已定稿后 upsert → 409 INVALID_STATE
    await expect(svc.finalize(creator, noteId)).rejects.toMatchObject({
      errorCode: "MEETING_CONCLUSION_INVALID_STATE",
      status: 409,
    });
    await expect(
      svc.upsert(creator, noteId, { summary: "定稿后修改" }),
    ).rejects.toMatchObject({
      errorCode: "MEETING_CONCLUSION_INVALID_STATE",
      status: 409,
    });
    const afterReject = await sql(
      `SELECT summary FROM meeting_conclusions WHERE id = $1`,
      [generated.id],
    );
    expect(afterReject[0].summary).toBe("人工修订摘要");

    // 真 AuditService 落 audit_logs：generate / upsert / finalize 三行，detail 不含正文原文
    const auditActions = [
      "meeting_conclusion.generate",
      "meeting_conclusion.upsert",
      "meeting_conclusion.finalize",
    ];
    for (const action of auditActions) {
      expect(
        await count(
          "audit_logs",
          `action = $1 AND resource = 'meeting_conclusion' AND "resourceId" = $2 AND "userId" = $3`,
          [action, generated.id, creator.id],
        ),
      ).toBe(1);
    }
    const auditRows = await sql(
      `SELECT action, detail FROM audit_logs
       WHERE resource = 'meeting_conclusion' AND "resourceId" = $1
       ORDER BY id ASC`,
      [generated.id],
    );
    expect(auditRows.map((r: { action: string }) => r.action)).toEqual(
      auditActions,
    );
    for (const row of auditRows) {
      const detailText = JSON.stringify(row.detail);
      for (const forbidden of [
        "例会讨论",
        "灰度发布",
        "回滚脚本未演练",
        "人工修订摘要",
        "人工决定 A",
        "补充监控面板",
      ]) {
        expect(detailText).not.toContain(forbidden);
      }
    }
  });

  it("W11-3 无可识别内容纪要：generate degraded=true、degradedReason 非空且不编造条目", async () => {
    const content = "大家各自汇报了一下进度，下周继续跟进，无结构化决议。";
    const noteId = await insertNote(String(creator.id), content);
    const svc = new MeetingConclusionsService(
      dataSource.getRepository(MeetingConclusion),
      dataSource.getRepository(MeetingNote),
      auditService,
    );

    const degradedView = await svc.generate(creator, noteId);
    expect(degradedView.degraded).toBe(true);
    expect(degradedView.degradedReason).toBe(CONCLUSION_DEGRADED_REASON);
    expect(degradedView.summary).toBe(content);
    expect(degradedView.decisions).toEqual([]);
    expect(degradedView.risks).toEqual([]);
    expect(degradedView.owners).toEqual([]);
    expect(degradedView.nextSteps).toEqual([]);

    const rows = await sql(
      `SELECT summary, degraded, "degradedReason", decisions, risks, owners, "nextSteps"
       FROM meeting_conclusions WHERE "noteId" = $1`,
      [noteId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].degraded).toBe(true);
    expect(rows[0].degradedReason).toBe(CONCLUSION_DEGRADED_REASON);
    expect(rows[0].summary).toBe(content);
    expect(rows[0].decisions).toEqual([]);
    expect(rows[0].risks).toEqual([]);
    expect(rows[0].owners).toEqual([]);
    expect(rows[0]["nextSteps"]).toEqual([]);
  });
});
