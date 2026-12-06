import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { existsSync, readdirSync, statSync } from "fs";
import * as fs from "fs";
import * as path from "path";
import { Repository } from "typeorm";

import { AgentMedia } from "./entities/agent-media.entity";
import { getAgentMediaRootDir } from "./sop-media.service";
// ARCH-31 §5: cron 维护任务统一 Leader 门禁（@Optional——既有单测直接 new
// 装配时 gate 缺席 → null → 门禁不生效，先例同 ArtifactsRetentionService）。
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";

/**
 * P7b 残差补齐：Agent 媒体 TTL 清理。
 *
 * ## 为什么必须有
 * 媒体回传（截图/录屏）单文件可达 100MB，sop-media 的头注写着「assignmentId
 * 分层让 30 天保留清理按目录整删」——但清理服务从未落地，媒体随指派无限
 * 累积。roadmap §11 的决策是「媒体存储 + 7 天保留」，本服务兑现它。
 *
 * ## 形态（对齐 ArtifactsRetentionService 的维护任务先例）
 * · 每日一次 @Cron + LeaderGateService 门禁（多实例不重复删）；
 * · 目录粒度回收：`<assignmentId>/` 内**最新**文件 mtime 早于保留期 →
 *   整目录删除 + 同 assignmentId 的 DB 行删除（磁盘与清单同步，不留
 *   「下载 404」的僵尸行）。判据刻意取最新而非最旧 mtime：A-10 在
 *   artifacts-retention 已实测——按最旧 mtime 会让持续回传媒体的长指派被
 *   首份旧文件连坐，当晚连同刚上传的新鲜截图/录屏及其 DB 行一起删掉；
 *   uploadMedia 对指派状态不设限（澄清期 blocked 正是要发截图的场景），
 *   这个窗口真实存在。取最新 mtime 只在「目录内所有文件均已超期」时回收，
 *   保守方向与数据治理一致；
 * · best-effort：单目录失败只记日志跳过，绝不阻断其余目录；删除幂等。
 * · 保留期：`AGENT_MEDIA_RETENTION_DAYS`（默认 7，roadmap §11 决策值；
 *   ARCH-27——经 configuration.ts 的 agent.mediaRetentionDays 收口后读取，
 *   键在 app.module Joi 注册）。
 */
@Injectable()
export class AgentMediaRetentionService {
  private readonly logger = new Logger(AgentMediaRetentionService.name);

  constructor(
    // ARCH-31 §5: 多实例下 @Cron 维护任务仅 cron Leader 执行
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @InjectRepository(AgentMedia)
    private readonly mediaRepo: Repository<AgentMedia>,
    private readonly config: ConfigService,
  ) {}

  private resolveRetentionDays(): number {
    // F-5b（ARCH-27 收口）: 此前裸读 env 键 "AGENT_MEDIA_RETENTION_DAYS"
    // 绕过配置中心（typo 静默回退且 configuration.ts 未映射）。现读收口后的
    // agent.mediaRetentionDays（configuration.ts 含默认 7 与非法值回退），
    // 此处仅保留一层防御性兜底（ConfigService 缺席该节的单测装配）。
    const raw = this.config.get<number>("agent.mediaRetentionDays");
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 7;
  }

  @Cron("0 15 3 * * *")
  async handleDailyCleanup(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    try {
      const removed = await this.cleanupExpiredMedia();
      if (removed > 0) {
        this.logger.log(
          `Agent media retention: 清理 ${removed} 个过期指派媒体目录`,
        );
      }
    } catch (err) {
      this.logger.error(
        `Agent media retention failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 返回被删除的指派媒体目录数。now 可注入以便测试。 */
  async cleanupExpiredMedia(now: Date = new Date()): Promise<number> {
    const root = getAgentMediaRootDir();
    if (!existsSync(root)) return 0;
    const cutoffMs = now.getTime() - this.resolveRetentionDays() * 86_400_000;

    let removed = 0;
    let entries: string[] = [];
    try {
      entries = readdirSync(root);
    } catch (err) {
      this.logger.warn(
        `无法读取媒体根目录: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    }

    for (const entry of entries) {
      const dir = path.join(root, entry);
      try {
        if (!statSync(dir).isDirectory()) continue;
        const newest = this.newestMtimeMs(dir);
        if (newest !== null && newest < cutoffMs) {
          await fs.promises.rm(dir, { recursive: true, force: true });
          // 磁盘已回收 → DB 行同步删（目录名即 assignmentId 的分层结构）
          await this.mediaRepo.delete({ assignmentId: entry });
          removed++;
        }
      } catch (err) {
        // best-effort：跳过该目录，等下一轮
        this.logger.debug(
          `跳过媒体目录 ${entry}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return removed;
  }

  /**
   * 目录内**最新**文件 mtime（毫秒）；空目录/不可读回退目录自身 mtime。
   *
   * 与 artifacts-retention 的 A-10 同款口径：目录粒度回收的判据必须是
   * 「整目录在保留期内无任何更新」，任一新鲜文件都足以让目录继续存活。
   * 旧版取最旧 mtime，长指派里新回传的媒体会被首份旧文件连坐删除。
   */
  private newestMtimeMs(dir: string): number | null {
    const st = statSync(dir);
    if (!st.isDirectory()) return null;
    // 只看**文件** mtime：目录自身 mtime 会被删旧文件/chmod 等无关操作刷新，
    // 混进来会把已整体超期的目录的保留期无端续一轮。空目录无文件可判定，
    // 才回退目录自身 mtime（既有语义不变）。
    let newest: number | null = null;
    for (const f of readdirSync(dir)) {
      const fst = statSync(path.join(dir, f));
      if (newest === null || fst.mtimeMs > newest) newest = fst.mtimeMs;
    }
    return newest ?? st.mtimeMs;
  }
}
