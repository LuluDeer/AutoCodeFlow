/**
 * ECO-02: acf exec tail <execId> —— 实时跟随执行日志（SSE）。
 *
 * 路由契约：
 * - GET /tasks/executions/:execId（compat alias）解析 taskId 与状态；
 * - 终态执行直接走 GET /tasks/executions/:execId/logs 打全量日志后退出；
 * - 未终态：先 POST /auth/sse-ticket 换短效票据，再走
 *   GET /tasks/:taskId/executions/:execId/logs/stream?ticket=
 *   （SSE 逐行 data: JSON.stringify(line)，event: done 收尾，: ping 保活帧）。
 *
 * SEC-CLI-01（本轮审计）：此处此前有两个各自独立、都会让 tail 完全不可用的缺陷：
 *  1) 用 `?access_token=` 建流——该通道已被服务端**整体撤销**
 *     （jwt.strategy.ts:SSE_TICKET_PARAM，只认 ?ticket=，且注释明说旧通道
 *     "intentionally GONE"），于是任何非终态 tail 立刻 401；
 *  2) 读取 `page.logs`——服务端返回的是 `{ lines, totalLines, hasMore }`
 *     （task.service.ts 的 getExecutionLogs），`logs` 恒为 undefined → ''，
 *     循环在第一轮就 break，打出**空输出**后静默退出。
 * 两者叠加使 `acf exec tail` 在任何路径上都不工作。
 */
import { Command } from 'commander';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import axios from 'axios';
import chalk from 'chalk';
import { get, post, normalizeApiBase } from '../client.js';
import { encodePathParam } from '../args.js';
import { getApiKey, getApiUrl, getToken } from '../config.js';
import { extractApiErrorInfo } from '../error-code.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitErrorJson, EXIT_CODES } from '../ui.js';
// 失败原因 → 可操作建议（与 task trigger --wait 的出口同源，见 tasks.ts）。
import { FAILURE_REASON_HINTS } from './tasks.js';

const TERMINAL = new Set(['success', 'failed', 'timeout', 'killed', 'cancelled']);
const POLL_INTERVAL_MS = 1_000;

/**
 * Normalize a single live SSE log frame (`data:` payload) into `{ line, lineNumber? }`.
 *
 * admin-api streams JSON-encoded `{ lineNumber, content }` objects (see
 * `ExecutionLogStreamFrame`), while legacy/custom streams may send a JSON string
 * or plain raw text. Human output prints `line` (never `[object Object]`), and
 * `--json` emits `{ line, ...(lineNumber !== undefined ? { lineNumber } : {}) }`.
 */
export function normalizeSseLogFrame(rawData: string): {
  line: string;
  lineNumber?: number;
} {
  try {
    const parsed = JSON.parse(rawData) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.content === 'string') {
        const lineNumber =
          typeof obj.lineNumber === 'number' && Number.isFinite(obj.lineNumber)
            ? obj.lineNumber
            : undefined;
        return lineNumber !== undefined
          ? { line: obj.content, lineNumber }
          : { line: obj.content };
      }
      if (typeof obj.line === 'string') {
        const lineNumber =
          typeof obj.lineNumber === 'number' && Number.isFinite(obj.lineNumber)
            ? obj.lineNumber
            : undefined;
        return lineNumber !== undefined
          ? { line: obj.line, lineNumber }
          : { line: obj.line };
      }
      return { line: JSON.stringify(parsed) };
    }
    if (typeof parsed === 'string') {
      return { line: parsed };
    }
    return { line: String(parsed) };
  } catch {
    return { line: rawData };
  }
}

/**
 * 构造带稳定码的本地流错误（`apiErrorToJson` 从 `Error.errorCode` 取码）。
 * 码以 `CLI_` 开头，和后端 catalog 的码不会混淆——脚本可据此区分
 * 「流断了/静默了」与「服务端拒绝」。
 */
