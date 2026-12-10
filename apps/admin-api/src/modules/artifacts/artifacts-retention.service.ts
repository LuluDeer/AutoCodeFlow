import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository } from "typeorm";
import * as fs from "fs";
import * as path from "path";
import {
  ARTIFACT_TMP_STALE_MS,
  getArtifactRootDir,
  isArtifactTmpName,
} from "./artifacts.constants";
import { TaskExecution } from "../task/entities/task-execution.entity";
// ARTIFACTS-INDEX-46: 产物索引表（TTL 清理与 jsonb 清单列同批回收）。
import { ExecutionArtifactRow } from "./entities/execution-artifact.entity";
// ARCH-31 §5: cron 维护任务统一 Leader 门禁（@Optional——既有单测直接 new
// 装配时 gate 缺席 → null → 门禁不生效，先例同 TracingService）。
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";

/**
 * FEAT-05：执行产物 TTL 清理（搭车日志保留期策略）。
 *
 * 产物文件落在 `uploads/artifacts/<execId>/`。NETOPT-8⑦ 起磁盘与 DB 清单
 * **同步回收**：磁盘目录按 `LOG_RETENTION_DAYS`（configuration.logRetention.days，
 * 默认 30）删除「目录内最新文件 mtime 早于保留期」（A-10：此前取最旧 mtime，
 * 长执行的近期产物被连坐清除）的产物子目录后，同一批 execId 的
 * DB 清单列（task_executions.artifacts）同步置空——此前磁盘独立回收而清单列
 * 随执行行 90d 保留，30-90 天窗口内执行详情仍列产物但下载 404。
 *
 * best-effort：单目录清理失败只记日志跳过，绝不阻断其余目录，也不影响主流程；
 * DB 侧失败只 warn，不回滚已完成的磁盘回收（磁盘已回收是事实），但同一 chunk
 * 的两个 DB 写要么整批提交、要么整批不写，绝不半写。多实例并发删除幂等
 * （rm -rf 已删目录 no-op）。
 *
 * DL-1：同一 chunk 的「jsonb 清单列置空 + 索引行删除」放进**同一事务**。此前
 * 两个 try/catch 各自 best-effort、互不感知，而磁盘已 rm -rf（不可逆）——一侧
 * 成功一侧失败会留下「详情列产物但下载 404」/「索引已删但 jsonb 仍列」的长期
 * 不一致，且只 warn 没人看。现在任一侧失败 ⇒ 整 chunk 回滚 ⇒ 两个 DB 写同进
 * 同退，失败可见（warn 带 chunk 大小与首个 id，并说明 DB 未清、下轮重试）。
 * DL-2：产物根下的目录名在进 IN() 前必须过 uuid 形状校验——task_executions.id
 * 是 uuid 列，混入任何非 UUID 目录名都会让 PG 抛 22P02，整 chunk（最多 1000
 * 行）在磁盘已删后每晚永久失败。
 * P2-3（本轮）：形状校验**前移到删除阶段**。此前先对 root 下所有过期目录
 * `rm -rf`、只在 DB 回收阶段过滤非 UUID——`LOG_ARTIFACT_DIR` 一旦指向共享/误配
 * 目录，root 下别人的过期子目录会被直接删除（不可逆），事后只剩一条 warn。
 * 现在只删除 UUID 形状目录（= 本模块的 execId），非 UUID **目录**跳过并汇总
 * warn 留证，非 UUID 普通文件照旧不在清理面（不告警，避免 .DS_Store 刷屏）。
 * 没有引入额外 marker 文件：删除判据已经是「目录名 == 本模块唯一会创建的
 * execId 形状」，marker 会让存量部署在升级后首轮上传前完全停止清理，且
 * marker 自身也会成为 root 下的非 UUID 条目——收益不抵复杂度（残余风险见
 * 报告：共享目录里恰好存在 UUID 形状子目录时仍会被当作产物目录）。
 * P2（Round 254）：每日清理顺带遍历 UUID 目录，best-effort 删除 mtime 超过
 * ARTIFACT_TMP_STALE_MS（24h）的 `.name.tmp-*` 上传残留（见 sweepStaleTmpFiles）。
 * P3（Round 255）：root 条目改用 lstatSync 做类型判定——UUID 形状的 symlink
 * 目录一律跳过并汇总 warn（不跟随、不删除链接本身），普通文件也显式跳过；
 * sweepStaleTmpFiles 对候选 tmp 同样先 lstat，symlink 不 unlink。这样即使 root
 * 下被放入指向外部目录的链接，也不会经由 `statSync` 跟随进入该目录，更不会
 * unlink 目标目录里的 `.tmp-*` 或 `rm -rf` 链接路径。
 */

