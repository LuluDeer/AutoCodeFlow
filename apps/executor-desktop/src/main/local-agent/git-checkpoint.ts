/* ALLOW: Wave 42 DESK-2 Shadow-Git 隔离快照引擎：init/快照/回退/清理集中在本文件，非注释行 1027；拆分属独立重构任务。 */
/**
 * Wave 42 DESK-2 — Shadow-Git Workspace Checkpoint Engine（隔离影子 git 快照）。
 *
 * 设计边界：
 *  - 每个会话一个**独立影子 git 目录**：
 *      <userData>/local-agent-checkpoints/<sha256(sessionId)[0..32]>
 *    全部 git 调用显式带 GIT_DIR=<shadowDir> + GIT_WORK_TREE=<workspaceRoot>，
 *    绝不读写工作区自己的 `.git/`，也绝不触碰用户暂存区（index 只存在于影子目录）。
 *  - 通过影子 `info/exclude` 排除 `.git/`、`node_modules/`、`.venv/`、`dist/`
 *    以及 >10MB 的大文件（大文件清单持久化在影子目录 acf-oversize.json）。
 *  - 所有入口都是 best-effort：git 缺失 / 工作区非法 / 影子仓库损坏时返回稳定错误码，
 *    不向调用方抛异常（service 的回合钩子与 IPC 都依赖这一点）。
 *  - 恢复采用「先冲突检测 → 记录 pre-restore 安全快照 → 删除多余文件 → checkout-index
 *    回写目标树」三步；冲突时返回 { ok:false, conflicts }，force=true 才覆盖，
 *    且被覆盖的手工修改仍可从安全快照找回。
 *  - 纯 Node 实现；electron 的 app.getPath('userData') 惰性 require，便于 selftest 直跑。
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** 影子仓库里的检查点分支：线性历史（最早 → 最新）。 */
export const CHECKPOINT_BRANCH_REF = 'refs/heads/checkpoints';
/** 单文件快照上限：超过 10MB 的文件不进入影子 git（写入 info/exclude）。 */
export const SHADOW_CHECKPOINT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** 影子 info/exclude 的固定目录排除项。 */
export const SHADOW_CHECKPOINT_BASE_EXCLUDES = ['.git/', 'node_modules/', '.venv/', 'dist/'] as const;

const CHECKPOINT_DIR_NAME = 'local-agent-checkpoints';
const DEFAULT_GIT_TIMEOUT_MS = 15_000;
const MAX_GIT_BUFFER = 32 * 1024 * 1024;
const MAX_DIFF_FILES = 200;
const MAX_DIFF_CHARS_PER_FILE = 60_000;
const MAX_SESSION_ID_LENGTH = 256;
const MAX_STEP_ID_LENGTH = 200;
const MAX_LABEL_LENGTH = 200;
const OVERSIZE_STATE_FILE = 'acf-oversize.json';
const BASELINE_STATE_FILE = 'acf-baseline.json';
const TRAILER_PREFIX = 'ACF-Checkpoint-';
const GIT_AUTHOR_NAME = 'AutoCodeFlow Local Agent';
const GIT_AUTHOR_EMAIL = 'local-agent@autocodeflow.invalid';
const REF_RE = /^[0-9a-fA-F]{7,64}$/;

export type CheckpointFailureReason =
  | 'invalid_session'
  | 'invalid_workspace'
  | 'invalid_ref'
  | 'checkpoint_not_found'
  | 'git_unavailable'
  | 'git_error'
  | 'restore_failed'
  | 'internal_error';

export type CheckpointFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechanged'
  | 'unknown';

export interface CheckpointUserDataOptions {
  /** 仅测试/注入用；缺省按 Electron userData（或临时目录兜底）。 */
  userDataDir?: string;
  /** 单条 git 命令超时（毫秒），缺省 15s。 */
  timeoutMs?: number;
}

export interface CreateCheckpointSuccess {
  ok: true;
  ref: string;
  /** 相对上一个检查点变化的文件数（首个检查点为快照内文件总数）。 */
  changedFiles: number;
  changedPaths: string[];
  createdAt: string;
}
export interface CreateCheckpointFailure {
  ok: false;
  reason: CheckpointFailureReason;
}
export type CreateCheckpointResult = CreateCheckpointSuccess | CreateCheckpointFailure;

export interface CheckpointListItem {
  ref: string;
  stepId: string;
  label: string;
  createdAt: string;
  fileCount: number;
}

export interface CheckpointDiffFile {
  path: string;
  status: CheckpointFileStatus;
  additions: number;
  deletions: number;
  unifiedDiff: string;
  binary?: boolean;
  truncated?: boolean;
}

export interface CheckpointDiffResult {
  files: CheckpointDiffFile[];
  truncated?: boolean;
  error?: CheckpointFailureReason;
}

export interface RestoreCheckpointOptions extends CheckpointUserDataOptions {
  force?: boolean;
}

export interface RestoreCheckpointSuccess {
  ok: true;
  ref: string;
  restoredFiles: number;
  deletedFiles: number;
  /** 覆盖前自动留存的 pre-restore 安全快照 ref。 */
  safetyRef: string;
}
export interface RestoreCheckpointFailure {
  ok: false;
  conflicts: string[];
  reason?: CheckpointFailureReason;
}
export type RestoreCheckpointResult = RestoreCheckpointSuccess | RestoreCheckpointFailure;

interface GitExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
  missing: boolean;
}

interface CheckpointMeta {
  stepId: string;
  label: string;
  createdAt: string;
}

// ── 基础校验 / 路径工具 ─────────────────────────────────────────────────────

function isValidSessionId(sessionId: unknown): sessionId is string {
  if (typeof sessionId !== 'string') return false;
  const trimmed = sessionId.trim();
  if (!trimmed || trimmed.length > MAX_SESSION_ID_LENGTH) return false;
  return !/[\u0000-\u001f\u007f]/.test(trimmed);
}

function normalizeSessionId(sessionId: string): string {
  return sessionId.trim();
}

