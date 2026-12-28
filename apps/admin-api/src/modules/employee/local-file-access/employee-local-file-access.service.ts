import { createHash, timingSafeEqual } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { AppError } from "../../../common/errors/app-error";
import { Cron } from "@nestjs/schedule";
import { DataSource, QueryFailedError, Raw, type EntityManager } from "typeorm";
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { RefreshToken } from "../../auth/entities/refresh-token.entity";
import { Node } from "../../node/entities/node.entity";
import { hashMachineToken } from "../../node/node.service";
import { User } from "../../users/entities/user.entity";
import { AuditAction } from "../entities/audit-action.entity";
import {
  EmployeeLocalFileAccess,
  type EmployeeLocalFileAccessScope,
  type EmployeeLocalFileAccessState,
} from "./employee-local-file-access.entity";
import type {
  EmployeeLocalFileBindResponseDto,
  EmployeeLocalFileDecisionResponseDto,
  EmployeeLocalFileRequestResponseDto,
} from "./employee-local-file-access.dto";
import {
  authorizeLocalFileSession,
  LOCAL_FILE_CAPABILITY,
  LOCAL_FILE_READ_LOCK,
  type LocalFileSession,
} from "./employee-local-file-access-policy";

const REQUEST_LIFETIME_MS = 5 * 60 * 1000;
const NODE_TOKEN_MAX_LENGTH = 256;
const LOCK_NOT_AVAILABLE = "55P03";

type VerifiedRequest = {
  ticket: EmployeeLocalFileAccess;
  session: LocalFileSession;
  expiresAt: Date;
  nodeId: string;
  nodeTokenHash: string;
};

export interface EmployeeLocalFileUse {
  sessionId: string;
  employeeId: string;
  threadId: string;
  employeeName: string;
  personaPrompt: string | null;
}

@Injectable()
export class EmployeeLocalFileAccessService {
  private readonly logger = new Logger(EmployeeLocalFileAccessService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional() private readonly leaderGate?: LeaderGateService,
  ) {}

  async create(
    sessionId: string,
    user: AuthUser,
    scope: EmployeeLocalFileAccessScope = "file",
  ): Promise<EmployeeLocalFileRequestResponseDto> {
    if (scope !== "file" && scope !== "directory") {
      throw new AppError("VALIDATION_FAILED_NO_DETAIL");
    }
    return this.runTransaction(async (manager) => {
      const webSid = this.requireSid(user);
      const sessionVersion = await this.lockActiveAccount(manager, user);
      const loginExpiry = await this.lockLiveLogins(manager, user.id, [webSid]);
      const session = await authorizeLocalFileSession(manager, {
        sessionId,
        userId: user.id,
      });
      const now = await this.databaseTime(manager);
      const expiry = Math.min(
        loginExpiry,
        session.grantExpiry?.getTime() ?? Infinity,
      );
      if (expiry <= now.getTime())
        throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
      const expiresAt = new Date(
        Math.min(now.getTime() + REQUEST_LIFETIME_MS, expiry),
      );
      const repo = manager.getRepository(EmployeeLocalFileAccess);
      const ticket = await repo.save(
        repo.create({
          userId: user.id,
          sessionId,
          employeeId: session.employeeId,
          threadId: session.threadId,
          grantId: session.grantId,
          sessionVersion,
          webSid,
          state: "created",
          scope,
          expiresAt,
          consoleSid: null,
          nodeId: null,
          nodeTokenHash: null,
        }),
      );
      // 显式写 kind：write-guard-coverage 的静态对账只认两参形态，漏写
      // kind 会让「声明 ownership 却无落证方」在 CI 里假红。
      recordOwnershipAssertion("employee-local-file-access", "write");
      return {
        requestId: ticket.id,
        expiresAt: ticket.expiresAt.toISOString(),
      };
    });
  }

