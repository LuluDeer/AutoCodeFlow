import { Injectable, type OnModuleInit } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type { DataSource, Repository } from "typeorm";
import { In } from "typeorm";

import {
  setWorkItemReadPort,
  type WorkItemDetail,
  type WorkItemListRow,
  type WorkItemReadPort,
} from "../../agent/tools/work-item-tools";
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { Employee } from "../entities/employee.entity";
import { BusinessObject } from "./entities/business-object.entity";
import { WorkItem } from "./entities/work-item.entity";

/**
 * Wave 33 · 工作项读端口的**唯一**实现（`WorkItemReadPort` 的适配器）。
 *
 * ## 为什么单独一个文件而不是塞进 `WorkItemService`
 *
 * `WorkItemService` 的读面是 ADMIN-only 的 REST 投影（`WorkItemResponseDto`：
 * 全字段 + 名称 enrichment + SLA 判定），面向人类操作台。数字员工要的是另一份
 * 投影：**按 employeeId 收窄**、字段更少（列表不带正文）、跨员工必须读不到。
 * 把员工读权限塞进 `WorkItemService` 会让「ADMIN 能看全库」与「员工只看自己」
 * 两套语义挤在同一个方法里，迟早被一个 `if (employeeId)` 写漏。
 *
 * 所以：这里只读、只按员工收窄，不做 DTO 投影、不抛 404（跨员工 = null）。
 *
 * ## 装配
 *
 * 只依赖 `DataSource`：不需要在任何模块里登记 `TypeOrmModule.forFeature`（也
 * 就不必为了接线去改 employee 模块的 imports）。
 *
 * **自注册**：本类在自己的 `onModuleInit` 里把 `this` 交给
 * `work-item-tools` 的端口 setter。这样做而不是在 `EmployeeModule` 里写一段
 * 装配代码，是因为「谁提供这个端口」和「谁注册它」是同一件事——分成两处时，
 * 换装配点（裁剪装配 / 单测直装）必然有一处忘记改，症状是**静默零注入**
 * （摘要永远为空，没有任何报错）。自注册把这个不变式收在类里。
 *
 * 单测/局部装配不实例化本类 ⇒ 端口保持 null ⇒ 摘要零注入，行为与改造前逐字相同。
 *
 * ## 已归档员工
 *
 * `employee.status === "archived"` ⇒ 列表为空、正文为 null。理由：归档员工的
 * 会话仍可能被重放（历史 resume），但「已归档」的语义就是不再认它是活主体；
 * 此时给出待办正文等于让归档账号继续读组织数据。
 */

/** 与工具层 schema 同口径的边界（数值刻意本地复制：employee 模块不 import agent 模块的运行期值）。 */
const LIST_DEFAULT_LIMIT = 20;
const LIST_MAX_LIMIT = 50;
/** 标题渲染上限（`acceptanceCriteria.title` 是自由文本）。 */
const TITLE_MAX_CHARS = 200;

/** uuid 形状闸：id 不是 uuid 时 PG 会报 22P02，读口应回空而不是把 500 抛给工具层。 */
function UUID_SHAPE_OK(value: unknown): boolean {
  return typeof value === "string" && isUuidShape(value);
}

function clip(value: string, maxChars: number): string {
  const text = value.trim();
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars - 1) + "…";
}

function normalizeLimit(raw: number | undefined): number {
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 1 ||
    raw > LIST_MAX_LIMIT
  ) {
    return LIST_DEFAULT_LIMIT;
  }
  return raw;
}

/**
 * 标题口径：`work_item` 表**没有** title 列，人可读标题由派单方写进
 * `acceptanceCriteria`：
 *  - 委派（`delegation.service.ts`）⇒ `title`；
 *  - 值守（`employee-duty-runner.service.ts`）⇒ `charterName`；
 *  - a2a 任务 ⇒ `objective`。
 * 都取不到才退业务对象名（自动建对象时 name === externalRef，等于退成引用串）、
 * 再退 externalRef。**不做**模糊匹配或拼接：取不到就如实给一个占位标题，
 * 让模型去 `get_work_item` 读正文，而不是编一个看起来像标题的东西。
 */
function deriveTitle(
  acceptanceCriteria: Record<string, unknown> | null | undefined,
  object: BusinessObject | undefined,
  externalRef: string | null,
): string {
  const criteria =
    acceptanceCriteria &&
    typeof acceptanceCriteria === "object" &&
    !Array.isArray(acceptanceCriteria)
      ? acceptanceCriteria
      : {};
  const candidates: unknown[] = [
    criteria.title,
    criteria.charterName,
    criteria.objective,
    object?.name,
    externalRef,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return clip(candidate, TITLE_MAX_CHARS);
    }
  }
  return "(未命名工作项)";
}

