import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  CONCLUSION_DEGRADED_REASON,
  MeetingConclusion,
  type MeetingConclusionItem,
  type MeetingConclusionRisk,
} from "../entities/meeting-conclusion.entity";
import type { MeetingNote } from "../entities/meeting-note.entity";
import { MeetingNotesError } from "../meeting-notes.errors";
import {
  MeetingConclusionsService,
  extractConclusionFromNote,
} from "../meeting-conclusions.service";
import type { UpsertMeetingConclusionDto } from "../dto/meeting-conclusion.dto";

/**
 * W11-3 会议结构化结论服务单测（假仓储 + 假 AuditService，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 规则提取：关键词识别 / 回退 decisions+actionItems / 降级不编造；
 *  (b) upsert 校验：空 summary、非法条目文本、非法 severity、定稿后 409；
 *  (c) finalize CAS：条件写 affected=0 → 409，重复定稿 409，成功写 finalizedAt；
 *  (d) 权限：参与人可读但不可写 403，外部用户 404，ADMIN 可写；
 *  (e) 错误码：DUPLICATE / NOT_FOUND / FORBIDDEN / INVALID_STATE / INVALID_CONTENT；
 *  (f) 审计 fail-open：AuditService 抛错不阻断业务写。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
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
const OUTSIDER: AuthUser = {
  id: 9,
  username: "outsider",
  email: "out@x",
  role: UserRole.USER,
  isActive: true,
};

const NOTE_ID = "11111111-1111-4111-8111-111111111111";
const CONCLUSION_ID = "22222222-2222-4222-8222-222222222222";
const baseDate = new Date("2026-12-24T10:00:00Z");

function seedNote(overrides: Partial<MeetingNote> = {}): MeetingNote {
  return {
    id: NOTE_ID,
    title: "周会",
    meetingAt: baseDate,
    organizerUserId: String(ALICE.id),
    attendeeUserIds: [String(BOB.id)],
    agenda: "议程",
    content: null,
    decisions: [],
    actionItems: [],
    status: "draft",
    createdByUserId: String(ALICE.id),
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function makeConclusion(
  overrides: Partial<MeetingConclusion> = {},
): MeetingConclusion {
  return {
    id: CONCLUSION_ID,
    noteId: NOTE_ID,
    summary: "照常推进",
    decisions: [],
    risks: [],
    owners: [],
    nextSteps: [],
    degraded: false,
    degradedReason: null,
    finalized: false,
    finalizedAt: null,
    createdByUserId: String(ALICE.id),
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function makeEnv(
  seedNotes: MeetingNote[] = [seedNote()],
  seedConclusions: MeetingConclusion[] = [],
  auditImpl?: jest.Mock,
) {
  const noteRows = seedNotes.map((row) => ({ ...row }));
  const conclusionRows = seedConclusions.map((row) => ({ ...row }));

  let updateAffected = 1;
  const conclusions = {
    rows: conclusionRows,
    findOne: jest.fn(
      async ({ where }: { where: { noteId?: string; id?: string } }) =>
        conclusionRows.find((row) =>
          where.id ? row.id === where.id : row.noteId === where.noteId,
        ) ?? null,
    ),
    create: jest.fn((input: Partial<MeetingConclusion>) => ({
      ...makeConclusion(),
      ...input,
    })),
    update: jest.fn(
      async (
        { id }: { id: string; finalized?: boolean },
        patch: Partial<MeetingConclusion>,
      ) => {
        const row = conclusionRows.find((r) => r.id === id);
        if (row) Object.assign(row, patch);
        return { affected: row ? 1 : 0 };
      },
    ),

    save: jest.fn(async (row: MeetingConclusion) => {
      const index = conclusionRows.findIndex((r) => r.noteId === row.noteId);
      if (index >= 0) conclusionRows[index] = row;
      else conclusionRows.push(row);
      return row;
    }),
    createQueryBuilder: jest.fn(() => ({
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => {
        if (!updateAffected) return { affected: 0 };
        const row = conclusionRows.find((r) => r.noteId === NOTE_ID);
        if (row) {
          row.finalized = true;
          row.finalizedAt = new Date();
        }
        return { affected: updateAffected };
      }),
    })),
    setUpdateAffected: (value: number) => {
      updateAffected = value;
    },
  };
  const notes = {
    findOne: jest.fn(
      async ({ where }: { where: { id?: string } }) =>
        noteRows.find((row) => row.id === where.id) ?? null,
    ),
  };
  const audit = {
    log:
      auditImpl ??
      jest.fn(async () => {
        /* noop */
      }),
  };
  const service = new MeetingConclusionsService(
    conclusions as never,
    notes as never,
    audit as never,
  );
  return { service, conclusions, notes, audit };
}