  async bind(
    requestId: string,
    user: AuthUser,
    nodeId: string,
    nodeToken: unknown,
  ): Promise<EmployeeLocalFileBindResponseDto> {
    return this.runWithForeignNodeAudit(requestId, user, nodeId, () =>
      this.runTransaction(async (manager) => {
        const request = await this.lockRequest(
          manager,
          requestId,
          user,
          nodeId,
          nodeToken,
          "created",
        );
        await this.advance(manager, request, "bound", {
          consoleSid: this.requireSid(user),
          nodeId: request.nodeId,
          nodeTokenHash: request.nodeTokenHash,
        });
        return {
          employeeName: request.session.employeeName,
          sessionId: request.ticket.sessionId,
        };
      }),
    );
  }

  async decide(
    requestId: string,
    user: AuthUser,
    nodeId: string,
    nodeToken: unknown,
    decision: "approve" | "deny",
  ): Promise<EmployeeLocalFileDecisionResponseDto> {
    if (decision !== "approve" && decision !== "deny")
      throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
    const approved = decision === "approve";
    const state = approved ? "approved" : "denied";
    return this.runWithForeignNodeAudit(requestId, user, nodeId, () =>
      this.runTransaction(async (manager) => {
        const request = await this.lockRequest(
          manager,
          requestId,
          user,
          nodeId,
          nodeToken,
          "bound",
        );
        await this.advance(manager, request, state);
        await manager.getRepository(AuditAction).insert({
          employeeId: request.session.employeeId,
          principalId: `user:${user.id}`,
          capabilityId: LOCAL_FILE_CAPABILITY,
          nodeId: request.ticket.nodeId,
          threadId: request.session.threadId,
          argsHash: createHash("sha256")
            .update(request.ticket.id)
            .digest("hex"),
          decision: approved ? "allow" : "deny",
          reasonCode: approved ? "LOCAL_FILE_APPROVED" : "LOCAL_FILE_DENIED",
          resultStatus: null,
          approvalId: null,
        });
        return { state };
      }),
    );
  }

  async consumeForUse(
    requestId: string,
    user: AuthUser,
    nodeId: string,
    nodeToken: unknown,
  ): Promise<EmployeeLocalFileUse> {
    return this.runWithForeignNodeAudit(requestId, user, nodeId, () =>
      this.runTransaction(async (manager) => {
        const request = await this.lockRequest(
          manager,
          requestId,
          user,
          nodeId,
          nodeToken,
          "approved",
        );
        await this.advance(manager, request, "consumed");
        return {
          sessionId: request.ticket.sessionId,
          employeeId: request.session.employeeId,
          threadId: request.session.threadId,
          employeeName: request.session.employeeName,
          personaPrompt: request.session.personaPrompt,
        };
      }),
    );
  }

  @Cron("17 * * * *")
  async deleteExpiredRequests(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("employee.localFileAccess.cleanup", this.logger, () =>
      this.dataSource.getRepository(EmployeeLocalFileAccess).delete({
        expiresAt: Raw((column) => `${column} <= clock_timestamp()`),
      }),
    );
  }

  private requireSid(user: AuthUser): string {
    if (
      !Number.isInteger(user.id) ||
      user.id < 1 ||
      typeof user.sid !== "string" ||
      !isUuidShape(user.sid)
    ) {
      throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
    }
    return user.sid;
  }

  private async lockActiveAccount(
    manager: EntityManager,
    user: AuthUser,
  ): Promise<number> {
    const account = await manager.getRepository(User).findOne({
      where: { id: user.id, isActive: true },
      select: { id: true, sessionVersion: true },
      lock: LOCAL_FILE_READ_LOCK,
    });
    // JwtStrategy returns the User entity plus the signed sid. Re-read the version under lock.
    const authenticatedVersion = (
      user as AuthUser & Pick<User, "sessionVersion">
    ).sessionVersion;
    if (!account || account.sessionVersion !== authenticatedVersion)
      throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
    return account.sessionVersion;
  }

