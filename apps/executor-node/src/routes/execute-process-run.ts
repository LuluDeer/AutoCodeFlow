/**
 * 执行器拆分 R11 · task-46（切片 4）：**任务进程执行面**（输出封顶 / 沙箱 argv /
 * 退出归因 / 进程生命周期）。
 *
 * 本模块从 `routes/execute.ts` **逐字搬迁**而来（语句、判据顺序、注释一字未改），
 * 只做两处**必要的接线替换**（见下「搬迁时的两处适配」）。
 *
 * ## 为什么是这一块（三个候选的实测比较）
 *
 * 任务书给了三个候选：env 注入段 / 执行记录日志段 / 结果上报段。三个都**不是**
 * 最干净的边界，理由都不是口味问题，而是**可测的**：
 *
 *   ① **env 注入段**（白名单 + params/secrets + 平台变量）：R9 判它「无独立失败
 *      语义」——那个判断至今成立，本模块的证据是它**一个 `throw` 都没有**。
 *      它唯一的语义是**注入顺序**，而顺序已由 `execute.i18n-encoding.spec.ts`
 *      与「user params cannot override …」一族用例守住。**但它过不了体量守卫**：
 *      本段的判定点密度 22.7 < 文件均值，切走后文件密度由 25.9 **升到** 26.2，
 *      触发 `check-size-caps` 的 `ceiling.branchDensity` 棘轮（该登记项属 platform
 *      写域，本轮不得改）。→ **不可选**。
 *   ② **执行记录/日志段**（`writeExecMeta` + 截断 + `BoundedLogBuffer`）：
 *      密度 23.0，同样把文件密度推到 26.1。→ **不可选**。
 *   ③ **结果上报段**（`runTaskInner` 的终态收敛）：密度 32.1，**能**过守卫。
 *      但它是本文件里 `failureReason ? { failureReason } : {}` 条件展开的**主要
 *      所在地**（3 处里的 2 处），而 `scripts/check-failure-classifiers.mjs` 的
 *      「node callback 省略 failureReason」判据要求该形态在 `execute.ts` 里
 *      **≥2 次**。搬走即让该守卫变红，而 `scripts/` 本轮禁改。→ **不可选**。
 *
 * 于是本轮切**第四块**：进程执行面。它不是任务书列的三个候选，但它是本文件里
 * **唯一**同时满足「密度不升」「不撞源码扫描型守卫」「有真实失败语义」的边界：
 *
 *   · **失败语义**：超时（`任务执行超时（Ns）`）、内存超限、spawn ENOENT（含
 *     Windows MAX_PATH 提示）、信号终止（`describeProcessExit` 的
 *     `128+signo` 与 SIGKILL 的 OOM 归因）、沙箱 fail-closed 拒绝——**五种**
 *     互相独立的失败出口，全部带结构化字段（`logs` / `exitCode` / `signal`）。
 *   · **并发约束**：`settled` 单次结算闸（close / timeout / watchdog / error
 *     四条路径共用），以及 `runningTaskProcesses` 的登记/注销配对。
 *   · **安全面**：沙箱 argv 的 fail-closed 纪律、`bwrap` 探测缓存、进程组树杀。
 *
 * ## 搬迁时的两处适配（**唯一**的行为相关改动，均不改变语义）
 *
 *   ① `liveExecutions.get(executionId)` → `lookupAbortTarget?.(executionId)`。
 *      `runProcess` 里那一行只是「spawn 前最后一次 abort 闸」要读 `aborted` /
 *      `killedByRequest` 两个字段。若直接 import `execute.ts` 的 `liveExecutions`
 *      就成**循环依赖**（`execute.ts` → 本模块 → `execute.ts`）。故改成**注入一个
 *      窄查询函数**（`AbortTargetLookup`），由调用方传入。缺省 `undefined` ⇒
 *      闸门按「查不到」处理，与搬迁前 `liveExecutions.get()` 返回 `undefined`
 *      **逐字同义**（`abortRefusalError(undefined)` 返回 `null`）。
 *   ② `buildTaskSandboxArgv` / `resolveBwrapPath` / `BoundedLogBuffer` /
 *      `describeProcessExit` / `truncateCallbackLogs` / `truncateCallbackErrorMessage`
 *      随本段一起搬入（它们是本段的**私有依赖**，没有其它消费者）。`execute.ts`
 *      对它们**逐个 re-export**，因此既有 import 点与全部 spec 一行不用改。
 *
 * ## 边界（为什么这块是干净的）
 *
 *   · **模块级可变状态只有一处**：`cachedBwrapPath`（bwrap 探测缓存），且已有
 *     `__resetBwrapPathCacheForTest` 成对复位——与搬迁前同款，不新增状态。
 *   · **不碰 `ExecutionEntry`**：只经 `AbortTargetLookup` 读两个布尔字段。
 *   · **配置只读**：`config.taskSandbox` / `taskMemoryLimitMb` /
 *     `taskMemoryWatchdogIntervalMs`，从不写 config。
 */
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import { config } from '../config';
import { logger } from '../logger';
import { appendLog } from '../file-logger';
import { LogStreamPusher, type LogStream } from '../log-stream-pusher';
import { killProcessTree } from '../run-command';
import { applyTaskRlimits } from '../process-rlimits';
import {
  SecretStreamRedactor,
  collectExecutionSecretNeedles,
  scrubExecutionText,
} from '../secret-stream-redactor';
import {
  startMemoryWatchdog,
  winTasklistSampler,
  linuxProcTreeSampler,
} from '../memory-watchdog';
import {
  abortRefusalError,
  registerRunningTaskProcess,
  unregisterRunningTaskProcess,
} from './execution-abort';

