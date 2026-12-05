import { ValidationPipe, BadRequestException } from "@nestjs/common";
import {
  CreateApplicationDto,
  UpdateApplicationDto,
  UploadApplicationDto,
} from "../dto/application.dto";
import { AppReleaseWebhookDto } from "../dto/app-release-webhook.dto";

/**
 * P3-2（2026-10-25 审计）：CreateApplicationDto 长度/体积闸。
 *
 * 此前除 name/description 外全裸（version/runtime/gitRepo/gitCommit/
 * entrypoint/packageUrl 无 MaxLength，manifest/env 无体积闸）——异常调用方可
 * 借 POST/PATCH /applications 塞任意大字符串与 jsonb 进列表读面与版本快照。
 * 本组用例与 main.ts 全局管道同配置，钉住闸位与口径：
 *   · version/runtime 对齐 UploadApplicationDto（50）；
 *   · entrypoint 对齐 CreateDeploymentDto.startCommand（2000）；
 *   · manifest 序列化 ≤64KB、env 与部署面 A-11 同口径（50 键/单值 4KB）。
 * PartialType 继承使 PATCH /applications/:id 走同一组闸，一并回归。
 */
describe("CreateApplicationDto / UpdateApplicationDto 长度与体积闸（P3-2）", () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validateCreate = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: CreateApplicationDto,
    }) as Promise<CreateApplicationDto>;

  const validateUpdate = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: UpdateApplicationDto,
    }) as Promise<UpdateApplicationDto>;

  const base = { name: "my-app", version: "1.0.0", runtime: "node" };

  it("合法最小载荷通过", async () => {
    await expect(validateCreate(base)).resolves.toBeTruthy();
  });

  it.each([
    ["version", 51],
    ["runtime", 51],
    ["gitRepo", 2049],
    ["gitBranch", 256],
    ["gitCommit", 129],
    ["entrypoint", 2001],
    ["packageUrl", 2049],
  ])("%s 超长（%d 字符）→ 400", async (field, len) => {
    await expect(
      validateCreate({ ...base, [field]: "x".repeat(len) }),
    ).rejects.toThrow(BadRequestException);
  });

  it("manifest 超过 64KB → 400；未超通过", async () => {
    const big = { blob: "x".repeat(66_000) };
    await expect(validateCreate({ ...base, manifest: big })).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      validateCreate({
        ...base,
        manifest: { healthCheck: { path: "/health" } },
      }),
    ).resolves.toBeTruthy();
  });

  it("env 超过 50 键 → 400（A-11 同口径）；单值超 4KB → 400", async () => {
    const tooManyKeys = Object.fromEntries(
      Array.from({ length: 51 }, (_, i) => [`K${i}`, "v"]),
    );
    await expect(validateCreate({ ...base, env: tooManyKeys })).rejects.toThrow(
      BadRequestException,
    );

    const bigValue = { BIG: "x".repeat(4097) };
    await expect(validateCreate({ ...base, env: bigValue })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("PATCH 经 PartialType 继承同一组闸（长 version → 400）", async () => {
    await expect(validateUpdate({ version: "x".repeat(51) })).rejects.toThrow(
      BadRequestException,
    );
  });
});

/**
 * C0 审计（写面纵深）：Task.name 之外，应用名/描述与 webhook appName 此前只有
 * @IsString/@MaxLength，C0/Cf 可透传。这里钉住「含控制字符必 400」，并反证
 * 中文 / emoji / 空格等合法值不受影响（正则按 Unicode 属性判字符类别，不是
 * 按 ASCII 白名单）。
 */
describe("写面 C0/Cf 纵深：应用名/描述与 webhook appName", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });

  const validateApp = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: CreateApplicationDto,
    }) as Promise<CreateApplicationDto>;
  const validateUpload = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: UploadApplicationDto,
    }) as Promise<UploadApplicationDto>;
  const validateWebhook = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: AppReleaseWebhookDto,
    }) as Promise<AppReleaseWebhookDto>;

  const baseApp = { name: "my-app", version: "1.0.0", runtime: "node" };
  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];
  const good = [
    "中文应用",
    "😀 emoji app",
    "name with spaces",
    "描述 with emoji 🚀 和空格",
  ];

  it.each(bad)("name/description 含控制字符 %j → 400", async (v) => {
    await expect(validateApp({ ...baseApp, name: v })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validateApp({ ...baseApp, description: v })).rejects.toThrow(
      BadRequestException,
    );
  });

  it.each(bad)("UploadApplicationDto.name 含控制字符 %j → 400", async (v) => {
    await expect(validateUpload({ name: v })).rejects.toThrow(
      BadRequestException,
    );
  });

  it.each(bad)("webhook appName 含控制字符 %j → 400", async (v) => {
    await expect(
      validateWebhook({ appName: v, version: "1.0.0" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("合法中文/emoji/空格仍通过（不被误伤）", async () => {
    for (const v of good) {
      await expect(
        validateApp({ ...baseApp, name: v, description: v }),
      ).resolves.toBeTruthy();
      await expect(validateUpload({ name: v })).resolves.toBeTruthy();
      await expect(
        validateWebhook({ appName: v, version: "1.0.0" }),
      ).resolves.toBeTruthy();
    }
  });

  it("webhook appName 补 MaxLength(100)，与 Application.name 对齐", async () => {
    await expect(
      validateWebhook({ appName: "a".repeat(100), version: "1.0.0" }),
    ).resolves.toBeTruthy();
    await expect(
      validateWebhook({ appName: "a".repeat(101), version: "1.0.0" }),
    ).rejects.toThrow(BadRequestException);
  });
});
