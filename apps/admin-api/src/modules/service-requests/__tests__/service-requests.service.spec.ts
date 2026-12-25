import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ServiceRequestsService } from "../service-requests.service";
import type { ServiceRequestField } from "../service-requests.constants";
import type { ServiceRequestTemplate } from "../entities/service-request-template.entity";
import type { ServiceRequest } from "../entities/service-request.entity";
import type { ServiceRequestEvent } from "../entities/service-request-event.entity";

/**
 * W7-8 服务台申请单服务单测（内存假仓储，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 模板 CRUD：名称唯一、fields 深校验（key 唯一 / type 白名单 / select 选项）、
 *      非管理员只看启用模板、删除模板后申请仍保留模板名快照；
 *  (b) 表单校验：必填缺失 / 选项非法 / 数字非法 / 必填勾选未勾 / 可选归一化；
 *  (c) 提交申请：模板停用 409、成功写 submitted 事件与审计；
 *  (d) 状态机：approve / reject / start / fulfill / cancel 及条件 UPDATE
 *      （前置状态谓词进 WHERE；命中 0 行 → 409 INVALID_STATE）；
 *  (e) 权限：非管理员审批 403；非处理人完成 403；非本人取消 / 读详情同形 404；
 *      列表默认 mine，scope=all 仅 ADMIN 生效；
 *  (f) 审计 fail-open：审计写失败不影响业务成功。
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
const CAROL: AuthUser = {
  id: 4,
  username: "carol",
  email: "carol@x",
  role: UserRole.USER,
  isActive: true,
};

const TPL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TPL_DISABLED_ID = "aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb";
const TPL_OTHER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-cccccccccccc";
const REQ_SUBMITTED_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REQ_APPROVED_ID = "bbbbbbbb-bbbb-4bbb-8bbb-cccccccccccc";
const REQ_IN_PROGRESS_ID = "bbbbbbbb-bbbb-4bbb-8bbb-dddddddddddd";
const REQ_FULFILLED_ID = "bbbbbbbb-bbbb-4bbb-8bbb-eeeeeeeeeeee";
const REQ_CANCELLED_ID = "bbbbbbbb-bbbb-4bbb-8bbb-ffffffffffff";

const baseDate = new Date("2026-12-24T10:00:00Z");

const TEMPLATE_FIELDS: ServiceRequestField[] = [
  { key: "reason", label: "申请原因", type: "textarea", required: true },
  { key: "amount", label: "金额", type: "number", required: true },
  {
    key: "category",
    label: "类别",
    type: "select",
    required: true,
    options: ["设备", "软件"],
  },
  { key: "needDate", label: "期望日期", type: "date", required: false },
  { key: "urgent", label: "是否加急", type: "checkbox", required: true },
  { key: "note", label: "备注", type: "text", required: false },
];

const VALID_FORM: Record<string, unknown> = {
  reason: " 需要新电脑 ",
  amount: 8800,
  category: "设备",
  needDate: "2026-12-31",
  urgent: true,
  note: "  尽快  ",
};

type AnyRow = Record<string, unknown>;
const asRow = (value: object): AnyRow => value as AnyRow;

/** 支持等值条件与 TypeORM `In(...)` / `IsNull()` 操作符的 where 匹配。 */
function matchesValue(expected: unknown, actual: unknown): boolean {
  if (
    expected &&
    typeof expected === "object" &&
    "type" in (expected as object) &&
    "value" in (expected as object)
  ) {
    const op = expected as { type: string; value: unknown };
    if (op.type === "in" && Array.isArray(op.value)) {
      return op.value.includes(actual);
    }
    if (op.type === "isNull") {
      return actual === null || actual === undefined;
    }
  }
  return actual === expected;
}

function matchesWhere(where: unknown, row: object): boolean {
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhere(clause, row));
  }
  if (!where || typeof where !== "object") return true;
  const record = asRow(row);
  return Object.entries(where as AnyRow).every(([key, value]) =>
    matchesValue(value, record[key]),
  );
}

function sortRows<T extends object>(
  rows: T[],
  order?: Record<string, "ASC" | "DESC">,
): T[] {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of entries) {
      const av = asRow(a)[key];
      const bv = asRow(b)[key];
      const cmp =
        av instanceof Date && bv instanceof Date
          ? av.getTime() - bv.getTime()
          : String(av).localeCompare(String(bv));
      if (cmp !== 0) return direction === "ASC" ? cmp : -cmp;
    }
    return 0;
  });
}

