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
import { APPROVAL_POLICY_SNAPSHOT_CODES } from "../../common/errors/catalog/approval-policy-snapshot-codes";
import { renderTemplate } from "../../common/errors/error-code-def";
import { AgentApproval } from "../agent/entities/agent-approval.entity";
import { AgentSession } from "../agent/entities/agent-session.entity";
import {
  computeApprovalPolicyFingerprint,
  isValidPolicyFingerprint,
  type ApprovalPolicyFingerprintInput,
} from "./approval-policy-snapshot.util";
import {
  ApprovalPolicySnapshot,
  type ApprovalPolicySnapshotKind,
  type ApprovalPolicySnapshotPayload,
} from "./entities/approval-policy-snapshot.entity";
import type {
  ApprovalPolicySnapshotListDto,
  ApprovalPolicySnapshotRecordDto,
  ApprovalPolicySnapshotVerifyDto,
  ApprovalPolicySnapshotViewDto,
} from "./dto/approval-policy-snapshot.dto";

/** 证据域业务异常：与域错误码分片同形（errorCode / status / message）。 */
export class ApprovalPolicySnapshotError extends Error {
  readonly status: number;
  readonly errorCode: keyof typeof APPROVAL_POLICY_SNAPSHOT_CODES;

  constructor(code: keyof typeof APPROVAL_POLICY_SNAPSHOT_CODES) {
    const def = APPROVAL_POLICY_SNAPSHOT_CODES[code];
    super(renderTemplate(def.zh, null));
    this.status = def.status;
    this.errorCode = code;
    this.name = "ApprovalPolicySnapshotError";
    Object.setPrototypeOf(this, ApprovalPolicySnapshotError.prototype);
  }
}

/**
 * W11-2 审批策略指纹与漂移复查服务。
 *
 * ## 授权口径
 * - ADMIN 或该审批 session 的创建者可见；其余与不存在同形 404
 *   `APPROVAL_POLICY_SNAPSHOT_NOT_FOUND`（写端点越权显式 403
 *   `APPROVAL_POLICY_SNAPSHOT_FORBIDDEN`）；
 * - verify 端点 ADMIN-only（`@Roles(ADMIN)` + service assertAdmin 双保险）。
 *
 * ## 指纹与只追加语义
 * `record` 对审批单身份四元组（`policyFingerprint + scope + toolName +
 * argsDigest`）算 canonical sha256：
 *  - 同 approvalKey 无 policy_snapshot → 追加一行 `policy_snapshot`；
 *  - 同 approvalKey 已有相同指纹 → 幂等，不重复写；
 *  - 同 approvalKey 已有不同指纹 → 追加 `policy_snapshot` + `drift_detected`；
 *    `drift_detected` 的 `policyJson` 只记 `previousHash` / `currentHash`，不含正文。
 *
 * 审计走 `@Optional()` AuditService，fail-open（失败只 warn）。
 */
@Injectable()
export class ApprovalPolicySnapshotService {
  private readonly logger = new Logger(ApprovalPolicySnapshotService.name);

