import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeLogText } from "../../../common/utils/execution-summary.util";
import {
  ListNotificationTemplatesQueryDto,
  NotificationEventCatalogItemDto,
  NotificationTemplateListResponseDto,
  NotificationTemplateViewDto,
  PreviewNotificationTemplateDto,
  PreviewNotificationTemplateResponseDto,
  ResetNotificationTemplateResponseDto,
  UpsertNotificationTemplateDto,
} from "./dto/notification-template.dto";
import {
  DEFAULT_NOTIFICATION_TEMPLATES,
  getAllowedVariablesForEvent,
  getBuiltinDefaultTemplate,
  getDefaultSampleVariables,
  listEventCatalog,
} from "./notification-template.defaults";
import { NotificationTemplate } from "./notification-template.entity";
import { NotificationTemplateRenderer } from "./notification-template.renderer";
import {
  BuiltinNotificationTemplate,
  CORE_NOTIFICATION_EVENT_TYPES,
  EVENT_TYPE_PATTERN,
  isNotificationTemplateChannel,
  isNotificationTemplateFormat,
  NOTIFICATION_TEMPLATE_CHANNELS,
  NOTIFICATION_TEMPLATE_FORMATS,
  NotificationTemplateChannel,
  NotificationTemplateFormat,
  NotificationTemplateVariableValue,
  RenderedEventNotification,
  RenderForEventOptions,
  TEMPLATE_BODY_MAX_CHARS,
  TEMPLATE_NAME_MAX_CHARS,
  TEMPLATE_TITLE_MAX_CHARS,
} from "./notification-template.types";

const MAX_SAMPLE_VARIABLE_KEYS = 100;
const CHANNEL_ORDER = new Map<string, number>(
  NOTIFICATION_TEMPLATE_CHANNELS.map((ch, idx) => [ch, idx]),
);
const CORE_EVENT_ORDER = new Map<string, number>(
  CORE_NOTIFICATION_EVENT_TYPES.map((evt, idx) => [evt, idx]),
);

@Injectable()
export class NotificationTemplatesService {
  private readonly logger = new Logger(NotificationTemplatesService.name);

  constructor(
    @InjectRepository(NotificationTemplate)
    private readonly repo: Repository<NotificationTemplate>,
  ) {}

  /**
   * 列出已定制模板与内置默认模板的合并视图，并附带 7 大核心事件变量目录（`eventCatalog`）。
   */
  async listTemplates(
    query?: ListNotificationTemplatesQueryDto,
  ): Promise<NotificationTemplateListResponseDto> {
    const filterEvent = query?.eventType?.trim() || undefined;
    const filterChannel = query?.channel;

    const customRows = await this.repo.find({
      order: { eventType: "ASC", channel: "ASC" },
    });

    const rowMap = new Map<string, NotificationTemplate>();
    for (const row of customRows) {
      rowMap.set(this.templateKey(row.eventType, row.channel), row);
    }

    const merged: NotificationTemplateViewDto[] = [];
    const consumedKeys = new Set<string>();

    // 1. 先按规范顺序合并 7 大核心事件（channel='all' 位置由定制覆盖或回落内置默认）
    for (const eventType of CORE_NOTIFICATION_EVENT_TYPES) {
      const builtin = DEFAULT_NOTIFICATION_TEMPLATES[eventType];
      const allKey = this.templateKey(eventType, "all");
      const customAll = rowMap.get(allKey);
      if (customAll) {
        merged.push(this.entityToView(customAll, builtin));
        consumedKeys.add(allKey);
      } else {
        merged.push(this.builtinToView(builtin));
      }
    }

    // 2. 追加各具体渠道定制模板，以及扩展事件类型的定制模板
    for (const row of customRows) {
      const key = this.templateKey(row.eventType, row.channel);
      if (consumedKeys.has(key)) continue;
      const builtin = getBuiltinDefaultTemplate(row.eventType);
      merged.push(this.entityToView(row, builtin));
      consumedKeys.add(key);
    }

    merged.sort((a, b) => this.compareTemplateViews(a, b));

    const items = merged.filter((item) => {
      if (filterEvent && item.eventType !== filterEvent) return false;
      if (filterChannel && item.channel !== filterChannel) return false;
      return true;
    });

    return {
      items,
      channels: [...NOTIFICATION_TEMPLATE_CHANNELS],
      formats: [...NOTIFICATION_TEMPLATE_FORMATS],
      eventCatalog: this.buildEventCatalogDtos(),
    };
  }

