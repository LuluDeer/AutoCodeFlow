import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, QueryFailedError, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import { AgentThread } from "../entities/agent-thread.entity";
import { Employee } from "../entities/employee.entity";
import { EmployeeSessionArchive } from "./entities/employee-session-archive.entity";
import {
  CreateEmployeeSessionArchiveDto,
  EmployeeSessionArchiveDto,
  EmployeeSessionArchiveListDto,
  ListEmployeeSessionArchivesQueryDto,
  SESSION_ARCHIVE_SUMMARY_MAX,
  toEmployeeSessionArchiveDto,
} from "./dto/session-archive.dto";

/** 并发双归档由唯一索引仲裁：PG unique_violation。 */
const SQLSTATE_UNIQUE_VIOLATION = "23505";

/** 取 PG 错误码：TypeORM 把 driverError 的属性平铺到 QueryFailedError 上。 */
function pgErrorCode(err: unknown): string | null {
  if (!(err instanceof QueryFailedError)) return null;
  const code =
    (err as QueryFailedError & { code?: unknown }).code ??
    (err as QueryFailedError & { driverError?: { code?: unknown } }).driverError
      ?.code;
  return typeof code === "string" ? code : null;
}

function isAdmin(user: AuthUser): boolean {
  return user.role === UserRole.ADMIN;
}

/**
 * P1.5 · 会话归档服务。
 *
 * 四个端点（create / list / findOne / remove）共用的归属判定收敛在此：
 * ADMIN 越过 `user_id` 约束，普通用户只能读写自己的归档。凡「目标不存在」
 * 与「目标属于他人」都抛同一个 404
 * （`EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND`），不返回 403/404 差异——否则
 * 归档 id / 线程 id 会变成存在性预言机（与 private memory 同口径）。
 *
 * 摘要全程不调 LLM：缺省时只用 thread/employee/session 的已落库字段拼装。
 */
@Injectable()
export class SessionArchiveService {
  constructor(
    @InjectRepository(EmployeeSessionArchive)
    private readonly archives: Repository<EmployeeSessionArchive>,
    @InjectRepository(AgentThread)
    private readonly threads: Repository<AgentThread>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
  ) {}

