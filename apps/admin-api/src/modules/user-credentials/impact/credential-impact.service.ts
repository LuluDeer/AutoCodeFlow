import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { UserRole } from "../../users/entities/user.entity";
import type {
  CredentialKind,
  CredentialRefreshState,
} from "../entities/user-credential.entity";
import {
  CREDENTIAL_IMPACT_SECTIONS,
  type CredentialImpactEnvBindingDto,
  type CredentialImpactGrantDto,
  type CredentialImpactMcpServerDto,
  type CredentialImpactResponseDto,
  type CredentialImpactRiskLevel,
  type CredentialImpactStatus,
} from "./dto/credential-impact.dto";

const IMPACT_QUERY_LIMIT = 500;
const CHECKLIST_PREVIEW_LIMIT = 3;

/** 影响面预检接口调用者身份（仅 JWT 会话，不含 API Key）。 */
export interface CredentialImpactViewer {
  userId: number;
  role: UserRole;
}

interface RawCredentialMetaRow {
  id: string;
  userId: number | string;
  providerKey: string;
  label: string;
  kind: CredentialKind;
  expiresAt: Date | string | null;
  refreshState: CredentialRefreshState;
  revokedAt: Date | string | null;
}

interface RawEnvBindingRow {
  employeeId: string;
  employeeName: string | null;
  envKey: string;
  enabled: boolean;
}

interface RawActiveGrantRow {
  grantId: string;
  subjectKind: string;
  subjectId: string;
  employeeName: string | null;
  expiresAt: Date | string | null;
}

interface RawMcpServerRow {
  serverId: string;
  name: string;
  enabled: boolean;
}

/** 不存在、非法 UUID 或越权访问他人凭据统一返回同形 404，防止枚举凭据 ID。 */
function credentialNotFound(): NotFoundException {
  return new NotFoundException("凭据不存在");
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  const date = toDateOrNull(value);
  return date ? date.toISOString() : null;
}

function formatCredentialName(
  row: Pick<RawCredentialMetaRow, "id" | "providerKey" | "label">,
): string {
  const providerKey = String(row.providerKey ?? "").trim();
  const label = String(row.label ?? "").trim();
  if (providerKey && label) return `${providerKey}/${label}`;
  return label || providerKey || row.id;
}

