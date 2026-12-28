import {
  EmployeeProactiveReportService,
  PROACTIVE_NOTIFICATION_KIND,
} from "../employee-proactive-report.service";
import { PROACTIVE_SIGNALS } from "../proactive-signal";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";

/**
 * 主动汇报服务的单测（假仓储 / 假通知 / 假配置）。
 *
 * 逐条钉住本切片的四条反证：
 *  - 24 小时内第二次**被抑制且留记录**（不是静默丢弃）；
 *  - 静音时**不发但仍可查**；
 *  - 未登记信号**不触发**（零落行）；
 *  - 上限配置改了**行为跟着变**。
 *
 * 另含：同一主体重复不重复落行（部分唯一索引仲裁）、总开关关闭零落行、
 * 读面只返回本人行、静音开关 upsert 幂等。
 */

interface ReportRow {
  id: string;
  employeeId: string;
  userId: number;
  signal: string;
  reportClass: string;
  subjectId: string | null;
  title: string;
  body: string;
  status: string;
  suppressReason: string | null;
  windowStartedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface MuteRow {
  employeeId: string;
  userId: number;
  muted: boolean;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeState {
  employees: Array<{ id: string; name: string }>;
  grants: Array<{
    employeeId: string;
    userId: number | null;
    status: string;
    expiryAt: Date | null;
  }>;
  reports: ReportRow[];
  mutes: MuteRow[];
  notifications: Array<Record<string, unknown>>;
  config: Record<string, unknown>;
  seq: number;
}

const USER_A = { id: 7, username: "alice" } as unknown as AuthUser;
const USER_B = { id: 8, username: "bob" } as unknown as AuthUser;
const EMPLOYEE_ID = "11111111-1111-4111-8111-111111111111";

function isFindOperator(
  value: unknown,
): value is { _type: string; _value: any } {
  return !!value && typeof value === "object" && "_type" in (value as object);
}

function matchesWhere(row: any, where: Record<string, unknown>): boolean {
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    if (isFindOperator(expected)) {
      if (expected._type === "moreThanOrEqual") {
        if (!(row[key] instanceof Date)) return false;
        if (row[key].getTime() < new Date(expected._value).getTime())
          return false;
        continue;
      }
      return false;
    }
    if (row[key] !== expected) return false;
  }
  return true;
}

function makeState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    employees: [{ id: EMPLOYEE_ID, name: "财务小美" }],
    grants: [
      {
        employeeId: EMPLOYEE_ID,
        userId: USER_A.id,
        status: "active",
        expiryAt: null,
      },
    ],
    reports: [],
    mutes: [],
    notifications: [],
    config: {},
    seq: 0,
    ...overrides,
  };
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    findOne: jest.fn(async ({ where }: any) => {
      const found = state.employees.find((row) => matchesWhere(row, where));
      return found ?? null;
    }),
  };

  const grantRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.grants.filter((row) => matchesWhere(row, where)).slice(0, 200),
    ),
  };

  const reportRepo: any = {
    insert: jest.fn(async (row: ReportRow) => {
      const clash =
        row.subjectId !== null &&
        state.reports.some(
          (existing) =>
            existing.employeeId === row.employeeId &&
            existing.userId === row.userId &&
            existing.signal === row.signal &&
            existing.subjectId === row.subjectId,
        );
      if (clash) {
        throw Object.assign(new Error("duplicate key value"), {
          code: "23505",
          constraint: "uq_employee_proactive_report_subject",
        });
      }
      state.reports.push({ ...row });
      return { identifiers: [{ id: row.id }] };
    }),
    count: jest.fn(
      async ({ where }: any) =>
        state.reports.filter((row) => matchesWhere(row, where)).length,
    ),
    findAndCount: jest.fn(async ({ where, skip, take }: any) => {
      const rows = state.reports
        .filter((row) => matchesWhere(row, where))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return [rows.slice(skip ?? 0, (skip ?? 0) + (take ?? 20)), rows.length];
    }),
  };

  const muteRepo: any = {
    findOne: jest.fn(async ({ where }: any) => {
      const found = state.mutes.find((row) => matchesWhere(row, where));
      return found ? { ...found } : null;
    }),
    save: jest.fn(async (row: MuteRow) => {
      const clash = state.mutes.some(
        (existing) =>
          existing.employeeId === row.employeeId &&
          existing.userId === row.userId,
      );
      if (clash) {
        throw Object.assign(new Error("duplicate key value"), {
          code: "23505",
          constraint: "uq_employee_proactive_mute_scope",
        });
      }
      const now = new Date();
      const stored: MuteRow = {
        employeeId: row.employeeId,
        userId: row.userId,
        muted: row.muted,
        updatedBy: row.updatedBy ?? null,
        createdAt: now,
        updatedAt: now,
      };
      state.mutes.push(stored);
      return { ...stored };
    }),
    update: jest.fn(async (criteria: any, patch: any) => {
      const row = state.mutes.find((item) => matchesWhere(item, criteria));
      if (!row) return { affected: 0 };
      Object.assign(row, patch, { updatedAt: new Date() });
      return { affected: 1 };
    }),
  };

  const config: any = { get: jest.fn((key: string) => state.config[key]) };
  const notifications: any = {
    create: jest.fn(async (payload: Record<string, unknown>) => {
      state.notifications.push(payload);
      return payload;
    }),
  };

  const service = new EmployeeProactiveReportService(
    reportRepo,
    muteRepo,
    grantRepo,
    employeeRepo,
    config,
    notifications,
  );
  return { service, reportRepo, muteRepo, notifications };
}