async function expectErrorCode(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as { errorCode?: string; getStatus?: () => number } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
}

describe("extractConclusionFromNote (纯函数规则)", () => {
  it("逐行识别关键词：决议 / 风险 / 负责人 / 下一步，并附严重度与标注", () => {
    const view = extractConclusionFromNote(
      seedNote({
        content: [
          "例会讨论",
          "决议：灰度发布，负责人：alice",
          "风险：高，回滚脚本未演练，截止：2026-12-30",
          "负责人：bob 负责公告",
          "下一步：补充监控面板",
        ].join("\n"),
      }),
    );

    expect(view.degraded).toBe(false);
    expect(view.degradedReason).toBeNull();
    expect(view.decisions).toEqual([
      { text: "灰度发布", ownerUserId: "alice", dueAt: null },
    ]);
    expect(view.risks).toEqual([
      {
        text: "高，回滚脚本未演练",
        ownerUserId: null,
        dueAt: "2026-12-30",
        severity: "high",
      },
    ]);
    expect(view.owners).toEqual([
      { text: "bob 负责公告", ownerUserId: null, dueAt: null },
    ]);
    expect(view.nextSteps).toEqual([
      { text: "补充监控面板", ownerUserId: null, dueAt: null },
    ]);
    expect(view.summary).toContain("灰度发布");
  });

  it("内容无关键词时回退到 decisions + actionItems，且不编造新文本", () => {
    const view = extractConclusionFromNote(
      seedNote({
        content: "本次只是常规进度同步，没有逐行标记。",
        decisions: [{ text: "维持现有排期", ownerUserId: "2" }],
        actionItems: [
          {
            title: "整理发布清单",
            ownerUserId: "3",
            dueAt: "2026-12-28",
            taskId: null,
          },
        ],
      }),
    );

    expect(view.degraded).toBe(false);
    expect(view.decisions).toEqual([
      { text: "维持现有排期", ownerUserId: "2", dueAt: null },
    ]);
    expect(view.nextSteps).toEqual([
      {
        text: "整理发布清单",
        ownerUserId: "3",
        dueAt: "2026-12-28",
      },
    ]);
    expect(view.risks).toEqual([]);
    expect(view.owners).toEqual([]);
  });

  it("原文无可解析结论时降级：degraded=true 且摘要仅截断原文，不编造条目", () => {
    const raw = "大家各自汇报了一下进度，下周继续跟进。".repeat(40);
    const view = extractConclusionFromNote(seedNote({ content: raw }));

    expect(view.degraded).toBe(true);
    expect(view.degradedReason).toBe(CONCLUSION_DEGRADED_REASON);
    expect(view.summary).toBe(raw.slice(0, 600));
    expect(view.decisions).toEqual([]);
    expect(view.risks).toEqual([]);
    expect(view.owners).toEqual([]);
    expect(view.nextSteps).toEqual([]);
  });
});

