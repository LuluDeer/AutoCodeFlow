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

/**
 * C0 审计（第二批，写面纵深）：应用元数据 version / runtime / git 相关字段 /
 * entrypoint / packageUrl、上传面 runtime/version、Update.webhookSecret 与 webhook 的
 * version/gitCommit/gitBranch 此前只有 @IsString/@MaxLength，C0/Cf 可透传。
 * 判据仍是 application.dto.ts 文件顶部那一份 IsControlCharFree（最终收敛到
 * common/utils/control-chars 的单一正则）；URL / 版本号等合法值按 Unicode
 * 属性判字符类别，不受影响。输出侧 sanitizeLogText 仍是独立兜底。
 */
describe("写面 C0/Cf 纵深（第二批）：应用元数据与 webhook version/git*", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });

  const validateApp = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: CreateApplicationDto,
    }) as Promise<CreateApplicationDto>;
  const validateUpdate = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: UpdateApplicationDto,
    }) as Promise<UpdateApplicationDto>;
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

  const base = { name: "my-app", version: "1.0.0", runtime: "node" };
  const baseWebhook = { appName: "my-app", version: "1.2.3" };
  // LF / CR / ESC / NUL 四类 C0，另加双向格式符 U+202E（Cf）。
  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];
  const good = ["中文", "😀 emoji", "with spaces"];

  const appFields = [
    "version",
    "runtime",
    "gitRepo",
    "gitBranch",
    "gitCommit",
    "entrypoint",
    "packageUrl",
  ] as const;

  it.each(appFields)(
    "CreateApplicationDto.%s 含 C0/Cf → 400",
    async (field) => {
      for (const v of bad) {
        await expect(validateApp({ ...base, [field]: v })).rejects.toThrow(
          BadRequestException,
        );
      }
    },
  );

  it.each(appFields)("CreateApplicationDto.%s 合法值仍通过", async (field) => {
    for (const v of good) {
      await expect(validateApp({ ...base, [field]: v })).resolves.toBeTruthy();
    }
  });

  it("gitRepo / packageUrl 合法 URL（含 query）仍通过", async () => {
    const url = "https://example.com/a/b.git?ref=main&x=1";
    await expect(validateApp({ ...base, gitRepo: url })).resolves.toBeTruthy();
    await expect(
      validateApp({ ...base, packageUrl: url }),
    ).resolves.toBeTruthy();
  });

  it("UpdateApplicationDto.webhookSecret 含 C0/Cf → 400（空串仍可关闭）", async () => {
    for (const v of bad) {
      await expect(validateUpdate({ webhookSecret: v })).rejects.toThrow(
        BadRequestException,
      );
    }
    await expect(validateUpdate({ webhookSecret: "" })).resolves.toBeTruthy();
    await expect(
      validateUpdate({ webhookSecret: "s3cr3t 值" }),
    ).resolves.toBeTruthy();
  });

  it.each(["runtime", "version"] as const)(
    "UploadApplicationDto.%s 含 C0/Cf → 400",
    async (field) => {
      for (const v of bad) {
        await expect(
          validateUpload({ name: "pkg", [field]: v }),
        ).rejects.toThrow(BadRequestException);
      }
    },
  );

  it("UploadApplicationDto runtime/version 合法值仍通过", async () => {
    for (const v of good) {
      await expect(
        validateUpload({ name: "pkg", runtime: v, version: v }),
      ).resolves.toBeTruthy();
    }
  });

  it.each(["version", "gitCommit", "gitBranch"] as const)(
    "AppReleaseWebhookDto.%s 含 C0/Cf → 400",
    async (field) => {
      for (const v of bad) {
        await expect(
          validateWebhook({ ...baseWebhook, [field]: v }),
        ).rejects.toThrow(BadRequestException);
      }
    },
  );

  it("AppReleaseWebhookDto version/gitCommit/gitBranch 合法值仍通过", async () => {
    for (const v of good) {
      await expect(
        validateWebhook({
          ...baseWebhook,
          version: v,
          gitCommit: v,
          gitBranch: v,
        }),
      ).resolves.toBeTruthy();
    }
    await expect(
      validateWebhook({
        ...baseWebhook,
        gitCommit: "a".repeat(40),
        gitBranch: "feature/中文-🚀",
      }),
    ).resolves.toBeTruthy();
  });
});

/**
 * C0 审计（env 嵌套写面）：env 是 Record<string,string>，P3-2 只闸键数/体积，
 * 不闸控制字符。env 值可含 CRLF/ESC/NUL 与双向格式符 U+202E，落库 jsonb 后虽
 * 由读面掩码 + 输出侧 sanitizeLogText 兜底，但写面无拦是纵深缺口。这里钉住：
 * 键/值含 C0/Cf → 400；中文 / emoji / URL / 占位符 ${VAR} 等合法值仍通过；
 * P3-2 的 50 键 / 单值 4KB 语义保持不变（体积闸继续负责）。
 */
