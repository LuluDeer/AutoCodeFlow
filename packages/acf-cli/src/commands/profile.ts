// ALLOW: Wave 44–58 功能与测试集中本文件（profileCommand@L303 函数体 384 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * `acf profile <list|add|use|show|remove>` — Named multi-environment profile manager.
 *
 * Profiles are stored in `~/.config/autocodeflow/profiles.json` (mode 0600,
 * overridable via `ACF_CONFIG_DIR` for tests and air-gapped CI).
 *
 * Security posture:
 * - Raw tokens and API keys are NEVER persisted to `profiles.json` — only a
 *   redacted `maskedTokenHint` (e.g. `acf_****9a2f`) is stored.
 * - URL userinfo (`https://user:pass@host`) is redacted before persistence and display.
 * - `list` and `show` re-apply masking on read so even a manually edited file
 *   cannot leak raw credentials to stdout.
 */
import { Command, InvalidArgumentError } from 'commander';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Table from 'cli-table3';
import chalk from 'chalk';
import { getApiKey, getApiUrl, getToken, setApiUrl } from '../config.js';
import { resetClient } from '../client.js';
import { redactCredentialText, redactUrlUserInfo } from '../redact.js';
import { emitErrorJson, emitUsageError, EXIT_CODES, UsageError } from '../ui.js';

export const PROFILE_AUTH_MODES = ['jwt', 'api-key', 'none'] as const;
export type ProfileAuthMode = (typeof PROFILE_AUTH_MODES)[number];

export interface AcfProfile {
  name: string;
  baseUrl: string;
  authMode: ProfileAuthMode;
  maskedTokenHint?: string;
  defaultProjectId?: string;
  updatedAt: string;
}

export interface ProfilesStoreFile {
  version: 1;
  activeProfile: string | null;
  profiles: Record<string, AcfProfile>;
}

const PROFILES_FILE_MODE = 0o600;
const PROFILES_DIR_MODE = 0o700;
const PROFILE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const ALREADY_MASKED_RE = /^(?:acf_|jwt_)?\*{4}[A-Za-z0-9._-]{0,4}$/;

/**
 * Resolve the path to `profiles.json`.
 * Reads `process.env.ACF_CONFIG_DIR` dynamically so tests and CI overrides work
 * without reloading modules.
 */
export function getProfilesFilePath(): string {
  const overrideDir = process.env.ACF_CONFIG_DIR?.trim();
  if (overrideDir) {
    return path.join(overrideDir, 'profiles.json');
  }
  return path.join(os.homedir(), '.config', 'autocodeflow', 'profiles.json');
}

/**
 * Validate a profile name (e.g. `dev`, `staging`, `prod`, `us-east.prod`).
 */
export function validateProfileName(raw: string): string {
  const name = String(raw ?? '').trim();
  if (!name) {
    throw new UsageError('Profile name cannot be blank');
  }
  if (!PROFILE_NAME_RE.test(name)) {
    throw new UsageError(
      `Invalid profile name "${name}". Use 1–64 chars matching [a-zA-Z0-9._-] starting with an alphanumeric character.`,
    );
  }
  return name;
}

/**
 * Validate and normalize an HTTP(S) base URL, stripping trailing slashes and
 * redacting any embedded `user:pass@` userinfo.
 */
