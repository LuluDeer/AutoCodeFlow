import { spawn, ChildProcess } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { buildChildEnv } from './env-whitelist';

export interface RunCommandOptions {
  cwd?: string;
  /** 子进程环境。**省略时不是继承 process.env**，而是 SEC-01 白名单 +
   *  git/代理/CA 的受控 passthrough（见 defaultCommandEnv）；调用方不得把
   *  整个 process.env 直接传进来。 */
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  shell?: boolean;
  /** Abort signal: when fired the child's whole process tree is killed
   *  immediately (the close handler then resolves with a non-zero status).
   *  Used by the execution kill endpoint to break a prepare-phase
   *  git/npm out of the 60–300s waits without a per-process hard kill. */
  signal?: AbortSignal;
}

export interface RunCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * `runCommand` 的默认子进程环境 = SEC-01 白名单（`buildChildEnv()`）+ git
 * 传输/凭据链路的少量宿主变量。
 *
 * 为什么必须有默认值：`spawn` 的 `env` 缺省是**继承整个 process.env**。调用方
 * 一旦忘记传 `env`（当前是 `git-cache.ts` 的 `runGit` 与 `deploy.ts` 的
 * git clone/checkout），git 子进程就会拿到 `EXECUTOR_SHARED_TOKEN` /
 * `EXECUTOR_SECRET` / `NPM_REGISTRY_TOKEN` 以及宿主 `NODE_OPTIONS` /
 * `LD_PRELOAD` / `DYLD_*` 等可劫持子进程的变量——这与 SEC-01 的「子进程只
 * 看白名单」纪律相反（`buildChildEnv` 自己挡不住「不传 env」这条路径）。
 *
 * 为什么不直接把 `SSH_AUTH_SOCK` 等加进 `ENV_WHITELIST`：那份清单是协议级
 * `envForward` 事实源（改动需三端同步），而这是 **runCommand 的实现默认值**、
 * 只服务 git 这类 prepare 子进程，不应扩大任务子进程的转发面。代理/CA 变量
 * 也在这里显式保留，避免收紧默认 env 后破坏企业代理与自签 CA 的部署。
 */
const COMMAND_ENV_PASSTHROUGH = [
  // SSH / git askpass / git transport
  'SSH_AUTH_SOCK', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE',
  'GIT_ASKPASS', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_PROXY_COMMAND',
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM',
  'GIT_TERMINAL_PROMPT',
  // HTTP(S) proxy（git/curl 两者都认大小写变体）
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  // 自定义 CA / 关闭校验（运维显式配置，非任务载荷）
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE',
  'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'GIT_SSL_NO_VERIFY',
] as const;

function defaultCommandEnv(): NodeJS.ProcessEnv {
  const env = buildChildEnv();
  for (const key of COMMAND_ENV_PASSTHROUGH) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

const WIN32_TASKKILL_FALLBACK_MS = 2_000;

/** Kill a child process and — on POSIX — its entire process group.
 *  Children are spawned detached (group leaders), so the negative pid takes
 *  down the whole tree instead of orphaning grandchildren. */
export function killProcessTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (child.pid === undefined) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (_) {
      /* process group may already be gone — fall through to the direct kill */
    }
    try { child.kill(signal); } catch (_) { /* already dead */ }
  } else {
    // W-02/parity with executor-python: Node's child.kill on Windows only
    // terminates the direct child (grandchildren linger). taskkill /T /F walks
    // the pid tree so a killed task cannot orphan its own spawns.
    // /F is forced (no graceful path exists for console trees on Windows).
    //
    // P1 race fix: do NOT invoke child.kill(signal) synchronously right after
    // spawning taskkill — TerminateProcess kills the root before taskkill
    // snapshots the live process tree, orphaning grandchildren. Defer direct
    // child.kill(signal) to taskkill's 'error' / non-zero 'exit' callback plus
    // a short unref'd fallback timer in case taskkill itself stalls.
    let directKilled = false;
    const fallbackKill = () => {
      if (directKilled) return;
      directKilled = true;
      try { child.kill(signal); } catch (_) { /* already dead */ }
    };
    try {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      if (!killer || typeof killer.on !== 'function') {
        fallbackKill();
        return;
      }
      const fallbackTimer = setTimeout(fallbackKill, WIN32_TASKKILL_FALLBACK_MS);
      fallbackTimer.unref?.();
      const cancelFallback = () => clearTimeout(fallbackTimer);
      if (typeof child.once === 'function') {
        child.once('exit', cancelFallback);
        child.once('close', cancelFallback);
      }
      // W-24 同款：spawn 的失败（ENOENT/EACCES）是异步 'error' 事件，try/catch
      // 接不到；没有监听器时 EventEmitter 会抛成 uncaughtException，单个任务的
      // 超时/abort 就能打死整个执行器。出错或非零退出时立即退回 direct kill。
      killer.on('error', () => {
        cancelFallback();
        fallbackKill();
      });
      killer.on('exit', (code) => {
        cancelFallback();
        if (code !== 0) {
          fallbackKill();
        }
      });
    } catch (_) {
      /* taskkill unavailable synchronously — fall back to direct kill immediately */
      fallbackKill();
    }
  }
}

