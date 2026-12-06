import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { ValidationPipe, BadRequestException } from "@nestjs/common";
import {
  CreateDeploymentDto,
  DeploymentHeartbeatDto,
  DEPLOYMENT_ENV_MAX_KEYS,
  DEPLOYMENT_ENV_VALUE_MAX_BYTES,
  DeploymentEnvSizeConstraint,
  ListDeploymentEventsQueryDto,
} from "../dto/app-deployment.dto";

/**
 * A-11: 部署域 DTO 尺寸闸。
 *
 * env 是执行器自由形状的 jsonb 载荷、startCommand / 心跳 message 随部署行落库
 * 并进列表读面——此前三者均无体积上限，异常/被污染的调用方可以借它们无限写
 * jsonb 与 statusMessage（text 列），且每个 GET 列表都要反序列化一遍。
 */
describe("app-deployment.dto（A-11 尺寸闸）", () => {
  const buildCreate = (input: Record<string, unknown>) =>
    plainToInstance(CreateDeploymentDto, input as object);

  describe("env 体积闸（键数 ≤50 + 单值 ≤4KB）", () => {
    it("常规 env 通过", async () => {
      const dto = buildCreate({
        env: { NODE_ENV: "production", LOG_LEVEL: "debug" },
      });
      const errors = await validate(dto, {
        skipMissingProperties: true,
      });
      expect(errors).toHaveLength(0);
    });

    it("env 键/值含 C0/Cf 控制字符 → 拒绝（与 Application.env 同口径）", async () => {
      for (const bad of [
        "line\nbreak",
        "carriage\rreturn",
        "\x1b[31m",
        "\x00nul",
        "rtl\u202eevil",
      ]) {
        const asValue = buildCreate({ env: { KEY: bad } });
        const valueErrors = await validate(asValue, {
          skipMissingProperties: true,
        });
        expect(valueErrors.find((e) => e.property === "env")).toBeDefined();
        const asKey = buildCreate({ env: { [bad]: "v" } });
        const keyErrors = await validate(asKey, {
          skipMissingProperties: true,
        });
        expect(keyErrors.find((e) => e.property === "env")).toBeDefined();
      }
      // 合法值（含中文/emoji/占位符）仍通过。
      const ok = buildCreate({
        env: { NAME: "中文🚀", URL: "https://x/y?a=1", PLACEHOLDER: "${VAR}" },
      });
      expect(await validate(ok, { skipMissingProperties: true })).toHaveLength(
        0,
      );
    });

    it(`超过 ${DEPLOYMENT_ENV_MAX_KEYS} 个键 → 拒绝`, async () => {
      const env: Record<string, string> = {};
      for (let i = 0; i <= DEPLOYMENT_ENV_MAX_KEYS; i++) {
        env[`K${i}`] = "v";
      }
      const dto = buildCreate({ env });
      const errors = await validate(dto, { skipMissingProperties: true });
      const envError = errors.find((e) => e.property === "env");
      expect(envError).toBeDefined();
      expect(envError!.constraints).toHaveProperty("deploymentEnvSize");
    });

    it(`恰好 ${DEPLOYMENT_ENV_MAX_KEYS} 个键 → 通过（边界）`, async () => {
      const env: Record<string, string> = {};
      for (let i = 0; i < DEPLOYMENT_ENV_MAX_KEYS; i++) {
        env[`K${i}`] = "v";
      }
      const dto = buildCreate({ env });
      const errors = await validate(dto, { skipMissingProperties: true });
      expect(errors.find((e) => e.property === "env")).toBeUndefined();
    });

    it(`单值超过 ${DEPLOYMENT_ENV_VALUE_MAX_BYTES} 字节 → 拒绝`, async () => {
      const dto = buildCreate({
        env: { BIG: "x".repeat(DEPLOYMENT_ENV_VALUE_MAX_BYTES + 1) },
      });
      const errors = await validate(dto, { skipMissingProperties: true });
      expect(errors.find((e) => e.property === "env")).toBeDefined();
    });

    it("单值恰好在 4KB 边界 → 通过；非字符串值 → 拒绝", async () => {
      const ok = buildCreate({
        env: { EDGE: "x".repeat(DEPLOYMENT_ENV_VALUE_MAX_BYTES) },
      });
      expect(
        (await validate(ok, { skipMissingProperties: true })).find(
          (e) => e.property === "env",
        ),
      ).toBeUndefined();

      // 类型面是 Record<string, string>——非字符串值一并拦下
      const bad = buildCreate({ env: { NESTED: { a: 1 } } });
      expect(
        (await validate(bad, { skipMissingProperties: true })).find(
          (e) => e.property === "env",
        ),
      ).toBeDefined();
    });

    it("约束类独立可测：非对象形态放行（由 @IsObject 把关）", () => {
      const constraint = new DeploymentEnvSizeConstraint();
      expect(constraint.validate(null)).toBe(true);
      expect(constraint.validate(undefined)).toBe(true);
      expect(constraint.validate([["K", "v"]])).toBe(true);
      expect(constraint.validate({ K: "v" })).toBe(true);
    });
  });

  describe("startCommand MaxLength(2000)", () => {
    it("超长 startCommand → 拒绝", async () => {
      const dto = buildCreate({ startCommand: "x".repeat(2001) });
      const errors = await validate(dto, { skipMissingProperties: true });
      const sc = errors.find((e) => e.property === "startCommand");
      expect(sc).toBeDefined();
      expect(Object.values(sc!.constraints ?? {}).join(" ")).toContain("2000");
    });

    it("2000 字符边界 → 通过", async () => {
      const dto = buildCreate({ startCommand: "x".repeat(2000) });
      expect(
        (await validate(dto, { skipMissingProperties: true })).find(
          (e) => e.property === "startCommand",
        ),
      ).toBeUndefined();
    });
  });

  describe("心跳 message MaxLength(2000)", () => {
    it("异常执行器灌大 message → 拒绝（不再无限写 statusMessage text 列）", async () => {
      const dto = plainToInstance(DeploymentHeartbeatDto, {
        deploymentId: "0e8d3f0e-1111-4222-8333-444455556666",
        status: "running",
        message: "x".repeat(2001),
      });
      const errors = await validate(dto);
      const msg = errors.find((e) => e.property === "message");
      expect(msg).toBeDefined();
      expect(Object.values(msg!.constraints ?? {}).join(" ")).toContain("2000");
    });

    it("2000 字符边界 → 通过", async () => {
      const dto = plainToInstance(DeploymentHeartbeatDto, {
        deploymentId: "0e8d3f0e-1111-4222-8333-444455556666",
        status: "running",
        message: "x".repeat(2000),
      });
      expect(
        (await validate(dto)).find((e) => e.property === "message"),
      ).toBeUndefined();
    });
  });
});

