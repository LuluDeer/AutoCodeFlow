/**
 * Wave 51 — `acf trigger <triggerId> [message]` & `acf trigger flush`
 *
 * Fires an AutoCodeFlow inbound trigger (`POST /api/inbound-triggers/:id/ingest`)
 * with:
 *   - Positional message, JSON payload, or stdin (`-` or piped stdin);
 *   - Optional `--idempotency-key` propagated via `X-ACF-Delivery-Id` & `Idempotency-Key`
 *     (and GitHub/GitLab delivery headers when `--source` is specified);
 *   - Optional HMAC-SHA256 / token signing (`--secret` or `ACF_TRIGGER_SECRET`);
 *   - Durable offline spool queue (`--spool`, `~/.acf/trigger-spool/{inbox,failed}`)
 *     and `acf trigger flush` for NAT/VPN offline resilience.
 *
 * Security invariants:
 *   - Signing secrets are NEVER persisted into spool files; they are resolved from
 *     `--secret` / `ACF_TRIGGER_SECRET` at delivery/flush time only.
 *   - Spool directories are created with 0o700 and spool entries written atomically
 *     (tmp + rename) with 0o600 permissions.
 *   - Every path parameter passes `encodePathParam(...)` (`encodeURIComponent`).
 *   - Error strings stored in spool metadata or printed to terminal are scrubbed via
 *     `redactCredentialText`.
 */
