import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { COCKPIT_DEFAULT_SECTION, COCKPIT_SECTION_PARAM, normalizeCockpitSection } from './types';

export interface CockpitUrlState {
  section: ReturnType<typeof normalizeCockpitSection>;
  employeeId: string;
  cloneStatus: string;
  cloneOwner: string;
  decisionStatus: string;
  decisionKind: string;
  decisionPage: number;
  workEmployeeId: string;
  workCloneId: string;
  workState: string;
  workBusinessObjectId: string;
  workPage: number;
  orgGrade: string;
  orgStatus: string;
  orgQuery: string;
  setSection: (value: string) => void;
  setParam: (key: string, value: string) => void;
  setPage: (key: string, value: number) => void;
  refresh: () => void;
}

function readPositiveInt(raw: string | null): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

/** 驾驶舱筛选/页码全部落在 URL；刷新可恢复，非法 section 回退 clones。 */
export function useCockpitUrlState(refresh: () => void): CockpitUrlState {
  const [params, setParams] = useSearchParams();
  const setParam = useCallback((key: string, value: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });
  }, [setParams]);
  const setPage = useCallback((key: string, value: number) => setParam(key, String(value)), [setParam]);
  const setSection = useCallback((value: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      const normalized = normalizeCockpitSection(value);
      if (normalized === COCKPIT_DEFAULT_SECTION) next.delete(COCKPIT_SECTION_PARAM);
      else next.set(COCKPIT_SECTION_PARAM, normalized);
      return next;
    }, { replace: true });
  }, [setParams]);

  return {
    section: normalizeCockpitSection(params.get(COCKPIT_SECTION_PARAM)),
    employeeId: params.get('employeeId') ?? '',
    cloneStatus: params.get('cloneStatus') ?? 'all',
    cloneOwner: params.get('cloneOwner') ?? '',
    decisionStatus: params.get('decisionStatus') ?? 'proposed',
    decisionKind: params.get('decisionKind') ?? 'all',
    decisionPage: readPositiveInt(params.get('decisionPage')),
    workEmployeeId: params.get('workEmployeeId') ?? '',
    workCloneId: params.get('workCloneId') ?? '',
    workState: params.get('workState') ?? 'all',
    workBusinessObjectId: params.get('workObject') ?? '',
    workPage: readPositiveInt(params.get('workPage')),
    orgGrade: params.get('orgGrade') ?? 'all',
    orgStatus: params.get('orgStatus') ?? 'all',
    orgQuery: params.get('orgQuery') ?? '',
    setSection,
    setParam,
    setPage,
    refresh,
  };
}