describe("写面 C0/Cf 纵深（第三批）：env 键与值", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });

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
  // LF / CR / ESC / NUL 四类 C0，另加双向格式符 U+202E（Cf）。
  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];

  it.each(bad)("env value 含 C0/Cf %j → 400（create + patch）", async (v) => {
    await expect(validateCreate({ ...base, env: { KEY: v } })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validateUpdate({ env: { KEY: v } })).rejects.toThrow(
      BadRequestException,
    );
  });

  it.each(bad)("env key 含 C0/Cf %j → 400", async (v) => {
    await expect(
      validateCreate({ ...base, env: { [v]: "value" } }),
    ).rejects.toThrow(BadRequestException);
  });

  it("env 合法值仍通过（中文 / emoji / URL / 占位符 / 空格）", async () => {
    const env = {
      中文键: "中文值",
      EMOJI: "😀 🚀",
      URL: "https://example.com/a?b=1&c=2",
      TEMPLATE: "${VAR}",
      WITH_SPACES: "a b c",
    };
    await expect(validateCreate({ ...base, env })).resolves.toBeTruthy();
    await expect(validateUpdate({ env })).resolves.toBeTruthy();
  });

  it("P3-2 语义不变：50 键 / 单值 4KB 仍由体积闸拒绝", async () => {
    const tooManyKeys = Object.fromEntries(
      Array.from({ length: 51 }, (_, i) => [`K${i}`, "v"]),
    );
    await expect(validateCreate({ ...base, env: tooManyKeys })).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      validateCreate({ ...base, env: { BIG: "x".repeat(4097) } }),
    ).rejects.toThrow(BadRequestException);
  });
});

/**
 * C0 审计（manifest 嵌套写面纵深）：manifest 是自由形状 jsonb，此前只有 64KB
 * 总量闸，任意嵌套字符串里的 C0/Cf 未在写面拦截。消费侧实证：除了已修的
 * healthCheck.path（拼进探活 URL 后原样入日志/落库 failureReason），
 * manifest.tasks[].name/.id 还会经 POST /applications/:id/sync-tasks →
 * registerManifestTasks 的失败分支原样插值进 logger（application.service.ts
 * `Task "${taskDef.name}" already exists` / `Failed to register task ...`）。
 * 这里钉住：任意深度的字符串叶子（含对象键）含 C0/Cf → 400；中文 / emoji /
 * URL / 占位符 ${VAR} 等合法值仍通过；P3-2 的 64KB 总量语义保持不变。
 */
describe("写面 C0/Cf 纵深（第四批）：manifest 递归", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });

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
  // LF / CR / ESC / NUL 四类 C0，另加双向格式符 U+202E（Cf）。
  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];

  it.each(bad)(
    "manifest.tasks[].name（深层嵌套）含 C0/Cf %j → 400（create + patch）",
    async (v) => {
      const manifest = { tasks: [{ name: v, entrypoint: "main.py" }] };
      await expect(validateCreate({ ...base, manifest })).rejects.toThrow(
        BadRequestException,
      );
      await expect(validateUpdate({ manifest })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it("manifest.tasks[].id 与 healthCheck.path 含 C0/Cf → 400", async () => {
    await expect(
      validateCreate({
        ...base,
        manifest: { tasks: [{ id: "bad\u202eid", name: "ok" }] },
      }),
    ).rejects.toThrow(BadRequestException);
    // 写面也拦 healthCheck.path（消费侧 parseManifestHealthCheck 仍是独立兜底）。
    await expect(
      validateCreate({
        ...base,
        manifest: { healthCheck: { path: "/health\n[fake]" } },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("深层嵌套数组 / 对象键含 C0/Cf → 400", async () => {
    await expect(
      validateCreate({
        ...base,
        manifest: { deep: { layers: [{ values: ["ok", "bad\nvalue"] }] } },
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validateCreate({
        ...base,
        manifest: { deep: { layers: [{ "bad\nkey": "ok" }] } },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("合法 manifest 仍通过（中文 / emoji / URL / 占位符 / 空格 / 深层嵌套）", async () => {
    const manifest = {
      runtime: "node",
      entrypoint: "dist/main.js",
      healthCheck: { path: "/health", port: 8080, interval: 5000 },
      params: {
        名称: "中文值",
        图标: "😀 🚀",
        URL: "https://example.com/a?b=1&c=2",
      },
      tasks: [
        {
          id: "task-1",
          name: "中文任务 🚀",
          env: { TEMPLATE: "${VAR}", WITH_SPACES: "a b c" },
        },
      ],
      deep: { layers: [{ values: ["ok", "still ok"] }] },
    };
    await expect(validateCreate({ ...base, manifest })).resolves.toBeTruthy();
    await expect(validateUpdate({ manifest })).resolves.toBeTruthy();
  });

  it("P3-2 语义不变：>64KB 仍由体积闸拒绝，干净的大 manifest 通过", async () => {
    await expect(
      validateCreate({ ...base, manifest: { blob: "x".repeat(66_000) } }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validateCreate({ ...base, manifest: { blob: "x".repeat(60_000) } }),
    ).resolves.toBeTruthy();
  });
});
