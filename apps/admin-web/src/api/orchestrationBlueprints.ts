/**
 * Crew Blueprints (`/orchestration-blueprints`) & Run Swimlane / Replay
 * (`/orchestrations/runs/:runId/{swimlane,replay}`) API client.
 *
 * `client` already configures `/api` as baseURL; paths here are relative.
 * All domain interfaces and types live in
 * `pages/orchestration/orchestrationBlueprintsTypes.ts` and are re-exported
 * exclusively via `export type` so `check-web-type-drift` remains 0.
 */
import { client } from './client';
import {
  sanitizeReplayFilename,
  type InstantiateCrewBlueprintPayload,
  type InstantiateCrewBlueprintResponse,
  type ListCrewBlueprintsParams,
  type ListCrewBlueprintsResponse,
  type RunReplayResponse,
  type RunSwimlaneResponse,
} from '../pages/orchestration/orchestrationBlueprintsTypes';

export type {
  CrewBlueprintCategory,
  CrewBlueprintItem,
  CrewBlueprintRoleBindingInput,
  CrewBlueprintRoleSlot,
  CrewBlueprintTopologyEdge,
  CrewBlueprintTopologyNode,
  CrewEmployeeOption,
  InstantiateCrewBlueprintPayload,
  InstantiateCrewBlueprintResponse,
  ListCrewBlueprintsParams,
  ListCrewBlueprintsResponse,
  MiniTopologyLayout,
  MiniTopologyPoint,
  MiniTopologySegment,
  ResolvedSwimlaneMetrics,
  RunReplayResponse,
  RunSwimlaneResponse,
  SwimlaneBar,
  SwimlaneBarPlacement,
  SwimlaneBarState,
  SwimlaneHandoffArrow,
  SwimlaneLane,
  SwimlaneMilestone,
  SwimlaneRulerTick,
  SwimlaneStateTokens,
  SwimlaneSummary,
} from '../pages/orchestration/orchestrationBlueprintsTypes';

/** GET /orchestration-blueprints?category= */
export function listOrchestrationBlueprints(
  params?: ListCrewBlueprintsParams,
  signal?: AbortSignal,
): Promise<ListCrewBlueprintsResponse> {
  const query = params?.category ? { category: params.category } : undefined;
  return client.get<ListCrewBlueprintsResponse>('/orchestration-blueprints', {
    ...(query ? { params: query } : {}),
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
}

/** POST /orchestration-blueprints/:slug/instantiate */
export function instantiateOrchestrationBlueprint(
  slug: string,
  payload: InstantiateCrewBlueprintPayload,
  signal?: AbortSignal,
): Promise<InstantiateCrewBlueprintResponse> {
  const encodedSlug = encodeURIComponent(slug.trim());
  return client.post<InstantiateCrewBlueprintResponse>(
    `/orchestration-blueprints/${encodedSlug}/instantiate`,
    payload,
    signal ? { signal } : undefined,
  );
}

/** GET /orchestrations/runs/:runId/swimlane */
export function getOrchestrationRunSwimlane(
  runId: string,
  signal?: AbortSignal,
): Promise<RunSwimlaneResponse> {
  const encodedRunId = encodeURIComponent(runId.trim());
  return client.get<RunSwimlaneResponse>(
    `/orchestrations/runs/${encodedRunId}/swimlane`,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
}

/** GET /orchestrations/runs/:runId/replay */
export function getOrchestrationRunReplay(
  runId: string,
  signal?: AbortSignal,
): Promise<RunReplayResponse> {
  const encodedRunId = encodeURIComponent(runId.trim());
  return client.get<RunReplayResponse>(
    `/orchestrations/runs/${encodedRunId}/replay`,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
}

/**
 * Safely trigger a local `.md` download from a `/replay` JSON payload,
 * sanitizing the filename and revoking the temporary object URL immediately.
 */
export function downloadRunReplayMarkdown(
  payload: Pick<RunReplayResponse, 'runId' | 'filename' | 'markdown'>,
): string {
  const safeFilename = sanitizeReplayFilename(payload.filename, payload.runId);
  const blob = new Blob([payload.markdown], {
    type: 'text/markdown; charset=utf-8',
  });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = safeFilename;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
  }
  return safeFilename;
}

export const orchestrationBlueprintsApi = {
  listBlueprints: listOrchestrationBlueprints,
  instantiateBlueprint: instantiateOrchestrationBlueprint,
  getRunSwimlane: getOrchestrationRunSwimlane,
  getRunReplay: getOrchestrationRunReplay,
  downloadRunReplayMarkdown,
};
