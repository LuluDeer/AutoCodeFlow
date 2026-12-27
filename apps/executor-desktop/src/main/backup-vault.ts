/**
 * R9 #6: Encrypted Portable Desktop Config & Local State Vault (`acf-vault-backup/1`).
 *
 * Security & design discipline:
 *  - Pure Node (`node:crypto`, `node:fs`, `node:path`) with zero external dependencies and zero
 *    top-level Electron imports so bare-Node selftests verify every crypto and I/O branch directly.
 *  - Key derivation: `crypto.scryptSync` with strong production defaults (`N=32768, r=8, p=1`),
 *    32-byte random salt, and 32-byte derived key (zeroed in memory immediately after cipher use).
 *    Lighter cost parameters can be injected via `opts.scryptParams` for fast unit tests, while
 *    restore enforces strict lower/upper bounds to block DoS and downgrade envelopes.
 *  - Authenticated encryption: `AES-256-GCM` with random 12-byte IV, 16-byte authTag, and AAD
 *    binding the format version, manifest metadata, KDF/cipher parameters, and entry SHA-256 table.
 *  - Defense-in-depth integrity: after GCM authentication succeeds, every restored logical entry
 *    is re-canonicalized and verified against the manifest SHA-256 table (`CHECKSUM_MISMATCH`).
 *  - Atomic file persistence: writes to a same-directory random temp file with `flag: 'wx'` and
 *    `mode: 0o600`, enforces `chmodSync(0o600)` on POSIX, and atomically renames into place.
 *  - Bounded reads: enforces a strict `<= 25 MiB` cap before and during reads to prevent OOM.
 *  - Never includes passphrase, derived keys, or plaintext payload content in errors or logs.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const BACKUP_VAULT_FORMAT = 'acf-vault-backup/1' as const;
export const MIN_PASSPHRASE_LENGTH = 8;
export const MAX_PASSPHRASE_BYTES = 16 * 1024;
export const MAX_BACKUP_VAULT_BYTES = 25 * 1024 * 1024; // 25 MiB

export const VAULT_SALT_BYTES = 32;
export const VAULT_IV_BYTES = 12;
export const VAULT_AUTH_TAG_BYTES = 16;
export const VAULT_KEY_BYTES = 32;

export const MIN_SCRYPT_N = 1024;
export const MAX_SCRYPT_N = 131072; // 2^17
export const MIN_SCRYPT_R = 1;
export const MAX_SCRYPT_R = 16;
export const MIN_SCRYPT_P = 1;
export const MAX_SCRYPT_P = 8;
const MAX_SCRYPT_MEMORY_BYTES = 256 * 1024 * 1024;

export interface BackupVaultScryptParams {
  N: number;
  r: number;
  p: number;
}

/** Strong production defaults (~32 MiB RAM per derivation). */
export const DEFAULT_SCRYPT_PARAMS: Readonly<BackupVaultScryptParams> = Object.freeze({
  N: 32768,
  r: 8,
  p: 1,
});

export type BackupVaultErrorCode =
  | 'INVALID_FORMAT'
  | 'WRONG_PASSPHRASE_OR_TAMPERED'
  | 'CHECKSUM_MISMATCH'
  | 'WEAK_PASSPHRASE'
  | 'FILE_TOO_LARGE';

export class BackupVaultError extends Error {
  readonly code: BackupVaultErrorCode;

  constructor(code: BackupVaultErrorCode, message: string) {
    super(message);
    this.name = 'BackupVaultError';
    this.code = code;
    Object.setPrototypeOf(this, BackupVaultError.prototype);
  }
}

export interface BackupVaultMetadata {
  appVersion?: string;
  exportedBy?: string;
  platform?: string;
  note?: string;
}

export interface BackupVaultPayload {
  /** Primary desktop configuration snapshot (e.g. AppConfig). */
  config?: Record<string, unknown>;
  /** Local desktop runtime state (workspaces, provider presets, sync rules, etc.). */
  localState?: Record<string, unknown>;
  /** Additional named JSON-serializable state entries. */
  entries?: Record<string, unknown>;
  /** Optional non-sensitive descriptive metadata. */
  metadata?: BackupVaultMetadata;
}