  constructor(
    @InjectRepository(ApprovalPolicySnapshot)
    private readonly snapshots: Repository<ApprovalPolicySnapshot>,
    @InjectRepository(AgentApproval)
    private readonly approvals: Repository<AgentApproval>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 记录当前审批策略指纹；同 approvalKey 指纹漂移时追加 drift_detected。
   *
   * `policy` 缺省从 `agent_approvals` 行读取；调用方也可显式传入四元组
   * （例如 decideOne 在审批决定落库后按审批单行直接记证据）。
   */
  async record(
    approvalKey: string,
    policy?: Partial<ApprovalPolicyFingerprintInput> | null,
    actorUserId?: string | null,
    user?: AuthUser | null,
  ): Promise<ApprovalPolicySnapshotRecordDto> {
    const approval = await this.loadApprovalForWrite(approvalKey, user);
    const input = this.resolvePolicyInput(approval, policy);
    const fingerprint = computeApprovalPolicyFingerprint(input);

    const existing = await this.snapshots.find({
      where: { approvalKey },
      order: { createdAt: "ASC", id: "ASC" },
    });
    const snapshots = existing.filter(
      (row) => row.snapshotKind === "policy_snapshot",
    );
    const latest = snapshots[snapshots.length - 1];

    if (latest && latest.policyFingerprint === fingerprint) {
      return {
        fingerprint,
        driftDetected: false,
        snapshotId: latest.id,
      };
    }

    const previousHash = latest?.policyFingerprint ?? null;
    const driftDetected = previousHash !== null;
    const actor = actorUserId ?? (user ? String(user.id) : null);
    const sessionId = approval?.sessionId ?? null;

    const stored = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ApprovalPolicySnapshot);
      const snapshotRow = await repo.save(
        repo.create({
          approvalKey,
          sessionId,
          policyFingerprint: fingerprint,
          snapshotKind: "policy_snapshot",
          policyJson: {
            ...input,
          } satisfies ApprovalPolicySnapshotPayload,
          actorUserId: actor,
        }),
      );
      let driftRow: ApprovalPolicySnapshot | null = null;
      if (driftDetected) {
        driftRow = await repo.save(
          repo.create({
            approvalKey,
            sessionId,
            policyFingerprint: fingerprint,
            snapshotKind: "drift_detected",
            policyJson: {
              previousHash,
              currentHash: fingerprint,
            } satisfies ApprovalPolicySnapshotPayload,
            actorUserId: actor,
          }),
        );
        await this.writeAudit(
          user,
          "approval_policy.drift_detected",
          approvalKey,
          {
            previousHash,
            currentHash: fingerprint,
            snapshotId: driftRow.id,
          },
        );
      }
      return { snapshotRow, driftRow };
    });

    await this.writeAudit(user, "approval_policy.snapshot", approvalKey, {
      fingerprint,
      driftDetected,
      snapshotId: stored.snapshotRow.id,
    });
    return {
      fingerprint,
      driftDetected,
      snapshotId: stored.snapshotRow.id,
    };
  }

  /** ADMIN 校验：approvalKey 当前落库策略指纹与 expectedFingerprint 是否一致。 */
  async verify(
    user: AuthUser,
    approvalKey: string,
    expectedFingerprint: string,
  ): Promise<ApprovalPolicySnapshotVerifyDto> {
    if (user.role !== UserRole.ADMIN) {
      throw new ApprovalPolicySnapshotError(
        "APPROVAL_POLICY_SNAPSHOT_FORBIDDEN",
      );
    }
    if (!isValidPolicyFingerprint(expectedFingerprint)) {
      throw new ApprovalPolicySnapshotError(
        "APPROVAL_POLICY_SNAPSHOT_INVALID_FINGERPRINT",
      );
    }
    const approval = await this.approvals.findOne({
      where: { approvalKey },
    });
    if (!approval) {
      throw new ApprovalPolicySnapshotError(
        "APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND",
      );
    }
    const rows = await this.snapshots.find({ where: { approvalKey } });
    const snapshotRows = rows.filter(
      (row) => row.snapshotKind === "policy_snapshot",
    );
    const currentFingerprint =
      snapshotRows[snapshotRows.length - 1]?.policyFingerprint ?? null;
    return {
      matched: currentFingerprint === expectedFingerprint,
      currentFingerprint,
      expectedFingerprint,
      snapshotCount: snapshotRows.length,
      driftCount: rows.filter((row) => row.snapshotKind === "drift_detected")
        .length,
    };
  }

  /** 分页读取证据链（时间正序）；ADMIN 或该审批 session 的创建者可见，其余 404。 */
  async list(
    user: AuthUser,
    approvalKey: string,
    query: {
      page?: number;
      pageSize?: number;
      snapshotKind?: ApprovalPolicySnapshotKind;
    } = {},
  ): Promise<ApprovalPolicySnapshotListDto> {
    await this.loadApprovalForRead(user, approvalKey);

    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const where = query.snapshotKind
      ? { approvalKey, snapshotKind: query.snapshotKind }
      : { approvalKey };
    const [rows, total] = await this.snapshots.findAndCount({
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

  // ── 内部辅助 ──────────────────────────────────────────────────────────────

  private resolvePolicyInput(
    approval: AgentApproval | null,
    policy?: Partial<ApprovalPolicyFingerprintInput> | null,
  ): ApprovalPolicyFingerprintInput {
    return {
      policyFingerprint:
        policy?.policyFingerprint !== undefined
          ? policy.policyFingerprint
          : (approval?.policyFingerprint ?? null),
      scope:
        policy?.scope !== undefined ? policy.scope : (approval?.scope ?? null),
      toolName:
        policy?.toolName !== undefined
          ? policy.toolName
          : (approval?.toolName ?? null),
      argsDigest:
        policy?.argsDigest !== undefined
          ? policy.argsDigest
          : (approval?.argsDigest ?? null),
    };
  }

  private async isSessionCreator(
    user: AuthUser | null | undefined,
    sessionId: string | null,
  ): Promise<boolean> {
    if (!user || !sessionId) return false;
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    const createdBy = session?.createdBy;
    if (!createdBy) return false;
    const candidates = [
      `user:${user.id}`,
      `user:${user.username}`,
      String(user.id),
      user.username,
    ];
    return candidates.includes(createdBy);
  }

  private async loadApprovalForRead(
    user: AuthUser,
    approvalKey: string,
  ): Promise<AgentApproval> {
    const approval = await this.approvals.findOne({ where: { approvalKey } });
    if (
      !approval ||
      (user.role !== UserRole.ADMIN &&
        !(await this.isSessionCreator(user, approval.sessionId)))
    ) {
      throw new ApprovalPolicySnapshotError(
        "APPROVAL_POLICY_SNAPSHOT_NOT_FOUND",
      );
    }
    return approval;
  }

  private async loadApprovalForWrite(
    approvalKey: string,
    user?: AuthUser | null,
  ): Promise<AgentApproval | null> {
    const approval = await this.approvals.findOne({ where: { approvalKey } });
    if (!approval) {
      throw new ApprovalPolicySnapshotError(
        "APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND",
      );
    }
    if (
      user &&
      user.role !== UserRole.ADMIN &&
      !(await this.isSessionCreator(user, approval.sessionId))
    ) {
      throw new ApprovalPolicySnapshotError(
        "APPROVAL_POLICY_SNAPSHOT_FORBIDDEN",
      );
    }
    return approval;
  }

  private toView(row: ApprovalPolicySnapshot): ApprovalPolicySnapshotViewDto {
    return {
      id: row.id,
      approvalKey: row.approvalKey,
      sessionId: row.sessionId ?? null,
      policyFingerprint: row.policyFingerprint,
      snapshotKind: row.snapshotKind as ApprovalPolicySnapshotKind,
      policyJson: row.policyJson ?? {},
      actorUserId: row.actorUserId ?? null,
      createdAt: row.createdAt,
    };
  }

  private async writeAudit(
    user: AuthUser | null | undefined,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit || !user) return;
    try {
      await this.audit.log({
        action,
        resource: "approval_policy_snapshot",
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