/**
 * 「spawn 前 abort 闸」需要读的两个字段（`abortRefusalError` 的入参形状）。
 *
 * 独立声明而**不** import `execute.ts` 的 `ExecutionEntry`：后者会把本模块与
 * `execute.ts` 绑成环。`abortRefusalError` 自己的形参就是
 * `Pick<AbortableExecution, 'aborted' | 'killedByRequest'>`，这里与它逐字同构。
 */
export type AbortTargetLookup = (
  executionId: string,
) => { aborted: boolean; killedByRequest: boolean } | undefined;

const CALLBACK_LOG_MAX_LENGTH = 10_000;
const CALLBACK_LOG_HEAD_LENGTH = 5_000;
// admin CallbackItemDto caps errorMessage at 4096 — a longer value makes the
// DTO validation reject the WHOLE batch (now ≤100 items), so clamp it here.
const CALLBACK_ERROR_MESSAGE_MAX_LENGTH = 4000;

export function truncateCallbackLogs(logs?: string): string | undefined {
  if (typeof logs !== 'string' || logs.length <= CALLBACK_LOG_MAX_LENGTH) {
    return logs;
  }

  const marker = `\n... [logs truncated, original length ${logs.length} chars] ...\n`;
  const tailLength = Math.max(CALLBACK_LOG_MAX_LENGTH - CALLBACK_LOG_HEAD_LENGTH - marker.length, 0);
  return `${logs.slice(0, CALLBACK_LOG_HEAD_LENGTH)}${marker}${tailLength > 0 ? logs.slice(-tailLength) : ''}`;
}

export function truncateCallbackErrorMessage(
  message?: string,
  executionId?: string,
): string | undefined {
  const scrubbed = scrubExecutionText(executionId, message);
  if (typeof scrubbed !== 'string' || scrubbed.length <= CALLBACK_ERROR_MESSAGE_MAX_LENGTH) {
    return scrubbed;
  }
  return `${scrubbed.slice(0, CALLBACK_ERROR_MESSAGE_MAX_LENGTH)}... [error message truncated]`;
}

const LOG_HEAD_LIMIT = 500_000;
const LOG_TAIL_LIMIT = 500_000;

/** Bounded in-memory log accumulator: keeps the first and last ~500KB of
 *  output. Without a cap a single `while(true) console.log(...)` task grows
 *  the string unbounded and OOMs the whole executor (all concurrent tasks
 *  die with it). The full output is already on disk for LOG-01 backfill. */
export class BoundedLogBuffer {
  private head = '';
  private tail = '';
  private truncated = false;
  private total = 0;

  append(chunk: string): void {
    this.total += chunk.length;
    if (this.head.length < LOG_HEAD_LIMIT) {
      const space = LOG_HEAD_LIMIT - this.head.length;
      this.head += chunk.slice(0, space);
      const rest = chunk.slice(space);
      if (rest) this.pushTail(rest);
    } else {
      this.pushTail(chunk);
    }
  }

  private pushTail(chunk: string): void {
    this.tail += chunk;
    if (this.tail.length > LOG_TAIL_LIMIT) {
      this.tail = this.tail.slice(this.tail.length - LOG_TAIL_LIMIT);
      this.truncated = true;
    }
  }

  toString(): string {
    if (this.tail.length === 0) return this.head;
    if (!this.truncated) return this.head + this.tail;
    // P3（双端一致性）：marker 文案必须能被 admin 的 LOG_TRUNCATION_MARKER
    // （/\[\s*(?:logs\s+)?truncated\b/i，task.service.ts）命中——旧文案
    // "[log output truncated ...]" 以 "log output" 开头，正则不匹配，导致
    // 同一份截断日志在 admin 侧 node 执行器不被识别为截断（python 侧
    // "[logs truncated in memory ...]" 命中）。信息量保持不变，仅词序对齐。
    const marker = `\n... [logs truncated in memory, ${this.total} chars total, full output on disk] ...\n`;
    return `${this.head}${marker}${this.tail}`;
  }
}

