import { Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, IsNull, type Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { maskSecretsObject } from "../../common/utils/secret-crypto.util";
import { AuditService } from "../audit/audit.service";
import { Employee } from "../employee/entities/employee.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  type CredentialAlertSeverity,
  type CredentialExpiringAlertsResponseDto,
  type CredentialGrantExpiryState,
  type CredentialGrantLedgerItemDto,
  type CredentialGrantLedgerResponseDto,
  type CredentialGrantLedgerSummaryDto,
  type ExpiringCredentialAlertItemDto,
  type RevokeGrantByIdResponseDto,
} from "./dto/credential-grant-ledger.dto";
import { CredentialGrant } from "./entities/credential-grant.entity";
import { UserCredential } from "./entities/user-credential.entity";
import { normalizeRevokeReason } from "./user-credentials.service";

const MS_PER_DAY = 86_400_000;
const EXPIRING_SOON_DAYS = 30;
const EXPIRING_HIGH_DAYS = 7;
const EXPIRING_CRITICAL_DAYS = 3;
const ROTATION_OVERDUE_DAYS = 90;
const DEFAULT_ALERT_WINDOW_DAYS = 14;
const MAX_ALERT_WINDOW_DAYS = 365;
const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EXPIRY_STATE_RANK: Readonly<Record<CredentialGrantExpiryState, number>> =
  {
    expiring_soon: 0,
    expired: 1,
    active: 2,
    revoked: 3,
  };

/** 台账与巡检接口的查看者身份（由 JWT 会话收窄，不含 API Key）。 */
export interface CredentialLedgerViewer {
  userId: number;
  role: UserRole;
  username?: string;
  ip?: string;
}

/** 授权台账查询过滤条件。 */
export interface CredentialGrantLedgerFilter {
  employeeId?: string;
  status?: CredentialGrantExpiryState;
  expiringWithinDays?: number;
  search?: string;
}

function isAdminViewer(viewer: CredentialLedgerViewer): boolean {
  return viewer.role === UserRole.ADMIN;
}

function grantNotFound(grantId: string): AppError {
  return new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
    resource: "credential_grant",
    grantId,
  });
}

function earliestDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() <= b.getTime() ? a : b;
}

function computeDaysUntilExpiry(
  expiresAt: Date | null,
  now: Date,
): number | null {
  if (!expiresAt) return null;
  const diffMs = expiresAt.getTime() - now.getTime();
  if (diffMs > 0) return Math.ceil(diffMs / MS_PER_DAY);
  if (diffMs === 0) return 0;
  return Math.floor(diffMs / MS_PER_DAY);
}

function classifyExpiryState(
  revokedAt: Date | null,
  expiresAt: Date | null,
  now: Date,
): CredentialGrantExpiryState {
  if (revokedAt) return "revoked";
  if (!expiresAt) return "active";
  const diffMs = expiresAt.getTime() - now.getTime();
  if (diffMs <= 0) return "expired";
  if (diffMs <= EXPIRING_SOON_DAYS * MS_PER_DAY) return "expiring_soon";
  return "active";
}

function isWithinFutureDays(
  expiresAt: Date | null,
  now: Date,
  days: number,
): boolean {
  if (!expiresAt) return false;
  const diffMs = expiresAt.getTime() - now.getTime();
  return diffMs > 0 && diffMs <= days * MS_PER_DAY;
}

function classifyAlertSeverity(
  daysUntilExpiry: number | null,
): CredentialAlertSeverity {
  if (daysUntilExpiry === null) return "medium";
  if (daysUntilExpiry <= EXPIRING_CRITICAL_DAYS) return "critical";
  if (daysUntilExpiry <= EXPIRING_HIGH_DAYS) return "high";
  return "medium";
}

/**
 * 判断凭据是否超过 90 天未轮换。
 *
 * `version <= 1` 视为自创建起从未轮换（即使 `lastUsedAt` 曾刷新 `updatedAt`）；
 * `version > 1` 以最近一次轮换更新时间 `updatedAt` 为基线。已撤销凭据恒为 false。
 */