function makeRepo<T extends object>(rows: T[], prefix: string) {
  let seq = rows.length;
  const nextId = () => `${prefix}-${++seq}`;
  const repo = {
    rows,
    find: jest.fn(
      async (
        opts: { where?: unknown; order?: Record<string, "ASC" | "DESC"> } = {},
      ) =>
        sortRows(
          rows.filter((row) => matchesWhere(opts.where, row)),
          opts.order,
        ),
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
    findAndCount: jest.fn(
      async (
        opts: {
          where?: unknown;
          order?: Record<string, "ASC" | "DESC">;
          skip?: number;
          take?: number;
        } = {},
      ) => {
        const matched = sortRows(
          rows.filter((row) => matchesWhere(opts.where, row)),
          opts.order,
        );
        const start = opts.skip ?? 0;
        const end = opts.take === undefined ? undefined : start + opts.take;
        return [matched.slice(start, end), matched.length] as const;
      },
    ),
    create: jest.fn((entity: object) => ({ ...entity })),
    insert: jest.fn(async (entity: object) => {
      const row: AnyRow = { ...entity };
      if (row.id === undefined) row.id = nextId();
      if (row.createdAt === undefined) row.createdAt = new Date();
      if (row.updatedAt === undefined && !("action" in row)) {
        row.updatedAt = new Date();
      }
      rows.push(row as unknown as T);
      return { identifiers: [{ id: row.id }] };
    }),
    update: jest.fn(async (criteria: unknown, patch: object) => {
      let affected = 0;
      for (const row of rows) {
        if (!matchesWhere(criteria, row)) continue;
        Object.assign(asRow(row), patch, { updatedAt: new Date() });
        affected += 1;
      }
      return { affected };
    }),
    delete: jest.fn(async (criteria: object) => {
      const index = rows.findIndex((row) => matchesWhere(criteria, row));
      if (index >= 0) rows.splice(index, 1);
      return { affected: index >= 0 ? 1 : 0 };
    }),
  };
  return repo;
}

function seedTemplates(): ServiceRequestTemplate[] {
  return [
    {
      id: TPL_ID,
      name: "IT 设备申请",
      description: "申请电脑 / 外设",
      category: "IT",
      icon: "laptop",
      fields: TEMPLATE_FIELDS,
      enabled: true,
      slaHours: 24,
      createdByUserId: String(ADMIN.id),
      createdAt: baseDate,
      updatedAt: baseDate,
    },
    {
      id: TPL_DISABLED_ID,
      name: "已停用模板",
      description: null,
      category: null,
      icon: null,
      fields: [{ key: "reason", label: "原因", type: "text", required: true }],
      enabled: false,
      slaHours: null,
      createdByUserId: String(ADMIN.id),
      createdAt: baseDate,
      updatedAt: baseDate,
    },
    {
      id: TPL_OTHER_ID,
      name: "权限申请",
      description: null,
      category: "权限",
      icon: null,
      fields: [],
      enabled: true,
      slaHours: null,
      createdByUserId: String(ADMIN.id),
      createdAt: new Date(baseDate.getTime() - 1000),
      updatedAt: baseDate,
    },
  ];
}

function seedRequest(
  id: string,
  overrides: Partial<ServiceRequest> = {},
): ServiceRequest {
  return {
    id,
    templateId: TPL_ID,
    templateName: "IT 设备申请",
    requesterUserId: String(ALICE.id),
    title: "申请电脑",
    formData: { ...VALID_FORM },
    status: "submitted",
    dueAt: null,
    breachedAt: null,
    escalationNotifiedAt: null,
    approverUserId: null,
    approvedAt: null,
    decisionNote: null,
    assigneeUserId: null,
    fulfilledAt: null,
    fulfillNote: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedRequests(): ServiceRequest[] {
  return [
    seedRequest(REQ_SUBMITTED_ID),
    seedRequest(REQ_APPROVED_ID, {
      title: "已通过的申请",
      status: "approved",
      approverUserId: String(ADMIN.id),
      approvedAt: baseDate,
      decisionNote: "同意",
    }),
    seedRequest(REQ_IN_PROGRESS_ID, {
      title: "处理中的申请",
      requesterUserId: String(BOB.id),
      status: "in_progress",
      approverUserId: String(ADMIN.id),
      approvedAt: baseDate,
      assigneeUserId: String(BOB.id),
    }),
    seedRequest(REQ_FULFILLED_ID, {
      title: "已完成的申请",
      requesterUserId: String(BOB.id),
      status: "fulfilled",
      approverUserId: String(ADMIN.id),
      approvedAt: baseDate,
      assigneeUserId: String(ADMIN.id),
      fulfilledAt: baseDate,
      fulfillNote: "已交付",
    }),
    seedRequest(REQ_CANCELLED_ID, {
      title: "已取消的申请",
      requesterUserId: String(CAROL.id),
      status: "cancelled",
    }),
  ];
}

function seedEvents(): ServiceRequestEvent[] {
  return [
    {
      id: "evt-seed-1",
      requestId: REQ_SUBMITTED_ID,
      actorUserId: String(ALICE.id),
      action: "submitted",
      note: null,
      createdAt: baseDate,
    },
    {
      id: "evt-seed-2",
      requestId: REQ_APPROVED_ID,
      actorUserId: String(ALICE.id),
      action: "submitted",
      note: null,
      createdAt: baseDate,
    },
    {
      id: "evt-seed-3",
      requestId: REQ_APPROVED_ID,
      actorUserId: String(ADMIN.id),
      action: "approved",
      note: "同意",
      createdAt: new Date(baseDate.getTime() + 1000),
    },
  ];
}

function makeService(
  opts: {
    templates?: ServiceRequestTemplate[];
    requests?: ServiceRequest[];
    events?: ServiceRequestEvent[];
    audit?: { log: jest.Mock } | null;
  } = {},
) {
  const templatesRepo = makeRepo(opts.templates ?? seedTemplates(), "tpl");
  const requestsRepo = makeRepo(opts.requests ?? seedRequests(), "req");
  const eventsRepo = makeRepo(opts.events ?? seedEvents(), "evt");
  const audit =
    opts.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : opts.audit;
  const service = new ServiceRequestsService(
    templatesRepo as never,
    requestsRepo as never,
    eventsRepo as never,
    audit as never,
  );
  return { service, templatesRepo, requestsRepo, eventsRepo, audit };
}

/** 断言抛出的稳定错误码与 HTTP 状态。 */
async function expectError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<{ params?: Record<string, unknown> | null }> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as {
    errorCode?: string;
    params?: Record<string, unknown> | null;
    getStatus?: () => number;
  } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
  return { params: err?.params };
}

describe("ServiceRequestsService", () => {
  // ── 模板 CRUD ─────────────────────────────────────────────────────────

  it("模板列表：非管理员只看启用模板；ADMIN includeDisabled=true 看全部", async () => {
    const { service } = makeService();

    const userList = await service.listTemplates(ALICE, {});
    expect(userList.items.map((item) => item.id)).toEqual([
      TPL_ID,
      TPL_OTHER_ID,
    ]);

    // 非管理员即使传 includeDisabled 也只拿到启用模板。
    const clamped = await service.listTemplates(ALICE, {
      includeDisabled: true,
    });
    expect(clamped.items.map((item) => item.id)).toEqual([
      TPL_ID,
      TPL_OTHER_ID,
    ]);

    const adminDefault = await service.listTemplates(ADMIN, {});
    expect(adminDefault.items).toHaveLength(2);

    const adminAll = await service.listTemplates(ADMIN, {
      includeDisabled: true,
    });
    expect(adminAll.items).toHaveLength(3);
  });

  it("模板详情：非管理员读已停用模板 404；ADMIN 可读", async () => {
    const { service } = makeService();
    await expectError(
      service.getTemplate(ALICE, TPL_DISABLED_ID),
      "SERVICE_REQUEST_TEMPLATE_NOT_FOUND",
      404,
    );
    await expectError(
      service.getTemplate(ALICE, "missing-template"),
      "SERVICE_REQUEST_TEMPLATE_NOT_FOUND",
      404,
    );
    const adminView = await service.getTemplate(ADMIN, TPL_DISABLED_ID);
    expect(adminView.enabled).toBe(false);
    expect(adminView.fields[0]).toMatchObject({
      key: "reason",
      required: true,
      options: [],
      placeholder: null,
    });
  });

  it("新建模板：fields 归一化（trim / options / required），写审计", async () => {
    const { service, templatesRepo, audit } = makeService();
    const created = await service.createTemplate(ADMIN, {
      name: "  报销申请  ",
      description: " 差旅报销 ",
      category: " 财务 ",
      icon: "wallet",
      enabled: true,
      slaHours: 48,
      fields: [
        {
          key: " invoice ",
          label: " 发票号 ",
          type: "text",
          required: true,
          placeholder: " 请输入 ",
        },
        {
          key: "type",
          label: "类型",
          type: "select",
          required: true,
          options: [" 差旅 ", "招待"],
        },
        { key: "agree", label: "确认", type: "checkbox" },
      ],
    });

    expect(created).toMatchObject({
      name: "报销申请",
      description: "差旅报销",
      category: "财务",
      icon: "wallet",
      enabled: true,
      slaHours: 48,
      createdByUserId: String(ADMIN.id),
    });
    expect(created.fields).toEqual([
      {
        key: "invoice",
        label: "发票号",
        type: "text",
        required: true,
        options: [],
        placeholder: "请输入",
      },
      {
        key: "type",
        label: "类型",
        type: "select",
        required: true,
        options: ["差旅", "招待"],
        placeholder: null,
      },
      {
        key: "agree",
        label: "确认",
        type: "checkbox",
        required: false,
        options: [],
        placeholder: null,
      },
    ]);
    expect(templatesRepo.insert).toHaveBeenCalledTimes(1);
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "service_request.template_create",
        resource: "service_request",
        resourceId: created.id,
      }),
    );
  });

  it("新建模板：名称重复 → 409 DUPLICATE_TEMPLATE", async () => {
    const { service } = makeService();
    const { params } = await expectError(
      service.createTemplate(ADMIN, {
        name: " IT 设备申请 ",
        fields: [],
      }),
      "SERVICE_REQUEST_DUPLICATE_TEMPLATE",
      409,
    );
    expect(params).toEqual({ name: "IT 设备申请" });
  });

  it("模板 fields 校验：重复 key / 空 key / 非法 type / select 缺选项均 INVALID_TEMPLATE", async () => {
    const { service } = makeService();

    const dup = await expectError(
      service.createTemplate(ADMIN, {
        name: "重复 key 模板",
        fields: [
          { key: "account", label: "账号", type: "text" },
          { key: " account ", label: "再次", type: "text" },
        ],
      }),
      "SERVICE_REQUEST_INVALID_TEMPLATE",
      400,
    );
    expect(dup.params).toEqual({ field: "account", reason: "duplicate_key" });

    const emptyKey = await expectError(
      service.createTemplate(ADMIN, {
        name: "空 key 模板",
        fields: [{ key: "  ", label: "账号", type: "text" }],
      }),
      "SERVICE_REQUEST_INVALID_TEMPLATE",
      400,
    );
    expect(emptyKey.params).toEqual({
      field: "fields[0].key",
      reason: "key_required",
    });

    const badType = await expectError(
      service.createTemplate(ADMIN, {
        name: "非法类型模板",
        fields: [{ key: "x", label: "X", type: "file" as never }],
      }),
      "SERVICE_REQUEST_INVALID_TEMPLATE",
      400,
    );
    expect(badType.params).toEqual({ field: "x", reason: "invalid_type" });

    const noOptions = await expectError(
      service.createTemplate(ADMIN, {
        name: "无选项下拉",
        fields: [{ key: "level", label: "级别", type: "select" }],
      }),
      "SERVICE_REQUEST_INVALID_TEMPLATE",
      400,
    );
    expect(noOptions.params).toEqual({
      field: "level",
      reason: "options_required",
    });

    const emptyOptions = await expectError(
      service.createTemplate(ADMIN, {
        name: "空选项下拉",
        fields: [
          { key: "level", label: "级别", type: "select", options: [" "] },
        ],
      }),
      "SERVICE_REQUEST_INVALID_TEMPLATE",
      400,
    );
    expect(emptyOptions.params).toEqual({
      field: "level",
      reason: "invalid_option",
    });
  });

  it("更新模板：字段级可选、名称查重、fields 整组替换、审计；删除模板保留申请快照", async () => {
    const { service, templatesRepo, requestsRepo, audit } = makeService();

    const updated = await service.updateTemplate(ADMIN, TPL_ID, {
      name: "IT 设备申请（新）",
      description: null,
      enabled: false,
      slaHours: 12,
      fields: [{ key: "reason", label: "原因", type: "text", required: true }],
    });
    expect(updated).toMatchObject({
      name: "IT 设备申请（新）",
      description: null,
      enabled: false,
      slaHours: 12,
    });
    expect(updated.fields).toEqual([
      {
        key: "reason",
        label: "原因",
        type: "text",
        required: true,
        options: [],
        placeholder: null,
      },
    ]);
    expect(templatesRepo.update).toHaveBeenCalledTimes(1);
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "service_request.template_update",
        resource: "service_request",
        resourceId: TPL_ID,
      }),
    );

    // 改成已存在的模板名 → 409。
    await expectError(
      service.updateTemplate(ADMIN, TPL_ID, { name: "权限申请" }),
      "SERVICE_REQUEST_DUPLICATE_TEMPLATE",
      409,
    );
    // 同名更新（自身）不冲突。
    await expect(
      service.updateTemplate(ADMIN, TPL_ID, { name: "IT 设备申请（新）" }),
    ).resolves.toMatchObject({ name: "IT 设备申请（新）" });

    // 删除模板：直接删；既有申请保留 templateName 快照且仍可读。
    await service.removeTemplate(ADMIN, TPL_ID);
    expect(templatesRepo.rows.find((row) => row.id === TPL_ID)).toBeUndefined();
    expect(
      requestsRepo.rows.find((row) => row.id === REQ_SUBMITTED_ID),
    ).toMatchObject({ templateName: "IT 设备申请" });
    const detail = await service.get(ALICE, REQ_SUBMITTED_ID);
    expect(detail.templateName).toBe("IT 设备申请");
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "service_request.template_delete",
        resource: "service_request",
        resourceId: TPL_ID,
      }),
    );
  });

  it("删除/更新不存在的模板 → 404 TEMPLATE_NOT_FOUND", async () => {
    const { service } = makeService();
    await expectError(
      service.updateTemplate(ADMIN, "missing-template", { enabled: false }),
      "SERVICE_REQUEST_TEMPLATE_NOT_FOUND",
      404,
    );
    await expectError(
      service.removeTemplate(ADMIN, "missing-template"),
      "SERVICE_REQUEST_TEMPLATE_NOT_FOUND",
      404,
    );
  });

  // ── 提交申请与表单校验 ────────────────────────────────────────────────

  it("提交申请：成功创建 submitted + 事件 + 审计，并归一化 formData", async () => {
    const { service, requestsRepo, eventsRepo, audit } = makeService();
    const created = await service.create(ALICE, {
      templateId: TPL_ID,
      title: "  申请新电脑  ",
      formData: { ...VALID_FORM, extra: "ignored" },
    });

    expect(created).toMatchObject({
      templateId: TPL_ID,
      templateName: "IT 设备申请",
      requesterUserId: String(ALICE.id),
      title: "申请新电脑",
      status: "submitted",
      approverUserId: null,
      assigneeUserId: null,
    });
    expect(created.formData).toEqual({
      reason: "需要新电脑",
      amount: 8800,
      category: "设备",
      needDate: "2026-12-31",
      urgent: true,
      note: "尽快",
    });
    expect(requestsRepo.insert).toHaveBeenCalledTimes(1);
    expect(eventsRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: created.id,
        actorUserId: String(ALICE.id),
        action: "submitted",
        note: null,
      }),
    );
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "service_request.create",
        resource: "service_request",
        resourceId: created.id,
      }),
    );
  });

  it("提交申请：模板不存在 404、已停用 409", async () => {
    const { service } = makeService();
    await expectError(
      service.create(ALICE, {
        templateId: "missing-template",
        title: "x",
        formData: {},
      }),
      "SERVICE_REQUEST_TEMPLATE_NOT_FOUND",
      404,
    );
    await expectError(
      service.create(ALICE, {
        templateId: TPL_DISABLED_ID,
        title: "x",
        formData: { reason: "x" },
      }),
      "SERVICE_REQUEST_TEMPLATE_DISABLED",
      409,
    );
  });

  it("表单校验：必填缺失 / 选项非法 / 数字非法 / 必填勾选未勾 / 日期非法", async () => {
    const { service, requestsRepo } = makeService();

    const missing = await expectError(
      service.create(ALICE, {
        templateId: TPL_ID,
        title: "缺字段",
        formData: { ...VALID_FORM, reason: "   " },
      }),
      "SERVICE_REQUEST_INVALID_FORM",
      400,
    );
    expect(missing.params).toEqual({ field: "reason", reason: "required" });

    const badOption = await expectError(
      service.create(ALICE, {
        templateId: TPL_ID,
        title: "坏选项",
        formData: { ...VALID_FORM, category: "餐饮" },
      }),
      "SERVICE_REQUEST_INVALID_FORM",
      400,
    );
    expect(badOption.params).toEqual({
      field: "category",
      reason: "invalid_option",
    });

    const badNumber = await expectError(
      service.create(ALICE, {
        templateId: TPL_ID,
        title: "坏数字",
        formData: { ...VALID_FORM, amount: "abc" },
      }),
      "SERVICE_REQUEST_INVALID_FORM",
      400,
    );
    expect(badNumber.params).toEqual({
      field: "amount",
      reason: "invalid_number",
    });

    const unchecked = await expectError(
      service.create(ALICE, {
        templateId: TPL_ID,
        title: "未勾选",
        formData: { ...VALID_FORM, urgent: false },
      }),
      "SERVICE_REQUEST_INVALID_FORM",
      400,
    );
    expect(unchecked.params).toEqual({ field: "urgent", reason: "required" });

    const badDate = await expectError(
      service.create(ALICE, {
        templateId: TPL_ID,
        title: "坏日期",
        formData: { ...VALID_FORM, needDate: "not-a-date" },
      }),
      "SERVICE_REQUEST_INVALID_FORM",
      400,
    );
    expect(badDate.params).toEqual({
      field: "needDate",
      reason: "invalid_date",
    });

    // 失败路径不落库。
    expect(requestsRepo.insert).not.toHaveBeenCalled();
  });

  it("表单校验：可选字段缺失归一化为 null/false，数字字符串可转数字", async () => {
    const { service } = makeService();
    const created = await service.create(ALICE, {
      templateId: TPL_ID,
      title: "最小表单",
      formData: {
        reason: "原因",
        amount: " 12.5 ",
        category: "软件",
        urgent: true,
      },
    });
    expect(created.formData).toEqual({
      reason: "原因",
      amount: 12.5,
      category: "软件",
      needDate: null,
      urgent: true,
      note: null,
    });
  });

  // ── 状态机与条件写 ────────────────────────────────────────────────────

  it("审批通过：submitted → approved，写字段 + 事件 + 审计；重复审批 409", async () => {
    const { service, requestsRepo, eventsRepo, audit } = makeService();
    const approved = await service.approve(ADMIN, REQ_SUBMITTED_ID, {
      note: "  同意采购 ",
    });

    expect(approved).toMatchObject({
      id: REQ_SUBMITTED_ID,
      status: "approved",
      approverUserId: String(ADMIN.id),
      decisionNote: "同意采购",
    });
    expect(approved.approvedAt).toBeInstanceOf(Date);

    // 条件 UPDATE：where 必须带前置状态谓词（status: In([...])）。
    expect(requestsRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: REQ_SUBMITTED_ID,
        status: expect.objectContaining({ type: "in", value: ["submitted"] }),
      }),
      expect.objectContaining({ status: "approved" }),
    );
    expect(eventsRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: REQ_SUBMITTED_ID,
        actorUserId: String(ADMIN.id),
        action: "approved",
        note: "同意采购",
      }),
    );
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "service_request.approve",
        resource: "service_request",
        resourceId: REQ_SUBMITTED_ID,
      }),
    );

    const again = await expectError(
      service.approve(ADMIN, REQ_SUBMITTED_ID, {}),
      "SERVICE_REQUEST_INVALID_STATE",
      409,
    );
    expect(again.params).toEqual({ status: "approved" });
  });

  it("驳回：submitted → rejected；已通过后驳回 409", async () => {
    const { service, eventsRepo } = makeService();
    const rejected = await service.reject(ADMIN, REQ_SUBMITTED_ID, {
      note: "预算不足",
    });
    expect(rejected).toMatchObject({
      status: "rejected",
      approverUserId: String(ADMIN.id),
      decisionNote: "预算不足",
    });
    expect(eventsRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ action: "rejected", note: "预算不足" }),
    );

    await expectError(
      service.reject(ADMIN, REQ_APPROVED_ID, {}),
      "SERVICE_REQUEST_INVALID_STATE",
      409,
    );
  });

  it("开始处理：approved → in_progress；缺省处理人为当前管理员，可指定他人", async () => {
    const { service, eventsRepo } = makeService();

    const started = await service.start(ADMIN, REQ_APPROVED_ID, {
      note: "开始处理",
    });
    expect(started).toMatchObject({
      status: "in_progress",
      assigneeUserId: String(ADMIN.id),
    });
    expect(eventsRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ action: "started", note: "开始处理" }),
    );

    // 新造一条 approved 指定给 BOB。
    const second = seedRequest("bbbbbbbb-bbbb-4bbb-8bbb-111111111111", {
      status: "approved",
      approverUserId: String(ADMIN.id),
    });
    const { service: svc2 } = makeService({
      requests: [second],
      events: [],
    });
    const assigned = await svc2.start(ADMIN, second.id, {
      assigneeUserId: " 3 ",
    });
    expect(assigned.assigneeUserId).toBe("3");

    // 非 approved 不能开始。
    await expectError(
      service.start(ADMIN, REQ_SUBMITTED_ID, {}),
      "SERVICE_REQUEST_INVALID_STATE",
      409,
    );
  });

  it("完成处理：仅 ADMIN 或当前处理人；越权 403；状态不符 409", async () => {
    const { service, eventsRepo } = makeService();

    // 处理中申请（assignee = BOB）：BOB 可完成。
    const fulfilled = await service.fulfill(BOB, REQ_IN_PROGRESS_ID, {
      note: " 已发放 ",
    });
    expect(fulfilled).toMatchObject({
      status: "fulfilled",
      fulfillNote: "已发放",
    });
    expect(fulfilled.fulfilledAt).toBeInstanceOf(Date);
    expect(eventsRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ action: "fulfilled", note: "已发放" }),
    );

    // 另一条处理中申请：非处理人 ALICE → 403。
    const inProgress = seedRequest("bbbbbbbb-bbbb-4bbb-8bbb-222222222222", {
      status: "in_progress",
      assigneeUserId: String(BOB.id),
      approverUserId: String(ADMIN.id),
    });
    const { service: svc2 } = makeService({
      requests: [inProgress],
      events: [],
    });
    await expectError(
      svc2.fulfill(ALICE, inProgress.id, {}),
      "SERVICE_REQUEST_FORBIDDEN",
      403,
    );
    await expectError(
      svc2.fulfill(CAROL, inProgress.id, {}),
      "SERVICE_REQUEST_FORBIDDEN",
      403,
    );
    // ADMIN 不是处理人也可完成。
    await expect(
      svc2.fulfill(ADMIN, inProgress.id, { note: "管理员代完成" }),
    ).resolves.toMatchObject({ status: "fulfilled" });

    // 非 in_progress 状态 → 409。
    await expectError(
      service.fulfill(ADMIN, REQ_APPROVED_ID, {}),
      "SERVICE_REQUEST_INVALID_STATE",
      409,
    );
  });

  it("取消：申请人本人可取消 submitted / approved；非本人同形 404；终态 409", async () => {
    const { service, eventsRepo } = makeService();

    const cancelled = await service.cancel(ALICE, REQ_SUBMITTED_ID);
    expect(cancelled.status).toBe("cancelled");
    expect(eventsRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: REQ_SUBMITTED_ID,
        actorUserId: String(ALICE.id),
        action: "cancelled",
        note: null,
      }),
    );

    const approvedCancel = await service.cancel(ALICE, REQ_APPROVED_ID);
    expect(approvedCancel.status).toBe("cancelled");

    // 非本人（包括管理员）与不存在同形 404（REQ_IN_PROGRESS 申请人是 BOB）。
    await expectError(
      service.cancel(ALICE, REQ_IN_PROGRESS_ID),
      "SERVICE_REQUEST_NOT_FOUND",
      404,
    );
    await expectError(
      service.cancel(ADMIN, REQ_IN_PROGRESS_ID),
      "SERVICE_REQUEST_NOT_FOUND",
      404,
    );
    await expectError(
      service.cancel(ALICE, "missing-request"),
      "SERVICE_REQUEST_NOT_FOUND",
      404,
    );

    // 已取消 / 已驳回等非允许状态 → 409。
    await expectError(
      service.cancel(CAROL, REQ_CANCELLED_ID),
      "SERVICE_REQUEST_INVALID_STATE",
      409,
    );
    await expectError(
      service.cancel(ALICE, REQ_SUBMITTED_ID),
      "SERVICE_REQUEST_INVALID_STATE",
      409,
    );
  });

  it("条件写并发竞争：UPDATE 命中 0 行时读回当前状态并抛 409 INVALID_STATE", async () => {
    const { service, requestsRepo } = makeService();
    requestsRepo.update.mockImplementationOnce(async () => {
      const row = requestsRepo.rows.find(
        (item) => item.id === REQ_SUBMITTED_ID,
      );
      if (row) row.status = "cancelled";
      return { affected: 0 };
    });

    const { params } = await expectError(
      service.approve(ADMIN, REQ_SUBMITTED_ID, {}),
      "SERVICE_REQUEST_INVALID_STATE",
      409,
    );
    expect(params).toEqual({ status: "cancelled" });
  });

  // ── 权限 ──────────────────────────────────────────────────────────────

  it("权限：非管理员审批 / 驳回 / 开始 → 403 FORBIDDEN", async () => {
    const { service } = makeService();
    await expectError(
      service.approve(ALICE, REQ_SUBMITTED_ID, {}),
      "SERVICE_REQUEST_FORBIDDEN",
      403,
    );
    await expectError(
      service.reject(ALICE, REQ_SUBMITTED_ID, {}),
      "SERVICE_REQUEST_FORBIDDEN",
      403,
    );
    await expectError(
      service.start(ALICE, REQ_APPROVED_ID, {}),
      "SERVICE_REQUEST_FORBIDDEN",
      403,
    );
  });

  it("读隔离：申请人 / 审批人 / 处理人 / ADMIN 可见，其他人 404", async () => {
    const { service } = makeService();

    // 申请人 ALICE 可读。
    const own = await service.get(ALICE, REQ_SUBMITTED_ID);
    expect(own.id).toBe(REQ_SUBMITTED_ID);
    expect(own.events.map((event) => event.action)).toEqual(["submitted"]);

    // 处理人 BOB 可读 in_progress；管理员可读。
    await expect(service.get(BOB, REQ_IN_PROGRESS_ID)).resolves.toMatchObject({
      id: REQ_IN_PROGRESS_ID,
    });
    await expect(service.get(ADMIN, REQ_IN_PROGRESS_ID)).resolves.toMatchObject(
      { id: REQ_IN_PROGRESS_ID },
    );

    // 审批人 ADMIN 可读 approved 详情（含时间线顺序）。
    const approved = await service.get(ADMIN, REQ_APPROVED_ID);
    expect(approved.events.map((event) => event.action)).toEqual([
      "submitted",
      "approved",
    ]);

    // 无关用户 CAROL 与不存在同形 404。
    await expectError(
      service.get(CAROL, REQ_SUBMITTED_ID),
      "SERVICE_REQUEST_NOT_FOUND",
      404,
    );
    await expectError(
      service.get(CAROL, "missing-request"),
      "SERVICE_REQUEST_NOT_FOUND",
      404,
    );
  });

  it("列表：普通用户默认 mine 且 scope=all 不生效；ADMIN scope=all 看全量；支持 status / templateId 过滤与分页", async () => {
    const { service } = makeService();

    const aliceMine = await service.list(ALICE, {});
    expect(aliceMine.items.map((item) => item.id).sort()).toEqual(
      [REQ_SUBMITTED_ID, REQ_APPROVED_ID].sort(),
    );
    expect(aliceMine.total).toBe(2);

    const aliceAll = await service.list(ALICE, { scope: "all" });
    expect(aliceAll.items.map((item) => item.id).sort()).toEqual(
      [REQ_SUBMITTED_ID, REQ_APPROVED_ID].sort(),
    );

    const adminAll = await service.list(ADMIN, { scope: "all" });
    expect(adminAll.total).toBe(5);
    expect(adminAll.items[0]).toMatchObject({ templateName: "IT 设备申请" });

    const adminMine = await service.list(ADMIN, {});
    expect(adminMine.total).toBe(0);

    const filtered = await service.list(ADMIN, {
      scope: "all",
      status: "approved",
    });
    expect(filtered.items.map((item) => item.id)).toEqual([REQ_APPROVED_ID]);

    const byTemplate = await service.list(ADMIN, {
      scope: "all",
      templateId: TPL_ID,
    });
    expect(byTemplate.total).toBe(5);

    const paged = await service.list(ADMIN, {
      scope: "all",
      page: 2,
      pageSize: 2,
    });
    expect(paged).toMatchObject({
      page: 2,
      pageSize: 2,
      total: 5,
      totalPages: 3,
    });
    expect(paged.items).toHaveLength(2);

    // 越界分页参数被钳制。
    const clamped = await service.list(ADMIN, {
      scope: "all",
      page: -5,
      pageSize: 999,
    });
    expect(clamped.page).toBe(1);
    expect(clamped.pageSize).toBe(100);
  });

  // ── 审计 fail-open ────────────────────────────────────────────────────

  it("审计写失败 fail-open：业务操作仍成功", async () => {
    const audit = {
      log: jest.fn(async () => {
        throw new Error("audit down");
      }),
    };
    const { service } = makeService({ audit });
    await expect(
      service.approve(ADMIN, REQ_SUBMITTED_ID, {}),
    ).resolves.toMatchObject({ status: "approved" });
    expect(audit.log).toHaveBeenCalledTimes(1);
  });
});
