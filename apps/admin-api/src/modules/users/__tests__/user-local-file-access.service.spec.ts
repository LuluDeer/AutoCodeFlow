import { getRepositoryToken } from "@nestjs/typeorm";
import { Test } from "@nestjs/testing";
import { UserLocalFileAccessService } from "../user-local-file-access.service";
import { EmployeeLocalFileAccess } from "../../employee/local-file-access/employee-local-file-access.entity";
import { Employee } from "../../employee/entities/employee.entity";
import { Node } from "../../node/entities/node.entity";

const FULL_TOKEN_HASH =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00";
const FULL_DEVICE_FP =
  "9f8e7d6c5b4a392817065f4e3d2c1b0a99887766554433221100ffeeddccbbaa99";

function makeRepo(rows: unknown[]) {
  return {
    find: jest.fn().mockResolvedValue(rows),
  };
}

describe("UserLocalFileAccessService.listForUser (W43-H)", () => {
  let ticketRepo: ReturnType<typeof makeRepo>;
  let employeeRepo: ReturnType<typeof makeRepo>;
  let nodeRepo: ReturnType<typeof makeRepo>;
  let service: UserLocalFileAccessService;

  beforeEach(async () => {
    ticketRepo = makeRepo([]);
    employeeRepo = makeRepo([]);
    nodeRepo = makeRepo([]);
    const module = await Test.createTestingModule({
      providers: [
        UserLocalFileAccessService,
        {
          provide: getRepositoryToken(EmployeeLocalFileAccess),
          useValue: ticketRepo,
        },
        { provide: getRepositoryToken(Employee), useValue: employeeRepo },
        { provide: getRepositoryToken(Node), useValue: nodeRepo },
      ],
    }).compile();
    service = module.get(UserLocalFileAccessService);
  });

  afterEach(() => jest.clearAllMocks());

  it("聚合票据并补员工名称/节点指纹，前缀只暴露前 8 位", async () => {
    ticketRepo.find.mockResolvedValue([
      {
        id: "ticket-1",
        employeeId: "emp-1111",
        sessionId: "session-1111",
        threadId: "thread-1111",
        nodeId: "node-1111",
        state: "approved",
        scope: "file",
        expiresAt: new Date("2026-12-26T11:00:00.000Z"),
        createdAt: new Date("2026-12-26T10:00:00.000Z"),
        nodeTokenHash: FULL_TOKEN_HASH,
      },
    ]);
    employeeRepo.find.mockResolvedValue([
      { id: "emp-1111", name: "数字员工甲" },
    ]);
    nodeRepo.find.mockResolvedValue([
      { id: "node-1111", deviceFingerprint: FULL_DEVICE_FP },
    ]);

    const result = await service.listForUser(42);

    expect(ticketRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 42 } }),
    );
    expect(result).toEqual({
      userId: 42,
      items: [
        {
          requestId: "ticket-1",
          employeeId: "emp-1111",
          employeeName: "数字员工甲",
          sessionId: "session-1111",
          threadId: "thread-1111",
          nodeId: "node-1111",
          state: "approved",
          scope: "file",
          credentialHashPrefix: "a1b2c3d4",
          deviceFingerprintPrefix: "9f8e7d6c",
          expiresAt: new Date("2026-12-26T11:00:00.000Z"),
          createdAt: new Date("2026-12-26T10:00:00.000Z"),
        },
      ],
    });
    // 完整哈希/完整指纹不得出现在响应里
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(FULL_TOKEN_HASH);
    expect(serialized).not.toContain(FULL_DEVICE_FP);
  });

  it("未绑定设备/节点时前缀为 null，不回退完整值", async () => {
    ticketRepo.find.mockResolvedValue([
      {
        id: "ticket-2",
        employeeId: "emp-2222",
        sessionId: "session-2222",
        threadId: "thread-2222",
        nodeId: null,
        state: "created",
        scope: "directory",
        expiresAt: new Date("2026-12-26T12:00:00.000Z"),
        createdAt: new Date("2026-12-26T10:05:00.000Z"),
        nodeTokenHash: null,
      },
    ]);
    employeeRepo.find.mockResolvedValue([
      { id: "emp-2222", name: "数字员工乙" },
    ]);

    const result = await service.listForUser(42);

    expect(result.items[0]).toMatchObject({
      nodeId: null,
      credentialHashPrefix: null,
      deviceFingerprintPrefix: null,
      employeeName: "数字员工乙",
    });
    expect(nodeRepo.find).not.toHaveBeenCalled();
  });

  it("空数据：返回空 items，不报错", async () => {
    ticketRepo.find.mockResolvedValue([]);

    const result = await service.listForUser(7);

    expect(result).toEqual({ userId: 7, items: [] });
    expect(employeeRepo.find).not.toHaveBeenCalled();
    expect(nodeRepo.find).not.toHaveBeenCalled();
  });

  it("员工/节点已缺失时名称与指纹归一为 null", async () => {
    ticketRepo.find.mockResolvedValue([
      {
        id: "ticket-3",
        employeeId: "emp-missing",
        sessionId: "session-3333",
        threadId: "thread-3333",
        nodeId: "node-missing",
        state: "bound",
        scope: "file",
        expiresAt: new Date("2026-12-26T13:00:00.000Z"),
        createdAt: new Date("2026-12-26T10:10:00.000Z"),
        nodeTokenHash: FULL_TOKEN_HASH,
      },
    ]);
    employeeRepo.find.mockResolvedValue([]);
    nodeRepo.find.mockResolvedValue([]);

    const result = await service.listForUser(42);

    expect(result.items[0]).toMatchObject({
      employeeName: null,
      deviceFingerprintPrefix: null,
      credentialHashPrefix: "a1b2c3d4",
    });
  });
});