/** Promise-wrapped spawn: git/npm/pip must never use spawnSync on the request
 *  path — a synchronous 120–300s wait stalls heartbeats, /health and every API.
 *  The child is detached on POSIX so timeouts can kill its whole group.
 *
 *  P2-6（node 半边，本轮审计）：POSIX 下把 prepare 阶段子进程包一层
 *  `/bin/sh -c 'ulimit …; cmd=$1; shift; exec "$cmd" "$@"'`——与任务进程的
 *  applyTaskRlimits（process-rlimits.ts）同款包装、同源配置（TASK_NOFILE_
 *  LIMIT / TASK_CPU_LIMIT_SECONDS / TASK_FSIZE_LIMIT_MB）。动因：prepare 阶段
 *  的 git/npm/uv 是执行器派生的子进程，此前完全在资源限制之外——恶意包的
 *  install 脚本（npm lifecycle / wheel build）可在无 NOFILE/CPU/FSIZE 约束下
 *  跑任意代码（fd 耗尽拖垮执行器、写满盘）。ulimit 失败（容器硬限制低于设定
 *  值）静默放行——`;` 分隔保证 exec 始终执行，与任务侧 best-effort 语义一致。
 *  win32 无 ulimit 原语，原样返回（applyTaskRlimits 的既有平台守卫同款）。
 *  注意 detached + killProcessTree 的组杀语义不受影响：exec 不换 pid，sh 即
 *  进程组组长。 */
import { buildPrepareRlimitStatements } from './process-rlimits';

function wrapWithRlimits(
  cmd: string,
  args: string[],
): { cmd: string; args: string[] } {
  if (process.platform === 'win32') {
    return { cmd, args };
  }
  const statements = buildPrepareRlimitStatements();
  if (statements.length === 0) {
    return { cmd, args };
  }
  // R12-fix（process-rlimits.ts 同款注记）：`exec "$0" "$@"` 是错的（$0 会吃掉
  // 第一个参数）；POSIX 兼容写法：取命令到变量 → shift → `exec "$cmd" "$@"`。
  const script = `${statements.join('; ')}; cmd=$1; shift; exec "$cmd" "$@"`;
  return { cmd: '/bin/sh', args: ['-c', script, 'task', cmd, ...args] };
}