function isRotationOverdue(cred: UserCredential, now: Date): boolean {
  if (cred.revokedAt) return false;
  const rotatedAt = cred.version <= 1 ? cred.createdAt : cred.updatedAt;
  return (
    now.getTime() - rotatedAt.getTime() > ROTATION_OVERDUE_DAYS * MS_PER_DAY
  );
}

function formatMaskedPreview(
  payloadEnc: Record<string, unknown> | null | undefined,
): string {
  const masked = maskSecretsObject(payloadEnc);
  if (!masked) return "";
  const entries = Object.entries(masked);
  if (entries.length === 0) return "";
  return entries.map(([k, v]) => `${k}: ${String(v)}`).join(", ");
}

function credentialDisplayName(cred: UserCredential): string {
  return `${cred.providerKey}/${cred.label}`;
}

function clampWindowDays(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_ALERT_WINDOW_DAYS;
  }
  const rounded = Math.floor(raw);
  if (rounded < 1) return 1;
  if (rounded > MAX_ALERT_WINDOW_DAYS) return MAX_ALERT_WINDOW_DAYS;
  return rounded;
}

function compareLedgerItems(
  a: CredentialGrantLedgerItemDto,
  b: CredentialGrantLedgerItemDto,
): number {
  const rankDiff =
    EXPIRY_STATE_RANK[a.expiryState] - EXPIRY_STATE_RANK[b.expiryState];
  if (rankDiff !== 0) return rankDiff;
  const aExp = a.expiresAt ? a.expiresAt.getTime() : Number.POSITIVE_INFINITY;
  const bExp = b.expiresAt ? b.expiresAt.getTime() : Number.POSITIVE_INFINITY;
  if (aExp !== bExp) return aExp - bExp;
  return b.createdAt.getTime() - a.createdAt.getTime();
}

function matchesSearchTerm(
  item: CredentialGrantLedgerItemDto,
  needle: string,
): boolean {
  const haystacks: string[] = [
    item.credentialName,
    item.providerKey,
    item.credentialLabel,
    item.granteeId,
    ...item.hostAllowlist,
  ];
  if (item.granteeName) haystacks.push(item.granteeName);
  return haystacks.some((text) => text.toLowerCase().includes(needle));
}

function matchesLedgerFilter(
  item: CredentialGrantLedgerItemDto,
  filter: CredentialGrantLedgerFilter | undefined,
  now: Date,
): boolean {
  if (!filter) return true;
  if (filter.employeeId) {
    const target = filter.employeeId.trim();
    if (item.granteeType !== "employee" || item.granteeId !== target) {
      return false;
    }
  }
  if (filter.status && item.expiryState !== filter.status) {
    return false;
  }
  if (filter.expiringWithinDays !== undefined) {
    if (item.revokedAt) return false;
    if (!isWithinFutureDays(item.expiresAt, now, filter.expiringWithinDays)) {
      return false;
    }
  }
  if (filter.search) {
    const needle = filter.search.trim().toLowerCase();
    if (needle.length > 0 && !matchesSearchTerm(item, needle)) {
      return false;
    }
  }
  return true;
}

/**
 * 凭据按员工作用域授权可见性与临期轮换台账服务（零迁移聚合读面 + 快捷撤销）。
 *
 * 权限边界：
 * - ADMIN：查看全局凭据与授权台账，并可跨属主撤销任意授权（审计记录 `revokedByAdmin`）。
 * - 普通用户：仅可见本人名下凭据对应的授权台账与临期预警，只能撤销本人凭据的授权；
 *   越权按 `grantId` 访问统一返回 `RELATED_RESOURCE_NOT_FOUND`（与不存在同形，防枚举）。
 *
 * 机密不变量：
 * - 任何读面永不解密 `payloadEnc`，仅通过 `maskSecretsObject` 输出键名与掩码预览。
 */
@Injectable()
export class CredentialGrantLedgerService {
  constructor(
    @InjectRepository(UserCredential)
    private readonly credRepo: Repository<UserCredential>,
    @InjectRepository(CredentialGrant)
    private readonly grantRepo: Repository<CredentialGrant>,
    private readonly audit: AuditService,
    @Optional()
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee> | null = null,
  ) {}

