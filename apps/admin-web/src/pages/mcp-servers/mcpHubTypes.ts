/**
 * Governed Virtual MCP Hub Profiles — frontend types, validation limits,
 * and pure helpers (aligned with `/api/mcp-hub` backend DTOs).
 *
 * All DTO types are defined here so `src/api/mcpHub.ts` only re-exports via
 * `export type` and introduces zero web-type-drift violations.
 */

export const MCP_HUB_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
export const MCP_HUB_SLUG_MAX_LENGTH = 80;
export const MCP_HUB_NAME_MAX_LENGTH = 160;
export const MCP_HUB_DESCRIPTION_MAX_LENGTH = 2000;
export const MCP_HUB_MAX_ALLOWED_SERVERS = 200;
export const MCP_HUB_MAX_GLOBS = 100;
export const MCP_HUB_MAX_GLOB_LENGTH = 200;

export const MCP_HUB_THRESHOLD_MIN = 1;
export const MCP_HUB_THRESHOLD_MAX = 5000;
export const MCP_HUB_THRESHOLD_DEFAULT = 40;

export const MCP_HUB_RPM_MIN = 1;
export const MCP_HUB_RPM_MAX = 60000;
export const MCP_HUB_RPM_DEFAULT = 60;

export const MCP_HUB_META_TOOLS = [
  'search_hub_tools',
  'call_hub_tool',
] as const;
export type McpHubMetaToolName = (typeof MCP_HUB_META_TOOLS)[number];

/** Canonical token placeholder used in copyable Streamable-HTTP client snippets. */
export const MCP_HUB_TOKEN_PLACEHOLDER = '<YOUR_ACF_TOKEN>';

/** How a projected tool's read-only classification was inferred. */
export type McpHubReadOnlySource = 'hint' | 'verb' | 'none';

/**
 * Governed Virtual MCP Hub Profile read view (mirrors `McpHubProfileViewDto`).
 * Secrets are never stored on or returned from profiles.
 */
export interface McpHubProfileView {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  enabled: boolean;
  allowedServerIds: string[];
  toolAllowGlobs: string[];
  toolDenyGlobs: string[];
  readOnlyOnly: boolean;
  progressiveDiscoveryThreshold: number;
  rpmLimit: number;
  projectId: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  // Enriched projection summary
  projectedToolCount: number;
  exposedToolCount: number;
  matchedServerCount: number;
  progressiveMode: boolean;
  endpointUrl: string;
}

/** `GET /mcp-hub/profiles` response envelope. */
export interface McpHubProfileListResponse {
  items: McpHubProfileView[];
  total: number;
}

/** Optional query filters for `GET /mcp-hub/profiles`. */
export interface ListMcpHubProfilesParams {
  enabled?: boolean;
  projectId?: string;
}

/**
 * `POST /mcp-hub/profiles` whitelisted request payload
 * (mirrors `CreateMcpHubProfileDto`; backend uses `forbidNonWhitelisted: true`).
 */
export interface CreateMcpHubProfilePayload {
  slug: string;
  name: string;
  description?: string | null;
  enabled?: boolean;
  allowedServerIds?: string[];
  toolAllowGlobs?: string[];
  toolDenyGlobs?: string[];
  readOnlyOnly?: boolean;
  progressiveDiscoveryThreshold?: number;
  rpmLimit?: number;
  projectId?: string | null;
}

/** `PATCH /mcp-hub/profiles/:id` partial update payload. */
export type UpdateMcpHubProfilePayload = Partial<CreateMcpHubProfilePayload>;

/** `DELETE /mcp-hub/profiles/:id` response. */
export interface DeleteMcpHubProfileResponse {
  deleted: boolean;
  id: string;
  slug: string;
}

/** Single projected upstream tool in a profile (`<serverSlug>__<toolName>`). */
export interface ProjectedHubTool {
  namespacedName: string;
  toolName: string;
  serverId: string;
  serverName: string;
  serverSlug: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  readOnlyHint: boolean | null;
  readOnlySource: McpHubReadOnlySource;
}

/** Exact tool entry returned by Streamable-HTTP `tools/list`. */
export interface McpHubExposedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

/** Single Streamable-HTTP MCP client config entry. */
export interface McpHubClientServerConfigEntry {
  transport: 'streamable-http';
  url: string;
  headers: {
    Authorization: string;
  };
}

/** Structured Streamable-HTTP client configuration snippet object. */
export interface McpHubClientConfig {
  mcpServers: Record<string, McpHubClientServerConfigEntry>;
}

/** Single BM25 progressive search hit returned when `?q=` is supplied. */
export interface McpHubSearchPreviewMatch {
  name: string;
  serverId: string;
  score: number;
  matchedTokens: string[];
  description: string | null;
}

