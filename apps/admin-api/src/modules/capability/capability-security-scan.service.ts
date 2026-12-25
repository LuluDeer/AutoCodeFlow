import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuditService } from "../audit/audit.service";
import { Capability } from "./entities/capability.entity";
import { CapabilityVersion } from "./entities/capability-version.entity";
import {
  scanCapabilityManifest,
  type SkillScanFinding,
  type SkillScanState,
} from "./skill-security-scan.util";

/** 审计请求方身份，与 CapabilityVersionActor 同口径。 */
export interface CapabilitySecurityScanActor {
  id?: number;
  username?: string;
}

/** 内容安全扫描读模型（GET 与 run-on-demand 共用）。 */
export interface CapabilitySecurityScanView {
  capabilityId: string;
  versionId: string;
  version: string;
  scanState: SkillScanState;
  scanFindings: SkillScanFinding[];
}

/**
 * Wave 19 / w19-skill-scan：能力版本内容安全扫描的 on-demand 服务。
 *
 * - `getScan` 只读 `capability_versions.scanState/scanFindings`（不重算）；
 * - `runScan` 用 `scanCapabilityManifest(version.manifest)` 重算并**落库**，然后
 *   回读读模型；blocked 也照常落库（这是「标记 blocked 不可发布」的审计证据）。
 *
 * 发布链路的阻断在 CapabilityVersionService.publish 内联调用同一个纯函数；
 * 本服务是该判据的独立读写入口（不改发布事务）。
 */
@Injectable()
export class CapabilitySecurityScanService {
  private readonly logger = new Logger(CapabilitySecurityScanService.name);

  constructor(
    @InjectRepository(CapabilityVersion)
    private readonly versions: Repository<CapabilityVersion>,
    @InjectRepository(Capability)
    private readonly capabilities: Repository<Capability>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** GET 读面：返回库里的最近一次扫描结论（未扫过 = 默认 clean / []）。 */
  async getScan(
    capabilityId: string,
    versionId: string,
  ): Promise<CapabilitySecurityScanView> {
    const row = await this.requireVersion(capabilityId, versionId);
    return this.toView(row);
  }

  /** POST run-on-demand：重扫该版本 manifest，保存 scanState/scanFindings 并返回。 */
  async runScan(
    capabilityId: string,
    versionId: string,
    actor?: CapabilitySecurityScanActor,
  ): Promise<CapabilitySecurityScanView> {
    const row = await this.requireVersion(capabilityId, versionId);
    const result = scanCapabilityManifest(row.manifest);
    // adr-026-exempt: 安全扫描结果按主键覆盖刚读到的版本行，无状态机并发
    await this.versions.update(
      { id: row.id },
      { scanState: result.state, scanFindings: result.findings },
    );
    const updated = {
      ...row,
      scanState: result.state,
      scanFindings: result.findings,
    } as CapabilityVersion;
    await this.writeAudit(
      "capability.version.security_scan",
      capabilityId,
      actor,
      {
        versionId: row.id,
        version: row.version,
        scanState: result.state,
        findingCount: result.findings.length,
        blocked: result.findings.filter((f) => f.severity === "blocked").length,
      },
    );
    return this.toView(updated);
  }

  private toView(row: CapabilityVersion): CapabilitySecurityScanView {
    return {
      capabilityId: row.capabilityId,
      versionId: row.id,
      version: row.version,
      scanState: row.scanState ?? "clean",
      scanFindings: Array.isArray(row.scanFindings) ? row.scanFindings : [],
    };
  }

  private async requireVersion(
    capabilityId: string,
    versionId: string,
  ): Promise<CapabilityVersion> {
    if (typeof capabilityId !== "string" || capabilityId.length === 0) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "capabilityId must be a non-empty string",
      });
    }
    if (typeof versionId !== "string" || versionId.length === 0) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "versionId must be a non-empty string",
      });
    }
    const cap = await this.capabilities.findOne({
      where: { id: capabilityId },
    });
    if (!cap) throw new AppError(ErrorCode.CAPABILITY_NOT_FOUND);
    const row = await this.versions.findOne({
      where: { id: versionId, capabilityId: cap.id },
    });
    if (!row) {
      throw new AppError(ErrorCode.CAPABILITY_VERSION_NOT_FOUND, {
        capabilityId: cap.id,
        version: versionId,
      });
    }
    return row;
  }

  private async writeAudit(
    action: string,
    resourceId: string,
    actor: CapabilitySecurityScanActor | undefined,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action,
        resource: "capability",
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `[CapabilitySecurityScanService] audit write failed for ${action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