function sessionHashOf(sessionId: string): string {
  return createHash('sha256').update(normalizeSessionId(sessionId)).digest('hex').slice(0, 32);
}

function normalizeTimeout(timeoutMs: unknown): number {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.min(Math.max(Math.floor(timeoutMs), 500), 120_000);
  }
  return DEFAULT_GIT_TIMEOUT_MS;
}

/** 惰性解析 userData：Electron 主进程走 app.getPath('userData')，bare Node 走临时目录。 */
function resolveUserDataDir(override?: string): string {
  if (typeof override === 'string' && override.trim() && path.isAbsolute(override.trim())) {
    return path.resolve(override.trim());
  }
  const fromEnv = process.env.ACF_LOCAL_AGENT_CHECKPOINT_USER_DATA_DIR;
  if (typeof fromEnv === 'string' && fromEnv.trim() && path.isAbsolute(fromEnv.trim())) {
    return path.resolve(fromEnv.trim());
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron') as { app?: { getPath?(name: string): string } };
    if (electron?.app && typeof electron.app.getPath === 'function') {
      const dir = electron.app.getPath('userData');
      if (typeof dir === 'string' && dir.trim()) return dir;
    }
  } catch {
    // bare Node selftest：无 electron 运行时，回落到与 session-store 相同的临时目录。
  }
  return path.join(os.tmpdir(), 'autocodeflow-local-agent-userdata');
}

/** 影子仓库目录：<userData>/local-agent-checkpoints/<sessionHash>。 */
export function shadowCheckpointDir(sessionId: string, options?: CheckpointUserDataOptions): string {
  const userDataDir = resolveUserDataDir(options?.userDataDir);
  return path.join(userDataDir, CHECKPOINT_DIR_NAME, sessionHashOf(sessionId));
}

async function resolveWorkspaceDir(workspaceRoot: unknown): Promise<string | null> {
  if (typeof workspaceRoot !== 'string') return null;
  const trimmed = workspaceRoot.trim();
  if (!trimmed || trimmed.length > 4096 || trimmed.includes('\0')) return null;
  if (!path.isAbsolute(trimmed)) return null;
  if (trimmed.replace(/\\/g, '/').split('/').includes('..')) return null;
  const resolved = path.resolve(trimmed);
  try {
    const stat = await fs.promises.stat(resolved);
    if (!stat.isDirectory()) return null;
    try {
      return await fs.promises.realpath(resolved);
    } catch {
      return resolved;
    }
  } catch {
    return null;
  }
}

/** 工作区相对 POSIX 路径安全校验（恢复删除/写回前的强制门禁）。 */
export function isSafeCheckpointRelativePath(rel: unknown): rel is string {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 4096) return false;
  if (rel.includes('\\') || rel.includes('\0')) return false;
  if (/[\u0000-\u001f\u007f]/.test(rel)) return false;
  if (rel.startsWith('/') || rel.endsWith('/')) return false;
  const segments = rel.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return false;
    if (segment.toLowerCase() === '.git') return false;
  }
  return true;
}

function toWorktreeAbs(workspaceRoot: string, rel: string): string {
  return path.join(workspaceRoot, ...rel.split('/'));
}

function splitNul(raw: string): string[] {
  return raw.split('\0').filter((item) => item.length > 0);
}

function sanitizeStepId(stepId: unknown, createdAt: string): string {
  if (typeof stepId === 'string') {
    const cleaned = stepId.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned) return cleaned.slice(0, MAX_STEP_ID_LENGTH);
  }
  return `turn-${Date.parse(createdAt) || Date.now()}`;
}

function sanitizeLabel(label: unknown): string {
  if (typeof label !== 'string') return '';
  return label.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_LENGTH);
}

function encodeLabel(label: string): string {
  return Buffer.from(label, 'utf8').toString('base64url');
}

function decodeLabel(encoded: string): string {
  if (!encoded) return '';
  try {
    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    return sanitizeLabel(decoded);
  } catch {
    return '';
  }
}

// ── git 进程执行（无 shell / 隔离环境变量）─────────────────────────────────

function stripInheritedGitEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (key.startsWith('GIT_')) continue;
    env[key] = value;
  }
  return env;
}

function baseGitEnv(shadowDir: string): NodeJS.ProcessEnv {
  const env = stripInheritedGitEnv(process.env);
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = path.join(shadowDir, 'empty.gitconfig');
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.LC_ALL = 'C';
  env.GIT_AUTHOR_NAME = GIT_AUTHOR_NAME;
  env.GIT_AUTHOR_EMAIL = GIT_AUTHOR_EMAIL;
  env.GIT_COMMITTER_NAME = GIT_AUTHOR_NAME;
  env.GIT_COMMITTER_EMAIL = GIT_AUTHOR_EMAIL;
  return env;
}

function execGitProcess(
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<GitExecResult> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: MAX_GIT_BUFFER,
        encoding: 'utf8',
        windowsHide: true,
      }, (error, stdout, stderr) => {
        if (!error) {
          resolve({
            ok: true,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr: typeof stderr === 'string' ? stderr : '',
            code: 0,
            missing: false,
          });
          return;
        }
        const err = error as Error & { code?: unknown };
        resolve({
          ok: false,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
          code: typeof err.code === 'number' ? err.code : null,
          missing: err.code === 'ENOENT',
        });
      });
    } catch (error) {
      const err = error as { code?: unknown };
      resolve({ ok: false, stdout: '', stderr: '', code: null, missing: err?.code === 'ENOENT' });
    }
  });
}

/**
 * 所有影子 git 操作统一走这里：显式 GIT_DIR=<shadowDir>，可选 GIT_WORK_TREE=<workspaceRoot>，
 * 并剥掉宿主继承的全部 GIT_* 变量（防 GIT_INDEX_FILE/GIT_OBJECT_DIRECTORY 等劫持）。
 */
