// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1550 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Executor-Node Pre-Deploy Egress Proxy & Sandbox Self-Test Routes (Wave 57):
 *   - `POST /api/probe-egress` — enterprise corporate egress & proxy pre-flight
 *     verification (strict SSRF protection, allowlist policy evaluation, safe
 *     redacted proxy reporting, optional bounded HEAD probe when
 *     `dryRunPolicyOnly === false`; defaults to `dryRunPolicyOnly = true`).
 *   - `POST /api/sandbox/self-test` — non-destructive pre-flight verification
 *     of task sandbox posture (bwrap availability/version, workDir writability,
 *     dry-run `buildTaskSandboxArgv` mount-order invariants, and canary secret
 *     env scrubbing via `buildChildEnv`).
 */
import { Router, Request, Response, NextFunction } from 'express';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import * as tls from 'tls';
import { config } from '../config';
import { buildChildEnv } from '../env-whitelist';
import { ssrfDnsLookup } from '../git-repo-dns-resolver';
import type { SsrfResolvedAddress } from '../lib/ssrf-guard';
import { METADATA_ADDRESSES } from '../generated/protocol-metadata-addresses';
import { ALLOWED_UNDER_PRIVATE } from '../generated/protocol-categories';
import {
  isLoopbackHostname,
  verdictForAddress,
} from '../lib/address-category';
import { verifyToken } from '../middleware/auth';
import { redactUrl } from '../redact-url';
import {
  probeBwrapDefault,
  probeWorkDirWritableDefault,
} from './diagnostics-metrics';
import {
  buildTaskSandboxArgv,
  type TaskSandboxOptions,
} from './execute-process-run';
import { extractSafeOrigin } from './maintenance-ops';

// ---------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------

export const PROBE_EGRESS_MIN_URLS = 1;
export const PROBE_EGRESS_MAX_URLS = 10;
export const PROBE_EGRESS_MIN_TIMEOUT_MS = 500;
export const PROBE_EGRESS_MAX_TIMEOUT_MS = 10_000;
export const PROBE_EGRESS_DEFAULT_TIMEOUT_MS = 3_000;
export const PROBE_EGRESS_DEFAULT_DRY_RUN = true;
export const PROBE_EGRESS_MAX_URL_LENGTH = 2048;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BASIC_AUTH_HEADER_RE = /\bBasic\s+[A-Za-z0-9+/=]{4,}/gi;
const URL_CREDENTIALS_GLOBAL_RE = /(\bhttps?:\/\/)[^/\s@]+@/gi;
const IPV4_LITERAL_RE = /^[\d.]+$/;

/** Well-known cloud instance metadata hostnames blocked syntactically before DNS. */
const CLOUD_METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data',
  'instance-data.ec2.internal',
  'metadata.tencentyun.com',
  'metadata.aliyun.com',
  'metadata.packet.net',
  'metadata.platformequinix.com',
]);

const ALLOW_HOSTS_ENV_KEYS = [
  'EXECUTOR_EGRESS_ALLOW_HOSTS',
  'EGRESS_ALLOW_HOSTS',
  'EXECUTOR_ALLOW_HOSTS',
] as const;

const CANARY_DENYLIST_KEYS = [
  'EXECUTOR_SHARED_TOKEN',
  'EXECUTOR_SECRET',
  'EXECUTION_CALLBACK_SECRET',
] as const;

export interface EffectiveEgressNetworkPolicy {
  policyMode: 'allowlist' | 'unrestricted_public';
  allowHosts: string[];
  denyPrivateNetwork: boolean;
  proxyUrl: string | null;
  noProxy: string | null;
}

export interface SafeEffectiveEgressPolicySummary {
  policyMode: 'allowlist' | 'unrestricted_public';
  allowHosts: string[];
  denyPrivateNetwork: boolean;
  proxyConfigured: boolean;
  proxyOrigin: string | null;
  noProxyConfigured: boolean;
}

export interface EgressProbeFnInput {
  url: string;
  proxyUrl: string | null;
  timeoutMs: number;
  bypassedProxy: boolean;
}

export interface EgressProbeFnOutput {
  reachable: boolean;
  httpStatus?: number;
  latencyMs?: number;
  error?: string;
  /** Internal flag set when DNS resolution detects a restricted/rebinding IP. */
  ssrfViolation?: boolean;
}

export type EgressProbeFn = (
  input: EgressProbeFnInput,
) => Promise<EgressProbeFnOutput>;

export type EgressDnsResolver = (hostname: string) => Promise<SsrfResolvedAddress[]>;

export interface EgressProbeTargetResult {
  url: string;
  allowedByPolicy: boolean;
  ssrfSafe: boolean;
  reachable?: boolean;
  httpStatus?: number;
  latencyMs?: number;
  error?: string;
}

export interface EgressProbeResponse {
  runtime: 'node';
  dryRunPolicyOnly: boolean;
  timeoutMs: number;
  effectivePolicy: SafeEffectiveEgressPolicySummary;
  results: EgressProbeTargetResult[];
  summary: {
    total: number;
    ssrfSafeCount: number;
    allowedCount: number;
    probedCount: number;
    reachableCount: number;
  };
  timestamp: string;
}

export interface SandboxSelfTestCheckDetail {
  name: 'bwrap' | 'workDirWritable' | 'sampleArgv' | 'envScrubbing';
  passed: boolean;
  detail: string;
}

export interface SandboxSelfTestResponse {
  runtime: 'node';
  platform: NodeJS.Platform;
  configuredMode: string;
  bwrapAvailable: boolean;
  bwrapVersion: string | null;
  workDirWritable: boolean;
  sampleArgvValid: boolean;
  envScrubbingVerified: boolean;
  overallPass: boolean;
  checks: SandboxSelfTestCheckDetail[];
  timestamp: string;
}

export interface BwrapProbeOutcome {
  available: boolean;
  version: string | null;
}

export interface EgressSandboxProbeDeps {
  authMiddleware?: (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => void | Promise<void>;
  getEnv?: () => NodeJS.ProcessEnv;
  now?: () => number;
  getNetworkPolicy?: () => Partial<EffectiveEgressNetworkPolicy>;
  probeFn?: EgressProbeFn;
  resolveDns?: EgressDnsResolver;
  probeBwrap?: () => BwrapProbeOutcome;
  probeWorkDirWritable?: (workDir: string) => boolean;
  buildSandboxArgv?: (
    cmd: string,
    args: string[],
    cwd: string,
    options?: TaskSandboxOptions,
  ) => { cmd: string; args: string[] };
  buildChildEnv?: (
    extra?: Record<string, string | undefined>,
  ) => NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  getWorkDir?: () => string;
  getConfiguredSandboxMode?: () => string;
}

// ---------------------------------------------------------------------------
// Credential Scrubbing & URL Sanitization Helpers
// ---------------------------------------------------------------------------

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function normalizeHostname(hostname: string): string {
  return stripIpv6Brackets(hostname).trim().toLowerCase().replace(/\.+$/, '');
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Collect any secret substrings from a URL (raw + decoded user/pass + Basic token). */
function extractSecretTokensFromUrl(rawUrl: string | null | undefined): string[] {
  if (!rawUrl || typeof rawUrl !== 'string') return [];
  const secrets = new Set<string>();
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username) {
      secrets.add(parsed.username);
      secrets.add(safeDecodeURIComponent(parsed.username));
    }
    if (parsed.password) {
      secrets.add(parsed.password);
      secrets.add(safeDecodeURIComponent(parsed.password));
    }
    if (parsed.username || parsed.password) {
      const user = safeDecodeURIComponent(parsed.username);
      const pass = safeDecodeURIComponent(parsed.password);
      secrets.add(Buffer.from(`${user}:${pass}`).toString('base64'));
    }
  } catch {
    const match = /\/\/([^/@\s]+)@/.exec(rawUrl);
    if (match?.[1]) {
      secrets.add(match[1]);
      for (const part of match[1].split(':')) {
        if (part) {
          secrets.add(part);
          secrets.add(safeDecodeURIComponent(part));
        }
      }
    }
  }
  // Ignore tiny 1-2 char fragments so normal words are not mangled, unless they
  // appear as part of userinfo patterns scrubbed separately by regex.
  return Array.from(secrets).filter((s) => s.length >= 3);
}

