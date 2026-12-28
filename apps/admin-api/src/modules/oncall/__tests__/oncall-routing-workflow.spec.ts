import type { Repository } from "typeorm";

import { AlertRouteLog } from "../entities/alert-route-log.entity";
import { AlertRouteRule } from "../entities/alert-route-rule.entity";
import { OncallMember } from "../entities/oncall-member.entity";
import { OncallOverride } from "../entities/oncall-override.entity";
import { OncallSchedule } from "../entities/oncall-schedule.entity";
import { OncallService } from "../oncall.service";
import type { CreateAlertRuleDto } from "../dto/oncall.dto";

type Deps = ConstructorParameters<typeof OncallService>;
const anchor = new Date("2026-03-01T00:00:00Z");
const scheduleId = "ops";
const io: CreateAlertRuleDto = { name: " IO ", channels: ["inbox", "email"] };
const routing = {
  scheduleId,
  minSeverity: "warning" as const,
  keywords: ["磁盘"],
  sourcePrefixes: ["db"],
  priority: 1,
  cooldownMinutes: 0,
  escalateAfterMinutes: 2,
  escalateToUserId: 5,
};

// 每表只存一条记录，保留更新前后的独立快照。
function table<T extends { id: string }>(model: new () => T, id: string) {
  let row: T | null = null;
  const defaults = { id, createdAt: anchor };
  const repo = {
    save: async (data: Partial<T>) => {
      row = Object.assign(new model(), defaults, data);
      return { ...row };
    },
    findOne: async ({ where }: { where: { id: string } }) =>
      row?.id === where.id ? row : null,
    find: async () => (row ? [row] : []),
    update: jest.fn(async ({ id }: { id: string }, patch: Partial<T>) => {
      if (row?.id !== id) return { affected: 0 };
      row = { ...row, ...patch };
      return { affected: 1 };
    }),
  };
  return { ...repo, read: () => row, repo: repo as unknown as Repository<T> };
}

async function fixture() {
  const schedules = table(OncallSchedule, scheduleId);
  const rules = table(AlertRouteRule, "rule");
  const logs = table(AlertRouteLog, "log");
  const roster: OncallMember[] = [];
  const members = {
    find: async () => roster.slice(),
    delete: jest.fn(async () => roster.splice(0)),
    save: async (data: Partial<OncallMember>[]) =>
      roster.push(...data.map((m) => Object.assign(new OncallMember(), m))),
  };
  const manager = {
    findOne: async () => null,
    create: (_: typeof AlertRouteLog, data: Partial<AlertRouteLog>) => data,
    save: logs.save,
  };
  const transaction = async <T>(work: (m: typeof manager) => Promise<T>) =>
    work(manager);
  const findByIdOrNull = async (id: number) =>
    id === 9 ? null : { isActive: id !== 8 };
  const send = jest.fn(async () => ({ email: "sent" }));
  const inbox = jest.fn(async () => ({}));
  const service = new OncallService(
    schedules.repo,
    members as unknown as Deps[1],
    table(OncallOverride, "override").repo,
    rules.repo,
    logs.repo,
    { transaction } as unknown as Deps[5],
    { findByIdOrNull } as Deps[6],
    { sendToChannels: send } as unknown as Deps[7],
    { create: inbox } as unknown as Deps[8],
  );
  const anchorAt = anchor;
  await schedules.save({ anchorAt, rotationPeriod: "daily", enabled: true });
  return { service, members, schedules, rules, send, inbox, logs };
}

