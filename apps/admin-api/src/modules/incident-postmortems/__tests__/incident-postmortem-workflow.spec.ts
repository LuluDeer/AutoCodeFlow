import { plainToInstance } from "class-transformer";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { UpdateIncidentPostmortemDto } from "../dto/incident-postmortem.dto";
import type { IncidentPostmortem as Row } from "../entities/incident-postmortem.entity";
import { IncidentPostmortemsService } from "../incident-postmortem.service";

const admin: AuthUser = {
  id: 1,
  username: "ops",
  email: "ops@example.org",
  role: UserRole.ADMIN,
  isActive: true,
};
const draft = { title: "积压", severity: "sev2" } as const;
const task = { title: "补监控", owner: "ops" };
const done = { ...task, status: "done", linkedTaskId: "t" };

function fixture() {
  let stored: Row;
  const repo = {
    create: (row: Row) => row,
    insert: async (row: Row) => {
      stored = row;
    },
    findOne: jest.fn(async () => stored),
    update: jest.fn(
      async (where: Pick<Row, "id" | "status">, patch: Partial<Row>) => {
        if (stored.id !== where.id || stored.status !== where.status)
          return { affected: 0 };
        stored = { ...stored, ...patch };
        return { affected: 1 };
      },
    ),
  };
  const audit: Pick<AuditService, "log"> = { log: jest.fn() };
  const service = new IncidentPostmortemsService(
    repo as unknown as Repository<Row>,
    audit as AuditService,
  );
  return { service, repo, read: () => stored, audit };
}

describe("事故复盘正文与行动项", () => {
  it("转入评审时清理嵌套输入，局部修订只审计提交字段", async () => {
    const { service, read, audit } = fixture();
    const { id } = await service.create(admin, draft);
    const at = "2026-01-01T08:00:00+08:00";
    const utc = "2026-01-01T00:00:00.000Z";
    // DTO 对数组只做 IsArray，元素可来自未校验的 JSON。
    const patch = plainToInstance(UpdateIncidentPostmortemDto, {
      title: " 队列积压 ",
      severity: "sev1",
      status: "review",
      summary: " 已恢复 ",
      timeline: [
        null,
        { event: " " },
        { at, event: " 阻塞 ", evidence: " trace " },
        { at: " 待核实 ", event: "扩容" },
        { event: "恢复" },
      ],
      rootCauses: [
        [],
        {},
        { mechanism: " 过载 ", category: " IO " },
        { whyGuardrailsFailed: " 缺少限流 " },
      ],
      guardrails: [
        42,
        { title: " " },
        { title: " 限流 ", detail: " 按队列 ", kind: " 配额 " },
        { title: "告警" },
      ],
      linkedTaskIds: [5, " ", " t ", "t", "z".repeat(129)],
      actionItems: [
        { ...done, itemId: " a ", dueAt: at, linkedTaskId: " t " },
        { ...task, dueAt: "", linkedTaskId: " " },
      ],
    });
    await service.update(id, admin, patch);
    const stored = read();
    expect(stored).toMatchObject({
      title: "队列积压",
      severity: "sev1",
      status: "review",
      summary: "已恢复",
    });
    expect(stored.timeline).toEqual([
      { at: utc, event: "阻塞", evidence: "trace" },
      { at: "待核实", event: "扩容" },
      { at: "", event: "恢复" },
    ]);
    expect(stored.rootCauses).toEqual([
      { mechanism: "过载", whyGuardrailsFailed: "", category: "IO" },
      { mechanism: "", whyGuardrailsFailed: "缺少限流" },
    ]);
    expect(stored.guardrails).toEqual([
      { title: "限流", detail: "按队列", kind: "配额" },
      { title: "告警" },
    ]);
    expect(stored.linkedTaskIds).toEqual(["t", "z".repeat(128)]);
    expect(stored.actionItems).toEqual([
      { ...done, itemId: "a", dueAt: utc },
      { ...task, itemId: expect.any(String), dueAt: null, status: "open" },
    ]);
    const edited = await service.update(id, admin, { summary: null });
    const updatedAt = expect.any(Date);
    expect(edited).toEqual({ ...stored, summary: null, updatedAt });
    expect(audit.log).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "incident_postmortem.update",
        resourceId: id,
        detail: { fields: ["summary"] },
      }),
    );
  });

  it("限制原始输入数量，过滤无效项后也不从超限部分回填", async () => {
    const { service } = fixture();
    const entries = Array.from({ length: 201 }, (_, i) => String(i || ""));
    const row = await service.create(admin, {
      ...draft,
      linkedTaskIds: entries,
      timeline: entries.map((event) => ({ at: "", event })),
    });
    expect(row.linkedTaskIds).toHaveLength(99);
    expect(row.timeline).toHaveLength(199);
  });

  it.each<[unknown, string]>([
    [null, "条目"],
    [{ ...task, owner: " " }, "owner"],
    [{ ...task, status: 42 }, "status"],
    [{ ...task, status: "closed" }, "status"],
    [{ ...task, dueAt: "bad" }, "dueAt"],
    [{ ...task, linkedTaskId: 1 }, "linkedTaskId"],
  ])("无效行动项 %j 使整次编辑失败", async (item, reason) => {
    const { service, repo, audit } = fixture();
    const { id } = await service.create(admin, draft);
    const patch = plainToInstance(UpdateIncidentPostmortemDto, {
      actionItems: [task, item],
    });
    await expect(service.update(id, admin, patch)).rejects.toMatchObject({
      errorCode: "INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM",
      params: { reason: expect.stringContaining(reason) },
    });
    expect(repo.update).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it.each(["正文", "追加", "状态"])(
    "%s 写入时若已并发发布，拒绝旧版本且不审计成功",
    async (kind) => {
      const { service, repo, read, audit } = fixture();
      const { id } = await service.create(admin, {
        ...draft,
        actionItems: [{ ...task, itemId: "a", status: "open", dueAt: null }],
      });
      repo.findOne.mockResolvedValueOnce({ ...read() });
      read().status = "published";
      const write =
        kind === "正文"
          ? service.update(id, admin, { status: "review" })
          : kind === "追加"
            ? service.addActionItem(id, admin, task)
            : service.updateActionItem(id, "a", admin, { status: "done" });
      await expect(write).rejects.toMatchObject({
        errorCode: "INCIDENT_POSTMORTEM_INVALID_STATE",
        params: { status: "published" },
      });
      expect(repo.update).toHaveBeenCalledWith(
        { id, status: "draft" },
        expect.anything(),
      );
      expect(audit.log).toHaveBeenCalledTimes(1);
    },
  );
});