/**
 * Scrub embedded URL credentials, Basic auth tokens, and known proxy secret
 * values from any outbound error or diagnostic text.
 */
export function scrubCredentialsFromText(
  text: string,
  extraSecrets: readonly string[] = [],
): string {
  let out = text
    .replace(URL_CREDENTIALS_GLOBAL_RE, '$1***@')
    .replace(BASIC_AUTH_HEADER_RE, 'Basic ***');
  for (const secret of extraSecrets) {
    if (!secret || secret.length < 3) continue;
    if (out.includes(secret)) {
      out = out.split(secret).join('***');
    }
  }
  return out;
}

/**
 * Produce a credential-free display form of a URL for API output.
 * Always strips `username:password@` even if the URL failed validation.
 */
export function sanitizeUrlForOutput(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      return parsed.href;
    }
    return trimmed;
  } catch {
    return redactUrl(trimmed).replace(URL_CREDENTIALS_GLOBAL_RE, '$1***@');
  }
}

/** Return strict `scheme://host[:port]` origin without credentials/path/query. */
export function sanitizeProxyOrigin(rawProxyUrl: string | null | undefined): string | null {
  return extractSafeOrigin(rawProxyUrl);
}

// ---------------------------------------------------------------------------
// Strict SSRF Validation (Target URLs & Proxy URLs)
// ---------------------------------------------------------------------------

export interface TargetUrlValidationResult {
  ok: boolean;
  safeUrl: string;
  parsed?: URL;
  hostname?: string;
  error?: string;
}

function hasRawAuthorityCredentials(rawUrl: string): boolean {
  const schemeIdx = rawUrl.indexOf('://');
  if (schemeIdx < 0) return false;
  const afterScheme = rawUrl.slice(schemeIdx + 3);
  const authority = afterScheme.split(/[/?#]/, 1)[0] ?? '';
  return authority.includes('@');
}

function isCloudMetadataHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  if (!normalized) return false;
  if (CLOUD_METADATA_HOSTNAMES.has(normalized)) return true;
  if (normalized.endsWith('.metadata.google.internal')) return true;
  return false;
}

function checkStrictSsrfHost(hostname: string): { safe: boolean; reason?: string } {
  const cleanHost = stripIpv6Brackets(hostname).trim();
  if (!cleanHost) {
    return { safe: false, reason: 'URL 缺少有效主机名' };
  }
  if (isCloudMetadataHostname(cleanHost)) {
    return {
      safe: false,
      reason: `拒绝探测云元数据主机（${cleanHost}）`,
    };
  }
  // Always pass allowPrivateNetwork=false: probe-egress enforces strict SSRF
  // denial for loopback, RFC1918 private, link-local, cloud metadata, CGNAT,
  // unspecified, multicast, and reserved addresses.
  const verdict = verdictForAddress(
    cleanHost,
    false,
    METADATA_ADDRESSES,
    ALLOWED_UNDER_PRIVATE,
  );
  if (!verdict.allowed) {
    if (verdict.metadata) {
      return {
        safe: false,
        reason: `拒绝探测云元数据地址（${cleanHost}）`,
      };
    }
    return {
      safe: false,
      reason: `拒绝探测受限网络地址（${cleanHost}，类别 ${String(verdict.category)}）`,
    };
  }
  return { safe: true };
}

/**
 * Strictly validate a target URL for egress probing.
 * Rejects malformed URLs, control characters, non-http(s) schemes, embedded
 * credentials, and all private/loopback/link-local/cloud-metadata/reserved hosts.
 */
export function validateProbeTargetUrl(rawUrl: string): TargetUrlValidationResult {
  const safeUrl = sanitizeUrlForOutput(rawUrl);
  if (CONTROL_CHAR_RE.test(rawUrl)) {
    return { ok: false, safeUrl, error: '目标 URL 包含非法控制字符' };
  }
  const trimmed = rawUrl.trim();

  if (!trimmed || trimmed.length > PROBE_EGRESS_MAX_URL_LENGTH) {
    return { ok: false, safeUrl, error: '目标 URL 为空或超出长度限制' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, safeUrl, error: '无效的目标 URL 格式' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      safeUrl,
      error: `不允许的协议（${parsed.protocol}），仅允许 http 与 https`,
    };
  }

  if (parsed.username || parsed.password || hasRawAuthorityCredentials(trimmed)) {
    return {
      ok: false,
      safeUrl,
      error: '目标 URL 不允许包含内嵌凭据',
    };
  }

  const hostCheck = checkStrictSsrfHost(parsed.hostname);
  if (!hostCheck.safe) {
    return {
      ok: false,
      safeUrl,
      error: hostCheck.reason,
    };
  }

  return {
    ok: true,
    safeUrl,
    parsed,
    hostname: normalizeHostname(parsed.hostname),
  };
}

export interface ProxyUrlValidationResult {
  ok: boolean;
  proxyUrl?: string;
  safeOrigin?: string;
  error?: string;
}

/**
 * Validate a caller-provided proxyUrl with strict SSRF protection.
 * Rejects non-http(s), malformed URLs, control characters, query/hash, and any
 * restricted SSRF host. Basic-auth credentials (if supplied for a corporate
 * proxy) are NEVER echoed in any error message or API output.
 */
export function validateRequestProxyUrl(rawProxyUrl: string): ProxyUrlValidationResult {
  if (CONTROL_CHAR_RE.test(rawProxyUrl)) {
    return { ok: false, error: 'proxyUrl 包含非法控制字符' };
  }
  const trimmed = rawProxyUrl.trim();
  if (!trimmed || trimmed.length > PROBE_EGRESS_MAX_URL_LENGTH) {
    return { ok: false, error: 'proxyUrl 超出长度限制' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '无效的 proxyUrl 格式' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `不允许的 proxyUrl 协议（${parsed.protocol}），仅允许 http 与 https`,
    };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'proxyUrl 缺少有效主机名' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'proxyUrl 不允许包含查询串或片段' };
  }

  const hostCheck = checkStrictSsrfHost(parsed.hostname);
  if (!hostCheck.safe) {
    return {
      ok: false,
      error: `proxyUrl 指向受限网络地址（${stripIpv6Brackets(parsed.hostname)}）`,
    };
  }

  return {
    ok: true,
    proxyUrl: trimmed,
    safeOrigin: parsed.origin,
  };
}

