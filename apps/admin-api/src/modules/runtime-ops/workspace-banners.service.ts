import { Injectable, Logger, Optional } from "@nestjs/common";
import * as crypto from "node:crypto";
import { SystemConfigService } from "../config/config.service";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  BANNER_ACTION_LABEL_MAX_LENGTH,
  BANNER_ACTION_URL_MAX_LENGTH,
  BANNER_AUDIENCES,
  BANNER_MESSAGE_MAX_LENGTH,
  BANNER_SEVERITIES,
  BANNER_TITLE_MAX_LENGTH,
  WORKSPACE_BANNERS_CONFIG_KEY,
  WORKSPACE_BANNERS_MAX_COUNT,
  type BannerAudience,
  type BannerSeverity,
  type BannerStatus,
  type RuntimeOpsActorContext,
  type WorkspaceBanner,
  type WorkspaceBannerView,
} from "./runtime-ops.types";
import type {
  CreateWorkspaceBannerDto,
  UpdateWorkspaceBannerDto,
} from "./dto/runtime-ops.dto";

const SCRIPT_OR_STYLE_BLOCK_RE =
  /<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi;
const RAW_HTML_TAG_RE = /<\/?[a-zA-Z][^<>]{0,512}>/g;
const MAX_HTML_STRIP_PASSES = 8;
const UNSAFE_SCHEME_PREFIX_RE = /^\s*(?:javascript|vbscript|data)\s*:/i;

const CTRL_CHARS_WITH_NEWLINE_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

const CTRL_CHARS_SINGLE_LINE_RE = /[\x00-\x1F\x7F]/g;

/**
 * 线性 O(n) 扫描并剥离 Markdown 中携带 `javascript:` / `vbscript:` / `data:` 协议的链接，
 * 支持 URL 内嵌括号（例如 `javascript:alert(1)`），保留可见锚文本，无正则回溯风险。
 */
function stripUnsafeMarkdownLinks(input: string): string {
  let out = "";
  let i = 0;
  const len = input.length;

  while (i < len) {
    if (input[i] !== "[") {
      out += input[i];
      i += 1;
      continue;
    }

    const closeBracket = input.indexOf("]", i + 1);
    if (
      closeBracket === -1 ||
      closeBracket + 1 >= len ||
      input[closeBracket + 1] !== "("
    ) {
      out += input[i];
      i += 1;
      continue;
    }

    // 匹配括号平衡的链接目标 `(...)`
    let depth = 0;
    let cursor = closeBracket + 1;
    let closeParen = -1;
    while (cursor < len) {
      const ch = input[cursor];
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          closeParen = cursor;
          break;
        }
      }
      cursor += 1;
    }

    if (closeParen === -1) {
      out += input[i];
      i += 1;
      continue;
    }

    const label = input.slice(i + 1, closeBracket);
    const target = input.slice(closeBracket + 2, closeParen);
    if (UNSAFE_SCHEME_PREFIX_RE.test(target)) {
      out += label;
    } else {
      out += input.slice(i, closeParen + 1);
    }
    i = closeParen + 1;
  }

  return out;
}

const SEVERITY_PRIORITY: Record<BannerSeverity, number> = {
  danger: 0,
  warning: 1,
  info: 2,
};

const STATUS_PRIORITY: Record<BannerStatus, number> = {
  active: 0,
  scheduled: 1,
  disabled: 2,
  expired: 3,
};

const BANNER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * 净化公告标题与安全 Markdown 正文：
 * - 剔除 `<script>/<style>/<iframe>` 等危险块及所有原始 HTML 标签；
 * - 将 Markdown 中的 `javascript:` / `vbscript:` / `data:` 危险链接退化为纯文本；
 * - 去除不可见 ASCII 控制字符并截断到字段上限。
 */
export function sanitizeBannerText(
  raw: string,
  options: { allowNewlines: boolean; maxLength: number },
): string {
  let stripped = String(raw ?? "").replace(/\r\n?/g, "\n");
  for (let pass = 0; pass < MAX_HTML_STRIP_PASSES; pass += 1) {
    const next = stripped
      .replace(SCRIPT_OR_STYLE_BLOCK_RE, "")
      .replace(RAW_HTML_TAG_RE, "");
    if (next === stripped) break;
    stripped = next;
  }

  let cleaned = stripUnsafeMarkdownLinks(stripped)
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  if (options.allowNewlines) {
    cleaned = cleaned.replace(CTRL_CHARS_WITH_NEWLINE_RE, "");
  } else {
    cleaned = cleaned
      .replace(/\n+/g, " ")
      .replace(CTRL_CHARS_SINGLE_LINE_RE, "");
  }

  return cleaned.trim().slice(0, options.maxLength);
}