@Injectable()
export class ArtifactsRetentionService {
  private readonly logger = new Logger(ArtifactsRetentionService.name);

  /** NETOPT-8⑦: 清单置空 UPDATE 的分批 IN 大小（PG 绑定参数余量内） */
  private static readonly ARTIFACTS_DB_SWEEP_CHUNK = 1000;

  /**
   * DL-2: 目录名即 execId，能否进 IN() 取决于是否与 task_executions.id
   * （uuid 列）同形。非 UUID 形状的值会让 PG 在解析绑定参数时报 22P02
   * （invalid input syntax for type uuid），使整个 chunk 失败。
   */
  private static readonly UUID_SHAPE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  constructor(
    private readonly configService: ConfigService,
    // ARCH-31 §5: 多实例下 @Cron 维护任务仅 cron Leader 执行（@Global 恒提供）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    // NETOPT-8⑦: 清盘后同步置空 task_executions.artifacts 清单列。
    // @Optional 同 leaderGate 先例——既有单测装配未提供时为 null，退化为
    // 仅磁盘清理（旧行为）。
    @Optional()
    @InjectRepository(TaskExecution)
    private readonly execRepo: Repository<TaskExecution> | null = null,
    // ARTIFACTS-INDEX-46: 同批删除 execution_artifacts 索引行（与 jsonb 清单列
    // 双轨恒同宽）。@Optional 同上先例——缺失时仅清 jsonb（降级为旧行为）。
    @Optional()
    @InjectRepository(ExecutionArtifactRow)
    private readonly artifactIndexRepo: Repository<ExecutionArtifactRow> | null = null,
    // DL-1: 双轨两个写的同一事务载体（DataSource 由 TypeOrmModule.forRoot 全局
    // 提供，无需改模块）。@Optional 同 leaderGate 先例——既有单测直接 new 装配
    // 未提供时退化为「先删索引行、成功后再置空 jsonb」的降级顺序（见
    // sweepChunkDb），语义上同样是整 chunk 不半写。
    @Optional()
    private readonly dataSource: DataSource | null = null,
  ) {}