// ---------------------------------------------------------------------------
// Effective Network Policy & Allowlist / NO_PROXY Evaluation
// ---------------------------------------------------------------------------

export function parseAllowHostsList(raw: string | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const out: string[] = [];
  for (const token of raw.split(/[,\s]+/)) {
    const cleaned = token.trim().toLowerCase().replace(/\.+$/, '');
    if (!cleaned) continue;
    if (!out.includes(cleaned)) {
      out.push(cleaned);
    }
  }
  return out;
}

export function resolveEffectiveEgressPolicy(
  env: NodeJS.ProcessEnv = process.env,
  override?: Partial<EffectiveEgressNetworkPolicy>,
): EffectiveEgressNetworkPolicy {
  let rawAllowHosts = '';
  for (const key of ALLOW_HOSTS_ENV_KEYS) {
    const val = (env[key] ?? '').trim();
    if (val) {
      rawAllowHosts = val;
      break;
    }
  }
  const envAllowHosts = parseAllowHostsList(rawAllowHosts);
  const allowHosts =
    override?.allowHosts !== undefined
      ? override.allowHosts
          .map((h) => h.trim().toLowerCase().replace(/\.+$/, ''))
          .filter(Boolean)
      : envAllowHosts;

  const envProxyRaw =
    (env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy ?? '').trim();
  const proxyUrl =
    override?.proxyUrl !== undefined
      ? override.proxyUrl
      : envProxyRaw || null;

  const envNoProxyRaw = (env.NO_PROXY ?? env.no_proxy ?? '').trim();
  const noProxy =
    override?.noProxy !== undefined
      ? override.noProxy
      : envNoProxyRaw || null;

  const envAllowPrivateRaw = (env.EXECUTOR_ALLOW_PRIVATE_NETWORK ?? '').trim();
  const allowPrivateFromEnv =
    envAllowPrivateRaw !== ''
      ? ['true', '1'].includes(envAllowPrivateRaw)
      : config.allowPrivateNetwork === true;
  const denyPrivateNetwork =
    override?.denyPrivateNetwork !== undefined
      ? override.denyPrivateNetwork
      : !allowPrivateFromEnv;

  return {
    policyMode: allowHosts.length > 0 ? 'allowlist' : 'unrestricted_public',
    allowHosts,
    denyPrivateNetwork,
    proxyUrl,
    noProxy,
  };
}

/**
 * Evaluate whether a normalized target hostname matches an allowlist entry.
 * Supports exact hostname matches and explicit subdomain wildcards (`*.example.com`
 * or `.example.com`). Never matches unrelated prefix domains (`evil-example.com`).
 */
export function hostMatchesAllowlist(
  hostname: string,
  allowHosts: readonly string[],
): boolean {
  if (allowHosts.length === 0) return true;
  const target = normalizeHostname(hostname);
  for (const rawEntry of allowHosts) {
    const entry = rawEntry.trim().toLowerCase().replace(/\.+$/, '');
    if (!entry) continue;
    if (entry === target) return true;
    if (entry.startsWith('*.') && entry.length > 2) {
      const suffix = entry.slice(1); // `.example.com`
      if (target.endsWith(suffix) && target.length > suffix.length) {
        return true;
      }
    } else if (entry.startsWith('.') && entry.length > 1) {
      const bare = entry.slice(1);
      if (target === bare || target.endsWith(entry)) {
        return true;
      }
    }
  }
  return false;
}

