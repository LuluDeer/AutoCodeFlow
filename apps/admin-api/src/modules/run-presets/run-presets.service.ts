import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { ILike, type FindOptionsWhere, Repository } from "typeorm";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { SopService } from "../sop/sop.service";
import { TaskTemplateService } from "../task-template/task-template.service";
import { ExecutorService } from "../executor/executor.service";
import { AuditService } from "../audit/audit.service";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import {
  RunPreset,
  type PresetTargetKind,
  type PresetVisibility,
} from "./entities/run-preset.entity";
import {
  buildTextSchemaFromPlaceholders,
  isPresetParamsFail,
  isPresetSchemaFail,
  renderConfigParams,
  scanTemplatePlaceholders,
  validatePresetParams,
  validatePresetSchema,
  type PresetParamSchema,
} from "./param-schema.util";
import { RunPresetsError } from "./run-presets.errors";
import type {
  AdhocRunDto,
  CreateRunPresetDto,
  ListRunPresetsQueryDto,
  UpdateRunPresetDto,
} from "./dto/run-preset.dto";

/** 运行结果视图。 */
export interface RunPresetRunResult {
  kind: "sop_assignment" | "task";
  id: string;
}

/** 预设列表行视图（对外面，字段与实体对齐）。 */
export interface RunPresetView {
  id: string;
  name: string;
  description: string | null;
  targetKind: PresetTargetKind;
  targetId: string;
  paramsSchema: PresetParamSchema[];
  values: Record<string, unknown>;
  visibility: PresetVisibility;
  ownerUserId: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * W4-3：运行预设服务。
 *
 * 权限口径：
 * - 读面：`team` 预设全员可读；`private` 仅属主本人；不存在与无权访问同形 404。
 * - 写面：改 / 删仅属主本人或 ADMIN；team 预设他人可读可跑，不可改删。
 * - 运行：可见预设即可触发；真实工单 / 任务由既有 SOP 指派 / 模板实例化公开服务落库。
 */
@Injectable()
export class RunPresetsService {
  private readonly logger = new Logger(RunPresetsService.name);

