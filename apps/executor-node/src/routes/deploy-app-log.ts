/**
 * 部署终态上报的日志尾部（P1-8）——从 `routes/deploy.ts` 原样迁出。
 *
 * 为什么单独成文件：`deploy.ts` 已顶到体量棘轮上限（非注释行 1441 / 上限
 * 1441），而 R6（task-27）要在 `startApp` 的 spawn 边界补一个可注入的停机闸。
 * 把这段**纯函数 + 只读文件**的日志读取逻辑搬出来，既腾出上限、又让这段
 * 逻辑不依赖 deploy 的路由/状态机（它本来就只被 startApp 的失败上报与
 * 心跳文案消费）。**判据与文案逐字未改**——搬迁不是重构。
 *
 * 为什么需要它（原注释保留）：非 0 退出时旧实现只上报字面量
 * `Exited with code N`——entrypoint 写错、缺依赖、运行时抛错的真正堆栈全部
 * 写在 `app.log` 里，控制台用户只看到一个退出码，且日志没有任何入口指向。
 * 现在非 0 退出时把 `app.log` 尾部一并带回。
 *
 * 读取策略：只 seek 末尾 ~8KB，不把整文件读进内存（app.log 上限 50MB，见
 * deploy.ts 的 APP_LOG_MAX_BYTES）。best-effort：文件不存在/读失败一律返回
 * ''，绝不让日志读取失败影响终态上报。
 */
import * as fs from 'fs';
import type { ChildProcess } from 'child_process';
import { logger } from '../logger';

const APP_LOG_TAIL_BYTES = 8 * 1024;
const STATUS_MESSAGE_MAX_CHARS = 2000;

const APP_LOG_MAX_BYTES = 50 * 1024 * 1024; // 50MB
const APP_LOG_KEEP = 3;

/**
 * Rotate an append-only app.log when it exceeds `maxBytes`: app.log → .1,
 * .1 → .2, …, oldest kept backup dropped. Called at app start (before the
 * new append stream opens), so a fresh cycle starts each deploy/restart.
 * Returns true when a rotation happened. Best-effort, never throws.
 */
export function rotateAppLogIfNeeded(
  logFile: string,
  maxBytes: number = APP_LOG_MAX_BYTES,
  keep: number = APP_LOG_KEEP,
): boolean {
  try {
    if (!fs.existsSync(logFile)) return false;
    const stat = fs.statSync(logFile);
    if (stat.size < maxBytes) return false;
    // i=keep..1：把 .(i-1) 推到 .i（i=1 时 src 即 app.log 本身）。
    for (let i = keep; i >= 1; i--) {
      const src = i === 1 ? logFile : `${logFile}.${i - 1}`;
      const dst = `${logFile}.${i}`;
      try {
        if (fs.existsSync(src)) {
          if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
          fs.renameSync(src, dst);
        }
      } catch (err: any) {
        logger.warn(`[deploy] log rotate: failed ${src} -> ${dst}: ${err.message}`);
      }
    }
    return true;
  } catch (err: any) {
    logger.warn(`[deploy] log rotate check failed for ${logFile}: ${err.message}`);
    return false;
  }
}

export function readAppLogTail(
  logFile: string,
  maxBytes: number = APP_LOG_TAIL_BYTES,
): string {
  try {
    if (!fs.existsSync(logFile)) return '';
    const stat = fs.statSync(logFile);
    if (stat.size <= 0) return '';
    const fd = fs.openSync(logFile, 'r');
    try {
      const start = Math.max(0, stat.size - maxBytes);
      const len = stat.size - start;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      // strip UTF-8 BOM if present, then trim surrounding whitespace
      return buf.toString('utf-8').replace(/^﻿/, '').trim();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/**
 * 心跳 message 列是 text 无长度上限，但上报体过长既浪费也让前端表格无法展示。
 * 超长时**保留头部一行（退出码）+ 末尾 2000 字符（真正的错误堆栈）**——
 * 中间省略，而不是简单截断末尾（那会丢掉根因）。
 */
export function truncateStatusMessage(
  message: string,
  maxChars: number = STATUS_MESSAGE_MAX_CHARS,
): string {
  if (message.length <= maxChars) return message;
  const nl = message.indexOf('\n');
  const head = nl > 0 ? message.slice(0, nl) : message.slice(0, 80);
  const omitted = '\n…[已截断]…\n';
  const tailLen = Math.max(0, maxChars - head.length - omitted.length);
  return head + omitted + message.slice(-tailLen);
}

/** 组装非 0 退出的失败原因：退出码 + app.log 尾部。 */
export function buildFailedExitMessage(
  code: number | null,
  logFile: string,
): string {
  const tail = readAppLogTail(logFile);
  const reason = tail
    ? `进程以退出码 ${code} 结束；最近的 app.log：\n${tail}`
    : `进程以退出码 ${code} 结束`;
  return truncateStatusMessage(reason);
}

/**
 * 把应用的 stdout/stderr 接管到 `<deployDir>/app.log`（原 `startApp` 内联段）。
 *
 * 启动前先按大小轮转（E-12：append-only app.log 此前无上限无限增长），本轮从
 * 干净的 app.log 起写。`end:false` on both sources——默认的 `end:true` 会让
 * 先结束的那一路把文件关掉，另一路再写就 write-after-end 崩。
 *
 * 为什么抽出来：R6（task-27）给 `startApp` 的 spawn 边界加了停机闸，函数体
 * 已顶到逐文件棘轮（212 行）；这段只依赖 fs 与子进程流，与启动决策无关。
 */
export function pipeChildOutputToAppLog(
  child: Pick<ChildProcess, 'stdout' | 'stderr'>,
  logFile: string,
  deploymentId: string,
): void {
  rotateAppLogIfNeeded(logFile);
  const logStream = fs.createWriteStream(logFile, { flags: 'a' });
  logStream.on('error', (err) => {
    logger.warn(`[deploy] Failed to write app log for ${deploymentId}: ${err.message}`);
  });
  let openLogSources = 2;
  const closeLogStream = () => {
    if (--openLogSources <= 0) logStream.end();
  };
  child.stdout?.pipe(logStream, { end: false });
  child.stderr?.pipe(logStream, { end: false });
  child.stdout?.on('close', closeLogStream);
  child.stderr?.on('close', closeLogStream);
}
