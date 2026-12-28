/**
 * 本地工作台终端 PTY：Node child_process + shell，无任何 Electron 依赖。
 *
 * 安全边界：
 * - cwd 固定为创建时主进程校验过的 workspaceRoot，后续请求只认 sessionId；
 * - 参数数组传给 spawn，绝不拼接 shell 串；
 * - 只继承一份最小环境，且只把 \u001b]0;title\u0007 这类数据输出给 renderer；
 * - 最多 4 个活跃 session，退出/杀进程即清理并广播。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as os from 'node:os';
import { normalize as pathNormalize, resolve as pathResolve } from 'node:path';
import type { TerminalDataPayload, TerminalSessionResult } from './types';
import {
  createTerminalBlockIndex,
  formatBlockForAgentPrompt,
  getLastFailedBlock,
  type FormatTerminalBlockOptions,
  type TerminalBlockIndex,
  type TerminalCommandBlock,
} from './terminal-block-index';

const MAX_SESSIONS = 4;
const MAX_WRITE_BYTES = 64 * 1024;
const MAX_DATA_PAYLOAD = 64 * 1024;
const MAX_RETAINED_BLOCK_INDEXES = 16;

interface TerminalEntry {
  sessionId: string;
  workspaceRoot: string;
  child: ChildProcessWithoutNullStreams;
  blockIndex: TerminalBlockIndex;
  cols?: number;
  rows?: number;
}

const active = new Map<string, TerminalEntry>();
const recentBlockIndexes = new Map<string, TerminalBlockIndex>();
const dataSubscribers = new Set<(payload: TerminalDataPayload) => void>();

function rememberBlockIndex(sessionId: string, blockIndex: TerminalBlockIndex): void {
  recentBlockIndexes.delete(sessionId);
  recentBlockIndexes.set(sessionId, blockIndex);
  while (recentBlockIndexes.size > MAX_RETAINED_BLOCK_INDEXES) {
    const oldest = recentBlockIndexes.keys().next().value;
    if (oldest === undefined) break;
    recentBlockIndexes.delete(oldest);
  }
}

function workspaceKey(raw: string): string {
  const normalized = pathNormalize(pathResolve(raw));
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function safeShell(): { command: string; args: string[] } {
  const configured = process.env.ACF_TERMINAL_SHELL;
  if (configured && configured.length <= 512 && !/[\r\n\0]/.test(configured)) {
    return { command: configured, args: ['-l'] };
  }
  if (process.platform === 'win32') {
    return { command: process.env.ComSpec || 'cmd.exe', args: ['/Q', '/K'] };
  }
  return { command: process.env.SHELL || '/bin/sh', args: ['-l'] };
}

/** 最小环境：不把主进程 token/凭据/完整 env 暴露给 shell 或 renderer。 */
function safeEnv(): NodeJS.ProcessEnv {
  return {
    HOME: os.homedir(),
    USER: process.env.USER ?? '',
    LOGNAME: process.env.LOGNAME ?? process.env.USER ?? '',
    SHELL: process.env.SHELL ?? '/bin/sh',
    TERM: 'xterm-256color',
    PATH: process.env.PATH ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
  };
}

function broadcast(sessionId: string, data: string): void {
  if (!data) return;
  const payload: TerminalDataPayload = { sessionId, data };
  for (const cb of [...dataSubscribers]) {
    try { cb(payload); } catch { /* 订阅方异常不影响 PTY */ }
  }
}

function cleanup(entry: TerminalEntry): void {
  if (active.get(entry.sessionId) !== entry) return;
  active.delete(entry.sessionId);
}

function attach(entry: TerminalEntry): void {
  const { child, sessionId } = entry;
  // 子进程退出/管道关闭后若恰逢写入，stdin 会异步发射 EPIPE；必须监听防主进程崩溃。
  child.stdin.on('error', () => { /* 忽略管道写错误 */ });
  child.stdout.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    entry.blockIndex.feed(text);
    if (text.length > MAX_DATA_PAYLOAD) {
      for (let i = 0; i < text.length; i += MAX_DATA_PAYLOAD) {
        broadcast(sessionId, text.slice(i, i + MAX_DATA_PAYLOAD));
      }
      return;
    }
    broadcast(sessionId, text);
  });
  child.stderr.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    entry.blockIndex.feed(text);
    broadcast(sessionId, text.length > MAX_DATA_PAYLOAD ? text.slice(0, MAX_DATA_PAYLOAD) : text);
  });
  const onExit = (): void => {
    cleanup(entry);
    broadcast(sessionId, '\r\n[terminal process exited]\r\n');
  };
  child.once('exit', onExit);
  child.once('error', (error: Error) => {
    cleanup(entry);
    broadcast(sessionId, `\r\n[terminal error: ${String(error.message).slice(0, 200)}]\r\n`);
  });
}

/** 跨平台终止整棵终端进程树：POSIX 杀独立进程组 (-pid)，Windows 走 taskkill /T /F。 */
function signalTerminalTree(
  child: ChildProcessWithoutNullStreams,
  signal: 'SIGTERM' | 'SIGKILL',
): void {
  const pid = child.pid;
  if (process.platform === 'win32') {
    if (typeof pid === 'number' && pid > 0) {
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          detached: true,
          stdio: 'ignore',
        });
        killer.on('error', () => { /* taskkill 不可用时忽略 */ });
        killer.unref?.();
        return;
      } catch {
        /* 回落到直接 kill */
      }
    }
    try { child.kill(signal); } catch { /* 已退出 */ }
    return;
  }
  if (typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      /* 进程组不存在或已退出时回落单进程 kill */
    }
  }
  try { child.kill(signal); } catch { /* 已退出 */ }
}