@Injectable()
export class WorkItemReadPortAdapter implements WorkItemReadPort, OnModuleInit {
  private readonly workItems: Repository<WorkItem>;
  private readonly employees: Repository<Employee>;
  private readonly objects: Repository<BusinessObject>;

  // 必须显式 @InjectDataSource()：本文件对 DataSource 用的是纯类型导入（import type），
  // 而 emitDecoratorMetadata 在**两条编译路径**下都会把它序列化成全局 Function 构造器
  // （ts-jest 单文件转译与 nest build 全程序，实测均发出 design:paramtypes = [Function]）。
  // 于是 Nest 去找名为 Function 的 provider ⇒ EmployeeModule 整体装配失败，不只是 e2e。
  // 显式 token 落在 self:paramtypes，优先级高于 design:paramtypes；与
  // NorthStarMetricsService / ExecutionsStreamController 的既有写法一致。
  constructor(@InjectDataSource() dataSource: DataSource) {
    this.workItems = dataSource.getRepository(WorkItem);
    this.employees = dataSource.getRepository(Employee);
    this.objects = dataSource.getRepository(BusinessObject);
  }

  /** 装配完成即挂牌：此后 `withWorkItemDigest` / 两个读工具都能查到本实例。 */
  onModuleInit(): void {
    setWorkItemReadPort(this);
  }

  /** 列表：按到期时间升序（PG 的 ASC 把 NULL 排最后），同到期按创建时间倒序。 */
  async listByEmployee(
    employeeId: string,
    opts: { limit?: number } = {},
  ): Promise<WorkItemListRow[]> {
    if (!UUID_SHAPE_OK(employeeId)) return [];
    if (!(await this.isReadable(employeeId))) return [];
    const limit = normalizeLimit(opts?.limit);

    const rows = await this.workItems.find({
      where: { employeeId },
      order: { dueAt: "ASC", createdAt: "DESC" },
      take: limit,
    });
    if (rows.length === 0) return [];
    const objects = await this.loadObjects(
      rows.map((row) => row.businessObjectId),
    );
    return rows.map((row) =>
      this.toRow(row, objects.get(row.businessObjectId)),
    );
  }

  /**
   * 单张单子：`(id, employeeId)` 一起进 WHERE 是**唯一**的收窄点——
   * 别人的 id 与不存在的 id 在这里一致地得到 null。
   */
  async getForEmployee(
    workItemId: string,
    employeeId: string,
  ): Promise<WorkItemDetail | null> {
    if (!UUID_SHAPE_OK(workItemId) || !UUID_SHAPE_OK(employeeId)) return null;
    if (!(await this.isReadable(employeeId))) return null;

    const row = await this.workItems.findOne({
      where: { id: workItemId, employeeId },
    });
    // 冗余判定：TypeORM 的 where 已收窄，这里再挡一次「仓储实现没照做」的将来。
    if (!row || row.employeeId !== employeeId) return null;

    const objects = await this.loadObjects([row.businessObjectId]);
    const object = objects.get(row.businessObjectId);
    return {
      ...this.toRow(row, object),
      employeeId: row.employeeId,
      acceptanceCriteria: row.acceptanceCriteria ?? {},
      priority: row.priority,
      slaAt: row.slaAt ? row.slaAt.toISOString() : null,
    };
  }

  /** 活主体判据：员工存在且未归档。查不到 = 不可读（fail-closed）。 */
  private async isReadable(employeeId: string): Promise<boolean> {
    const employee = await this.employees.findOne({
      where: { id: employeeId },
      select: { id: true, status: true },
    });
    if (!employee) return false;
    return employee.status !== "archived";
  }

  /** 业务对象批量回填（一次 IN 查询；行缺失留 null，不抛）。 */
  private async loadObjects(
    ids: readonly string[],
  ): Promise<Map<string, BusinessObject>> {
    const unique = [...new Set(ids.filter((id) => UUID_SHAPE_OK(id)))];
    const byId = new Map<string, BusinessObject>();
    if (unique.length === 0) return byId;
    const rows = await this.objects.find({
      where: { id: In(unique) },
      select: { id: true, name: true, externalRef: true },
    });
    for (const row of rows) byId.set(row.id, row);
    return byId;
  }

  private toRow(
    row: WorkItem,
    object: BusinessObject | undefined,
  ): WorkItemListRow {
    const externalRef =
      typeof object?.externalRef === "string" ? object.externalRef : null;
    return {
      id: row.id,
      title: deriveTitle(row.acceptanceCriteria, object, externalRef),
      state: typeof row.state === "string" ? row.state : "",
      dueAt: row.dueAt ? row.dueAt.toISOString() : null,
      source: typeof row.source === "string" ? row.source : "",
      externalRef,
    };
  }
}
