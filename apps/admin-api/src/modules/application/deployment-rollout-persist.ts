import { Logger } from "@nestjs/common";
import { In, type Repository } from "typeorm";
import { AppDeployment, RolloutState } from "./entities/app-deployment.entity";
import { DeploymentRollout } from "./entities/deployment-rollout.entity";
import { parseManifestHealthCheck } from "./dto/rollout.dto";
import type { RolloutBatch } from "./app-deployment-rollout.collaborator";

/** X-10：批次终态集合（cursor 统计 / 续推过滤 / 台账收口用）。 */
const TERMINAL_ROLLOUT_STATES: RolloutState[] = [
  RolloutState.PROMOTED,
  RolloutState.FAILED,
  RolloutState.ROLLED_BACK,
];

/** 推进器重建 / 续推所需的协作者侧能力（由灰度编排协作者自身实现并回传，避免仓储反向耦合）。 */
export interface RolloutPersistHelpers {
  /** 本地 Map 是否已持有该应用批次（持有者实例跳过，不重复驱动）。 */
  hasRolloutBatch(appId: string): boolean;
  /** 把重建出的批次注册进本地工作集。 */
  registerRolloutBatch(appId: string, batch: RolloutBatch): void;
  /** 排首个推进 tick（毫秒延迟）。 */
  scheduleRolloutTick(appId: string, delayMs: number): void;
  /** 该应用在途（pending/probing）部署行。 */
  findInFlightRolloutRows(appId: string): Promise<AppDeployment[]>;
  /** 解析应用 manifest 的健康探测声明（宽松解析，非法=null）。 */
  resolveHealthCheck(
    appId: string,
  ): Promise<ReturnType<typeof parseManifestHealthCheck>>;
}

/**
 * X-10：应用灰度批次台账持久化（`deployment_rollouts`）。
 *
 * 进程内 Map 仍是工作集；DB 行是重启后续推的事实源，`app_deployments.rolloutMeta`
 * 保留为读面缓存，本类不替代它。仓储缺席（既有单测直接装配）或 DB 抖动时全部 fail-open：
 * 只 warn，纯内存批次路径逐字节不变。
 *
 * 游标 `cursor` = 已到达终态的目标数：重启后续推只处理尚未终态的目标，
 * `[0, cursor)` 不重复下发。
 */
export class DeploymentRolloutPersist {
  constructor(
    private readonly repo: Repository<DeploymentRollout> | null,
    private readonly logger: Logger,
  ) {}

  /** 台账行游标：已到达终态的目标数。 */
  private async computeCursor(batch: RolloutBatch): Promise<number> {
    if (!this.repo) return 0;
    const targetIds = [...batch.upgradedIds, ...batch.promotedIds];
    if (targetIds.length === 0) return 0;
    let rows: AppDeployment[] = [];
    try {
      rows =
        (await this.repo.manager
          .getRepository(AppDeployment)
          .find({ where: { id: In(targetIds) } })) ?? [];
    } catch {
      return 0;
    }
    const terminal = new Set(TERMINAL_ROLLOUT_STATES);
    return rows.filter((r) => terminal.has(r.rolloutState as RolloutState))
      .length;
  }

