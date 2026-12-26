import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import type { EmployeeVersionStatus } from "../../employee/entities/employee-version.entity";
import { UserRole } from "../../users/entities/user.entity";
import { resolveViewerUserId } from "../runtime/agent-session-ownership";
import type { EmployeeInputSchema } from "./ask-user.types";
import { validateAndNormalizeEmployeeInputSchema } from "./ask-user.validation";
import type {
  EmployeeInputSchemaResponseDto,
  UpdateEmployeeInputSchemaDto,
} from "./dto/employee-input-schema.dto";

/** 原子 UPDATE RETURNING 兼容 TypeORM PG 返回的 `[rows, rowCount]` 二元组。 */
function returningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === "number") {
    return raw[0] as T[];
  }
  return raw as T[];
}

interface RawEmployeeRow {
  id: string;
  current_version_id: string | null;
}

interface RawEmployeeVersionSchemaRow {
  id: string;
  employee_id: string;
  version: number | string;
  status: EmployeeVersionStatus;
  input_schema: EmployeeInputSchema | null;
}

/**
 * W47-5（UX-F5）：数字员工结构化启动参数 Schema（`employee_version.input_schema`）读写服务。
 *
 * 为严守共享实体边界（不修改 `employee-version.entity.ts`），直接通过 `@InjectDataSource()`
 * 执行参数化 SQL 读写迁移 `1790000000406` 新增的可空列 `employee_version.input_schema`：
 *  - 读面（`getInputSchema`）：ADMIN 可读任意员工；普通用户必须持有该员工的有效 `employee_grant`
 *    （与 `EmployeeDeliverablesController` 同一 fail-closed 404 口径，不泄露员工存在性）；
 *  - 写面（`updateInputSchema`）：仅限管理员控制器调用，校验 Schema 字段规范后写入指定版本或最新版本。
 */
@Injectable()
export class EmployeeInputSchemaService {
  private readonly logger = new Logger(EmployeeInputSchemaService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  async getInputSchema(
    employeeId: string,
    viewer: AuthUser,
    options?: { versionId?: string },
  ): Promise<EmployeeInputSchemaResponseDto> {
    const employee = await this.assertEmployeeReadable(employeeId, viewer);

    const versionId = options?.versionId;
    if (versionId !== undefined && !isUuidShape(versionId)) {
      throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, { versionId });
    }

    let versionRow: RawEmployeeVersionSchemaRow | null = null;
    if (versionId) {
      versionRow = await this.findVersionById(employee.id, versionId);
      if (!versionRow) {
        throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, { versionId });
      }
    } else if (viewer.role !== UserRole.ADMIN && employee.current_version_id) {
      // 普通员工工作台默认取当前已发布生效版本，避免暴露未发布的草稿表单改动。
      versionRow =
        (await this.findVersionById(
          employee.id,
          employee.current_version_id,
        )) ?? (await this.findLatestVersion(employee.id));
    } else {
      versionRow = await this.findLatestVersion(employee.id);
    }

    if (!versionRow) {
      return {
        employeeId: employee.id,
        versionId: null,
        version: null,
        versionStatus: null,
        inputSchema: null,
      };
    }

