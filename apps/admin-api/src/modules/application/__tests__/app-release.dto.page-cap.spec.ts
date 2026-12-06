import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { ListReleasesQueryDto } from "../dto/app-release.dto";

/**
 * PAGINATION-BOUNDS：`/applications/:id/releases` 的 page 上限反证。
 *
 * `ListReleasesQueryDto` 此前只有 `page @Min(1)`，缺 `PageQueryDto` 的
 * `@Max(10000)`（NETOPT-3④）。acf-cli `app releases --page <n>` 把自由字符串
 * 原样透传（packages/acf-cli/src/commands/apps.ts:882,900），于是
 * `?page=99999` 可穿过校验层，落到 `getReleases` 的
 * `skip=(safePage-1)*safePageSize` + `findAndCount` 全量 COUNT
 * （app-deployment-release-view.collaborator.ts:197-205）——深 OFFSET + 全表
 * 游走，正是该上限要封住的风险。
 *
 * 本 spec 用与 main.ts 全局管道同配置的 ValidationPipe，钉住：
 *   · page=10000 边界内原样通过（封顶不是把合法上界也拒了）；
 *   · page=10001 / 99999 被 400 拒绝，且 detail 指明 page 越界（清晰错误码，
 *     不是只有裸 "Validation failed"）；
 *   · 缺省 page=1、pageSize 上限 200 不变（防本次修复挤压既有口径）。
 */
describe("ListReleasesQueryDto page 上限（PAGINATION-BOUNDS）", () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validateQuery = (value: Record<string, unknown>) =>
    pipe.transform(value, {
      type: "query",
      metatype: ListReleasesQueryDto,
    }) as Promise<ListReleasesQueryDto>;

  it("缺省取 page=1 / pageSize=50，不触碰上限", async () => {
    const dto = await validateQuery({});
    expect(dto.page).toBe(1);
    expect(dto.pageSize).toBe(50);
  });

  it("page=10000 边界内通过（对齐 PageQueryDto @Max(10000) 口径）", async () => {
    const dto = await validateQuery({ page: "10000" });
    expect(dto.page).toBe(10000);
  });

  it("page=10001 被 400 拒绝，且 detail 明确指向 page 越界", async () => {
    await expect(validateQuery({ page: "10001" })).rejects.toMatchObject({
      constructor: BadRequestException,
      response: expect.objectContaining({
        message: expect.arrayContaining([
          expect.stringContaining("page must not be greater than 10000"),
        ]),
      }),
    });
  });

  it("反证：acf-cli 可透传的 page=99999 不再进到 getReleases 的深 OFFSET", async () => {
    await expect(validateQuery({ page: "99999", pageSize: "50" })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("pageSize 既有上限 200 不变（pageSize=200 通过，201 被拒）", async () => {
    const dto = await validateQuery({ pageSize: "200" });
    expect(dto.pageSize).toBe(200);
    await expect(validateQuery({ pageSize: "201" })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