  /** 查询凭据授权台账与汇总指标。 */
  async getGrantLedger(
    viewer: CredentialLedgerViewer,
    filter?: CredentialGrantLedgerFilter,
    now: Date = new Date(),
  ): Promise<CredentialGrantLedgerResponseDto> {
    const credentials = await this.loadVisibleCredentials(viewer);
    if (credentials.length === 0) {
      return {
        items: [],
        total: 0,
        summary: {
          totalCredentials: 0,
          totalActiveGrants: 0,
          expiringIn7Days: 0,
          expiringIn30Days: 0,
          expiredGrants: 0,
          rotationOverdueCount: 0,
        },
      };
    }

    const credById = new Map(credentials.map((c) => [c.id, c]));
    const grants = await this.loadGrantsForCredentials(
      credentials.map((c) => c.id),
    );
    const employeeNames = await this.resolveEmployeeNames(grants);
    const allItems = this.buildLedgerItems(
      grants,
      credById,
      employeeNames,
      now,
    );
    const summary = this.computeSummary(credentials, allItems, now);
    const filtered = allItems
      .filter((item) => matchesLedgerFilter(item, filter, now))
      .sort(compareLedgerItems);

    return {
      items: filtered,
      total: filtered.length,
      summary,
    };
  }

  /** 查询未来 `withinDays` 天内即将到期的凭据、授权以及超期未轮换凭据清单。 */
  async getExpiringAlerts(
    viewer: CredentialLedgerViewer,
    withinDays = DEFAULT_ALERT_WINDOW_DAYS,
    now: Date = new Date(),
  ): Promise<CredentialExpiringAlertsResponseDto> {
    const windowDays = clampWindowDays(withinDays);
    const credentials = await this.loadVisibleCredentials(viewer);
    if (credentials.length === 0) {
      return {
        withinDays: windowDays,
        checkedAt: now,
        credentials: [],
        grants: [],
        rotationOverdueCredentials: [],
        expiringCredentialCount: 0,
        expiringGrantCount: 0,
        rotationOverdueCount: 0,
      };
    }

    const credById = new Map(credentials.map((c) => [c.id, c]));
    const grants = await this.loadGrantsForCredentials(
      credentials.map((c) => c.id),
    );
    const employeeNames = await this.resolveEmployeeNames(grants);
    const allGrantItems = this.buildLedgerItems(
      grants,
      credById,
      employeeNames,
      now,
    );
    const activeCountByCred = this.countActiveGrantsByCredential(allGrantItems);

    const expiringCredentials = credentials
      .filter(
        (c) => !c.revokedAt && isWithinFutureDays(c.expiresAt, now, windowDays),
      )
      .map((c) =>
        this.toExpiringCredentialAlert(
          c,
          activeCountByCred.get(c.id) ?? 0,
          now,
        ),
      )
      .sort((a, b) => {
        const aTime = a.expiresAt
          ? a.expiresAt.getTime()
          : Number.POSITIVE_INFINITY;
        const bTime = b.expiresAt
          ? b.expiresAt.getTime()
          : Number.POSITIVE_INFINITY;
        return aTime - bTime;
      });

    const expiringGrants = allGrantItems
      .filter(
        (item) =>
          !item.revokedAt &&
          isWithinFutureDays(item.expiresAt, now, windowDays),
      )
      .sort(compareLedgerItems);

    const rotationOverdueCredentials = credentials
      .filter((c) => isRotationOverdue(c, now))
      .map((c) =>
        this.toExpiringCredentialAlert(
          c,
          activeCountByCred.get(c.id) ?? 0,
          now,
        ),
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    return {
      withinDays: windowDays,
      checkedAt: now,
      credentials: expiringCredentials,
      grants: expiringGrants,
      rotationOverdueCredentials,
      expiringCredentialCount: expiringCredentials.length,
      expiringGrantCount: expiringGrants.length,
      rotationOverdueCount: rotationOverdueCredentials.length,
    };
  }

  /**
   * 快捷按 `grantId` 撤销授权（校验凭据属主或 ADMIN，写审计，幂等终态）。
   *
   * 校验通过后同步调用 `recordOwnershipAssertion("credential", "write")` 留存属主断言证据。
   */
  async revokeGrantById(
    viewer: CredentialLedgerViewer,
    grantId: string,
    reason?: string,
  ): Promise<RevokeGrantByIdResponseDto> {
    const grant = await this.grantRepo
      .createQueryBuilder("g")
      .addSelect("g.credentialId")
      .where("g.id = :grantId", { grantId })
      .getOne();
    if (!grant) throw grantNotFound(grantId);

    const credential = await this.credRepo.findOne({
      where: { id: grant.credentialId },
    });
    if (!credential) throw grantNotFound(grantId);

    const adminAction = isAdminViewer(viewer);
    if (!adminAction && credential.userId !== viewer.userId) {
      throw grantNotFound(grantId);
    }

    recordOwnershipAssertion("credential", "write");

    const now = new Date();
    const result = await this.grantRepo.update(
      { id: grantId, revokedAt: IsNull() },
      { revokedAt: now },
    );

    if (!result.affected) {
      const existingAt = await this.readExistingRevokedAt(grant, now);
      return {
        grantId,
        credentialId: credential.id,
        revoked: true,
        alreadyRevoked: true,
        revokedAt: existingAt,
      };
    }

    const sanitizedReason = normalizeRevokeReason(reason);
    const detail: Record<string, unknown> = {
      grantId,
      providerKey: credential.providerKey,
      label: credential.label,
      ownerUserId: credential.userId,
      subjectKind: grant.subjectKind,
      subjectId: grant.subjectId,
      revokedByAdmin: adminAction && credential.userId !== viewer.userId,
    };
    if (sanitizedReason) {
      detail.reason = sanitizedReason;
    }

    await this.audit.log({
      userId: viewer.userId,
      username: viewer.username,
      action: "credential.grant.revoke",
      resource: "credential",
      resourceId: credential.id,
      detail,
      ip: viewer.ip,
    });

    return {
      grantId,
      credentialId: credential.id,
      revoked: true,
      alreadyRevoked: false,
      revokedAt: now,
    };
  }

  // ── 内部查询与装配 ────────────────────────────────────────────────────

  private async loadVisibleCredentials(
    viewer: CredentialLedgerViewer,
  ): Promise<UserCredential[]> {
    const qb = this.credRepo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .orderBy("c.createdAt", "DESC")
      .addOrderBy("c.id", "DESC");
    if (!isAdminViewer(viewer)) {
      qb.where("c.userId = :userId", { userId: viewer.userId });
    }
    return qb.getMany();
  }

  private async loadGrantsForCredentials(
    credentialIds: string[],
  ): Promise<CredentialGrant[]> {
    if (credentialIds.length === 0) return [];
    return this.grantRepo
      .createQueryBuilder("g")
      .addSelect("g.credentialId")
      .where("g.credentialId IN (:...credentialIds)", { credentialIds })
      .orderBy("g.createdAt", "DESC")
      .addOrderBy("g.id", "DESC")
      .getMany();
  }

  private async resolveEmployeeNames(
    grants: CredentialGrant[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!this.employeeRepo) return map;

    const employeeIds = Array.from(
      new Set(
        grants
          .filter(
            (g) =>
              g.subjectKind === "employee" && UUID_SHAPE_RE.test(g.subjectId),
          )
          .map((g) => g.subjectId),
      ),
    );
    if (employeeIds.length === 0) return map;

    const employees = await this.employeeRepo.find({
      where: { id: In(employeeIds) },
      select: { id: true, name: true },
    });
    for (const emp of employees) {
      map.set(emp.id, emp.name);
    }
    return map;
  }

  private buildLedgerItems(
    grants: CredentialGrant[],
    credById: Map<string, UserCredential>,
    employeeNames: Map<string, string>,
    now: Date,
  ): CredentialGrantLedgerItemDto[] {
    const items: CredentialGrantLedgerItemDto[] = [];
    for (const grant of grants) {
      const cred = credById.get(grant.credentialId);
      if (!cred) continue;

      const effectiveRevokedAt = grant.revokedAt ?? cred.revokedAt;
      const effectiveExpiresAt = earliestDate(grant.expiresAt, cred.expiresAt);
      const daysUntilExpiry = computeDaysUntilExpiry(effectiveExpiresAt, now);
      const expiryState = classifyExpiryState(
        effectiveRevokedAt,
        effectiveExpiresAt,
        now,
      );
      const granteeName =
        grant.subjectKind === "employee"
          ? (employeeNames.get(grant.subjectId) ?? null)
          : null;

      items.push({
        grantId: grant.id,
        credentialId: cred.id,
        credentialName: credentialDisplayName(cred),
        providerKey: cred.providerKey,
        credentialLabel: cred.label,
        credentialKind: cred.kind,
        ownerUserId: cred.userId,
        version: cred.version,
        maskedPreview: formatMaskedPreview(cred.payloadEnc),
        granteeType: grant.subjectKind,
        granteeId: grant.subjectId,
        granteeName,
        hostAllowlist: Array.isArray(grant.allow) ? [...grant.allow] : [],
        expiresAt: effectiveExpiresAt,
        daysUntilExpiry,
        expiryState,
        rotationOverdue: isRotationOverdue(cred, now),
        lastUsedAt: cred.lastUsedAt,
        revokedAt: effectiveRevokedAt,
        createdAt: grant.createdAt,
      });
    }
    return items;
  }

  private computeSummary(
    credentials: UserCredential[],
    items: CredentialGrantLedgerItemDto[],
    now: Date,
  ): CredentialGrantLedgerSummaryDto {
    let totalActiveGrants = 0;
    let expiringIn7Days = 0;
    let expiringIn30Days = 0;
    let expiredGrants = 0;

    for (const item of items) {
      if (item.expiryState === "revoked") continue;
      if (item.expiryState === "expired") {
        expiredGrants += 1;
        continue;
      }
      totalActiveGrants += 1;
      if (isWithinFutureDays(item.expiresAt, now, EXPIRING_HIGH_DAYS)) {
        expiringIn7Days += 1;
      }
      if (isWithinFutureDays(item.expiresAt, now, EXPIRING_SOON_DAYS)) {
        expiringIn30Days += 1;
      }
    }

    const rotationOverdueCount = credentials.filter((c) =>
      isRotationOverdue(c, now),
    ).length;

    return {
      totalCredentials: credentials.length,
      totalActiveGrants,
      expiringIn7Days,
      expiringIn30Days,
      expiredGrants,
      rotationOverdueCount,
    };
  }

  private countActiveGrantsByCredential(
    items: CredentialGrantLedgerItemDto[],
  ): Map<string, number> {
    const counts = new Map<string, number>();
    for (const item of items) {
      if (item.expiryState === "revoked" || item.expiryState === "expired") {
        continue;
      }
      counts.set(item.credentialId, (counts.get(item.credentialId) ?? 0) + 1);
    }
    return counts;
  }

  private toExpiringCredentialAlert(
    cred: UserCredential,
    activeGrantCount: number,
    now: Date,
  ): ExpiringCredentialAlertItemDto {
    const daysUntilExpiry = computeDaysUntilExpiry(cred.expiresAt, now);
    return {
      credentialId: cred.id,
      credentialName: credentialDisplayName(cred),
      providerKey: cred.providerKey,
      credentialLabel: cred.label,
      credentialKind: cred.kind,
      ownerUserId: cred.userId,
      version: cred.version,
      maskedPreview: formatMaskedPreview(cred.payloadEnc),
      expiresAt: cred.expiresAt,
      daysUntilExpiry,
      severity: classifyAlertSeverity(daysUntilExpiry),
      rotationOverdue: isRotationOverdue(cred, now),
      activeGrantCount,
      lastUsedAt: cred.lastUsedAt,
      createdAt: cred.createdAt,
    };
  }

  private async readExistingRevokedAt(
    grant: CredentialGrant,
    fallback: Date,
  ): Promise<Date> {
    if (grant.revokedAt) return grant.revokedAt;
    const latest = await this.grantRepo.findOne({ where: { id: grant.id } });
    return latest?.revokedAt ?? fallback;
  }
}