function stopTerminalEntry(entry: TerminalEntry, force: boolean): void {
  cleanup(entry);
  if (force) {
    signalTerminalTree(entry.child, 'SIGKILL');
    return;
  }
  signalTerminalTree(entry.child, 'SIGTERM');
  const timer = setTimeout(() => {
    if (entry.child.exitCode === null && entry.child.signalCode === null) {
      signalTerminalTree(entry.child, 'SIGKILL');
    }
  }, 1000);
  timer.unref?.();
  entry.child.once('exit', () => { clearTimeout(timer); });
}

/** 创建会话：workspaceRoot 必须由调用方（IPC 层）按 sessionId 归属校验后传入。 */
export function createTerminalSession(input: {
  sessionId: string;
  workspaceRoot: string;
}): TerminalSessionResult {
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
  const workspaceRoot = typeof input?.workspaceRoot === 'string' ? input.workspaceRoot.trim() : '';
  if (!sessionId || !workspaceRoot) return { ok: false, error: 'invalid_input' };
  if (active.has(sessionId)) return { ok: true, sessionId };
  if (active.size >= MAX_SESSIONS) return { ok: false, error: 'too_many_sessions' };

  const shell = safeShell();
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(shell.command, shell.args, {
      cwd: pathResolve(workspaceRoot),
      env: safeEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // POSIX 独立进程组，便于 kill(-pid) 一次回收 shell 及其派生孙进程；Windows 走 taskkill /T /F。
      detached: process.platform !== 'win32',
    });
  } catch {
    return { ok: false, error: 'spawn_failed' };
  }
  const blockIndex = createTerminalBlockIndex({ sessionId });
  const entry: TerminalEntry = {
    sessionId,
    workspaceRoot: workspaceKey(workspaceRoot),
    child,
    blockIndex,
  };
  active.set(sessionId, entry);
  rememberBlockIndex(sessionId, blockIndex);
  attach(entry);
  return { ok: true, sessionId };
}

export function writeTerminal(sessionId: string, data: string): boolean {
  const entry = active.get(sessionId);
  if (!entry || typeof data !== 'string') return false;
  const payload = Buffer.from(data, 'utf8');
  if (payload.length === 0 || payload.length > MAX_WRITE_BYTES) return false;
  if (entry.child.stdin.destroyed || !entry.child.stdin.writable) return false;
  try {
    entry.child.stdin.write(payload);
    return true;
  } catch {
    return false;
  }
}

export function resizeTerminal(sessionId: string, cols: number, rows: number): boolean {
  const entry = active.get(sessionId);
  if (!entry) return false;
  if (!Number.isFinite(cols) || !Number.isFinite(rows)) return false;
  if (entry.child.stdin.destroyed || !entry.child.stdin.writable) return false;
  const width = Math.max(1, Math.min(500, Math.trunc(cols)));
  const height = Math.max(1, Math.min(500, Math.trunc(rows)));
  // 本模块采用 piped stdio（非真实 PTY），不能往 child.stdin 注入原始 ANSI 转义序列
  // （否则会直接污染 shell 命令输入流）；只钳位并记录终端尺寸。
  entry.cols = width;
  entry.rows = height;
  return true;
}

export function killTerminal(sessionId: string): boolean {
  const entry = active.get(sessionId);
  if (!entry) return false;
  stopTerminalEntry(entry, false);
  return true;
}

export function onTerminalData(cb: (payload: TerminalDataPayload) => void): () => void {
  if (typeof cb !== 'function') return () => undefined;
  dataSubscribers.add(cb);
  return () => { dataSubscribers.delete(cb); };
}

export function activeTerminalCount(): number {
  return active.size;
}

/** 返回指定终端会话的 OSC 133 命令块列表（已本地脱敏且受环形容量约束）。 */
export function getTerminalBlocks(sessionId: string): TerminalCommandBlock[] {
  const cleanId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!cleanId) return [];
  const index = active.get(cleanId)?.blockIndex ?? recentBlockIndexes.get(cleanId);
  return index ? [...index.getBlocks()] : [];
}

/** 返回指定终端会话最近一条失败的 OSC 133 命令块；无失败块返回 null。 */
export function getLastFailedTerminalBlock(sessionId: string): TerminalCommandBlock | null {
  const cleanId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!cleanId) return null;
  const index = active.get(cleanId)?.blockIndex ?? recentBlockIndexes.get(cleanId);
  return index ? getLastFailedBlock(index) : null;
}

/** 将 OSC 133 命令块格式化为 ≤4 KiB 的本地脱敏 Agent Prompt 文本。 */
export function formatTerminalBlockPrompt(
  block: TerminalCommandBlock,
  options?: FormatTerminalBlockOptions,
): string {
  return formatBlockForAgentPrompt(block, options);
}

/** 同步回收所有活跃终端进程树（主进程 before-quit 与 selftest 共用）。 */
export function disposeAllTerminals(): void {
  for (const entry of [...active.values()]) stopTerminalEntry(entry, true);
  recentBlockIndexes.clear();
}
