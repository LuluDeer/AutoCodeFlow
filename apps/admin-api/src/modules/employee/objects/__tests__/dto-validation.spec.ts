import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import {
  CreateBusinessObjectDto,
  UpdateBusinessObjectDto,
} from "../dto/business-object.dto";
import {
  CreateWorkItemDto,
  SetWorkItemBudgetReservationDto,
  TransitionWorkItemDto,
  WorkItemListQueryDto,
} from "../dto/work-item.dto";

/** DTO 校验（HTTP 入口契约；service 层仍会再校验一次）。 */
async function errorsOf<T extends object>(
  cls: new () => T,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const dto = plainToInstance(cls, plain);
  const errors = await validate(dto as object);
  return errors.map((e) => e.property);
}

const EMP = "11111111-1111-4111-8111-111111111111";
const OBJ = "22222222-2222-4222-8222-222222222222";

describe("P2-A DTO 校验", () => {
  it("CreateBusinessObjectDto：合法；缺字段/非法枚举报错", async () => {
    await expect(
      errorsOf(CreateBusinessObjectDto, {
        objectType: "customer",
        externalRef: "C-001",
        name: "张三",
      }),
    ).resolves.toEqual([]);

    await expect(errorsOf(CreateBusinessObjectDto, {})).resolves.toEqual(
      expect.arrayContaining(["objectType", "externalRef", "name"]),
    );
    await expect(
      errorsOf(CreateBusinessObjectDto, {
        objectType: "unknown",
        externalRef: "C-001",
        name: "张三",
      }),
    ).resolves.toContain("objectType");
    await expect(
      errorsOf(CreateBusinessObjectDto, {
        objectType: "customer",
        externalRef: "x".repeat(129),
        name: "张三",
      }),
    ).resolves.toContain("externalRef");
  });

  it("UpdateBusinessObjectDto：expectedVersion 必填且 ≥1；字符串可转换", async () => {
    await expect(
      errorsOf(UpdateBusinessObjectDto, { expectedVersion: 1 }),
    ).resolves.toEqual([]);
    await expect(
      errorsOf(UpdateBusinessObjectDto, { expectedVersion: "2" }),
    ).resolves.toEqual([]);
    await expect(errorsOf(UpdateBusinessObjectDto, {})).resolves.toContain(
      "expectedVersion",
    );
    await expect(
      errorsOf(UpdateBusinessObjectDto, { expectedVersion: 0 }),
    ).resolves.toContain("expectedVersion");
  });

  it("CreateWorkItemDto：UUID 形状、source、ISO 时间、dedupeKey 上限", async () => {
    await expect(
      errorsOf(CreateWorkItemDto, {
        employeeId: EMP,
        businessObjectId: OBJ,
        source: "human",
        dueAt: "2026-12-14T00:00:00.000Z",
        dedupeKey: "order:42",
      }),
    ).resolves.toEqual([]);

    // 默认项目 id（版本位 0）必须被 UUID 形状校验接受。
    await expect(
      errorsOf(CreateWorkItemDto, {
        employeeId: "00000000-0000-0000-0000-000000000001",
      }),
    ).resolves.toEqual([]);

    await expect(
      errorsOf(CreateWorkItemDto, { employeeId: "not-a-uuid" }),
    ).resolves.toContain("employeeId");
    await expect(
      errorsOf(CreateWorkItemDto, {
        employeeId: EMP,
        source: "robot",
      }),
    ).resolves.toContain("source");
    await expect(
      errorsOf(CreateWorkItemDto, {
        employeeId: EMP,
        dueAt: "tomorrow",
      }),
    ).resolves.toContain("dueAt");
    await expect(
      errorsOf(CreateWorkItemDto, {
        employeeId: EMP,
        dedupeKey: "x".repeat(256),
      }),
    ).resolves.toContain("dedupeKey");
  });

  it("TransitionWorkItemDto：to 值域、slaAt ISO、reason 上限", async () => {
    await expect(
      errorsOf(TransitionWorkItemDto, {
        to: "blocked",
        slaAt: "2099-01-01T00:00:00.000Z",
      }),
    ).resolves.toEqual([]);
    await expect(
      errorsOf(TransitionWorkItemDto, { to: "unknown" }),
    ).resolves.toContain("to");
    await expect(
      errorsOf(TransitionWorkItemDto, { to: "blocked", slaAt: "later" }),
    ).resolves.toContain("slaAt");
    await expect(
      errorsOf(TransitionWorkItemDto, {
        to: "running",
        reason: "x".repeat(4001),
      }),
    ).resolves.toContain("reason");
  });

  it("SetWorkItemBudgetReservationDto：null 清空合法；缺失 / 非 UUID 报错", async () => {
    await expect(
      errorsOf(SetWorkItemBudgetReservationDto, { allocationId: null }),
    ).resolves.toEqual([]);
    await expect(
      errorsOf(SetWorkItemBudgetReservationDto, { allocationId: OBJ }),
    ).resolves.toEqual([]);
    await expect(
      errorsOf(SetWorkItemBudgetReservationDto, {}),
    ).resolves.toContain("allocationId");
    await expect(
      errorsOf(SetWorkItemBudgetReservationDto, {
        allocationId: "not-a-uuid",
      }),
    ).resolves.toContain("allocationId");
  });

  it("WorkItemListQueryDto：分页字符串转数字，非法 state/uuid 报错", async () => {
    const dto = plainToInstance(WorkItemListQueryDto, {
      page: "2",
      pageSize: "50",
    });
    await expect(validate(dto as object)).resolves.toEqual([]);
    expect(dto.page).toBe(2);
    expect(dto.pageSize).toBe(50);

    await expect(
      errorsOf(WorkItemListQueryDto, { state: "unknown" }),
    ).resolves.toContain("state");
    await expect(
      errorsOf(WorkItemListQueryDto, { employeeId: "abc" }),
    ).resolves.toContain("employeeId");
  });
});
