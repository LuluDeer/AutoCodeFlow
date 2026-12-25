import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { UpsertEmployeeWorkScheduleDto } from "../dto/work-schedule.dto";

async function errorsFor(payload: Record<string, unknown>): Promise<number> {
  const dto = plainToInstance(UpsertEmployeeWorkScheduleDto, payload);
  return (await validate(dto)).length;
}

describe("UpsertEmployeeWorkScheduleDto · class-validator 边界", () => {
  it("合法 body 通过（enabled / timezone 可省略）", async () => {
    await expect(
      errorsFor({ startHour: 9, endHour: 18, workDays: [1, 2, 3, 4, 5] }),
    ).resolves.toBe(0);
    await expect(
      errorsFor({
        enabled: true,
        startHour: 22,
        endHour: 6,
        timezone: "Asia/Shanghai",
        workDays: [1],
      }),
    ).resolves.toBe(0);
  });

  it("startHour 24 / -1、endHour 0 / 25 被拒", async () => {
    await expect(
      errorsFor({ startHour: 24, endHour: 18, workDays: [1] }),
    ).resolves.not.toBe(0);
    await expect(
      errorsFor({ startHour: -1, endHour: 18, workDays: [1] }),
    ).resolves.not.toBe(0);
    await expect(
      errorsFor({ startHour: 9, endHour: 0, workDays: [1] }),
    ).resolves.not.toBe(0);
    await expect(
      errorsFor({ startHour: 9, endHour: 25, workDays: [1] }),
    ).resolves.not.toBe(0);
  });

  it("非法时区、workDays 越界 / 重复 / 空均被拒", async () => {
    await expect(
      errorsFor({
        startHour: 9,
        endHour: 18,
        timezone: "Not/AZone",
        workDays: [1],
      }),
    ).resolves.not.toBe(0);
    await expect(
      errorsFor({ startHour: 9, endHour: 18, workDays: [7] }),
    ).resolves.not.toBe(0);
    await expect(
      errorsFor({ startHour: 9, endHour: 18, workDays: [1, 1] }),
    ).resolves.not.toBe(0);
    await expect(
      errorsFor({ startHour: 9, endHour: 18, workDays: [] }),
    ).resolves.not.toBe(0);
  });
});
