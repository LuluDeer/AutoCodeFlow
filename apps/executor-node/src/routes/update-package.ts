/**
 * POST /api/update-package
 *
 * Receive package push instructions from admin-api, download the new executor
 * package, verify its SHA-256, and report the result back to admin-api.
 *
 * E-43（DEEP_REVIEW 0ef3bbe）：本模块**不做自更新**。旧头注释自称
 * "extract and replace → self-update"，而实现只把制品落盘到
 * `<cwd>/.pkg-updates/<packageId>.<zip|tar.gz>` 后上报 `downloaded`——文案
 * 与行为不符，运维/UI 会以为执行器已就地升级（admin-web 推送弹窗同样写着
 * "完成自动更新"）。
 *
 * 取舍：本次只把**语义修正为与行为一致**（download-only），不实现真正的
 * 解包替换 + 重启。理由与风险：
 *  1) 就地替换自身运行目录需要「换码 + 重启 + 失败回滚」三段式，执行器当前
 *     没有 rollback 通道，一次坏制品会把整机队升级成不可用（P3 打磨项承担
 *     不起）；
 *  2) 制品格式无约定：downloadUrl 只区分 .tar/.zip，没有「执行器安装布局」
 *     契约（入口、依赖、bundle 形态都未定义），解包即替换等于猜；
 *  3) admin-api 的 push-result 契约（executor-package.controller.ts:345）
 *     只有 downloaded/failed 两个状态，本身也未表达「已应用」。
 *  真实升级仍走既有部署流水线：重新安装 artifact / 重跑 install-cmd。
 *  响应新增 `mode: 'download-only'` 让调用方（运维脚本/UI）可机器判定。
 *
 * P10：download-only 并非「无事实」——checksum 验证通过后写
 * .pkg-updates/manifests/<packageId>.json（原子 tmp+rename），重启后执行器
 * 仍知道自己装过什么，并经心跳 installedPackages 键上报中台。下载/校验失败
 * **不写**（manifest 是「校验通过的已安装事实」，半成品不算）；文件被删则
 * 事实消失，扫描时如实缺省。
 */