/** Evaluate standard NO_PROXY bypass semantics for a target URL. */
export function matchesNoProxy(target: URL, noProxy: string | null | undefined): boolean {
  if (!noProxy) return false;
  const targetHost = normalizeHostname(target.hostname);
  const targetPort = target.port || (target.protocol === 'https:' ? '443' : '80');

  for (const rawItem of noProxy.split(',')) {
    const item = rawItem.trim().toLowerCase();
    if (!item) continue;
    if (item === '*') return true;

    let patternHost = item;
    let patternPort: string | null = null;
    if (item.startsWith('[')) {
      const closeIdx = item.indexOf(']');
      if (closeIdx > 0) {
        patternHost = item.slice(1, closeIdx);
        if (item[closeIdx + 1] === ':') {
          patternPort = item.slice(closeIdx + 2);
        }
      }
    } else {
      const lastColon = item.lastIndexOf(':');
      if (lastColon > 0 && item.indexOf(':') === lastColon) {
        patternHost = item.slice(0, lastColon);
        patternPort = item.slice(lastColon + 1);
      }
    }

    if (patternPort && patternPort !== targetPort) continue;

    const normalizedPattern = patternHost.replace(/^\*?\./, '').replace(/\.+$/, '');
    if (!normalizedPattern) continue;

    if (targetHost === normalizedPattern || targetHost.endsWith(`.${normalizedPattern}`)) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// DNS Rebinding Guard & Pinned Lookup for Active HEAD Probing
// ---------------------------------------------------------------------------

function isLiteralHost(hostname: string): boolean {
  const clean = stripIpv6Brackets(hostname);
  return IPV4_LITERAL_RE.test(clean) || clean.includes(':');
}

/**
 * Resolve a hostname and assert EVERY returned IP passes strict SSRF policy
 * (`allowPrivateNetwork=false`, including cloud metadata & private ranges).
 */
export async function verifyDnsSsrfSafe(
  hostname: string,
  resolveDns: EgressDnsResolver = ssrfDnsLookup,
): Promise<{ ok: true; addresses: SsrfResolvedAddress[] } | { ok: false; error: string }> {
  const cleanHost = stripIpv6Brackets(hostname);
  if (isCloudMetadataHostname(cleanHost)) {
    return { ok: false, error: `拒绝探测云元数据主机（${cleanHost}）` };
  }
  if (isLoopbackHostname(cleanHost)) {
    return { ok: false, error: `拒绝探测回环主机（${cleanHost}）` };
  }
  if (isLiteralHost(cleanHost)) {
    const literalCheck = checkStrictSsrfHost(cleanHost);
    if (!literalCheck.safe) {
      return { ok: false, error: literalCheck.reason ?? '受限网络地址' };
    }
    return {
      ok: true,
      addresses: [{ address: cleanHost, family: cleanHost.includes(':') ? 6 : 4 }],
    };
  }

  let addresses: SsrfResolvedAddress[];
  try {
    addresses = await resolveDns(cleanHost);
  } catch {
    return {
      ok: false,
      error: `主机 ${cleanHost} DNS 解析失败（SSRF 防护 fail-closed）`,
    };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return {
      ok: false,
      error: `主机 ${cleanHost} 未解析出任何地址（SSRF 防护 fail-closed）`,
    };
  }
  for (const entry of addresses) {
    const verdict = verdictForAddress(
      entry.address,
      false,
      METADATA_ADDRESSES,
      ALLOWED_UNDER_PRIVATE,
    );
    if (!verdict.allowed) {
      return {
        ok: false,
        error: `主机 ${cleanHost} 解析到受限网络地址 ${entry.address}（类别 ${String(verdict.category)}，疑似 DNS rebinding）`,
      };
    }
  }
  return {
    ok: true,
    addresses: addresses.map((entry) => ({
      address: entry.address,
      family: entry.address.includes(':') ? 6 : entry.family || 4,
    })),
  };
}

type PinnedLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

function createPinnedLookup(
  pinned: readonly SsrfResolvedAddress[],
): (hostname: string, options: unknown, callback: PinnedLookupCallback) => void {
  const familyOf = (entry: SsrfResolvedAddress): number =>
    entry.address.includes(':') ? 6 : entry.family || 4;
  return (_hostname, options, callback) => {
    const opts = (typeof options === 'function' ? {} : options ?? {}) as {
      family?: number;
      all?: boolean;
    };
    const cb = (typeof options === 'function' ? options : callback) as PinnedLookupCallback;
    const wanted = opts.family === 4 ? 4 : opts.family === 6 ? 6 : 0;
    const sameFamily = wanted ? pinned.filter((entry) => familyOf(entry) === wanted) : pinned;
    const chosen = sameFamily.length > 0 ? sameFamily : pinned;
    if (opts.all) {
      cb(
        null,
        chosen.map((entry) => ({ address: entry.address, family: familyOf(entry) })),
      );
      return;
    }
    const first = chosen[0];
    cb(null, first.address, familyOf(first));
  };
}

function buildProxyAuthHeader(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) return undefined;
  const user = safeDecodeURIComponent(proxy.username);
  const pass = safeDecodeURIComponent(proxy.password);
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

/**
 * Default bounded HEAD probe implementation supporting direct connections and
 * HTTP/HTTPS corporate proxies (including proxy Basic Auth).
 *
 * Security invariants:
 *   - Enforces DNS rebinding check + pinned lookup before opening sockets.
 *   - Never follows HTTP redirects (prevents redirect-to-metadata SSRF).
 *   - Enforces hard wall-clock `timeoutMs` and cleans up sockets/timers.
 *   - Scrubs any proxy credentials from all error messages.
 */
export function createDefaultEgressProbeFn(options?: {
  resolveDns?: EgressDnsResolver;
  now?: () => number;
}): EgressProbeFn {
  const resolveDns = options?.resolveDns ?? ssrfDnsLookup;
  const now = options?.now ?? Date.now;

  return async (input: EgressProbeFnInput): Promise<EgressProbeFnOutput> => {
    const startMs = now();
    const target = new URL(input.url);
    const useProxy = Boolean(input.proxyUrl && !input.bypassedProxy);
    const proxySecrets = extractSecretTokensFromUrl(input.proxyUrl);

    if (!useProxy) {
      const dnsCheck = await verifyDnsSsrfSafe(target.hostname, resolveDns);
      if (!dnsCheck.ok) {
        return {
          reachable: false,
          latencyMs: Math.max(0, now() - startMs),
          error: dnsCheck.error,
          ssrfViolation: true,
        };
      }
      return executeDirectHeadProbe(target, dnsCheck.addresses, input.timeoutMs, now, startMs);
    }

    let proxy: URL;
    try {
      proxy = new URL(input.proxyUrl!);
      if ((proxy.protocol !== 'http:' && proxy.protocol !== 'https:') || !proxy.hostname) {
        return {
          reachable: false,
          latencyMs: Math.max(0, now() - startMs),
          error: '生效代理 URL 协议或主机名无效',
          ssrfViolation: true,
        };
      }
    } catch {
      return {
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: '生效代理 URL 格式无效',
        ssrfViolation: true,
      };
    }
    const proxyHostCheck = checkStrictSsrfHost(proxy.hostname);
    if (!proxyHostCheck.safe) {
      return {
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: scrubCredentialsFromText(
          proxyHostCheck.reason ?? '代理地址指向受限网络地址',
          proxySecrets,
        ),
        ssrfViolation: true,
      };
    }
    const proxyDnsCheck = await verifyDnsSsrfSafe(proxy.hostname, resolveDns);
    if (!proxyDnsCheck.ok) {
      return {
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: scrubCredentialsFromText(proxyDnsCheck.error, proxySecrets),
        ssrfViolation: true,
      };
    }

    return executeProxyHeadProbe(
      target,
      proxy,
      proxyDnsCheck.addresses,
      input.timeoutMs,
      proxySecrets,
      now,
      startMs,
    );
  };
}

function executeDirectHeadProbe(
  target: URL,
  pinned: readonly SsrfResolvedAddress[],
  timeoutMs: number,
  now: () => number,
  startMs: number,
): Promise<EgressProbeFnOutput> {
  return new Promise((resolve) => {
    let settled = false;
    let req: http.ClientRequest | null = null;
    const timer = setTimeout(() => {
      if (req) req.destroy(new Error(`探测超时（${timeoutMs}ms）`));
      finish({
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: `探测超时（${timeoutMs}ms）`,
      });
    }, timeoutMs);
    timer.unref();

    const finish = (outcome: EgressProbeFnOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };

    const transport = target.protocol === 'https:' ? https : http;
    const port = target.port
      ? Number(target.port)
      : target.protocol === 'https:'
        ? 443
        : 80;

    req = transport.request(
      {
        protocol: target.protocol,
        hostname: stripIpv6Brackets(target.hostname),
        port,
        path: `${target.pathname || '/'}${target.search}`,
        method: 'HEAD',
        agent: false,
        lookup: createPinnedLookup(pinned) as any,
        timeout: timeoutMs,
        headers: {
          Host: target.host,
          'User-Agent': 'AutoCodeFlow-Executor-Probe/1.0',
          Connection: 'close',
        },
      },
      (res) => {
        res.resume();
        const statusCode = res.statusCode;
        res.destroy();
        finish({
          reachable: true,
          httpStatus: statusCode,
          latencyMs: Math.max(0, now() - startMs),
        });
      },
    );

    req.on('timeout', () => {
      req?.destroy(new Error(`探测超时（${timeoutMs}ms）`));
    });

    req.on('error', (err) => {
      finish({
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: scrubCredentialsFromText(err.message || String(err)),
      });
    });

    req.end();
  });
}

function executeProxyHeadProbe(
  target: URL,
  proxy: URL,
  proxyPinned: readonly SsrfResolvedAddress[],
  timeoutMs: number,
  proxySecrets: readonly string[],
  now: () => number,
  startMs: number,
): Promise<EgressProbeFnOutput> {
  return new Promise((resolve) => {
    let settled = false;
    let activeReq: http.ClientRequest | null = null;
    let activeInnerReq: http.ClientRequest | null = null;
    let activeTlsSocket: tls.TLSSocket | null = null;

    const cleanup = () => {
      try {
        activeInnerReq?.destroy();
      } catch {
        /* ignore */
      }
      try {
        activeTlsSocket?.destroy();
      } catch {
        /* ignore */
      }
      try {
        activeReq?.destroy();
      } catch {
        /* ignore */
      }
    };

    const finish = (outcome: EgressProbeFnOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      finish({
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: `代理探测超时（${timeoutMs}ms）`,
      });
    }, timeoutMs);
    timer.unref();

    const proxyTransport = proxy.protocol === 'https:' ? https : http;
    const proxyPort = proxy.port
      ? Number(proxy.port)
      : proxy.protocol === 'https:'
        ? 443
        : 80;
    const proxyAuth = buildProxyAuthHeader(proxy);
    const safeTargetHref = sanitizeUrlForOutput(target.href);

    if (target.protocol === 'http:') {
      const headers: Record<string, string> = {
        Host: target.host,
        'User-Agent': 'AutoCodeFlow-Executor-Probe/1.0',
        Connection: 'close',
      };
      if (proxyAuth) {
        headers['Proxy-Authorization'] = proxyAuth;
      }

      activeReq = proxyTransport.request(
        {
          protocol: proxy.protocol,
          hostname: stripIpv6Brackets(proxy.hostname),
          port: proxyPort,
          path: safeTargetHref,
          method: 'HEAD',
          agent: false,
          lookup: createPinnedLookup(proxyPinned) as any,
          timeout: timeoutMs,
          headers,
        },
        (res) => {
          res.resume();
          const statusCode = res.statusCode;
          finish({
            reachable: true,
            httpStatus: statusCode,
            latencyMs: Math.max(0, now() - startMs),
          });
        },
      );

      activeReq.on('timeout', () => {
        finish({
          reachable: false,
          latencyMs: Math.max(0, now() - startMs),
          error: `代理探测超时（${timeoutMs}ms）`,
        });
      });

      activeReq.on('error', (err) => {
        finish({
          reachable: false,
          latencyMs: Math.max(0, now() - startMs),
          error: scrubCredentialsFromText(err.message || String(err), proxySecrets),
        });
      });

      activeReq.end();
      return;
    }

    // HTTPS target via HTTP/HTTPS proxy: CONNECT tunnel -> TLS -> HEAD
    const targetPort = target.port ? Number(target.port) : 443;
    const connectAuthority = `${target.hostname}:${targetPort}`;
    const connectHeaders: Record<string, string> = {
      Host: connectAuthority,
      'User-Agent': 'AutoCodeFlow-Executor-Probe/1.0',
      'Proxy-Connection': 'close',
    };
    if (proxyAuth) {
      connectHeaders['Proxy-Authorization'] = proxyAuth;
    }

    activeReq = proxyTransport.request({
      protocol: proxy.protocol,
      hostname: stripIpv6Brackets(proxy.hostname),
      port: proxyPort,
      method: 'CONNECT',
      path: connectAuthority,
      agent: false,
      lookup: createPinnedLookup(proxyPinned) as any,
      timeout: timeoutMs,
      headers: connectHeaders,
    });

    activeReq.on('connect', (connectRes, socket) => {
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        finish({
          reachable: false,
          httpStatus: connectRes.statusCode,
          latencyMs: Math.max(0, now() - startMs),
          error: `代理 CONNECT 隧道建立失败（HTTP ${connectRes.statusCode ?? 'unknown'}）`,
        });
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: stripIpv6Brackets(target.hostname),
      });
      activeTlsSocket = tlsSocket;

      tlsSocket.on('error', (err) => {
        finish({
          reachable: false,
          latencyMs: Math.max(0, now() - startMs),
          error: scrubCredentialsFromText(err.message || String(err), proxySecrets),
        });
      });

      activeInnerReq = https.request(
        {
          createConnection: () => tlsSocket,
          hostname: stripIpv6Brackets(target.hostname),
          port: targetPort,
          path: `${target.pathname || '/'}${target.search}`,
          method: 'HEAD',
          agent: false,
          headers: {
            Host: target.host,
            'User-Agent': 'AutoCodeFlow-Executor-Probe/1.0',
            Connection: 'close',
          },
        },
        (res) => {
          res.resume();
          const statusCode = res.statusCode;
          finish({
            reachable: true,
            httpStatus: statusCode,
            latencyMs: Math.max(0, now() - startMs),
          });
        },
      );

      activeInnerReq.on('error', (err) => {
        finish({
          reachable: false,
          latencyMs: Math.max(0, now() - startMs),
          error: scrubCredentialsFromText(err.message || String(err), proxySecrets),
        });
      });

      activeInnerReq.end();
    });

    activeReq.on('timeout', () => {
      finish({
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: `代理探测超时（${timeoutMs}ms）`,
      });
    });

    activeReq.on('error', (err) => {
      finish({
        reachable: false,
        latencyMs: Math.max(0, now() - startMs),
        error: scrubCredentialsFromText(err.message || String(err), proxySecrets),
      });
    });

    activeReq.end();
  });
}

