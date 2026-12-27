/* ALLOW: Wave 42 CLI-1 acf chat 数字员工 REPL：会话循环/补全/命令分发集中在 runChatRepl，非注释行 1292、函数 1014；拆分属独立重构任务。 */
/**
 * Wave 42 · Slice CLI-1 — `acf chat [employeeId]` interactive digital-employee REPL.
 *
 * Transport:
 *   - new session: POST /employee-desk/:employeeId/sessions { prompt, title? }
 *   - resume:      --session <agentSessionId> (GET /agent/sessions/:id for history)
 *   - follow-up:   POST /agent/sessions/:id/messages { content }
 *   - live stream: GET /agent/sessions/:id/stream via sse.ts streamAgentSession
 *     (POST /auth/sse-ticket first; replay + synced boundary + delta/event frames)
 *   - approvals:   POST /agent/sessions/:id/approvals/:approvalKey/grant { scope }
 *                  POST /agent/sessions/:id/approvals/:approvalKey/deny   (no body —
 *                  the deny DTO has no reason field)
 *   - plan:        /agent-plan/* via commands/plan.ts helpers
 *
 * REPL features:
 *   - streams assistant text deltas (token_delta) and tool-call status lines
 *   - `@relPath` inline attachments (≤32KB per file; rejects .env*, private keys,
 *     binary files and paths resolving outside the current working directory)
 *   - slash commands: /help /employee /plan /approvals /status /clear /exit
 *   - inline tool approval negotiation when the session pauses awaiting approval
 *
 * Zero new dependencies: Node readline/promises + existing chalk/commander/client.
 */
import { Command } from 'commander';
import chalk from 'chalk';
import { createInterface } from 'node:readline/promises';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { get, post, formatApiError } from '../client.js';
import { emitError, emitUsageError, interruptExit, UsageError } from '../ui.js';
import {
  streamAgentSession,
  isTerminalAgentStatus,
  type AgentApprovalNotice,
  type AgentDeltaFrame,
  type AgentStreamDoneResult,
  type AgentSyncedFrame,
  type DurableAgentEventFrame,
} from '../sse.js';
import {
  getActivePlan,
  enterPlan,
  exitPlan,
  approvePlan,
  rejectPlan,
  renderActivePlan,
  renderPlanCard,
  PLAN_ACTIONS,
  PLAN_GOAL_MAX_LENGTH,
} from './plan.js';

type ReadlinePromises = ReturnType<typeof createInterface>;

const http = { get, post };

// ---------------------------------------------------------------------------
// Attachment helpers (exported — also used by `acf employee ask --file`)
// ---------------------------------------------------------------------------

export const MAX_ATTACHMENT_BYTES = 32 * 1024;
export const MAX_MESSAGE_CHARS = 4000;

const PRIVATE_KEY_NAME_RE = /\.(pem|key|p12|pfx|jks|keystore|ppk)$/i;
const SSH_KEY_NAME_RE = /^id_(rsa|dsa|ecdsa|ed25519|xmss)(\.pub)?$/i;
const PRIVATE_KEY_CONTENT_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

export interface LoadedAttachment {
  /** The path as written by the user (e.g. `src/index.ts`). */
  requested: string;
  /** Display path relative to cwd when inside cwd. */
  relPath: string;
  /** Resolved real path on disk. */
  absPath: string;
  size: number;
  content: string;
}

/** File names that must never be inlined into a chat prompt. */
export function forbiddenAttachmentReason(fileName: string): string | null {
  const base = path.basename(fileName);
  if (/^\.env/i.test(base)) {
    return '.env* files are blocked (they commonly hold secrets)';
  }
  if (SSH_KEY_NAME_RE.test(base) || PRIVATE_KEY_NAME_RE.test(base)) {
    return 'private key files are blocked';
  }
  return null;
}

