import {
  ADMIN_USER,
  EMP_ALICE,
  EMP_BOB,
  PROJECT_A,
  PROJECT_B,
  createHarness,
} from "./shift-roster.service.fixture";

describe("ShiftRosterService timezone projection", () => {
  it("projects a Saturday overnight on-call shift into the requested UTC week", async () => {
    const h = createHarness();
    const schedule = {
      timezone: "America/Los_Angeles",
      daysOfWeek: [6],
      startMinute: 22 * 60,
      endMinute: 6 * 60,
    };
    const primary = await h.service.createShift(ADMIN_USER, {
      ...schedule,
      name: "Project A Night Primary",
      projectId: PROJECT_A,
      employeeId: EMP_ALICE,
      roleSlot: "primary_oncall",
    });
    await h.service.createShift(ADMIN_USER, {
      ...schedule,
      name: "Project B Night Primary",
      projectId: PROJECT_B,
      employeeId: EMP_BOB,
      roleSlot: "primary_oncall",
    });
    await h.service.createShift(ADMIN_USER, {
      ...schedule,
      name: "Project A Night Backup",
      projectId: PROJECT_A,
      employeeId: EMP_BOB,
      roleSlot: "secondary_backup",
    });

    const coverage = await h.service.getCoverage(
      ADMIN_USER,
      {
        projectId: PROJECT_A,
        roleSlot: "primary_oncall",
        timezone: "UTC",
        referenceDate: "2026-12-30T12:00:00.000Z",
      },
      new Date("2027-01-04T12:00:00.000Z"),
    );

    expect(coverage.referenceWeekStartIso).toBe("2026-12-27T00:00:00.000Z");
    expect(coverage.generatedAt).toBe("2027-01-04T12:00:00.000Z");
    expect(coverage.activeShiftCount).toBe(1);
    expect(coverage.coveredHours).toBe(8);
    expect(coverage.overlapHours).toBe(0);
    // Saturday 22:00 PST through Sunday 06:00 PST is Sunday [06:00, 14:00) UTC.
    for (const hour of [5, 14]) {
      expect(coverage.cells[hour]).toMatchObject({
        dayOfWeek: 0,
        hour,
        status: "uncovered",
        shifts: [],
      });
    }
    for (const hour of [6, 13]) {
      expect(coverage.cells[hour]).toMatchObject({
        dayOfWeek: 0,
        hour,
        status: "covered",
        shiftCount: 1,
        shifts: [
          {
            shiftId: primary.id,
            employeeId: EMP_ALICE,
            roleSlot: "primary_oncall",
          },
        ],
      });
    }
    expect(coverage.employeeLoads).toEqual([
      expect.objectContaining({ employeeId: EMP_ALICE, hoursPerWeek: 8 }),
    ]);
  });
});
