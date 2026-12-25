import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ServiceRequestsService } from "../service-requests.service";
import type { ServiceRequestTemplate } from "../entities/service-request-template.entity";
import type { ServiceRequest } from "../entities/service-request.entity";
import type { ServiceRequestEvent } from "../entities/service-request-event.entity";

/**
 * W16-9 SLA 冒烟单测（内存假仓储 / 假通知，未接真实 PG / Nest）。
 *
 * 覆盖：模板 slaHours 快照 dueAt、视图 SLA 字段、超时条件写防重复、
 * 升级条件写防重复、审计 / 时间线事件、通知失败 fail-open。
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

const BASE = new Date("2026-12-25T10:00:00Z");
const HOUR = 3_600_000;

type AnyRow = Record<string, unknown>;
const asRow = (value: object): AnyRow => value as AnyRow;

function matchesValue(expected: unknown, actual: unknown): boolean {
  if (
    expected &&
    typeof expected === "object" &&
    (("type" in (expected as object) && "value" in (expected as object)) ||
      ("_type" in (expected as object) && "_value" in (expected as object)))
  ) {
    const op = expected as {
      type?: string;
      value?: unknown;
      _type?: string;
      _value?: unknown;
    };
    const type = op.type ?? op._type;
    const value = op.value ?? op._value;
    switch (type) {
      case "in":
        return Array.isArray(value) && value.includes(actual);
      case "isNull":
        return actual === null || actual === undefined;
      case "not":
        // TypeORM 把 Not(In([...])) 压成单个 _type='not'、_value=[...] 的操作符
        return Array.isArray(value)
          ? !value.includes(actual)
          : !matchesValue(value, actual);
      case "lessThan":
        return (
          actual instanceof Date &&
          value instanceof Date &&
          actual.getTime() < value.getTime()
        );
      case "lessThanOrEqual":
        return (
          actual instanceof Date &&
          value instanceof Date &&
          actual.getTime() <= value.getTime()
        );
      default:
        throw new Error(`unsupported operator ${String(type)}`);
    }
  }
  return actual === expected;
}

function matchesWhere(where: unknown, row: object): boolean {
  if (!where || typeof where !== "object") return true;
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhere(clause, row));
  }
  return Object.entries(where as AnyRow).every(([key, value]) =>
    matchesValue(value, asRow(row)[key]),
  );
}

function makeRepo<T extends object>(rows: T[]) {
  return {
    rows,
    find: jest.fn(
      async (opts: { where?: unknown; order?: unknown; take?: number } = {}) =>
        rows.filter((row) => matchesWhere(opts.where, row)).slice(0, opts.take),
    ),
    findOne: jest.fn(
      async (opts: { where?: unknown } = {}) =>
        rows.find((row) => matchesWhere(opts.where, row)) ?? null,
    ),
    findOneOrFail: jest.fn(async (opts: { where?: unknown } = {}) => {
      const found = rows.find((row) => matchesWhere(opts.where, row));
      if (!found) throw new Error("not found");
      return found;
    }),
    create: jest.fn((entity: object) => ({ ...entity })),
    insert: jest.fn(async (entity: object) => {
      rows.push({ ...entity } as unknown as T);
      return { identifiers: [{ id: asRow(entity).id }] };
    }),
    update: jest.fn(async (criteria: unknown, patch: object) => {
      let affected = 0;
      for (const row of rows) {
        if (!matchesWhere(criteria, row)) continue;
        Object.assign(asRow(row), patch);
        affected += 1;
      }
      return { affected };
    }),
  };
}

function makeRequest(
  id: string,
  overrides: Partial<ServiceRequest> = {},
): ServiceRequest {
  return {
    id,
    templateId: "tpl-1",
    templateName: "IT 设备申请",
    requesterUserId: String(ALICE.id),
    title: `申请 ${id}`,
    formData: {},
    status: "in_progress",
    approverUserId: String(ADMIN.id),
    approvedAt: BASE,
    decisionNote: null,
    assigneeUserId: String(ADMIN.id),
    fulfilledAt: null,
    fulfillNote: null,
    dueAt: null,
    breachedAt: null,
    escalationNotifiedAt: null,
    createdAt: new Date(BASE.getTime() - 25 * HOUR),
    updatedAt: BASE,
    ...overrides,
  };
}

function makeHarness(opts: { notifyThrows?: boolean } = {}) {
  const template: ServiceRequestTemplate = {
    id: "tpl-1",
    name: "IT 设备申请",
    description: null,
    category: "IT",
    icon: null,
    fields: [],
    enabled: true,
    slaHours: 24,
    createdByUserId: String(ADMIN.id),
    createdAt: BASE,
    updatedAt: BASE,
  };
  const templates = makeRepo<ServiceRequestTemplate>([template]);
  const requests = makeRepo<ServiceRequest>([]);
  const events = makeRepo<ServiceRequestEvent>([]);
  const users = makeRepo<{ id: number; role: UserRole; isActive: boolean }>([
    { id: 1, role: UserRole.ADMIN, isActive: true },
    { id: 2, role: UserRole.USER, isActive: true },
  ]);
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = {
    notify: jest.fn(async () => {
      if (opts.notifyThrows) throw new Error("channel down");
    }),
  };
  const userNotifications = {
    create: jest.fn(async (input: { userId: number }) => ({
      id: `n-${input.userId}`,
      ...input,
    })),
  };
  const svc = new ServiceRequestsService(
    templates as never,
    requests as never,
    events as never,
    audit as never,
    notifications as never,
    userNotifications as never,
    users as never,
  );
  return {
    svc,
    templates,
    requests,
    events,
    audit,
    notifications,
    userNotifications,
    users,
  };
}

describe("W16-9 service request SLA", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("create snapshots dueAt from template slaHours and exposes SLA view fields", async () => {
    jest.spyOn(Date, "now").mockReturnValue(BASE.getTime());
    const { svc, requests } = makeHarness();
    const view = await svc.create(ALICE, {
      templateId: "tpl-1",
      title: "申请电脑",
      formData: {},
    });
    expect(view.dueAt).toEqual(new Date(BASE.getTime() + 24 * HOUR));
    expect(view.breachedAt).toBeNull();
    expect(view.isBreached).toBe(false);
    expect(view.remainingHours).toBe(24);
    expect(requests.rows[0].escalationNotifiedAt).toBeNull();
  });

  it("sweep marks breach once, escalates to ADMIN once, and is idempotent", async () => {
    const { svc, requests, events, audit, notifications, userNotifications } =
      makeHarness();
    requests.rows.push(
      makeRequest("req-due", {
        dueAt: new Date(BASE.getTime() - HOUR),
        createdAt: new Date(BASE.getTime() - 25 * HOUR),
      }),
      makeRequest("req-terminal", {
        status: "fulfilled",
        dueAt: new Date(BASE.getTime() - HOUR),
      }),
      makeRequest("req-future", {
        dueAt: new Date(BASE.getTime() + HOUR),
      }),
    );

    const first = await svc.sweepSlaBreaches(BASE);
    expect(first).toEqual({ breached: 1, escalated: 0 });
    expect(requests.rows[0].breachedAt).toEqual(BASE);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].action).toBe("sla_breached");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "service_request.sla_breached",
        resourceId: "req-due",
      }),
    );
    expect(notifications.notify).toHaveBeenCalledTimes(1);

    const second = await svc.sweepSlaBreaches(BASE);
    expect(second).toEqual({ breached: 0, escalated: 0 });
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(events.rows).toHaveLength(1);

    // dueAt + max(24h, 24h) 之后触发升级；此时 req-future 也已到期，应补记超时
    const escalationNow = new Date(BASE.getTime() + 24 * HOUR);
    const third = await svc.sweepSlaBreaches(escalationNow);
    expect(third).toEqual({ breached: 1, escalated: 1 });
    expect(requests.rows[0].escalationNotifiedAt).toEqual(escalationNow);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "service_request.sla_escalated",
        resourceId: "req-due",
      }),
    );
    expect(userNotifications.create).toHaveBeenCalledTimes(1);
    expect(userNotifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1, severity: "critical" }),
    );

    const fourth = await svc.sweepSlaBreaches(escalationNow);
    expect(fourth).toEqual({ breached: 0, escalated: 0 });
    expect(userNotifications.create).toHaveBeenCalledTimes(1);
  });

  it("fails open when notification channel throws", async () => {
    const { svc, requests } = makeHarness({ notifyThrows: true });
    requests.rows.push(
      makeRequest("req-due", {
        dueAt: new Date(BASE.getTime() - HOUR),
        createdAt: new Date(BASE.getTime() - 25 * HOUR),
      }),
    );
    const result = await svc.sweepSlaBreaches(BASE);
    expect(result).toEqual({ breached: 1, escalated: 0 });
    expect(requests.rows[0].breachedAt).toEqual(BASE);
  });

  it("rejects non-ADMIN sweep callers with 403 SERVICE_REQUEST_SLA_FORBIDDEN", async () => {
    const { svc } = makeHarness();
    await expect(svc.sweepForUser(ALICE)).rejects.toMatchObject({
      errorCode: "SERVICE_REQUEST_SLA_FORBIDDEN",
      status: 403,
    });
  });
});