  constructor(
    @InjectRepository(RunPreset)
    private readonly presetRepo: Repository<RunPreset>,
    private readonly sopService: SopService,
    private readonly taskTemplateService: TaskTemplateService,
    private readonly executors: ExecutorService,
    // 审计旁路：standalone 单测 / 裁剪装配没有 AuditModule 时为 null；失败不阻断业务写。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 分页列出当前用户可见的预设（team 全部 + 本人 private）。 */
  async list(
    user: AuthUser,
    query: ListRunPresetsQueryDto,
  ): Promise<{
    items: RunPresetView[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);

    const conditions: FindOptionsWhere<RunPreset>[] = [
      { visibility: "team" },
      { ownerUserId: user.id },
    ];
    const where: FindOptionsWhere<RunPreset> = {
      ...(query.targetKind ? { targetKind: query.targetKind } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
    };
    if (query.keyword?.trim()) {
      where.name = ILike(`%${query.keyword.trim()}%`);
    }

    const [rows, total] = await this.presetRepo.findAndCount({
      where: conditions.map((c) => ({ ...c, ...where })),
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      items: rows.map(this.toView),
      total,
      page,
      pageSize,
    };
  }

  /** 读取可见预设；不存在 / 不可见统一 404，不泄露存在性。 */
  async getVisible(user: AuthUser, id: string): Promise<RunPreset> {
    const preset = await this.presetRepo.findOne({ where: { id } });
    if (!preset) {
      throw new RunPresetsError("RUN_PRESET_NOT_FOUND");
    }
    if (preset.visibility === "private" && preset.ownerUserId !== user.id) {
      throw new RunPresetsError("RUN_PRESET_NOT_FOUND");
    }
    return preset;
  }

  /** 详情视图（可见性同 `getVisible`）。 */
  async detail(user: AuthUser, id: string): Promise<RunPresetView> {
    const preset = await this.getVisible(user, id);
    return this.toView(preset);
  }

  /** 扫描目标占位符生成初始参数模式（一键带出表单）。 */
  async schemaTemplate(
    targetKind: PresetTargetKind,
    targetId: string,
  ): Promise<{
    targetKind: PresetTargetKind;
    targetId: string;
    targetName: string;
    paramsSchema: PresetParamSchema[];
  }> {
    if (targetKind === "sop") {
      const sop = await this.sopService.getSop(targetId);
      const names = scanTemplatePlaceholders(sop.bodyMarkdown ?? "");
      return {
        targetKind,
        targetId,
        targetName: sop.title,
        paramsSchema: buildTextSchemaFromPlaceholders(names),
      };
    }
    const tpl = await this.taskTemplateService.findOne(targetId);
    const names = this.scanConfigPlaceholders(tpl.config);
    return {
      targetKind,
      targetId,
      targetName: tpl.name,
      paramsSchema: buildTextSchemaFromPlaceholders(names),
    };
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  async create(
    user: AuthUser,
    dto: CreateRunPresetDto,
  ): Promise<RunPresetView> {
    await this.assertTargetVisible(dto.targetKind, dto.targetId);
    const schema = this.validateSchemaOrThrow(dto.paramsSchema);
    const values = this.validateValuesOrThrow(schema, dto.values);

    const preset = this.presetRepo.create({
      name: dto.name.trim(),
      description: dto.description?.trim() || null,
      targetKind: dto.targetKind,
      targetId: dto.targetId,
      paramsSchema: schema,
      values,
      visibility: dto.visibility ?? "private",
      ownerUserId: user.id,
      createdBy: `user:${user.id}`,
    });
    // adr-026-exempt: 新建实体首次落库 INSERT（新主键，不覆盖既有行状态）。
    const saved = await this.presetRepo.save(preset);
    await this.recordAudit("run_preset.create", saved.id, {
      targetKind: saved.targetKind,
      targetId: saved.targetId,
      visibility: saved.visibility,
    });
    return this.toView(saved);
  }

  async update(
    user: AuthUser,
    id: string,
    dto: UpdateRunPresetDto,
  ): Promise<RunPresetView> {
    const preset = await this.getVisible(user, id);
    this.assertOwnerOrAdmin(user, preset);

    let schema = preset.paramsSchema;
    let values = preset.values;
    if (dto.paramsSchema !== undefined) {
      schema = this.validateSchemaOrThrow(dto.paramsSchema);
    }
    if (dto.values !== undefined) {
      values = this.validateValuesOrThrow(schema, dto.values);
    }

    const patch: Partial<RunPreset> = {
      name: dto.name?.trim() ?? preset.name,
      description: dto.description?.trim() || null,
      paramsSchema: schema,
      values,
      visibility: dto.visibility ?? preset.visibility,
    };
    // 条件谓词带 ownerUserId：改预设配置字段按主键 + 属主校验后覆盖更新，非状态机迁移。
    await this.presetRepo.update(
      { id, ownerUserId: user.id },
      {
        name: patch.name,
        description: patch.description,
        paramsSchema: patch.paramsSchema,
        values: patch.values,
        visibility: patch.visibility,
      },
    );
    const updated = await this.presetRepo.findOne({ where: { id } });
    await this.recordAudit("run_preset.update", id, {
      fields: Object.keys(dto ?? {}),
    });
    return this.toView(updated ?? preset);
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const preset = await this.getVisible(user, id);
    this.assertOwnerOrAdmin(user, preset);
    // 条件谓词带 ownerUserId：删除仅命中属主本人行；ADMIN 路径已在上方校验放行。
    await this.presetRepo.delete({ id, ownerUserId: user.id });
    await this.recordAudit("run_preset.delete", id, {
      targetKind: preset.targetKind,
      targetId: preset.targetId,
    });
  }

  // ── 运行 ──────────────────────────────────────────────────────────────

  /** 用已保存预设触发一次真实工单 / 任务。 */
  async runById(
    user: AuthUser,
    id: string,
    runDto: {
      values?: Record<string, unknown>;
      executorId?: string;
      executorAddress?: string;
      name?: string;
    },
  ): Promise<RunPresetRunResult> {
    const preset = await this.getVisible(user, id);
    const merged: Record<string, unknown> = {
      ...(preset.values ?? {}),
      ...(runDto.values ?? {}),
    };
    const schema = preset.paramsSchema;
    const normalized = this.validateValuesOrThrow(schema, merged);
    const result = await this.dispatch(
      user,
      preset.targetKind,
      preset.targetId,
      normalized,
      {
        executorId: runDto.executorId,
        executorAddress: runDto.executorAddress,
        name: runDto.name ?? preset.name,
      },
    );
    await this.recordAudit("run_preset.run", preset.id, {
      targetKind: preset.targetKind,
      targetId: preset.targetId,
      resultKind: result.kind,
      resultId: result.id,
    });
    return result;
  }

  /** 未保存预设的一次性触发（临时 schema + values，不落库预设行）。 */
  async runAdhoc(
    user: AuthUser,
    dto: AdhocRunDto,
  ): Promise<RunPresetRunResult> {
    await this.assertTargetVisible(dto.targetKind, dto.targetId);
    const schema = this.validateSchemaOrThrow(dto.paramsSchema);
    const normalized = this.validateValuesOrThrow(schema, dto.values ?? {});
    const result = await this.dispatch(
      user,
      dto.targetKind,
      dto.targetId,
      normalized,
      {
        executorId: dto.executorId,
        executorAddress: dto.executorAddress,
        name: dto.name,
      },
    );
    await this.recordAudit("run_preset.run_adhoc", "-", {
      targetKind: dto.targetKind,
      targetId: dto.targetId,
      resultKind: result.kind,
      resultId: result.id,
    });
    return result;
  }

  // ── 内部谓词与校验 ────────────────────────────────────────────────────

  /** 属主或 ADMIN 校验；越权 403。 */
  private assertOwnerOrAdmin(user: AuthUser, preset: RunPreset): void {
    if (preset.ownerUserId === user.id) {
      recordOwnershipAssertion("run-preset", "write");
      return;
    }
    if (user.role === UserRole.ADMIN) {
      recordOwnershipAssertion("run-preset", "write");
      return;
    }
    throw new RunPresetsError("RUN_PRESET_FORBIDDEN");
  }

  /** 目标存在且当前用户可见（SOP / 模板均为登录后全局可见，缺失抛 404）。 */
  private async assertTargetVisible(
    targetKind: PresetTargetKind,
    targetId: string,
  ): Promise<void> {
    if (targetKind === "sop") {
      await this.sopService.getSop(targetId);
      return;
    }
    await this.taskTemplateService.findOne(targetId);
  }

  private validateSchemaOrThrow(raw: unknown): PresetParamSchema[] {
    const result = validatePresetSchema(raw);
    if (isPresetSchemaFail(result)) {
      throw new RunPresetsError("RUN_PRESET_SCHEMA_INVALID", {
        detail: this.flattenFieldErrors(result.fieldErrors),
      });
    }
    return raw as PresetParamSchema[];
  }

  private validateValuesOrThrow(
    schema: PresetParamSchema[],
    values: unknown,
  ): Record<string, unknown> {
    const result = validatePresetParams(schema, values);
    if (isPresetParamsFail(result)) {
      throw new RunPresetsError("RUN_PRESET_INVALID_PARAMS", {
        detail: this.flattenFieldErrors(result.fieldErrors),
        fieldErrors: result.fieldErrors,
      });
    }
    return result.values;
  }

  private flattenFieldErrors(fieldErrors: Record<string, string>): string {
    return Object.entries(fieldErrors)
      .map(([key, msg]) => `${key}: ${msg}`)
      .join("；");
  }

  private scanConfigPlaceholders(config: Record<string, unknown>): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    const walk = (node: unknown): void => {
      if (typeof node === "string") {
        for (const name of scanTemplatePlaceholders(node)) {
          if (!seen.has(name)) {
            seen.add(name);
            names.push(name);
          }
        }
      } else if (Array.isArray(node)) {
        node.forEach(walk);
      } else if (node && typeof node === "object") {
        Object.values(node as Record<string, unknown>).forEach(walk);
      }
    };
    walk(config);
    return names;
  }

  /** 真实派发：SOP 走既有指派公开服务；任务模板走既有实例化公开服务。 */
  private async dispatch(
    user: AuthUser,
    targetKind: PresetTargetKind,
    targetId: string,
    values: Record<string, unknown>,
    opts: { executorId?: string; executorAddress?: string; name?: string },
  ): Promise<RunPresetRunResult> {
    if (targetKind === "sop") {
      const sop = await this.sopService.getSop(targetId);
      let executorId = opts.executorId;
      if (!executorId && opts.executorAddress) {
        const exec = await this.executors.findByAddress(opts.executorAddress);
        if (!exec) {
          throw new RunPresetsError("RUN_PRESET_RUN_REJECTED", {
            detail: "目标执行器不存在",
          });
        }
        executorId = exec.id;
      }
      if (!executorId) {
        throw new RunPresetsError("RUN_PRESET_RUN_REJECTED", {
          detail: "缺少指派目标执行器",
        });
      }
      const hasParams = Object.keys(values).length > 0;
      const assignment = await this.sopService.assign({
        sopId: sop.id,
        executorId,
        assignedBy: `user:${user.id}`,
        ...(hasParams ? { params: values } : {}),
        audit: {
          userId: user.id,
          username: user.username,
          ip: null,
        },
      });
      return { kind: "sop_assignment", id: assignment.id };
    }

    const tpl = await this.taskTemplateService.findOne(targetId);
    const renderedConfig = renderConfigParams(tpl.config, values) as Record<
      string,
      unknown
    >;
    const overlay: Record<string, unknown> = { ...renderedConfig };
    if (opts.name) overlay.name = opts.name;
    else if (!("name" in overlay)) overlay.name = tpl.name;
    const task = await this.taskTemplateService.instantiate(targetId, overlay, {
      id: user.id,
    });
    return { kind: "task", id: task.id };
  }

  private async recordAudit(
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "run_preset",
        resourceId,
        detail,
      });
    } catch (err) {
      // 审计旁路 fail-open：留痕失败不回滚业务写。
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(preset: RunPreset): RunPresetView {
    return {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      targetKind: preset.targetKind,
      targetId: preset.targetId,
      paramsSchema: preset.paramsSchema,
      values: preset.values,
      visibility: preset.visibility,
      ownerUserId: preset.ownerUserId,
      createdAt: preset.createdAt.toISOString(),
      updatedAt: preset.updatedAt.toISOString(),
    };
  }
}