/**
 * 校验并归一化操作按钮 URL：仅允许站内单斜杠相对路径或 `http:`/`https:` 链接。
 */
export function normalizeBannerActionUrl(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (trimmed.length > BANNER_ACTION_URL_MAX_LENGTH) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `操作链接长度不能超过 ${BANNER_ACTION_URL_MAX_LENGTH} 字符`,
    });
  }
  if (CTRL_CHARS_SINGLE_LINE_RE.test(trimmed) || /\s/.test(trimmed)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "操作链接不得包含空白或控制字符",
    });
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "操作链接不支持协议相对路径（//）",
      });
    }
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "操作链接仅支持 http://、https:// 或站内相对路径",
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "操作链接协议仅支持 http:// 或 https://",
    });
  }
  return parsed.toString();
}

export function normalizeBannerTimestamp(
  raw: string | null | undefined,
  fieldLabel: string,
): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${fieldLabel}不是合法的 ISO-8601 时间`,
    });
  }
  return parsed.toISOString();
}

export function computeBannerStatus(
  banner: Pick<WorkspaceBanner, "enabled" | "startsAt" | "endsAt">,
  nowMs: number,
): BannerStatus {
  if (!banner.enabled) return "disabled";
  if (banner.startsAt !== null) {
    const startMs = Date.parse(banner.startsAt);
    if (Number.isFinite(startMs) && nowMs < startMs) {
      return "scheduled";
    }
  }
  if (banner.endsAt !== null) {
    const endMs = Date.parse(banner.endsAt);
    if (Number.isFinite(endMs) && nowMs > endMs) {
      return "expired";
    }
  }
  return "active";
}

export function bannerMatchesRole(
  audience: BannerAudience,
  role: UserRole,
): boolean {
  if (audience === "all") return true;
  if (audience === "admin") return role === UserRole.ADMIN;
  if (audience === "user") return role === UserRole.USER;
  return false;
}

function isValidSeverity(v: unknown): v is BannerSeverity {
  return (
    typeof v === "string" &&
    (BANNER_SEVERITIES as readonly string[]).includes(v)
  );
}

function isValidAudience(v: unknown): v is BannerAudience {
  return (
    typeof v === "string" && (BANNER_AUDIENCES as readonly string[]).includes(v)
  );
}

/**
 * 工作区定时广播公告服务。
 *
 * 持久化在 `system_configs` 表的 `runtimeOps.workspaceBanners` 键中（零迁移），
 * 写路径使用 `SystemConfigService.withAdvisoryLock` 避免并发覆盖，所有增删改均写入审计日志。
 */
@Injectable()
export class WorkspaceBannersService {
  private readonly logger = new Logger(WorkspaceBannersService.name);
  private readonly clock: () => Date;

  constructor(
    private readonly systemConfig: SystemConfigService,
    @Optional() private readonly audit?: AuditService | null,
    @Optional() clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /**
   * 获取对指定角色当前生效的广播公告（`enabled=true` 且 `startsAt <= now <= endsAt`）。
   * 按严重度（danger > warning > info）和最近更新时间倒序排列。
   */
  async listActiveForRole(
    role: UserRole,
    now: Date = this.clock(),
  ): Promise<WorkspaceBannerView[]> {
    const banners = await this.readStoredBanners();
    const nowMs = now.getTime();
    return banners
      .filter((b) => bannerMatchesRole(b.audience, role))
      .map((b) => this.toView(b, nowMs))
      .filter((b) => b.status === "active")
      .sort((a, b) => {
        const sevDiff =
          SEVERITY_PRIORITY[a.severity] - SEVERITY_PRIORITY[b.severity];
        if (sevDiff !== 0) return sevDiff;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
  }

  /**
   * 管理员视图：列出全部公告（含实时状态 active/scheduled/disabled/expired）。
   */
  async listAll(now: Date = this.clock()): Promise<WorkspaceBannerView[]> {
    const banners = await this.readStoredBanners();
    const nowMs = now.getTime();
    return banners
      .map((b) => this.toView(b, nowMs))
      .sort((a, b) => {
        const statusDiff =
          STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
        if (statusDiff !== 0) return statusDiff;
        const sevDiff =
          SEVERITY_PRIORITY[a.severity] - SEVERITY_PRIORITY[b.severity];
        if (sevDiff !== 0) return sevDiff;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
  }

  /**
   * 创建工作区定时公告（有界上限 30 条）。
   */
  async create(
    dto: CreateWorkspaceBannerDto,
    actor?: RuntimeOpsActorContext,
  ): Promise<WorkspaceBannerView> {
    const title = sanitizeBannerText(dto.title, {
      allowNewlines: false,
      maxLength: BANNER_TITLE_MAX_LENGTH,
    });
    if (!title) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "公告标题净化后不能为空",
      });
    }

    const message = sanitizeBannerText(dto.message, {
      allowNewlines: true,
      maxLength: BANNER_MESSAGE_MAX_LENGTH,
    });
    if (!message) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "公告正文净化后不能为空",
      });
    }

    const severity: BannerSeverity = dto.severity ?? "info";
    if (!isValidSeverity(severity)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "公告级别仅支持 info、warning 或 danger",
      });
    }

    const audience: BannerAudience = dto.audience ?? "all";
    if (!isValidAudience(audience)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "公告受众仅支持 all、admin 或 user",
      });
    }

    const startsAt = normalizeBannerTimestamp(dto.startsAt, "开始时间");
    const endsAt = normalizeBannerTimestamp(dto.endsAt, "结束时间");
    this.assertTimeWindow(startsAt, endsAt);

    const actionLabel =
      dto.actionLabel != null
        ? sanitizeBannerText(dto.actionLabel, {
            allowNewlines: false,
            maxLength: BANNER_ACTION_LABEL_MAX_LENGTH,
          }) || null
        : null;
    const actionUrl = normalizeBannerActionUrl(dto.actionUrl);

    const now = this.clock();
    const nowIso = now.toISOString();
    const actorName = actor?.username?.trim() || null;

    const created: WorkspaceBanner = {
      id: crypto.randomUUID(),
      title,
      message,
      severity,
      audience,
      dismissible: dto.dismissible ?? true,
      enabled: dto.enabled ?? true,
      startsAt,
      endsAt,
      actionLabel,
      actionUrl,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: actorName,
      updatedBy: actorName,
    };

    await this.mutateStoredBanners(actor, (current) => {
      if (current.length >= WORKSPACE_BANNERS_MAX_COUNT) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `工作区公告数量已达上限（最多 ${WORKSPACE_BANNERS_MAX_COUNT} 条），请先清理旧公告`,
        });
      }
      return [created, ...current];
    });

    await this.safeAudit({
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
      action: "runtime_ops.banner.create",
      resource: "runtime_ops_banner",
      resourceId: created.id,
      detail: {
        title: created.title,
        severity: created.severity,
        audience: created.audience,
        enabled: created.enabled,
        dismissible: created.dismissible,
        startsAt: created.startsAt,
        endsAt: created.endsAt,
      },
    });

    return this.toView(created, now.getTime());
  }

  /**
   * 更新指定公告的文案、级别、受众、启停状态或生效时间窗。
   */
  async update(
    id: string,
    dto: UpdateWorkspaceBannerDto,
    actor?: RuntimeOpsActorContext,
  ): Promise<WorkspaceBannerView> {
    this.assertValidBannerId(id);

    const now = this.clock();
    const nowIso = now.toISOString();
    const actorName = actor?.username?.trim() || null;
    let updatedBanner: WorkspaceBanner | null = null;

    await this.mutateStoredBanners(actor, (current) => {
      const idx = current.findIndex((b) => b.id === id);
      if (idx === -1) {
        throw new AppError("STATUS_NOT_FOUND", { detail: "工作区公告不存在" });
      }
      const existing = current[idx];

      let nextTitle = existing.title;
      if (dto.title !== undefined) {
        nextTitle = sanitizeBannerText(dto.title, {
          allowNewlines: false,
          maxLength: BANNER_TITLE_MAX_LENGTH,
        });
        if (!nextTitle) {
          throw new AppError(ErrorCode.VALIDATION_FAILED, {
            detail: "公告标题净化后不能为空",
          });
        }
      }

      let nextMessage = existing.message;
      if (dto.message !== undefined) {
        nextMessage = sanitizeBannerText(dto.message, {
          allowNewlines: true,
          maxLength: BANNER_MESSAGE_MAX_LENGTH,
        });
        if (!nextMessage) {
          throw new AppError(ErrorCode.VALIDATION_FAILED, {
            detail: "公告正文净化后不能为空",
          });
        }
      }

      const nextSeverity =
        dto.severity !== undefined ? dto.severity : existing.severity;
      if (!isValidSeverity(nextSeverity)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "公告级别仅支持 info、warning 或 danger",
        });
      }

      const nextAudience =
        dto.audience !== undefined ? dto.audience : existing.audience;
      if (!isValidAudience(nextAudience)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "公告受众仅支持 all、admin 或 user",
        });
      }

      const nextStartsAt =
        dto.startsAt !== undefined
          ? normalizeBannerTimestamp(dto.startsAt, "开始时间")
          : existing.startsAt;
      const nextEndsAt =
        dto.endsAt !== undefined
          ? normalizeBannerTimestamp(dto.endsAt, "结束时间")
          : existing.endsAt;
      this.assertTimeWindow(nextStartsAt, nextEndsAt);

      let nextActionLabel = existing.actionLabel;
      if (dto.actionLabel !== undefined) {
        nextActionLabel =
          dto.actionLabel === null
            ? null
            : sanitizeBannerText(dto.actionLabel, {
                allowNewlines: false,
                maxLength: BANNER_ACTION_LABEL_MAX_LENGTH,
              }) || null;
      }

      let nextActionUrl = existing.actionUrl;
      if (dto.actionUrl !== undefined) {
        nextActionUrl =
          dto.actionUrl === null
            ? null
            : normalizeBannerActionUrl(dto.actionUrl);
      }

      const next: WorkspaceBanner = {
        ...existing,
        title: nextTitle,
        message: nextMessage,
        severity: nextSeverity,
        audience: nextAudience,
        dismissible:
          dto.dismissible !== undefined
            ? dto.dismissible
            : existing.dismissible,
        enabled: dto.enabled !== undefined ? dto.enabled : existing.enabled,
        startsAt: nextStartsAt,
        endsAt: nextEndsAt,
        actionLabel: nextActionLabel,
        actionUrl: nextActionUrl,
        updatedAt: nowIso,
        updatedBy: actorName ?? existing.updatedBy,
      };
      updatedBanner = next;
      const copy = [...current];
      copy[idx] = next;
      return copy;
    });

    if (!updatedBanner) {
      throw new AppError("STATUS_NOT_FOUND", { detail: "工作区公告不存在" });
    }

    const finalBanner: WorkspaceBanner = updatedBanner;
    await this.safeAudit({
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
      action: "runtime_ops.banner.update",
      resource: "runtime_ops_banner",
      resourceId: finalBanner.id,
      detail: {
        title: finalBanner.title,
        severity: finalBanner.severity,
        audience: finalBanner.audience,
        enabled: finalBanner.enabled,
        dismissible: finalBanner.dismissible,
        startsAt: finalBanner.startsAt,
        endsAt: finalBanner.endsAt,
      },
    });

    return this.toView(finalBanner, now.getTime());
  }

  /**
   * 删除指定公告。
   */
  async remove(
    id: string,
    actor?: RuntimeOpsActorContext,
  ): Promise<{ deleted: true; id: string }> {
    this.assertValidBannerId(id);
    let removedBanner: WorkspaceBanner | null = null;

    await this.mutateStoredBanners(actor, (current) => {
      const target = current.find((b) => b.id === id);
      if (!target) {
        throw new AppError("STATUS_NOT_FOUND", { detail: "工作区公告不存在" });
      }
      removedBanner = target;
      return current.filter((b) => b.id !== id);
    });

    if (removedBanner) {
      const removed: WorkspaceBanner = removedBanner;
      await this.safeAudit({
        userId: actor?.userId,
        username: actor?.username,
        ip: actor?.ip,
        action: "runtime_ops.banner.delete",
        resource: "runtime_ops_banner",
        resourceId: removed.id,
        detail: {
          title: removed.title,
          severity: removed.severity,
          audience: removed.audience,
        },
      });
    }

    return { deleted: true, id };
  }

  private assertValidBannerId(id: string): void {
    if (!id || !BANNER_ID_RE.test(id)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "公告 ID 格式不合法",
      });
    }
  }

  private assertTimeWindow(
    startsAt: string | null,
    endsAt: string | null,
  ): void {
    if (startsAt !== null && endsAt !== null) {
      if (Date.parse(startsAt) > Date.parse(endsAt)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "公告开始时间不能晚于结束时间",
        });
      }
    }
  }

  private toView(banner: WorkspaceBanner, nowMs: number): WorkspaceBannerView {
    return {
      ...banner,
      status: computeBannerStatus(banner, nowMs),
    };
  }

  private parseStoredList(
    rawValue: string | null | undefined,
  ): WorkspaceBanner[] {
    if (!rawValue || !rawValue.trim()) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      this.logger.warn(
        `配置键 ${WORKSPACE_BANNERS_CONFIG_KEY} 的 JSON 内容已损坏，回落为空列表`,
      );
      return [];
    }
    if (!Array.isArray(parsed)) return [];

    const out: WorkspaceBanner[] = [];
    for (const item of parsed) {
      if (out.length >= WORKSPACE_BANNERS_MAX_COUNT) break;
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<WorkspaceBanner>;
      if (
        typeof obj.id !== "string" ||
        !obj.id.trim() ||
        typeof obj.title !== "string" ||
        !obj.title.trim() ||
        typeof obj.message !== "string" ||
        !obj.message.trim()
      ) {
        continue;
      }
      out.push({
        id: obj.id.trim(),
        title: obj.title,
        message: obj.message,
        severity: isValidSeverity(obj.severity) ? obj.severity : "info",
        audience: isValidAudience(obj.audience) ? obj.audience : "all",
        dismissible: obj.dismissible !== false,
        enabled: obj.enabled !== false,
        startsAt: typeof obj.startsAt === "string" ? obj.startsAt : null,
        endsAt: typeof obj.endsAt === "string" ? obj.endsAt : null,
        actionLabel:
          typeof obj.actionLabel === "string" ? obj.actionLabel : null,
        actionUrl: typeof obj.actionUrl === "string" ? obj.actionUrl : null,
        createdAt:
          typeof obj.createdAt === "string"
            ? obj.createdAt
            : new Date(0).toISOString(),
        updatedAt:
          typeof obj.updatedAt === "string"
            ? obj.updatedAt
            : new Date(0).toISOString(),
        createdBy: typeof obj.createdBy === "string" ? obj.createdBy : null,
        updatedBy: typeof obj.updatedBy === "string" ? obj.updatedBy : null,
      });
    }
    return out;
  }

  private isConfigNotFoundError(err: unknown): boolean {
    const code =
      typeof (err as { errorCode?: unknown })?.errorCode === "string"
        ? (err as { errorCode: string }).errorCode
        : null;
    return code === ErrorCode.CONFIG_ITEM_NOT_FOUND;
  }

  private async readStoredBanners(): Promise<WorkspaceBanner[]> {
    try {
      const row = await this.systemConfig.findOne(WORKSPACE_BANNERS_CONFIG_KEY);
      return this.parseStoredList(row?.value);
    } catch (err) {
      if (this.isConfigNotFoundError(err)) {
        return [];
      }
      this.logger.warn(
        `读取工作区公告失败，按空列表处理：${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async mutateStoredBanners(
    actor: RuntimeOpsActorContext | undefined,
    mutator: (current: WorkspaceBanner[]) => WorkspaceBanner[],
  ): Promise<void> {
    const historyOptions = {
      userId: actor?.userId,
      username: actor?.username,
      ipAddress: actor?.ip,
    };

    const runWithRead = async (
      readRaw: () => Promise<string | null | undefined>,
    ): Promise<void> => {
      const current = this.parseStoredList(await readRaw());
      const next = mutator(current).slice(0, WORKSPACE_BANNERS_MAX_COUNT);
      await this.systemConfig.upsert(
        {
          key: WORKSPACE_BANNERS_CONFIG_KEY,
          value: JSON.stringify(next),
          valueType: "json",
          isSecret: false,
          description: "工作区定时广播公告配置（Runtime Ops 维护）",
        },
        historyOptions,
      );
    };

    if (typeof this.systemConfig.withAdvisoryLock === "function") {
      await this.systemConfig.withAdvisoryLock(
        WORKSPACE_BANNERS_CONFIG_KEY,
        async (lockedRead) => {
          await runWithRead(async () => {
            const row = await lockedRead(WORKSPACE_BANNERS_CONFIG_KEY);
            return row?.value;
          });
        },
      );
      return;
    }

    await runWithRead(async () => {
      try {
        const row = await this.systemConfig.findOne(
          WORKSPACE_BANNERS_CONFIG_KEY,
        );
        return row?.value;
      } catch (err) {
        const code =
          typeof (err as { errorCode?: unknown })?.errorCode === "string"
            ? (err as { errorCode: string }).errorCode
            : null;
        if (code === ErrorCode.CONFIG_ITEM_NOT_FOUND) {
          return null;
        }
        throw err;
      }
    });
  }

  private async safeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `写入工作区公告审计失败（action=${payload.action}）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
