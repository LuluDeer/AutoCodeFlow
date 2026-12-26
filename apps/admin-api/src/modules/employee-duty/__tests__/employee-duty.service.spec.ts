/**
 * W4-7 值守职责域 colocated 单测：纯校验 / CAS 冲突 / 版本递增（假仓储，不连真库）。
 * 真实 PG 落账、冷却 / 预算 / 并发去重 / 动作分支见 artifacts/enterprise-w4/verify-w4-duty.spec.ts。
 */
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { EmployeeDutyService } from "../employee-duty.service";
import { EmployeeDutyError } from "../employee-duty.errors";
import { EmployeeDutyCharter } from "../entities/employee-duty-charter.entity";
import {
  ListChartersQueryDto,
  type CreateEmployeeDutyCharterDto,
} from "../dto/employee-duty.dto";
import type { DutyActionType } from "../employee-duty.constants";

const actor = { id: 7, username: "tester" };

function makeFakeCharterRepo() {
  const store: EmployeeDutyCharter[] = [];
  return {
    store,
    create(partial: Partial<EmployeeDutyCharter>) {
      return Object.assign(new EmployeeDutyCharter(), partial);
    },
    async insert(entity: EmployeeDutyCharter) {
      entity.id = entity.id ?? "charter-1";
      entity.version = entity.version ?? 1;
      store.push(entity);
      return { identifiers: [{ id: entity.id }] };
    },
    async findOne({ where }: { where: { id: string } }) {
      return store.find((c) => c.id === where.id) ?? null;
    },
    async update(where: { id: string }, patch: Partial<EmployeeDutyCharter>) {
      const row = store.find((c) => c.id === where.id);
      if (row) Object.assign(row, patch);
      return { affected: row ? 1 : 0 };
    },
    async delete({ where }: { where: { id: string } }) {
      const idx = store.findIndex((c) => c.id === where.id);
      if (idx >= 0) store.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    },
  };
}

function makeFakeRunRepo() {
  return {
    async delete() {
      return { affected: 0 };
    },
    async find() {
      return [];
    },
    async findAndCount() {
      return [[], 0];
    },
  };
}

function makeService(employeeExists: boolean) {
  const charterRepo = makeFakeCharterRepo();
  const runRepo = makeFakeRunRepo();
  const dataSource = {
    async query(_sql: string, params: unknown[]) {
      if (employeeExists) return [{ id: params[0] }];
      return [];
    },
  };
  const runner = {
    runCharter: jest.fn().mockResolvedValue({ run: null, claimed: false }),
  };
  const service = new EmployeeDutyService(
    charterRepo as never,
    runRepo as never,
    dataSource as never,
    runner as never,
    null,
  );
  return { service, charterRepo, runner };
}

const baseDto: CreateEmployeeDutyCharterDto = {
  name: "巡检职责",
  employeeId: "emp-1",
  scopeType: "queue",
  scopeRef: "ref-1",
  intervalMinutes: 30,
  actionConfig: { actionType: "notify", target: { userId: 7 } },
};

describe("EmployeeDutyService 校验与 CAS", () => {
  it("归属员工不存在 → 400 EMPLOYEE_DUTY_EMPLOYEE_NOT_FOUND", async () => {
    const { service } = makeService(false);
    await expect(service.create(baseDto, actor)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_DUTY_EMPLOYEE_NOT_FOUND",
    });
  });

  it("动作类型非法 → 400 EMPLOYEE_DUTY_INVALID_ACTION_TYPE", async () => {
    const { service } = makeService(true);
    await expect(
      service.create(
        { ...baseDto, actionConfig: { actionType: "hack" as DutyActionType } },
        actor,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DUTY_INVALID_ACTION_TYPE" });
  });

  it("非全局只读范围缺范围引用 → 400 EMPLOYEE_DUTY_SCOPE_REF_REQUIRED", async () => {
    const { service } = makeService(true);
    await expect(
      service.create(
        { ...baseDto, scopeType: "project", scopeRef: undefined },
        actor,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DUTY_SCOPE_REF_REQUIRED" });
  });

  it("创建成功：version 初始为 1", async () => {
    const { service } = makeService(true);
    const created = await service.create(baseDto, actor);
    expect(created.version).toBe(1);
    expect(created.enabled).toBe(true);
  });

  it("CAS：旧版本号更新抛 409；正确版本号落库并 version+1", async () => {
    const { service, charterRepo } = makeService(true);
    const created = await service.create(baseDto, actor);

    await expect(
      service.update(
        created.id,
        { expectedVersion: 99, name: "不该生效" },
        actor,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DUTY_VERSION_CONFLICT" });
    expect(charterRepo.store[0].version).toBe(1);

    const updated = await service.update(
      created.id,
      { expectedVersion: 1, name: "改名后" },
      actor,
    );
    expect(updated.version).toBe(2);
    expect(charterRepo.store[0].name).toBe("改名后");
  });

  it("toggle 同样走 CAS：版本冲突拒绝，匹配后翻转 enabled", async () => {
    const { service } = makeService(true);
    const created = await service.create(baseDto, actor);

    await expect(
      service.toggle(created.id, { expectedVersion: 2, enabled: false }, actor),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DUTY_VERSION_CONFLICT" });

    const toggled = await service.toggle(
      created.id,
      { expectedVersion: 1, enabled: false },
      actor,
    );
    expect(toggled.enabled).toBe(false);
    expect(toggled.version).toBe(2);
  });

  it("异常均为 EmployeeDutyError 且携带 errorCode 字面量", async () => {
    const { service } = makeService(false);
    const err = await service.create(baseDto, actor).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmployeeDutyError);
    expect((err as EmployeeDutyError).errorCode).toBe(
      "EMPLOYEE_DUTY_EMPLOYEE_NOT_FOUND",
    );
  });

  it("P1: ListChartersQueryDto.enabled 正确解析 ?enabled=false/true，不把 'false' 强转为 true", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const meta = {
      type: "query" as const,
      metatype: ListChartersQueryDto,
    };

    const disabled = await pipe.transform({ enabled: "false" }, meta);
    expect(disabled.enabled).toBe(false);

    const enabled = await pipe.transform({ enabled: "true" }, meta);
    expect(enabled.enabled).toBe(true);

    const boolFalse = await pipe.transform({ enabled: false }, meta);
    expect(boolFalse.enabled).toBe(false);

    const boolTrue = await pipe.transform({ enabled: true }, meta);
    expect(boolTrue.enabled).toBe(true);

    const omitted = await pipe.transform({}, meta);
    expect(omitted.enabled).toBeUndefined();

    await expect(
      pipe.transform({ enabled: "not-a-boolean" }, meta),
    ).rejects.toThrow(BadRequestException);
  });
});
