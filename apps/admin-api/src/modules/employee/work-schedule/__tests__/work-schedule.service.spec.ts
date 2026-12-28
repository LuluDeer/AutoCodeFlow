import type { Repository } from "typeorm";
import type { DataSource } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { EmployeeWorkSchedule } from "../entities/employee-work-schedule.entity";
import { EmployeeWorkScheduleService } from "../work-schedule.service";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: "admin" as AuthUser["role"],
  isActive: true,
};

function makeRow(
  overrides: Partial<EmployeeWorkSchedule> = {},
): EmployeeWorkSchedule {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    employeeId: "22222222-2222-4222-8222-222222222222",
    enabled: true,
    startHour: 9,
    endHour: 18,
    timezone: "UTC",
    workDays: [1, 2, 3, 4, 5],
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  } as EmployeeWorkSchedule;
}

class InMemoryWorkScheduleRepository {
  rows: EmployeeWorkSchedule[] = [];
  upsertCalls = 0;
  findOneCalls = 0;

  async findOne(options: {
    where?: { employeeId?: string };
  }): Promise<EmployeeWorkSchedule | null> {
    this.findOneCalls += 1;
    const id = options?.where?.employeeId;
    return this.rows.find((row) => row.employeeId === id) ?? null;
  }

  async upsert(
    value: Partial<EmployeeWorkSchedule>,
    _options: unknown,
  ): Promise<unknown> {
    this.upsertCalls += 1;
    const index = this.rows.findIndex(
      (row) => row.employeeId === value.employeeId,
    );
    if (index >= 0) {
      this.rows[index] = { ...this.rows[index], ...value };
    } else {
      this.rows.push({
        ...makeRow(value),
        id: "33333333-3333-4333-8333-333333333333",
      });
    }
    return { identifiers: [{ employeeId: value.employeeId }] };
  }
}

function makeService(
  repo = new InMemoryWorkScheduleRepository(),
  dataSource?: DataSource,
): {
  service: EmployeeWorkScheduleService;
  repo: InMemoryWorkScheduleRepository;
} {
  return {
    service: new EmployeeWorkScheduleService(
      repo as unknown as Repository<EmployeeWorkSchedule>,
      dataSource,
    ),
    repo,
  };
}

const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";

describe("EmployeeWorkScheduleService · 读与默认", () => {
  it("getByEmployee 无配置返回 null", async () => {
    const { service } = makeService();
    await expect(service.getByEmployee(EMPLOYEE_ID)).resolves.toBeNull();
  });

  it("无 schedule → 默认允许（全时）", async () => {
    const { service } = makeService();
    const result = await service.isWithinWorkWindow(
      EMPLOYEE_ID,
      new Date("2026-01-05T03:00:00.000Z"),
    );
    expect(result).toEqual({ allowed: true });
  });

  it("enabled=false → 默认允许（视作未排班）", async () => {
    const repo = new InMemoryWorkScheduleRepository();
    repo.rows.push(makeRow({ enabled: false }));
    const { service } = makeService(repo);
    const result = await service.isWithinWorkWindow(
      EMPLOYEE_ID,
      new Date("2026-01-05T03:00:00.000Z"),
    );
    expect(result).toEqual({ allowed: true });
  });
});

describe("EmployeeWorkScheduleService · isWithinWorkWindow", () => {
  it("窗内 allowed=true；窗外 allowed=false + outside_work_window", async () => {
    const repo = new InMemoryWorkScheduleRepository();
    repo.rows.push(makeRow());
    const { service } = makeService(repo);

    await expect(
      service.isWithinWorkWindow(
        EMPLOYEE_ID,
        new Date("2026-01-05T10:00:00.000Z"),
      ),
    ).resolves.toEqual({ allowed: true });
    await expect(
      service.isWithinWorkWindow(
        EMPLOYEE_ID,
        new Date("2026-01-05T20:00:00.000Z"),
      ),
    ).resolves.toEqual({ allowed: false, reason: "outside_work_window" });
  });

  it("遵守时区：Asia/Shanghai 09:00 本地 = 01:00Z 允许", async () => {
    const repo = new InMemoryWorkScheduleRepository();
    repo.rows.push(makeRow({ timezone: "Asia/Shanghai" }));
    const { service } = makeService(repo);
    expect(
      (
        await service.isWithinWorkWindow(
          EMPLOYEE_ID,
          new Date("2026-01-05T01:00:00.000Z"),
        )
      ).allowed,
    ).toBe(true);
  });
});

