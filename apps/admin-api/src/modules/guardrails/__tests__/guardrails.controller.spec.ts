/**
 * W10-1：`POST /guardrails/evaluate-structured` 控制器与 DTO 契约单测。
 *
 * 断言端点路径 / HTTP 方法 / 状态码 / WriteGuard 声明 / Swagger 响应类型，
 * 以及 EvaluateStructuredGuardrailDto 的 class-validator 校验（全局 ValidationPipe
 * whitelist + forbidNonWhitelisted 口径），最后断言控制器逐字委托服务层。
 */
import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { ValidationPipe } from "@nestjs/common";

import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { GuardrailsController } from "../guardrails.controller";
import { GuardrailsService } from "../guardrails.service";
import {
  EvaluateStructuredGuardrailDto,
  GuardrailStructuredEvaluateResultDto,
} from "../dto/evaluate-guardrail.dto";

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

const validateBody = (body: Record<string, unknown>) =>
  pipe.transform(body, {
    type: "body",
    metatype: EvaluateStructuredGuardrailDto,
  }) as Promise<EvaluateStructuredGuardrailDto>;

describe("GuardrailsController.evaluateStructured", () => {
  const handler = GuardrailsController.prototype.evaluateStructured;

  it("暴露 POST /guardrails/evaluate-structured，HTTP 200，声明 authenticated WriteGuard", () => {
    expect(Reflect.getMetadata(PATH_METADATA, GuardrailsController)).toBe(
      "guardrails",
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      "evaluate-structured",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toEqual({
      resource: "guardrails",
      scope: "authenticated",
    });
  });

  it("OpenAPI 声明结果 DTO 类型与 400 响应", () => {
    const responses = Reflect.getMetadata("swagger/apiResponse", handler);
    expect(responses["200"]).toEqual(
      expect.objectContaining({ type: GuardrailStructuredEvaluateResultDto }),
    );
    expect(responses["400"]).toEqual(
      expect.objectContaining({
        description: "GUARDRAIL_INVALID_RULE",
      }),
    );
  });

  it("直接委托 guardrails.evaluateStructured(kind, record, direction)", async () => {
    const expected: GuardrailStructuredEvaluateResultDto = {
      action: "redact",
      blocked: false,
      redacted: { API_KEY: "[REDACTED]", NOTE: "ok" },
      hits: [],
      redactedKeys: ["API_KEY"],
    };
    const evaluateStructured = jest.fn().mockResolvedValue(expected);
    const controller = new GuardrailsController({
      evaluateStructured,
    } as unknown as GuardrailsService);

    const dto = Object.assign(new EvaluateStructuredGuardrailDto(), {
      kind: "env",
      record: { API_KEY: "sk-secret", NOTE: "ok" },
      direction: "input",
    });

    await expect(controller.evaluateStructured(dto)).resolves.toEqual(expected);
    expect(evaluateStructured).toHaveBeenCalledWith(
      "env",
      { API_KEY: "sk-secret", NOTE: "ok" },
      "input",
    );
  });

  describe("EvaluateStructuredGuardrailDto 校验", () => {
    const valid = () => ({
      kind: "env",
      record: { API_KEY: "sk-secret" },
    });

    it("合法请求通过并补全 DTO 实例", async () => {
      await expect(validateBody(valid())).resolves.toBeInstanceOf(
        EvaluateStructuredGuardrailDto,
      );
    });

    it("direction 可选，缺省不填", async () => {
      const result = await validateBody(valid());
      expect(result.direction).toBeUndefined();
    });

    it.each(["env", "headers", "args", "dsn", "unknown"])(
      "kind=%s 合法",
      async (kind) => {
        await expect(
          validateBody({ ...valid(), kind }),
        ).resolves.toBeInstanceOf(EvaluateStructuredGuardrailDto);
      },
    );

    it.each(["input", "output"])("direction=%s 合法", async (direction) => {
      await expect(validateBody({ ...valid(), direction })).resolves.toEqual(
        expect.objectContaining({ direction }),
      );
    });

    it("kind 不在枚举内返回 400", async () => {
      await expect(
        validateBody({ ...valid(), kind: "bogus" }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it.each([[], "plain", 42, null, undefined])(
      "record=%p 非对象返回 400",
      async (record) => {
        await expect(
          validateBody({ ...valid(), record }),
        ).rejects.toMatchObject({ status: 400 });
      },
    );

    it("direction 不在枚举内返回 400", async () => {
      await expect(
        validateBody({ ...valid(), direction: "both" }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("多余字段被 forbidNonWhitelisted 拒绝", async () => {
      await expect(
        validateBody({ ...valid(), extra: "unexpected" }),
      ).rejects.toMatchObject({ status: 400 });
    });
  });
});
