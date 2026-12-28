import { client } from './client';
import type {
  CreateMcpHubProfilePayload,
  DeleteMcpHubProfileResponse,
  ListMcpHubProfilesParams,
  McpHubProfileListResponse,
  McpHubProfileView,
  McpHubToolsPreviewParams,
  McpHubToolsPreviewResponse,
  UpdateMcpHubProfilePayload,
} from '../pages/mcp-servers/mcpHubTypes';

export type {
  CreateMcpHubProfilePayload,
  DeleteMcpHubProfileResponse,
  ListMcpHubProfilesParams,
  McpHubClientConfig,
  McpHubClientServerConfigEntry,
  McpHubExposedTool,
  McpHubMetaToolName,
  McpHubProfileListResponse,
  McpHubProfileView,
  McpHubProfilesPanelProps,
  McpHubReadOnlySource,
  McpHubSearchPreview,
  McpHubSearchPreviewMatch,
  McpHubToolsPreviewParams,
  McpHubToolsPreviewResponse,
  McpHubUpstreamServerOption,
  NamespacedToolParts,
  ProjectedHubTool,
  ToolSchemaParamSummary,
  UpdateMcpHubProfilePayload,
} from '../pages/mcp-servers/mcpHubTypes';

function buildListProfilesQuery(
  params?: ListMcpHubProfilesParams,
): Record<string, string | boolean> | undefined {
  if (!params) return undefined;
  const query: Record<string, string | boolean> = {};
  if (typeof params.enabled === 'boolean') {
    query.enabled = params.enabled;
  }
  const trimmedProject = params.projectId?.trim();
  if (trimmedProject) {
    query.projectId = trimmedProject;
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

function buildToolsPreviewQuery(
  params?: McpHubToolsPreviewParams,
): Record<string, string> | undefined {
  const trimmedQ = params?.q?.trim();
  if (!trimmedQ) return undefined;
  return { q: trimmedQ };
}

/** GET /mcp-hub/profiles */
export function listMcpHubProfiles(
  params?: ListMcpHubProfilesParams,
  signal?: AbortSignal,
): Promise<McpHubProfileListResponse> {
  const query = buildListProfilesQuery(params);
  return client.get<McpHubProfileListResponse>('/mcp-hub/profiles', {
    ...(query ? { params: query } : {}),
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
}

/** POST /mcp-hub/profiles */
export function createMcpHubProfile(
  body: CreateMcpHubProfilePayload,
): Promise<McpHubProfileView> {
  return client.post<McpHubProfileView>('/mcp-hub/profiles', body);
}

/** PATCH /mcp-hub/profiles/:id */
export function updateMcpHubProfile(
  id: string,
  body: UpdateMcpHubProfilePayload,
): Promise<McpHubProfileView> {
  return client.patch<McpHubProfileView>(
    `/mcp-hub/profiles/${encodeURIComponent(id)}`,
    body,
  );
}

/** DELETE /mcp-hub/profiles/:id */
export function deleteMcpHubProfile(
  id: string,
): Promise<DeleteMcpHubProfileResponse> {
  return client.delete<DeleteMcpHubProfileResponse>(
    `/mcp-hub/profiles/${encodeURIComponent(id)}`,
  );
}

/** GET /mcp-hub/profiles/:slug/tools-preview */
export function getMcpHubToolsPreview(
  slug: string,
  params?: McpHubToolsPreviewParams,
  signal?: AbortSignal,
): Promise<McpHubToolsPreviewResponse> {
  const query = buildToolsPreviewQuery(params);
  return client.get<McpHubToolsPreviewResponse>(
    `/mcp-hub/profiles/${encodeURIComponent(slug)}/tools-preview`,
    {
      ...(query ? { params: query } : {}),
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
}

export const mcpHubApi = {
  listProfiles: listMcpHubProfiles,
  createProfile: createMcpHubProfile,
  updateProfile: updateMcpHubProfile,
  deleteProfile: deleteMcpHubProfile,
  getToolsPreview: getMcpHubToolsPreview,
};
