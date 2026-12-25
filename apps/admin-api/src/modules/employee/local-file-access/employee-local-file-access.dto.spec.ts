/**
 * Wave 24 / w24-dir-backend · C6：CreateEmployeeLocalFileAccessDto 按生产 ValidationPipe 校验。
 *
 * - {} 通过（scope 缺省，service 落 file）；
 * - 'file' / 'directory' 通过；
 * - 非法值被 400 拒绝（@IsIn），不静默折回 file；
 * - 未知字段（如路径）被 forbidNonWhitelisted 拒绝。
 */
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { CreateEmployeeLocalFileAccessDto } from "./employee-local-file-access.dto";

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

const validateBody = (value: unknown) =>
  pipe.transform(value, {
    type: "body",
    metatype: CreateEmployeeLocalFileAccessDto,
  });

describe("CreateEmployeeLocalFileAccessDto（生产 ValidationPipe）", () => {
  it("缺省 body {} 通过，scope 为 undefined（service 缺省 file）", async () => {
    const out = await validateBody({});
    expect(out).toBeInstanceOf(CreateEmployeeLocalFileAccessDto);
    expect((out as CreateEmployeeLocalFileAccessDto).scope).toBeUndefined();
  });

  it.each(["file", "directory"])("scope='%s' 合法", async (scope) => {
    await expect(validateBody({ scope })).resolves.toMatchObject({ scope });
  });

  it("完全无 body（undefined）经生产 pipe 归一为 {} 并通过，scope 仍 undefined", async () => {
    const out = await validateBody(undefined);
    expect(out).toBeInstanceOf(CreateEmployeeLocalFileAccessDto);
    expect((out as CreateEmployeeLocalFileAccessDto).scope).toBeUndefined();
  });

  it("非法 scope 被 400 拒绝", async () => {
    await expect(validateBody({ scope: "folder" })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("未知字段（如路径）被 forbidNonWhitelisted 拒绝", async () => {
    await expect(
      validateBody({ scope: "directory", path: "/tmp" }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
