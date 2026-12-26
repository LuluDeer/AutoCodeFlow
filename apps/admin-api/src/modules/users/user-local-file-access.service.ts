import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { Employee } from "../employee/entities/employee.entity";
import { Node } from "../node/entities/node.entity";
import { EmployeeLocalFileAccess } from "../employee/local-file-access/employee-local-file-access.entity";
import {
  UserLocalFileAccessItemDto,
  UserLocalFileAccessListDto,
} from "./dto/user-local-file-access.dto";

/** 指纹前缀长度：只暴露前 8 位，完整哈希/指纹绝不进响应。 */
const FINGERPRINT_PREFIX_LENGTH = 8;

/** 取哈希/指纹的前 8 位前缀；空值归一为 null。 */
function maskPrefix(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.slice(0, FINGERPRINT_PREFIX_LENGTH);
}

/**
 * 按用户聚合本地文件访问授权（只读读面，X-11）。
 *
 * 数据源复用 `employee_local_file_access` 既有票据表：不新增表、不做迁移。
 * 票据行上的 employeeId / sessionId / threadId / nodeId 直接给出关联员工与
 * 会话；员工名称、节点设备指纹按 ID 批量补一次，缺失（归档/删除/解绑）归一 null。
 */
@Injectable()
export class UserLocalFileAccessService {
  constructor(
    @InjectRepository(EmployeeLocalFileAccess)
    private readonly ticketRepository: Repository<EmployeeLocalFileAccess>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
  ) {}

  async listForUser(userId: number): Promise<UserLocalFileAccessListDto> {
    const tickets = await this.ticketRepository.find({
      where: { userId },
      order: { createdAt: "DESC" },
      // nodeTokenHash 实体列 select:false，此处显式取回用于脱敏前缀；
      // 完整哈希只在本方法内停留，响应只给前缀。
      select: {
        id: true,
        employeeId: true,
        sessionId: true,
        threadId: true,
        nodeId: true,
        state: true,
        scope: true,
        expiresAt: true,
        createdAt: true,
        nodeTokenHash: true,
      },
    });

    const employeeIds = [...new Set(tickets.map((t) => t.employeeId))];
    const nodeIds = [
      ...new Set(
        tickets.map((t) => t.nodeId).filter((v): v is string => v !== null),
      ),
    ];

    const employees = employeeIds.length
      ? await this.employeeRepository.find({
          where: { id: In(employeeIds) },
          select: { id: true, name: true },
        })
      : [];
    const nodes = nodeIds.length
      ? await this.nodeRepository.find({
          where: { id: In(nodeIds) },
          select: { id: true, deviceFingerprint: true },
        })
      : [];

    const employeeNames = new Map(employees.map((e) => [e.id, e.name]));
    const nodeFingerprints = new Map(
      nodes.map((n) => [n.id, n.deviceFingerprint]),
    );

    const items: UserLocalFileAccessItemDto[] = tickets.map((ticket) => ({
      requestId: ticket.id,
      employeeId: ticket.employeeId,
      employeeName: employeeNames.get(ticket.employeeId) ?? null,
      sessionId: ticket.sessionId,
      threadId: ticket.threadId,
      nodeId: ticket.nodeId,
      state: ticket.state,
      scope: ticket.scope,
      credentialHashPrefix: maskPrefix(ticket.nodeTokenHash),
      deviceFingerprintPrefix: ticket.nodeId
        ? maskPrefix(nodeFingerprints.get(ticket.nodeId) ?? null)
        : null,
      expiresAt: ticket.expiresAt,
      createdAt: ticket.createdAt,
    }));

    return { userId, items };
  }
}