/**
 * 4-3（audit-r4 F-1 parity）：TASK_SANDBOX=bwrap 时把任务 argv 包进
 * bubblewrap——`--die-with-parent --unshare-all --share-net --ro-bind / /
 * --bind <cwd> <cwd> --tmpfs /tmp --proc /proc --dev /dev --chdir <cwd>`，
 * 与 executor-python sandbox.py::build_sandbox_cmd 逐字同构：宿主根文件系统
 * 只读（任务无法篡改解释器池/执行器文件）、user ns 隔离、仅工作目录可写、
 * `--share-net` 保持外网（任务本质是自动化脚本，断网即废——网络隔离语义与
 * python 侧一致）。**fail-closed 纪律**：配置了 bwrap 但 bwrap 二进制缺失或
 * 平台非 Linux → 抛错拒绝任务，绝不静默降级为直跑（python 侧 SandboxUnavailable
 * 同语义）。仅检查二进制存在性（同 python）；user namespace 被内核禁用属
 * 运行时失败，由 bwrap 非零退出 → 任务失败（fail-closed 自然达成）。
 */
// NETOPT-F P3-1: `which bwrap` 每任务同步探测未缓存——该 spawnSync 在任务进程
// 登记进 runningTaskProcesses 之前执行（:2391），bwrap 部署下每个任务阻塞事件
// 循环最长 3s，且 kill 端点若落在这 3s 窗口则 killProcessTree 落空（进程树尚
// 未登记）。仿 resolveUvBin 的模块级缓存：探测一次、失败按结果缓存（bwrap 可
// 能在任务运行期间被安装，但执行器进程存活期内 PATH 通常不变；失败缓存避免
// 每任务重复 3s 阻塞，代价是需重启执行器才能重新探测——与 fail-closed 语义
// 一致，不降级沙箱）。
let cachedBwrapPath: string | undefined;
/** 测试出口：清空 bwrap 探测缓存（缓存状态机无 reset 钩子会导致行为零回归
 *  锁——NETOPT-F P3 补测试的配套）。 */
export function __resetBwrapPathCacheForTest(): void {
  cachedBwrapPath = undefined;
}
export function resolveBwrapPath(): string {
  if (cachedBwrapPath !== undefined) return cachedBwrapPath;
  try {
    const which = spawnSync('which', ['bwrap'], { encoding: 'utf8', timeout: 3000 });
    if (which.status === 0 && which.stdout) {
      const path = which.stdout.trim().split(/\r?\n/)[0] || '';
      cachedBwrapPath = path;
      return path;
    }
    // NETOPT-F P3: 仅"确定"结论写缓存——status===0（找到）上方已写；
    // status===1 是 clean not-found（bwrap 真不在 PATH）→ 写空缓存。
    // status===null（超时/信号中断）与异常是"本次没探到"，不代表 bwrap
    // 不在 PATH——写空缓存会把启动期一次撞车（CPU 争抢导致 3s 超时）变成
    // 执行器存活期内所有 bwrap 任务永久 fail-closed。不写、留待下一任务
    // 重试；本任务仍按无 bwrap 拒绝（fail-closed 不降级）。
    if (which.status === 1) {
      cachedBwrapPath = '';
    }
  } catch {
    // 异常：不写缓存，留待重试
  }
  return '';
}

export interface TaskSandboxOptions {
  /** Child process env (used to locate per-task NODE_PATH directories under workDirRoot). */
  env?: NodeJS.ProcessEnv;
  /** Override executor root directory when checking for a host `.env` file to mask. */
  executorRoot?: string;
}

// bwrap 只在 POSIX 平台运行；即使测试在 Windows 上把 process.platform 假扮成
// linux 来验证 argv 构造，路径运算也必须用 POSIX 语义（否则 '/data/x' 会被
// win32 path.resolve 改写成 'D:\\data\\x'，argv 断言与真实 Linux 行为分叉）。
const BPATH = path.posix;

function isStrictlyUnderDir(candidate: string, parentDir: string): boolean {
  if (!parentDir || parentDir === '/') return false;
  const norm = (s: string) => s.replace(/\\/g, '/');
  const p = norm(parentDir);
  const c = norm(candidate);
  const prefix = p.endsWith('/') ? p : `${p}/`;
  return c.startsWith(prefix);
}

function safeRealpath(targetPath: string): string {
  try {
    const resolved = fs.realpathSync(targetPath);
    return typeof resolved === 'string' && resolved.length > 0 ? resolved : BPATH.resolve(targetPath);
  } catch {
    return BPATH.resolve(targetPath);
  }
}

function fileExistsSafe(targetPath: string): boolean {
  try {
    return fs.existsSync(targetPath) === true;
  } catch {
    return false;
  }
}