import { Command, InvalidArgumentError } from 'commander';
import axios from 'axios';
import chalk from 'chalk';
import ora from 'ora';
import { createHmac, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { classifyApiError, getClient, normalizeApiBase, unwrap } from '../client.js';
import { encodePathParam, intOption } from '../args.js';
import { getApiKey, getApiUrl, getToken } from '../config.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';
import { readStdin } from './tasks.js';

export const TRIGGER_SOURCES = [
  'hmac_generic',
  'alertmanager',
  'github',
  'gitlab',
] as const;
export type TriggerSource = (typeof TRIGGER_SOURCES)[number];

const IDEMPOTENCY_KEY_MAX = 128;
const DEFAULT_MAX_ATTEMPTS = 5;
const SPOOL_DIR_MODE = 0o700;
const SPOOL_FILE_MODE = 0o600;

export interface TriggerSpoolEntry {
  version: 1;
  id: string;
  triggerId: string;
  idempotencyKey: string;
  source: TriggerSource;
  eventType: string;
  payload: Record<string, unknown>;
  rawBody: string;
  createdAt: string;
  attempts: number;
  lastError?: string | null;
  lastAttemptAt?: string | null;
}

export interface TriggerIngestResponse {
  deliveryId?: string | null;
  status?: string;
  triggerId?: string;
  deduplicated?: boolean;
  coalesced?: boolean;
  sessionId?: string | null;
  [key: string]: unknown;
}

export interface TriggerFlushItemResult {
  spoolId: string;
  file: string;
  triggerId: string;
  idempotencyKey: string;
  outcome: 'delivered' | 'requeued' | 'failed';
  attempts: number;
  error?: string;
  response?: TriggerIngestResponse;
}

export interface TriggerFlushSummary {
  spoolDir: string;
  scanned: number;
  delivered: number;
  requeued: number;
  movedToFailed: number;
  results: TriggerFlushItemResult[];
}

function parseTriggerSource(raw: string): TriggerSource {
  const normalized = raw.trim().toLowerCase();
  if (!(TRIGGER_SOURCES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--source must be one of: ${TRIGGER_SOURCES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as TriggerSource;
}

export function resolveSpoolDir(override?: string): string {
  const explicit = override?.trim();
  if (explicit) return path.resolve(explicit);
  const envDir = process.env['ACF_TRIGGER_SPOOL_DIR']?.trim();
  if (envDir) return path.resolve(envDir);
  return path.join(os.homedir(), '.acf', 'trigger-spool');
}

async function ensureSpoolDirs(spoolDir: string): Promise<{ inbox: string; failed: string }> {
  const inbox = path.join(spoolDir, 'inbox');
  const failed = path.join(spoolDir, 'failed');
  await fs.mkdir(inbox, { recursive: true, mode: SPOOL_DIR_MODE });
  await fs.mkdir(failed, { recursive: true, mode: SPOOL_DIR_MODE });
  return { inbox, failed };
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.${randomUUID().slice(0, 8)}.tmp`);
  const content = JSON.stringify(data, null, 2) + '\n';
  await fs.writeFile(tmpPath, content, { encoding: 'utf-8', mode: SPOOL_FILE_MODE });
  try {
    await fs.chmod(tmpPath, SPOOL_FILE_MODE);
  } catch {
    // Best-effort on platforms that ignore POSIX chmod.
  }
  await fs.rename(tmpPath, filePath);
}

/**
 * Build the event JSON payload from CLI message text / stdin text.
 * Valid JSON objects are sent verbatim; plain strings are wrapped as
 * `{ message, source: 'acf-cli' }`.
 */
export function buildTriggerPayload(rawInput: string | undefined): Record<string, unknown> {
  if (rawInput === undefined) return { source: 'acf-cli' };
  const trimmed = rawInput.trim();
  if (!trimmed) return { source: 'acf-cli' };
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through: treat non-JSON brace text as a literal message string.
    }
  }
  return { message: trimmed, source: 'acf-cli' };
}

export function buildTriggerHeaders(opts: {
  rawBody: string;
  source: TriggerSource;
  eventType: string;
  idempotencyKey?: string;
  secret?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (opts.idempotencyKey) {
    headers['Idempotency-Key'] = opts.idempotencyKey;
    headers['X-ACF-Delivery-Id'] = opts.idempotencyKey;
    if (opts.source === 'github') headers['X-GitHub-Delivery'] = opts.idempotencyKey;
    if (opts.source === 'gitlab') headers['X-Gitlab-Event-Uuid'] = opts.idempotencyKey;
  }

  if (opts.eventType) {
    headers['X-ACF-Event-Type'] = opts.eventType;
    if (opts.source === 'github') headers['X-GitHub-Event'] = opts.eventType;
    if (opts.source === 'gitlab') headers['X-Gitlab-Event'] = opts.eventType;
  }

  const secret = opts.secret?.trim() || process.env['ACF_TRIGGER_SECRET']?.trim() || '';
  if (secret) {
    if (opts.source === 'gitlab') {
      headers['X-Gitlab-Token'] = secret;
    } else {
      const sig = `sha256=${createHmac('sha256', secret).update(Buffer.from(opts.rawBody, 'utf8')).digest('hex')}`;
      if (opts.source === 'github') {
        headers['X-Hub-Signature-256'] = sig;
      } else {
        headers['X-ACF-Signature'] = sig;
      }
    }
  } else {
    const cred = getApiKey() || getToken();
    if (cred) {
      headers['Authorization'] = `Bearer ${cred}`;
    }
  }

  return headers;
}

/**
 * Determine whether a failed trigger HTTP call is transient (network / timeout /
 * 429 / 5xx) and therefore eligible for offline spooling / retry.
 */
export function isTransientTriggerError(err: unknown): boolean {
  if (classifyApiError(err) === 'network') return true;
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    if (status === undefined) return true;
    return status === 429 || status >= 500;
  }
  const maybeStatus =
    err && typeof err === 'object'
      ? (err as { response?: { status?: number }; status?: number }).response?.status ??
        (err as { status?: number }).status
      : undefined;
  if (typeof maybeStatus === 'number') {
    return maybeStatus === 429 || maybeStatus >= 500;
  }
  return false;
}

/**
 * Determine whether a failed trigger HTTP call is an authentication error (401).
 * Unrecoverable 401s must NEVER poison the spool by moving inbox entries to failed/.
 */
export function isAuthTriggerError(err: unknown): boolean {
  if (classifyApiError(err) === 'auth') return true;
  if (axios.isAxiosError(err)) return err.response?.status === 401;
  const maybeStatus =
    err && typeof err === 'object'
      ? (err as { response?: { status?: number }; status?: number }).response?.status ??
        (err as { status?: number }).status
      : undefined;
  return maybeStatus === 401;
}

async function sendTriggerHttp(entry: {
  triggerId: string;
  rawBody: string;
  source: TriggerSource;
  eventType: string;
  idempotencyKey?: string;
  secret?: string;
}): Promise<TriggerIngestResponse> {
  const encodedId = encodePathParam(entry.triggerId, 'triggerId');
  const effectiveSecret = entry.secret?.trim() || process.env['ACF_TRIGGER_SECRET']?.trim() || '';
  const headers = buildTriggerHeaders({
    rawBody: entry.rawBody,
    source: entry.source,
    eventType: entry.eventType,
    idempotencyKey: entry.idempotencyKey,
    secret: effectiveSecret || undefined,
  });

  if (!effectiveSecret) {
    // Bearer-JWT / API-key mode: route through getClient() so 401 triggers
    // single-flight JWT refresh while preserving exact rawBody bytes.
    const clientHeaders = { ...headers };
    delete clientHeaders['Authorization'];
    const res = await getClient().post<unknown>(
      `/inbound-triggers/${encodedId}/ingest`,
      entry.rawBody,
      {
        headers: clientHeaders,
        timeout: 30_000,
        transformRequest: [(data: unknown) => data],
      },
    );
    return unwrap<TriggerIngestResponse>(res.data);
  }

  const url = `${normalizeApiBase(getApiUrl())}/inbound-triggers/${encodedId}/ingest`;
  const res = await axios.post<unknown>(url, entry.rawBody, {
    headers,
    timeout: 30_000,
    // Keep rawBody as exact string bytes so HMAC signatures match req.rawBody byte-for-byte.
    transformRequest: [(data: unknown) => data],
  });
  return unwrap<TriggerIngestResponse>(res.data);
}

export async function enqueueSpoolEntry(
  spoolDir: string,
  entry: TriggerSpoolEntry,
): Promise<string> {
  const { inbox } = await ensureSpoolDirs(spoolDir);
  const stamp = new Date(entry.createdAt)
    .toISOString()
    .replace(/[:.]/g, '-');
  const safeId = entry.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || randomUUID().slice(0, 8);
  const filePath = path.join(inbox, `${stamp}-${safeId}.json`);
  await atomicWriteJson(filePath, entry);
  return filePath;
}

export async function flushTriggerSpool(opts: {
  spoolDir: string;
  retryFailed?: boolean;
  limit?: number;
  maxAttempts?: number;
  secret?: string;
}): Promise<TriggerFlushSummary> {
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const { inbox, failed } = await ensureSpoolDirs(opts.spoolDir);

  interface QueueFile {
    bucket: 'inbox' | 'failed';
    name: string;
    fullPath: string;
  }

  const collect = async (dir: string, bucket: 'inbox' | 'failed'): Promise<QueueFile[]> => {
    const names = await fs.readdir(dir);
    return names
      .filter((n) => n.endsWith('.json') && !n.startsWith('.'))
      .sort()
      .map((name) => ({ bucket, name, fullPath: path.join(dir, name) }));
  };

  let queue = await collect(inbox, 'inbox');
  if (opts.retryFailed) {
    queue = queue.concat(await collect(failed, 'failed'));
  }
  if (opts.limit !== undefined) {
    queue = queue.slice(0, opts.limit);
  }

  const summary: TriggerFlushSummary = {
    spoolDir: opts.spoolDir,
    scanned: queue.length,
    delivered: 0,
    requeued: 0,
    movedToFailed: 0,
    results: [],
  };

  for (const item of queue) {
    let parsed: TriggerSpoolEntry;
    try {
      const rawText = await fs.readFile(item.fullPath, 'utf-8');
      const obj = JSON.parse(rawText) as Partial<TriggerSpoolEntry>;
      if (
        !obj ||
        typeof obj !== 'object' ||
        typeof obj.triggerId !== 'string' ||
        !obj.triggerId.trim() ||
        typeof obj.rawBody !== 'string'
      ) {
        throw new Error('Malformed trigger spool entry');
      }
      parsed = {
        version: 1,
        id: typeof obj.id === 'string' && obj.id ? obj.id : item.name.replace(/\.json$/, ''),
        triggerId: obj.triggerId,
        idempotencyKey:
          typeof obj.idempotencyKey === 'string' && obj.idempotencyKey
            ? obj.idempotencyKey
            : randomUUID(),
        source:
          typeof obj.source === 'string' &&
          (TRIGGER_SOURCES as readonly string[]).includes(obj.source)
            ? (obj.source as TriggerSource)
            : 'hmac_generic',
        eventType:
          typeof obj.eventType === 'string' && obj.eventType ? obj.eventType : 'cli.trigger',
        payload:
          obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)
            ? (obj.payload as Record<string, unknown>)
            : {},
        rawBody: obj.rawBody,
        createdAt:
          typeof obj.createdAt === 'string' && obj.createdAt
            ? obj.createdAt
            : new Date().toISOString(),
        attempts: item.bucket === 'failed' ? 0 : typeof obj.attempts === 'number' ? obj.attempts : 0,
        lastError: obj.lastError ?? null,
        lastAttemptAt: obj.lastAttemptAt ?? null,
      };
    } catch (parseErr: unknown) {
      const errMsg = redactCredentialText(
        parseErr instanceof Error ? parseErr.message : String(parseErr),
      );
      if (item.bucket === 'inbox') {
        const target = path.join(failed, item.name);
        await fs.rename(item.fullPath, target);
      }
      summary.movedToFailed += 1;
      summary.results.push({
        spoolId: item.name.replace(/\.json$/, ''),
        file: item.name,
        triggerId: 'unknown',
        idempotencyKey: '',
        outcome: 'failed',
        attempts: 1,
        error: errMsg,
      });
      continue;
    }

    const nextAttempts = parsed.attempts + 1;
    const nowIso = new Date().toISOString();
    try {
      const response = await sendTriggerHttp({
        triggerId: parsed.triggerId,
        rawBody: parsed.rawBody,
        source: parsed.source,
        eventType: parsed.eventType,
        idempotencyKey: parsed.idempotencyKey,
        secret: opts.secret,
      });
      await fs.unlink(item.fullPath);
      summary.delivered += 1;
      summary.results.push({
        spoolId: parsed.id,
        file: item.name,
        triggerId: parsed.triggerId,
        idempotencyKey: parsed.idempotencyKey,
        outcome: 'delivered',
        attempts: nextAttempts,
        response,
      });
    } catch (err: unknown) {
      if (isAuthTriggerError(err)) {
        // Unrecoverable 401 (after client refresh already failed or was skipped):
        // abort flush immediately leaving this and all remaining inbox/ entries
        // intact (NEVER poison failed/). Caller maps 401 -> EXIT_CODES.AUTH (3).
        throw err;
      }
      const errMsg = redactCredentialText(err instanceof Error ? err.message : String(err));
      const transient = isTransientTriggerError(err);
      const updated: TriggerSpoolEntry = {
        ...parsed,
        attempts: nextAttempts,
        lastError: errMsg,
        lastAttemptAt: nowIso,
      };

      if (!transient || nextAttempts >= maxAttempts) {
        const failedPath = path.join(failed, item.name);
        await atomicWriteJson(failedPath, updated);
        if (item.fullPath !== failedPath) {
          await fs.unlink(item.fullPath).catch(() => {});
        }
        summary.movedToFailed += 1;
        summary.results.push({
          spoolId: parsed.id,
          file: item.name,
          triggerId: parsed.triggerId,
          idempotencyKey: parsed.idempotencyKey,
          outcome: 'failed',
          attempts: nextAttempts,
          error: errMsg,
        });
      } else {
        const inboxPath = path.join(inbox, item.name);
        await atomicWriteJson(inboxPath, updated);
        if (item.fullPath !== inboxPath) {
          await fs.unlink(item.fullPath).catch(() => {});
        }
        summary.requeued += 1;
        summary.results.push({
          spoolId: parsed.id,
          file: item.name,
          triggerId: parsed.triggerId,
          idempotencyKey: parsed.idempotencyKey,
          outcome: 'requeued',
          attempts: nextAttempts,
          error: errMsg,
        });
      }
    }
  }

  return summary;
}

function validateIdempotencyKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) {
    emitUsageError('--idempotency-key cannot be blank');
  }
  if (trimmed.length > IDEMPOTENCY_KEY_MAX) {
    emitUsageError(
      `--idempotency-key exceeds maximum length of ${IDEMPOTENCY_KEY_MAX} characters`,
    );
  }
  return trimmed;
}

export function triggerCommand(): Command {
  const cmd = new Command('trigger')
    .enablePositionalOptions()
    .description(
      'Fire an inbound trigger (supports "-" stdin payload, --idempotency-key, and offline --spool queue)',
    )
    .argument('[triggerId]', 'Inbound trigger ID (or run "acf trigger flush" to drain local spool)')
    .argument('[message]', 'Message text, JSON object payload, or "-" to read from stdin')
    .option('--idempotency-key <key>', 'Delivery deduplication key (X-ACF-Delivery-Id / Idempotency-Key, max 128 chars)')
    .option(
      '--source <type>',
      `Inbound trigger adapter format: ${TRIGGER_SOURCES.join(' | ')} (default: hmac_generic)`,
      parseTriggerSource,
      'hmac_generic',
    )
    .option('--event-type <type>', 'Event type header (default: cli.trigger)', 'cli.trigger')
    .option('--secret <secret>', 'Signing secret (prefer ACF_TRIGGER_SECRET env var; never written to spool)')
    .option('--spool', 'Durably queue to ~/.acf/trigger-spool/inbox if network/VPN/5xx delivery fails')
    .option('--queue-only', 'Write directly to ~/.acf/trigger-spool/inbox without attempting immediate delivery')
    .option('--spool-dir <dir>', 'Override local spool directory (default: ~/.acf/trigger-spool or ACF_TRIGGER_SPOOL_DIR)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (
        triggerId: string | undefined,
        message: string | undefined,
        opts: {
          idempotencyKey?: string;
          source: TriggerSource;
          eventType: string;
          secret?: string;
          spool?: boolean;
          queueOnly?: boolean;
          spoolDir?: string;
          json?: boolean;
        },
      ) => {
        if (!triggerId || !triggerId.trim()) {
          emitUsageError(
            'triggerId is required — usage: acf trigger <triggerId> [message] (or "acf trigger flush")',
          );
        }
        // Validate path parameter immediately (rejects blank / "." / "..").
        encodePathParam(triggerId, 'triggerId');

        const explicitKey = validateIdempotencyKey(opts.idempotencyKey);
        const useSpool = Boolean(opts.spool || opts.queueOnly);
        const idempotencyKey = explicitKey ?? (useSpool ? randomUUID() : undefined);

        let rawInput = message;
        if (message === '-' || (message === undefined && process.stdin.isTTY !== true)) {
          try {
            rawInput = await readStdin();
          } catch (e: unknown) {
            if (e instanceof UsageError) emitUsageError(e.message);
            throw e;
          }
        }

        const payload = buildTriggerPayload(rawInput);
        const rawBody = JSON.stringify(payload);
        const spoolDir = resolveSpoolDir(opts.spoolDir);

        if (opts.queueOnly) {
          const entry: TriggerSpoolEntry = {
            version: 1,
            id: randomUUID(),
            triggerId: triggerId.trim(),
            idempotencyKey: idempotencyKey ?? randomUUID(),
            source: opts.source,
            eventType: opts.eventType,
            payload,
            rawBody,
            createdAt: new Date().toISOString(),
            attempts: 0,
          };
          const filePath = await enqueueSpoolEntry(spoolDir, entry);
          if (opts.json) {
            console.log(
              JSON.stringify({
                ok: true,
                spooled: true,
                spoolId: entry.id,
                spoolFile: filePath,
                triggerId: entry.triggerId,
                idempotencyKey: entry.idempotencyKey,
              }),
            );
            return;
          }
          console.log(chalk.yellow(`✔ Trigger queued locally in offline spool (${entry.id})`));
          console.log(chalk.gray(`  Trigger : ${entry.triggerId}`));
          console.log(chalk.gray(`  Key     : ${entry.idempotencyKey}`));
          console.log(chalk.gray(`  File    : ${filePath}`));
          console.log(chalk.cyan('  Next    : acf trigger flush   # drain when connectivity returns'));
          return;
        }

        const spinner = ora(`Firing inbound trigger ${triggerId}…`).start();
        try {
          const res = await sendTriggerHttp({
            triggerId: triggerId.trim(),
            rawBody,
            source: opts.source,
            eventType: opts.eventType,
            idempotencyKey,
            secret: opts.secret,
          });
          if (opts.json) {
            spinner.stop();
            console.log(JSON.stringify(res));
            return;
          }
          spinner.succeed(`Trigger ${triggerId} accepted`);
          if (res?.status) console.log(chalk.gray(`  Status      : ${res.status}`));
          if (res?.deliveryId ?? idempotencyKey) {
            console.log(chalk.gray(`  Delivery ID : ${res?.deliveryId ?? idempotencyKey}`));
          }
          if (res?.sessionId) {
            console.log(chalk.gray(`  Session ID  : ${res.sessionId}`));
          }
          if (res?.deduplicated) {
            console.log(chalk.yellow('  Note        : deduplicated (already received)'));
          }
        } catch (e: unknown) {
          if (useSpool && isTransientTriggerError(e)) {
            const errMsg = redactCredentialText(e instanceof Error ? e.message : String(e));
            const entry: TriggerSpoolEntry = {
              version: 1,
              id: randomUUID(),
              triggerId: triggerId.trim(),
              idempotencyKey: idempotencyKey ?? randomUUID(),
              source: opts.source,
              eventType: opts.eventType,
              payload,
              rawBody,
              createdAt: new Date().toISOString(),
              attempts: 1,
              lastError: errMsg,
              lastAttemptAt: new Date().toISOString(),
            };
            const filePath = await enqueueSpoolEntry(spoolDir, entry);
            if (opts.json) {
              spinner.stop();
              console.log(
                JSON.stringify({
                  ok: true,
                  spooled: true,
                  spoolId: entry.id,
                  spoolFile: filePath,
                  triggerId: entry.triggerId,
                  idempotencyKey: entry.idempotencyKey,
                  error: errMsg,
                }),
              );
              return;
            }
            spinner.warn(`Delivery unavailable — spooled locally (${entry.id})`);
            console.log(chalk.gray(`  Reason  : ${errMsg}`));
            console.log(chalk.gray(`  Key     : ${entry.idempotencyKey}`));
            console.log(chalk.gray(`  File    : ${filePath}`));
            console.log(chalk.cyan('  Next    : acf trigger flush   # drain when connectivity returns'));
            return;
          }
          emitError('Failed to fire inbound trigger', e, { spinner, json: opts.json });
        }
      },
    );

  // acf trigger flush
  cmd
    .command('flush')
    .description('Drain locally spooled trigger deliveries from ~/.acf/trigger-spool/inbox')
    .option('--spool-dir <dir>', 'Override local spool directory (default: ~/.acf/trigger-spool or ACF_TRIGGER_SPOOL_DIR)')
    .option('--retry-failed', 'Also retry entries previously moved to failed/')
    .option('--limit <n>', 'Max queued entries to process in this run (1..1000)', intOption('--limit', 1, 1000))
    .option(
      '--max-attempts <n>',
      `Move entry to failed/ after this many failed attempts (1..50, default ${DEFAULT_MAX_ATTEMPTS})`,
      intOption('--max-attempts', 1, 50),
      DEFAULT_MAX_ATTEMPTS,
    )
    .option('--secret <secret>', 'Signing secret for flushed deliveries (prefer ACF_TRIGGER_SECRET env var)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        spoolDir?: string;
        retryFailed?: boolean;
        limit?: number;
        maxAttempts: number;
        secret?: string;
        json?: boolean;
      }) => {
        const parentOpts = cmd.opts<{
          spoolDir?: string;
          secret?: string;
          json?: boolean;
        }>();
        const effectiveJson = Boolean(opts.json || parentOpts.json);
        const spoolDir = resolveSpoolDir(opts.spoolDir ?? parentOpts.spoolDir);
        const effectiveSecret = opts.secret ?? parentOpts.secret;
        const spinner = ora(`Flushing trigger spool (${spoolDir})…`).start();
        try {
          const summary = await flushTriggerSpool({
            spoolDir,
            retryFailed: opts.retryFailed,
            limit: opts.limit,
            maxAttempts: opts.maxAttempts,
            secret: effectiveSecret,
          });
          const hasUnsent = summary.requeued > 0 || summary.movedToFailed > 0;
          if (effectiveJson) {
            spinner.stop();
            console.log(JSON.stringify(summary));
            if (hasUnsent) process.exitCode = 1;
            return;
          }

          if (summary.scanned === 0) {
            spinner.succeed('Trigger spool is empty (nothing to flush)');
            return;
          }
          if (!hasUnsent) {
            spinner.succeed(
              `Flushed ${summary.delivered}/${summary.scanned} queued trigger(s)`,
            );
          } else {
            spinner.warn(
              `Flush completed with pending/failed entries (${summary.delivered} delivered, ${summary.requeued} requeued, ${summary.movedToFailed} failed)`,
            );
            process.exitCode = 1;
          }
          for (const item of summary.results) {
            const badge =
              item.outcome === 'delivered'
                ? chalk.green('delivered')
                : item.outcome === 'requeued'
                  ? chalk.yellow('requeued')
                  : chalk.red('failed');
            console.log(
              `  ${badge}  ${item.triggerId}  key=${item.idempotencyKey || '-'}  attempts=${item.attempts}` +
                (item.error ? chalk.gray(`  (${item.error})`) : ''),
            );
          }
        } catch (e: unknown) {
          emitError('Failed to flush trigger spool', e, { spinner, json: effectiveJson });
        }
      },
    );

  return cmd;
}
