import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { CreateExecutorPackageDto } from "../dto/executor-package.dto";
import { ExecutorPackageType } from "../executor-package.entity";

/**
 * C0 审计（写面纵深）：包名此前只有 @IsString/@MaxLength，C0/Cf 可透传。
 * 校验判据复用 application.dto.ts 的 IsControlCharFree（全 DTO 层一份正则）。
 */
describe("CreateExecutorPackageDto.name C0/Cf 写面校验", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const validate = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: CreateExecutorPackageDto,
    }) as Promise<CreateExecutorPackageDto>;

  const base = {
    name: "pkg",
    version: "1.0.0",
    type: ExecutorPackageType.NODE,
  };
  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];
  const good = ["中文包", "😀 emoji pkg", "name with spaces"];

  it.each(bad)("name 含控制字符 %j → 400", async (v) => {
    await expect(validate({ ...base, name: v })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("合法中文/emoji/空格仍通过（不被误伤）", async () => {
    for (const v of good) {
      await expect(validate({ ...base, name: v })).resolves.toBeTruthy();
    }
  });
});

/**
 * C0 审计（第二批）：version/platform/checksum/description 此前只有
 * @IsString/@MaxLength，C0/Cf 可透传。判据复用 application.dto.ts 唯一
 * decorator（收敛到 common/utils/control-chars），不写第二份正则。
 */
describe("CreateExecutorPackageDto 其余字符串字段 C0/Cf 写面校验", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const validate = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: CreateExecutorPackageDto,
    }) as Promise<CreateExecutorPackageDto>;

  const base = {
    name: "pkg",
    version: "1.0.0",
    type: ExecutorPackageType.NODE,
  };
  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];
  const good = ["中文包", "😀 emoji pkg", "pkg with spaces"];
  const fields = ["version", "platform", "checksum", "description"] as const;

  it.each(fields)("%s 含 LF/CR/ESC/NUL → 400", async (field) => {
    for (const v of bad) {
      await expect(validate({ ...base, [field]: v })).rejects.toThrow(
        BadRequestException,
      );
    }
  });

  it.each(fields)("%s 合法中文/emoji/空格仍通过", async (field) => {
    for (const v of good) {
      await expect(validate({ ...base, [field]: v })).resolves.toBeTruthy();
    }
  });
});