export function normalizeProfileUrl(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    throw new UsageError('Profile --url cannot be blank');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UsageError(`Invalid profile URL "${redactCredentialText(trimmed)}". Expected http:// or https:// URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UsageError(`Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`);
  }
  const normalized = trimmed.replace(/\/+$/, '');
  return redactUrlUserInfo(normalized);
}

/**
 * Convert any raw token / API key (or existing hint) into a strictly masked hint.
 * - `acf_<body >= 8 chars>` -> `acf_****<last4>`
 * - short `acf_*`           -> `acf_****`
 * - JWT (`eyJ...`)          -> `jwt_****<last4>` (never retains header/payload)
 * - other raw secrets       -> `****<last4>` (or `****` if short)
 * - already masked          -> preserved as-is
 */
export function maskTokenHint(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (ALREADY_MASKED_RE.test(trimmed)) return trimmed;

  if (trimmed.startsWith('acf_')) {
    const body = trimmed.slice(4);
    const tail = body.length >= 8 ? body.slice(-4) : '';
    return `acf_****${tail}`;
  }
  if (trimmed.startsWith('eyJ') && trimmed.includes('.')) {
    const tail = trimmed.length >= 12 ? trimmed.slice(-4) : '';
    return `jwt_****${tail}`;
  }
  const tail = trimmed.length >= 10 ? trimmed.slice(-4) : '';
  return `****${tail}`;
}

function parseAuthMode(raw: string): ProfileAuthMode {
  const normalized = raw.trim().toLowerCase();
  if (!(PROFILE_AUTH_MODES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--auth-mode must be one of: ${PROFILE_AUTH_MODES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as ProfileAuthMode;
}

function sanitizeProfile(profile: AcfProfile): AcfProfile {
  const out: AcfProfile = {
    name: profile.name,
    baseUrl: redactUrlUserInfo(String(profile.baseUrl ?? '')),
    authMode: (PROFILE_AUTH_MODES as readonly string[]).includes(profile.authMode)
      ? profile.authMode
      : 'jwt',
    updatedAt: profile.updatedAt || new Date().toISOString(),
  };
  if (profile.maskedTokenHint) {
    const masked = maskTokenHint(profile.maskedTokenHint);
    if (masked) out.maskedTokenHint = masked;
  }
  if (profile.defaultProjectId?.trim()) {
    out.defaultProjectId = profile.defaultProjectId.trim();
  }
  return out;
}

function emptyStore(): ProfilesStoreFile {
  return {
    version: 1,
    activeProfile: null,
    profiles: {},
  };
}

function hardenFileMode(filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    if ((fs.statSync(filePath).mode & 0o777) !== PROFILES_FILE_MODE) {
      fs.chmodSync(filePath, PROFILES_FILE_MODE);
    }
  } catch {
    // Best-effort on platforms where POSIX chmod is unsupported (e.g. Windows ACLs).
  }
}

/**
 * Load the profiles store from disk.
 * Repairs overly permissive file modes (to 0600) and sanitizes every profile record.
 */
export function loadProfilesStore(): ProfilesStoreFile {
  const filePath = getProfilesFilePath();
  if (!fs.existsSync(filePath)) {
    return emptyStore();
  }
  hardenFileMode(filePath);

  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to read profiles store at ${filePath}: ${msg}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const backup = `${filePath}.corrupt.${Date.now()}`;
    try {
      fs.writeFileSync(backup, rawText, { mode: PROFILES_FILE_MODE });
      hardenFileMode(backup);
    } catch {
      // Ignore backup write failures; still report on stderr.
    }
    process.stderr.write(
      chalk.yellow(
        `⚠ Profiles file ${filePath} contained invalid JSON (backed up to ${backup}); starting with empty profiles.\n`,
      ),
    );
    return emptyStore();
  }

  if (!parsed || typeof parsed !== 'object') {
    return emptyStore();
  }

  const obj = parsed as Partial<ProfilesStoreFile>;
  const rawProfiles = obj.profiles && typeof obj.profiles === 'object' ? obj.profiles : {};
  const sanitizedProfiles: Record<string, AcfProfile> = {};

  for (const [key, value] of Object.entries(rawProfiles)) {
    if (!value || typeof value !== 'object') continue;
    const candidate = value as Partial<AcfProfile>;
    const name = typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name.trim() : key;
    if (!PROFILE_NAME_RE.test(name)) continue;
    if (typeof candidate.baseUrl !== 'string' || !candidate.baseUrl.trim()) continue;
    sanitizedProfiles[name] = sanitizeProfile({
      name,
      baseUrl: candidate.baseUrl,
      authMode: (candidate.authMode as ProfileAuthMode) ?? 'jwt',
      maskedTokenHint: typeof candidate.maskedTokenHint === 'string' ? candidate.maskedTokenHint : undefined,
      defaultProjectId: typeof candidate.defaultProjectId === 'string' ? candidate.defaultProjectId : undefined,
      updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date().toISOString(),
    });
  }

  const active =
    typeof obj.activeProfile === 'string' && sanitizedProfiles[obj.activeProfile]
      ? obj.activeProfile
      : null;

  return {
    version: 1,
    activeProfile: active,
    profiles: sanitizedProfiles,
  };
}

/**
 * Persist the profiles store atomically with mode 0600 (owner read/write only).
 */
export function saveProfilesStore(store: ProfilesStoreFile): string {
  const filePath = getProfilesFilePath();
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: PROFILES_DIR_MODE });

  const cleanProfiles: Record<string, AcfProfile> = {};
  for (const key of Object.keys(store.profiles).sort()) {
    cleanProfiles[key] = sanitizeProfile(store.profiles[key]);
  }
  const payload: ProfilesStoreFile = {
    version: 1,
    activeProfile: store.activeProfile && cleanProfiles[store.activeProfile] ? store.activeProfile : null,
    profiles: cleanProfiles,
  };

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', {
    encoding: 'utf8',
    mode: PROFILES_FILE_MODE,
  });
  hardenFileMode(tmpPath);
  fs.renameSync(tmpPath, filePath);
  hardenFileMode(filePath);
  return filePath;
}

/**
 * Look up a single named profile (read-only helper for `--profile` / `ACF_PROFILE`).
 */
export function loadProfileByName(name: string): AcfProfile | null {
  const store = loadProfilesStore();
  return store.profiles[name] ?? null;
}

function emitProfileError(
  scope: string,
  code: string,
  message: string,
  opts: { json?: boolean; exitCode?: number } = {},
): void {
  const exitCode = opts.exitCode ?? EXIT_CODES.GENERIC;
  if (opts.json) {
    emitErrorJson(
      scope,
      Object.assign(new Error(message), { errorCode: code }),
      { exitCode },
    );
  } else {
    process.stderr.write(chalk.red(`Error: ${message}\n`));
  }
  process.exitCode = exitCode;
}

export function profileCommand(): Command {
  const cmd = new Command('profile').description(
    'Manage named multi-environment CLI profiles (dev, staging, prod)',
  );

  // ── acf profile list ───────────────────────────────────────────────────────
  cmd
    .command('list')
    .description('List configured profiles (tokens are always masked)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action((opts: { json?: boolean }) => {
      const store = loadProfilesStore();
      const filePath = getProfilesFilePath();
      const names = Object.keys(store.profiles).sort();
      const items = names.map((name) => ({
        ...sanitizeProfile(store.profiles[name]),
        active: store.activeProfile === name,
      }));

      if (opts.json) {
        process.stdout.write(
          JSON.stringify({
            activeProfile: store.activeProfile,
            profiles: items,
            configFile: filePath,
          }) + '\n',
        );
        return;
      }

      if (items.length === 0) {
        console.log(
          chalk.gray(
            'No profiles configured yet. Add one with: acf profile add <name> --url <baseUrl>',
          ),
        );
        return;
      }

      const table = new Table({
        head: ['', 'Name', 'Base URL', 'Auth Mode', 'Token Hint', 'Project', 'Updated'],
        style: { head: ['cyan'] },
      });
      for (const p of items) {
        table.push([
          p.active ? chalk.green('*') : '',
          p.active ? chalk.bold(p.name) : p.name,
          p.baseUrl,
          p.authMode,
          p.maskedTokenHint ?? chalk.gray('-'),
          p.defaultProjectId ?? chalk.gray('-'),
          p.updatedAt,
        ]);
      }
      console.log(table.toString());
    });

  // ── acf profile add <name> ─────────────────────────────────────────────────
  cmd
    .command('add <name>')
    .description('Add or update a named environment profile')
    .option('-u, --url <baseUrl>', 'Control-plane API base URL (e.g. https://staging.acf.example.com)')
    .option('--auth-mode <mode>', 'Authentication mode: jwt | api-key | none', parseAuthMode)
    .option('--token-hint <hint>', 'Token or API key hint (stored strictly masked, never plaintext)')
    .option('--api-key <key>', 'API key used only to derive a masked hint (never stored raw)')
    .option('--token <token>', 'Auth token used only to derive a masked hint (never stored raw)')
    .option('--project <projectId>', 'Default project ID for this profile')
    .option('--from-current', 'Snapshot the current CLI API URL and masked credential hint')
    .option('--use', 'Immediately activate this profile after saving')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      (
        rawName: string,
        opts: {
          url?: string;
          authMode?: ProfileAuthMode;
          tokenHint?: string;
          apiKey?: string;
          token?: string;
          project?: string;
          fromCurrent?: boolean;
          use?: boolean;
          json?: boolean;
        },
        actionCmd: Command,
      ) => {
        let name: string;
        try {
          name = validateProfileName(rawName);
        } catch (e: unknown) {
          emitUsageError(e instanceof Error ? e.message : String(e));
        }

        const rawUrl = opts.url ?? (opts.fromCurrent ? getApiUrl() : '');
        if (!rawUrl) {
          emitUsageError(
            'Provide --url <baseUrl> (or pass --from-current to snapshot the current CLI configuration).',
          );
        }

        let baseUrl: string;
        try {
          baseUrl = normalizeProfileUrl(rawUrl);
        } catch (e: unknown) {
          emitUsageError(e instanceof Error ? e.message : String(e));
        }

        // Root `program` also declares global `--api-key` and `--token`; read via
        // `optsWithGlobals()` so `acf profile add <name> --api-key <key>` works
        // identically through the full root CLI and standalone command tests.
        const globalOpts = actionCmd.optsWithGlobals() as {
          apiKey?: string;
          token?: string;
        };
        const effectiveApiKey = opts.apiKey ?? globalOpts.apiKey;
        const effectiveToken = opts.token ?? globalOpts.token;

        if (effectiveApiKey || effectiveToken) {
          process.stderr.write(
            chalk.yellow(
              '⚠ Raw credentials passed on the command line are NEVER saved to profiles.json (only a masked hint is stored). Prefer `acf login` or ACF_API_KEY/ACF_TOKEN env vars.\n',
            ),
          );
        }

        const rawHintSource =
          opts.tokenHint ??
          effectiveApiKey ??
          effectiveToken ??
          (opts.fromCurrent ? getApiKey() || getToken() : '');

        let authMode: ProfileAuthMode;
        if (opts.authMode) {
          authMode = opts.authMode;
        } else if (effectiveApiKey || (opts.fromCurrent && getApiKey())) {
          authMode = 'api-key';
        } else if (effectiveToken || (opts.fromCurrent && getToken())) {
          authMode = 'jwt';
        } else if (rawHintSource.trim().startsWith('acf_')) {
          authMode = 'api-key';
        } else {
          authMode = 'jwt';
        }

        const store = loadProfilesStore();
        const existed = Boolean(store.profiles[name]);
        const maskedTokenHint = rawHintSource ? maskTokenHint(rawHintSource) : undefined;
        const profile: AcfProfile = sanitizeProfile({
          name,
          baseUrl,
          authMode,
          ...(maskedTokenHint ? { maskedTokenHint } : {}),
          ...(opts.project?.trim() ? { defaultProjectId: opts.project.trim() } : {}),
          updatedAt: new Date().toISOString(),
        });

        store.profiles[name] = profile;
        let activated = store.activeProfile === name;
        if (opts.use) {
          store.activeProfile = name;
          activated = true;
          const originChanged = setApiUrl(profile.baseUrl);
          resetClient();
          if (originChanged) {
            process.stderr.write(
              chalk.yellow(
                '⚠ API origin changed — cached JWT credentials from the previous origin were cleared. Run `acf login` (or set ACF_API_KEY/ACF_TOKEN) to authenticate against the new environment.\n',
              ),
            );
          }
        }
        const configFile = saveProfilesStore(store);

        const action = existed ? 'updated' : 'created';
        if (opts.json) {
          process.stdout.write(
            JSON.stringify({
              ok: true,
              action,
              active: activated,
              profile,
              configFile,
            }) + '\n',
          );
          return;
        }

        console.log(
          chalk.green(
            `✔ Profile "${profile.name}" ${action} (${profile.baseUrl}, auth: ${profile.authMode})` +
              (activated ? ' [active]' : ''),
          ),
        );
      },
    );

  // ── acf profile use <name> ─────────────────────────────────────────────────
  cmd
    .command('use <name>')
    .description('Switch the active profile and update the CLI API URL')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action((rawName: string, opts: { json?: boolean }) => {
      let name: string;
      try {
        name = validateProfileName(rawName);
      } catch (e: unknown) {
        emitUsageError(e instanceof Error ? e.message : String(e));
      }

      const store = loadProfilesStore();
      const target = store.profiles[name];
      if (!target) {
        const available = Object.keys(store.profiles).sort();
        const hint =
          available.length > 0
            ? `Available profiles: ${available.join(', ')}.`
            : 'No profiles configured yet. Add one with `acf profile add <name> --url <baseUrl>`.';
        emitProfileError(
          'Profile not found',
          'CLI_PROFILE_NOT_FOUND',
          `Profile "${name}" not found. ${hint}`,
          { json: opts.json, exitCode: EXIT_CODES.GENERIC },
        );
        return;
      }

      const clean = sanitizeProfile(target);
      store.activeProfile = clean.name;
      const configFile = saveProfilesStore(store);

      // Sync the main CLI config store so subsequent commands target the new profile immediately.
      const originChanged = setApiUrl(clean.baseUrl);
      resetClient();

      if (originChanged) {
        process.stderr.write(
          chalk.yellow(
            '⚠ API origin changed — cached JWT credentials from the previous origin were cleared. Run `acf login` (or set ACF_API_KEY/ACF_TOKEN) to authenticate against the new environment.\n',
          ),
        );
      }

      if (process.env.ACF_API_URL) {
        process.stderr.write(
          chalk.yellow(
            '⚠ ACF_API_URL is set in the environment and will take precedence over the active profile URL until unset.\n',
          ),
        );
      }

      if (opts.json) {
        process.stdout.write(
          JSON.stringify({
            ok: true,
            activeProfile: clean.name,
            profile: clean,
            configFile,
          }) + '\n',
        );
        return;
      }

      console.log(
        chalk.green(`✔ Switched active profile to "${clean.name}" (${clean.baseUrl})`),
      );
    });

  // ── acf profile show [name] ────────────────────────────────────────────────
  cmd
    .command('show [name]')
    .description('Show details for a profile (defaults to active profile; tokens are always masked)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action((rawName: string | undefined, opts: { json?: boolean }) => {
      const store = loadProfilesStore();
      const filePath = getProfilesFilePath();

      let targetName: string | null = null;
      if (rawName !== undefined) {
        try {
          targetName = validateProfileName(rawName);
        } catch (e: unknown) {
          emitUsageError(e instanceof Error ? e.message : String(e));
        }
      } else {
        targetName = store.activeProfile;
      }

      if (!targetName) {
        emitProfileError(
          'No active profile',
          'CLI_NO_ACTIVE_PROFILE',
          'No active profile is set. Run `acf profile use <name>` or pass a profile name: `acf profile show <name>`.',
          { json: opts.json, exitCode: EXIT_CODES.GENERIC },
        );
        return;
      }

      const raw = store.profiles[targetName];
      if (!raw) {
        emitProfileError(
          'Profile not found',
          'CLI_PROFILE_NOT_FOUND',
          `Profile "${targetName}" not found.`,
          { json: opts.json, exitCode: EXIT_CODES.GENERIC },
        );
        return;
      }

      const profile = sanitizeProfile(raw);
      const active = store.activeProfile === profile.name;

      if (opts.json) {
        process.stdout.write(
          JSON.stringify({
            active,
            profile,
            configFile: filePath,
          }) + '\n',
        );
        return;
      }

      console.log(`Name            : ${profile.name}${active ? chalk.green(' (active)') : ''}`);
      console.log(`Base URL        : ${profile.baseUrl}`);
      console.log(`Auth Mode       : ${profile.authMode}`);
      console.log(`Token Hint      : ${profile.maskedTokenHint ?? '[none]'}`);
      console.log(`Default Project : ${profile.defaultProjectId ?? '-'}`);
      console.log(`Updated At      : ${profile.updatedAt}`);
      console.log(`Profiles File   : ${filePath}`);
    });

  // ── acf profile remove <name> ──────────────────────────────────────────────
  cmd
    .command('remove <name>')
    .alias('rm')
    .description('Remove a saved profile from profiles.json')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action((rawName: string, opts: { json?: boolean }) => {
      let name: string;
      try {
        name = validateProfileName(rawName);
      } catch (e: unknown) {
        emitUsageError(e instanceof Error ? e.message : String(e));
      }

      const store = loadProfilesStore();
      if (!store.profiles[name]) {
        emitProfileError(
          'Profile not found',
          'CLI_PROFILE_NOT_FOUND',
          `Profile "${name}" not found.`,
          { json: opts.json, exitCode: EXIT_CODES.GENERIC },
        );
        return;
      }

      delete store.profiles[name];
      const wasActive = store.activeProfile === name;
      if (wasActive) {
        store.activeProfile = null;
      }
      const configFile = saveProfilesStore(store);

      if (opts.json) {
        process.stdout.write(
          JSON.stringify({
            ok: true,
            removed: name,
            wasActive,
            activeProfile: store.activeProfile,
            configFile,
          }) + '\n',
        );
        return;
      }

      console.log(
        chalk.green(`✔ Removed profile "${name}"`) +
          (wasActive ? chalk.yellow(' (cleared active profile)') : ''),
      );
    });

  return cmd;
}