function localStreamError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code });
}

export interface SseMessage {
  event: string;
  data: string;
}

/**
 * 增量 SSE 解析器：feed(chunk) → 完整消息数组。跨 chunk 半行/半消息安全；
 * 注释行（: ping）忽略；event 行只影响下一条 data 消息的事件名。
 */
export function createSseParser(onMessage: (msg: SseMessage) => void): {
  feed: (chunk: string) => void;
  /** Flush any trailing partial line / frame at EOF without a final blank line. */
  flush: () => void;
} {
  let buffer = '';
  let eventName = 'message';
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length > 0) {
      onMessage({ event: eventName, data: dataLines.join('\n') });
    }
    eventName = 'message';
    dataLines = [];
  };

  return {
    feed(chunk: string) {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          dispatch();
          continue;
        }
        if (line.startsWith(':')) continue; // keepalive comment
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    },
    flush() {
      if (buffer.length > 0) {
        let line = buffer;
        buffer = '';
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      dispatch();
    },
  };
}

interface ExecutionRef {
  taskId?: string;
  status?: string;
  // 终态失败面（与 task trigger --wait 的 pollExecution 同源透出）：执行器回调
  // 记录的 exitCode / failureReason / errorMessage，--json 模式直出原始对象。
  exitCode?: number | null;
  failureReason?: string | null;
  errorMessage?: string | null;
}

interface LogsPage {
  /**
   * SEC-CLI-01: 服务端（task.service.ts getExecutionLogs）返回的行数组字段名是
   * `lines`，不是 `logs`。旧实现读 `logs` 恒为 undefined → 永远打不出日志。
   * 同时兼容旧的字符串形态，避免服务端若有历史版本而再次静默失败。
   */
  lines?: string[] | string;
  lineNumbers?: number[];
  hasMore?: boolean;
  totalLines?: number;
  nextCursor?: number;
}

/** 把服务端行数组（或旧字符串形态）规整为 string[]。 */
function toLines(lines: LogsPage['lines']): string[] {
  if (Array.isArray(lines)) return lines.filter((l) => typeof l === 'string');
  if (typeof lines === 'string' && lines.length > 0) return lines.split('\n');
  return [];
}

/** 失败终态：透出结构化原因 + 可操作建议（仅人读模式调用，绝不污染 --json stderr）。 */
function printFailureSummary(exec: ExecutionRef): void {
  if (exec.exitCode !== null && exec.exitCode !== undefined) {
    process.stderr.write(chalk.yellow(`Exit code      : ${exec.exitCode}\n`));
  }
  if (exec.failureReason) {
    process.stderr.write(chalk.yellow(`Failure reason : ${exec.failureReason}\n`));
    const hint = FAILURE_REASON_HINTS[exec.failureReason];
    if (hint) process.stderr.write(chalk.yellow(`Suggestion     : ${hint}\n`));
  }
  if (exec.errorMessage) {
    process.stderr.write(chalk.yellow(`Error          : ${exec.errorMessage}\n`));
  }
}

/** Extract optional terminal status carried in an `event: done` payload if any. */
function statusFromDoneData(rawData: string): string | undefined {
  try {
    const parsed = JSON.parse(rawData) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const s = (parsed as { status?: unknown }).status;
      if (typeof s === 'string' && s.length > 0) return s;
    }
  } catch {
    // Standard `[DONE]` sentinel is not JSON.
  }
  return undefined;
}

