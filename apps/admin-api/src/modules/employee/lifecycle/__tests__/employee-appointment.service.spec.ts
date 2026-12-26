import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AuditService } from "../../../audit/audit.service";
import { Employee } from "../../entities/employee.entity";
import { EmployeeAppointment } from "../entities/employee-appointment.entity";
import { EmployeeAppointmentService } from "../employee-appointment.service";

/**
 * W43-A：人事生命周期服务单测（假仓储）。
 * 覆盖：时间线 404 / 映射；复职 CAS archived→draft；非归档 409；并发 0 行 409；
 * 未自动恢复清单四类计数；计数失败降级 null；审计 `employee.reactivate` 落库。
 */
const USER = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

function makeCountRepo(byKind: Record<string, number | "fail">) {
  return {
    getRepository: jest.fn((entity: { name: string }) => ({
      count: jest.fn(async () => {
        const value = byKind[entity.name];
        if (value === "fail") throw new Error("count boom");
        return value ?? 0;
      }),
    })),
  };
}

describe("EmployeeAppointmentService", () => {
  let employeeRepo: any;
  let appointmentRepo: any;
  let dataSource: any;
  let audit: { log: jest.Mock };
  let service: EmployeeAppointmentService;

  beforeEach(async () => {
    employeeRepo = {
      findOne: jest.fn(),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    appointmentRepo = {
      findAndCount: jest.fn(async () => [
        [
          {
            id: "ap-1",
            employeeId: "emp-1",
            kind: "offboard",
            effectiveAt: new Date("2026-12-01T00:00:00Z"),
            payload: { note: "离职" },
            operatorId: "admin",
            createdAt: new Date("2026-12-01T00:00:00Z"),
          },
        ],
        1,
      ]),
    };
    dataSource = makeCountRepo({
      EmployeeTrigger: 2,
      EmployeeDutyCharter: 1,
      EmployeeGrant: 3,
      EmployeeDelegation: 4,
    });
    audit = { log: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        EmployeeAppointmentService,
        { provide: getRepositoryToken(Employee), useValue: employeeRepo },
        {
          provide: getRepositoryToken(EmployeeAppointment),
          useValue: appointmentRepo,
        },
        { provide: DataSource, useValue: dataSource },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    service = module.get(EmployeeAppointmentService);
  });

  it("listAppointments：员工不存在抛 EMPLOYEE_NOT_FOUND", async () => {
    employeeRepo.findOne.mockResolvedValue(null);
    await expect(service.listAppointments("missing")).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
    expect(appointmentRepo.findAndCount).not.toHaveBeenCalled();
  });

  it("listAppointments：返回时间线映射与总数、limit", async () => {
    employeeRepo.findOne.mockResolvedValue({ id: "emp-1", status: "archived" });
    const result = await service.listAppointments("emp-1", 10);
    expect(result.total).toBe(1);
    expect(result.limit).toBe(10);
    expect(result.data[0]).toMatchObject({
      id: "ap-1",
      kind: "offboard",
      operatorId: "admin",
    });
  });

  it("reactivate：非归档员工抛 EMPLOYEE_NOT_ARCHIVED，不写库不记审计", async () => {
    employeeRepo.findOne.mockResolvedValue({
      id: "emp-1",
      status: "published",
    });
    await expect(
      service.reactivate("emp-1", USER as any),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_ARCHIVED",
    });
    expect(employeeRepo.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("reactivate：归档员工 CAS 复活为 draft，回执列明四类未自动恢复项并记审计", async () => {
    employeeRepo.findOne
      .mockResolvedValueOnce({ id: "emp-1", status: "archived" })
      .mockResolvedValueOnce({ id: "emp-1", status: "draft" });

    const result = await service.reactivate("emp-1", USER as any);

    expect(employeeRepo.update).toHaveBeenCalledWith(
      { id: "emp-1", status: "archived" },
      { status: "draft" },
    );
    expect(result.employee.status).toBe("draft");
    expect(result.notRestored).toEqual([
      { kind: "trigger", count: 2 },
      { kind: "charter", count: 1 },
      { kind: "grant", count: 3 },
      { kind: "delegation", count: 4 },
    ]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.reactivate",
        resource: "employee",
        resourceId: "emp-1",
        userId: 1,
        username: "admin",
        detail: expect.objectContaining({ from: "archived", to: "draft" }),
      }),
    );
  });

  it("reactivate：CAS 命中 0 行（并发状态已变）抛 EMPLOYEE_NOT_ARCHIVED", async () => {
    employeeRepo.findOne
      .mockResolvedValueOnce({ id: "emp-1", status: "archived" })
      .mockResolvedValueOnce({ id: "emp-1", status: "published" });
    employeeRepo.update.mockResolvedValue({ affected: 0 });

    await expect(
      service.reactivate("emp-1", USER as any),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_ARCHIVED",
    });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("reactivate：某类计数失败时回执该类 count 为 null，复职主链不中断", async () => {
    dataSource = makeCountRepo({
      EmployeeTrigger: "fail",
      EmployeeDutyCharter: 1,
      EmployeeGrant: 3,
      EmployeeDelegation: 4,
    });
    const module = await Test.createTestingModule({
      providers: [
        EmployeeAppointmentService,
        { provide: getRepositoryToken(Employee), useValue: employeeRepo },
        {
          provide: getRepositoryToken(EmployeeAppointment),
          useValue: appointmentRepo,
        },
        { provide: DataSource, useValue: dataSource },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    const svc = module.get(EmployeeAppointmentService);
    employeeRepo.findOne
      .mockResolvedValueOnce({ id: "emp-1", status: "archived" })
      .mockResolvedValueOnce({ id: "emp-1", status: "draft" });

    const result = await svc.reactivate("emp-1", USER as any);
    expect(result.notRestored[0]).toEqual({ kind: "trigger", count: null });
    expect(result.notRestored[1].count).toBe(1);
  });
});