export function runCommand(
  cmd: string,
  args: string[],
  opts: RunCommandOptions = {},
): Promise<RunCommandResult> {
  return new Promise((resolve) => {
    // P2-6: rlimit 包装只施加于**长任务型**子进程（git/npm/uv/pip——全部经
    // opts.timeout 或 opts.signal 驱动收尾）；纯探测类（which/env 探测无
    // timeout）保持原样，避免给高频探测加 /bin/sh 一跳。判定用「带 timeout
    // 或带 signal」两个既有信号，与调用面自然对齐（deploy/execute 的全部
    // runCommand 调用至少带其一）。
    const isLongRunning = opts.timeout !== undefined || opts.signal !== undefined;
    const argvSpec = isLongRunning ? wrapWithRlimits(cmd, args) : { cmd, args };
    // W-25（win32 abort 竞态）：不要把 signal 交给 Node 的 spawn。
    // spawn 内部先注册自己的 abort 监听（node v24 lib/child_process.js:903-915），
    // abort 时 `abortChildProcess()` → `child.kill(SIGTERM)` → libuv 在 win32 上
    // 对 SIGTERM 无条件 TerminateProcess（src/win/process.c），只杀**直接子进程**；
    // 它跑在本函数下方的 onAbort 之前，等我们发起 taskkill /T /F 时根进程已死，
    // 孙进程成为孤儿。摘掉后仍由本函数自己的 onAbort → killProcessTree 收整树。
    // POSIX 必须逐字保持原行为：负 pid 组杀在组长先死后仍能回收整组，且既有
    // 用例依赖 Node 侧的 AbortError 时序。
    const spawnOpts: RunCommandOptions = { ...opts, env: opts.env ?? defaultCommandEnv() };
    if (process.platform === 'win32') delete spawnOpts.signal;
    // W-25b：`timeout` 也不能交给 Node 的 spawn。Node 内部对 `options.timeout`
    // 的处理与 signal 同源（lib/child_process.js 的 killChildProcess），只对
    // **直接子进程**发 killSignal；本函数真正的超时收尾是下面的
    // `setTimeout → killProcessTree(SIGKILL)`（POSIX 负 pid 组杀 / win32
    // taskkill /T /F）。若两套定时器同时存在，Node 的先注册、先触发：win32
    // 上组长先死会让随后的 taskkill 找不到可枚举的进程树（W-25 同款孤儿
    // 窗口）；POSIX 上直接子进程收到 SIGTERM 后若正常退出，`close` 会先到并
    // clearTimeout，本函数的组杀反而被跳过，孙进程可留在原进程组里。因此
    // 只保留本函数自己的定时器（超时语义原本就是「树杀」）。
    delete spawnOpts.timeout;
    const child = spawn(argvSpec.cmd, argvSpec.args, {
      ...spawnOpts,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // W-24: guard the stdio sockets' 'error' event (see execute.ts runProcess).
    // Without these, a failed spawn (ENOENT) emits an unhandled socket error
    // that becomes an uncaughtException and kills the whole executor process.
    child.stdout?.on('error', () => { /* surfaced via child 'error' handler */ });
    child.stderr?.on('error', () => { /* surfaced via child 'error' handler */ });
    // Cap captured output so a chatty child cannot balloon executor memory.
    const CAP = 10 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    // P3-14: 每流最多追加一条截断标记。
    let stdoutTruncated = false;
    let stderrTruncated = false;
    // NETOPT-9-8 (same as execute.ts runProcess): decode with StringDecoder so
    // a multi-byte UTF-8 sequence split across chunk boundaries is not turned
    // into U+FFFD per chunk. runCommand's callers (deploy / interpreters /
    // runtime-detection) feed this text to logs, manifests and probes.
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const timer = opts.timeout
      ? setTimeout(() => {
          killProcessTree(child, 'SIGKILL');
        }, opts.timeout)
      : null;
    // Abort support (execution kill during prepare): killing the tree makes
    // the child exit, the close handler below resolves — callers treat the
    // non-zero status as the failure signal and re-check the abort flag.
    //
    // R5（task-25）：**整组回收此前在 abort 时整体失效**（实测，见
    // deploy-abort.spec.ts）。
    //
    // 机制：`spawn(..., { ...opts })` 把调用方的 AbortSignal 一并交给 Node，
    // Node 在内部注册了自己的 abort 监听。abort 触发时监听按注册顺序执行：
    //   1. Node 的监听先跑 → `abortChildProcess()` 杀掉**只有组长这一个 pid** 的
    //      子进程，并 emit `error`(AbortError)；
    //   2. 我们的 `child.on('error')` 立刻 `clearWatchers()`；
    //   3. `clearWatchers` 里 `removeEventListener('abort', onAbort)` —— 此刻
    //      abort 事件**仍在派发中**，按 DOM/Node 语义移除尚未调用的监听会让它
    //      **不再被调用** ⇒ `killProcessTree(child, 'SIGKILL')` 从未执行。
    //
    // 后果：`git clone` 的 sh 组长被 Node 杀掉，但它 `&` 起的孙进程（npm/pip 的
    // 真实工作进程）留在原进程组里继续跑——执行器退出后就是孤儿（`ps` 实测
    // abort 后父与孙都仍存活）。
    //
    // 修法（**保持 spawn 收到 signal 的既有契约**，execute.spec.ts 有断言）：
    // `clearWatchers` 只在**信号尚未触发**时摘监听。已触发时监听要么已经跑过
    // （`once: true` 自动摘除），要么正处在派发中（此时绝不能摘——那正是缺陷）。
    // 这样正常收尾（未 abort 的 close/error）仍会摘掉监听，不留泄漏。
    const abortSignal = opts.signal;
    const onAbort = () => {
      killProcessTree(child, 'SIGKILL');
    };
    if (abortSignal) {
      if (abortSignal.aborted) onAbort();
      else abortSignal.addEventListener('abort', onAbort, { once: true });
    }
    const clearWatchers = () => {
      if (timer) clearTimeout(timer);
      // ⚠️ 已 abort ⇒ **不得**摘监听（见上）。这条判断就是本缺陷的修复点。
      if (!abortSignal?.aborted) abortSignal?.removeEventListener('abort', onAbort);
    };
    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < CAP) {
        stdout += stdoutDecoder.write(d);
      } else if (!stdoutTruncated) {
        // P3-14（本轮审计）：达上限后静默丢弃改为**一次性截断标记**——与
        // 任务输出 BoundedLogBuffer 的 marker 语义对齐（admin 的
        // LOG_TRUNCATION_MARKER 按 /\[\s*(?:logs\s+)?truncated\b/i 识别），
        // 运维/用户看到 marker 才知道诊断信息被截，而不是把「缺尾巴」误读
        // 为完整输出。marker 追加后不再重复（每流一条）。
        stdoutTruncated = true;
        stdout += stdoutDecoder.write(
          Buffer.from('\n... [logs truncated, prepare-phase output exceeded 10MB capture cap] ...\n'),
        );
      }
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < CAP) {
        stderr += stderrDecoder.write(d);
      } else if (!stderrTruncated) {
        stderrTruncated = true;
        stderr += stderrDecoder.write(
          Buffer.from('\n... [logs truncated, prepare-phase output exceeded 10MB capture cap] ...\n'),
        );
      }
    });
    child.on('error', (err) => {
      clearWatchers();
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      resolve({ status: null, stdout, stderr: `${stderr}${err.message}` });
    });
    child.on('close', (code) => {
      clearWatchers();
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      resolve({ status: code, stdout, stderr });
    });
  });
}