  private async lockLiveLogins(
    manager: EntityManager,
    userId: number,
    sids: readonly string[],
  ): Promise<number> {
    const logins = manager.getRepository(RefreshToken);
    let expiry = Infinity;
    // Take each row in the same order for requests where web and console use distinct logins.
    for (const jti of [...new Set(sids)].sort()) {
      const login = await logins.findOne({
        where: {
          jti,
          userId,
          revoked: false,
          expiresAt: Raw((column) => `${column} > clock_timestamp()`),
        },
        select: { id: true, expiresAt: true },
        lock: LOCAL_FILE_READ_LOCK,
      });
      if (!login?.expiresAt) throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
      expiry = Math.min(expiry, login.expiresAt.getTime());
    }
    return expiry;
  }

  private async lockRequest(
    manager: EntityManager,
    requestId: string,
    user: AuthUser,
    nodeId: string,
    nodeToken: unknown,
    expected: EmployeeLocalFileAccessState,
  ): Promise<VerifiedRequest> {
    const consoleSid = this.requireSid(user);
    if (
      typeof nodeToken !== "string" ||
      nodeToken.length === 0 ||
      nodeToken.length > NODE_TOKEN_MAX_LENGTH
    ) {
      throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
    }
    const repo = manager.getRepository(EmployeeLocalFileAccess);
    const ticket = await repo.findOne({
      where: { id: requestId, userId: user.id },
      select: {
        id: true,
        userId: true,
        sessionId: true,
        employeeId: true,
        threadId: true,
        grantId: true,
        sessionVersion: true,
        webSid: true,
        consoleSid: true,
        nodeId: true,
        nodeTokenHash: true,
        state: true,
        expiresAt: true,
      },
      lock: { mode: "pessimistic_write" },
    });
    if (
      !ticket ||
      (ticket.consoleSid && ticket.consoleSid !== consoleSid) ||
      (ticket.nodeId && ticket.nodeId !== nodeId.toLowerCase())
    ) {
      throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
    }
    if (ticket.sessionVersion !== (await this.lockActiveAccount(manager, user)))
      throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
    const loginExpiry = await this.lockLiveLogins(manager, user.id, [
      ticket.webSid,
      consoleSid,
    ]);
    const node = await manager
      .getRepository(Node)
      .createQueryBuilder("node")
      .select([
        "node.id",
        "node.ownerUserId",
        "node.capabilityProfile",
        "node.deviceFingerprint",
        "node.machineTokenHash",
      ])
      .where(
        "node.id = :nodeId AND node.owner_user_id = :userId AND node.capability_profile = :profile AND node.status = :status",
        {
          nodeId,
          userId: user.id,
          profile: "personal",
          status: "online",
        },
      )
      .setLock(LOCAL_FILE_READ_LOCK.mode)
      .setOnLocked(LOCAL_FILE_READ_LOCK.onLocked)
      .getOne();
    const nodeTokenHash = hashMachineToken(nodeToken);
    if (
      !node ||
      !this.matchesHash(node.machineTokenHash, nodeTokenHash) ||
      (ticket.nodeId !== null &&
        !this.matchesHash(ticket.nodeTokenHash, nodeTokenHash))
    ) {
      throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
    }

    if (
      ticket.state !== expected ||
      ticket.expiresAt <= (await this.databaseTime(manager))
    ) {
      throw new AppError("EMPLOYEE_LOCAL_FILE_STATE_CONFLICT");
    }
    const session = await authorizeLocalFileSession(manager, {
      sessionId: ticket.sessionId,
      userId: user.id,
      ticket,
      node,
    });
    return {
      ticket,
      session,
      expiresAt: new Date(
        Math.min(
          ticket.expiresAt.getTime(),
          loginExpiry,
          session.grantExpiry?.getTime() ?? Infinity,
        ),
      ),
      nodeId: node.id,
      nodeTokenHash,
    };
  }

  private matchesHash(expected: string | null, supplied: string): boolean {
    if (!expected || !/^[0-9a-f]{64}$/.test(expected)) return false;
    return timingSafeEqual(
      Buffer.from(expected, "hex"),
      Buffer.from(supplied, "hex"),
    );
  }