    return {
      employeeId: employee.id,
      versionId: versionRow.id,
      version: Number(versionRow.version),
      versionStatus: versionRow.status,
      inputSchema: versionRow.input_schema ?? null,
    };
  }

  async updateInputSchema(
    employeeId: string,
    dto: UpdateEmployeeInputSchemaDto,
    actor: AuthUser,
  ): Promise<EmployeeInputSchemaResponseDto> {
    if (!isUuidShape(employeeId)) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (dto.inputSchema === undefined) {
      throw new BadRequestException(
        "inputSchema 字段为必填（清空请显式传 null）",
      );
    }

    const employee = await this.findEmployeeById(employeeId);
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const normalizedSchema = validateAndNormalizeEmployeeInputSchema(
      dto.inputSchema,
    );

    let targetVersion: RawEmployeeVersionSchemaRow | null = null;
    if (dto.versionId !== undefined) {
      if (!isUuidShape(dto.versionId)) {
        throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
          versionId: dto.versionId,
        });
      }
      targetVersion = await this.findVersionById(employee.id, dto.versionId);
      if (!targetVersion) {
        throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
          versionId: dto.versionId,
        });
      }
    } else {
      targetVersion = await this.findLatestVersion(employee.id);
      if (!targetVersion) {
        throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
          versionId: "latest",
        });
      }
    }

    const rawUpdate = await this.dataSource.query(
      `
      UPDATE "employee_version"
      SET "input_schema" = $1::jsonb
      WHERE "id" = $2
        AND "employee_id" = $3
      RETURNING "id", "employee_id", "version", "status", "input_schema"
      `,
      [
        normalizedSchema === null ? null : JSON.stringify(normalizedSchema),
        targetVersion.id,
        employee.id,
      ],
    );

    const updatedRows = returningRows<RawEmployeeVersionSchemaRow>(rawUpdate);
    const updated = updatedRows[0];
    if (!updated) {
      throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
        versionId: targetVersion.id,
      });
    }

    const actorUserId = resolveViewerUserId(actor);
    await this.safeAudit({
      userId: actorUserId ?? undefined,
      action: "employee.input_schema.update",
      resource: "employee_version",
      resourceId: updated.id,
      detail: {
        employeeId: employee.id,
        version: Number(updated.version),
        fieldCount: normalizedSchema?.fields.length ?? 0,
        cleared: normalizedSchema === null,
      },
    });

    return {
      employeeId: employee.id,
      versionId: updated.id,
      version: Number(updated.version),
      versionStatus: updated.status,
      inputSchema: updated.input_schema ?? null,
    };
  }

  private async assertEmployeeReadable(
    employeeId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<RawEmployeeRow> {
    if (!isUuidShape(employeeId) || !viewer) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, {
        employeeId: String(employeeId ?? ""),
      });
    }

    const employee = await this.findEmployeeById(employeeId);
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    if (viewer.role === UserRole.ADMIN) {
      return employee;
    }

    const userId = resolveViewerUserId(viewer);
    if (userId === null) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const grantRows = (await this.dataSource.query(
      `
      SELECT "id"
      FROM "employee_grant"
      WHERE "employee_id" = $1
        AND "user_id" = $2
        AND "principal_kind" = 'user'
        AND "status" = 'active'
        AND ("expiry_at" IS NULL OR "expiry_at" > now())
      LIMIT 1
      `,
      [employee.id, userId],
    )) as Array<{ id: string }>;

    if (!Array.isArray(grantRows) || grantRows.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    return employee;
  }

  private async findEmployeeById(
    employeeId: string,
  ): Promise<RawEmployeeRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id", "current_version_id"
      FROM "employee"
      WHERE "id" = $1
      LIMIT 1
      `,
      [employeeId],
    )) as RawEmployeeRow[];

    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  private async findVersionById(
    employeeId: string,
    versionId: string,
  ): Promise<RawEmployeeVersionSchemaRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id", "employee_id", "version", "status", "input_schema"
      FROM "employee_version"
      WHERE "id" = $1
        AND "employee_id" = $2
      LIMIT 1
      `,
      [versionId, employeeId],
    )) as RawEmployeeVersionSchemaRow[];

    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  private async findLatestVersion(
    employeeId: string,
  ): Promise<RawEmployeeVersionSchemaRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id", "employee_id", "version", "status", "input_schema"
      FROM "employee_version"
      WHERE "employee_id" = $1
      ORDER BY "version" DESC
      LIMIT 1
      `,
      [employeeId],
    )) as RawEmployeeVersionSchemaRow[];

    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  private async safeAudit(payload: {
    userId?: number;
    action: string;
    resource: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `employee input_schema audit skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