async function runShadowGit(
  shadowDir: string,
  workspaceRoot: string | null,
  args: string[],
  timeoutMs: number,
  extraEnv?: Record<string, string>,
  cwd?: string,
): Promise<GitExecResult> {
  const env = baseGitEnv(shadowDir);
  env.GIT_DIR = shadowDir;
  if (workspaceRoot) env.GIT_WORK_TREE = workspaceRoot;
  if (extraEnv) Object.assign(env, extraEnv);
  const fullArgs = [
    '--no-pager',
    '-c', 'core.quotepath=false',
    '-c', 'core.autocrlf=false',
    '-c', 'core.safecrlf=false',
    '-c', 'commit.gpgsign=false',
    '-c', `core.hooksPath=${path.join(shadowDir, 'no-hooks')}`,
    ...args,
  ];
  const fallbackCwd = workspaceRoot ?? shadowDir;
  const effectiveCwd = cwd ?? (fs.existsSync(fallbackCwd) ? fallbackCwd : os.tmpdir());
  return execGitProcess(fullArgs, { cwd: effectiveCwd, env, timeoutMs });
}

// ── 同会话串行锁（同进程并发 create/diff/restore 不抢同一影子 index）────────

const shadowLocks = new Map<string, Promise<void>>();

async function withShadowLock<T>(shadowDir: string, fn: () => Promise<T>): Promise<T> {
  const tail = (shadowLocks.get(shadowDir) ?? Promise.resolve()).catch(() => undefined);
  const run = tail.then(fn);
  const guard = run.then(() => undefined, () => undefined);
  shadowLocks.set(shadowDir, guard);
  try {
    return await run;
  } finally {
    if (shadowLocks.get(shadowDir) === guard) shadowLocks.delete(shadowDir);
  }
}

// ── 影子仓库初始化 / exclude 管理 ──────────────────────────────────────────

function writeTextFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function ensureShadowLayout(shadowDir: string): void {
  fs.mkdirSync(shadowDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(shadowDir, 'info'), { recursive: true });
  fs.mkdirSync(path.join(shadowDir, 'no-hooks'), { recursive: true });
  const emptyConfig = path.join(shadowDir, 'empty.gitconfig');
  if (!fs.existsSync(emptyConfig)) writeTextFile(emptyConfig, '');
}

function headPointsAtCheckpointBranch(shadowDir: string): boolean {
  try {
    const head = fs.readFileSync(path.join(shadowDir, 'HEAD'), 'utf8');
    return head.trim() === `ref: ${CHECKPOINT_BRANCH_REF}`;
  } catch {
    return false;
  }
}

async function ensureShadowRepo(
  shadowDir: string,
  timeoutMs: number,
): Promise<'ok' | 'git_unavailable' | 'git_error'> {
  const hasHeadFile = fs.existsSync(path.join(shadowDir, 'HEAD'));
  const hasExclude = fs.existsSync(path.join(shadowDir, 'info', 'exclude'));
  if (hasHeadFile && hasExclude && headPointsAtCheckpointBranch(shadowDir)) return 'ok';

  ensureShadowLayout(shadowDir);
  if (!hasHeadFile) {
    // init 不能用带 GIT_DIR/GIT_WORK_TREE 的环境跑：用剥离后的干净环境 + 显式目录。
    const env = baseGitEnv(shadowDir);
    const init = await execGitProcess(['init', '--bare', '-q', shadowDir], {
      cwd: os.tmpdir(),
      env,
      timeoutMs,
    });
    if (init.missing) return 'git_unavailable';
    if (!init.ok) return 'git_error';
  }
  if (!headPointsAtCheckpointBranch(shadowDir)) {
    const sym = await runShadowGit(shadowDir, null, ['symbolic-ref', 'HEAD', CHECKPOINT_BRANCH_REF], timeoutMs);
    if (sym.missing) return 'git_unavailable';
    if (!sym.ok) return 'git_error';
  }
  if (!hasExclude) writeExcludeFile(shadowDir, []);
  return 'ok';
}

function readOversizeState(shadowDir: string): string[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(shadowDir, OVERSIZE_STATE_FILE), 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => isSafeCheckpointRelativePath(item));
  } catch {
    return [];
  }
}

function writeOversizeState(shadowDir: string, paths: string[]): void {
  try {
    writeTextFile(path.join(shadowDir, OVERSIZE_STATE_FILE), `${JSON.stringify(paths)}\n`);
  } catch {
    /* 状态文件写失败不影响本次 exclude 落盘 */
  }
}

/**
 * 「已同步基线」：记录工作区最近一次与影子快照对齐的 commit
 * （回合检查点 or restore 目标）。冲突检测以它为基准：
 *  - 回合后基线 = 该回合检查点；用户手工改动 ⇒ 与基线不同 ⇒ conflicts；
 *  - restore 完成后基线 = 目标检查点，避免 pre-restore 安全快照本身被误判成冲突。
 */
function readBaselineRef(shadowDir: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(shadowDir, BASELINE_STATE_FILE), 'utf8')) as unknown;
    const ref = parsed && typeof parsed === 'object' && typeof (parsed as { ref?: unknown }).ref === 'string'
      ? (parsed as { ref: string }).ref.trim()
      : '';
    return /^[0-9a-f]{7,64}$/i.test(ref) ? ref.toLowerCase() : null;
  } catch {
    return null;
  }
}

function writeBaselineRef(shadowDir: string, ref: string): void {
  try {
    writeTextFile(path.join(shadowDir, BASELINE_STATE_FILE), `${JSON.stringify({ ref })}\n`);
  } catch {
    /* 基线写失败：下次冲突检测回落最新检查点 */
  }
}