  private resolveRetentionDays(): number {
    const parsed = this.configService.get<number>("logRetention.days");
    if (typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    return 30;
  }

  @Cron("0 45 3 * * *")
  async handleDailyCleanup(): Promise<void> {
    // ARCH-31 §5: 多实例下仅 cron Leader 执行（下同，详见 LeaderGateService）
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    try {
      const removed = await this.cleanupExpiredArtifacts();
      if (removed > 0) {
        this.logger.log(`FEAT-05: 清理 ${removed} 个过期产物目录`);
      }
    } catch (err) {
      this.logger.error(
        `FEAT-05: 产物 TTL 清理失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 返回被删除的子目录数。now 可注入以便测试。 */
  async cleanupExpiredArtifacts(now: Date = new Date()): Promise<number> {
    const root = getArtifactRootDir();
    if (!fs.existsSync(root)) return 0;
    const retentionDays = this.resolveRetentionDays();
    const nowMs = now.getTime();
    const cutoffMs = nowMs - retentionDays * 86_400_000;

    let removed = 0;
    // P2（本轮）：本轮清掉的崩溃遗留上传 tmp 数（只用于日志；返回值仍是目录数）。
    let removedTmpFiles = 0;
    let entries: string[] = [];
    // NETOPT-8⑦: 本轮被清盘的 execId（目录名即执行 id）——清盘后同步置空
    // 这些执行的 DB artifacts 清单列
    const removedExecIds: string[] = [];
    // P2-3（本轮）：root 下被跳过的非 UUID **目录**（汇总 warn，不逐条刷屏）。
    const skippedNonUuidDirs: string[] = [];
    // P3（Round 255）：root 下被跳过的符号链接条目（无论名字是否 UUID 形状）。
    // 一律不跟随、不删除链接本身，汇总一条 warn 留证（不逐条刷屏）。
    const skippedSymlinkEntries: string[] = [];
    try {
      entries = fs.readdirSync(root);
    } catch (err) {
      this.logger.warn(
        `FEAT-05: 无法读取产物根目录: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    }

    for (const entry of entries) {
      const dir = path.join(root, entry);
      try {
        // P3（Round 255）：root 条目一律用 lstat 做类型判定，绝不跟随链接。
        // `statSync` 会跟随 symlink：root 下若出现 UUID 形状的链接目录，旧实现
        // 会按目标目录的 mtime 判断过期、甚至进入 sweepStaleTmpFiles 把目标
        // 目录里的 `.tmp-*` unlink 掉（或对链接路径 rm）。lstat 下 symlink 一律
        // 跳过并汇总 warn：不跟随、不删除链接本身，链接目标完全不受影响。
        const entryStat = fs.lstatSync(dir);
        if (entryStat.isSymbolicLink()) {
          skippedSymlinkEntries.push(entry);
          continue;
        }
        // 非目录条目（普通文件）从来不在清理面：显式跳过，避免对文件路径做
        // readdir/rm 之类的目录操作（.DS_Store / 运维笔记等不告警）。
        if (!entryStat.isDirectory()) continue;
        // P2-3（本轮）：**删除阶段**就只考虑 UUID 形状的目录名（= 本模块的
        // execId）。旧实现是「先 rm -rf，再在 DB 回收阶段过滤非 UUID」：一旦
        // LOG_ARTIFACT_DIR 指到共享/误配目录，root 下**所有**过期子目录（别的
        // 服务的数据）都会在删除阶段被递归删掉，事后只剩一句「非 UUID 已清盘」
        // 的 warn——数据已经没了。形状校验前移到删除面后，非 UUID 条目连
        // rm 都不会碰到。
        if (!ArtifactsRetentionService.UUID_SHAPE.test(entry)) {
          // 非 UUID **目录**才是「根目录可能指错」的信号，汇总留证。
          skippedNonUuidDirs.push(entry);
          continue;
        }
        // A-10: 过期判据用目录内**最新** mtime——此前取最旧 mtime，长执行
        // （运行数日，期间持续产出新产物）的目录因旧文件先行过期而被整目录
        // 连坐清除，近期产物一并丢失。最新 mtime 早于保留期 ⟺ 整目录在保留
        // 期内无任何更新，删除才安全。
        //
        // P2（Round 254 复核）：目录 mtime 必须在清理 tmp **之前**取。unlink
        // 目录项会刷新父目录 mtime；旧顺序「先 sweep tmp 再 newestMtimeMs」
        // 会让刚清过 tmp 的目录看起来「刚刚更新」，把已过期目录额外续命一轮。
        // 这里先取原始 dir mtime，且 newestMtimeMs 忽略 tmp 条目；tmp 清理放
        // 在**确认目录未过期之后**（过期目录直接整目录 rm，tmp 随之消失）。
        // 该 mtime 取自上面的 lstat（真实目录，无链接跟随）。
        const dirMtimeBefore = entryStat.mtimeMs;
        const newest = this.newestMtimeMs(dir, dirMtimeBefore);
        if (newest !== null && newest < cutoffMs) {
          await fs.promises.rm(dir, { recursive: true, force: true });
          removed++;
          removedExecIds.push(entry);
          continue;
        }
        // 未过期目录：best-effort 清理 mtime 超过 ARTIFACT_TMP_STALE_MS 的
        // `.name.tmp-*`（正在写的 tmp mtime 是新的，不会被误删）。
        removedTmpFiles += await this.sweepStaleTmpFiles(dir, nowMs);
      } catch (err) {
        // best-effort：跳过该目录，等下一轮。
        this.logger.debug(
          `FEAT-05: 跳过产物目录 ${entry}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (skippedSymlinkEntries.length > 0) {
      // P3：一条汇总 warn（数量 + 前 5 个名字），不逐条刷屏。
      const preview = skippedSymlinkEntries.slice(0, 5).join(", ");
      const suffix = skippedSymlinkEntries.length > 5 ? " …" : "";
      this.logger.warn(
        `FEAT-05: 产物根目录下 ${skippedSymlinkEntries.length} 个符号链接条目已跳过（不跟随、不删除链接本身，链接目标不受影响）：${preview}${suffix}`,
      );
    }

    if (skippedNonUuidDirs.length > 0) {
      // 一条汇总 warn（带数量与前 5 个名字）：逐条 warn 会让误配目录下成百上千
      // 个条目把日志刷爆，反而看不见「根目录指错了」这个结论。
      const preview = skippedNonUuidDirs.slice(0, 5).join(", ");
      const suffix = skippedNonUuidDirs.length > 5 ? " …" : "";
      this.logger.warn(
        `FEAT-05: 产物根目录下 ${skippedNonUuidDirs.length} 个非 UUID 子目录已跳过（不删除；目录名与 task_executions.id(uuid) 不同形，疑似 LOG_ARTIFACT_DIR 指向共享/误配目录）：${preview}${suffix}`,
      );
    }

    // DL-2：删除面已经只放行 UUID 形状的目录名，故 `removedExecIds` 全部与
    // task_executions.id（uuid 列）同形——此前「先删再过滤」的 DB 侧形状校验
    // 不再是必需的兜底，保留在删除面即可（非 UUID 条目根本没进 removedExecIds，
    // 不会出现 PG 22P02 让整 chunk 永久失败）。

    if (removedTmpFiles > 0) {
      this.logger.log(
        `FEAT-05: 清理 ${removedTmpFiles} 个崩溃遗留的产物临时文件（mtime 超过 ${ARTIFACT_TMP_STALE_MS / 3_600_000}h）`,
      );
    }

    // NETOPT-8⑦: 磁盘清盘后同步清 DB 清单——修复 30（磁盘 TTL）-90（DB 行）
    // 天窗口内「详情仍列产物但下载 404」的两侧不一致。DB 侧整体 best-effort：
    // 失败只 warn，不回滚已完成的磁盘回收（磁盘已回收是事实），但同一 chunk
    // 的两个写必须同进同退（DL-1，见 sweepChunkDb），失败样本留给下一轮。
    if (removedExecIds.length === 0) return removed;
    if (!this.execRepo && !this.artifactIndexRepo) return removed;

    for (
      let i = 0;
      i < removedExecIds.length;
      i += ArtifactsRetentionService.ARTIFACTS_DB_SWEEP_CHUNK
    ) {
      const chunk = removedExecIds.slice(
        i,
        i + ArtifactsRetentionService.ARTIFACTS_DB_SWEEP_CHUNK,
      );
      // 返回值仅用于日志可读性（成功/失败已在方法内 warn），此处不中断后续
      // chunk——每个 chunk 相互独立，一批失败不该连坐其余批。
      await this.sweepChunkDb(chunk);
    }

    return removed;
  }

  /**
   * DL-1: 同一 chunk 的「jsonb 清单列置空 + 索引行删除」同进同退。
   *
   * 为什么必须在一个事务里：磁盘目录此时已经 rm -rf（不可逆），两个 DB 写若
   * 各自 best-effort，一侧成功一侧失败就会留下「详情页列产物但下载 404」
   * 或「索引已删但 jsonb 仍列」的长期不一致，且旧实现只 warn 无人察觉。
   *
   * 失败语义：整 chunk 回滚 ⇒ 两个写都不生效 ⇒ DB 未清，warn 明说「下轮重试」
   * 并带 chunk 大小与首个 id（warn 级别 + 这两个字段是本条失败唯一的运维可见
   * 抓手）。注意：chunk 的 execId 来自本轮刚删掉的目录，若下轮目录已不在，
   * 这些 execId 不会再被枚举到——真正兜底的是执行行 90d retention（级联删索引
   * 行）。故这里不做「自动重试」的过度承诺，只保证 DB 两侧同进同退且失败可见。
   *
   * 降级（无 DataSource 的既有单测装配）：先删索引行，成功后再置空 jsonb，
   * 任一步失败即整 chunk 跳过（不写另一侧），用顺序换取「不半写」。
   */
  private async sweepChunkDb(chunk: string[]): Promise<boolean> {
    const first = chunk[0];
    if (this.dataSource && this.execRepo && this.artifactIndexRepo) {
      try {
        await this.dataSource.transaction(async (m) => {
          // adr-026-exempt: 只清 artifacts 这一个**清单列**（磁盘已回收后的登记清理），
          // 且只作用于「已被保留期判定过期并删目录」的执行行——90 天前的终态执行不再有新产物
          // 上传（上传要求执行仍在跑），故不存在与写者竞争的现实窗口。
          await m.update(TaskExecution, { id: In(chunk) }, { artifacts: null });
          // ARTIFACTS-INDEX-46: 索引表同批回收（双轨恒同宽——jsonb 置空的同一批
          // execId 的关系化行一并删除，否则 GET /artifacts 会列出已无文件的幽灵
          // 产物）。与上面的 UPDATE 同事务：任一侧失败整批回滚。
          await m.delete(ExecutionArtifactRow, { executionId: In(chunk) });
        });
        return true;
      } catch (err) {
        this.logger.warn(
          `DL-1: 清空产物清单列/索引行的事务失败，整 chunk 已回滚、DB 未清，下轮重试（chunk=${chunk.length}, first=${first}）: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return false;
      }
    }

    // 降级路径顺序钉死：先删索引行（GET /artifacts 读面先收敛，不再列幽灵
    // 产物），成功后再置空 jsonb；任一步失败即不推进，另一侧保持原样。
    if (this.artifactIndexRepo) {
      try {
        await this.artifactIndexRepo.delete({ executionId: In(chunk) });
      } catch (err) {
        this.logger.warn(
          `ARTIFACTS-INDEX-46: 删除产物索引行失败，本 chunk 已跳过、DB 未清，下轮重试（chunk=${chunk.length}, first=${first}）: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return false;
      }
    }
    if (this.execRepo) {
      try {
        // adr-026-exempt: 与事务分支同一判据——只清 artifacts 这一个**清单列**，且
        // 只作用于「已被保留期判定过期并删目录」的执行行；90 天前的终态执行不再有
        // 新产物上传（上传要求执行仍在跑），故不存在与写者竞争的现实窗口。索引行
        // 已在上面同批删除，这里失败即整 chunk 不推进（return false），不做半写。
        await this.execRepo.update({ id: In(chunk) }, { artifacts: null });
      } catch (err) {
        this.logger.warn(
          `FEAT-05: 清空产物清单列失败，本 chunk 已跳过、DB 未清，下轮重试（chunk=${chunk.length}, first=${first}）: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return false;
      }
    }
    return true;
  }

  /**
   * P2（本轮）：清理一个 execId 目录内挂死/崩溃遗留的上传临时文件。
   *
   * 只认 `.name.tmp-*` 形态（`ARTIFACT_TMP_NAME_RE`）且 mtime 早于
   * now - ARTIFACT_TMP_STALE_MS（24h）的**普通文件**：
   *  - 正式产物名不允许前导点（SAFE_ARTIFACT_NAME_RE），不会误伤正式产物；
   *  - 正在写的 tmp mtime 是刚刚（一次 100MB 内存写最多秒级），24h 阈值远大于
   *    任何正常上传耗时，不会误删在写文件；
   *  - P3（Round 255）：**入口先 `lstatSync(dir)`**——root 条目在循环里 lstat
   *    之后、真正进入本方法之前若被替换成 symlink，这里直接返回 0，绝不跟随；
   *    非目录同样返回 0（TOCTOU 纵深防御）；
   *  - 候选条目先 `lstatSync`，`isSymbolicLink()` 一律跳过（不 unlink）——
   *    否则 `statSync` 会跟随链接并把**目标目录**里的旧文件当成本目录的 tmp
   *    删掉；
   *  - 单文件 lstat/unlink 失败只跳过（best-effort），不影响目录级 TTL 判断。
   *
   * 返回清理的文件数（仅用于日志）。
   */
  private async sweepStaleTmpFiles(
    dir: string,
    nowMs: number,
  ): Promise<number> {
    const cutoffMs = nowMs - ARTIFACT_TMP_STALE_MS;
    let entries: string[];
    try {
      // P3（Round 255 复核）：入口再 lstat 一次，防「root 循环 lstat 通过后、
      // 调用前被替换成 symlink」的 TOCTOU——不跟随、不清理任何东西。
      const dirStat = fs.lstatSync(dir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return 0;
      entries = fs.readdirSync(dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const entry of entries) {
      if (!isArtifactTmpName(entry)) continue;
      try {
        const file = path.join(dir, entry);
        // P3：绝不跟随 symlink——lstat 下 symlink 的 isFile() 为 false，这里
        // 显式先判 isSymbolicLink()，语义更清楚，也防止未来有人放宽 isFile 判断。
        const st = fs.lstatSync(file);
        if (st.isSymbolicLink()) continue;
        if (!st.isFile() || st.mtimeMs >= cutoffMs) continue;
        await fs.promises.unlink(file);
        removed += 1;
      } catch {
        // best-effort：可能已被同轮其他实例删除/权限不足，跳过即可。
      }
    }
    return removed;
  }

  /**
   * A-10: 目录内最新文件 mtime（毫秒）；空目录/不可读回退目录自身 mtime。
   * 判据语义：目录内最近一次产物落盘时间早于保留期才过期——新旧产物混合的
   * 目录因新产物而整体保留（此前取最旧 mtime 会把近期产物连坐清除）。
   *
   * P3（Round 255 复核）：目录自身与每个子项都用 `lstatSync` 判定，symlink
   * 子项一律跳过（不参与「最新 mtime」）——否则链接目标的新 mtime 会伪造
   * 「目录最近有产物更新」，让本应过期的目录无限续命。
   */
  private newestMtimeMs(dir: string, dirMtimeBefore?: number): number | null {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    // 目录 mtime 用调用方在 sweep 前取的快照（若提供）：unlink tmp 会刷新它。
    let newest = dirMtimeBefore ?? st.mtimeMs;
    for (const f of fs.readdirSync(dir)) {
      // tmp 是未完成上传的中间态，不是「产物更新」——不能延长目录保留期。
      if (isArtifactTmpName(f)) continue;
      const fst = fs.lstatSync(path.join(dir, f));
      // P3：symlink 不参与 mtime 判断（不跟随、不把链接目标的 mtime 当产物）。
      if (fst.isSymbolicLink()) continue;
      if (fst.mtimeMs > newest) newest = fst.mtimeMs;
    }
    return newest;
  }
}