export interface BackupVaultEntryManifest {
  name: string;
  sha256: string;
  bytes: number;
}

export interface BackupVaultKdfEnvelope {
  algorithm: 'scrypt';
  N: number;
  r: number;
  p: number;
  keyLen: typeof VAULT_KEY_BYTES;
  salt: string;
}

export interface BackupVaultCipherEnvelope {
  algorithm: 'aes-256-gcm';
  iv: string;
  authTagLength: typeof VAULT_AUTH_TAG_BYTES;
}

export interface BackupVaultEnvelope {
  format: typeof BACKUP_VAULT_FORMAT;
  createdAt: string;
  appVersion: string;
  kdf: BackupVaultKdfEnvelope;
  cipher: BackupVaultCipherEnvelope;
  entries: BackupVaultEntryManifest[];
  authTag: string;
  ciphertext: string;
}

/** Non-sensitive vault metadata extracted without decrypting. */
export interface BackupVaultHeader {
  format: typeof BACKUP_VAULT_FORMAT;
  createdAt: string;
  appVersion: string;
  kdf: {
    algorithm: 'scrypt';
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  cipher: {
    algorithm: 'aes-256-gcm';
    authTagLength: number;
  };
  entries: BackupVaultEntryManifest[];
  entryCount: number;
  totalPlaintextBytes: number;
}

export interface CreateBackupVaultOptions {
  /** Application version written to the manifest header. */
  appVersion?: string;
  /** Explicit creation timestamp (ISO-8601 string or Date); defaults to now. */
  createdAt?: string | Date;
  /**
   * Optional scrypt cost override (intended for fast unit tests; production callers should omit
   * to inherit `DEFAULT_SCRYPT_PARAMS`).
   */
  scryptParams?: Partial<BackupVaultScryptParams>;
  /** Maximum allowed serialized vault byte size (defaults to 25 MiB). */
  maxBytes?: number;
}

export interface InspectBackupVaultOptions {
  /** Maximum allowed vault byte size (defaults to 25 MiB). */
  maxBytes?: number;
}

export interface RestoreBackupVaultOptions {
  /** Maximum allowed vault byte size (defaults to 25 MiB). */
  maxBytes?: number;
  /** Optional minimum scrypt N policy override on restore (defaults to MIN_SCRYPT_N). */
  minScryptN?: number;
}

interface DecryptedVaultBundle {
  format: typeof BACKUP_VAULT_FORMAT;
  payload: BackupVaultPayload;
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const MAX_JSON_DEPTH = 64;
const MAX_MANIFEST_ENTRIES = 2048;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function resolveMaxBytes(override?: number): number {
  if (override === undefined) return MAX_BACKUP_VAULT_BYTES;
  if (typeof override !== 'number' || !Number.isFinite(override) || override <= 0) {
    throw new BackupVaultError('INVALID_FORMAT', 'Invalid maxBytes option.');
  }
  return Math.min(Math.floor(override), MAX_BACKUP_VAULT_BYTES);
}

function isPowerOfTwo(n: number): boolean {
  return Number.isSafeInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

function validateScryptParams(
  raw: Partial<BackupVaultScryptParams> | undefined,
  minN: number = MIN_SCRYPT_N,
): BackupVaultScryptParams {
  const N = raw?.N ?? DEFAULT_SCRYPT_PARAMS.N;
  const r = raw?.r ?? DEFAULT_SCRYPT_PARAMS.r;
  const p = raw?.p ?? DEFAULT_SCRYPT_PARAMS.p;

  const effectiveMinN = Math.max(MIN_SCRYPT_N, Math.floor(minN));
  if (!isPowerOfTwo(N) || N < effectiveMinN || N > MAX_SCRYPT_N) {
    throw new BackupVaultError('INVALID_FORMAT', 'Unsupported scrypt N parameter.');
  }
  if (!Number.isSafeInteger(r) || r < MIN_SCRYPT_R || r > MAX_SCRYPT_R) {
    throw new BackupVaultError('INVALID_FORMAT', 'Unsupported scrypt r parameter.');
  }
  if (!Number.isSafeInteger(p) || p < MIN_SCRYPT_P || p > MAX_SCRYPT_P) {
    throw new BackupVaultError('INVALID_FORMAT', 'Unsupported scrypt p parameter.');
  }

  // OpenSSL scrypt memory requirement: 128 * r * (N + p + 2).
  const requiredMem = 128 * r * (N + p + 2);
  if (!Number.isFinite(requiredMem) || requiredMem > MAX_SCRYPT_MEMORY_BYTES / 2) {
    throw new BackupVaultError('INVALID_FORMAT', 'Scrypt parameters exceed memory safety bound.');
  }

  return { N, r, p };
}

function computeScryptMaxMem(params: BackupVaultScryptParams): number {
  const estimated = 128 * params.r * (params.N + params.p + 2);
  return Math.min(MAX_SCRYPT_MEMORY_BYTES, Math.max(64 * 1024 * 1024, estimated * 2));
}

function assertStrongPassphrase(passphrase: string): void {
  if (typeof passphrase !== 'string') {
    throw new BackupVaultError(
      'WEAK_PASSPHRASE',
      `Passphrase must be a string of at least ${MIN_PASSPHRASE_LENGTH} characters.`,
    );
  }
  if (passphrase.length < MIN_PASSPHRASE_LENGTH || passphrase.trim().length === 0) {
    throw new BackupVaultError(
      'WEAK_PASSPHRASE',
      `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} non-whitespace characters.`,
    );
  }
  if (Buffer.byteLength(passphrase, 'utf8') > MAX_PASSPHRASE_BYTES) {
    throw new BackupVaultError('WEAK_PASSPHRASE', 'Passphrase exceeds maximum supported length.');
  }
}

/**
 * Deterministic canonical JSON serialization (sorted object keys, undefined object properties
 * omitted as in `JSON.stringify`, circular-reference and depth guarded).
 */
function canonicalizeJson(value: unknown, seen: Set<object> = new Set(), depth = 0): string {
  if (depth > MAX_JSON_DEPTH) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload nesting depth exceeds safety limit.');
  }
  if (value === null) return 'null';

  const t = typeof value;
  if (t === 'boolean' || t === 'string') {
    return JSON.stringify(value);
  }
  if (t === 'number') {
    if (!Number.isFinite(value as number)) return 'null';
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (t === 'bigint' || t === 'function' || t === 'symbol' || t === 'undefined') {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload contains non-JSON-serializable values.');
  }

  const obj = value as object;
  if (seen.has(obj)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload contains circular references.');
  }
  seen.add(obj);

  try {
    if (Array.isArray(value)) {
      const parts: string[] = [];
      for (let i = 0; i < value.length; i += 1) {
        const item = value[i];
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
          parts.push('null');
        } else {
          parts.push(canonicalizeJson(item, seen, depth + 1));
        }
      }
      return `[${parts.join(',')}]`;
    }

    if (value instanceof Date) {
      return JSON.stringify(value.toISOString());
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const prop = record[key];
      if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') {
        continue;
      }
      parts.push(`${JSON.stringify(key)}:${canonicalizeJson(prop, seen, depth + 1)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(obj);
  }
}

function normalizePayloadForVault(payload: BackupVaultPayload): BackupVaultPayload {
  if (!isPlainObject(payload)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload must be a plain object.');
  }

  const hasConfig = payload.config !== undefined;
  const hasLocalState = payload.localState !== undefined;
  const hasEntries = payload.entries !== undefined;
  const hasMetadata = payload.metadata !== undefined;

  if (!hasConfig && !hasLocalState && !hasEntries) {
    throw new BackupVaultError(
      'INVALID_FORMAT',
      'Backup payload must include at least one of config, localState, or entries.',
    );
  }

  if (hasConfig && !isPlainObject(payload.config)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload.config must be a plain object.');
  }
  if (hasLocalState && !isPlainObject(payload.localState)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload.localState must be a plain object.');
  }
  if (hasEntries && !isPlainObject(payload.entries)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload.entries must be a plain object.');
  }
  if (hasMetadata && !isPlainObject(payload.metadata)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload.metadata must be a plain object.');
  }

  // Round-trip through canonical JSON to guarantee JSON-serializability and strip undefined fields.
  const normalizedCanonical = canonicalizeJson(payload);
  return JSON.parse(normalizedCanonical) as BackupVaultPayload;
}

function computePayloadEntries(payload: BackupVaultPayload): BackupVaultEntryManifest[] {
  const entries: BackupVaultEntryManifest[] = [];

  const pushEntry = (name: string, value: unknown): void => {
    const canonical = canonicalizeJson(value);
    const bytes = Buffer.byteLength(canonical, 'utf8');
    const sha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    entries.push({ name, sha256, bytes });
  };

  if (payload.config !== undefined) {
    pushEntry('config', payload.config);
  }
  if (payload.localState !== undefined) {
    pushEntry('localState', payload.localState);
  }
  if (payload.metadata !== undefined) {
    pushEntry('metadata', payload.metadata);
  }
  if (payload.entries !== undefined) {
    const entryKeys = Object.keys(payload.entries).sort();
    for (const key of entryKeys) {
      if (!key || key.length > 256) {
        throw new BackupVaultError('INVALID_FORMAT', 'Backup entry name must be 1..256 characters.');
      }
      const val = payload.entries[key];
      if (val === undefined) continue;
      pushEntry(`entry:${key}`, val);
    }
  }

  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (entries.length === 0 || entries.length > MAX_MANIFEST_ENTRIES) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup payload entry count is out of bounds.');
  }
  return entries;
}

function buildVaultAad(envelope: {
  format: typeof BACKUP_VAULT_FORMAT;
  createdAt: string;
  appVersion: string;
  kdf: BackupVaultKdfEnvelope;
  cipher: BackupVaultCipherEnvelope;
  entries: BackupVaultEntryManifest[];
}): Buffer {
  return Buffer.from(
    canonicalizeJson({
      format: envelope.format,
      createdAt: envelope.createdAt,
      appVersion: envelope.appVersion,
      kdf: {
        algorithm: envelope.kdf.algorithm,
        N: envelope.kdf.N,
        r: envelope.kdf.r,
        p: envelope.kdf.p,
        keyLen: envelope.kdf.keyLen,
        salt: envelope.kdf.salt,
      },
      cipher: {
        algorithm: envelope.cipher.algorithm,
        iv: envelope.cipher.iv,
        authTagLength: envelope.cipher.authTagLength,
      },
      entries: envelope.entries.map((entry) => ({
        name: entry.name,
        sha256: entry.sha256,
        bytes: entry.bytes,
      })),
    }),
    'utf8',
  );
}

function decodeStrictBase64(value: unknown, label: string, expectedBytes?: number): Buffer {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 || !BASE64_RE.test(value)) {
    throw new BackupVaultError('INVALID_FORMAT', `Invalid base64 encoding for vault field "${label}".`);
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) {
    throw new BackupVaultError('INVALID_FORMAT', `Non-canonical base64 encoding for vault field "${label}".`);
  }
  if (expectedBytes !== undefined && buf.length !== expectedBytes) {
    throw new BackupVaultError('INVALID_FORMAT', `Unexpected byte length for vault field "${label}".`);
  }
  if (buf.length === 0) {
    throw new BackupVaultError('INVALID_FORMAT', `Empty binary value for vault field "${label}".`);
  }
  return buf;
}

function resolveCreatedAt(input: string | Date | undefined): string {
  if (input === undefined) return new Date().toISOString();
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new BackupVaultError('INVALID_FORMAT', 'Invalid createdAt timestamp.');
  }
  return date.toISOString();
}

function resolveAppVersion(optsVersion: string | undefined, payload: BackupVaultPayload): string {
  const candidate = optsVersion ?? payload.metadata?.appVersion ?? '0.0.0';
  if (typeof candidate !== 'string') {
    throw new BackupVaultError('INVALID_FORMAT', 'Invalid appVersion.');
  }
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 64) : '0.0.0';
}

interface ParsedVaultEnvelope {
  envelope: BackupVaultEnvelope;
  saltBuf: Buffer;
  ivBuf: Buffer;
  authTagBuf: Buffer;
  ciphertextBuf: Buffer;
}

function parseRawVaultEnvelope(
  raw: string | Buffer,
  maxBytes: number,
  minScryptN: number = MIN_SCRYPT_N,
): ParsedVaultEnvelope {
  if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault input must be a string or Buffer.');
  }

  const rawBytes = Buffer.isBuffer(raw) ? raw.length : Buffer.byteLength(raw, 'utf8');
  if (rawBytes === 0) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault input is empty.');
  }
  if (rawBytes > maxBytes) {
    throw new BackupVaultError(
      'FILE_TOO_LARGE',
      `Backup vault exceeds maximum allowed size of ${maxBytes} bytes.`,
    );
  }

  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault is not valid JSON.');
  }

  if (!isPlainObject(parsed)) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault root must be a JSON object.');
  }

  if (parsed.format !== BACKUP_VAULT_FORMAT) {
    throw new BackupVaultError('INVALID_FORMAT', 'Unsupported or missing backup vault format.');
  }

  if (typeof parsed.createdAt !== 'string' || Number.isNaN(Date.parse(parsed.createdAt))) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault createdAt is missing or invalid.');
  }

  if (typeof parsed.appVersion !== 'string' || parsed.appVersion.trim().length === 0 || parsed.appVersion.length > 64) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault appVersion is missing or invalid.');
  }

  if (!isPlainObject(parsed.kdf) || parsed.kdf.algorithm !== 'scrypt' || parsed.kdf.keyLen !== VAULT_KEY_BYTES) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault KDF header is invalid.');
  }

  const scryptParams = validateScryptParams(
    {
      N: parsed.kdf.N as number,
      r: parsed.kdf.r as number,
      p: parsed.kdf.p as number,
    },
    minScryptN,
  );
  const saltBuf = decodeStrictBase64(parsed.kdf.salt, 'kdf.salt', VAULT_SALT_BYTES);

  if (
    !isPlainObject(parsed.cipher) ||
    parsed.cipher.algorithm !== 'aes-256-gcm' ||
    parsed.cipher.authTagLength !== VAULT_AUTH_TAG_BYTES
  ) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault cipher header is invalid.');
  }
  const ivBuf = decodeStrictBase64(parsed.cipher.iv, 'cipher.iv', VAULT_IV_BYTES);

  if (!Array.isArray(parsed.entries) || parsed.entries.length === 0 || parsed.entries.length > MAX_MANIFEST_ENTRIES) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault manifest entries list is invalid.');
  }

  const seenNames = new Set<string>();
  const entries: BackupVaultEntryManifest[] = [];
  for (const item of parsed.entries) {
    if (!isPlainObject(item)) {
      throw new BackupVaultError('INVALID_FORMAT', 'Backup vault manifest entry must be an object.');
    }
    if (typeof item.name !== 'string' || item.name.length === 0 || item.name.length > 264) {
      throw new BackupVaultError('INVALID_FORMAT', 'Backup vault manifest entry name is invalid.');
    }
    if (seenNames.has(item.name)) {
      throw new BackupVaultError('INVALID_FORMAT', 'Backup vault manifest contains duplicate entry names.');
    }
    seenNames.add(item.name);

    if (typeof item.sha256 !== 'string' || !SHA256_HEX_RE.test(item.sha256)) {
      throw new BackupVaultError('INVALID_FORMAT', 'Backup vault manifest entry checksum is invalid.');
    }
    if (typeof item.bytes !== 'number' || !Number.isSafeInteger(item.bytes) || item.bytes < 0) {
      throw new BackupVaultError('INVALID_FORMAT', 'Backup vault manifest entry byte size is invalid.');
    }
    entries.push({
      name: item.name,
      sha256: item.sha256,
      bytes: item.bytes,
    });
  }

  const authTagBuf = decodeStrictBase64(parsed.authTag, 'authTag', VAULT_AUTH_TAG_BYTES);
  const ciphertextBuf = decodeStrictBase64(parsed.ciphertext, 'ciphertext');

  const envelope: BackupVaultEnvelope = {
    format: BACKUP_VAULT_FORMAT,
    createdAt: parsed.createdAt,
    appVersion: parsed.appVersion,
    kdf: {
      algorithm: 'scrypt',
      N: scryptParams.N,
      r: scryptParams.r,
      p: scryptParams.p,
      keyLen: VAULT_KEY_BYTES,
      salt: parsed.kdf.salt as string,
    },
    cipher: {
      algorithm: 'aes-256-gcm',
      iv: parsed.cipher.iv as string,
      authTagLength: VAULT_AUTH_TAG_BYTES,
    },
    entries,
    authTag: parsed.authTag as string,
    ciphertext: parsed.ciphertext as string,
  };

  return { envelope, saltBuf, ivBuf, authTagBuf, ciphertextBuf };
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function verifyRestoredEntries(
  expected: BackupVaultEntryManifest[],
  actual: BackupVaultEntryManifest[],
): void {
  if (expected.length !== actual.length) {
    throw new BackupVaultError(
      'CHECKSUM_MISMATCH',
      'Backup vault payload integrity check failed: entry count mismatch.',
    );
  }

  const expectedByName = new Map<string, BackupVaultEntryManifest>();
  for (const item of expected) {
    expectedByName.set(item.name, item);
  }

  for (const item of actual) {
    const manifestEntry = expectedByName.get(item.name);
    if (!manifestEntry) {
      throw new BackupVaultError(
        'CHECKSUM_MISMATCH',
        'Backup vault payload integrity check failed: unexpected entry name.',
      );
    }
    if (manifestEntry.bytes !== item.bytes || !timingSafeHexEqual(manifestEntry.sha256, item.sha256)) {
      throw new BackupVaultError(
        'CHECKSUM_MISMATCH',
        'Backup vault payload integrity check failed: entry SHA-256 checksum mismatch.',
      );
    }
  }
}

/**
 * Encrypt a desktop config & local state payload into a portable `acf-vault-backup/1` envelope.
 */
export function createBackupVault(
  payload: BackupVaultPayload,
  passphrase: string,
  opts: CreateBackupVaultOptions = {},
): BackupVaultEnvelope {
  assertStrongPassphrase(passphrase);

  const maxBytes = resolveMaxBytes(opts.maxBytes);
  const scryptParams = validateScryptParams(opts.scryptParams, MIN_SCRYPT_N);
  const normalizedPayload = normalizePayloadForVault(payload);
  const entries = computePayloadEntries(normalizedPayload);
  const createdAt = resolveCreatedAt(opts.createdAt);
  const appVersion = resolveAppVersion(opts.appVersion, normalizedPayload);

  const bundle: DecryptedVaultBundle = {
    format: BACKUP_VAULT_FORMAT,
    payload: normalizedPayload,
  };
  const plaintextBuf = Buffer.from(canonicalizeJson(bundle), 'utf8');
  if (plaintextBuf.length > maxBytes) {
    throw new BackupVaultError(
      'FILE_TOO_LARGE',
      `Backup payload exceeds maximum allowed size of ${maxBytes} bytes.`,
    );
  }

  const saltBuf = crypto.randomBytes(VAULT_SALT_BYTES);
  const ivBuf = crypto.randomBytes(VAULT_IV_BYTES);

  const kdf: BackupVaultKdfEnvelope = {
    algorithm: 'scrypt',
    N: scryptParams.N,
    r: scryptParams.r,
    p: scryptParams.p,
    keyLen: VAULT_KEY_BYTES,
    salt: saltBuf.toString('base64'),
  };

  const cipherHeader: BackupVaultCipherEnvelope = {
    algorithm: 'aes-256-gcm',
    iv: ivBuf.toString('base64'),
    authTagLength: VAULT_AUTH_TAG_BYTES,
  };

  const aad = buildVaultAad({
    format: BACKUP_VAULT_FORMAT,
    createdAt,
    appVersion,
    kdf,
    cipher: cipherHeader,
    entries,
  });

  const key = crypto.scryptSync(passphrase, saltBuf, VAULT_KEY_BYTES, {
    N: scryptParams.N,
    r: scryptParams.r,
    p: scryptParams.p,
    maxmem: computeScryptMaxMem(scryptParams),
  });

  let ciphertextBuf: Buffer;
  let authTagBuf: Buffer;
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, ivBuf, {
      authTagLength: VAULT_AUTH_TAG_BYTES,
    });
    cipher.setAAD(aad);
    ciphertextBuf = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
    authTagBuf = cipher.getAuthTag();
  } finally {
    key.fill(0);
    plaintextBuf.fill(0);
  }

  const envelope: BackupVaultEnvelope = {
    format: BACKUP_VAULT_FORMAT,
    createdAt,
    appVersion,
    kdf,
    cipher: cipherHeader,
    entries,
    authTag: authTagBuf.toString('base64'),
    ciphertext: ciphertextBuf.toString('base64'),
  };

  const serializedBytes = Buffer.byteLength(serializeBackupVault(envelope), 'utf8');
  if (serializedBytes > maxBytes) {
    throw new BackupVaultError(
      'FILE_TOO_LARGE',
      `Serialized backup vault exceeds maximum allowed size of ${maxBytes} bytes.`,
    );
  }

  return envelope;
}

/** Serialize an encrypted envelope to formatted UTF-8 JSON. */
export function serializeBackupVault(envelope: BackupVaultEnvelope): string {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/**
 * Validate a raw backup vault envelope schema and extract non-sensitive metadata without decrypting.
 */
export function inspectBackupVaultHeader(
  raw: string | Buffer,
  opts: InspectBackupVaultOptions = {},
): BackupVaultHeader {
  const maxBytes = resolveMaxBytes(opts.maxBytes);
  const { envelope } = parseRawVaultEnvelope(raw, maxBytes);
  const totalPlaintextBytes = envelope.entries.reduce((sum, entry) => sum + entry.bytes, 0);

  return {
    format: envelope.format,
    createdAt: envelope.createdAt,
    appVersion: envelope.appVersion,
    kdf: {
      algorithm: envelope.kdf.algorithm,
      N: envelope.kdf.N,
      r: envelope.kdf.r,
      p: envelope.kdf.p,
      keyLen: envelope.kdf.keyLen,
    },
    cipher: {
      algorithm: envelope.cipher.algorithm,
      authTagLength: envelope.cipher.authTagLength,
    },
    entries: envelope.entries.map((e) => ({ ...e })),
    entryCount: envelope.entries.length,
    totalPlaintextBytes,
  };
}

/**
 * Verify and decrypt a portable backup vault envelope, checking format, AAD, GCM authTag, and
 * per-entry SHA-256 checksums.
 */
export function restoreBackupVault(
  raw: string | Buffer,
  passphrase: string,
  opts: RestoreBackupVaultOptions = {},
): BackupVaultPayload {
  const maxBytes = resolveMaxBytes(opts.maxBytes);
  const minScryptN = opts.minScryptN ?? MIN_SCRYPT_N;
  const { envelope, saltBuf, ivBuf, authTagBuf, ciphertextBuf } = parseRawVaultEnvelope(
    raw,
    maxBytes,
    minScryptN,
  );

  if (
    typeof passphrase !== 'string' ||
    passphrase.length === 0 ||
    Buffer.byteLength(passphrase, 'utf8') > MAX_PASSPHRASE_BYTES
  ) {
    throw new BackupVaultError(
      'WRONG_PASSPHRASE_OR_TAMPERED',
      'Unable to decrypt backup vault: wrong passphrase or tampered vault data.',
    );
  }

  const aad = buildVaultAad(envelope);
  const scryptParams: BackupVaultScryptParams = {
    N: envelope.kdf.N,
    r: envelope.kdf.r,
    p: envelope.kdf.p,
  };

  const key = crypto.scryptSync(passphrase, saltBuf, VAULT_KEY_BYTES, {
    N: scryptParams.N,
    r: scryptParams.r,
    p: scryptParams.p,
    maxmem: computeScryptMaxMem(scryptParams),
  });

  let plaintextBuf: Buffer;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf, {
      authTagLength: VAULT_AUTH_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTagBuf);
    plaintextBuf = Buffer.concat([decipher.update(ciphertextBuf), decipher.final()]);
  } catch {
    throw new BackupVaultError(
      'WRONG_PASSPHRASE_OR_TAMPERED',
      'Unable to decrypt backup vault: wrong passphrase or tampered vault data.',
    );
  } finally {
    key.fill(0);
  }

  let decryptedJson: unknown;
  try {
    decryptedJson = JSON.parse(plaintextBuf.toString('utf8'));
  } catch {
    throw new BackupVaultError('INVALID_FORMAT', 'Decrypted backup bundle is not valid JSON.');
  } finally {
    plaintextBuf.fill(0);
  }

  if (!isPlainObject(decryptedJson) || decryptedJson.format !== BACKUP_VAULT_FORMAT) {
    throw new BackupVaultError('INVALID_FORMAT', 'Decrypted backup bundle format header is invalid.');
  }

  const restoredPayload = normalizePayloadForVault(decryptedJson.payload as BackupVaultPayload);
  const actualEntries = computePayloadEntries(restoredPayload);
  verifyRestoredEntries(envelope.entries, actualEntries);

  return restoredPayload;
}

/**
 * Bounded synchronous file read enforcing `<= maxBytes` before and during read to prevent OOM
 * even if a file grows between stat and read.
 */
function readFileBounded(filePath: string, maxBytes: number): Buffer {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault file path must be a non-empty string.');
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault path must point to a regular file.');
  }
  if (stat.size > maxBytes) {
    throw new BackupVaultError(
      'FILE_TOO_LARGE',
      `Backup vault file exceeds maximum allowed size of ${maxBytes} bytes.`,
    );
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const chunks: Buffer[] = [];
    const chunkSize = Math.min(64 * 1024, maxBytes + 1);
    const scratch = Buffer.allocUnsafe(chunkSize);
    let totalRead = 0;

    for (;;) {
      const bytesRead = fs.readSync(fd, scratch, 0, chunkSize, null);
      if (bytesRead <= 0) break;
      totalRead += bytesRead;
      if (totalRead > maxBytes) {
        throw new BackupVaultError(
          'FILE_TOO_LARGE',
          `Backup vault file exceeds maximum allowed size of ${maxBytes} bytes.`,
        );
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, totalRead);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Encrypt and atomically write a portable backup vault file (`temp file + 0o600 + rename`).
 */
export function writeBackupVaultFile(
  filePath: string,
  payload: BackupVaultPayload,
  passphrase: string,
  opts: CreateBackupVaultOptions = {},
): BackupVaultEnvelope {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new BackupVaultError('INVALID_FORMAT', 'Backup vault file path must be a non-empty string.');
  }

  const envelope = createBackupVault(payload, passphrase, opts);
  const serialized = serializeBackupVault(envelope);
  const resolvedPath = path.resolve(filePath);
  const dir = path.dirname(resolvedPath);
  const base = path.basename(resolvedPath);

  fs.mkdirSync(dir, { recursive: true });

  const tmpName = `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);

  try {
    fs.writeFileSync(tmpPath, serialized, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(tmpPath, 0o600);
      } catch {
        // Best-effort on filesystems without POSIX mode support.
      }
    }
    fs.renameSync(tmpPath, resolvedPath);
    return envelope;
  } catch (err: unknown) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Temp file may not have been created or was already moved.
    }
    throw err;
  }
}

/**
 * Read a backup vault file (enforcing `<= 25 MiB` cap) and inspect its header without decrypting.
 */
export function inspectBackupVaultFile(
  filePath: string,
  opts: InspectBackupVaultOptions = {},
): BackupVaultHeader {
  const maxBytes = resolveMaxBytes(opts.maxBytes);
  const raw = readFileBounded(filePath, maxBytes);
  return inspectBackupVaultHeader(raw, { maxBytes });
}

/**
 * Read, authenticate, verify checksums, and decrypt a portable backup vault file (size cap `<= 25 MiB`).
 */
export function readBackupVaultFile(
  filePath: string,
  passphrase: string,
  opts: RestoreBackupVaultOptions = {},
): BackupVaultPayload {
  const maxBytes = resolveMaxBytes(opts.maxBytes);
  const raw = readFileBounded(filePath, maxBytes);
  return restoreBackupVault(raw, passphrase, { ...opts, maxBytes });
}

/** Suggested portable backup vault filename (`acf-desktop-vault-YYYYMMDD.acfvault`). */
export function backupVaultFileName(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `acf-desktop-vault-${y}${m}${d}.acfvault`;
}