function deriveCredentialStatus(
  row: Pick<RawCredentialMetaRow, "revokedAt" | "expiresAt" | "refreshState">,
  now: Date,
): CredentialImpactStatus {
  if (toDateOrNull(row.revokedAt)) {
    return "revoked";
  }
  const expiresAt = toDateOrNull(row.expiresAt);
  if (expiresAt && expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  if (row.refreshState === "failed") {
    return "refresh_failed";
  }
  return "active";
}

function formatPreviewList(items: string[], locale: "zh" | "en"): string {
  const shown = items.slice(0, CHECKLIST_PREVIEW_LIMIT);
  const rest = items.length - shown.length;
  if (locale === "zh") {
    const joined = shown.join("、");
    return rest > 0 ? `${joined} 等 ${items.length} 项` : joined;
  }
  const joined = shown.join(", ");
  return rest > 0 ? `${joined} and ${rest} more` : joined;
}

interface ImpactCounts {
  enabledEnvCount: number;
  disabledEnvCount: number;
  activeGrantCount: number;
  enabledMcpCount: number;
  disabledMcpCount: number;
  activeRefCount: number;
  totalReferences: number;
}

function computeImpactCounts(
  employeeEnvBindings: CredentialImpactEnvBindingDto[],
  activeGrants: CredentialImpactGrantDto[],
  mcpServers: CredentialImpactMcpServerDto[],
): ImpactCounts {
  const enabledEnvCount = employeeEnvBindings.filter((b) => b.enabled).length;
  const disabledEnvCount = employeeEnvBindings.length - enabledEnvCount;
  const activeGrantCount = activeGrants.length;
  const enabledMcpCount = mcpServers.filter((s) => s.enabled).length;
  const disabledMcpCount = mcpServers.length - enabledMcpCount;
  const activeRefCount = enabledEnvCount + activeGrantCount + enabledMcpCount;
  const totalReferences =
    employeeEnvBindings.length + activeGrants.length + mcpServers.length;

  return {
    enabledEnvCount,
    disabledEnvCount,
    activeGrantCount,
    enabledMcpCount,
    disabledMcpCount,
    activeRefCount,
    totalReferences,
  };
}

/**
 * 风险分级规则：
 * - `high`：活跃引用 >= 3，或存在 >= 2 个已启用 MCP 服务器，或同时横跨已启用 MCP 服务器与员工绑定/生效授权；
 * - `medium`：存在 >= 1 条活跃引用，或任一影响面查询发生降级（避免局部盲区被误判为 none）；
 * - `low`：无活跃引用，但仍存在已停用的员工环境变量绑定或已停用 MCP 服务器引用；
 * - `none`：全部检查段正常且零引用。
 */
function computeRiskLevel(
  counts: ImpactCounts,
  degradedSections: string[],
): CredentialImpactRiskLevel {
  const hasMultiSurfaceLiveBlast =
    counts.enabledMcpCount >= 1 &&
    (counts.enabledEnvCount >= 1 || counts.activeGrantCount >= 1);

  if (
    counts.activeRefCount >= 3 ||
    counts.enabledMcpCount >= 2 ||
    hasMultiSurfaceLiveBlast
  ) {
    return "high";
  }

  if (counts.activeRefCount >= 1 || degradedSections.length > 0) {
    return "medium";
  }

  if (counts.totalReferences > 0) {
    return "low";
  }

  return "none";
}

function buildChecklists(params: {
  status: CredentialImpactStatus;
  counts: ImpactCounts;
  employeeEnvBindings: CredentialImpactEnvBindingDto[];
  activeGrants: CredentialImpactGrantDto[];
  mcpServers: CredentialImpactMcpServerDto[];
  degradedSections: string[];
}): { checklistZh: string[]; checklistEn: string[] } {
  const {
    status,
    counts,
    employeeEnvBindings,
    activeGrants,
    mcpServers,
    degradedSections,
  } = params;
  const checklistZh: string[] = [];
  const checklistEn: string[] = [];

  const pushPair = (zh: string, en: string) => {
    checklistZh.push(zh);
    checklistEn.push(en);
  };

  if (degradedSections.length > 0) {
    pushPair(
      `影响面预检部分降级（未完成：${degradedSections.join("、")}），请先核查相关子系统后再执行撤销或轮换。`,
      `Impact preflight partially degraded (unavailable: ${degradedSections.join(", ")}); verify those surfaces before revoking or rotating.`,
    );
  }

  if (counts.enabledEnvCount > 0) {
    const enabledLabels = employeeEnvBindings
      .filter((b) => b.enabled)
      .map((b) => `${b.employeeName}/${b.envKey}`);
    pushPair(
      `协调受影响的 ${counts.enabledEnvCount} 条已启用数字员工环境变量绑定（${formatPreviewList(enabledLabels, "zh")}）：轮换优先就地更新，撤销前先替换凭据引用。`,
      `Coordinate ${counts.enabledEnvCount} enabled employee env binding(s) (${formatPreviewList(enabledLabels, "en")}): prefer in-place rotation, or rebind before revoking.`,
    );
  }

  if (counts.disabledEnvCount > 0) {
    pushPair(
      `存在 ${counts.disabledEnvCount} 条已停用的数字员工环境变量绑定引用该凭据，后续重新启用前需更新绑定。`,
      `${counts.disabledEnvCount} disabled employee env binding(s) reference this credential; update them before re-enabling.`,
    );
  }

  if (counts.activeGrantCount > 0) {
    const grantLabels = activeGrants.map((g) => g.employeeName);
    pushPair(
      `当前有 ${counts.activeGrantCount} 条生效中的凭据授权（${formatPreviewList(grantLabels, "zh")}），撤销凭据会使其立即失效；如业务需连续运行请改为轮换或先签发替代授权。`,
      `${counts.activeGrantCount} active credential grant(s) (${formatPreviewList(grantLabels, "en")}) will immediately fail upon revocation; rotate in place or issue replacement grants to avoid downtime.`,
    );
  }

  if (counts.enabledMcpCount > 0) {
    const mcpLabels = mcpServers.filter((s) => s.enabled).map((s) => s.name);
    pushPair(
      `有 ${counts.enabledMcpCount} 个已启用的外部 MCP 服务器绑定该凭据（${formatPreviewList(mcpLabels, "zh")}），撤销将中断工具调用；建议先在上游签发新密钥，完成轮换后验证 MCP 连通性。`,
      `${counts.enabledMcpCount} enabled MCP server(s) (${formatPreviewList(mcpLabels, "en")}) bind this credential; revoking interrupts tool calls—issue a new upstream secret, rotate in place, and verify MCP connectivity.`,
    );
  }

  if (counts.disabledMcpCount > 0) {
    pushPair(
      `有 ${counts.disabledMcpCount} 个已停用的外部 MCP 服务器仍引用该凭据，重新启用前请确认替换凭据。`,
      `${counts.disabledMcpCount} disabled MCP server(s) still reference this credential; rebind before re-enabling them.`,
    );
  }

  if (status === "revoked") {
    if (counts.totalReferences > 0) {
      pushPair(
        "该凭据已处于撤销终态（不可恢复），请清理上述残留的员工绑定与 MCP 引用。",
        "This credential is already revoked (terminal); clean up the remaining employee bindings and MCP references listed above.",
      );
    } else if (degradedSections.length === 0) {
      pushPair(
        "该凭据已处于撤销终态且无残留引用，无需额外清理。",
        "This credential is already revoked with no remaining references; no further cleanup is required.",
      );
    }
  } else if (status === "expired" || status === "refresh_failed") {
    const zhState = status === "expired" ? "已过期" : "自动刷新失败";
    const enState =
      status === "expired" ? "expired" : "in refresh_failed state";
    pushPair(
      `该凭据当前${zhState}，上游调用可能已异常；如仍在使用请尽快就地轮换并验证连通性。`,
      `This credential is currently ${enState} and upstream calls may already fail; rotate in place and verify connectivity promptly if still needed.`,
    );
  }

  if (
    counts.totalReferences === 0 &&
    degradedSections.length === 0 &&
    status === "active"
  ) {
    pushPair(
      "未发现任何员工环境变量绑定、生效授权或外部 MCP 服务器引用此凭据，可安全执行轮换或撤销。",
      "No employee env bindings, active grants, or MCP servers currently reference this credential; it is safe to rotate or revoke.",
    );
  }

  if (counts.activeRefCount > 0 && status !== "revoked") {
    pushPair(
      "若执行轮换，请确认上游提供方已为新旧密钥留出重叠生效窗口，并在轮换完成后抽检受影响员工与 MCP 调用状态。",
      "When rotating, confirm an overlap window with the upstream provider so old and new secrets briefly coexist, then spot-check affected employees and MCP server calls afterward.",
    );
  }

  return { checklistZh, checklistEn };
}

/**
 * 凭据轮换/撤销影响面预检服务（零迁移、严格只读）。
 *
 * 安全不变量：
 * 1. 所有 SQL 均只读取元数据与引用关系，绝不查询或触碰 `user_credentials."payloadEnc"`；
 * 2. 凭据不存在或当前非 ADMIN 用户非凭据属主时，统一返回同形 404（`RELATED_RESOURCE_NOT_FOUND`），
 *    且在未通过归属校验前不执行任何下游引用扇出查询；
 * 3. 三路下游影响面查询（`employee_env_bindings`、`credential_grants`、`mcp_client_servers`）
 *    使用 `Promise.allSettled` 并行 fail-open 聚合，单路失败记 warn 并落入 `degradedSections`。
 */
@Injectable()
export class CredentialImpactService {
  private readonly logger = new Logger(CredentialImpactService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async getImpact(
    credentialId: string,
    viewer: CredentialImpactViewer,
    now: Date = new Date(),
  ): Promise<CredentialImpactResponseDto> {
    if (!isUuidShape(credentialId)) {
      throw credentialNotFound();
    }

    const credential = await this.loadCredentialMetadata(credentialId);
    if (!credential) {
      throw credentialNotFound();
    }

    const isAdmin = viewer.role === UserRole.ADMIN;
    if (!isAdmin && Number(credential.userId) !== viewer.userId) {
      throw credentialNotFound();
    }

    const [envResult, grantResult, mcpResult] = await Promise.allSettled([
      this.queryEmployeeEnvBindings(credentialId),
      this.queryActiveGrants(credentialId, now),
      this.queryMcpServers(credentialId),
    ]);

    const degradedSections: string[] = [];

    const employeeEnvBindings = this.unwrapSection(
      envResult,
      CREDENTIAL_IMPACT_SECTIONS.employeeEnvBindings,
      credentialId,
      degradedSections,
    );
    const activeGrants = this.unwrapSection(
      grantResult,
      CREDENTIAL_IMPACT_SECTIONS.activeGrants,
      credentialId,
      degradedSections,
    );
    const mcpServers = this.unwrapSection(
      mcpResult,
      CREDENTIAL_IMPACT_SECTIONS.mcpServers,
      credentialId,
      degradedSections,
    );

    const status = deriveCredentialStatus(credential, now);
    const counts = computeImpactCounts(
      employeeEnvBindings,
      activeGrants,
      mcpServers,
    );
    const riskLevel = computeRiskLevel(counts, degradedSections);
    const { checklistZh, checklistEn } = buildChecklists({
      status,
      counts,
      employeeEnvBindings,
      activeGrants,
      mcpServers,
      degradedSections,
    });

    return {
      credentialId: credential.id,
      name: formatCredentialName(credential),
      kind: credential.kind,
      status,
      expiresAt: toIsoOrNull(credential.expiresAt),
      riskLevel,
      totalReferences: counts.totalReferences,
      employeeEnvBindings,
      activeGrants,
      mcpServers,
      checklistZh,
      checklistEn,
      degradedSections,
    };
  }

  private unwrapSection<T>(
    settled: PromiseSettledResult<T[]>,
    sectionCode: string,
    credentialId: string,
    degradedSections: string[],
  ): T[] {
    if (settled.status === "fulfilled") {
      return settled.value;
    }
    const reason =
      settled.reason instanceof Error
        ? settled.reason.message
        : String(settled.reason);
    this.logger.warn(
      `credential impact section "${sectionCode}" degraded for credential ${credentialId}: ${reason}`,
    );
    degradedSections.push(sectionCode);
    return [];
  }

  private async loadCredentialMetadata(
    credentialId: string,
  ): Promise<RawCredentialMetaRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        "id",
        "userId",
        "providerKey",
        "label",
        "kind",
        "expiresAt",
        "refreshState",
        "revokedAt"
      FROM "user_credentials"
      WHERE "id" = $1
      LIMIT 1
      `,
      [credentialId],
    )) as RawCredentialMetaRow[];

    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  }

  private async queryEmployeeEnvBindings(
    credentialId: string,
  ): Promise<CredentialImpactEnvBindingDto[]> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        b."employee_id" AS "employeeId",
        e."name" AS "employeeName",
        b."env_key" AS "envKey",
        b."enabled" AS "enabled"
      FROM "employee_env_bindings" b
      LEFT JOIN "employee" e
        ON e."id" = b."employee_id"
      WHERE b."credential_id" = $1
        AND b."value_kind" = 'credential_ref'
      ORDER BY b."enabled" DESC, COALESCE(e."name", b."employee_id"::text) ASC, b."env_key" ASC
      LIMIT $2
      `,
      [credentialId, IMPACT_QUERY_LIMIT],
    )) as RawEnvBindingRow[];

    if (!Array.isArray(rows)) return [];
    return rows.map((row) => ({
      employeeId: row.employeeId,
      employeeName: row.employeeName?.trim() || row.employeeId,
      envKey: row.envKey,
      enabled: Boolean(row.enabled),
    }));
  }

  private async queryActiveGrants(
    credentialId: string,
    now: Date,
  ): Promise<CredentialImpactGrantDto[]> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        g."id" AS "grantId",
        g."subjectKind" AS "subjectKind",
        g."subjectId" AS "subjectId",
        e."name" AS "employeeName",
        g."expiresAt" AS "expiresAt"
      FROM "credential_grants" g
      LEFT JOIN "employee" e
        ON g."subjectKind" = 'employee' AND g."subjectId" = e."id"::text
      WHERE g."credentialId" = $1
        AND g."revokedAt" IS NULL
        AND (g."expiresAt" IS NULL OR g."expiresAt" > $2)
      ORDER BY g."expiresAt" ASC NULLS LAST, g."createdAt" DESC
      LIMIT $3
      `,
      [credentialId, now.toISOString(), IMPACT_QUERY_LIMIT],
    )) as RawActiveGrantRow[];

    if (!Array.isArray(rows)) return [];
    return rows.map((row) => {
      const displayName =
        row.subjectKind === "employee"
          ? row.employeeName?.trim() || row.subjectId
          : `${row.subjectKind}:${row.subjectId}`;
      return {
        grantId: row.grantId,
        employeeId: row.subjectId,
        employeeName: displayName,
        expiresAt: toIsoOrNull(row.expiresAt),
      };
    });
  }

  private async queryMcpServers(
    credentialId: string,
  ): Promise<CredentialImpactMcpServerDto[]> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        s."id" AS "serverId",
        s."name" AS "name",
        s."enabled" AS "enabled"
      FROM "mcp_client_servers" s
      WHERE s."credentialId" = $1
      ORDER BY s."enabled" DESC, s."name" ASC
      LIMIT $2
      `,
      [credentialId, IMPACT_QUERY_LIMIT],
    )) as RawMcpServerRow[];

    if (!Array.isArray(rows)) return [];
    return rows.map((row) => ({
      serverId: row.serverId,
      name: row.name,
      enabled: Boolean(row.enabled),
    }));
  }
}