/**
 * 严格日历日期（fail-open 反证）：@IsISO8601() 只校验形状，接受 2026-02-30 /
 * 2026-13-01 这类数据库里根本不存在的日期；Date.parse 又静默归一，于是
 * GET /app-deployments/applications/:appId/events 的半开区间 [since, until)
 * 被平移而没有任何报错。这里走与 main.ts 全局同配置的真实 ValidationPipe，
 * 钉住 since/until 的拒绝面与通过面（收紧没有变成拆校验）。
 */
describe("ListDeploymentEventsQueryDto since/until（严格日历日期反证）", () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validate = (value: object) =>
    pipe.transform(value, {
      type: "query",
      metatype: ListDeploymentEventsQueryDto,
    }) as Promise<ListDeploymentEventsQueryDto>;

  it.each(["2026-02-30", "2026-13-01"])(
    "rejects since=%s with 400 (nonexistent calendar date, no silent window shift)",
    async (value) => {
      await expect(validate({ since: value })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it.each(["2026-02-30", "2026-13-01"])(
    "rejects until=%s with 400 (nonexistent calendar date)",
    async (value) => {
      await expect(validate({ until: value })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it("accepts legal dates: leap day / plain day / timezone offset", async () => {
    expect((await validate({ since: "2028-02-29" })).since).toBe("2028-02-29");
    expect((await validate({ until: "2026-02-28" })).until).toBe("2026-02-28");

    const offset = await validate({ since: "2026-02-28T23:00:00-05:00" });
    // UTC 已跨到 03-01，但字面日期合法——窗口不能被误拒
    expect(offset.since).toBe("2026-02-28T23:00:00-05:00");
  });
});
