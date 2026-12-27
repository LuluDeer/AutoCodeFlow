/**
 * Cron Governance API client (`/api/scheduler/cron-governance`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `components/scheduler/cronGovernanceTypes.ts` and are re-exported strictly via
 * `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  COMMON_CRON_TIMEZONES,
  CRON_GOVERNANCE_JOB_SOURCES,
  CRON_SIMULATE_DEFAULT_COUNT,
  CRON_SIMULATE_MAX_COUNT,
  CRON_SIMULATE_MIN_COUNT,
  CRON_STAGGER_MAX_SEC,
  CRON_STAGGER_MIN_SEC,
  CRON_STAGGER_PRESET_SECS,
  CRON_WEEKDAY_OPTIONS,
  FLEET_CLASH_DEFAULT_WINDOW_HOURS,
  PEAK_CLUSTER_CATEGORIES,
  QUIET_HOURS_OVERFLOW_POLICIES,
  type ActiveHoursWindow,
  type CronGovernanceJobSource,
  type CronGovernancePolicyDraft,
  type FleetClashReportResponse,
  type FleetClashSourcesScanned,
  type FleetClusterJob,
  type JobStaggerRecommendation,
  type PeakClusterCategory,
  type PeakMinuteCluster,
  type QuietHoursOverflowPolicy,
  type SimulateCronGovernanceRequest,
  type SimulateCronGovernanceResponse,
  type SimulatedFirePoint,
  type WeekdayOption,
} from '../components/scheduler/cronGovernanceTypes';

export {
  COMMON_CRON_TIMEZONES,
  CRON_GOVERNANCE_JOB_SOURCES,
  CRON_SIMULATE_DEFAULT_COUNT,
  CRON_SIMULATE_MAX_COUNT,
  CRON_SIMULATE_MIN_COUNT,
  CRON_STAGGER_MAX_SEC,
  CRON_STAGGER_MIN_SEC,
  CRON_STAGGER_PRESET_SECS,
  CRON_WEEKDAY_OPTIONS,
  FLEET_CLASH_DEFAULT_WINDOW_HOURS,
  PEAK_CLUSTER_CATEGORIES,
  QUIET_HOURS_OVERFLOW_POLICIES,
};

export type {
  ActiveHoursWindow,
  CronGovernanceJobSource,
  CronGovernancePolicyDraft,
  FleetClashReportResponse,
  FleetClashSourcesScanned,
  FleetClusterJob,
  JobStaggerRecommendation,
  PeakClusterCategory,
  PeakMinuteCluster,
  QuietHoursOverflowPolicy,
  SimulateCronGovernanceRequest,
  SimulateCronGovernanceResponse,
  SimulatedFirePoint,
  WeekdayOption,
};

/** `POST /scheduler/cron-governance/simulate` — deterministic stagger + active-hours preview. */
export function simulateCronGovernance(
  payload: SimulateCronGovernanceRequest,
  signal?: AbortSignal,
): Promise<SimulateCronGovernanceResponse> {
  return client.post<SimulateCronGovernanceResponse>(
    '/scheduler/cron-governance/simulate',
    payload,
    { signal },
  );
}

/** `GET /scheduler/cron-governance/fleet-clashes` — fleet cron clash & anti-thundering-herd report. */
export function getCronFleetClashes(
  windowHours: number = FLEET_CLASH_DEFAULT_WINDOW_HOURS,
  signal?: AbortSignal,
): Promise<FleetClashReportResponse> {
  return client.get<FleetClashReportResponse>(
    '/scheduler/cron-governance/fleet-clashes',
    {
      params: { windowHours },
      signal,
    },
  );
}

export const cronGovernanceApi = {
  simulate: simulateCronGovernance,
  getFleetClashes: getCronFleetClashes,
};