/** BM25 search preview block returned by `GET /mcp-hub/profiles/:slug/tools-preview?q=...`. */
export interface McpHubSearchPreview {
  query: string;
  totalIndexed: number;
  matches: McpHubSearchPreviewMatch[];
  nearestSuggestion: string | null;
}

/** `GET /mcp-hub/profiles/:slug/tools-preview` response. */
export interface McpHubToolsPreviewResponse {
  profile: McpHubProfileView;
  progressiveMode: boolean;
  progressiveDiscoveryThreshold: number;
  totalCandidateServers: number;
  matchedEnabledServers: number;
  totalUpstreamTools: number;
  filteredByDenyGlob: number;
  filteredByAllowGlob: number;
  filteredByReadOnly: number;
  projectedToolCount: number;
  exposedToolCount: number;
  metaToolNames: string[];
  tools: ProjectedHubTool[];
  exposedTools: McpHubExposedTool[];
  endpointUrl: string;
  clientConfigSnippet: string;
  clientConfig: McpHubClientConfig;
  searchPreview?: McpHubSearchPreview;
}

/** Query parameters for `GET /mcp-hub/profiles/:slug/tools-preview`. */
export interface McpHubToolsPreviewParams {
  q?: string;
}

/** Props accepted by `McpHubProfilesPanel`. */
export interface McpHubProfilesPanelProps {
  /** Whether Create / Edit / Toggle / Delete controls are enabled (defaults to true). */
  canManage?: boolean;
  /** Optional project UUID filter forwarded to profile listing and create defaults. */
  projectId?: string;
}

/** Lightweight upstream MCP server option shown in the profile editor dropdown. */
export interface McpHubUpstreamServerOption {
  id: string;
  name: string;
  enabled: boolean;
  status: string;
  toolCount: number;
}

/** Parsed `<serverSlug>__<toolName>` components for visual rendering. */
export interface NamespacedToolParts {
  serverSlug: string | null;
  toolName: string;
}

/** Parameter summary extracted from a tool's JSON Schema. */
export interface ToolSchemaParamSummary {
  total: number;
  required: number;
  keys: string[];
}

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns true when `slug` matches the backend kebab-case slug pattern. */
export function isValidMcpHubSlug(slug: string): boolean {
  const trimmed = slug.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= MCP_HUB_SLUG_MAX_LENGTH &&
    MCP_HUB_SLUG_RE.test(trimmed)
  );
}

/** Derive a valid lowercase kebab-case slug suggestion from free-form text. */
export function slugifyMcpHubInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MCP_HUB_SLUG_MAX_LENGTH)
    .replace(/-+$/, '');
}

/** Returns true when `value` matches canonical UUID shape (8-4-4-4-12 hex). */
export function isUuidShape(value: string): boolean {
  return UUID_SHAPE_RE.test(value.trim());
}

/**
 * Parse comma- or newline-separated glob entries into a trimmed,
 * deduplicated list (preserving original order).
 */