import { Router, Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { logger } from '../logger';
import { post } from '../admin-client';
import { config } from '../config';
import { downloadFile } from '../lib/download';
import { assertSafeHttpUrl } from '../lib/ssrf-guard';
import { isSafePathSegment } from '../safe-path';
// URL 脱敏（log-safe-url 先例，与 deploy.ts/execute.ts 的 redactUrl 同一正则）。
import { redactUrl } from '../redact-url';
// 日志注入：name/version/downloadUrl 均来自请求体，redactUrl 只去凭据，
// 不处理 \n/\r/\x1b 等控制字符，进单行日志前统一净化。
import { sanitizeLogText } from '../sanitize-log-text';
// P10（executor 包版本收敛）：checksum 验证通过后落 manifest，供心跳
// installedPackages 扫描（installed-packages.ts 是本文件落盘事实的读面）。
import {
  invalidateInstalledPackagesCache,
  writePackageManifest,
} from '../installed-packages';

export const updatePackageRouter = Router();

interface UpdatePackagePayload {
  packageId: string;
  name: string;
  version: string;
  type: string;
  downloadUrl: string;
  checksum: string; // SHA-256 hex
}

/** Overall download budget — an absolute deadline, so a slow-drip server
 *  cannot hold updateInProgress forever (it used to get stuck permanently). */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Belt-and-suspenders watchdog: force-release updateInProgress if the
 *  download+verify flow somehow never settles. */
const UPDATE_WATCHDOG_MS = 15 * 60_000;

/** Calculate file SHA-256 (streamed — package files can be large) */
function fileChecksum(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: string | Buffer) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

let updateInProgress = false;

updatePackageRouter.post('/update-package', async (req: Request, res: Response) => {
  const body = req.body as UpdatePackagePayload;

  if (!body.packageId || !body.downloadUrl || !body.version) {
    res.status(400).json({ error: '缺少必填字段：packageId、downloadUrl、version' });
    return;
  }
  // The temp filename is derived from packageId — an unvalidated value with
  // '/' or '..' could write the download outside .pkg-updates.
  if (!isSafePathSegment(body.packageId)) {
    res.status(400).json({ error: 'packageId 含不受支持的字符' });
    return;
  }
  // An unverified package update is an unacceptable risk — admin-api always
  // sends the SHA-256, so a missing checksum means a malformed request.
  if (!body.checksum) {
    res.status(400).json({ error: '执行器包更新必须提供 checksum' });
    return;
  }

  // Only allow http(s) schemes to prevent SSRF via file://, ftp://, etc.
  try {
    const parsedUrl = new URL(body.downloadUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      res.status(400).json({ error: `不允许的 downloadUrl 协议：${parsedUrl.protocol}。仅允许 http 与 https。` });
      return;
    }
    // E-04（DEEP_REVIEW 0ef3bbe）：SSRF 闸——fail-closed 拒绝 loopback/私网/
    // link-local（含云元数据）。与 deploy.ts/execute.ts 对齐。
    assertSafeHttpUrl(body.downloadUrl);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'downloadUrl 不是合法的 URL';
    res.status(400).json({ error: msg });
    return;
  }

  if (updateInProgress) {
    res.status(409).json({ error: '已有一次更新正在进行中' });
    return;
  }

  updateInProgress = true;
  // 与 deploy.ts/execute.ts 的 redactUrl 同款：downloadUrl 可携带 user:token@
  // 形式的内嵌凭据（私服下载地址），原文落日志即泄漏。
  logger.info(`[update-package] Received update request: ${sanitizeLogText(body.name)}@${sanitizeLogText(body.version)} from ${sanitizeLogText(redactUrl(body.downloadUrl))}`);

  // Respond immediately — the actual update runs async. E-43: `mode` states
  // the real capability (download-only, no in-place apply) so an operator or
  // UI never reads "accepted" as "already upgraded".
  res.json({
    accepted: true,
    mode: 'download-only',
    message: `已受理更新到 ${body.name}@${body.version}，正在下载（执行器只负责下载并校验该包，应用更新由部署流水线完成）...`,
  });

  // Run async so the HTTP response is sent before we potentially restart
  setImmediate(async () => {
    const tmpDir = path.join(process.cwd(), '.pkg-updates');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

    const ext = body.downloadUrl.includes('.tar') ? '.tar.gz' : '.zip';
    const tmpFile = path.join(tmpDir, `${body.packageId}${ext}`);

    // Force-release the in-progress flag even if the flow deadlocks below —
    // otherwise every future package push is rejected with 409 until restart.
    const watchdog = setTimeout(() => {
      if (updateInProgress) {
        updateInProgress = false;
        logger.error(`[update-package] Watchdog fired after ${UPDATE_WATCHDOG_MS}ms — force-releasing updateInProgress`);
      }
    }, UPDATE_WATCHDOG_MS);
    watchdog.unref?.();

    try {
      // 1. Download (shared downloader: Bearer token + absolute deadline + size cap)
      logger.info(`[update-package] Downloading to ${tmpFile}`);
      const bytes = await downloadFile(body.downloadUrl, tmpFile, {
        sendAuth: true,
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        maxBytes: DOWNLOAD_MAX_BYTES,
      });

      // 2. Verify checksum if provided
      if (body.checksum) {
        const actual = await fileChecksum(tmpFile);
        if (actual !== body.checksum) {
          throw new Error(`校验和不匹配：期望 ${body.checksum}，实际 ${actual}`);
        }
        logger.info(`[update-package] Checksum verified OK`);
      }

      // 2.5 P10: persist the verified-install fact as a manifest (atomic
      // tmp+rename in installed-packages.ts). Must happen strictly AFTER the
      // checksum gate: a mismatch throws above and this block never runs, so a
      // failed/tampered download never becomes an "installed" fact. Write
      // failure must not eat the verified download: log + continue (the zip is
      // still on disk for the deployment pipeline; only the heartbeat fact for
      // this one package is deferred to a future push).
      try {
        const manifestPath = writePackageManifest(tmpDir, {
          packageId: body.packageId,
          name: body.name,
          type: body.type,
          version: body.version,
          checksum: body.checksum,
          downloadedAt: new Date().toISOString(),
        });
        // 事实已变：下次心跳立即重扫（不受 TTL 拖延），与 deploy.ts 对
        // invalidateDeployedAppsCache 的接入模式一致。
        invalidateInstalledPackagesCache();
        logger.info(`[update-package] Manifest written: ${manifestPath}`);
      } catch (manifestErr: unknown) {
        logger.warn(
          `[update-package] Failed to write package manifest (heartbeat will not report this package this time): ${
            manifestErr instanceof Error ? manifestErr.message : String(manifestErr)
          }`,
        );
      }

      // 3. Report success back to admin-api
      await post('/api/executor-packages/push-result', {
        packageId: body.packageId,
        executorId: config.executorId || undefined,
        status: 'downloaded',
        version: body.version,
      }).catch((e) => logger.warn(`[update-package] Failed to report push result: ${e.message}`));

      logger.info(`[update-package] Package ${body.name}@${body.version} downloaded successfully to ${tmpFile} (${bytes} bytes)`);
      logger.info(`[update-package] Package is available at ${tmpFile} — apply it manually or via your deployment pipeline.`);

    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`[update-package] Update failed: ${msg}`);
      // Clean up partial download — 清理本身不得再抛（tmpFile 可能与外部清理
      // 竞态：unlinkSync 的 ENOENT 在 setImmediate 异步回调里无人接住，会以
      // unhandledRejection 归因到同 worker 的下一个无关测试）。
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch (_) { /* already gone */ }

      await post('/api/executor-packages/push-result', {
        packageId: body.packageId,
        executorId: config.executorId || undefined,
        status: 'failed',
        error: msg,
      }).catch(() => {});
    } finally {
      clearTimeout(watchdog);
      updateInProgress = false;
    }
  });
});

/** GET /api/update-package/status -- current update status */
updatePackageRouter.get('/update-package/status', (_req: Request, res: Response) => {
  res.json({ inProgress: updateInProgress });
});
