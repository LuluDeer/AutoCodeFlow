import { plainToInstance } from "class-transformer";
import { validate, ValidationArguments } from "class-validator";
import {
  IsSecretKeyMap,
  IsSecretKeyMapConstraint,
} from "../secret-key-map.constraint";

/**
 * COV（覆盖率棘轮）：secret-key-map.constraint.ts 的未覆盖分支。
 *
 * 同目录的 secret-key-map.parity.spec.ts 只调用 `describeSecretKeyProblem` /
 * `isInjectableSecretKey`（三端对等性），约束器本身
 * （`IsSecretKeyMapConstraint.validate` / `defaultMessage`）与装饰器注册
 * （`IsSecretKeyMap`）此前从未执行——本文件专补这段，与 parity spec 不重复。
 */
describe("IsSecretKeyMapConstraint（DTO 层凭据键名闸门）", () => {
  let constraint: IsSecretKeyMapConstraint;
  const args = {} as ValidationArguments;

  beforeEach(() => {
    constraint = new IsSecretKeyMapConstraint();
  });

  it("null / undefined 合法（PATCH 清空与『未提供』语义）", () => {
    expect(constraint.validate(null)).toBe(true);
    expect(constraint.validate(undefined)).toBe(true);
    // 无问题时 defaultMessage 是空问题集的可读串
    expect(constraint.defaultMessage(args)).toBe("凭据键名不可用：");
  });

  it("非对象（字符串 / 数字）被拒，并给出类型问题", () => {
    expect(constraint.validate("not-an-object")).toBe(false);
    expect(constraint.defaultMessage(args)).toMatch(
      /凭据必须是以键值对形式给出的对象/,
    );

    const numeric = new IsSecretKeyMapConstraint();
    expect(numeric.validate(42)).toBe(false);
    expect(numeric.defaultMessage(args)).toMatch(
      /凭据必须是以键值对形式给出的对象/,
    );
  });

  it("数组被拒（typeof 为 object 但不是键值对对象）", () => {
    expect(constraint.validate(["A", "B"])).toBe(false);
    expect(constraint.defaultMessage(args)).toMatch(
      /凭据必须是以键值对形式给出的对象/,
    );
  });

  it("全为合法键名的对象通过", () => {
    expect(
      constraint.validate({ FEISHU_APP_ID: "id", MY_KEY_1: "secret" }),
    ).toBe(true);
    expect(constraint.defaultMessage(args)).toBe("凭据键名不可用：");
  });

  it("空对象通过（无键可校验）", () => {
    expect(constraint.validate({})).toBe(true);
  });

  it("逐键累积问题，defaultMessage 用『；』聚合全部坏键", () => {
    const valid = constraint.validate({
      PATH: "/bin", // 保留名
      "BAD-KEY": "x", // 非法形状
      AUTOFLOW_X: "y", // params 命名空间
      PYTHONUTF8: "z", // 解释器开关
      GOOD_KEY: "ok", // 合法——不得出现在问题里
    });
    expect(valid).toBe(false);

    const message = constraint.defaultMessage(args);
    expect(message).toMatch(/PATH[\s\S]*保留/);
    expect(message).toMatch(/BAD-KEY[\s\S]*合法的环境变量名/);
    expect(message).toMatch(/AUTOFLOW_/);
    expect(message).toMatch(/PYTHON/);
    expect(message).not.toMatch(/GOOD_KEY/);
    // 4 个坏键 → 4 段问题被『；』连接（反证：未把合法键算进来）
    expect(message.split("；")).toHaveLength(4);
  });

  it("复用同一实例时 problems 在每次 validate 前重置", () => {
    expect(constraint.validate({ PATH: "x" })).toBe(false);
    expect(constraint.defaultMessage(args)).toMatch(/PATH/);
    // 下一次调用清空上一轮的问题，合法对象不得带着旧问题返回
    expect(constraint.validate({ GOOD_KEY: "x" })).toBe(true);
    expect(constraint.defaultMessage(args)).toBe("凭据键名不可用：");
  });
});

describe("IsSecretKeyMap 装饰器（registerDecorator 接线）", () => {
  class CredentialsDto {
    @IsSecretKeyMap()
    secrets!: Record<string, string>;
  }

  it("合法凭据对象经 class-validator 无错", async () => {
    const dto = plainToInstance(CredentialsDto, {
      secrets: { FEISHU_APP_ID: "id", GITHUB_TOKEN: "token" },
    });
    expect(await validate(dto, { forbidUnknownValues: false })).toEqual([]);
  });

  it("非法键名经 class-validator 报错，且消息透出具体键名", async () => {
    const dto = plainToInstance(CredentialsDto, {
      secrets: { PATH: "/bin", "BAD-KEY": "x" },
    });
    const errors = await validate(dto, { forbidUnknownValues: false });
    expect(errors.map((e) => e.property)).toContain("secrets");
    const serialized = JSON.stringify(errors);
    expect(serialized).toMatch(/PATH/);
    expect(serialized).toMatch(/BAD-KEY/);
  });

  it("null / undefined 由约束器放行（无 @IsOptional 也不误报）", async () => {
    for (const secrets of [null, undefined]) {
      const dto = plainToInstance(CredentialsDto, { secrets });
      expect(await validate(dto, { forbidUnknownValues: false })).toEqual([]);
    }
  });
});
