import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { IncidentPostmortem } from "../entities/incident-postmortem.entity";
import { IncidentPostmortemsService } from "../incident-postmortem.service";
import type { IncidentPostmortemViewDto } from "../dto/incident-postmortem-view.dto";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};
const ONCALL: AuthUser = {
  id: 7,
  username: "oncall",
  email: "oncall@example.com",
  role: UserRole.USER,
  isActive: true,
};
const VIEWER: AuthUser = {
  id: 9,
  username: "viewer",
  email: "viewer@example.com",
  role: UserRole.USER,
  isActive: true,
};

/** 内存仓储替身：只覆盖本服务用到的 5 个方法，验证逻辑与审计副作用。 */
class FakeRepo {
  rows = new Map<string, IncidentPostmortem>();

  create(values: Partial<IncidentPostmortem>): IncidentPostmortem {
    return {
      id: "",
      title: "",
      severity: "sev3",
      status: "draft",
      summary: null,
      timeline: [],
      rootCauses: [],
      guardrails: [],
      linkedTaskIds: [],
      actionItems: [],
      createdByUserId: null,
      publishedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...values,
    } as IncidentPostmortem;
  }

  async insert(row: IncidentPostmortem): Promise<void> {
    this.rows.set(row.id, row);
  }

  async findOne({
    where,
  }: {
    where: { id: string };
  }): Promise<IncidentPostmortem | null> {
    return this.rows.get(where.id) ?? null;
  }

  async findAndCount({
    where,
    skip,
    take,
  }: {
    where?: Record<string, unknown>;
    skip?: number;
    take?: number;
  }): Promise<[IncidentPostmortem[], number]> {
    const all = [...this.rows.values()].filter((row) =>
      Object.entries(where ?? {}).every(([k, v]) => (row as never)[k] === v),
    );
    return [all.slice(skip ?? 0, (skip ?? 0) + (take ?? 20)), all.length];
  }

  async update(
    where: { id?: string; status?: { _value?: unknown[] } },
    patch: Partial<IncidentPostmortem>,
  ): Promise<{ affected: number }> {
    let affected = 0;
    for (const row of this.rows.values()) {
      if (where.id && row.id !== where.id) continue;
      if (where.status?._value && !where.status._value.includes(row.status))
        continue;
      this.rows.set(row.id, { ...row, ...patch });
      affected += 1;
    }
    return { affected };
  }
}

describe("IncidentPostmortemsService (W16-11 smoke)", () => {
  const makeService = () => {
    const repo = new FakeRepo();
    const audits: Array<{ action: string; resourceId: string }> = [];
    const audit = {
      log: async (payload: { action: string; resourceId?: string }) => {
        audits.push({
          action: payload.action,
          resourceId: payload.resourceId ?? "",
        });
      },
    };
    const oncall = {
      getCurrent: async () => [
        {
          scheduleId: "sched-1",
          name: "ops",
          userId: ONCALL.id,
          via: "rotation" as const,
          nextRotationAt: null,
        },
      ],
    };
    const service = new IncidentPostmortemsService(
      repo as never,
      audit as never,
      oncall as never,
    );
    return { service, repo, audits };
  };

  it("模板字段覆盖 R13 复盘口径", () => {
    const { service } = makeService();
    const tpl = service.templates();
    expect(tpl.referenceCode).toBe("R13");
    expect(tpl.sections.map((s) => s.key)).toEqual([
      "summary",
      "mechanism",
      "whyGuardrailsFailed",
      "guardrails",
      "timeline",
      "actionItems",
    ]);
    expect(tpl.timelineFields).toEqual(["at", "event", "evidence"]);
    expect(tpl.actionItemFields).toContain("linkedTaskId");
  });

  it("可见性、写权限与发布/行动项状态机（含审计副作用）", async () => {
    const { service, audits } = makeService();

    const draft = await service.create(ADMIN, {
      title: "调度器回调丢失",
      severity: "sev2",
    });
    expect(draft.status).toBe("draft");
    await expect(service.list({}, VIEWER)).resolves.toMatchObject({ total: 0 });
    await expect(service.detail(draft.id, VIEWER)).rejects.toMatchObject({
      errorCode: "INCIDENT_POSTMORTEM_NOT_FOUND",
    });
    await expect(
      service.create(VIEWER, { title: "x", severity: "sev1" }),
    ).rejects.toMatchObject({
      errorCode: "INCIDENT_POSTMORTEM_FORBIDDEN",
    });
    const byOncall = await service.create(ONCALL, {
      title: "值班记录",
      severity: "sev3",
    });
    expect(byOncall.createdByUserId).toBe("7");

    await expect(service.publish(draft.id, ADMIN)).resolves.toMatchObject({
      status: "published",
    });
    await expect(
      service.update(draft.id, ADMIN, { title: "改名" }),
    ).rejects.toMatchObject({
      errorCode: "INCIDENT_POSTMORTEM_INVALID_STATE",
    });
    await expect(service.publish(draft.id, ADMIN)).rejects.toMatchObject({
      errorCode: "INCIDENT_POSTMORTEM_INVALID_STATE",
    });
    await expect(service.list({}, VIEWER)).resolves.toMatchObject({ total: 1 });

    const withItem: IncidentPostmortemViewDto = await service.addActionItem(
      draft.id,
      ADMIN,
      {
        title: "补齐回调死信守卫",
        owner: "ops",
        linkedTaskId: "task-existing-1",
      },
    );
    expect(withItem.actionItems).toHaveLength(1);
    const itemId = withItem.actionItems[0].itemId;
    expect(itemId).toBeTruthy();

    await expect(
      service.updateActionItem(draft.id, itemId, ONCALL, {
        status: "in_progress",
      }),
    ).resolves.toMatchObject({
      actionItems: [expect.objectContaining({ itemId, status: "in_progress" })],
    });
    await expect(
      service.updateActionItem(draft.id, "missing", ADMIN, { status: "done" }),
    ).rejects.toMatchObject({
      errorCode: "INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM",
    });
    await expect(
      service.addActionItem(draft.id, ADMIN, { title: "", owner: "" }),
    ).rejects.toMatchObject({
      errorCode: "INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM",
    });

    expect(audits.map((a) => a.action)).toEqual([
      "incident_postmortem.create",
      "incident_postmortem.create",
      "incident_postmortem.publish",
      "incident_postmortem.action_item_add",
      "incident_postmortem.action_item_update",
    ]);
  });
});