function escapeGitignorePattern(rel: string): string {
  const escaped = rel.replace(/[\\*?[\]!#]/g, (ch) => `\\${ch}`);
  const trailing = escaped.replace(/ +$/, (spaces) => spaces.replace(/ /g, '\\ '));
  return `/${trailing}`;
}

function writeExcludeFile(shadowDir: string, oversizePaths: readonly string[]): void {
  const lines: string[] = [
    '# AutoCodeFlow local-agent shadow checkpoint excludes (auto-managed; do not edit)',
    ...SHADOW_CHECKPOINT_BASE_EXCLUDES,
    '',
    '# Files larger than 10MB are excluded from shadow checkpoints (auto-managed)',
  ];
  for (const rel of oversizePaths) {
    if (isSafeCheckpointRelativePath(rel)) lines.push(escapeGitignorePattern(rel));
  }
  writeTextFile(path.join(shadowDir, 'info', 'exclude'), `${lines.join('\n')}\n`);
}

/**
 * 刷新影子 info/exclude：保留仍超限的旧条目 + 扫描当前未跟踪且 >10MB 的文件。
 * 必须在 git add -A 之前调用（否则大文件会被写进对象库）。
 */
async function prepareExcludes(
  shadowDir: string,
  workspaceRoot: string,
  timeoutMs: number,
): Promise<string[]> {
  const kept = new Set<string>();
  for (const rel of readOversizeState(shadowDir)) {
    try {
      const stat = await fs.promises.lstat(toWorktreeAbs(workspaceRoot, rel));
      if ((stat.isFile() || stat.isSymbolicLink()) && stat.size > SHADOW_CHECKPOINT_MAX_FILE_BYTES) {
        kept.add(rel);
      }
    } catch {
      /* 文件已不存在：自然从 exclude 状态中淘汰 */
    }
  }
  const listed = await runShadowGit(
    shadowDir,
    workspaceRoot,
    ['ls-files', '--others', '--exclude-standard', '-z'],
    timeoutMs,
  );
  if (listed.ok) {
    for (const rel of splitNul(listed.stdout)) {
      if (!isSafeCheckpointRelativePath(rel) || kept.has(rel)) continue;
      try {
        const stat = await fs.promises.lstat(toWorktreeAbs(workspaceRoot, rel));
        if ((stat.isFile() || stat.isSymbolicLink()) && stat.size > SHADOW_CHECKPOINT_MAX_FILE_BYTES) {
          kept.add(rel);
        }
      } catch {
        /* 竞态删除：忽略 */
      }
    }
  }
  const next = Array.from(kept).sort();
  writeOversizeState(shadowDir, next);
  writeExcludeFile(shadowDir, next);
  return next;
}

function literalPathspec(rel: string): string {
  return `:(literal)${rel}`;
}

// ── 提交 / 日志解析 ────────────────────────────────────────────────────────

function buildCommitMessage(meta: CheckpointMeta, fileCount: number): string {
  return [
    'shadow checkpoint',
    '',
    `${TRAILER_PREFIX}Step: ${meta.stepId}`,
    `${TRAILER_PREFIX}Label: ${encodeLabel(meta.label)}`,
    `${TRAILER_PREFIX}CreatedAt: ${meta.createdAt}`,
    `${TRAILER_PREFIX}Files: ${fileCount}`,
    '',
  ].join('\n');
}

function parseTrailers(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith(TRAILER_PREFIX)) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(TRAILER_PREFIX.length, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key && !(key in out)) out[key] = value;
  }
  return out;
}

async function listOversizeStagedPaths(
  shadowDir: string,
  workspaceRoot: string,
  timeoutMs: number,
): Promise<string[]> {
  const staged = await runShadowGit(
    shadowDir,
    workspaceRoot,
    ['diff', '--cached', '--name-only', '-z', 'HEAD'],
    timeoutMs,
  );
  if (!staged.ok) return [];
  const out: string[] = [];
  for (const rel of splitNul(staged.stdout)) {
    if (!isSafeCheckpointRelativePath(rel)) continue;
    try {
      const stat = await fs.promises.lstat(toWorktreeAbs(workspaceRoot, rel));
      if ((stat.isFile() || stat.isSymbolicLink()) && stat.size > SHADOW_CHECKPOINT_MAX_FILE_BYTES) {
        out.push(rel);
      }
    } catch {
      /* 已删除文件不会有大文件问题 */
    }
  }
  return out;
}

/**
 * 把当前工作区快照提交为影子仓库的一个新检查点（调用方必须已持有影子锁）。
 * 返回本次提交相对父提交变化的路径列表；空变更也会产生 --allow-empty 提交，
 * 保证 stepId → checkpoint 的回合映射稳定。
 */
async function commitWorktreeCheckpoint(
  shadowDir: string,
  workspaceRoot: string,
  meta: CheckpointMeta,
  timeoutMs: number,
): Promise<{ ok: true; ref: string; changedPaths: string[] } | CreateCheckpointFailure> {
  await prepareExcludes(shadowDir, workspaceRoot, timeoutMs);
  const add = await runShadowGit(shadowDir, workspaceRoot, ['add', '-A'], timeoutMs);
  if (add.missing) return { ok: false, reason: 'git_unavailable' };
  if (!add.ok) return { ok: false, reason: 'git_error' };

  const head = await runShadowGit(
    shadowDir,
    workspaceRoot,
    ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
    timeoutMs,
  );
  if (head.missing) return { ok: false, reason: 'git_unavailable' };

  if (head.ok) {
    // 已跟踪文件若增长到 >10MB：回退其暂存态（保留 HEAD 里的旧版本），不把大 blob 写进检查点。
    const oversizedStaged = await listOversizeStagedPaths(shadowDir, workspaceRoot, timeoutMs);
    if (oversizedStaged.length > 0) {
      for (const rel of oversizedStaged) {
        await runShadowGit(
          shadowDir,
          workspaceRoot,
          ['reset', '-q', 'HEAD', '--', literalPathspec(rel)],
          timeoutMs,
        );
      }
      const merged = Array.from(new Set([...readOversizeState(shadowDir), ...oversizedStaged])).sort();
      writeOversizeState(shadowDir, merged);
      writeExcludeFile(shadowDir, merged);
    }
  }

  const changedResult = head.ok
    ? await runShadowGit(shadowDir, workspaceRoot, ['diff', '--cached', '--name-only', '-z', 'HEAD'], timeoutMs)
    : await runShadowGit(shadowDir, workspaceRoot, ['ls-files', '-z'], timeoutMs);
  if (changedResult.missing) return { ok: false, reason: 'git_unavailable' };
  if (!changedResult.ok) return { ok: false, reason: 'git_error' };
  const changedPaths = Array.from(new Set(splitNul(changedResult.stdout))).sort();

  const message = buildCommitMessage(meta, changedPaths.length);
  const commit = await runShadowGit(
    shadowDir,
    workspaceRoot,
    ['commit', '-q', '--allow-empty', '--no-verify', '-m', message],
    timeoutMs,
  );
  if (commit.missing) return { ok: false, reason: 'git_unavailable' };
  if (!commit.ok) return { ok: false, reason: 'git_error' };

  const rev = await runShadowGit(shadowDir, workspaceRoot, ['rev-parse', 'HEAD'], timeoutMs);
  if (!rev.ok) return { ok: false, reason: commit.missing ? 'git_unavailable' : 'git_error' };
  const ref = rev.stdout.trim();
  if (!/^[0-9a-f]{7,64}$/i.test(ref)) return { ok: false, reason: 'git_error' };
  return { ok: true, ref, changedPaths };
}

