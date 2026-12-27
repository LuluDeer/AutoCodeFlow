import { In, Not, type Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { Sop } from "./entities/sop.entity";
import { SopVersion } from "./entities/sop-version.entity";
import { SopAssignment } from "./entities/sop-assignment.entity";
import { resolveMaxRounds, type SopFrontMatter } from "./sop-frontmatter";
import { assertSopAssignable } from "./sop-state-guards.util";

export interface SopWriteRepos {
  sops: Repository<Sop>;
  versions?: Repository<SopVersion>;
  assignments: Repository<SopAssignment>;
}

type TxRepos = {
  sops: Repository<Sop>;
  versions: Repository<SopVersion>;
  assignments: Repository<SopAssignment>;
};

/**
 * R37-A1：SOP 行级写锁边界（`SELECT ... FOR UPDATE` 与状态判定/写入同事务）。
 *
 * 真仓储（`sops.manager.transaction`）里先以 `pessimistic_write` 锁住 SOP 行，
 * 再在锁内判定 status、计数/读版本、落指派或归档；assign 与 deprecate 共用
 * 同一把行锁，故「先归档后派单」与「先派单后归档」严格串行，堵住
 * 「读到 published → deprecate 提交 → assign 建单」以及「COUNT=0 → 新单插入 →
 * 归档提交留下活跃指派」两类交错。
 * 极简内存替身没有 manager.transaction，退回无锁路径——单测只证明分支语义，
 * 行锁并发由带锁替身单测与真 PG e2e 证明（同 project-access.service 先例）。
 */
export async function withSopWriteLock<T>(
  repos: SopWriteRepos,
  sopId: string,
  work: (tx: TxRepos, lockedSop?: Sop) => Promise<T>,
): Promise<T> {
  const manager = repos.sops.manager;
  if (typeof manager?.transaction !== "function") {
    return work(repos as TxRepos, undefined);
  }
  return manager.transaction(async (em) => {
    const sops = em.getRepository(Sop);
    const locked = await sops.findOne({
      where: { id: sopId },
      lock: { mode: "pessimistic_write" },
    });
    return work(
      {
        sops,
        versions: em.getRepository(SopVersion),
        assignments: em.getRepository(SopAssignment),
      },
      locked ?? undefined,
    );
  });
}

export interface SopAssignGuardInput {
  sopId: string;
  version?: string;
  executorId: string;
  parentSessionId?: string | null;
  assignedBy: string;
  initialProgressJson?: Record<string, unknown> | null;
}

/** 能力读取端口的最小形状（helper 不反向依赖 ExecutorService）。 */
export interface SopCapabilityReader {
  getAgentCapabilities(executorId: string): Promise<string[]>;
}

/** R37-A1：在 SOP 行锁内完成状态闸、版本读取、能力校验与指派落库。 */
export async function createAssignmentWithSopLock(
  repos: SopWriteRepos,
  executors: SopCapabilityReader,
  requireCapabilities: (capabilities: string[], fm: SopFrontMatter) => void,
  input: SopAssignGuardInput,
): Promise<{ savedAssignment: SopAssignment; sop: Sop; version: string }> {
  return withSopWriteLock(repos, input.sopId, async (tx, lockedSop) => {
    const sop =
      lockedSop ?? (await tx.sops.findOne({ where: { id: input.sopId } }));
    if (!sop) {
      throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId: input.sopId });
    }
    assertSopAssignable(sop);
    const version = input.version ?? sop.currentVersion;
    const v = await tx.versions.findOne({
      where: { sopId: sop.id, version },
    });
    if (!v) {
      throw new AppError(ErrorCode.SOP_VERSION_NOT_FOUND, {
        slug: sop.slug,
        version,
      });
    }
    const fm = v.frontMatterJson as unknown as SopFrontMatter;
    const capabilities = await executors.getAgentCapabilities(input.executorId);
    requireCapabilities(capabilities, fm);
    const assignment = tx.assignments.create({
      sopId: sop.id,
      sopVersion: version,
      targetExecutorId: input.executorId,
      status: "assigned",
      maxRounds: resolveMaxRounds(fm),
      parentSessionId: input.parentSessionId ?? null,
      assignedBy: input.assignedBy,
      progressJson: input.initialProgressJson ?? null,
    });
    const savedAssignment = await tx.assignments.save(assignment);
    return { savedAssignment, sop, version };
  });
}

/** R37-A1：与 assign 共用行锁，锁内 COUNT 与 status UPDATE 之间不可能插入新指派。 */
export async function deprecateSopWithLock(
  repos: SopWriteRepos,
  sopId: string,
): Promise<Sop> {
  return withSopWriteLock(repos, sopId, async (tx, lockedSop) => {
    const sop = lockedSop ?? (await tx.sops.findOne({ where: { id: sopId } }));
    if (!sop) {
      throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId });
    }
    if (sop.status === "deprecated") {
      throw new AppError(ErrorCode.SOP_ALREADY_DEPRECATED, { slug: sop.slug });
    }
    // 未结束的指派 = assigned / in_progress / blocked / stalled（completed /
    // failed / cancelled 是终态）。用 COUNT 而不是取全量——指派可能很多。
    const activeAssignments = await tx.assignments.count({
      where: {
        sopId: sop.id,
        status: In(["assigned", "in_progress", "blocked", "stalled"]),
      },
    });
    if (activeAssignments > 0) {
      throw new AppError(ErrorCode.SOP_ARCHIVE_HAS_ACTIVE_ASSIGNMENTS, {
        slug: sop.slug,
        count: activeAssignments,
      });
    }
    // 条件写：以「当前不是 deprecated」为谓词，并发归档只有一个能成功。
    const updated = await tx.sops.update(
      { id: sop.id, status: Not("deprecated") },
      { status: "deprecated" },
    );
    if (!updated.affected) {
      throw new AppError(ErrorCode.SOP_ALREADY_DEPRECATED, { slug: sop.slug });
    }
    sop.status = "deprecated";
    return sop;
  });
}