/** Drain all available log pages from `fromLine` and return the next cursor. */
async function drainLogPages(
  encodedExecId: string,
  startFromLine: number,
  json: boolean,
): Promise<number> {
  let fromLine = startFromLine;
  let printed = startFromLine;
  for (;;) {
    const page = await get<LogsPage>(
      `/tasks/executions/${encodedExecId}/logs?fromLine=${fromLine}&limit=2000`,
    );
    const lines = toLines(page?.lines);
    const lineNumbers = Array.isArray(page?.lineNumbers) ? page.lineNumbers : undefined;
    if (lines.length > 0) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const ln =
          lineNumbers && typeof lineNumbers[i] === 'number' && Number.isFinite(lineNumbers[i])
            ? lineNumbers[i]
            : undefined;
        const out = json
          ? JSON.stringify(ln !== undefined ? { line, lineNumber: ln } : { line })
          : line;
        process.stdout.write(out + '\n');
        printed++;
      }
    }
    if (typeof page?.nextCursor === 'number' && page.nextCursor > fromLine) {
      fromLine = page.nextCursor;
    } else if (lines.length > 0) {
      fromLine = printed;
    }
    if (!page?.hasMore || lines.length === 0) break;
  }
  return fromLine;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Fallback log follower using REST polling (`GET /tasks/executions/:id/logs?fromLine=...`)
 * when authenticated with an API key (`ACF_API_KEY` / `acf_...`) or when
 * `POST /auth/sse-ticket` responds with `API_KEY_JWT_ONLY_SURFACE`.
 */
async function tailByPolling(
  execId: string,
  encodedExecId: string,
  initialExec: ExecutionRef,
  opts: { json?: boolean },
): Promise<void> {
  const json = Boolean(opts.json);
  if (!json) {
    process.stderr.write(
      chalk.gray(
        `[tail] following execution ${execId} via log polling (API key mode; status: ${initialExec.status ?? 'unknown'}) — Ctrl+C to detach\n`,
      ),
    );
  }
  let fromLine = 0;
  for (;;) {
    fromLine = await drainLogPages(encodedExecId, fromLine, json);
    const current = await get<ExecutionRef>(`/tasks/executions/${encodedExecId}`);
    if (current?.status && TERMINAL.has(current.status)) {
      // Drain once more to capture any trailing lines flushed at terminal transition.
      await drainLogPages(encodedExecId, fromLine, json);
      if (!json) {
        if (current.status !== 'success') {
          printFailureSummary(current);
        }
        process.stderr.write(chalk.gray('[tail] done\n'));
      }
      process.exitCode = current.status === 'success' ? 0 : 1;
      return;
    }
    await sleepMs(POLL_INTERVAL_MS);
  }
}

/** SSE 票据响应（POST /auth/sse-ticket）。 */
interface SseTicketResponse {
  ticket: string;
  expiresAt?: string;
}