// ---------------------------------------------------------------------------
// Sandbox Self-Test Logic
// ---------------------------------------------------------------------------

function isStrictlyUnderDir(candidate: string, parentDir: string): boolean {
  if (!parentDir || parentDir === '/') return false;
  // bwrap 参数永远是 POSIX 路径；Windows 上 `path.resolve('/tmp/x')` 会带盘符
  // （D:\tmp\x），比较前统一成正斜杠并剥掉盘符，保证顺序校验跨平台同结论。
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
  const p = norm(parentDir);
  const c = norm(candidate);
  const prefix = p.endsWith('/') ? p : `${p}/`;
  return c.startsWith(prefix);
}

function findFlagPairIndex(args: readonly string[], flag: string, value: string): number {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === flag && args[i + 1] === value) return i;
  }
  return -1;
}

function findFlagTripleIndex(
  args: readonly string[],
  flag: string,
  val1: string,
  val2: string,
): number {
  for (let i = 0; i < args.length - 2; i++) {
    if (args[i] === flag && args[i + 1] === val1 && args[i + 2] === val2) {
      return i;
    }
  }
  return -1;
}

/**
 * Validate a dry-run `buildTaskSandboxArgv` output for `bwrap` mode.
 * Specifically verifies P0 mount-ordering invariants:
 *   - `--ro-bind / /` is present before `--tmpfs` masks
 *   - `--tmpfs /tmp` precedes `--tmpfs <workDirRoot>` when `workDirRoot` lives under `/tmp`
 *   - all `--tmpfs` masks precede `--bind <sampleWd> <sampleWd>`
 *   - `--die-with-parent`, `--unshare-all`, `--proc /proc`, `--dev /dev`, `--chdir <sampleWd>`, and `-- <sampleCmd>` are present
 */