function isWithin(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Load + validate one attachment file.
 * - always rejects `.env*` / private-key names, private-key content, binaries
 * - enforces ≤32KB
 * - `enforceWithinCwd` (default true): path must resolve inside cwd (after
 *   realpath, so symlinks cannot escape)
 */
export async function loadAttachmentFile(
  filePath: string,
  opts: { cwd?: string; enforceWithinCwd?: boolean } = {},
): Promise<LoadedAttachment> {
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const raw = String(filePath ?? '').trim();
  if (!raw) throw new UsageError('Attachment path is empty');
  const enforceWithinCwd = opts.enforceWithinCwd !== false;
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwd, raw);

  if (enforceWithinCwd && !isWithin(cwd, candidate)) {
    throw new UsageError(
      `Attachment "${raw}" is outside the current directory (${cwd}) — @file attachments must stay inside it`,
    );
  }
  const nameReason = forbiddenAttachmentReason(candidate);
  if (nameReason) throw new UsageError(`Refusing to attach "${raw}": ${nameReason}`);

  let real: string;
  try {
    real = await fs.realpath(candidate);
  } catch {
    throw new UsageError(`Attachment not found: ${raw}`);
  }
  if (enforceWithinCwd) {
    let realCwd = cwd;
    try {
      realCwd = await fs.realpath(cwd);
    } catch {
      // keep lexical cwd
    }
    if (!isWithin(realCwd, real)) {
      throw new UsageError(
        `Attachment "${raw}" resolves outside the current directory (symlink) — refused`,
      );
    }
  }
  const realNameReason = forbiddenAttachmentReason(real);
  if (realNameReason) {
    throw new UsageError(`Refusing to attach "${raw}": ${realNameReason}`);
  }

  let stat;
  try {
    stat = await fs.stat(real);
  } catch {
    throw new UsageError(`Attachment not found: ${raw}`);
  }
  if (!stat.isFile()) {
    throw new UsageError(`Attachment "${raw}" is not a regular file`);
  }
  if (stat.size > MAX_ATTACHMENT_BYTES) {
    throw new UsageError(
      `Attachment "${raw}" is ${stat.size} bytes — limit is ${MAX_ATTACHMENT_BYTES} bytes (32KB) per file`,
    );
  }

  let buf: Buffer;
  try {
    buf = await fs.readFile(real);
  } catch (e: unknown) {
    throw new UsageError(
      `Cannot read attachment "${raw}": ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (buf.includes(0)) {
    throw new UsageError(`Attachment "${raw}" looks binary — only text files are supported`);
  }
  const content = buf.toString('utf8');
  if (PRIVATE_KEY_CONTENT_RE.test(content)) {
    throw new UsageError(`Refusing to attach "${raw}": file contains a private key block`);
  }
  const rel = path.relative(cwd, candidate);
  return {
    requested: raw,
    relPath: rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : raw,
    absPath: real,
    size: buf.length,
    content,
  };
}

export function appendAttachments(
  message: string,
  attachments: LoadedAttachment[],
): string {
  let out = message.trimEnd();
  for (const a of attachments) {
    const body = a.content.endsWith('\n') ? a.content : `${a.content}\n`;
    const block = `--- attached file: ${a.relPath} (${a.size} bytes) ---\n${body}--- end of ${a.relPath} ---`;
    out = out ? `${out}\n\n${block}` : block;
  }
  return out;
}

/**
 * Resolve `@relPath` mentions (quoted `@"path with spaces"` supported) into
 * loaded attachments and a message body with attachment blocks appended.
 *
 * Unquoted `@token` rules:
 * - Skip `@@...` tokens (e.g. unified diff hunk headers `@@ -1,3 +1,3 @@`).
 * - Forbidden file names (`.env*`, private keys) and path escapes (`../`,
 *   absolute paths outside `cwd`, or escaping symlinks) STILL hard-error.
 * - Otherwise, only attach when the resolved file path inside `cwd` actually
 *   exists as a file/symlink — leaving code/prose mentions like
 *   `@nestjs/common`, `@Controller`, `@oncall` verbatim.
 *
 * Quoted `@"path"` rules:
 * - Always treated as an explicit attachment request (hard-errors if missing,
 *   outside `cwd`, forbidden, binary, or oversized).
 */
export async function parseInlineAttachments(
  input: string,
  opts: { cwd?: string } = {},
): Promise<{ text: string; attachments: LoadedAttachment[] }> {
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const regex = /(^|\s)@(?:"([^"]+)"|([^\s]+))/g;
  const refs: Array<{ ref: string; quoted: boolean }> = [];
  const seenRefs = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    const quoted = match[2] !== undefined;
    const raw = (match[2] ?? match[3] ?? '').trim();
    if (!quoted && raw.startsWith('@')) {
      // Skip diff hunk headers (`@@ -1,3 +1,3 @@`) and double-at prefixes.
      continue;
    }
    const ref = quoted ? raw : raw.replace(/[.,;:!?)\]}]+$/, '');
    if (!ref) continue;
    const dedupeKey = `${quoted ? 'q' : 'u'}:${ref}`;
    if (!seenRefs.has(dedupeKey)) {
      seenRefs.add(dedupeKey);
      refs.push({ ref, quoted });
    }
  }
  const attachments: LoadedAttachment[] = [];
  const seen = new Set<string>();
  for (const { ref, quoted } of refs) {
    if (!quoted) {
      const candidate = path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(cwd, ref);
      const isForbidden = forbiddenAttachmentReason(candidate) !== null;
      const escapesCwd = !isWithin(cwd, candidate);
      if (!isForbidden && !escapesCwd) {
        let stat;
        try {
          // Use lstat so symlinks inside cwd (including ones escaping cwd) still
          // reach loadAttachmentFile and trigger its symlink-escape guard.
          stat = await fs.lstat(candidate);
        } catch {
          // Non-existent unquoted @token (e.g. @nestjs/common, @Controller, @oncall):
          // leave verbatim in the prompt.
          continue;
        }
        if (stat.isDirectory()) {
          continue;
        }
      }
    }
    const loaded = await loadAttachmentFile(ref, { cwd, enforceWithinCwd: true });
    if (seen.has(loaded.absPath)) continue;
    seen.add(loaded.absPath);
    attachments.push(loaded);
  }
  return { text: appendAttachments(input, attachments), attachments };
}

/**
 * Compose the final prompt: optional inline `@relPath` attachments first, then
 * explicit `--file` paths (which may live outside cwd but still cannot be
 * `.env*` / private keys / binaries, and are still bounded to 32KB each).
 *
 * Set `parseInline: false` when `message` comes from piped `stdin` (e.g.
 * `git diff | acf employee ask`) so arbitrary code/diff content is never scanned
 * for `@file` mentions.
 */
export async function composeMessageWithAttachments(
  message: string,
  opts: { files?: string[]; cwd?: string; parseInline?: boolean } = {},
): Promise<{ content: string; attachments: LoadedAttachment[] }> {
  const cwd = opts.cwd ?? process.cwd();
  const inline =
    opts.parseInline === false
      ? { text: message ?? '', attachments: [] as LoadedAttachment[] }
      : await parseInlineAttachments(message ?? '', { cwd });
  const attachments = [...inline.attachments];
  const seen = new Set(attachments.map((a) => a.absPath));
  for (const file of opts.files ?? []) {
    const loaded = await loadAttachmentFile(file, {
      cwd,
      enforceWithinCwd: false,
    });
    if (seen.has(loaded.absPath)) continue;
    seen.add(loaded.absPath);
    attachments.push(loaded);
  }
  return { content: appendAttachments(message ?? '', attachments), attachments };
}

// ---------------------------------------------------------------------------
// Slash command parsing (exported for light unit tests)
// ---------------------------------------------------------------------------

export interface SlashCommand {
  /** lower-case command name without the leading slash */
  name: string;
  /** whitespace-split arguments after the command name */
  args: string[];
  /** raw remainder after the command name (preserves inner spacing) */
  rest: string;
}

export function parseSlashCommand(line: string): SlashCommand | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('/')) return null;
  const body = trimmed.slice(1);
  const spaceIdx = body.search(/\s/);
  const name = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
  const rest = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1).trim();
  return {
    name,
    args: rest ? rest.split(/\s+/) : [],
    rest,
  };
}

export function chatHelpLines(): string[] {
  return [
    chalk.bold('Chat commands:'),
    '  /help                      Show this help',
    '  /employee [employeeId]     Show current employee/session, or switch employee',
    '  /plan [enter|show|approve|reject|exit] [goal]   Plan mode & plan card',
    '  /approvals                 List pending tool approvals for this session',
    '  /status                    Show current session status',
    '  /clear                     Clear the screen',
    '  /exit                      Quit (also /quit)',
    '',
    '  @relPath                   Attach a text file inline (≤32KB/file, combined prompt ≤4000 chars; .env*/private keys/outside cwd rejected)',
  ];
}

// ---------------------------------------------------------------------------
// Wire shapes used by the REPL
// ---------------------------------------------------------------------------

interface DeskEmployee {
  employeeId: string;
  name?: string;
  title?: string | null;
  threadCount?: number;
}

interface DeskListResponse {
  data?: DeskEmployee[];
  total?: number;
}

interface SessionStartedResponse {
  sessionId: string;
  threadId?: string;
  status?: string;
  kind?: string;
  employee?: { id?: string; name?: string; version?: number };
}

interface AgentMessageResponse {
  sessionId?: string;
  status?: string;
  stepSeq?: number;
  action?: 'enqueued' | 'steered' | 'rejected_terminal' | string;
  reason?: string;
  deduplicated?: boolean;
}

interface ApprovalRow {
  approvalKey: string;
  toolName?: string;
  status?: string;
  preview?: string | null;
  reason?: string | null;
  createdAt?: string;
  expiresAt?: string | null;
}

interface ApprovalDecisionResponse {
  ok?: boolean;
  approval?: { status?: string; decidedBy?: string | null } | null;
  resumed?: boolean;
  resumeReason?: string;
}

interface SessionDetailResponse {
  session?: {
    id?: string;
    status?: string;
    title?: string | null;
    kind?: string;
    contextJson?: Record<string, unknown> | null;
    totalSteps?: number;
    totalTokensIn?: number;
    totalTokensOut?: number;
    totalToolCalls?: number;
    waitingFor?: string | null;
    waitingKind?: string;
    errorMessage?: string | null;
    summary?: string | null;
  };
  steps?: Array<{ role?: string; content?: string | null; seq?: number }>;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function approvalDecisionPath(
  sessionId: string,
  approvalKey: string,
  action: 'grant' | 'deny',
): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalKey)}/${action}`;
}

interface ChatOptions {
  session?: string;
  title?: string;
  plan?: boolean;
}

interface LiveStream {
  id: number;
  abort: AbortController;
  synced: boolean;
  lastSeq: number;
  closed: boolean;
  syncedResolve?: () => void;
}

// ---------------------------------------------------------------------------
// REPL implementation
// ---------------------------------------------------------------------------

async function runChatRepl(
  employeeIdArg: string | undefined,
  opts: ChatOptions,
): Promise<void> {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  let employeeId = employeeIdArg?.trim() || undefined;
  let employeeName: string | undefined;
  let sessionId: string | undefined;
  let sessionStatus: string | undefined;
  let title: string | undefined = opts.title?.trim() || undefined;
  let planOnFirst = Boolean(opts.plan);

  let rl: ReadlinePromises | null = null;
  try {
    rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: interactive,
    });
  } catch (e: unknown) {
    throw new UsageError(
      `Cannot initialize interactive input: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  rl.on('SIGINT', () => {
    closeStream();
    try {
      rl?.close();
    } catch {
      // ignore
    }
    interruptExit();
  });

  // ── stream state ─────────────────────────────────────────────────────────
  let liveStream: LiveStream | null = null;
  let streamSeq = 0;
  const handledApprovalKeys = new Set<string>();
  let approvalChain: Promise<void> = Promise.resolve();

  // ── turn state ───────────────────────────────────────────────────────────
  let turnActive = false;
  let turnResolve: ((status: string) => void) | null = null;
  let assistantOpen = false;
  let thinkingOpen = false;
  let printedTextThisTurn = false;
  let lastPhase: string | null = null;

  const closeOpenLines = (): void => {
    if (assistantOpen || thinkingOpen) {
      process.stdout.write('\n');
      assistantOpen = false;
      thinkingOpen = false;
    }
  };

  const resolveTurn = (status: string): void => {
    sessionStatus = status;
    if (turnActive && turnResolve) {
      const resolve = turnResolve;
      turnResolve = null;
      turnActive = false;
      resolve(status);
    }
  };

  const closeStream = (): void => {
    const h = liveStream;
    liveStream = null;
    if (!h) return;
    h.closed = true;
    h.syncedResolve?.();
    try {
      h.abort.abort();
    } catch {
      // ignore
    }
  };

  const awaitSynced = (h: LiveStream, timeoutMs = 15_000): Promise<void> => {
    if (h.synced || h.closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (h.syncedResolve === done) h.syncedResolve = undefined;
        resolve();
      };
      h.syncedResolve = done;
      const timer = setTimeout(done, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
  };

  const handleDelta = (delta: AgentDeltaFrame): void => {
    const type = str(delta.type) ?? '';
    if (type === 'token_delta') {
      const text = str(delta.text);
      if (!text) return;
      if (thinkingOpen) closeOpenLines();
      if (!assistantOpen) {
        process.stdout.write('\n' + chalk.green('assistant › '));
        assistantOpen = true;
      }
      process.stdout.write(text);
      printedTextThisTurn = true;
      return;
    }
    if (type === 'reasoning_delta') {
      const text = str(delta.text);
      if (!text) return;
      if (assistantOpen) closeOpenLines();
      if (!thinkingOpen) {
        process.stdout.write('\n' + chalk.gray('thinking › '));
        thinkingOpen = true;
      }
      process.stdout.write(chalk.gray(text));
      return;
    }
    if (type === 'tool_call_delta') {
      closeOpenLines();
      process.stdout.write(
        chalk.gray(`  ⚙ ${str(delta.name) ?? 'tool'} → requested\n`),
      );
      return;
    }
    if (type === 'phase_changed') {
      const phase = str(delta.phase);
      if (phase && phase !== lastPhase) {
        lastPhase = phase;
        closeOpenLines();
        process.stdout.write(chalk.gray(`  · phase: ${phase}\n`));
      }
      return;
    }
    if (type === 'status_changed') {
      const status = str(delta.status);
      if (!status) return;
      sessionStatus = status;
      if (isTerminalAgentStatus(status)) {
        resolveTurn(status);
      } else if (status === 'waiting_input' && turnActive) {
        void checkPendingApprovals();
      }
    }
  };

  const handleStepEvent = (ev: DurableAgentEventFrame, h: LiveStream): void => {
    if (typeof ev.seq === 'number' && ev.seq > h.lastSeq) h.lastSeq = ev.seq;
    if (!h.synced) return; // replay window: silent
    const kind = str(ev.kind) ?? '';
    const payload = ev.payload ?? {};
    if (kind === 'tool_call_recorded') {
      const status = str(payload.status);
      closeOpenLines();
      process.stdout.write(
        chalk.gray(
          `  ⚙ ${str(payload.toolName) ?? 'tool'}${status ? ` [${status}]` : ''}\n`,
        ),
      );
      return;
    }
    if (kind === 'tool_call_status_changed') {
      const status = str(payload.status);
      closeOpenLines();
      process.stdout.write(
        chalk.gray(
          `  ⚙ ${str(payload.toolName) ?? 'tool'}${status ? ` → ${status}` : ''}\n`,
        ),
      );
      return;
    }
    if (kind === 'approval_decided') {
      const status = str(payload.status) ?? 'decided';
      closeOpenLines();
      process.stdout.write(
        chalk.cyan(
          `  ✔ approval ${str(payload.approvalKey) ?? ''} ${status}\n`,
        ),
      );
      return;
    }
    if (kind === 'session_finished') {
      const status = str(payload.status) ?? 'finished';
      resolveTurn(status);
      return;
    }
  };

  const handleSynced = (synced: AgentSyncedFrame, h: LiveStream): void => {
    h.synced = true;
    if (
      typeof synced.lastSeq === 'number' &&
      synced.lastSeq > h.lastSeq
    ) {
      h.lastSeq = synced.lastSeq;
    }
    if (synced.status) sessionStatus = synced.status;
    const snapshotText =
      synced.snapshot && typeof synced.snapshot.content === 'string'
        ? synced.snapshot.content
        : '';
    if (snapshotText && !printedTextThisTurn) {
      if (thinkingOpen) closeOpenLines();
      process.stdout.write('\n' + chalk.green('assistant › ') + snapshotText);
      assistantOpen = true;
      printedTextThisTurn = true;
    }
    h.syncedResolve?.();
    if (!turnActive) return;
    if (isTerminalAgentStatus(synced.status)) {
      resolveTurn(synced.status as string);
    } else if (synced.status === 'waiting_input') {
      void checkPendingApprovals();
    }
  };

  const negotiateApproval = async (notice: AgentApprovalNotice): Promise<void> => {
    if (!rl) return;
    closeOpenLines();
    const tool = notice.toolName ?? 'tool';
    let answer = '';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const raw = await rl.question(
          chalk.yellow(
            `\n  Tool "${tool}" needs approval (${notice.approvalKey})\n  [a] Approve once  [s] Approve session  [d] Deny > `,
          ),
        );
        answer = raw.trim().toLowerCase();
      } catch {
        answer = '';
        break;
      }
      if (answer === 'a' || answer === 's' || answer === 'd') break;
      if (answer === '' && !process.stdin.isTTY) break;
      process.stdout.write(chalk.gray('  Please answer a, s or d.\n'));
    }
    if (answer !== 'a' && answer !== 's' && answer !== 'd') {
      process.stdout.write(
        chalk.yellow(
          `  No decision made — approval ${notice.approvalKey} is still pending (use /approvals).\n`,
        ),
      );
      resolveTurn('waiting_input');
      return;
    }
    const sid = sessionId;
    if (!sid) return;
    try {
      let decision: ApprovalDecisionResponse;
      if (answer === 'd') {
        decision = await post<ApprovalDecisionResponse>(
          approvalDecisionPath(sid, notice.approvalKey, 'deny'),
        );
      } else {
        decision = await post<ApprovalDecisionResponse>(
          approvalDecisionPath(sid, notice.approvalKey, 'grant'),
          { scope: answer === 'a' ? 'once' : 'session' },
        );
      }
      const status =
        decision?.approval?.status ?? (answer === 'd' ? 'denied' : 'granted');
      process.stdout.write(
        chalk.green(`  ✔ Approval ${status}`) +
          chalk.gray(`  resumed: ${decision?.resumed ? 'yes' : 'no'}\n`),
      );
      if (!decision?.resumed) {
        if (decision?.resumeReason) {
          process.stdout.write(
            chalk.yellow(`  Not resumed: ${decision.resumeReason}\n`),
          );
        }
        resolveTurn('waiting_input');
      }
    } catch (e: unknown) {
      process.stdout.write(
        chalk.red(`  ✗ Approval decision failed: ${formatApiError(e)}\n`),
      );
      resolveTurn('waiting_input');
    }
  };

  const enqueueApproval = (notice: AgentApprovalNotice): void => {
    const key = notice.approvalKey;
    if (!key || handledApprovalKeys.has(key)) return;
    const sid = sessionId ?? notice.sessionId;
    if (!turnActive) {
      // Don't mark as handled — a later turn's pending-approval check should
      // still be able to negotiate it.
      process.stdout.write(
        chalk.yellow(
          `  ⚠ approval pending: ${notice.toolName ?? 'tool'} (${key}) — use /approvals\n`,
        ),
      );
      return;
    }
    handledApprovalKeys.add(key);
    approvalChain = approvalChain.then(async () => {
      if (!interactive) {
        closeOpenLines();
        process.stdout.write(
          chalk.yellow(
            `  ⚠ approval pending: ${notice.toolName ?? 'tool'} (${key})\n`,
          ),
        );
        process.stdout.write(
          chalk.gray(
            `    approve: acf employee approve ${sid} ${key} --scope once|session   deny: acf employee deny ${sid} ${key}\n`,
          ),
        );
        resolveTurn('waiting_input');
        return;
      }
      await negotiateApproval(notice);
    });
  };

  const checkPendingApprovals = async (): Promise<void> => {
    const sid = sessionId;
    const h = liveStream;
    if (!sid || !h || !h.synced) return;
    try {
      const rows = await get<ApprovalRow[]>(
        `/agent/sessions/${encodeURIComponent(sid)}/approvals`,
      );
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (!row || row.status !== 'pending' || !row.approvalKey) continue;
        enqueueApproval({
          sessionId: sid,
          approvalKey: row.approvalKey,
          toolName: row.toolName,
        });
      }
    } catch {
      // Non-fatal: the /approvals command remains available.
    }
  };

  const openStream = (sid: string, fromSeq = 0): LiveStream => {
    closeStream();
    const h: LiveStream = {
      id: ++streamSeq,
      abort: new AbortController(),
      synced: false,
      lastSeq: fromSeq,
      closed: false,
    };
    liveStream = h;
    void streamAgentSession(http, sid, {
      fromSeq,
      signal: h.abort.signal,
      onDelta: (delta) => {
        if (h.closed || liveStream !== h) return;
        if (!h.synced) return;
        handleDelta(delta);
      },
      onStep: (ev) => {
        if (h.closed || liveStream !== h) return;
        handleStepEvent(ev, h);
      },
      onSynced: (synced) => {
        if (h.closed || liveStream !== h) return;
        handleSynced(synced, h);
      },
      onApproval: (notice) => {
        if (h.closed || liveStream !== h || !h.synced) return;
        enqueueApproval(notice);
      },
      onDone: (res) => handleStreamDone(h, res),
      onError: (err) => {
        if (h.closed || liveStream !== h) return;
        closeOpenLines();
        process.stdout.write(chalk.red(`  ✗ stream: ${err.message}\n`));
      },
    });
    return h;
  };

  const handleStreamDone = (h: LiveStream, res: AgentStreamDoneResult): void => {
    h.syncedResolve?.();
    if (h.closed || liveStream !== h) return;
    h.closed = true;
    liveStream = null;
    if (res.reason === 'resync_required' && sessionId) {
      process.stdout.write(chalk.gray('  · stream resync requested — reconnecting…\n'));
      openStream(sessionId, h.lastSeq);
      return;
    }
    if (res.reason === 'terminal') {
      resolveTurn(res.status ?? sessionStatus ?? 'finished');
      return;
    }
    if (res.reason === 'ended' || res.reason === 'error') {
      if (turnActive) {
        resolveTurn(res.reason === 'error' ? 'error' : 'disconnected');
      }
    }
  };

  // ── turn execution ───────────────────────────────────────────────────────

  const backfillLastAssistant = async (sid: string, status: string): Promise<void> => {
    try {
      const detail = await get<SessionDetailResponse>(
        `/agent/sessions/${encodeURIComponent(sid)}`,
      );
      // Only backfill assistant text for a succeeded turn — on failures the
      // last step may belong to an earlier turn and would be misleading.
      if (status === 'succeeded' && !printedTextThisTurn) {
        const steps = Array.isArray(detail?.steps) ? detail.steps : [];
        const last = [...steps]
          .reverse()
          .find(
            (s) =>
              s.role === 'assistant' &&
              typeof s.content === 'string' &&
              s.content.trim().length > 0,
          );
        if (last?.content) {
          process.stdout.write(
            '\n' + chalk.green('assistant › ') + last.content.trim() + '\n',
          );
          printedTextThisTurn = true;
        } else if (detail?.session?.summary) {
          process.stdout.write(
            '\n' + chalk.green('assistant › ') + detail.session.summary + '\n',
          );
          printedTextThisTurn = true;
        }
      }
      if (status !== 'succeeded' && detail?.session?.errorMessage) {
        process.stdout.write(
          chalk.red(`  error: ${detail.session.errorMessage}\n`),
        );
      }
    } catch {
      // best-effort backfill
    }
  };

  const startNewSession = async (
    content: string,
    rawText: string,
  ): Promise<boolean> => {
    if (!employeeId) {
      process.stdout.write(
        chalk.red(
          '✗ No employee selected — pass an employeeId or use /employee <employeeId>.\n',
        ),
      );
      return false;
    }
    const body: Record<string, unknown> = { prompt: content };
    if (title) body.title = title;
    let started: SessionStartedResponse;
    try {
      started = await post<SessionStartedResponse>(
        `/employee-desk/${encodeURIComponent(employeeId)}/sessions`,
        body,
      );
    } catch (e: unknown) {
      process.stdout.write(
        chalk.red(`✗ Failed to start session: ${formatApiError(e)}\n`),
      );
      return false;
    }
    title = undefined; // title applies to the first session only
    sessionId = started.sessionId;
    sessionStatus = started.status;
    if (started.employee?.name) employeeName = started.employee.name;
    handledApprovalKeys.clear();
    process.stdout.write(
      chalk.gray(
        `  · session ${started.sessionId}${employeeName ? ` · ${employeeName}` : ''}\n`,
      ),
    );
    if (planOnFirst) {
      planOnFirst = false;
      try {
        const card = await enterPlan(
          started.sessionId,
          rawText.slice(0, PLAN_GOAL_MAX_LENGTH),
        );
        process.stdout.write(chalk.green('  ✔ Entered plan mode\n'));
        for (const line of renderPlanCard(card)) process.stdout.write(`${line}\n`);
      } catch (e: unknown) {
        process.stdout.write(
          chalk.red(`  ✗ plan enter failed: ${formatApiError(e)}\n`),
        );
      }
    }
    const h = openStream(started.sessionId, 0);
    await awaitSynced(h);
    return true;
  };

  const submitTurn = async (rawLine: string): Promise<void> => {
    // 1. Compose content (inline @attachments) + local validation.
    let content: string;
    try {
      const composed = await composeMessageWithAttachments(rawLine, {
        cwd: process.cwd(),
      });
      content = composed.content;
      if (composed.attachments.length > 0) {
        process.stdout.write(
          chalk.gray(
            `  📎 attached: ${composed.attachments
              .map((a) => `${a.relPath} (${a.size}B)`)
              .join(', ')}\n`,
          ),
        );
      }
    } catch (e: unknown) {
      if (e instanceof UsageError) {
        process.stdout.write(chalk.red(`✗ ${e.message}\n`));
        return;
      }
      throw e;
    }
    if (!content.trim()) {
      process.stdout.write(chalk.red('✗ Message is empty.\n'));
      return;
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      process.stdout.write(
        chalk.red(
          `✗ Message is ${content.length} characters — the API limit is ${MAX_MESSAGE_CHARS}. Shorten it or attach smaller files.\n`,
        ),
      );
      return;
    }

    // 2. Per-turn render flags; the turn promise is armed once the stream
    //    state for this turn is ready (existing sessions reconnect first).
    printedTextThisTurn = false;
    lastPhase = null;

    const armTurn = (): Promise<string> =>
      new Promise<string>((resolve) => {
        turnResolve = resolve;
        turnActive = true;
      });

    try {
      if (!sessionId) {
        const turnPromise = armTurn();
        const ok = await startNewSession(content, rawLine);
        if (!ok) {
          resolveTurn('error');
          return;
        }
        const status = await turnPromise;
        await finishTurn(status);
        return;
      }

      const sid = sessionId;
      if (!liveStream || liveStream.closed) {
        const h = openStream(sid, 0);
        await awaitSynced(h);
      }
      const turnPromise = armTurn();
      let res: AgentMessageResponse;
      try {
        res = await post<AgentMessageResponse>(
          `/agent/sessions/${encodeURIComponent(sid)}/messages`,
          { content },
        );
      } catch (e: unknown) {
        if (turnResolve) {
          turnResolve = null;
          turnActive = false;
        }
        process.stdout.write(
          chalk.red(`✗ Failed to send message: ${formatApiError(e)}\n`),
        );
        return;
      }
      if (res?.action === 'rejected_terminal') {
        const reason =
          res.reason ?? `Session is ${res.status ?? 'terminal'} and cannot accept messages`;
        if (!employeeId) {
          process.stdout.write(chalk.red(`✗ ${reason}\n`));
          process.stdout.write(
            chalk.gray('  Start a new session: acf chat <employeeId>\n'),
          );
          resolveTurn('error');
          return;
        }
        process.stdout.write(
          chalk.yellow(
            `  · Previous session is terminal (${res.status ?? 'terminal'}) — starting a new session…\n`,
          ),
        );
        closeStream();
        sessionId = undefined;
        handledApprovalKeys.clear();
        printedTextThisTurn = false;
        const ok = await startNewSession(content, rawLine);
        if (!ok) {
          resolveTurn('error');
          return;
        }
        const status = await turnPromise;
        await finishTurn(status);
        return;
      }
      if (res?.status) sessionStatus = res.status;
      if (res?.deduplicated) {
        process.stdout.write(chalk.gray('  · message deduplicated by server\n'));
      }
      // A pre-send synced on a terminal session (e.g. failed) closes the
      // stream via stopOnTerminal; reopen now that the follow-up run is queued.
      if (!liveStream || liveStream.closed) {
        const h = openStream(sid, 0);
        await awaitSynced(h);
      }
      if (turnActive && sessionStatus === 'waiting_input') {
        void checkPendingApprovals();
      }
      if (turnActive) {
        const status = await turnPromise;
        await finishTurn(status);
      }
    } finally {
      if (turnResolve) {
        turnResolve = null;
        turnActive = false;
      }
    }
  };

  const finishTurn = async (status: string): Promise<void> => {
    const terminal =
      status === 'succeeded' ||
      status === 'failed' ||
      status === 'aborted' ||
      status === 'budget_exceeded';
    if (sessionId && terminal && (status !== 'succeeded' || !printedTextThisTurn)) {
      await backfillLastAssistant(sessionId, status);
    }
    closeOpenLines();
    if (status === 'succeeded') {
      process.stdout.write(chalk.gray('  — succeeded —\n'));
    } else if (status === 'waiting_input') {
      process.stdout.write(chalk.yellow('  — waiting_input —\n'));
    } else if (status === 'disconnected' || status === 'error') {
      process.stdout.write(
        chalk.yellow(
          `  — stream ${status} before the session finished; use /status or resume with --session ${sessionId ?? '<id>'} —\n`,
        ),
      );
    } else {
      process.stdout.write(chalk.yellow(`  — session ${status} —\n`));
    }
  };

  // ── slash commands ───────────────────────────────────────────────────────

  const printDesk = async (): Promise<void> => {
    try {
      const list = await get<DeskListResponse>('/employee-desk', {
        page: 1,
        pageSize: 20,
      });
      const rows = Array.isArray(list?.data) ? list.data : [];
      if (rows.length === 0) {
        process.stdout.write(chalk.gray('No employees available.\n'));
        return;
      }
      process.stdout.write(chalk.bold('Available employees:\n'));
      for (const row of rows) {
        process.stdout.write(
          `  ${chalk.cyan(row.employeeId)}  ${row.name ?? '-'}${
            row.title ? chalk.gray(` — ${row.title}`) : ''
          }\n`,
        );
      }
      process.stdout.write(
        chalk.gray('Use /employee <employeeId> to switch, or /exit.\n'),
      );
    } catch (e: unknown) {
      process.stdout.write(chalk.red(`✗ ${formatApiError(e)}\n`));
    }
  };

  const handlePlanSlash = async (cmd: SlashCommand): Promise<void> => {
    if (!sessionId) {
      process.stdout.write(
        chalk.yellow(
          'No active session yet — send a message first (or resume with --session <id>).\n',
        ),
      );
      return;
    }
    const action = (cmd.args[0] ?? 'show').toLowerCase();
    if (!(PLAN_ACTIONS as readonly string[]).includes(action)) {
      process.stdout.write(
        chalk.red(
          `✗ Unknown /plan action "${action}" — expected: ${PLAN_ACTIONS.join(' | ')}\n`,
        ),
      );
      return;
    }
    const sid = sessionId;
    try {
      if (action === 'show') {
        const active = await getActivePlan(sid);
        for (const line of renderActivePlan(active)) process.stdout.write(`${line}\n`);
        return;
      }
      if (action === 'enter') {
        let goal = cmd.rest.slice(cmd.args[0].length).trim();
        if (
          (goal.startsWith('"') && goal.endsWith('"')) ||
          (goal.startsWith("'") && goal.endsWith("'"))
        ) {
          goal = goal.slice(1, -1).trim();
        }
        if (goal.length > PLAN_GOAL_MAX_LENGTH) {
          process.stdout.write(
            chalk.red(
              `✗ Plan goal is limited to ${PLAN_GOAL_MAX_LENGTH} characters (got ${goal.length})\n`,
            ),
          );
          return;
        }
        const card = await enterPlan(sid, goal || undefined);
        process.stdout.write(chalk.green('✔ Entered plan mode\n'));
        for (const line of renderPlanCard(card)) process.stdout.write(`${line}\n`);
        return;
      }
      if (action === 'approve') {
        const card = await approvePlan(sid);
        process.stdout.write(chalk.green('✔ Plan approved\n'));
        for (const line of renderPlanCard(card)) process.stdout.write(`${line}\n`);
        return;
      }
      if (action === 'reject') {
        const card = await rejectPlan(sid);
        process.stdout.write(chalk.green('✔ Plan rejected\n'));
        for (const line of renderPlanCard(card)) process.stdout.write(`${line}\n`);
        return;
      }
      if (action === 'exit') {
        const res = await exitPlan(sid);
        process.stdout.write(
          chalk.green(
            res.exited
              ? `✔ Exited plan mode${res.cardId ? ` (card ${res.cardId})` : ''}\n`
              : 'Plan mode was not active — nothing to exit\n',
          ),
        );
      }
    } catch (e: unknown) {
      process.stdout.write(chalk.red(`✗ ${formatApiError(e)}\n`));
    }
  };

  const handleApprovalsSlash = async (): Promise<void> => {
    if (!sessionId) {
      process.stdout.write(chalk.yellow('No active session yet.\n'));
      return;
    }
    const sid = sessionId;
    try {
      const rows = await get<ApprovalRow[]>(
        `/agent/sessions/${encodeURIComponent(sid)}/approvals`,
      );
      const list = Array.isArray(rows) ? rows : [];
      const pending = list.filter((r) => r && r.status === 'pending');
      if (pending.length === 0) {
        process.stdout.write(
          chalk.gray(`No pending approvals for session ${sid}.\n`),
        );
        return;
      }
      process.stdout.write(
        chalk.bold(`Pending approvals for session ${sid} (${pending.length}):\n`),
      );
      for (const row of pending) {
        process.stdout.write(
          `  ${chalk.yellow(row.approvalKey)}  tool=${row.toolName ?? '-'}${
            row.preview ? `  preview=${row.preview}` : ''
          }${row.expiresAt ? chalk.gray(`  expires=${row.expiresAt}`) : ''}\n`,
        );
      }
      process.stdout.write(
        chalk.gray(
          `  Decide: acf employee approve ${sid} <approvalKey> [--scope once|session]  |  acf employee deny ${sid} <approvalKey>\n`,
        ),
      );
    } catch (e: unknown) {
      process.stdout.write(chalk.red(`✗ ${formatApiError(e)}\n`));
    }
  };

  const handleStatusSlash = async (): Promise<void> => {
    if (!sessionId) {
      process.stdout.write(chalk.yellow('No active session yet — send a message first.\n'));
      return;
    }
    const sid = sessionId;
    try {
      const detail = await get<SessionDetailResponse>(
        `/agent/sessions/${encodeURIComponent(sid)}`,
      );
      const s = detail?.session ?? {};
      if (s.status) sessionStatus = s.status;
      const lines = [
        `session:    ${s.id ?? sid}`,
        `title:      ${s.title ?? '-'}`,
        `status:     ${s.status ?? '-'}`,
        `employee:   ${employeeId ?? '-'}${employeeName ? ` (${employeeName})` : ''}`,
        `steps:      ${s.totalSteps ?? '-'}  tokens: ${s.totalTokensIn ?? '-'} in / ${s.totalTokensOut ?? '-'} out  toolCalls: ${s.totalToolCalls ?? '-'}`,
        `waitingFor: ${s.waitingFor ?? '-'}${s.waitingKind ? ` (${s.waitingKind})` : ''}`,
      ];
      if (s.summary) lines.push(`summary:    ${s.summary}`);
      if (s.errorMessage) lines.push(`error:      ${s.errorMessage}`);
      for (const line of lines) process.stdout.write(`${line}\n`);
    } catch (e: unknown) {
      process.stdout.write(chalk.red(`✗ ${formatApiError(e)}\n`));
    }
  };

  const handleSlashCommand = async (cmd: SlashCommand): Promise<boolean> => {
    if (cmd.name === 'exit' || cmd.name === 'quit') return true;
    if (cmd.name === 'help') {
      for (const line of chatHelpLines()) process.stdout.write(`${line}\n`);
      return false;
    }
    if (cmd.name === 'clear') {
      if (interactive) process.stdout.write('\x1b[2J\x1b[H');
      printBanner();
      return false;
    }
    if (cmd.name === 'employee') {
      const next = cmd.args[0];
      if (next) {
        if (next !== employeeId) {
          closeStream();
          sessionId = undefined;
          sessionStatus = undefined;
          handledApprovalKeys.clear();
          employeeId = next;
          employeeName = undefined;
          process.stdout.write(
            chalk.gray(`Switched to employee ${next}. Next message starts a new session.\n`),
          );
        } else {
          process.stdout.write(chalk.gray(`Already chatting with employee ${next}.\n`));
        }
        return false;
      }
      process.stdout.write(
        `employee: ${employeeId ?? '(not selected)'}${employeeName ? ` (${employeeName})` : ''}\n` +
          `session:  ${sessionId ?? '(none)'}  status: ${sessionStatus ?? '-'}\n`,
      );
      if (!employeeId) await printDesk();
      return false;
    }
    if (cmd.name === 'plan') {
      await handlePlanSlash(cmd);
      return false;
    }
    if (cmd.name === 'approvals') {
      await handleApprovalsSlash();
      return false;
    }
    if (cmd.name === 'status') {
      await handleStatusSlash();
      return false;
    }
    process.stdout.write(
      chalk.yellow(`Unknown command /${cmd.name} — type /help for the command list.\n`),
    );
    return false;
  };

  // ── startup: resolve session / employee picker / history ─────────────────

  function printBanner(): void {
    const who =
      employeeName ?? employeeId ?? (sessionId ? `session ${sessionId}` : 'employee');
    process.stdout.write(
      chalk.bold('acf chat') +
        chalk.gray(` — ${who}${sessionId ? ` · session ${sessionId}` : ''}`) +
        '\n',
    );
    process.stdout.write(
      chalk.gray(
        'Type /help for commands, /exit to quit. Prefix a path with @ to attach a file (≤32KB).\n',
      ),
    );
  }

  try {
    if (opts.session) {
      const sid = opts.session.trim();
      const detail = await get<SessionDetailResponse>(
        `/agent/sessions/${encodeURIComponent(sid)}`,
      );
      const s = detail?.session ?? {};
      sessionId = sid;
      sessionStatus = s.status;
      if (!employeeId) {
        const ctxEmployee = s.contextJson?.employeeId;
        if (typeof ctxEmployee === 'string' && ctxEmployee.length > 0) {
          employeeId = ctxEmployee;
        }
      }
      printBanner();
      if (s.title) process.stdout.write(chalk.gray(`title: ${s.title}\n`));
      const steps = Array.isArray(detail?.steps) ? detail.steps : [];
      for (const step of steps.slice(-6)) {
        const content = typeof step.content === 'string' ? step.content.trim() : '';
        if (!content) continue;
        const text = content.length > 1500 ? `${content.slice(0, 1500)}…` : content;
        if (step.role === 'user') {
          process.stdout.write(`\n${chalk.cyan('you › ')}${text}\n`);
        } else if (step.role === 'assistant') {
          process.stdout.write(`\n${chalk.green('assistant › ')}${text}\n`);
        }
      }
      process.stdout.write('\n');
      try {
        const rows = await get<ApprovalRow[]>(
          `/agent/sessions/${encodeURIComponent(sid)}/approvals`,
        );
        const pending = Array.isArray(rows)
          ? rows.filter((r) => r && r.status === 'pending')
          : [];
        if (pending.length > 0) {
          process.stdout.write(
            chalk.yellow(
              `⚠ ${pending.length} pending approval(s) — use /approvals to inspect.\n`,
            ),
          );
        }
      } catch {
        // non-fatal
      }
    } else if (!employeeId) {
      if (!interactive) {
        throw new UsageError(
          'employeeId is required in non-interactive mode — pass acf chat <employeeId>, or resume with --session <id>',
        );
      }
      const list = await get<DeskListResponse>('/employee-desk', {
        page: 1,
        pageSize: 20,
      });
      const rows = Array.isArray(list?.data) ? list.data : [];
      if (rows.length === 0) {
        throw new UsageError('No employees available — ask an admin for a grant first');
      }
      process.stdout.write(chalk.bold('Pick an employee:\n'));
      rows.forEach((row, idx) => {
        process.stdout.write(
          `  ${idx + 1}. ${chalk.cyan(row.employeeId)}  ${row.name ?? '-'}${
            row.title ? chalk.gray(` — ${row.title}`) : ''
          }\n`,
        );
      });
      let answer = '';
      try {
        answer = (await rl.question(chalk.cyan('Select [1-N]: '))).trim();
      } catch {
        answer = '';
      }
      const n = Number(answer);
      if (!Number.isInteger(n) || n < 1 || n > rows.length) {
        throw new UsageError('No valid employee selected');
      }
      const picked = rows[n - 1];
      employeeId = picked.employeeId;
      employeeName = picked.name;
      printBanner();
    } else {
      printBanner();
    }

    // ── main loop ─────────────────────────────────────────────────────────
    const prompt = interactive ? chalk.cyan('you › ') : '';
    for (;;) {
      let line: string;
      try {
        line = await rl.question(prompt);
      } catch {
        break; // EOF / readline closed
      }
      const trimmed = line.trim();
      if (!trimmed) continue;
      const slash = parseSlashCommand(trimmed);
      if (slash) {
        const exit = await handleSlashCommand(slash);
        if (exit) break;
        continue;
      }
      await submitTurn(trimmed);
    }
  } finally {
    closeStream();
    try {
      rl.close();
    } catch {
      // ignore
    }
    await approvalChain.catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Command registration (lead wires into index.ts + help.ts)
// ---------------------------------------------------------------------------

export function chatCommand(): Command {
  return new Command('chat')
    .description(
      'Interactive digital-employee chat REPL over SSE (streams deltas/tool status, @file attachments, /plan, /approvals, inline tool approval prompts)',
    )
    .argument(
      '[employeeId]',
      'Employee ID to chat with (omit on a TTY for the interactive picker)',
    )
    .option('--session <id>', 'Resume an existing agent session instead of starting a new one')
    .option('--title <text>', 'Title for the new session (max 120 chars)')
    .option('--plan', 'Enter plan mode on the first session')
    .action(
      async (employeeId: string | undefined, opts: ChatOptions) => {
        if (opts.title && opts.title.length > 120) {
          emitUsageError(
            `--title is limited to 120 characters (got ${opts.title.length})`,
          );
        }
        try {
          await runChatRepl(employeeId, opts);
        } catch (e: unknown) {
          if (e instanceof UsageError) emitUsageError(e.message);
          emitError('Chat failed', e);
        }
      },
    );
}

/**
 * Lead wiring (index.ts):
 *   import { registerChatCommand } from './commands/chat.js';
 *   registerChatCommand(program);
 */
export function registerChatCommand(program: Command): Command {
  const cmd = chatCommand();
  program.addCommand(cmd);
  return cmd;
}