describe("EmployeeWorkScheduleService · evaluateScheduled（只读）", () => {
  it("无 schedule → allowed=true, nextWindowStart=null", async () => {
    const { service } = makeService();
    await expect(
      service.evaluateScheduled(EMPLOYEE_ID, new Date()),
    ).resolves.toEqual({ allowed: true, nextWindowStart: null });
  });

  it("窗外 → allowed=false + reason + nextWindowStart", async () => {
    const repo = new InMemoryWorkScheduleRepository();
    repo.rows.push(makeRow());
    const { service } = makeService(repo);
    const result = await service.evaluateScheduled(
      EMPLOYEE_ID,
      new Date("2026-01-05T08:00:00.000Z"),
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("outside_work_window");
    expect(result.nextWindowStart).toEqual(
      new Date("2026-01-05T09:00:00.000Z"),
    );
    expect(repo.upsertCalls).toBe(0);
  });

  it("窗内 → allowed=true；只调 findOne，不写", async () => {
    const repo = new InMemoryWorkScheduleRepository();
    repo.rows.push(makeRow());
    const { service } = makeService(repo);
    const result = await service.evaluateScheduled(
      EMPLOYEE_ID,
      new Date("2026-01-05T10:00:00.000Z"),
    );
    expect(result.allowed).toBe(true);
    expect(repo.upsertCalls).toBe(0);
  });
});

describe("EmployeeWorkScheduleService · upsert", () => {
  it("新建：默认 enabled=true / timezone=Asia/Shanghai，workDays 排序去重", async () => {
    const { service, repo } = makeService();
    const saved = await service.upsert(
      EMPLOYEE_ID,
      { startHour: 9, endHour: 18, workDays: [5, 1, 3, 2, 4] },
      ADMIN,
    );
    expect(repo.upsertCalls).toBe(1);
    expect(saved.enabled).toBe(true);
    expect(saved.timezone).toBe("Asia/Shanghai");
    expect(saved.workDays).toEqual([1, 2, 3, 4, 5]);
  });

  it("第二次 upsert 仍只有一行（employeeId 冲突键）并更新字段", async () => {
    const { service, repo } = makeService();
    await service.upsert(
      EMPLOYEE_ID,
      {
        enabled: true,
        startHour: 9,
        endHour: 18,
        timezone: "UTC",
        workDays: [1],
      },
      ADMIN,
    );
    const saved = await service.upsert(
      EMPLOYEE_ID,
      {
        enabled: false,
        startHour: 22,
        endHour: 6,
        timezone: "Asia/Shanghai",
        workDays: [1],
      },
      ADMIN,
    );
    expect(repo.rows).toHaveLength(1);
    expect(saved.enabled).toBe(false);
    expect(saved.startHour).toBe(22);
    expect(saved.endHour).toBe(6);
  });

  it("非法配置 → WORK_SCHEDULE_INVALID 且不写", async () => {
    const { service, repo } = makeService();
    await expect(
      service.upsert(EMPLOYEE_ID, {
        startHour: 24,
        endHour: 18,
        workDays: [1],
      }),
    ).rejects.toMatchObject({ errorCode: "WORK_SCHEDULE_INVALID" });
    expect(repo.upsertCalls).toBe(0);
  });

  it("员工不存在（dataSource 有返回 0 行）→ WORK_SCHEDULE_EMPLOYEE_NOT_FOUND", async () => {
    const repo = new InMemoryWorkScheduleRepository();
    const dataSource = {
      query: jest.fn().mockResolvedValue([]),
    } as unknown as DataSource;
    const { service } = makeService(repo, dataSource);
    await expect(
      service.upsert(EMPLOYEE_ID, {
        startHour: 9,
        endHour: 18,
        workDays: [1],
      }),
    ).rejects.toMatchObject({ errorCode: "WORK_SCHEDULE_EMPLOYEE_NOT_FOUND" });
    expect(repo.upsertCalls).toBe(0);
  });
});
