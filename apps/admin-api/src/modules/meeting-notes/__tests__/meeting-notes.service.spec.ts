import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { TaskStatus, TaskTriggerType } from "../../task/entities/task.entity";
import { MeetingNotesService } from "../meeting-notes.service";
import type { MeetingNote } from "../entities/meeting-note.entity";

/**
 * W6-10 会议纪要与行动项服务单测（假仓储 + 假 TaskService，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 非参与者读 → 404（不泄露存在性）；参与人可见；
 *  (b) 已完成（final）后改内容 → 409，重复完成同样 409；
 *  (c) 行动项 index 越界 / 非法 → 400 INDEX_OUT_OF_RANGE；
 *  (d) 创建任务失败 → 500 稳定码 TASK_CREATE_FAILED，纪要原样保留（不保存）；
 *  (e) 创建任务成功 → 回填 taskId，任务以 manual + paused 建；
 *  (f) 参与人非管理者 → 403 FORBIDDEN；
 *  (g) 导出 Markdown 含决议、行动项与任务链接。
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

const NOTE_ID = "11111111-1111-4111-8111-111111111111";
const TASK_ID = "22222222-2222-4222-8222-222222222222";
const baseDate = new Date("2026-12-24T10:00:00Z");

function seedNote(overrides: Partial<MeetingNote> = {}): MeetingNote {
  return {
    id: NOTE_ID,
    title: "周会",
    meetingAt: baseDate,
    organizerUserId: String(ALICE.id),
    attendeeUserIds: [String(BOB.id)],
    agenda: "议程",
    content: "内容",
    decisions: [{ text: "照常推进", ownerUserId: null }],
    actionItems: [
      { title: "补文档", ownerUserId: null, dueAt: null, taskId: null },
    ],
    status: "draft",
    createdByUserId: String(ALICE.id),
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function makeRepo(seed: MeetingNote[]) {
  const rows = seed.map((row) => ({ ...row }));
  return {
    rows,
    findOne: jest.fn(
      async ({ where }: { where: { id?: string } }) =>
        rows.find((row) => row.id === where.id) ?? null,
    ),
    save: jest.fn(async (row: MeetingNote) => {
      const index = rows.findIndex((r) => r.id === row.id);
      if (index >= 0) rows[index] = row;
      else rows.push(row);
      return row;
    }),
    delete: jest.fn(async (where: { id: string }) => {
      const index = rows.findIndex((row) => row.id === where.id);
      if (index >= 0) rows.splice(index, 1);
      return { affected: index >= 0 ? 1 : 0 };
    }),
    findAndCount: jest.fn(async () => [rows, rows.length] as const),
  };
}

function makeService(seed: MeetingNote[], createImpl?: jest.Mock) {
  const repo = makeRepo(seed);
  const tasks = {
    create: createImpl ?? jest.fn(async () => ({ id: TASK_ID })),
  };
  const service = new MeetingNotesService(repo as never, tasks as never, null);
  return { service, repo, tasks };
}

/** 断言抛出的稳定码与 HTTP 状态（HttpException 用 getStatus 取码）。 */
async function expectAppError(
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

describe("MeetingNotesService", () => {
  it("非参与者读取 404；参与人可读取", async () => {
    const outsider: AuthUser = { ...BOB, id: 9, username: "outsider" };
    const { service } = makeService([seedNote()]);

    await expectAppError(
      service.get(outsider, NOTE_ID),
      "MEETING_NOTES_NOT_FOUND",
      404,
    );

    const view = await service.get(BOB, NOTE_ID);
    expect(view.id).toBe(NOTE_ID);
    expect(view.attendeeUserIds).toEqual([String(BOB.id)]);
  });

  it("已完成的纪要改内容 409；重复完成同样 409", async () => {
    const { service } = makeService([seedNote({ status: "final" })]);

    await expectAppError(
      service.update(ALICE, NOTE_ID, { content: "改一改" }),
      "MEETING_NOTES_INVALID_STATE",
      409,
    );

    await expectAppError(
      service.finalize(ALICE, NOTE_ID),
      "MEETING_NOTES_INVALID_STATE",
      409,
    );
  });

  it("draft 完成一次成功，状态落 final", async () => {
    const { service, repo } = makeService([seedNote()]);

    const view = await service.finalize(ALICE, NOTE_ID);
    expect(view.status).toBe("final");
    expect(repo.rows[0].status).toBe("final");
  });

  it("行动项 index 越界 / 非法返回 400 INDEX_OUT_OF_RANGE", async () => {
    const { service, tasks } = makeService([seedNote()]);

    await expectAppError(
      service.createTaskForActionItem(ALICE, NOTE_ID, "5"),
      "MEETING_NOTES_INDEX_OUT_OF_RANGE",
      400,
    );

    await expectAppError(
      service.createTaskForActionItem(ALICE, NOTE_ID, "abc"),
      "MEETING_NOTES_INDEX_OUT_OF_RANGE",
      400,
    );

    expect(tasks.create).not.toHaveBeenCalled();
  });

  it("创建任务失败：返回稳定码且纪要原样保留（不保存）", async () => {
    const failing = jest.fn(async () => {
      throw new Error("task boom");
    });
    const { service, repo } = makeService([seedNote()], failing);

    await expectAppError(
      service.createTaskForActionItem(ALICE, NOTE_ID, "0"),
      "MEETING_NOTES_TASK_CREATE_FAILED",
      500,
    );

    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.rows[0].actionItems[0].taskId ?? null).toBeNull();
  });

  it("创建任务成功：回填 taskId，任务以 manual + paused 建", async () => {
    const { service, repo, tasks } = makeService([seedNote()]);

    const result = await service.createTaskForActionItem(ALICE, NOTE_ID, "0");
    expect(result).toEqual({ index: 0, taskId: TASK_ID });
    expect(repo.rows[0].actionItems[0].taskId).toBe(TASK_ID);
    expect(repo.save).toHaveBeenCalledTimes(1);

    const dto = tasks.create.mock.calls[0][0] as Record<string, unknown>;
    expect(dto.triggerType).toBe(TaskTriggerType.MANUAL);
    expect(dto.status).toBe(TaskStatus.PAUSED);
    expect(String(dto.name)).toContain("周会");
  });

  it("行动项已有 taskId 时幂等返回，不重复建任务", async () => {
    const { service, tasks } = makeService([
      seedNote({
        actionItems: [
          { title: "补文档", ownerUserId: null, dueAt: null, taskId: TASK_ID },
        ],
      }),
    ]);

    const result = await service.createTaskForActionItem(ALICE, NOTE_ID, "0");
    expect(result.taskId).toBe(TASK_ID);
    expect(tasks.create).not.toHaveBeenCalled();
  });

  it("参与人可读但非管理者：改 / 完成一律 403", async () => {
    const { service } = makeService([seedNote()]);

    await expectAppError(
      service.update(BOB, NOTE_ID, { agenda: "改议程" }),
      "MEETING_NOTES_FORBIDDEN",
      403,
    );

    await expectAppError(
      service.finalize(BOB, NOTE_ID),
      "MEETING_NOTES_FORBIDDEN",
      403,
    );
  });

  it("编辑行动项时同下标同标题保留既有任务链接", async () => {
    const { service, repo } = makeService([
      seedNote({
        actionItems: [
          { title: "补文档", ownerUserId: null, dueAt: null, taskId: TASK_ID },
        ],
      }),
    ]);

    await service.update(ALICE, NOTE_ID, {
      actionItems: [{ title: "补文档", ownerUserId: "3" }],
    });
    expect(repo.rows[0].actionItems[0].taskId).toBe(TASK_ID);
    expect(repo.rows[0].actionItems[0].ownerUserId).toBe("3");
  });

  it("管理员可读他人纪要；导出 Markdown 含决议、行动项与任务链接", async () => {
    const { service } = makeService([
      seedNote({
        actionItems: [
          { title: "补文档", ownerUserId: "3", dueAt: null, taskId: TASK_ID },
        ],
      }),
    ]);

    await expect(service.get(ADMIN, NOTE_ID)).resolves.toMatchObject({
      id: NOTE_ID,
    });

    const exported = await service.exportMarkdown(ALICE, NOTE_ID);
    expect(exported.fileName).toContain(NOTE_ID);
    expect(exported.content).toContain("# 周会");
    expect(exported.content).toContain("## 决议");
    expect(exported.content).toContain("/tasks/" + TASK_ID);
  });
});