export function validateBwrapSampleArgv(
  argv: { cmd: string; args: string[] },
  workDirRoot: string,
  sampleWd: string,
  sampleCmd: string,
): { valid: boolean; detail: string } {
  if (!argv || typeof argv.cmd !== 'string' || !argv.cmd.trim() || !Array.isArray(argv.args)) {
    return { valid: false, detail: 'bwrap argv 结构无效' };
  }
  if (argv.cmd === sampleCmd) {
    return { valid: false, detail: 'bwrap 未包裹目标命令（疑似静默降级为直跑）' };
  }

  const { args } = argv;
  if (!args.includes('--die-with-parent') || !args.includes('--unshare-all')) {
    return { valid: false, detail: '缺少 --die-with-parent 或 --unshare-all 隔离参数' };
  }

  const roRootIdx = findFlagTripleIndex(args, '--ro-bind', '/', '/');
  const tmpfsTmpIdx = findFlagPairIndex(args, '--tmpfs', '/tmp');
  const bindWdIdx = findFlagTripleIndex(args, '--bind', sampleWd, sampleWd);
  const procIdx = findFlagPairIndex(args, '--proc', '/proc');
  const devIdx = findFlagPairIndex(args, '--dev', '/dev');
  const chdirIdx = findFlagPairIndex(args, '--chdir', sampleWd);
  const sepIdx = args.indexOf('--');

  if (roRootIdx < 0) {
    return { valid: false, detail: '缺少 --ro-bind / / 只读根挂载' };
  }
  if (tmpfsTmpIdx < 0) {
    return { valid: false, detail: '缺少 --tmpfs /tmp 临时目录隔离挂载' };
  }
  if (bindWdIdx < 0) {
    return { valid: false, detail: '缺少任务工作目录 --bind 读写挂载' };
  }
  if (roRootIdx >= tmpfsTmpIdx) {
    return { valid: false, detail: '--ro-bind / / 必须位于 --tmpfs /tmp 之前' };
  }

  if (workDirRoot && workDirRoot !== '/' && workDirRoot !== '/tmp') {
    const tmpfsWorkDirIdx = findFlagPairIndex(args, '--tmpfs', workDirRoot);
    if (tmpfsWorkDirIdx < 0) {
      return {
        valid: false,
        detail: `缺少工作目录根遮罩 --tmpfs ${workDirRoot}`,
      };
    }
    if (roRootIdx >= tmpfsWorkDirIdx) {
      return {
        valid: false,
        detail: `--ro-bind / / 必须位于 --tmpfs ${workDirRoot} 之前`,
      };
    }
    if (isStrictlyUnderDir(workDirRoot, '/tmp') && tmpfsTmpIdx >= tmpfsWorkDirIdx) {
      return {
        valid: false,
        detail: `--tmpfs /tmp 必须严格位于 --tmpfs ${workDirRoot} 之前（防挂载覆盖）`,
      };
    }
    if (tmpfsWorkDirIdx >= bindWdIdx) {
      return {
        valid: false,
        detail: `--tmpfs ${workDirRoot} 必须位于 --bind ${sampleWd} 之前`,
      };
    }
  }

  if (tmpfsTmpIdx >= bindWdIdx) {
    return {
      valid: false,
      detail: `--tmpfs /tmp 必须位于 --bind ${sampleWd} 之前`,
    };
  }
  if (procIdx < 0 || devIdx < 0 || chdirIdx < 0 || sepIdx < 0 || args[sepIdx + 1] !== sampleCmd) {
    return {
      valid: false,
      detail: '缺少 --proc / --dev / --chdir 或命令分隔符 --',
    };
  }
  if (bindWdIdx >= sepIdx) {
    return { valid: false, detail: '--bind 必须位于命令分隔符 -- 之前' };
  }

  return {
    valid: true,
    detail: 'bwrap dry-run argv 挂载顺序与隔离参数校验通过',
  };
}

/**
 * Non-destructive synchronous canary verification that `buildChildEnv` strips
 * both unknown host env vars and explicit secret denylist keys.
 *
 * Uses a unique random canary key deleted synchronously in `finally` so real
 * process.env secrets are never mutated and concurrent requests cannot observe
 * any leftover state.
 */
