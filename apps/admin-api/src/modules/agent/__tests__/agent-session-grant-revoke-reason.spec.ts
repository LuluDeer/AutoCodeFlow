import { BadRequestException, ValidationPipe } from "@nestjs/common";

import {
  AgentSessionGrantRevokeDto,
  AgentSessionGrantRevokeStaleRequestDto,
} from "../dto/agent-session-grant-revoke-reason.dto";

/**
 * R307-A · 撤销可选 reason 的请求体 DTO 校验（class-validator 级别）。
 *
 * 钉住 brief：
 *  ① body 可省略 / 空对象 / 仅含 reason 均通过；
 *  ② `reason` 必须是字符串；非字符串 → 400；
 *  ③ 长度 >200 → 400（**不静默截断**，由全局 ValidationPipe 拒）；
 *  ④ 未知字段（自报身份 / 指纹等）→ 400（whitelist + forbidNonWhitelisted）。
 *
 * 装配：真实 `ValidationPipe`（与 `src/main.ts` 同参：whitelist /
 * forbidNonWhitelisted / transform），不经控制器 / 守卫。空串 / 纯空格是否按
 * 「未填」处理在控制器归一化层断言（见 revoke-audit spec 的 R307-A 组）。
 */

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validate<T>(metatype: new () => T, value: object): Promise<T> {
  return pipe.transform(value, {
    type: "body",
    metatype,
  }) as Promise<T>;
}

describe("R307-A · 单行撤销请求体 AgentSessionGrantRevokeDto", () => {
  it("① 无 body / 空对象 / 仅含合法 reason 均通过", async () => {
    await expect(validate(AgentSessionGrantRevokeDto, {})).resolves.toEqual({});
    await expect(
      validate(AgentSessionGrantRevokeDto, { reason: "策略收紧，主动收回" }),
    ).resolves.toMatchObject({ reason: "策略收紧，主动收回" });
  });

  it("② reason 非字符串（数字）→ 400", async () => {
    await expect(
      validate(AgentSessionGrantRevokeDto, { reason: 12345 }),
    ).rejects.toThrow(BadRequestException);
  });

  it("③ reason 长度 >200 → 400（超长不截断，由全局管道拒）", async () => {
    await expect(
      validate(AgentSessionGrantRevokeDto, { reason: "x".repeat(201) }),
    ).rejects.toThrow(BadRequestException);
    // 200 字通过。
    await expect(
      validate(AgentSessionGrantRevokeDto, { reason: "x".repeat(200) }),
    ).resolves.toMatchObject({ reason: "x".repeat(200) });
  });

  it("④ 未知字段（自报 decidedBy）→ 400", async () => {
    await expect(
      validate(AgentSessionGrantRevokeDto, { decidedBy: "mallory" }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("R307-A · 批量撤销请求体 AgentSessionGrantRevokeStaleRequestDto", () => {
  it("① 空对象通过；合法 reason 透传", async () => {
    await expect(
      validate(AgentSessionGrantRevokeStaleRequestDto, {}),
    ).resolves.toEqual({});
    await expect(
      validate(AgentSessionGrantRevokeStaleRequestDto, { reason: "批量收回" }),
    ).resolves.toMatchObject({ reason: "批量收回" });
  });

  it("③ reason 长度 >200 → 400；非字符串 → 400", async () => {
    await expect(
      validate(AgentSessionGrantRevokeStaleRequestDto, {
        reason: "x".repeat(201),
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validate(AgentSessionGrantRevokeStaleRequestDto, { reason: true }),
    ).rejects.toThrow(BadRequestException);
  });

  it("④ 未知字段 → 400", async () => {
    await expect(
      validate(AgentSessionGrantRevokeStaleRequestDto, { approvalKey: "x" }),
    ).rejects.toThrow(BadRequestException);
  });
});