  /**
   * 幂等 Upsert 指定 `(eventType, channel)` 模板，并支持独立启停某渠道模板。
   */
  async upsertTemplate(
    rawEventType: string,
    rawChannel: string,
    dto: UpsertNotificationTemplateDto,
    actor?: AuthUser | null,
  ): Promise<NotificationTemplateViewDto> {
    const eventType = this.assertValidEventType(rawEventType);
    const channel = this.assertValidChannel(rawChannel);
    const builtin = getBuiltinDefaultTemplate(eventType);

    const existing = await this.repo.findOne({
      where: { eventType, channel },
    });

    const resolvedName = (
      dto.name?.trim() ||
      existing?.name ||
      builtin?.name ||
      `${eventType} (${channel})`
    ).slice(0, TEMPLATE_NAME_MAX_CHARS);

    const resolvedTitle =
      dto.titleTemplate !== undefined
        ? dto.titleTemplate
        : (existing?.titleTemplate ?? builtin?.titleTemplate);
    const resolvedBody =
      dto.bodyTemplate !== undefined
        ? dto.bodyTemplate
        : (existing?.bodyTemplate ?? builtin?.bodyTemplate);

    if (!resolvedTitle || !resolvedTitle.trim()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "titleTemplate is required",
      });
    }
    if (!resolvedBody || !resolvedBody.trim()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "bodyTemplate is required",
      });
    }
    if (resolvedTitle.length > TEMPLATE_TITLE_MAX_CHARS) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `titleTemplate exceeds ${TEMPLATE_TITLE_MAX_CHARS} characters`,
      });
    }
    if (resolvedBody.length > TEMPLATE_BODY_MAX_CHARS) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `bodyTemplate exceeds ${TEMPLATE_BODY_MAX_CHARS} characters`,
      });
    }

    const resolvedFormat = this.assertValidFormat(
      dto.format ?? existing?.format ?? builtin?.format ?? "markdown",
    );
    const resolvedEnabled =
      dto.enabled !== undefined ? dto.enabled : (existing?.enabled ?? true);
    const updatedBy = this.resolveActorId(actor);

    const saved = await this.persistUpsert(existing, {
      eventType,
      channel,
      name: resolvedName,
      titleTemplate: resolvedTitle,
      bodyTemplate: resolvedBody,
      format: resolvedFormat,
      enabled: resolvedEnabled,
      isDefault: false,
      updatedBy,
    });

    return this.entityToView(saved, builtin);
  }

  /**
   * 删除 `(eventType, channel)` 的定制模板，使其恢复回落到 `'all'` 或内置默认模板（幂等）。
   */
  async resetTemplate(
    rawEventType: string,
    rawChannel: string,
  ): Promise<ResetNotificationTemplateResponseDto> {
    const eventType = this.assertValidEventType(rawEventType);
    const channel = this.assertValidChannel(rawChannel);

    const result = await this.repo.delete({ eventType, channel });
    const deleted = (result.affected ?? 0) > 0;

    const fallbackTemplate = await this.resolveFallbackView(eventType, channel);

    return {
      deleted,
      eventType,
      channel,
      fallbackTemplate,
    };
  }

  /**
   * 无需保存即可实时预览模板渲染效果，并检测缺失变量与未定义变量。
   */
  previewTemplate(
    dto: PreviewNotificationTemplateDto,
  ): PreviewNotificationTemplateResponseDto {
    const eventType = this.assertValidEventType(dto.eventType);
    const channel = this.assertValidChannel(dto.channel ?? "all");
    const format = this.assertValidFormat(dto.format ?? "markdown");

    const sampleVariables = this.normalizeSampleVariables(
      eventType,
      dto.sampleVariables,
      dto.useDefaultSampleVariables ?? false,
    );
    const allowedVariables = getAllowedVariablesForEvent(eventType);

    const rendered = NotificationTemplateRenderer.render({
      titleTemplate: dto.titleTemplate,
      bodyTemplate: dto.bodyTemplate,
      format,
      variables: sampleVariables,
      allowedVariables,
    });

    return {
      eventType,
      channel,
      format,
      title: rendered.title,
      body: rendered.body,
      missingVariables: rendered.missingVariables,
      unknownVariables: rendered.unknownVariables,
      referencedVariables: rendered.referencedVariables,
      valid:
        rendered.missingVariables.length === 0 &&
        rendered.unknownVariables.length === 0,
    };
  }

  /**
   * 运行时渲染入口（供通知发送链消费）：
   * 优先级：已启用的渠道定制模板 `(eventType, channel)` → 已启用的事件全局模板 `(eventType, 'all')` → 内置默认模板 → `null`。
   *
   * DB 查询异常时 fail-open 回落内置默认模板，绝不阻断告警发送主链。
   */
  async renderForEvent(
    eventType: string,
    rawChannel: string,
    vars: Record<string, NotificationTemplateVariableValue>,
    options?: RenderForEventOptions,
  ): Promise<RenderedEventNotification | null> {
    const normalizedEvent = eventType.trim();
    if (!normalizedEvent) return null;

    const normalizedChannel = this.normalizeRuntimeChannel(rawChannel);
    const allowedVariables = getAllowedVariablesForEvent(normalizedEvent);

    const customMatch = await this.findActiveCustomTemplate(
      normalizedEvent,
      normalizedChannel,
    );

    if (customMatch) {
      const rendered = NotificationTemplateRenderer.render({
        titleTemplate: customMatch.titleTemplate,
        bodyTemplate: customMatch.bodyTemplate,
        format: customMatch.format,
        variables: vars ?? {},
        allowedVariables,
      });

      return {
        eventType: normalizedEvent,
        channel: normalizedChannel,
        matchedChannel: customMatch.channel,
        templateId: customMatch.id,
        templateName: customMatch.name,
        source: "custom",
        format: customMatch.format,
        title: rendered.title,
        body: rendered.body,
        missingVariables: rendered.missingVariables,
        unknownVariables: rendered.unknownVariables,
      };
    }

    const builtin = getBuiltinDefaultTemplate(normalizedEvent);
    if (!builtin) return null;

    const isEn = options?.locale === "en";
    const titleTemplate = isEn
      ? builtin.titleTemplateEn
      : builtin.titleTemplate;
    const bodyTemplate = isEn ? builtin.bodyTemplateEn : builtin.bodyTemplate;
    const templateName = isEn ? builtin.nameEn : builtin.name;

    const rendered = NotificationTemplateRenderer.render({
      titleTemplate,
      bodyTemplate,
      format: builtin.format,
      variables: vars ?? {},
      allowedVariables,
    });

    return {
      eventType: normalizedEvent,
      channel: normalizedChannel,
      matchedChannel: "all",
      templateId: null,
      templateName,
      source: "builtin",
      format: builtin.format,
      title: rendered.title,
      body: rendered.body,
      missingVariables: rendered.missingVariables,
      unknownVariables: rendered.unknownVariables,
    };
  }

  private async findActiveCustomTemplate(
    eventType: string,
    channel: NotificationTemplateChannel,
  ): Promise<NotificationTemplate | null> {
    try {
      const where =
        channel === "all"
          ? [{ eventType, channel: "all" as const, enabled: true }]
          : [
              { eventType, channel, enabled: true },
              { eventType, channel: "all" as const, enabled: true },
            ];
      const candidates = await this.repo.find({ where });
      if (channel !== "all") {
        const channelMatch = candidates.find((row) => row.channel === channel);
        if (channelMatch) return channelMatch;
      }
      return candidates.find((row) => row.channel === "all") ?? null;
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to load custom notification template for ${sanitizeLogText(eventType)}/${channel}, falling back to built-in default: ${
          err instanceof Error ? sanitizeLogText(err.message) : "unknown error"
        }`,
      );
      return null;
    }
  }

  private async persistUpsert(
    existing: NotificationTemplate | null,
    payload: {
      eventType: string;
      channel: NotificationTemplateChannel;
      name: string;
      titleTemplate: string;
      bodyTemplate: string;
      format: NotificationTemplateFormat;
      enabled: boolean;
      isDefault: boolean;
      updatedBy: string | null;
    },
  ): Promise<NotificationTemplate> {
    if (existing) {
      Object.assign(existing, payload);
      return this.repo.save(existing);
    }

    const created = this.repo.create(payload);
    try {
      return await this.repo.save(created);
    } catch (err: unknown) {
      // 并发首次 PUT 同一 (eventType, channel) 时命中 PG 23505，重查并更新保证幂等
      if (this.isUniqueViolation(err)) {
        const raced = await this.repo.findOne({
          where: { eventType: payload.eventType, channel: payload.channel },
        });
        if (raced) {
          Object.assign(raced, payload);
          return this.repo.save(raced);
        }
      }
      throw err;
    }
  }

  private async resolveFallbackView(
    eventType: string,
    deletedChannel: NotificationTemplateChannel,
  ): Promise<NotificationTemplateViewDto | null> {
    const builtin = getBuiltinDefaultTemplate(eventType);

    if (deletedChannel !== "all") {
      const customAll = await this.repo.findOne({
        where: { eventType, channel: "all", enabled: true },
      });
      if (customAll) {
        return this.entityToView(customAll, builtin);
      }
    }

    return builtin ? this.builtinToView(builtin) : null;
  }

  private normalizeSampleVariables(
    eventType: string,
    raw?: Record<string, string | number | boolean | null>,
    useDefaults = false,
  ): Record<string, NotificationTemplateVariableValue> {
    const result: Record<string, NotificationTemplateVariableValue> =
      useDefaults ? { ...getDefaultSampleVariables(eventType) } : {};

    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return result;
    }

    const entries = Object.entries(raw);
    if (entries.length > MAX_SAMPLE_VARIABLE_KEYS) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `sampleVariables cannot exceed ${MAX_SAMPLE_VARIABLE_KEYS} keys`,
      });
    }

    for (const [key, value] of entries) {
      if (
        value !== null &&
        value !== undefined &&
        typeof value !== "string" &&
        typeof value !== "number" &&
        typeof value !== "boolean"
      ) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `sampleVariables.${key} must be a string, number, boolean, or null`,
        });
      }
      result[key] = value;
    }
    return result;
  }

  private assertValidEventType(raw: string): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!EVENT_TYPE_PATTERN.test(trimmed)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `Invalid eventType: expected lowercase pattern [a-z][a-z0-9._-]{1,79}`,
      });
    }
    return trimmed;
  }

  private assertValidChannel(raw: string): NotificationTemplateChannel {
    const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!isNotificationTemplateChannel(normalized)) {
      throw new AppError(ErrorCode.NOTIFICATION_SILENCE_CHANNEL_TYPE_INVALID, {
        channelType: String(raw),
      });
    }
    return normalized;
  }

  private assertValidFormat(raw: string): NotificationTemplateFormat {
    const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!isNotificationTemplateFormat(normalized)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `Invalid format: expected one of ${NOTIFICATION_TEMPLATE_FORMATS.join(", ")}`,
      });
    }
    return normalized;
  }

  private normalizeRuntimeChannel(raw: string): NotificationTemplateChannel {
    const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    return isNotificationTemplateChannel(normalized) ? normalized : "all";
  }

  private resolveActorId(actor?: AuthUser | null): string | null {
    if (!actor) return null;
    if (typeof actor.username === "string" && actor.username.trim()) {
      return actor.username.trim().slice(0, 64);
    }
    if (actor.id !== undefined && actor.id !== null) {
      return String(actor.id).slice(0, 64);
    }
    return null;
  }

  private templateKey(eventType: string, channel: string): string {
    return `${eventType}::${channel}`;
  }

  private isUniqueViolation(err: unknown): boolean {
    const code =
      (err as { code?: string; driverError?: { code?: string } } | null)
        ?.code ??
      (err as { driverError?: { code?: string } } | null)?.driverError?.code;
    return code === "23505";
  }

  private entityToView(
    row: NotificationTemplate,
    builtin?: BuiltinNotificationTemplate,
  ): NotificationTemplateViewDto {
    return {
      id: row.id,
      eventType: row.eventType,
      channel: row.channel,
      name: row.name,
      titleTemplate: row.titleTemplate,
      bodyTemplate: row.bodyTemplate,
      format: row.format,
      enabled: row.enabled,
      isDefault: row.isDefault,
      source: "custom",
      hasBuiltinDefault: builtin !== undefined,
      titleTemplateEn: builtin?.titleTemplateEn ?? null,
      bodyTemplateEn: builtin?.bodyTemplateEn ?? null,
      updatedBy: row.updatedBy ?? null,
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt.toISOString()
          : (row.createdAt ?? null),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt.toISOString()
          : (row.updatedAt ?? null),
    };
  }

  private builtinToView(
    builtin: BuiltinNotificationTemplate,
  ): NotificationTemplateViewDto {
    return {
      id: null,
      eventType: builtin.eventType,
      channel: builtin.channel,
      name: builtin.name,
      titleTemplate: builtin.titleTemplate,
      bodyTemplate: builtin.bodyTemplate,
      format: builtin.format,
      enabled: true,
      isDefault: true,
      source: "builtin",
      hasBuiltinDefault: true,
      titleTemplateEn: builtin.titleTemplateEn,
      bodyTemplateEn: builtin.bodyTemplateEn,
      updatedBy: null,
      createdAt: null,
      updatedAt: null,
    };
  }

  private compareTemplateViews(
    a: NotificationTemplateViewDto,
    b: NotificationTemplateViewDto,
  ): number {
    const eventRankA = CORE_EVENT_ORDER.get(a.eventType) ?? 999;
    const eventRankB = CORE_EVENT_ORDER.get(b.eventType) ?? 999;
    if (eventRankA !== eventRankB) return eventRankA - eventRankB;
    if (a.eventType !== b.eventType) {
      return a.eventType.localeCompare(b.eventType);
    }
    const channelRankA = CHANNEL_ORDER.get(a.channel) ?? 999;
    const channelRankB = CHANNEL_ORDER.get(b.channel) ?? 999;
    return channelRankA - channelRankB;
  }

  private buildEventCatalogDtos(): NotificationEventCatalogItemDto[] {
    return listEventCatalog().map((entry) => ({
      eventType: entry.eventType,
      label: entry.label,
      labelEn: entry.labelEn,
      description: entry.description,
      descriptionEn: entry.descriptionEn,
      defaultFormat: entry.defaultFormat,
      variables: entry.variables.map((v) => ({ ...v })),
    }));
  }
}