export function verifyEnvScrubbing(
  buildChildEnvFn: (
    extra?: Record<string, string | undefined>,
  ) => NodeJS.ProcessEnv = buildChildEnv,
): { verified: boolean; detail: string } {
  const token = randomBytes(12).toString('hex');
  const canaryKey = `ACF_SANDBOX_SELFTEST_SECRET_${token}`;
  const canaryValue = `canary-secret-${token}`;

  process.env[canaryKey] = canaryValue;
  let childEnv: NodeJS.ProcessEnv;
  try {
    const denylistExtra: Record<string, string> = {};
    for (const key of CANARY_DENYLIST_KEYS) {
      denylistExtra[key] = canaryValue;
    }
    childEnv = buildChildEnvFn(denylistExtra);
  } catch (err) {
    return {
      verified: false,
      detail: `子进程环境脱敏检查异常：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    delete process.env[canaryKey];
  }

  if (Object.prototype.hasOwnProperty.call(childEnv, canaryKey)) {
    return {
      verified: false,
      detail: '金丝雀未白名单宿主环境变量未被剔除',
    };
  }
  for (const key of CANARY_DENYLIST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(childEnv, key)) {
      return {
        verified: false,
        detail: `执行器密钥变量 ${key} 未被从子进程环境中剔除`,
      };
    }
  }
  for (const val of Object.values(childEnv)) {
    if (typeof val === 'string' && val.includes(canaryValue)) {
      return {
        verified: false,
        detail: '金丝雀密钥值意外泄露至子进程环境',
      };
    }
  }

  return {
    verified: true,
    detail: '金丝雀敏感环境变量与执行器密钥均已被子进程白名单隔离剔除',
  };
}

function probeWorkDirSafeWritable(
  workDir: string,
  probeWorkDirWritable: (dir: string) => boolean,
): boolean {
  if (!workDir) return false;
  try {
    const st = fs.lstatSync(workDir);
    if (st.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  return probeWorkDirWritable(workDir);
}

export function runSandboxSelfTest(deps: {
  platform?: NodeJS.Platform;
  configuredMode?: string;
  workDir?: string;
  probeBwrap?: () => BwrapProbeOutcome;
  probeWorkDirWritable?: (workDir: string) => boolean;
  buildSandboxArgv?: (
    cmd: string,
    args: string[],
    cwd: string,
    options?: TaskSandboxOptions,
  ) => { cmd: string; args: string[] };
  buildChildEnv?: (
    extra?: Record<string, string | undefined>,
  ) => NodeJS.ProcessEnv;
  now?: () => number;
} = {}): SandboxSelfTestResponse {
  const platform = deps.platform ?? process.platform;
  const rawMode = (deps.configuredMode ?? config.taskSandbox ?? '').trim().toLowerCase();
  const configuredMode = rawMode || 'none';
  const workDir = deps.workDir ?? config.workDir;
  const probeBwrap = deps.probeBwrap ?? probeBwrapDefault;
  const hasCustomWorkDirProbe = deps.probeWorkDirWritable !== undefined;
  const probeWorkDirWritable = deps.probeWorkDirWritable ?? probeWorkDirWritableDefault;
  const buildSandboxArgv = deps.buildSandboxArgv ?? buildTaskSandboxArgv;
  const buildChildEnvFn = deps.buildChildEnv ?? buildChildEnv;
  const now = deps.now ?? Date.now;

  // 1. bwrap availability & version
  let bwrapProbe: BwrapProbeOutcome = { available: false, version: null };
  if (platform !== 'win32') {
    try {
      bwrapProbe = probeBwrap();
    } catch {
      bwrapProbe = { available: false, version: null };
    }
  }

  // 2. workDir writability (non-destructive)
  const workDirWritable = hasCustomWorkDirProbe
    ? Boolean(probeWorkDirWritable(workDir))
    : probeWorkDirSafeWritable(workDir, probeWorkDirWritable);

  // 3. Dry-run sample argv verification
  const workDirRoot = workDir ? path.resolve(workDir) : '';
  const sampleTaskWd = path.resolve(
    workDirRoot || '/tmp/autocodeflow/tasks',
    '__sandbox_selftest_dryrun__',
  );
  const sampleCmd = '/bin/true';
  let sampleArgvValid = false;
  let sampleArgvDetail = '';

  if (configuredMode === 'bwrap') {
    if (platform === 'win32') {
      sampleArgvValid = false;
      sampleArgvDetail = 'Windows 平台不支持 TASK_SANDBOX=bwrap（fail-closed）';
    } else if (!bwrapProbe.available) {
      sampleArgvValid = false;
      sampleArgvDetail = '已配置 TASK_SANDBOX=bwrap，但未探测到可用 bwrap 二进制（fail-closed）';
    } else {
      try {
        const dryRunArgv = buildSandboxArgv(sampleCmd, ['--selftest'], sampleTaskWd, {
          env: {},
        });
        const check = validateBwrapSampleArgv(
          dryRunArgv,
          workDirRoot,
          sampleTaskWd,
          sampleCmd,
        );
        sampleArgvValid = check.valid;
        sampleArgvDetail = check.detail;
      } catch (err) {
        sampleArgvValid = false;
        sampleArgvDetail = `buildTaskSandboxArgv 构造失败：${err instanceof Error ? err.message : String(err)}`;
      }
    }
  } else if (configuredMode === 'none') {
    try {
      const dryRunArgv = buildSandboxArgv(sampleCmd, ['--selftest'], sampleTaskWd, {
        env: {},
      });
      sampleArgvValid =
        dryRunArgv.cmd === sampleCmd &&
        Array.isArray(dryRunArgv.args) &&
        dryRunArgv.args.length === 1 &&
        dryRunArgv.args[0] === '--selftest';
      sampleArgvDetail = sampleArgvValid
        ? '无沙箱模式（none）直跑命令构造校验通过'
        : '无沙箱模式命令构造结果与预期不符';
    } catch (err) {
      sampleArgvValid = false;
      sampleArgvDetail = `命令构造异常：${err instanceof Error ? err.message : String(err)}`;
    }
  } else {
    sampleArgvValid = false;
    sampleArgvDetail = `不支持的沙箱配置模式：${configuredMode}`;
  }

  // 4. Canary secret env scrubbing verification
  const envScrub = verifyEnvScrubbing(buildChildEnvFn);

  const bwrapCheckPassed =
    configuredMode === 'bwrap'
      ? platform !== 'win32' && bwrapProbe.available
      : configuredMode === 'none';

  const checks: SandboxSelfTestCheckDetail[] = [
    {
      name: 'bwrap',
      passed: bwrapCheckPassed,
      detail:
        configuredMode === 'bwrap'
          ? bwrapProbe.available
            ? `bwrap 可用（${bwrapProbe.version ?? '版本未知'}）`
            : platform === 'win32'
              ? 'Windows 不支持 bwrap 沙箱'
              : '未找到 bwrap 二进制'
          : configuredMode === 'none'
            ? bwrapProbe.available
              ? `当前为无沙箱模式（none），主机已安装 bwrap（${bwrapProbe.version ?? '版本未知'}）`
              : '当前为无沙箱模式（none），未要求 bwrap'
            : `未知沙箱模式 ${configuredMode}`,
    },
    {
      name: 'workDirWritable',
      passed: workDirWritable,
      detail: workDirWritable ? '工作目录存在且可写' : '工作目录不可写、不存在或为符号链接',
    },
    {
      name: 'sampleArgv',
      passed: sampleArgvValid,
      detail: sampleArgvDetail,
    },
    {
      name: 'envScrubbing',
      passed: envScrub.verified,
      detail: envScrub.detail,
    },
  ];

  const overallPass =
    configuredMode === 'bwrap'
      ? platform !== 'win32' &&
        bwrapProbe.available &&
        workDirWritable &&
        sampleArgvValid &&
        envScrub.verified
      : configuredMode === 'none'
        ? workDirWritable && sampleArgvValid && envScrub.verified
        : false;

  return {
    runtime: 'node',
    platform,
    configuredMode,
    bwrapAvailable: bwrapProbe.available,
    bwrapVersion: bwrapProbe.version,
    workDirWritable,
    sampleArgvValid,
    envScrubbingVerified: envScrub.verified,
    overallPass,
    checks,
    timestamp: new Date(now()).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Router Factory & Default Instance
// ---------------------------------------------------------------------------

async function runProbeWithTimeout(
  probeFn: EgressProbeFn,
  input: EgressProbeFnInput,
  now: () => number,
  extraSecrets: readonly string[],
): Promise<EgressProbeFnOutput> {
  const startMs = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<EgressProbeFnOutput>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          reachable: false,
          latencyMs: Math.max(0, now() - startMs),
          error: `探测超时（${input.timeoutMs}ms）`,
        });
      }, input.timeoutMs);
      timer.unref();
    });
    const outcome = await Promise.race([probeFn(input), timeoutPromise]);
    return {
      reachable: Boolean(outcome.reachable),
      ...(outcome.httpStatus !== undefined ? { httpStatus: outcome.httpStatus } : {}),
      latencyMs:
        typeof outcome.latencyMs === 'number' &&
        Number.isFinite(outcome.latencyMs) &&
        outcome.latencyMs >= 0
          ? Math.round(outcome.latencyMs)
          : Math.max(0, now() - startMs),
      ...(outcome.error
        ? { error: scrubCredentialsFromText(outcome.error, extraSecrets) }
        : {}),
      ...(outcome.ssrfViolation ? { ssrfViolation: true } : {}),
    };
  } catch (err) {
    return {
      reachable: false,
      latencyMs: Math.max(0, now() - startMs),
      error: scrubCredentialsFromText(
        err instanceof Error ? err.message : String(err),
        extraSecrets,
      ),
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function createEgressSandboxProbeRouter(
  deps: EgressSandboxProbeDeps = {},
): Router {
  const authMiddleware = deps.authMiddleware ?? verifyToken;
  const getEnv = deps.getEnv ?? (() => process.env);
  const now = deps.now ?? Date.now;
  const defaultProbeFn = createDefaultEgressProbeFn({
    resolveDns: deps.resolveDns ?? ssrfDnsLookup,
    now,
  });
  const activeProbeFn = deps.probeFn ?? defaultProbeFn;
  const explicitDnsResolver = deps.resolveDns;

  // IMPORTANT: local variable name MUST match the variable mounted in main.ts
  // (`app.use('/api', egressSandboxProbeRouter)`) for executor-protocol-endpoints.spec.ts.
  const egressSandboxProbeRouter = Router();
  egressSandboxProbeRouter.use(authMiddleware as any);

  egressSandboxProbeRouter.post('/probe-egress', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');

    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body)
    ) {
      res.status(400).json({ error: '请求体必须为 JSON 对象' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const { urls, proxyUrl, timeoutMs, dryRunPolicyOnly } = body;

    if (
      !Array.isArray(urls) ||
      urls.length < PROBE_EGRESS_MIN_URLS ||
      urls.length > PROBE_EGRESS_MAX_URLS
    ) {
      res.status(400).json({
        error: `urls 必须为包含 ${PROBE_EGRESS_MIN_URLS} 到 ${PROBE_EGRESS_MAX_URLS} 条字符串的非空数组`,
      });
      return;
    }

    for (let i = 0; i < urls.length; i++) {
      const item = urls[i];
      if (
        typeof item !== 'string' ||
        item.trim().length === 0 ||
        item.trim().length > PROBE_EGRESS_MAX_URL_LENGTH
      ) {
        res.status(400).json({
          error: `urls[${i}] 必须为 1..${PROBE_EGRESS_MAX_URL_LENGTH} 字符的非空字符串`,
        });
        return;
      }
    }

    if (
      timeoutMs !== undefined &&
      (typeof timeoutMs !== 'number' ||
        !Number.isInteger(timeoutMs) ||
        timeoutMs < PROBE_EGRESS_MIN_TIMEOUT_MS ||
        timeoutMs > PROBE_EGRESS_MAX_TIMEOUT_MS)
    ) {
      res.status(400).json({
        error: `timeoutMs 必须为 ${PROBE_EGRESS_MIN_TIMEOUT_MS} 到 ${PROBE_EGRESS_MAX_TIMEOUT_MS} 之间的整数毫秒值`,
      });
      return;
    }

    if (dryRunPolicyOnly !== undefined && typeof dryRunPolicyOnly !== 'boolean') {
      res.status(400).json({ error: 'dryRunPolicyOnly 必须为布尔值' });
      return;
    }

    let requestProxyUrl: string | null = null;
    if (proxyUrl !== undefined && proxyUrl !== null && proxyUrl !== '') {
      if (typeof proxyUrl !== 'string') {
        res.status(400).json({ error: 'proxyUrl 必须为字符串' });
        return;
      }
      const proxyValidation = validateRequestProxyUrl(proxyUrl);
      if (!proxyValidation.ok) {
        res.status(400).json({ error: proxyValidation.error });
        return;
      }
      requestProxyUrl = proxyValidation.proxyUrl ?? null;
    }

    const effectiveTimeoutMs = timeoutMs ?? PROBE_EGRESS_DEFAULT_TIMEOUT_MS;
    const effectiveDryRun = dryRunPolicyOnly ?? PROBE_EGRESS_DEFAULT_DRY_RUN;
    const env = getEnv();
    const policy = resolveEffectiveEgressPolicy(env, deps.getNetworkPolicy?.());
    const effectiveProxyUrl = requestProxyUrl ?? policy.proxyUrl;
    const safeProxyOrigin = sanitizeProxyOrigin(effectiveProxyUrl);
    const proxySecrets = extractSecretTokensFromUrl(effectiveProxyUrl);

    const results: EgressProbeTargetResult[] = [];
    let ssrfSafeCount = 0;
    let allowedCount = 0;
    let probedCount = 0;
    let reachableCount = 0;

    for (const rawUrl of urls as string[]) {
      const validation = validateProbeTargetUrl(rawUrl);
      if (!validation.ok || !validation.parsed || !validation.hostname) {
        results.push({
          url: validation.safeUrl,
          allowedByPolicy: false,
          ssrfSafe: false,
          error: scrubCredentialsFromText(
            validation.error ?? '目标 URL 未通过 SSRF 安全校验',
            proxySecrets,
          ),
        });
        continue;
      }

      const allowedByPolicy = hostMatchesAllowlist(
        validation.hostname,
        policy.allowHosts,
      );

      if (!allowedByPolicy) {
        ssrfSafeCount += 1;
        results.push({
          url: validation.safeUrl,
          allowedByPolicy: false,
          ssrfSafe: true,
          error: `目标主机 ${validation.hostname} 不在出网白名单中`,
        });
        continue;
      }

      if (effectiveDryRun) {
        ssrfSafeCount += 1;
        allowedCount += 1;
        results.push({
          url: validation.safeUrl,
          allowedByPolicy: true,
          ssrfSafe: true,
        });
        continue;
      }

      // Active probe mode (`dryRunPolicyOnly === false`)
      const bypassedProxy = matchesNoProxy(validation.parsed, policy.noProxy);
      const useProxy = Boolean(effectiveProxyUrl && !bypassedProxy);

      // If caller injected an explicit DNS resolver alongside a custom probeFn,
      // enforce strict DNS rebinding validation before invoking probeFn.
      if (deps.probeFn && explicitDnsResolver && !useProxy) {
        const dnsCheck = await verifyDnsSsrfSafe(
          validation.parsed.hostname,
          explicitDnsResolver,
        );
        if (!dnsCheck.ok) {
          results.push({
            url: validation.safeUrl,
            allowedByPolicy: false,
            ssrfSafe: false,
            reachable: false,
            error: scrubCredentialsFromText(dnsCheck.error, proxySecrets),
          });
          continue;
        }
      }

      const probeOutcome = await runProbeWithTimeout(
        activeProbeFn,
        {
          url: validation.safeUrl,
          proxyUrl: useProxy ? effectiveProxyUrl : null,
          timeoutMs: effectiveTimeoutMs,
          bypassedProxy,
        },
        now,
        proxySecrets,
      );

      if (probeOutcome.ssrfViolation) {
        results.push({
          url: validation.safeUrl,
          allowedByPolicy: false,
          ssrfSafe: false,
          reachable: false,
          ...(probeOutcome.latencyMs !== undefined
            ? { latencyMs: probeOutcome.latencyMs }
            : {}),
          ...(probeOutcome.error ? { error: probeOutcome.error } : {}),
        });
        continue;
      }

      probedCount += 1;
      ssrfSafeCount += 1;
      allowedCount += 1;
      if (probeOutcome.reachable) {
        reachableCount += 1;
      }

      results.push({
        url: validation.safeUrl,
        allowedByPolicy: true,
        ssrfSafe: true,
        reachable: probeOutcome.reachable,
        ...(probeOutcome.httpStatus !== undefined
          ? { httpStatus: probeOutcome.httpStatus }
          : {}),
        ...(probeOutcome.latencyMs !== undefined
          ? { latencyMs: probeOutcome.latencyMs }
          : {}),
        ...(probeOutcome.error ? { error: probeOutcome.error } : {}),
      });
    }

    const payload: EgressProbeResponse = {
      runtime: 'node',
      dryRunPolicyOnly: effectiveDryRun,
      timeoutMs: effectiveTimeoutMs,
      effectivePolicy: {
        policyMode: policy.policyMode,
        allowHosts: policy.allowHosts,
        denyPrivateNetwork: policy.denyPrivateNetwork,
        proxyConfigured: Boolean(effectiveProxyUrl),
        proxyOrigin: safeProxyOrigin,
        noProxyConfigured: Boolean(policy.noProxy),
      },
      results,
      summary: {
        total: results.length,
        ssrfSafeCount,
        allowedCount,
        probedCount,
        reachableCount,
      },
      timestamp: new Date(now()).toISOString(),
    };

    res.status(200).json(payload);
  });

  egressSandboxProbeRouter.post('/sandbox/self-test', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');

    if (
      req.body !== undefined &&
      req.body !== null &&
      (typeof req.body !== 'object' || Array.isArray(req.body))
    ) {
      res.status(400).json({ error: '请求体必须为 JSON 对象' });
      return;
    }

    const report = runSandboxSelfTest({
      platform: deps.platform,
      configuredMode: deps.getConfiguredSandboxMode?.(),
      workDir: deps.getWorkDir?.(),
      probeBwrap: deps.probeBwrap,
      probeWorkDirWritable: deps.probeWorkDirWritable,
      buildSandboxArgv: deps.buildSandboxArgv,
      buildChildEnv: deps.buildChildEnv,
      now,
    });

    res.status(200).json(report);
  });

  return egressSandboxProbeRouter;
}

export const egressSandboxProbeRouter = createEgressSandboxProbeRouter();