// ── 公开 API：创建 / 枚举 ──────────────────────────────────────────────────

/** 回合边界 best-effort 快照：永不抛异常，git 缺失/工作区非法返回 { ok:false, reason }。 */
export async function createTurnCheckpoint(
  workspaceRoot: string,
  sessionId: string,
  stepId: string,
  label?: string,
  options?: CheckpointUserDataOptions,
): Promise<CreateCheckpointResult> {
  try {
    if (!isValidSessionId(sessionId)) return { ok: false, reason: 'invalid_session' };
    const root = await resolveWorkspaceDir(workspaceRoot);
    if (!root) return { ok: false, reason: 'invalid_workspace' };
    const timeoutMs = normalizeTimeout(options?.timeoutMs);
    const shadowDir = shadowCheckpointDir(sessionId, options);
    const createdAt = new Date().toISOString();
    const meta: CheckpointMeta = {
      stepId: sanitizeStepId(stepId, createdAt),
      label: sanitizeLabel(label),
      createdAt,
    };
    return await withShadowLock(shadowDir, async () => {
      const ready = await ensureShadowRepo(shadowDir, timeoutMs);
      if (ready !== 'ok') return { ok: false, reason: ready };
      const committed = await commitWorktreeCheckpoint(shadowDir, root, meta, timeoutMs);
      if (!committed.ok) return committed;
      writeBaselineRef(shadowDir, committed.ref);
      return {
        ok: true,
        ref: committed.ref,
        changedFiles: committed.changedPaths.length,
        changedPaths: committed.changedPaths,
        createdAt,
      };
    });
  } catch {
    return { ok: false, reason: 'internal_error' };
  }
}