export function execCommand(): Command {
  const cmd = new Command('exec').description('Follow or inspect executions');

  cmd
    .command('tail <execId>')
    .description('Follow execution logs live (SSE; falls back to polling under API key); terminal executions print their logs and exit')
    .option('--json', 'Emit raw JSON lines instead of plain text')
    .action(async (execId: string, opts: { json?: boolean }) => {
      try {
        const encodedExecId = encodePathParam(execId, 'execId');
        const exec = await get<ExecutionRef>(`/tasks/executions/${encodedExecId}`);
        if (!exec?.taskId) {
          throw new Error(`Execution ${execId} not found`);
        }

        if (exec.status && TERMINAL.has(exec.status)) {
          // 终态：全量日志直出（分页拉全，对齐 admin-web U2 兜底语义）
          await drainLogPages(encodedExecId, 0, Boolean(opts.json));
          // 失败终态：透出结构化原因 + 可操作建议（仅非 --json，避免污染机读 stderr）。
          if (!opts.json && exec.status !== 'success') {
            printFailureSummary(exec);
          }
          process.exitCode = exec.status === 'success' ? 0 : 1;
          return;
        }

        // API key credentials cannot mint JWT-only SSE tickets; fall back
        // directly to incremental REST log polling until terminal.
        if (getApiKey() || getToken().startsWith('acf_')) {
          await tailByPolling(execId, encodedExecId, exec, opts);
          return;
        }

        // 未终态：SSE 跟随。
        // SEC-CLI-01: 先换一枚 30s TTL 的专用 SSE 票据（走常规 Authorization
        // 头的 POST），再以 ?ticket= 建流——`?access_token=` 通道已被服务端撤销，
        // 旧写法会让每次非终态 tail 直接 401。与 admin-web/src/api/sse.ts 同流程。
        // API-PREFIX-01（本轮）：建流 URL 必须走 normalizeApiBase——admin-api
        // 有全局 /api 前缀（main.ts setGlobalPrefix），此前用裸 getApiUrl()
        // 拼 URL，默认 http://localhost:3105 对标准部署恒 404（与 client.ts
        // 2026-10-07 修过的普通请求同类缺陷，SSE 直连 axios 绕过了归一）。
        let ticket: string;
        try {
          const ticketRes = await post<SseTicketResponse>('/auth/sse-ticket');
          ticket = ticketRes.ticket;
        } catch (ticketErr: unknown) {
          if (extractApiErrorInfo(ticketErr).errorCode === 'API_KEY_JWT_ONLY_SURFACE') {
            await tailByPolling(execId, encodedExecId, exec, opts);
            return;
          }
          throw ticketErr;
        }
        const base = normalizeApiBase(getApiUrl());
        const url = `${base}/tasks/${encodePathParam(exec.taskId)}/executions/${encodedExecId}/logs/stream?ticket=${encodeURIComponent(ticket)}`;
        const res = await axios.get(url, { responseType: 'stream', timeout: 0 });
        const stream = res.data as Readable;

        // --json：stderr 只留给「单行 JSON 错误」，进度/收尾人读行不写
        //（否则流异常路径的 stderr 会是「进度行 + JSON」两行，破坏机读契约）。
        if (!opts.json) {
          process.stderr.write(
            chalk.gray(`[tail] following execution ${execId} (status: ${exec.status ?? 'unknown'}) — Ctrl+C to detach\n`),
          );
        }
        // NETOPT-2②：done 帧是「日志流完整收尾」的唯一判据。此前 stream
        // 'end' 一律 process.exit(0)——服务端/网络在 done 帧之前断流（反代
        // 超时、进程重启）时，tail 静默以 0 退出，CI 里 `acf exec tail … &&
        // …` 把断流当成功。sawDone 记录是否见过 done 帧：见过才按最终状态退出，
        // 否则明示日志流中断并以非零码退出。
        let sawDone = false;
        let idleTimer: NodeJS.Timeout | undefined;
        const clearIdleTimer = (): void => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = undefined;
          }
        };
        const finalizeDone = (doneRawData: string): void => {
          sawDone = true;
          clearIdleTimer();
          void (async () => {
            let finalExec: ExecutionRef | undefined;
            try {
              finalExec = await get<ExecutionRef>(`/tasks/executions/${encodedExecId}`);
            } catch {
              // If the final status lookup fails after the stream finished cleanly,
              // fall back to any status carried inside the done frame (or assume success).
            }
            const finalStatus = finalExec?.status ?? statusFromDoneData(doneRawData);
            const succeeded = !finalStatus || finalStatus === 'success';
            if (!opts.json) {
              if (finalExec && !succeeded) {
                printFailureSummary(finalExec);
              }
              process.stderr.write(chalk.gray('[tail] done\n'));
            }
            process.exitCode = succeeded ? 0 : 1;
            // Let queued stdio writes drain without waiting for the peer to end the SSE response.
            if (!stream.readableEnded && !stream.destroyed) stream.destroy();
          })();
        };
        const parser = createSseParser((msg) => {
          if (sawDone) return; // A single chunk can contain more frames after done.
          if (msg.event === 'done') {
            finalizeDone(msg.data);
            return;
          }
          if (msg.event !== 'message') return;
          const frame = normalizeSseLogFrame(msg.data);
          process.stdout.write(
            (opts.json ? JSON.stringify(frame) : frame.line) + '\n',
          );
        });

        // D1-P2-3: 客户端空闲兜底。SSE 长连在反代静默丢包 / 执行器卡死 /
        // 网络静默分区时既不 end 也不发帧——旧代码会永久挂起（CI/脚本里 tail
        // 永不返回）。自收到首帧起，任意数据帧重置窗口；连续 60s 无任何数据帧
        // 即判静默，以非零码退出并提示重连。
        const IDLE_TIMEOUT_MS = 60_000;
        const armIdleTimer = (): void => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            const message =
              `[tail] no data frame for ${IDLE_TIMEOUT_MS / 1000}s — the stream went silent; ` +
              `retry \`acf exec tail ${execId}\`.`;
            if (opts.json) {
              // 网络类失败（exit 4）：stderr 只留单行 JSON，stdout 保持干净。
              emitErrorJson(
                'tail stream idle timeout',
                localStreamError('CLI_EXEC_STREAM_IDLE_TIMEOUT', message),
                { exitCode: EXIT_CODES.NETWORK },
              );
            } else {
              process.stderr.write(chalk.red(`${message}\n`));
            }
            process.exit(EXIT_CODES.NETWORK);
          }, IDLE_TIMEOUT_MS);
          // unref：看门狗不得阻止进程在无其他活动句柄时退出（生产上流挂死
          // 不绑架退出；测试里不残留挂起定时器拖慢 vitest）。
          if (typeof idleTimer.unref === 'function') idleTimer.unref();
        };
        armIdleTimer();

        // Use StringDecoder('utf8') so multi-byte UTF-8 sequences split across TCP
        // chunks are reassembled cleanly instead of emitting replacement characters.
        const decoder = new StringDecoder('utf8');
        stream.on('data', (chunk: Buffer | string) => {
          if (sawDone) return;
          armIdleTimer(); // 任意数据帧（含心跳注释行）都重置空闲窗口
          const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
          if (text) parser.feed(text);
        });
        stream.on('end', () => {
          if (sawDone) return;
          clearIdleTimer();
          const tail = decoder.end();
          if (tail) parser.feed(tail);
          // Flush any trailing line/frame delivered before EOF without a final blank line
          // BEFORE checking sawDone so a trailing `event: done` or final log line is never dropped.
          parser.flush();
          if (sawDone) return; // EOF flushing may have dispatched done.
          // 断流且没有 done 帧：执行可能仍在运行。用 exitCode 赋值而非
          // process.exit(1)，让事件循环自然收尾（流已 end，无挂起句柄）。
          // --json 下 stderr 也必须是单行 JSON（exitCode 字段与真实退出码同源）。
          const message =
            '[tail] log stream interrupted before a done frame — the execution may still be running. ' +
            `Retry with \`acf exec tail ${execId}\`.`;
          if (opts.json) {
            emitErrorJson(
              'tail log stream interrupted',
              localStreamError('CLI_EXEC_STREAM_INTERRUPTED', message),
              { exitCode: EXIT_CODES.NETWORK },
            );
          } else {
            process.stderr.write(chalk.red(`${message}\n`));
          }
          process.exitCode = EXIT_CODES.NETWORK;
        });
        stream.on('error', (err: Error) => {
          if (sawDone) return; // The terminal lookup owns the outcome once done is seen.
          clearIdleTimer();
          const safeMsg = redactCredentialText(err?.message || 'unknown stream error');
          if (opts.json) {
            emitErrorJson(
              'tail stream error',
              localStreamError('CLI_EXEC_STREAM_ERROR', `[tail] stream error: ${safeMsg}`),
            );
          } else {
            process.stderr.write(chalk.red(`[tail] stream error: ${safeMsg}\n`));
          }
          process.exit(1);
        });
      } catch (e: unknown) {
        emitError('tail failed', e, { json: opts.json });
      }
    });

  return cmd;
}