  /** 批次创建 / 推进时 upsert 台账行（fail-open）。 */
  async upsert(batch: RolloutBatch, state: string): Promise<void> {
    if (!this.repo) return;
    try {
      const targetIds = [...batch.upgradedIds, ...batch.promotedIds];
      const existing = await this.repo.findOne({
        where: { batchId: batch.batchId },
      });
      const row: DeploymentRollout =
        existing ??
        this.repo.create({
          batchId: batch.batchId,
          applicationId: batch.applicationId,
        });
      row.strategy = batch.strategy;
      row.percentage = batch.percentage;
      row.targetIds = targetIds;
      row.upgradedIds = [...batch.upgradedIds];
      row.promotedIds = [...batch.promotedIds];
      row.state = state;
      row.cursor = await this.computeCursor(batch);
      if (!row.startedAt) row.startedAt = new Date();
      if (!TERMINAL_ROLLOUT_STATES.includes(state as RolloutState)) {
        row.finishedAt = null;
      }
      await this.repo.save(row);
    } catch (err: unknown) {
      this.logger.warn(
        `persistBatchRow failed for ${batch.batchId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** 按在途部署行推导批次状态并 upsert（推进 tick 复用；避免协作者最长函数再增长）。 */
  async syncFromRows(
    batch: RolloutBatch,
    rows: AppDeployment[],
  ): Promise<void> {
    const state = rows.some((r) => r.rolloutState === RolloutState.PROBING)
      ? RolloutState.PROBING
      : RolloutState.PENDING;
    await this.upsert(batch, state);
  }

  /** 批次终态收口：写 state / cursor / finishedAt。 */
  async markTerminal(batch: RolloutBatch, state: string): Promise<void> {
    if (!this.repo) return;
    try {
      const row = await this.repo.findOne({
        where: { batchId: batch.batchId },
      });
      if (!row) return;
      row.targetIds = [...batch.upgradedIds, ...batch.promotedIds];
      row.upgradedIds = [...batch.upgradedIds];
      row.promotedIds = [...batch.promotedIds];
      row.state = state;
      row.cursor = await this.computeCursor(batch);
      row.finishedAt = new Date();
      // adr-026-exempt: W43-G 应用灰度批次推进由 leader 门禁的 @Cron("*/10 * * * * *") 单实例驱动，markTerminal 同进程串行无并发写者；findOne→save 需整体写 cursor/finishedAt 快照
      await this.repo.save(row);
    } catch (err: unknown) {
      this.logger.warn(
        `markBatchTerminal failed for ${batch.batchId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** 从台账行重建内存批次（接管实例：hydrated=false，允许驱动定时器 / 探测）。 */
  private async rebuild(
    persisted: DeploymentRollout,
    helpers: RolloutPersistHelpers,
  ): Promise<RolloutBatch | null> {
    const rows = await helpers.findInFlightRolloutRows(persisted.applicationId);
    if (rows.length === 0) return null;
    const roleOf = (r: AppDeployment) =>
      (r.rolloutMeta as Record<string, any> | null)?.role;
    const healthCheck = await helpers.resolveHealthCheck(
      persisted.applicationId,
    );
    return {
      batchId: persisted.batchId,
      applicationId: persisted.applicationId,
      strategy: persisted.strategy === "all" ? "all" : "canary",
      percentage:
        typeof persisted.percentage === "number" ? persisted.percentage : 50,
      healthCheck,
      upgradedIds: rows
        .filter((r) => roleOf(r) !== "promoted")
        .map((r) => r.id),
      promotedIds: rows
        .filter((r) => roleOf(r) === "promoted")
        .map((r) => r.id),
      startedAt: persisted.startedAt
        ? new Date(persisted.startedAt).getTime()
        : Date.now(),
      timer: null,
      tickTimer: null,
      hydrated: false,
      probedIds: new Set<string>(),
    };
  }

  /**
   * 10s 推进器扫描体：拾取台账在途行，本地未持有的重建内存批次并排首个 tick。
   * 已在本地 Map 的批次跳过；重建不出在途行的残留行标记终态 failed，避免被反复拾取。
   */
  async resumeActive(helpers: RolloutPersistHelpers): Promise<void> {
    if (!this.repo) return;
    let persistedRows: DeploymentRollout[];
    try {
      persistedRows = await this.repo.find({
        where: {
          state: In([RolloutState.PENDING, RolloutState.PROBING]),
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `resumePersistedBatches scan failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return;
    }
    for (const persisted of persistedRows) {
      if (helpers.hasRolloutBatch(persisted.applicationId)) continue;
      const batch = await this.rebuild(persisted, helpers);
      if (!batch) {
        await this.markTerminal(
          {
            batchId: persisted.batchId,
            applicationId: persisted.applicationId,
            strategy: persisted.strategy as "canary" | "all",
            percentage: persisted.percentage,
            healthCheck: null,
            upgradedIds: persisted.upgradedIds ?? [],
            promotedIds: persisted.promotedIds ?? [],
            startedAt: persisted.startedAt
              ? new Date(persisted.startedAt).getTime()
              : Date.now(),
            timer: null,
            tickTimer: null,
          },
          RolloutState.FAILED,
        );
        continue;
      }
      helpers.registerRolloutBatch(persisted.applicationId, batch);
      helpers.scheduleRolloutTick(persisted.applicationId, 5_000);
      this.logger.log(
        `Resumed rollout batch ${persisted.batchId} for app ${persisted.applicationId} ` +
          `from persisted state (cursor=${persisted.cursor})`,
      );
    }
  }
}