describe("MeetingConclusionsService", () => {
  it("generate 成功落库并写审计；同一 noteId 重复生成 409 DUPLICATE", async () => {
    const { service, conclusions, audit } = makeEnv([
      seedNote({ content: "决议：按计划上线\n风险：中，依赖外部接口" }),
    ]);

    const view = await service.generate(ALICE, NOTE_ID);
    expect(view.noteId).toBe(NOTE_ID);
    expect(view.finalized).toBe(false);
    expect(view.decisions[0].text).toBe("按计划上线");
    expect(view.risks[0].severity).toBe("medium");
    expect(conclusions.rows).toHaveLength(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "meeting_conclusion.generate",
        resource: "meeting_conclusion",
        resourceId: view.id,
      }),
    );

    await expectErrorCode(
      service.generate(ALICE, NOTE_ID),
      "MEETING_CONCLUSION_DUPLICATE",
      409,
    );
    expect(conclusions.rows).toHaveLength(1);
  });

  it("generate 降级时保存 degraded 标记与原因，不编造条目", async () => {
    const { service } = makeEnv([
      seedNote({ content: "闲聊记录，无结构化结论" }),
    ]);

    const view = await service.generate(ALICE, NOTE_ID);
    expect(view.degraded).toBe(true);
    expect(view.degradedReason).toBe(CONCLUSION_DEGRADED_REASON);
    expect(view.summary).toBe("闲聊记录，无结构化结论");
    expect(view.decisions).toEqual([]);
  });

  it("upsert 空 summary / 空条目 text / 非法 severity → 400 INVALID_CONTENT", async () => {
    const { service, conclusions } = makeEnv();

    await expectErrorCode(
      service.upsert(ALICE, NOTE_ID, { summary: "   " }),
      "MEETING_CONCLUSION_INVALID_CONTENT",
      400,
    );
    await expectErrorCode(
      service.upsert(ALICE, NOTE_ID, {
        summary: "有效摘要",
        nextSteps: [{ text: "" }],
      }),
      "MEETING_CONCLUSION_INVALID_CONTENT",
      400,
    );
    await expectErrorCode(
      service.upsert(ALICE, NOTE_ID, {
        summary: "有效摘要",
        risks: [{ text: "风险", severity: "critical" as never }],
      }),
      "MEETING_CONCLUSION_INVALID_CONTENT",
      400,
    );
    expect(conclusions.save).not.toHaveBeenCalled();
  });

  it("upsert 创建 / 更新结论并写审计；定稿后改 → 409 INVALID_STATE", async () => {
    const { service, conclusions, audit } = makeEnv();
    const payload: UpsertMeetingConclusionDto = {
      summary: "摘要一",
      decisions: [{ text: "决定 A", ownerUserId: "2" }],
      risks: [{ text: "风险 B", severity: "high" }] as MeetingConclusionRisk[],
      owners: [{ text: "负责人 C" }] as MeetingConclusionItem[],
      nextSteps: [{ text: "步骤 D", dueAt: "2026-12-30" }],
    };

    const created = await service.upsert(ALICE, NOTE_ID, payload);
    expect(created.summary).toBe("摘要一");
    expect(created.risks[0].severity).toBe("high");
    expect(audit.log).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "meeting_conclusion.upsert" }),
    );

    const updated = await service.upsert(ALICE, NOTE_ID, {
      ...payload,
      summary: "摘要二",
      degradedReason: "人工补充",
    });
    expect(updated.id).toBe(created.id);
    expect(updated.summary).toBe("摘要二");
    expect(updated.degraded).toBe(true);
    expect(conclusions.rows).toHaveLength(1);

    await service.finalize(ALICE, NOTE_ID);
    await expectErrorCode(
      service.upsert(ALICE, NOTE_ID, { summary: "定稿后修改" }),
      "MEETING_CONCLUSION_INVALID_STATE",
      409,
    );
    expect(conclusions.rows[0].summary).toBe("摘要二");
  });

  it("finalize CAS：affected=0 → 409；成功写 finalizedAt；重复定稿 409", async () => {
    const { service, conclusions, audit } = makeEnv(
      [seedNote()],
      [makeConclusion()],
    );
    conclusions.setUpdateAffected(0);
    await expectErrorCode(
      service.finalize(ALICE, NOTE_ID),
      "MEETING_CONCLUSION_INVALID_STATE",
      409,
    );

    conclusions.setUpdateAffected(1);
    const finalized = await service.finalize(ALICE, NOTE_ID);
    expect(finalized.finalized).toBe(true);
    expect(finalized.finalizedAt).toBeInstanceOf(Date);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "meeting_conclusion.finalize" }),
    );

    await expectErrorCode(
      service.finalize(ALICE, NOTE_ID),
      "MEETING_CONCLUSION_INVALID_STATE",
      409,
    );
  });

  it("权限：参与人可读但不可写 403；外部用户 404；ADMIN 可写", async () => {
    const { service } = makeEnv([seedNote()], [makeConclusion()]);

    await expect(service.get(BOB, NOTE_ID)).resolves.toMatchObject({
      noteId: NOTE_ID,
    });
    await expectErrorCode(
      service.upsert(BOB, NOTE_ID, { summary: "参与人改" }),
      "MEETING_CONCLUSION_FORBIDDEN",
      403,
    );
    await expectErrorCode(
      service.generate(BOB, NOTE_ID),
      "MEETING_CONCLUSION_FORBIDDEN",
      403,
    );
    await expectErrorCode(
      service.finalize(BOB, NOTE_ID),
      "MEETING_CONCLUSION_FORBIDDEN",
      403,
    );

    await expectErrorCode(
      service.get(OUTSIDER, NOTE_ID),
      "MEETING_CONCLUSION_NOT_FOUND",
      404,
    );
    await expectErrorCode(
      service.generate(OUTSIDER, NOTE_ID),
      "MEETING_CONCLUSION_NOT_FOUND",
      404,
    );

    await expect(
      service.upsert(ADMIN, NOTE_ID, { summary: "管理员改" }),
    ).resolves.toMatchObject({ summary: "管理员改" });
  });

  it("get：结论尚未生成 → 404 NOT_FOUND；finalize 时缺失同样 404", async () => {
    const { service } = makeEnv([seedNote()], []);

    await expectErrorCode(
      service.get(ALICE, NOTE_ID),
      "MEETING_CONCLUSION_NOT_FOUND",
      404,
    );
    await expectErrorCode(
      service.finalize(ALICE, NOTE_ID),
      "MEETING_CONCLUSION_NOT_FOUND",
      404,
    );
  });

  it("审计 fail-open：AuditService 抛错不阻断 generate / upsert / finalize", async () => {
    const failingAudit = jest.fn(async () => {
      throw new Error("audit boom");
    });
    const { service, conclusions } = makeEnv(
      [seedNote({ content: "决议：保留审计失败也成功" })],
      [],
      failingAudit,
    );

    await expect(service.generate(ALICE, NOTE_ID)).resolves.toMatchObject({
      summary: "保留审计失败也成功",
    });
    await expect(
      service.upsert(ALICE, NOTE_ID, { summary: "再改一次" }),
    ).resolves.toMatchObject({ summary: "再改一次" });
    await expect(service.finalize(ALICE, NOTE_ID)).resolves.toMatchObject({
      finalized: true,
    });
    expect(conclusions.rows).toHaveLength(1);
    expect(failingAudit).toHaveBeenCalledTimes(3);
  });

  it("错误码分片与 HTTP 状态一致（5 个码）", () => {
    const cases: Array<[string, number]> = [
      ["MEETING_CONCLUSION_NOT_FOUND", 404],
      ["MEETING_CONCLUSION_FORBIDDEN", 403],
      ["MEETING_CONCLUSION_INVALID_STATE", 409],
      ["MEETING_CONCLUSION_INVALID_CONTENT", 400],
      ["MEETING_CONCLUSION_DUPLICATE", 409],
    ];
    for (const [code, status] of cases) {
      const err = new MeetingNotesError(code, { reason: "check" });
      expect(err.errorCode).toBe(code);
      expect(err.getStatus()).toBe(status);
    }
  });
});
