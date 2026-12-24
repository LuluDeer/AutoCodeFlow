import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { COMPLIANCE_EVIDENCE_CODES } from "../../common/errors/catalog/compliance-evidence-codes";
import { renderTemplate } from "../../common/errors/error-code-def";
import { ComplianceChecksError } from "./compliance-checks.errors";
import {
  computeTemplateFingerprint,
  isValidTemplateVersionHash,
  type TemplateFingerprintItem,
} from "./compliance-evidence.util";
import {
  ComplianceCheckEvidence,
  type ComplianceEvidencePayload,
  type ComplianceEvidenceType,
} from "./entities/compliance-evidence.entity";
import { ComplianceCheckRun } from "./entities/compliance-check-run.entity";
import { ComplianceCheckTemplate } from "./entities/compliance-check-template.entity";
import type {
  ComplianceEvidenceListDto,
  ComplianceEvidenceSnapshotDto,
  ComplianceEvidenceVerifyDto,
  ComplianceEvidenceViewDto,
  CreateComplianceEvidenceNoteDto,
  ListComplianceEvidenceQueryDto,
} from "./dto/compliance-evidence.dto";

/** 证据域业务异常：与 `ComplianceChecksError` 同形（errorCode / message / params）。 */
class ComplianceEvidenceError extends Error {
  readonly status: number;
  readonly errorCode: keyof typeof COMPLIANCE_EVIDENCE_CODES;

  constructor(code: keyof typeof COMPLIANCE_EVIDENCE_CODES) {
    const def = COMPLIANCE_EVIDENCE_CODES[code];
    super(renderTemplate(def.zh, null));
    this.status = def.status;
    this.errorCode = code;
    this.name = "ComplianceEvidenceError";
    Object.setPrototypeOf(this, ComplianceEvidenceError.prototype);
  }
}

/**
 * W9-8 合规巡检策略指纹与证据链服务。
 *
 * ## 授权口径
 * - 所有写端点（snapshot / notes）：`@WriteGuard("compliance-evidence",
 *   { scope: "authenticated" })` 声明登录门控；service 内校验运行归属
 *   （发起人或 ADMIN），越权显式 403 `COMPLIANCE_EVIDENCE_FORBIDDEN`。
 * - 证据链读端点：发起人或 ADMIN 可见，其余与不存在同形 404
 *   `COMPLIANCE_EVIDENCE_NOT_FOUND`。
 * - 校验端点：ADMIN-only（`GET` 类端点按既有约定用 `@Roles(UserRole.ADMIN)`
 *   门控 + service assertAdmin 双保险）。
 *
 * ## 指纹与只追加语义
 * `snapshot` 计算当前模板 items + severity 的 canonical sha256：
 *  - 同 run 无 policy_snapshot → 追加一条 `policy_snapshot`；
 *  - 同 run 已有相同 hash 的 snapshot → 幂等，不重复写；
 *  - 同 run 已有不同 hash 的 snapshot → 追加一条 `policy_snapshot` 与一条
 *    `drift_detected`（后者的 payload 记 `previousHash` / `currentHash`）。
 *
 * 审计走 `@Optional()` AuditService，fail-open（失败只 warn）。
 */
@Injectable()
export class ComplianceEvidenceService {
  private readonly logger = new Logger(ComplianceEvidenceService.name);