/**
 * Determine the narrowest read-only mount target for an executable (`cmd` or its
 * realpath) that lives under a masked root (`workDirRoot` or `/tmp`).
 *
 * - `.venvs/<venvName>/bin/python` → mounts `.venvs/<venvName>` so `pyvenv.cfg`
 *   and `site-packages` remain accessible while sibling venvs stay masked.
 * - `<prefix>/bin/<exe>` → mounts `<prefix>` (when strictly inside the masked
 *   root and not `.venvs` or `workDirRoot` itself).
 * - Otherwise mounts the executable path itself.
 */
function resolveMaskedExecutableMountTarget(
  absPath: string,
  workDirRoot: string,
  isUnderMaskedRoot: (p: string) => boolean,
): string {
  if (workDirRoot && workDirRoot !== '/') {
    const venvsRoot = BPATH.join(workDirRoot, '.venvs');
    if (isStrictlyUnderDir(absPath, venvsRoot)) {
      const rel = BPATH.relative(venvsRoot, absPath);
      const venvSegment = rel.split('/')[0];
      if (venvSegment && venvSegment !== '.' && venvSegment !== '..') {
        return BPATH.join(venvsRoot, venvSegment);
      }
    }
  }
  const parentDir = BPATH.dirname(absPath);
  if (BPATH.basename(parentDir) === 'bin') {
    const prefixDir = BPATH.dirname(parentDir);
    const venvsRoot = workDirRoot ? BPATH.join(workDirRoot, '.venvs') : '';
    if (
      isUnderMaskedRoot(prefixDir) &&
      prefixDir !== workDirRoot &&
      prefixDir !== '/tmp' &&
      prefixDir !== venvsRoot
    ) {
      return prefixDir;
    }
  }
  return absPath;
}

// NETOPT-G P2-2: 测试出口——buildTaskSandboxArgv 的 win32 守卫 / fail-closed
// 拒绝 / argv 构造分支此前零测试（5 个状态机用例只测 resolveBwrapPath 缓存，
// 从不经过本函数，"配置了 bwrap 而二进制缺失/平台不符时绝不静默降级直跑"的
// 安全承诺无回归保护）。导出后可在 spec 中钉拒绝与成功路径。
export function buildTaskSandboxArgv(
  cmd: string,
  args: string[],
  cwd: string,
  options?: TaskSandboxOptions,
): { cmd: string; args: string[] } {
  if (config.taskSandbox !== 'bwrap') {
    return { cmd, args };
  }
  if (process.platform === 'win32') {
    throw new Error(
      'TASK_SANDBOX=bwrap 在 Windows 上不受支持；请取消 TASK_SANDBOX 以在无沙箱模式下运行任务',
    );
  }
  const bwrapPath = resolveBwrapPath();
  if (!bwrapPath) {
    throw new Error(
      'TASK_SANDBOX=bwrap 已配置，但 PATH 上没有 bwrap 二进制；'
        + '请安装 bubblewrap 或取消 TASK_SANDBOX（fail-closed，不降级沙箱）',
    );
  }

  const wd = BPATH.resolve(cwd);
  const workDirRoot = config.workDir ? BPATH.resolve(config.workDir) : '';
  const isUnderMaskedRoot = (p: string): boolean =>
    isStrictlyUnderDir(p, workDirRoot) || isStrictlyUnderDir(p, '/tmp');
  const isInsideWd = (p: string): boolean => p === wd || isStrictlyUnderDir(p, wd);

  const bwrapArgs: string[] = [
    '--die-with-parent',
    '--unshare-all',
    '--share-net',
    '--ro-bind', '/', '/',
  ];

  // P0 sandbox hardening: immediately after `--ro-bind / /`, mask the entire
  // executor workDirRoot with a fresh tmpfs so sibling execution directories,
  // callbacks/, dead-letter/, logs/, .claim-ledger/, .device-identity, and
  // .git_cache/ are invisible to the task. When workDirRoot lives under `/tmp`
  // (e.g. default `/tmp/autocodeflow/tasks`), emit `--tmpfs /tmp` BEFORE
  // `--tmpfs <workDirRoot>` so `--tmpfs /tmp` never overmounts/shadows the
  // workDirRoot tmpfs mount, and keep both ahead of `--bind <wd> <wd>` and
  // any `--ro-bind` mounts (matching executor-python/sandbox.py).
  let tmpMounted = false;
  if (workDirRoot && workDirRoot !== '/') {
    if (workDirRoot === '/tmp') {
      bwrapArgs.push('--tmpfs', '/tmp');
      tmpMounted = true;
    } else {
      if (isStrictlyUnderDir(workDirRoot, '/tmp')) {
        bwrapArgs.push('--tmpfs', '/tmp');
        tmpMounted = true;
      }
      bwrapArgs.push('--tmpfs', workDirRoot);
    }
  }
  if (!tmpMounted) {
    bwrapArgs.push('--tmpfs', '/tmp');
  }

  // Expose ONLY this task's execution workspace read-write.
  bwrapArgs.push('--bind', wd, wd);

  // Explicitly --ro-bind any task venv / interpreter / per-task NODE_PATH that
  // resides under a masked root (workDirRoot or /tmp), without re-exposing
  // sibling tasks or shared executor state.
  const roBindTargets = new Set<string>();
  const maybeAddRoBind = (target: string) => {
    const resolved = BPATH.resolve(target);
    if (!isUnderMaskedRoot(resolved)) return;
    if (isInsideWd(resolved)) return;
    if (resolved === workDirRoot || resolved === '/tmp') return;
    for (const existing of roBindTargets) {
      if (resolved === existing || isStrictlyUnderDir(resolved, existing)) return;
    }
    roBindTargets.add(resolved);
  };

  if (BPATH.isAbsolute(cmd)) {
    const resolvedCmd = BPATH.resolve(cmd);
    if (isUnderMaskedRoot(resolvedCmd) && !isInsideWd(resolvedCmd)) {
      maybeAddRoBind(
        resolveMaskedExecutableMountTarget(resolvedCmd, workDirRoot, isUnderMaskedRoot),
      );
    }
    const realCmd = safeRealpath(resolvedCmd);
    if (realCmd !== resolvedCmd && isUnderMaskedRoot(realCmd) && !isInsideWd(realCmd)) {
      maybeAddRoBind(
        resolveMaskedExecutableMountTarget(realCmd, workDirRoot, isUnderMaskedRoot),
      );
    }
  }

  const nodePathEnv = options?.env?.NODE_PATH;
  if (typeof nodePathEnv === 'string' && nodePathEnv.length > 0) {
    for (const segment of nodePathEnv.split(BPATH.delimiter)) {
      if (!segment) continue;
      maybeAddRoBind(segment);
    }
  }

  for (const roTarget of roBindTargets) {
    bwrapArgs.push('--ro-bind', roTarget, roTarget);
  }

  // Mask `<executorRoot>/.env` when present on disk so a sandboxed task cannot
  // read host executor credentials via the `--ro-bind / /` root filesystem.
  const executorEnvCandidates = options?.executorRoot
    ? [BPATH.resolve(options.executorRoot, '.env')]
    : Array.from(
        new Set([
          path.resolve(__dirname, '..', '..', '.env'),
          path.resolve(__dirname, '.env'),
        ]),
      );
  for (const envPath of executorEnvCandidates) {
    if (!isInsideWd(envPath) && fileExistsSafe(envPath)) {
      bwrapArgs.push('--ro-bind', '/dev/null', envPath);
    }
  }

  bwrapArgs.push(
    '--proc', '/proc',
    '--dev', '/dev',
    '--chdir', wd,
    '--',
    cmd,
    ...args,
  );

  return {
    cmd: bwrapPath,
    args: bwrapArgs,
  };
}

