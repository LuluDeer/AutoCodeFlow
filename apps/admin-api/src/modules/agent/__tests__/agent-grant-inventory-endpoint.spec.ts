/**
 * R309 · `GET /agent/grants` 端点接线 + Query DTO 校验单测。
 *
 * 装配：controller 直接接假 service（守卫由类级 `@Roles(ADMIN)` 度量，非 ADMIN 403
 * 交真栈 e2e 断言）；DTO 走真实 `ValidationPipe`（与 `main.ts` 同参：whitelist /
 * forbidNonWhitelisted / transform），不经 HTTP / 守卫。
 *
 * 覆盖：
 *  ① 合法空参 → 默认 page=1 / pageSize=20；字符串 trim 生效；
 *  ② 非法值 400：page=0、pageSize=101、username 超 64、toolName 超 128、非数字 page；
 *  ③ controller 把 query 原样委托给 service，返回其结果（不做二次投影/翻转）。
 */
import { BadRequestException, ValidationPipe } from "@nestjs/common";

import { AgentGrantInventoryController } from "../agent-grant-inventory.controller";
import { AgentGrantInventoryQueryDto } from "../dto/agent-grant-inventory.dto";

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function validate<T>(metatype: new () => T, value: object): Promise<T> {
  return pipe.transform(value, { type: "query", metatype }) as Promise<T>;
}

describe("R309 · AgentGrantInventoryQueryDto 校验", () => {
  it("① 空参回落默认值；username/toolName 首尾空格被 trim", async () => {
    const empty = await validate(AgentGrantInventoryQueryDto, {});
    expect(empty.page).toBe(1);
    expect(empty.pageSize).toBe(20);

    const trimmed = await validate(AgentGrantInventoryQueryDto, {
      username: "  alice  ",
      toolName: "  stop_deployment  ",
    });
    expect(trimmed.username).toBe("alice");
    expect(trimmed.toolName).toBe("stop_deployment");
  });

  it("② page=0 → 400；pageSize=101 → 400", async () => {
    await expect(
      validate(AgentGrantInventoryQueryDto, { page: 0 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validate(AgentGrantInventoryQueryDto, { pageSize: 101 }),
    ).rejects.toThrow(BadRequestException);
  });

  it("② username 超 64 → 400；toolName 超 128 → 400", async () => {
    await expect(
      validate(AgentGrantInventoryQueryDto, { username: "x".repeat(65) }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validate(AgentGrantInventoryQueryDto, { toolName: "y".repeat(129) }),
    ).rejects.toThrow(BadRequestException);
    // 边界长度通过。
    await expect(
      validate(AgentGrantInventoryQueryDto, { username: "x".repeat(64) }),
    ).resolves.toBeTruthy();
    await expect(
      validate(AgentGrantInventoryQueryDto, { toolName: "y".repeat(128) }),
    ).resolves.toBeTruthy();
  });

  it("② 非数字 page → 400（NaN 过不了 IsInt）", async () => {
    await expect(
      validate(AgentGrantInventoryQueryDto, { page: "abc" }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validate(AgentGrantInventoryQueryDto, { pageSize: "2x" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("② 未知字段 → 400（forbidNonWhitelisted）", async () => {
    await expect(
      validate(AgentGrantInventoryQueryDto, { preview: "x" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("② policyState 三个合法枚举值通过校验；非法值与空串 → 400", async () => {
    for (const legal of ["current", "stale", "unknown"] as const) {
      const ok = await validate(AgentGrantInventoryQueryDto, {
        policyState: legal,
      });
      expect(ok.policyState).toBe(legal);
    }

    await expect(
      validate(AgentGrantInventoryQueryDto, { policyState: "weird" }),
    ).rejects.toThrow(BadRequestException);
    // 空串过不了 IsIn（不静默回落），如实按校验结果断言 400。
    await expect(
      validate(AgentGrantInventoryQueryDto, { policyState: "" }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("R309 · AgentGrantInventoryController 委托", () => {
  it("③ 把 query 原样交给 inventory service 并透传其响应", async () => {
    const list = jest.fn(async (q: AgentGrantInventoryQueryDto) => ({
      items: [],
      total: 0,
      page: q.page ?? 1,
      pageSize: q.pageSize ?? 20,
      summary: { total: 0, current: 0, stale: 0, unknown: 0, expiringSoon: 0 },
    }));
    const ctl = new AgentGrantInventoryController({ list } as never);

    const query = { page: 3, pageSize: 10, toolName: "stop_deployment" };
    const out = await ctl.listGrants(query);

    expect(list).toHaveBeenCalledWith(query);
    expect(out).toMatchObject({ page: 3, pageSize: 10, total: 0 });
  });
});