describe("值班表与路由配置", () => {
  it("按提交顺序换班，覆盖结束时立即切回新周的值班人", async () => {
    const { service, members } = await fixture();
    const endsAt = "2026-03-08T00:00:00Z";
    const start = anchor.toISOString();
    await service.updateSchedule(scheduleId, {
      name: " OPS ",
      rotationPeriod: "weekly",
      timezone: " ",
      anchorAt: start,
      enabled: false,
      members: [4, 2],
    });
    await expect(service.getCurrent()).resolves.toEqual([]);
    await service.updateSchedule(scheduleId, { enabled: true });
    expect(members.delete).toHaveBeenCalledTimes(1);
    await service.createOverride({
      scheduleId,
      startsAt: start,
      endsAt,
      userId: 7,
      reason: " 代班 ",
    });
    const schedule = await service.getSchedule(scheduleId);
    expect(schedule).toMatchObject({
      name: "OPS",
      timezone: "Asia/Shanghai",
      overrides: [{ reason: "代班" }],
      members: [
        { scheduleId, position: 0, userId: 4 },
        { scheduleId, position: 1, userId: 2 },
      ],
    });
    expect(service.resolveOncall(schedule, anchor)).toEqual({
      userId: 7,
      nextRotationAt: null,
      via: "override",
    });
    expect(service.resolveOncall(schedule, new Date(endsAt))).toEqual({
      userId: 2,
      nextRotationAt: new Date("2026-03-15T00:00:00Z"),
      via: "rotation",
    });
  });

  it.each([[], [0], [2.5], [8], [9], [2, 2]].map((members) => ({ members })))(
    "拒绝无效成员 $members，不删除原排班",
    async ({ members }) => {
      const f = await fixture();
      await expect(
        f.service.updateSchedule(scheduleId, { members }),
      ).rejects.toMatchObject({ errorCode: "ONCALL_SCHEDULE_INVALID_MEMBERS" });
      expect(f.schedules.update).not.toHaveBeenCalled();
      expect(f.members.delete).not.toHaveBeenCalled();
    },
  );

  it("规则保留显式零值和停用状态，稀疏更新不清空其他字段", async () => {
    const { service, rules } = await fixture();
    const rule = await service.createRule(io);
    expect(rule).toMatchObject({
      name: "IO",
      minSeverity: "info",
      scheduleId: null,
      cooldownMinutes: 15,
      escalateAfterMinutes: 30,
    });
    const disabled = await service.updateRule(rule.id, {
      ...routing,
      name: " DB ",
      enabled: false,
      channels: ["inbox"],
    });
    expect(disabled.enabled).toBe(false);
    const active = await service.updateRule(rule.id, { enabled: true });
    expect(active).toMatchObject({
      ...routing,
      name: "DB",
      channels: ["inbox"],
      enabled: true,
    });
    await expect(
      service.updateRule(rule.id, { scheduleId: "missing" }),
    ).rejects.toMatchObject({ errorCode: "ONCALL_SCHEDULE_NOT_FOUND" });
    expect(rules.update).toHaveBeenCalledTimes(2);
  });
});

describe("路由回执与升级", () => {
  it("无人值班跳过站内信，阈值到达时仅向指定接收人升级", async () => {
    const { service, inbox, logs, send } = await fixture();
    await service.createRule({ ...io, ...routing, enabled: true });
    const title = "磁盘满";
    await service.routeAlert({ severity: "warning", source: "db1", title });
    expect(logs.read()?.delivery).toEqual({ inbox: "skipped", email: "sent" });
    expect(inbox).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warning",
        content: expect.stringContaining("db1"),
      }),
      ["email"],
    );
    const due = new Date(anchor.getTime() + 120_000);
    await expect(service.runEscalation(new Date(+due - 1))).resolves.toBe(0);
    await expect(service.runEscalation(due)).resolves.toBe(1);
    expect(logs.read()?.status).toBe("escalated");
    expect(logs.read()?.escalatedAt).toEqual(due);
    expect(inbox).toHaveBeenCalledWith({
      userId: 5,
      kind: "alert_route",
      payload: { alertLogId: "log", escalated: true, title },
    });
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ level: "critical" }),
      ["email"],
    );
  });

  it("通知失败不回滚账本，升级认领失败不重复投递", async () => {
    const { service, inbox, send, logs } = await fixture();
    await service.updateSchedule(scheduleId, { members: [3] });
    await service.createRule(io);
    inbox.mockRejectedValue(new Error("offline"));
    send.mockRejectedValue(new Error("offline"));
    await service.routeAlert({ severity: "info", title: "超时" });
    expect(logs.read()).toMatchObject({
      oncallUserId: 3,
      delivery: { inbox: "failed" },
      status: "routed",
    });
    logs.update.mockResolvedValueOnce({ affected: 0 });
    const due = new Date(+anchor + 30 * 60_000);
    await expect(service.runEscalation(due)).resolves.toBe(0);
    expect(inbox).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(service.runEscalation(due)).resolves.toBe(1);
    expect(inbox).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: 3 }),
    );
    expect(send).toHaveBeenCalledTimes(2);
  });
});
