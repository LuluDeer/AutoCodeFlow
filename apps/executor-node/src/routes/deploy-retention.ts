/**
 * 部署 release 的保留/回收（E-12 retention）与 `current` 软链解析——从
 * `routes/deploy.ts` 原样迁出。
 *
 * 为什么单独成文件：`deploy.ts` 顶在体量棘轮上限（R6·task-27 要在 `startApp`
 * 的 spawn 边界补一个可注入的停机闸），而这段逻辑只依赖 fs/path，与部署
 * 状态机（runningApps/daemonSpecs）无关。**判据与文案逐字未改**——搬迁不是
 * 重构；`deploy.ts` 保留 re-export，既有导入路径不变。
 */
import * as path from 'path';
import * as fs from 'fs';
import { logger } from '../logger';

/**
 * 5c：readlink 结果 → releaseKey（相对 releases/ 的 POSIX 形态）。
 *
 * 新两段布局下 current 指向 releases/<version>/<deploymentId>，readlink 的
 * basename 只剩 deploymentId（版本段丢失）——必须取**相对 releases/ 的两段**。
 * 兼容期旧单段布局（basename 即完整 releaseKey）同样归一：相对路径无 '/' 时
 * 原样返回。返回值供 pruneOldReleases（豁免 current 指向组）与
 * restoreCurrentRelease（回滚目标）使用，两者都需要能定位 releases/ 下的真实
 * 目录，相对形态对两种布局都成立（path.join(releasesDir, key) 深度自适配）。
 */
export function readCurrentTarget(currentLink: string, releasesDir?: string): string | null {
  try {
    if (fs.existsSync(currentLink) && fs.lstatSync(currentLink).isSymbolicLink()) {
      const target = fs.readlinkSync(currentLink);
      if (!releasesDir) return target;
      const rel = path.relative(releasesDir, path.resolve(path.dirname(currentLink), target));
      // 相对路径逃出 releases/（异常软链）→ 不归一，交由调用方当无 current 处理。
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      // 新两段：'<version>/<deploymentId>'；旧单段：'<version>-<deploymentId>'。
      // 统一转 POSIX 分隔符，Windows junction 的 readlink 也得到 '/' 形态。
      return rel.split(path.sep).join('/');
    }
  } catch (err: any) {
    logger.warn(`[deploy] Failed to read current release link: ${err.message}`);
  }
  return null;
}


// E-12（DEEP_REVIEW 0ef3bbe）: 应用部署的 releases 历史永不回收。
// 每次升级都新增 apps/<appId>/releases/<version>/<deploymentId>/（含完整
// node_modules/venv），工作目录清理又把 'apps' 整体列入保护名单，旧 release 与
// daemon 的 app.log 都无任何回收路径，磁盘无界增长。下面补 retention：
//   · releases 目录按**版本组**裁剪到 KEEP_VERSIONS 个（组内全保），
//     current 指向的组豁免；旧单段目录同批参与淘汰（自然迁移，不搬目录）。
//
// 5c（§9.7）：容量语义从 KEEP_RELEASES=5（5 个 release 目录）改为
// KEEP_VERSIONS=3（3 个版本组 × 每组全部部署目录）。同版本多部署行不再
// 共享前缀歧义、retained 语义按版本归组。env 可配（.env.example 同步，B-6）。
const KEEP_VERSIONS = Math.min(
  Math.max(parseKeepVersionsEnv(), 1),
  50,
);

/** EXECUTOR_KEEP_VERSIONS 解析：非正整数回落默认 3（对齐 config.ts 的
 *  parsePositiveIntEnv 语义：NaN/0/负数/小数一律非法，绝不透传畸形值）。 */
function parseKeepVersionsEnv(): number {
  const raw = (process.env.EXECUTOR_KEEP_VERSIONS ?? '').trim();
  if (raw === '') return 3;
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    logger.warn(`[EXECUTOR_KEEP_VERSIONS] 非法值 "${raw}"（需正整数）——回落默认 3`);
    return 3;
  }
  return v;
}
// P1-8 的日志尾部读取/截断/组装已迁到 `deploy-app-log.ts`（R6·task-27：本文件
// 顶在体量棘轮上限，把这段纯函数搬出去腾位置）。这里 re-export 保持既有导入
// 路径不变（deploy-log-tail.spec.ts 与 startApp 的失败上报都从这里取）。
export {
  readAppLogTail,
  truncateStatusMessage,
  buildFailedExitMessage,
} from './deploy-app-log';

/**
 * 5c（§9.7）后按**版本组**裁剪 releases/ 历史（E-12 语义的第二代）：
 *
 * · 新两段布局：releases/<version>/<deploymentId>/ → <version> 是组，组内
 *   部署目录**全保**（同版本重复部署的历史都在）；
 * · 旧单段布局（迁移窗口）：releases/<version>-<deploymentId>/ 每个目录
 *   自成一组，与版本组同批按 mtime 新旧参与淘汰——**旧目录不搬**（搬运活
 *   目录有删改竞态，评审 §9.4 红线），靠自然淘汰迁移；
 * · current 指向的组**豁免**（无论多旧都不删——回滚保活的语义与上一代一致）；
 * · 保留最新 keepVersions-1 个其他组 + current 组，合计 ≤ keepVersions 组。
 *
 * 返回被删的绝对目录数组（组删除时逐目录记录）。Best-effort：任何扫描/删除
 * 失败只 warn，绝不抛。
 */
export function pruneOldReleases(
  releasesDir: string,
  currentLink: string,
  keepVersions: number = KEEP_VERSIONS,
): string[] {
  const removed: string[] = [];
  try {
    if (!fs.existsSync(releasesDir)) return removed;
    // current 指向项的 releaseKey（相对 releases/，两段或单段）→ 所属组名。
    // 组 = releases/ 下的直接子目录：两段布局是 <version>，单段是目录本身。
    // 无论多旧，current 组一律豁免。
    const currentTarget = readCurrentTarget(currentLink, releasesDir);
    const currentGroup = currentTarget ? currentTarget.split('/')[0] : null;

    const entries = fs.readdirSync(releasesDir, { withFileTypes: true });
    const groups = entries
      .filter((e) => e.isDirectory())
      .map((e) => {
        const full = path.join(releasesDir, e.name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          mtime = 0;
        }
        return { name: e.name, full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime); // newest first

    // 保留集合：current 组 + 最新 (keepVersions-1) 个其他组，合计 ≤ keepVersions。
    const survivors = new Set<string>(currentGroup ? [currentGroup] : []);
    for (const g of groups) {
      if (survivors.size >= keepVersions) break;
      survivors.add(g.name);
    }

    for (const g of groups) {
      if (survivors.has(g.name)) continue;
      // 旧单段布局：删该目录本身即整组；新两段布局：删 <version>/ 组目录。
      // 两者形态一致（releases/ 直接子目录），一条 rmSync 覆盖两种布局。
      try {
        fs.rmSync(g.full, { recursive: true, force: true });
        removed.push(g.full);
      } catch (err: any) {
        logger.warn(`[deploy] retention: failed to remove old release group ${g.full}: ${err.message}`);
      }
    }
  } catch (err: any) {
    logger.warn(`[deploy] retention scan failed for ${releasesDir}: ${err.message}`);
  }
  return removed;
}

