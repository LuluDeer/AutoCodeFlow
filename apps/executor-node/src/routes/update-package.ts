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
import { postWithStaticToken } from '../admin-client';
import { config } from '../config';
import { getExecutorInstanceId } from '../executor-instance-id';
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

/**
 * C7（R67）：包推送的**相位状态**（本机可读的归因面）。
 *
 * 为什么需要它：中台只拿到 push-result（`downloaded` / `failed`），执行器本地
 * 此前只回 `{ inProgress }` ⇒ 用户侧现象是「中台说推了、设备还是旧版本」，
 * 而唯一证据在远端回执与执行器日志里。把既有的下载/校验分支投影成相位后，
 * 桌面能在健康面板/状态页显示「正在下载 / 正在校验 / 下载或校验失败 + 原因」。
 *
 * 相位**全部来自本文件既有的分支**，不是为了展示新造的状态机：
 *  · `downloading` —— 受理之后、`downloadFile()` 返回之前（:161 的 await）；
 *  · `verifying`   —— 下载完成之后、SHA-256 校验完成之前（:169 的 await）；
 *  · `failed`      —— catch 分支（下载失败/校验不匹配/看门狗强杀）；
 *  · `idle`        —— 未推送过，或本次推送已结束（`finishedAt` 有值 = 已结束，
 *    成功时保留 packageId/version，桌面据此显示「已下载，待部署流水线生效」）；
 *  · `applying`    —— **本执行器永远不会发出**。E-43 已把本模块定死为
 *    download-only（:7-23 的取舍段：没有解包/替换/重启，也就没有 apply 分支）。
 *    保留在联合类型里只为两个目的：① 桌面投影可以前向兼容一个将来真的会
 *    apply 的执行器；② 让「本机从未进入 applying」成为可断言的类型事实。
 *    **不要**因为这里有个 `applying` 就顺手实现就地替换——那需要换码+重启+
 *    回滚三段式，本模块没有回滚通道。
 *
 * 存储口径：**纯进程内存**（模块级变量）。执行器重启即清空 ⇒ 重启后读到的
 * `idle` 是「本进程内没有推送记录」，不等于「这台机器从未推送过」。这是
 * 刻意的：失败原因属于诊断信息，落盘会引入清理/脱敏/跨版本格式兼容三件事，
 * 而重启本身已经会重扫 `.pkg-updates/manifests`（见 installed-packages.ts）
 * 恢复「校验通过的已安装事实」。桌面侧据此把**读不到**当 `unknown`，不当
 * `idle`（见 executor-desktop/src/main/executor-update-status.ts）。
 */
export type UpdatePhase = 'idle' | 'downloading' | 'verifying' | 'applying' | 'failed';

interface UpdateStatusRecord {
  phase: UpdatePhase;
  packageId?: string;
  version?: string;
  /** 失败原因（仅 `failed` 相位；成功结束会清空，避免旧错误粘在新记录上）。 */
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

let lastUpdateStatus: UpdateStatusRecord = { phase: 'idle' };

/** 受理一次推送：进入 `downloading`，带上本次的 packageId/version 与起始时间。 */
function beginUpdate(packageId: string, version: string): void {
  lastUpdateStatus = {
    phase: 'downloading',
    packageId,
    version,
    startedAt: new Date().toISOString(),
  };
}

/** 同一次推送内的相位推进（保留 packageId/version/startedAt）。 */
function advanceUpdate(phase: UpdatePhase): void {
  lastUpdateStatus = { ...lastUpdateStatus, phase };
}

/**
 * 收敛到终态。
 *
 * `idle` = 本次推送正常结束（下载+校验通过，制品已落盘）；**不是**「已生效」
 * ——E-43 的 download-only 语义没变，生效仍走部署流水线/重启。`failed` 保留
 * 原因到本机（进程内存）。
 */
function settleUpdate(phase: 'idle' | 'failed', error?: string): void {
  const { error: _stale, ...rest } = lastUpdateStatus;
  void _stale;
  lastUpdateStatus = {
    ...rest,
    phase,
    finishedAt: new Date().toISOString(),
    ...(error ? { error } : {}),
  };
}

/**
 * 读面载荷。
 *
 * `inProgress` 保留为**兼容字段**：既有读方（spec、运维脚本、未来桌面旧版）
 * 只认这个布尔。可选键缺席（而非 `null`）——「没上报过」不该被读成「已清空」。
 */
export function buildUpdateStatusPayload(): Record<string, unknown> {
  const s = lastUpdateStatus;
  return {
    inProgress: updateInProgress,
    phase: s.phase,
    ...(s.packageId ? { packageId: s.packageId } : {}),
    ...(s.version ? { version: s.version } : {}),
    ...(s.error ? { error: s.error } : {}),
    ...(s.startedAt ? { startedAt: s.startedAt } : {}),
    ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
  };
}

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
  // C7：受理即进入 downloading（下载在下面的 setImmediate 里马上开始）。
  beginUpdate(body.packageId, body.version);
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
        // C7：看门狗强杀也必须收敛相位，否则读面会永远停在 downloading
        // （inProgress 已 false 而 phase 仍是运行相位 ⇒ 读方自相矛盾）。
        settleUpdate('failed', `更新流程超过 ${UPDATE_WATCHDOG_MS}ms 未结束，已由看门狗强制释放（相位与 inProgress 已对齐）`);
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

      // C7：下载已落盘、尚未校验 ⇒ verifying（这是本执行器能到达的最后一个
      // 运行相位：本模块不做解包/替换，所以永远不会出现 applying）。
      advanceUpdate('verifying');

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
      await postWithStaticToken('/api/executor-packages/push-result', {
        packageId: body.packageId,
        executorId: getExecutorInstanceId() || config.executorId || undefined,
        status: 'downloaded',
        version: body.version,
      }).catch((e) => logger.warn(`[update-package] Failed to report push result: ${e.message}`));

      logger.info(`[update-package] Package ${body.name}@${body.version} downloaded successfully to ${tmpFile} (${bytes} bytes)`);
      logger.info(`[update-package] Package is available at ${tmpFile} — apply it manually or via your deployment pipeline.`);

      // C7：终态 idle + finishedAt。保留 packageId/version 但**不**声称已生效
      // ——下载完 ≠ 已更新，桌面文案必须说「待重启/部署流水线生效」。
      settleUpdate('idle');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`[update-package] Update failed: ${msg}`);
      // C7：失败原因先落本机（phase failed + finishedAt + error），再回中台
      // ——push-result 的 await 可能很慢/失败，本机可读状态不该等它。
      settleUpdate('failed', msg);
      // Clean up partial download — 清理本身不得再抛（tmpFile 可能与外部清理
      // 竞态：unlinkSync 的 ENOENT 在 setImmediate 异步回调里无人接住，会以
      // unhandledRejection 归因到同 worker 的下一个无关测试）。
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch (_) { /* already gone */ }

      await postWithStaticToken('/api/executor-packages/push-result', {
        packageId: body.packageId,
        executorId: getExecutorInstanceId() || config.executorId || undefined,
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
  res.json(buildUpdateStatusPayload());
});