  constructor(
    @InjectRepository(ComplianceCheckEvidence)
    private readonly evidence: Repository<ComplianceCheckEvidence>,
    @InjectRepository(ComplianceCheckRun)
    private readonly runs: Repository<ComplianceCheckRun>,
    @InjectRepository(ComplianceCheckTemplate)
    private readonly templates: Repository<ComplianceCheckTemplate>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 记录当时模板策略指纹；同 run 指纹漂移时追加 drift_detected。 */
  async snapshot(
    user: AuthUser,
    runId: string,
  ): Promise<ComplianceEvidenceSnapshotDto> {
    const run = await this.loadRunForWrite(user, runId);
    const template = await this.templates.findOne({
      where: { id: run.templateId },
    });
    const items: readonly TemplateFingerprintItem[] = template?.items ?? [];
    const hash = computeTemplateFingerprint(items);

    const existing = await this.evidence.find({
      where: { runId },
      order: { createdAt: "ASC", id: "ASC" },
    });
    const snapshots = existing.filter(
      (row) => row.evidenceType === "policy_snapshot",
    );
    const latest = snapshots[snapshots.length - 1];

    if (latest && latest.templateVersionHash === hash) {
      return { hash, driftDetected: false, evidenceId: latest.id };
    }

    const previousHash = latest?.templateVersionHash ?? null;
    const driftDetected = previousHash !== null;
    const stored = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ComplianceCheckEvidence);
      const snapshotRow = await repo.save(
        repo.create({
          runId,
          templateId: run.templateId,
          templateVersionHash: hash,
          evidenceType: "policy_snapshot",
          payload: {
            templateId: run.templateId,
            itemCount: items.length,
            severityCounts: countSeverities(items),
          } satisfies ComplianceEvidencePayload,
          actorUserId: String(user.id),
        }),
      );
      let driftRow: ComplianceCheckEvidence | null = null;
      if (driftDetected) {
        driftRow = await repo.save(
          repo.create({
            runId,
            templateId: run.templateId,
            templateVersionHash: hash,
            evidenceType: "drift_detected",
            payload: {
              previousHash,
              currentHash: hash,
            } satisfies ComplianceEvidencePayload,
            actorUserId: String(user.id),
          }),
        );
        await this.writeAudit(
          user,
          "compliance_evidence.drift_detected",
          runId,
          {
            templateId: run.templateId,
            previousHash,
            currentHash: hash,
            evidenceId: driftRow.id,
          },
        );
      }
      return { snapshotRow, driftRow };
    });

    await this.writeAudit(user, "compliance_evidence.snapshot", runId, {
      templateId: run.templateId,
      hash,
      driftDetected,
      evidenceId: stored.snapshotRow.id,
    });
    return {
      hash,
      driftDetected,
      evidenceId: stored.snapshotRow.id,
    };
  }

  /** 追加一条结论备注证据。 */
  async addNote(
    user: AuthUser,
    runId: string,
    dto: CreateComplianceEvidenceNoteDto,
  ): Promise<ComplianceEvidenceViewDto> {
    const run = await this.loadRunForWrite(user, runId);
    const note = (dto.note ?? "").trim();
    if (!note || note.length > 2000) {
      throw new ComplianceEvidenceError("COMPLIANCE_EVIDENCE_INVALID_HASH");
    }
    const evidenceRef = (dto.evidenceRef ?? "").trim() || null;
    const hash = await this.currentHash(run.templateId);

    const row = await this.evidence.save(
      this.evidence.create({
        runId,
        templateId: run.templateId,
        templateVersionHash: hash,
        evidenceType: "result_note",
        payload: { note, evidenceRef } satisfies ComplianceEvidencePayload,
        actorUserId: String(user.id),
      }),
    );
    await this.writeAudit(user, "compliance_evidence.note", runId, {
      templateId: run.templateId,
      evidenceId: row.id,
      hasEvidenceRef: evidenceRef !== null,
    });
    return this.toView(row);
  }

  /** 分页读取证据链（时间正序）；越权与不存在同形 404。 */
  async list(
    user: AuthUser,
    runId: string,
    query: Partial<ListComplianceEvidenceQueryDto> = {},
  ): Promise<ComplianceEvidenceListDto> {
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run || !this.isRunVisible(user, run)) {
      throw new ComplianceEvidenceError("COMPLIANCE_EVIDENCE_NOT_FOUND");
    }

    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const where = query.evidenceType
      ? { runId, evidenceType: query.evidenceType }
      : { runId };
    const [rows, total] = await this.evidence.findAndCount({
      where,
      order: { createdAt: "ASC", id: "ASC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** ADMIN 校验：run 当前模板指纹是否与 expectedHash 一致。 */
  async verify(
    user: AuthUser,
    runId: string,
    expectedHash: string,
  ): Promise<ComplianceEvidenceVerifyDto> {
    if (user.role !== UserRole.ADMIN) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_FORBIDDEN");
    }
    if (!isValidTemplateVersionHash(expectedHash)) {
      throw new ComplianceEvidenceError("COMPLIANCE_EVIDENCE_INVALID_HASH");
    }
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run) {
      throw new ComplianceEvidenceError("COMPLIANCE_EVIDENCE_RUN_NOT_FOUND");
    }
    const currentHash = await this.currentHash(run.templateId);
    const rows = await this.evidence.find({ where: { runId } });
    return {
      matched: currentHash === expectedHash,
      currentHash,
      expectedHash,
      snapshotCount: rows.filter(
        (row) => row.evidenceType === "policy_snapshot",
      ).length,
      driftCount: rows.filter((row) => row.evidenceType === "drift_detected")
        .length,
    };
  }

  // ── 内部辅助 ──────────────────────────────────────────────────────────────

  private isRunVisible(user: AuthUser, run: ComplianceCheckRun): boolean {
    if (user.role === UserRole.ADMIN) return true;
    return run.startedByUserId === String(user.id);
  }

  private async loadRunForWrite(
    user: AuthUser,
    runId: string,
  ): Promise<ComplianceCheckRun> {
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run) {
      throw new ComplianceEvidenceError("COMPLIANCE_EVIDENCE_RUN_NOT_FOUND");
    }
    if (!this.isRunVisible(user, run)) {
      throw new ComplianceEvidenceError("COMPLIANCE_EVIDENCE_FORBIDDEN");
    }
    return run;
  }

  private async currentHash(templateId: string): Promise<string> {
    const template = await this.templates.findOne({
      where: { id: templateId },
    });
    return computeTemplateFingerprint(template?.items ?? []);
  }

  private toView(row: ComplianceCheckEvidence): ComplianceEvidenceViewDto {
    return {
      id: row.id,
      runId: row.runId,
      templateId: row.templateId,
      templateVersionHash: row.templateVersionHash,
      evidenceType: row.evidenceType as ComplianceEvidenceType,
      payload: row.payload ?? {},
      actorUserId: row.actorUserId ?? null,
      createdAt: row.createdAt,
    };
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "compliance_evidence",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }
}

function countSeverities(
  items: readonly TemplateFingerprintItem[],
): Record<string, number> {
  const counts: Record<string, number> = { low: 0, medium: 0, high: 0 };
  for (const item of items) {
    const key = String(item.severity ?? "unknown");
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