  /**
   * C4：拿他人 personal 节点推进本地文件许可时，403 之外还必须留下可归因审计。
   *
   * 归属判定只认数据库事实：ticket 必须属于当前调用者，node 必须是
   * `capability_profile='personal'` 且 `owner_user_id != caller`。两条谓词任一
   * 不成立就不写审计——避免把「票据不存在 / 节点不存在」误记为越权，也避免
   * 凭调用方传入的 nodeId 伪造他人归属。审计最坏情况只 warn，不改变 403 结论。
   */
  private async recordForeignPersonalNodeDenial(
    requestId: string,
    user: AuthUser,
    nodeId: string,
  ): Promise<void> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT n."id" AS "nodeId",
                t."employee_id" AS "employeeId",
                t."thread_id" AS "threadId"
           FROM "node" n
           JOIN "employee_local_file_access" t
             ON t."id" = $1 AND t."user_id" = $2
          WHERE n."id" = $3
            AND n."capability_profile" = 'personal'
            AND n."owner_user_id" IS DISTINCT FROM $2
          LIMIT 1`,
        [requestId, user.id, nodeId],
      )) as Array<{
        nodeId: string;
        employeeId: string;
        threadId: string;
      }>;
      const row = rows[0];
      if (!row) return;
      await this.dataSource.getRepository(AuditAction).insert({
        employeeId: row.employeeId,
        principalId: `user:${user.id}`,
        capabilityId: LOCAL_FILE_CAPABILITY,
        nodeId: row.nodeId,
        threadId: row.threadId,
        argsHash: createHash("sha256")
          .update(`local-file-foreign-node:${requestId}`)
          .digest("hex"),
        decision: "deny",
        reasonCode: "NODE_OWNER_MISMATCH",
        resultStatus: null,
        approvalId: null,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `local-file foreign-node audit write failed for request ${requestId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async runWithForeignNodeAudit<T>(
    requestId: string,
    user: AuthUser,
    nodeId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err: unknown) {
      // AppError 构造函数会按状态码把原型换成 Nest 内置异常类（见 app-error.ts），
      // 因此这里用稳定业务码而非 `instanceof AppError` 判定。
      if (
        (err as { errorCode?: unknown } | null)?.errorCode ===
        "EMPLOYEE_LOCAL_FILE_DENIED"
      ) {
        await this.recordForeignPersonalNodeDenial(requestId, user, nodeId);
      }
      throw err;
    }
  }

  private async advance(
    manager: EntityManager,
    request: VerifiedRequest,
    state: EmployeeLocalFileAccessState,
    binding?: Pick<
      EmployeeLocalFileAccess,
      "consoleSid" | "nodeId" | "nodeTokenHash"
    >,
  ): Promise<void> {
    const result = await manager.getRepository(EmployeeLocalFileAccess).update(
      {
        id: request.ticket.id,
        state: request.ticket.state,
        expiresAt: Raw(
          (column) =>
            `${column} > clock_timestamp() AND CAST(:authorizationExpiry AS timestamptz) > clock_timestamp()`,
          {
            authorizationExpiry: request.expiresAt.toISOString(),
          },
        ),
      },
      { state, ...binding },
    );
    if (result.affected !== 1)
      throw new AppError("EMPLOYEE_LOCAL_FILE_STATE_CONFLICT");
    recordOwnershipAssertion("employee-local-file-access", "write");
  }

  private async databaseTime(manager: EntityManager): Promise<Date> {
    const [row] = await manager.query<{ now: Date }[]>(
      "SELECT clock_timestamp() AS now",
    );
    return row.now;
  }

  private async runTransaction<T>(
    fn: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(fn);
    } catch (error: unknown) {
      // Revocation and account deletion use different lock orders. An immediate conflict
      // releases our locks without delaying either path or masking other database errors.
      if (
        error instanceof QueryFailedError &&
        error.driverError?.code === LOCK_NOT_AVAILABLE
      ) {
        throw new AppError("EMPLOYEE_LOCAL_FILE_STATE_CONFLICT");
      }
      throw error;
    }
  }
}