/**
 * EN-04：子进程退出原因的可读化（signal 不再被丢弃）。
 *
 * 旧实现在 `proc.on('close', (code) => { const exitCode = code ?? 1; ... })` 里
 * **完全忽略 signal 形参**：被 SIGKILL（OOM killer）/ SIGSEGV / SIGTERM 杀死的
 * 进程与「用户代码 return 1」在 message 里逐字同形，都是「进程以退出码 1 结束」。
 * 运维只能靠猜——而同一文件的内存看门狗有专属文案（「任务超出了 N MB 的内存
 * 上限」），说明「失败原因必须可归因」是本文件的既定要求。
 *
 * 语义：
 *   · signal 为空 → 逐字节保持旧行为（`code ?? 1` + 原有文案），存量断言语义不变；
 *   · signal 非空 → 文案含**信号名**（SIGKILL 额外提示可能 OOM/树杀）；
 *     exitCode 取 `128 + signo`（POSIX shell 惯例，admin 侧按数字分类可用）。
 *     本平台映射不到编号时 exitCode 保留 **null** 语义（绝不伪造成 1），
 *     signal 另以独立字段挂在错误对象上。
 */
export function describeProcessExit(
  code: number | null,
  signal: string | null,
): { exitCode: number | null; message: string } {
  if (!signal) {
    const exitCode = code ?? 1;
    return { exitCode, message: `进程以退出码 ${exitCode} 结束` };
  }
  const signalNumbers = os.constants.signals as Record<string, number | undefined>;
  const signo = signalNumbers[signal];
  const exitCode = typeof signo === 'number' ? 128 + signo : null;
  // SIGKILL 不可能由进程自身发起——列出真实来源，否则「信号 9」仍然等于没说。
  const oomHint =
    signal === 'SIGKILL'
      ? '（SIGKILL 只能由外部发出：常见原因是内核 OOM killer、执行器超时/停机树杀，或手动 kill -9）'
      : '';
  const codeHint =
    exitCode === null
      ? `（本平台无法把 ${signal} 映射为编号，故不填 exitCode）`
      : `，等效退出码 ${exitCode}`;
  const rawCodeHint = typeof code === 'number' ? `（Node 同时报告的 exit code=${code}）` : '';
  return {
    exitCode,
    message: `进程被信号 ${signal} 终止${rawCodeHint}${oomHint}${codeHint}`,
  };
}