describe("EmployeeProactiveReportService", () => {
  it("第一次汇报：落 sent 行并推站内通知（既有渠道，不新增渠道）", async () => {
    const state = makeState();
    const { service } = makeService(state);

    const result = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "已进入失败终态",
    });

    expect(result.status).toBe("processed");
    expect(result.sent).toBe(1);
    expect(state.reports).toHaveLength(1);
    expect(state.reports[0].status).toBe("sent");
    expect(state.reports[0].reportClass).toBe("urgent");
    expect(state.reports[0].suppressReason).toBeNull();
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].kind).toBe(PROACTIVE_NOTIFICATION_KIND);
    expect(state.notifications[0].userId).toBe(USER_A.id);
  });

  it("反证：24 小时内第二次（不同主体）被抑制，但落可查的抑制记录", async () => {
    const state = makeState();
    const { service } = makeService(state);

    await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "第一条",
    });
    const second = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.SLA_TIMEOUT,
      subjectId: "wi-2",
      summary: "第二条",
    });

    expect(second.suppressedRateLimited).toBe(1);
    expect(second.sent).toBe(0);
    expect(state.reports).toHaveLength(2);
    expect(state.reports[1].status).toBe("suppressed_rate_limited");
    expect(state.reports[1].suppressReason).toContain("上限");
    // 只推了第一条：抑制行**不**产生通知，但记录留痕（可查）。
    expect(state.notifications).toHaveLength(1);
  });

  it("反证：静音时不发通知，但记录仍可查（状态 suppressed_muted）", async () => {
    const state = makeState();
    const { service } = makeService(state);
    await service.setMute(USER_A, EMPLOYEE_ID, true);

    const result = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.BUDGET_EXCEEDED,
      subjectId: "ses-9",
      summary: "预算触顶",
    });

    expect(result.suppressedMuted).toBe(1);
    expect(result.sent).toBe(0);
    expect(state.notifications).toHaveLength(0);

    const list = await service.listReports(USER_A, EMPLOYEE_ID, {});
    expect(list.total).toBe(1);
    expect(list.data[0].status).toBe("suppressed_muted");
    expect(list.data[0].suppressReason).toContain("静音");
  });

  it("反证：未登记信号不触发（零落行、零通知）", async () => {
    const state = makeState();
    const { service } = makeService(state);

    const result = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: "execution.failed",
      subjectId: "x-1",
      summary: "不该触发",
    });

    expect(result.status).toBe("ignored");
    expect(state.reports).toHaveLength(0);
    expect(state.notifications).toHaveLength(0);
  });

  it("反证：上限配置改成 2 后，第二条正常发送", async () => {
    const state = makeState({
      config: { "employee.proactive.maxPerWindow": 2 },
    });
    const { service } = makeService(state);

    await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "第一条",
    });
    const second = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.SLA_TIMEOUT,
      subjectId: "wi-2",
      summary: "第二条",
    });

    expect(service.resolveLimits().maxPerWindow).toBe(2);
    expect(second.sent).toBe(1);
    expect(state.notifications).toHaveLength(2);
  });

  it("urgentBypass 打开时异常即时类绕过上限", async () => {
    const state = makeState({
      config: { "employee.proactive.urgentBypass": true },
    });
    const { service } = makeService(state);

    await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "第一条",
    });
    const second = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.SLA_TIMEOUT,
      subjectId: "wi-2",
      summary: "第二条",
    });

    expect(second.sent).toBe(1);
    expect(state.notifications).toHaveLength(2);
  });

  it("总开关关闭：零落行、零通知", async () => {
    const state = makeState({
      config: { "employee.proactive.enabled": false },
    });
    const { service } = makeService(state);

    const result = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "关掉了",
    });

    expect(result.status).toBe("disabled");
    expect(state.reports).toHaveLength(0);
    expect(state.notifications).toHaveLength(0);
  });

  it("同一主体重复信号：由唯一索引仲裁为去重，不重复落行也不重复通知", async () => {
    const state = makeState();
    const { service } = makeService(state);

    await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "第一次扫到",
    });
    const again = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "下一轮又扫到",
    });

    expect(again.duplicates).toBe(1);
    expect(state.reports).toHaveLength(1);
    expect(state.notifications).toHaveLength(1);
  });

  it("收件人 = 有效授权人（过期授权与无 user 主体的行都不算）", async () => {
    const state = makeState({
      grants: [
        {
          employeeId: EMPLOYEE_ID,
          userId: USER_A.id,
          status: "active",
          expiryAt: null,
        },
        {
          employeeId: EMPLOYEE_ID,
          userId: USER_B.id,
          status: "active",
          expiryAt: new Date(Date.now() - 60_000),
        },
        {
          employeeId: EMPLOYEE_ID,
          userId: null,
          status: "active",
          expiryAt: null,
        },
        {
          employeeId: EMPLOYEE_ID,
          userId: 9,
          status: "revoked",
          expiryAt: null,
        },
      ],
    });
    const { service } = makeService(state);

    const result = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.APPROVAL_OVERDUE,
      subjectId: "dec-1",
      summary: "审批逾期",
    });

    expect(result.recipients).toBe(1);
    expect(state.reports.map((row) => row.userId)).toEqual([USER_A.id]);
  });

  it("读面只返回本人行（别人的汇报不可见）", async () => {
    const state = makeState({
      grants: [
        {
          employeeId: EMPLOYEE_ID,
          userId: USER_A.id,
          status: "active",
          expiryAt: null,
        },
        {
          employeeId: EMPLOYEE_ID,
          userId: USER_B.id,
          status: "active",
          expiryAt: null,
        },
      ],
    });
    const { service } = makeService(state);
    await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
      subjectId: "wi-1",
      summary: "两个人各收到一条",
    });

    const mine = await service.listReports(USER_B, EMPLOYEE_ID, {});
    expect(mine.total).toBe(1);
    expect(state.reports).toHaveLength(2);

    const filtered = await service.listReports(USER_A, EMPLOYEE_ID, {
      status: "suppressed_rate_limited",
    });
    expect(filtered.total).toBe(0);
  });

  it("静音开关：默认不静音，设置后幂等可读", async () => {
    const state = makeState();
    const { service } = makeService(state);

    expect((await service.getMute(USER_A, EMPLOYEE_ID)).muted).toBe(false);
    const on = await service.setMute(USER_A, EMPLOYEE_ID, true);
    expect(on.muted).toBe(true);
    expect(on.updatedAt).toBeInstanceOf(Date);
    expect((await service.getMute(USER_A, EMPLOYEE_ID)).muted).toBe(true);

    const off = await service.setMute(USER_A, EMPLOYEE_ID, false);
    expect(off.muted).toBe(false);
    expect(state.mutes).toHaveLength(1);
  });

  it("员工不存在：静音读写都抛 EMPLOYEE_NOT_FOUND", async () => {
    const state = makeState({ employees: [] });
    const { service } = makeService(state);
    await expect(service.getMute(USER_A, EMPLOYEE_ID)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
    await expect(
      service.setMute(USER_A, EMPLOYEE_ID, true),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });
  });
});