  /** POST：归档一个线程；一个线程只归档一次。 */
  async create(
    dto: CreateEmployeeSessionArchiveDto,
    user: AuthUser,
  ): Promise<EmployeeSessionArchiveDto> {
    const thread = await this.threads.findOne({
      where: { id: dto.threadId },
    });
    // 不存在 / 非属主统一 404，params 用 threadId 作 archiveId 占位（同一码）。
    if (!thread || (!isAdmin(user) && thread.userId !== user.id)) {
      throw new AppError(ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND, {
        archiveId: dto.threadId,
      });
    }
    // 迁移 241 的 session_id NOT NULL：无会话锚点的线程不可归档（系统主体
    // 线程或历史遗留行）。仍复用 404，不引入新的错误码/差异语义。
    if (!thread.sessionId) {
      throw new AppError(ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND, {
        archiveId: dto.threadId,
      });
    }
    const employee = await this.employees.findOne({
      where: { id: thread.employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND, {
        archiveId: dto.threadId,
      });
    }

    const summary =
      dto.summary ?? (await this.deterministicSummary(thread, employee));
    try {
      // 创建路径：create() 生成的新实体直接落库，不存在「读到旧快照再整行回写」
      // 的并发窗口（ADR-026 整行 save 棘轮约束的正是后者）。写成内联形态也让
      // 静态守卫一眼可辨：save 的参数不是任何 find* 得到的变量。
      const saved = await this.archives.save(
        this.archives.create({
          employeeId: thread.employeeId,
          cloneId: thread.cloneId,
          userId: thread.userId,
          sessionId: thread.sessionId,
          threadId: thread.id,
          summary,
        }),
      );
      return toEmployeeSessionArchiveDto(saved);
    } catch (err) {
      if (pgErrorCode(err) === SQLSTATE_UNIQUE_VIOLATION) {
        throw new AppError(ErrorCode.EMPLOYEE_SESSION_ALREADY_ARCHIVED, {
          threadId: thread.id,
        });
      }
      throw err;
    }
  }

  /** GET 列表：普通用户仅本人归档；ADMIN 可全量（可按 employeeId 过滤）。 */
  async list(
    query: ListEmployeeSessionArchivesQueryDto,
    user: AuthUser,
  ): Promise<EmployeeSessionArchiveListDto> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: FindOptionsWhere<EmployeeSessionArchive> = {};
    if (!isAdmin(user)) where.userId = user.id;
    if (query.employeeId) where.employeeId = query.employeeId;

    // created_at 在迁移里带 now() 默认值，同批插入可能同秒；id 作第二排序键
    // 保证分页在任意页边界上稳定（UUID 随机但固定，不会随查询变化）。
    const [rows, total] = await this.archives.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map(toEmployeeSessionArchiveDto),
      total,
      page,
      pageSize,
    };
  }

  /** GET 单条：owner / ADMIN 可读，其他一律 404。 */
  async findOne(
    id: string,
    user: AuthUser,
  ): Promise<EmployeeSessionArchiveDto> {
    const row = await this.archives.findOne({ where: { id } });
    if (!row || (!isAdmin(user) && row.userId !== user.id)) {
      throw new AppError(ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND, {
        archiveId: id,
      });
    }
    return toEmployeeSessionArchiveDto(row);
  }

  /**
   * DELETE 单条：取消归档（删除归档记录，线程回到未归档状态）。
   *
   * 归属判定与 findOne 同口径：先按 id 取行，再判 owner/ADMIN；不存在、他人
   * 归档、以及并发下已被删掉的重复删除，统一 404 `EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND`
   * （不区分「无权」与「不存在」，也不给幂等 204——重复删除必须是可观测的 404）。
   * 只删 `employee_session_archive` 行：线程/会话本体不动，唯一索引
   * `uq_employee_session_archive_thread` 随行释放，同一线程可再次归档。
   * 返回被删行的 DTO（调用方据此知道删了哪条；行在事务外已被移除，DTO 是快照）。
   */
  async remove(id: string, user: AuthUser): Promise<EmployeeSessionArchiveDto> {
    const row = await this.archives.findOne({ where: { id } });
    if (!row || (!isAdmin(user) && row.userId !== user.id)) {
      throw new AppError(ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND, {
        archiveId: id,
      });
    }
    const deleted = toEmployeeSessionArchiveDto(row);
    // 条件删除带 id + user_id（非 ADMIN）：findOne 与 delete 之间若有并发
    // 改属主/删除，affected=0 → 同形 404，不假装删成功。
    const where: FindOptionsWhere<EmployeeSessionArchive> = { id };
    if (!isAdmin(user)) where.userId = user.id;
    const result = await this.archives.delete(where);
    if ((result.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND, {
        archiveId: id,
      });
    }
    return deleted;
  }

  /**
   * 确定性摘要：员工名 + 线程状态 + 创建时间 + 会话标题。
   *
   * 只用已落库字段、不访问 LLM、不读时钟——同一组输入恒得同一串文本。
   * 时间取线程创建时间（ISO-8601 UTC），与归档动作发生时刻无关；会话标题
   * 为空时落「（无标题）」占位，不生成随机内容。最后截到 4000 字上限。
   */
  private async deterministicSummary(
    thread: AgentThread,
    employee: Employee,
  ): Promise<string> {
    const session = thread.sessionId
      ? await this.sessions.findOne({
          where: { id: thread.sessionId },
          select: { id: true, title: true },
        })
      : null;
    const title = session?.title?.trim() || "（无标题）";
    const createdAt =
      thread.createdAt instanceof Date
        ? thread.createdAt.toISOString()
        : new Date(thread.createdAt).toISOString();
    const summary =
      `员工「${employee.name}」会话归档：状态 ${thread.status}；` +
      `创建时间 ${createdAt}；会话标题「${title}」。`;
    return summary.slice(0, SESSION_ARCHIVE_SUMMARY_MAX);
  }
}