const FINAL_FLUSH_TIMEOUT_MS = 3_000;

async function flushLogStreamBounded(
  pusher: LogStreamPusher | null,
  executionId: string | undefined,
  phase: string,
): Promise<void> {
  if (!pusher) return;
  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timeoutHandle = setTimeout(resolve, FINAL_FLUSH_TIMEOUT_MS);
    timeoutHandle.unref?.();
  });
  try {
    await Promise.race([
      pusher.finalFlush().catch((err) => {
        logger.debug(
          `[runProcess] ${phase} log stream flush failed for execution ${executionId}: ${err}`,
        );
      }),
      timeoutPromise,
    ]);
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

export function runProcess(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutSec: number,
  executionId?: string,
  lookupAbortTarget?: AbortTargetLookup,
  secretValues?: Iterable<string | null | undefined>,
): Promise<{ success: boolean; logs: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const redactorNeedles = collectExecutionSecretNeedles(executionId, env, secretValues);
    const stdoutRedactor = new SecretStreamRedactor(redactorNeedles);
    const stderrRedactor = new SecretStreamRedactor(redactorNeedles);
    const errorRedactor = new SecretStreamRedactor(redactorNeedles);

    // R6（task-27）：spawn 前最后一次 abort 闸。kill 端点 / 停机 grace-expiry
    // 都可能落在「prepare 的最后一个检查点之后、本进程登记进 runningTaskProcesses
    // 之前」的 async 段里（如 probeToolchain 的 await）——此刻运行表里没有目标，
    // killProcessTree 只能落空（kill 端点仅 warn 后返回 ok）。不在这里拦下，
    // 任务会在 abort 之后照常 spawn 并跑完：kill 已确认、进程却活着。此检查与
    // spawn/登记同处一个同步段，JS 单线程下不存在「检查后又被 abort」的缝隙。
    // R7 · task-30：拒绝文案由 execution-abort 的 reason 表决定（kill / 停机），
    // 本处只把结论转成 reject。
    const abortRefusal = abortRefusalError(
      executionId ? lookupAbortTarget?.(executionId) : undefined,
    );
    if (abortRefusal) {
      reject(abortRefusal);
      return;
    }
    // 4-3（audit-r4 F-1 parity）：沙箱 argv 解析在 spawn 之前完成，fail-closed
    // ——bwrap 缺失/平台不支持时拒绝任务，不进入 spawn。
    let argvSpec: { cmd: string; args: string[] };
    try {
      argvSpec = buildTaskSandboxArgv(cmd, args, cwd, { env });
    } catch (sandboxErr) {
      const rawMsg = sandboxErr instanceof Error ? sandboxErr.message : String(sandboxErr);
      reject(new Error(errorRedactor.scrub(rawMsg)));
      return;
    }
    // W-14 (windows-findings R-08/2.9): on win32 the child must NOT share the
    // executor's console — a console Ctrl+C/CTRL_BREAK event is delivered to
    // every attached process, hard-killing running tasks instantly (0xC000013A)
    // and bypassing gracefulShutdown's drain + killRunningTaskProcesses tree
    // kill entirely, which orphaned the tasks' own detached grandchildren.
    // windowsHide gives the child its own hidden console (CREATE_NO_WINDOW);
    // reaping stays with the executor (timeout taskkill /T /F, P-7).
    // L-3：POSIX 下把最终 argv 包一层 sh+ulimit（NOFILE/CPU）；win32 原样返回。
    // 必须在 bwrap 包装之后再包——ulimit 沿 sh → bwrap → 任务树继承。
    const rlimitArgv = applyTaskRlimits(argvSpec.cmd, argvSpec.args, timeoutSec);
    const proc = spawn(rlimitArgv.cmd, rlimitArgv.args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      // NETOPT-9-2: no stdin pipe (the default would hold an open write end in
      // the executor forever). Tasks that read stdin (python input(), shell
      // read, CLIs that detect a pipe) previously hung until timeout — or, with
      // timeout=0 (unbounded), occupied a capacity slot permanently until the
      // kill endpoint. Mirrors run-command.ts stdio: ['ignore','pipe','pipe'].
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // W-24 (windows-findings): when spawn fails on Windows (ENOENT — bad
    // executable, unreadable/oversized cwd e.g. >260-char WORK_DIR without
    // LongPathsEnabled), node fires 'error' on the half-open stdio SOCKETS in
    // addition to the ChildProcess 'error' handler below. An unhandled socket
    // error is an uncaughtException that KILLS THE WHOLE EXECUTOR (observed:
    // one task crash took down every running task). No-op guards here route
    // the failure into the proc-level handler; the task fails, the executor
    // lives.
    proc.stdout?.on('error', () => { /* surfaced via proc 'error' event */ });
    proc.stderr?.on('error', () => { /* surfaced via proc 'error' event */ });
    // Bounded accumulator — an unbounded `logs += output` OOMs the executor
    // on chatty tasks (memory peaks before the 10k callback truncation).
    const logBuffer = new BoundedLogBuffer();
    // RT-LOG: Real-time log stream pusher for incremental log streaming
    const logStreamPusher = executionId ? new LogStreamPusher(executionId) : null;
    // Guard against close firing after timeout has already rejected the promise
    let settled = false;

    registerRunningTaskProcess(executionId ?? `pid-${proc.pid}`, proc);

    // NETOPT-9-8: decode with StringDecoder so a multi-byte UTF-8 sequence
    // split across chunk boundaries is not corrupted into U+FFFD (CJK output
    // from python/node tasks previously got mojibake'd in both the in-memory
    // callback logs and the on-disk log backfill).
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    // RT-LOG: Helper to process redacted output into lines and stream them.
    // R164-A1: `stream` 参与 pusher 的残行缓冲归属。stdout/stderr 是两条独立
    // 管道，各自按任意字节边界到达——把两路的半行放进同一个缓冲，stdout 的
    // 残行就会被拼到 stderr 的下一行前面（一行内容张冠李戴）。行号空间仍只有
    // 一个（按到达顺序），只有**残行**按流隔离。
    const processOutput = (output: string, stream: LogStream) => {
      if (!output) return;
      logBuffer.append(output);
      if (executionId) {
        appendLog(executionId, output);
        // RT-LOG: 交给 pusher 自己按行切分——它保留跨 chunk 的半行缓冲，
        // 行号才能与回调日志逐行对齐（此处再切一次会把一行劈成两行、
        // 并丢掉空行）。
        logStreamPusher?.addOutput(output, stream);
      }
    };

    const onStdoutData = (d: Buffer) => {
      const decoded = stdoutDecoder.write(d);
      if (!decoded) return;
      processOutput(stdoutRedactor.write(decoded), 'stdout');
    };
    const onStderrData = (d: Buffer) => {
      const decoded = stderrDecoder.write(d);
      if (!decoded) return;
      processOutput(stderrRedactor.write(decoded), 'stderr');
    };
    proc.stdout?.on('data', onStdoutData);
    proc.stderr?.on('data', onStderrData);

    const flushStreams = () => {
      // NETOPT-9-8 + R176 + secret redaction: flush trailing partial UTF-8 bytes
      // through the per-stream redactors, then drain any overlap carry buffer so
      // all three sinks (logBuffer, appendLog, logStreamPusher) stay aligned.
      const stdoutTail = stdoutDecoder.end();
      if (stdoutTail) {
        processOutput(stdoutRedactor.write(stdoutTail), 'stdout');
      }
      processOutput(stdoutRedactor.flush(), 'stdout');

      const stderrTail = stderrDecoder.end();
      if (stderrTail) {
        processOutput(stderrRedactor.write(stderrTail), 'stderr');
      }
      processOutput(stderrRedactor.flush(), 'stderr');
    };

    const unregister = () => {
      unregisterRunningTaskProcess(executionId ?? `pid-${proc.pid}`);
    };

    // BUG-PLAT-12: 超时/内存看门狗强杀时摘除 stdout/stderr 的 data 监听并销毁管道，
    // 防止仍存活的孙进程继续持有 fd 导致句柄泄漏或在终态结算后写入晚到日志。
    // 保留 error 守卫（见上方 W-24）以免 destroy() 触发未捕获异常。
    const detachStdio = () => {
      proc.stdout?.off('data', onStdoutData);
      proc.stderr?.off('data', onStderrData);
      if (typeof proc.stdout?.destroy === 'function') {
        proc.stdout.destroy();
      }
      if (typeof proc.stderr?.destroy === 'function') {
        proc.stderr.destroy();
      }
    };

    // 改动4：timeoutSec=0/Infinity → 不限时，不挂 kill 定时器（setTimeout
    // 传 Infinity 会溢出为立即触发）。
    const timer = timeoutSec && Number.isFinite(timeoutSec)
      ? setTimeout(() => {
          if (settled) return;
          settled = true;
          if (stopMemoryWatchdog) {
            stopMemoryWatchdog();
            stopMemoryWatchdog = null;
          }
          detachStdio();
          flushStreams();
          // B-06: kill the entire process group so child processes spawned by the task are also terminated
          killProcessTree(proc, 'SIGKILL');
          unregister();
          // Attach collected logs like the close path does — otherwise the
          // failure callback carries no logs and the admin-side full-log
          // backfill (LOG-01) never triggers.
          const timeoutErr = new Error(
            errorRedactor.scrub(`任务执行超时（${timeoutSec}s）`),
          ) as Error & { logs: string };
          timeoutErr.logs = logBuffer.toString();
          void flushLogStreamBounded(logStreamPusher, executionId, 'timeout').then(() => {
            reject(timeoutErr);
          });
        }, timeoutSec * 1000)
      : null;

    // 4-2（audit-r4）：任务内存看门狗（默认 2048MB；TASK_MEMORY_LIMIT_MB=0
    // 关闭）。node 侧无 RLIMIT 等价物，用 RSS 周期采样 + 超限树杀达成
    // 「失控任务不能 OOM 宿主」的防护（python 侧 RLIMIT_AS 同量级）。采样
    // 器按平台选：Linux /proc 进程树求和（含孙进程），Windows tasklist 直系
    // 子进程（best-effort，模块注释已文档化）。超限回调与 close/timeout 共用
    // settled 守卫：先 settle + 停看门狗 + 树杀 + 附日志 reject，绝不双发。
    let stopMemoryWatchdog: (() => void) | null = null;
    if (proc.pid !== undefined && config.taskMemoryLimitMb > 0) {
      stopMemoryWatchdog = startMemoryWatchdog({
        pid: proc.pid,
        limitMb: config.taskMemoryLimitMb,
        sampler: process.platform === 'win32' ? winTasklistSampler : linuxProcTreeSampler,
        intervalMs: config.taskMemoryWatchdogIntervalMs,
        onExceed: () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (stopMemoryWatchdog) {
            stopMemoryWatchdog();
            stopMemoryWatchdog = null;
          }
          detachStdio();
          flushStreams();
          killProcessTree(proc, 'SIGKILL');
          unregister();
          const memErr = new Error(
            errorRedactor.scrub(`任务超出了 ${config.taskMemoryLimitMb}MB 的内存上限`),
          ) as Error & { logs: string };
          memErr.logs = logBuffer.toString();
          void flushLogStreamBounded(logStreamPusher, executionId, 'memory-watchdog').then(() => {
            reject(memErr);
          });
        },
      });
    }

    proc.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (timer) clearTimeout(timer);
      if (stopMemoryWatchdog) {
        stopMemoryWatchdog();
        stopMemoryWatchdog = null;
      }
      unregister();
      if (settled) return;
      settled = true;
      flushStreams();
      // EN-04：signal 形参此前被整个丢弃，SIGKILL(OOM)/SIGSEGV/SIGTERM 与
      // 「用户代码 return 1」逐字同形。可归因的退出原因见 describeProcessExit。
      const outcome = describeProcessExit(code, signal ?? null);
      const exitCode = outcome.exitCode;
      void flushLogStreamBounded(logStreamPusher, executionId, 'close').then(() => {
        if (exitCode !== 0) {
          // Attach logs and exitCode as properties so callers can surface them independently
          const err = new Error(errorRedactor.scrub(outcome.message)) as Error & {
            logs: string;
            exitCode: number | null;
            signal?: string | null;
          };
          (err as any).logs = logBuffer.toString();
          // 映射不到信号编号时保留 null 语义（runTask 侧 typeof==='number' 判定会
          // 省略回调里的 exitCode），绝不用 1 冒充。
          (err as any).exitCode = exitCode;
          if (signal) (err as any).signal = signal;
          reject(err);
        } else {
          resolve({ success: true, logs: logBuffer.toString(), exitCode });
        }
      });
    });

    proc.on('error', (err: Error) => {
      if (timer) clearTimeout(timer);
      if (stopMemoryWatchdog) {
        stopMemoryWatchdog();
        stopMemoryWatchdog = null;
      }
      unregister();
      if (settled) return;
      settled = true;
      flushStreams();
      // W-24: surface spawn failures (ENOENT on Windows from an unreachable
      // cwd, incl. >260-char WORK_DIR without LongPathsEnabled) with a hint
      // pointing at the most likely cause + the OS toggle, instead of a bare
      // code.
      const hint =
        err && (err as NodeJS.ErrnoException).code === 'ENOENT' && cwd && cwd.length > 259
          ? '（cwd 路径超过 Windows MAX_PATH（260）——请启用 LongPathsEnabled '
            + '或缩短 WORK_DIR）'
          : '';
      const wrapped = new Error(errorRedactor.scrub(`${err.message}${hint}`)) as Error & {
        logs?: string;
        exitCode?: number;
      };
      wrapped.logs = logBuffer.toString();
      wrapped.exitCode = -1;
      void flushLogStreamBounded(logStreamPusher, executionId, 'error').then(() => {
        reject(wrapped);
      });
    });
  });
}
