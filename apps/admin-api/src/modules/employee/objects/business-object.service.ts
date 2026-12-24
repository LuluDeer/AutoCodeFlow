import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { type EntityManager, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../../common/utils/pg-unique-violation.util";
import { normalizeAclScope } from "./acl-scope.util";
import {
  BUSINESS_OBJECT_TYPES,
  BusinessObjectListDto,
  BusinessObjectListQueryDto,
  BusinessObjectResponseDto,
  CreateBusinessObjectDto,
  UpdateBusinessObjectDto,
  toBusinessObjectDto,
} from "./dto/business-object.dto";
import type { BusinessObjectType } from "./entities/business-object.entity";
import { BusinessObject } from "./entities/business-object.entity";
import {
  normalizePageParams,
  normalizeRequiredText,
} from "./object-params.util";

const MAX_OBJECT_TYPE_LENGTH = 32;
const MAX_EXTERNAL_REF_LENGTH = 128;
const MAX_NAME_LENGTH = 256;

/** 该错误是否是命中指定唯一约束的 23505（约束名缺失时按 23505 兜底）。 */
function isDuplicateOn(err: unknown, constraint: string): boolean {
  if (!isUniqueViolation(err)) return false;
  const name = uniqueConstraintName(err);
  return name === null || name === constraint;
}

/**
 * 业务对象服务（P2-A）。
 *
 * - `(object_type, external_ref)` 全局唯一：预检查 + 23505 兜底都映射为
 *   409 `BUSINESS_OBJECT_ALREADY_EXISTS`；
 * - 更新走 `WHERE id AND version = :expected` 条件写，0 行回读当前行并抛
 *   409 `BUSINESS_OBJECT_VERSION_CONFLICT`（params 带 `currentVersion`）；
 * - `acl_scope` 只做形状校验与存储（P2 读面仍 ADMIN-only）。
 */
@Injectable()
export class BusinessObjectService {
  constructor(
    @InjectRepository(BusinessObject)
    private readonly objects: Repository<BusinessObject>,
  ) {}

  async create(
    dto: CreateBusinessObjectDto,
  ): Promise<BusinessObjectResponseDto> {
    const objectType = this.assertObjectType(dto.objectType);
    const externalRef = normalizeRequiredText(
      dto.externalRef,
      "externalRef",
      MAX_EXTERNAL_REF_LENGTH,
    );
    const name = normalizeRequiredText(dto.name, "name", MAX_NAME_LENGTH);
    const aclScope = normalizeAclScope(dto.aclScope);

    const existing = await this.objects.findOne({
      where: { objectType, externalRef },
    });
    if (existing) {
      throw new AppError(ErrorCode.BUSINESS_OBJECT_ALREADY_EXISTS, {
        objectType,
        externalRef,
      });
    }

    try {
      const saved = await this.objects.save(
        this.objects.create({
          objectType,
          externalRef,
          name,
          ownerUserId: dto.ownerUserId ?? null,
          aclScope,
          version: 1,
        }),
      );
      return toBusinessObjectDto(saved);
    } catch (err: unknown) {
      // 并发双新建：唯一索引是最终仲裁者。
      if (isDuplicateOn(err, "uq_business_object_type_ref")) {
        throw new AppError(ErrorCode.BUSINESS_OBJECT_ALREADY_EXISTS, {
          objectType,
          externalRef,
        });
      }
      throw err;
    }
  }

  async list(
    query: BusinessObjectListQueryDto,
  ): Promise<BusinessObjectListDto> {
    const { page, pageSize } = normalizePageParams(query.page, query.pageSize);
    const where: Record<string, unknown> = {};
    if (query.objectType) {
      where.objectType = this.assertObjectType(query.objectType);
    }
    if (query.externalRef !== undefined) {
      where.externalRef = query.externalRef.trim();
    }
    if (query.ownerUserId !== undefined) {
      where.ownerUserId = query.ownerUserId;
    }
    const [rows, total] = await this.objects.findAndCount({
      where,
      order: { updatedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map(toBusinessObjectDto),
      total,
      page,
      pageSize,
    };
  }

  async get(id: string): Promise<BusinessObjectResponseDto> {
    return toBusinessObjectDto(await this.getEntity(id));
  }

  /** 供工作项创建复用：按 id 取对象，不存在 → 404。 */
  async getEntity(
    id: string,
    manager?: EntityManager,
  ): Promise<BusinessObject> {
    const repo = manager?.getRepository(BusinessObject) ?? this.objects;
    const row = await repo.findOne({ where: { id } });
    if (!row) {
      throw new AppError(ErrorCode.BUSINESS_OBJECT_NOT_FOUND, {
        objectId: id,
      });
    }
    return row;
  }

  /**
   * 工作项创建时按 `(objectType, externalRef)` 取或建对象。
   *
   * 并发双建由唯一索引仲裁：23505 后回读胜者；仍读不到才把错误抛回。
   *
   * 传入 `manager` 时，查询与落库都走同一事务内的仓储（同事务创建工作项）；
   * 不传时行为与 HEAD 完全一致（全局仓储）。
   */
  async getOrCreate(
    objectType: BusinessObjectType,
    externalRef: string,
    manager?: EntityManager,
  ): Promise<BusinessObject> {
    const repo = manager?.getRepository(BusinessObject) ?? this.objects;
    const type = this.assertObjectType(objectType);
    const ref = normalizeRequiredText(
      externalRef,
      "externalRef",
      MAX_EXTERNAL_REF_LENGTH,
    );
    const existing = await repo.findOne({
      where: { objectType: type, externalRef: ref },
    });
    if (existing) return existing;

    try {
      return await repo.save(
        repo.create({
          objectType: type,
          externalRef: ref,
          name: ref,
          ownerUserId: null,
          aclScope: {},
          version: 1,
        }),
      );
    } catch (err: unknown) {
      if (isDuplicateOn(err, "uq_business_object_type_ref")) {
        const winner = await repo.findOne({
          where: { objectType: type, externalRef: ref },
        });
        if (winner) return winner;
      }
      throw err;
    }
  }

  /**
   * 乐观锁更新。`expectedVersion` 必填；成功 `version + 1`、`updatedAt = now()`。
   * 0 行时回读：行不存在 → 404，版本不一致 → 409（params.currentVersion）。
   */
  async update(
    id: string,
    dto: UpdateBusinessObjectDto,
  ): Promise<BusinessObjectResponseDto> {
    const expectedVersion = this.assertExpectedVersion(dto.expectedVersion);
    const patch: {
      name?: string;
      ownerUserId?: number | null;
      aclScope?: ReturnType<typeof normalizeAclScope>;
    } = {};
    if (dto.name !== undefined) {
      patch.name = normalizeRequiredText(dto.name, "name", MAX_NAME_LENGTH);
    }
    if (dto.ownerUserId !== undefined) {
      patch.ownerUserId = dto.ownerUserId;
    }
    if (dto.aclScope !== undefined) {
      patch.aclScope = normalizeAclScope(dto.aclScope);
    }

    const result = await this.objects
      .createQueryBuilder()
      .update(BusinessObject)
      .set({
        ...patch,
        // 表达式更新：version 在 DB 内自增，避免应用侧读-改-写丢并发。
        version: () => '"version" + 1',
        updatedAt: () => "now()",
      })
      .where(`"id" = :id AND "version" = :expectedVersion`, {
        id,
        expectedVersion,
      })
      .execute();

    if (!result.affected) {
      const current = await this.objects.findOne({ where: { id } });
      if (!current) {
        throw new AppError(ErrorCode.BUSINESS_OBJECT_NOT_FOUND, {
          objectId: id,
        });
      }
      throw new AppError(ErrorCode.BUSINESS_OBJECT_VERSION_CONFLICT, {
        objectId: id,
        currentVersion: current.version,
      });
    }
    return this.get(id);
  }

  private assertObjectType(value: unknown): BusinessObjectType {
    if (
      typeof value !== "string" ||
      value.length > MAX_OBJECT_TYPE_LENGTH ||
      !(BUSINESS_OBJECT_TYPES as readonly string[]).includes(value)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `objectType 必须是 ${BUSINESS_OBJECT_TYPES.join(" / ")} 之一`,
      });
    }
    return value as BusinessObjectType;
  }

  private assertExpectedVersion(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "expectedVersion 必须是 ≥1 的整数",
      });
    }
    return value;
  }
}