/** 按时间顺序（最早 → 最新）列出该会话的影子检查点；无检查点/git 缺失返回 []。 */
export async function listCheckpoints(
  sessionId: string,
  options?: CheckpointUserDataOptions,
): Promise<CheckpointListItem[]> {
  try {
    if (!isValidSessionId(sessionId)) return [];
    const shadowDir = shadowCheckpointDir(sessionId, options);
    if (!fs.existsSync(path.join(shadowDir, 'HEAD'))) return [];
    const timeoutMs = normalizeTimeout(options?.timeoutMs);
    const log = await runShadowGit(
      shadowDir,
      null,
      ['log', '--reverse', '--format=%H%x1f%cI%x1f%B%x1e', CHECKPOINT_BRANCH_REF, '--'],
      timeoutMs,
      undefined,
      shadowDir,
    );
    if (!log.ok) return [];
    const out: CheckpointListItem[] = [];
    for (const rawRecord of log.stdout.split('\x1e')) {
      const record = rawRecord.replace(/^\r?\n+/, '');
      if (!record) continue;
      const first = record.indexOf('\x1f');
      if (first < 0) continue;
      const second = record.indexOf('\x1f', first + 1);
      if (second < 0) continue;
      const sha = record.slice(0, first).trim();
      const commitDate = record.slice(first + 1, second).trim();
      const body = record.slice(second + 1);
      if (!/^[0-9a-f]{7,64}$/i.test(sha)) continue;
      const trailers = parseTrailers(body);
      const createdAt = trailers.CreatedAt && !Number.isNaN(Date.parse(trailers.CreatedAt))
        ? trailers.CreatedAt
        : commitDate;
      const fileCountRaw = Number.parseInt(trailers.Files ?? '', 10);
      out.push({
        ref: sha,
        stepId: sanitizeStepId(trailers.Step ?? '', createdAt),
        label: decodeLabel(trailers.Label ?? ''),
        createdAt,
        fileCount: Number.isFinite(fileCountRaw) && fileCountRaw >= 0 ? fileCountRaw : 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ── ref 解析：限定十六进制 sha 且必须在本会话检查点链上 ───────────────────

async function resolveCheckpointRef(
  shadowDir: string,
  ref: unknown,
  timeoutMs: number,
): Promise<{ ok: true; sha: string } | { ok: false; reason: CheckpointFailureReason }> {
  if (typeof ref !== 'string') return { ok: false, reason: 'invalid_ref' };
  const trimmed = ref.trim();
  if (!REF_RE.test(trimmed)) return { ok: false, reason: 'invalid_ref' };
  const wanted = trimmed.toLowerCase();
  const head = await runShadowGit(
    shadowDir,
    null,
    ['rev-parse', '--verify', '--quiet', `${CHECKPOINT_BRANCH_REF}^{commit}`],
    timeoutMs,
  );
  if (head.missing) return { ok: false, reason: 'git_unavailable' };
  if (!head.ok) return { ok: false, reason: 'checkpoint_not_found' };
  const list = await runShadowGit(shadowDir, null, ['rev-list', CHECKPOINT_BRANCH_REF], timeoutMs);
  if (!list.ok) return { ok: false, reason: list.missing ? 'git_unavailable' : 'checkpoint_not_found' };
  const commits = list.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const exact = commits.find((sha) => sha === wanted);
  if (exact) return { ok: true, sha: exact };
  const prefixed = commits.filter((sha) => sha.startsWith(wanted));
  if (prefixed.length === 1) return { ok: true, sha: prefixed[0] };
  return { ok: false, reason: 'checkpoint_not_found' };
}

// ── diff 解析 ──────────────────────────────────────────────────────────────

function mapStatusLetter(letter: string): CheckpointFileStatus {
  switch (letter) {
    case 'A': return 'added';
    case 'M': return 'modified';
    case 'D': return 'deleted';
    case 'R': return 'renamed';
    case 'C': return 'copied';
    case 'T': return 'typechanged';
    default: return 'unknown';
  }
}

function parseNumstatZ(raw: string): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const out = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const firstTab = token.indexOf('\t');
    if (firstTab < 0) continue;
    const secondTab = token.indexOf('\t', firstTab + 1);
    if (secondTab < 0) continue;
    const addStr = token.slice(0, firstTab).trim();
    const delStr = token.slice(firstTab + 1, secondTab).trim();
    let rel = token.slice(secondTab + 1);
    if (rel === '') {
      // rename / copy 的 -z 形态：add\tdel\t\0old\0new\0
      const oldPath = tokens[i + 1] ?? '';
      const newPath = tokens[i + 2] ?? '';
      i += 2;
      rel = newPath || oldPath;
    }
    if (!rel) continue;
    const binary = addStr === '-' || delStr === '-';
    out.set(rel, {
      additions: binary ? 0 : (Number.parseInt(addStr, 10) || 0),
      deletions: binary ? 0 : (Number.parseInt(delStr, 10) || 0),
      binary,
    });
  }
  return out;
}

function parseNameStatusZ(raw: string): Map<string, CheckpointFileStatus> {
  const out = new Map<string, CheckpointFileStatus>();
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i];
    if (!code) continue;
    const letter = code.trim().charAt(0).toUpperCase();
    if (letter === 'R' || letter === 'C') {
      const oldPath = tokens[i + 1] ?? '';
      const newPath = tokens[i + 2] ?? '';
      i += 2;
      const key = newPath || oldPath;
      if (key) out.set(key, mapStatusLetter(letter));
    } else {
      const rel = tokens[i + 1] ?? '';
      i += 1;
      if (rel) out.set(rel, mapStatusLetter(letter));
    }
  }
  return out;
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (!(trimmed.startsWith('"') && trimmed.endsWith('"'))) return trimmed;
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  const pushText = (text: string): void => {
    for (const byte of Buffer.from(text, 'utf8')) bytes.push(byte);
  };
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== '\\') {
      pushText(ch);
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) break;
    i += 1;
    if (next === 'n') bytes.push(10);
    else if (next === 't') bytes.push(9);
    else if (next === 'r') bytes.push(13);
    else if (next === 'a') bytes.push(7);
    else if (next === 'b') bytes.push(8);
    else if (next === 'f') bytes.push(12);
    else if (next === 'v') bytes.push(11);
    else if (next === '"') bytes.push(34);
    else if (next === '\\') bytes.push(92);
    else if (/[0-7]/.test(next)) {
      let oct = next;
      for (let k = 0; k < 2; k += 1) {
        const peek = inner[i + 1];
        if (peek !== undefined && /[0-7]/.test(peek)) {
          oct += peek;
          i += 1;
        }
      }
      bytes.push(Number.parseInt(oct, 8) & 0xff);
    } else {
      pushText(next);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function normalizeDiffHeaderPath(rawPath: string, prefix: 'a/' | 'b/'): string {
  const decoded = unquoteGitPath(rawPath);
  return decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
}

function extractDiffSectionPath(section: string): string | null {
  const lines = section.split('\n');
  for (const line of lines) {
    if (line.startsWith('+++ ')) {
      const token = line.slice(4).split('\t')[0].trim();
      if (token && token !== '/dev/null') return normalizeDiffHeaderPath(token, 'b/');
    }
    if (line.startsWith('--- ')) {
      const token = line.slice(4).split('\t')[0].trim();
      if (token && token !== '/dev/null') return normalizeDiffHeaderPath(token, 'a/');
    }
  }
  const header = lines[0] ?? '';
  const match = /^diff --git (a\/.+?) (b\/.+)$/.exec(header);
  if (match) return normalizeDiffHeaderPath(match[2], 'b/') ?? normalizeDiffHeaderPath(match[1], 'a/');
  return null;
}

function parseUnifiedDiffSections(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!raw) return out;
  const sections = raw.split(/(?=^diff --git )/m);
  for (const section of sections) {
    if (!section.startsWith('diff --git ')) continue;
    const rel = extractDiffSectionPath(section);
    if (!rel) continue;
    const previous = out.get(rel);
    out.set(rel, previous ? `${previous}${section}` : section);
  }
  return out;
}

function uniqueTempIndexPath(shadowDir: string): string {
  return path.join(shadowDir, `acf-tmp-index-${process.pid}-${randomBytes(6).toString('hex')}`);
}

function cleanupTempIndex(indexPath: string): void {
  try {
    fs.rmSync(indexPath, { force: true });
  } catch {
    /* 临时 index 清理失败不影响结果 */
  }
}

interface IndexedDiffState {
  ok: true;
  tempIndex: string;
  extraEnv: Record<string, string>;
}
type IndexedDiffStateResult = IndexedDiffState | { ok: false; error: CheckpointFailureReason };

/**
 * 用临时 GIT_INDEX_FILE 把「当前工作区」stage 到一个以 baseSha 为基线的临时 index，
 * 供 diff / 冲突检测使用（绝不触碰影子主 index，更不触碰用户仓库）。
 */
async function buildCurrentIndexAgainst(
  shadowDir: string,
  workspaceRoot: string,
  baseSha: string,
  timeoutMs: number,
): Promise<IndexedDiffStateResult> {
  await prepareExcludes(shadowDir, workspaceRoot, timeoutMs);
  const tempIndex = uniqueTempIndexPath(shadowDir);
  const extraEnv = { GIT_INDEX_FILE: tempIndex };
  const read = await runShadowGit(shadowDir, workspaceRoot, ['read-tree', baseSha], timeoutMs, extraEnv);
  if (!read.ok) {
    cleanupTempIndex(tempIndex);
    return { ok: false, error: read.missing ? 'git_unavailable' : 'git_error' };
  }
  const add = await runShadowGit(shadowDir, workspaceRoot, ['add', '-A'], timeoutMs, extraEnv);
  if (!add.ok) {
    cleanupTempIndex(tempIndex);
    return { ok: false, error: add.missing ? 'git_unavailable' : 'git_error' };
  }
  return { ok: true, tempIndex, extraEnv };
}

// ── 公开 API：diff（目标检查点 → 当前工作区，即恢复将撤销的改动）────────────

export async function diffCheckpoint(
  workspaceRoot: string,
  sessionId: string,
  ref: string,
  options?: CheckpointUserDataOptions,
): Promise<CheckpointDiffResult> {
  try {
    if (!isValidSessionId(sessionId)) return { files: [], error: 'invalid_session' };
    const root = await resolveWorkspaceDir(workspaceRoot);
    if (!root) return { files: [], error: 'invalid_workspace' };
    const timeoutMs = normalizeTimeout(options?.timeoutMs);
    const shadowDir = shadowCheckpointDir(sessionId, options);
    if (!fs.existsSync(path.join(shadowDir, 'HEAD'))) {
      return { files: [], error: 'checkpoint_not_found' };
    }
    return await withShadowLock(shadowDir, async () => {
      const ready = await ensureShadowRepo(shadowDir, timeoutMs);
      if (ready !== 'ok') return { files: [], error: ready };
      const resolved = await resolveCheckpointRef(shadowDir, ref, timeoutMs);
      if (!resolved.ok) return { files: [], error: resolved.reason };
      const sha = resolved.sha;

      const state = await buildCurrentIndexAgainst(shadowDir, root, sha, timeoutMs);
      if (!state.ok) return { files: [], error: state.error };
      try {
        const numstat = await runShadowGit(
          shadowDir, root, ['diff', '--cached', '--numstat', '-z', sha], timeoutMs, state.extraEnv,
        );
        const nameStatus = await runShadowGit(
          shadowDir, root, ['diff', '--cached', '--name-status', '-z', sha], timeoutMs, state.extraEnv,
        );
        if (numstat.missing || nameStatus.missing) return { files: [], error: 'git_unavailable' };
        if (!numstat.ok || !nameStatus.ok) return { files: [], error: 'git_error' };

        const stats = parseNumstatZ(numstat.stdout);
        const statuses = parseNameStatusZ(nameStatus.stdout);
        const paths = Array.from(new Set([...stats.keys(), ...statuses.keys()])).sort();
        if (paths.length === 0) return { files: [] };

        const rawDiff = await runShadowGit(
          shadowDir,
          root,
          ['diff', '--cached', '--no-color', '--no-ext-diff', '--unified=3', sha, '--'],
          timeoutMs,
          state.extraEnv,
        );
        const sections = rawDiff.ok ? parseUnifiedDiffSections(rawDiff.stdout) : new Map<string, string>();

        const truncatedFiles = paths.length > MAX_DIFF_FILES;
        const selected = paths.slice(0, MAX_DIFF_FILES);
        const files: CheckpointDiffFile[] = selected.map((rel) => {
          const stat = stats.get(rel);
          let unifiedDiff = sections.get(rel) ?? '';
          let truncated = false;
          if (unifiedDiff.length > MAX_DIFF_CHARS_PER_FILE) {
            unifiedDiff = unifiedDiff.slice(0, MAX_DIFF_CHARS_PER_FILE);
            truncated = true;
          }
          const entry: CheckpointDiffFile = {
            path: rel,
            status: statuses.get(rel) ?? 'unknown',
            additions: stat?.additions ?? 0,
            deletions: stat?.deletions ?? 0,
            unifiedDiff,
          };
          if (stat?.binary) entry.binary = true;
          if (truncated) entry.truncated = true;
          return entry;
        });
        return truncatedFiles ? { files, truncated: true } : { files }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
      } finally {
        cleanupTempIndex(state.tempIndex);
      }
    });
  } catch {
    return { files: [], error: 'internal_error' };
  }
}

// ── 公开 API：restore（冲突检测 → 安全快照 → 删除多余文件 → 回写目标树）────

async function pruneEmptyParents(workspaceRoot: string, dir: string): Promise<void> {
  let cursor = dir;
  while (cursor !== workspaceRoot && cursor.startsWith(workspaceRoot + path.sep)) {
    try {
      await fs.promises.rmdir(cursor);
    } catch {
      break;
    }
    cursor = path.dirname(cursor);
  }
}

async function deleteWorktreeFilesSafely(workspaceRoot: string, relPaths: readonly string[]): Promise<number> {
  const realRoot = await fs.promises.realpath(workspaceRoot);
  let deleted = 0;
  for (const rel of relPaths) {
    if (!isSafeCheckpointRelativePath(rel)) continue;
    const abs = path.resolve(realRoot, ...rel.split('/'));
    if (abs !== realRoot && !abs.startsWith(realRoot + path.sep)) continue;
    try {
      const parentReal = await fs.promises.realpath(path.dirname(abs));
      if (parentReal !== realRoot && !parentReal.startsWith(realRoot + path.sep)) continue;
      const stat = await fs.promises.lstat(abs);
      if (stat.isDirectory()) continue;
      await fs.promises.unlink(abs);
      deleted += 1;
      await pruneEmptyParents(realRoot, path.dirname(abs));
    } catch {
      /* 单文件删除失败保持原样；后续 checkout-index 仍会覆盖可写项 */
    }
  }
  return deleted;
}

export async function restoreCheckpoint(
  workspaceRoot: string,
  sessionId: string,
  ref: string,
  opts?: RestoreCheckpointOptions,
): Promise<RestoreCheckpointResult> {
  try {
    if (!isValidSessionId(sessionId)) return { ok: false, conflicts: [], reason: 'invalid_session' };
    const root = await resolveWorkspaceDir(workspaceRoot);
    if (!root) return { ok: false, conflicts: [], reason: 'invalid_workspace' };
    const timeoutMs = normalizeTimeout(opts?.timeoutMs);
    const force = opts?.force === true;
    const shadowDir = shadowCheckpointDir(sessionId, opts);
    if (!fs.existsSync(path.join(shadowDir, 'HEAD'))) {
      return { ok: false, conflicts: [], reason: 'checkpoint_not_found' };
    }
    return await withShadowLock(shadowDir, async () => {
      const ready = await ensureShadowRepo(shadowDir, timeoutMs);
      if (ready !== 'ok') return { ok: false as const, conflicts: [], reason: ready };

      const headRef = await runShadowGit(
        shadowDir, null, ['rev-parse', '--verify', '--quiet', `${CHECKPOINT_BRANCH_REF}^{commit}`], timeoutMs,
      );
      if (headRef.missing) return { ok: false as const, conflicts: [], reason: 'git_unavailable' };
      if (!headRef.ok) return { ok: false as const, conflicts: [], reason: 'checkpoint_not_found' };
      const latestSha = headRef.stdout.trim();

      const resolved = await resolveCheckpointRef(shadowDir, ref, timeoutMs);
      if (!resolved.ok) return { ok: false as const, conflicts: [], reason: resolved.reason };
      const targetSha = resolved.sha;

      // ① 冲突检测：当前工作区相对「已同步基线」是否存在手工改动。
      //    基线缺省/不在链上时回落最新检查点（正常回合后基线 == 最新检查点）。
      const recordedBaseline = readBaselineRef(shadowDir);
      const baselineCheck = recordedBaseline
        ? await resolveCheckpointRef(shadowDir, recordedBaseline, timeoutMs)
        : null;
      const baselineSha = baselineCheck && baselineCheck.ok ? baselineCheck.sha : latestSha;
      const conflictState = await buildCurrentIndexAgainst(shadowDir, root, baselineSha, timeoutMs);
      if (!conflictState.ok) return { ok: false as const, conflicts: [], reason: conflictState.error };
      let conflicts: string[] = [];
      try {
        const changed = await runShadowGit(
          shadowDir, root, ['diff', '--cached', '--name-only', '-z', baselineSha], timeoutMs, conflictState.extraEnv,
        );
        if (changed.missing) return { ok: false as const, conflicts: [], reason: 'git_unavailable' };
        if (!changed.ok) return { ok: false as const, conflicts: [], reason: 'git_error' };
        conflicts = Array.from(new Set(splitNul(changed.stdout))).sort();
      } finally {
        cleanupTempIndex(conflictState.tempIndex);
      }
      if (conflicts.length > 0 && !force) {
        return { ok: false, conflicts };
      }

      // ② 先记录 pre-restore 安全快照：即使 force 覆盖，手工修改仍可从该快照恢复。
      const safetyCreatedAt = new Date().toISOString();
      const safety = await commitWorktreeCheckpoint(
        shadowDir,
        root,
        {
          stepId: `safety-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
          label: 'Pre-restore safety snapshot',
          createdAt: safetyCreatedAt,
        },
        timeoutMs,
      );
      if (!safety.ok) return { ok: false as const, conflicts: [], reason: safety.reason };
      const safetyRef = safety.ref;

      // ③ 删除「安全快照里有、目标检查点没有」的文件（恢复后不应存在的文件）。
      let deletedFiles = 0;
      const toDelete = await runShadowGit(
        shadowDir,
        root,
        // --no-renames：重命名必须拆成 D(old)+A(new)，否则旧路径不会被列入删除集。
        ['diff', '--no-renames', '--name-only', '-z', '--diff-filter=D', safetyRef, targetSha],
        timeoutMs,
      );
      if (toDelete.ok) {
        deletedFiles = await deleteWorktreeFilesSafely(root, splitNul(toDelete.stdout));
      }

      // ④ 用临时 index 把目标树 checkout 回工作区（clean 覆盖已修改/已删除的受控文件）。
      const tempIndex = uniqueTempIndexPath(shadowDir);
      const extraEnv = { GIT_INDEX_FILE: tempIndex };
      try {
        const readTree = await runShadowGit(shadowDir, root, ['read-tree', targetSha], timeoutMs, extraEnv);
        if (!readTree.ok) {
          return { ok: false as const, conflicts: [], reason: readTree.missing ? 'git_unavailable' : 'restore_failed' };
        }
        const checkout = await runShadowGit(shadowDir, root, ['checkout-index', '-a', '-f'], timeoutMs, extraEnv);
        if (!checkout.ok) {
          return { ok: false as const, conflicts: [], reason: 'restore_failed' };
        }
        const countRes = await runShadowGit(shadowDir, root, ['ls-files', '-z'], timeoutMs, extraEnv);
        const restoredFiles = countRes.ok ? splitNul(countRes.stdout).length : 0;
        writeBaselineRef(shadowDir, targetSha);
        return { ok: true as const, ref: targetSha, restoredFiles, deletedFiles, safetyRef };
      } finally {
        cleanupTempIndex(tempIndex);
        // ⑤ 主影子 index 同步到恢复后的工作区（下一次检查点才能正确做增量 diff）。
        try {
          await runShadowGit(shadowDir, root, ['add', '-A'], timeoutMs);
        } catch {
          /* best-effort：索引同步失败下次检查点会重新 add -A 收敛 */
        }
      }
    });
  } catch {
    return { ok: false, conflicts: [], reason: 'internal_error' };
  }
}