export function parseGlobLines(raw: string): string[] {
  const parts = raw.split(/[\n,]+/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * Parse comma- or newline-separated server UUIDs into a trimmed, deduplicated
 * array (lowercase canonical form for consistent equality checks).
 */
export function parseServerIdList(values: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/** Split `<serverSlug>__<toolName>` into namespace prefix and base tool name. */
export function splitNamespacedToolName(
  namespacedName: string,
): NamespacedToolParts {
  const idx = namespacedName.indexOf('__');
  if (idx <= 0) {
    return { serverSlug: null, toolName: namespacedName };
  }
  return {
    serverSlug: namespacedName.slice(0, idx),
    toolName: namespacedName.slice(idx + 2),
  };
}

/** Extract top-level property count and required field count from a JSON Schema. */
export function extractSchemaParamSummary(
  inputSchema: Record<string, unknown> | null | undefined,
): ToolSchemaParamSummary {
  if (!inputSchema || typeof inputSchema !== 'object') {
    return { total: 0, required: 0, keys: [] };
  }
  const props = inputSchema['properties'];
  const keys =
    props && typeof props === 'object' && !Array.isArray(props)
      ? Object.keys(props as Record<string, unknown>)
      : [];
  const reqRaw = inputSchema['required'];
  const required = Array.isArray(reqRaw)
    ? reqRaw.filter((item): item is string => typeof item === 'string').length
    : 0;
  return {
    total: keys.length,
    required,
    keys,
  };
}

/** Resolve a canonical Streamable-HTTP RPC endpoint URL for a profile slug. */
export function normalizeHubEndpointUrl(
  endpointUrl: string | null | undefined,
  slug: string,
): string {
  const trimmed = (endpointUrl ?? '').trim();
  if (trimmed) return trimmed;
  const path = `/api/mcp-hub/rpc/${encodeURIComponent(slug)}`;
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return `${window.location.origin}${path}`;
  }
  return path;
}

/**
 * Build or sanitize a Streamable-HTTP MCP client config JSON snippet.
 *
 * Security guarantee: every `Authorization` header in the returned JSON is
 * forced to `Bearer <YOUR_ACF_TOKEN>` so live tokens or secrets can never
 * leak into the UI or clipboard.
 */
export function buildSafeStreamableHttpSnippet(opts: {
  slug: string;
  endpointUrl?: string | null;
  rawSnippet?: string | null;
}): string {
  const safeAuth = `Bearer ${MCP_HUB_TOKEN_PLACEHOLDER}`;
  const resolvedUrl = normalizeHubEndpointUrl(opts.endpointUrl, opts.slug);

  if (opts.rawSnippet && opts.rawSnippet.trim()) {
    try {
      const parsed = JSON.parse(opts.rawSnippet) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const root = parsed as Record<string, unknown>;
        const servers = root['mcpServers'];
        if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
          const sanitizedServers: Record<string, unknown> = {};
          for (const [key, entry] of Object.entries(
            servers as Record<string, unknown>,
          )) {
            if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
              const rec = { ...(entry as Record<string, unknown>) };
              const rawHeaders = rec['headers'];
              const headers: Record<string, unknown> =
                rawHeaders &&
                typeof rawHeaders === 'object' &&
                !Array.isArray(rawHeaders)
                  ? { ...(rawHeaders as Record<string, unknown>) }
                  : {};
              // Force Authorization header (case-insensitive) to safe placeholder
              for (const hKey of Object.keys(headers)) {
                if (hKey.toLowerCase() === 'authorization') {
                  delete headers[hKey];
                }
              }
              headers['Authorization'] = safeAuth;
              rec['headers'] = headers;
              if (typeof rec['url'] !== 'string' || !rec['url'].trim()) {
                rec['url'] = resolvedUrl;
              }
              sanitizedServers[key] = rec;
            } else {
              sanitizedServers[key] = entry;
            }
          }
          return JSON.stringify(
            { ...root, mcpServers: sanitizedServers },
            null,
            2,
          );
        }
      }
    } catch {
      /* Fall through to canonical builder if snippet is malformed JSON */
    }
  }

  const key = `acf-${opts.slug}`;
  const config: McpHubClientConfig = {
    mcpServers: {
      [key]: {
        transport: 'streamable-http',
        url: resolvedUrl,
        headers: {
          Authorization: safeAuth,
        },
      },
    },
  };
  return JSON.stringify(config, null, 2);
}

/**
 * Strictly assemble a whitelisted `CreateMcpHubProfilePayload` matching
 * NestJS `ValidationPipe({ forbidNonWhitelisted: true })`.
 */
export function buildCreateMcpHubProfilePayload(input: {
  slug: string;
  name: string;
  description?: string | null;
  enabled: boolean;
  allowedServerIds: readonly string[];
  toolAllowGlobs: readonly string[];
  toolDenyGlobs: readonly string[];
  readOnlyOnly: boolean;
  progressiveDiscoveryThreshold: number;
  rpmLimit: number;
  projectId?: string | null;
}): CreateMcpHubProfilePayload {
  const trimmedDesc = (input.description ?? '').trim();
  const trimmedProject = (input.projectId ?? '').trim();
  const allowGlobs =
    input.toolAllowGlobs.length > 0 ? [...input.toolAllowGlobs] : ['*'];

  return {
    slug: input.slug.trim().toLowerCase(),
    name: input.name.trim(),
    description: trimmedDesc ? trimmedDesc : null,
    enabled: Boolean(input.enabled),
    allowedServerIds: parseServerIdList(input.allowedServerIds),
    toolAllowGlobs: allowGlobs,
    toolDenyGlobs: [...input.toolDenyGlobs],
    readOnlyOnly: Boolean(input.readOnlyOnly),
    progressiveDiscoveryThreshold: Math.max(
      MCP_HUB_THRESHOLD_MIN,
      Math.min(
        MCP_HUB_THRESHOLD_MAX,
        Math.trunc(input.progressiveDiscoveryThreshold),
      ),
    ),
    rpmLimit: Math.max(
      MCP_HUB_RPM_MIN,
      Math.min(MCP_HUB_RPM_MAX, Math.trunc(input.rpmLimit)),
    ),
    projectId: trimmedProject ? trimmedProject : null,
  };
}
